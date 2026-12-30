import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  usersApplyAnswerSchema,
  usersPlanAnswerSchema,
  usersRemoveAnswerSchema,
  type UsersConfig,
} from '@sandforge/shared';

/** What the org runs as users are written: nothing, unless a test says. */
const orgRuns = vi.hoisted(() => ({
  objects: [] as unknown[],
  unread: [] as unknown[],
  /** The objects each read was asked for, in order. */
  asked: [] as string[][],
  throws: undefined as Error | undefined,
}));

// What the org runs on the users a run writes, as Forge reads it: nothing,
// as an org with no flow or trigger on User answers, unless a test says.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_org: string, objects: readonly string[]) {
      orgRuns.asked.push([...objects]);
      if (orgRuns.throws) return Promise.reject(orgRuns.throws);
      return Promise.resolve({
        objectsRead: [...objects],
        objects: orgRuns.objects,
        unread: orgRuns.unread,
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 2,
      });
    }
  },
}));
// The question of a terminal, as it is unless a test answers it.
vi.mock('./prompt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompt.js')>();
  return { ...actual, confirm: vi.fn(actual.confirm) };
});
// The session is the test's: no sf is run.
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import type { Connection } from 'jsforce';
import {
  auditTrailFileOf,
  auditTrailFolderOf,
  diskAuditTrail,
} from '../src/modules/audit/diskAuditTrail.js';
import { EMAIL_NOT_PERMITTED } from '../src/modules/forge/targetDeliverability.js';
import {
  ACME,
  acmeLicensedSetup,
  acmeSetup,
  usersTestOrg,
  type UsersTestOrg,
  type UsersTestOrgSetup,
} from '../src/modules/users/usersOrg.fixtures.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { UsersRunStore } from '../src/modules/users/usersRunStore.js';
import { commandOf } from './invocation.js';
import { failureAnswer } from './jsonFailure.js';
import { confirm } from './prompt.js';
import { loadOrg, makeConn, type SfOrg } from './sfSession.js';
import { HELP, main } from './sandforge-users.js';

/*
 * sandforge users: the users of a scratch org, a Developer Edition org or a
 * sandbox set up as a config asks — what `sandforge env` hands it for a
 * users resource — planned, applied and taken back by run. The org is a
 * miniature one that refuses what a scratch org refused when asked
 * (`usersOrg.fixtures.ts`), reached through the connection a run holds; the
 * Organization record, the deliverability's line of Apex and what runs on
 * User are answered beside it.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** The testers of the design's file, by their production usernames. */
const TESTERS: UsersConfig = {
  users: [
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
  ],
};

/** What the Organization record says of the org. */
interface OrgKind {
  IsSandbox: boolean;
  OrganizationType?: string;
  /** sf shows a scratch org: `org display` names its Dev Hub. */
  scratch?: true;
  /** The Organization record cannot be read. */
  unreadable?: true;
}

const SANDBOX: OrgKind = { IsSandbox: true };

/** The org a test reaches, and what it was asked beside the users. */
interface Reached {
  org: UsersTestOrg;
  /** The statements of the Organization record, in order. */
  organization: string[];
  /** The requests sent past the queries: the deliverability's. */
  requests: string[];
  identity: ReturnType<typeof vi.fn>;
}

/**
 * Point the session at a miniature org: `loadOrg` gives its alias, `makeConn`
 * its connection, which answers the Organization record as `kind` says and
 * the line of Apex of the deliverability as `deliverability` says.
 */
function reach(
  setup: UsersTestOrgSetup,
  kind: OrgKind = SANDBOX,
  deliverability: 'open' | 'closed' = 'closed',
): Reached {
  const org = usersTestOrg(setup);
  const organization: string[] = [];
  const requests: string[] = [];
  const identity = vi.fn(org.connection.identity);
  const conn = {
    ...org.connection,
    identity,
    // Read at each call, as the query below, so that a test can cut one.
    sobject: ((name: string) => org.connection.sobject(name)) as typeof org.connection.sobject,
    query: (soql: string) => {
      if (/FROM Organization\b/.test(soql)) {
        organization.push(soql);
        if (kind.unreadable) {
          return Promise.reject(
            Object.assign(new Error("sObject type 'Organization' is not supported."), {
              errorCode: 'INVALID_TYPE',
            }),
          );
        }
        const row = soql.includes('IsSandbox')
          ? { Id: org.organizationId, IsSandbox: kind.IsSandbox }
          : { OrganizationType: kind.OrganizationType };
        return Promise.resolve({ records: [row], done: true, totalSize: 1 });
      }
      return org.connection.query(soql);
    },
    request: ({ url }: { url: string }) => {
      requests.push(url);
      if (url.startsWith('/tooling/executeAnonymous')) {
        return Promise.resolve(
          deliverability === 'open'
            ? { compiled: true, success: true }
            : { compiled: true, success: false, exceptionMessage: EMAIL_NOT_PERMITTED },
        );
      }
      if (url.startsWith('/query?q=')) {
        return Promise.resolve({ records: [{ PermissionsEmailSingle: true }] });
      }
      return Promise.reject(new Error(`not a request of this test: ${url}`));
    },
  };
  const sfOrg: SfOrg = {
    alias: 'uat',
    username: 'admin@acme.com.uat',
    instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
    accessToken: 'not-a-token',
    ...(kind.scratch ? { scratch: true as const } : {}),
  };
  vi.mocked(loadOrg).mockResolvedValue(sfOrg);
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return { org, organization, requests, identity };
}

const dirs: string[] = [];

function folder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A config written to a file of its own, as `sandforge env` writes one. */
function configFile(config: unknown = TESTERS): string {
  const file = join(folder('sandforge-users-config-'), 'testers.json');
  writeFileSync(file, JSON.stringify(config));
  return file;
}

let stdout = '';
let stderr = '';
let journal = '';

beforeEach(() => {
  vi.mocked(loadOrg).mockReset();
  vi.mocked(makeConn).mockReset();
  vi.mocked(loadOrg).mockRejectedValue(new Error('no org of this test'));
  orgRuns.objects = [];
  orgRuns.unread = [];
  orgRuns.asked = [];
  orgRuns.throws = undefined;
  stdout = '';
  stderr = '';
  journal = folder('sandforge-users-journal-');
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journal);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Run the command with `words` after its name: the code it ended on. */
async function run(...words: string[]): Promise<number> {
  stdout = '';
  stderr = '';
  try {
    await main(['node', 'sandforge-users.ts', ...words]);
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code ?? 0;
    throw err;
  } finally {
    // Read below, then cleared for the next run of the same test.
  }
  const code = typeof process.exitCode === 'number' ? process.exitCode : 0;
  process.exitCode = undefined;
  return code;
}

/** What stdout carried: the answer, alone. */
function answer(): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

describe('the line', () => {
  it('answers --help with the whole help, exit 0, from any verb, having reached nothing', async () => {
    for (const words of [['--help'], ['plan', '--help'], ['remove', '-h']]) {
      expect(await run(...words)).toBe(0);
      expect(stdout).toBe(HELP);
    }
    expect(loadOrg).not.toHaveBeenCalled();
    expect(HELP.startsWith('sandforge users — ')).toBe(true);
    for (const said of [
      'pnpm exec tsx packages/extension/cli/sandforge-users.ts plan --org <alias> --config <file.json>',
      'remove --org <alias> --run <n>',
      'sandforge env',
      '--accept-user-emails',
      '--accept-emails',
      '--accept-automation',
      '--replaces <n>',
      '--include-changed',
      '--dry-run',
      'USERS_EMAILS_NOT_ACCEPTED',
      'USERS_EMAILS_OPEN',
      'USERS_LICENSE',
      'USERS_SELF',
      'AUTOMATION_NOT_ACCEPTED',
      'USERS_RUN_NOT_FOUND',
      'Forgot your password?',
      'Exit codes:',
    ]) {
      expect(HELP, said).toContain(said);
    }
    // No line of it names the command by a name only a global install has.
    expect(HELP).not.toMatch(/(?:^|\s)sandforge-users\s/m);
  });

  it.each([
    ['no verb', []],
    ['a word that is no verb', ['deploy', '--org', 'uat']],
    ['a flag first', ['--no-such-flag']],
    ['a flag it does not read', ['plan', '--org', 'uat', '--config', 'x.json', '--force']],
    ['a plan without its config', ['plan', '--org', 'uat']],
    ['an apply without its org', ['apply', '--config', 'x.json', '--yes']],
    ['a removal without its run', ['remove', '--org', 'uat', '--yes']],
    ['a run that is no number', ['remove', '--org', 'uat', '--run', 'last']],
    ['a run of zero', ['remove', '--org', 'uat', '--run', '0']],
    ['a plan given a run', ['plan', '--org', 'uat', '--config', 'x.json', '--run', '2']],
    ['a plan told --yes', ['plan', '--org', 'uat', '--config', 'x.json', '--yes']],
    ['a plan told --dry-run', ['plan', '--org', 'uat', '--config', 'x.json', '--dry-run']],
    ['a removal given a config', ['remove', '--org', 'uat', '--run', '1', '--config', 'x.json']],
    [
      'a removal told to accept emails',
      ['remove', '--org', 'uat', '--run', '1', '--accept-user-emails'],
    ],
    [
      'an apply told --include-changed',
      ['apply', '--org', 'uat', '--config', 'x', '--include-changed'],
    ],
    ['an org no alias can be', ['plan', '--org', 'uat&dir', '--config', 'x.json']],
  ])('refuses %s, exit 2, before any org is reached', async (_label, words) => {
    expect(await run(...words)).toBe(2);
    expect(stderr).toMatch(/Nothing was run\./);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses a config it cannot read or the contract refuses, exit 2, naming where, before any org', async () => {
    expect(await run('plan', '--org', 'uat', '--config', join(journal, 'none.json'))).toBe(2);
    expect(stderr).toContain('could not be read');

    const twice = configFile({
      users: [{ username: 'jane.qa@acme.com' }, { username: 'JANE.QA@acme.com' }],
    });
    expect(await run('plan', '--org', 'uat', '--config', twice)).toBe(2);
    expect(stderr).toContain(
      'users[1].username: JANE.QA@acme.com is listed twice (also users[0]): one entry per user',
    );

    const password = configFile({ users: [{ username: 'jane.qa@acme.com', login: 'reset' }] });
    expect(await run('plan', '--org', 'uat', '--config', password)).toBe(2);
    expect(stderr).toContain('"login" is not a key of a user');

    const notJson = configFile();
    writeFileSync(notJson, 'users: [jane]');
    expect(await run('plan', '--org', 'uat', '--config', notJson)).toBe(2);
    expect(stderr).toContain('is not JSON');
    expect(loadOrg).not.toHaveBeenCalled();
  });
});

describe('the org', () => {
  it.each([
    ['plan', ['plan', '--org', 'uat', '--config', '<config>', '--json']],
    ['apply', ['apply', '--org', 'uat', '--config', '<config>', '--yes', '--accept-user-emails']],
    ['remove', ['remove', '--org', 'uat', '--run', '1', '--yes']],
  ])(
    'refuses a production org on %s, exit 1, having read nothing of its users',
    async (_verb, words) => {
      const { org, organization, identity } = reach(acmeSetup(), {
        IsSandbox: false,
        OrganizationType: 'Enterprise Edition',
      });
      const line = words.map((word) => (word === '<config>' ? configFile() : word));

      expect(await run(...line)).toBe(1);
      expect(stderr).toContain(
        'uat is a production org (its Organization record says IsSandbox false, edition ' +
          'Enterprise Edition)',
      );
      expect(stderr).toContain('Nothing was read or written.');
      expect(stdout).toBe('');
      // The Organization record alone: no user, no identity, no write.
      expect(organization).toHaveLength(2);
      expect(org.queries).toEqual([]);
      expect(identity).not.toHaveBeenCalled();
      expect(org.writes).toEqual([]);
    },
  );

  it('refuses an org that would not say what it is, exit 1, having read nothing of its users', async () => {
    const { org, identity } = reach(acmeSetup(), { IsSandbox: true, unreadable: true });

    expect(await run('plan', '--org', 'uat', '--config', configFile())).toBe(1);
    expect(stderr).toContain('would not show its Organization record');
    expect(org.queries).toEqual([]);
    expect(identity).not.toHaveBeenCalled();
  });

  it.each([
    ['ORG_UNTYPED', 'would not show its Organization record', { unreadable: true }],
    ['PRODUCTION_TARGET', 'uat is a production org', { IsSandbox: false }],
  ] as const)(
    'answers %s in its JSON for an org it sets up no users of, as a seed and a Sync do',
    async (code, words, kind) => {
      reach(acmeSetup(), { IsSandbox: true, ...kind });

      expect(await run('plan', '--org', 'uat', '--config', configFile(), '--json')).toBe(1);

      expect(failureAnswer({ tool: 'sandforge-users', exitCode: 1, stderr }).refused).toEqual({
        code,
        message: expect.stringContaining(words),
      });
    },
  );

  it('says why sf gave no session, exit 1', async () => {
    vi.mocked(loadOrg).mockRejectedValue(
      new Error('sf does not know uat: "sf alias list" names the aliases it knows'),
    );

    expect(await run('plan', '--org', 'uat', '--config', configFile())).toBe(1);
    expect(stderr).toContain('sf does not know uat');
  });

  it.each([
    ['a scratch org', { IsSandbox: true, scratch: true } as OrgKind, 'scratch'],
    ['a sandbox', SANDBOX, 'sandbox'],
    [
      'a Developer Edition org',
      { IsSandbox: false, OrganizationType: 'Developer Edition' },
      'developer',
    ],
  ])('plans for %s, and names its kind', async (_label, kind, said) => {
    reach(acmeSetup(), kind);

    expect(
      await run('plan', '--org', 'uat', '--config', configFile(), '--accept-user-emails', '--json'),
    ).toBe(0);
    expect(answer()['org']).toEqual({
      organizationId: ACME.organizationId,
      kind: said,
      alias: 'uat',
      username: 'admin@acme.com.uat',
    });
  });
});

describe('a plan, and the dry run of an apply', () => {
  it('plans from a folder no repository holds, where it stopped once the org was reached', async () => {
    reach(acmeSetup());
    vi.spyOn(process, 'cwd').mockReturnValue(journal);

    expect(
      await run('plan', '--org', 'uat', '--config', configFile(), '--accept-user-emails', '--json'),
    ).toBe(0);

    expect(answer()).toHaveProperty('users');
    expect(stderr).not.toContain('No repository root found');
  });

  it('answers with --json what a run would change, the contract’s answer and nothing else on stdout', async () => {
    const { org } = reach(acmeSetup());

    expect(
      await run('plan', '--org', 'uat', '--config', configFile(), '--accept-user-emails', '--json'),
    ).toBe(0);
    const json = answer();
    expect(usersPlanAnswerSchema.parse(json)).toEqual(json);
    expect(json['users']).toEqual([
      {
        username: 'jane.qa@acme.com.uat',
        given: 'jane.qa@acme.com',
        userId: ACME.users.jane,
        address: 'invalid',
        changes: [
          { what: 'frozen', from: true, to: false },
          { what: 'permissionSet', name: 'QA_Tools', to: 'added' },
          { what: 'group', name: 'QA_Team', type: 'Regular', to: 'added' },
          { what: 'email', to: 'awaiting' },
        ],
        emailsToPeople: 1,
      },
      {
        username: 'paul.qa@acme.com.uat',
        given: 'paul.qa@acme.com',
        userId: ACME.users.paul,
        changes: [
          { what: 'profile', from: 'Standard Platform User', to: 'QA Tester' },
          { what: 'active', from: false, to: true },
          { what: 'permissionSetGroup', name: 'Support_Bundle', to: 'added' },
        ],
      },
      {
        username: 'erp.integration@acme.com.uat',
        given: 'erp.integration@acme.com',
        userId: ACME.users.erp,
        address: 'kept',
        changes: [{ what: 'frozen', from: false, to: true }],
      },
    ]);
    expect(json['emailsToPeople']).toBe(1);
    expect(json['refusals']).toBeUndefined();
    expect(org.writes).toEqual([]);
    // Every line but the answer went to stderr.
    expect(stderr).toContain('plan of the users of uat (sandbox, 00D000000000011EAA)');
    expect(stderr).toContain(
      '  jane.qa@acme.com.uat (jane.qa@acme.com in the config): unfrozen, permission set ' +
        'QA_Tools added, group QA_Team added, address asked back',
    );
    expect(stderr).toContain(
      '  paul.qa@acme.com.uat (paul.qa@acme.com in the config): profile QA Tester in place of ' +
        'Standard Platform User, activated, permission set group Support_Bundle added',
    );
    expect(stderr).toContain(
      '  erp.integration@acme.com.uat (erp.integration@acme.com in the config): frozen',
    );
    expect(stderr).toContain('licenses: Salesforce Platform 2 of 3 used, 1 more');
  });

  it('says a user the config sets up already has nothing to do', async () => {
    reach(acmeSetup());

    expect(
      await run(
        'plan',
        '--org',
        'uat',
        '--config',
        configFile({ users: [{ username: 'erp.integration@acme.com', active: true }] }),
      ),
    ).toBe(0);
    expect(stdout).toContain(
      '  erp.integration@acme.com.uat (erp.integration@acme.com in the config): as the config ' +
        'says already: nothing to do',
    );
  });

  it('never says nothing to do of a plan a run would be refused for, and names the user it is refused for', async () => {
    // A set named by its label on a scratch org: each user read "nothing to
    // do" just above the refusal of the set the file gave it.
    reach(acmeSetup());

    expect(
      await run(
        'plan',
        '--org',
        'uat',
        '--config',
        configFile({
          users: [
            { username: 'jane.qa@acme.com', permissionSets: ['SalesConsoleUser'] },
            { username: 'erp.integration@acme.com', active: true },
          ],
        }),
      ),
    ).toBe(1);
    expect(stdout).toContain(
      '  jane.qa@acme.com.uat (jane.qa@acme.com in the config): nothing planned: a run now ' +
        'would be refused for this user (below)',
    );
    expect(stdout).toContain(
      '  erp.integration@acme.com.uat (erp.integration@acme.com in the config): as the config ' +
        'says already\n',
    );
    expect(stdout).toContain('a run now would be refused (USERS_PERMISSION_SET_UNKNOWN):');
    expect(stdout).not.toContain('nothing to do');
  });

  it('reads no change as made under a refusal that holds for the whole run, as the seats of a license', async () => {
    // Three users given a set whose license has two seats left: each read
    // "permission set license ReportBuilderPsl added" just above the refusal
    // of the run they were planned in.
    reach(acmeLicensedSetup());

    expect(
      await run(
        'plan',
        '--org',
        'uat',
        '--config',
        configFile({
          users: ['jane.qa@acme.com', 'paul.qa@acme.com', 'erp.integration@acme.com'].map(
            (username) => ({ username, permissionSets: ['Report_Builder'] }),
          ),
        }),
      ),
    ).toBe(1);
    expect(stdout).toContain('a run now would be refused (USERS_LICENSE):');
    expect(stdout).toContain(
      '  jane.qa@acme.com.uat (jane.qa@acme.com in the config): nothing planned: a run now ' +
        'would be refused (below)\n',
    );
    expect(stdout).not.toContain(' added');
    expect(stdout).not.toContain('nothing to do');
  });

  it('writes nothing on a dry run, which answers the plan and counts what an apply then sends', async () => {
    const dry = reach(acmeSetup());
    const config = configFile();

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        config,
        '--dry-run',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(0);
    const planned = answer();
    expect(usersPlanAnswerSchema.parse(planned)).toEqual(planned);
    expect(dry.org.writes).toEqual([]);
    expect(dry.org.emailsSent()).toBe(0);
    expect(existsSync(join(journal, 'users'))).toBe(false);
    // Its last lines, on stderr beside the JSON: what it would do, and the line that does it.
    const lines = stderr.trimEnd().split('\n').slice(-5);
    expect(lines.slice(0, 4)).toEqual([
      'Dry run: nothing was written to uat.',
      expect.stringMatching(/^Would set up \d+ users?, Salesforce emailing 1 person\.$/),
      'A real run would go. It asks before it writes: in CI, add --yes.',
      'To run it:',
    ]);
    expect(lines[4]).toMatch(/ apply --org uat --config \S+ --accept-user-emails --json$/);

    // The same org, applied: it sends what the dry run said it would.
    const real = reach(acmeSetup());
    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        config,
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(0);
    const applied = answer();
    expect(real.org.writes.length).toBeGreaterThan(0);
    expect(applied['apiRequests']).toBe(planned['apiRequests']);
    expect(stderr).toMatch(/^API requests: \d+$/m);
  });

  it('ends on 1 when a run would be refused, every refusal in its answer, nothing written', async () => {
    const { org } = reach(acmeSetup());
    const config = configFile({
      users: [...TESTERS.users, { username: 'nobody@acme.com', frozen: true }],
    });

    expect(await run('plan', '--org', 'uat', '--config', config, '--json')).toBe(1);
    const json = answer();
    expect(usersPlanAnswerSchema.parse(json)).toEqual(json);
    const codes = (json['refusals'] as Array<{ code: string }>).map((refusal) => refusal.code);
    expect(codes).toEqual(['USERS_NO_USER', 'USERS_EMAILS_NOT_ACCEPTED']);
    expect(stderr).toContain('a run now would be refused (USERS_NO_USER):');
    expect(stderr).toContain('a run now would be refused (USERS_EMAILS_NOT_ACCEPTED):');
    expect(org.writes).toEqual([]);
  });
});

describe('the emails Salesforce sends to people', () => {
  it('refuses an apply that asks an address back without --accept-user-emails, exit 1, nothing written', async () => {
    const { org, requests } = reach(acmeSetup());

    expect(await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--json')).toBe(1);
    const json = answer();
    expect(usersPlanAnswerSchema.parse(json)).toEqual(json);
    expect(json['refusals']).toEqual([
      expect.objectContaining({ code: 'USERS_EMAILS_NOT_ACCEPTED' }),
    ]);
    expect(stderr).toContain(
      'refused (USERS_EMAILS_NOT_ACCEPTED): Salesforce would email 1 person',
    );
    expect(stderr).toContain('Nothing was written.');
    expect(org.writes).toEqual([]);
    expect(org.emailsSent()).toBe(0);
    // Read all the same, for the dry run to say it: closed, nothing refuses there.
    expect(requests.filter((url) => url.startsWith('/tooling/executeAnonymous'))).toHaveLength(1);
  });

  it('asks the address back once accepted, and says it awaits its owner’s click, never restored', async () => {
    const { org } = reach(acmeSetup());

    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);
    expect(org.emailsSent()).toBe(1);
    expect(stdout).toContain(
      "  jane.qa@acme.com.uat: address awaiting its owner's confirmation — Salesforce sent the " +
        'link to it; until it is clicked (72 h), the address stays .invalid',
    );
    expect(stdout).not.toContain('address restored');
    // Never a person's address or name in what it says.
    for (const said of [stdout, stderr]) {
      expect(said).not.toContain('jane.qa@acme.com.invalid');
      expect(said).not.toContain('Jane Tester');
    }
  });

  it('refuses the addresses asked back in an org that delivers all email, unless --accept-emails', async () => {
    const open = reach(acmeSetup(), SANDBOX, 'open');

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(1);
    expect((answer()['refusals'] as Array<{ code: string }>).map((r) => r.code)).toEqual([
      'USERS_EMAILS_OPEN',
    ]);
    expect(stderr).toContain('deliverability: All email');
    // Refused by the plan it showed, not by the run's second read.
    expect(stderr).toContain('a run now would be refused (USERS_EMAILS_OPEN):');
    expect(stderr).not.toContain('changed since the plan');
    expect(open.org.writes).toEqual([]);

    const accepted = reach(acmeSetup(), SANDBOX, 'open');
    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--accept-emails',
      ),
    ).toBe(0);
    expect(accepted.org.emailsSent()).toBe(1);
  });

  it('says a closed deliverability, which refuses nothing', async () => {
    reach(acmeSetup(), SANDBOX, 'closed');

    expect(
      await run('plan', '--org', 'uat', '--config', configFile(), '--accept-user-emails'),
    ).toBe(0);
    expect(stdout).toContain(
      'deliverability: closed — System email only or No access: what runs there emails nobody',
    );
  });

  it('reads no deliverability when no address is asked back', async () => {
    const { requests } = reach(acmeSetup());

    expect(
      await run(
        'plan',
        '--org',
        'uat',
        '--config',
        configFile({ users: [{ username: 'erp.integration@acme.com', frozen: true }] }),
      ),
    ).toBe(0);
    expect(requests).toEqual([]);
    expect(stdout).not.toContain('deliverability');
  });
});

describe('a run', () => {
  it('sets the users up, ends on 0, answers the contract, and names the line that takes it back', async () => {
    const { org } = reach(acmeSetup());

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(0);
    const json = answer();
    expect(usersApplyAnswerSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({ run: 1, status: 'success', emailsToPeople: 1 });
    expect(org.users.find((user) => user.id === ACME.users.paul)).toMatchObject({
      isActive: true,
      profileId: ACME.profiles.qa,
    });
    expect(stderr).toContain(`undone by: ${commandOf('users')} remove --org uat --run 1 --yes`);
    // Kept where the store keeps an org's runs, and holding no address.
    const kept = new UsersRunStore({ root: join(journal, 'users') }).fileOf(ACME.organizationId, 1);
    expect(existsSync(kept)).toBe(true);
    expect(readFileSync(kept, 'utf8')).not.toContain('jane.qa@acme.com.invalid');
  });

  it('says, on stderr and under notes, that git may commit the folder its run is kept in, until the line it gives is added', async () => {
    reach(acmeSetup());
    // A home folder kept in git, as one whose dotfiles are.
    const home = realpathSync(folder('sandforge-users-home-'));
    mkdirSync(join(home, '.git'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', '');
    const line = ['apply', '--org', 'uat', '--config', configFile(), '--accept-user-emails'];

    expect(await run(...line, '--yes', '--json')).toBe(0);
    const { notes } = usersApplyAnswerSchema.parse(answer());
    expect(notes).toEqual([
      expect.stringContaining(`Add /.sandforge/ to ${join(home, '.gitignore')}`),
    ]);
    expect(stderr.split('\n').filter((said) => said === `warning: ${notes?.[0]}`)).toHaveLength(1);

    appendFileSync(join(home, '.gitignore'), '/.sandforge/\n');
    expect(await run(...line, '--yes', '--json')).toBe(0);
    expect(answer()).not.toHaveProperty('notes');
    expect(stderr).not.toContain('git may commit');
  });

  it('ends on 3 when the org refuses a write the plan took for possible, the user named in its words', async () => {
    const { org } = reach(
      acmeSetup({
        refuse: ({ object, row }) =>
          object === 'User' && row['IsActive'] === true
            ? {
                code: 'LICENSE_LIMIT_EXCEEDED',
                message: 'License Limit Exceeded - Salesforce Platform',
              }
            : undefined,
      }),
    );

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(3);
    const json = answer();
    expect(usersApplyAnswerSchema.parse(json)).toEqual(json);
    expect(json['status']).toBe('partial');
    expect(stderr).toContain(
      '  paul.qa@acme.com.uat: refused activated: LICENSE_LIMIT_EXCEEDED License Limit Exceeded - ' +
        'Salesforce Platform',
    );
    // The others were set up all the same.
    expect(org.users.find((user) => user.id === ACME.users.erp)?.frozen).toBe(true);
  });

  it('ends on 3, partial, when the read after the writes fails: the users written, said not read again, the run file ended', async () => {
    const { org } = reach(acmeSetup());
    const query = org.connection.query.bind(org.connection);
    let once = true;
    org.connection.query = ((soql: string) => {
      if (once && soql.startsWith('SELECT Id, Email, IsActive, ProfileId FROM User WHERE Id IN')) {
        once = false;
        return Promise.reject(new Error('socket hang up'));
      }
      return query(soql);
    }) as typeof org.connection.query;

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(3);
    const json = answer();
    expect(usersApplyAnswerSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({ status: 'partial', notReadBack: 'socket hang up' });
    expect(org.users.find((user) => user.id === ACME.users.paul)?.isActive).toBe(true);
    expect(stderr).toContain(
      'the users were not read again once written (socket hang up): each write is as the org ' +
        'answered it, and the next plan reads them',
    );
    const kept = new UsersRunStore({ root: join(journal, 'users') }).fileOf(ACME.organizationId, 1);
    expect((JSON.parse(readFileSync(kept, 'utf8')) as { status: string }).status).toBe('partial');
  });

  it('ends on 3, partial, when the session ends part way: what it gave, what it did not and the way on, and the audit trail counts it', async () => {
    const { org } = reach(acmeSetup());
    const query = org.connection.query.bind(org.connection);
    org.connection.query = ((soql: string) =>
      org.assignments.length > 0
        ? Promise.reject(
            Object.assign(new Error('Session expired or invalid'), {
              errorCode: 'INVALID_SESSION_ID',
            }),
          )
        : query(soql)) as typeof org.connection.query;

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(3);
    const json = answer();
    expect(usersApplyAnswerSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({
      run: 1,
      status: 'partial',
      stopped: {
        cause: 'session',
        reason: 'INVALID_SESSION_ID: Session expired or invalid',
      },
    });
    expect(stderr).toContain(
      'stopped before its end: the session of the org ended ' +
        '(INVALID_SESSION_ID: Session expired or invalid)',
    );
    expect(stderr).toMatch(/^ {2}written: .*permission set\(s\)/m);
    expect(stderr).toMatch(/^ {2}not written: 1 group\(s\) or queue\(s\), 1 address/m);
    expect(stderr).toContain('gone on with by: the same line with --replaces 1');
    expect(stderr).toMatch(/^undone by: .* remove --org uat --run 1 --yes$/m);
    const [entry] = diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    expect(entry).toMatchObject({ action: 'users_apply', outcome: 'partial', details: { run: 1 } });
    expect(entry?.objects?.length).toBeGreaterThan(0);
  });

  it('says what a call cut once out may have written, never that nothing was written nor that the org refused it', async () => {
    const { org } = reach(acmeSetup());
    const { query, sobject } = org.connection;
    let out = false;
    org.connection.query = ((soql: string) =>
      out ? Promise.reject(new Error('getaddrinfo ENOTFOUND')) : query(soql)) as typeof query;
    // The org gives the sets, its answer never comes back, and no read passes after it.
    org.connection.sobject = ((name: string) => {
      const real = sobject(name) as unknown as Record<
        string,
        (...sent: unknown[]) => Promise<unknown>
      >;
      if (name !== 'PermissionSetAssignment') return real;
      return {
        ...real,
        create: async (...sent: unknown[]) => {
          await real['create']?.(...sent);
          out = true;
          throw new Error('socket hang up');
        },
      };
    }) as unknown as typeof sobject;
    const config = configFile({
      users: [{ username: 'jane.qa@acme.com', permissionSets: ['QA_Tools'], groups: ['QA_Team'] }],
    });

    expect(await run('apply', '--org', 'uat', '--config', config, '--yes', '--json')).toBe(3);

    expect(org.assignments).toHaveLength(1);
    const json = answer();
    expect(usersApplyAnswerSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({
      status: 'partial',
      users: [{ refused: [{ code: 'REQUEST_FAILED', unanswered: true }] }],
    });
    expect(stderr).toMatch(
      /^ {2}jane\.qa@acme\.com\.uat: no answer to permission set QA_Tools added: REQUEST_FAILED/m,
    );
    expect(stderr).not.toContain('refused');
    expect(stderr).not.toContain('written: nothing');
    expect(stderr).toMatch(
      /^ {2}may have been written, no answer came back: 1 permission set\(s\)$/m,
    );
    expect(stderr).toMatch(/^ {2}not written: 1 group\(s\) or queue\(s\)$/m);
    expect(stderr).toMatch(/^undone by: .* remove --org uat --run 1 --yes$/m);
  });

  it('stops at a SIGTERM after the step under way, exits 143, and says a second signal ends it, where nobody is there to press Ctrl-C', async () => {
    let stopped = false;
    reach(
      acmeSetup({
        refuse: () => {
          if (!stopped) {
            stopped = true;
            process.emit('SIGTERM');
          }
          return undefined;
        },
      }),
    );

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(143);
    expect(stderr).toContain(
      'interrupted: the run ends after the step under way, its file saying what it holds ' +
        '(a second signal ends it at once)\n',
    );
    expect(stderr).not.toContain('Ctrl-C again');
  });

  it('asks before it writes, and with no terminal to answer stops on 2, nothing written', async () => {
    const { org } = reach(acmeSetup());

    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--accept-user-emails'),
    ).toBe(2);
    expect(stderr).toContain('give --yes');
    expect(org.writes).toEqual([]);
  });

  it('converges from the run it replaces: what the config no longer names is taken back', async () => {
    const { org } = reach(acmeSetup());
    const first = configFile({
      users: [{ username: 'erp.integration@acme.com', permissionSets: ['QA_Tools'] }],
    });
    expect(await run('apply', '--org', 'uat', '--config', first, '--yes')).toBe(0);
    expect(org.assignments).toHaveLength(1);

    const second = configFile({
      users: [{ username: 'erp.integration@acme.com', permissionSets: [] }],
    });
    expect(
      await run('apply', '--org', 'uat', '--config', second, '--replaces', '1', '--yes', '--json'),
    ).toBe(0);
    expect(org.assignments).toEqual([]);
    const json = answer();
    expect(usersApplyAnswerSchema.parse(json)).toEqual(json);
    expect(json['run']).toBe(2);
  });

  it('says an assignment someone took back before the run came to it gone already, never taken back by the run', async () => {
    const late: { org?: UsersTestOrg } = {};
    const { org } = reach(
      acmeSetup({
        refuse: ({ kind, object }) => {
          if (kind !== 'destroy' || object !== 'PermissionSetAssignment') return undefined;
          late.org?.assignments.splice(0);
          return { code: 'NOT_FOUND', message: 'entity not found' };
        },
      }),
    );
    late.org = org;
    const first = configFile({
      users: [{ username: 'erp.integration@acme.com', permissionSets: ['QA_Tools'] }],
    });
    const second = configFile({
      users: [{ username: 'erp.integration@acme.com', permissionSets: [] }],
    });
    expect(await run('apply', '--org', 'uat', '--config', first, '--yes')).toBe(0);

    expect(await run('apply', '--org', 'uat', '--config', second, '--replaces', '1', '--yes')).toBe(
      0,
    );
    expect(stdout).toContain(
      '  erp.integration@acme.com.uat: permission set QA_Tools taken back already: the org no ' +
        'longer held it\n',
    );
    expect(stdout).not.toContain('erp.integration@acme.com.uat: nothing to do');
  });

  it('refuses to replace a run this machine does not keep for the org, or one replaced already, exit 1', async () => {
    const { org } = reach(acmeSetup());

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--replaces',
        '9',
        '--yes',
        '--json',
      ),
    ).toBe(1);
    expect((answer()['refusals'] as Array<{ code: string }>)[0]?.code).toBe('USERS_RUN_NOT_FOUND');
    expect(org.writes).toEqual([]);

    const config = configFile({ users: [{ username: 'erp.integration@acme.com', frozen: true }] });
    expect(await run('apply', '--org', 'uat', '--config', config, '--yes')).toBe(0);
    expect(await run('apply', '--org', 'uat', '--config', config, '--replaces', '1', '--yes')).toBe(
      0,
    );
    const writes = org.writes.length;
    expect(
      await run('apply', '--org', 'uat', '--config', config, '--replaces', '1', '--yes', '--json'),
    ).toBe(1);
    const refused = (answer()['refusals'] as Array<{ code: string; message: string }>)[0];
    expect(refused?.code).toBe('USERS_RUN_REPLACED');
    expect(refused?.message).toContain('--replaces 2');
    expect(org.writes).toHaveLength(writes);
  });
});

describe('the automation the org runs as users are written', () => {
  const userTrigger = {
    objectApiName: 'User',
    flows: [],
    triggers: [{ name: 'UserTrigger', events: ['beforeUpdate', 'afterUpdate'] }],
  };

  it('refuses a run that fires it, exit 1, nothing written, unless --accept-automation', async () => {
    orgRuns.objects = [userTrigger];
    const { org } = reach(acmeSetup());

    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--json',
      ),
    ).toBe(1);
    const json = answer();
    expect(usersPlanAnswerSchema.parse(json)).toEqual(json);
    expect((json['refusals'] as Array<{ code: string }>).map((r) => r.code)).toEqual([
      'AUTOMATION_NOT_ACCEPTED',
    ]);
    expect(stderr).toContain(
      'uat runs automation as users are written: User: Apex trigger UserTrigger (before and after save)',
    );
    expect(org.writes).toEqual([]);
    expect(orgRuns.asked).toEqual([['User', 'UserLogin']]);

    const accepted = reach(acmeSetup());
    expect(
      await run(
        'apply',
        '--org',
        'uat',
        '--config',
        configFile(),
        '--yes',
        '--accept-user-emails',
        '--accept-automation',
      ),
    ).toBe(0);
    expect(accepted.org.writes.length).toBeGreaterThan(0);
  });

  it('refuses a run whose automation could not be read, unless --accept-automation', async () => {
    orgRuns.throws = new Error('read ECONNRESET');
    reach(acmeSetup());

    expect(
      await run('plan', '--org', 'uat', '--config', configFile(), '--accept-user-emails', '--json'),
    ).toBe(1);
    const refusal = (answer()['refusals'] as Array<{ code: string; message: string }>)[0];
    expect(refusal?.code).toBe('AUTOMATION_NOT_ACCEPTED');
    expect(refusal?.message).toContain('could not be read (read ECONNRESET)');
  });

  it('reads it only on what a run writes: a login frozen, never a permission set given', async () => {
    reach(acmeSetup());
    const frozen = configFile({ users: [{ username: 'erp.integration@acme.com', frozen: true }] });
    expect(await run('plan', '--org', 'uat', '--config', frozen)).toBe(0);
    expect(orgRuns.asked).toEqual([['UserLogin']]);

    orgRuns.asked = [];
    const given = configFile({
      users: [{ username: 'erp.integration@acme.com', permissionSets: ['QA_Tools'] }],
    });
    expect(await run('plan', '--org', 'uat', '--config', given)).toBe(0);
    expect(orgRuns.asked).toEqual([]);
    expect(stdout).toContain('automation: none read: this run writes no user and no login');
  });
});

describe('a removal', () => {
  it('takes a run back, ends on 0, and answers the contract', async () => {
    const { org } = reach(acmeSetup());
    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);

    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--json')).toBe(0);
    const json = answer();
    expect(usersRemoveAnswerSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({ run: 1, status: 'success' });
    expect(org.users.find((user) => user.id === ACME.users.paul)).toMatchObject({
      isActive: false,
      profileId: ACME.profiles.platform,
    });
    expect(org.assignments).toEqual([]);
    expect(org.memberships).toEqual([]);
    expect(stderr).toContain('removal of run 1 of the users of uat: success');
  });

  it("adds a run and its removal to this machine's audit trail, in counts, naming no user", async () => {
    // A run and its removal from a terminal wrote to the org and left no
    // entry: Reports, Home and sandforge audit said nothing of them.
    reach(acmeSetup());
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const config = configFile();

    await run('plan', '--org', 'uat', '--config', config);
    expect(
      await run('apply', '--org', 'uat', '--config', config, '--dry-run', '--accept-user-emails'),
    ).toBe(0);
    expect(trail()).toEqual([]);

    expect(
      await run('apply', '--org', 'uat', '--config', config, '--yes', '--accept-user-emails'),
    ).toBe(0);
    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes')).toBe(0);
    // A removal refused before it reads a user writes nothing, and adds none.
    expect(await run('remove', '--org', 'uat', '--run', '7', '--yes')).toBe(1);

    expect(
      trail().map((e) => [
        e.action,
        e.module,
        e.outcome,
        e.surface,
        e.orgAlias,
        e.orgId,
        e.details,
      ]),
    ).toEqual([
      [
        'users_apply',
        'recovery',
        'success',
        'cli',
        'uat',
        ACME.organizationId,
        { run: 1, emailsToPeople: 1 },
      ],
      ['cleanup_delete', 'recovery', 'success', 'cli', 'uat', ACME.organizationId, { run: 1 }],
    ]);
    const [applied, removed] = trail();
    expect(applied.objects).toEqual([
      { objectApiName: 'User', created: 0, updated: 2, deleted: 0, failed: 0 },
      { objectApiName: 'UserLogin', created: 0, updated: 2, deleted: 0, failed: 0 },
      { objectApiName: 'PermissionSetAssignment', created: 2, updated: 0, deleted: 0, failed: 0 },
      { objectApiName: 'GroupMember', created: 1, updated: 0, deleted: 0, failed: 0 },
    ]);
    expect(removed.objects).toEqual([
      { objectApiName: 'User', created: 0, updated: 1, deleted: 0, failed: 0 },
      { objectApiName: 'UserLogin', created: 0, updated: 2, deleted: 0, failed: 0 },
      { objectApiName: 'PermissionSetAssignment', created: 0, updated: 0, deleted: 2, failed: 0 },
      { objectApiName: 'GroupMember', created: 0, updated: 0, deleted: 1, failed: 0 },
    ]);
    // Counts and names of objects alone: no username, no address.
    expect(readFileSync(auditTrailFileOf(auditTrailFolderOf()), 'utf8')).not.toMatch(
      /acme\.com|\.invalid|@/,
    );
  });

  it('says the permission set license a set needs in the plan, the run and the removal, each by name', async () => {
    const { org } = reach(acmeLicensedSetup());
    const config = configFile({
      users: [{ username: 'jane.qa@acme.com', permissionSets: ['Report_Builder'] }],
    });

    expect(await run('plan', '--org', 'uat', '--config', config)).toBe(0);
    expect(stdout).toContain(
      '  jane.qa@acme.com.uat (jane.qa@acme.com in the config): permission set license ' +
        'ReportBuilderPsl added, permission set Report_Builder added',
    );
    expect(stdout).toContain('licenses: permission set license Report Builder 0 of 2 used, 1 more');
    expect(await run('apply', '--org', 'uat', '--config', config, '--yes')).toBe(0);
    expect(org.licenseAssignments).toHaveLength(1);
    // The org takes the license back itself with the last set that needs it.
    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes')).toBe(0);
    expect(stdout).toContain('removal of run 1 of the users of uat: success');
    expect(stdout).toContain('  jane.qa@acme.com.uat: permission set Report_Builder taken back\n');
    expect(stdout).toContain(
      '  jane.qa@acme.com.uat: permission set license ReportBuilderPsl taken back by the org ' +
        'already, with the last permission set that needed it\n',
    );
    expect(org.licenseAssignments).toEqual([]);
    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--json')).toBe(0);
    expect(answer()['users']).toEqual([
      { username: 'jane.qa@acme.com.uat', userId: ACME.users.jane, undone: [] },
    ]);
  });

  it('says the license the org took back with the last set gone already, run or removal, and the audit trail counts it apart', async () => {
    // A run that converged took the set back, then sent the delete of the
    // license the org had taken back with it: answered
    // INVALID_CROSS_REFERENCE_KEY, the run said nothing of it.
    const { org } = reach(acmeLicensedSetup());
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const withSet = configFile({
      users: [{ username: 'jane.qa@acme.com', permissionSets: ['Report_Builder'] }],
    });
    const without = configFile({ users: [{ username: 'jane.qa@acme.com', permissionSets: [] }] });
    const gone =
      '  jane.qa@acme.com.uat: permission set license ReportBuilderPsl taken back by the org ' +
      'already, with the last permission set that needed it\n';

    expect(await run('apply', '--org', 'uat', '--config', withSet, '--yes')).toBe(0);
    expect(org.licenseAssignments).toHaveLength(1);
    expect(
      await run('apply', '--org', 'uat', '--config', without, '--replaces', '1', '--yes', '--json'),
    ).toBe(0);
    expect(stderr).toContain('  jane.qa@acme.com.uat: permission set Report_Builder taken back\n');
    expect(stderr).toContain(gone);
    const json = answer();
    expect(usersApplyAnswerSchema.parse(json)).toEqual(json);
    expect(json['status']).toBe('success');
    expect((json['users'] as Array<Record<string, unknown>>)[0]?.['alreadyGone']).toEqual([
      { what: 'permissionSetLicense', name: 'ReportBuilderPsl', to: 'removed' },
    ]);
    expect(org.writes.filter((w) => w.kind === 'destroy').map((w) => w.object)).toEqual([
      'PermissionSetAssignment',
    ]);

    expect(
      await run('apply', '--org', 'uat', '--config', withSet, '--replaces', '2', '--yes'),
    ).toBe(0);
    expect(await run('remove', '--org', 'uat', '--run', '3', '--yes')).toBe(0);
    expect(stdout).toContain(gone);

    const goneWithTheSet = [
      { objectApiName: 'PermissionSetAssignment', created: 0, updated: 0, deleted: 1, failed: 0 },
      {
        objectApiName: 'PermissionSetLicenseAssign',
        created: 0,
        updated: 0,
        deleted: 0,
        failed: 0,
        goneWithTheRun: 1,
      },
    ];
    expect(trail().map((entry) => [entry.action, entry.details['run'], entry.objects])).toEqual([
      ['users_apply', 1, expect.any(Array)],
      ['users_apply', 2, goneWithTheSet],
      ['users_apply', 3, expect.any(Array)],
      ['cleanup_delete', 3, goneWithTheSet],
    ]);
  });

  it('refuses a run this machine does not keep, exit 1, asking nothing and writing nothing', async () => {
    const { org } = reach(acmeSetup());

    expect(await run('remove', '--org', 'uat', '--run', '7', '--json')).toBe(1);
    const json = answer();
    expect(usersRemoveAnswerSchema.parse(json)).toEqual(json);
    expect((json['refusals'] as Array<{ code: string }>)[0]?.code).toBe('USERS_RUN_NOT_FOUND');
    expect(org.writes).toEqual([]);
  });

  it('refuses to remove or to replace a run still writing, exit 1, asking nothing and writing nothing', async () => {
    const { org } = reach(acmeSetup());
    const config = configFile({ users: [{ username: 'erp.integration@acme.com', frozen: true }] });
    const store = new UsersRunStore({ root: join(journal, 'users') });
    const begun = await store.begin(ACME.organizationId, {
      status: 'running',
      startedAt: '2026-11-18T09:00:00.000Z',
      emailsToPeople: 0,
      users: [],
    });
    const refusedWith = (message: string) => {
      const json = answer();
      expect(json['refusals']).toEqual([{ code: 'USERS_RUN_AT_WORK', message }]);
      expect(org.writes).toEqual([]);
    };

    // With no --yes, no question either: it would be answered for nothing.
    for (const flags of [[], ['--preview'], ['--yes']]) {
      expect(await run('remove', '--org', 'uat', '--run', '1', ...flags, '--json')).toBe(1);
      refusedWith('run 1 is still writing: undo it once it has ended');
    }
    const replace = ['--org', 'uat', '--config', config, '--replaces', '1', '--json'];
    expect(await run('plan', ...replace)).toBe(1);
    refusedWith('run 1 is still writing: replace it once it has ended');
    expect(await run('apply', ...replace, '--yes')).toBe(1);
    refusedWith('run 1 is still writing: replace it once it has ended');

    // Ended, it is replaced.
    await store.write({ ...begun, status: 'success', endedAt: '2026-11-18T09:01:00.000Z' });
    expect(await run('apply', ...replace, '--yes')).toBe(0);
  });

  it('ends on 3 when the org refuses to put a user back, the user kept and named', async () => {
    const setup = acmeSetup();
    const { org } = reach(setup);
    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);
    // The same org, now refusing to deactivate paul: a user a workflow names.
    const refusing = usersTestOrg({
      ...setup,
      users: org.users,
      assignments: org.assignments,
      memberships: org.memberships,
      refuse: ({ object, row }) =>
        object === 'User' && row['IsActive'] === false
          ? { code: 'CANNOT_UPDATE_DEFAULT_WORKFLOW_USER', message: 'the default workflow user' }
          : undefined,
    });
    const conn = vi.mocked(makeConn).mock.results[0]?.value as Record<string, unknown>;
    vi.mocked(makeConn).mockReturnValue({
      ...conn,
      ...refusing.connection,
      query: (soql: string) =>
        /FROM Organization\b/.test(soql)
          ? (conn['query'] as (s: string) => Promise<unknown>)(soql)
          : refusing.connection.query(soql),
    } as unknown as Connection);

    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--json')).toBe(3);
    const json = answer();
    expect(usersRemoveAnswerSchema.parse(json)).toEqual(json);
    expect(json['status']).toBe('partial');
    expect(stderr).toContain('CANNOT_UPDATE_DEFAULT_WORKFLOW_USER');
  });

  it('takes back what the org gave in the call a run was killed in, says so, and ends on 3 for a run that names no call', async () => {
    const { org } = reach(acmeSetup());
    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);
    // The file as the run left it, killed as it gave the permission set.
    const store = new UsersRunStore({ root: join(journal, 'users') });
    const ended = await store.read(ACME.organizationId, 1);
    if (!ended) throw new Error('no run');
    const [assignment] = org.assignments;
    if (!assignment) throw new Error('nothing given');
    org.stamps.set(assignment.id, ended.startedAt);
    const { endedAt, ...running } = ended;
    expect(endedAt).toBeDefined();
    const cut = {
      ...running,
      status: 'running' as const,
      users: ended.users.map((user) => ({
        ...user,
        accesses: user.accesses.filter((access) => access.id !== assignment.id),
      })),
    };
    await store.write({
      ...cut,
      openCalls: [
        {
          at: ended.startedAt,
          gives: [
            {
              userId: assignment.assigneeId,
              what: 'permissionSet',
              name: 'QA_Tools',
              of: ACME.permissionSets.qaTools,
            },
          ],
          sets: [],
          asks: [],
        },
      ],
    });

    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--json')).toBe(0);
    expect(usersRemoveAnswerSchema.parse(answer())).toMatchObject({ status: 'success' });
    expect(org.assignments).toEqual([]);
    expect(stderr).toContain(
      'run 1 never read the answer of a call that had 1 change(s) to make: 1 of them read in the ' +
        "org, and taken as the run's",
    );

    await store.write(cut);
    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes')).toBe(3);
    expect(stdout).toContain('does not say what it was giving as it stopped');
  });

  it('refuses a removal that fires the org’s automation, exit 1, unless --accept-automation', async () => {
    const { org } = reach(acmeSetup());
    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);
    const writes = org.writes.length;
    orgRuns.objects = [
      {
        objectApiName: 'User',
        flows: [],
        triggers: [{ name: 'UserTrigger', events: ['afterUpdate'] }],
      },
    ];

    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--json')).toBe(1);
    const json = answer();
    expect(usersRemoveAnswerSchema.parse(json)).toEqual(json);
    expect((json['refusals'] as Array<{ code: string }>)[0]?.code).toBe('AUTOMATION_NOT_ACCEPTED');
    expect(org.writes).toHaveLength(writes);

    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--accept-automation')).toBe(
      0,
    );
  });

  it('says of each user what a removal would take back and what it would keep, writing nothing, and asks about that', async () => {
    const { org } = reach(acmeSetup());
    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);
    const writes = org.writes.length;
    orgRuns.objects = [
      {
        objectApiName: 'User',
        flows: [],
        triggers: [{ name: 'UserTrigger', events: ['afterUpdate'] }],
      },
    ];
    // Someone gave paul a third profile since.
    const paul = org.users.find((user) => user.id === ACME.users.paul);
    if (!paul) throw new Error('no paul');
    paul.profileId = ACME.profiles.standard;

    const line = ['remove', '--org', 'uat', '--run', '1'];
    // The profile changed since stays: the removal ends partial, and its preview says so by its exit.
    expect(await run(...line, '--preview', '--accept-automation')).toBe(3);
    const goes = [
      '  jane.qa@acme.com.uat: group QA_Team taken back, permission set QA_Tools taken back, frozen',
      '  paul.qa@acme.com.uat: permission set group Support_Bundle taken back, deactivated',
      '  erp.integration@acme.com.uat: unfrozen',
    ];
    for (const said of goes) expect(stdout).toContain(`${said}\n`);
    expect(stdout).toContain(
      '  paul.qa@acme.com.uat: would leave out profile Standard Platform User in place of ' +
        'Standard User: its profile was changed since the run, to Standard User: ' +
        '--include-changed puts Standard Platform User back\n',
    );
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'Run 1 of the users of uat can be undone, in part. Nothing was written. A removal now would ' +
        'end partial, exit 3: 1 change(s) would be kept (paul.qa@acme.com.uat: profile Standard ' +
        'Platform User in place of Standard User: its profile was changed since the run, to ' +
        'Standard User: --include-changed puts Standard Platform User back)',
    );

    expect(await run(...line, '--preview', '--accept-automation', '--json')).toBe(3);
    const json = answer();
    expect(usersRemoveAnswerSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({
      preview: true,
      status: 'partial',
      users: [
        {
          username: 'jane.qa@acme.com.uat',
          undone: [],
          toUndo: [{ what: 'group' }, { what: 'permissionSet' }, { what: 'frozen', to: true }],
        },
        {
          username: 'paul.qa@acme.com.uat',
          undone: [],
          toUndo: [{ what: 'permissionSetGroup' }, { what: 'active', to: false }],
          kept: [{ change: { what: 'profile' } }],
        },
        { username: 'erp.integration@acme.com.uat', undone: [], toUndo: [{ what: 'frozen' }] },
      ],
    });

    // Refused as it stands, it says what it would take back all the same.
    expect(await run(...line, '--preview')).toBe(1);
    for (const said of goes) expect(stdout).toContain(`${said}\n`);
    expect(stdout).not.toContain('can be taken back');
    expect(stderr).toContain('AUTOMATION_NOT_ACCEPTED');

    // On a terminal, the question comes after what goes.
    vi.mocked(confirm).mockImplementationOnce((question) => {
      for (const said of goes) expect(stdout).toContain(`${said}\n`);
      expect(question).toBe('Undo run 1 of the users of uat as above?');
      return Promise.resolve(false);
    });
    expect(await run(...line, '--accept-automation')).toBe(0);
    expect(stdout).toContain('Nothing was written.');
    expect(org.writes).toHaveLength(writes);

    // Told to put the changed profile back too, nothing stays: 0, as the removal, which ends on 3 without.
    expect(await run(...line, '--preview', '--accept-automation', '--include-changed')).toBe(0);
    expect(stdout).toContain('Run 1 of the users of uat can be undone. Nothing was written.');
    expect(await run(...line, '--yes', '--accept-automation')).toBe(3);
  });

  it('previews what a removal would be refused for, writing nothing, and says when nothing refuses it', async () => {
    const { org } = reach(acmeSetup());
    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);
    const writes = org.writes.length;

    expect(await run('remove', '--org', 'uat', '--run', '1', '--preview', '--json')).toBe(0);
    expect(usersRemoveAnswerSchema.parse(answer())).toMatchObject({
      run: 1,
      status: 'success',
      users: [
        { username: 'jane.qa@acme.com.uat', undone: [] },
        { username: 'paul.qa@acme.com.uat', undone: [] },
        { username: 'erp.integration@acme.com.uat', undone: [] },
      ],
      preview: true,
    });
    expect(stderr).toContain('Run 1 of the users of uat can be undone. Nothing was written.');
    orgRuns.objects = [
      {
        objectApiName: 'User',
        flows: [],
        triggers: [{ name: 'UserTrigger', events: ['afterUpdate'] }],
      },
    ];
    expect(await run('remove', '--org', 'uat', '--run', '1', '--preview', '--json')).toBe(1);
    expect((answer()['refusals'] as Array<{ code: string }>)[0]?.code).toBe(
      'AUTOMATION_NOT_ACCEPTED',
    );
    expect(org.writes).toHaveLength(writes);
    expect(await run('remove', '--org', 'uat', '--run', '1', '--preview', '--yes')).toBe(2);
  });
});

describe('in a sandbox the editor marks Staging', () => {
  /** The users of a run that gives one permission set, set up before the sandbox is marked. */
  const given = async (): Promise<UsersTestOrg> => {
    const { org } = reach(acmeSetup());
    const config = configFile({
      users: [{ username: 'erp.integration@acme.com', permissionSets: ['QA_Tools'] }],
    });
    expect(await run('apply', '--org', 'uat', '--config', config, '--yes')).toBe(0);
    expect(org.assignments).toHaveLength(1);
    await keepStagingMark(org.organizationId, true);
    return org;
  };
  /** The config that names no permission set any more: a run that replaces the first takes it back. */
  const without = (): string =>
    configFile({ users: [{ username: 'erp.integration@acme.com', permissionSets: [] }] });
  const codes = (): string[] =>
    ((answer()['refusals'] ?? []) as Array<{ code: string }>).map(({ code }) => code);

  it('takes no access back with --yes without --accept-staging, and says so in the preview: exit 1', async () => {
    const org = await given();

    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--json')).toBe(1);
    expect(usersRemoveAnswerSchema.parse(answer())).toMatchObject({ status: 'failure' });
    expect(codes()).toEqual(['STAGING_UNCONFIRMED']);
    expect(stderr).toContain(
      'refused (STAGING_UNCONFIRMED): uat is a sandbox marked Staging, which may hold real data. ' +
        'SandForge asks before accesses are withdrawn from users there, or more than 10,000 ' +
        'records written. Run refused; give --accept-staging to go on all the same.',
    );
    expect(await run('remove', '--org', 'uat', '--run', '1', '--preview', '--json')).toBe(1);
    expect(codes()).toEqual(['STAGING_UNCONFIRMED']);
    expect(org.assignments).toHaveLength(1);

    expect(await run('remove', '--org', 'uat', '--run', '1', '--preview', '--accept-staging')).toBe(
      0,
    );
    expect(await run('remove', '--org', 'uat', '--run', '1', '--yes', '--accept-staging')).toBe(0);
    expect(org.assignments).toEqual([]);
  });

  it('refuses so a run that takes back what the run it replaces gave, plan and dry run alike', async () => {
    const org = await given();
    const config = without();
    const line = ['--org', 'uat', '--config', config, '--replaces', '1'];

    expect(await run('plan', ...line, '--json')).toBe(1);
    expect(usersPlanAnswerSchema.parse(answer())).toMatchObject({ users: [expect.anything()] });
    expect(codes()).toEqual(['STAGING_UNCONFIRMED']);
    expect(await run('apply', ...line, '--dry-run')).toBe(1);
    expect(stdout).toContain('would be refused (STAGING_UNCONFIRMED)');
    expect(await run('apply', ...line, '--yes')).toBe(1);
    expect(stderr).toContain('refused (STAGING_UNCONFIRMED)');
    expect(org.assignments).toHaveLength(1);

    expect(await run('apply', ...line, '--yes', '--accept-staging')).toBe(0);
    expect(org.assignments).toEqual([]);
  });

  it('asks nothing more of a run that takes no access back, as the page asks nothing', async () => {
    const { org } = reach(acmeSetup());
    await keepStagingMark(org.organizationId, true);

    expect(
      await run('apply', '--org', 'uat', '--config', configFile(), '--yes', '--accept-user-emails'),
    ).toBe(0);
    expect(stderr).not.toContain('STAGING');
  });

  it('begins its question by why it is asked, where a terminal is there to answer', async () => {
    await given();

    expect(await run('remove', '--org', 'uat', '--run', '1')).toBe(2);
    expect(stderr).toContain(
      'uat is a sandbox marked Staging, which may hold real data. Undo run 1 of the users of uat as above?',
    );
    expect(await run('apply', '--org', 'uat', '--config', without(), '--replaces', '1')).toBe(2);
    expect(stderr).toContain(
      'uat is a sandbox marked Staging, which may hold real data. Set up 1 user of uat as above?',
    );
  });
});
