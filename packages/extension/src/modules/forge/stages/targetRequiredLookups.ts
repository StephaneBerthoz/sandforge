/**
 * The lookups the target asks of a row at its insert, where the source's
 * describe says a row may go without them: what the write is ordered on beside
 * the source's own required lookups, and what a simulation counts a row
 * refused for.
 *
 * A lookup may be required in the target alone. Ordered on the source's
 * describe, a clone sent an account before its contacts, without the contact
 * the target requires of it: the account was refused, and its orders and their
 * items with it, where the contacts first, then the account with its contact,
 * then each contact's account by the second pass would have gone in whole.
 */

import { isRequiredLookup, isSettableField, type ForgeGraphEdge } from '@sandforge/shared';
import type { FieldInfo } from '../ForgeExecutor.js';
import { stronglyConnected } from './cycleOrder.js';

const ORDER = 'Order';
const ACCOUNT_ID = 'AccountId';
const CONTRACT_ID = 'ContractId';

/**
 * Whether the target requires a field at insert and gives it no value of its
 * own: it may not be empty, a write can set it, the platform fills nothing in,
 * and it is no checkbox, which is never empty.
 */
export function requiredInTarget(field: FieldInfo): boolean {
  return (
    field.createable &&
    field.nillable === false &&
    field.defaultedOnCreate !== true &&
    field.calculated !== true &&
    field.type !== 'boolean'
  );
}

/**
 * Whether a field is the account of an order, which the platform asks for in
 * its own code, whatever the describe says: "REQUIRED_FIELD_MISSING: Select an
 * account.", answered to two orders whose account the target had refused.
 */
export function isAccountOfAnOrder(objectApiName: string, fieldName: string): boolean {
  return objectApiName === ORDER && fieldName === ACCOUNT_ID;
}

/**
 * Whether the platform refuses the row for want of the account of an order.
 * One that names a contract is counted as going in: the platform was seen to
 * refuse an order that names neither, never one under a contract.
 */
export function orderWithoutItsAccount(
  objectApiName: string,
  payload: Readonly<Record<string, unknown>>,
): boolean {
  const empty = (field: string): boolean => !payload[field];
  return objectApiName === ORDER && empty(ACCOUNT_ID) && empty(CONTRACT_ID);
}

/**
 * Whether the target's describe can order the write of an object further than
 * the source's: one of its lookups names another of `objects`, a write can
 * set it, and the source lets a row go without it.
 */
export function targetMayRequireMore(
  objectApiName: string,
  source: readonly FieldInfo[],
  objects: ReadonlySet<string>,
): boolean {
  return source.some(
    (field) =>
      field.isReference &&
      field.nillable !== false &&
      isSettableField(field) &&
      (field.referenceTo ?? []).some((parent) => parent !== objectApiName && objects.has(parent)),
  );
}

/**
 * The source fields of an object, each lookup the target requires at insert
 * said to be one its rows may not leave empty: under the name the run writes
 * it, for one a field map renames.
 *
 * @param target - The target's describe of the object; none, and the source's
 *   word stands.
 * @param renamed - The names the run writes the object's fields under, by the
 *   source's own.
 */
export function asTheTargetRequires(
  objectApiName: string,
  source: readonly FieldInfo[],
  target: readonly FieldInfo[] | undefined,
  renamed: Readonly<Record<string, string>> = {},
): readonly FieldInfo[] {
  const required = new Set((target ?? []).filter(requiredInTarget).map((field) => field.name));
  const asked = (field: FieldInfo): boolean =>
    field.isReference &&
    field.nillable !== false &&
    (required.has(renamed[field.name] ?? field.name) ||
      isAccountOfAnOrder(objectApiName, field.name));
  return source.some(asked)
    ? source.map((field) => (asked(field) ? { ...field, nillable: false } : field))
    : source;
}

/**
 * An edge for each lookup a row may not leave empty and a write can set, from
 * each object it can name to the one that holds it, both among `objects`.
 */
export function requiredLookupEdges(
  objects: ReadonlySet<string>,
  fieldsByObject: ReadonlyMap<string, readonly FieldInfo[]>,
): ForgeGraphEdge[] {
  const edges: ForgeGraphEdge[] = [];
  for (const [child, fields] of fieldsByObject) {
    for (const field of fields) {
      if (
        !field.isReference ||
        !isSettableField(field) ||
        !isRequiredLookup(child, field.name, field.nillable)
      ) {
        continue;
      }
      for (const parent of field.referenceTo ?? []) {
        if (parent === child || !objects.has(parent)) continue;
        edges.push({
          sourceObject: parent,
          targetObject: child,
          relationshipName: field.name,
          type: 'lookup',
          required: true,
        });
      }
    }
  }
  return edges;
}

/** A field of a describe, as much as {@link lookupsOfARequiredCycle} reads of it. */
interface DescribedLookup {
  readonly name: string;
  readonly createable: boolean;
  readonly nillable: boolean;
  readonly defaultedOnCreate: boolean;
  readonly referenceTo: readonly string[];
}

/** A lookup no order of the write fills in, and the object it names. */
export interface UnfillableLookup {
  readonly objectApiName: string;
  readonly field: string;
  readonly parent: string;
}

/**
 * The lookups the target requires that no order of the write can fill in: each
 * at an object whose own rows wait, by such lookups, for those that hold it.
 * One that can name several objects names none of them here.
 *
 * @param targetFields - The target's describe of each object the run writes.
 */
export function lookupsOfARequiredCycle(
  targetFields: ReadonlyMap<string, readonly DescribedLookup[]>,
): UnfillableLookup[] {
  const lookups = [...targetFields].flatMap(([objectApiName, fields]) =>
    fields.flatMap((field): UnfillableLookup[] => {
      const [parent, ...others] = field.referenceTo;
      return field.createable &&
        !field.nillable &&
        !field.defaultedOnCreate &&
        parent !== undefined &&
        others.length === 0 &&
        parent !== objectApiName &&
        targetFields.has(parent)
        ? [{ objectApiName, field: field.name, parent }]
        : [];
    }),
  );
  const groupOf = new Map<string, readonly string[]>();
  const edges = lookups.map(({ objectApiName, parent }) => ({
    sourceObject: parent,
    targetObject: objectApiName,
  }));
  for (const group of stronglyConnected([...targetFields.keys()], edges)) {
    for (const name of group) groupOf.set(name, group);
  }
  return lookups.filter(({ objectApiName, parent }) =>
    groupOf.get(parent)?.includes(objectApiName),
  );
}
