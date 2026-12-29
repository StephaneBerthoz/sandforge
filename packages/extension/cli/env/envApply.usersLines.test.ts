import { describe, expect, it } from 'vitest';
import type { EnvStepResult, UsersApplyAnswer } from '@sandforge/shared';

import { usersStepLines } from './envApply.js';

const AT_ORG = {
  organizationId: '00D000000000011EAA',
  kind: 'sandbox' as const,
  alias: 'uat',
  username: 'admin@acme.com.uat',
};

/** A run of the users that gave Jane `done`, and did not give her `refused`. */
const answer = (
  { done = [], refused = [] }: Partial<Pick<UsersApplyAnswer['users'][number], 'done' | 'refused'>>,
  over: Partial<UsersApplyAnswer> = {},
): UsersApplyAnswer => ({
  org: AT_ORG,
  run: 1,
  status: 'partial',
  users: [
    {
      username: 'jane.qa@acme.com.uat',
      userId: '005000000000001AAA',
      before: { isActive: true, isFrozen: false, profileId: '00e000000000001AAA' },
      done,
      created: { permissionSetAssignments: [], groupMembers: [] },
      refused,
    },
  ],
  emailsToPeople: 0,
  apiRequests: 9,
  ...over,
});

const step = (users: UsersApplyAnswer): EnvStepResult => ({
  resource: 'testers',
  action: 'create',
  phase: 'run',
  run: 1,
  script: 'sandforge-users',
  exitCode: 3,
  status: 'partial',
  summary: 'runs/testers/1.summary.json',
  objects: [],
  answer: users,
});

const SETS = { what: 'permissionSet', name: 'QA_Tools', to: 'added' } as const;
const UNANSWERED = {
  change: SETS,
  code: 'REQUEST_FAILED',
  message: 'socket hang up',
  unanswered: true as const,
};

describe('the lines of an apply on a users resource', () => {
  it('count the users the org refused a change of', () => {
    const refused = { change: SETS, code: 'LICENSE_LIMIT_EXCEEDED', message: 'None left' };

    expect(usersStepLines(step(answer({ refused: [refused] })))).toEqual([
      '  testers run 1: exit 3, partial  User 0 set up, 1 refused',
    ]);
  });

  it('count apart a user whose change got no answer, never as refused', () => {
    const stopped = {
      cause: 'org' as const,
      reason: 'getaddrinfo ENOTFOUND',
      left: [{ what: 'group' as const, count: 2 }],
    };

    expect(usersStepLines(step(answer({ refused: [UNANSWERED] }, { stopped })))).toEqual([
      '  testers run 1: exit 3, partial  User 0 set up, 1 left without an answer',
      '      testers: its run stopped before its end (getaddrinfo ENOTFOUND), 2 change(s) not ' +
        'written: apply again writes them',
    ]);
  });

  it('never say all is written of a run whose last call got no answer', () => {
    const stopped = { cause: 'runFile' as const, reason: 'ENOSPC: no space left', left: [] };

    expect(usersStepLines(step(answer({ refused: [UNANSWERED] }, { stopped }))).at(-1)).toBe(
      '      testers: its run stopped before its end (ENOSPC: no space left), nothing left to send',
    );
    expect(usersStepLines(step(answer({ done: [SETS] }, { stopped }))).at(-1)).toBe(
      '      testers: its run stopped before its end (ENOSPC: no space left), all written',
    );
  });
});
