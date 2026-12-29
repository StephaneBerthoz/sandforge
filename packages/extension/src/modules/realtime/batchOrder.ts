/**
 * The order the changes of a batch are written in: object by object, as their
 * changes came, but for what the platform makes of one after another.
 *
 * - **The deletions of a batch go together**, apart from the creations and the
 *   updates of their objects, and leave to `SessionDeletions` which goes before
 *   which: Salesforce brings back from the recycle bin a record deleted with the
 *   one it hangs from, and never one deleted before it. So the deletions of
 *   details wait for those of what takes them along.
 * - **The updates of a detail go before the deletion of what takes it along**,
 *   whichever came first: a contact moved to another account just before its old
 *   one is deleted, as a merge does, is otherwise deleted with it.
 * - **A record created after a deletion of its object stays after it**: it may
 *   take its key. So does a record that names one created, after that one.
 * - **The accounts go before the contacts**, where nothing above says otherwise:
 *   the platform writes the contact of a person account with its account, and a
 *   change of the contact goes to that one.
 */

import { ACCOUNT, CONTACT } from '../../core/common/platformRecords.js';
import { isDeletion } from './RealtimeApplier.js';

/** Some changes of one object, written together: their places in the batch, in order. */
export interface BatchPart {
  objectApiName: string;
  indexes: number[];
}

/** What is written at once: the changes of one object, or the deletions of several. */
export interface BatchStep {
  deletes: boolean;
  parts: BatchPart[];
}

/** A change of a batch, as far as its order reads it. */
export interface BatchChange {
  objectApiName: string;
  changeType: string;
  recordIds?: readonly string[];
  values?: Readonly<Record<string, unknown>>;
}

/** The price book of an opportunity, an order or a quote: kept by the org while a line is on it. */
const PRICE_BOOK = 'Pricebook2Id';

const CREATES = new Set(['CREATE', 'UNDELETE', 'GAP_CREATE', 'GAP_UNDELETE']);

/** Consecutive changes of one kind of an object. */
interface Group extends BatchPart {
  /** A change of a record created earlier in the batch is one of its creation. */
  kind: 'delete' | 'update' | 'create';
  /** Where the changes it came among began. */
  turn: number;
}

/** The part of an id both of its forms share. */
const idKey = (id: string): string => id.slice(0, 15);

/** The changes to write, by object and kind, in the order each group began. */
function groupsOf(
  batch: readonly BatchChange[],
  toWrite: readonly number[],
): {
  groups: Group[];
  creator: ReadonlyMap<string, Group>;
  /** The groups that hold changes of one record, the earlier first. */
  sameRecord: Array<[Group, Group]>;
} {
  const groups: Group[] = [];
  const sameRecord: Array<[Group, Group]> = [];
  const changedIn = new Map<string, Group>();
  const creator = new Map<string, Group>();
  /** Per object, the groups its last changes went to: its deletions, or its other changes. */
  const last = new Map<string, Group[]>();
  for (const index of toWrite) {
    const { objectApiName, changeType, recordIds = [] } = batch[index];
    const deletes = isDeletion(changeType);
    const creates = CREATES.has(changeType) || recordIds.some((id) => creator.has(idKey(id)));
    const kind = deletes ? 'delete' : creates ? 'create' : 'update';
    let run = last.get(objectApiName);
    if (!run || (run[0].kind === 'delete') !== deletes) last.set(objectApiName, (run = []));
    let group = run.find((one) => one.kind === kind);
    if (!group) {
      group = { objectApiName, kind, indexes: [], turn: run[0]?.turn ?? index };
      run.push(group);
      groups.push(group);
    }
    group.indexes.push(index);
    for (const id of recordIds.map(idKey)) {
      const earlier = changedIn.get(id);
      if (earlier && earlier !== group) sameRecord.push([earlier, group]);
      changedIn.set(id, group);
      if (kind === 'create' && !creator.has(id)) creator.set(id, group);
    }
  }
  return { groups, creator, sameRecord };
}

/** What goes before what: a rule that contradicts one added before it is left out. */
class Precedence {
  private readonly before = new Map<Group, Set<Group>>();

  add(first: Group, then: Group): void {
    if (first === then || this.waitsFor(first, then)) return;
    const before = this.before.get(then);
    if (before) before.add(first);
    else this.before.set(then, new Set([first]));
  }

  /** What `group` waits for that is not placed, in the order each came. */
  left(group: Group, placed: ReadonlySet<Group>): Group[] {
    return [...(this.before.get(group) ?? [])]
      .filter((other) => !placed.has(other))
      .sort((a, b) => a.turn - b.turn);
  }

  /** Whether `group` waits for `other`, however far. */
  private waitsFor(group: Group, other: Group): boolean {
    const met = new Set([group]);
    for (const one of met) {
      if (one === other) return true;
      for (const next of this.before.get(one) ?? []) met.add(next);
    }
    return false;
  }
}

/**
 * The steps of a batch in the order they are written in: see the module's
 * comment. The describes of the target are asked only of an object deleted from
 * among changes of others, or whose price book changes after some.
 *
 * @param batch - The changes, oldest first.
 * @param toWrite - The places of those to write; the others are only shown.
 * @param takenAlong - The objects whose records the target deletes with a record of this one.
 */
export async function batchOrder(
  batch: readonly BatchChange[],
  toWrite: readonly number[],
  takenAlong: (objectApiName: string) => Promise<ReadonlySet<string>>,
): Promise<BatchStep[]> {
  const { groups, creator, sameRecord } = groupsOf(batch, toWrite);
  const order = new Precedence();
  for (const [first, then] of sameRecord) order.add(first, then);
  const others = (group: Group): Group[] =>
    groups.filter(({ objectApiName }) => objectApiName !== group.objectApiName);

  groups.forEach((then, at) => {
    for (const first of groups.slice(0, at)) {
      if (first.objectApiName !== then.objectApiName) continue;
      if (then.kind === 'delete' ? first.kind !== 'delete' : first.kind === then.kind) {
        order.add(first, then);
      } else if (first.kind === 'delete' && then.kind === 'create') order.add(first, then);
    }
  });
  for (const group of groups) {
    if (group.kind === 'delete') continue;
    for (const index of group.indexes) {
      for (const value of Object.values(batch[index].values ?? {})) {
        const named = typeof value === 'string' ? creator.get(idKey(value)) : undefined;
        if (named) order.add(named, group);
      }
    }
  }
  for (const group of groups) {
    const at = group.indexes.find((index) => PRICE_BOOK in (batch[index].values ?? {}));
    const lines = others(group).filter(
      ({ kind, indexes }) => kind === 'delete' && at !== undefined && indexes[0] < at,
    );
    if (group.kind === 'delete' || lines.length === 0) continue;
    const taken = await takenAlong(group.objectApiName);
    for (const each of lines) if (taken.has(each.objectApiName)) order.add(each, group);
  }

  const under = new Map<Group, Group[]>();
  for (const group of groups) {
    const details = others(group).filter(({ kind }) => kind !== 'create');
    if (group.kind !== 'delete' || details.length === 0) continue;
    const taken = await takenAlongBelow(group.objectApiName, takenAlong);
    under.set(
      group,
      details.filter(({ objectApiName }) => taken.has(objectApiName)),
    );
  }
  for (const [group, details] of under) {
    for (const each of details) if (each.kind === 'update') order.add(each, group);
  }
  for (const [group, details] of under) {
    for (const each of details) if (each.kind === 'delete') order.add(group, each);
  }
  groups.forEach((then, at) => {
    if (then.kind !== 'update') return;
    for (const first of groups.slice(0, at)) {
      if (first.objectApiName === then.objectApiName) order.add(first, then);
    }
  });
  const writes = (name: string): Group[] =>
    groups.filter(({ objectApiName, kind }) => objectApiName === name && kind !== 'delete');
  for (const account of writes(ACCOUNT)) {
    for (const contact of writes(CONTACT)) order.add(account, contact);
  }

  const placed = new Set<Group>();
  const place = (group: Group): void => {
    for (const other of order.left(group, placed)) place(other);
    placed.add(group);
  };
  // A write has what it waits for go just before it; deletions wait where that one is.
  const waiting = [...groups].sort((a, b) => a.turn - b.turn);
  while (placed.size < groups.length) {
    const left = waiting.filter((group) => !placed.has(group));
    const ready = left.find(
      (group) => group.kind !== 'delete' || order.left(group, placed).length === 0,
    );
    place(ready ?? left[0]);
  }
  return stepsOf([...placed]);
}

/** The objects whose records go with one of `objectApiName`, however far down. */
async function takenAlongBelow(
  objectApiName: string,
  takenAlong: (objectApiName: string) => Promise<ReadonlySet<string>>,
): Promise<ReadonlySet<string>> {
  const met = new Set([objectApiName]);
  for (const name of met) for (const taken of await takenAlong(name)) met.add(taken);
  met.delete(objectApiName);
  return met;
}

/** The groups as steps: deletions that follow one another together, the changes of an object too. */
function stepsOf(groups: readonly Group[]): BatchStep[] {
  const steps: BatchStep[] = [];
  for (const { objectApiName, kind, indexes } of groups) {
    const deletes = kind === 'delete';
    const last = steps.at(-1);
    const joins =
      last?.deletes === deletes && (deletes || last.parts[0].objectApiName === objectApiName);
    const step = joins && last ? last : { deletes, parts: [] };
    if (step !== last) steps.push(step);
    const part = step.parts.find((one) => one.objectApiName === objectApiName);
    if (part) part.indexes = [...part.indexes, ...indexes].sort((a, b) => a - b);
    else step.parts.push({ objectApiName, indexes: [...indexes] });
  }
  return steps;
}
