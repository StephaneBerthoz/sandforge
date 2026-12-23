/**
 * What a clone says when rows of it were never sent, for the person who runs
 * it to have the rest: its journal takes it up (`--resume`).
 *
 * Told nothing, a run whose target went away read as one the target had
 * refused records of, and its journal as one that had ended.
 */
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import { typedWord } from './invocation.js';

/** What there is to do in a terminal before a run stopped by `lost` goes on. */
function firstOf(lost: unknown, target: string): string {
  const signIn = `"sf org login web --alias ${typedWord(target)}" signs in again.`;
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

/** The line of a run that went to its end past calls to `target` that threw, rows of `objects` never sent. */
export function cutShortLine(objects: readonly string[], target: string, journal: string): string {
  return (
    `${objects.join(', ')}: a call to ${target} failed, and the records after it were never sent. ` +
    `The same line with --resume ${typedWord(journal)} sends them, and nothing twice.`
  );
}
