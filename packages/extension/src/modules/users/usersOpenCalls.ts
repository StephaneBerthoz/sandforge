/**
 * The calls of a run of `sandforge users` the org never answered: the one a
 * process killed had under way, those whose connection dropped once they were
 * out. The run's file names what each was about to give or set
 * (`UsersOpenCall`), written before the call went, and never what it gave: a
 * run killed as it gave ten permission sets left the ten in the org, and its
 * removal said them taken back.
 *
 * What such a call gave is read in the org, and put in the run's record as if
 * the call had been answered. An access the org holds is the run's when the
 * org dates it from the call; one dated otherwise is somebody else's, or
 * nobody can tell: it is named, and never taken back. What the org does not
 * hold yet of a call that went less than ten minutes ago may still come,
 * unless some of the call did, which the org commits at once: it is named,
 * and stays in the run's file for a later removal to read.
 */

import type { UsersChange } from '@sandforge/shared';

import { LONGEST_CALL_MS } from '../../core/common/callStillRunning.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { inChunks, soqlList, type UsersAccessObject, type UsersOrg } from './usersOrg.js';
import { idKey } from './usersResolve.js';
import type {
  UsersHeldAccess,
  UsersHeldUser,
  UsersOpenCall,
  UsersRunRecord,
} from './usersRunStore.js';

/** What an open call was about to give one user. */
type UsersGiven = UsersOpenCall['gives'][number];
/** What an open call was about to set of one user. */
type UsersSet = UsersOpenCall['sets'][number];

/** How far the org's clock may stand from this machine's, either way. */
const CLOCK_APART_MS = 5 * 60_000;

/** The most rows one request carries: a call of more is several, each committed by itself. */
const ROWS_A_REQUEST = 200;

/** What of a user a sentence names, where a call was to change the user and gave it nothing. */
const ITSELF = 'the user itself';

/** The most usernames a sentence names. */
const NAMED = 10;

/** A record once its open calls were read in the org: see {@link readOpenCalls}. */
export interface UsersCallsRead {
  /**
   * The run's record, what its open calls gave in it as if they had been
   * answered; the calls whose end nobody can tell yet stay open in it.
   */
  record: UsersRunRecord;
  /** Per user, by the first 15 characters of its id: what nobody can tell the run did. */
  unsure: Map<string, Array<{ change: UsersChange; why: string }>>;
  /** What is said of the calls, a sentence each: absent when the run had none open. */
  said?: string[];
  /**
   * Set when the file does not say what the run was giving as it stopped, or
   * says it of a user it holds nothing of.
   */
  untold?: true;
}

/** The object of the record an access is. */
export function accessObjectOf(what: UsersHeldAccess['what']): UsersAccessObject {
  if (what === 'group') return 'GroupMember';
  return what === 'permissionSetLicense' ? 'PermissionSetLicenseAssign' : 'PermissionSetAssignment';
}

/** Per object, the user's column and those that say what was given. */
const COLUMNS: Readonly<Record<UsersAccessObject, { user: string; of: readonly string[] }>> = {
  PermissionSetAssignment: {
    user: 'AssigneeId',
    of: ['PermissionSetId', 'PermissionSetGroupId'],
  },
  PermissionSetLicenseAssign: { user: 'AssigneeId', of: ['PermissionSetLicenseId'] },
  GroupMember: { user: 'UserOrGroupId', of: ['GroupId'] },
};

/** The column that says which set, group or license an access of `what` gives. */
function columnOf(what: UsersHeldAccess['what']): string {
  if (what === 'group') return 'GroupId';
  if (what === 'permissionSetLicense') return 'PermissionSetLicenseId';
  return what === 'permissionSet' ? 'PermissionSetId' : 'PermissionSetGroupId';
}

/** An access's change, given or taken back. */
export function accessChange(
  access: Pick<UsersHeldAccess, 'what' | 'name' | 'type'>,
  to: 'added' | 'removed',
): UsersChange {
  return access.what === 'group'
    ? { what: 'group', name: access.name, type: access.type ?? 'Regular', to }
    : { what: access.what, name: access.name, to };
}

/** Usernames in a sentence, the first {@link NAMED}. */
function named(usernames: readonly string[]): string {
  const more = usernames.length - NAMED;
  return usernames.slice(0, NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** A record of an access read in the org: its id, and when the org dates it. */
interface AccessRead {
  id: string;
  at: string;
}

/** The records the org holds of what `gives` names, by user and what it gives; why, when it would not say. */
async function readGiven(
  org: Pick<UsersOrg, 'query'>,
  object: UsersAccessObject,
  gives: readonly UsersGiven[],
): Promise<{ rows: Map<string, AccessRead[]> } | { unread: string }> {
  const { user, of } = COLUMNS[object];
  const rows = new Map<string, AccessRead[]>();
  try {
    for (const part of inChunks([...new Set(gives.map((give) => give.userId))], 200)) {
      for (const row of await org.query(
        `SELECT Id, ${user}, ${of.join(', ')}, SystemModstamp FROM ${object} ` +
          `WHERE ${user} IN ${soqlList(part)}`,
      )) {
        for (const column of of) {
          if (typeof row[column] !== 'string') continue;
          const key = `${column}:${idKey(String(row[user]))}:${idKey(row[column])}`;
          rows.set(key, [
            ...(rows.get(key) ?? []),
            { id: String(row['Id']), at: String(row['SystemModstamp'] ?? '') },
          ]);
        }
      }
    }
  } catch (err: unknown) {
    return { unread: extractErrorMessage(err) };
  }
  return { rows };
}

/** Whether the org dates a record from the call: within the clocks' difference, and the time a call lasts. */
function datedFrom(call: UsersOpenCall, at: string): boolean {
  const since = Date.parse(at) - Date.parse(call.at);
  return since >= -CLOCK_APART_MS && since <= LONGEST_CALL_MS + CLOCK_APART_MS;
}

/** What is read of the open calls, shared by its two halves. */
interface Reading {
  org: Pick<UsersOrg, 'query'>;
  /** The run that sent a call: this one, or one it replaced. */
  runOf: (call: UsersOpenCall) => number;
  calls: readonly UsersOpenCall[];
  /** The run's users, by the first 15 characters of their ids: written in. */
  users: ReadonlyMap<string, UsersHeldUser>;
  /** Name what nobody can tell of a user. */
  doubt: (userId: string, change: UsersChange, why: string) => void;
  /**
   * The end of the time the org may still take over a call; absent once it is
   * past, or once `landed` says some of it is in the org.
   */
  mayLastUntil: (call: UsersOpenCall, landed: ReadonlySet<UsersOpenCall>) => string | undefined;
}

/** Why what the org does not hold yet of a call may still come. */
function stillComing(run: number, until: string): string {
  return (
    `run ${run} was stopped as it wrote it; the org does not hold it, and may still be at it ` +
    `until ${until}: a removal after that reads it again`
  );
}

/** The accesses the open calls gave, read in the org into the run's users; the rows left open. */
async function withWhatWasGiven(
  reading: Reading,
): Promise<{ given: number; left: Map<UsersOpenCall, UsersGiven[]> }> {
  const { org, runOf, calls, users, doubt, mayLastUntil } = reading;
  const left = new Map<UsersOpenCall, UsersGiven[]>();
  const leave = (call: UsersOpenCall, give: UsersGiven): void => {
    left.set(call, [...(left.get(call) ?? []), give]);
  };
  let given = 0;
  for (const object of [
    'PermissionSetLicenseAssign',
    'PermissionSetAssignment',
    'GroupMember',
  ] as const) {
    const ofObject = calls.flatMap((call) =>
      call.gives
        .filter((give) => accessObjectOf(give.what) === object)
        .map((give) => ({ call, give })),
    );
    if (ofObject.length === 0) continue;
    const read = await readGiven(
      org,
      object,
      ofObject.map(({ give }) => give),
    );
    const rowsOf = ({ gives }: Pick<UsersOpenCall, 'gives'>): AccessRead[] =>
      'unread' in read
        ? []
        : gives.flatMap(
            (give) =>
              read.rows.get(`${columnOf(give.what)}:${idKey(give.userId)}:${idKey(give.of)}`) ?? [],
          );
    const landed = new Set(
      calls.filter((call) => rowsOf(call).some((row) => datedFrom(call, row.at))),
    );
    for (const { call, give } of ofObject) {
      const user = users.get(idKey(give.userId));
      if (!user) continue;
      if ('unread' in read) {
        leave(call, give);
        doubt(
          give.userId,
          accessChange(give, 'removed'),
          `run ${runOf(call)} was stopped as it gave it, and the org would not say whether the user has ` +
            `it (${read.unread}): a removal reads it again`,
        );
        continue;
      }
      // What the run found there is not told from what the call gave: it was
      // sent before a run that replaced its own found anything, and gives
      // nothing the user had before it.
      const known = new Set(user.accesses.map((access) => idKey(access.id)));
      const rows = rowsOf({ gives: [give] });
      const until = mayLastUntil(call, landed);
      if (rows.length === 0 && until !== undefined) {
        leave(call, give);
        doubt(give.userId, accessChange(give, 'removed'), stillComing(runOf(call), until));
      }
      for (const row of rows.filter((each) => !known.has(idKey(each.id)))) {
        if (!datedFrom(call, row.at)) {
          doubt(
            give.userId,
            accessChange(give, 'removed'),
            `run ${runOf(call)} was stopped as it gave it, and the org dates it ` +
              `${row.at || 'from no time it says'}, not from that call: take it back in Setup if ` +
              'nobody else gave it',
          );
          continue;
        }
        given += 1;
        user.accesses.push({
          id: row.id,
          what: give.what,
          name: give.name,
          ...(give.type !== undefined ? { type: give.type } : {}),
        });
        user.applied.done.push(accessChange(give, 'added'));
        user.applied.created = withCreated(user.applied.created, object, row.id);
        const { found, ...applied } = user.applied;
        const others = found && withoutId(found, row.id);
        user.applied = { ...applied, ...(others ? { found: others } : {}) };
      }
    }
  }
  return { given, left };
}

/** What the open calls set of the users, as the org holds it, into the run's users; the rows left open. */
async function withWhatWasSet(
  reading: Reading,
): Promise<{ given: number; left: Map<UsersOpenCall, UsersSet[]> }> {
  const { org, runOf, calls, users, doubt, mayLastUntil } = reading;
  const left = new Map<UsersOpenCall, UsersSet[]>();
  const sets = calls.flatMap((call) => call.sets.map((set) => ({ call, set })));
  const rowsOf = async (
    soql: string,
    wanted: (set: UsersSet) => boolean,
    key: string,
  ): Promise<Map<string, Record<string, unknown>>> => {
    const ids = new Set(sets.filter(({ set }) => wanted(set)).map(({ set }) => set.userId));
    const rows = new Map<string, Record<string, unknown>>();
    for (const part of inChunks([...ids], 200)) {
      for (const row of await org.query(`${soql} WHERE ${key} IN ${soqlList(part)}`)) {
        rows.set(idKey(String(row[key])), row);
      }
    }
    return rows;
  };
  const now = await rowsOf(
    'SELECT Id, IsActive, ProfileId FROM User',
    (set) => set.isActive !== undefined || set.profileId !== undefined,
    'Id',
  );
  const logins = await rowsOf(
    'SELECT Id, UserId, IsFrozen FROM UserLogin',
    (set) => set.isFrozen !== undefined,
    'UserId',
  );
  const holds = (set: UsersSet): boolean => {
    const row = now.get(idKey(set.userId));
    return (
      (set.isActive === undefined || row?.['IsActive'] === set.isActive) &&
      (set.isFrozen === undefined ||
        logins.get(idKey(set.userId))?.['IsFrozen'] === set.isFrozen) &&
      (set.profileId === undefined ||
        idKey(String(row?.['ProfileId'] ?? '')) === idKey(set.profileId))
    );
  };
  const landed = new Set(calls.filter((call) => call.sets.some(holds)));
  let given = 0;
  for (const { call, set } of sets) {
    const user = users.get(idKey(set.userId));
    if (!user) continue;
    // Only what the org holds as the call set it: what it never took is as it was.
    if (holds(set)) {
      given += 1;
      user.after = {
        isActive: set.isActive ?? user.after.isActive,
        isFrozen: set.isFrozen ?? user.after.isFrozen,
        profileId: set.profileId ?? user.after.profileId,
      };
      continue;
    }
    const until = mayLastUntil(call, landed);
    if (until === undefined) continue;
    left.set(call, [...(left.get(call) ?? []), set]);
    const { before } = user.applied;
    doubt(
      set.userId,
      set.isActive !== undefined
        ? { what: 'active', from: set.isActive, to: before.isActive }
        : set.isFrozen !== undefined
          ? { what: 'frozen', from: set.isFrozen, to: before.isFrozen }
          : { what: 'profile', from: set.profileId ?? before.profileId, to: before.profileId },
      stillComing(runOf(call), until),
    );
  }
  return { given, left };
}

/**
 * A run's record with what its open calls gave, read in the org: see the
 * module's comment. As it is, nothing read, for a run every call of which the
 * org answered.
 *
 * A file kept before 1.96.0 names no call: of a run that never ended there,
 * nobody can tell what it was giving, and that is said (`untold`).
 */
export async function readOpenCalls(
  org: Pick<UsersOrg, 'query'>,
  record: UsersRunRecord,
  now: Date,
): Promise<UsersCallsRead> {
  const unsure: UsersCallsRead['unsure'] = new Map();
  if (record.openCalls === undefined) {
    if (record.status !== 'running') return { record, unsure };
    return {
      record: { ...record, openCalls: [] },
      unsure,
      untold: true,
      said: [
        `run ${record.run} never ended, and its file, kept by a version before 1.96.0, does not ` +
          'say what it was giving as it stopped: look in Setup at the permission sets, the groups, ' +
          'the profile and the activation of ' +
          named(record.users.map((user) => user.applied.username)),
      ],
    };
  }
  const calls = record.openCalls;
  if (calls.length === 0) return { record, unsure };

  const users = new Map(
    record.users.map((user) => [
      idKey(user.applied.userId),
      {
        ...user,
        applied: { ...user.applied, done: [...user.applied.done] },
        after: { ...user.after },
        accesses: [...user.accesses],
      },
    ]),
  );
  const reading: Reading = {
    org,
    runOf: ({ run = record.run }) => run,
    calls,
    users,
    doubt: (userId, change, why) => {
      const key = idKey(userId);
      unsure.set(key, [...(unsure.get(key) ?? []), { change, why }]);
    },
    mayLastUntil: (call, landed) => {
      const rows = call.gives.length + call.sets.length;
      if (landed.has(call) && rows <= ROWS_A_REQUEST) return undefined;
      const until = Date.parse(call.at) + LONGEST_CALL_MS;
      return now.getTime() < until ? new Date(until).toISOString() : undefined;
    },
  };
  const gave = await withWhatWasGiven(reading);
  const set = await withWhatWasSet(reading);

  const asked = calls.reduce((sum, call) => sum + call.gives.length + call.sets.length, 0);
  const mailed = calls.flatMap((call) =>
    call.asks.map((userId) => users.get(idKey(userId))?.applied.username ?? userId),
  );
  const sentBy = [
    ...new Set(calls.filter((call) => call.gives.length + call.sets.length > 0).map(reading.runOf)),
  ];
  const who = `run${sentBy.length > 1 ? 's' : ''} ${sentBy.join(' and ')}`;
  // A user the file holds nothing of: named, where nothing says what it had before.
  const unheld = calls
    .flatMap((call) => [
      ...call.gives.map((give) => ({ userId: give.userId, what: give.name })),
      ...call.sets.map((of) => ({ userId: of.userId, what: ITSELF })),
    ])
    .filter((row) => !users.has(idKey(row.userId)));
  const said = [
    ...(asked > 0
      ? [
          `${who} never read the answer of a call that had ${asked} change(s) to make: ` +
            `${gave.given + set.given} of them read in the org, and taken as the run's`,
        ]
      : []),
    ...(mailed.length > 0
      ? [
          `run ${record.run} was stopped as it asked the address of ${named(mailed)} back: ` +
            'Salesforce may have mailed each a link, which nothing takes back',
        ]
      : []),
    ...(unheld.length > 0
      ? [
          `the file of run ${record.run} holds nothing of ` +
            `${named([...new Set(unheld.map((row) => row.userId))])}, whom such a call was to ` +
            `change: look in Setup at ${named([...new Set(unheld.map((row) => row.what))])}`,
        ]
      : []),
  ];
  return {
    record: {
      ...record,
      users: [...users.values()],
      openCalls: calls
        .map((call) => ({
          at: call.at,
          ...(call.run !== undefined ? { run: call.run } : {}),
          gives: gave.left.get(call) ?? [],
          sets: set.left.get(call) ?? [],
          asks: [],
        }))
        .filter((call) => call.gives.length > 0 || call.sets.length > 0),
    },
    unsure,
    ...(said.length > 0 ? { said } : {}),
    ...(unheld.length > 0 ? { untold: true as const } : {}),
  };
}

/** What a change is of, in a word: the access's name, or what of the user. */
function thingOf(change: UsersChange): string {
  return 'name' in change ? change.name : change.what;
}

/** What nobody can tell the run did, per user and change: the first {@link NAMED}, then how many more. */
function unsureOf(read: UsersCallsRead): string[] {
  const unsure = read.record.users.flatMap((user) =>
    (read.unsure.get(idKey(user.applied.userId)) ?? []).map(
      ({ change, why }) => `${user.applied.username}: ${thingOf(change)}: ${why}`,
    ),
  );
  const more = unsure.length - NAMED;
  return [...unsure.slice(0, NAMED), ...(more > 0 ? [`and ${more} more`] : [])];
}

/**
 * What a plan says of the calls the run it replaces never read the answer of:
 * what was read of them, and what nobody can tell, which the plan takes for
 * what the user had before and leaves in place.
 */
export function openCallsNotes(read: UsersCallsRead): string[] {
  return [read.said ?? [], unsureOf(read)]
    .filter((said) => said.length > 0)
    .map((said) => said.join('; ').slice(0, 10_000));
}

/** The same, a sentence each: a page words them one by one. */
export function openCallsSaid(read: UsersCallsRead): string[] {
  return [...(read.said ?? []), ...unsureOf(read)];
}

/** The ids a run found, `id` left out; none when it was the only one. */
function withoutId(
  found: NonNullable<UsersHeldUser['applied']['found']>,
  id: string,
): UsersHeldUser['applied']['found'] {
  const others = (ids: readonly string[]): string[] =>
    ids.filter((each) => idKey(each) !== idKey(id));
  const left = {
    permissionSetAssignments: others(found.permissionSetAssignments),
    groupMembers: others(found.groupMembers),
    permissionSetLicenseAssignments: others(found.permissionSetLicenseAssignments ?? []),
  };
  if (Object.values(left).every((ids) => ids.length === 0)) return undefined;
  const { permissionSetLicenseAssignments: licenses, ...rest } = left;
  return { ...rest, ...(licenses.length > 0 ? { permissionSetLicenseAssignments: licenses } : {}) };
}

/** The ids a run created, `id` of `object` with them. */
function withCreated(
  created: UsersHeldUser['applied']['created'],
  object: UsersAccessObject,
  id: string,
): UsersHeldUser['applied']['created'] {
  if (object === 'GroupMember') return { ...created, groupMembers: [...created.groupMembers, id] };
  if (object === 'PermissionSetAssignment') {
    return { ...created, permissionSetAssignments: [...created.permissionSetAssignments, id] };
  }
  return {
    ...created,
    permissionSetLicenseAssignments: [...(created.permissionSetLicenseAssignments ?? []), id],
  };
}
