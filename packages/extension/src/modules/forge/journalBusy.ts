/**
 * Why a run's records are not removed, listed or taken up now: a run still
 * writes its journal, or the lock that would tell does not read. Said in
 * English, for the log and the command line, with what it names beside it, for
 * a page to say it in its language.
 */

import { dirname } from 'node:path';

import type { ForgeRunWriting } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  forgeRunStopWords,
  forgeRunWritingWords,
  type ForgeRunLockHolder,
} from './ForgeRunLock.js';

/** A run whose journal is still written, or may be. */
export interface JournalBusy {
  /** The refusal in English. */
  said: string;
  /** What it names. */
  writing: ForgeRunWriting;
}

/** What going on would do under the run at work, and when to come back. */
const THEN = {
  remove:
    'A removal now would delete under it what it goes on writing; delete its records once it has ended.',
  resume: 'Taken up now, two runs would write the same journal; resume it once it has ended.',
  retry: 'Retried now, two runs would write the same records; retry it once it has ended.',
} as const;

/** What is asked of a run while another may write its journal. */
export type JournalAct = keyof typeof THEN;

/** The run that holds a journal's lock, as a page names it. */
function writingOf(holder: ForgeRunLockHolder): ForgeRunWriting {
  return {
    by: holder.ranFrom,
    ...(holder.removes ? { removes: true } : {}),
    since: holder.acquiredAt,
    pid: holder.pid,
    host: holder.host,
    ...(holder.lockFile !== undefined ? { lockFile: holder.lockFile } : {}),
  };
}

/** Why `act` waits for the run that holds the journal's lock. */
export function heldBy(act: JournalAct, holder: ForgeRunLockHolder): JournalBusy {
  return {
    said:
      `${capitalized(forgeRunWritingWords(holder))}. ${THEN[act]} ` +
      `${capitalized(forgeRunStopWords(holder))}. Nothing was read or written.`,
    writing: writingOf(holder),
  };
}

/** Why a part that takes a run up does not write the journal another run holds. */
export function takenUpWhileHeld(holder: ForgeRunLockHolder): JournalBusy {
  return {
    said:
      `${capitalized(forgeRunWritingWords(holder))}: taken up now, two runs would ` +
      `write it; ${forgeRunStopWords(holder)}, then resume it. Nothing was written.`,
    writing: writingOf(holder),
  };
}

/**
 * Whether a run still writes the journal of a run to remove, to list or to
 * take up, and which.
 *
 * @param act - What is asked of the run.
 * @param here - Whether a run of this window writes it: a part that resumes it.
 * @param path - The journal's file; absent where none is kept.
 * @param holderOf - Who holds its lock, as `ForgeJournalLocks.holder` reads it.
 */
export function journalBusyOf(
  act: JournalAct,
  here: boolean,
  path: string | undefined,
  holderOf: (path: string) => ForgeRunLockHolder | undefined,
): JournalBusy | undefined {
  const then = THEN[act];
  if (here) {
    return {
      said:
        `A run of this window still writes this run's journal — a part that resumes it. ${then} ` +
        'Stop it on the Forge page, or let it end. Nothing was read or written.',
      writing: { by: 'thisWindow' },
    };
  }
  if (path === undefined) return undefined;
  let holder: ForgeRunLockHolder | undefined;
  try {
    holder = holderOf(path);
  } catch (err: unknown) {
    const said = extractErrorMessage(err);
    return {
      said:
        `The lock of this run's journal, in ${dirname(path)}, could not be read (${said}): ` +
        'whether a run still writes it is not known. Try again once the folder can be read. ' +
        'Nothing was read or written.',
      writing: { by: 'unread', folder: dirname(path), said },
    };
  }
  return holder && heldBy(act, holder);
}

function capitalized(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}
