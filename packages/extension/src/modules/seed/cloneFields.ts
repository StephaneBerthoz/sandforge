/**
 * Which fields a copy from another org reads of the source, and which of its
 * objects it offers: what the source's user may read, and what the target's
 * may create.
 *
 * Both went by what the source lets its own user create, which reading does
 * not take. A user who only reads the source, as the one an admin hands over
 * for a copy out of a production, was offered no object at all; and where one
 * did come through, its records were read with their ids and their lookups
 * alone, and went in empty.
 */

import { fieldsThatTellRowsNotSent } from '../../core/common/platformRecords.js';
import { currencyReadFor } from './cloneCurrencies.js';
import { personAccountFlagOf } from './clonePersonAccounts.js';

/** A field as an org's describe gives it, with what the copy asks of it. */
export interface CloneField {
  readonly name: string;
  readonly type: string;
  /** Whether the org lets its user create a record with it; unknown reads as let. */
  readonly createable?: boolean;
  readonly custom?: boolean;
  /** A formula, or a roll-up summary: no record is created with one. */
  readonly calculated?: boolean;
  readonly autoNumber?: boolean;
}

/** What a copy asks of a field of the target: its name, and whether its user creates with it. */
export type TargetFieldTaken = Pick<CloneField, 'name' | 'createable'>;

/** An object as an org lists it. */
export interface CloneListedObject {
  readonly name: string;
  readonly queryable: boolean;
  readonly createable: boolean;
}

/**
 * The dates a user who may set audit fields writes at an insert. Read only
 * when both orgs let them be set, as Forge writes them: with the target's
 * word alone, a copy whose user may set them there began to date its records
 * as the source's, years back.
 */
const AUDIT_DATES: ReadonlySet<string> = new Set([
  'CreatedDate',
  'LastModifiedDate',
  'SystemModstamp',
]);

/**
 * Whether a field of the source takes a value from someone, though perhaps
 * not from the user the source is read as: a custom field that is neither
 * computed nor numbered by the org does. Of a standard one, only the org's
 * word tells.
 */
export function holdsAValueSet(field: CloneField): boolean {
  return (
    field.createable !== false ||
    (field.custom === true && field.calculated !== true && field.autoNumber !== true)
  );
}

/**
 * The fields a copy reads of an object, its id first: those the source lets
 * its user create with and every lookup, those the target lets its own create
 * with, and those the target does not have, which are left out of every record
 * and have to be read to be named.
 *
 * @param source - The object's fields as the source describes them.
 * @param target - The same in the target; undefined, or empty, when unknown.
 */
export function fieldsACloneReads(
  source: readonly CloneField[],
  target?: readonly TargetFieldTaken[],
): string[] {
  const inTarget = new Map((target ?? []).map((field) => [field.name, field]));
  const names = new Set<string>(['Id']);
  for (const field of source) {
    if (field.createable || field.type === 'reference') {
      names.add(field.name);
      continue;
    }
    if (inTarget.size === 0 || AUDIT_DATES.has(field.name)) continue;
    const there = inTarget.get(field.name);
    if (there ? there.createable === true : holdsAValueSet(field)) names.add(field.name);
  }
  return [...names];
}

/**
 * The fields the clone reads of an object to know how to write its rows, and
 * writes in none: the flag that tells a person account's, the currency of a
 * row that takes its parent's, and what tells the rows no copy sends — a copy
 * of an event is told by `IsChild`, which no insert sets.
 */
export function fieldsReadForTheClone(
  objectApiName: string,
  source: Parameters<typeof currencyReadFor>[0],
): string[] {
  const listed = new Set(source.fields.map(({ name }) => name));
  return [
    ...personAccountFlagOf(objectApiName, source),
    ...currencyReadFor(source),
    ...fieldsThatTellRowsNotSent(objectApiName).filter((field) => listed.has(field)),
  ];
}

/**
 * Of the objects the source lists, those a copy can offer: its user reads
 * them, and a user of one of the two orgs creates them. One nobody creates in
 * either is written by the platform alone.
 *
 * @param target - The objects the target lists; undefined when no target is
 *   chosen yet, or it would not say: the source's word then stands alone.
 */
export function objectsToOffer<T extends CloneListedObject>(
  source: readonly T[],
  target?: readonly CloneListedObject[],
): T[] {
  const createdThere = new Set(
    (target ?? []).filter((object) => object.createable).map((object) => object.name),
  );
  return source.filter(
    (object) => object.queryable && (object.createable || createdThere.has(object.name)),
  );
}
