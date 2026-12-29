/**
 * What `env plan` ends on (`dryRunVerdict.ts`): whether an apply would go,
 * and the line of the apply — not the plan's line less a flag, as a dry
 * run's is, but `env apply` with the plan's file, org and choices; with the
 * plan `--out` kept, `apply --plan` of that file, which holds the apply to
 * what the plan counted and carries its choices itself.
 */

import type { EnvAction, EnvPlan } from '@sandforge/shared';
import { realRunWords, type DryRunVerdict } from '../dryRunVerdict.js';
import { planChanges, planDrifts, planRefusals } from './envPlan.js';

/** What a plan reads that an apply does not: its gates of a pipeline, its quick read, its files. */
const PLAN_ONLY = ['--fail-on-change', '--fail-on-drift', '--quick', '--out-in-repository'];

/** The choices a plan kept with `--out` carries, which `apply --plan` refuses beside it. */
const KEPT_IN_THE_PLAN = [
  '--replace-drifted',
  '--accept-automation',
  '--accept-emails',
  '--accept-user-emails',
  '--accept-no-state',
  '--accept-staging',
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
 * How to apply drifted resources again. One whose replace would be refused
 * now is given no line but what refuses it, by its codes, which its own line
 * of the plan says in words; `--replace-drifted`, which would take it too and
 * refuse the apply whole, is then not offered for the others.
 */
function replaceWays(drifted: readonly EnvAction[]): string[] {
  const refused = drifted.filter((action) => (action.replaceRefusalCodes ?? []).length > 0);
  const free = drifted.filter((action) => !refused.includes(action));
  const again = (count: number): string => `To apply ${count === 1 ? 'it' : 'them'} again:`;
  if (refused.length === 0) {
    return [
      free.length === 1
        ? `${again(1)} env apply with --replace ${free[0]?.resource} or --replace-drifted.`
        : `${again(free.length)} env apply with --replace-drifted, or --replace and one of them.`,
    ];
  }
  return [
    ...(free.length > 0
      ? [
          `${again(free.length)} env apply with ` +
            `${free.map(({ resource }) => `--replace ${resource}`).join(' ')}.`,
        ]
      : []),
    ...refused.map(
      ({ resource, replaceRefusalCodes }) =>
        `env apply with --replace ${resource} would be refused now ` +
        `(${(replaceRefusalCodes ?? []).join(', ')}): do first what its line above names.`,
    ),
  ];
}

/**
 * What a plan that would change nothing ends on: that the org holds the
 * environment as the file says — unless it drifted from it, which an apply
 * leaves as it is: then what moved, and the way to apply it again or to take
 * the whole org back to the checkpoint after the last apply.
 *
 * @param opening - Who says it: the plan, of the apply it announces, or the
 *   apply itself, once it wrote nothing.
 */
export function nothingToDoLines(
  plan: EnvPlan,
  target: string,
  opening = 'An apply would change nothing',
): string[] {
  if (!planDrifts(plan)) {
    return [`${opening}: ${target} holds the environment as the file says.`];
  }
  const actions = plan.actions.filter((action) => action.action === 'drifted');
  const drifted = actions.map(({ resource }) => resource);
  const { drift } = plan;
  if (drifted.length === 0 && drift?.unread !== undefined) {
    return [
      `${opening}, but whether ${target} still holds the environment as ` +
        'applied is not known: the whole org could not be compared with the checkpoint after ' +
        'the last apply.',
    ];
  }
  const moved: string[] = [];
  const ways: string[] = [];
  if (drifted.length > 0) {
    const one = drifted.length === 1;
    moved.push(
      `${drifted.length} resource${one ? '' : 's'} drifted (${drifted.join(', ')}), which an ` +
        `apply leaves as ${one ? 'it is' : 'they are'}`,
    );
    // Replaced, a resource leaves again what a lower mode wrote and someone
    // changed: its own line names what takes those back.
    const again = actions.filter((action) => action.personalDataLeft === undefined);
    const left = actions.filter((action) => action.personalDataLeft !== undefined);
    if (again.length > 0) ways.push(...replaceWays(again));
    if (left.length > 0) {
      const one = left.length === 1;
      ways.push(
        `Records of ${left.map(({ resource }) => resource).join(', ')} stay with the personal ` +
          `data a lower mode wrote, and an apply ends in exit 3 while they are there: ` +
          `${one ? 'its line' : 'the lines'} above ${one ? 'names' : 'name'} what takes them back.`,
      );
    }
  }
  if (drift?.unread !== undefined) {
    moved.push('the whole org could not be compared with the checkpoint after the last apply');
  } else if (drift?.differs === true) {
    moved.push('the whole org differs from the checkpoint after the last apply');
    ways.push('To take the whole org back to that checkpoint: env reset.');
  }
  if (moved.length === 0) moved.push('records of it are gone or changed, as said above');
  const last = moved.pop() ?? '';
  return [
    `${opening}, but ${target} no longer holds the environment as applied: ` +
      `${moved.length > 0 ? `${moved.join(', ')}, and ${last}` : last}.`,
    ...(ways.length > 0 ? [ways.join(' ')] : []),
  ];
}

/**
 * The verdict of a plan: what refuses an apply, or that it would change
 * nothing, or its line, the plan `--out` kept named as it was typed.
 *
 * @param firstApply - No earlier apply is known on this machine, and the
 *   plan's reader is on a terminal, where the apply asks the alias: told it
 *   would be refused, a newcomer stopped at their first plan.
 */
export function envPlanVerdict(
  plan: EnvPlan,
  words: readonly string[],
  firstApply = false,
): DryRunVerdict {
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
    ...(planChanges(plan) ? {} : { nothingToDo: nothingToDoLines(plan, target) }),
    ...(firstApply
      ? {
          asksFirst:
            `No earlier apply of ${plan.env} to ${target} is known on this machine: the first ` +
            `one asks you to type ${target} before it writes.`,
          notes: ['In CI, the first time only, add --yes --accept-no-state.'],
        }
      : {}),
    // A quick plan ran no dry run and read nothing of what the org holds:
    // neither that an apply would go nor that it would change nothing.
    ...(plan.quick === true
      ? {
          notKnown:
            'A quick plan ran no dry run and read nothing of what the org holds: plan without ' +
            '--quick to know whether an apply would go.',
        }
      : {}),
    realRun: { tool: 'env', words: applyWords(words, out) },
  };
}
