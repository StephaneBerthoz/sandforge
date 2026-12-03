/**
 * The same person, or the same queue, in another org: how a copy finds, in
 * the org it writes to, the user or the queue that a record of the org it
 * read owns or names. A checkpoint's replay (`checkpointToDataset`) and Forge
 * (`ownersInTarget`) keep an owner on these rules, so that both say the same
 * of the same two orgs.
 *
 * - A user is the other org's active standard user of the same Id — two
 *   sandboxes of one production share their users' Ids — or, failing that,
 *   of the same username once a sandbox's name is taken off its end: a
 *   sandbox adds its name to every username it copies from its production,
 *   `ada@example.com` becoming `ada@example.com.uat`. A guest, an automated
 *   process or a Chatter Free user owns nothing, and one held inactive is
 *   refused as an owner (`INACTIVE_OWNER_OR_USER`): neither stands for the
 *   user read.
 * - A queue is the other org's queue of the same Id, or of the same
 *   developer name, that takes records of the object: a queue a sandbox did
 *   not copy, deployed to it since, holds another Id under the same name.
 *
 * Never by email address or federation id: two people may share either, and
 * a record given to the wrong person is worse than one given to the user who
 * copies, which the run says.
 */

/** The key prefix of a user's id. */
export const USER_KEY_PREFIX = '005';

/** The key prefix of a group's id, a queue's among them. */
export const QUEUE_KEY_PREFIX = '00G';

/** A user of an org, as a copy reads one to give it records. */
export interface OrgUser {
  id: string;
  username: string;
  isActive: boolean;
  userType: string;
}

/** A queue of an org, with the objects whose records it takes. */
export interface OrgQueue {
  id: string;
  developerName: string;
  sobjectTypes: readonly string[];
}

/** The fields of a user a copy reads: `SELECT <these> FROM User WHERE …`. */
export const ORG_USER_FIELDS = 'Id, Username, IsActive, UserType';

/** The objects each queue of an org takes. */
export const QUEUE_OBJECTS_SOQL = 'SELECT QueueId, SobjectType FROM QueueSobject';

/** The queues of an org. */
export const QUEUES_SOQL = "SELECT Id, DeveloperName FROM Group WHERE Type = 'Queue'";

/** An id's key, as an org compares ids: its first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** The user a row of {@link ORG_USER_FIELDS} reads, or nothing when it reads none. */
export function orgUserOf(row: Record<string, unknown>): OrgUser | undefined {
  return typeof row.Id === 'string' && typeof row.Username === 'string'
    ? {
        id: row.Id,
        username: row.Username,
        isActive: row.IsActive === true,
        userType: typeof row.UserType === 'string' ? row.UserType : '',
      }
    : undefined;
}

/** The queues of an org, from its answers to {@link QUEUE_OBJECTS_SOQL} and {@link QUEUES_SOQL}. */
export function orgQueuesOf(
  queueObjects: readonly Record<string, unknown>[],
  queues: readonly Record<string, unknown>[],
): OrgQueue[] {
  const taken = new Map<string, string[]>();
  for (const row of queueObjects) {
    if (typeof row.QueueId !== 'string' || typeof row.SobjectType !== 'string') continue;
    taken.set(keyOf(row.QueueId), [...(taken.get(keyOf(row.QueueId)) ?? []), row.SobjectType]);
  }
  const out: OrgQueue[] = [];
  for (const row of queues) {
    if (typeof row.Id !== 'string' || typeof row.DeveloperName !== 'string') continue;
    out.push({
      id: row.Id,
      developerName: row.DeveloperName,
      sobjectTypes: taken.get(keyOf(row.Id)) ?? [],
    });
  }
  return out;
}

/** A username without a sandbox's name after its domain: `ada@example.com.uat` → `ada@example.com`. */
export function withoutSandboxSuffix(username: string): string {
  const at = username.lastIndexOf('@');
  const dot = username.lastIndexOf('.');
  const domain = username.slice(at + 1);
  // A domain of one dot (`example.com`) has no suffix to take off.
  return at >= 0 && dot > at && domain.split('.').length > 2 ? username.slice(0, dot) : username;
}

/** The sandbox's name a username ends with, `.uat`; none for another org's user. */
export function sandboxSuffixOf(username: string | undefined): string | undefined {
  if (username === undefined) return undefined;
  const base = withoutSandboxSuffix(username);
  return base === username ? undefined : username.slice(base.length);
}

/**
 * The usernames the same person may hold in the other org, in lower case and
 * in the order they are tried: the username read, the one its production
 * holds — a sandbox's name taken off, only when it was read from a sandbox,
 * whose usernames end with one —, and that one with the other org's sandbox
 * name after it, when that org is a sandbox whose name is known.
 *
 * @param readFromSandbox - Whether the username was read from a sandbox.
 * @param targetSuffix - The other org's sandbox name, `.uat`, as a username
 *   of its users ends with it (`sandboxSuffixOf`).
 */
export function sameUsernamesOf(
  username: string,
  readFromSandbox: boolean,
  targetSuffix: string | undefined,
): string[] {
  const base = readFromSandbox ? withoutSandboxSuffix(username) : username;
  const names = [username, base, ...(targetSuffix !== undefined ? [`${base}${targetSuffix}`] : [])];
  return [...new Set(names.map((name) => name.toLowerCase()))];
}

/** Of `found`, by lower-case username, the first user under one of `names`. */
export function firstUserNamed(
  names: readonly string[],
  found: ReadonlyMap<string, OrgUser>,
): OrgUser | undefined {
  return names.map((name) => found.get(name)).find((user) => user !== undefined);
}

/** Whether a user may own the records a copy writes: active, and a standard user. */
export function ownsRecords(user: OrgUser | undefined): user is OrgUser {
  return user?.userType === 'Standard' && user.isActive;
}

/** Why no user of the other org stands for one read: it holds none, or none that may own a record. */
export type NoSameUser = 'notInTarget' | 'inactive';

/** The other org's user that stands for one read, and how it was found; or why none does. */
export type SameUser = { id: string; how: 'id' | 'username' } | { why: NoSameUser };

/**
 * The other org's user that stands for one read: the one of the same Id, when
 * it may own records; else the one of the same username (`sameUsernamesOf`),
 * when it may. Of neither, why: the other org holds such a user but inactive,
 * or not a standard one, or holds none.
 *
 * @param byId - The other org's user of the same Id, when it holds one.
 * @param byUsername - Its user of the same username, when it holds one.
 */
export function sameUserOf(byId: OrgUser | undefined, byUsername: OrgUser | undefined): SameUser {
  if (ownsRecords(byId)) return { id: byId.id, how: 'id' };
  if (ownsRecords(byUsername)) return { id: byUsername.id, how: 'username' };
  return { why: byId !== undefined || byUsername !== undefined ? 'inactive' : 'notInTarget' };
}

/**
 * The other org's queue that stands for one read as the owner of a record of
 * `objectApiName`: the one of the same Id that takes records of the object,
 * else the one of the same developer name that does. Nothing when none does.
 *
 * @param developerName - The queue read's developer name, when it is known.
 */
export function sameQueueOf(
  queues: readonly OrgQueue[],
  objectApiName: string,
  sourceId: string,
  developerName: string | undefined,
): string | undefined {
  const takes = (queue: OrgQueue): boolean => queue.sobjectTypes.includes(objectApiName);
  const byId = queues.find((queue) => keyOf(queue.id) === keyOf(sourceId) && takes(queue));
  if (byId) return byId.id;
  if (developerName === undefined) return undefined;
  return queues.find((queue) => queue.developerName === developerName && takes(queue))?.id;
}
