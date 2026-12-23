/**
 * What a clone says when rows of it were never sent, for the person who runs
 * it to have the rest: its journal takes it up (`--resume`).
 *
 * Told nothing, a run whose target went away read as one the target had
 * refused records of, and its journal as one that had ended.
 */
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import type { ExecutionSummary } from '../src/modules/forge/ForgeExecutor.js';
import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import { SANDBOX_HOST_WORDS, signInLine } from '../src/core/connection/signInLine.js';
import { typedWord } from './invocation.js';

/** What there is to do in a terminal before a run stopped by `lost` goes on. */
function firstOf(lost: unknown, target: string): string {
  const signIn = `"${signInLine(typedWord(target))}" signs in again, ${SANDBOX_HOST_WORDS}.`;
  switch (lost instanceof ForgeTargetLostError ? lost.loss : undefined) {
    case 'session':
      return `The session of ${target} is over: ${signIn}`;
    case 'unreached':
      return `No call reaches ${target}: wait until it answers.`;
    case 'requests':
      return `${target} gives no more API requests until its last 24 hours hold fewer: wait until it does.`;
    default:
      return `If the session of ${target} expired, ${signIn}`;
  }
}

/** The line of a run stopped because `target` could no longer be written to: why, and how it goes on. */
export function targetLostLine(lost: unknown, target: string, journal: string | undefined): string {
  const why = lost instanceof ForgeTargetLostError ? lost.happened : extractErrorMessage(lost);
  return (
    `${why} ${firstOf(lost, target)} ` +
    (journal === undefined
      ? 'Then run the clone again.'
      : `Then the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice.`)
  );
}

/** The files a run copies, by what it names them. */
const FILES: ReadonlySet<string> = new Set(['ContentDocument', 'Attachment']);

/**
 * What a run that went to its end leaves to the run that takes it up, a line
 * each: the records never sent, a call to `target` having thrown; the files
 * whose answer was lost, each sent, and perhaps in the target; the orders and
 * contracts still drafts, and those that may be, the target not having said.
 * Nothing of a run that left none of them.
 */
export function leftToTakeUp(
  { cutShort = [], errors }: Pick<ExecutionSummary, 'cutShort' | 'errors'>,
  target: string,
  journal: string | undefined,
): string[] {
  const again = `The same line with --resume ${typedWord(journal ?? 'its journal')}`;
  const files = cutShort.filter((object) => FILES.has(object));
  const records = cutShort.filter((object) => !FILES.has(object));
  /** The orders and contracts left drafts, counted by object as `of` counts a report's. */
  const drafts = (of: (report: (typeof errors)[number]) => number): string =>
    errors
      .filter((report) => report.leftDraft === true && of(report) > 0)
      .map((report) => `${report.objectApiName}: ${String(of(report))}`)
      .join(', ');
  const still = drafts(({ failedCount, perhapsDraft = 0 }) => failedCount - perhapsDraft);
  const perhaps = drafts(({ perhapsDraft = 0 }) => perhapsDraft);
  return [
    ...(records.length > 0
      ? [
          `${records.join(', ')}: a call to ${target} failed, and the records after it were never ` +
            `sent. ${again} sends them, and nothing twice.`,
        ]
      : []),
    ...(files.length > 0
      ? [
          `${files.join(', ')}: ${target} never answered the call of a file, which it may hold. ` +
            `${again} looks for it there, and sends it only when it is not.`,
        ]
      : []),
    ...(still
      ? [
          `${still} still in Draft in ${target}. ${again} gives them their status back, once ` +
            `${target} takes it.`,
        ]
      : []),
    ...(perhaps
      ? [
          `${perhaps} with their status, or still in Draft: ${target} did not say. ${again} looks ` +
            `at each in ${target}, and gives it to those still in Draft alone.`,
        ]
      : []),
  ];
}
