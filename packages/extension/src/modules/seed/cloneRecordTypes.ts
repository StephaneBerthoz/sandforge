/**
 * The record types a clone writes its records with: those of the target,
 * whose ids are its own.
 */

import {
  parseRecordTypeInfos,
  partsOfRecordType,
  recordTypeBlockedMessageWithoutMapping,
  recordTypeBlockedReasonWithoutMapping,
  recordTypesTheTargetLacks,
  unavailableRecordTypeUses,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import { recordTypeMatchKey } from '../../core/metadata/recordTypeNames.js';
import { withoutMasterRecordType } from '../sync/RecordTypeMapper.js';

/** Ids compared on their first fifteen characters, the ones both forms share. */
const idKey = (id: string): string => id.slice(0, 15);

const matchKey = (type: RecordTypeAvailability): string =>
  recordTypeMatchKey({ id: type.recordTypeId, ...partsOfRecordType(type) });

/**
 * The target's id of each of the source's record types that goes in under
 * another: the active one of its API name, by the source id's first fifteen
 * characters. One the target knows by its id keeps it, and is not here.
 */
function targetIdsByName(
  sourceTypes: readonly RecordTypeAvailability[],
  targetTypes: readonly RecordTypeAvailability[],
): Map<string, string> {
  const known = new Set(targetTypes.map((type) => idKey(type.recordTypeId)));
  const byName = new Map<string, string | undefined>();
  for (const type of targetTypes) {
    if (!type.active || type.master) continue;
    // Two of one name, a package's and the org's own, are told apart by
    // neither describe: no guess is made between them.
    byName.set(matchKey(type), byName.has(matchKey(type)) ? undefined : type.recordTypeId);
  }
  const targetIdOf = new Map<string, string>();
  for (const type of sourceTypes) {
    if (!type.active || type.master || known.has(idKey(type.recordTypeId))) continue;
    const mapped = byName.get(matchKey(type));
    if (mapped !== undefined) targetIdOf.set(idKey(type.recordTypeId), mapped);
  }
  return targetIdOf;
}

/**
 * Put on each record the target's record type of the same API name, as
 * Forge, Sync and Autopilot map it, active in both orgs. Sent with the id the
 * source holds, every record was refused between two orgs that do not come
 * from one production: "Record Type ID: this ID value isn't valid for the
 * user". An id the target knows is kept, and a record on the master type goes
 * without one, for the target to give it the user's default.
 *
 * @param payloads - The records about to be written; their `RecordTypeId` is set here.
 * @param sourceTypes - The record types of the object in the source, from its describe.
 * @param targetTypes - The target's. None listed says nothing: ids go as read.
 * @returns Per record, index-aligned, why it cannot be written: its record
 *   type has no active one of its API name in the target.
 */
export function mapCloneRecordTypes(
  objectApiName: string,
  payloads: Record<string, unknown>[],
  sourceTypes: readonly RecordTypeAvailability[],
  targetTypes: readonly RecordTypeAvailability[],
): Array<string | undefined> {
  const targetIdOf = targetIdsByName(sourceTypes, targetTypes);
  const counts = new Map<string, number>();
  for (const payload of payloads) {
    if (!('RecordTypeId' in withoutMasterRecordType(payload))) delete payload['RecordTypeId'];
    const value = payload['RecordTypeId'];
    if (typeof value !== 'string') continue;
    const id = targetIdOf.get(idKey(value)) ?? value;
    payload['RecordTypeId'] = id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const why = new Map(
    recordTypesTheTargetLacks(objectApiName, counts, targetTypes, sourceTypes).map((use) => [
      idKey(use.recordTypeId),
      recordTypeBlockedMessageWithoutMapping(use),
    ]),
  );
  return payloads.map((payload) => {
    const value = payload['RecordTypeId'];
    return typeof value === 'string' ? why.get(idKey(value)) : undefined;
  });
}

/** What an org's describe says of an object's record types and of their field. */
export interface RecordTypesDescribed {
  readonly fields: ReadonlyArray<{ readonly name: string; readonly createable?: boolean }>;
  readonly recordTypeInfos?: unknown;
}

const recordTypeFieldOf = (describe: RecordTypesDescribed | undefined) =>
  describe?.fields.find((field) => field.name === 'RecordTypeId');

/**
 * The record types an org lists of an object whose records are read with
 * one: none of one that has no `RecordTypeId`. The source's, which the clone
 * reads whether or not its user there may create with one.
 */
export function recordTypesRead(
  describe: RecordTypesDescribed | undefined,
): RecordTypeAvailability[] {
  return recordTypeFieldOf(describe) ? parseRecordTypeInfos(describe?.recordTypeInfos) : [];
}

/**
 * The record types an org lists of an object whose records go in with one:
 * none of one that has no `RecordTypeId`, or lets nobody create with it, as
 * the clone then leaves the field out.
 */
export function recordTypesWritten(
  describe: RecordTypesDescribed | undefined,
): RecordTypeAvailability[] {
  return recordTypeFieldOf(describe)?.createable === false ? [] : recordTypesRead(describe);
}

/** The target's id a record of the clone goes in with, and whether the run holds it back for it. */
export interface TypeWritten {
  /** None for a record the target gives its default type to. */
  readonly id?: string;
  readonly held: boolean;
}

/**
 * What a record of a record type of the source goes in with, for a preview
 * that reads the type of some records: told as {@link mapCloneRecordTypes}
 * maps the types it writes.
 */
export function typeWrittenOf(
  objectApiName: string,
  source: RecordTypesDescribed | undefined,
  target: RecordTypesDescribed | undefined,
): (recordTypeId: string) => TypeWritten {
  const [read, written] = [recordTypesRead(source), recordTypesWritten(target)];
  const known = new Map<string, TypeWritten>();
  return (RecordTypeId) => {
    let type = known.get(RecordTypeId);
    if (!type) {
      const row: Record<string, unknown> = { RecordTypeId };
      const held = mapCloneRecordTypes(objectApiName, [row], read, written)[0] !== undefined;
      const id = row['RecordTypeId'];
      type = { held, ...(typeof id === 'string' ? { id } : {}) };
      known.set(RecordTypeId, type);
    }
    return type;
  };
}

/** Whether the run holds back the records of a record type of the source: see {@link typeWrittenOf}. */
export function typesHeldBack(
  objectApiName: string,
  source: RecordTypesDescribed | undefined,
  target: RecordTypesDescribed | undefined,
): (recordTypeId: string) => boolean {
  const written = typeWrittenOf(objectApiName, source, target);
  return (recordTypeId) => written(recordTypeId).held;
}

/** The records of an object a clone will not write, for the record types they carry. */
export interface CloneRowsHeldBack {
  /** How many. */
  records: number;
  /** Set when a type closed to the user holds back every record of the object, whatever its type. */
  wholeObject?: true;
  /** Per record type, why and what to change, in words without a code. */
  why: string[];
}

/**
 * What {@link mapCloneRecordTypes} and the check that follows it will hold
 * back of an object, for the preview, which holds counts and not the records:
 * counted among those to clone, a record of a type the target lacks was
 * announced by the preview and failed by the run.
 *
 * @param countsById - Records per `RecordTypeId` in the source, ids in either form.
 * @param total - Every record of the object the clone would send.
 * @returns undefined when none is held back.
 */
export function rowsHeldBackByRecordType(
  objectApiName: string,
  countsById: ReadonlyMap<string, number>,
  total: number,
  sourceTypes: readonly RecordTypeAvailability[],
  targetTypes: readonly RecordTypeAvailability[],
): CloneRowsHeldBack | undefined {
  const targetIdOf = targetIdsByName(sourceTypes, targetTypes);
  const sent = new Map<string, number>();
  for (const [value, count] of countsById) {
    const id = targetIdOf.get(idKey(value)) ?? value;
    sent.set(id, (sent.get(id) ?? 0) + count);
  }
  const closed = unavailableRecordTypeUses(objectApiName, sent, targetTypes);
  if (closed.length > 0) {
    return {
      records: total,
      wholeObject: true,
      why: closed.map(recordTypeBlockedReasonWithoutMapping),
    };
  }
  const absent = recordTypesTheTargetLacks(objectApiName, sent, targetTypes, sourceTypes);
  if (absent.length === 0) return undefined;
  return {
    records: absent.reduce((sum, use) => sum + use.recordCount, 0),
    why: absent.map(recordTypeBlockedReasonWithoutMapping),
  };
}

/**
 * Whether any record type of the source would hold records back in the
 * target: what tells the preview to count the records per type. Between two
 * sandboxes of one org none does, and nothing more is asked of the source.
 */
export function mayHoldRowsBack(
  objectApiName: string,
  sourceTypes: readonly RecordTypeAvailability[],
  targetTypes: readonly RecordTypeAvailability[],
): boolean {
  const oneOfEach = new Map(
    sourceTypes.filter((type) => !type.master).map((type) => [type.recordTypeId, 1]),
  );
  return (
    rowsHeldBackByRecordType(objectApiName, oneOfEach, oneOfEach.size, sourceTypes, targetTypes) !==
    undefined
  );
}
