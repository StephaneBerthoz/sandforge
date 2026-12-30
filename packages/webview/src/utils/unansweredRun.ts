import type { TFunction } from 'i18next';

/**
 * The sentence of a run that counts no record written, a call of which the org
 * never answered: the org may hold what the call wrote. The run said that
 * nothing was written, beside a record told that the org may hold it.
 *
 * @param stopped - Whether the run was stopped before its end.
 * @param org - The org it wrote to, or words for it.
 */
export function unansweredSentence(t: TFunction, stopped: boolean, org: string): string {
  return t(stopped ? 'common.runOutcome.stoppedUnanswered' : 'common.runOutcome.unanswered', {
    org,
  });
}
