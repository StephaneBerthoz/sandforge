/**
 * Why a backup in slices ended before it held every record, for its
 * notification: the sentence of the log, and the code the panel words it by
 * in the interface language, with what those words hold.
 */

import { SLICE_REFUSAL } from '@sandforge/shared';

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { BackupNotWholeError, BackupWriteError } from '../backupErrors.js';
import { SLICE_HALVINGS } from './sliceWords.js';

/** Why a backup in slices ended before it held every record. */
export type BackupStop =
  | { why: 'cancelled' }
  /** The object holds more rows than a set holds slices of. */
  | { why: 'tooManyRows'; object: string; most: number; size: number }
  /** The org would not read a slice in time, halved as often as it may be. */
  | { why: 'tooHeavy'; object: string; halved: number; error: unknown }
  /** The snapshot of a slice was refused by the org, or by the disk. */
  | { why: 'notTaken'; object: string; error: unknown };

/** What the backup keeps all the same: a set of slices listed as partial. */
export interface BackupKept {
  setId: string;
  records: number;
  slices: number;
}

/** A notification the panel words by its code. */
export interface NotifiedByCode {
  message: string;
  code: string;
  params: Record<string, string | number>;
}

/** The code of each reason; of a slice not taken, whose doing it was. */
function codeOf(stop: BackupStop): string {
  switch (stop.why) {
    case 'cancelled':
      return 'BACKUP_CANCELLED';
    case 'tooManyRows':
      return 'BACKUP_TOO_MANY_ROWS';
    case 'tooHeavy':
      return 'BACKUP_READ_TOO_HEAVY';
    case 'notTaken':
      if (stop.error instanceof BackupWriteError) return 'BACKUP_SLICE_NOT_WRITTEN';
      if (stop.error instanceof BackupNotWholeError) return 'BACKUP_SLICE_CUT_SHORT';
      return 'BACKUP_SLICE_NOT_TAKEN';
  }
}

/** Why it ended at a slice of `object` that was not taken. */
export function backupStopAt(
  object: string,
  taken: { failed: unknown; code?: string; cancelled?: boolean },
): BackupStop {
  const { failed: error, code, cancelled } = taken;
  if (cancelled) return { why: 'cancelled' };
  return code === SLICE_REFUSAL.readTooHeavy
    ? { why: 'tooHeavy', object, halved: SLICE_HALVINGS, error }
    : { why: 'notTaken', object, error };
}

/** Why it ended, as the log says it. */
export function backupStopSentence(stop: BackupStop): string {
  switch (stop.why) {
    case 'cancelled':
      return 'The backup in slices was cancelled';
    case 'tooManyRows':
      return (
        `${stop.object} holds more rows than ${stop.most} slices of ${stop.size} do: the backup ` +
        'stopped there. Raise sandforge.backup.maxRecordsPerObject to take larger slices'
      );
    case 'tooHeavy':
      return (
        `The org would not read a slice of ${stop.object} in time, even halved ${stop.halved} ` +
        `times (${extractErrorMessage(stop.error)}): the backup stopped there. Lower ` +
        'sandforge.backup.maxRecordsPerObject to take smaller slices'
      );
    case 'notTaken':
      return (
        `The next slice of ${stop.object} was not taken (${extractErrorMessage(stop.error)}): ` +
        'the backup stopped there'
      );
  }
}

/** What the panel's words of a stop hold, beside what the backup keeps. */
function paramsOf(stop: BackupStop): Record<string, string | number> {
  switch (stop.why) {
    case 'cancelled':
      return {};
    case 'tooManyRows':
      return { object: stop.object, most: stop.most, size: stop.size };
    case 'tooHeavy':
      return {
        object: stop.object,
        halved: stop.halved,
        said: withoutFullStop(extractErrorMessage(stop.error)),
      };
    case 'notTaken': {
      // In the panel's words of its code, a cut read needs no reason, and a
      // page not written the disk's own alone.
      if (stop.error instanceof BackupNotWholeError) return { object: stop.object };
      const reason = stop.error instanceof BackupWriteError ? stop.error.cause : stop.error;
      return { object: stop.object, said: withoutFullStop(extractErrorMessage(reason)) };
    }
  }
}

/** What the org or the disk said, less its own full stop: it is said between brackets. */
const withoutFullStop = (said: string): string => said.trim().replace(/[.。]$/u, '');

/** What the notification of such a backup says: why it ended, and what it keeps. */
export function backupStopNotified(stop: BackupStop, kept: BackupKept): NotifiedByCode {
  const { setId, records, slices } = kept;
  return {
    message:
      `${backupStopSentence(stop)}. Set ${setId} holds ${records} record(s) in ${slices} ` +
      'slice(s), listed as partial.',
    code: codeOf(stop),
    params: { ...paramsOf(stop), count: records, formatted: records, slices },
  };
}
