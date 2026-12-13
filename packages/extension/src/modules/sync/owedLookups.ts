/**
 * The lookups of a cycle a Sync run left unset on records it created, owed
 * by the next run of its configuration.
 *
 * An account names its primary contact, the contact its account: the
 * accounts go first without their contact, and the run's pass of the cycle
 * sets it once the contacts are in. A run stopped, or failed, before that
 * pass — or whose pass the target refused — kept the accounts' pairs, so
 * that the next run would not copy them a second time. That next run, an
 * insert, left them as already copied, their contact empty, and said
 * `success`: run between two orgs, an account copied that way never got its
 * primary contact.
 *
 * Each such lookup is now kept with the pair of its record, in the same line
 * of the configuration's store (`SyncIdMap`), as the record that lacks it,
 * the field and the source id of the record it names. An upsert or an update
 * owes nothing: its next run writes the record again, with the copy its
 * pairs name.
 *
 * The next run of the configuration into the same target pays them once its
 * own writes are through, the records they name copied by then
 * ({@link payOwedLookups}): it reads, in the target, the owed lookups of
 * those records alone, by statements of a few hundred ids; sets by an update
 * each one empty whose record named has a copy; leaves as it is each one
 * that holds a value — set by hand meanwhile, or by another run — and owes
 * it no longer; and keeps owed the others, saying why. It never writes over
 * a value, nor writes a lookup it could not read first.
 */

import { idLists } from '../dataops/RecordRemoval.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import type { LookupsSet, PendingLookup } from './DataSync.js';
import type { SyncIdMapStore, SyncLinkPair, SyncOwedLookup } from './SyncIdMap.js';
import type { SyncRunLinks } from './syncRowPreparation.js';
import type {
  SyncConfig,
  SyncLookupsFromEarlierRuns,
  SyncLookupsFromEarlierRunsKept,
  SyncObjectConfig,
  SyncOperation,
} from '@sandforge/shared';

/** How many records one statement reading the owed lookups names. */
export const OWED_IDS_PER_STATEMENT = 200;

/** Why a record is still owed a lookup once a run tried to pay it: see `SyncLookupsFromEarlierRunsKept`. */
export type OwedKeptReason = SyncLookupsFromEarlierRunsKept['reason'];

/** Records still owed a lookup, for one reason. */
export type OwedKept = SyncLookupsFromEarlierRunsKept;

/**
 * What paying an object's owed lookups came to — or, in a simulation, would,
 * `set` those it would set.
 */
export interface OwedLookupsPaid extends SyncLookupsFromEarlierRuns {
  objectApiName: string;
  /** Why the payments could not be kept in the configuration's pairs, when they could not. */
  unsettled?: string;
}

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The lookups a run leaves owed, by the record that lacks them, until the
 * pair of that record is noted: the store {@link storeOf} gives writes them
 * in the line of the pair, and forgets them here.
 */
export class LookupsOwedByRun {
  private readonly byRecord = new Map<string, SyncOwedLookup[]>();

  /**
   * Owe `pending`, lookups the run did not set on records an object's write
   * created: an insert's alone, see the module's comment.
   */
  owe(operation: SyncOperation, pending: readonly PendingLookup[]): void {
    if (operation !== 'insert') return;
    for (const { id, field, parent } of pending) {
      const list = this.byRecord.get(idKey(id)) ?? [];
      if (list.some((debt) => debt.field.toLowerCase() === field.toLowerCase())) continue;
      list.push({ target: id, field, parent });
      this.byRecord.set(idKey(id), list);
    }
  }

  /** The lookups owed of the records of `pairs`, given once. */
  private take(pairs: readonly SyncLinkPair[]): SyncOwedLookup[] {
    return pairs.flatMap(([, target]) => {
      const owed = this.byRecord.get(idKey(target)) ?? [];
      this.byRecord.delete(idKey(target));
      return owed;
    });
  }

  /**
   * `store`, each pair of a record the run created that owes lookups noted
   * with them, in one line: see the module's comment.
   */
  storeOf(store: SyncIdMapStore): SyncIdMapStore;
  storeOf(store: SyncIdMapStore | undefined): SyncIdMapStore | undefined;
  storeOf(store: SyncIdMapStore | undefined): SyncIdMapStore | undefined {
    if (!store) return undefined;
    return {
      load: (configId, orgs) => store.load(configId, orgs),
      record: (configId, orgs, objectApiName, pairs, linked, owed) => {
        const carried = linked === true ? [] : this.take(pairs);
        const all = [...(owed ?? []), ...carried];
        return all.length > 0
          ? store.record(configId, orgs, objectApiName, pairs, linked, all)
          : store.record(configId, orgs, objectApiName, pairs, linked);
      },
      ...(store.linked ? { linked: store.linked.bind(store) } : {}),
      ...(store.forget ? { forget: store.forget.bind(store) } : {}),
      ...(store.owed ? { owed: store.owed.bind(store) } : {}),
      ...(store.settleOwed ? { settleOwed: store.settleOwed.bind(store) } : {}),
    };
  }
}

/** What reads the owed lookups of an object's records in the target. */
export interface OwedLookupsRead {
  /** Every row a statement over the target returns; absent, nothing can be read. */
  query?: (soql: string) => Promise<readonly unknown[]>;
  /** The run's cancel: read between two statements. */
  signal?: AbortSignal;
}

/** What {@link readOwedValues} read: each record by its id's key, or why it could not read them all. */
type OwedValues =
  { rows: ReadonlyMap<string, Record<string, unknown>> } | { unread: string } | { stopped: true };

/**
 * The owed lookups of `owed`'s records, read in the target: `Id` and the
 * fields owed alone, by statements of {@link OWED_IDS_PER_STATEMENT} ids.
 * All or nothing: a statement that fails is the read's failure, and a
 * cancel between two its stop — neither is a record found empty.
 */
async function readOwedValues(
  objectApiName: string,
  owed: readonly SyncOwedLookup[],
  read: OwedLookupsRead,
): Promise<OwedValues> {
  const query = read.query;
  if (!query) return { unread: 'the target cannot be read by this run' };
  let soql: (list: string) => string;
  try {
    const fields = [
      ...new Map(
        owed.map(({ field }) => [field.toLowerCase(), assertSoqlIdentifier(field)]),
      ).values(),
    ];
    const object = assertSoqlIdentifier(objectApiName);
    soql = (list) => `SELECT Id, ${fields.join(', ')} FROM ${object} WHERE Id IN (${list})`;
  } catch (err: unknown) {
    return { unread: err instanceof Error ? err.message : String(err) };
  }
  const ids = [...new Map(owed.map(({ target }) => [idKey(target), target])).values()];
  const rows = new Map<string, Record<string, unknown>>();
  for (const list of idLists(ids, OWED_IDS_PER_STATEMENT)) {
    if (read.signal?.aborted) return { stopped: true };
    let answered: readonly unknown[];
    try {
      answered = await query(soql(list));
    } catch (err: unknown) {
      if (read.signal?.aborted) return { stopped: true };
      return { unread: err instanceof Error ? err.message : String(err) };
    }
    for (const row of answered) {
      if (row === null || typeof row !== 'object') continue;
      const id = (row as Record<string, unknown>).Id;
      if (typeof id === 'string' && id !== '') rows.set(idKey(id), row as Record<string, unknown>);
    }
  }
  return { rows };
}

/** A field of a row read, by its name in any case: `undefined` when the row does not carry it. */
function valueOf(row: Record<string, unknown>, field: string): unknown {
  const named = Object.keys(row).find((key) => key.toLowerCase() === field.toLowerCase());
  return named === undefined ? undefined : row[named];
}

/** What {@link owedUpdatesOf} makes of the owed lookups of an object, once read. */
export interface OwedUpdates {
  /** The lookups to set by an update: empty when read, the record they name copied. */
  toSet: PendingLookup[];
  /** The lookups that held a value when read: left as they are, owed no longer. */
  held: SyncOwedLookup[];
  /** The lookups whose value the read did not return. */
  unread: SyncOwedLookup[];
  /** The lookups empty when read, whose record named has no copy yet. */
  parentNotCopied: SyncOwedLookup[];
}

/**
 * The updates that pay the owed lookups of an object, from what the target
 * holds of them, read just before (`rows`, by the key of each record's id):
 * the one place an owed lookup becomes something to write. A lookup is set
 * only on a record the read returned, of a field it returned, empty — `null`,
 * as the org reads an empty lookup — and only to the copy of the record it
 * names (`targetOf`): never over a value, never as the source holds it.
 *
 * A lookup of a record that has another copy now is none of these
 * (`owedStanding`).
 */
export function owedUpdatesOf(
  owed: readonly SyncOwedLookup[],
  rows: ReadonlyMap<string, Record<string, unknown>>,
  links: { targetOf(sourceId: string): string | undefined },
): OwedUpdates {
  const updates: OwedUpdates = { toSet: [], held: [], unread: [], parentNotCopied: [] };
  for (const debt of owedStanding(owed, links)) {
    const row = rows.get(idKey(debt.target));
    const value = row === undefined ? undefined : valueOf(row, debt.field);
    if (value === undefined) {
      updates.unread.push(debt);
      continue;
    }
    if (value !== null && value !== '') {
      updates.held.push(debt);
      continue;
    }
    if (links.targetOf(debt.parent) === undefined) {
      updates.parentNotCopied.push(debt);
      continue;
    }
    updates.toSet.push({ id: debt.target, field: debt.field, parent: debt.parent });
  }
  return updates;
}

/**
 * Of `owed`, the lookups of records still the copy of their source record:
 * one whose source record has another copy now — a run copied it again once
 * that one was gone from the target — is the new copy's to get, as the run
 * writes it, and the store owes it no longer once it reads the new pair.
 */
function owedStanding(
  owed: readonly SyncOwedLookup[],
  links: { targetOf(sourceId: string): string | undefined },
): SyncOwedLookup[] {
  return owed.filter((debt) => {
    if (debt.source === undefined) return true;
    const copy = links.targetOf(debt.source);
    return copy === undefined || idKey(copy) === idKey(debt.target);
  });
}

/** The records named, each once. */
function recordsOf(lookups: ReadonlyArray<{ target: string } | { id: string }>): number {
  return new Set(lookups.map((lookup) => idKey('target' in lookup ? lookup.target : lookup.id)))
    .size;
}

/** `kept`, without the reasons that name no record. */
function keptOf(kept: ReadonlyArray<OwedKept | undefined>): OwedKept[] {
  return kept.filter((entry): entry is OwedKept => entry !== undefined && entry.records > 0);
}

/** What an object's owed lookups came to when none could be set, for one reason. */
function allKept(
  objectApiName: string,
  owed: readonly SyncOwedLookup[],
  reason: OwedKeptReason,
  refusal?: string,
): OwedLookupsPaid {
  return {
    objectApiName,
    set: 0,
    held: 0,
    kept: keptOf([
      { records: recordsOf(owed), reason, ...(refusal !== undefined ? { refusal } : {}) },
    ]),
    fields: fieldsOf(owed),
  };
}

/** The fields of `owed`, by API name, each once, sorted. */
function fieldsOf(owed: readonly SyncOwedLookup[]): string[] {
  return [...new Map(owed.map(({ field }) => [field.toLowerCase(), field])).values()].sort();
}

/** What a run pays its configuration's owed lookups with. */
export interface OwedLookupsPayment extends OwedLookupsRead {
  /** What the store said was owed as the run began, by object. */
  owed: ReadonlyMap<string, readonly SyncOwedLookup[]>;
  /** The objects the run wrote, in its order: only their records' lookups are paid. */
  objects: ReadonlyArray<Pick<SyncObjectConfig, 'objectApiName' | 'batchSize'>>;
  /** The run's copies, earlier runs' included: what an owed lookup is set to. */
  links: SyncRunLinks;
  /** The update that sets lookups (`DataSync.setLookups`), never as read. */
  setLookups: OwedLookupsSetter;
  /** Say paid, in the configuration's pairs, the lookups set or found set. */
  settle?: (objectApiName: string, paid: readonly SyncOwedLookup[]) => Promise<void>;
  /** Waited on before each object: the run's pause. */
  waitIfPaused?: () => Promise<void>;
}

/** `DataSync.setLookups`, as a run pays owed lookups with it. */
export type OwedLookupsSetter = (
  config: Pick<SyncObjectConfig, 'objectApiName' | 'batchSize'>,
  pending: readonly PendingLookup[],
  links: SyncRunLinks,
  asRead: boolean,
) => Promise<LookupsSet>;

/**
 * Pay the lookups the records earlier runs of the configuration created are
 * owed, object by object, once the run's writes are through: see the
 * module's comment. The read precedes each object's update; a read that
 * fails, or that a cancel stops, sets nothing of the object and keeps every
 * lookup owed. Never throws: a failure is said.
 */
export async function payOwedLookups(payment: OwedLookupsPayment): Promise<OwedLookupsPaid[]> {
  const paid: OwedLookupsPaid[] = [];
  for (const object of payment.objects) {
    const name = object.objectApiName;
    const owed = owedStanding(payment.owed.get(name) ?? [], payment.links);
    if (owed.length === 0) continue;
    await payment.waitIfPaused?.();
    if (payment.signal?.aborted) {
      paid.push(allKept(name, owed, 'notReached'));
      continue;
    }
    const read = await readOwedValues(name, owed, payment);
    // Stopped once read: nothing of what it read is written.
    if ('stopped' in read || payment.signal?.aborted) {
      paid.push(allKept(name, owed, 'notReached'));
      continue;
    }
    if ('unread' in read) {
      paid.push(allKept(name, owed, 'unread', read.unread));
      continue;
    }
    const updates = owedUpdatesOf(owed, read.rows, payment.links);
    const outcome =
      updates.toSet.length > 0
        ? await payment.setLookups(object, updates.toSet, payment.links, false)
        : undefined;
    const unset = new Set(
      (outcome?.unsetLookups ?? []).map(({ id, field }) => `${idKey(id)}|${field.toLowerCase()}`),
    );
    const set = updates.toSet.filter(
      ({ id, field }) => !unset.has(`${idKey(id)}|${field.toLowerCase()}`),
    );
    const notReached = outcome?.leftOut.find((entry) => entry.reason === 'notReached');
    const refused = (outcome?.leftOut ?? []).filter((entry) => entry.reason !== 'notReached');
    let unsettled: string | undefined;
    const settled = [
      ...updates.held,
      ...set.map(({ id, field, parent }) => ({ target: id, field, parent })),
    ];
    if (settled.length > 0 && payment.settle) {
      try {
        await payment.settle(name, settled);
      } catch (err: unknown) {
        unsettled = err instanceof Error ? err.message : String(err);
      }
    }
    paid.push({
      objectApiName: name,
      set: recordsOf(set),
      held: recordsOf(updates.held),
      kept: keptOf([
        { records: recordsOf(updates.parentNotCopied), reason: 'parentNotCopied' },
        { records: recordsOf(updates.unread), reason: 'unread' },
        refused.length > 0
          ? {
              records: refused.reduce((sum, entry) => sum + entry.records, 0),
              reason: 'notSet',
              ...(refused[0].refusal !== undefined ? { refusal: refused[0].refusal } : {}),
            }
          : undefined,
        notReached ? { records: notReached.records, reason: 'notReached' } : undefined,
      ]),
      fields: fieldsOf(owed),
      ...(unsettled !== undefined ? { unsettled } : {}),
    });
  }
  return paid;
}

/**
 * What a run would make of the lookups owed, as a simulation finds it: read
 * in the target as the run reads them, a lookup read empty counted set when
 * the record it names has a copy, or would have one once the run's objects
 * are written (`links`, the simulation's). Nothing is written.
 */
export async function simulateOwedLookups(
  input: OwedLookupsRead & {
    owed: ReadonlyMap<string, readonly SyncOwedLookup[]>;
    objects: ReadonlyArray<Pick<SyncObjectConfig, 'objectApiName'>>;
    links: { targetOf(sourceId: string): string | undefined };
  },
): Promise<OwedLookupsPaid[]> {
  const would: OwedLookupsPaid[] = [];
  for (const { objectApiName: name } of input.objects) {
    const owed = owedStanding(input.owed.get(name) ?? [], input.links);
    if (owed.length === 0) continue;
    if (input.signal?.aborted) break;
    const read = await readOwedValues(name, owed, input);
    if ('stopped' in read) break;
    if ('unread' in read) {
      would.push(allKept(name, owed, 'unread', read.unread));
      continue;
    }
    const updates = owedUpdatesOf(owed, read.rows, input.links);
    would.push({
      objectApiName: name,
      set: recordsOf(updates.toSet),
      held: recordsOf(updates.held),
      kept: keptOf([
        { records: recordsOf(updates.parentNotCopied), reason: 'parentNotCopied' },
        { records: recordsOf(updates.unread), reason: 'unread' },
      ]),
      fields: fieldsOf(owed),
    });
  }
  return would;
}

/** Why records are still owed a lookup, and what makes it set, as a line says it. */
const KEPT_WORDS: Readonly<Record<OwedKeptReason, (refusal: string) => string>> = {
  parentNotCopied: () =>
    'the record it names has no copy in the target yet, and the run that copies it sets it',
  unread: (refusal) =>
    `it could not be read in the target${refusal}, so nothing was set; the next run reads it again`,
  notSet: (refusal) => `the target refused setting it${refusal}; the next run tries again`,
  notReached: () => 'the run was stopped before setting it; the next run sets it',
};

/**
 * What a command line, or a simulation's notes, say of an object's owed
 * lookups (`lookupsFromEarlierRuns`): a line for those set, those found holding a value
 * and each reason some are kept. None when none was owed.
 *
 * @param simulated - Whether a simulation found them: said as a run would do it.
 */
export function owedLookupsLines(
  owed: SyncLookupsFromEarlierRuns | undefined,
  simulated = false,
): string[] {
  if (!owed) return [];
  const fields = owed.fields.join(', ');
  const left = (records: number): string =>
    `${records} record(s) an earlier run of this configuration left without ${fields}`;
  const lines: string[] = [];
  if (owed.set > 0) {
    lines.push(`${left(owed.set)}: ${simulated ? 'a run would set it' : 'set now'}.`);
  }
  if (owed.held > 0) {
    lines.push(
      `${left(owed.held)} ${simulated ? 'hold' : 'held'} a value by now: ` +
        `${simulated ? 'a run leaves it as it is' : 'left as it was'}.`,
    );
  }
  for (const { records, reason, refusal } of owed.kept) {
    const words = refusal !== undefined ? ` (${refusal})` : '';
    lines.push(
      `${left(records)} ${simulated ? 'would still lack it' : 'still lack it'}: ` +
        `${KEPT_WORDS[reason](words)}.`,
    );
  }
  return lines;
}

/** Whether a run left owed a lookup it could not read or set: it did not finish what it owed. */
export function owedFell(owed: SyncLookupsFromEarlierRuns | undefined): boolean {
  return (owed?.kept ?? []).some((kept) => kept.reason === 'unread' || kept.reason === 'notSet');
}

/**
 * Whether the configuration's runs left lookups owed between its orgs: its
 * next run, an insert's too, then writes over records an earlier run created,
 * and keeps first what it writes over, for its removal to give it back.
 * Without a store, nothing is owed; a store that cannot be read answers yes:
 * a backup kept for nothing costs less than a write no removal gives back.
 */
export async function owesLookups(
  store: Pick<SyncIdMapStore, 'owed'> | undefined,
  config: Pick<SyncConfig, 'id' | 'sourceOrgId' | 'targetOrgId'>,
): Promise<boolean> {
  if (!store?.owed) return false;
  try {
    const owed = await store.owed(config.id, {
      sourceOrgId: config.sourceOrgId,
      targetOrgId: config.targetOrgId,
    });
    return owed.size > 0;
  } catch {
    return true;
  }
}
