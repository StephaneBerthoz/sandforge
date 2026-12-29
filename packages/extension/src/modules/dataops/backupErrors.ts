/**
 * What a snapshot fails on by its own doing, told apart from what the org
 * answers: a cancel, a page the disk did not take, and an object it would
 * hold part of where it must hold every row.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';

/** Why a snapshot a cancel stopped was not taken. */
const BACKUP_CANCELLED =
  'Backup was cancelled before it finished. Nothing was saved — run it again to take a complete snapshot.';

/**
 * What a snapshot throws where it stops at a cancel, told apart from the
 * errors it can fail on while one is pending.
 */
export class BackupCancelledError extends Error {
  constructor() {
    super(BACKUP_CANCELLED);
    this.name = 'BackupCancelledError';
  }
}

/**
 * What a snapshot throws where it could not write a page to disk. The file
 * may hold part of that page, so nothing of the snapshot is kept: a restore
 * must not read it as what the org held.
 */
export class BackupWriteError extends Error {
  /** @param cause - What the disk answered. */
  constructor(cause: unknown) {
    super(`The backup could not be written to disk: ${extractErrorMessage(cause)}`, { cause });
    this.name = 'BackupWriteError';
  }
}

/**
 * What a snapshot that must hold every row of its objects throws where it
 * would hold fewer: an object past the cap of rows, or a read the org stopped
 * answering before it said it was done. Nothing of the snapshot is kept. A
 * checkpoint holding part of an object would have its rewind delete the
 * rest, as records created since.
 */
export class BackupNotWholeError extends Error {
  /**
   * @param retryable - Whether reading again may hold every row: not for an
   *   object past the cap, which holds as many rows the next time.
   */
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'BackupNotWholeError';
  }
}

/** Why a snapshot holding every row or none fails on an object past the cap. */
export function pastTheCap(
  objectApiName: string,
  orgCount: number | undefined,
  cap: number,
): BackupNotWholeError {
  const held = orgCount === undefined ? 'more records' : `${orgCount} records`;
  return new BackupNotWholeError(
    `${objectApiName} holds ${held}, past the ${cap} a snapshot reads of one object: no ` +
      'snapshot was kept, as one holding part of the object would be taken for all of it.',
    false,
  );
}

/** Why a snapshot holding every row or none fails on a read the org stopped answering. */
export function endedBeforeDone(objectApiName: string, rows: number): BackupNotWholeError {
  return new BackupNotWholeError(
    `The org stopped answering the read of ${objectApiName} after ${rows} record(s), before it ` +
      'said the read was done: no snapshot was kept.',
    true,
  );
}
