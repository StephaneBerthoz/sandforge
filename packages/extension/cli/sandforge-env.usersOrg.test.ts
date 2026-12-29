import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

/** What the org runs as records are written, per object: none unless a test says. */
const orgRuns = vi.hoisted(() => ({ objects: [] as Array<{ objectApiName: string }> }));
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read = (_: string, objects: string[]) =>
      Promise.resolve({
        objectsRead: objects,
        objects: orgRuns.objects.filter((object) => objects.includes(object.objectApiName)),
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 2,
      });
  },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { EMAIL_NOT_PERMITTED } from '../src/modules/forge/targetDeliverability.js';
import {
  ACME,
  acmeSetup,
  usersTestOrg,
  type UsersTestOrg,
  type UsersTestOrgSetup,
} from '../src/modules/users/usersOrg.fixtures.js';
import type { CommandRunner } from './scriptRunner.js';
import { loadOrg, makeConn, type SfOrg } from './sfSession.js';
import { main } from './sandforge-env.js';
import { main as usersMain } from './sandforge-users.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { stagingRefusal, stagingWords } from '../src/modules/checkpoint/stagingQuestion.js';
import { runnerWithCheckpoints } from './testing/envCheckpointWorld.js';
import { EnvWorld, runInProcess } from './testing/envWorld.js';

/*
 * An environment's users resources on the command line, applied by the real
 * `sandforge users` on its memory org beside the world's records, the
 * checkpoint script in this process: each verb run as a terminal or a CI
 * step runs it, what the org holds read in the org itself.
 */

let dir: string;
/** What the org is made of: its permission sets and groups, which a test renames. */
let orgSetup: UsersTestOrgSetup;
let org: UsersTestOrg;
let world: EnvWorld;
let runner: CommandRunner;
/** Whether the org delivers all email. */
let open = false;
/** The next users apply fails to reach the org, before its run file is begun. */
let failNextApply = false;
/** Every seed run fails before it writes. */
let failSeed = false;
/** Hears each read of the users' objects, and each delete of theirs: a test throws from it. */
let onQuery: (soql: string) => void = () => undefined;
let onDestroy: (object: string) => void = () => undefined;
/** Hears each script the environment runs, before it runs. */
let onScript: (script: string, args: readonly string[]) => void = () => undefined;

const later = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};

/** The users' objects, read in the users org; every other in the world's. */
const USERS =
  /\bFROM (User|UserLogin|Profile|UserLicense|PermissionSet\w*|Group|GroupMember|SetupAuditTrail|UserPermissionAccess)\b/;

type Conn = Record<string, unknown> & {
  query: (soql: string) => Promise<unknown>;
  sobject: (name: string) => unknown;
  request: (request: string | { url: string }) => Promise<unknown>;
};

function orgOf(setup: UsersTestOrgSetup = acmeSetup()): void {
  orgSetup = setup;
  org = usersTestOrg({ ...setup, now: () => new Date() });
  world = new EnvWorld({
    organizationId: ACME.organizationId,
    sandbox: true,
    scratch: true,
    tick: () => later(30_000),
  });
  const base = vi.mocked(makeConn).getMockImplementation();
  if (base === undefined) throw new Error('the world gives no connection');
  vi.mocked(makeConn).mockImplementation((session: SfOrg) => {
    const conn = base(session) as unknown as Conn;
    const users = org.connection;
    return {
      ...conn,
      identity: users.identity,
      query: (soql: string) => {
        if (!USERS.test(soql)) return conn.query(soql);
        onQuery(soql);
        return users.query(soql);
      },
      sobject: (name: string) => {
        if (['Account', 'Contact', 'Asset'].includes(name)) return conn.sobject(name);
        const of = users.sobject(name);
        return {
          create: of.create.bind(of),
          update: of.update.bind(of),
          destroy: (...rows: Parameters<typeof of.destroy>) => {
            onDestroy(name);
            return of.destroy(...rows);
          },
        };
      },
      request: (request: string | { url: string }) => {
        const url = typeof request === 'string' ? request : request.url;
        if (url.startsWith('/tooling/executeAnonymous')) {
          return Promise.resolve({
            compiled: true,
            success: open,
            ...(open ? {} : { exceptionMessage: EMAIL_NOT_PERMITTED }),
          });
        }
        return url.startsWith('/query?q=')
          ? Promise.resolve({ records: [{ PermissionsEmailSingle: true }] })
          : conn.request(request);
      },
    } as unknown as Connection;
  });
  const others = runnerWithCheckpoints(world, {
    locksDir: join(dir, 'locks'),
    tick: () => later(30_000),
  });
  runner = async (script, args, signal, options) => {
    onScript(script, args);
    const seedRun = !args.includes('--dry-run') && !args.includes('--remove');
    if (failSeed && script === 'sandforge-seed' && seedRun) {
      return { code: 1, stdout: '', stderr: 'the seed failed\n' };
    }
    if (script !== 'sandforge-users') return others(script, args, signal, options);
    if (args[0] === 'apply' && failNextApply) {
      failNextApply = false;
      vi.mocked(loadOrg).mockRejectedValueOnce(new Error('ECONNRESET'));
    }
    const ran = await runInProcess(() => usersMain(['node', 'sandforge-users.ts', ...args]));
    later(30_000);
    return ran;
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-18T09:00:00.000Z') });
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-users-org-'));
  mkdirSync(join(dir, 'project', '.git'), { recursive: true });
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  open = false;
  failNextApply = false;
  failSeed = false;
  onQuery = onDestroy = onScript = () => undefined;
  orgRuns.objects = [];
  orgOf();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

/** A verb of `sandforge env` on the org, with `--json`: its exit code and its answer. */
const env = (...args: string[]) => envAsked(undefined, ...args);

/** {@link env}, at a terminal where `typed` answers its question. */
async function envAsked(
  typed: ((question: string) => Promise<string>) | undefined,
  ...args: string[]
): Promise<{ code: number; answer: Record<string, unknown>; said: string }> {
  const ran = await runInProcess(() =>
    main(['node', 'sandforge-env.ts', ...args, '--org', 'TGT', '--json'], {
      ...(typed !== undefined ? { ask: typed } : {}),
      runner,
      journalDir: join(dir, 'journal'),
      locksDir: join(dir, 'locks'),
      onStop: () => () => undefined,
      cwd: join(dir, 'project'),
    }),
  );
  return {
    code: ran.code,
    answer: ran.stdout.trim() === '' ? {} : (JSON.parse(ran.stdout) as Record<string, unknown>),
    said: ran.stderr,
  };
}

/** The file of the environment, written in the project. */
function write(name: string, resources: object, more: object = {}): string {
  const file = join(dir, 'project', `${name}.json`);
  writeFileSync(file, JSON.stringify({ version: 1, name, ...more, resources }));
  return file;
}

const users = (...list: object[]) => ({ kind: 'users', users: list });
const seed = (count: number) => ({
  kind: 'seed',
  seed: 1,
  objects: [
    {
      object: 'Account',
      count,
      fields: [{ fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'Demo' } }],
    },
  ],
});
const user = (id: string) => {
  const found = org.users.find((each) => each.id === id);
  if (found === undefined) throw new Error(`no user ${id}`);
  return found;
};
const sets = (id: string): number => org.assignments.filter((a) => a.assigneeId === id).length;
const PAUL = { username: 'paul.qa@acme.com', active: true, permissionSets: ['QA_Tools'] };
const JANE = { username: 'jane.qa@acme.com', frozen: false };
const ERP = { username: 'erp.integration@acme.com', frozen: true };

describe('destroy --rewind of an environment with users', () => {
  it('puts each user back as it was, which no checkpoint holds, once the org is rewound', async () => {
    const file = write('uat', { testers: users(PAUL, JANE) }, { checkpoint: { before: true } });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    expect(user(ACME.users.paul).isActive).toBe(true);
    expect(user(ACME.users.jane).frozen).toBe(false);

    const gone = await env('destroy', '--file', file, '--rewind', '--yes');

    expect(gone.code).toBe(0);
    expect({
      active: user(ACME.users.paul).isActive,
      sets: sets(ACME.users.paul),
      frozen: user(ACME.users.jane).frozen,
    }).toEqual({ active: false, sets: 0, frozen: true });
  });
});

describe('a users resource kept', () => {
  it('blocks no other resource once the link its last run sent expired, in an org that now delivers all email', async () => {
    const testers = users({ ...JANE, email: 'restore' });
    const first = write('uat', { testers, accounts: seed(1) });
    expect((await env('apply', '--file', first, '--yes', '--accept-user-emails')).code).toBe(0);
    later(80 * 3_600_000);
    open = true;

    const ran = await env('apply', '--file', write('uat', { testers, accounts: seed(2) }), '--yes');

    expect({
      code: ran.code,
      codes: ran.answer['refusalCodes'],
      accounts: world.records('Account').length,
    }).toEqual({ code: 0, codes: undefined, accounts: 2 });
  });

  it('is drift for plan --fail-on-drift once a user was deactivated, though no license is left to set him up again', async () => {
    const file = write('uat', { testers: users(PAUL) });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    user(ACME.users.paul).isActive = false;
    expect((await env('plan', '--file', file, '--fail-on-drift')).code).toBe(3);
    org.users.push({
      id: '005000000000009AAA',
      username: 'new@acme.com.uat',
      email: 'n@acme.com',
      isActive: true,
      profileId: ACME.profiles.platform,
    });

    const planned = await env('plan', '--file', file, '--fail-on-drift');

    expect(planned.code).toBe(3);
    const [testers] = planned.answer['actions'] as Array<{ action: string; why: string }>;
    expect(testers?.action).toBe('drifted');
    expect(testers?.why).toContain('USERS_LICENSE');
    // The plan ends on what refuses the replace, and offers none.
    expect(planned.said).toContain(
      'env apply with --replace testers would be refused now (USERS_LICENSE): do first what its ' +
        'line above names.',
    );
    expect(planned.said).not.toContain('To apply it again');
    expect(planned.said).not.toContain('--replace-drifted');
  });

  it('is not said to hold the environment for plan --fail-on-drift when its users could not be read', async () => {
    const file = write('uat', { testers: users(JANE) });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    expect((await env('plan', '--file', file, '--fail-on-drift')).code).toBe(0);
    // Renamed in the org since: whether she is as the last run left her, nobody read.
    user(ACME.users.jane).username = 'someone.else@acme.com.uat';

    const planned = await env('plan', '--file', file, '--fail-on-drift');

    expect(planned.answer['refusalCodes']).toEqual(['RESOURCE_BLOCKED']);
    expect(planned.code).toBe(3);
    expect((await env('plan', '--file', file)).code).toBe(0);
  });

  it('is not said to hold it either beside a whole org read as the checkpoint after the apply holds it, which holds no access of a user', async () => {
    const file = write('uat', { testers: users(JANE) }, { checkpoint: { after: 'baseline' } });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    expect((await env('plan', '--file', file, '--fail-on-drift')).code).toBe(0);
    user(ACME.users.jane).username = 'someone.else@acme.com.uat';

    const planned = await env('plan', '--file', file, '--fail-on-drift');

    expect(planned.answer['drift']).toMatchObject({ differs: false });
    expect(planned.answer['drift']).not.toHaveProperty('unread');
    expect(planned.code).toBe(3);
  });
});

describe('destroy puts back what the environment changed of a user, and nothing else', () => {
  const QA = { username: 'jane.qa@acme.com', permissionSets: ['QA_Tools'] };

  it('freezes jane again once a later version of the file unfroze her, though the first run never read her freeze', async () => {
    const first = write('uat', { testers: users(QA) });
    expect((await env('apply', '--file', first, '--yes')).code).toBe(0);
    expect(user(ACME.users.jane).frozen).toBe(true);
    const second = write('uat', { testers: users({ ...QA, frozen: false }) });
    expect((await env('apply', '--file', second, '--yes')).code).toBe(0);
    expect(user(ACME.users.jane).frozen).toBe(false);

    expect((await env('destroy', '--file', second, '--yes')).code).toBe(0);

    expect(user(ACME.users.jane).frozen).toBe(true);
  });

  it('leaves jane frozen when a later version of the file asks the freeze she held before', async () => {
    const first = write('uat', { testers: users(QA) });
    expect((await env('apply', '--file', first, '--yes')).code).toBe(0);
    const second = write('uat', { testers: users({ ...QA, frozen: true }) });
    expect((await env('apply', '--file', second, '--yes')).code).toBe(0);

    expect((await env('destroy', '--file', second, '--yes')).code).toBe(0);

    expect(user(ACME.users.jane).frozen).toBe(true);
  });

  it('leaves paul active when an admin activated him and the file then asked it, the environment having written nothing of it', async () => {
    const PAUL_QA = { username: 'paul.qa@acme.com', permissionSets: ['QA_Tools'] };
    const first = write('uat', { testers: users(PAUL_QA) });
    expect((await env('apply', '--file', first, '--yes')).code).toBe(0);
    user(ACME.users.paul).isActive = true;
    const second = write('uat', { testers: users({ ...PAUL_QA, active: true }) });
    const writes = org.writes.length;
    expect((await env('apply', '--file', second, '--yes')).code).toBe(0);
    expect(org.writes.slice(writes)).toEqual([]);

    expect((await env('destroy', '--file', second, '--yes')).code).toBe(0);

    expect(user(ACME.users.paul).isActive).toBe(true);
  });
});

describe('a resource whose kind changes to users', () => {
  it('counts in its plan the records of its former kind the apply takes back first', async () => {
    expect((await env('apply', '--file', write('uat', { data: seed(2) }), '--yes')).code).toBe(0);
    const file = write('uat', { data: users(PAUL) });

    const planned = await env('plan', '--file', file);
    const applied = await env('apply', '--file', file, '--yes');

    const [data] = planned.answer['actions'] as Array<{ action: string; why: string }>;
    expect(data?.action).toBe('replace');
    expect(data?.why).toContain(
      'its kind changed from seed to users: what its runs created is deleted first, Account 2 in the org',
    );
    expect({ code: applied.code, accounts: world.records('Account').length }).toEqual({
      code: 0,
      accounts: 0,
    });
  });
});

describe('output of a users resource', () => {
  it('names the users its last run set up, never one it put back as the file let him go', async () => {
    expect(
      (await env('apply', '--file', write('uat', { testers: users(JANE, PAUL) }), '--yes')).code,
    ).toBe(0);
    const file = write('uat', { testers: users(JANE) });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    expect(user(ACME.users.paul).isActive).toBe(false);

    const output = await env('output', '--file', file);

    const resources = output.answer['resources'] as Record<
      string,
      { users?: Array<{ username: string }> }
    >;
    expect(resources['testers']?.users?.map((u) => u.username)).toEqual(['jane.qa@acme.com.uat']);
  });
});

describe('a users resource taken back while the org runs automation on User', () => {
  const trigger = {
    objectApiName: 'User',
    flows: [],
    triggers: [{ name: 'UserTrigger', events: ['beforeUpdate', 'afterUpdate'] }],
  };

  it('blocks the plan before anything is deleted when the resource leaves the file', async () => {
    orgRuns.objects = [trigger];
    const first = write('uat', {
      testers: { ...users(PAUL), accept: { automation: true } },
      accounts: seed(2),
    });
    expect((await env('apply', '--file', first, '--yes')).code).toBe(0);
    const file = write('uat', { others: seed(1) });

    const planned = await env('plan', '--file', file);
    const applied = await env('apply', '--file', file, '--yes');

    const totals = planned.answer['totals'] as { blocked: number };
    expect(totals.blocked).toBe(1);
    expect(applied.answer['refusalCodes']).toContain('AUTOMATION_NOT_ACCEPTED');
    expect({ code: applied.code, accounts: world.records('Account').length }).toEqual({
      code: 1,
      accounts: 2,
    });
    // The file lists the resource no longer: its own accept is no way out, the line's flag is.
    const { message } = applied.answer['refused'] as { message: string };
    expect(message).toContain('Add --accept-automation to put them back all the same');
    expect(message).not.toContain('sandforge.yaml');
    expect((await env('apply', '--file', file, '--yes', '--accept-automation')).code).toBe(0);
    expect(user(ACME.users.paul).isActive).toBe(false);
  });

  it('blocks destroy before anything is deleted, the first apply having accepted it on the line', async () => {
    orgRuns.objects = [trigger];
    const file = write('uat', { testers: users(PAUL), accounts: seed(2) });
    expect((await env('apply', '--file', file, '--yes', '--accept-automation')).code).toBe(0);

    const gone = await env('destroy', '--file', file, '--yes');

    expect(gone.answer['refusalCodes']).toContain('AUTOMATION_NOT_ACCEPTED');
    expect({ code: gone.code, accounts: world.records('Account').length }).toEqual({
      code: 1,
      accounts: 2,
    });
    expect((await env('destroy', '--file', file, '--yes', '--accept-automation')).code).toBe(0);
    expect(user(ACME.users.paul).isActive).toBe(false);
  });

  it('blocks destroy --rewind before the rewind, the first apply having accepted it on the line', async () => {
    orgRuns.objects = [trigger];
    const file = write(
      'uat',
      { testers: users(PAUL), accounts: seed(2) },
      { checkpoint: { before: true } },
    );
    expect((await env('apply', '--file', file, '--yes', '--accept-automation')).code).toBe(0);

    const gone = await env('destroy', '--file', file, '--rewind', '--yes');

    expect(gone.answer['refused']).toMatchObject({ code: 'AUTOMATION_NOT_ACCEPTED' });
    expect({
      code: gone.code,
      accounts: world.records('Account').length,
      active: user(ACME.users.paul).isActive,
    }).toEqual({ code: 1, accounts: 2, active: true });
    const accepted = await env(
      'destroy',
      '--file',
      file,
      '--rewind',
      '--yes',
      '--accept-automation',
    );
    expect({
      code: accepted.code,
      accounts: world.records('Account').length,
      active: user(ACME.users.paul).isActive,
      sets: sets(ACME.users.paul),
    }).toEqual({ code: 0, accounts: 0, active: false, sets: 0 });
  });

  it('names destroy --accept-automation once the rewind is done and the users removal is refused after it', async () => {
    const file = write(
      'uat',
      { testers: users(PAUL), accounts: seed(2) },
      { checkpoint: { before: true } },
    );
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    // A trigger on User deployed while the org is rewound.
    onScript = (script, args) => {
      if (script === 'sandforge-checkpoint' && args[0] === 'rewind' && args.includes('--yes')) {
        orgRuns.objects = [trigger];
      }
    };

    const gone = await env('destroy', '--file', file, '--rewind', '--yes');

    expect({ code: gone.code, accounts: world.records('Account').length }).toEqual({
      code: 3,
      accounts: 0,
    });
    expect(gone.said).toContain('destroy --accept-automation takes them back');
    expect((await env('destroy', '--file', file, '--yes', '--accept-automation')).code).toBe(0);
    expect({ active: user(ACME.users.paul).isActive, sets: sets(ACME.users.paul) }).toEqual({
      active: false,
      sets: 0,
    });
  });
});

describe('in a sandbox the editor marks Staging', () => {
  /** The lines the environment gave its scripts, in order. */
  let lines: string[][];
  const given = (script: string, word: string): string[][] =>
    lines.filter((line) => line[0] === script && line.includes(word));
  /** What the org holds of the environment. */
  const held = () => ({
    accounts: world.records('Account').length,
    active: user(ACME.users.paul).isActive,
    sets: sets(ACME.users.paul),
  });
  const APPLIED = { accounts: 2, active: true, sets: 1 };
  const TAKEN_BACK = { accounts: 0, active: false, sets: 0 };
  const uat = (more: object = {}, count = 2): string =>
    write('uat', { testers: users(PAUL), accounts: seed(count) }, more);

  beforeEach(async () => {
    lines = [];
    onScript = (script, args) => void lines.push([script, ...args]);
    await keepStagingMark(ACME.organizationId, true);
  });

  it('applies what deletes nothing there without a word, as the panel does', async () => {
    const applied = await env('apply', '--file', uat(), '--yes');

    expect({ code: applied.code, ...held() }).toEqual({ code: 0, ...APPLIED });
    expect(applied.answer['plan']).not.toHaveProperty('gates.staging');
    expect(applied.said).not.toContain('marked Staging');
  });

  it('refuses destroy --yes there before anything is deleted, and takes it back with --accept-staging, handed to each removal', async () => {
    const file = uat();
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    lines = [];

    const refused = await env('destroy', '--file', file, '--yes');

    expect({ code: refused.code, ...held() }).toEqual({ code: 1, ...APPLIED });
    expect(refused.answer['refused']).toEqual(stagingRefusal('TGT', 'destroy'));
    expect(refused.answer['plan']).toMatchObject({
      gates: { staging: { resources: ['accounts', 'testers'], accepted: false } },
    });
    expect(refused.said).toContain('a destroy now would be refused (STAGING_UNCONFIRMED): ');
    // Once, in the environment's words: no removal's own.
    expect(refused.said).not.toContain('SandForge asks before a removal');
    expect(lines.every((line) => line.includes('--preview'))).toBe(true);

    const gone = await env('destroy', '--file', file, '--yes', '--accept-staging');
    expect({ code: gone.code, ...held() }).toEqual({ code: 0, ...TAKEN_BACK });
    expect(lines.filter((line) => line.includes('--accept-staging'))).toEqual([
      expect.arrayContaining(['sandforge-seed', '--remove']),
      expect.arrayContaining(['sandforge-users', 'remove', '--yes']),
    ]);
  });

  it('asks at a terminal, the mark said first, and only the alias typed takes it back', async () => {
    const file = uat();
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    const asked: string[] = [];
    const typed = (answer: string) => (question: string) => {
      asked.push(question);
      return Promise.resolve(answer);
    };

    const declined = await envAsked(typed('yes'), 'destroy', '--file', file);
    expect({ code: declined.code, ...held() }).toEqual({ code: 1, ...APPLIED });
    expect(declined.answer['refused']).toMatchObject({ code: 'DECLINED' });

    const gone = await envAsked(typed('TGT'), 'destroy', '--file', file);
    expect({ code: gone.code, ...held() }).toEqual({ code: 0, ...TAKEN_BACK });
    expect(asked).toEqual([
      `${stagingWords('TGT')} Type TGT to take uat back from it:`,
      `${stagingWords('TGT')} Type TGT to take uat back from it:`,
    ]);
    expect(gone.answer['plan']).toMatchObject({ gates: { staging: { accepted: true } } });
  });

  it('refuses an apply that replaces what it wrote there, says so in the plan, exit 0, and lets it go once accepted', async () => {
    expect((await env('apply', '--file', uat(), '--yes')).code).toBe(0);
    const file = uat({}, 3);
    const refusal = stagingRefusal('TGT', 'apply');

    const planned = await env('plan', '--file', file);
    expect(planned.code).toBe(0);
    expect(planned.answer).toMatchObject({
      refused: refusal,
      wouldBeRefusedCodes: ['STAGING_UNCONFIRMED'],
      // The testers are kept: nothing of theirs is taken back.
      gates: { staging: { resources: ['accounts'], accepted: false } },
    });
    expect(planned.said).toContain(
      'sandbox marked Staging: asked before accounts, which the line accepts with --accept-staging',
    );
    const accepted = await env('plan', '--file', file, '--accept-staging');
    expect(accepted.answer).not.toHaveProperty('refused');
    expect(accepted.said).toMatch(/sandforge-env\.ts apply .*--accept-staging/);

    const refused = await env('apply', '--file', file, '--yes');
    expect({ code: refused.code, ...held() }).toEqual({ code: 1, ...APPLIED });
    expect(refused.answer['refused']).toEqual(refusal);

    const asked: string[] = [];
    const applied = await envAsked(
      (question) => {
        asked.push(question);
        return Promise.resolve('TGT');
      },
      'apply',
      '--file',
      file,
    );
    expect({ code: applied.code, ...held() }).toEqual({ code: 0, ...APPLIED, accounts: 3 });
    expect(asked).toEqual([`${stagingWords('TGT')} Type TGT to apply uat to it as planned:`]);
    // The removal is handed the answer, and the seed that runs again, asked about its volume.
    expect(lines.filter((line) => line.includes('--accept-staging'))).toEqual([
      expect.arrayContaining(['sandforge-seed', '--remove']),
      expect.arrayContaining(['sandforge-seed', '--template-file']),
    ]);
  });

  it('keeps the acceptance with the plan --out keeps, which apply --plan goes by', async () => {
    expect((await env('apply', '--file', uat(), '--yes')).code).toBe(0);
    const file = uat({}, 3);
    const out = join(dir, 'uat.plan.json');
    expect((await env('plan', '--file', file, '--out', out, '--accept-staging')).code).toBe(0);

    expect((await env('apply', '--file', file, '--plan', out, '--accept-staging')).code).toBe(2);
    const applied = await env('apply', '--file', file, '--plan', out, '--yes');

    expect({ code: applied.code, ...held() }).toEqual({ code: 0, ...APPLIED, accounts: 3 });
  });

  it('answers once, at the question of destroy --rewind, for the users taken back after the rewind', async () => {
    const file = uat({ checkpoint: { before: true } });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);

    const refused = await env('destroy', '--file', file, '--rewind', '--yes');
    expect({ code: refused.code, ...held() }).toEqual({ code: 1, ...APPLIED });
    expect(refused.answer['refused']).toMatchObject({ code: 'STAGING_UNCONFIRMED' });
    expect(given('sandforge-checkpoint', 'rewind')).toEqual([]);

    const asked: string[] = [];
    const gone = await envAsked(
      (question) => {
        asked.push(question);
        return Promise.resolve('TGT');
      },
      'destroy',
      '--file',
      file,
      '--rewind',
    );
    expect(gone.code, gone.said).toBe(0);
    expect(held()).toEqual(TAKEN_BACK);
    expect(asked).toEqual([
      expect.stringMatching(
        /^TGT is a sandbox marked Staging, which may hold real data\. Type TGT to rewind it to before uat /,
      ),
    ]);
    expect(given('sandforge-users', 'remove').at(-1)).toEqual(
      expect.arrayContaining(['--yes', '--accept-staging']),
    );
  });

  it('says the mark for the users alone where the rewind finds nothing to write', async () => {
    const file = write('uat', { testers: users(PAUL) }, { checkpoint: { before: true } });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    const asked: string[] = [];

    const kept = await envAsked(
      (question) => {
        asked.push(question);
        return Promise.resolve('');
      },
      'destroy',
      '--file',
      file,
      '--rewind',
    );

    expect(kept.code).toBe(1);
    expect(asked).toEqual([expect.stringMatching(/^TGT is a sandbox marked Staging, /)]);
    expect(held()).toMatchObject({ active: true, sets: 1 });
  });
});

describe('a users run that failed before it began', () => {
  it('never takes up a later run of another environment, which the next apply would take back', async () => {
    const a = write('uat-testers', { testers: users(JANE) });
    const b = write('uat-bots', { bots: users(PAUL, ERP) });
    failNextApply = true;
    expect((await env('apply', '--file', a, '--yes')).code).toBe(1);
    later(3_600_000);
    expect((await env('apply', '--file', b, '--yes')).code).toBe(0);

    expect((await env('apply', '--file', a, '--yes')).code).toBe(0);

    expect({
      paul: user(ACME.users.paul).isActive,
      sets: sets(ACME.users.paul),
      erpFrozen: user(ACME.users.erp).frozen,
    }).toEqual({ paul: true, sets: 1, erpFrozen: true });
  });

  it('never takes up the run of another environment begun within a minute of its failure', async () => {
    const a = write('uat-testers', { testers: users(JANE) });
    const b = write('uat-bots', { bots: users(PAUL, ERP) });
    failNextApply = true;
    expect((await env('apply', '--file', a, '--yes')).code).toBe(1);
    let began: number | undefined;
    onScript = (script, args) => {
      if (script === 'sandforge-users' && args[0] === 'apply' && !args.includes('--dry-run')) {
        began ??= Date.now();
      }
    };
    const failedAt = Date.now();
    expect((await env('apply', '--file', b, '--yes')).code).toBe(0);
    expect((began ?? Infinity) - failedAt).toBeLessThanOrEqual(30_000);

    expect((await env('apply', '--file', a, '--yes')).code).toBe(0);

    expect({
      paul: user(ACME.users.paul).isActive,
      sets: sets(ACME.users.paul),
      erpFrozen: user(ACME.users.erp).frozen,
    }).toEqual({ paul: true, sets: 1, erpFrozen: true });
  });
});

describe('an apply that put users back, then failed', () => {
  it('ends partial, exit 3: putting a user back is a write', async () => {
    expect(
      (await env('apply', '--file', write('uat', { testers: users(JANE) }), '--yes')).code,
    ).toBe(0);
    expect(user(ACME.users.jane).frozen).toBe(false);
    failSeed = true;

    const applied = await env('apply', '--file', write('uat', { accounts: seed(1) }), '--yes');

    expect(user(ACME.users.jane).frozen).toBe(true);
    expect({ code: applied.code, status: applied.answer['status'] }).toEqual({
      code: 3,
      status: 'partial',
    });
  });
});

describe('a users run or removal that breaks after its writes', () => {
  it('ends partial, exit 3, when the read after the writes fails, the user set up named', async () => {
    let once = true;
    onQuery = (soql) => {
      if (once && soql.startsWith('SELECT Id, Email, IsActive, ProfileId FROM User WHERE Id IN')) {
        once = false;
        throw new Error('socket hang up');
      }
    };

    const ran = await env('apply', '--file', write('uat', { testers: users(PAUL) }), '--yes');

    expect({
      active: user(ACME.users.paul).isActive,
      code: ran.code,
      status: ran.answer['status'],
    }).toEqual({ active: true, code: 3, status: 'partial' });
    expect(ran.said).toContain(
      'testers: its users were not read again once written (socket hang up): plan again reads them',
    );
  });

  it('ends partial, exit 3, when the org answers one delete HTTP 503', async () => {
    const file = write('uat', { testers: users({ ...PAUL, groups: ['QA_Team'] }) });
    expect((await env('apply', '--file', file, '--yes')).code).toBe(0);
    let once = true;
    onDestroy = (object) => {
      if (once && object === 'GroupMember') {
        once = false;
        throw Object.assign(new Error('HTTP 503'), { errorCode: 'ERROR_HTTP_503' });
      }
    };

    const ran = await env('destroy', '--file', file, '--yes');

    expect({
      active: user(ACME.users.paul).isActive,
      code: ran.code,
      status: ran.answer['status'],
    }).toEqual({ active: false, code: 3, status: 'partial' });
  });
});

describe('a wave of testers replaced', () => {
  it('replaces 100 of 120 testers, the users put back and those kept past 200 together', async () => {
    const at = (i: number) => `1${String(i).padStart(4, '0')}AAA`;
    const setup = acmeSetup();
    const many = Array.from({ length: 220 }, (_, i) => ({
      id: `0050000000${at(i)}`,
      loginId: `0600000000${at(i)}`,
      username: `t${i}@acme.com.uat`,
      email: `t${i}@acme.com.invalid`,
      isActive: false,
      profileId: ACME.profiles.platform,
    }));
    orgOf({
      ...setup,
      users: [...setup.users, ...many],
      licenses: setup.licenses.map((license) => ({ ...license, total: 5000 })),
    });
    const wave = (from: number) =>
      users(
        ...Array.from({ length: 120 }, (_, i) => ({
          username: `t${from + i}@acme.com`,
          active: true,
        })),
      );
    expect((await env('apply', '--file', write('uat', { testers: wave(0) }), '--yes')).code).toBe(
      0,
    );

    const ran = await env('apply', '--file', write('uat', { testers: wave(100) }), '--yes');

    expect({ code: ran.code, refusal: ran.answer['refusal'] }).toEqual({
      code: 0,
      refusal: undefined,
    });
    expect(org.users.filter((u) => u.username.startsWith('t') && u.isActive)).toHaveLength(120);
  });
});

describe('a permission set or a group renamed in the org, the file following', () => {
  it.each([
    ['permission set', 'permissionSets', () => orgSetup.permissionSets?.[0]],
    ['group', 'groups', () => orgSetup.groups?.[0]],
  ] as const)(
    'keeps the access of a renamed %s and applies the rest of the file',
    async (_what, key, renamed) => {
      const first = key === 'groups' ? 'QA_Team' : 'QA_Tools';
      const held = () =>
        key === 'groups'
          ? org.memberships.filter((m) => m.userId === ACME.users.jane).length
          : sets(ACME.users.jane);
      const jane = (name: string) => ({ username: 'jane.qa@acme.com', [key]: [name] });
      expect(
        (await env('apply', '--file', write('uat', { testers: users(jane(first)) }), '--yes')).code,
      ).toBe(0);
      expect(held()).toBe(1);
      const target = renamed();
      if (target === undefined) throw new Error('nothing to rename');
      if ('developerName' in target) target.developerName = 'Testers';
      else target.name = 'Testers';
      const file = write('uat', { testers: users(jane('Testers')), accounts: seed(1) });

      const applied = await env('apply', '--file', file, '--yes');
      const again = await env('apply', '--file', file, '--yes');

      expect({ applied: applied.code, again: again.code }).toEqual({ applied: 0, again: 0 });
      expect(world.records('Account')).toHaveLength(1);
      expect(held()).toBe(1);
      expect((await env('destroy', '--file', file, '--yes')).code).toBe(0);
      expect(held()).toBe(0);
    },
  );
});

describe('a saved plan of a users resource', () => {
  it('is refused once a user changes since the review, naming what it would change of him', async () => {
    const jane = { username: 'jane.qa@acme.com', active: true };
    expect(
      (await env('apply', '--file', write('uat', { testers: users(jane) }), '--yes')).code,
    ).toBe(0);
    const file = write('uat', { testers: users({ ...jane, groups: ['QA_Team'] }) });
    const kept = join(dir, 'kept.json');
    expect((await env('plan', '--file', file, '--out', kept)).code).toBe(0);
    user(ACME.users.jane).isActive = false;

    const ran = await env('apply', '--file', file, '--plan', kept, '--yes');

    expect({ code: ran.code, active: user(ACME.users.jane).isActive }).toEqual({
      code: 1,
      active: false,
    });
    expect(JSON.stringify(ran.answer)).toContain(
      'jane.qa@acme.com.uat: planned group QA_Team joined, now activated, group ' +
        'QA_Team joined',
    );
  });
});

describe('two users resources of one file', () => {
  it('refuses a user moved to a resource applied before his, before anything is written, naming the two applies', async () => {
    const first = write('uat', { qa: users(JANE), support: users(PAUL, ERP) });
    expect((await env('apply', '--file', first, '--yes')).code).toBe(0);
    const writes = org.writes.length;

    const ran = await env(
      'apply',
      '--file',
      write('uat', { qa: users(JANE, PAUL), support: users(ERP) }),
      '--yes',
    );

    expect(ran.code).toBe(1);
    expect(ran.answer['refusalCodes']).toContain('USERS_MOVED');
    expect(org.writes).toHaveLength(writes);
    expect({ active: user(ACME.users.paul).isActive, sets: sets(ACME.users.paul) }).toEqual({
      active: true,
      sets: 1,
    });
  });

  it('refuses the licenses both take past what the org has free, before the first write', async () => {
    const setup = acmeSetup();
    orgOf({
      ...setup,
      users: [
        ...setup.users,
        {
          id: '005000000000005AAA',
          username: 'sam.support@acme.com.uat',
          email: 'sam.support@acme.com.invalid',
          isActive: false,
          profileId: ACME.profiles.platform,
          name: 'Sam Support',
          loginId: '060000000000005AAA',
        },
      ],
    });
    const file = write('uat', {
      qa: users({ username: 'paul.qa@acme.com', active: true }),
      support: users({ username: 'sam.support@acme.com', active: true }),
      accounts: seed(1),
    });

    const planned = await env('plan', '--file', file);
    const applied = await env('apply', '--file', file, '--yes');

    expect(planned.answer['refusalCodes']).toContain('USERS_LICENSE');
    expect(applied.code).toBe(1);
    expect(user(ACME.users.paul).isActive).toBe(false);
    expect(world.records('Account')).toHaveLength(0);
  });
});
