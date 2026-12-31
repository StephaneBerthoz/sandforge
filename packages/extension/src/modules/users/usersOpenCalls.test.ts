import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import {
  actNote,
  usersPlanAnswerSchema,
  usersRemoveAnswerSchema,
  type UsersConfigUser,
} from '@sandforge/shared';

import { SasPathGuard, findRepoRoot } from '../frozendataset/SasPathGuard.js';
import { applyUsers, planUsersIn } from './usersApply.js';
import { openCallsNotes, openCallsSaid, readOpenCalls } from './usersOpenCalls.js';
import { ACME, acmeSetup, usersTestOrg, type UsersTestOrg } from './usersOrg.fixtures.js';
import { usersOrgOf, type UsersOrg } from './usersOrg.js';
import { removeUsersRun } from './usersRemoval.js';
import { UsersRunStore } from './usersRunStore.js';

/*
 * A run of `sandforge users` cut during a call. Killed as it gave ten
 * permission sets, the run left the ten in the org and a file that named
 * none of them: its removal said success, nothing put back, exit 0. The file
 * names each call before it goes, and a removal reads in the org what the
 * call the run was cut in came to.
 */

const NOW = new Date('2026-11-20T08:14:00.000Z');
/** Past the time the org may still work on a call that went at {@link NOW}. */
const LATER = new Date('2026-11-20T09:30:00.000Z');

const ORG = {
  organizationId: ACME.organizationId,
  kind: 'sandbox' as const,
  alias: 'uat',
  username: 'admin@acme.com.uat',
};

const TESTERS: UsersConfigUser[] = [
  {
    username: 'jane.qa@acme.com',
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
  const root = mkdtempSync(join(tmpdir(), 'sandforge-users-cut-'));
  dirs.push(root);
  return new UsersRunStore({ root, guard: new SasPathGuard(findRepoRoot(process.cwd())) });
}

type Call = { kind: 'create' | 'update'; object: string };

/**
 * What a run killed during the call `cut` picks leaves: its file, no lock
 * beside it, and the org as the call left it — done by it, or never reached.
 */
async function killedDuring(
  org: UsersTestOrg,
  cut: (call: Call) => boolean,
  arrived: 'done by the org' | 'never arrived',
  users: UsersConfigUser[] = TESTERS,
): Promise<UsersRunStore> {
  const store = storeOf();
  const killed = storeOf();
  const real = usersOrgOf(org.connection);
  await new Promise<void>((resolve, reject) => {
    const stopsAt =
      <R extends unknown[]>(
        kind: Call['kind'],
        send: (object: never, ...rest: R) => Promise<unknown>,
      ) =>
      async (object: string, ...rest: R) => {
        if (!cut({ kind, object })) return send(object as never, ...rest);
        if (arrived === 'done by the org') await send(object as never, ...rest);
        cpSync(store.root, killed.root, {
          recursive: true,
          filter: (from) => !/\.lock$/.test(from),
        });
        resolve();
        // The process is gone: nothing answers it.
        return new Promise<never>(() => undefined);
      };
    applyUsers({
      org: {
        ...real,
        create: stopsAt('create', real.create) as UsersOrg['create'],
        update: stopsAt('update', real.update) as UsersOrg['update'],
      },
      organization: ORG,
      users,
      store,
      acceptUserEmails: true,
      now: () => NOW,
    }).then(() => reject(new Error('the run was never cut')), reject);
  });
  org.writes.splice(0);
  return killed;
}

function remove(org: UsersTestOrg, store: UsersRunStore, now: Date = NOW, port?: UsersOrg) {
  return removeUsersRun({
    org: port ?? usersOrgOf(org.connection),
    organization: ORG,
    store,
    run: 1,
    now: () => now,
  });
}

function userIn(org: UsersTestOrg, id: string) {
  const user = org.users.find((each) => each.id === id);
  if (!user) throw new Error(`no user ${id}`);
  return user;
}

const givesSets = (call: Call): boolean => call.object === 'PermissionSetAssignment';

describe('the removal of a run killed during a call', () => {
  it('takes back the permission set the org gave in the call the run was killed in', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'done by the org');
    expect(org.assignments).toHaveLength(1);

    const answer = await remove(org, store);

    expect(usersRemoveAnswerSchema.parse(answer)).toEqual(answer);
    expect(org.assignments).toEqual([]);
    expect(answer.status).toBe('success');
    expect(answer.users[0]?.undone).toContainEqual({
      what: 'permissionSet',
      name: 'QA_Tools',
      to: 'removed',
    });
    expect(answer.cutShort).toBe(
      'run 1 never read the answer of a call that had 1 change(s) to make: 1 of them read in the ' +
        "org, and taken as the run's",
    );
    const after = await remove(org, store);
    expect(after.cutShort).toBeUndefined();
    expect(after.status).toBe('success');
  });

  it('takes back the groups and the queue given in the call it was killed in', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(
      org,
      (call) => call.object === 'GroupMember',
      'done by the org',
    );
    expect(org.memberships).toHaveLength(2);

    const answer = await remove(org, store);

    expect(answer.status).toBe('success');
    expect(org.memberships).toEqual([]);
    expect(org.assignments).toEqual([]);
  });

  it('puts back the freeze, the activation and the profile set in the call it was killed in', async () => {
    const cuts: Array<[string, (call: Call) => boolean]> = [
      ['UserLogin', (call) => call.object === 'UserLogin'],
      ['User', (call) => call.object === 'User'],
    ];
    for (const [, cut] of cuts) {
      const org = usersTestOrg(acmeSetup());
      const before = org.users.map((user) => ({ ...user, frozen: user.frozen === true }));
      const store = await killedDuring(org, cut, 'done by the org');
      expect(org.users.map((user) => ({ ...user, frozen: user.frozen === true }))).not.toEqual(
        before,
      );

      const answer = await remove(org, store);

      expect(answer.status).toBe('success');
      expect(org.users.map((user) => ({ ...user, frozen: user.frozen === true }))).toEqual(before);
    }
  });

  it('says a call that may still be under way in the org cannot be told, partial, and settles it once its time is past', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'never arrived');

    const early = await remove(org, store);

    expect(usersRemoveAnswerSchema.parse(early)).toEqual(early);
    expect(early.status).toBe('partial');
    expect(early.users[0]?.kept).toEqual([
      {
        change: { what: 'permissionSet', name: 'QA_Tools', to: 'removed' },
        why:
          'run 1 was stopped as it wrote it; the org does not hold it, and may still be at it ' +
          'until 2026-11-20T08:24:00.000Z: a removal after that reads it again',
      },
    ]);
    // The org did it after all, once the first removal had read.
    await usersOrgOf(org.connection).create('PermissionSetAssignment', [
      { AssigneeId: ACME.users.jane, PermissionSetId: ACME.permissionSets.qaTools },
    ]);

    const late = await remove(org, store, LATER);

    expect(late.status).toBe('success');
    expect(org.assignments).toEqual([]);
  });

  it('is a success once the time of a call the org never took is past', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'never arrived');

    const answer = await remove(org, store, LATER);

    expect(answer.status).toBe('success');
    expect(answer.users[0]?.kept).toBeUndefined();
    expect(answer.cutShort).toContain('0 of them read in the org');
  });

  it('never takes back an access the org dates from another time, and names it once', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'done by the org');
    const [assignment] = org.assignments;
    if (!assignment) throw new Error('nothing given');
    org.stamps.set(assignment.id, '2026-11-20T09:20:00.000+0000');

    const answer = await remove(org, store, LATER);

    expect(answer.status).toBe('partial');
    expect(org.assignments).toHaveLength(1);
    expect(answer.users[0]?.kept?.[0]?.why).toBe(
      'run 1 was stopped as it gave it, and the org dates it 2026-11-20T09:20:00.000+0000, not ' +
        'from that call: take it back in Setup if nobody else gave it',
    );
    expect((await remove(org, store, LATER)).status).toBe('success');
  });

  it('names what the org would not say, partial, and reads it again at the next removal', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'done by the org');
    const real = usersOrgOf(org.connection);
    const deaf: UsersOrg = {
      ...real,
      query: (soql) =>
        soql.includes('SystemModstamp')
          ? Promise.reject(new Error('No such column SystemModstamp'))
          : real.query(soql),
    };

    const answer = await remove(org, store, LATER, deaf);

    expect(answer.status).toBe('partial');
    expect(org.assignments).toHaveLength(1);
    expect(answer.users[0]?.kept?.[0]?.why).toContain('No such column SystemModstamp');
    expect((await remove(org, store, LATER)).status).toBe('success');
    expect(org.assignments).toEqual([]);
  });

  it('says it cannot tell what a run of an earlier version was giving as it was killed, partial, once', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'done by the org');
    const kept = await store.read(ACME.organizationId, 1);
    if (!kept) throw new Error('no run');
    const { openCalls, ...before } = kept;
    expect(openCalls).toHaveLength(1);
    await store.write(before);

    const answer = await remove(org, store);

    expect(answer.status).toBe('partial');
    expect(answer.cutShort).toMatch(/^run 1 never ended, and its file, kept by a version before 1/);
    expect(answer.cutShort).toContain('jane.qa@acme.com.uat');
    expect(org.assignments).toHaveLength(1);
    expect((await remove(org, store)).status).toBe('success');
  });
});

describe('a run whose connection dropped during a call', () => {
  it('goes on, its file still naming the call, and its removal takes back what the org did of it', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = storeOf();
    const { sobject } = org.connection;
    // The org did it, and its answer never came back.
    const dropping = ((object: string) => {
      const real = sobject(object);
      if (object !== 'PermissionSetAssignment') return real;
      return {
        ...real,
        create: async (rows: never, options: never) => {
          await (real.create as unknown as (r: never, o: never) => Promise<unknown>)(rows, options);
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        },
      };
    }) as unknown as typeof sobject;

    const outcome = await applyUsers({
      org: usersOrgOf({ ...org.connection, sobject: dropping }),
      organization: ORG,
      users: TESTERS,
      store,
      acceptUserEmails: true,
      now: () => NOW,
    });

    if (outcome.kind !== 'applied') throw new Error('refused');
    expect(outcome.answer.status).toBe('partial');
    expect(outcome.answer.users[0]?.refused?.[0]?.message).toContain('its answer never came back');
    expect((await store.read(ACME.organizationId, 1))?.openCalls).toMatchObject([
      { gives: [{ what: 'permissionSet', name: 'QA_Tools' }] },
    ]);
    expect(org.assignments).toHaveLength(1);

    expect((await remove(org, store)).status).toBe('success');
    expect(org.assignments).toEqual([]);
    expect(userIn(org, ACME.users.jane).frozen).toBe(true);
  });
});

describe('a run whose file the disk refuses', () => {
  it('sends no call its file could not name, and leaves none open', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = storeOf();
    const write = store.write.bind(store);
    let full = false;
    store.write = async (record) => {
      full ||= (record.openCalls ?? []).some((call) => call.gives.length > 0);
      if (full && record.status === 'running') {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }
      return write(record);
    };

    const done = await applyUsers({
      org: usersOrgOf(org.connection),
      organization: ORG,
      users: TESTERS,
      store,
      acceptUserEmails: true,
      now: () => NOW,
    });
    expect(done).toMatchObject({
      kind: 'applied',
      answer: { stopped: { cause: 'runFile', reason: 'ENOSPC: no space left on device' } },
    });

    expect(org.assignments).toEqual([]);
    expect(org.writes.filter((sent) => sent.kind === 'create')).toEqual([]);
    expect((await store.read(ACME.organizationId, 1))?.openCalls).toBeUndefined();
  });
});

describe('a run that replaces one killed during a call', () => {
  it('holds what the org gave in that call, takes it back when the file drops it, and says so', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'done by the org');
    const previous = await store.read(ACME.organizationId, 1);
    if (!previous) throw new Error('no run');
    const input = {
      org: usersOrgOf(org.connection),
      organization: ORG,
      users: [{ username: 'jane.qa@acme.com', groups: ['QA_Team'] }],
      previous,
      now: () => LATER,
    };

    const planned = await planUsersIn(input);
    expect(usersPlanAnswerSchema.parse(planned.answer)).toEqual(planned.answer);
    expect(planned.answer.users[0]?.changes).toContainEqual({
      what: 'permissionSet',
      name: 'QA_Tools',
      to: 'removed',
    });
    const outcome = await applyUsers({ ...input, store });
    expect(outcome.kind).toBe('applied');
    expect(org.assignments).toEqual([]);
  });

  it('keeps the call open in its own file while nobody can tell what came of it', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'never arrived');
    const previous = await store.read(ACME.organizationId, 1);
    if (!previous) throw new Error('no run');

    const outcome = await applyUsers({
      org: usersOrgOf(org.connection),
      organization: ORG,
      users: [{ username: 'jane.qa@acme.com', groups: ['QA_Team'] }],
      previous,
      store,
      now: () => NOW,
    });

    if (outcome.kind !== 'applied') throw new Error('refused');
    expect(outcome.record.openCalls).toMatchObject([{ gives: [{ name: 'QA_Tools' }] }]);
  });
});

describe('the removal of a run that replaced one killed during a call', () => {
  /** Paul alone: neither user a call of the first run was cut at. */
  const PAUL = TESTERS.filter(({ username }) => username === 'paul.qa@acme.com');

  /** Replace the run `store` holds by one whose file names `users`, written through `port`. */
  async function replaced(
    org: UsersTestOrg,
    store: UsersRunStore,
    port: UsersOrg = usersOrgOf(org.connection),
    users: UsersConfigUser[] = PAUL,
  ) {
    const previous = await store.read(ACME.organizationId, 1);
    if (!previous) throw new Error('no run');
    const outcome = await applyUsers({
      org: port,
      organization: ORG,
      users,
      previous,
      store,
      acceptUserEmails: true,
      now: () => NOW,
    });
    if (outcome.kind !== 'applied') throw new Error('refused');
    return outcome.record;
  }

  function removeTheSecond(org: UsersTestOrg, store: UsersRunStore, now: Date) {
    return removeUsersRun({
      org: usersOrgOf(org.connection),
      organization: ORG,
      store,
      run: 2,
      now: () => now,
    });
  }

  /** The org, deaf to when an access is dated. */
  function undated(org: UsersTestOrg): UsersOrg {
    const real = usersOrgOf(org.connection);
    return {
      ...real,
      query: (soql) =>
        soql.includes('SystemModstamp')
          ? Promise.reject(new Error('No such column SystemModstamp'))
          : real.query(soql),
    };
  }

  it('takes back what the org gave a user the file dropped, once the second run had read it', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'never arrived');
    const record = await replaced(org, store);
    expect(record.openCalls).toMatchObject([{ gives: [{ userId: ACME.users.jane }] }]);
    // The org commits the call of the first run only now.
    await usersOrgOf(org.connection).create('PermissionSetAssignment', [
      { AssigneeId: ACME.users.jane, PermissionSetId: ACME.permissionSets.qaTools },
    ]);

    const answer = await removeTheSecond(org, store, LATER);

    expect(usersRemoveAnswerSchema.parse(answer)).toEqual(answer);
    expect(org.assignments).toEqual([]);
    expect(answer.status).toBe('success');
    expect(answer.users.map((user) => user.userId)).toContain(ACME.users.jane);
    expect(answer.cutShort).toBe(
      'run 1 never read the answer of a call that had 1 change(s) to make: 1 of them read in the ' +
        "org, and taken as the run's",
    );
  });

  it.each([
    ['dropped', PAUL],
    ['still names', TESTERS],
  ])(
    'takes back what the org had given a user the file %s, and would not date as the second run read it',
    async (_what, users) => {
      const org = usersTestOrg(acmeSetup());
      const store = await killedDuring(org, givesSets, 'done by the org');
      await replaced(org, store, undated(org), users);
      expect(org.assignments).toHaveLength(1);

      const answer = await removeTheSecond(org, store, LATER);

      expect(org.assignments).toEqual([]);
      expect(answer.status).toBe('success');
      expect(answer.cutShort).toContain('1 of them read in the org');
    },
  );

  it('puts back what the call set of the user, and names it, partial, while nobody can tell', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, (call) => call.object === 'UserLogin', 'never arrived');
    const record = await replaced(org, store);
    const cut = record.openCalls?.flatMap((call) => call.sets.map((set) => set.userId));
    expect(cut).toContain(ACME.users.erp);

    const early = await removeTheSecond(org, store, NOW);
    expect(early.status).toBe('partial');
    const erp = early.users.find((user) => user.userId === ACME.users.erp);
    expect(erp?.kept?.[0]?.why).toMatch(/^run 1 was stopped as it wrote it; the org does not/);

    userIn(org, ACME.users.erp).frozen = true;
    const late = await removeTheSecond(org, store, LATER);
    expect(late.status).toBe('success');
    expect(userIn(org, ACME.users.erp).frozen).not.toBe(true);
  });

  it('names a user the file holds nothing of, partial, whom a call was to change', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'done by the org');
    const kept = await store.read(ACME.organizationId, 1);
    if (!kept) throw new Error('no run');
    await store.write({
      ...kept,
      users: kept.users.filter((user) => user.applied.userId !== ACME.users.jane),
    });

    const answer = await remove(org, store, LATER);

    expect(answer.status).toBe('partial');
    expect(answer.cutShort).toContain(
      `the file of run 1 holds nothing of ${ACME.users.jane}, whom such a call was to change: ` +
        'look in Setup at QA_Tools',
    );
    expect(org.assignments).toHaveLength(1);
  });

  it('lets go of a user the file dropped once what the call gave it was read and taken back', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'done by the org');
    const record = await replaced(org, store);

    expect(org.assignments).toEqual([]);
    expect(record.openCalls).toBeUndefined();
    expect(record.users.map((user) => user.applied.userId)).toEqual([ACME.users.paul]);
  });
});

describe('what a plan says of the calls of the run it replaces', () => {
  it('names what was read and what nobody can tell, and nothing of a run every call of which was answered', async () => {
    const org = usersTestOrg(acmeSetup());
    const store = await killedDuring(org, givesSets, 'never arrived');
    const record = await store.read(ACME.organizationId, 1);
    if (!record) throw new Error('no run');

    const read = await readOpenCalls(usersOrgOf(org.connection), record, NOW);
    const notes = openCallsNotes(read);

    expect(notes).toHaveLength(2);
    // A page words each sentence alone, and knows them all.
    const codes = openCallsSaid(read).map((said) => actNote(said).code);
    expect(codes[0]).toBe('actNotes.users.unanswered');
    expect(new Set(codes.slice(1))).toEqual(new Set(['actNotes.users.stillComing']));
    expect(notes[0]).toContain('0 of them read in the org');
    expect(notes[1]).toContain('jane.qa@acme.com.uat: QA_Tools: run 1 was stopped as it wrote it');
    const answered = { ...record, openCalls: [] };
    org.queries.splice(0);
    const none = await readOpenCalls(usersOrgOf(org.connection), answered, NOW);
    expect(none.record).toBe(answered);
    expect(openCallsNotes(none)).toEqual([]);
    expect(org.queries).toEqual([]);
  });
});
