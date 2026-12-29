/**
 * A run of `sandforge users`: it reads the org, plans, and refuses before
 * its first write what the plan refuses — nothing written, no run kept.
 * Otherwise it keeps the run first (`usersRunStore.ts`), with what each user
 * was, then writes step by step, every user of a step in one collection:
 *
 * 1. profiles;
 * 2. deactivations, then activations, so that a license given back is free
 *    for the activation after it;
 * 3. freezes and unfreezes (`UserLogin.IsFrozen`);
 * 4. the permission set licenses the sets need, then permission sets and
 *    their groups, added — a set whose license the org refused is not sent,
 *    and is named with that refusal —, then those the environment holds
 *    and the file no longer names, taken back by id, the sets before their
 *    licenses: a license the org took back itself with the last set that
 *    needed it is read gone and never sent, and a delete answered with a
 *    code that may mean gone is read again before it is said gone;
 * 5. groups and queues, the same, the memberships read again right before
 *    any is added: the org answers a membership added twice with the id of
 *    the one there, as if created, and only what was not there is the run's;
 * 6. addresses, last: a run stopped before has mailed nobody;
 * 7. a read of what it wrote, the permission set licenses it assigned
 *    included.
 *
 * Before each call the run file names what it is about to give or set, and
 * after each step what the run holds, so that a removal takes back what a
 * run cut short created: written after the step alone, a run killed as it
 * gave ten permission sets said nothing of them. What the org refuses at a write
 * — a license taken since the plan, a deactivation it will not do — is no
 * blocking: the user is named with the org's code and words, the others go
 * on, and the run ends partial. A write whose answer never came back is named
 * the same, `unanswered`: the org may hold it. An assignment the org calls a duplicate was
 * there before the write: found, never refused, never created. A read the org
 * drops between two steps, its session ended among them, or a disk that takes
 * no more of the run's file, stops the run there: it answers what it wrote or
 * may have written, what it never came to and why it stopped (`stopped`),
 * partial, or a failure when it had written nothing, and its file ends with
 * what it holds.
 *
 * An address asked back awaits its owner: Salesforce mails a link to it and
 * keeps the old one until the link is clicked. The run says `awaiting`,
 * never `restored`, unless its read after holds the address restored.
 */

import type {
  UsersAddress,
  UsersAppliedUser,
  UsersApplyAnswer,
  UsersChange,
  UsersConfigUser,
  UsersPlanAnswer,
  UsersStopped,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { isAuthError } from '../../core/common/isAuthError.js';
import {
  inChunks,
  soqlList,
  wordsWithoutAddresses,
  type UsersAccessObject,
  type UsersOrg,
  type UsersSaveResult,
} from './usersOrg.js';
import {
  planUsers,
  usersPlanAnswerOf,
  type PlannedUser,
  type UsersFound,
  type UsersOrgSummary,
  type UsersPlan,
  type UsersPlanOptions,
  type UsersStanding,
} from './usersPlan.js';
import { presentOf } from './usersPresence.js';
import { addressRestoredOf, idKey, readUsersState, type UsersOrgState } from './usersResolve.js';
import { readOpenCalls } from './usersOpenCalls.js';
import type {
  UsersHeldAccess,
  UsersOpenCall,
  UsersRunRecord,
  UsersRunStore,
} from './usersRunStore.js';

/** What a plan of `sandforge users` is given. */
export interface UsersPlanInput extends UsersPlanOptions {
  org: UsersOrg;
  /** The org, as the answers name it: never a production org. */
  organization: UsersOrgSummary;
  /** The file's users, each with the defaults it does not override. */
  users: readonly UsersConfigUser[];
  now?: () => Date;
}

/** What a run of `sandforge users` is given. */
export interface UsersApplyInput extends UsersPlanInput {
  store: UsersRunStore;
  /** Once aborted, the run ends after the step under way: cancelled, its file saying what it holds. */
  signal?: AbortSignal;
}

/** How a run ended: refused before its first write, or run. */
export type UsersApplyOutcome =
  | { kind: 'refused'; plan: UsersPlanAnswer }
  | { kind: 'applied'; answer: UsersApplyAnswer; record: UsersRunRecord };

/** The plan of a run, read from the org: what `sandforge users plan` answers, and an apply's first part. */
export async function planUsersIn(input: UsersPlanInput): Promise<{
  state: UsersOrgState;
  plan: UsersPlan;
  answer: UsersPlanAnswer;
  /** The calls of the run it replaces whose end nobody can tell yet: the run holds them. */
  openCalls: UsersOpenCall[];
}> {
  const now = input.now ?? (() => new Date());
  // What a run cut short gave in a call it never read the answer of is held as
  // the rest of it: taken for what the user had before, nothing took it back.
  const read = input.previous && (await readOpenCalls(input.org, input.previous, now()));
  const previous = read?.record;
  const state = await readUsersState(input.org, input.users, {
    now: now(),
    ...(previous ? { previous } : {}),
  });
  const plan = planUsers(state, input.users, {
    ...(previous ? { previous } : {}),
    ...(input.acceptUserEmails !== undefined ? { acceptUserEmails: input.acceptUserEmails } : {}),
    ...(input.deliverability !== undefined ? { deliverability: input.deliverability } : {}),
    ...(input.acceptEmails !== undefined ? { acceptEmails: input.acceptEmails } : {}),
  });
  return {
    state,
    plan,
    answer: usersPlanAnswerOf(plan, input.organization, state.requests),
    openCalls: (previous?.openCalls ?? []).map((call) => ({ run: previous?.run, ...call })),
  };
}

// ─── One user, as the run goes ───────────────────────────────────────────────

interface Working {
  planned: PlannedUser;
  userId: string;
  before: UsersStanding;
  /** What the user is, each write the org took written in. */
  standing: UsersStanding;
  done: UsersChange[];
  refused: NonNullable<UsersAppliedUser['refused']>;
  /** What the run came to take back that the org no longer held: neither done nor refused. */
  alreadyGone: UsersChange[];
  /** The accesses the environment holds of the user: carried, created, or not taken back yet. */
  accesses: UsersHeldAccess[];
  found: UsersFound;
  address?: UsersAddress;
}

/** The change of a plan a write carries out. */
function changeOf(planned: PlannedUser, test: (change: UsersChange) => boolean): UsersChange {
  const change = planned.changes.find(test);
  if (!change) throw new Error(`No change of ${planned.username} for this write`);
  return change;
}

/** Tells the change of a plan that adds a user to the group or queue `name`. */
function joined(name: string): (change: UsersChange) => boolean {
  return (change) => change.what === 'group' && change.name === name && change.to === 'added';
}

/** The first error of a row the org refused, or never answered: `unanswered` then, as it may hold it. */
function errorOf(answer: UsersSaveResult | undefined, usernames: readonly string[]) {
  const error = answer?.errors[0];
  return {
    code: error?.code ?? 'NO_ANSWER',
    message: wordsWithoutAddresses(error?.message ?? 'the org answered nothing for it', usernames),
    ...(answer?.broke === true ? { unanswered: true as const } : {}),
  };
}

/** The code of a permission set not sent: the call that gave its license got no answer. */
const NOT_SENT = 'NOT_SENT';

/** The code of a delete whose record is gone already. */
const GONE = 'ENTITY_IS_DELETED';

/**
 * Codes of a delete whose record may be gone, or may be there still: the org
 * answers the delete of a permission set license it took back itself
 * `INVALID_CROSS_REFERENCE_KEY`, and a delete it refuses for another reason
 * the same. Read again before the record is said gone.
 */
const GONE_OR_THERE = new Set(['INVALID_CROSS_REFERENCE_KEY', 'NOT_FOUND']);

/** What the environment left of a thing it writes: what it wants, where it holds it, else what it found. */
function afterOf(one: Working): UsersStanding {
  const { target } = one.planned;
  return {
    isActive: target.isActive !== undefined ? one.standing.isActive : one.before.isActive,
    isFrozen: target.isFrozen !== undefined ? one.standing.isFrozen : one.before.isFrozen,
    profileId: target.profileId !== undefined ? one.standing.profileId : one.before.profileId,
  };
}

/** Whether the environment still holds anything of a user. */
function holds(one: Working): boolean {
  const after = afterOf(one);
  return (
    one.accesses.length > 0 ||
    after.isActive !== one.before.isActive ||
    after.isFrozen !== one.before.isFrozen ||
    idKey(after.profileId) !== idKey(one.before.profileId)
  );
}

/** Ids by the record they are of: the permission set licenses said only when there are some. */
function idsOf(ids: UsersFound): NonNullable<UsersAppliedUser['found']> {
  return {
    permissionSetAssignments: ids.permissionSetAssignments,
    groupMembers: ids.groupMembers,
    ...(ids.permissionSetLicenseAssignments.length > 0
      ? { permissionSetLicenseAssignments: ids.permissionSetLicenseAssignments }
      : {}),
  };
}

function appliedOf(one: Working): UsersAppliedUser {
  const found =
    one.found.permissionSetAssignments.length > 0 ||
    one.found.groupMembers.length > 0 ||
    one.found.permissionSetLicenseAssignments.length > 0
      ? { found: idsOf(one.found) }
      : {};
  const created = (what: (access: UsersHeldAccess) => boolean): string[] =>
    one.accesses.filter(what).map((access) => access.id);
  return {
    username: one.planned.username,
    userId: one.userId,
    before: one.before,
    done: one.done,
    created: idsOf({
      permissionSetAssignments: created(
        (a) => a.what === 'permissionSet' || a.what === 'permissionSetGroup',
      ),
      groupMembers: created((a) => a.what === 'group'),
      permissionSetLicenseAssignments: created((a) => a.what === 'permissionSetLicense'),
    }),
    ...found,
    ...(one.alreadyGone.length > 0 ? { alreadyGone: one.alreadyGone } : {}),
    ...(one.address !== undefined ? { address: one.address } : {}),
    ...(one.refused.length > 0 ? { refused: one.refused } : {}),
    ...(!one.planned.inFile ? { putBack: true as const } : {}),
  };
}

// ─── What stops a run ────────────────────────────────────────────────────────

/** The run's file could not be written: this machine stopped the run, not the org. */
class RunFileUnwrittenError extends Error {
  constructor(readonly unwritten: unknown) {
    super(extractErrorMessage(unwritten));
    this.name = 'RunFileUnwrittenError';
  }
}

/** Why a run stopped before its end, and the changes it never came to, per kind in the order it writes them. */
function stoppedOf(err: unknown, left: readonly UsersChange[]): UsersStopped {
  const counts = new Map<UsersChange['what'], number>();
  for (const change of left) counts.set(change.what, (counts.get(change.what) ?? 0) + 1);
  return {
    cause: err instanceof RunFileUnwrittenError ? 'runFile' : isAuthError(err) ? 'session' : 'org',
    reason: extractErrorMessage(err).slice(0, 4_000) || 'no word',
    left: [...counts].map(([what, count]) => ({ what, count })),
  };
}

// ─── The run ─────────────────────────────────────────────────────────────────

/** See the module's comment. */
export async function applyUsers(input: UsersApplyInput): Promise<UsersApplyOutcome> {
  const { org, store, signal } = input;
  const now = input.now ?? (() => new Date());
  const startedRequests = org.requests();
  const { state, plan, answer: planned, openCalls: openBefore } = await planUsersIn(input);
  if (plan.refusals.length > 0) return { kind: 'refused', plan: planned };
  if (idKey(state.connected.organizationId) !== idKey(input.organization.organizationId)) {
    throw new Error(
      `The connection is to ${state.connected.organizationId}, not to ` +
        `${input.organization.organizationId}: nothing was written`,
    );
  }

  const working: Working[] = plan.users.flatMap((one) =>
    one.userId !== undefined && one.current !== undefined && one.before !== undefined
      ? [
          {
            planned: one,
            userId: one.userId,
            before: one.before,
            standing: { ...one.current },
            done: [],
            refused: [],
            alreadyGone: [],
            accesses: [
              ...one.carried,
              ...one.writes.unassign,
              ...one.writes.unassignLicense,
              ...one.writes.leave,
            ],
            found: {
              permissionSetAssignments: [...one.found.permissionSetAssignments],
              groupMembers: [...one.found.groupMembers],
              permissionSetLicenseAssignments: [...one.found.permissionSetLicenseAssignments],
            },
            ...(one.address !== undefined ? { address: one.address } : {}),
          },
        ]
      : [],
  );
  const usernames = working.map((one) => one.planned.username);
  let emailsSent = 0;
  const startedAt = now().toISOString();
  /**
   * The calls the org has not answered, the one under way last: those of the
   * run this one replaces whose end nobody can tell yet are this one's too.
   */
  const openCalls: UsersOpenCall[] = [...openBefore];

  /** The users those name: a removal reads what a call gave one into what the file holds of them. */
  const named = (): Set<string> =>
    new Set(
      openCalls
        .flatMap((call) => [...call.gives, ...call.sets].map((row) => row.userId))
        .map(idKey),
    );

  const bodyOf = (
    status: UsersRunRecord['status'],
    ended: boolean,
    cut: ReadonlySet<string> = named(),
  ) => ({
    ...(input.previous ? { replaces: input.previous.run } : {}),
    status,
    startedAt,
    ...(ended ? { endedAt: now().toISOString() } : {}),
    emailsToPeople: emailsSent,
    users: working
      .filter((one) => one.planned.inFile || holds(one) || cut.has(idKey(one.userId)))
      .map((one) => ({
        applied: appliedOf(one),
        after: afterOf(one),
        accesses: one.accesses,
        inFile: one.planned.inFile,
      })),
    // Once ended, only when some never were answered: see `UsersRunRecord.openCalls`.
    ...(!ended || openCalls.length > 0 ? { openCalls } : {}),
  });
  const recordOf = (
    run: number,
    status: UsersRunRecord['status'],
    ended: boolean,
  ): UsersRunRecord => ({
    version: 1,
    organizationId: state.connected.organizationId,
    run,
    ...bodyOf(status, ended),
  });

  const begun = await store.begin(state.connected.organizationId, bodyOf('running', false));
  const run = begun.run;
  const duplicates = new Set<Working>();
  /** The changes the run came to and had nothing to do for: made by someone else since the plan. */
  const met = new Set<UsersChange>();
  /** Write the run's file, a disk that refuses it told apart from an org that stopped answering. */
  const keep = (record: UsersRunRecord): Promise<void> =>
    store.write(record).catch((err: unknown) => {
      throw new RunFileUnwrittenError(err);
    });
  /** Per user, the permission set licenses the org refused or never answered, by their first 15 characters: the sets needing them are not sent. */
  const seatsRefused = new Map<Working, Map<string, { code: string; why: string }>>();

  /**
   * Send a call once the run's file names what it is about to do, row by row
   * as `rows` gives it, and close it there once the org answered: a line the
   * disk refuses sends nothing, and a row whose call broke once it was out
   * stays named.
   */
  const calling = async <K extends 'gives' | 'sets' | 'asks'>(
    kind: K,
    rows: UsersOpenCall[K],
    send: () => Promise<UsersSaveResult[]>,
  ): Promise<UsersSaveResult[]> => {
    const open: UsersOpenCall = {
      at: now().toISOString(),
      gives: [],
      sets: [],
      asks: [],
      [kind]: rows,
    };
    openCalls.push(open);
    try {
      await keep(recordOf(run, 'running', false));
    } catch (err: unknown) {
      // Never sent: not a call the org may have done.
      openCalls.pop();
      throw err;
    }
    const answers = await send();
    openCalls.splice(openCalls.indexOf(open), 1);
    const unanswered = rows.filter((_, at) => answers[at]?.broke === true);
    if (unanswered.length > 0) openCalls.push({ ...open, [kind]: unanswered });
    return answers;
  };

  /** Update one field of each user of `rows`, as one collection: what the org took, written in. */
  const updateUsers = async (
    rows: Working[],
    write: (one: Working) => Record<string, unknown> & { Id: string },
    test: (change: UsersChange) => boolean,
    object: 'User' | 'UserLogin',
    took: (one: Working) => void,
    sets: (one: Working) => Omit<UsersOpenCall['sets'][number], 'userId'> | 'address',
  ): Promise<void> => {
    if (rows.length === 0) return;
    const send = (): Promise<UsersSaveResult[]> => org.update(object, rows.map(write));
    const [first] = rows.map(sets);
    const answers =
      first === 'address'
        ? await calling(
            'asks',
            rows.map((one) => one.userId),
            send,
          )
        : await calling(
            'sets',
            rows.map((one) => ({ userId: one.userId, ...(sets(one) as object) })),
            send,
          );
    rows.forEach((one, at) => {
      const change = changeOf(one.planned, test);
      if (answers[at]?.success === true) {
        took(one);
        one.done.push(change);
      } else {
        one.refused.push({ change, ...errorOf(answers[at], usernames) });
      }
    });
  };

  const steps: Array<() => Promise<void>> = [
    // 1. Profiles.
    () =>
      updateUsers(
        working.filter((one) => one.planned.writes.profileId !== undefined),
        (one) => ({ Id: one.userId, ProfileId: one.planned.writes.profileId }),
        (change) => change.what === 'profile',
        'User',
        (one) => {
          one.standing.profileId = one.planned.writes.profileId ?? one.standing.profileId;
        },
        (one) => ({ profileId: one.planned.writes.profileId }),
      ),
    // 2. Deactivations, then activations.
    async () => {
      for (const isActive of [false, true]) {
        await updateUsers(
          working.filter((one) => one.planned.writes.isActive === isActive),
          (one) => ({ Id: one.userId, IsActive: isActive }),
          (change) => change.what === 'active',
          'User',
          (one) => {
            one.standing.isActive = isActive;
          },
          () => ({ isActive }),
        );
      }
    },
    // 3. Freezes and unfreezes.
    () =>
      updateUsers(
        working.filter((one) => one.planned.writes.isFrozen !== undefined),
        (one) => ({ Id: one.planned.writes.loginId ?? '', IsFrozen: one.planned.writes.isFrozen }),
        (change) => change.what === 'frozen',
        'UserLogin',
        (one) => {
          one.standing.isFrozen = one.planned.writes.isFrozen ?? one.standing.isFrozen;
        },
        (one) => ({ isFrozen: one.planned.writes.isFrozen }),
      ),
    // 4. The permission set licenses the sets need, then the sets and their groups.
    async () => {
      const seats = working.flatMap((one) =>
        one.planned.writes.assignLicense.map((seat) => ({ one, seat })),
      );
      if (seats.length > 0) {
        const answers = await calling(
          'gives',
          seats.map(({ one, seat }) => ({
            userId: one.userId,
            what: 'permissionSetLicense' as const,
            name: seat.name,
            of: seat.licenseId,
          })),
          () =>
            org.create(
              'PermissionSetLicenseAssign',
              seats.map(({ one, seat }) => ({
                AssigneeId: one.userId,
                PermissionSetLicenseId: seat.licenseId,
              })),
            ),
        );
        seats.forEach(({ one, seat }, at) => {
          const answer = answers[at];
          const change = changeOf(
            one.planned,
            (c) => c.what === 'permissionSetLicense' && c.name === seat.name && c.to === 'added',
          );
          if (answer?.success === true && answer.id !== undefined) {
            one.accesses.push({ id: answer.id, what: 'permissionSetLicense', name: seat.name });
            one.done.push(change);
          } else if (answer?.errors[0]?.code === 'DUPLICATE_VALUE') {
            // Assigned since the plan's read, by someone else: theirs, found by the read after the run.
            met.add(change);
          } else {
            const refused = { change, ...errorOf(answer, usernames) };
            one.refused.push(refused);
            const of = seatsRefused.get(one) ?? new Map<string, { code: string; why: string }>();
            of.set(
              idKey(seat.licenseId),
              refused.unanswered
                ? { code: NOT_SENT, why: `${seat.name}, whose call got no answer` }
                : { code: refused.code, why: `${seat.name}, which the org refused` },
            );
            seatsRefused.set(one, of);
          }
        });
      }
      const rows = working.flatMap((one) =>
        one.planned.writes.assign.flatMap((assign) => {
          const seat =
            assign.licenseId !== undefined
              ? seatsRefused.get(one)?.get(idKey(assign.licenseId))
              : undefined;
          if (seat === undefined) return [{ one, assign }];
          // The org refuses a set to a user without its license, and nobody knows
          // whether one never answered for has it: not sent, named with why.
          one.refused.push({
            change: changeOf(
              one.planned,
              (c) => c.what === assign.what && c.name === assign.name && c.to === 'added',
            ),
            code: seat.code,
            message: `not sent: it needs the permission set license ${seat.why}`,
          });
          return [];
        }),
      );
      if (rows.length > 0) {
        const answers = await calling(
          'gives',
          rows.map(({ one, assign }) => ({
            userId: one.userId,
            what: assign.what,
            name: assign.name,
            of: assign.setId,
          })),
          () =>
            org.create(
              'PermissionSetAssignment',
              rows.map(({ one, assign }) =>
                assign.what === 'permissionSet'
                  ? { AssigneeId: one.userId, PermissionSetId: assign.setId }
                  : { AssigneeId: one.userId, PermissionSetGroupId: assign.setId },
              ),
            ),
        );
        rows.forEach(({ one, assign }, at) => {
          const answer = answers[at];
          const change = changeOf(
            one.planned,
            (c) => c.what === assign.what && c.name === assign.name && c.to === 'added',
          );
          if (answer?.success === true && answer.id !== undefined) {
            one.accesses.push({ id: answer.id, what: assign.what, name: assign.name });
            one.done.push(change);
          } else if (answer?.errors[0]?.code === 'DUPLICATE_VALUE') {
            duplicates.add(one);
            met.add(change);
          } else {
            one.refused.push({ change, ...errorOf(answer, usernames) });
          }
        });
      }
      await takeBack('PermissionSetAssignment', (one) => one.planned.writes.unassign);
      // A license is taken back once the sets that need it are: the org keeps
      // one a set still needs, and takes back itself the one the last set
      // needed, which is read again and never sent.
      const gone = await licensesGoneWithTheSets();
      await takeBack('PermissionSetLicenseAssign', (one) =>
        one.planned.writes.unassignLicense.filter((access) => !gone.has(idKey(access.id))),
      );
    },
    // 5. Groups and queues.
    async () => {
      const joining = working.filter((one) => one.planned.writes.join.length > 0);
      if (joining.length > 0) {
        const there = new Map<string, string>();
        for (const part of inChunks(
          joining.map((one) => one.userId),
          200,
        )) {
          const rows = await org.query(
            `SELECT Id, GroupId, UserOrGroupId FROM GroupMember WHERE UserOrGroupId IN ${soqlList(part)}`,
          );
          for (const row of rows) {
            there.set(
              `${idKey(String(row['UserOrGroupId']))}:${idKey(String(row['GroupId']))}`,
              String(row['Id']),
            );
          }
        }
        const rows = joining.flatMap((one) =>
          one.planned.writes.join.flatMap((join) => {
            const present = there.get(`${idKey(one.userId)}:${idKey(join.groupId)}`);
            if (present !== undefined) {
              // Added since the plan's read, by someone else: theirs.
              one.found.groupMembers.push(present);
              met.add(changeOf(one.planned, joined(join.name)));
              return [];
            }
            return [{ one, join }];
          }),
        );
        if (rows.length > 0) {
          const known = new Set([...there.values()].map(idKey));
          const answers = await calling(
            'gives',
            rows.map(({ one, join }) => ({
              userId: one.userId,
              what: 'group' as const,
              name: join.name,
              type: join.type,
              of: join.groupId,
            })),
            () =>
              org.create(
                'GroupMember',
                rows.map(({ one, join }) => ({ GroupId: join.groupId, UserOrGroupId: one.userId })),
              ),
          );
          rows.forEach(({ one, join }, at) => {
            const answer = answers[at];
            const change = changeOf(one.planned, joined(join.name));
            if (answer?.success === true && answer.id !== undefined) {
              if (known.has(idKey(answer.id))) {
                one.found.groupMembers.push(answer.id);
                met.add(change);
                return;
              }
              one.accesses.push({ id: answer.id, what: 'group', name: join.name, type: join.type });
              one.done.push(change);
            } else {
              one.refused.push({ change, ...errorOf(answer, usernames) });
            }
          });
        }
      }
      await takeBack('GroupMember', (one) => one.planned.writes.leave);
    },
    // 6. Addresses, last.
    () =>
      updateUsers(
        working.filter((one) => one.planned.writes.email !== undefined),
        (one) => ({ Id: one.userId, Email: one.planned.writes.email }),
        (change) => change.what === 'email',
        'User',
        (one) => {
          emailsSent += 1;
          one.address = 'awaiting';
        },
        () => 'address',
      ),
  ];

  /** The change of a plan that takes `access` back. */
  const removedOf = (one: Working, access: UsersHeldAccess): UsersChange =>
    changeOf(
      one.planned,
      (c) => c.what === access.what && 'name' in c && c.name === access.name && c.to === 'removed',
    );

  /** An access the org no longer holds: held by nothing, and said gone already. */
  const goneAlready = (one: Working, access: UsersHeldAccess): void => {
    one.accesses = one.accesses.filter((held) => held.id !== access.id);
    one.alreadyGone.push(removedOf(one, access));
  };

  /**
   * Delete by id the accesses the environment holds and the file no longer
   * names. A delete answered with a code that may mean gone is read again:
   * gone already when the org no longer holds it; refused, and held still,
   * when it does or the read fails.
   */
  async function takeBack(
    object: UsersAccessObject,
    of: (one: Working) => readonly UsersHeldAccess[],
  ): Promise<void> {
    const rows = working.flatMap((one) => of(one).map((access) => ({ one, access })));
    if (rows.length === 0) return;
    const answers = await org.destroy(
      object,
      rows.map(({ access }) => access.id),
    );
    const unsure: Array<{ one: Working; access: UsersHeldAccess; answer: UsersSaveResult }> = [];
    rows.forEach(({ one, access }, at) => {
      const answer = answers[at];
      if (answer?.success === true) {
        one.accesses = one.accesses.filter((held) => held.id !== access.id);
        one.done.push(removedOf(one, access));
      } else if (answer?.errors.some((error) => error.code === GONE) === true) {
        goneAlready(one, access);
      } else if (answer?.errors.some((error) => GONE_OR_THERE.has(error.code)) === true) {
        unsure.push({ one, access, answer });
      } else {
        one.refused.push({ change: removedOf(one, access), ...errorOf(answer, usernames) });
      }
    });
    if (unsure.length === 0) return;
    const still = await presentOf(
      org,
      object,
      unsure.map(({ access }) => access.id),
    ).catch(() => undefined);
    for (const { one, access, answer } of unsure) {
      if (still !== undefined && !still.has(idKey(access.id))) goneAlready(one, access);
      else one.refused.push({ change: removedOf(one, access), ...errorOf(answer, usernames) });
    }
  }

  /**
   * The permission set licenses the org took back with the sets that needed
   * them, read again once the sets are gone: each said gone already, and
   * never sent. Their ids, by their first 15 characters; none when the read
   * fails, each then sent as it would have been.
   */
  async function licensesGoneWithTheSets(): Promise<Set<string>> {
    const rows = working.flatMap((one) =>
      one.planned.writes.unassignLicense.map((access) => ({ one, access })),
    );
    const gone = new Set<string>();
    if (rows.length === 0) return gone;
    const still = await presentOf(
      org,
      'PermissionSetLicenseAssign',
      rows.map(({ access }) => access.id),
    ).catch(() => undefined);
    if (still === undefined) return gone;
    for (const { one, access } of rows) {
      if (still.has(idKey(access.id))) continue;
      gone.add(idKey(access.id));
      goneAlready(one, access);
    }
    return gone;
  }

  const leftToDo = (): UsersChange[] =>
    working.flatMap((one) =>
      one.planned.changes.filter(
        (change) =>
          !one.done.includes(change) &&
          !one.alreadyGone.includes(change) &&
          !one.refused.some((refused) => refused.change === change) &&
          !met.has(change),
      ),
    );

  let status: UsersRunRecord['status'] = 'success';
  let stopped: UsersStopped | undefined;
  try {
    for (const step of steps) {
      if (signal?.aborted) {
        status = 'cancelled';
        break;
      }
      await step();
      await keep(recordOf(run, 'running', false));
    }
  } catch (err: unknown) {
    // Answered, never thrown: the error alone said the run did not go through,
    // of one that had given accesses, and named no run to take them back by.
    stopped = stoppedOf(err, leftToDo());
    // A failure wrote nothing: never one whose call may have been done.
    const wrote = working.some(
      (one) => one.done.length > 0 || one.refused.some((refused) => refused.unanswered),
    );
    status = wrote ? 'partial' : 'failure';
  }

  // A read that fails once the writes are done leaves them done: said, the
  // run partial, never a failure that wrote nothing.
  let notReadBack: string | undefined;
  if (status !== 'cancelled' && stopped === undefined) {
    await readBack(org, working, duplicates).catch((err: unknown) => {
      notReadBack = (err instanceof Error ? err.message : String(err)).slice(0, 4_000) || 'no word';
    });
  }
  if (status === 'success' && working.some((one) => one.refused.length > 0)) status = 'partial';
  if (status === 'success' && notReadBack !== undefined) status = 'partial';
  // Ended, and its file says so with what it holds: left running, it could be
  // neither taken back nor replaced while this process lived.
  const record = recordOf(run, status, true);
  await keep(record).catch((err: unknown) => {
    stopped ??= stoppedOf(err, status === 'cancelled' ? leftToDo() : []);
    if (status === 'success') status = 'partial';
  });

  const answer: UsersApplyAnswer = {
    org: input.organization,
    run,
    status,
    users: working.map(appliedOf),
    emailsToPeople: emailsSent,
    apiRequests: org.requests() - startedRequests,
    ...(notReadBack !== undefined ? { notReadBack } : {}),
    ...(stopped !== undefined ? { stopped } : {}),
  };
  return { kind: 'applied', answer, record };
}

/**
 * Read what the run wrote: each user's profile, activation and address, its
 * login where it was frozen or unfrozen, and the permission set licenses it
 * was to be given. A write the org answered success for and does not hold
 * is said refused; an address asked back is restored only once read without
 * `.invalid`. The assignments and the licenses the org called duplicates are
 * read for their ids: found there.
 */
async function readBack(
  org: UsersOrg,
  working: readonly Working[],
  duplicates: ReadonlySet<Working>,
): Promise<void> {
  const written = working.filter(
    (one) =>
      one.planned.writes.profileId !== undefined ||
      one.planned.writes.isActive !== undefined ||
      one.planned.writes.isFrozen !== undefined ||
      one.planned.writes.email !== undefined,
  );
  const byId = new Map(working.map((one) => [idKey(one.userId), one]));
  /** A change the org said it took and does not hold: refused after all. */
  const notHeld = (one: Working, what: UsersChange['what']): void => {
    const at = one.done.findIndex((change) => change.what === what);
    if (at < 0) return;
    const [change] = one.done.splice(at, 1);
    one.refused.push({
      change,
      code: 'NOT_HELD',
      message: 'the org answered success, and its read after the run holds the user otherwise',
    });
  };

  for (const part of inChunks(
    written.map((one) => one.userId),
    200,
  )) {
    const rows = await org.query(
      `SELECT Id, Email, IsActive, ProfileId FROM User WHERE Id IN ${soqlList(part)}`,
    );
    for (const row of rows) {
      const one = byId.get(idKey(String(row['Id'])));
      if (!one) continue;
      const isActive = row['IsActive'] === true;
      const profileId = String(row['ProfileId']);
      if (one.planned.writes.isActive !== undefined && isActive !== one.standing.isActive) {
        notHeld(one, 'active');
      }
      if (
        one.planned.writes.profileId !== undefined &&
        idKey(profileId) !== idKey(one.standing.profileId)
      ) {
        notHeld(one, 'profile');
      }
      one.standing.isActive = isActive;
      one.standing.profileId = profileId;
      if (one.address === 'awaiting' && typeof row['Email'] === 'string') {
        if (addressRestoredOf(row['Email']) === undefined) one.address = 'restored';
      }
    }
  }

  const frozen = written.filter((one) => one.planned.writes.isFrozen !== undefined);
  for (const part of inChunks(
    frozen.map((one) => one.userId),
    200,
  )) {
    const rows = await org.query(
      `SELECT Id, UserId, IsFrozen FROM UserLogin WHERE UserId IN ${soqlList(part)}`,
    );
    for (const row of rows) {
      const one = byId.get(idKey(String(row['UserId'])));
      if (!one) continue;
      const isFrozen = row['IsFrozen'] === true;
      if (isFrozen !== one.standing.isFrozen) notHeld(one, 'frozen');
      one.standing.isFrozen = isFrozen;
    }
  }

  await readSeatsBack(org, working);

  if (duplicates.size === 0) return;
  const rows = await org.query(
    'SELECT Id, AssigneeId, PermissionSetId, PermissionSetGroupId FROM PermissionSetAssignment ' +
      `WHERE AssigneeId IN ${soqlList([...duplicates].map((one) => one.userId))}`,
  );
  for (const one of duplicates) {
    for (const assign of one.planned.writes.assign) {
      const row = rows.find(
        (each) =>
          idKey(String(each['AssigneeId'])) === idKey(one.userId) &&
          idKey(
            String(
              (assign.what === 'permissionSet'
                ? each['PermissionSetId']
                : each['PermissionSetGroupId']) ?? '',
            ),
          ) === idKey(assign.setId),
      );
      const id = row ? String(row['Id']) : undefined;
      if (
        id !== undefined &&
        !one.accesses.some((access) => idKey(access.id) === idKey(id)) &&
        !one.found.permissionSetAssignments.includes(id)
      ) {
        one.found.permissionSetAssignments.push(id);
      }
    }
  }
}

/**
 * Read the permission set licenses each user was to be given: one the org
 * answered success for and does not hold is refused after all, `NOT_HELD`,
 * and held by nothing; one it called a duplicate, assigned by someone else
 * since the plan, is found there by its id.
 */
async function readSeatsBack(org: UsersOrg, working: readonly Working[]): Promise<void> {
  const seated = working.filter((one) => one.planned.writes.assignLicense.length > 0);
  const held = new Map<string, Array<{ id: string; licenseId: string }>>();
  for (const part of inChunks(
    seated.map((one) => one.userId),
    200,
  )) {
    const rows = await org.query(
      'SELECT Id, AssigneeId, PermissionSetLicenseId FROM PermissionSetLicenseAssign ' +
        `WHERE AssigneeId IN ${soqlList(part)}`,
    );
    for (const row of rows) {
      const key = idKey(String(row['AssigneeId']));
      held.set(key, [
        ...(held.get(key) ?? []),
        { id: String(row['Id']), licenseId: String(row['PermissionSetLicenseId']) },
      ]);
    }
  }
  for (const one of seated) {
    const seats = held.get(idKey(one.userId)) ?? [];
    for (const seat of one.planned.writes.assignLicense) {
      const row = seats.find((each) => idKey(each.licenseId) === idKey(seat.licenseId));
      const ours = one.accesses.find(
        (access) => access.what === 'permissionSetLicense' && access.name === seat.name,
      );
      if (ours !== undefined) {
        if (row !== undefined && idKey(row.id) === idKey(ours.id)) continue;
        one.accesses = one.accesses.filter((access) => access !== ours);
        const at = one.done.findIndex(
          (change) => change.what === 'permissionSetLicense' && change.name === seat.name,
        );
        if (at < 0) continue;
        const [change] = one.done.splice(at, 1);
        one.refused.push({
          change,
          code: 'NOT_HELD',
          message: 'the org answered success, and its read after the run holds the user otherwise',
        });
        continue;
      }
      const refused = one.refused.some(
        (each) => each.change.what === 'permissionSetLicense' && each.change.name === seat.name,
      );
      if (
        row !== undefined &&
        !refused &&
        !one.found.permissionSetLicenseAssignments.includes(row.id)
      ) {
        one.found.permissionSetLicenseAssignments.push(row.id);
      }
    }
  }
}
