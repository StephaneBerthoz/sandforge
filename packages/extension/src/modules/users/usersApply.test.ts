import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { usersApplyAnswerSchema, type UsersConfigUser } from '@sandforge/shared';

import { SasPathGuard, findRepoRoot } from '../frozendataset/SasPathGuard.js';
import {
  ACME,
  acmeLicensedSetup,
  acmeSetup,
  usersTestOrg,
  type UsersTestOrg,
  type UsersTestOrgSetup,
} from './usersOrg.fixtures.js';
import { usersOrgOf } from './usersOrg.js';
import { applyUsers, planUsersIn, type UsersApplyInput } from './usersApply.js';
import { UsersRunStore } from './usersRunStore.js';

/*
 * A run of `sandforge users`: read, plan, refuse before the first write or
 * write in order — profile, activation, freeze, permission sets and their
 * groups, groups and queues, the address last —, journaling before its
 * first write and after each step what a removal will take back, then read
 * the users again. An address asked back awaits its owner: the run never
 * calls it restored.
 */

const NOW = new Date('2026-11-20T08:14:00.000Z');

const ORG = {
  organizationId: ACME.organizationId,
  kind: 'sandbox' as const,
  alias: 'uat',
  username: 'admin@acme.com.uat',
};

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function storeOf(): UsersRunStore {
  const root = mkdtempSync(join(tmpdir(), 'sandforge-users-apply-'));
  dirs.push(root);
  return new UsersRunStore({ root, guard: new SasPathGuard(findRepoRoot(process.cwd())) });
}

/** The testers of the design's file: jane unfrozen with her accesses, paul activated, erp frozen. */
const TESTERS: UsersConfigUser[] = [
  {
    username: 'jane.qa@acme.com',
    email: 'restore',
    frozen: false,
    permissionSets: ['QA_Tools'],
    groups: ['QA_Team'],
  },
  {
    username: 'paul.qa@acme.com',
    active: true,
    profile: 'QA Tester',
    permissionSetGroups: ['Support_Bundle'],
  },
  { username: 'erp.integration@acme.com', email: 'keep', frozen: true },
];

function runOf(
  setup: UsersTestOrgSetup | UsersTestOrg,
  over: Partial<UsersApplyInput> = {},
  store = storeOf(),
) {
  const org = 'connection' in setup ? setup : usersTestOrg(setup);
  const port = usersOrgOf(org.connection);
  return {
    org,
    port,
    store,
    outcome: applyUsers({
      org: port,
      organization: ORG,
      users: TESTERS,
      store,
      acceptUserEmails: true,
      now: () => NOW,
      ...over,
    }),
  };
}

describe('a run', () => {
  it('writes in the order of the design, each step one collection, the address last', async () => {
    const { org, outcome } = runOf(acmeSetup());
    const done = await outcome;

    expect(done.kind).toBe('applied');
    expect(org.writes.map((write) => [write.kind, write.object, write.rows])).toEqual([
      ['update', 'User', [{ Id: ACME.users.paul, ProfileId: ACME.profiles.qa }]],
      ['update', 'User', [{ Id: ACME.users.paul, IsActive: true }]],
      [
        'update',
        'UserLogin',
        [
          { Id: ACME.logins.jane, IsFrozen: false },
          { Id: ACME.logins.erp, IsFrozen: true },
        ],
      ],
      [
        'create',
        'PermissionSetAssignment',
        [
          { AssigneeId: ACME.users.jane, PermissionSetId: ACME.permissionSets.qaTools },
          { AssigneeId: ACME.users.paul, PermissionSetGroupId: ACME.permissionSetGroups.support },
        ],
      ],
      ['create', 'GroupMember', [{ GroupId: ACME.groups.qaTeam, UserOrGroupId: ACME.users.jane }]],
      ['update', 'User', [{ Id: ACME.users.jane, Email: 'jane.qa@acme.com' }]],
    ]);
    expect(org.writes.every((write) => write.allOrNone === false)).toBe(true);
  });

  it('answers each user’s changes, the address awaiting its owner and never restored', async () => {
    const { org, outcome, port } = runOf(acmeSetup());
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(usersApplyAnswerSchema.parse(done.answer)).toEqual(done.answer);
    expect(done.answer).toMatchObject({ run: 1, status: 'success', emailsToPeople: 1 });
    const [jane, paul, erp] = done.answer.users;
    expect(jane).toMatchObject({
      username: 'jane.qa@acme.com.uat',
      userId: ACME.users.jane,
      before: { isActive: true, isFrozen: true, profileId: ACME.profiles.platform },
      done: [
        { what: 'frozen', from: true, to: false },
        { what: 'permissionSet', name: 'QA_Tools', to: 'added' },
        { what: 'group', name: 'QA_Team', type: 'Regular', to: 'added' },
        { what: 'email', to: 'awaiting' },
      ],
      address: 'awaiting',
    });
    expect(jane.created.permissionSetAssignments).toHaveLength(1);
    expect(jane.created.groupMembers).toHaveLength(1);
    expect(paul.done).toEqual([
      { what: 'profile', from: 'Standard Platform User', to: 'QA Tester' },
      { what: 'active', from: false, to: true },
      { what: 'permissionSetGroup', name: 'Support_Bundle', to: 'added' },
    ]);
    expect(erp).toMatchObject({
      done: [{ what: 'frozen', from: false, to: true }],
      address: 'kept',
    });
    // The org holds the address under .invalid until its owner clicks the link it was sent.
    expect(org.users.find((user) => user.id === ACME.users.jane)?.email).toBe(
      'jane.qa@acme.com.invalid',
    );
    expect(org.emailsSent()).toBe(1);
    expect(done.answer.apiRequests).toBe(port.requests());
  });

  it('reads the address restored once its owner clicked, and asks nothing again meanwhile', async () => {
    const store = storeOf();
    const { org, outcome } = runOf(acmeSetup(), {}, store);
    await outcome;
    const writes = org.writes.length;

    const again = await planUsersIn({
      org: usersOrgOf(org.connection),
      organization: ORG,
      users: TESTERS,
      now: () => NOW,
    });
    org.confirmAddress(ACME.users.jane);
    const clicked = await planUsersIn({
      org: usersOrgOf(org.connection),
      organization: ORG,
      users: TESTERS,
      now: () => NOW,
    });

    expect(again.answer.users.map((user) => user.changes)).toEqual([[], [], []]);
    expect(again.answer.users[0].address).toBe('awaiting');
    expect(clicked.answer.users[0].address).toBe('restored');
    expect(org.writes).toHaveLength(writes);
  });

  it('writes nothing at all when every user is as the file says', async () => {
    const store = storeOf();
    const first = runOf(acmeSetup(), {}, store);
    await first.outcome;
    const writes = first.org.writes.length;

    const second = runOf(first.org, {}, store);
    const done = await second.outcome;

    expect(first.org.writes).toHaveLength(writes);
    expect(done).toMatchObject({
      kind: 'applied',
      answer: { run: 2, status: 'success', emailsToPeople: 0 },
    });
    if (done.kind === 'applied')
      expect(done.answer.users.every((user) => user.done.length === 0)).toBe(true);
  });

  it('writes nothing and keeps no run when the plan refuses it', async () => {
    const store = storeOf();
    const { org, outcome } = runOf(acmeSetup(), { acceptUserEmails: false }, store);
    const done = await outcome;

    expect(done.kind).toBe('refused');
    if (done.kind === 'refused') {
      expect(done.plan.refusals?.map((refusal) => refusal.code)).toEqual([
        'USERS_EMAILS_NOT_ACCEPTED',
      ]);
    }
    expect(org.writes).toEqual([]);
    expect(await store.list(ACME.organizationId)).toEqual([]);
  });
});

describe('what the org refuses at the write', () => {
  it('names the user whose activation the org refused, in its code and words, and does the rest', async () => {
    const setup = acmeSetup({
      refuse: ({ object, row }) =>
        object === 'User' && row['IsActive'] === true
          ? {
              code: 'LICENSE_LIMIT_EXCEEDED',
              message: 'License Limit Exceeded - Salesforce Platform',
            }
          : undefined,
    });
    const { outcome } = runOf(setup);
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(done.answer.status).toBe('partial');
    const paul = done.answer.users[1];
    expect(paul.refused).toEqual([
      {
        change: { what: 'active', from: false, to: true },
        code: 'LICENSE_LIMIT_EXCEEDED',
        message: 'License Limit Exceeded - Salesforce Platform',
      },
    ]);
    expect(paul.done).toEqual([
      { what: 'profile', from: 'Standard Platform User', to: 'QA Tester' },
      { what: 'permissionSetGroup', name: 'Support_Bundle', to: 'added' },
    ]);
    expect(done.record.users[1].after.isActive).toBe(false);
    expect(done.answer.users[0].done).toHaveLength(4);
  });
});

describe('the permission set license a permission set needs', () => {
  const REPORTS: UsersConfigUser[] = [
    { username: 'jane.qa@acme.com', permissionSets: ['Report_Builder', 'QA_Tools'] },
  ];

  it('assigns it before the set, keeps it by id, and a removal finds it in the run file', async () => {
    const { org, outcome } = runOf(acmeLicensedSetup(), { users: REPORTS });
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(org.writes.map((write) => [write.kind, write.object, write.rows])).toEqual([
      [
        'create',
        'PermissionSetLicenseAssign',
        [
          {
            AssigneeId: ACME.users.jane,
            PermissionSetLicenseId: ACME.permissionSetLicenses.reports,
          },
        ],
      ],
      [
        'create',
        'PermissionSetAssignment',
        [
          { AssigneeId: ACME.users.jane, PermissionSetId: ACME.permissionSets.reports },
          { AssigneeId: ACME.users.jane, PermissionSetId: ACME.permissionSets.qaTools },
        ],
      ],
    ]);
    const seat = org.licenseAssignments[0]?.id;
    expect(done.answer.status).toBe('success');
    expect(usersApplyAnswerSchema.parse(done.answer)).toEqual(done.answer);
    expect(done.answer.users[0]?.done).toEqual([
      { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'added' },
      { what: 'permissionSet', name: 'Report_Builder', to: 'added' },
      { what: 'permissionSet', name: 'QA_Tools', to: 'added' },
    ]);
    expect(done.answer.users[0]?.created.permissionSetLicenseAssignments).toEqual([seat]);
    expect(done.answer.users[0]?.created.permissionSetAssignments).toHaveLength(2);
    expect(done.record.users[0]?.accesses).toContainEqual({
      id: seat,
      what: 'permissionSetLicense',
      name: 'ReportBuilderPsl',
    });
  });

  it('says a license the org answered success for and does not hold NOT_HELD, held by nothing', async () => {
    const org = usersTestOrg(acmeLicensedSetup());
    const sobject = org.connection.sobject.bind(org.connection);
    // The org answers success with an id, and keeps nothing.
    (org.connection as { sobject: unknown }).sobject = (object: string) =>
      object === 'PermissionSetLicenseAssign'
        ? {
            create: async (rows: unknown[]) =>
              rows.map(() => ({ id: '2LA000000000999AAA', success: true, errors: [] })),
          }
        : sobject(object);
    const { outcome } = runOf(org, { users: REPORTS });
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(done.answer.status).toBe('partial');
    expect(done.answer.users[0]?.refused).toContainEqual({
      change: { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'added' },
      code: 'NOT_HELD',
      message: 'the org answered success, and its read after the run holds the user otherwise',
    });
    expect(done.answer.users[0]?.created.permissionSetLicenseAssignments ?? []).toEqual([]);
    expect(done.record.users[0]?.accesses.map((access) => access.what)).not.toContain(
      'permissionSetLicense',
    );
  });

  it('sends no set whose license the org refused, naming it with the license’s refusal', async () => {
    const setup = acmeLicensedSetup({
      refuse: ({ object }) =>
        object === 'PermissionSetLicenseAssign'
          ? { code: 'LICENSE_LIMIT_EXCEEDED', message: 'License Limit Exceeded - ReportBuilderPsl' }
          : undefined,
    });
    const { org, outcome } = runOf(setup, { users: REPORTS });
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(done.answer.status).toBe('partial');
    expect(org.writes.find((write) => write.object === 'PermissionSetAssignment')?.rows).toEqual([
      { AssigneeId: ACME.users.jane, PermissionSetId: ACME.permissionSets.qaTools },
    ]);
    expect(done.answer.users[0]?.refused).toEqual([
      {
        change: { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'added' },
        code: 'LICENSE_LIMIT_EXCEEDED',
        message: 'License Limit Exceeded - ReportBuilderPsl',
      },
      {
        change: { what: 'permissionSet', name: 'Report_Builder', to: 'added' },
        code: 'LICENSE_LIMIT_EXCEEDED',
        message:
          'not sent: it needs the permission set license ReportBuilderPsl, which the org refused',
      },
    ]);
    expect(done.answer.users[0]?.done).toEqual([
      { what: 'permissionSet', name: 'QA_Tools', to: 'added' },
    ]);
  });

  it('takes a license the org calls a duplicate as found there, never as created', async () => {
    const late: { org?: UsersTestOrg } = {};
    const setup = acmeLicensedSetup({
      refuse: ({ object }) => {
        if (
          object === 'PermissionSetLicenseAssign' &&
          late.org &&
          late.org.licenseAssignments.length === 0
        ) {
          late.org.licenseAssignments.push({
            id: '2LA000000000102AAA',
            assigneeId: ACME.users.jane,
            permissionSetLicenseId: ACME.permissionSetLicenses.reports,
          });
        }
        return undefined;
      },
    });
    late.org = usersTestOrg(setup);
    const { outcome } = runOf(late.org, { users: REPORTS });
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(done.answer.status).toBe('success');
    expect(done.answer.users[0]?.created.permissionSetLicenseAssignments ?? []).toEqual([]);
    expect(done.answer.users[0]?.found?.permissionSetLicenseAssignments).toEqual([
      '2LA000000000102AAA',
    ]);
    expect(done.answer.users[0]?.created.permissionSetAssignments).toHaveLength(2);
  });
});

describe('what was there before the run', () => {
  it('never journals a membership the user held before as created, the org answering success for it', async () => {
    const setup = acmeSetup({
      memberships: [
        { id: '011000000000101AAA', groupId: ACME.groups.qaTeam, userId: ACME.users.jane },
      ],
    });
    const { org, outcome } = runOf(setup);
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(org.writes.some((write) => write.object === 'GroupMember')).toBe(false);
    expect(done.answer.users[0].created.groupMembers).toEqual([]);
    expect(done.answer.users[0].found?.groupMembers).toEqual(['011000000000101AAA']);
  });

  it('reads the memberships again right before it adds any: one that came meanwhile is found, not created', async () => {
    const late: { org?: UsersTestOrg } = {};
    const setup = acmeSetup({
      refuse: ({ object }) => {
        if (object === 'UserLogin' && late.org && late.org.memberships.length === 0) {
          late.org.memberships.push({
            id: '011000000000102AAA',
            groupId: ACME.groups.qaTeam,
            userId: ACME.users.jane,
          });
        }
        return undefined;
      },
    });
    late.org = usersTestOrg(setup);
    const { outcome } = runOf(late.org);
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(done.answer.users[0].created.groupMembers).toEqual([]);
    expect(done.answer.users[0].found?.groupMembers).toEqual(['011000000000102AAA']);
    expect(done.answer.users[0].done).not.toContainEqual(
      expect.objectContaining({ what: 'group' }),
    );
  });

  it('takes an assignment the org calls a duplicate as found there, never as refused', async () => {
    const late: { org?: UsersTestOrg } = {};
    const setup = acmeSetup({
      refuse: ({ object }) => {
        if (object === 'UserLogin' && late.org && late.org.assignments.length === 0) {
          late.org.assignments.push({
            id: '0Pa000000000102AAA',
            assigneeId: ACME.users.jane,
            permissionSetId: ACME.permissionSets.qaTools,
          });
        }
        return undefined;
      },
    });
    late.org = usersTestOrg(setup);
    const { outcome } = runOf(late.org);
    const done = await outcome;
    if (done.kind !== 'applied') throw new Error('refused');

    expect(done.answer.status).toBe('success');
    expect(done.answer.users[0].refused).toBeUndefined();
    expect(done.answer.users[0].created.permissionSetAssignments).toEqual([]);
    expect(done.answer.users[0].found?.permissionSetAssignments).toEqual(['0Pa000000000102AAA']);
  });
});

describe('the journal', () => {
  it('is written before the first write, with what each user was', async () => {
    const store = storeOf();
    let seen: string | undefined;
    const setup = acmeSetup({
      refuse: () => {
        seen ??= readFileSync(store.fileOf(ACME.organizationId, 1), 'utf8');
        return undefined;
      },
    });
    const { outcome } = runOf(setup, {}, store);
    await outcome;

    expect(JSON.parse(seen ?? '{}')).toMatchObject({
      run: 1,
      status: 'running',
      users: [
        { applied: { userId: ACME.users.jane, before: { isFrozen: true }, done: [] } },
        { applied: { userId: ACME.users.paul, before: { isActive: false } } },
        { applied: { userId: ACME.users.erp } },
      ],
    });
  });

  it('holds ids and usernames, never an address nor a person’s name', async () => {
    const store = storeOf();
    const { outcome } = runOf(acmeSetup(), {}, store);
    await outcome;

    const text = readFileSync(store.fileOf(ACME.organizationId, 1), 'utf8');
    expect(text).toContain(ACME.users.jane);
    expect(text).toContain('jane.qa@acme.com.uat');
    expect(text).not.toContain('.invalid');
    expect(text).not.toContain('"jane.qa@acme.com"');
    expect(text).not.toMatch(/Jane Tester|Paul Tester|Erp Integration/);
  });

  it('answers a failure, and what it never came to, when the org drops the run before it wrote anything', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = storeOf();
    const { query } = org.connection;
    // The plan is read; the memberships read again before any is added are not.
    const dropping = ((soql: string) =>
      existsSync(store.fileOf(ACME.organizationId, 1))
        ? Promise.reject(new Error('socket hang up'))
        : query(soql)) as unknown as typeof query;
    const users = [{ username: 'jane.qa@acme.com', groups: ['QA_Team'] }];

    const done = await runOf(
      { ...org, connection: { ...org.connection, query: dropping } },
      { users },
      store,
    ).outcome;

    if (done.kind !== 'applied') throw new Error('refused');
    expect(usersApplyAnswerSchema.parse(done.answer)).toEqual(done.answer);
    expect(done.answer).toMatchObject({
      run: 1,
      status: 'failure',
      stopped: { cause: 'org', reason: 'socket hang up', left: [{ what: 'group', count: 1 }] },
    });
    expect(org.writes).toEqual([]);
    expect(await store.readNow(ACME.organizationId, 1)).toMatchObject({
      atWork: false,
      record: { status: 'failure', endedAt: NOW.toISOString() },
    });
  });

  it('ends cancelled after the step a stop came in, and sends nothing more', async () => {
    const stop = new AbortController();
    const setup = acmeSetup({
      refuse: ({ object }) => {
        if (object === 'UserLogin') stop.abort();
        return undefined;
      },
    });
    const { org, outcome, store } = runOf(setup, { signal: stop.signal });
    const done = await outcome;

    expect(done).toMatchObject({ kind: 'applied', answer: { status: 'cancelled' } });
    expect(org.writes.map((write) => write.object)).toEqual(['User', 'User', 'UserLogin']);
    expect((await store.read(ACME.organizationId, 1))?.status).toBe('cancelled');
    expect(existsSync(store.fileOf(ACME.organizationId, 1))).toBe(true);
  });
});

describe('a run stopped part way', () => {
  /** Ten permission sets and ten groups of one user, as a tester's users.json gives them. */
  const setup = (): UsersTestOrgSetup => {
    const acme = acmeSetup();
    const ten = Array.from({ length: 10 }, (_, at) => at);
    return {
      ...acme,
      permissionSets: [
        ...(acme.permissionSets ?? []),
        ...ten.map((at) => ({ id: `0PS0000000009${at}0AAA`, name: `Kit_${at}` })),
      ],
      groups: [
        ...(acme.groups ?? []),
        ...ten.map((at) => ({
          id: `00G0000000009${at}0AAA`,
          developerName: `Team_${at}`,
          type: 'Regular' as const,
        })),
      ],
    };
  };
  const users: UsersConfigUser[] = [
    {
      username: 'jane.qa@acme.com',
      permissionSets: Array.from({ length: 10 }, (_, at) => `Kit_${at}`),
      groups: Array.from({ length: 10 }, (_, at) => `Team_${at}`),
    },
  ];
  /** The org's answer once its session ended. */
  const ended = () =>
    Object.assign(new Error('Session expired or invalid'), {
      errorCode: 'INVALID_SESSION_ID',
      name: 'INVALID_SESSION_ID',
    });

  it('answers what it gave, what it did not, and that the session ended, its file closed partial', async () => {
    const org = usersTestOrg(setup());
    const { query } = org.connection;
    // The session ends after the first write.
    const ending = ((soql: string) =>
      org.writes.length > 0 ? Promise.reject(ended()) : query(soql)) as unknown as typeof query;
    const { outcome, store } = runOf(
      { ...org, connection: { ...org.connection, query: ending } },
      { users },
    );
    const done = await outcome;

    if (done.kind !== 'applied') throw new Error('refused');
    expect(usersApplyAnswerSchema.parse(done.answer)).toEqual(done.answer);
    expect(org.assignments.filter((one) => one.assigneeId === ACME.users.jane)).toHaveLength(10);
    expect(done.answer).toMatchObject({
      run: 1,
      status: 'partial',
      stopped: {
        cause: 'session',
        reason: 'INVALID_SESSION_ID: Session expired or invalid',
        left: [{ what: 'group', count: 10 }],
      },
    });
    expect(done.answer.users[0].done).toHaveLength(10);
    expect(done.answer.users[0].created.permissionSetAssignments).toHaveLength(10);
    expect(await store.readNow(ACME.organizationId, 1)).toMatchObject({
      atWork: false,
      record: { status: 'partial', endedAt: NOW.toISOString() },
    });

    // The way on it names: a run that takes over from it gives what is left.
    const previous = await store.read(ACME.organizationId, 1);
    const next = await runOf(org, { users, previous }, store).outcome;
    if (next.kind !== 'applied') throw new Error('refused');
    expect(next.answer.status).toBe('success');
    expect(next.answer.users[0].done.map((change) => change.what)).toEqual(
      Array.from({ length: 10 }, () => 'group'),
    );
  });

  /** The org, a call it did whose answer never came back, and every read after it failing. */
  const cutOnceOut = (org: UsersTestOrg, object: string, method: 'create' | 'destroy') => {
    let out = false;
    const { query, sobject } = org.connection;
    return {
      ...org,
      connection: {
        ...org.connection,
        query: ((soql: string) =>
          out
            ? Promise.reject(new Error('getaddrinfo ENOTFOUND acme--uat.sandbox.my.salesforce.com'))
            : query(soql)) as unknown as typeof query,
        sobject: ((name: string) => {
          const real = sobject(name) as unknown as Record<
            string,
            (...sent: unknown[]) => Promise<unknown>
          >;
          if (name !== object) return real;
          return {
            ...real,
            [method]: async (...sent: unknown[]) => {
              await real[method]?.(...sent);
              out = true;
              throw new Error('socket hang up');
            },
          };
        }) as unknown as typeof sobject,
      },
    };
  };

  it('tells what a call gave whose answer never came back from what the org refused, never that nothing was written', async () => {
    const org = usersTestOrg(setup());
    const { outcome, store } = runOf(cutOnceOut(org, 'PermissionSetAssignment', 'create'), {
      users,
    });
    const done = await outcome;

    if (done.kind !== 'applied') throw new Error('refused');
    expect(usersApplyAnswerSchema.parse(done.answer)).toEqual(done.answer);
    // The org holds the ten, which the answer could not say.
    expect(org.assignments.filter((one) => one.assigneeId === ACME.users.jane)).toHaveLength(10);
    expect(done.answer).toMatchObject({
      status: 'partial',
      stopped: { cause: 'org', left: [{ what: 'group', count: 10 }] },
    });
    const [jane] = done.answer.users;
    expect(jane.done).toEqual([]);
    expect(jane.refused).toHaveLength(10);
    expect(jane.refused?.every((row) => row.unanswered === true)).toBe(true);
    // Its file names the call, which a removal reads in the org.
    expect((await store.read(ACME.organizationId, 1))?.openCalls?.[0]?.gives).toHaveLength(10);
  });

  it('ends partial, not a failure, when the one call it sent took accesses back and its answer never came back', async () => {
    const org = usersTestOrg(setup());
    const store = storeOf();
    const first = await runOf(org, { users }, store).outcome;
    if (first.kind !== 'applied') throw new Error('refused');
    const previous = await store.read(ACME.organizationId, 1);

    const done = await runOf(
      cutOnceOut(org, 'PermissionSetAssignment', 'destroy'),
      {
        users: [{ username: 'jane.qa@acme.com', permissionSets: [], groups: ['QA_Team'] }],
        previous,
      },
      store,
    ).outcome;

    if (done.kind !== 'applied') throw new Error('refused');
    expect(org.assignments.filter((one) => one.assigneeId === ACME.users.jane)).toEqual([]);
    expect(done.answer.status).toBe('partial');
    expect(done.answer.users[0].refused?.filter((row) => row.unanswered)).toHaveLength(10);
    // Said in the words its file keeps, never by a key an earlier version refuses the file for.
    const file = readFileSync(store.fileOf(ACME.organizationId, 2), 'utf8');
    expect(file).toContain('no answer came back, REQUEST_FAILED; ');
    expect(file).not.toContain('unanswered');
  });

  it('says a set not sent, never refused, when the call that gave its license got no answer', async () => {
    const org = usersTestOrg(acmeLicensedSetup());
    const { outcome } = runOf(cutOnceOut(org, 'PermissionSetLicenseAssign', 'create'), {
      users: [{ username: 'jane.qa@acme.com', permissionSets: ['Report_Builder'] }],
    });
    const done = await outcome;

    if (done.kind !== 'applied') throw new Error('refused');
    expect(org.writes.map((write) => write.object)).toEqual(['PermissionSetLicenseAssign']);
    expect(done.answer.users[0].refused).toEqual([
      {
        change: { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'added' },
        code: 'REQUEST_FAILED',
        message: expect.stringContaining('its answer never came back') as unknown,
        unanswered: true,
      },
      {
        change: { what: 'permissionSet', name: 'Report_Builder', to: 'added' },
        code: 'NOT_SENT',
        message:
          'not sent: it needs the permission set license ReportBuilderPsl, whose call got no answer',
      },
    ]);
  });

  it('answers what it gave when its file takes no more, and sends nothing after', async () => {
    const org = usersTestOrg(setup());
    const store = storeOf();
    const write = store.write.bind(store);
    // The disk fills up once the sets are given.
    store.write = (record) =>
      org.writes.length > 0
        ? Promise.reject(new Error('ENOSPC: no space left on device, write'))
        : write(record);
    const done = await runOf(org, { users }, store).outcome;

    if (done.kind !== 'applied') throw new Error('refused');
    expect(done.answer).toMatchObject({
      status: 'partial',
      stopped: {
        cause: 'runFile',
        reason: 'ENOSPC: no space left on device, write',
        left: [{ what: 'group', count: 10 }],
      },
    });
    expect(org.writes.map((sent) => [sent.object, sent.rows.length])).toEqual([
      ['PermissionSetAssignment', 10],
    ]);
    expect(done.answer.users[0].created.permissionSetAssignments).toHaveLength(10);
  });

  it('answers the whole run partial when its file could not say its end', async () => {
    const store = storeOf();
    const write = store.write.bind(store);
    store.write = (record) =>
      record.status === 'running'
        ? write(record)
        : Promise.reject(new Error('ENOSPC: no space left on device, write'));
    const done = await runOf(setup(), { users }, store).outcome;

    if (done.kind !== 'applied') throw new Error('refused');
    expect(done.answer).toMatchObject({
      status: 'partial',
      stopped: { cause: 'runFile', left: [] },
    });
    expect(done.answer.users[0].done).toHaveLength(20);
  });
});

describe('a run that replaces another', () => {
  it('holds what the run it replaces created and still names, and takes back the rest', async () => {
    const store = storeOf();
    const first = runOf(acmeSetup(), {}, store);
    const one = await first.outcome;
    if (one.kind !== 'applied') throw new Error('refused');
    const janeAssignment = one.answer.users[0].created.permissionSetAssignments[0];
    const janeMembership = one.answer.users[0].created.groupMembers[0];

    const replaced = await store.read(ACME.organizationId, 1);
    const second = runOf(
      first.org,
      {
        users: [{ username: 'jane.qa@acme.com', frozen: false, permissionSets: ['QA_Tools'] }],
        ...(replaced ? { previous: replaced } : {}),
      },
      store,
    );
    const two = await second.outcome;
    if (two.kind !== 'applied') throw new Error('refused');

    expect(two.record.replaces).toBe(1);
    expect(two.answer.users.map((user) => [user.username, user.done])).toEqual([
      [
        'jane.qa@acme.com.uat',
        [{ what: 'group', name: 'QA_Team', type: 'Regular', to: 'removed' }],
      ],
      [
        'paul.qa@acme.com.uat',
        [
          { what: 'profile', from: 'QA Tester', to: 'Standard Platform User' },
          { what: 'active', from: true, to: false },
          { what: 'permissionSetGroup', name: 'Support_Bundle', to: 'removed' },
        ],
      ],
      ['erp.integration@acme.com.uat', [{ what: 'frozen', from: true, to: false }]],
    ]);
    expect(two.answer.users[0].created.permissionSetAssignments).toEqual([janeAssignment]);
    expect(first.org.memberships.some((m) => m.id === janeMembership)).toBe(false);
    // A user put back as it was holds nothing more: the run keeps only jane.
    expect(two.record.users.map((user) => user.applied.username)).toEqual(['jane.qa@acme.com.uat']);
  });
});

describe('what the run takes back that the org no longer holds', () => {
  const REPORTS: UsersConfigUser[] = [
    { username: 'jane.qa@acme.com', permissionSets: ['Report_Builder'] },
  ];
  const NONE: UsersConfigUser[] = [{ username: 'jane.qa@acme.com', permissionSets: [] }];

  /** A first run on `org` that set jane up with `users`, kept in a store, and its record. */
  async function firstRun(org: UsersTestOrg, users: UsersConfigUser[]) {
    const store = storeOf();
    const one = await runOf(org, { users }, store).outcome;
    if (one.kind !== 'applied') throw new Error('refused');
    const previous = await store.read(ACME.organizationId, 1);
    if (!previous) throw new Error('no run kept');
    org.writes.splice(0);
    return { store, previous, applied: one.answer };
  }

  it('says the license the org took back with the last set that needed it gone already, and sends no delete of it', async () => {
    const org = usersTestOrg(acmeLicensedSetup());
    const { store, previous } = await firstRun(org, REPORTS);
    expect(org.licenseAssignments).toHaveLength(1);

    const two = await runOf(org, { users: NONE, previous }, store).outcome;
    if (two.kind !== 'applied') throw new Error('refused');

    // As a scratch org did (03/12): the org took the license back with the
    // set, the delete the run sent for it was answered
    // INVALID_CROSS_REFERENCE_KEY, and the run said nothing of it.
    expect(org.writes.map((write) => [write.kind, write.object])).toEqual([
      ['destroy', 'PermissionSetAssignment'],
    ]);
    expect(org.licenseAssignments).toEqual([]);
    expect(two.answer.status).toBe('success');
    expect(usersApplyAnswerSchema.parse(two.answer)).toEqual(two.answer);
    expect(two.answer.users[0]?.done).toEqual([
      { what: 'permissionSet', name: 'Report_Builder', to: 'removed' },
    ]);
    expect(two.answer.users[0]?.alreadyGone).toEqual([
      { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'removed' },
    ]);
    expect(two.record.users[0]?.applied.alreadyGone).toEqual(two.answer.users[0]?.alreadyGone);
    expect(two.record.users.flatMap((user) => user.accesses)).toEqual([]);
  });

  it('takes a license whose delete is answered INVALID_CROSS_REFERENCE_KEY for gone only once a read says it is, else keeps it, refused', async () => {
    for (const still of [false, true]) {
      const org = usersTestOrg(acmeLicensedSetup());
      const { store, previous, applied } = await firstRun(org, REPORTS);
      const seat = applied.users[0]?.created.permissionSetLicenseAssignments?.[0];
      if (!seat) throw new Error('no license assigned');
      // The org's own take-back not seen yet as the licenses are read once the
      // sets are gone, then seen gone, or still seen there, as the refused
      // delete is read again.
      const real = usersOrgOf(org.connection);
      let reads = 0;
      const racing = {
        ...real,
        query: async (soql: string) => {
          const rows = await real.query(soql);
          if (!/^SELECT Id FROM PermissionSetLicenseAssign WHERE/.test(soql)) return rows;
          reads += 1;
          return reads === 1 || (reads === 2 && still) ? [{ Id: seat }] : rows;
        },
      };

      const two = await applyUsers({
        org: racing,
        organization: ORG,
        users: NONE,
        previous,
        store,
        now: () => NOW,
      });
      if (two.kind !== 'applied') throw new Error('refused');

      expect(org.writes.map((write) => write.object)).toEqual([
        'PermissionSetAssignment',
        'PermissionSetLicenseAssign',
      ]);
      expect(reads).toBe(2);
      const removed = { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'removed' };
      if (still) {
        expect(two.answer.status).toBe('partial');
        expect(two.answer.users[0]?.alreadyGone).toBeUndefined();
        expect(two.answer.users[0]?.refused).toEqual([
          {
            change: removed,
            code: 'INVALID_CROSS_REFERENCE_KEY',
            message: 'invalid cross reference id',
          },
        ]);
        // Held still, as far as the run can tell: a removal takes it back.
        expect(two.record.users[0]?.accesses).toEqual([
          { id: seat, what: 'permissionSetLicense', name: 'ReportBuilderPsl' },
        ]);
      } else {
        expect(two.answer.status).toBe('success');
        expect(two.answer.users[0]?.alreadyGone).toEqual([removed]);
        expect(two.answer.users[0]?.refused).toBeUndefined();
        expect(two.record.users[0]?.accesses).toEqual([]);
      }
    }
  });

  it('says an assignment whose delete the org answers ENTITY_IS_DELETED gone already, reading nothing again', async () => {
    const late: { org?: UsersTestOrg } = {};
    const org = usersTestOrg(
      acmeSetup({
        refuse: ({ kind, object }) => {
          // Deleted by someone else between the plan's read and the delete.
          if (kind === 'destroy' && object === 'PermissionSetAssignment') {
            late.org?.assignments.splice(0);
          }
          return undefined;
        },
      }),
    );
    late.org = org;
    const { store, previous } = await firstRun(org, [
      { username: 'jane.qa@acme.com', permissionSets: ['QA_Tools'] },
    ]);
    org.queries.splice(0);

    const two = await runOf(org, { users: NONE, previous }, store).outcome;
    if (two.kind !== 'applied') throw new Error('refused');

    expect(two.answer.status).toBe('success');
    expect(two.answer.users[0]?.done).toEqual([]);
    expect(two.answer.users[0]?.alreadyGone).toEqual([
      { what: 'permissionSet', name: 'QA_Tools', to: 'removed' },
    ]);
    expect(two.record.users[0]?.accesses).toEqual([]);
    expect(
      org.queries.filter((soql) => /^SELECT Id FROM PermissionSetAssignment/.test(soql)),
    ).toEqual([]);
  });

  it('keeps an assignment whose delete is answered INVALID_CROSS_REFERENCE_KEY or NOT_FOUND unless a read says it gone, the run partial', async () => {
    const removed = { what: 'permissionSet', name: 'QA_Tools', to: 'removed' };
    for (const [code, there] of [
      ['INVALID_CROSS_REFERENCE_KEY', 'held'],
      ['NOT_FOUND', 'held'],
      ['INVALID_CROSS_REFERENCE_KEY', 'unread'],
      ['NOT_FOUND', 'gone'],
    ] as const) {
      const late: { org?: UsersTestOrg } = {};
      const org = usersTestOrg(
        acmeSetup({
          refuse: ({ kind, object }) => {
            if (kind !== 'destroy' || object !== 'PermissionSetAssignment') return undefined;
            // Deleted by someone else between the plan's read and the delete.
            if (there === 'gone') late.org?.assignments.splice(0);
            return { code, message: 'invalid cross reference id' };
          },
        }),
      );
      late.org = org;
      const { store, previous, applied } = await firstRun(org, [
        { username: 'jane.qa@acme.com', permissionSets: ['QA_Tools'] },
      ]);
      const assignment = applied.users[0]?.created.permissionSetAssignments[0];
      if (!assignment) throw new Error('nothing assigned');
      const real = usersOrgOf(org.connection);
      const port = {
        ...real,
        query: async (soql: string) => {
          if (there === 'unread' && /^SELECT Id FROM PermissionSetAssignment WHERE/.test(soql)) {
            throw new Error('the read was refused');
          }
          return real.query(soql);
        },
      };

      const two = await applyUsers({
        org: port,
        organization: ORG,
        users: NONE,
        previous,
        store,
        now: () => NOW,
      });
      if (two.kind !== 'applied') throw new Error('refused');

      if (there === 'gone') {
        expect(two.answer.status).toBe('success');
        expect(two.answer.users[0]?.alreadyGone).toEqual([removed]);
        expect(two.record.users[0]?.accesses).toEqual([]);
      } else {
        expect(two.answer.status).toBe('partial');
        expect(two.answer.users[0]?.alreadyGone).toBeUndefined();
        expect(two.answer.users[0]?.refused).toEqual([
          { change: removed, code, message: 'invalid cross reference id' },
        ]);
        expect(two.record.users[0]?.accesses).toEqual([
          { id: assignment, what: 'permissionSet', name: 'QA_Tools' },
        ]);
      }
    }
  });
});
