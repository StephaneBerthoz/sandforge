/** The records a run created without a record type: counted as they are written, said once in its summary. */

import type {
  RecordTypeGiven,
  RecordTypeGivenBasis,
  RecordTypeNamed,
  WithoutRecordTypeWhy,
} from '@sandforge/shared';
import type { RecordTypeAvailability } from '../../../core/metadata/recordTypeAvailability.js';
import { namesMasterRecordType } from '../../sync/RecordTypeMapper.js';
import type { ForgeStageConfig } from './ForgeStageConfig.js';
import type { CleanedRecord } from './RecordCleaner.js';

/**
 * The records of one object a run created without a record type, as it
 * counts them: how many and why, the type the target's describe says it gives
 * them, and, of a real run, the first of their ids, which the read after the
 * writes asks the target about.
 */
export interface RecordTypeTally {
  rows: number;
  why: Partial<Record<WithoutRecordTypeWhy, number>>;
  predicted?: RecordTypeNamed & { basis: RecordTypeGivenBasis };
  /** The object's record types in the target, named: what a type read back is said by. */
  types: readonly RecordTypeAvailability[];
  /** The first ids created, `RECORD_TYPE_READ_BACK_IDS` at most. */
  ids: string[];
  readBack?: RecordTypeGiven['readBack'];
}

/**
 * Why a row the run created went without a record type: the run writes no
 * `RecordTypeId` for its object — the source has none, or the user excluded
 * or renamed the field —; a decision sent its type to the target's default;
 * or the source holds it on Master. Read from the row as the source gave it.
 *
 * @param recordTypeWritten - Whether the write sends `RecordTypeId` for the object at all.
 */
export function withoutRecordTypeWhy(
  built: CleanedRecord | undefined,
  recordTypeWritten: boolean,
  decisions: ForgeStageConfig['recordTypeDecisions'],
): WithoutRecordTypeWhy {
  if (!built || !recordTypeWritten) return 'notRead';
  const read = built.source['RecordTypeId'];
  if (typeof read === 'string' && read !== '' && decisions.get(read)?.to === null) {
    return 'decidedDefault';
  }
  return 'RecordTypeId' in built.source && namesMasterRecordType(read)
    ? 'masterInSource'
    : 'notRead';
}

/** What a run's summary says of an object's records created without a record type, from its tally. */
export function recordTypeGivenOfTally(
  objectApiName: string,
  tally: RecordTypeTally,
): RecordTypeGiven {
  return {
    objectApiName,
    rows: tally.rows,
    why: { ...tally.why },
    ...(tally.predicted ? { predicted: { ...tally.predicted } } : {}),
    ...(tally.readBack
      ? {
          readBack: {
            ...tally.readBack,
            types: tally.readBack.types.map((type) => ({ ...type })),
          },
        }
      : {}),
  };
}
