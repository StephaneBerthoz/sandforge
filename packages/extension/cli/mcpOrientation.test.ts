import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { InventoryRow, OrgInventory } from '@sandforge/shared';
import { commandOf, typedWord } from './invocation.js';
import { fitsWhole } from './mcpAnswerDigest.js';
import { HOLD_SECONDS_DEFAULT } from './mcpRuns.js';
import { ANY_ORG, type WriteOrgs } from './mcpWriteOrgs.js';
import { leftExitCode, leftJson, leftLines } from './sandforge-audit.js';
import {
  ORGS_TOOL,
  ORGS_UNREAD,
  ORG_LIST_TIMEOUT_MS,
  RUNS_LEFT_TOOL,
  orgsAnswer,
  readTypedWord,
  removalOfLine,
  rowTakeBack,
  runsLeftParts,
  runsLeftSettled,
  sfOrgListReader,
  type OrgListRun,
} from './mcpOrientation.js';
import { doctorSentence } from './sfFailure.js';

/*
 * The two tools that say where an agent stands: the orgs of the CLI, read
 * from a list that holds usernames, URLs and, on an old CLI, tokens, of which
 * nothing but the alias and the kind may come out; and the runs SandForge
 * left in an org, each with the call of this server that takes it back.
 */

/** Names nothing of an org's own: what an answer may never carry. */
const SECRETS = [
  'user@example.invalid',
  'second@example.invalid',
  'https://example.invalid',
  'not-a-token-value',
  'not-a-refresh-value',
  'org-of-the-list',
];

/** An entry of `sf org list --json` as the CLI writes it, with what `orgs` must not say. */
const entry = (over: Record<string, unknown>) => ({
  username: 'user@example.invalid',
  orgId: 'org-of-the-list',
  instanceUrl: 'https://example.invalid',
  loginUrl: 'https://example.invalid',
  accessToken: 'not-a-token-value',
  refreshToken: 'not-a-refresh-value',
  clientApps: { app: { accessToken: 'not-a-token-value', refreshToken: 'not-a-refresh-value' } },
  connectedStatus: 'Unknown',
  ...over,
});

/** The CLI's list: a scratch org, a sandbox, a Developer Edition, a production org and one not typed. */
const LIST = {
  status: 0,
  result: {
    scratchOrgs: [
      entry({ alias: 'SCRATCH', username: 'scratch@example.invalid', devHubUsername: 'x' }),
    ],
    nonScratchOrgs: [
      entry({ alias: 'SB', username: 'sb@example.invalid', isSandbox: true }),
      entry({
        alias: 'DEV',
        username: 'dev@example.invalid',
        isSandbox: false,
        orgEdition: 'Developer Edition',
      }),
      entry({
        alias: 'PROD',
        username: 'prod@example.invalid',
        isSandbox: false,
        orgEdition: 'Enterprise Edition',
      }),
      entry({ alias: 'OLD', username: 'old@example.invalid' }),
      // No alias, an alias that is the username, one with an @, one no tool takes.
      entry({ username: 'second@example.invalid' }),
      entry({ alias: 'same@example.invalid', username: 'same@example.invalid' }),
      entry({ alias: 'me@work', username: 'other@example.invalid' }),
      entry({ alias: 'my org', username: 'spaced@example.invalid' }),
    ],
    // The CLI repeats an entry of nonScratchOrgs in its bucket: counted once.
    sandboxes: [entry({ alias: 'SB', username: 'sb@example.invalid', isSandbox: true })],
    other: [],
    devHubs: [],
  },
};

const ran = (document: unknown, over: Partial<OrgListRun> = {}): (() => Promise<OrgListRun>) => {
  return () =>
    Promise.resolve({
      stdout: JSON.stringify(document),
      stderr: '',
      ended: { exitCode: 0 },
      ...over,
    });
};

const listed = (orgs: string[]): WriteOrgs => ({
  kind: 'listed',
  orgs,
  setBy: ['--write-orgs'],
});

const READ_ONLY: WriteOrgs = { kind: 'none', setBy: ['--read-only'], why: 'readOnly' };

const textOf = (result: { content: Array<{ text: string }> }): string =>
  result.content[0]?.text ?? '';

describe('orgs: what the CLI holds, by alias', () => {
  it('lists each org by alias with what it is and whether SandForge writes there, and no username, URL, Id or token', async () => {
    const result = await orgsAnswer(ran(LIST), ANY_ORG);

    expect(result.isError).toBe(false);
    expect(result.structuredContent.orgs).toEqual([
      {
        alias: 'DEV',
        kind: 'developerEdition',
        writes: 'yes',
        allowed: true,
        why: expect.stringContaining('takes confirm "DEV"') as string,
      },
      {
        alias: 'OLD',
        kind: 'unknown',
        writes: 'ifNotProduction',
        allowed: true,
        why: expect.stringContaining('reads its Organization record first') as string,
      },
      {
        alias: 'PROD',
        kind: 'production',
        writes: 'no',
        allowed: true,
        why: expect.stringContaining('every tool that writes refuses') as string,
      },
      {
        alias: 'SB',
        kind: 'sandbox',
        writes: 'yes',
        allowed: true,
        why: expect.stringContaining('a sandbox') as string,
      },
      {
        alias: 'SCRATCH',
        kind: 'scratch',
        writes: 'yes',
        allowed: true,
        why: expect.stringContaining('a scratch org') as string,
      },
    ]);
    expect(result.structuredContent.notListed).toBe(4);
    expect(result.structuredContent.read).toBe('sf org list --json --skip-connection-status');
    const said = JSON.stringify(result);
    for (const secret of [...SECRETS, 'same@example.invalid', 'me@work', 'my org']) {
      expect(said, secret).not.toContain(secret);
    }
    expect(textOf(result)).toContain('  PROD: SandForge writes nothing to it — a production org');
    expect(textOf(result)).toContain(
      '4 more org(s) of the CLI have no alias a tool takes, and are not listed',
    );
    expect(textOf(result)).toContain('This server writes to any of them a call confirms');
  });

  it('marks the orgs a server held to some orgs writes to, and says of the others what the person changes', async () => {
    const result = await orgsAnswer(ran(LIST), listed(['SB', 'PROD', 'GONE']));
    const orgs = result.structuredContent.orgs as Array<Record<string, unknown>>;
    const of = (alias: string) => orgs.find((org) => org.alias === alias);

    expect(of('SB')).toMatchObject({ writes: 'yes', allowed: true });
    expect(of('SB')?.barred).toBeUndefined();
    // Listed, but a production org: no setting lets a write there.
    expect(of('PROD')).toMatchObject({ kind: 'production', writes: 'no', allowed: true });
    expect(of('DEV')).toMatchObject({ writes: 'no', allowed: false });
    expect(of('DEV')?.why).toContain('which this server does not write to (ORG_NOT_ALLOWED)');
    // What the person changes is said once for every org the setting leaves out.
    expect(of('DEV')?.barred).toBeUndefined();
    expect(result.structuredContent.barred).toContain(
      'so a write to <alias> is refused (ORG_NOT_ALLOWED)',
    );
    expect(result.structuredContent.barred).toContain('adds it to --write-orgs');
    // Not typed by its files, and not listed either: the setting decides first.
    expect(of('OLD')).toMatchObject({ writes: 'no', allowed: false });
    expect(result.structuredContent.writeOrgsNotHeld).toEqual(['GONE']);
    expect(textOf(result)).toContain('This server writes to SB, PROD and GONE alone');
    expect(textOf(result)).toContain(
      'GONE, which this server may write to, is not among the aliases above.',
    );
  });

  it('says an alias of the setting the list does not show may be an older alias of an org it lists, which a call still takes', async () => {
    // sf lists each org by the alias given it last: DEV, given before SB to
    // the same org, is not in the list, and a call to DEV runs.
    const result = await orgsAnswer(ran(LIST), listed(['DEV-FIRST']));

    expect(result.structuredContent.writeOrgsNotHeld).toEqual(['DEV-FIRST']);
    expect(textOf(result)).toContain(
      'sf lists each org by the alias it was given last: an older alias of an org listed above ' +
        'still names that org, and a call to it runs.',
    );
    const free = await orgsAnswer(ran(LIST), ANY_ORG);
    expect(textOf(free)).not.toContain('an older alias');
  });

  it('says a scratch org is listed only if its Dev Hub answered and said it is active, in its answer and its description', async () => {
    // sf drops every scratch org of a Dev Hub that does not answer, with a
    // warning in its log alone; and, without --all, every one not active.
    const words =
      'A scratch org is listed only if its Dev Hub answered and said it is active: one whose ' +
      'Dev Hub is out of reach, or refuses its session, is missing here, counted nowhere.';
    const result = await orgsAnswer(ran(LIST), ANY_ORG);

    expect(textOf(result)).toContain(words);
    expect(ORGS_TOOL.description).toContain(
      'A scratch org is listed only if its Dev Hub answered and said it is active.',
    );
  });

  it('writes to no org of a read-only server, each refused READ_ONLY', async () => {
    const result = await orgsAnswer(ran(LIST), READ_ONLY);
    const orgs = result.structuredContent.orgs as Array<Record<string, unknown>>;

    for (const org of orgs) expect(org.writes, String(org.alias)).toBe('no');
    expect(orgs.find((org) => org.alias === 'SB')?.why).toContain('(READ_ONLY)');
    expect(result.structuredContent.barred).toContain('refused (READ_ONLY)');
    expect(textOf(result)).toContain('This server writes to no org');
  });

  /** The CLI's list of fifty orgs, `client-00-uat` to `client-49-uat`, each with `over`. */
  const fifty = (over: Record<string, unknown>) => ({
    status: 0,
    result: {
      nonScratchOrgs: Array.from({ length: 50 }, (_, at) =>
        entry({
          alias: `client-${String(at).padStart(2, '0')}-uat`,
          username: `u${at}@example.invalid`,
          ...over,
        }),
      ),
    },
  });

  it.each([
    ['held to one org', listed(['client-29-uat'])],
    ['read-only', READ_ONLY],
    ['free', ANY_ORG],
  ] as const)(
    'gives each of fifty orgs whole within an answer of a server %s, what the person changes said once',
    async (_, writeOrgs) => {
      // Sandboxes, and orgs an older CLI signed in to, whose why is the longest.
      for (const over of [{ isSandbox: true }, {}]) {
        const result = await orgsAnswer(ran(fifty(over)), writeOrgs);
        const text = textOf(result);
        const json = JSON.stringify(result.structuredContent);

        expect(fitsWhole(result), `${Buffer.byteLength(text)} / ${Buffer.byteLength(json)}`).toBe(
          true,
        );
        expect((result.structuredContent.orgs as unknown[]).length).toBe(50);
        expect(text.split('To write to ').length - 1).toBe(writeOrgs.kind === 'any' ? 0 : 1);
        expect(json.split('To write to ').length - 1).toBe(writeOrgs.kind === 'any' ? 0 : 1);
      }
    },
  );

  it('answers a CLI that holds no org with an empty list, and the line that signs one in', async () => {
    const result = await orgsAnswer(
      ran(
        { status: 1, name: 'noOrgsFound', message: 'No orgs can be found.' },
        { ended: { exitCode: 1 } },
      ),
      ANY_ORG,
    );

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ orgs: [], notListed: 0 });
    expect(textOf(result)).toContain('"sf org login web --alias <alias>"');
  });

  it('refuses SF_MISSING where no sf is installed, with the line that installs it', async () => {
    const result = await orgsAnswer(
      () => Promise.resolve({ stdout: '', stderr: '', ended: { missing: true } }),
      ANY_ORG,
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent.refusal).toMatchObject({
      code: 'SF_MISSING',
      message: expect.stringContaining('npm install -g @salesforce/cli') as string,
    });
    // The person using the agent reads the rest of the machine with it.
    expect(textOf(result)).toContain(doctorSentence());
  });

  it('reads the list under a warning that holds a brace of its own, and colours', async () => {
    const document = {
      status: 0,
      result: { nonScratchOrgs: [{ alias: 'DEV', isSandbox: true, username: 'dev@example.com' }] },
    };
    const result = await orgsAnswer(
      () =>
        Promise.resolve({
          stdout:
            '\u001b[33mWarning: plugin {"name": "some-plugin"} is linked\u001b[39m\n' +
            `${JSON.stringify(document, null, 2)}\n`,
          stderr: '',
          ended: { exitCode: 0 },
        }),
      ANY_ORG,
    );

    expect(result.isError, textOf(result)).toBe(false);
    expect(result.structuredContent).toMatchObject({ orgs: [{ alias: 'DEV', kind: 'sandbox' }] });
  });

  it('refuses ORGS_UNREAD with what sf said of its failure, its usernames and home folder left out', async () => {
    const failed = await orgsAnswer(
      ran(
        {
          status: 1,
          name: 'GenericError',
          message: 'Could not read user@example.invalid in /home/someone/.sfdx',
        },
        { ended: { exitCode: 1 } },
      ),
      ANY_ORG,
    );
    const slow = await orgsAnswer(
      () => Promise.resolve({ stdout: '', stderr: '', ended: { timedOutAfterMs: 60_000 } }),
      ANY_ORG,
    );
    const garbled = await orgsAnswer(
      () =>
        Promise.resolve({ stdout: 'no json', stderr: 'Error: broken\n', ended: { exitCode: 0 } }),
      ANY_ORG,
    );
    const thrown = await orgsAnswer(() => Promise.reject(new Error('boom')), ANY_ORG);

    for (const result of [failed, slow, garbled, thrown]) {
      expect(result.isError).toBe(true);
      expect((result.structuredContent.refusal as { code: string }).code).toBe(ORGS_UNREAD);
    }
    expect(textOf(failed)).toContain(
      'sf org list --json --skip-connection-status ended with exit 1: GenericError, Could not read <username>',
    );
    expect(textOf(failed)).not.toContain('user@example.invalid');
    expect(textOf(slow)).toContain('did not finish within 60 s');
    expect(textOf(garbled)).toContain('ended with exit 0: Error: broken');
    expect(textOf(thrown)).toContain('could not be run (boom)');
  });
});

describe.skipIf(process.platform === 'win32')(
  'orgs: the CLI run for real, a fake sf of the test',
  () => {
    let folder: string;
    let bin: string;
    let said: string;

    beforeAll(() => {
      folder = mkdtempSync(join(tmpdir(), 'sandforge-orgs-'));
      bin = join(folder, 'bin');
      said = join(folder, 'said');
      mkdirSync(bin);
    });

    afterAll(() => {
      rmSync(folder, { recursive: true, force: true });
    });

    /** A `sf` that keeps its words and where its stdout went, then prints `document` and ends on `code`. */
    function fakeSf(document: string, code = 0, sleep = 0): NodeJS.ProcessEnv {
      writeFileSync(
        join(bin, 'sf'),
        '#!/bin/sh\n' +
          `printf '%s\\n' "$*" > '${said}'\n` +
          `if [ -p /dev/stdout ]; then echo pipe >> '${said}'; else echo file >> '${said}'; fi\n` +
          `out=$(/bin/readlink /proc/$$/fd/1 2>/dev/null) || out=unread; echo "$out" >> '${said}'\n` +
          (sleep > 0 ? `/bin/sleep ${sleep}\n` : '') +
          `printf '%s\\n' '${document}'\n` +
          `exit ${code}\n`,
      );
      chmodSync(join(bin, 'sf'), 0o755);
      return { PATH: bin, HOME: folder, NO_COLOR: '1' };
    }

    it('runs sf org list with --json and --skip-connection-status, its output sent to a file, and reads it', async () => {
      const env = fakeSf(JSON.stringify(LIST));

      const run = await sfOrgListReader({ env })();
      const result = await orgsAnswer(() => Promise.resolve(run), ANY_ORG);

      expect(run.ended).toEqual({ exitCode: 0 });
      const [words, where, path] = readFileSync(said, 'utf8').trim().split('\n');
      // No org is called for its status: production and client orgs are not reached to list them.
      expect(words).toBe('org list --json --skip-connection-status');
      expect(where).toBe('file');
      // Linux names the file its stdout went to: in a folder of its own, gone once read.
      if (process.platform === 'linux') {
        expect(path).toMatch(/sandforge-sf-[^/]+\/stdout\.json$/);
        expect(existsSync(path ?? '')).toBe(false);
      }
      expect((result.structuredContent.orgs as unknown[]).length).toBe(5);
    });

    it('says sf is missing where the PATH holds none, ends a run past its time, and gives its exit code', async () => {
      const empty = join(folder, 'empty');
      mkdirSync(empty, { recursive: true });

      const missing = await sfOrgListReader({ env: { PATH: empty, HOME: folder } })();
      const slow = await sfOrgListReader({ env: fakeSf('{}', 0, 5), timeoutMs: 300 })();
      const failed = await sfOrgListReader({ env: fakeSf('{"status":1,"name":"X"}', 1) })();

      expect(missing.ended).toEqual({ missing: true });
      expect(slow.ended).toEqual({ timedOutAfterMs: 300 });
      expect(failed.ended).toEqual({ exitCode: 1 });
      expect(failed.stdout).toContain('"name":"X"');
    });

    it('says sf is missing where cmd.exe knows no sf, whatever code it ends on, as sfIsMissing reads its stderr', async () => {
      // On Windows sf is sf.cmd, which cmd.exe starts: one that knows no sf says
      // so on stderr, and its exit code is not always 9009.
      writeFileSync(
        join(bin, 'sf'),
        '#!/bin/sh\n' +
          `printf '%s\\n' "'sf' is not recognized as an internal or external command," >&2\n` +
          "printf '%s\\n' 'operable program or batch file.' >&2\n" +
          'exit 1\n',
      );
      chmodSync(join(bin, 'sf'), 0o755);
      const env = { PATH: bin, HOME: folder };

      const windows = await sfOrgListReader({ env, platform: 'win32' })();
      const answer = await orgsAnswer(() => Promise.resolve(windows), ANY_ORG);
      // The same words on another system are no sign of a missing sf.
      const linux = await sfOrgListReader({ env, platform: 'linux' })();

      expect(windows.ended).toEqual({ missing: true });
      expect((answer.structuredContent.refusal as { code: string }).code).toBe('SF_MISSING');
      expect(linux.ended).toEqual({ exitCode: 1 });
    });

    it('stops sf as the server stops, and says so; a server already stopped never starts it', async () => {
      const started = join(folder, 'started');
      // Left to itself, sf would answer in ten minutes, past the end of this test.
      writeFileSync(join(bin, 'sf'), `#!/bin/sh\necho $$ >> '${started}'\nexec /bin/sleep 600\n`);
      chmodSync(join(bin, 'sf'), 0o755);
      const env = { PATH: bin, HOME: folder };
      const startedSf = (): number[] =>
        existsSync(started) ? readFileSync(started, 'utf8').trim().split('\n').map(Number) : [];
      const stopping = new AbortController();

      const running = sfOrgListReader({ env })(stopping.signal);
      await vi.waitFor(() => expect(startedSf()[0]).toBeGreaterThan(0));
      stopping.abort();
      const run = await running;
      const answer = await orgsAnswer(() => Promise.resolve(run), ANY_ORG);
      const before = await sfOrgListReader({ env })(AbortSignal.abort());

      expect(run.ended).toEqual({ stopped: true });
      expect(textOf(answer)).toContain('was stopped as this server stopped');
      expect(before.ended).toEqual({ stopped: true });
      // One sf was started, and it is gone.
      const [sf, ...others] = startedSf();
      expect(others).toEqual([]);
      await vi.waitFor(() => expect(() => process.kill(sf, 0)).toThrow(/ESRCH/));
    });
  },
);

describe('orgs: how long sf may take', () => {
  it('gives sf less time than a call holds its script, so its refusal comes before a client cancels the call', () => {
    expect(ORG_LIST_TIMEOUT_MS).toBeLessThanOrEqual(HOLD_SECONDS_DEFAULT * 1000);
  });
});

describe('runs_left: a take-back line read back', () => {
  const WORDS = [
    '/home/u/.sandforge/seed-runs/seed-1.ndjson',
    "/home/o'neil/my runs/seed 1.ndjson",
    'C:\\Users\\A B\\.sandforge\\forge-runs\\x.ndjson',
    'C:\\a folder\\',
    'say "hi"\\',
    '',
  ];

  it.each(['linux', 'win32'] as const)(
    'reads back each word typedWord writes for %s, and what follows it',
    (platform) => {
      for (const word of WORDS) {
        const read = readTypedWord(`${typedWord(word, platform)} --target DEV`, platform);
        expect(read, `${platform}: ${word}`).toEqual({ word, rest: ' --target DEV' });
      }
    },
  );

  it('reads the file, the org and the switches of a removal line, and nothing of another line', () => {
    const file = "/tmp/o'q dir/seed-runs/seed-1.ndjson";
    const line = `${commandOf('seed')} --remove ${typedWord(file, 'linux')} --target DEV --preview`;

    expect(removalOfLine(line, 'linux')).toEqual({
      run: file,
      target: 'DEV',
      switches: ['--preview'],
    });
    expect(removalOfLine(`${commandOf('env')} destroy --org DEV`, 'linux')).toBeUndefined();
    expect(
      removalOfLine(`${commandOf('seed')} --remove 'unclosed --target DEV`, 'linux'),
    ).toBeUndefined();
  });
});

/** A row of `audit --left --json`. */
const row = (over: Record<string, unknown> = {}) => ({
  kind: 'seed',
  module: 'seed',
  surface: 'cli',
  runId: 'seed-1',
  startedAt: '2026-12-01T10:00:00.000Z',
  endedAt: '2026-12-01T10:05:00.000Z',
  state: 'ended',
  objects: [{ objectApiName: 'Contact', left: 2 }],
  takeBack: {
    line: `${commandOf('seed')} --remove /j/seed-runs/seed-1.ndjson --target DEV --preview`,
  },
  ...over,
});

/** The take-back of one row, as runs_left reads it on Linux. */
const taken = (over: Record<string, unknown>, writeOrgs: WriteOrgs = ANY_ORG) =>
  rowTakeBack(row(over) as never, 'DEV', writeOrgs, 'linux');

describe('runs_left: the call that takes each run back', () => {
  it('offers a Seed run its preview first, then its removal with confirm', () => {
    const { takeBack, lines } = taken({});

    expect(takeBack).toEqual({
      runId: 'seed-1',
      module: 'seed',
      preview: {
        name: 'run_remove',
        arguments: { module: 'seed', org: 'DEV', run: '/j/seed-runs/seed-1.ndjson', preview: true },
      },
      remove: {
        name: 'run_remove',
        arguments: {
          module: 'seed',
          org: 'DEV',
          run: '/j/seed-runs/seed-1.ndjson',
          confirm: 'DEV',
        },
      },
    });
    expect(lines.join('\n')).toContain(
      'run_remove with module "seed", org "DEV" and run "/j/seed-runs/seed-1.ndjson" and preview: true says what its removal would delete',
    );
  });

  it('previews a clone whose last removal kept changed records with includeChanged, and removes it without', () => {
    const { takeBack, lines } = taken({
      kind: 'forge',
      module: 'forge',
      takeBack: {
        line: `${commandOf('clone')} --remove /j/forge-runs/c.ndjson --target DEV --preview --include-changed`,
      },
    });

    expect(takeBack.preview?.arguments).toEqual({
      module: 'forge',
      org: 'DEV',
      run: '/j/forge-runs/c.ndjson',
      preview: true,
      includeChanged: true,
    });
    expect(takeBack.remove?.arguments).toEqual({
      module: 'forge',
      org: 'DEV',
      run: '/j/forge-runs/c.ndjson',
      confirm: 'DEV',
    });
    expect(lines.join('\n')).toContain('includeChanged: true includes them');
  });

  it('offers a Sync run its preview first, then its removal, as a Seed run', () => {
    // Offered the removal alone, an agent had to give values back and delete
    // to learn what taking a Sync run back would do.
    const { takeBack, lines } = taken({
      kind: 'sync',
      module: 'sync',
      takeBack: {
        line: `${commandOf('sync')} --remove /j/sync-runs/s.ndjson --target DEV --preview`,
      },
    });

    expect(takeBack.preview).toEqual({
      name: 'run_remove',
      arguments: { module: 'sync', org: 'DEV', run: '/j/sync-runs/s.ndjson', preview: true },
    });
    expect(takeBack.remove?.arguments).toEqual({
      module: 'sync',
      org: 'DEV',
      run: '/j/sync-runs/s.ndjson',
      confirm: 'DEV',
    });
    expect(lines.join('\n')).toContain(
      'preview: true says what its removal would give back, bring back and delete, writing nothing',
    );
    expect(lines.join('\n')).not.toContain('no preview');
  });

  it('offers an Autopilot run the removal its line names, a Sync run’s, which only deletes', () => {
    const { takeBack, lines } = taken({
      kind: 'autopilot',
      module: 'autopilot',
      takeBack: {
        line: `${commandOf('sync')} --remove /j/autopilot-runs/a.ndjson --target DEV --preview`,
      },
    });

    // `run_remove` takes the file as a run of `sync`, whose removal reads it.
    const named = { module: 'sync', org: 'DEV', run: '/j/autopilot-runs/a.ndjson' };
    expect(takeBack.module).toBe('autopilot');
    expect(takeBack.preview).toEqual({
      name: 'run_remove',
      arguments: { ...named, preview: true },
    });
    expect(takeBack.remove?.arguments).toEqual({ ...named, confirm: 'DEV' });
    expect(lines.join('\n')).toContain('run_remove with module "sync"');
    expect(lines.join('\n')).toContain('says what its removal would delete, deleting nothing');
    expect(lines.join('\n')).not.toContain('give back');
  });

  it('never offers a removal the server would refuse: the line that says why stands in its place, the preview kept', () => {
    const seed = taken({}, listed(['OTHER']));
    const sync = taken(
      {
        kind: 'sync',
        module: 'sync',
        takeBack: { line: `${commandOf('sync')} --remove /j/sync-runs/s.ndjson --target DEV` },
      },
      READ_ONLY,
    );

    expect(seed.takeBack.remove).toBeUndefined();
    expect(seed.takeBack.preview?.arguments).toMatchObject({ preview: true });
    expect(seed.takeBack.barred).toContain('so a write to DEV is refused (ORG_NOT_ALLOWED)');
    expect(seed.lines.join('\n')).not.toContain('confirm "DEV"');
    // Its preview writes nothing: offered as a Seed run's is.
    expect(sync.takeBack).toEqual({
      runId: 'seed-1',
      module: 'sync',
      preview: {
        name: 'run_remove',
        arguments: { module: 'sync', org: 'DEV', run: '/j/sync-runs/s.ndjson', preview: true },
      },
      barred: expect.stringContaining('refused (READ_ONLY)') as string,
    });
    expect(sync.lines.join('\n')).not.toContain('confirm "DEV"');
  });

  it('gives a terminal the line no tool of this server runs: a listing of a cut call, a Frozen load, a mute, an environment', () => {
    const sweep = taken({
      objects: [],
      inFlightCall: { objectApiName: 'Task', rows: 20, at: '2026-12-01T10:03:00.000Z' },
      takeBack: {
        line: `${commandOf('seed')} --remove /j/seed-runs/seed-1.ndjson --target DEV --sweep-list`,
      },
    });
    const frozen = taken({
      kind: 'frozen',
      module: 'frozen',
      takeBack: {
        line: `${commandOf('frozen')} remove --config <frozen.json> --target DEV --preview`,
      },
    });
    const mute = taken({
      kind: 'mute',
      module: 'mute',
      takeBack: { line: `${commandOf('audit')} --left --release-mute --org DEV` },
    });
    const environment = taken({
      kind: 'environment',
      module: 'env',
      runId: 'demo',
      takeBack: { line: `${commandOf('env')} destroy --org DEV` },
    });

    for (const each of [sweep, frozen, mute, environment]) {
      expect(each.takeBack.preview).toBeUndefined();
      expect(each.takeBack.remove).toBeUndefined();
      expect(each.takeBack.line).toBeDefined();
    }
    expect(sweep.lines.join('\n')).toContain('stopped during a call of 20 Task row(s)');
    expect(sweep.lines.join('\n')).toContain('--sweep-list');
    expect(environment.lines.join('\n')).toContain(
      'env_destroy with that file, org "DEV" and confirm "DEV" deletes what its runs created',
    );
    expect(environment.lines.join('\n')).toContain(
      `In a terminal, from the folder of that file: ${commandOf('env')} destroy --org DEV`,
    );
  });

  it('offers no env_destroy of an environment a server held from the org would refuse, its plan kept', () => {
    const { takeBack, lines } = taken(
      {
        kind: 'environment',
        module: 'env',
        runId: 'demo',
        takeBack: { line: `${commandOf('env')} destroy --org DEV` },
      },
      READ_ONLY,
    );

    expect(takeBack.barred).toContain('so a write to DEV is refused (READ_ONLY)');
    expect(lines.join('\n')).not.toContain('env_destroy with');
    expect(lines.join('\n')).toContain('env_plan of the sandforge.yaml that declares it');
  });

  it('says of a clone stopped during a call that its removal looks for the rows, and offers its preview', () => {
    const { takeBack, lines } = taken({
      kind: 'forge',
      module: 'forge',
      state: 'unfinished',
      objects: [],
      inFlightCall: { objectApiName: 'Account', rows: 200, at: '2026-12-01T10:03:00.000Z' },
      takeBack: {
        line: `${commandOf('clone')} --remove /j/forge-runs/c.ndjson --target DEV --preview`,
      },
    });

    expect(lines.join('\n')).toContain('its removal looks for those rows in the org first');
    expect(lines.join('\n')).not.toContain('--sweep');
    expect(takeBack.preview?.arguments).toEqual({
      module: 'forge',
      org: 'DEV',
      run: '/j/forge-runs/c.ndjson',
      preview: true,
    });
  });

  const REPLAY = {
    kind: 'replay',
    module: 'checkpoint',
    surface: undefined,
    runId: 'ck-20261110-091400-a1b2',
    objects: [{ objectApiName: 'Account', left: 37 }],
    takeBack: {
      line: `${commandOf('checkpoint')} replay --checkpoint ck-20261110-091400-a1b2 --target DEV --remove --preview`,
    },
  };

  it('takes the replays of a checkpoint back by checkpoint_replay_remove, its preview first', () => {
    const { takeBack, lines } = taken(REPLAY);
    const named = { checkpoint: 'ck-20261110-091400-a1b2', target: 'DEV' };

    expect(takeBack.preview).toEqual({
      name: 'checkpoint_replay_remove',
      arguments: { ...named, preview: true },
    });
    expect(takeBack.remove).toEqual({
      name: 'checkpoint_replay_remove',
      arguments: { ...named, confirm: 'DEV' },
    });
    expect(lines.join('\n')).toContain('Account 37');

    const held = taken(REPLAY, READ_ONLY);
    expect(held.takeBack.remove).toBeUndefined();
    expect(held.takeBack.barred).toContain('READ_ONLY');
  });

  it('gives the line of a replay kept with --store, which no call of this server reaches', () => {
    // checkpoint_replay_remove takes no store: asked of it, the replay was not found.
    const line = `${commandOf('checkpoint')} replay --checkpoint ${REPLAY.runId} --target DEV --store /stores/kept --remove --preview`;
    const { takeBack, lines } = taken({
      ...REPLAY,
      replayStore: '/stores/kept',
      takeBack: { line },
    });

    expect(takeBack).toEqual({ runId: REPLAY.runId, module: 'checkpoint', line });
    expect(lines.join('\n')).toContain(
      `No tool of this server deletes or gives back what it left: in a terminal, ${line}`,
    );
  });

  it('says where to look for the call of a replay that names nothing left, and offers no call', () => {
    const { takeBack, lines } = taken({
      ...REPLAY,
      state: 'unfinished',
      objects: [],
      inFlightCall: { objectApiName: 'Contact', rows: 150, at: '2026-12-01T10:03:00.000Z' },
      settle: { line: 'the replay’s removal --accept-unread-call Contact@x' },
      takeBack: {},
    });

    expect(takeBack).toEqual({ runId: REPLAY.runId, module: 'checkpoint' });
    expect(lines.join('\n')).toContain('look for it among the Contact records');
    expect(lines.join('\n')).toContain(
      'once that is done, the replay’s removal --accept-unread-call Contact@x settles it',
    );
  });

  it('says a run of the panel, a run still running and one before the refresh, and offers no call', () => {
    expect(taken({ takeBack: { panel: 'seed' } }).takeBack).toEqual({
      runId: 'seed-1',
      module: 'seed',
      panel: 'seed',
    });
    expect(taken({ state: 'running', takeBack: { none: 'running' } }).lines.join('\n')).toContain(
      'running now: nothing of it is deleted while it runs',
    );
    expect(taken({ state: 'beforeRefresh', takeBack: { none: 'beforeRefresh' } }).takeBack).toEqual(
      { runId: 'seed-1', module: 'seed', none: 'beforeRefresh' },
    );
  });

  it('gives no call in a production org, where nothing of SandForge deletes, and says so', () => {
    const { takeBack, lines } = taken({
      kind: 'autopilot',
      module: 'autopilot',
      takeBack: { none: 'production' },
    });

    expect(takeBack).toEqual({ runId: 'seed-1', module: 'autopilot', none: 'production' });
    expect(lines.join('\n')).toContain(
      'SandForge deletes nothing in a production org: what it left stays there until someone ' +
        'deletes it in the org itself.',
    );
    expect(lines.join('\n')).not.toMatch(/run_remove|gives back/);
  });

  it('gives there the line that lists what the user of a run cut short created, and never says a sweep deletes it', () => {
    const line = `${commandOf('sync')} --remove /j/autopilot-runs/a.ndjson --target DEV --sweep-list`;
    const { takeBack, lines } = taken({
      kind: 'autopilot',
      module: 'autopilot',
      state: 'unfinished',
      objects: [],
      inFlightCall: { objectApiName: 'Task', rows: 20, at: '2026-12-01T10:02:00.000Z' },
      jobsUnanswered: [
        { job: '750A', objectApiName: 'Case', rows: 300, at: '2026-12-01T10:03:00.000Z' },
      ],
      takeBack: { line, none: 'production' },
    });

    expect(takeBack).toEqual({ runId: 'seed-1', module: 'autopilot', line, none: 'production' });
    const said = lines.join('\n');
    expect(said).toContain('A call of 20 Task row(s), 2026-12-01 10:02 UTC, was never answered');
    expect(said).toContain(
      `this lists what the run's user created then, deleting nothing: ${line}`,
    );
    expect(said).toContain(
      'Bulk API job 750A of 300 Case row(s), 2026-12-01 10:03 UTC, not read back',
    );
    expect(said).not.toMatch(/--sweep deletes|its removal reads it back/);
  });

  it('names no call for a run whose removal takes the username it was given alone', () => {
    const line = `${commandOf('seed')} --remove /j/seed-runs/s.ndjson --target <username> --preview`;

    expect(taken({ takeBack: { line } }).takeBack).toEqual({
      runId: 'seed-1',
      module: 'seed',
      line,
    });
  });

  it('gives no call for a file run_remove would refuse: one that is not one line', () => {
    const { takeBack } = taken({
      takeBack: {
        line: `${commandOf('seed')} --remove ${typedWord('/j/a\nb', 'linux')} --target DEV --preview`,
      },
    });

    expect(takeBack.preview).toBeUndefined();
    expect(takeBack.line).toBeDefined();
  });
});

describe('runs_left: the answer', () => {
  const inventory = (rows: unknown[], over: Record<string, unknown> = {}) => ({
    tool: 'sandforge-audit',
    mode: 'left',
    org: 'DEV',
    readAt: '2026-12-05T10:00:00.000Z',
    rows,
    notTracked: [],
    unread: [],
    panelRead: false,
    organizationIdKnown: true,
    ...over,
  });

  const parts = (code: number, answer: unknown) => ({
    head: [],
    said: [`ran: ${commandOf('audit')} --org DEV --left --json`, `exit ${code}: any words`],
    added: [],
    structured: { exitCode: code, answer } as Record<string, unknown>,
    answer,
    isError: code !== 0,
  });

  it('reads exit 1 as something left, not a failure, and says each run with its calls', () => {
    const settled = runsLeftParts('DEV', 1, parts(1, inventory([row()])), ANY_ORG, 'linux');

    expect(settled.isError).toBe(false);
    expect(settled.said[1]).toBe(
      'exit 1: something is left in DEV: each run below, with what deletes or gives back what it left',
    );
    expect(settled.added.join('\n')).toContain('Left: 1 run(s), 2 record(s).');
    expect(settled.structured.takeBack).toEqual([
      expect.objectContaining({ runId: 'seed-1', preview: expect.any(Object) as object }),
    ]);
  });

  it('says what it could not read and what it does not track, and that the panel keeps its own runs', () => {
    const settled = runsLeftSettled(
      'DEV',
      3,
      inventory([{ kind: 'seed' }], {
        rows: [{ kind: 'seed' }],
        notTracked: [
          {
            module: 'autopilot',
            hint: `${commandOf('cleanup')} --target DEV --since 2026-12-01 --dry-run`,
          },
        ],
        unread: [{ store: 'forge-runs', folder: '/j/forge-runs', reason: 'EACCES' }],
        organizationIdKnown: false,
      }),
      ANY_ORG,
      'linux',
    );
    const said = settled?.added.join('\n') ?? '';

    expect(settled?.exitLine).toBe(
      'exit 3: a store of this machine could not be read, and nothing left was found in what was read',
    );
    expect(said).toContain("1 row(s) of the audit's answer could not be read here");
    expect(said).toContain('Not tracked: a run of autopilot');
    expect(said).toContain('Not read: forge-runs (EACCES)');
    expect(said).toContain('sf could not give the Organization Id of DEV');
    expect(said).toContain('Reports -> In this org lists them with these.');
  });

  it('never says nothing is left when the org’s Id could not be told: nothing found by its name alone', () => {
    const settled = runsLeftSettled(
      'DEV',
      3,
      inventory([], { organizationIdKnown: false }),
      ANY_ORG,
      'linux',
    );

    expect(settled?.exitLine).toBe(
      'exit 3: nothing left was found under the name DEV alone: sf could not give its ' +
        'Organization Id, which most runs are filed under',
    );
    expect(settled?.added.join('\n')).not.toContain('Nothing left in DEV');
    expect(settled?.added.join('\n')).toContain('Nothing found under the name DEV alone');
  });

  it('names every kind of run the audit lists, those of sandforge users among them', () => {
    for (const kind of [
      'Seed',
      'Forge',
      'Sync',
      'Frozen',
      'sandforge users',
      'checkpoint replay',
      'environment',
      'mute',
    ]) {
      expect(RUNS_LEFT_TOOL.description, kind).toContain(kind);
    }
  });

  it('leaves a refusal or a failure of the audit as any tool answers it, an error', () => {
    const refused = {
      tool: 'sandforge-audit',
      exitCode: 2,
      refused: { code: 'USAGE', message: 'x' },
    };
    const before = parts(2, refused);

    expect(runsLeftParts('DEV', 2, before, ANY_ORG, 'linux')).toBe(before);
    expect(runsLeftSettled('DEV', 2, refused, ANY_ORG)).toBeUndefined();
  });
});

describe('runs_left: what is left, counted as the audit counts it', () => {
  /** A row of the inventory, as the audit reads it on this machine. */
  const inventoryRow = (over: Partial<InventoryRow> = {}): InventoryRow => ({
    kind: 'seed',
    module: 'seed',
    surface: 'cli',
    runId: 'seed-1',
    startedAt: '2026-12-01T10:00:00.000Z',
    state: 'ended',
    objects: [{ objectApiName: 'Contact', left: 2 }],
    takeBack: {
      command: {
        tool: 'seed',
        words: ['--remove', '/j/seed-runs/seed-1.ndjson', '--target', 'DEV', '--preview'],
      },
    },
    ...over,
  });

  /** A Sync run's row, of which nothing but `over` is left. */
  const syncRow = (runId: string, over: Partial<InventoryRow>): InventoryRow =>
    inventoryRow({
      kind: 'sync',
      module: 'sync',
      runId,
      objects: [],
      takeBack: {
        command: {
          tool: 'sync',
          words: ['--remove', `/j/sync-runs/${runId}.ndjson`, '--target', 'DEV'],
        },
      },
      ...over,
    });

  /**
   * What the audit says of `rows` — its exit code, its lines, the line that
   * counts what is left — and what runs_left says of its `--json` answer.
   */
  const both = (rows: InventoryRow[]) => {
    const inventory: OrgInventory = {
      readAt: '2026-12-05T10:00:00.000Z',
      rows,
      notTracked: [],
      unread: [],
      panelRead: false,
      organizationIdKnown: true,
    };
    const code = leftExitCode(inventory);
    const audit = leftLines(inventory, 'DEV', '/j');
    const count = audit.find((line) => /^(Left: |Nothing left in )/.test(line));
    const settled = runsLeftSettled('DEV', code, leftJson(inventory, 'DEV'), ANY_ORG, 'linux');
    if (!count || !settled) throw new Error('the audit or runs_left said no count');
    return {
      code,
      audit: audit.join('\n'),
      count,
      said: settled.added,
      exitLine: settled.exitLine,
    };
  };

  it('never says nothing is left while a run still runs, as the audit and its exit 3 say', () => {
    const { code, count, said, exitLine } = both([
      inventoryRow({ state: 'running', takeBack: { none: 'running' } }),
    ]);

    expect(code).toBe(3);
    expect(count).toBe(
      'Nothing left in DEV was found apart from 1 run(s) running now: what they leave is known once they end.',
    );
    expect(said).toContain(count);
    expect(said.join('\n')).not.toMatch(/^Left: /m);
    expect(said.join('\n')).not.toContain('Nothing left in DEV, as this machine keeps it.');
    expect(exitLine).toBe(
      'exit 3: nothing left was found in DEV apart from 1 run(s) running now: what they leave ' +
        'is known once they end',
    );
  });

  it('counts a run whose cut call is all it left, as the audit and its exit 1 do', () => {
    const { code, count, said } = both([
      inventoryRow({
        state: 'unfinished',
        objects: [],
        inFlightCall: { objectApiName: 'Task', rows: 20, at: '2026-12-01T10:03:00.000Z' },
        takeBack: {
          command: {
            tool: 'seed',
            words: ['--remove', '/j/seed-runs/seed-1.ndjson', '--target', 'DEV', '--sweep-list'],
          },
        },
      }),
    ]);

    expect(code).toBe(1);
    expect(count).toBe('Left: 1 run(s), 0 record(s).');
    expect(said).toContain(count);
  });

  it('counts a Sync run that left values written over or records deleted alone, and names what it left, as the audit does', () => {
    const { code, audit, count, said } = both([
      syncRow('sync-1', { restoreLeft: 7 }),
      syncRow('sync-2', { undeleteLeft: 3 }),
    ]);
    const words = said.join('\n');

    expect(code).toBe(1);
    expect(count).toBe('Left: 2 run(s), 0 record(s).');
    expect(said).toContain(count);
    for (const left of [
      'written over, values not given back: 7',
      'deleted, not brought back from the recycle bin: 3',
    ]) {
      expect(audit, left).toContain(left);
      expect(words, left).toContain(left);
    }
  });

  it('counts a clone that left alone what it filled of relations it did not make, and names it, as the audit does', () => {
    const { code, audit, count, said } = both([
      inventoryRow({ kind: 'forge', module: 'forge', objects: [], relationsLeft: 2 }),
    ]);
    const left = 'relations of contacts it did not make, still holding what it filled: 2';

    expect(code).toBe(1);
    expect(count).toBe('Left: 1 run(s), 0 record(s).');
    expect(audit).toContain(left);
    expect(said.join('\n')).toContain(left);
  });

  it('says nothing is left of a run written before the refresh, as the audit and its exit 0 say', () => {
    const { code, count, said } = both([
      inventoryRow({ state: 'beforeRefresh', takeBack: { none: 'beforeRefresh' } }),
    ]);

    expect(code).toBe(0);
    expect(count).toBe('Nothing left in DEV, as this machine keeps it.');
    expect(said).toContain(count);
    expect(said.join('\n')).not.toMatch(/^Left: /m);
  });
});
