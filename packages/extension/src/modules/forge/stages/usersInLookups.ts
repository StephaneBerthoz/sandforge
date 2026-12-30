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

import {
  isRequiredLookup,
  type EventInvitesNobody,
  type ForgeConfig,
  type ForgeGraph,
} from '@sandforge/shared';
import { EVENT_RELATION, invitesNobody } from '../../../core/common/calendarRows.js';
import { EMAIL_RELATION } from '../../../core/common/emailRelations.js';
import { objectsNamedBy } from '../../../core/common/keyPrefixes.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import { isNeverCopied } from '../excludedObjects.js';
import type { OwnersInTarget, OwnersRead } from '../ownersInTarget.js';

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
 * The objects the records are of that a lookup named and the target holds none
 * of, for the run to say, `ids` theirs: of one that can name several, those the
 * ids are of, or may be of (`objectsNamedBy`), with those said before (`said`).
 */
export function objectsTheTargetLacks(
  referenceTo: readonly string[] = [],
  ids: Iterable<string> = [],
  keyPrefixes?: ReadonlyMap<string, string>,
  said = '',
): string | undefined {
  if (referenceTo.length < 2) return referenceTo[0];
  const objects = new Set(said === '' ? [] : said.split(', '));
  for (const id of ids) {
    for (const object of objectsNamedBy(id, referenceTo, keyPrefixes)) objects.add(object);
  }
  return objects.size > 0 ? [...objects].sort().join(', ') : referenceTo[0];
}

/**
 * Why a clone invites no user of the source in the target, when it does not:
 * its graph leaves the relations of the events out, or it sends none that
 * names a user — of records, under the choice of giving them to the user it
 * writes as. One of whole tables carries the ids it reads, a user's among
 * them, whoever its records go to.
 */
export function whyNotInvited(
  config: {
    readonly owners: ForgeConfig['owners'];
    readonly referenceFallback: 'nullify' | 'keep';
  },
  graph: Pick<ForgeGraph, 'nodes'>,
): EventInvitesNobody | undefined {
  return invitesNobody({
    relations: graph.nodes.some(
      ({ objectApiName, included }) => included && objectApiName === EVENT_RELATION,
    ),
    users: config.owners === 'same' || config.referenceFallback === 'keep',
  });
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
  /** The target's user the owners mapped give a source user, and what is told a mapping served. */
  readonly run?: {
    readonly config: { readonly ownerMappings: Readonly<Record<string, string>> };
    readonly ownersRead: Pick<OwnersRead, 'add'>;
  };
  /** Filled with the lookups that go for a user mapped, per row: nobody else is there for theirs. */
  readonly mapped?: Map<Readonly<Record<string, unknown>>, Readonly<Record<string, string>>>;
}

/** Why a line says the rows naming a user with nobody the same in the target were held back. */
export const OF_NOBODY_THERE =
  'held back, naming a user the target has nobody for (--owners same finds one of the same ' +
  'username, --owner-map gives another)';

/**
 * The rows that cannot be written for want of a user, by index: through a
 * lookup they may not leave empty and that can name a user beside a record the
 * run copies, each names one the target has nobody for. Sent, each was refused
 * by the target, for the lookup it went without or for an id it does not hold.
 * A user mapped to one of the target goes for that one instead, as a mapped
 * owner does: the way out when nobody there has the same username.
 * None of a run that neither keeps the owners nor carries ids as read: it
 * looks for no user. The relations of the emails are held to the target by
 * their own rule (`leaveUntied`).
 */
export async function rowsOfNobodyThere(
  asked: RowsNamingUsers,
): Promise<Map<number, UserNotThere>> {
  const { objectApiName, records, lacking, sameUsers, run, mapped } = asked;
  const held = new Map<number, UserNotThere>();
  if ((!lacking && !sameUsers) || objectApiName === EMAIL_RELATION) return held;
  const lookups = asked.fieldInfos.filter(
    (field) =>
      field.isReference &&
      asked.carried(field.name) &&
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
    ? 'Give the target an active user of the same username: in VS Code, Retry failed then writes ' +
      'it. Or map that user to one the target has, under Owners (Review → Controls, or ' +
      '--owner-map on the command line). For a mapping, or from the command line, delete what ' +
      'the run created with --remove, then run it again.'
    : 'A run that keeps the owners (--owners same) finds it by username, when the target has an ' +
      'active user of the same one. A user mapped (--owner-map) goes for the one it is given.';
  records.forEach((row, index) => {
    const unmet: Record<string, string | undefined> = {};
    for (const { name } of lookups) {
      const user = row[name];
      if (namesAUser(user) && nobody.has(user)) unmet[name] = run?.config.ownerMappings[user];
    }
    const names = Object.keys(unmet);
    if (names.length === 0) return;
    const field = names.find((name) => unmet[name] === undefined);
    if (field === undefined) {
      mapped?.set(row, unmet as Record<string, string>);
      // It served, though the user may own none of the records.
      for (const name of names) run?.ownersRead.add([row], name);
      return;
    }
    held.set(index, {
      field,
      parentObject: USER,
      reason: `${field} may not be left empty, and names a user the target has nobody for. ${wayOut}`,
    });
  });
  return held;
}
