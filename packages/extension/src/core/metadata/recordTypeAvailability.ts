/**
 * Whether the user a write runs as may use the record types it is about to
 * send.
 *
 * A record type can exist in the target org, be active, carry the very API
 * name the source uses — and still be refused, because the running user's
 * profile and permission sets do not grant it. The describe says so, for the
 * user who asks, in `recordTypeInfos[].available`. Nothing read it: a run
 * found out record by record, from an `INVALID_CROSS_REFERENCE_KEY` that names
 * the id and not the reason, after the parents had been written and with the
 * object's children left pointing at nothing.
 *
 * This reads the describe a writer already holds — never one more — and says,
 * before the write, which record type stops which records, and what to do.
 */

import * as z from 'zod';
import {
  partsOfRecordTypeName,
  recordTypeNameOf,
  type NamespacedRecordType,
  type RecordTypeNameParts,
} from './recordTypeNames.js';

/** A record type as the describe reports it for the running user. */
export interface RecordTypeAvailability {
  /** The record type's id, as the describe gives it (18 characters). */
  recordTypeId: string;
  /**
   * API name: `ns__Retail` for a package's record type once named by its
   * `RecordType` row ({@link withRecordTypeNames}), the describe's own
   * otherwise; the label stands in on an API version that leaves it out.
   */
  developerName: string;
  /**
   * The package's namespace, `null` for the org's own, as the `RecordType`
   * row of the same id says it; absent when no row named it.
   */
  namespacePrefix?: string | null;
  /** Label. */
  name: string;
  /** Whether the running user may create records of this type. */
  available: boolean;
  /** Whether it is active in the org. An API version that leaves it out is read as active. */
  active: boolean;
  /** The master record type, the one a record carries when its object has no type of its own. */
  master: boolean;
  /** Whether it is the running user's default for the object. */
  defaultRecordTypeMapping: boolean;
}

/** Records of one object held back by one record type. */
export interface UnavailableRecordTypeUse {
  /** Object the records belong to. */
  objectApiName: string;
  /** The record type they carry, in the target org. */
  recordTypeId: string;
  /** Its API name. */
  developerName: string;
  /** Its label. */
  name: string;
  /**
   * The record type is inactive rather than withheld from the user: activating
   * it is the fix, not granting access.
   */
  inactive: boolean;
  /** How many of the records carry it. */
  recordCount: number;
  /**
   * Set when the target has no record type of the id at all
   * ({@link recordTypesTheTargetLacks}): `recordTypeId` is then the source's,
   * as the write would send it, and the names are the source's.
   */
  unmapped?: true;
  /** Of one unmapped, set when it is inactive in the source org, which no mapping reads. */
  inactiveInSource?: true;
}

/**
 * The code the messages below start with, so that a panel which translates
 * errors by their code can say what it means.
 */
export const RECORD_TYPE_UNAVAILABLE = 'RECORD_TYPE_UNAVAILABLE';

/** The code the messages of a record type the target has none of start with. */
export const RECORD_TYPE_UNMAPPED = 'RECORD_TYPE_UNMAPPED';

/** One entry of a describe's `recordTypeInfos`: external input, checked before it is read. */
const recordTypeInfoSchema = z
  .object({
    recordTypeId: z.string().regex(/^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/),
    developerName: z.string().min(1).optional(),
    name: z.string().optional(),
    available: z.boolean(),
    active: z.boolean().optional(),
    master: z.boolean().optional(),
    defaultRecordTypeMapping: z.boolean().optional(),
  })
  .loose();

/**
 * The record types of a describe, reduced to what the checks read. An entry
 * of the wrong shape is left out rather than guessed at; anything that is not
 * a list reads as no record type at all.
 *
 * @param raw - `recordTypeInfos` of a describe, as the org returned it.
 */
export function parseRecordTypeInfos(raw: unknown): RecordTypeAvailability[] {
  if (!Array.isArray(raw)) return [];
  const infos: RecordTypeAvailability[] = [];
  for (const entry of raw) {
    const parsed = recordTypeInfoSchema.safeParse(entry);
    if (!parsed.success) continue;
    const info = parsed.data;
    const name = info.name ?? info.developerName ?? info.recordTypeId;
    infos.push({
      recordTypeId: info.recordTypeId,
      // Both names of the master record type follow the org's language
      // (`Principal` in a French org), where every other type keeps its own.
      developerName: info.master === true ? 'Master' : (info.developerName ?? name),
      name,
      available: info.available,
      active: info.active ?? true,
      master: info.master ?? false,
      defaultRecordTypeMapping: info.defaultRecordTypeMapping ?? false,
    });
  }
  return infos;
}

/**
 * Ids compared on their first fifteen characters: the case-sensitive id both
 * forms share, so a 15-character value in a record matches the 18-character
 * one of the describe.
 */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The describe's record types, each named by the `RecordType` row of the same
 * id: `ns__Retail` for a package's, with its namespace.
 *
 * Joined by id, never by name. Whether the describe's `developerName` carries
 * a package's namespace is not relied on: it may be the bare DeveloperName or
 * the qualified one, and either way the row's name replaces it. An entry no
 * row has — the master record type, which the table never holds, or rows
 * that could not be read — keeps the describe's name, its namespace unsaid.
 */
export function withRecordTypeNames(
  infos: readonly RecordTypeAvailability[],
  rows: readonly NamespacedRecordType[],
): RecordTypeAvailability[] {
  if (rows.length === 0) return [...infos];
  const byId = new Map(rows.map((row) => [idKey(row.id), row]));
  return infos.map((info) => {
    const row = byId.get(idKey(info.recordTypeId));
    if (!row) return info;
    return {
      ...info,
      developerName: recordTypeNameOf(row),
      namespacePrefix: row.namespacePrefix ?? null,
    };
  });
}

/**
 * The namespace and DeveloperName of a describe's record type: from its row
 * when {@link withRecordTypeNames} named it, from its name otherwise.
 */
export function partsOfRecordType(info: RecordTypeAvailability): RecordTypeNameParts {
  const namespacePrefix = info.namespacePrefix;
  if (namespacePrefix === undefined) return partsOfRecordTypeName(info.developerName);
  const prefix = namespacePrefix ? `${namespacePrefix}__` : '';
  return {
    namespacePrefix,
    developerName: info.developerName.startsWith(prefix)
      ? info.developerName.slice(prefix.length)
      : info.developerName,
  };
}

/**
 * The record types among `records` the running user cannot use, with how
 * many records carry each.
 *
 * Only a record type the describe knows and reports unavailable is counted. A
 * record with no `RecordTypeId` takes the user's default and is fine; a value
 * the target does not know at all is a different fault — a type with no match
 * in the target — which the writers report on their own
 * ({@link recordTypesTheTargetLacks}). The master record
 * type is left to the platform, as the record type mapping leaves it.
 *
 * @param objectApiName - The object the records belong to.
 * @param records - The payloads about to be written, `RecordTypeId` as it will be sent.
 * @param infos - The target's record types for the object, for the running user.
 */
export function findUnavailableRecordTypes(
  objectApiName: string,
  records: ReadonlyArray<Record<string, unknown>>,
  infos: readonly RecordTypeAvailability[],
): UnavailableRecordTypeUse[] {
  if (infos.length === 0) return [];
  const counts = new Map<string, number>();
  for (const record of records) {
    const value = record['RecordTypeId'];
    if (typeof value !== 'string' || value.length < 15) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return unavailableRecordTypeUses(objectApiName, counts, infos);
}

/**
 * {@link findUnavailableRecordTypes} for a writer that knows how many records
 * carry each record type without holding the records — from a `GROUP BY
 * RecordTypeId` count, for one that reads an object a page at a time.
 *
 * @param countsById - Records per `RecordTypeId`, ids in either form.
 */
export function unavailableRecordTypeUses(
  objectApiName: string,
  countsById: ReadonlyMap<string, number>,
  infos: readonly RecordTypeAvailability[],
): UnavailableRecordTypeUse[] {
  if (infos.length === 0) return [];
  const byId = new Map(infos.map((info) => [idKey(info.recordTypeId), info]));
  const uses = new Map<string, UnavailableRecordTypeUse>();
  for (const [value, count] of countsById) {
    if (value.length < 15 || count <= 0) continue;
    const info = byId.get(idKey(value));
    if (!info || info.available || info.master) continue;
    const use = uses.get(info.recordTypeId);
    if (use) {
      use.recordCount += count;
    } else {
      uses.set(info.recordTypeId, {
        objectApiName,
        recordTypeId: info.recordTypeId,
        developerName: info.developerName,
        name: info.name,
        inactive: !info.active,
        recordCount: count,
      });
    }
  }
  return [...uses.values()].sort((a, b) => a.developerName.localeCompare(b.developerName));
}

/** The master record type's id, the same in every org, 15 or 18 characters. */
const MASTER_RECORD_TYPE_ID = /^012000000000000(AAA)?$/;

/**
 * The record types among those a write is about to send that the target has
 * none of — no record type of the object in the target carries the id, once
 * the record type mapping translated what it could — with how many records
 * carry each: a record type of the source with no active one of its API name
 * in the target, or inactive in the source, which no mapping reads. Sent,
 * every such record is refused, `INVALID_CROSS_REFERENCE_KEY: Record Type
 * ID: this ID value isn't valid for the user`, and nothing said why before
 * the write: run for real on a whole org, an opportunity of a record type
 * the target lacked went with the source's id, which its dry run had counted
 * as one to write.
 *
 * Told only from a describe that lists the object's record types, which
 * lists every one of the target, inactive and closed to the user included;
 * one that lists none says nothing. The master record type is left to the
 * platform. Each is named as `sourceTypes` names its id, by the id otherwise.
 *
 * @param countsById - Records per `RecordTypeId` as the write sends it, ids in either form.
 * @param infos - The target's record types for the object.
 * @param sourceTypes - The source's, for their names.
 */
export function recordTypesTheTargetLacks(
  objectApiName: string,
  countsById: ReadonlyMap<string, number>,
  infos: readonly RecordTypeAvailability[],
  sourceTypes: readonly RecordTypeAvailability[],
): UnavailableRecordTypeUse[] {
  if (infos.length === 0) return [];
  const known = new Set(infos.map((info) => idKey(info.recordTypeId)));
  const named = new Map(sourceTypes.map((type) => [idKey(type.recordTypeId), type]));
  const uses = new Map<string, UnavailableRecordTypeUse>();
  for (const [value, count] of countsById) {
    if (value.length < 15 || count <= 0 || MASTER_RECORD_TYPE_ID.test(value)) continue;
    const key = idKey(value);
    if (known.has(key)) continue;
    const use = uses.get(key);
    if (use) {
      use.recordCount += count;
      continue;
    }
    const source = named.get(key);
    uses.set(key, {
      objectApiName,
      recordTypeId: value,
      developerName: source?.developerName ?? value,
      name: source?.name ?? source?.developerName ?? value,
      inactive: false,
      recordCount: count,
      unmapped: true,
      ...(source && !source.active ? { inactiveInSource: true as const } : {}),
    });
  }
  return [...uses.values()].sort((a, b) => a.developerName.localeCompare(b.developerName));
}

/**
 * The query that counts an object's records per record type, for a writer
 * that reads the object a page at a time and has to know every record type
 * before the first page is written.
 *
 * @param objectApiName - An object name already checked as a SOQL identifier.
 */
export function recordTypeCountSoql(objectApiName: string): string {
  return `SELECT RecordTypeId, COUNT(Id) n FROM ${objectApiName} GROUP BY RecordTypeId`;
}

/** One row of {@link recordTypeCountSoql}: external input, checked before it is read. */
const recordTypeCountRowSchema = z
  .object({ RecordTypeId: z.string().nullable(), n: z.number().int().nonnegative() })
  .loose();

/**
 * Records per `RecordTypeId` from the rows of {@link recordTypeCountSoql}.
 * Records with no record type, and rows of the wrong shape, are left out.
 */
export function parseRecordTypeCounts(rows: unknown): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [id, n] of parseRecordTypeCountsWithMaster(rows)) {
    if (id) counts.set(id, n);
  }
  return counts;
}

/**
 * {@link parseRecordTypeCounts}, the records with no record type kept, under
 * `null`: the records on Master, which go in without one and get the type
 * the target gives the user the run writes as. Left out, a plan said nothing
 * of the very records the target gives a type of its own. Rows of the wrong
 * shape are left out.
 */
export function parseRecordTypeCountsWithMaster(rows: unknown): Map<string | null, number> {
  const counts = new Map<string | null, number>();
  if (!Array.isArray(rows)) return counts;
  for (const row of rows) {
    const parsed = recordTypeCountRowSchema.safeParse(row);
    if (!parsed.success) continue;
    const id = parsed.data.RecordTypeId || null;
    counts.set(id, (counts.get(id) ?? 0) + parsed.data.n);
  }
  return counts;
}

/** Whether `record` carries one of the record types in `uses`. */
export function carriesRecordType(
  record: Record<string, unknown>,
  uses: readonly UnavailableRecordTypeUse[],
): boolean {
  const value = record['RecordTypeId'];
  return typeof value === 'string' && uses.some((use) => idKey(use.recordTypeId) === idKey(value));
}

/** `12 Account records`, `1 Case record`. */
function countOf(use: UnavailableRecordTypeUse): string {
  return `${use.recordCount} ${use.objectApiName} record${use.recordCount === 1 ? '' : 's'}`;
}

/** `Partner_Account (Partner Account)`, or the API name alone when the label says the same. */
function titleOf(use: UnavailableRecordTypeUse): string {
  return use.name && use.name !== use.developerName
    ? `${use.developerName} (${use.name})`
    : use.developerName;
}

/**
 * Why an object is held back and what to do about it, for a module that has
 * no fallback for a record type and does not write the object at all.
 */
export function recordTypeBlockedReason(use: UnavailableRecordTypeUse): string {
  return blockedReason(use, true);
}

/**
 * {@link recordTypeBlockedReason} for a module whose user maps no record type:
 * Autopilot, which matches the two orgs' active types by API name and has no
 * mapping to offer, on its page or its command line. Its reason ended on "or
 * map it to one they have", a way through it did not have.
 *
 * A function apart rather than an option: the modules that map pass
 * {@link recordTypeBlockedReason} to `map`, which hands it an index second.
 */
export function recordTypeBlockedReasonWithoutMapping(use: UnavailableRecordTypeUse): string {
  return blockedReason(use, false);
}

/** {@link recordTypeBlockedReason}, with the mapping a module offers or not. */
function blockedReason(use: UnavailableRecordTypeUse, mapping: boolean): string {
  const uses = use.recordCount === 1 ? 'uses' : 'use';
  if (use.unmapped && use.inactiveInSource) {
    return mapping
      ? `${countOf(use)} ${uses} record type ${titleOf(use)}, which is inactive in the source ` +
          `org: no record type of the target org is mapped to it. Map it to one the running user ` +
          `has on ${use.objectApiName}.`
      : `${countOf(use)} ${uses} record type ${titleOf(use)}, which is inactive in the source ` +
          `org: the run matches only the active record types of the two orgs, by API name. ` +
          `Activate record type ${use.developerName} on ${use.objectApiName} in the source org, ` +
          `with one of that API name active in the target org.`;
  }
  if (use.unmapped) {
    return (
      `${countOf(use)} ${uses} record type ${titleOf(use)}, which has no active ` +
      `${use.objectApiName} record type of that API name in the target org. Create or activate ` +
      `record type ${use.developerName} on ${use.objectApiName} in the target org` +
      (mapping ? ', or map it to one the running user has.' : '.')
    );
  }
  if (use.inactive) {
    return (
      `${countOf(use)} ${uses} record type ${titleOf(use)}, which is inactive in the target ` +
      `org. Activate record type ${use.developerName} on ${use.objectApiName} in the target ` +
      `org` +
      (mapping ? ', or map it to an active one the running user has.' : '.')
    );
  }
  return (
    `${countOf(use)} ${uses} record type ${titleOf(use)}, which the running user cannot use ` +
    `in the target org. Give the running user access to record type ${use.developerName} on ` +
    `${use.objectApiName}` +
    (mapping ? ', or map it to one they have.' : '.')
  );
}

/** {@link recordTypeBlockedReason}, led by its code for a panel that translates errors by code. */
export function recordTypeBlockedMessage(use: UnavailableRecordTypeUse): string {
  return `${codeOf(use)}: ${recordTypeBlockedReason(use)}`;
}

/** {@link recordTypeBlockedReasonWithoutMapping}, led by its code as {@link recordTypeBlockedMessage}. */
export function recordTypeBlockedMessageWithoutMapping(use: UnavailableRecordTypeUse): string {
  return `${codeOf(use)}: ${recordTypeBlockedReasonWithoutMapping(use)}`;
}

/** The code a held-back record type's message starts with. */
function codeOf(use: UnavailableRecordTypeUse): string {
  return use.unmapped ? RECORD_TYPE_UNMAPPED : RECORD_TYPE_UNAVAILABLE;
}
