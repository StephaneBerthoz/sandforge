import { describe, expect, it } from 'vitest';
import type { EnvAction, UsersPlanAnswer, UsersPlanUser } from '@sandforge/shared';
import type { EnvDryRun } from './envPlan.js';
import { USERS_MOVED, usersLicenseRefusals, usersMovedRefusals } from './envUsersTogether.js';

const ORG = {
  organizationId: '00D000000000011EAA',
  kind: 'sandbox' as const,
  username: 'admin@acme.com.uat',
};

const users = (
  resource: string,
  list: UsersPlanUser[],
  action: EnvAction['action'] = 'replace',
): EnvAction => ({ resource, kind: 'users', action, why: 'replaced', objects: [], users: list });

const PAUL: UsersPlanUser = { username: 'paul.qa@acme.com.uat', changes: [] };

describe('a user moved between two users resources', () => {
  it('refuses the resource that puts him back after the one that sets him up, naming both and the two applies', () => {
    const refusals = usersMovedRefusals([
      users('qa', [{ username: 'jane.qa@acme.com.uat', changes: [] }, PAUL]),
      users('support', [
        { ...PAUL, changes: [{ what: 'active', from: true, to: false }], putBack: true },
      ]),
    ]);

    expect([...refusals.keys()]).toEqual(['support']);
    expect(refusals.get('support')).toEqual({
      code: USERS_MOVED,
      message:
        'support puts back paul.qa@acme.com.uat, whom qa sets up before it: run after, it would ' +
        'leave them put back, deactivated and without their accesses. Apply in two steps: first ' +
        'take them out of support alone and apply, then add them to qa and apply again.',
    });
  });

  it('refuses nothing moved to a resource that runs after, nor a resource kept', () => {
    const putBack: UsersPlanUser = { ...PAUL, putBack: true };
    expect(usersMovedRefusals([users('support', [putBack]), users('qa', [PAUL])]).size).toBe(0);
    expect(
      usersMovedRefusals([users('qa', [PAUL], 'keep'), users('support', [putBack])]).size,
    ).toBe(0);
  });
});

describe('the licenses of the users resources, summed over the file', () => {
  const dry = (toUse: number, total = 3, used = 2): EnvDryRun => ({
    answer: {
      tool: 'sandforge-users',
      org: ORG,
      users: [],
      licenses: [{ name: 'Salesforce Platform', total, used, toUse }],
      emailsToPeople: 0,
      apiRequests: 4,
    } satisfies UsersPlanAnswer & { tool: 'sandforge-users' },
  });

  it('refuses two resources that each fit and together overrun what the org has free', () => {
    const actions = [users('qa', [PAUL], 'create'), users('support', [PAUL], 'create')];

    expect(usersLicenseRefusals(actions, { qa: dry(1), support: dry(1) })).toEqual([
      {
        code: 'USERS_LICENSE',
        message:
          'Salesforce Platform: 2 of 3 used, and the users resources of the file take 2 more ' +
          'together (qa 1, support 1): each fits alone, not all of them. Free a license first, ' +
          'or take users out of one resource.',
      },
    ]);
    expect(usersLicenseRefusals(actions, { qa: dry(1, 4), support: dry(1, 4) })).toEqual([]);
    // One resource alone is its own plan's to refuse.
    expect(usersLicenseRefusals([actions[0] as EnvAction], { qa: dry(2) })).toEqual([]);
  });
});
