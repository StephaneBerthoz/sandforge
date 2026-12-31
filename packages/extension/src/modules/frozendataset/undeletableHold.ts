/**
 * What stays in the target of the loads a reload replaces, and why: what a
 * removal of them would leave, and what their purge leaves under the records
 * of an object the configuration deactivates instead of deleting
 * (`undeletableObjects`).
 */

import { heldUnreadOf } from '@sandforge/shared';
import type { FrozenLoadLeaves } from '@sandforge/shared';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  EMAIL_MESSAGE,
  TASK,
  contactRolesOf,
  madeWithItsOpportunity,
  tasksWrittenWithEmails,
} from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { DUPLICATE_SET_OBJECT } from '../forge/duplicateRecordSets.js';
import type { RemovalPreviewObject } from '../forge/ForgeRunRemoval.js';
import type { SweepInput } from '../forge/ForgeRunSweep.js';
import type { TargetObjectDescribe, TargetOrgAccess } from './loadTypes.js';
import type { DeclaredRecord } from './othersUnderKept.js';
import type { DeactivatedByReloads } from './types.js';

/** What a removal preview says of one object, as {@link leftByRemovalOf} reads it. */
type PreviewedObject = Pick<
  RemovalPreviewObject,
  | 'objectApiName'
  | 'keptChanged'
  | 'keptChangedDuring'
  | 'undeletable'
  | 'notVisible'
  | 'unread'
  | 'keptDependents'
  | 'heldBy'
  | 'heldUnread'
  | 'heldByAutomation'
  | 'keptInPlace'
>;

/** Whether the configuration deactivates the records of `objectApiName`. */
function isDeclared(declared: Readonly<Record<string, string>>, objectApiName: string): boolean {
  return Object.prototype.hasOwnProperty.call(declared, objectApiName);
}

/** What a reload asked to sweep does of what the target's automation likely made, of `holders`. */
function sweptWords(
  holders: readonly string[],
  declared: Readonly<Record<string, string>>,
): string {
  const left = holders.filter((holder) => isDeclared(declared, holder)).join(', ');
  if (left === '') return 'which a sweep deletes first';
  return left === holders.join(', ')
    ? 'which a reload that sweeps leaves in place, and them with it'
    : `which a sweep deletes first, but for ${left}, left in place with what it hangs from`;
}

/**
 * What a removal of the loads a reload replaces would leave in the org, per
 * object, from the preview of each: the records it keeps as changed since,
 * or by someone else as the load wrote, those it keeps for records that stay under them, those of an object the
 * user may not delete, those it cannot see and those it could not read.
 * Empty when it would take them all.
 *
 * A record held by nothing but what the target's automation likely made for
 * the load is left too, unless the reload is asked to sweep, which takes
 * those first, as it takes them before a removal's deletes — but the records
 * of a declared object, which its sweep leaves (`leftByReloadSweeps`), and
 * its purge with them what they hang from.
 *
 * Of an object the configuration deactivates (`declared`), the records the
 * user may not delete leave nothing: the purge deactivates them, and those
 * the user may delete too. Nor does a record the purge keeps in place for one
 * of them, or for a record kept so under it. The preview, told of those
 * ({@link deactivatedInPlace}), counts them apart (`keptInPlace`), changed
 * since the load or not, unless a record that stays hangs from them.
 *
 * A set in which the target's duplicate rules report records alike is
 * nobody's, and the purge deletes none: it leaves nothing.
 */
export function leftByRemovalOf(
  previews: ReadonlyArray<{ objects: readonly PreviewedObject[] }>,
  swept = false,
  declared: Readonly<Record<string, string>> = {},
): Array<{ objectApiName: string; left: number; why: string[] }> {
  const byObject = new Map<string, { left: number; why: Set<string> }>();
  for (const { objects } of previews) {
    for (const object of objects) {
      if (object.objectApiName === DUPLICATE_SET_OBJECT) continue;
      const byAutomation = object.heldByAutomation ?? 0;
      const unread = heldUnreadOf(object);
      const held = Math.max(0, (object.keptDependents ?? 0) - unread - (swept ? byAutomation : 0));
      const undeletable = isDeclared(declared, object.objectApiName) ? 0 : object.undeletable;
      const during = object.keptChangedDuring ?? 0;
      const since = object.keptChanged - during;
      const parts = [
        since > 0 ? `${since} changed since the load` : '',
        during > 0 ? `${during} changed by someone else while the load was still writing` : '',
        held > 0
          ? `${held} kept for records that stay under them (${(object.heldBy ?? []).join(', ')})` +
            (!swept && byAutomation > 0
              ? `, ${byAutomation} of them for what the target's automation likely made for ` +
                `the load, ${sweptWords(object.heldBy ?? [], declared)}`
              : '')
          : '',
        unread > 0 ? `${unread} kept as what hangs from them could not be read` : '',
        undeletable > 0 ? `${undeletable} the user may not delete` : '',
        object.notVisible > 0 ? `${object.notVisible} out of the user's sight` : '',
        object.unread > 0 ? `${object.unread} that could not be read` : '',
      ].filter(Boolean);
      const left =
        object.keptChanged + held + unread + undeletable + object.notVisible + object.unread;
      if (left === 0) continue;
      const entry = byObject.get(object.objectApiName) ?? { left: 0, why: new Set<string>() };
      entry.left += left;
      for (const part of parts) entry.why.add(part);
      byObject.set(object.objectApiName, entry);
    }
  }
  return [...byObject].map(([objectApiName, { left, why }]) => ({
    objectApiName,
    left,
    why: [...why],
  }));
}

/**
 * The way past a refusal of {@link leftByRemovalOf} for records held by
 * records of declared objects still active (`stillActive`): those
 * deactivated, the purge keeps what they hang from in place, and all that
 * stands above it, as it does for one a reload before deactivated. A removal
 * alone does not take them when the user may not delete them. Empty when
 * none holds any, and of records kept as what hangs from them could not be
 * read, which deactivating nothing frees.
 */
export function deactivateWhatHoldsThem(
  previews: ReadonlyArray<{ objects: readonly PreviewedObject[] }>,
  declared: Readonly<Record<string, string>>,
  stillActive: ReadonlySet<string>,
): string {
  const held = previews
    .flatMap(({ objects }) => objects)
    .filter(
      (o) =>
        (o.keptDependents ?? 0) > 0 &&
        heldUnreadOf(o) === 0 &&
        stillActive.has(o.objectApiName) &&
        (o.heldBy ?? []).every((holder) => isDeclared(declared, holder)),
    );
  if (held.length === 0) return '';
  const parents = [...new Set(held.map((o) => o.objectApiName))].join(', ');
  const holders = [...new Set(held.flatMap((o) => o.heldBy ?? []))]
    .map((holder) => `${holder}, by ${declared[holder]}`)
    .join('; ');
  return (
    ` Or, for ${parents}, deactivate what stays under them and is still active (${holders}): the ` +
    'reload then keeps each in place with what it hangs from, beside the one it writes.'
  );
}

/**
 * The ways past a refusal of {@link leavesRecordsRefusal}, the one that takes
 * nothing of anyone's first. Read by what relays the refusal to a reader who
 * runs neither a removal nor a load by hand, and has other ways to the same.
 */
export const RELOAD_WAYS_OUT = {
  /** Every record it names stays, and what someone made or changed with it. */
  leaveThem:
    "To delete nothing of anyone's, delete the records of the load with a removal that is not told " +
    'to include these: it leaves them, with what was changed and added since. Then load the ' +
    'dataset without reloading: it stands beside them.',
  /** What someone changed or made since goes too. */
  takeThem:
    'Or delete the records of the load first with these — those changed since, and what was added ' +
    'under them since, are deleted too when the removal is told to include them, whoever changed ' +
    'or made them — then load the dataset again.',
} as const;

/**
 * Why a reload is refused, nothing written, over what a removal of the loads
 * it replaces would leave ({@link leftByRemovalOf}), and the ways past it.
 * Undefined when that removal would take them all.
 *
 * It named one way alone, a removal told to include what was added since:
 * run for real over a contact made by hand, that one deletes the contact.
 */
export function leavesRecordsRefusal(
  previews: ReadonlyArray<{ objects: readonly PreviewedObject[] }>,
  swept: boolean,
  declared: Readonly<Record<string, string>>,
  stillActive: ReadonlySet<string>,
): string | undefined {
  const left = leftByRemovalOf(previews, swept, declared);
  if (left.length === 0) return undefined;
  const total = left.reduce((sum, object) => sum + object.left, 0);
  const each = left.map((o) => `${o.objectApiName} (${o.left}: ${o.why.join(', ')})`).join('; ');
  return (
    `A removal of the loads this reload replaces would leave ${total} of their records in ` +
    `the org — ${each}: loaded again, the dataset would stand beside them, and the reload ` +
    'would delete what was changed since, and what stays under them along with them. Nothing ' +
    `was written. ${RELOAD_WAYS_OUT.leaveThem}` +
    `${deactivateWhatHoldsThem(previews, declared, stillActive)} ${RELOAD_WAYS_OUT.takeThem}`
  );
}

/**
 * What a removal of each of `loads` would leave, from the preview of each: the
 * counts the panel lists apart from what the removal deletes, once the refusal
 * sends its reader there. Nothing swept, nothing changed since included, as
 * that removal opens. What the purge keeps in place under a record it
 * deactivates stays of the removal too while the user may not delete some.
 */
export function leavesOfLoads(
  loads: ReadonlyArray<{ endedAt: string }>,
  previews: ReadonlyArray<{ objects: readonly PreviewedObject[] }>,
): FrozenLoadLeaves[] {
  return loads.map((load, index) => {
    const objects = previews[index]?.objects ?? [];
    const left = new Map(
      leftByRemovalOf([{ objects }]).map((object) => [object.objectApiName, object.left]),
    );
    if (objects.some((object) => object.undeletable > 0)) {
      for (const { objectApiName, keptInPlace = 0 } of objects) {
        if (keptInPlace > 0) left.set(objectApiName, (left.get(objectApiName) ?? 0) + keptInPlace);
      }
    }
    return {
      loadedAt: load.endedAt,
      objects: [...left].map(([objectApiName, count]) => ({ objectApiName, count })),
    };
  });
}

/** What {@link keptUnderDeactivated} and {@link deactivatedInPlace} read of the target. */
export interface DeactivatedHoldReads {
  describe(objectApiName: string): Promise<TargetObjectDescribe>;
  /** Every row a statement selects. */
  query(soql: string): Promise<Array<Record<string, unknown>>>;
}

/** The reads of {@link DeactivatedHoldReads} on the org `orgId` names, each object described once. */
export function deactivatedHoldReads(
  access: Pick<TargetOrgAccess, 'describe' | 'query'>,
  orgId: string,
): DeactivatedHoldReads {
  const described = new Map<string, Promise<TargetObjectDescribe>>();
  return {
    describe: (objectApiName) => {
      const asked = described.get(objectApiName) ?? access.describe(orgId, objectApiName);
      described.set(objectApiName, asked);
      return asked;
    },
    query: (soql) => access.query(orgId, soql),
  };
}

/** Ids one statement names at most: a list short enough for a URL. */
const IDS_PER_STATEMENT = 200;

/** The rows of `objectApiName` whose `field` holds one of `ids`, with their Id and `columns`. */
async function rowsBy(
  reads: DeactivatedHoldReads,
  objectApiName: string,
  field: string,
  ids: readonly string[],
  columns: readonly string[],
): Promise<Array<Record<string, unknown>>> {
  const selected = [...new Set(['Id', ...columns])].map(assertSoqlIdentifier).join(', ');
  const rows: Array<Record<string, unknown>> = [];
  for (let at = 0; at < ids.length; at += IDS_PER_STATEMENT) {
    const named = ids
      .slice(at, at + IDS_PER_STATEMENT)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const page = await reads.query(
      `SELECT ${selected} FROM ${assertSoqlIdentifier(objectApiName)} ` +
        `WHERE ${assertSoqlIdentifier(field)} IN (${named})`,
    );
    for (const row of page) rows.push(row);
  }
  return rows;
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The field by which a record says the platform wrote it with the one it
 * hangs from, per parent and child: the contact of a person account, and a
 * contact's direct relation to its account.
 */
const WRITTEN_WITH_PARENT: ReadonlyMap<string, string> = new Map([
  ['Account.Contact', 'IsPersonAccount'],
  ['Contact.AccountContactRelation', 'IsDirect'],
]);

/**
 * That field, when the target's describe of `child` holds it: an org without
 * person accounts has none on its contacts. A describe that fails says none:
 * each record is then told by what the loads name.
 */
async function writtenWithParentField(
  reads: DeactivatedHoldReads,
  parent: string,
  child: string,
): Promise<string | undefined> {
  const field = WRITTEN_WITH_PARENT.get(`${parent}.${child}`);
  if (field === undefined) return undefined;
  try {
    return (await reads.describe(child)).fields.some(({ name }) => name === field)
      ? field
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The relationships by which a record keeps the one it names from being
 * deleted alone: the target deletes it along with that one, or refuses the
 * delete over it.
 */
function tiesOf(
  described: Pick<TargetObjectDescribe, 'cascadeChildren' | 'restrictingChildren'>,
): Array<{ childSObject: string; field: string }> {
  return [...(described.cascadeChildren ?? []), ...(described.restrictingChildren ?? [])];
}

/** The child relationships of an object's describe that {@link tiesOf} reads. */
export function deleteTies(
  childRelationships: ReadonlyArray<{
    childSObject: string;
    field?: unknown;
    cascadeDelete?: unknown;
    restrictedDelete?: unknown;
  }> = [],
): Required<Pick<TargetObjectDescribe, 'cascadeChildren' | 'restrictingChildren'>> {
  const ties = {
    cascadeChildren: [] as Array<{ childSObject: string; field: string }>,
    restrictingChildren: [] as Array<{ childSObject: string; field: string }>,
  };
  for (const { childSObject, field, cascadeDelete, restrictedDelete } of childRelationships) {
    if (typeof field !== 'string' || field === '') continue;
    if (cascadeDelete === true) ties.cascadeChildren.push({ childSObject, field });
    else if (restrictedDelete === true) ties.restrictingChildren.push({ childSObject, field });
  }
  return ties;
}

/** A record of a declared object read under one it hangs from, with both Ids as the target gave them. */
export interface ReadUnder {
  readonly id: string;
  readonly under: { readonly objectApiName: string; readonly id: string };
  readonly record: DeclaredRecord;
}

/**
 * The records of declared objects hanging from each of `ids`, records of
 * `parent`, through a relationship the target deletes along, or refuses the
 * parent's delete over ({@link tiesOf}), by the key of the record each hangs
 * from. Read by the parents, never by the records a purge deactivates: a
 * contact made by hand under an account, or one an earlier reload
 * deactivated, is none of those, and the account deleted takes it along.
 *
 * @returns `unread` when the parent's describe, or a read of what hangs from
 *   it, failed.
 */
async function declaredUnder(
  reads: DeactivatedHoldReads,
  parent: string,
  ids: readonly string[],
  declared: Readonly<Record<string, string>>,
): Promise<Map<string, ReadUnder[]> | 'unread'> {
  const under = new Map<string, ReadUnder[]>();
  try {
    for (const { childSObject, field } of tiesOf(await reads.describe(parent))) {
      if (!isDeclared(declared, childSObject)) continue;
      const flag = declared[childSObject];
      const itsParents = await writtenWithParentField(reads, parent, childSObject);
      const columns = [field, flag, ...(itsParents ? [itsParents] : [])];
      for (const row of await rowsBy(reads, childSObject, field, ids, columns)) {
        const points = row[field];
        if (typeof points !== 'string' || typeof row.Id !== 'string') continue;
        const held = under.get(recordKey(points)) ?? [];
        held.push({
          id: row.Id,
          under: { objectApiName: parent, id: points },
          record: {
            objectApiName: childSObject,
            key: recordKey(row.Id),
            active: row[flag] !== false,
            ...(itsParents && row[itsParents] === true ? { ofItsParent: true as const } : {}),
          },
        });
        under.set(recordKey(points), held);
      }
    }
  } catch {
    return 'unread';
  }
  return under;
}

/**
 * Take out of a purge's `residuals` each record that a record of a declared
 * object hangs from ({@link tiesOf}): deleted, it would take with it a record
 * the configuration says to deactivate, not delete (`declared`) — one the
 * purge deactivates, one an earlier reload deactivated and kept under it, or
 * one made by hand since —, or the target would refuse its delete over that
 * record, at every reload. What a record so kept hangs from in turn is kept
 * with it, up to the top, for the same two reasons. A parent the target did
 * not describe, or whose children could not be read, is left in place too.
 * Kept so at every reload: each one leaves the parent beside the one it
 * inserts.
 *
 * @param see - Told each record of a declared object read under one it keeps.
 * @returns Per object, how many it left in place; empty when none.
 */
export async function keptUnderDeactivated(
  reads: DeactivatedHoldReads,
  residuals: Map<string, string[]>,
  declared: Readonly<Record<string, string>>,
  see: (record: DeclaredRecord, read: ReadUnder) => void = () => undefined,
): Promise<Record<string, number>> {
  const kept: Record<string, number> = {};
  /** Take out of the purge the records of `parent` that hold something; give back their ids. */
  const keep = (parent: string, holding: ReadonlySet<string> | 'unread'): string[] => {
    const held: string[] = [];
    const left: string[] = [];
    for (const id of residuals.get(parent) ?? []) {
      (holding === 'unread' || holding.has(recordKey(id)) ? held : left).push(id);
    }
    if (held.length === 0) return held;
    kept[parent] = (kept[parent] ?? 0) + held.length;
    if (left.length > 0) residuals.set(parent, left);
    else residuals.delete(parent);
    return held;
  };
  /** The records kept whose own parents are still to look at, per object. */
  let justKept = new Map<string, string[]>();
  for (const [parent, ids] of [...residuals]) {
    if (isDeclared(declared, parent) || ids.length === 0) continue;
    const under = await declaredUnder(reads, parent, ids, declared);
    const held = keep(parent, under === 'unread' ? under : new Set(under.keys()));
    if (under !== 'unread') {
      for (const read of under.values()) read.forEach((one) => see(one.record, one));
    }
    if (held.length > 0) justKept.set(parent, held);
  }
  while (justKept.size > 0) {
    const next = new Map<string, string[]>();
    for (const parent of [...residuals.keys()]) {
      if (isDeclared(declared, parent)) continue;
      const held = keep(parent, await parentsOf(reads, parent, justKept));
      if (held.length > 0) next.set(parent, held);
    }
    justKept = next;
  }
  return kept;
}

/**
 * The keys of the records of `parent` that a record of `children`, per
 * object, hangs from ({@link tiesOf}); `unread` when the describe of the
 * parent, or a read of those records, failed.
 */
async function parentsOf(
  reads: DeactivatedHoldReads,
  parent: string,
  children: ReadonlyMap<string, readonly string[]>,
): Promise<Set<string> | 'unread'> {
  const parents = new Set<string>();
  try {
    for (const { childSObject, field } of tiesOf(await reads.describe(parent))) {
      const rows = await rowsBy(reads, childSObject, 'Id', children.get(childSObject) ?? [], [
        field,
      ]);
      for (const row of rows) {
        const points = row[field];
        if (typeof points === 'string') parents.add(recordKey(points));
      }
    }
  } catch {
    return 'unread';
  }
  return parents;
}

/** A row the platform wrote with a record, and the others it hangs from, by their keys. */
interface WrittenWithIt {
  readonly key: string;
  readonly under: readonly string[];
}

/** `row` as one the platform wrote with a record, hanging from what `lookups` name too. */
function writtenWithIt(
  row: Readonly<Record<string, unknown>>,
  ...lookups: readonly string[]
): WrittenWithIt[] {
  if (typeof row.Id !== 'string') return [];
  const under = lookups.flatMap((lookup) => {
    const names = row[lookup];
    return typeof names === 'string' && names !== '' ? [recordKey(names)] : [];
  });
  return [{ key: recordKey(row.Id), under }];
}

/**
 * The rows the platform wrote with each of `ids`, records of `objectApiName`,
 * and that hang from another record as well: a contact's direct relation to
 * its account, the contact role of an opportunity sent with its contact, the
 * task of an email. Nobody made them, and none says more of that other record
 * than the one it came with. Run for real, the relation of a contact made by
 * hand, which its account keeps in place, held that account all the same.
 *
 * What else the platform writes with a record hangs from no other: the
 * contact of a person account, the post that says it was created, its shares.
 *
 * @returns None when they could not be read: they then hold as any row.
 */
async function writtenWithRecords(
  reads: DeactivatedHoldReads,
  objectApiName: string,
  ids: readonly string[],
): Promise<WrittenWithIt[]> {
  const query = (soql: string): Promise<Array<Record<string, unknown>>> => reads.query(soql);
  try {
    switch (objectApiName) {
      case CONTACT: {
        const direct = await writtenWithParentField(reads, CONTACT, ACCOUNT_CONTACT_RELATION);
        if (direct === undefined) return [];
        const rows = await rowsBy(reads, ACCOUNT_CONTACT_RELATION, 'ContactId', ids, [
          'AccountId',
          direct,
        ]);
        return rows
          .filter((row) => row[direct] === true)
          .flatMap((row) => writtenWithIt(row, 'AccountId'));
      }
      case 'Opportunity':
        return (await contactRolesOf(query, ids))
          .filter(madeWithItsOpportunity)
          .flatMap((row) => writtenWithIt(row, 'ContactId'));
      case EMAIL_MESSAGE: {
        const tasks = [...(await tasksWrittenWithEmails(query, ids)).values()];
        const rows = await rowsBy(reads, TASK, 'Id', tasks, ['WhatId', 'WhoId']);
        return rows.flatMap((row) => writtenWithIt(row, 'WhatId', 'WhoId'));
      }
      default:
        return [];
    }
  } catch {
    return [];
  }
}

/**
 * The keys of the records of declared objects a reload's purge leaves
 * deactivated in place: the loads' own, which it deactivates, and those that
 * hang from a record of the loads ({@link tiesOf}) and an earlier reload, or
 * someone, deactivated. They hold nothing back from a reload: the purge keeps
 * what they hang from beside what it inserts. One of none of the loads and
 * still active by its field — made by hand since, or brought back — holds the
 * record it hangs from, as it holds it from a removal: the objects of those
 * records are said apart (`stillActive`).
 *
 * Counted with them, the rows the platform wrote with a record of a declared
 * object that hangs from the loads' own, active or not
 * ({@link writtenWithRecords}): an active one holds by itself, and is what a
 * refusal names. Not one that hangs from a record of the loads the purge
 * deletes: it would go with that record.
 *
 * Of an object whose records could not be described or read, only the loads'
 * own are told: what else hangs from them holds them.
 *
 * @param records - The records of the loads the reload replaces, per object.
 * @param goneFirst - The keys of the records taken back before the reload runs.
 */
export async function deactivatedInPlace(
  reads: DeactivatedHoldReads,
  records: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  declared: Readonly<Record<string, string>>,
  goneFirst: ReadonlySet<string>,
): Promise<{ inPlace: Set<string>; stillActive: Set<string> }> {
  const inPlace = new Set<string>();
  const stillActive = new Set<string>();
  if (Object.keys(declared).length === 0) return { inPlace, stillActive };
  /** Each record of the loads once, by its key, per object. */
  const byObject = new Map<string, Map<string, string>>();
  const loads = new Set<string>();
  for (const { objectApiName, ids } of records) {
    const byKey = byObject.get(objectApiName) ?? new Map<string, string>();
    for (const id of ids) {
      byKey.set(recordKey(id), id);
      loads.add(recordKey(id));
      if (isDeclared(declared, objectApiName)) inPlace.add(recordKey(id));
    }
    byObject.set(objectApiName, byKey);
  }
  /** The loads' records the purge leaves: its own of a declared object, and what one hangs from. */
  const staying = new Set(inPlace);
  /** Of none of the loads, the Ids of the records that hang from one of them, per object. */
  const others = new Map<string, Set<string>>();
  for (const [parent, byKey] of byObject) {
    const under = await declaredUnder(reads, parent, [...byKey.values()], declared);
    if (under === 'unread') continue;
    for (const [holder, read] of under) {
      for (const { id, record } of read) {
        if (goneFirst.has(record.key)) continue;
        staying.add(holder);
        if (loads.has(record.key)) continue;
        others.set(record.objectApiName, (others.get(record.objectApiName) ?? new Set()).add(id));
        if (!record.active) inPlace.add(record.key);
        // A person account's own contact is that account's, held by nobody.
        else if (record.ofItsParent !== true) stillActive.add(parent);
      }
    }
  }
  for (const [objectApiName, ids] of others) {
    for (const { key, under } of await writtenWithRecords(reads, objectApiName, [...ids])) {
      if (under.every((one) => !loads.has(one) || staying.has(one))) inPlace.add(key);
    }
  }
  return { inPlace, stillActive };
}

/**
 * What the sweeps asked with a reload leave ({@link SweepInput.leaves}): the
 * records of the objects the configuration deactivates (`declared`), which
 * the purge they go with deletes none of either; of them, the ones the sas
 * names as deactivated by a reload are its loads' own. Undefined when the
 * configuration deactivates none.
 */
export async function leftByReloadSweeps(
  declared: Readonly<Record<string, string>> | undefined,
  store: { deactivatedByReloads(): Promise<DeactivatedByReloads> },
): Promise<SweepInput['leaves']> {
  const objects = Object.keys(declared ?? {});
  if (objects.length === 0) return undefined;
  return { objects, ofTheRuns: (await store.deactivatedByReloads()).keys };
}
