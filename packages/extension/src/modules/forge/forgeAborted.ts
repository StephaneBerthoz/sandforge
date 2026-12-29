import type { ForgeExecutionError, ForgeExecutionResult } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { RUN_FILE_UNWRITTEN } from '../../core/engine/callLines.js';

/**
 * Raised when the user aborts a forge run.
 *
 * A distinct type is required, not a plain Error: the per-node catch treats
 * every thrown value as a node-level failure, records it and moves on to the
 * next object. An abort raised as a generic Error was therefore absorbed by
 * that handler and the run kept writing to the target org.
 */
export class ForgeAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForgeAbortedError';
  }
}

/** What a run its journal stopped says of it: the disk's word, and that nothing went after it. */
export function journalRefusedWords(why: string): string {
  return (
    `The run's journal could not take a line (${why}): the run stopped there, and sent no call ` +
    'after it.'
  );
}

/**
 * A run stopped because its journal takes no more lines: the disk full, the
 * folder no longer the user's to write in. What it would write next, no line
 * would name for a removal or a resume.
 *
 * An abort to the run, which stops as a cancel stops it, what it wrote kept;
 * under a name and a code of its own to whoever ran it, for whom nobody
 * cancelled anything.
 */
export class ForgeJournalRefusedError extends ForgeAbortedError {
  readonly code = RUN_FILE_UNWRITTEN;

  /** @param why - What the disk said. */
  constructor(readonly why: string) {
    super(journalRefusedWords(why));
    this.name = 'ForgeJournalRefusedError';
  }
}

/** What stands for a record in the error a run its journal stopped says first. */
const THE_RUN_STOPPED = '(the run stopped)';

/** What the result of a run its journal stopped says of it, first among its errors. */
export function journalRefusedNote({ message }: ForgeJournalRefusedError): ForgeExecutionError {
  return {
    objectApiName: '',
    stage: 'scope',
    failedCount: 0,
    attemptedCount: 0,
    samples: [{ recordSummary: THE_RUN_STOPPED, messages: [message] }],
  };
}

/** Whether a run says its journal stopped it: see {@link journalRefusedNote}. */
export function stoppedByItsJournal(run: Pick<ForgeExecutionResult, 'errors'>): boolean {
  return (run.errors ?? []).some(({ samples }) =>
    samples.some(({ recordSummary }) => recordSummary === THE_RUN_STOPPED),
  );
}

/**
 * The journal of a past run that could not be added to, as what the target
 * holds of the calls it had under way was found: said in the disk's words,
 * under its code, apart from a target that could not be read.
 */
export class JournalUnwrittenError extends Error {
  readonly code: string | undefined;

  constructor(cause: unknown) {
    super(extractErrorMessage(cause), { cause });
    this.name = 'JournalUnwrittenError';
    const code = (cause as { code?: unknown } | null)?.code;
    this.code = typeof code === 'string' ? code : undefined;
  }
}
