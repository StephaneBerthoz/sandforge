import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refusedByProxy } from '../src/core/common/orgNotReached.js';
import { refusedWithoutAnAnswer } from '../src/core/common/webPage.js';
import { SfNoAnswerError } from '../src/core/connection/SfNoAnswerError.js';
import {
  fitToPaste,
  inCi,
  runDoctor,
  type DoctorAnswer,
  type DoctorDeps,
  type DoctorLine,
} from './doctor.js';
import { commandOf } from './invocation.js';
import { ORG_UNKNOWN, SESSION_REFUSED, SF_TIMEOUT } from './jsonFailure.js';
import type { OrgListRun } from './mcpOrientation.js';
import { SfSessionError, doctorSentence, sessionRefusal, sfDisplayFailure } from './sfFailure.js';

/** The orgs of the fixtures, as `sf org list --json` gives them: what no pasted output may hold. */
const DE = {
  alias: 'acme-dev',
  username: 'dev.owner@example.com',
  orgId: '00D000000000001AAA',
  instanceUrl: 'https://acme-dev.my.salesforce.com',
  isSandbox: false,
  orgEdition: 'Developer Edition',
};
const UAT = {
  alias: 'acme-uat',
  username: 'uat.owner@example.com.uat',
  orgId: '00D000000000002AAA',
  instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
  isSandbox: true,
};
const PROD = {
  alias: 'acme-prod',
  username: 'prod.owner@example.com',
  orgId: '00D000000000003AAA',
  instanceUrl: 'https://acme.my.salesforce.com',
  isSandbox: false,
  orgEdition: 'Enterprise Edition',
};
const SCRATCH = {
  alias: 'feature-1',
  username: 'test-abc@example.com',
  orgId: '00D000000000004AAA',
  instanceUrl: 'https://scratch.my.salesforce.com',
  devHubUsername: 'hub@example.com',
};

/** Whatever of an org a pasted output must never hold. */
const PRIVATE = [DE, UAT, PROD, SCRATCH].flatMap((org) => [
  org.alias,
  org.username,
  org.orgId,
  new URL(org.instanceUrl).host,
]);

/** What `sf org list --json` prints for `orgs`. */
function listOf(orgs: ReadonlyArray<Record<string, unknown>>): OrgListRun {
  const scratch = orgs.filter((org) => 'devHubUsername' in org);
  return {
    stdout: JSON.stringify({
      status: 0,
      result: {
        nonScratchOrgs: orgs.filter((org) => !scratch.includes(org)),
        scratchOrgs: scratch,
      },
    }),
    stderr: '',
    ended: { exitCode: 0 },
  };
}

/** What `sf org list auth --json` prints for `orgs`: every session it holds, its Dev Hub unasked. */
function heldAs(orgs: ReadonlyArray<Record<string, unknown>>): OrgListRun {
  const result = orgs.map((org) => ({
    ...org,
    isScratchOrg: 'devHubUsername' in org,
    isExpired: 'devHubUsername' in org ? false : 'unknown',
  }));
  return { stdout: JSON.stringify({ status: 0, result }), stderr: '', ended: { exitCode: 0 } };
}

const VERSION = '@salesforce/cli/2.159.7 linux-x64 node-v22.11.0';

describe('sandforge doctor', () => {
  let folder: string;
  let said: string[];
  let answered: string[];

  /** A run whose every read is the test's own, a machine where all is in order unless `over` says otherwise. */
  function deps(over: Partial<DoctorDeps> = {}): Partial<DoctorDeps> & Pick<DoctorDeps, 'version'> {
    return {
      version: '1.92.0',
      node: { version: '22.11.0', path: join(folder, 'node', 'bin', 'node') },
      env: { SANDFORGE_JOURNAL_DIR: join(folder, 'journal') },
      cwd: folder,
      terminal: true,
      locate: async () => ({ sf: ['/usr/local/bin/sf'], node: [], runs: '/usr/local/bin/sf' }),
      ask: async () => ({ stdout: `${VERSION}\n`, stderr: '', runs: 1 }),
      listOrgs: async () => listOf([DE, UAT, PROD]),
      listAuths: async () => heldAs([DE, UAT, PROD]),
      readOrg: async () => 'developerEdition',
      sfTimeoutMs: 30_000,
      clock: () => 0,
      say: (line) => said.push(line),
      answer: (text) => answered.push(text),
      ...over,
    };
  }

  /** The line of a check, as printed. */
  function lineOf(check: string): string {
    return said.find((line) => line.includes(check)) ?? '';
  }

  /** The JSON answer of a run with `--json`. */
  function answer(): DoctorAnswer {
    expect(answered).toHaveLength(1);
    return JSON.parse(answered[0] ?? '') as DoctorAnswer;
  }

  /** The statuses of the checks, by check. */
  function statuses(): Record<string, string> {
    return Object.fromEntries(answer().checks.map((line: DoctorLine) => [line.check, line.status]));
  }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-doctor-'));
    said = [];
    answered = [];
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('says each check ok and ends on a seed dry run into the Developer Edition org, on a terminal', async () => {
    const code = await runDoctor({ json: false }, deps());

    expect(code).toBe(0);
    expect(said[0]).toMatch(/^sandforge doctor: what this machine lacks to run SandForge\./);
    expect(said).toContain('ok    SandForge 1.92.0.');
    expect(lineOf('Node.js')).toMatch(/^ok {4}Node\.js 22\.11\.0 \(/);
    expect(lineOf('sf answered')).toBe(
      `ok    sf answered in 0.0 s: ${VERSION} (/usr/local/bin/sf).`,
    );
    expect(lineOf('No proxy')).toMatch(/^ok /);
    expect(lineOf('run files')).toMatch(/^ok .*made by its first run that writes\.$/);
    expect(lineOf('sandforge.yaml')).toBe(
      'ok    No sandforge.yaml in this folder: only sandforge env reads one.',
    );
    expect(lineOf('sf holds')).toBe(
      'ok    sf holds 3 orgs: 1 Developer Edition org, 1 sandbox, 1 production org.',
    );
    // Each org under it, with what SandForge does there, and the warning before a paste.
    expect(said.filter((line) => /^ {8}acme-/.test(line))).toEqual([
      '        acme-dev   Developer Edition org  SandForge writes to it',
      '        acme-prod  production org         SandForge writes nothing to it',
      '        acme-uat   sandbox                SandForge writes to it',
    ]);
    expect(said).toContain(
      '      Hide these aliases before you paste this in public: an alias can name a client.',
    );
    expect(said.slice(-3)).toEqual([
      `next  ${commandOf('seed')} --target acme-dev --template prebuilt-minimal-demo --dry-run`,
      '      A dry run of a seed into acme-dev: it writes nothing, and says what filling the org ' +
        'from a demo template would write.',
      'Nothing here blocks a run.',
    ]);
    expect(answered).toEqual([]);
  });

  it('answers --json with no alias, username, URL or Organization Id, its lines kept off stdout', async () => {
    const code = await runDoctor({ json: true }, deps({ terminal: true }));

    expect(code).toBe(0);
    const json = answer();
    expect(json.ready).toBe(true);
    expect(json.sandforge).toBe('1.92.0');
    expect(json.orgs).toEqual({
      scratch: 0,
      sandbox: 1,
      developerEdition: 1,
      production: 1,
      unknown: 0,
      noAlias: 0,
    });
    expect(json.next.line).toBe(
      `${commandOf('seed')} --target <alias> --template prebuilt-minimal-demo --dry-run`,
    );
    expect(statuses()).toEqual({
      sandforge: 'ok',
      node: 'ok',
      sf: 'ok',
      variables: 'ok',
      journal: 'ok',
      envFile: 'ok',
      orgs: 'ok',
    });
    const printed = `${answered.join('')}\n${said.join('\n')}`;
    for (const secret of PRIVATE) expect(printed).not.toContain(secret);
  });

  it('names the permission a command reads an org by, for one sf does not say the kind of', async () => {
    const untyped = { alias: 'acme-new', username: 'new@example.com', instanceUrl: DE.instanceUrl };
    await runDoctor({ json: false }, deps({ listOrgs: async () => listOf([untyped]) }));

    expect(lineOf('sf holds')).toContain(
      'a command that writes reads it first, by the View Setup and Configuration permission of ' +
        'its user, and refuses a production org.',
    );
    expect(lineOf('acme-new')).toContain(
      'SandForge reads what it is before it writes, by the View Setup and Configuration ' +
        'permission of its user, and refuses a production org',
    );
  });

  it('names no alias off a terminal, and leaves the org of its next line to the person', async () => {
    await runDoctor(
      { json: false },
      deps({ terminal: false, listOrgs: async () => listOf([SCRATCH, DE]) }),
    );

    expect(lineOf('sf holds')).toBe(
      'ok    sf holds 2 orgs: 1 scratch org, 1 Developer Edition org. Their aliases are shown on ' +
        'a terminal only.',
    );
    expect(lineOf('next')).toContain('--target <alias> ');
    for (const secret of PRIVATE) expect(said.join('\n')).not.toContain(secret);
  });

  it('fills its next line with a scratch org first, and with no sandbox: the person chooses one', async () => {
    await runDoctor({ json: false }, deps({ listOrgs: async () => listOf([DE, SCRATCH]) }));
    expect(lineOf('next')).toContain('--target feature-1 ');

    said = [];
    const code = await runDoctor({ json: false }, deps({ listOrgs: async () => listOf([UAT]) }));
    expect(code).toBe(0);
    expect(lineOf('next')).toContain('--target <alias> ');
    expect(said.at(-2)).toBe(
      '      Put the alias of a sandbox, a scratch org or a Developer Edition org in place of ' +
        '<alias>: the dry run writes nothing, and says what a run would write.',
    );
  });

  it('says how to install sf where there is none, stops the list of orgs, and ends on 1', async () => {
    let listing: AbortSignal | undefined;
    const code = await runDoctor(
      { json: true },
      deps({
        ask: async () => {
          throw new SfNoAnswerError('missing', 'Salesforce CLI (sf) not found on PATH.');
        },
        locate: async () => ({ sf: [], node: [] }),
        listOrgs: (stopping) => {
          listing = stopping;
          return new Promise((resolve) => {
            stopping?.addEventListener('abort', () =>
              resolve({ stdout: '', stderr: '', ended: { stopped: true } }),
            );
          });
        },
      }),
    );

    expect(code).toBe(1);
    expect(listing?.aborted).toBe(true);
    const json = answer();
    expect(json.ready).toBe(false);
    expect(json.checks.find((line) => line.check === 'sf')).toEqual({
      check: 'sf',
      status: 'fix',
      said:
        'The Salesforce CLI (sf) is not installed, or not on the PATH: SandForge reaches every ' +
        'org through it (https://developer.salesforce.com/tools/salesforcecli).',
      fix: 'npm install -g @salesforce/cli',
    });
    expect(json.checks.find((line) => line.check === 'orgs')?.status).toBe('warn');
    expect(json.orgs).toBeUndefined();
    expect(json.next.line).toBe('npm install -g @salesforce/cli');
    expect(said.at(-1)).toBe('1 line marked fix blocks a run.');
  });

  it('says an sf that printed nothing, and one that ran past its limit, as lines to fix', async () => {
    const silent = await runDoctor(
      { json: false },
      deps({
        ask: async () => {
          throw new SfNoAnswerError('silent', 'printed nothing');
        },
      }),
    );
    expect(silent).toBe(1);
    expect(lineOf('printed nothing')).toBe(
      'fix   sf (/usr/local/bin/sf) ended without an error and printed nothing, through a pipe ' +
        'or to a file.',
    );

    said = [];
    const late = await runDoctor(
      { json: false },
      deps({
        sfTimeoutMs: 30_000,
        ask: async () => {
          throw new SfNoAnswerError('timeout', 'sf did not answer within 30 s');
        },
      }),
    );
    expect(late).toBe(1);
    expect(lineOf('version within')).toBe(
      'fix   sf (/usr/local/bin/sf) did not say its version within 30 s.',
    );
    expect(lineOf('Run "sf --version"')).toContain('"sf plugins"');
  });

  it('says a slow sf as a warning with the time it took, and goes on to the orgs', async () => {
    const times = [0, 13_200];
    const code = await runDoctor({ json: false }, deps({ clock: () => times.shift() ?? 13_200 }));

    expect(code).toBe(0);
    expect(lineOf('sf answered')).toBe(
      `warn  sf answered in 13.2 s: ${VERSION} (/usr/local/bin/sf).`,
    );
    expect(lineOf('sf holds')).toMatch(/^ok /);
  });

  it('says an sf that answered only once its output went to a file, and an sf found in two folders', async () => {
    await runDoctor(
      { json: false },
      deps({
        ask: async () => ({ stdout: VERSION, stderr: '', runs: 2 }),
        locate: async () => ({
          sf: ['/usr/local/bin/sf', '/opt/sf/bin/sf'],
          node: [],
          runs: '/usr/local/bin/sf',
        }),
      }),
    );

    expect(lineOf('pipe')).toMatch(/^warn {2}sf printed nothing to a pipe, and answered once/);
    expect(lineOf('folders of the PATH')).toBe(
      'warn  sf is found in 2 folders of the PATH: /usr/local/bin, /opt/sf/bin. The first one runs.',
    );
  });

  it('asks the person to sign in to an org when sf holds none, and ends on 1', async () => {
    const code = await runDoctor(
      { json: true },
      deps({
        listOrgs: async () => ({
          stdout: JSON.stringify({ status: 1, name: 'noOrgsFound', message: 'No orgs found.' }),
          stderr: '',
          ended: { exitCode: 1 },
        }),
      }),
    );

    expect(code).toBe(1);
    const orgs = answer().checks.find((line) => line.check === 'orgs');
    expect(orgs?.status).toBe('fix');
    expect(orgs?.said).toContain('sf holds no org a command can name.');
    expect(orgs?.fix).toBe('sf org login web --alias DEV');
    expect(answer().next.line).toBe('sf org login web --alias DEV');
  });

  describe('a scratch org its Dev Hub did not answer for, which sf leaves out of its list', () => {
    const SECOND = { ...SCRATCH, alias: 'feature-2', username: 'test-def@example.com' };
    const fix =
      '"sf org list auth" names every org sf is signed in to. With no network, or behind a proxy ' +
      'that refuses sf, run this again once sf goes through.';

    it('is counted beside the list, where it went unsaid', async () => {
      const code = await runDoctor(
        { json: true },
        deps({ listAuths: async () => heldAs([DE, UAT, PROD, SCRATCH, SECOND]) }),
      );

      expect(code).toBe(0);
      expect(answer().checks.find((line) => line.check === 'orgs')).toEqual({
        check: 'orgs',
        status: 'warn',
        said:
          'sf holds 3 orgs: 1 Developer Edition org, 1 sandbox, 1 production org. 2 more scratch ' +
          'orgs are not in its list: their Dev Hub did not answer sf, or no longer counts them ' +
          'as active. Their aliases are shown on a terminal only.',
        fix,
      });
      expect(answer().orgs).toMatchObject({ scratch: 0, scratchNotListed: 2 });
      for (const secret of PRIVATE) expect(answered.join('')).not.toContain(secret);
    });

    it('sends no one to sign in to a first org who holds one', async () => {
      const code = await runDoctor(
        { json: true },
        deps({ listOrgs: async () => listOf([]), listAuths: async () => heldAs([SCRATCH]) }),
      );

      expect(code).toBe(1);
      expect(answer().checks.find((line) => line.check === 'orgs')).toEqual({
        check: 'orgs',
        status: 'fix',
        said:
          'sf lists no org a command can name. 1 more scratch org is not in its list: its Dev Hub ' +
          'did not answer sf, or no longer counts it as active.',
        fix: `${fix} To sign in to another org: sf org login web --alias DEV`,
      });
    });

    it('blocks nothing beside production orgs alone: SandForge may write to it', async () => {
      const code = await runDoctor(
        { json: false },
        deps({
          listOrgs: async () => listOf([PROD]),
          listAuths: async () => heldAs([PROD, SCRATCH]),
        }),
      );

      expect(code).toBe(0);
      expect(lineOf('sf holds')).toBe(
        'warn  sf holds 1 org: 1 production org. 1 more scratch org is not in its list: its Dev ' +
          'Hub did not answer sf, or no longer counts it as active. SandForge writes to none of ' +
          'those listed: only to a sandbox, a scratch org or a Developer Edition org.',
      );
    });

    it('is not looked for where sf gives no such list, and stopped with the list where sf does not answer', async () => {
      const failed = async (): Promise<OrgListRun> => {
        throw new Error('no temp folder');
      };
      expect(await runDoctor({ json: true }, deps({ listAuths: failed }))).toBe(0);
      expect(statuses()['orgs']).toBe('ok');

      let asked: AbortSignal | undefined;
      await runDoctor(
        { json: false },
        deps({
          ask: async () => {
            throw new SfNoAnswerError('missing', 'Salesforce CLI (sf) not found on PATH.');
          },
          listAuths: async (stopping) => {
            asked = stopping;
            return heldAs([]);
          },
        }),
      );
      expect(asked?.aborted).toBe(true);
    });
  });

  it('calls no machine ready whose orgs are all production ones', async () => {
    const code = await runDoctor({ json: false }, deps({ listOrgs: async () => listOf([PROD]) }));

    expect(code).toBe(1);
    expect(lineOf('sf holds')).toMatch(
      /^fix {3}sf holds 1 org: 1 production org\. SandForge writes to none of them/,
    );
    expect(lineOf('next')).toBe('next  sf org login web --alias DEV');
  });

  it('says a list sf could not give in its own words, without the username or the host it named', async () => {
    const code = await runDoctor(
      { json: true },
      deps({
        listOrgs: async () => ({
          stdout: JSON.stringify({
            status: 1,
            name: 'AuthDecryptError',
            message: `Failed to decrypt the auth of ${PROD.username} at ${PROD.instanceUrl}`,
          }),
          stderr: '',
          ended: { exitCode: 1 },
        }),
      }),
    );

    expect(code).toBe(1);
    expect(answer().checks.find((line) => line.check === 'orgs')).toEqual({
      check: 'orgs',
      status: 'fix',
      said:
        '"sf org list" gave no list of orgs: it ended with exit 1: AuthDecryptError, Failed to ' +
        'decrypt the auth of <username> at <url>.',
      fix: 'Run "sf org list" in a terminal to see why.',
    });
  });

  it('names the variables that change how sf reaches Salesforce, never their values', async () => {
    await runDoctor(
      { json: false },
      deps({
        env: {
          SANDFORGE_JOURNAL_DIR: join(folder, 'journal'),
          HTTPS_PROXY: 'http://someone:hunter2@proxy.internal:8080',
          all_proxy: 'socks5://proxy.internal:1080',
          SF_ACCESS_TOKEN: 'a-session-token-value',
          SF_EMPTY: '',
        },
      }),
    );

    expect(lineOf('by name')).toBe(
      'ok    Variables that change how sf reaches Salesforce, by name: HTTPS_PROXY, ALL_PROXY, ' +
        'SF_ACCESS_TOKEN.',
    );
    expect(said.join('\n')).not.toMatch(/hunter2|proxy\.internal|a-session-token-value/);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says a journal folder SandForge cannot write to, and the variable that names another',
    async () => {
      const journal = join(folder, 'journal');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(journal);
      chmodSync(journal, 0o500);
      try {
        const code = await runDoctor({ json: false }, deps());
        expect(code).toBe(1);
        expect(lineOf('run files')).toMatch(/^fix {3}SandForge cannot write to .*\(EACCES\)\.$/);
        expect(said).toContain(
          '        Give your user write access to it, or set SANDFORGE_JOURNAL_DIR to a folder it can write to.',
        );
      } finally {
        chmodSync(journal, 0o700);
      }
    },
  );

  it('names the journal folder of the variable only on a terminal, where it may name a client', async () => {
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(folder, 'journal'));
    await runDoctor({ json: true }, deps());
    expect(answer().checks.find((line) => line.check === 'journal')?.said).toBe(
      'SandForge keeps its run files in the folder SANDFORGE_JOURNAL_DIR names, and can write there.',
    );
  });

  it('checks the sandforge.yaml of the folder as env validate does, its issue quoted on a terminal alone', async () => {
    writeFileSync(join(folder, 'sandforge.yaml'), 'version: 9\nname: demo\n');
    const code = await runDoctor({ json: false }, deps());
    expect(lineOf('sandforge.yaml')).toMatch(
      /^warn {2}Only sandforge env reads the sandforge\.yaml of this folder, and it does not validate, \d+ issues?: /,
    );
    expect(said).toContain(`        ${commandOf('env')} validate`);
    // A seed, a clone or a Sync reads no such file: the report goes on to its first line.
    expect(code).toBe(0);
    expect(lineOf('next')).toContain(`${commandOf('seed')} --target acme-dev`);
    expect(said.at(-1)).toBe('Nothing here blocks a run.');

    said = [];
    await runDoctor({ json: true }, deps());
    expect(answer().checks.find((line) => line.check === 'envFile')?.said).toMatch(
      /^Only sandforge env reads the sandforge\.yaml of this folder, and it does not validate, \d+ issues?\.$/,
    );
    expect(statuses().envFile).toBe('warn');
    expect(answer().ready).toBe(true);
  });

  it('says a valid sandforge.yaml, and the variables it reads that are not set', async () => {
    writeFileSync(
      join(folder, 'sandforge.yaml'),
      JSON.stringify({
        version: 1,
        name: 'demo',
        orgs: { uat: { alias: { env: 'SF_UAT_ALIAS' } } },
        resources: {
          accounts: {
            kind: 'seed',
            seed: 42,
            objects: [
              {
                object: 'Account',
                count: 2,
                fields: [
                  {
                    fieldApiName: 'Name',
                    ruleType: 'faker',
                    config: { fakerMethod: 'company.name' },
                  },
                ],
              },
            ],
          },
        },
      }),
    );
    const code = await runDoctor({ json: false }, deps());

    expect(code).toBe(0);
    expect(lineOf('sandforge.yaml')).toBe(
      'warn  The sandforge.yaml of this folder is valid: 1 resource, and it reads a variable not ' +
        'set here: SF_UAT_ALIAS.',
    );
  });

  describe('--org', () => {
    it('says a session sf refused, in its words, with the line that signs in again', async () => {
      const code = await runDoctor(
        { json: true, org: DE.alias },
        deps({
          readOrg: async (alias) => {
            throw new SfSessionError(
              alias,
              `sf could not show ${alias}: Error authenticating with the refresh token of ` +
                `${DE.username} due to: expired access/refresh token`,
              SESSION_REFUSED,
            );
          },
        }),
      );

      expect(code).toBe(1);
      expect(answer().checks.find((line) => line.check === 'org')).toEqual({
        check: 'org',
        status: 'fix',
        said:
          'sf could not show <alias>: Error authenticating with the refresh token of <username> ' +
          'due to: expired access/refresh token Nothing was read from <alias>.',
        fix: 'sf org login web --alias <alias>',
      });
      for (const secret of PRIVATE) expect(answered.join('')).not.toContain(secret);
    });

    it('hides the host of an org it could not reach under --json, as Node and sf name it bare', async () => {
      const host = new URL(UAT.instanceUrl).host;
      const failures: ReadonlyArray<[Error, string]> = [
        [
          Object.assign(
            new Error(
              `request to ${UAT.instanceUrl}/services/data/v66.0/query?q=SELECT+Id failed, ` +
                `reason: getaddrinfo ENOTFOUND ${host}`,
            ),
            { code: 'ENOTFOUND' },
          ),
          'request to <url> failed, reason: getaddrinfo ENOTFOUND <host>',
        ],
        [
          Object.assign(new Error(`connect ETIMEDOUT ${host}:443`), { code: 'ETIMEDOUT' }),
          'connect ETIMEDOUT <host>:443',
        ],
        [
          new SfSessionError(
            UAT.alias,
            `sf could not show ${UAT.alias}: Error authenticating with the refresh token due ` +
              `to: getaddrinfo ENOTFOUND ${host}`,
            SESSION_REFUSED,
          ),
          'sf could not show <alias>: Error authenticating with the refresh token due to: ' +
            'getaddrinfo ENOTFOUND <host> Nothing was read from <alias>.',
        ],
        [
          Object.assign(new Error('connect ECONNREFUSED proxy.acme-corp.example:8080'), {
            code: 'ECONNREFUSED',
          }),
          'connect ECONNREFUSED <host>:8080',
        ],
      ];
      for (const [failure, words] of failures) {
        said = [];
        answered = [];
        await runDoctor(
          { json: true, org: UAT.alias },
          deps({
            readOrg: async () => {
              throw failure;
            },
          }),
        );
        expect(answer().checks.find((line) => line.check === 'org')?.said).toBe(words);
        const printed = `${answered.join('')}\n${said.join('\n')}`;
        for (const secret of [...PRIVATE, 'acme-corp']) expect(printed).not.toContain(secret);
      }
    });

    /** The line `--org` gave of an org whose read failed with `failure`, under --json. */
    async function orgFailing(
      failure: Error,
      org: string = UAT.alias,
      over: Partial<DoctorDeps> = {},
    ): Promise<DoctorLine | undefined> {
      said = [];
      answered = [];
      await runDoctor(
        { json: true, org },
        deps({
          ...over,
          readOrg: async () => {
            throw failure;
          },
        }),
      );
      return answer().checks.find((line) => line.check === 'org');
    }

    it('says the proxy that refused the call and what to do about it, its address and the host hidden', async () => {
      const host = new URL(UAT.instanceUrl).host;
      const proxy = {
        namedBy: 'HTTPS_PROXY',
        address: 'http://proxy.acme-corp.example:8080',
        signsIn: false,
      };
      for (const [status, words, fix] of [
        [
          407,
          'refused the call to <host>: it asks for a user and a password (HTTP 407 Proxy ' +
            'Authentication Required).',
          /^Put the user and the password it asks for in HTTPS_PROXY/,
        ],
        [
          403,
          'refused the call to <host> (HTTP 403 Forbidden).',
          /^Ask whoever runs that proxy to allow \*\.salesforce\.com on port 443, <host> among them\./,
        ],
        [502, 'could not reach <host> (HTTP 502 Bad Gateway).', /^Try again in a moment\./],
      ] as const) {
        const line = await orgFailing(refusedByProxy(status, host, proxy));

        expect(line?.said).toBe(
          `<alias> was not reached. The proxy HTTPS_PROXY names, <url>, ${words}`,
        );
        expect(line?.fix).toMatch(fix);
        expect(answer().next.line).toBe(line?.fix);
        const printed = `${answered.join('')}\n${said.join('\n')}`;
        for (const secret of [...PRIVATE, 'acme-corp']) expect(printed).not.toContain(secret);
      }
    });

    it('says a page Salesforce answered in one sentence, never its markup', async () => {
      const down = Object.assign(new Error(refusedWithoutAnAnswer(503, '<html>Down</html>')), {
        name: 'ERROR_HTTP_503',
        errorCode: 'ERROR_HTTP_503',
      });
      expect((await orgFailing(down))?.said).toBe(
        'ERROR_HTTP_503: HTTP 503 Service Unavailable, with a web page where the API of ' +
          'Salesforce answers data. Salesforce may be down: status.salesforce.com says so. If it ' +
          'announces nothing, open the org in a browser on this machine to see whose page it is.',
      );
      expect((await orgFailing(new Error('<html><head><title>Denied</title>')))?.said).toBe(
        '[a web page]',
      );
    });

    it('sends an org it could not reach back to the network, where a sign-in changes nothing', async () => {
      const host = new URL(UAT.instanceUrl).host;
      for (const failure of [
        Object.assign(new Error(`connect ETIMEDOUT ${host}:443`), { code: 'ETIMEDOUT' }),
        new SfSessionError(
          UAT.alias,
          `sf could not show ${UAT.alias}: Error authenticating with the refresh token due ` +
            `to: getaddrinfo ENOTFOUND ${host}`,
          SESSION_REFUSED,
        ),
      ]) {
        const line = await orgFailing(failure);
        expect(line?.status).toBe('fix');
        expect(line?.fix).toBe(
          'Run this again once the org answers: behind a proxy, sf and SandForge go through the ' +
            'one HTTPS_PROXY names, and the line of the variables above says whether it is set.',
        );
        expect(answer().next.line).toBe(line?.fix);
      }
    });

    it('ends a long refusal on a whole sentence, where it was cut in the middle of a word', async () => {
      const long = `The org refused the call. ${'It says why at length, in many words. '.repeat(20)}`;
      const line = await orgFailing(new Error(long));

      expect(line?.said.length).toBeGreaterThan(300);
      expect(line?.said.length).toBeLessThanOrEqual(400);
      expect(line?.said).toMatch(/ in many words\.$/);
    });

    it('names a new scratch org for one Salesforce deleted, which no sign-in brings back', async () => {
      const line = await orgFailing(
        new Error(
          `The scratch org '${UAT.alias}' expired on 2020-01-31: Salesforce deletes a scratch ` +
            'org when it expires, and no sign-in brings it back. Create a new one ("sf org ' +
            'create scratch") and give its alias.',
        ),
      );
      expect(line?.fix).toBe('sf org create scratch --edition developer --alias <alias>');
    });

    it('signs in to a sandbox and a scratch org at test.salesforce.com, as sf lists them or as the refusal names them', async () => {
      const there = 'sf org login web --alias <alias> --instance-url https://test.salesforce.com';
      const ended = new SfSessionError(
        UAT.alias,
        `sf could not show ${UAT.alias}: expired access/refresh token`,
        SESSION_REFUSED,
      );
      expect((await orgFailing(ended))?.fix).toBe(there);
      const list = { listOrgs: async () => listOf([DE, SCRATCH]) };
      expect((await orgFailing(ended, SCRATCH.alias, list))?.fix).toBe(there);
      expect((await orgFailing(ended, DE.alias, list))?.fix).toBe(
        'sf org login web --alias <alias>',
      );
      // Not on the list: the refusal read the host sf holds for it.
      const unlisted = sessionRefusal('acme-qa', 'acme-qa refused the session', 'sandbox');
      expect((await orgFailing(unlisted, 'acme-qa', list))?.fix).toBe(there);
      expect(answer().next.line).toBe(there);
    });

    it('says it writes nothing to the org --org names, where the kind of that org refuses it', async () => {
      for (const kind of ['production', 'unknown'] as const) {
        said = [];
        const code = await runDoctor(
          { json: false, org: PROD.alias },
          deps({ readOrg: async () => kind }),
        );
        expect(code).toBe(0);
        // The line above it fills the Developer Edition org, never the one it refuses.
        expect(lineOf('next')).toContain('--target acme-dev ');
        expect(said.at(-1)).toBe(
          'Nothing here blocks a run into another org: SandForge writes nothing to acme-prod.',
        );
      }
      said = [];
      await runDoctor({ json: true, org: PROD.alias }, deps({ readOrg: async () => 'production' }));
      expect(said.at(-1)).toMatch(/SandForge writes nothing to <alias>\.$/);
    });

    it('signs in again where the message itself sends to a sign-in, as one with no usable token does', async () => {
      const line = await orgFailing(
        new Error(
          `The Salesforce CLI showed no usable access token for alias '${UAT.alias}'. Sign in ` +
            `again with "sf org login web --alias ${UAT.alias}" where a browser opens.`,
        ),
      );
      expect(line?.fix).toBe(
        'sf org login web --alias <alias> --instance-url https://test.salesforce.com',
      );
    });

    it('sends an sf that did not answer for the org to its display, the line of sf above being fine', async () => {
      const line = await orgFailing(
        new SfSessionError(
          UAT.alias,
          `sf did not answer within 30 s — check the Salesforce CLI. Run "sf org display ` +
            `--target-org ${UAT.alias} --json" in a terminal.`,
          SF_TIMEOUT,
        ),
      );
      expect(answer().checks.find((each) => each.check === 'sf')?.status).toBe('ok');
      expect(line?.fix).toBe(
        'Run "sf org display --target-org <alias> --json" in a terminal to see why.',
      );
    });

    it('signs in to nothing for a failure it cannot tell apart, and leaves it to what was said', async () => {
      const line = await orgFailing(
        Object.assign(new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.'), {
          errorCode: 'REQUEST_LIMIT_EXCEEDED',
        }),
      );
      expect(line).toEqual({
        check: 'org',
        status: 'fix',
        said: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
        fix: 'Deal with what sf or the org said above, then run this again.',
      });
    });

    it('names the alias sf does not know on a terminal, with the line that adds it', async () => {
      await runDoctor(
        { json: false, org: 'acme-qa' },
        deps({
          readOrg: async (alias) => {
            throw new SfSessionError(alias, `sf does not know ${alias}.`, ORG_UNKNOWN);
          },
        }),
      );
      expect(lineOf('does not know')).toBe(
        'fix   sf does not know acme-qa. Nothing was read from acme-qa.',
      );
      expect(said).toContain('        sf org login web --alias acme-qa');
    });

    it('says a refusal of sf without the sentence that sends its reader to this report', async () => {
      await runDoctor(
        { json: false, org: 'acme-qa' },
        deps({
          readOrg: async (alias) => {
            throw sfDisplayFailure(
              alias,
              Object.assign(new Error('Command failed'), {
                stdout: JSON.stringify({ name: 'NamedOrgNotFoundError', message: 'No auth' }),
              }),
            );
          },
        }),
      );
      expect(lineOf('does not know')).toMatch(/^fix {3}sf does not know acme-qa: /);
      expect(said.join('\n')).not.toContain(doctorSentence());
    });

    it('fills its next line with the org it names once SandForge writes there, a sandbox too', async () => {
      const code = await runDoctor(
        { json: false, org: UAT.alias },
        deps({ readOrg: async () => 'sandbox' }),
      );

      expect(code).toBe(0);
      expect(lineOf('session works')).toBe(
        'ok    acme-uat: its session works; a sandbox, which SandForge writes to.',
      );
      expect(lineOf('next')).toContain('--target acme-uat ');
    });

    it('reads no org where sf does not answer', async () => {
      let read = false;
      await runDoctor(
        { json: false, org: DE.alias },
        deps({
          ask: async () => {
            throw new SfNoAnswerError('timeout', 'sf did not answer within 30 s');
          },
          readOrg: async () => {
            read = true;
            return 'developerEdition';
          },
        }),
      );
      expect(read).toBe(false);
      expect(said).toContain('warn  The org --org names was not read: sf did not answer.');
    });

    it('says a production org it names as one SandForge writes nothing to, and leaves it out of the next line', async () => {
      const code = await runDoctor(
        { json: false, org: PROD.alias },
        deps({ readOrg: async () => 'production' }),
      );

      expect(code).toBe(0);
      expect(lineOf('session works')).toBe(
        'warn  acme-prod: its session works; a production org, which SandForge writes nothing ' +
          'to; a clone can read it as its source.',
      );
      expect(lineOf('next')).toContain('--target acme-dev ');
    });
  });
});

describe('what a pasted line holds of what sf said', () => {
  it('hides a username, a URL, an Organization Id, and each alias it is given', () => {
    expect(
      fitToPaste(
        `acme-dev (${DE.username}, ${DE.orgId}) at ${DE.instanceUrl}/services: acme-dev2 stays`,
        ['acme-dev'],
      ),
    ).toBe('<alias> (<username>, <org id>) at <url>: acme-dev2 stays');
  });

  it('hides a bare host of an org, and one a network error names, keeping the hosts every org signs in at', () => {
    expect(
      fitToPaste(
        'getaddrinfo ENOTFOUND acme--uat.sandbox.my.salesforce.com; connect ETIMEDOUT ' +
          'acme.lightning.force.com:443; acme.my.site.com, acme--c.visualforce.com, ' +
          'acme.my.salesforce-setup.com. connect ECONNREFUSED proxy.acme-corp.example:8080; ' +
          'connect ECONNREFUSED 127.0.0.1:8080; getaddrinfo ENOTFOUND login.salesforce.com, ' +
          'test.salesforce.com',
        ['acme'],
      ),
    ).toBe(
      'getaddrinfo ENOTFOUND <host>; connect ETIMEDOUT <host>:443; <host>, <host>, <host>. ' +
        'connect ECONNREFUSED <host>:8080; connect ECONNREFUSED 127.0.0.1:8080; getaddrinfo ' +
        'ENOTFOUND login.salesforce.com, test.salesforce.com',
    );
  });
});

describe('whether the output goes to a CI log', () => {
  it('reads the variables CI services set, and takes CI=false for none', () => {
    expect(inCi({ CI: 'true' })).toBe(true);
    expect(inCi({ CI: '1' })).toBe(true);
    expect(inCi({ TF_BUILD: 'True' })).toBe(true);
    expect(inCi({ JENKINS_URL: 'http://jenkins' })).toBe(true);
    expect(inCi({ CI: 'false' })).toBe(false);
    expect(inCi({})).toBe(false);
  });
});
