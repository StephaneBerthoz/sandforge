/**
 * A record no clone starts from: one of an object no copy writes, whoever
 * may create it — the list `--object` and Sync's picker refuse
 * (`isNeverCopiedWhenPicked`).
 *
 * A clone refused such a root only when the target said no user could create
 * its object. A profile can be: `record: { id: <a Profile> }` gave a dry run
 * that would insert one profile, and its environment's plan proposed to
 * create it, while `--object Profile` was refused. What the record stands for
 * has a way of its own, which the refusal names: users and their access are
 * set up by `sandforge users`, a file goes with the record it hangs on.
 */

import { isFileBodiedObject } from '@sandforge/shared';
import { isNeverCopiedWhenPicked } from './excludedObjects.js';

/** What a root no clone starts from is: users and their access, a file, or anything else no copy writes. */
export type NeverClonedRootKind = 'access' | 'file' | 'other';

/**
 * The objects of users and their access, in lower case: what `sandforge
 * users` sets up in an org handed back to its testers — a user activated, a
 * profile, permission sets, groups and queues given.
 */
const USERS_ACCESS: ReadonlySet<string> = new Set([
  'user',
  'profile',
  'permissionset',
  'permissionsetassignment',
  'group',
  'groupmember',
  'queue',
]);

/** What a record of `objectApiName` is as a root no clone starts from, or nothing when a clone may. */
export function neverClonedRootKind(objectApiName: string): NeverClonedRootKind | undefined {
  if (!isNeverCopiedWhenPicked(objectApiName)) return undefined;
  if (isFileBodiedObject(objectApiName)) return 'file';
  return USERS_ACCESS.has(objectApiName.toLowerCase()) ? 'access' : 'other';
}

/**
 * Why no clone starts from a record of `objectApiName`, and what to start
 * from instead, or nothing when a clone may.
 *
 * @param ways - What the reader runs for users and their access (`sandforge
 *   users`, or a users resource of an environment's file), and, where the
 *   reader may copy a record's files, how.
 */
export function neverClonedRootWords(
  objectApiName: string,
  ways: { users: string; files?: string },
): string | undefined {
  switch (neverClonedRootKind(objectApiName)) {
    case undefined:
      return undefined;
    case 'access':
      return (
        `no clone writes ${objectApiName} records: users and their access are not data a copy ` +
        `carries. Start from a record of data; ${ways.users} gives the target's users a ` +
        'profile, permission sets, groups and queues.'
      );
    case 'file':
      return (
        'a file goes with the record it hangs on, never as a record to start from: start from ' +
        `that record${ways.files !== undefined ? `, ${ways.files}` : ''}.`
      );
    case 'other':
      return (
        `no clone writes ${objectApiName} records: metadata, a record's history, feed or ` +
        'sharing rows, and the records the platform keeps for itself are not data a copy ' +
        'carries. Start from a record of data.'
      );
  }
}
