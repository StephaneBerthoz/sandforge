/**
 * The backups a masking that did not end still reads: the snapshot a run of
 * whole objects took of what it masked, or the set of a run in slices, which
 * keeps its place and its key too.
 *
 * Deleted, no resume carries that masking on, and the records it had not come
 * to keep their values until a run masks them all again. A deletion answered
 * that the snapshot was deleted, and the masking said it only once it was asked
 * to go on. So a deletion is refused until it accepts that, and the retention
 * leaves such a backup, whatever its age.
 */

import type { MaskingWaiting } from '@sandforge/shared';

import { maskingsInWords } from './maskingsWaiting.js';

/** The code of a deletion refused for a masking that reads the backup to go on. */
export const BACKUP_AWAITED = 'BACKUP_AWAITED';

/** What accepts it on a command line. */
export const ACCEPT_WAITING_MASKING = '--accept-waiting-masking';

/** The backups maskings wait for, by the id of a snapshot or of a set. */
export type BackupsAwaited = ReadonlyMap<string, MaskingWaiting>;

/**
 * Whether a masking reads its backup again: it still writes, a resume carries
 * it on, or one would once its template has its rules back.
 */
function readsItsBackup({ goesOn, notResumed }: MaskingWaiting): boolean {
  return goesOn === true || notResumed === undefined || notResumed === 'rulesChanged';
}

/** The backups the maskings of an org that did not end wait for. */
export function backupsAwaited(waiting: readonly MaskingWaiting[]): BackupsAwaited {
  return new Map(
    waiting.filter(readsItsBackup).map((one) => [one.setId ?? `${one.id}-snapshot`, one]),
  );
}

/** Why the deletion of the backups these read is refused, and what accepts it. */
export function awaitedRefusal(
  waiting: readonly MaskingWaiting[],
  onCommandLine: boolean,
): { code: string; message: string } {
  const [first, another] = waiting;
  const writing = waiting.filter((one) => one.goesOn);
  if (writing.length > 0) {
    return {
      code: 'BACKUP_BUSY',
      message:
        `A masking still writes in another process, and what it writes over is kept in ` +
        `${another ? 'one of these backups' : 'this backup'}: ${maskingsInWords(writing)}. Delete ` +
        'it once that masking has ended. Nothing was deleted.',
    };
  }
  const them = another ? 'these maskings' : 'this masking';
  return {
    code: BACKUP_AWAITED,
    message:
      `${another ? `${waiting.length} maskings` : 'A masking'} stopped before ` +
      `${another ? 'their' : 'its'} end ${another ? 'read' : 'reads'} ` +
      `${another ? 'these backups' : `this ${first?.setId !== undefined ? 'set' : 'backup'}`} to go ` +
      `on: ${maskingsInWords(waiting)}. Once deleted, no resume carries ${them} on, and what ` +
      `${another ? 'they' : 'it'} left keeps its values until a run masks it. Nothing was deleted. ` +
      `Resume ${them} or give ${another ? 'them' : 'it'} up first, or delete all the same with ` +
      `${onCommandLine ? ACCEPT_WAITING_MASKING : 'the box of the question ticked'}.`,
  };
}

/** What the log says of a backup the retention leaves for the masking that reads it. */
export function leftForMasking(what: string, masking: MaskingWaiting): string {
  return (
    `Left ${what} although it is past its retention: a masking that did not end reads it to go ` +
    `on, ${maskingsInWords([masking])}. It goes once that one has ended, or is given up`
  );
}
