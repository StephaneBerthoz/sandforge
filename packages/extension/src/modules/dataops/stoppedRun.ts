/**
 * What is said of a masking run that stopped short: how it is given up, and
 * the way out of a resume the org no longer lets go.
 *
 * What the store keeps of such a run serves its own resume and nothing else,
 * and goes once a run ends, or the run is given up. Only a set of slices could
 * be given up: a run of whole objects answered that there was nothing to give
 * up, while its rules were still kept.
 */

import type { MaskingUnanswered } from '@sandforge/shared';

import type { MaskingStopped } from './maskingWriteAhead.js';
import { unansweredSentence } from './unansweredMasking.js';

/** What giving a run up says of it, once it is. */
export interface GivenUpSaid {
  /** The name of the org, for whoever reads it. */
  orgName: string;
  /** How the values a snapshot holds are put back, for whoever reads it. */
  restore: (snapshotId: string) => string;
  /** Whether a snapshot is kept here. */
  isKept: (snapshotId: string) => boolean;
}

/**
 * When a run stopped, after "stopped": `at` a time, or `after` the last time
 * it is known to have run. The time a killed run began was said as the time
 * it stopped. Undefined when neither is known.
 */
export function stoppedWhen({
  at,
  after,
}: NonNullable<MaskingStopped['stopped']>): string | undefined {
  if (at !== undefined) return `at ${at}`;
  return after !== undefined ? `after ${after}` : undefined;
}

/** `words` as the start of a sentence. */
const asASentence = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * What a run given up says: what stays masked, how its values come back, what
 * was left, and of that the records the org may mask all the same.
 */
export function givenUpMessage(
  given: NonNullable<MaskingStopped['stopped']> & {
    /** Whether it read every record: it ended, it did not stop. */
    ended?: boolean;
  },
  said: GivenUpSaid,
  unanswered?: MaskingUnanswered,
): string {
  const { runId } = given;
  const when = stoppedWhen(given);
  const how = given.ended ? 'ended' : 'stopped';
  const run =
    runId === undefined
      ? `What was kept of the last masking run of this template on ${said.orgName}, which no ` +
        'longer reads, is'
      : `Masking run ${runId} on ${said.orgName}${when !== undefined ? `, ${how} ${when},` : ''} is`;
  const snapshotId = `${runId}-snapshot`;
  const back =
    runId !== undefined && said.isKept(snapshotId)
      ? ` ${asASentence(said.restore(snapshotId))} until the retention deletes it.`
      : '';
  return (
    `${run} given up: no resume carries it on. What it masked stays masked.${back} The records ` +
    `it left keep their values until a run masks them.${unansweredSentence(unanswered)}`
  );
}

/** Why a run is not given up while it still writes. */
export function goesOnMessage(runId: string): string {
  return (
    `Masking run ${runId} is still going on: stop it first, or wait for its end. Nothing was ` +
    'given up.'
  );
}

/** What a run is asked as when the org hides a field its rules mask. */
export interface UnseenAsked {
  /** Its rules were drawn from the org, by SandForge: nobody can edit them. */
  automatic: boolean;
  /** Of a resume, what it carries on: a run of whole objects, or a set of slices. */
  carriesOn?: 'run' | 'set';
  /** How a run that masks every record again is named, a sentence's middle. */
  apply: string;
  /** How a set of slices is given up, for whoever reads it. */
  abandon: string;
}

/**
 * The way out, beside access to the field, of a run whose rules name a field
 * the org does not show: a template's rules are edited; those SandForge drew
 * cannot be, and are drawn again.
 */
export function unseenFieldWay(asked: UnseenAsked): string {
  if (!asked.automatic) return 'or take the field out of the template';
  if (asked.carriesOn === 'set') {
    return (
      `or give the set up (${asked.abandon}), and a new run masks every record with the rules ` +
      'the org gives now'
    );
  }
  if (asked.carriesOn === 'run') {
    return `or mask every record again with the rules the org gives now (${asked.apply})`;
  }
  return 'or run again: the rules are drawn from what the org shows then';
}
