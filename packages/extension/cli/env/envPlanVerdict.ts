/**
 * What `env plan` ends on (`dryRunVerdict.ts`): whether an apply would go,
 * and the line of the apply — not the plan's line less a flag, as a dry
 * run's is, but `env apply` with the plan's file, org and choices; with the
 * plan `--out` kept, `apply --plan` of that file, which holds the apply to
 * what the plan counted and carries its choices itself.
 */

import type { EnvPlan } from '@sandforge/shared';
import { realRunWords, type DryRunVerdict } from '../dryRunVerdict.js';
import { planChanges, planRefusals } from './envPlan.js';

/** What a plan reads that an apply does not: its gates of a pipeline, its quick read, its files. */
const PLAN_ONLY = ['--fail-on-change', '--fail-on-drift', '--quick', '--out-in-repository'];

/** The choices a plan kept with `--out` carries, which `apply --plan` refuses beside it. */
const KEPT_IN_THE_PLAN = [
  '--replace-drifted',
  '--accept-automation',
  '--accept-emails',
  '--accept-user-emails',
  '--accept-no-state',
];

/**
 * The words of the apply a plan's line leads to, after the command.
 *
 * @param words - The plan's line after the program and the script, `plan` first.
 * @param out - The file the plan was kept in (`--out`), when it was.
 */
export function applyWords(words: readonly string[], out?: string): string[] {
  if (out === undefined) {
    return realRunWords(words, {
      drop: PLAN_ONLY,
      dropValues: ['--out', '--summary'],
      firstWord: 'apply',
    });
  }
  return realRunWords(words, {
    drop: [...PLAN_ONLY, ...KEPT_IN_THE_PLAN],
    dropValues: ['--out', '--summary', '--replace'],
    firstWord: 'apply',
    add: ['--plan', out],
  });
}

/**
 * The verdict of a plan: what refuses an apply, or that it would change
 * nothing, or its line, the plan `--out` kept named as it was typed.
 */
export function envPlanVerdict(plan: EnvPlan, words: readonly string[]): DryRunVerdict {
  const at = words.indexOf('--out');
  const out = at >= 0 ? words[at + 1] : undefined;
  const target = plan.org.alias ?? plan.org.organizationId;
  const refusals = planRefusals(plan);
  return {
    label: 'Plan',
    target,
    refusals,
    // The plan's lines end on each, in its words.
    refusalsSaidAbove: true,
    // A refusal the plan names under no code, which its lines say in its words.
    ...(plan.refusal !== undefined && refusals.length === 0 ? { alsoRefused: [plan.refusal] } : {}),
    ...(planChanges(plan)
      ? {}
      : {
          nothingToDo: `An apply would change nothing: ${target} holds the environment as the file says.`,
        }),
    realRun: { tool: 'env', words: applyWords(words, out) },
  };
}
