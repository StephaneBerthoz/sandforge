/**
 * How Sync finds the target's records of an object of an SFDMU export, from
 * the `externalId` the export gives it.
 *
 * SFDMU matches on any field, on several joined by `;`, and on a parent's
 * field written as a path (`Account.Name`). The import carried one plain
 * field as an External ID, on which Salesforce upserts only when the field is
 * one, and dropped every other key: most exports were refused at their first
 * run, or could not be saved.
 */

import { SYNC_MATCH_KEY_MAX_FIELDS } from '@sandforge/shared';
import { validateSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { contactPointOf } from '../../core/precheck/PIIDetector.js';

/** What the key of an entry is read from. */
export interface SfdmuKeyedEntry {
  object: string;
  /** SFDMU's operation, as the importer reads it. */
  sfdmuOperation: string;
  externalId?: string | undefined;
  /** The name a field mapping gives a field in the target, or the field's own. */
  targetNameOf: (field: string) => string;
}

/** The key of an object, as its Sync configuration holds it. */
export interface SfdmuKey {
  externalIdField?: string;
  matchKey?: string[];
  /** The export names no key: SFDMU goes by the name field. */
  byDefault?: true;
  /** `Name` became `LastName` and `FirstName`, on a contact or a lead. */
  personName?: true;
  /**
   * The key is not carried: `fields`, Sync has no such key; `parent`, it goes
   * through a parent the export does not match on that field; `unnamedParent`,
   * through a relationship no object of the export is named after, whose
   * lookup is `lookup`.
   */
  notCarried?: 'fields' | 'parent' | 'unnamedParent';
  /** The lookup of the relationship an `unnamedParent` key goes through, by the target's name. */
  lookup?: string;
}

/** Why a key through a parent is not carried. */
type ParentNotCarried = { notCarried: 'parent' } | { notCarried: 'unnamedParent'; lookup: string };

/** The field SFDMU keys an object on when its entry names none. */
const DEFAULT_KEY = 'Name';

/**
 * The objects whose `Name` is made of the first and last names: the org lets
 * no one write it, so no key can hold it.
 */
const PERSON_NAMED: ReadonlySet<string> = new Set(['contact', 'lead']);

/** A parent's field, one relationship away: `Account.Name`, `Account__r.Name`. */
const PARENT_PATH = /^([A-Za-z][A-Za-z0-9_]*)\.([A-Za-z][A-Za-z0-9_]*)$/;

/**
 * The standard relationships whose object is known by their name, though they
 * are not named after it: a user, a record type, or the object itself. The
 * export copies none of the first two, and the lookup to the last is set only
 * once its records are written.
 */
const KNOWN_PARENTS: ReadonlySet<string> = new Set([
  'recordtype',
  'owner',
  'createdby',
  'lastmodifiedby',
  'manager',
  'parent',
  'reportsto',
  'masterrecord',
]);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Whether a parent's fields a key names are the API name of the record type.
 * A run maps each record's type to the target's of that API name before it
 * looks for its key, so the lookup says the same as the name does; the label
 * may differ from org to org.
 */
function namesRecordType(relationship: string, fields: readonly string[]): boolean {
  return (
    same(relationship, 'RecordType') &&
    fields.length > 0 &&
    fields.every((field) => same(field, 'DeveloperName'))
  );
}

/** Whether SFDMU finds an entry's records in the target by its key. */
function matches(entry: SfdmuKeyedEntry): boolean {
  return entry.sfdmuOperation === 'Update' || entry.sfdmuOperation === 'Upsert';
}

/** Whether a lookup at an entry's records is pointed at those its key finds, written or not. */
function linkedByKey(entry: SfdmuKeyedEntry): boolean {
  return matches(entry) || entry.sfdmuOperation === 'Readonly';
}

/** The parts of an entry's key, `Name;Phone` in two, or SFDMU's default. */
function partsOf(entry: SfdmuKeyedEntry): string[] {
  const parts = (entry.externalId ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return parts.length > 0 ? parts : [DEFAULT_KEY];
}

/** The fields of a parent a key names through one relationship. */
function askedOf(relationship: string, parts: readonly string[]): string[] {
  return parts.flatMap((part) => {
    const path = PARENT_PATH.exec(part);
    return path && same(path[1], relationship) ? [path[2]] : [];
  });
}

/**
 * The lookup a relationship goes by, when the export upserts, updates or only
 * reads the parent it points at by those fields, alone or among others: the record the
 * lookup is then pointed at holds them, so it is one SFDMU would have found by
 * them. The key is not carried otherwise, the object itself as its own parent
 * included, whose lookup is set only once its records are written. The record
 * type asks nothing of the export, which cannot copy one: see
 * `namesRecordType`.
 *
 * The export describes no lookup, so the parent is told by its name alone:
 * `Product2` for `Product2.Name` and `Product.Name`; `Region__c`, or else
 * `Region`, for `Region__r.Name`. A relationship named otherwise than its
 * object, `Primary_Contact__r` to a contact, names none of the export's: said
 * to be a parent the export does not match on the same field, it was, in an
 * export that upserts its contacts on that very field.
 */
function lookupThrough(
  relationship: string,
  fields: readonly string[],
  entry: SfdmuKeyedEntry,
  entries: readonly SfdmuKeyedEntry[],
): { lookup: string } | ParentNotCarried {
  if (namesRecordType(relationship, fields)) return { lookup: entry.targetNameOf('RecordTypeId') };
  const custom = /^(.+)__r$/i.exec(relationship)?.[1];
  const name = custom ?? relationship;
  const parent = [...(custom === undefined ? [] : [`${custom}__c`]), name, `${name}2`]
    .map((object) => entries.find((other) => same(other.object, object)))
    .find((found) => found !== undefined);
  const lookup = entry.targetNameOf(custom === undefined ? `${relationship}Id` : `${custom}__c`);
  if (!parent && !KNOWN_PARENTS.has(relationship.toLowerCase())) {
    return { notCarried: 'unnamedParent', lookup };
  }
  if (!parent || parent === entry || !linkedByKey(parent)) return { notCarried: 'parent' };
  const key = partsOf(parent);
  if (!fields.every((field) => key.some((part) => same(part, field)))) {
    return { notCarried: 'parent' };
  }
  return { lookup };
}

/**
 * The key an entry's configuration takes, by the target's names.
 *
 * - An upsert on one custom field keeps it as its External ID, which most
 *   exports made for SFDMU create for it.
 * - Any other field, and up to five of them, are fields to match on
 *   (`SyncObjectConfig.matchKey`), an update's custom field included: Sync's
 *   update has no External ID.
 * - A parent's field is the lookup to that parent: see `lookupThrough`.
 * - `Id` is no key, as SFDMU's own default for an insert or a delete.
 *
 * @param entries - Every entry the configuration takes, the parents among them.
 */
export function sfdmuKeyOf(entry: SfdmuKeyedEntry, entries: readonly SfdmuKeyedEntry[]): SfdmuKey {
  const written = entry.externalId?.trim() ?? '';
  if (!matches(entry)) {
    const field = entry.targetNameOf(written);
    return field !== 'Id' && validateSoqlIdentifier(field) ? { externalIdField: field } : {};
  }
  const parts = partsOf(entry);
  if (parts.length === 1 && same(parts[0], 'Id')) return {};

  const byDefault = written === '' ? { byDefault: true as const } : {};
  // The one key an upsert has beside fields to match on.
  const asExternalId = entry.sfdmuOperation === 'Upsert' && parts.length === 1 && written !== '';
  const fields: string[] = [];
  let personName = false;
  // Counted before a parent is looked for: with five lookups found, a key of
  // six parts is still none.
  const asked = new Set(parts.map((part) => (PARENT_PATH.exec(part)?.[1] ?? part).toLowerCase()));
  if (asked.size > SYNC_MATCH_KEY_MAX_FIELDS) return { notCarried: 'fields' };
  for (const part of parts) {
    const relationship = PARENT_PATH.exec(part)?.[1];
    if (relationship !== undefined) {
      const through = lookupThrough(relationship, askedOf(relationship, parts), entry, entries);
      if ('notCarried' in through) return through;
      fields.push(through.lookup);
      continue;
    }
    const field = entry.targetNameOf(part);
    if (!validateSoqlIdentifier(field) || same(field, 'Id')) return { notCarried: 'fields' };
    if (same(field, 'Name') && PERSON_NAMED.has(entry.object.toLowerCase())) {
      personName = true;
      fields.push('LastName', 'FirstName');
    } else if (asExternalId && /__c$/i.test(field)) {
      return { externalIdField: field };
    } else {
      fields.push(field);
    }
  }
  const matchKey = fields.filter(
    (field, at) => fields.findIndex((other) => same(other, field)) === at,
  );
  if (matchKey.length > SYNC_MATCH_KEY_MAX_FIELDS) return { notCarried: 'fields' };
  return { matchKey, ...byDefault, ...(personName ? { personName: true as const } : {}) };
}

/** How Sync finds the records of an object the export only reads (`Readonly`). */
export type SfdmuReadOnlyKey =
  | { matchKey: string[] }
  /** Keyed on Id: a lookup at one of its records goes with the id the source holds. */
  | { byId: true }
  /** More fields than a key holds, or a parent further than one relationship away. */
  | { notCarried: true };

/**
 * The key of an object the export only reads, by the target's names. Nothing
 * of it is written: `Name` finds a contact as SFDMU has it find one, and a
 * parent's field is read through its relationship in both orgs, whatever the
 * export does of that parent.
 */
export function sfdmuReadOnlyKeyOf(
  entry: Pick<SfdmuKeyedEntry, 'externalId' | 'targetNameOf' | 'object' | 'sfdmuOperation'>,
): SfdmuReadOnlyKey {
  const parts = partsOf(entry);
  if (parts.length === 1 && same(parts[0], 'Id')) return { byId: true };
  const fields = parts.map((part) => (PARENT_PATH.test(part) ? part : entry.targetNameOf(part)));
  const matchKey = fields.filter(
    (field, at) => fields.findIndex((other) => same(other, field)) === at,
  );
  const held = matchKey.every(
    (field) => PARENT_PATH.test(field) || (validateSoqlIdentifier(field) && !same(field, 'Id')),
  );
  return held && matchKey.length <= SYNC_MATCH_KEY_MAX_FIELDS ? { matchKey } : { notCarried: true };
}

/**
 * The fields of a key named for an email address or a phone number. A run
 * writes the fields an object is matched or keyed on as read, never
 * neutralized (`neutralizeSyncRows`), so these reach the target as the source
 * holds them. Read by the name alone, as no org is read yet: as the run reads
 * a text field's.
 */
export function contactPointsOfKey(key: SfdmuKey): string[] {
  const fields = key.matchKey ?? (key.externalIdField ? [key.externalIdField] : []);
  return fields.filter((field) => contactPointOf(field, 'string') !== undefined);
}
