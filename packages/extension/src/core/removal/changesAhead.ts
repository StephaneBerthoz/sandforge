/**
 * What someone changed in the records a pass has yet to delete, read before
 * the deletes that come first date them anew.
 *
 * A delete signs more records than it takes. The org dates anew, as the user
 * that deletes, what a record hung from — a line its opportunity, an
 * opportunity the account that sums it — and the records whose lookup to it
 * the delete clears. Read at their own turn, those name the pass's own user as
 * the last to have changed them: what a colleague had typed in one of them
 * before was taken for the pass's own doing, and went with it unsaid.
 *
 * So each delete also asks who last changed the records it may date anew among
 * those still to go ({@link datedAnewBy}), and what someone else changed of
 * them is kept here until their own turn, whoever the org names from then on.
 * Most of it is read with the dates of the records deleted, in the same
 * request: what they hang from through their lookups, as far up as the platform
 * sums records, and the records of their own object that name one of them. The
 * rest is read by the date of its changes, a request for each object: one of
 * another object whose lookup the delete clears, or that sums what goes along
 * with the records deleted.
 *
 * Not read: what a record names by a lookup to several objects, a task or a
 * note above all. The org dates no record for those; a trigger or a flow of
 * its own that writes to one as they go signs it, and hides what someone had
 * changed there.
 *
 * A record brought back signs what its delete does, and one written what it
 * hangs from: an act that does either before its deletes reads the same first,
 * and keeps it here (`modules/forge/changedMeanwhile.ts`).
 */

import type { ChangeOfARecord } from './changedBetweenJobs.js';
import { relationOf, SUMMED_THROUGH, tiesIn, type Ties } from './recordTies.js';

/** How far above a record its delete dates others: a line, its quote or its opportunity, the account of that. */
export const LEVELS_DATED = 3;

/** The relations one statement follows at most: more would not hold in its address beside 200 ids, twice. */
const RELATIONS_READ = 20;

/** Beside what sums them, what the org dates anew as one of them goes with another record: seen live of a contact role. */
export const DATED_THROUGH: Readonly<Record<string, readonly string[]>> = {
  ...SUMMED_THROUGH,
  OpportunityContactRole: ['OpportunityId'],
};

/** Of each object a pass deletes from, the records it has yet to delete. */
export type RecordsToGo = ReadonlyMap<string, number>;

/** What a pass keeps of what someone changed in the records it, or another it shares this with, has yet to delete. */
export class ChangesAhead {
  private readonly passes: Array<() => RecordsToGo> = [];
  private readonly changes = new Map<string, ChangeOfARecord[]>();
  private readonly unread = new Map<string, string>();

  /** Tell what a pass has yet to delete, asked before each of its deletes. */
  deletes(toGo: () => RecordsToGo): void {
    this.passes.push(toGo);
  }

  /** What is still to go, by object, the records of the delete about to go among it. */
  toGo(): RecordsToGo {
    const all = new Map<string, number>();
    for (const pass of this.passes) {
      for (const [objectApiName, records] of pass()) {
        if (records > 0) all.set(objectApiName, (all.get(objectApiName) ?? 0) + records);
      }
    }
    return all;
  }

  /** Keep a change of the record `key`, the first fifteen characters of its id. */
  keep(key: string, change: ChangeOfARecord): void {
    const kept = this.changes.get(key) ?? [];
    if (kept.some(({ at, by }) => at === change.at && by === change.by)) return;
    this.changes.set(key, [...kept, change]);
  }

  /** What was seen changed of the record `key`, whose it is still to be told. */
  of(key: string): readonly ChangeOfARecord[] {
    return this.changes.get(key) ?? [];
  }

  /** Tell why what was changed in an object could not be read before a write that signed its records. */
  couldNotRead(objectApiName: string, reason: string): void {
    this.unread.set(objectApiName, reason);
  }

  /** That reason: no record of the object is known to be as it was read. */
  unreadOf(objectApiName: string): string | undefined {
    return this.unread.get(objectApiName);
  }
}

/** A write that deletes nothing. */
export interface WriteOver {
  /** Set when it gives records another owner: an account gives its own to what is under it. */
  owner?: boolean;
}

/** What the delete of records of one object may date anew, and how it is read. */
export interface DatedAnew {
  /** The relations their query reads a record still to go through: `Opportunity`, `Opportunity.Account`. */
  through: ReadonlyArray<{ relation: string; objectApiName: string }>;
  /** The lookup by which other records of their own object, still to go, name them. */
  naming?: string;
  /** The objects read by the date of their changes. */
  byDate: ReadonlySet<string>;
}

/** What a describe says of an object, asked once. */
export type TiesOf = (objectApiName: string) => Promise<Ties | undefined>;

/** {@link TiesOf} over `describe`: an object it does not describe is asked again the next time. */
export function tiesOnce(
  describe: ((objectApiName: string) => Promise<unknown>) | undefined,
): TiesOf {
  const known = new Map<string, Promise<Ties | undefined>>();
  return (objectApiName) => {
    let ties = known.get(objectApiName);
    if (!ties) {
      ties = (async () => {
        const described = await describe?.(objectApiName);
        return described === undefined ? undefined : tiesIn(described);
      })().catch(() => {
        known.delete(objectApiName);
        return undefined;
      });
      known.set(objectApiName, ties);
    }
    return ties;
  };
}

/** Of the lookups of an object, those whose record a write to one of its own may date anew: not one that names several objects. */
export function datingLookups(lookups: Ties['lookups']): Ties['lookups'] {
  return lookups.filter(({ to, several }) => to.length === 1 && !several);
}

/** The records an object's deletes date anew above it, each by the relations that lead to it, the nearest first. */
async function above(
  objectApiName: string,
  ties: Ties,
  tiesOf: TiesOf,
): Promise<Array<{ relation: string; objectApiName: string }>> {
  const found: Array<{ relation: string; objectApiName: string }> = [];
  let level = [{ relation: '', objectApiName }];
  for (let up = 0; up < LEVELS_DATED && level.length > 0; up++) {
    const next: typeof level = [];
    for (const from of level) {
      const lookups = up === 0 ? ties.lookups : await summing(from.objectApiName, tiesOf);
      for (const lookup of datingLookups(lookups)) {
        const [to] = lookup.to;
        const relation = [from.relation, relationOf(lookup)].filter(Boolean).join('.');
        next.push({ relation, objectApiName: to });
      }
    }
    found.push(...next);
    level = next;
  }
  return found;
}

/** The lookups of an object to the records that sum it. */
async function summing(objectApiName: string, tiesOf: TiesOf): Promise<Ties['lookups']> {
  const known = SUMMED_THROUGH[objectApiName];
  // A standard object has no other master: nothing is asked of its describe.
  if (known || !objectApiName.endsWith('__c')) {
    return (known ?? []).map((name) => ({ name, to: [name.replace(/Id$/, '')], master: true }));
  }
  return (await tiesOf(objectApiName))?.lookups.filter(({ master }) => master) ?? [];
}

/** Whether `master` sums, or is dated for, records of `child` that go with another. */
function datedFor(master: Ties, child: string): boolean {
  const fields = [...(master.cleared.get(child) ?? []), ...(master.along.get(child) ?? [])];
  return (
    fields.some((field) => DATED_THROUGH[child]?.includes(field)) ||
    (child.endsWith('__c') && master.along.has(child))
  );
}

/**
 * What the delete of `records` records of `objectApiName` may date anew among
 * `toGo`. Of an object whose describe is not read, every object still to go:
 * nothing tells which it names, or which name it.
 *
 * @param written - Set of a write that deletes nothing: it signs what its
 *   records hang from, and what is under an account given another owner.
 */
export async function datedAnewBy(
  objectApiName: string,
  records: number,
  toGo: RecordsToGo,
  tiesOf: TiesOf,
  written?: WriteOver,
): Promise<DatedAnew> {
  const others = [...toGo.keys()].filter((name) => name !== objectApiName);
  const more = (toGo.get(objectApiName) ?? 0) > records;
  if (others.length === 0 && !more) return { through: [], byDate: new Set() };
  const ties = await tiesOf(objectApiName);
  if (!ties) return { through: [], byDate: new Set(more ? [...others, objectApiName] : others) };

  const reached = (await above(objectApiName, ties, tiesOf)).filter((to) =>
    to.objectApiName === objectApiName ? more : toGo.has(to.objectApiName),
  );
  const through = reached.slice(0, RELATIONS_READ);
  const byDate = new Set(reached.slice(RELATIONS_READ).map((to) => to.objectApiName));
  if (written) {
    for (const child of written.owner && objectApiName === 'Account' ? ties.along.keys() : []) {
      if (toGo.has(child)) byDate.add(child);
    }
    return { through, byDate };
  }
  const own = more ? (ties.cleared.get(objectApiName) ?? []) : [];
  if (own.length > 1) byDate.add(objectApiName);
  for (const child of ties.cleared.keys()) if (others.includes(child)) byDate.add(child);

  // What goes along with them, as far down as the describes of the pass say, and what each hangs from.
  const along = new Map<string, Set<string>>();
  const parents = [{ name: objectApiName, ties }];
  for (let parent = parents.pop(); parent; parent = parents.pop()) {
    for (const child of parent.ties.along.keys()) {
      const hangsFrom = along.get(child);
      along.set(child, (hangsFrom ?? new Set()).add(parent.name));
      const under = !hangsFrom && toGo.has(child) ? await tiesOf(child) : undefined;
      if (under) parents.push({ name: child, ties: under });
    }
  }
  const read = new Set(through.map((to) => to.objectApiName));
  for (const master of along.size > 0 ? others : []) {
    if (byDate.has(master) || read.has(master)) continue;
    // What goes along with a master takes nothing from another of the same object.
    const elsewhere = [...along].filter(([, from]) => from.size > 1 || !from.has(master));
    const of = elsewhere.length > 0 ? await tiesOf(master) : undefined;
    if (of && elsewhere.some(([child]) => datedFor(of, child))) byDate.add(master);
  }
  return { through, byDate, ...(own.length === 1 ? { naming: own[0] } : {}) };
}

/** Of the deletes of one object, the objects read by the date of their changes before each. */
export interface ReadByDate {
  /** Before a call, or a job whose records are read by their ids. */
  call: number;
  /** Before a job of more. */
  job: number;
}

/**
 * What the deletes of `passes`, in their order, read by the date of its
 * changes, as `describe` tells the objects of each: what an estimate prices
 * of them before they go.
 *
 * @param perCall - The records a call takes.
 */
export async function readByDateOf(
  passes: ReadonlyArray<{ objectApiName: string; records: number }>,
  describe: (objectApiName: string) => unknown,
  perCall: number,
): Promise<ReadByDate[]> {
  const tiesOf = tiesOnce(async (name) => describe(name));
  const read: ReadByDate[] = [];
  for (const [at, { objectApiName, records }] of passes.entries()) {
    const toGo = new Map(
      passes
        .slice(at)
        .flatMap((pass) => (pass.records > 0 ? [[pass.objectApiName, pass.records] as const] : [])),
    );
    const { through, byDate } = await datedAnewBy(
      objectApiName,
      Math.min(records, perCall),
      toGo,
      tiesOf,
    );
    const all = new Set([...byDate, ...through.map((to) => to.objectApiName)]);
    read.push(records > 0 ? { call: byDate.size, job: all.size } : { call: 0, job: 0 });
  }
  return read;
}
