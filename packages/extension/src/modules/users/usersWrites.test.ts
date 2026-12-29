import { describe, expect, it } from 'vitest';
import type { UsersPlanAnswer } from '@sandforge/shared';

import type { UsersRunRecord } from './usersRunStore.js';
import { usersRemovalWritesOf, usersWritesOf } from './usersWrites.js';

describe('what a run of the users writes, as Production Guard is asked of it', () => {
  it('counts a user once however many of its fields change, and each access apart', () => {
    const users = [
      {
        changes: [
          { what: 'active', to: true },
          { what: 'frozen', to: false },
          { what: 'permissionSet', name: 'QA_Tools', to: 'added' },
          { what: 'group', name: 'QA_Team', to: 'removed' },
        ],
      },
      { changes: [{ what: 'permissionSet', name: 'QA_Tools', to: 'removed' }] },
      { changes: [] },
    ] as unknown as UsersPlanAnswer['users'];

    expect(usersWritesOf({ users })).toEqual({ updated: 1, added: 1, removed: 2 });
  });

  it('counts of a removal every access the run holds, and those a call cut short may have given', () => {
    const record = {
      users: [{ accesses: [{}, {}] }, { accesses: [] }],
      openCalls: [{ gives: [{}] }],
    } as unknown as UsersRunRecord;

    expect(usersRemovalWritesOf(record)).toEqual({ updated: 2, added: 0, removed: 3 });
    expect(usersRemovalWritesOf({ users: [] })).toEqual({ updated: 0, added: 0, removed: 0 });
  });
});
