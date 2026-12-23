/**
 * What stays in the target of the loads a reload replaces, and why: what a
 * removal of them would leave, and what their purge leaves under the records
 * of an object the configuration deactivates instead of deleting
 * (`undeletableObjects`).
 */

import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import type { RemovalPreviewObject } from '../forge/ForgeRunRemoval.js';
import type { TargetObjectDescribe, TargetOrgAccess } from './loadTypes.js';

/** What a removal preview says of one object, as {@link leftByRemovalOf} reads it. */
type PreviewedObject = Pick<
  RemovalPreviewObject,
  | 'objectApiName'
  | 'keptChanged'
  | 'undeletable'
  | 'notVisible'
  | 'unread'
  | 'keptDependents'
  | 'heldBy'
  | 'heldByAutomation'
>;

/** What the configuration deactivates, and what of it holds records of the loads. */
export interface DeactivatedHolders {
  /** Per object, the field the purge deactivates its records by (`undeletableObjects`). */
  declared: Readonly<Record<string, string>>;
  /**
   * Per object read by {@link heldUnderDeactivated}, how many of the loads'
   * records hold a record of a declared object that is none of the loads'.
   * An object it did not read is counted as the preview counts it.
   */
  heldByOthers: Readonly<Record<string, number>>;
}

/** Whether the configuration deactivates the records of `objectApiName`. */
function isDeclared(declared: Readonly<Record<string, string>>, objectApiName: string): boolean {
  return Object.prototype.hasOwnProperty.call(declared, objectApiName);
}

/** Whether nothing but records of declared objects holds the records of a preview object. */
function heldByDeclared(
  object: Pick<RemovalPreviewObject, 'heldBy'>,
  declared: Readonly<Record<string, string>>,
): boolean {
  return (
    object.heldBy !== undefined &&
    object.heldBy.length > 0 &&
    object.heldBy.every((holder) => isDeclared(declared, holder))
  );
}

/**
 * What a removal of the loads a reload replaces would leave in the org, per
 * object, from the preview of each: the records it keeps as changed since,
 * those it keeps for records that stay under them, those of an object the
 * user may not delete, those it cannot see and those it could not read.
 * Empty when it would take them all.
 *
 * A record held by nothing but what the target's automation likely made for
 * the load is left too, unless the reload is asked to sweep, which takes
 * those first, as it takes them before a removal's deletes.
 *
 * Of an object the configuration deactivates (`deactivation.declared`), the
 * records the user may not delete leave nothing: the purge deactivates them.
 * A record held by nothing but records of such objects leaves nothing either,
 * as the purge keeps it in place, unless one of those is none of the loads'
 * (`deactivation.heldByOthers`): made by hand under it since, it holds it as
 * it holds it from a removal. The preview names holders by their object
 * alone, so a contact made by hand read as one the purge deactivates, and
 * the purge deleted the account, which took that contact along.
 */
export function leftByRemovalOf(
  previews: ReadonlyArray<{ objects: readonly PreviewedObject[] }>,
  swept = false,
  deactivation: DeactivatedHolders = { declared: {}, heldByOthers: {} },
): Array<{ objectApiName: string; left: number; why: string[] }> {
  const { declared } = deactivation;
  /** What is left to count of each object's records held by others: see `heldByOthers`. */
  const othersLeft = new Map(Object.entries(deactivation.heldByOthers));
  const byObject = new Map<string, { left: number; why: Set<string> }>();
  for (const { objects } of previews) {
    for (const object of objects) {
      const byAutomation = object.heldByAutomation ?? 0;
      let held = (object.keptDependents ?? 0) - (swept ? byAutomation : 0);
      const others = othersLeft.get(object.objectApiName);
      if (others !== undefined && heldByDeclared(object, declared)) {
        held = Math.min(Math.max(0, held), others);
        othersLeft.set(object.objectApiName, others - held);
      }
      const undeletable = isDeclared(declared, object.objectApiName) ? 0 : object.undeletable;
      const holders = object.heldBy && object.heldBy.length > 0 ? object.heldBy.join(', ') : '';
      const parts = [
        object.keptChanged > 0 ? `${object.keptChanged} changed since the load` : '',
        held > 0
          ? (holders
              ? `${held} kept for records that stay under them (${holders})`
              : // Named by no object, they were kept as what hangs from them could not be read.
                `${held} kept as what hangs from them could not be read`) +
            (!swept && byAutomation > 0
              ? `, ${byAutomation} of them for what the target's automation likely made for ` +
                'the load, which a sweep takes first'
              : '')
          : '',
        undeletable > 0 ? `${undeletable} the user may not delete` : '',
        object.notVisible > 0 ? `${object.notVisible} out of the user's sight` : '',
        object.unread > 0 ? `${object.unread} that could not be read` : '',
      ].filter(Boolean);
      const left =
        object.keptChanged + Math.max(0, held) + undeletable + object.notVisible + object.unread;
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
 * records of declared objects still active: those deactivated, the purge
 * keeps what they hang from in place, as it does for one a reload before
 * deactivated. A removal alone does not take them when the user may not
 * delete them. Empty when none holds any.
 */
export function deactivateWhatHoldsThem(
  previews: ReadonlyArray<{ objects: readonly PreviewedObject[] }>,
  { declared, heldByOthers }: DeactivatedHolders,
): string {
  const held = previews
    .flatMap(({ objects }) => objects)
    .filter((o) => (heldByOthers[o.objectApiName] ?? 0) > 0 && heldByDeclared(o, declared));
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

/** What {@link keptUnderDeactivated} and {@link heldUnderDeactivated} read of the target. */
export interface DeactivatedHoldReads {
  describe(objectApiName: string): Promise<TargetObjectDescribe>;
  /** Every row a statement selects. */
  query(soql: string): Promise<Array<Record<string, unknown>>>;
}

/** The reads of {@link DeactivatedHoldReads} on the org `orgId` names. */
export function deactivatedHoldReads(
  access: Pick<TargetOrgAccess, 'describe' | 'query'>,
  orgId: string,
): DeactivatedHoldReads {
  return {
    describe: (objectApiName) => access.describe(orgId, objectApiName),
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

/** A record of a declared object, as read under the record it hangs from. */
interface DeclaredRecord {
  key: string;
  /** False when its field says the purge, or someone, deactivated it. */
  active: boolean;
}

/**
 * The records of declared objects hanging from each of `ids`, records of
 * `parent`, through a relationship the target deletes along, or refuses the
 * parent's delete over ({@link tiesOf}), by the key of the record each hangs
 * from. Read by the parents, never by the records a purge deactivates: a
 * contact made by hand under an account, or one an earlier reload
 * deactivated, is none of those, and the account deleted takes it along.
 *
 * @returns `undescribed` when the parent's describe failed, `unread` when a
 *   read of what hangs from it did.
 */
async function declaredUnder(
  reads: DeactivatedHoldReads,
  parent: string,
  ids: readonly string[],
  declared: Readonly<Record<string, string>>,
): Promise<Map<string, DeclaredRecord[]> | 'undescribed' | 'unread'> {
  let children: ReadonlyArray<{ childSObject: string; field: string }>;
  try {
    children = tiesOf(await reads.describe(parent)).filter(({ childSObject }) =>
      isDeclared(declared, childSObject),
    );
  } catch {
    return 'undescribed';
  }
  const under = new Map<string, DeclaredRecord[]>();
  try {
    for (const { childSObject, field } of children) {
      const flag = declared[childSObject];
      for (const row of await rowsBy(reads, childSObject, field, ids, [field, flag])) {
        const points = row[field];
        if (typeof points !== 'string' || typeof row.Id !== 'string') continue;
        const held = under.get(recordKey(points)) ?? [];
        held.push({ key: recordKey(row.Id), active: row[flag] !== false });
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
 * with it, up to the top, for the same two reasons. A parent whose
 * children could not be read is left in place too. Kept so at every reload:
 * each one leaves the parent beside the one it inserts.
 *
 * @returns Per object, how many it left in place; empty when none.
 */
export async function keptUnderDeactivated(
  reads: DeactivatedHoldReads,
  residuals: Map<string, string[]>,
  declared: Readonly<Record<string, string>>,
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
    if (under === 'undescribed') continue;
    const held = keep(parent, under === 'unread' ? under : new Set(under.keys()));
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
 * object, hangs from ({@link tiesOf}).
 * `unread` when a read of those records failed; none when the target does not
 * describe the parent.
 */
async function parentsOf(
  reads: DeactivatedHoldReads,
  parent: string,
  children: ReadonlyMap<string, readonly string[]>,
): Promise<Set<string> | 'unread'> {
  const parents = new Set<string>();
  const described = await reads.describe(parent).catch(() => undefined);
  try {
    for (const { childSObject, field } of described ? tiesOf(described) : []) {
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

/**
 * Per object whose records of the loads a removal preview holds for records
 * of declared objects alone, how many of them hold one that is not the
 * loads' (`loads`) and still active by its field: made by hand under it
 * since, or brought back. The purge keeps such a record in place, and the
 * reload would stand beside it, as it would beside one a removal keeps. One
 * of the loads', or one an earlier reload deactivated and kept under it —
 * its field false —, holds nothing.
 *
 * An object whose records could not be described or read is left out, and
 * counted as the preview counts it (see {@link leftByRemovalOf}).
 *
 * @param records - The records of the loads the reload replaces, per object.
 * @param loads - The keys of those records, and of those taken back first.
 */
export async function heldUnderDeactivated(
  reads: DeactivatedHoldReads,
  previews: ReadonlyArray<{ objects: readonly PreviewedObject[] }>,
  records: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  declared: Readonly<Record<string, string>>,
  loads: ReadonlySet<string>,
): Promise<Record<string, number>> {
  const asked = new Set(
    previews.flatMap(({ objects }) =>
      objects
        .filter((object) => (object.keptDependents ?? 0) > 0 && heldByDeclared(object, declared))
        .map((object) => object.objectApiName),
    ),
  );
  const held: Record<string, number> = {};
  for (const parent of asked) {
    // Each record once, by its id as the load kept it.
    const byKey = new Map(
      records
        .filter((r) => r.objectApiName === parent)
        .flatMap((r) => r.ids.map((id) => [recordKey(id), id] as const)),
    );
    const ids = [...byKey.values()];
    const under = await declaredUnder(reads, parent, ids, declared);
    if (typeof under === 'string') continue;
    held[parent] = [...under.values()].filter((children) =>
      children.some((child) => child.active && !loads.has(child.key)),
    ).length;
  }
  return held;
}
