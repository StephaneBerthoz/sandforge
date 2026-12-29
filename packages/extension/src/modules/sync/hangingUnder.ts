/**
 * What still hangs, in the target, from the records a delta run would delete
 * there because the source deleted them: the platform deletes it with them.
 *
 * A record of any object of the run may: one its filter leaves out or only the
 * target holds, which the run never reads; one the source moved whose lookup
 * the run does not write, or a conflict left to the target; one the run was to
 * delete and kept, for what hangs from it in turn or because the target
 * refused it. The run asks the target, once it wrote everything, by lookup,
 * so that the records with nothing under them go, and the others stay and are
 * said. The records the platform makes with the one they hang from
 * (`madeWithItsParent`) hold nothing back.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { fieldsOfMadeWithItsParent, madeWithItsParent } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { FORGE_QUERY_MAX_RECORDS } from '../forge/queryAllPages.js';
import { lookupsNotHeld } from './lookupsNotHeld.js';
import { simulationKey } from './SyncSimulation.js';
import type { SyncRunLinks } from './syncRowPreparation.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** Parents asked about in one statement. */
const PARENTS_PER_STATEMENT = 200;

/** One statement to ask: the parents it names, and the id its rows come after, by id, when it is not their first. */
interface AskedOf {
  parents: readonly string[];
  after?: string;
}

/** The part of an id both of its forms share. */
const idKey = (id: string): string => id.slice(0, 15);

/**
 * What a dry run found the run would do with the records of an object before
 * its deletions: read in the target as it is now, a contact the run is about
 * to move to another account still hangs from the first.
 */
export interface SettledBeforeDeletions {
  /** The field the run finds a record of the target by, or null when it finds it by its id. */
  keyField: string | null;
  /** Whether that field tells two keys apart by their case. */
  byCase: boolean;
  /** The row the run writes of each record, by its key (`simulationKey`) or its id. */
  writes: Map<string, Record<string, unknown>>;
  /** The records of the target it deletes, by id. */
  deletes: Set<string>;
}

/**
 * A lookup of a row the run sends without it, and sets by an update once the
 * record it names is written (`DataSync.setLookups`): one at a row of the same
 * write, or at an object a cycle of lookups has written after.
 */
export interface LookupSetLater {
  row: Record<string, unknown>;
  field: string;
  /** The record of the source it names. */
  parent: string;
  /** Whether it goes as read when the run has no copy of that record: one of another object. */
  asRead: boolean;
}

/** A key of {@link SettledBeforeDeletions.writes}: a value of the field, or an id. */
const settledKey = (
  { keyField, byCase }: Pick<SettledBeforeDeletions, 'keyField' | 'byCase'>,
  value: unknown,
): string | null =>
  keyField === null && typeof value === 'string' ? idKey(value) : simulationKey(value, byCase);

/**
 * What a dry run gathers of each object for the deletions the run would make,
 * which it counts once every object is read: whether a record is deleted
 * hangs on what the run does with the objects after it.
 */
export class DeletionsSimulated {
  readonly settled = new Map<string, SettledBeforeDeletions>();
  /** Per object, the records of the target the source's deletions name. */
  readonly named = new Map<string, readonly string[]>();
  /** The objects whose read stopped at a bound, by whether a higher one reads more. */
  readonly cut = new Map<string, 'cut' | 'cutAtMost'>();
  /** Per object, the lookups some of its records would go without. */
  readonly without = new Map<string, Set<string>>();
  /** Per object, the lookups set once the records they name are written. */
  private readonly later = new Map<string, readonly LookupSetLater[]>();

  /** Note the records of the target the run would delete of an object. */
  names(objectApiName: string, ids: readonly string[]): void {
    this.named.set(objectApiName, ids);
    ids.forEach((id) => this.of(objectApiName).deletes.add(idKey(id)));
  }

  /**
   * Note the records the run would write of an object, each with the row it
   * sends, and the lookups of those rows it sets later.
   *
   * @param keyField - The field they match on; null when `key` is the
   *   target's id.
   * @param byCase - Whether that field tells two keys apart by their case.
   */
  writes(
    objectApiName: string,
    keyField: string | null,
    rows: ReadonlyArray<{ key: unknown; row: Record<string, unknown> }>,
    byCase = false,
    later: readonly LookupSetLater[] = [],
  ): void {
    this.later.set(objectApiName, later);
    const settled = this.of(objectApiName);
    settled.keyField = keyField;
    settled.byCase = byCase;
    for (const { key, row } of rows) {
      const as = settledKey(settled, key);
      if (as !== null) settled.writes.set(as, row);
    }
  }

  /** Note the lookups some records of an object would go without. */
  goesWithout(objectApiName: string, fields: Iterable<string>): void {
    const without = this.without.get(objectApiName) ?? new Set<string>();
    for (const field of fields) without.add(field);
    this.without.set(objectApiName, without);
  }

  /**
   * Give the rows noted the lookups the run sets later, as its update sets
   * them, once every object is read: at the copy of the record named, or as
   * read where the run has none and the target holds that record. The others
   * stay unset, noted among those their object goes without.
   */
  async setLater(
    links: Pick<SyncRunLinks, 'targetOf' | 'refusedObjectOf'>,
    { describe, query, signal }: Pick<HangingInput, 'describe' | 'query' | 'signal'>,
  ): Promise<void> {
    for (const [objectApiName, lookups] of this.later) {
      /** By row, those sent as read: the target refuses them together. */
      const read = new Map<Record<string, unknown>, Record<string, unknown>>();
      for (const { row, field, parent, asRead } of lookups) {
        const copy = links.targetOf(parent);
        if (copy !== undefined) row[field] = copy;
        else if (asRead && links.refusedObjectOf(parent) === undefined) {
          read.set(row, { ...read.get(row), [field]: parent });
        } else this.goesWithout(objectApiName, [field]);
      }
      if (read.size === 0) continue;
      const rows = [...read];
      const target = (await describe?.(objectApiName).catch(() => null)) ?? null;
      const { lacking } = query
        ? await lookupsNotHeld({
            writes: rows.map((_, at) => at),
            payloads: rows.map(([, sent]) => sent),
            settled: [],
            target,
            query,
            ...(signal ? { signal } : {}),
          })
        : { lacking: new Map<number, string[]>() };
      rows.forEach(([row, sent], at) => {
        if (lacking.has(at)) this.goesWithout(objectApiName, Object.keys(sent));
        else Object.assign(row, sent);
      });
    }
  }

  private of(objectApiName: string): SettledBeforeDeletions {
    const held = this.settled.get(objectApiName);
    if (held) return held;
    const settled = {
      keyField: null,
      byCase: false,
      writes: new Map(),
      deletes: new Set<string>(),
    };
    this.settled.set(objectApiName, settled);
    return settled;
  }
}

/** What {@link stillHanging} reads. */
export interface HangingInput {
  /** The object deleted from, and the records of the target to delete. */
  objectApiName: string;
  ids: readonly string[];
  /** The objects of the run. */
  objects: readonly SyncObjectConfig[];
  /**
   * Per object, the records the run was to delete and did not, for what hangs
   * from them or because the target refused it, by {@link keptKeys}.
   */
  kept: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Per object, the records to delete that wait to go with the one they hang
   * from, by the same keys (`DeletionsCarried`): they hold nothing back.
   */
  along?: ReadonlyMap<string, ReadonlySet<string>>;
  describe?: (objectApiName: string) => Promise<TargetWriteFields>;
  query?: (soql: string) => Promise<readonly unknown[]>;
  /** Of a dry run, per object: see {@link SettledBeforeDeletions}. Absent for a run, which wrote. */
  settled?: ReadonlyMap<string, SettledBeforeDeletions>;
  signal?: AbortSignal;
}

/**
 * The objects `names` in the order their deletions go: those whose records the
 * platform deletes with another's before that one, the last written first
 * otherwise. The order they were written in alone does not tell: in a cycle
 * of lookups the contacts may be written before their accounts, whose
 * deletions then found contacts still to delete under them.
 *
 * @param names - In the order the run writes them.
 */
export async function deletionOrder(
  names: readonly string[],
  describe: HangingInput['describe'],
): Promise<string[]> {
  const takes = new Map<string, readonly string[]>();
  for (const name of names) {
    const lookups = await describe?.(name).then(
      ({ deletedWith }) => deletedWith,
      () => undefined,
    );
    takes.set(
      name,
      [...(lookups ?? [])].map((lookup) => lookup.slice(0, lookup.indexOf('.'))),
    );
  }
  const lastFirst = [...names].reverse();
  const ordered: string[] = [];
  const met = new Set<string>();
  const place = (name: string): void => {
    if (met.has(name)) return;
    met.add(name);
    lastFirst.filter((other) => takes.get(name)?.includes(other)).forEach(place);
    ordered.push(name);
  };
  lastFirst.forEach(place);
  return ordered;
}

/** The records a run keeps, and what it says of them. */
export interface StillHanging {
  /** Whether the record is kept. */
  holds: (id: string) => boolean;
  /** The sentence, when it keeps any. */
  said?: string;
}

/** Ids as {@link HangingInput.kept} holds them. */
export const keptKeys = (ids: readonly string[]): ReadonlySet<string> => new Set(ids.map(idKey));

/** Why an object keeps a parent, as the sentence says it. */
type Because = 'left' | 'kept' | 'unread';

/** What an object of the run holds back, by why. */
interface HeldBy {
  because: Because;
  objectApiName: string;
  /** Of `left` and `kept`, its records; of `unread`, why the target did not say. */
  count: number;
  cause?: string;
  /** Of `left`: whether the object has a filter, which may leave them out. */
  filtered?: boolean;
}

/** What each reason says, and what gets the deletion through. */
const SAID: Readonly<Record<Because, (held: HeldBy) => { found: string; wayOut: string }>> = {
  // What the target holds does not say which of them it is: a record the
  // filter keeps may be one whose lookup a conflict left to the target.
  left: ({ objectApiName, count, filtered }) => ({
    found:
      `${count} record(s) of ${objectApiName} still hang from them there and would be deleted ` +
      `with them. ${filtered ? `The filter of ${objectApiName} leaves them out, only` : 'Only'} ` +
      'the target holds them, someone moved them there, or the run does not write that lookup ' +
      'or leaves it to the target',
    wayOut:
      `move or delete those records of ${objectApiName} there` +
      (filtered ? `, or widen the filter of ${objectApiName} so that the run reads them` : ''),
  }),
  kept: ({ objectApiName, count }) => ({
    found:
      `${count} record(s) of ${objectApiName} the run keeps in the target still hang from ` +
      'them there and would be deleted with them',
    wayOut: `settle what the lines of ${objectApiName} say of those it keeps`,
  }),
  unread: ({ objectApiName, cause }) => ({
    found:
      `the target did not say which records of ${objectApiName} hang from them there` +
      (cause === undefined ? '' : ` (${cause})`),
    wayOut: `give the user the run writes as access to ${objectApiName} there`,
  }),
};

/**
 * The lookups of `child` whose record the platform deletes with one of
 * `parent`, or why they cannot be told: those the parent's describe marks so,
 * every one naming it where that describe does not say. A lookup the platform
 * empties instead holds nothing back: the source emptied it as well.
 *
 * @returns With them, the names of the fields of `child`.
 */
async function lookupsTaken(
  child: string,
  parent: string,
  describe: NonNullable<HangingInput['describe']>,
): Promise<{ lookups: string[]; named: ReadonlySet<string> } | { cause: string }> {
  let fields: TargetWriteFields['fields'];
  try {
    ({ fields } = await describe(child));
  } catch (err: unknown) {
    return { cause: extractErrorMessage(err) };
  }
  if (!fields) return { cause: 'its describe names no field' };
  const named = new Set(fields.map((f) => f.name));
  const naming = fields.filter((field) => field.referenceTo?.includes(parent)).map((f) => f.name);
  if (naming.length === 0) return { lookups: [], named };
  const taken = await describe(parent).then(
    (described) => described.deletedWith,
    () => undefined,
  );
  return { lookups: taken ? naming.filter((f) => taken.has(`${child}.${f}`)) : naming, named };
}

/** Why the target did not say what hangs there, of a run given no way to ask it. */
const NOT_ASKED = 'it was not asked';

/**
 * Which of the target records `ids` the run keeps, and why: those a record of
 * the run's objects still hangs from, itself not one to delete. A read the
 * target refuses keeps every record it was asked about.
 */
export async function stillHanging(input: HangingInput): Promise<StillHanging> {
  const { objectApiName, ids, objects, kept, along, describe, query, settled, signal } = input;
  if (ids.length === 0) return { holds: () => false };
  const held = new Set<string>();
  const by: HeldBy[] = [];
  const toDelete = new Set(ids.map(idKey));
  /** Of the object deleted from, the records to delete that hang from another of them. */
  const together: Array<{ id: string; parent: string }> = [];

  // The object itself last: a record of it kept for what hangs from it keeps
  // the one it hangs from in turn.
  const children = [
    ...objects.filter((object) => object.objectApiName !== objectApiName),
    ...objects.filter((object) => object.objectApiName === objectApiName),
  ];
  for (const { objectApiName: name, where } of children) {
    const told = describe
      ? await lookupsTaken(name, objectApiName, describe)
      : { cause: NOT_ASKED };
    if ('cause' in told || (told.lookups.length > 0 && !query)) {
      const cause = 'cause' in told ? told.cause : NOT_ASKED;
      ids.forEach((id) => held.add(idKey(id)));
      by.push({ because: 'unread', objectApiName: name, count: 0, cause });
      continue;
    }
    const of = settled?.get(name);
    const own = fieldsOfMadeWithItsParent(name).filter((field) => told.named.has(field));
    const found = { left: new Set<string>(), kept: new Set<string>() };
    let cause: string | undefined;
    for (const field of told.lookups) {
      const lookup = assertSoqlIdentifier(field);
      const columns = [...new Set(['Id', lookup, ...(of?.keyField ? [of.keyField] : []), ...own])];
      const asked = Array.from(
        { length: Math.ceil(ids.length / PARENTS_PER_STATEMENT) },
        (_, at): AskedOf => ({
          parents: ids.slice(at * PARENTS_PER_STATEMENT, (at + 1) * PARENTS_PER_STATEMENT),
        }),
      );
      for (let next = asked.shift(); next; next = asked.shift()) {
        const { parents, after } = next;
        if (signal?.aborted) return { holds: () => true };
        let rows: readonly unknown[];
        try {
          rows = await (query as NonNullable<HangingInput['query']>)(
            `SELECT ${columns.map((c) => assertSoqlIdentifier(c)).join(', ')} ` +
              `FROM ${assertSoqlIdentifier(name)} WHERE ${lookup} IN (${idLists(parents, parents.length)[0]})` +
              (after === undefined ? '' : `${after && ` AND Id > '${after}'`} ORDER BY Id`),
          );
        } catch (err: unknown) {
          cause = extractErrorMessage(err);
          for (const parent of parents) held.add(idKey(parent));
          continue;
        }
        // At the most a read returns, those of some parents may be past it.
        const filled = rows.length >= FORGE_QUERY_MAX_RECORDS;
        if (filled && parents.length > 1) {
          const half = Math.ceil(parents.length / 2);
          asked.unshift({ parents: parents.slice(0, half) }, { parents: parents.slice(half) });
          continue;
        }
        for (const row of rows as ReadonlyArray<Record<string, unknown>>) {
          const [id, parent] = [row['Id'], row[lookup]];
          if (typeof id !== 'string' || typeof parent !== 'string') continue;
          if (name === objectApiName && toDelete.has(idKey(id))) {
            together.push({ id, parent });
            continue;
          }
          const isKept = kept.get(name)?.has(idKey(id)) === true;
          if (!isKept && along?.get(name)?.has(idKey(id))) continue;
          if (!isKept && madeWithItsParent(name, row)) continue;
          if (!isKept && of && goesBefore(of, row, id, lookup)) continue;
          held.add(idKey(parent));
          found[isKept ? 'kept' : 'left'].add(id);
        }
        // One of them alone: what a read left out may hold it, where nothing
        // read so far does. Read again by id, from the first.
        if (filled && !held.has(idKey(parents[0]))) {
          const last = after === undefined ? '' : (rows.at(-1) as Record<string, unknown>)['Id'];
          if (typeof last === 'string') asked.unshift({ parents, after: last });
        }
      }
    }
    if (name === objectApiName) {
      let grown = true;
      while (grown) {
        grown = false;
        for (const { id, parent } of together) {
          if (!held.has(idKey(id)) || found.kept.has(id)) continue;
          held.add(idKey(parent));
          found.kept.add(id);
          grown = true;
        }
      }
    }
    if (found.left.size > 0) {
      by.push({
        because: 'left',
        objectApiName: name,
        count: found.left.size,
        filtered: Boolean(where?.trim()),
      });
    }
    if (found.kept.size > 0) {
      by.push({ because: 'kept', objectApiName: name, count: found.kept.size });
    }
    if (cause !== undefined) by.push({ because: 'unread', objectApiName: name, count: 0, cause });
  }
  const count = ids.filter((id) => held.has(idKey(id))).length;
  return {
    holds: (id) => held.has(idKey(id)),
    ...(count > 0 ? { said: hangingWords(count, objectApiName, by) } : {}),
  };
}

/** Whether a dry run found the record deleted, or moved off the one this lookup names, before the deletions. */
function goesBefore(
  settled: SettledBeforeDeletions,
  row: Record<string, unknown>,
  id: string,
  lookup: string,
): boolean {
  if (settled.deletes.has(idKey(id))) return true;
  const key = settledKey(settled, settled.keyField === null ? id : row[settled.keyField]);
  const written = key === null ? undefined : settled.writes.get(key);
  if (!written || !(lookup in written)) return false;
  const [to, from] = [written[lookup], row[lookup]];
  return !(typeof to === 'string' && typeof from === 'string' && idKey(to) === idKey(from));
}

/** What a run says of `count` records of `objectApiName` it keeps for what `by` found. */
export function hangingWords(count: number, objectApiName: string, by: readonly HeldBy[]): string {
  const said = by.map((held) => SAID[held.because](held));
  const wayOut = said.map((each) => each.wayOut).join('; ');
  return (
    `${count} record(s) of ${objectApiName} the source deleted are kept in the target: ` +
    `${said.map(({ found }) => found).join('; ')}. ` +
    `${wayOut.charAt(0).toUpperCase()}${wayOut.slice(1)}; or delete those records of ` +
    `${objectApiName} there by hand, with what hangs from them: each run looks for them again ` +
    'until then.'
  );
}
