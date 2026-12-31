/**
 * The picklists the target requires, in the rows of a Sync that anonymizes.
 *
 * The anonymization empties a picklist it recognizes — a gender, a country —,
 * as no made-up value is one of its list. Where the target requires one, it
 * refused each record so emptied (`REQUIRED_FIELD_MISSING`), with what hangs
 * from it, where a clone wrote it: it takes the first value its record type
 * allows, the same for every record of the type, which says nothing of whom it
 * is about (`requiredLists.ts`). Given before a bidirectional run compares the
 * rows with the target's: an earlier run wrote that value there. The run's
 * results name the field, how many rows and the value given.
 */

import type { PicklistChange } from '../forge/stages/RecordTypePicklists.js';
import type { RequiredLists, TypeOfARecord } from '../forge/stages/requiredLists.js';
import type { SyncRecordTypes } from './syncRecordTypes.js';
import { listedFieldsOf, type TargetWriteFields } from './targetWriteFields.js';

export interface EmptiedLists {
  readonly objectApiName: string;
  /** The rows as anonymized, by the target's names: changed in place. */
  readonly rows: readonly Record<string, unknown>[];
  /** The required picklists the anonymization emptied of each, by its place. */
  readonly emptied: (index: number) => readonly string[];
  /** The object as the target describes it; null when it would not. */
  readonly target: Pick<TargetWriteFields, 'requiredLists' | 'fields'> | null | undefined;
  readonly lists: RequiredLists;
  /** The record types of both orgs matched; one unread is told by the write. */
  readonly recordTypes?: () => Promise<Pick<SyncRecordTypes, 'mappings'> | undefined>;
}

/**
 * Give each row a value in the required picklists the anonymization emptied.
 *
 * @returns What each row was given, by its place.
 */
export async function fillEmptiedLists({
  objectApiName,
  rows,
  emptied,
  target,
  lists,
  recordTypes,
}: EmptiedLists): Promise<Map<number, PicklistChange[]>> {
  if (!target?.requiredLists) return new Map();
  const typeOf = async (index: number): Promise<TypeOfARecord | undefined> => {
    const read = rows[index]['RecordTypeId'];
    if (typeof read !== 'string' || read === '') return undefined;
    const types = await recordTypes?.().catch(() => undefined);
    const mapped = types?.mappings.find(
      ({ sourceId }) => sourceId.slice(0, 15) === read.slice(0, 15),
    );
    return mapped && { id: mapped.targetId, developerName: mapped.developerName };
  };
  return lists.fillEmptied(objectApiName, rows, emptied, typeOf, listedFieldsOf(target));
}

/**
 * Of the values given, those each row still holds once the configuration's
 * transforms and add-ons went over it: what they write there is its own.
 */
export function givenStillHeld(
  given: ReadonlyMap<number, readonly PicklistChange[]>,
  rows: readonly Readonly<Record<string, unknown>>[],
): PicklistChange[][] {
  return [...given].map(([index, changes]) =>
    changes.filter(({ field, replacedBy }) => rows[index]?.[field] === replacedBy),
  );
}
