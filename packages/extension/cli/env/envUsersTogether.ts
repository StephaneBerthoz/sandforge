/**
 * The users resources of one file, together: what the plan of each, read
 * alone by its own script, cannot see of the others.
 *
 * - **A user moved** from one resource to another the apply runs before it:
 *   the one that gains him finds him set up already, and the one that loses
 *   him then puts him back as he was, deactivated and without his accesses,
 *   the apply ending 0. Refused, the way out named: two applies.
 * - **The licenses** each resource takes of the org, each within what is
 *   free, all together past it: the apply stopped half way. Refused before
 *   the first write, as the day's API requests, storage and emails are.
 */

import type { EnvAction, UsersPlanUser } from '@sandforge/shared';
import type { RunRefusal } from '../runRefused.js';
import type { EnvDryRun } from './envPlan.js';
import { USERS_SCRIPT } from './kinds/users.js';

/** The code of a user one users resource puts back that another, applied before it, sets up. */
export const USERS_MOVED = 'USERS_MOVED';

/** The code of the licenses the users resources take together past what the org has free: the script's own. */
const USERS_LICENSE = 'USERS_LICENSE';

/** The actions that run a users resource, with the users its plan names. */
function usersRuns(actions: readonly EnvAction[]): EnvAction[] {
  return actions.filter(
    (action) =>
      action.kind === 'users' && (action.action === 'create' || action.action === 'replace'),
  );
}

const named = (users: readonly UsersPlanUser[] | undefined): Set<string> =>
  new Set((users ?? []).filter((user) => user.putBack !== true).map((user) => user.username));

/**
 * Per users resource that puts back a user another users resource of the
 * file sets up before it, in the order the apply runs them, what refuses it.
 * Moved the other way — to a resource that runs after —, the user is put
 * back first, then set up again: nothing to refuse.
 */
export function usersMovedRefusals(actions: readonly EnvAction[]): Map<string, RunRefusal> {
  const runs = usersRuns(actions);
  const refusals = new Map<string, RunRefusal>();
  runs.forEach((losing, at) => {
    const putBack = (losing.users ?? []).filter((user) => user.putBack === true);
    const gainedBefore = runs.slice(0, at).flatMap((gaining) => {
      const gains = named(gaining.users);
      const moved = putBack.filter((user) => gains.has(user.username));
      return moved.length > 0 ? [{ gaining, moved }] : [];
    });
    if (gainedBefore.length === 0) return;
    const words = gainedBefore.map(
      ({ gaining, moved }) =>
        `${moved.map((user) => user.username).join(', ')}, whom ${gaining.resource} sets up ` +
        'before it',
    );
    refusals.set(losing.resource, {
      code: USERS_MOVED,
      message:
        `${losing.resource} puts back ${words.join('; ')}: run after, it would leave them put ` +
        `back, deactivated and without their accesses. Apply in two steps: first take them ` +
        `out of ${losing.resource} alone and apply, then add them to ` +
        `${gainedBefore.map(({ gaining }) => gaining.resource).join(', ')} and apply again.`,
    });
  });
  return refusals;
}

/**
 * What the licenses the users resources take refuse, summed over the file:
 * each resource's plan counts its own against what the org has free, and
 * two that each fit can overrun it together. A license one resource alone
 * takes is its own plan's to refuse.
 */
export function usersLicenseRefusals(
  actions: readonly EnvAction[],
  dryRuns: Readonly<Record<string, EnvDryRun>> | undefined,
): RunRefusal[] {
  const sums = new Map<
    string,
    { name: string; seats: boolean; total: number; used: number; toUse: number; by: string[] }
  >();
  for (const action of usersRuns(actions)) {
    const dry = dryRuns?.[action.resource];
    if (dry === undefined || 'failed' in dry || dry.answer.tool !== USERS_SCRIPT) continue;
    for (const license of dry.answer.licenses ?? []) {
      if (license.toUse === 0) continue;
      const seats = license.permissionSetLicense === true;
      const key = `${seats ? 'seat' : 'user'}:${license.name}`;
      const sum = sums.get(key) ?? {
        name: license.name,
        seats,
        total: license.total,
        used: license.used,
        toUse: 0,
        by: [],
      };
      sum.toUse += license.toUse;
      sum.by.push(`${action.resource} ${license.toUse}`);
      sums.set(key, sum);
    }
  }
  return [...sums.values()]
    .filter((sum) => sum.by.length > 1 && sum.toUse > sum.total - sum.used)
    .map((sum) => ({
      code: USERS_LICENSE,
      message:
        `${sum.name}${sum.seats ? ' (permission set license)' : ''}: ${sum.used} of ` +
        `${sum.total} used, and the users resources of the file take ${sum.toUse} more ` +
        `together (${sum.by.join(', ')}): each fits alone, not all of them. Free a license ` +
        'first, or take users out of one resource.',
    }));
}
