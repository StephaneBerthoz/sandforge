/**
 * What an environment asks before it writes to a sandbox marked Staging: one
 * question, or one refusal, for everything its scripts would be asked about
 * there.
 *
 * Each script judges its own act as the panel's guard does
 * (`../stagingGate.ts`), and none of an environment's has a terminal to ask
 * on: a removal of a plan was refused there one resource at a time, in words
 * that told the reader to give a flag the environment did not take. So the
 * refusal is taken out of what each preview and dry run answers and kept as
 * a mark of its resource, and the environment refuses once, or asks once
 * before its first write; once answered, the flag goes to each run that
 * takes it.
 */

import type { EnvAction, EnvPlan } from '@sandforge/shared';
import { stagingRefusal, stagingWords } from '../../src/modules/checkpoint/stagingQuestion.js';
import type { RelayLine } from '../relayedLines.js';
import type { RunRefusal } from '../runRefused.js';
import type { CommandRunner, RunnableScript } from '../scriptRunner.js';
import { ACCEPT_STAGING } from '../stagingGate.js';

/** The code of an act in a sandbox marked Staging that nobody accepted. */
export const STAGING_UNCONFIRMED = 'STAGING_UNCONFIRMED';

/** What answers for the act: the line (`--accept-staging`), or the question asked before the first write. */
export type StagingAnswer = 'line' | 'question';

/** Whether a value is a refusal of that code. */
const isStaging = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  (value as { code?: unknown }).code === STAGING_UNCONFIRMED;

/** The answer's lists of messages, each with the list of their codes beside it. */
const CODED_LISTS = [
  ['refusals', 'refusalCodes'],
  ['wouldBeRefused', 'wouldBeRefusedCodes'],
] as const;

/** `value` without what it refuses for the mark, wherever a script says it. */
function without(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((each) => !isStaging(each)).map(without);
  if (typeof value !== 'object' || value === null) return value;
  const said = value as Record<string, unknown>;
  const rest = Object.fromEntries(
    Object.entries(said).flatMap(([key, each]) => (isStaging(each) ? [] : [[key, without(each)]])),
  );
  for (const [messages, codes] of CODED_LISTS) {
    const given = said[codes];
    const each = said[messages];
    if (!Array.isArray(each) || !Array.isArray(given) || given.length !== each.length) continue;
    rest[messages] = each.filter((_, at) => given[at] !== STAGING_UNCONFIRMED);
    rest[codes] = given.filter((code) => code !== STAGING_UNCONFIRMED);
  }
  // Refused for something else besides: that is then the first it says.
  const also = rest['alsoRefused'];
  if (isStaging(said['refused']) && Array.isArray(also) && also.length > 0) {
    rest['refused'] = also[0];
    rest['alsoRefused'] = also.slice(1);
  }
  return rest;
}

/**
 * What a preview or a dry run answered, without the refusal its script gives
 * for the mark, and whether it gave one.
 */
export function stagingHeard(stdout: string): { stdout: string; staging?: true } {
  if (!stdout.includes(STAGING_UNCONFIRMED)) return { stdout };
  let answer: unknown;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return { stdout };
  }
  return { stdout: JSON.stringify(without(answer)), staging: true };
}

/** Holds back a script's own line of that refusal, which the environment says once, in its words. */
export const stagingHeldBack: RelayLine = (line) =>
  line.includes(STAGING_UNCONFIRMED) ? undefined : line;

/** Whether a resource's script was asked about: its preview's or its dry run's. */
type Asked = Readonly<Record<string, unknown>> | undefined;

/** Whether one of these answers was marked by {@link stagingHeard}. */
const marked = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(marked)
    : typeof value === 'object' &&
      value !== null &&
      (value as { staging?: unknown }).staging === true;

/**
 * The gate of a plan in a sandbox marked Staging: the resources whose act is
 * asked about — a removal of what is deleted or replaced, a run of what is
 * created or replaced —, and whether the line accepts it. None when none is.
 */
export function stagingGateOf(
  actions: readonly Pick<EnvAction, 'resource' | 'action'>[],
  read: { previews?: Asked; dryRuns?: Asked },
  answer: StagingAnswer | undefined,
): Pick<EnvPlan['gates'], 'staging'> {
  const resources = actions
    .filter(
      ({ resource, action }) =>
        ((action === 'delete' || action === 'replace') && marked(read.previews?.[resource])) ||
        ((action === 'create' || action === 'replace') && marked(read.dryRuns?.[resource])),
    )
    .map(({ resource }) => resource);
  return resources.length > 0 ? { staging: { resources, accepted: answer === 'line' } } : {};
}

/**
 * What refuses an apply or a destroy for that gate: nothing where the line
 * accepts it, or where the question asked before the first write says it.
 */
export function stagingGateRefusal(
  gates: Pick<EnvPlan['gates'], 'staging'>,
  alias: string,
  act: 'apply' | 'destroy',
  answer: StagingAnswer | undefined,
): RunRefusal | undefined {
  return gates.staging === undefined || answer !== undefined
    ? undefined
    : stagingRefusal(alias, act);
}

/** The line of the gate in a plan: the resources, and what accepts them. */
export function stagingGateLine(gates: Pick<EnvPlan['gates'], 'staging'>): string[] {
  const { staging } = gates;
  if (staging === undefined) return [];
  return [
    `sandbox marked Staging: asked before ${staging.resources.join(', ')}, ` +
      (staging.accepted
        ? 'accepted by the line (--accept-staging)'
        : 'which the line accepts with --accept-staging'),
  ];
}

/** The question asked before the first write of a plan, after why it is asked where its gate is not accepted. */
export function stagingQuestion(
  gates: Pick<EnvPlan['gates'], 'staging'>,
  alias: string,
  question: string,
): string {
  return gates.staging?.accepted === false ? `${stagingWords(alias)} ${question}` : question;
}

/** `plan`, its gate accepted: the alias was typed at that question. */
export function stagingAnswered(plan: EnvPlan): EnvPlan {
  const { staging } = plan.gates;
  if (staging === undefined) return plan;
  return { ...plan, gates: { ...plan.gates, staging: { ...staging, accepted: true } } };
}

/** Whether a script reads the flag on that line: a removal, or a run that may be asked about there. */
function takesTheFlag(script: RunnableScript, args: readonly string[]): boolean {
  switch (script) {
    case 'sandforge-seed':
    case 'sandforge-clone':
      return args.includes('--remove');
    case 'sandforge-frozen':
      return args[0] === 'remove';
    case 'sandforge-users':
      return args[0] === 'apply' || args[0] === 'remove';
    case 'sandforge-checkpoint':
      return args[0] === 'replay';
    case 'sandforge-dataops':
      return args[0] === 'anonymize';
    default:
      return false;
  }
}

/** `runner`, handing each run that takes it the acceptance the environment was given. */
export function stagingAccepted(runner: CommandRunner, accepted: boolean): CommandRunner {
  if (!accepted) return runner;
  return (script, args, signal, options) =>
    runner(script, takesTheFlag(script, args) ? [...args, ACCEPT_STAGING] : args, signal, options);
}
