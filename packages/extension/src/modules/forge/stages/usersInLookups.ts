/**
 * The lookups that can name a user or a record a copy writes: a case's team
 * member is a contact or a user, an event's invitee a contact, a lead or a
 * user.
 *
 * A lookup at a user alone is asked of the target and goes, under the choice
 * of keeping the owners, for the same user there. These went as one at a
 * record the run copies: read only when they named a record of the copy, sent
 * without a value, or with the source's id. No run copies a user, so one that
 * names a user is told by its id and goes as a lookup at a user alone does.
 * One the row may not leave empty, with nobody the same in the target, holds
 * the row back with why, as an opportunity's team member is.
 */

import { isRequiredLookup } from '@sandforge/shared';
import { EMAIL_RELATION } from '../../../core/common/emailRelations.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import { isNeverCopied } from '../excludedObjects.js';
import type { OwnersInTarget } from '../ownersInTarget.js';

/** The object of an org's users. */
const USER = 'User';

/** The key prefix of a user's id. */
const USER_KEY_PREFIX = '005';

/** Whether a lookup's value is a user's id. */
export function namesAUser(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(USER_KEY_PREFIX);
}

/** Whether a lookup can name a user beside an object a copy writes. */
export function canNameAUserToo(
  referenceTo: readonly string[] | undefined,
  neverCopied: (objectApiName: string) => boolean = isNeverCopied,
): boolean {
  const targets = referenceTo ?? [];
  return (
    targets.includes(USER) &&
    neverCopied(USER) &&
    targets.some((objectApiName) => !neverCopied(objectApiName))
  );
}

/**
 * The object the records are of that a lookup named and the target holds none
 * of, for the run to say: the user, of one that can name one too, as nothing
 * else of it is asked.
 */
export function objectTheTargetLacks(
  referenceTo: readonly string[] | undefined,
): string | undefined {
  return canNameAUserToo(referenceTo) ? USER : referenceTo?.[0];
}

/** A lookup a read holds rows to once they came: the ids it may name, a user's beside them. */
export interface HeldOnceRead {
  readonly field: string;
  readonly ids: ReadonlySet<string>;
}

/** Whether a row names, in each lookup of `held`, one of its ids or a user. */
export function isHeldOnceRead(
  row: Readonly<Record<string, unknown>>,
  held: readonly HeldOnceRead[] = [],
): boolean {
  return held.every(({ field, ids }) => {
    const named = row[field];
    return namesAUser(named) || (typeof named === 'string' && ids.has(named));
  });
}

/** Why a row goes nowhere: the lookup it may not leave empty names a user with nobody the same there. */
export interface UserNotThere {
  readonly field: string;
  readonly parentObject: string;
  readonly reason: string;
}

/** What {@link rowsOfNobodyThere} reads. */
export interface RowsNamingUsers {
  readonly objectApiName: string;
  readonly fieldInfos: readonly FieldInfo[];
  readonly records: readonly Readonly<Record<string, unknown>>[];
  /** Whether the insert sends a lookup under its own name. */
  readonly carried: (field: string) => boolean;
  /** Of a run that carries ids as read: those of the rows the target holds no record of. */
  readonly lacking?: (
    lookups: readonly FieldInfo[],
    rows: readonly Readonly<Record<string, unknown>>[],
  ) => Promise<ReadonlySet<string>>;
  /** The source's users found the same in the target, of a run that keeps the owners. */
  readonly sameUsers?: Pick<OwnersInTarget, 'learn' | 'userId'> | null;
}

/**
 * The rows that cannot be written for want of a user, by index: through a
 * lookup they may not leave empty and that can name a user beside a record the
 * run copies, each names one the target has nobody for. Sent, each was refused
 * by the target, for the lookup it went without or for an id it does not hold.
 * None of a run that neither keeps the owners nor carries ids as read: it
 * looks for no user. The relations of the emails are held to the target by
 * their own rule (`leaveUntied`).
 */
export async function rowsOfNobodyThere(run: RowsNamingUsers): Promise<Map<number, UserNotThere>> {
  const { objectApiName, records, lacking, sameUsers } = run;
  const held = new Map<number, UserNotThere>();
  if ((!lacking && !sameUsers) || objectApiName === EMAIL_RELATION) return held;
  const lookups = run.fieldInfos.filter(
    (field) =>
      field.isReference &&
      run.carried(field.name) &&
      canNameAUserToo(field.referenceTo) &&
      isRequiredLookup(objectApiName, field.name, field.nillable),
  );
  const usersOf = (row: Readonly<Record<string, unknown>>): string[] =>
    lookups.flatMap(({ name }) => (namesAUser(row[name]) ? [row[name]] : []));
  const naming = records.filter((row) => usersOf(row).length > 0);
  if (naming.length === 0) return held;
  const nobody = new Set(naming.flatMap(usersOf));
  if (lacking) {
    const missing = await lacking(lookups, naming);
    for (const id of nobody) if (!missing.has(id)) nobody.delete(id);
  }
  if (sameUsers && nobody.size > 0) {
    await sameUsers.learn([...nobody], { absentById: lacking !== undefined });
    for (const id of nobody) if (sameUsers.userId(id) !== undefined) nobody.delete(id);
  }
  if (nobody.size === 0) return held;
  // The command line has no retry of a run whose records were refused.
  const wayOut = sameUsers
    ? 'Give the target an active user of the same username. In VS Code, Retry failed then writes ' +
      'it. From the command line, delete what the run created with --remove, then run it again.'
    : 'A run that keeps the owners (--owners same) finds it by username, when the target has an ' +
      'active user of the same one.';
  records.forEach((row, index) => {
    const field = lookups.find(({ name }) => namesAUser(row[name]) && nobody.has(row[name]))?.name;
    if (field === undefined) return;
    held.set(index, {
      field,
      parentObject: USER,
      reason: `${field} may not be left empty, and names a user the target has nobody for. ${wayOut}`,
    });
  });
  return held;
}
