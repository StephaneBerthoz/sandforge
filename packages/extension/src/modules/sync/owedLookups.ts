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
 * a value, nor writes a lookup it could not read first: one someone sets once
 * its slice is read is told from what the update itself reads before it goes.
 */

import { idLists } from '../dataops/RecordRemoval.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { neverAnswered } from '../../core/engine/brokenCall.js';
import { limitCauseOf } from '@sandforge/shared';
import type { LookupsSet, PendingLookup, SetLookupsOptions } from './DataSync.js';
import type { LeavesToTarget } from './lateEdits.js';
import type { SyncIdMapStore, SyncLinkPair, SyncOwedLookup } from './SyncIdMap.js';
import type { SyncRunLinks } from './syncRowPreparation.js';
import type {
  SyncConfig,
  SyncLookupsFromEarlierRuns,
  SyncLookupsFromEarlierRunsKept,
  SyncObjectConfig,
  SyncObjectResult,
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
  /**
   * Set when a stop of the writer — a cancel, or a run file that took no
   * line — ended the updates: the run ends there, stopped, never a success.
   */
  stopped?: true;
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
      ...(store.replaced ? { replaced: store.replaced.bind(store) } : {}),
      ...(store.owed ? { owed: store.owed.bind(store) } : {}),
      ...(store.settleOwed ? { settleOwed: store.settleOwed.bind(store) } : {}),
      ...(store.personsLooked ? { personsLooked: store.personsLooked.bind(store) } : {}),
      ...(store.notePersonsLooked
        ? { notePersonsLooked: store.notePersonsLooked.bind(store) }
        : {}),
    };
  }
}

/**
 * `results`, with what the same run made again does of what a stop left:
 * of each lookup unset (`SyncLookupsLeftOut.runAgain`), and of the records it
 * kept from their second try (`SyncNotSentAgain.runAgain`). `keptPairs` when
 * the run's configuration keeps which record became which, so that its insert
 * copies none a second time and sets what it owes. An insert of that
 * configuration no answer came for refuses its next run until it is settled
 * (`earlierRunsOpen`), whether its call broke or its Bulk API job was never
 * read back.
 *
 * A lookup is said of the records of its own object, a record not sent again of
 * the whole run: with no pair kept, the same run inserts again whatever any
 * object of it created, or may have, no answer having come for it.
 *
 * @param createdOfNoRow - Of a Bulk API job, the records it created that no
 *   row was matched to, by object: no pair names one, a configuration's
 *   included.
 * @param unreadJobs - The objects a job of the run nothing answers writes.
 */
export function withWhatRunAgainDoes(
  results: readonly SyncObjectResult[],
  keptPairs: boolean,
  createdOfNoRow: ReadonlyMap<string, number> = new Map(),
  unreadJobs: readonly string[] = [],
): SyncObjectResult[] {
  const inserts = results.filter(({ operation }) => operation === 'insert');
  const lost = inserts.some(
    ({ objectApiName, errors }) => unreadJobs.includes(objectApiName) || errors.some(neverAnswered),
  );
  const sets = keptPairs && lost ? 'setsOnceSettled' : 'sets';
  const inserted = lost || inserts.some(({ success }) => success > 0);
  const ofTheRun =
    createdOfNoRow.size > 0 || (!keptPairs && inserted) ? ('copiesAgain' as const) : sets;
  return results.map((result) => ({
    ...result,
    ...(result.notSentAgain
      ? { notSentAgain: { ...result.notSentAgain, runAgain: ofTheRun } }
      : {}),
    ...(result.lookupsLeftOut?.some(({ reason }) => reason === 'notReached')
      ? {
          lookupsLeftOut: result.lookupsLeftOut.map((left) =>
            left.reason === 'notReached'
              ? {
                  ...left,
                  runAgain:
                    keptPairs || result.operation !== 'insert' ? sets : ('copiesAgain' as const),
                }
              : left,
          ),
        }
      : {}),
  }));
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
  | { rows: ReadonlyMap<string, Record<string, unknown>> }
  | { unread: string }
  | { stopped: true };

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

/** One lookup of a record, by its id's fifteen characters and its field in any case. */
const lookupKey = (id: string, field: string): string => `${idKey(id)}|${field.toLowerCase()}`;

/** What {@link owedUpdatesOf} makes of the owed lookups of an object, once read. */
export interface OwedUpdates {
  /** The lookups to set by an update: empty when read, the record they name copied. */
  toSet: PendingLookup[];
  /** The lookups that held a value when read: left as they are, owed no longer. */
  held: SyncOwedLookup[];
  /**
   * The lookups of records a read that answered did not return: gone from
   * the target since, or hidden from the user the run writes as. No later
   * read returns them either: owed no longer.
   */
  gone: SyncOwedLookup[];
  /** The lookups whose record the read returned without their field. */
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
  const updates: OwedUpdates = { toSet: [], held: [], gone: [], unread: [], parentNotCopied: [] };
  for (const debt of owedStanding(owed, links)) {
    const row = rows.get(idKey(debt.target));
    if (row === undefined) {
      updates.gone.push(debt);
      continue;
    }
    const value = valueOf(row, debt.field);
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
  /**
   * Say paid, in the configuration's pairs, the lookups set — `setByTheRun`,
   * which a removal of the run that gives them back empty owes again — or
   * owed no longer: found set, or their record gone.
   */
  settle?: (
    objectApiName: string,
    paid: readonly SyncOwedLookup[],
    setByTheRun: boolean,
  ) => Promise<void>;
  /** Waited on before each read: the run's pause. */
  waitIfPaused?: () => Promise<void>;
  /**
   * Whether the run is asked to pause now: a slice read while it was is
   * read again once it is resumed, before anything is written from it.
   */
  isPaused?: () => boolean;
}

/** `DataSync.setLookups`, as a run pays owed lookups with it. */
export type OwedLookupsSetter = (
  config: Pick<SyncObjectConfig, 'objectApiName' | 'batchSize'>,
  pending: readonly PendingLookup[],
  links: SyncRunLinks,
  asRead: boolean,
  options?: SetLookupsOptions,
) => Promise<LookupsSet>;

/** What paying an object's owed lookups adds up to, slice after slice. */
class OwedTally {
  readonly set: SyncOwedLookup[] = [];
  readonly held: SyncOwedLookup[] = [];
  readonly gone: SyncOwedLookup[] = [];
  readonly unread: SyncOwedLookup[] = [];
  readonly parentNotCopied: SyncOwedLookup[] = [];
  /** The records a stop kept from being read or sent. */
  notReached = 0;
  notSet = 0;
  refusal: string | undefined;
  /** The records the target's automation refused for one of its limits. */
  limit = 0;
  limitWords: string | undefined;
  stopped = false;
  /** The records refused for naming a record the target no longer holds. */
  notInTarget = 0;
  notInTargetWords: string | undefined;
  unreadWords: string | undefined;
  unsettled: string | undefined;

  constructor(
    private readonly objectApiName: string,
    private readonly owed: readonly SyncOwedLookup[],
  ) {}

  paid(): OwedLookupsPaid {
    const gone = recordsOf(this.gone);
    return {
      objectApiName: this.objectApiName,
      set: recordsOf(this.set),
      held: recordsOf(this.held),
      ...(gone > 0 ? { gone } : {}),
      kept: keptOf([
        { records: recordsOf(this.parentNotCopied), reason: 'parentNotCopied' },
        {
          records: recordsOf(this.unread),
          reason: 'unread',
          ...(this.unreadWords !== undefined ? { refusal: this.unreadWords } : {}),
        },
        {
          records: this.notInTarget,
          reason: 'notInTarget',
          ...(this.notInTargetWords !== undefined ? { refusal: this.notInTargetWords } : {}),
        },
        {
          records: this.limit,
          reason: 'limit',
          ...(this.limitWords !== undefined ? { refusal: this.limitWords } : {}),
        },
        {
          records: this.notSet,
          reason: 'notSet',
          ...(this.refusal !== undefined ? { refusal: this.refusal } : {}),
        },
        { records: this.notReached, reason: 'notReached' },
      ]),
      fields: fieldsOf(this.owed),
      ...(this.unsettled !== undefined ? { unsettled: this.unsettled } : {}),
      ...(this.stopped ? { stopped: true as const } : {}),
    };
  }
}

/** `owed`, by record, in slices of `size` records: each the update of one call. */
function slicesOf(owed: readonly SyncOwedLookup[], size: number): SyncOwedLookup[][] {
  const byRecord = new Map<string, SyncOwedLookup[]>();
  for (const debt of owed) {
    const list = byRecord.get(idKey(debt.target)) ?? [];
    list.push(debt);
    byRecord.set(idKey(debt.target), list);
  }
  const records = [...byRecord.values()];
  const slices: SyncOwedLookup[][] = [];
  for (let at = 0; at < records.length; at += size)
    slices.push(records.slice(at, at + size).flat());
  return slices;
}

/**
 * Pay the lookups the records earlier runs of the configuration created are
 * owed, object by object, once the run's writes are through: see the
 * module's comment. Slice by slice, each the records of one call of the
 * update: the pause waited for, then the slice read, then — read again if a
 * pause was asked meanwhile — written, so that nothing is written from a
 * value read before the run was paused. A read that fails, or that a cancel
 * stops, sets nothing of its slice, and the slices after it are not read:
 * every lookup of them stays owed. Never throws: a failure is said.
 */
export async function payOwedLookups(payment: OwedLookupsPayment): Promise<OwedLookupsPaid[]> {
  const paid: OwedLookupsPaid[] = [];
  for (const object of payment.objects) {
    const name = object.objectApiName;
    const owed = owedStanding(payment.owed.get(name) ?? [], payment.links);
    if (owed.length === 0) continue;
    const tally = new OwedTally(name, owed);
    const size = Math.min(
      Math.max(1, Math.floor(object.batchSize) || OWED_IDS_PER_STATEMENT),
      OWED_IDS_PER_STATEMENT,
    );
    const slices = slicesOf(owed, size);
    for (const [at, slice] of slices.entries()) {
      const rest = (): SyncOwedLookup[] => slices.slice(at).flat();
      let read: OwedValues;
      for (;;) {
        await payment.waitIfPaused?.();
        read = payment.signal?.aborted
          ? { stopped: true }
          : await readOwedValues(name, slice, payment);
        // Paused while it read: what it read may change before the run goes
        // on. A read that failed is not read again: it says why, and stays owed.
        if ('rows' in read && !payment.signal?.aborted && payment.isPaused?.() === true) continue;
        break;
      }
      // Stopped once read: nothing of what it read is written.
      if ('stopped' in read || payment.signal?.aborted) {
        tally.notReached += recordsOf(rest());
        tally.stopped = true;
        break;
      }
      if ('unread' in read) {
        tally.unread.push(...rest());
        tally.unreadWords = read.unread;
        break;
      }
      const updates = owedUpdatesOf(slice, read.rows, payment.links);
      /** Those found empty that hold a value as their update goes: left as they are. */
      const filled = new Set<string>();
      const leaves: LeavesToTarget = (row, held) => {
        const theirs = Object.keys(row).filter(
          (field) => field !== 'Id' && (valueOf(held, field) ?? '') !== '',
        );
        for (const field of theirs) filled.add(lookupKey(String(row['Id']), field));
        return theirs;
      };
      const outcome =
        updates.toSet.length > 0
          ? // Each row once: sent again after a lock, a limit or a failed call,
            // a lookup went over a value set meanwhile. What the target
            // refused stays owed, and the next run reads it before it sets it.
            await payment.setLookups(object, updates.toSet, payment.links, false, {
              sendOnce: true,
              owed: true,
              leaves,
            })
          : undefined;
      const unset = new Set(
        (outcome?.unsetLookups ?? []).map(({ id, field }) => lookupKey(id, field)),
      );
      const set = updates.toSet
        .filter(({ id, field }) => !unset.has(lookupKey(id, field)))
        .map(({ id, field, parent }) => ({ target: id, field, parent }));
      for (const debt of slice) {
        if (filled.has(lookupKey(debt.target, debt.field))) updates.held.push(debt);
      }
      tally.set.push(...set);
      tally.held.push(...updates.held);
      tally.gone.push(...updates.gone);
      tally.unread.push(...updates.unread);
      tally.parentNotCopied.push(...updates.parentNotCopied);
      for (const entry of outcome?.leftOut ?? []) {
        if (entry.reason === 'notReached') tally.notReached += entry.records;
        else if (entry.reason === 'notInTarget') {
          // The copy of the record it names is gone from the target: no
          // update sets it until a run copies that record again.
          tally.notInTarget += entry.records;
          tally.notInTargetWords ??= entry.refusal;
        } else if (entry.refusal !== undefined && limitCauseOf([entry.refusal]) !== undefined) {
          // Refused at the size the slice went at, which the object's batch
          // size sets: sent once, the slice is refused again by the next run
          // until that size is lowered.
          tally.limit += entry.records;
          tally.limitWords ??= entry.refusal;
        } else {
          tally.notSet += entry.records;
          tally.refusal ??= entry.refusal;
        }
      }
      if (payment.settle) {
        for (const [paidNow, setByTheRun] of [
          [set, true],
          [[...updates.held, ...updates.gone], false],
        ] as const) {
          if (paidNow.length === 0) continue;
          try {
            await payment.settle(name, paidNow, setByTheRun);
          } catch (err: unknown) {
            tally.unsettled ??= err instanceof Error ? err.message : String(err);
          }
        }
      }
      // The update stopped by a cancel: what it did not send, counted
      // above, and the slices after it stay owed.
      if (outcome?.cancelled === true) {
        tally.notReached += recordsOf(slices.slice(at + 1).flat());
        tally.stopped = true;
        break;
      }
    }
    paid.push(tally.paid());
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
    const gone = recordsOf(updates.gone);
    would.push({
      objectApiName: name,
      set: recordsOf(updates.toSet),
      held: recordsOf(updates.held),
      ...(gone > 0 ? { gone } : {}),
      kept: keptOf([
        { records: recordsOf(updates.parentNotCopied), reason: 'parentNotCopied' },
        { records: recordsOf(updates.unread), reason: 'unread' },
      ]),
      fields: fieldsOf(owed),
    });
  }
  return would;
}

/**
 * How many records a run may update to set the lookups earlier runs left
 * owed, by object: what its write gate counts beside what the run copies.
 * Read in the target as {@link simulateOwedLookups} reads them, before the
 * run wrote anything: those empty whose record named has a copy, or is of an
 * object the run creates records of (`mayCome`). At most, so: one the run
 * turns out not to copy leaves its lookup owed. Those that cannot be read are
 * counted whole, rather than taken for none.
 */
export async function owedAtTheGate(
  input: OwedLookupsRead & {
    owed: ReadonlyMap<string, readonly SyncOwedLookup[]>;
    objects: ReadonlyArray<Pick<SyncObjectConfig, 'objectApiName'>>;
    links: { targetOf(sourceId: string): string | undefined };
    /** Whether the run creates records of an object that `field` of `objectApiName` names. */
    mayCome: (objectApiName: string, field: string) => boolean;
  },
): Promise<Map<string, number>> {
  const counted = new Map<string, number>();
  for (const { objectApiName: name } of input.objects) {
    const owed = owedStanding(input.owed.get(name) ?? [], input.links);
    if (owed.length === 0) continue;
    const read = await readOwedValues(name, owed, input);
    if ('stopped' in read) break;
    if ('unread' in read) {
      counted.set(name, recordsOf(owed));
      continue;
    }
    const { toSet, parentNotCopied } = owedUpdatesOf(owed, read.rows, input.links);
    const coming = parentNotCopied.filter(({ field }) => input.mayCome(name, field));
    const records = recordsOf([...toSet, ...coming]);
    if (records > 0) counted.set(name, records);
  }
  return counted;
}

/** Why records are still owed a lookup, and what makes it set, as a line says it. */
const KEPT_WORDS: Readonly<Record<OwedKeptReason, (refusal: string) => string>> = {
  parentNotCopied: () =>
    'the record it names has no copy in the target yet: a run that copies it sets it, ' +
    'or set it by hand and the next run leaves it as it is',
  unread: (refusal) =>
    `it could not be read in the target${refusal}, so nothing was set; it stays owed until ` +
    'a run can read it',
  limit: (refusal) =>
    `the target's automation refused the update for one of its limits${refusal}; lower the ` +
    "object's batch size, and the next run sets it a smaller call at a time",
  notInTarget: (refusal) =>
    `the target refused it${refusal}: the copy of the record it names is no longer there; a run ` +
    'that copies that record again sets it, or set it by hand and the next run leaves it as it is',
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
  if ((owed.gone ?? 0) > 0) {
    lines.push(
      `${left(owed.gone ?? 0)} ${simulated ? 'are' : 'were'} no longer in the target, or hidden ` +
        `from the user the run writes as: ${simulated ? 'a run owes it' : 'owed it'} no longer.`,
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
  return (owed?.kept ?? []).some(
    (kept) => kept.reason === 'unread' || kept.reason === 'notSet' || kept.reason === 'limit',
  );
}

/**
 * Whether the configuration's runs left lookups owed between its orgs: its
 * next run, an insert's too, then writes over records an earlier run created,
 * and keeps first what it writes over, for its removal to give it back.
 * Without a store, nothing is owed; a store that cannot be read answers yes:
 * a backup kept for nothing costs less than a write no removal gives back.
 *
 * So does a target with person accounts whose records earlier runs wrote were
 * not looked at yet (`personLookupsLeftEmpty`): the run may owe them a lookup.
 *
 * @param targetHasPersonAccounts - Asked only of a configuration that has such records.
 */
export async function owesLookups(
  store: Pick<SyncIdMapStore, 'owed' | 'load' | 'personsLooked'> | undefined,
  config: Pick<SyncConfig, 'id' | 'sourceOrgId' | 'targetOrgId' | 'objects'>,
  targetHasPersonAccounts: () => Promise<boolean>,
): Promise<boolean> {
  if (!store?.owed) return false;
  try {
    const orgs = { sourceOrgId: config.sourceOrgId, targetOrgId: config.targetOrgId };
    if ((await store.owed(config.id, orgs)).size > 0) return true;
    const looked = await store.personsLooked?.(config.id, orgs);
    if (!looked || config.objects.every((o) => looked.has(o.objectApiName.toLowerCase()))) {
      return false;
    }
    const pairs = await store.load(config.id, orgs);
    return pairs !== null && pairs.size > 0 && (await targetHasPersonAccounts());
  } catch {
    return true;
  }
}
