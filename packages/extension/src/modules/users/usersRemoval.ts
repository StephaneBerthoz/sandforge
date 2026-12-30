/**
 * The removal of a run of `sandforge users`: what `sandforge env destroy`
 * takes back of a users resource, and `sandforge users remove --run <n>`.
 *
 * It reads the org, then takes back in the reverse order of a run: the
 * memberships, then the assignments the environment created, then the
 * permission set licenses it assigned for them, each deleted by its id —
 * what the user held before the run is never touched —, then each freeze,
 * activation and profile put back as it was before the environment first
 * changed it.
 *
 * Salesforce takes a permission set license back itself with the last
 * permission set that needs it: on a scratch org, the set's delete and the
 * license's were logged in the same second of the Setup Audit Trail, and the
 * delete the removal sent then for the license was answered
 * `INVALID_CROSS_REFERENCE_KEY`, the removal said partial, exit 3, of a user
 * who held nothing more. The licenses are read again once the sets are gone:
 * one no longer there is said gone already, never sent; and a delete
 * answered `INVALID_CROSS_REFERENCE_KEY` is taken for one gone only once a
 * read says it is.
 *
 * Only where the org still holds what the environment left. A user someone
 * put back already is said to have nothing to do; a profile someone changed
 * since is kept, named, unless `--include-changed` puts it back all the
 * same: one changed between its read and the write too, which the org then
 * refuses (`updateUnlessChanged`). The user connected is never frozen, deactivated or given another
 * profile: SandForge would lock itself out. What the org refuses — a
 * deactivation it will not do, a license taken since — is kept and named
 * in its code and words, and a later removal tries it again.
 *
 * What a run cut short was giving as it stopped is in its file, never what it
 * gave: it is read in the org first (`usersOpenCalls.ts`), and taken back with
 * the rest. What nobody can tell the run gave is kept, named, the removal
 * partial: said done, it left the access there with nothing to say so.
 *
 * A preview reads the same and stops there: what the removal would undo of
 * each user, and what it would keep, with why ({@link previewUsersRemoval}).
 * It said only that the run could be taken back, of a user it would deactivate.
 *
 * Never undone: an address asked back, which is its owner's to confirm and
 * which SandForge never puts under `.invalid` again; and the user itself,
 * which Salesforce does not delete.
 */

import type { UsersChange, UsersRemoveAnswer } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import {
  CHANGED_EACH_TIME,
  CHANGED_SINCE_REFUSAL,
  CONDITION_NOT_TAKEN,
  readFrom,
  updateUnlessChanged,
  type RecordRead,
} from '../../core/common/updateUnlessChanged.js';
import {
  codeOf,
  inChunks,
  soqlList,
  USERS_COLLECTION_ROWS,
  wordsWithoutAddresses,
  type UsersAccessObject,
  type UsersOrg,
  type UsersOrgError,
  type UsersSaveResult,
} from './usersOrg.js';
import { noRightRefusal, type UsersOrgSummary, type UsersStanding } from './usersPlan.js';
import {
  accessChange,
  accessObjectOf,
  readOpenCalls,
  type UsersCallsRead,
} from './usersOpenCalls.js';
import { presentOf } from './usersPresence.js';
import { idKey, manageUsersOf } from './usersResolve.js';
import {
  USERS_RUN_AT_WORK,
  type UsersHeldAccess,
  type UsersHeldUser,
  type UsersRunRecord,
  type UsersRunStore,
} from './usersRunStore.js';

/** What a removal is given. */
export interface UsersRemoveInput {
  org: UsersOrg;
  organization: UsersOrgSummary;
  store: UsersRunStore;
  run: number;
  /** Put back a profile someone changed since the run, all the same. */
  includeChanged?: boolean;
  now?: () => Date;
  /** Once aborted, the removal ends after the step under way. */
  signal?: AbortSignal;
}

/** What a removal makes of one user, from what the org holds of it now. */
export interface UsersUndo {
  leave: UsersHeldAccess[];
  unassign: UsersHeldAccess[];
  /** The permission set licenses, taken back after the sets that need them. */
  unassignLicense: UsersHeldAccess[];
  isFrozen?: { to: boolean; loginId: string; change: UsersChange };
  isActive?: { to: boolean; change: UsersChange };
  profileId?: { to: string; change: UsersChange };
  kept: Array<{ change: UsersChange; why: string }>;
}

/** What the org holds now of a user a run holds. */
export interface UsersNow {
  standing: UsersStanding;
  loginId?: string;
  /** The org's profiles, by id, for the words of a profile change. */
  profileNames: ReadonlyMap<string, string>;
  /** The accesses still there, by their first 15 characters. */
  present: ReadonlySet<string>;
}

/**
 * What a removal writes of one user, and what it keeps: see the module's
 * comment. Pure: the org is read before.
 */
export function undoOf(held: UsersHeldUser, now: UsersNow, options: UndoOptions): UsersUndo {
  const { before } = held.applied;
  const { after } = held;
  const current = now.standing;
  const self = idKey(held.applied.userId) === idKey(options.connected.userId);
  const selfWhy = selfWords(options);
  const there = (what: (access: UsersHeldAccess) => boolean) =>
    held.accesses.filter((a) => what(a) && now.present.has(idKey(a.id)));
  const undo: UsersUndo = {
    leave: there((a) => a.what === 'group'),
    unassign: there((a) => a.what === 'permissionSet' || a.what === 'permissionSetGroup'),
    unassignLicense: there((a) => a.what === 'permissionSetLicense'),
    kept: [],
  };

  if (after.isFrozen !== before.isFrozen && current.isFrozen === after.isFrozen) {
    const change: UsersChange = { what: 'frozen', from: after.isFrozen, to: before.isFrozen };
    if (self && before.isFrozen) undo.kept.push({ change, why: selfWhy });
    else if (now.loginId === undefined) {
      undo.kept.push({ change, why: 'the org keeps no login of this user (UserLogin) to write' });
    } else undo.isFrozen = { to: before.isFrozen, loginId: now.loginId, change };
  }
  if (after.isActive !== before.isActive && current.isActive === after.isActive) {
    const change: UsersChange = { what: 'active', from: after.isActive, to: before.isActive };
    if (self && !before.isActive) undo.kept.push({ change, why: selfWhy });
    else undo.isActive = { to: before.isActive, change };
  }
  const profile = profileUndoOf(held, current.profileId, now.profileNames, options);
  if (profile?.why !== undefined) undo.kept.push({ change: profile.change, why: profile.why });
  else if (profile) undo.profileId = { to: before.profileId, change: profile.change };
  return undo;
}

/** What a removal goes by past what the org holds. */
interface UndoOptions {
  includeChanged: boolean;
  connected: { userId: string; username: string };
}

/** Why nothing that would lock SandForge out is written of the user it is connected as. */
function selfWords({ connected }: UndoOptions): string {
  return (
    `${connected.username} is the user connected: SandForge would lock itself out; ` +
    'connect as another to put it back'
  );
}

/**
 * What giving a user of a run its profile back changes, and why it is kept
 * as it is, when it is; undefined when there is nothing to give back.
 *
 * @param current - The id of the profile the org says it has.
 */
function profileUndoOf(
  { applied, after }: UsersHeldUser,
  current: string,
  profileNames: ReadonlyMap<string, string>,
  options: UndoOptions,
): { change: UsersChange; why?: string } | undefined {
  const { before } = applied;
  if (
    idKey(after.profileId) === idKey(before.profileId) ||
    idKey(current) === idKey(before.profileId)
  ) {
    return undefined;
  }
  const nameOf = (id: string): string => profileNames.get(idKey(id)) ?? id;
  const change: UsersChange = {
    what: 'profile',
    from: nameOf(current),
    to: nameOf(before.profileId),
  };
  if (idKey(applied.userId) === idKey(options.connected.userId)) {
    return { change, why: selfWords(options) };
  }
  if (idKey(current) === idKey(after.profileId) || options.includeChanged) return { change };
  return {
    change,
    why:
      `its profile was changed since the run, to ${nameOf(current)}: ` +
      `--include-changed puts ${nameOf(before.profileId)} back`,
  };
}

/** A held access's change, taken back. */
function removedOf(access: UsersHeldAccess): UsersChange {
  return accessChange(access, 'removed');
}

/** A removal refused before anything was read of the users or written. */
function refusedAnswer(
  input: UsersRemoveInput,
  code: string,
  message: string,
  requests: number,
): UsersRemoveAnswer {
  return {
    org: input.organization,
    run: input.run,
    status: 'failure',
    users: [],
    apiRequests: requests,
    refusals: [{ code, message }],
  };
}

/** A user of a run, as a removal undoes it. */
interface Removing {
  user: UsersHeldUser;
  undo: UsersUndo;
  undone: UsersChange[];
  alreadyGone: UsersChange[];
  refused: Array<{ change: UsersChange; why: string; code: string }>;
}

/** Why a profile read again is not given back: it is back already, or someone gave another. */
type ProfileLeft = 'back' | { change: UsersChange; why: string };

/** What a removal reads before its first write: the run, and what the org holds of its users. */
interface RemovalRead {
  /** The run's record, what its calls cut short gave read into it. */
  read: UsersCallsRead;
  removing: Removing[];
  /** The usernames of the run, for the words of an answer. */
  usernames: string[];
  options: UndoOptions;
  profileNames: Map<string, string>;
  /** When its users were read, and when the org dated their last change, by id. */
  usersRead: { began: number; dates: ReadonlyMap<string, number> };
}

/** The names of the profiles `ids`, by the first 15 characters of their ids. */
async function profileNamesOf(org: UsersOrg, ids: Iterable<string>): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const part of inChunks([...new Set(ids)], 200)) {
    for (const row of await org.query(
      `SELECT Id, Name FROM Profile WHERE Id IN ${soqlList(part)}`,
    )) {
      names.set(idKey(String(row['Id'])), String(row['Name']));
    }
  }
  return names;
}

/** Read what a removal is to undo, writing nothing: or why it is refused. */
async function readRemoval(
  input: UsersRemoveInput,
  now: () => Date,
  requests: () => number,
): Promise<RemovalRead | { refused: UsersRemoveAnswer }> {
  const { org, store, run } = input;
  const refuse = (code: string, message: string) => ({
    refused: refusedAnswer(input, code, message, requests()),
  });
  const connected = await org.identity();

  const kept = await store.readNow(connected.organizationId, run);
  if (!kept) {
    return refuse(
      'USERS_RUN_NOT_FOUND',
      `run ${run}: this machine keeps no run of that number for this org, whose Organization Id ` +
        `is ${connected.organizationId}: a sandbox refreshed since answers another, and what its runs ` +
        'set up was deleted by the refresh',
    );
  }
  // What it gives after it is read here would stay in the org, of a run said taken back.
  if (kept.atWork) {
    return refuse(USERS_RUN_AT_WORK, `run ${run} is still writing: undo it once it has ended`);
  }
  const replacing = (await store.list(connected.organizationId)).find(
    (each) => each.replaces === run,
  );
  if (replacing) {
    return refuse(
      'USERS_RUN_REPLACED',
      `run ${run} was replaced by run ${replacing.run}, which holds what it set up: undo run ` +
        `${replacing.run}`,
    );
  }
  const manageUsers = await manageUsersOf(org);
  if (manageUsers !== true) {
    const refusal = noRightRefusal(connected.username, manageUsers);
    return refuse(refusal.code, refusal.message);
  }

  const read = await readOpenCalls(org, kept.record, now());
  const { record } = read;

  // What the org holds now of each user the run holds.
  const held = record.users;
  const userIds = held.map((user) => user.applied.userId);
  const standings = new Map<string, UsersStanding>();
  const dates = new Map<string, number>();
  const began = monotonicNow();
  for (const part of inChunks(userIds, 200)) {
    for (const row of await org.query(
      `SELECT Id, IsActive, ProfileId, LastModifiedDate FROM User WHERE Id IN ${soqlList(part)}`,
    )) {
      dates.set(idKey(String(row['Id'])), Date.parse(String(row['LastModifiedDate'])));
      standings.set(idKey(String(row['Id'])), {
        isActive: row['IsActive'] === true,
        isFrozen: false,
        profileId: String(row['ProfileId']),
      });
    }
  }
  const logins = new Map<string, string>();
  const frozenHeld = held.filter((user) => user.after.isFrozen !== user.applied.before.isFrozen);
  for (const part of inChunks(
    frozenHeld.map((user) => user.applied.userId),
    200,
  )) {
    for (const row of await org.query(
      `SELECT Id, UserId, IsFrozen FROM UserLogin WHERE UserId IN ${soqlList(part)}`,
    )) {
      const key = idKey(String(row['UserId']));
      logins.set(key, String(row['Id']));
      const standing = standings.get(key);
      if (standing) standing.isFrozen = row['IsFrozen'] === true;
    }
  }
  const present = new Set<string>();
  const ids = (object: UsersAccessObject) =>
    held.flatMap((user) =>
      user.accesses
        .filter((access) => accessObjectOf(access.what) === object)
        .map((access) => access.id),
    );
  for (const object of [
    'PermissionSetAssignment',
    'GroupMember',
    'PermissionSetLicenseAssign',
  ] as const) {
    for (const id of await presentOf(org, object, ids(object))) present.add(id);
  }
  const profileIds = held
    .flatMap((user) =>
      idKey(user.after.profileId) !== idKey(user.applied.before.profileId)
        ? [
            user.applied.before.profileId,
            user.after.profileId,
            standings.get(idKey(user.applied.userId))?.profileId ?? '',
          ]
        : [],
    )
    .filter((id) => id !== '');
  const profileNames = await profileNamesOf(org, profileIds);
  const options: UndoOptions = { includeChanged: input.includeChanged === true, connected };

  const usernames = held.map((user) => user.applied.username);
  const removing: Removing[] = held.flatMap((user) => {
    const standing = standings.get(idKey(user.applied.userId));
    if (!standing) return [];
    const loginId = logins.get(idKey(user.applied.userId));
    return [
      {
        user,
        undo: undoOf(
          user,
          { standing, ...(loginId ? { loginId } : {}), profileNames, present },
          options,
        ),
        undone: [],
        alreadyGone: [],
        refused: [],
      },
    ];
  });
  return { read, removing, usernames, options, profileNames, usersRead: { began, dates } };
}

/** What a removal keeps of a user, with why: what it does not write, and what nobody can tell the run did. */
function keptOf(
  { user, undo, refused }: Removing,
  { read, usernames }: RemovalRead,
): Array<{ change: UsersChange; why: string }> {
  return [
    ...undo.kept,
    ...refused.map(({ change, why }) => ({ change, why })),
    ...(read.unsure.get(idKey(user.applied.userId)) ?? []).map(({ change, why }) => ({
      change,
      why: wordsWithoutAddresses(why, usernames).slice(0, 2_000),
    })),
  ];
}

/**
 * How a removal ends by what it keeps of the users, and by what nobody can
 * tell the run gave them: a removal's rule, and its preview's, which ended a
 * success over a profile the removal it read for would keep.
 */
function endedKeeping(
  users: readonly Pick<UsersRemoveAnswer['users'][number], 'kept'>[],
  { read }: RemovalRead,
): 'partial' | 'success' {
  return users.some((user) => (user.kept?.length ?? 0) > 0) || read.untold ? 'partial' : 'success';
}

/** The changes a removal would make of a user, in the order it makes them. */
function toUndoOf({ undo }: Removing): UsersChange[] {
  return [
    ...[...undo.leave, ...undo.unassign, ...undo.unassignLicense].map(removedOf),
    ...[undo.isFrozen, undo.isActive, undo.profileId].flatMap((write) =>
      write ? [write.change] : [],
    ),
  ];
}

/**
 * What a removal of the run would do now, nothing written, its file as it
 * was: per user what it would undo and what it would keep, or why it would
 * be refused; its status, the one that removal would end on.
 */
export async function previewUsersRemoval(input: UsersRemoveInput): Promise<UsersRemoveAnswer> {
  const { org } = input;
  const startedRequests = org.requests();
  const requests = (): number => org.requests() - startedRequests;
  const found = await readRemoval(input, input.now ?? (() => new Date()), requests);
  if ('refused' in found) return { ...found.refused, preview: true };
  const users = found.removing.map((one) => {
    const toUndo = toUndoOf(one);
    const kept = keptOf(one, found);
    return {
      username: one.user.applied.username,
      userId: one.user.applied.userId,
      undone: [],
      ...(toUndo.length > 0 ? { toUndo } : {}),
      ...(kept.length > 0 ? { kept } : {}),
    };
  });
  return {
    org: input.organization,
    run: input.run,
    status: endedKeeping(users, found),
    users,
    ...(found.read.said !== undefined ? { cutShort: found.read.said } : {}),
    apiRequests: requests(),
    preview: true,
  };
}

/** See the module's comment. */
export async function removeUsersRun(input: UsersRemoveInput): Promise<UsersRemoveAnswer> {
  const { org, store, run } = input;
  const now = input.now ?? (() => new Date());
  const startedRequests = org.requests();
  const requests = (): number => org.requests() - startedRequests;
  const found = await readRemoval(input, now, requests);
  if ('refused' in found) return found.refused;
  const { read, removing, usernames } = found;
  const refusedOf = (
    one: Removing,
    change: UsersChange,
    answer: UsersSaveResult | undefined,
    error = answer?.errors[0],
  ) => {
    const code = error?.code ?? 'NO_ANSWER';
    const words = wordsWithoutAddresses(
      error?.message ?? 'the org answered nothing for it',
      usernames,
    );
    one.refused.push({
      change,
      code,
      // A call whose answer never came back was refused by nobody, and may be done.
      // The words of a call refused whole begin with its code already.
      why:
        (answer?.broke === true ? '' : 'the org refused it: ') +
        (words.startsWith(`${code}: `) ? words : `${code} ${words}`),
    });
  };

  /**
   * Delete by id what `of` gives. A row refused with `goneIf` is read again:
   * said gone already when the org no longer holds it, refused when it does.
   */
  const deleteAll = async (
    object: UsersAccessObject,
    of: (one: Removing) => UsersHeldAccess[],
    goneIf?: string,
  ) => {
    const rows = removing.flatMap((one) => of(one).map((access) => ({ one, access })));
    if (rows.length === 0) return;
    const answers = await org.destroy(
      object,
      rows.map(({ access }) => access.id),
    );
    const unsure: Array<{
      one: Removing;
      access: UsersHeldAccess;
      answer: UsersSaveResult;
      error: UsersOrgError;
    }> = [];
    rows.forEach(({ one, access }, at) => {
      const answer = answers[at];
      const gone = answer?.errors.find((error) => error.code === goneIf);
      if (answer?.success === true) one.undone.push(removedOf(access));
      else if (answer && gone) unsure.push({ one, access, answer, error: gone });
      else if (!answer?.errors.some((error) => error.code === 'ENTITY_IS_DELETED')) {
        refusedOf(one, removedOf(access), answer);
      }
    });
    if (unsure.length === 0) return;
    const still = await presentOf(
      org,
      object,
      unsure.map(({ access }) => access.id),
    ).catch(() => undefined);
    for (const { one, access, answer, error } of unsure) {
      if (still !== undefined && !still.has(idKey(access.id))) {
        one.alreadyGone.push(removedOf(access));
      } else refusedOf(one, removedOf(access), answer, error);
    }
  };
  /**
   * The licenses the org took back with the sets that needed them, read
   * again once the sets are gone: said gone already, and never sent. Read
   * nothing, each is sent as it would have been.
   */
  const licensesGoneWithTheSets = async () => {
    const list = removing.flatMap((one) => one.undo.unassignLicense.map((access) => access.id));
    if (list.length === 0) return;
    const still = await presentOf(org, 'PermissionSetLicenseAssign', list).catch(() => undefined);
    if (still === undefined) return;
    for (const one of removing) {
      for (const access of one.undo.unassignLicense) {
        if (!still.has(idKey(access.id))) one.alreadyGone.push(removedOf(access));
      }
      one.undo.unassignLicense = one.undo.unassignLicense.filter((access) =>
        still.has(idKey(access.id)),
      );
    }
  };
  const updateAll = async (
    object: 'User' | 'UserLogin',
    of: (
      one: Removing,
    ) => { row: Record<string, unknown> & { Id: string }; change: UsersChange } | undefined,
  ) => {
    const rows = removing.flatMap((one) => {
      const write = of(one);
      return write ? [{ one, ...write }] : [];
    });
    if (rows.length === 0) return;
    const answers = await org.update(
      object,
      rows.map(({ row }) => row),
    );
    rows.forEach(({ one, change }, at) => {
      const answer = answers[at];
      if (answer?.success === true) one.undone.push(change);
      else refusedOf(one, change, answer);
    });
  };

  /**
   * Give the profiles back, none over another someone gave the user since it
   * was read. The other writes need no such care: a box has one other value,
   * the one it is put back to.
   */
  const profilesBack = async () => {
    const clock = new OrgClock(org);
    const { options, profileNames, usersRead } = found;
    /** What a user says of itself, `at` its last change, `current` its profile. */
    const standing = (one: Removing, at: number, current: string): RecordRead<ProfileLeft> => {
      const profile = profileUndoOf(one.user, current, profileNames, options);
      if (!profile) return { at, theirs: 'back' };
      return profile.why === undefined
        ? { at }
        : { at, theirs: { change: profile.change, why: profile.why } };
    };
    const rows = removing.flatMap((one) =>
      one.undo.profileId ? [{ one, ...one.undo.profileId }] : [],
    );
    for (const part of inChunks(rows, USERS_COLLECTION_ROWS)) {
      type Row = (typeof part)[number];
      const keyOf = ({ one }: Row): string => idKey(one.user.applied.userId);
      // Written by this removal since it was read, a user is dated by that.
      const redated = part.some(({ one }) => one.undo.isActive !== undefined);
      const outcomes = await updateUnlessChanged<Row, UsersSaveResult, ProfileLeft>({
        rows: part,
        clock,
        givesBack: true,
        ...(options.includeChanged
          ? { read: { began: usersRead.began, of: new Map() } }
          : redated
            ? {}
            : {
                read: {
                  began: usersRead.began,
                  of: new Map(
                    part.map((row) => [row, { at: usersRead.dates.get(keyOf(row)) ?? Number.NaN }]),
                  ),
                },
              }),
        readAgain: (again) =>
          readFrom(async () => {
            const now = await org.query(
              'SELECT Id, ProfileId, LastModifiedDate FROM User WHERE Id IN ' +
                soqlList(again.map(({ one }) => one.user.applied.userId)),
            );
            const unnamed = now
              .map((user) => String(user['ProfileId']))
              .filter((id) => !profileNames.has(idKey(id)));
            for (const [id, name] of await profileNamesOf(org, unnamed)) {
              profileNames.set(id, name);
            }
            const byKey = new Map(again.map((row) => [keyOf(row), row]));
            return new Map(
              now.flatMap((user) => {
                const row = byKey.get(idKey(String(user['Id'])));
                if (!row) return [];
                const at = Date.parse(String(user['LastModifiedDate']));
                return [[row, standing(row.one, at, String(user['ProfileId']))]];
              }),
            );
          }),
        send: async (sent, condition) => {
          const answers = await org.update(
            'User',
            sent.map(({ one, to }) => ({ Id: one.user.applied.userId, ProfileId: to })),
            condition,
          );
          // The port says a call refused whole as the refusal of each row.
          const [first] = answers[0]?.errors ?? [];
          if (condition && first?.code === CONDITION_NOT_TAKEN) {
            throw Object.assign(new Error(first.message), { errorCode: first.code });
          }
          return answers;
        },
      });
      for (const [{ one, change }, outcome] of outcomes) {
        if ('answer' in outcome) {
          if (outcome.answer?.success === true) one.undone.push(change);
          else refusedOf(one, change, outcome.answer);
        } else if ('theirs' in outcome) {
          if (outcome.theirs !== 'back') one.undo.kept.push(outcome.theirs);
        } else if ('failed' in outcome) {
          refusedOf(one, change, undefined, {
            code: codeOf(outcome.failed),
            message: extractErrorMessage(outcome.failed),
            fields: [],
          });
        } else {
          const [code, message] =
            'changing' in outcome
              ? [CHANGED_SINCE_REFUSAL.statusCode, CHANGED_EACH_TIME]
              : [
                  'NOT_READ_AGAIN',
                  'it was changed as its profile was given back, and could not be read again: ' +
                    extractErrorMessage(outcome.unread),
                ];
          one.refused.push({ change, code, why: wordsWithoutAddresses(message, usernames) });
        }
      }
    }
  };

  const steps: Array<() => Promise<void>> = [
    () => deleteAll('GroupMember', (one) => one.undo.leave),
    () => deleteAll('PermissionSetAssignment', (one) => one.undo.unassign),
    // A license once the sets that need it are gone: the org keeps one a set
    // still needs, and takes back itself the one the last set needed.
    licensesGoneWithTheSets,
    () =>
      deleteAll(
        'PermissionSetLicenseAssign',
        (one) => one.undo.unassignLicense,
        'INVALID_CROSS_REFERENCE_KEY',
      ),
    () =>
      updateAll('UserLogin', (one) =>
        one.undo.isFrozen
          ? {
              row: { Id: one.undo.isFrozen.loginId, IsFrozen: one.undo.isFrozen.to },
              change: one.undo.isFrozen.change,
            }
          : undefined,
      ),
    async () => {
      // Deactivations first: the license each gives back is free for a user put back active.
      for (const to of [false, true]) {
        await updateAll('User', (one) =>
          one.undo.isActive?.to === to
            ? {
                row: { Id: one.user.applied.userId, IsActive: to },
                change: one.undo.isActive.change,
              }
            : undefined,
        );
      }
    },
    profilesBack,
  ];
  let cancelled = false;
  for (const step of steps) {
    await step();
    if (input.signal?.aborted) {
      cancelled = true;
      break;
    }
  }

  const users = removing.map((one) => {
    const kept = keptOf(one, found);
    return {
      username: one.user.applied.username,
      userId: one.user.applied.userId,
      undone: one.undone,
      ...(one.alreadyGone.length > 0 ? { alreadyGone: one.alreadyGone } : {}),
      ...(kept.length > 0 ? { kept } : {}),
    };
  });
  const keptCount = users.reduce((sum, user) => sum + (user.kept?.length ?? 0), 0);
  let status: UsersRemoveAnswer['status'] = cancelled ? 'cancelled' : endedKeeping(users, found);
  const { record } = read;
  const journaled: UsersRunRecord = {
    ...record,
    removals: [
      ...(record.removals ?? []),
      {
        at: now().toISOString(),
        status,
        undone: users.reduce((sum, user) => sum + user.undone.length, 0),
        kept: keptCount,
        codes: [
          ...new Set(removing.flatMap((one) => one.refused.map((refused) => refused.code))),
        ].slice(0, 50),
      },
    ],
  };
  // Said, never thrown: what was taken back is, and an error alone told
  // someone whose disk was full that nothing had been.
  let notKept: string | undefined;
  await store.write(journaled).catch((err: unknown) => {
    notKept = extractErrorMessage(err).slice(0, 4_000) || 'no word';
    if (status === 'success') status = 'partial';
  });

  return {
    org: input.organization,
    run,
    status,
    users,
    ...(read.said !== undefined
      ? {
          cutShort:
            read.said + (read.untold ? '. Another removal of the run goes by its file alone' : ''),
        }
      : {}),
    ...(notKept !== undefined ? { notKept } : {}),
    apiRequests: requests(),
  };
}
