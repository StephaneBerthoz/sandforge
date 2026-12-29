/**
 * What a run of the users, or its removal, writes in the org, by what
 * Production Guard is asked of it: accesses taken back are deletes, users and
 * logins updates, accesses given inserts. The Back into service page and
 * `sandforge users` count them here, so that both ask of a sandbox marked
 * Staging at the same bound.
 */

import type { UsersPlanAnswer } from '@sandforge/shared';
import type { UsersRunRecord } from './usersRunStore.js';

/** The rows a run writes, by the guard's question. */
export interface UsersWrites {
  /** Users and logins updated. */
  updated: number;
  /** Accesses given. */
  added: number;
  /** Accesses taken back. */
  removed: number;
}

/** The changes of a plan by what they write. */
export function usersWritesOf(plan: Pick<UsersPlanAnswer, 'users'>): UsersWrites {
  let updated = 0;
  let added = 0;
  let removed = 0;
  for (const user of plan.users) {
    if (user.changes.some((change) => !('name' in change))) updated += 1;
    for (const change of user.changes) {
      if (!('name' in change)) continue;
      if (change.to === 'added') added += 1;
      else removed += 1;
    }
  }
  return { updated, added, removed };
}

/**
 * What a removal of a run writes, at most: every access the run holds taken
 * back, and those a call cut short may have given; every user put back.
 */
export function usersRemovalWritesOf(
  record: Pick<UsersRunRecord, 'users' | 'openCalls'>,
): UsersWrites {
  const held = record.users.reduce((sum, user) => sum + user.accesses.length, 0);
  const mayHold = (record.openCalls ?? []).reduce((sum, call) => sum + call.gives.length, 0);
  return { updated: record.users.length, added: 0, removed: held + mayHold };
}
