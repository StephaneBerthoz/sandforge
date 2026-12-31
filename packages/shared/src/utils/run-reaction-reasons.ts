/**
 * Why the count of what an org's automation did because of a run says nothing,
 * or leaves a part out, told by what it says of it.
 *
 * The extension writes it in English, for the log and the command line too,
 * around what the org answered. Each is recognized here word for word, so one
 * changed where it is written is changed here with it:
 * `runReactionReasons.test.ts`, in the extension, reads both.
 */

import { countOf, wording, wordsIn, type Wording } from './wordings.js';

const REASONS: readonly Wording[] = [
  wording('runReaction.reason.stopped', 'stopped'),
  wording(
    'runReaction.reason.cutBefore',
    "cut at its budget of {{number}} requests before the run's window was read",
  ),
  wording('runReaction.reason.cut', 'cut at its budget of {{number}} requests'),
  wording('runReaction.reason.cut', 'the read stopped at its limit of {{number}} requests'),
  wording(
    'runReaction.reason.idsGone',
    "the run's window could not be read (the file of this machine that kept the ids of its " +
      'records is gone)',
  ),
  wording('runReaction.reason.window', "the run's window could not be read ({{why}})"),
  wording('runReaction.reason.failed', 'the read failed ({{why}})'),
  wording(
    'runReaction.reason.apiBudget',
    'its {{max}} requests would have taken the run past what the org has left today: the org has ' +
      '{{number}} requests left today',
  ),
  wording('runReaction.reason.notTold', 'the run could not be told from the rest'),
];

/** One reason: the key of its words, and what they hold. */
export interface RunReactionReasonWords {
  key: string;
  params: Record<string, string | number>;
}

/**
 * Why a part of the count is missing, for a panel to say it in its own
 * language.
 *
 * @param text - The reason as the extension wrote it.
 * @returns What it says, or nothing for what the org said.
 */
export function runReactionReasonWords(text: string): RunReactionReasonWords | undefined {
  const [said] = wordsIn(text, REASONS) ?? [];
  if (said === undefined) return undefined;
  const { number, max, why } = said.params;
  return {
    key: said.key,
    params: {
      ...(number === undefined ? {} : { number: countOf(String(number)) }),
      ...(max === undefined ? {} : { max: countOf(String(max)) }),
      ...(why === undefined ? {} : { why: String(why) }),
    },
  };
}

/** The keys the panel must hold words under. */
export function runReactionReasonKeys(): string[] {
  return [...new Set(REASONS.flatMap(({ keys }) => keys))].sort();
}

/** Every wording of these reasons: read against what the count writes. */
export function runReactionReasonWordings(): readonly string[] {
  return REASONS.map(({ said }) => said);
}
