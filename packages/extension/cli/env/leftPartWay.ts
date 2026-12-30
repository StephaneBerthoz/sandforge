/**
 * What an apply that did not reach its end left in the org, and the two ways
 * on from there. Its steps said what each run created and what the org
 * refused, and its last line `partial`, with no word that the records stay
 * nor of what takes them back.
 */
import type { EnvRunResult } from '@sandforge/shared';

/**
 * The lines an apply says of the runs it left part way: nothing for one that
 * reached its end, nor for a run that created nothing.
 *
 * @param result - What the apply came to.
 * @param destroyLine - The line that deletes the environment, as it is typed here.
 */
export function leftPartWayLines(
  result: Pick<EnvRunResult, 'status' | 'steps' | 'plan'>,
  destroyLine: string,
): string[] {
  if (result.status === 'success') return [];
  const left = new Set(
    result.steps
      .filter(
        (step) =>
          step.phase === 'run' &&
          step.status !== 'applied' &&
          step.objects.some((object) => object.created > 0),
      )
      .map((step) => step.resource),
  );
  if (left.size === 0) return [];
  const org = result.plan.org.alias ?? result.plan.org.organizationId;
  return [
    `  what ${[...left].join(', ')} created stays in ${org}: apply again deletes it, then runs ` +
      `${left.size === 1 ? 'that resource' : 'those resources'} again; ${destroyLine} deletes ` +
      'all this environment created there',
  ];
}
