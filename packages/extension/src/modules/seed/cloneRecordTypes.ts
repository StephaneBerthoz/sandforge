/**
 * The record types a clone writes its records with: those of the target,
 * whose ids are its own.
 */

import {
  partsOfRecordType,
  recordTypeBlockedMessageWithoutMapping,
  recordTypesTheTargetLacks,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import { recordTypeMatchKey } from '../../core/metadata/recordTypeNames.js';
import { withoutMasterRecordType } from '../sync/RecordTypeMapper.js';

/** Ids compared on their first fifteen characters, the ones both forms share. */
const idKey = (id: string): string => id.slice(0, 15);

const matchKey = (type: RecordTypeAvailability): string =>
  recordTypeMatchKey({ id: type.recordTypeId, ...partsOfRecordType(type) });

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
