import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { usersRemoveAnswerSchema, type UsersConfigUser } from '@sandforge/shared';

import { monotonicNow } from '../../core/common/monotonic.js';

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
import { applyUsers } from './usersApply.js';
import { previewUsersRemoval, removeUsersRun } from './usersRemoval.js';
import { UsersRunStore } from './usersRunStore.js';

/*
 * The removal of a run of `sandforge users`: what the run created deleted by
 * its id, what it found there never touched, each user put back as it was
 * where it is still as the run left it, and what someone changed since kept,
 * named. An address asked back is never put under .invalid again, and a user
 * is never deleted.
 */

const NOW = new Date('2026-11-20T08:14:00.000Z');

const ORG = {
  organizationId: ACME.organizationId,
  kind: 'sandbox' as const,
  alias: 'uat',
  username: 'admin@acme.com.uat',
};

const TESTERS: UsersConfigUser[] = [
  {
    username: 'jane.qa@acme.com',
    email: 'restore',
    frozen: false,
    permissionSets: ['QA_Tools'],
    groups: ['QA_Team', 'QA_Queue'],
  },
  { username: 'paul.qa@acme.com', active: true, profile: 'QA Tester' },
  { username: 'erp.integration@acme.com', frozen: true },
];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function storeOf(): UsersRunStore {
  const root = mkdtempSync(join(tmpdir(), 'sandforge-users-remove-'));
  dirs.push(root);
  return new UsersRunStore({ root, guard: new SasPathGuard(findRepoRoot(process.cwd())) });
}

/** An org the testers' run was applied to, with its store. */
async function applied(setup: UsersTestOrgSetup = acmeSetup(), users = TESTERS) {
  const org = usersTestOrg(setup);
  const store = storeOf();
  const outcome = await applyUsers({
    org: usersOrgOf(org.connection),
    organization: ORG,
    users,
    store,
    acceptUserEmails: true,
    now: () => NOW,
  });
  if (outcome.kind !== 'applied') throw new Error('refused');
  org.writes.splice(0);
  return { org, store, answer: outcome.answer };
}

function remove(
  org: UsersTestOrg,
  store: UsersRunStore,
  over: { includeChanged?: boolean; run?: number } = {},
) {
  return removeUsersRun({
    org: usersOrgOf(org.connection),
    organization: ORG,
    store,
    run: over.run ?? 1,
    ...(over.includeChanged !== undefined ? { includeChanged: over.includeChanged } : {}),
    now: () => NOW,
  });
}

function userIn(org: UsersTestOrg, id: string) {
  const user = org.users.find((each) => each.id === id);
  if (!user) throw new Error(`no user ${id}`);
  return user;
}

describe('the preview of a removal', () => {
  const preview = (org: UsersTestOrg, store: UsersRunStore, run = 1) =>
    previewUsersRemoval({
      org: usersOrgOf(org.connection),
      organization: ORG,
      store,
      run,
      now: () => NOW,
    });

  it('says what the removal after it undoes, in its order, writing nothing in the org nor in the run’s file', async () => {
    const { org, store } = await applied();
    const kept = await store.read(ORG.organizationId, 1);

    const answer = await preview(org, store);

    expect(answer).toMatchObject({ status: 'success', preview: true });
    expect(answer.users.every((user) => user.undone.length === 0)).toBe(true);
    expect(org.writes).toEqual([]);
    expect(await store.read(ORG.organizationId, 1)).toEqual(kept);

    const removed = await remove(org, store);
    expect(answer.users.map((user) => [user.username, user.toUndo])).toEqual(
      removed.users.map((user) => [user.username, user.undone]),
    );
    // Taken back, there is nothing left to undo, and nothing is said to be.
    const after = await preview(org, store);
    expect(after.users.every((user) => user.toUndo === undefined)).toBe(true);
  });

  it('names what the removal would keep, with why, and refuses what the removal refuses', async () => {
    const { org, store } = await applied();
    userIn(org, ACME.users.paul).profileId = ACME.profiles.standard;
    const answer = await preview(org, store);
    const paul = answer.users.find((user) => user.userId === ACME.users.paul);
    expect(paul?.toUndo).toEqual([{ what: 'active', from: true, to: false }]);
    expect(paul?.kept?.[0]?.why).toContain('--include-changed');
    // It ends as the removal it reads for does, which keeps the profile.
    expect(answer.status).toBe('partial');
    expect((await remove(org, store)).status).toBe('partial');

    const none = await preview(org, store, 7);
    expect(none).toMatchObject({ status: 'failure', users: [], preview: true });
    expect(none.refusals?.[0]?.code).toBe('USERS_RUN_NOT_FOUND');
  });
});

describe('a removal', () => {
  it('puts each user back as it was and deletes by id what the run created', async () => {
    const { org, store } = await applied();

    const answer = await remove(org, store);

    expect(usersRemoveAnswerSchema.parse(answer)).toEqual(answer);
    expect(answer.status).toBe('success');
    expect(userIn(org, ACME.users.jane).frozen).toBe(true);
    expect(userIn(org, ACME.users.paul)).toMatchObject({
      isActive: false,
      profileId: ACME.profiles.platform,
    });
    expect(userIn(org, ACME.users.erp).frozen).toBe(false);
    expect(org.assignments).toEqual([]);
    expect(org.memberships).toEqual([]);
    expect(answer.users.map((user) => [user.username, user.undone])).toEqual([
      [
        'jane.qa@acme.com.uat',
        [
          { what: 'group', name: 'QA_Team', type: 'Regular', to: 'removed' },
          { what: 'group', name: 'QA_Queue', type: 'Queue', to: 'removed' },
          { what: 'permissionSet', name: 'QA_Tools', to: 'removed' },
          { what: 'frozen', from: false, to: true },
        ],
      ],
      [
        'paul.qa@acme.com.uat',
        [
          { what: 'active', from: true, to: false },
          { what: 'profile', from: 'QA Tester', to: 'Standard Platform User' },
        ],
      ],
      ['erp.integration@acme.com.uat', [{ what: 'frozen', from: true, to: false }]],
    ]);
  });

  it('takes back the set, and says the license the run assigned for it gone with it, as the org takes it back, sending no delete of it', async () => {
    const { org, store } = await applied(acmeLicensedSetup(), [
      { username: 'jane.qa@acme.com', permissionSets: ['Report_Builder'] },
    ]);

    const answer = await remove(org, store);

    // As a scratch org did (03/12): the delete of the license then answered
    // INVALID_CROSS_REFERENCE_KEY, and the removal said partial, exit 3.
    expect(usersRemoveAnswerSchema.parse(answer)).toEqual(answer);
    expect(answer.status).toBe('success');
    expect(org.writes.map((write) => [write.kind, write.object])).toEqual([
      ['destroy', 'PermissionSetAssignment'],
    ]);
    expect(org.assignments).toEqual([]);
    expect(org.licenseAssignments).toEqual([]);
    expect(answer.users[0]?.undone).toEqual([
      { what: 'permissionSet', name: 'Report_Builder', to: 'removed' },
    ]);
    expect(answer.users[0]?.alreadyGone).toEqual([
      { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'removed' },
    ]);
    expect(answer.users[0]?.kept).toBeUndefined();
  });

  it('takes a license whose delete is answered INVALID_CROSS_REFERENCE_KEY for gone only once a read says it is', async () => {
    for (const still of [false, true]) {
      const { org, store } = await applied(acmeLicensedSetup(), [
        { username: 'jane.qa@acme.com', permissionSets: ['Report_Builder'] },
      ]);
      const [seat] = org.licenseAssignments;
      if (!seat) throw new Error('no license assigned');
      // The org's own take-back not seen yet as the sets are read again, then
      // seen gone, or still seen there, as the refused delete is read again.
      const real = usersOrgOf(org.connection);
      let reads = 0;
      const racing = {
        ...real,
        query: async (soql: string) => {
          const rows = await real.query(soql);
          if (!/^SELECT Id FROM PermissionSetLicenseAssign WHERE/.test(soql)) return rows;
          reads += 1;
          return reads === 2 || (reads === 3 && still) ? [{ Id: seat.id }] : rows;
        },
      };

      const answer = await removeUsersRun({
        org: racing,
        organization: ORG,
        store,
        run: 1,
        now: () => NOW,
      });

      expect(org.writes.map((write) => write.object)).toEqual([
        'PermissionSetAssignment',
        'PermissionSetLicenseAssign',
      ]);
      expect(reads).toBe(3);
      if (still) {
        expect(answer.status).toBe('partial');
        expect(answer.users[0]?.alreadyGone).toBeUndefined();
        expect(answer.users[0]?.kept).toEqual([
          {
            change: { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'removed' },
            why: 'the org refused it: INVALID_CROSS_REFERENCE_KEY invalid cross reference id',
          },
        ]);
      } else {
        expect(answer.status).toBe('success');
        expect(answer.users[0]?.alreadyGone).toEqual([
          { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'removed' },
        ]);
        expect(answer.users[0]?.kept).toBeUndefined();
      }
    }
  });

  it('never takes back a permission set license the user held before the run', async () => {
    // jane held the console license and a set that needs it: the org keeps
    // the license as the run's other set goes, and the removal sends nothing
    // for it.
    const { org, store } = await applied(
      acmeLicensedSetup({
        licenseAssignments: [
          {
            id: '2LA000000000001AAA',
            assigneeId: ACME.users.jane,
            permissionSetLicenseId: ACME.permissionSetLicenses.console,
          },
        ],
        assignments: [
          {
            id: '0Pa000000000009AAA',
            assigneeId: ACME.users.jane,
            permissionSetId: '0PS000000000004AAA',
          },
        ],
      }),
      [{ username: 'jane.qa@acme.com', permissionSets: ['Console_Reports', 'Console_Tools'] }],
    );

    const answer = await remove(org, store);

    expect(answer.status).toBe('success');
    expect(org.writes.map((write) => write.object)).toEqual(['PermissionSetAssignment']);
    expect(org.licenseAssignments.map((seat) => seat.id)).toEqual(['2LA000000000001AAA']);
    expect(answer.users[0]?.alreadyGone).toBeUndefined();
  });

  it('never puts an address asked back under .invalid again, and deletes no user', async () => {
    const { org, store } = await applied();
    org.confirmAddress(ACME.users.jane);

    await remove(org, store);

    expect(userIn(org, ACME.users.jane).email).toBe('jane.qa@acme.com');
    expect(org.writes.some((write) => write.rows.some((row) => 'Email' in row))).toBe(false);
    expect(org.writes.some((write) => write.kind === 'destroy' && write.object === 'User')).toBe(
      false,
    );
    expect(org.users).toHaveLength(4);
  });

  it('never touches an access the user held before the run', async () => {
    const { org, store } = await applied(
      acmeSetup({
        assignments: [
          {
            id: '0Pa000000000101AAA',
            assigneeId: ACME.users.jane,
            permissionSetId: ACME.permissionSets.qaTools,
          },
        ],
        memberships: [
          { id: '011000000000101AAA', groupId: ACME.groups.qaTeam, userId: ACME.users.jane },
        ],
      }),
    );

    await remove(org, store);

    expect(org.assignments.map((a) => a.id)).toEqual(['0Pa000000000101AAA']);
    expect(org.memberships.map((m) => m.id)).toEqual(['011000000000101AAA']);
  });

  it('says nothing to do for what someone already put back, or took away, since', async () => {
    const { org, store } = await applied();
    userIn(org, ACME.users.jane).frozen = true;
    org.assignments.splice(0);

    const answer = await remove(org, store);

    expect(answer.status).toBe('success');
    expect(answer.users[0].undone).toEqual([
      { what: 'group', name: 'QA_Team', type: 'Regular', to: 'removed' },
      { what: 'group', name: 'QA_Queue', type: 'Queue', to: 'removed' },
    ]);
    expect(answer.users[0].kept).toBeUndefined();
    expect(org.writes.some((write) => write.object === 'PermissionSetAssignment')).toBe(false);
    expect(
      org.writes.some(
        (write) =>
          write.object === 'UserLogin' && write.rows.some((row) => row['Id'] === ACME.logins.jane),
      ),
    ).toBe(false);
  });

  it('keeps a profile someone changed since, unless --include-changed', async () => {
    const changed = async () => {
      const { org, store } = await applied();
      userIn(org, ACME.users.paul).profileId = ACME.profiles.standard;
      return { org, store };
    };

    const kept = await changed();
    const keptAnswer = await remove(kept.org, kept.store);
    const forced = await changed();
    const forcedAnswer = await remove(forced.org, forced.store, { includeChanged: true });

    expect(keptAnswer.status).toBe('partial');
    expect(keptAnswer.users[1].kept).toEqual([
      {
        change: { what: 'profile', from: 'Standard User', to: 'Standard Platform User' },
        why:
          'its profile was changed since the run, to Standard User: --include-changed puts ' +
          'Standard Platform User back',
      },
    ]);
    expect(userIn(kept.org, ACME.users.paul).profileId).toBe(ACME.profiles.standard);
    expect(forcedAnswer.users[1].undone).toContainEqual({
      what: 'profile',
      from: 'Standard User',
      to: 'Standard Platform User',
    });
    expect(userIn(forced.org, ACME.users.paul).profileId).toBe(ACME.profiles.platform);
  });

  describe('while someone else writes to the user', () => {
    const ORG_BEGAN = Date.parse('2026-11-20T08:14:00.000Z');

    /** The testers' run, and what `change` does to paul in the org as his profile is on its way back. */
    async function changedOnItsWay(change: (org: UsersTestOrg) => void, users = TESTERS) {
      const began = monotonicNow();
      let armed: UsersTestOrg | undefined;
      const { org, store } = await applied(
        {
          ...acmeSetup(),
          now: () => new Date(ORG_BEGAN + (monotonicNow() - began)),
          refuse: ({ kind, object, row }) => {
            if (armed && kind === 'update' && object === 'User' && row['ProfileId']) {
              const at = armed;
              armed = undefined;
              const second = new Date(ORG_BEGAN + (monotonicNow() - began)).toISOString();
              at.stamps.set(ACME.users.paul, `${second.slice(0, 19)}.000+0000`);
              change(at);
            }
            return undefined;
          },
        },
        users,
      );
      armed = org;
      return { org, store };
    }

    const profilesSent = (org: UsersTestOrg): unknown[] =>
      org.writes.flatMap(({ object, rows }) =>
        object === 'User' ? rows.flatMap((row) => (row['ProfileId'] ? [row['Id']] : [])) : [],
      );

    it('keeps the profile a colleague gives between its read and its write, and names it as one changed since', async () => {
      const { org, store } = await changedOnItsWay((at) => {
        userIn(at, ACME.users.paul).profileId = ACME.profiles.standard;
      });

      const answer = await remove(org, store);

      expect(userIn(org, ACME.users.paul).profileId).toBe(ACME.profiles.standard);
      expect(answer.status).toBe('partial');
      expect(answer.users[1].kept).toEqual([
        {
          change: { what: 'profile', from: 'Standard User', to: 'Standard Platform User' },
          why: expect.stringContaining('changed since the run, to Standard User') as string,
        },
      ]);
      expect(profilesSent(org)).toEqual([ACME.users.paul]);
    });

    it('gives the profile back over it once told to', async () => {
      const { org, store } = await changedOnItsWay((at) => {
        userIn(at, ACME.users.paul).profileId = ACME.profiles.standard;
      });

      const answer = await remove(org, store, { includeChanged: true });

      expect(answer.status).toBe('success');
      expect(userIn(org, ACME.users.paul).profileId).toBe(ACME.profiles.platform);
    });

    it('gives it back to a user something else was changed of, sent again', async () => {
      const { org, store } = await changedOnItsWay(() => undefined);

      const answer = await remove(org, store);

      expect(answer.status).toBe('success');
      expect(userIn(org, ACME.users.paul).profileId).toBe(ACME.profiles.platform);
      expect(profilesSent(org)).toEqual([ACME.users.paul, ACME.users.paul]);
    });

    /** The org, answering the profile's update in place of `answer`, the read of a user again of `read`. */
    function answering(
      org: UsersTestOrg,
      by: { update?: (rows: Array<Record<string, unknown>>) => unknown; read?: () => unknown },
    ): UsersTestOrg {
      const { sobject, query } = org.connection;
      const connection = {
        ...org.connection,
        query: async (soql: string) => {
          if (by.read && soql.startsWith('SELECT Id, ProfileId, LastModifiedDate')) by.read();
          return query(soql);
        },
        sobject: (name: string) => {
          const real = sobject(name) as unknown as { update: (...sent: unknown[]) => unknown };
          return {
            ...real,
            update: async (rows: Array<Record<string, unknown>>, options?: unknown) =>
              by.update && rows.some((row) => row['ProfileId'])
                ? by.update(rows)
                : real.update(rows, options),
          };
        },
      };
      return { ...org, connection: connection as unknown as UsersTestOrg['connection'] };
    }

    const CHANGED = {
      success: false,
      errors: [{ statusCode: 'ENTITY_FAILED_IFLASTMODIFIED_ON_UPDATE', message: 'changed' }],
    };

    it('says in the org’s own words why it would not take the profile at the last try', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
      vi.setTimerTickMode('nextTimerAsync');
      try {
        const { org, store } = await changedOnItsWay(() => undefined);
        let sent = 0;
        const refusing = answering(org, {
          update: (rows) => {
            if (++sent < 3) return rows.map(() => CHANGED);
            throw Object.assign(new Error('An unexpected error occurred. Id 42'), {
              errorCode: 'UNKNOWN_EXCEPTION',
            });
          },
        });

        const answer = await remove(refusing, store);

        // The first read again, the second it was dated in not over: three calls of the four reads.
        expect(sent).toBe(3);
        expect(answer.users[1].kept).toEqual([
          {
            change: { what: 'profile', from: 'QA Tester', to: 'Standard Platform User' },
            why: 'the org refused it: UNKNOWN_EXCEPTION: An unexpected error occurred. Id 42',
          },
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('says a user changed on the way that could not be read again, its profile as it is', async () => {
      const { org, store } = await changedOnItsWay(() => undefined);
      const unread = answering(org, {
        update: (rows) => rows.map(() => CHANGED),
        read: () => {
          throw new Error('Your query request was running for too long.');
        },
      });

      const answer = await remove(unread, store);

      expect(answer.users[1].kept).toEqual([
        {
          change: { what: 'profile', from: 'QA Tester', to: 'Standard Platform User' },
          why:
            'it was changed as its profile was given back, and could not be read again: ' +
            'Your query request was running for too long.',
        },
      ]);
      const run = await store.read(ACME.organizationId, 1);
      expect(run?.removals?.at(-1)?.codes).toEqual(['NOT_READ_AGAIN']);
    });

    it('reads a user nobody changed no more than once, and writes it once', async () => {
      const { org, store } = await changedOnItsWay(
        () => undefined,
        [{ username: 'erp.integration@acme.com', profile: 'QA Tester' }],
      );
      // Changed by the run long before its removal.
      org.stamps.set(ACME.users.erp, '2026-11-20T08:10:00.000+0000');
      org.queries.splice(0);

      const answer = await remove(org, store);

      expect(answer.status).toBe('success');
      expect(profilesSent(org)).toEqual([ACME.users.erp]);
      expect(org.queries.filter((soql) => / FROM User /.test(soql))).toHaveLength(1);
    });
  });

  it('names a user the org will not put back, in its code and words, and keeps it for another removal', async () => {
    const { org, store } = await applied();
    // A license taken since: erp's unfreeze passes, paul's deactivation is refused.
    const refusing = usersTestOrg({
      ...acmeSetup(),
      users: org.users,
      assignments: org.assignments,
      memberships: org.memberships,
      refuse: ({ object, row }) =>
        object === 'User' && row['IsActive'] === false
          ? { code: 'CANNOT_DEACTIVATE_USER', message: 'This user owns a queue’s records.' }
          : undefined,
    });

    const answer = await remove(refusing, store);

    expect(answer.status).toBe('partial');
    expect(answer.users[1].kept).toEqual([
      {
        change: { what: 'active', from: true, to: false },
        why: 'the org refused it: CANNOT_DEACTIVATE_USER This user owns a queue’s records.',
      },
    ]);
    const again = await remove(usersTestOrg({ ...acmeSetup(), users: refusing.users }), store);
    expect(again.users[1].undone).toContainEqual({ what: 'active', from: true, to: false });
  });

  it('never says refused what a call took back whose answer never came back, and finds it gone the next time', async () => {
    const { org, store } = await applied();
    const { sobject } = org.connection;
    const cut = ((name: string) => {
      const real = sobject(name) as unknown as {
        destroy: (...sent: unknown[]) => Promise<unknown>;
      };
      if (name !== 'PermissionSetAssignment') return real;
      return {
        ...real,
        destroy: async (...sent: unknown[]) => {
          await real.destroy(...sent);
          throw new Error('socket hang up');
        },
      };
    }) as unknown as typeof sobject;

    const answer = await remove({ ...org, connection: { ...org.connection, sobject: cut } }, store);

    expect(org.assignments).toEqual([]);
    expect(answer.status).toBe('partial');
    expect(answer.users[0].kept).toEqual([
      {
        change: { what: 'permissionSet', name: 'QA_Tools', to: 'removed' },
        why:
          'REQUEST_FAILED socket hang up — the call was out and its answer never came back: the ' +
          'org may have done it all the same, which a removal of the run reads',
      },
    ]);
    expect((await remove(org, store)).status).toBe('success');
  });

  it('keeps the user connected rather than lock it out', async () => {
    const setup = acmeSetup();
    const org = usersTestOrg({
      ...setup,
      users: setup.users.map((user) =>
        user.id === ACME.users.admin ? { ...user, frozen: true } : user,
      ),
    });
    const store = storeOf();
    const outcome = await applyUsers({
      org: usersOrgOf(org.connection),
      organization: ORG,
      users: [{ username: 'admin@acme.com.uat', frozen: false }],
      store,
      now: () => NOW,
    });
    if (outcome.kind !== 'applied') throw new Error('refused');

    const answer = await remove(org, store);

    expect(answer.users[0].kept).toEqual([
      {
        change: { what: 'frozen', from: false, to: true },
        why: 'admin@acme.com.uat is the user connected: SandForge would lock itself out; connect as another to put it back',
      },
    ]);
    expect(userIn(org, ACME.users.admin).frozen).toBe(false);
  });

  it('refuses a run this machine does not keep for this org, writing nothing', async () => {
    const { org, store } = await applied();

    const answer = await remove(org, store, { run: 7 });

    expect(answer).toMatchObject({ status: 'failure', users: [] });
    expect(answer.refusals).toEqual([
      {
        code: 'USERS_RUN_NOT_FOUND',
        message:
          'run 7: this machine keeps no run of that number for this org, whose Organization Id ' +
          `is ${ACME.organizationId}: a sandbox refreshed since answers another, and what its ` +
          'runs set up was deleted by the refresh',
      },
    ]);
    expect(org.writes).toEqual([]);
  });

  it('refuses a run still writing, reading no user and writing nothing, and takes it back once its process is gone', async () => {
    const { org, store } = await applied();
    const done = await store.read(ACME.organizationId, 1);
    if (!done) throw new Error('no run');
    const { run } = await store.begin(ACME.organizationId, {
      status: 'running',
      startedAt: done.startedAt,
      emailsToPeople: done.emailsToPeople,
      users: done.users,
    });
    org.queries.splice(0);

    const answer = await remove(org, store, { run });

    expect(usersRemoveAnswerSchema.parse(answer)).toEqual(answer);
    expect(answer).toMatchObject({ status: 'failure', users: [] });
    expect(answer.refusals).toEqual([
      {
        code: 'USERS_RUN_AT_WORK',
        message: `run ${run} is still writing: undo it once it has ended`,
      },
    ]);
    expect(org.writes).toEqual([]);
    expect(org.queries).toEqual([]);

    // A run killed holds no lock: what it left is taken back.
    const killed = storeOf();
    cpSync(store.root, killed.root, { recursive: true, filter: (from) => !/\.lock$/.test(from) });
    const after = await remove(org, killed, { run });
    expect(after.refusals).toBeUndefined();
    expect(org.assignments).toEqual([]);
  });

  it('takes back, in the process that ran it, what a run that failed part way had set up', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = storeOf();
    const { query } = org.connection;
    // The connection drops as the memberships are read again, the permission set assigned.
    const dropping = ((soql: string) =>
      org.assignments.length > 0 && soql.includes('FROM GroupMember')
        ? Promise.reject(new Error('socket hang up'))
        : query(soql)) as unknown as typeof query;
    const stopped = await applyUsers({
      org: usersOrgOf({ ...org.connection, query: dropping }),
      organization: ORG,
      users: TESTERS,
      store,
      acceptUserEmails: true,
      now: () => NOW,
    });
    expect(stopped).toMatchObject({ kind: 'applied', answer: { status: 'partial', run: 1 } });
    expect(org.assignments).toHaveLength(1);

    const kept = await store.readNow(ACME.organizationId, 1);
    expect(kept).toMatchObject({
      atWork: false,
      record: { status: 'partial', endedAt: NOW.toISOString() },
    });
    expect(kept?.record.users[0]?.accesses.map((access) => access.name)).toEqual(['QA_Tools']);

    const answer = await remove(org, store);
    expect(answer.refusals).toBeUndefined();
    expect(answer.status).toBe('success');
    expect(org.assignments).toEqual([]);
    expect(userIn(org, ACME.users.jane).frozen).toBe(true);
    expect(userIn(org, ACME.users.paul).isActive).toBe(false);
  });

  it('answers what it took back when the run’s file could not say so, partial, and finds nothing left the next time', async () => {
    const { org, store } = await applied();
    const write = store.write.bind(store);
    store.write = () => Promise.reject(new Error('ENOSPC: no space left on device, write'));
    const answer = await remove(org, store);

    expect(usersRemoveAnswerSchema.parse(answer)).toEqual(answer);
    expect(answer).toMatchObject({
      status: 'partial',
      notKept: 'ENOSPC: no space left on device, write',
    });
    expect(answer.users.flatMap((user) => user.undone).length).toBeGreaterThan(0);
    expect(org.assignments).toEqual([]);

    store.write = write;
    const again = await remove(org, store);
    expect(again.status).toBe('success');
    expect(again.notKept).toBeUndefined();
    expect((await store.read(ACME.organizationId, 1))?.removals).toHaveLength(1);
  });

  it('refuses a run another replaced, naming the one that holds what it set up', async () => {
    const { org, store } = await applied();
    const replaced = await store.read(ACME.organizationId, 1);
    if (!replaced) throw new Error('no run');
    const outcome = await applyUsers({
      org: usersOrgOf(org.connection),
      organization: ORG,
      users: TESTERS,
      store,
      previous: replaced,
      acceptUserEmails: true,
      now: () => NOW,
    });
    if (outcome.kind !== 'applied') throw new Error('refused');
    org.writes.splice(0);

    const answer = await remove(org, store, { run: 1 });

    expect(answer.refusals).toEqual([
      {
        code: 'USERS_RUN_REPLACED',
        message: 'run 1 was replaced by run 2, which holds what it set up: undo run 2',
      },
    ]);
    expect(org.writes).toEqual([]);
  });

  it('refuses when the connection may not manage users, writing nothing', async () => {
    const { org, store } = await applied();
    const withoutRight = usersTestOrg({
      ...acmeSetup({ manageUsers: false }),
      users: org.users,
      assignments: org.assignments,
      memberships: org.memberships,
    });

    const answer = await remove(withoutRight, store);

    expect(answer.refusals?.map((refusal) => refusal.code)).toEqual(['USERS_NO_RIGHT']);
    expect(withoutRight.writes).toEqual([]);
  });

  it('journals each removal in the run’s file, codes and counts only', async () => {
    const { org, store } = await applied();

    await remove(org, store);

    expect((await store.read(ACME.organizationId, 1))?.removals).toEqual([
      { at: NOW.toISOString(), status: 'success', undone: 7, kept: 0, codes: [] },
    ]);
  });
});
