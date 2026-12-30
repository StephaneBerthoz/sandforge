/**
 * The records a masking left because someone changed them while the call that
 * masks them waited to go again (`changedSinceSent.ts`), told from those the
 * org refused.
 *
 * Counted among the failures, one was "1 rejected by the org", and its "original
 * values" were said to stand. The org had refused nothing: what someone typed
 * meanwhile was left as they typed it, and a resume masks it. Whoever read the
 * line looked in the org for a rule to correct, and only the reasons under
 * `--json` said that there was none.
 *
 * One whose first update may have gone in all the same is not among them: it is
 * said to be masked or not (`mayBeMasked`).
 */
import {
  CHANGED_SINCE_SENT,
  leftAsChanged,
  mayHoldWhatWasSent,
} from '../../core/common/changedSinceSent.js';
import { firstNamed } from './heldBySnapshot.js';

/** The Ids a sentence names. */
const IDS_SAID = 5;

/** Of the rows of an object counted as refused, those left as someone changed them, and the first of their Ids. */
export interface ChangedMeanwhile {
  changedMeanwhile?: number;
  changedMeanwhileIds?: string[];
}

/** Note a row of an answer among them, when that is what its `errors` say. */
export function noteChangedMeanwhile(tally: ChangedMeanwhile, id: unknown, errors: unknown): void {
  if (!leftAsChanged(errors) || mayHoldWhatWasSent(errors)) return;
  tally.changedMeanwhile = (tally.changedMeanwhile ?? 0) + 1;
  if (typeof id === 'string') {
    tally.changedMeanwhileIds = firstNamed([...(tally.changedMeanwhileIds ?? []), id]);
  }
}

/** How many there are over every object. */
export function changedMeanwhile(tallies: readonly ChangedMeanwhile[]): number {
  return tallies.reduce((sum, { changedMeanwhile: records = 0 }) => sum + records, 0);
}

/** Of the Ids counted as refused, those of the records the org refused itself. */
export function refusedByTheOrg(
  ids: readonly string[] | undefined,
  { changedMeanwhileIds = [] }: ChangedMeanwhile,
): string[] {
  const theirs = new Set(changedMeanwhileIds);
  return (ids ?? []).filter((id) => !theirs.has(id));
}

/** Whether the reason a row was not written is that one, the connection's own, and none of the org's. */
export function saysChangedMeanwhile(message: string): boolean {
  return message.includes(CHANGED_SINCE_SENT);
}

/** The first reason of the org's own among `errors`, for what quotes one. */
export function firstRefusal<Of extends { message: string }>(
  errors: readonly Of[],
): Of | undefined {
  return errors.find(({ message }) => !saysChangedMeanwhile(message));
}

/** The records of an object left so, under its name. */
export type ChangedMeanwhileOf = ChangedMeanwhile & { objectApiName: string };

/** What a masking says of them, a sentence of its own, nothing when there is none. */
export function changedMeanwhileSentence(
  tallies: readonly ChangedMeanwhileOf[],
  resumable: boolean,
): string {
  const words = changedMeanwhileWords(
    tallies,
    `a ${resumable ? 'resume' : 'new run'} masks what was typed then`,
  );
  return words === '' ? '' : ` ${words}.`;
}

/**
 * Why a masking or a restore wrote none of its rows, for the list of what is
 * running: what the org refused of the `failed` ones first, `refusals.runFailed`
 * holding the words of both lines.
 */
export function whyNoneWent(failed: number, changed: number): string {
  return failed > changed || changed === 0
    ? `The org refused the ${failed - changed} record(s)`
    : `${changed} record(s) changed as their update waited to go again, and left so`;
}

/** What a run says of them, by the first of their Ids, then what writes them: nothing when there is none. */
export function changedMeanwhileWords(
  tallies: readonly ChangedMeanwhileOf[],
  next: string,
): string {
  const records = changedMeanwhile(tallies);
  if (records === 0) return '';
  const named = tallies.flatMap(
    ({ objectApiName, changedMeanwhile: of = 0, changedMeanwhileIds: ids = [] }) =>
      ids.length > 0
        ? [`${objectApiName} ${ids.slice(0, IDS_SAID).join(', ')}${of > IDS_SAID ? ', …' : ''}`]
        : [],
  );
  return (
    `${records} left as someone changed ${records === 1 ? 'it' : 'them'} while ` +
    `${records === 1 ? 'its' : 'their'} update waited to go again` +
    (named.length > 0 ? ` (${named.join('; ')})` : '') +
    `: the org refused nothing of ${records === 1 ? 'it' : 'them'}, and ${next}`
  );
}
