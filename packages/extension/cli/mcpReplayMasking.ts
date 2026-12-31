/**
 * How far `checkpoint_replay` masks: the parameter that has it mask
 * everything, as the clones take it (`mcpRealData.ts`), the setting of the
 * server no call lowers, and what the answer says is masked and what stays.
 *
 * Its own module, so that the server's file gains the calls alone.
 */

import { REPLAY_MAX_OBJECTS, type RunAnonymizationMode } from '@sandforge/shared';
import { z } from 'zod';
import {
  ACCEPT_UNREAD_CLASSIFICATION,
  acceptUnreadWords,
} from '../src/core/precheck/unreadClassification.js';
import { heldInReplayKeysLines } from '../src/modules/dataops/keysHolding.js';
import { textsCutLines } from '../src/modules/dataops/textsCut.js';
import { EVERYTHING_ADDS, replayMaskingWords } from './anonymizationWords.js';
import { FAILED_EXIT } from './exitCodes.js';
import {
  hiddenFromAReplayLines,
  peopleNamedByTheTargetLines,
  peopleNotReadByAReplayLines,
} from './hiddenNamesWords.js';
import {
  EVERYTHING_PARAMETER,
  UNMASKED_REPLAY_WORDS,
  askedByTheServer,
  choicesLeftSentences,
  peopleSentences,
  everythingFlagOf,
  lessRefused,
  modeOfCall,
} from './mcpRealData.js';
import { keepReplayDryRun, lessThanItsDryRun } from './mcpReplayDryRuns.js';

/** What of a call says how its replay masks. */
interface MaskingArgs {
  dryRun?: boolean | undefined;
  verify?: true | undefined;
  mask?: boolean | undefined;
  anonymizeEverything?: true | undefined;
  acceptUnreadClassification?: string[] | undefined;
}

/** What the `anonymizeEverything` parameter of `checkpoint_replay` says. */
export const REPLAY_EVERYTHING_WORDS =
  `true: mask, and ${EVERYTHING_ADDS} too; the answer says what stays. Ask the person using you ` +
  'whether they want it, and give it again in the replay. false is refused.';

/**
 * The flags of a replay's line that say how it masks. A verification takes
 * none: it reads the choices its replay was made with, and its line is
 * refused with one.
 */
export function replayMaskingFlags(args: MaskingArgs): string[] {
  if (args.verify === true) return [];
  return [
    ...(args.mask === true ? ['--mask'] : []),
    ...everythingFlagOf(args),
    ...(args.acceptUnreadClassification !== undefined
      ? acceptUnreadWords(args.acceptUnreadClassification)
      : []),
  ];
}

/** The parameter of `checkpoint_replay` that answers for objects no org says the classification of. */
export function acceptReplayUnread(): z.ZodOptional<z.ZodArray<z.ZodString>> {
  return z
    .array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/, 'an object API name'))
    .min(1)
    .max(REPLAY_MAX_OBJECTS)
    .optional()
    .describe(
      'Of a replay that masks, write these objects, by API name, although neither the checkpoint ' +
        'nor target says how their fields are classified: a field that classification alone ' +
        'names as personal goes there as the checkpoint holds it. Only once the person using you ' +
        'has accepted it for the objects the refusal names; the permission View Setup and ' +
        'Configuration, given to the user target is reached as, has such a field masked instead.',
    );
}

/** What stands, in `checkpoint_replay`, for the flag that accepts such objects. */
export const REPLAY_UNREAD_NAMED = {
  [ACCEPT_UNREAD_CLASSIFICATION]:
    "is this tool's acceptUnreadClassification: those objects, by API name, in a list. Give it " +
    'only once the person using you has accepted that a field that classification alone names as ' +
    'personal is written there as the checkpoint holds it.',
} as const;

/**
 * What a call of `checkpoint_replay` is refused for by its keys alone, never
 * repeating one: a key of a `.sfcheckpoint` given as an argument, and
 * `anonymizeEverything: false`. Nothing for any other.
 */
export function replayRefusedFirst(raw: Record<string, unknown>): string | undefined {
  const keys = Object.keys(raw).filter((key) => /key/i.test(key) && key !== 'keyEnv');
  if (keys.length > 0) {
    return (
      `checkpoint_replay takes no key (${keys.join(', ')}): a key in the arguments stays in ` +
      "the agent's context and in its client's logs. keyEnv names the variable of the " +
      "server's environment that holds it, which the person using you sets where the " +
      'server is started. Nothing was run.'
    );
  }
  return raw['anonymizeEverything'] === false
    ? lessRefused('checkpoint_replay', 'Left out, the replay masks when mask says so.')
    : undefined;
}

/** What a replay's answer says of its masking, as `--json` writes it. */
const answerSchema = z.object({
  choices: z.object({
    mask: z.boolean(),
    anonymizationMode: z.enum(['standard', 'everything']).optional(),
  }),
});

/** Counts of records, by object and field. */
const countsByFieldSchema = z.record(z.string(), z.record(z.string(), z.number()));

const peopleOfEachSchema = z.array(z.object({ object: z.string(), people: z.number() }));

/** What a replay left of its answer: the names of people it did not read, what they chose, its keys and the texts it cut. */
const leftSchema = z.object({
  target: z.object({ alias: z.string() }).optional(),
  replay: z.object({
    masked: z.object({
      hiddenNames: z
        .object({ checkpoint: z.array(z.string()), target: z.array(z.string()) })
        .optional(),
      peopleNotRead: peopleOfEachSchema.optional(),
      peopleNamedByTarget: peopleOfEachSchema.optional(),
      optOuts: z.array(z.string()).optional(),
      personObjects: z.array(z.string()).optional(),
      heldInKeys: countsByFieldSchema.optional(),
      textsCut: countsByFieldSchema.optional(),
    }),
  }),
});

/**
 * The names of people an answer says its replay did not read, a line for each
 * access that gives them back, whom the other org alone names, the checkboxes
 * it left because they say what a person chose, the objects whose `Name` it
 * replaces as a person's, the keys it wrote as read that hold personal data,
 * and the texts it cut to the length of their field.
 */
function leftOfAnswer(answer: unknown): string[] {
  const read = leftSchema.safeParse(answer);
  if (!read.success) return [];
  const { target, replay } = read.data;
  const org = target?.alias ?? 'the other org';
  return [
    ...[
      ...hiddenFromAReplayLines(replay.masked.hiddenNames, org),
      ...peopleNotReadByAReplayLines(replay.masked.peopleNotRead, org),
      ...peopleNamedByTheTargetLines(replay.masked.peopleNamedByTarget, org),
      ...heldInReplayKeysLines(replay.masked.heldInKeys, org),
      ...textsCutLines(replay.masked.textsCut, false),
    ].map((line) => `${line.charAt(0).toUpperCase()}${line.slice(1)}.`),
    ...choicesLeftSentences(replay.masked.optOuts ?? []),
    ...peopleSentences(replay.masked.personObjects ?? []),
  ];
}

/** The mode an answer says its replay masks in, `none` of one that does not; undefined when it does not say. */
function modeOfAnswer(answer: unknown): RunAnonymizationMode | 'none' | undefined {
  const read = answerSchema.safeParse(answer);
  if (!read.success) return undefined;
  return read.data.choices.mask ? (read.data.choices.anonymizationMode ?? 'standard') : 'none';
}

/**
 * What the server adds to the answer of a replay, or of its dry run: that it
 * does not mask, or what is masked and what is not, and, before anything is
 * written, the question the person answers, as for a clone. Nothing of a
 * verification, nor of a replay refused, which wrote nothing.
 *
 * @param less - Whether it asked for less than the dry run before it (`lessThanItsDryRun`).
 */
export function replayMaskingLines(
  args: MaskingArgs,
  code: number,
  answer: unknown,
  less = false,
): string[] {
  const asks = args.dryRun === true;
  const mode = modeOfAnswer(answer);
  if (mode === undefined || args.verify === true || (!asks && code === FAILED_EXIT)) return [];
  const follows = less
    ? [
        'The dry run before it asked for everything, this call did not: what it said it would ' +
          'replace was not all replaced. checkpoint_replay with again: true and ' +
          `${EVERYTHING_PARAMETER}, dry-run first, replays it so in its place, once the person ` +
          'using you has agreed to it.',
      ]
    : [];
  if (mode === 'none') {
    return [
      asks
        ? `This replay does not mask: ${UNMASKED_REPLAY_WORDS}.`
        : `This replay does not mask: ${UNMASKED_REPLAY_WORDS.replace('goes', 'went')}.`,
      ...follows,
    ];
  }
  return [
    `This replay is masked. ${replayMaskingWords(mode)}${askedByTheServer({ mode }, args)}`,
    ...leftOfAnswer(answer),
    ...follows,
    ...(asks && mode === 'standard'
      ? [
          'Ask the person using you before you confirm, and wait for the answer: should most of ' +
            `those be replaced too (${EVERYTHING_PARAMETER} in the dry run and in the replay), or ` +
            'copied as they are?',
        ]
      : []),
    ...(asks && args.anonymizeEverything === true && modeOfCall({}) === 'standard'
      ? [`Give ${EVERYTHING_PARAMETER} again in the replay: without it, it masks as mask says.`]
      : []),
  ];
}

/** The end of a call of `checkpoint_replay`, as far as its masking is read. */
interface ReplayEnd {
  ran: { code: number };
  run: { args: readonly string[] };
  parts: { answer?: unknown };
  /** The server that ran it. */
  context: object;
}

/** {@link replayMaskingLines} of a call that ended, held to the dry run before it; a dry run is kept. */
export function replayMaskingSaid(args: MaskingArgs, ended: ReplayEnd): string[] {
  const { args: line } = ended.run;
  if (args.dryRun === true) keepReplayDryRun(ended.context, line);
  const less = args.dryRun === false && lessThanItsDryRun(ended.context, line);
  return replayMaskingLines(args, ended.ran.code, ended.parts.answer, less);
}
