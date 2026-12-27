/**
 * What still hangs, in the target, from the records a delta run would delete
 * there because the source deleted them: the platform deletes it with them.
 *
 * Two kinds of records the run does not carry stay under a record it deletes.
 * Those a filter leaves out of an object of the run, or only the target holds
 * — the run never reads them, so it neither moves nor deletes them; and those
 * of an object the run was to delete and kept, for what hangs from them in
 * turn. Asked of the target by lookup, so that the records with none of them
 * under go, and the others stay and are said.
 */

import type { SyncObjectConfig } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { simulationKey } from './SyncSimulation.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** Parents asked about in one statement. */
const PARENTS_PER_STATEMENT = 200;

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
  /** The lookups the run writes on each record, by its key (`simulationKey`) or its id. */
  writes: Map<string, ReadonlySet<string>>;
  /** The records of the target it deletes, by id. */
  deletes: Set<string>;
}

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
  readonly without = new Map<string, ReadonlySet<string>>();

  /** Note the records of the target the run would delete of an object. */
  names(objectApiName: string, ids: readonly string[]): void {
    this.named.set(objectApiName, ids);
    ids.forEach((id) => this.of(objectApiName).deletes.add(idKey(id)));
  }

  /**
   * Note the records the run would write of an object, each with the fields
   * it sends.
   *
   * @param keyField - The field they match on; null when `key` is the
   *   target's id.
   */
  writes(
    objectApiName: string,
    keyField: string | null,
    rows: ReadonlyArray<{ key: unknown; fields: readonly string[] }>,
  ): void {
    const settled = this.of(objectApiName);
    settled.keyField = keyField;
    for (const { key, fields } of rows) {
      const as = keyField === null && typeof key === 'string' ? idKey(key) : simulationKey(key);
      if (as !== null) settled.writes.set(as, new Set(fields));
    }
  }

  private of(objectApiName: string): SettledBeforeDeletions {
    const held = this.settled.get(objectApiName);
    if (held) return held;
    const settled = { keyField: null, writes: new Map(), deletes: new Set<string>() };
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
  /** Per object, the records the run was to delete and kept, by {@link keptKeys}. */
  kept: ReadonlyMap<string, ReadonlySet<string>>;
  describe?: (objectApiName: string) => Promise<TargetWriteFields>;
  query?: (soql: string) => Promise<readonly unknown[]>;
  /** Of a dry run, per object: see {@link SettledBeforeDeletions}. Absent for a run, which wrote. */
  settled?: ReadonlyMap<string, SettledBeforeDeletions>;
  signal?: AbortSignal;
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
type Because = 'filter' | 'kept' | 'unread';

/** What an object of the run holds back, by why. */
interface HeldBy {
  because: Because;
  objectApiName: string;
  /** Of `filter` and `kept`, its records; of `unread`, why the target did not say. */
  count: number;
  cause?: string;
}

/** What each reason says, and what gets the deletion through. */
const SAID: Readonly<Record<Because, (held: HeldBy) => { found: string; wayOut: string }>> = {
  filter: ({ objectApiName, count }) => ({
    found:
      `${count} record(s) of ${objectApiName} the run does not carry, which its filter leaves ` +
      'out or only the target holds, still hang from them there and would be deleted with them',
    wayOut: `or widen the filter of ${objectApiName} so that the run reads what hangs from them`,
  }),
  kept: ({ objectApiName, count }) => ({
    found:
      `${count} record(s) of ${objectApiName} the run keeps in the target still hang from ` +
      'them there and would be deleted with them',
    wayOut: `or settle what the lines of ${objectApiName} say of those it keeps`,
  }),
  unread: ({ objectApiName, cause }) => ({
    found:
      `the target did not say which records of ${objectApiName} hang from them there` +
      (cause === undefined ? '' : ` (${cause})`),
    wayOut: `or give the user the run writes as access to ${objectApiName} there`,
  }),
};

/** An object some records of which may hang from those to delete. */
interface Child {
  objectApiName: string;
  /** Of an object looked at for the records kept in it alone, those records. */
  only?: ReadonlySet<string>;
}

/**
 * The lookups of `child` whose record the platform deletes with one of
 * `parent`, or why they cannot be told: those the parent's describe marks so,
 * every one naming it where that describe does not say. A lookup the platform
 * empties instead holds nothing back: the source emptied it as well.
 */
async function lookupsTaken(
  child: string,
  parent: string,
  describe: NonNullable<HangingInput['describe']>,
): Promise<{ lookups: string[] } | { cause: string }> {
  let fields: TargetWriteFields['fields'];
  try {
    ({ fields } = await describe(child));
  } catch (err: unknown) {
    return { cause: extractErrorMessage(err) };
  }
  if (!fields) return { cause: 'its describe names no field' };
  const naming = fields.filter((field) => field.referenceTo?.includes(parent)).map((f) => f.name);
  if (naming.length === 0) return { lookups: [] };
  const taken = await describe(parent).then(
    (described) => described.deletedWith,
    () => undefined,
  );
  return { lookups: taken ? naming.filter((f) => taken.has(`${child}.${f}`)) : naming };
}

/**
 * Which of the target records `ids` the run keeps, and why: those a record of
 * the run's objects it does not carry still hangs from. A read the target
 * refuses keeps every record it was asked about.
 */
export async function stillHanging(input: HangingInput): Promise<StillHanging> {
  const { objectApiName, ids, objects, kept, describe, query, settled, signal } = input;
  const children = new Map<string, Child>();
  for (const { objectApiName: name, where } of objects) {
    if (name === objectApiName) continue;
    const only = kept.get(name);
    if (where?.trim()) children.set(name, { objectApiName: name });
    else if (only && only.size > 0) children.set(name, { objectApiName: name, only });
  }
  const held = new Set<string>();
  const by: HeldBy[] = [];
  if (ids.length === 0) return { holds: () => false };

  for (const child of children.values()) {
    const name = child.objectApiName;
    const told =
      describe && query
        ? await lookupsTaken(name, objectApiName, describe)
        : { cause: 'it was not asked' };
    if ('cause' in told) {
      ids.forEach((id) => held.add(idKey(id)));
      by.push({ because: 'unread', objectApiName: name, count: 0, cause: told.cause });
      continue;
    }
    const of = settled?.get(name);
    const found = { filter: new Set<string>(), kept: new Set<string>() };
    let cause: string | undefined;
    for (const field of told.lookups) {
      const lookup = assertSoqlIdentifier(field);
      const columns = [...new Set(['Id', lookup, ...(of?.keyField ? [of.keyField] : [])])];
      for (const [at, list] of idLists(ids, PARENTS_PER_STATEMENT).entries()) {
        if (signal?.aborted) return { holds: () => true };
        let rows: readonly unknown[];
        try {
          rows = await (query as NonNullable<HangingInput['query']>)(
            `SELECT ${columns.map((c) => assertSoqlIdentifier(c)).join(', ')} ` +
              `FROM ${assertSoqlIdentifier(name)} WHERE ${lookup} IN (${list})`,
          );
        } catch (err: unknown) {
          cause = extractErrorMessage(err);
          const from = at * PARENTS_PER_STATEMENT;
          for (const id of ids.slice(from, from + PARENTS_PER_STATEMENT)) held.add(idKey(id));
          continue;
        }
        for (const row of rows as ReadonlyArray<Record<string, unknown>>) {
          const [id, parent] = [row['Id'], row[lookup]];
          if (typeof id !== 'string' || typeof parent !== 'string') continue;
          const isKept = kept.get(name)?.has(idKey(id)) === true;
          if (child.only && !isKept) continue;
          if (!isKept && of && goesBefore(of, row, id, lookup)) continue;
          held.add(idKey(parent));
          found[isKept ? 'kept' : 'filter'].add(id);
        }
      }
    }
    for (const because of ['filter', 'kept'] as const) {
      const count = found[because].size;
      if (count > 0) by.push({ because, objectApiName: name, count });
    }
    if (cause !== undefined) by.push({ because: 'unread', objectApiName: name, count: 0, cause });
  }
  const count = ids.filter((id) => held.has(idKey(id))).length;
  return {
    holds: (id) => held.has(idKey(id)),
    ...(count > 0 ? { said: hangingWords(count, objectApiName, by) } : {}),
  };
}

/** Whether a dry run found the record deleted, or written with this lookup, before the deletions. */
function goesBefore(
  settled: SettledBeforeDeletions,
  row: Record<string, unknown>,
  id: string,
  lookup: string,
): boolean {
  if (settled.deletes.has(idKey(id))) return true;
  const key = settled.keyField === null ? idKey(id) : simulationKey(row[settled.keyField]);
  return key !== null && settled.writes.get(key)?.has(lookup) === true;
}

/** What a run says of `count` records of `objectApiName` it keeps for what `by` found. */
function hangingWords(count: number, objectApiName: string, by: readonly HeldBy[]): string {
  const said = by.map((held) => SAID[held.because](held));
  return (
    `${count} record(s) of ${objectApiName} the source deleted are kept in the target: ` +
    `${said.map(({ found }) => found).join('; ')}. Delete those records of ${objectApiName} ` +
    `there by hand, ${said.map(({ wayOut }) => wayOut).join(', ')}: each run looks for them ` +
    'again until then.'
  );
}
