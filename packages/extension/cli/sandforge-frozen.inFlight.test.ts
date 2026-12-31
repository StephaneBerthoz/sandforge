import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'someone@example.invalid',
    instanceUrl: 'https://target.example.invalid',
    accessToken: 'token',
  })),
  makeConn: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { makeConn } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { TargetAutomationReader } from '../src/modules/forge/TargetAutomationReader.js';
import { referenceIdMappingFileName } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { compositeOver } from '../src/test/compositeOver.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { inFlightCallLine } from './inFlightCall.js';
import { commandOf, typedWord } from './invocation.js';
import { main } from './sandforge-frozen.js';

/**
 * What `sandforge-frozen remove --preview` and `--sweep-list` say of the call
 * a load was killed during: the handler, the sweep and the sas are the real
 * ones, on a fake org that refuses a column the real object lacks. Run for
 * real, a load killed during its call of 150 contacts left them in the org,
 * and the preview named its account and its cases alone.
 */

/** Thrown in place of `process.exit`, with its code. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000009AAA';
const USER = fakeId('005', 1);
const ACCOUNT = fakeId('001', 1);
const CASE = fakeId('500', 1);
const CONTACTS = [1, 2, 3].map((n) => fakeId('003', n));

const STARTED = '2026-10-01T10:00:00.000Z';
/**
 * When the call of the contacts went, by this machine's clock: eight seconds
 * after the case, the last record the load named, as the gate's contacts went
 * after its cases; the org dates them two seconds later.
 */
const CALL_AT = '2026-10-01T10:00:10.000Z';
/** Where the sweep's window of the load ends: a minute past its case. */
const WINDOW_TO = '2026-10-01T10:01:02Z';
/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;
/** How far the org's clock stands ahead of this machine's, in milliseconds: none unless a case says. */
let orgClockAhead = 0;
/** Whether the org does not say what its clock reads. */
let orgClockUnread = false;

/** As the org writes a date, `seconds` into the load. */
const orgDate = (seconds: number): string =>
  `2026-10-01T10:00:${String(seconds).padStart(2, '0')}.000+0000`;

/** A record the load's user created `seconds` into the load, named in its `nameField`. */
const rec = (
  id: string,
  seconds: number,
  lookups: Record<string, string> = {},
  nameField = 'Name',
): TiedRow => ({
  Id: id,
  [nameField]: `Record ${id.slice(-6)}`,
  CreatedById: USER,
  CreatedDate: orgDate(seconds),
  LastModifiedDate: orgDate(seconds),
  LastModifiedById: USER,
  SystemModstamp: orgDate(seconds),
  ...lookups,
});

/** The org once the load was killed: its account and its case, and the call's three contacts. */
function targetOrg(): TiedTargetOrg {
  const org = tiedTargetOrg(USER, { describes: { mode: 'refuse' } });
  org.shape('Account', {
    children: [
      { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Contact', field: 'AccountId' },
    ],
  });
  org.shape('Case', { references: { AccountId: ['Account'] } });
  org.shape('Contact', {
    references: { AccountId: ['Account'] },
    fields: [
      'Id',
      'LastName',
      'CreatedById',
      'CreatedDate',
      'LastModifiedDate',
      'LastModifiedById',
      'SystemModstamp',
    ],
  });
  org.add('Account', rec(ACCOUNT, 1));
  org.add('Case', rec(CASE, 2, { AccountId: ACCOUNT }));
  org.add('Contact', ...CONTACTS.map((id) => rec(id, 12, { AccountId: ACCOUNT }, 'LastName')));
  return org;
}

/** The journal a load begun at `startedAt` and killed left in the sas, with `lines`. */
function killedJournal(sas: string, lines: readonly unknown[], startedAt = STARTED): string {
  const file = join(
    sas,
    referenceIdMappingFileName(ORG_ID).replace(/\.json$/, `.load-${Date.parse(startedAt)}.ndjson`),
  );
  const head = { journal: { startedAt, pid: GONE, runUserId: USER } };
  writeFileSync(file, [head, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(''));
  return file;
}

const WROTE_ACCOUNT_AND_CASE = [
  { at: '2026-10-01T10:00:01.000Z', object: 'Account', sending: 1 },
  { at: '2026-10-01T10:00:01.500Z', object: 'Account', created: [['Account-000001', ACCOUNT]] },
  { at: '2026-10-01T10:00:02.000Z', object: 'Case', sending: 1 },
  { at: '2026-10-01T10:00:02.500Z', object: 'Case', created: [['Case-000001', CASE]] },
];

describe('sandforge-frozen remove, of a load killed during a call', () => {
  let dir: string;
  let configPath: string;
  let org: TiedTargetOrg;
  let stdout: string;
  let stderr: string;

  /** The command's step with `args`: how it ended. */
  async function remove(...args: string[]): Promise<number> {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    await main([
      'node',
      'sandforge-frozen.ts',
      'remove',
      '--config',
      configPath,
      '--target',
      'TGT',
      ...args,
    ]);
    return Number(process.exitCode ?? 0);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-inflight-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    configPath = join(dir, 'frozen.json');
    writeFileSync(
      configPath,
      JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [], sasDir: dir }),
    );
    org = targetOrg();
    orgClockAhead = 0;
    orgClockUnread = false;
    const conn = {
      ...org.conn,
      soap: {
        ...org.conn.soap,
        getServerTimestamp: async () => {
          if (orgClockUnread) throw new Error('the clock could not be read');
          return { timestamp: new Date(Date.now() + orgClockAhead).toISOString() };
        },
      },
      query: async (soql: string, options?: { scanAll?: boolean }) => {
        if (soql.startsWith('SELECT Id, IsSandbox')) {
          return { records: [{ Id: ORG_ID, IsSandbox: true }] };
        }
        if (/\bFROM\s+Organization\b/i.test(soql)) return { records: [{ Id: ORG_ID }] };
        return org.conn.query(soql, options);
      },
    };
    vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    vi.spyOn(TargetAutomationReader.prototype, 'read').mockImplementation(
      async (_org, objects) =>
        ({
          objectsRead: [...objects],
          objects: [],
          bypassGrants: [],
          unread: [],
        }) as unknown as ForgeTargetAutomation,
    );
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ExitCalled(code);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  const CALL = { objectApiName: 'Contact', rows: 3, at: CALL_AT };
  /** The line Seed and Sync name such a call with. */
  const CALL_LINE = inFlightCallLine(CALL, 'TGT', '--sweep-list');

  it('names in its preview the call the load stopped during, with the words of Seed and Sync', async () => {
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, { at: CALL_AT, object: 'Contact', sending: 3 }]);

    // As the removal without a sweep ends, which leaves it named.
    expect(await remove('--preview')).toBe(3);
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(
      'a removal now would end partial, exit 3: a call of the load no answer came for would stay ' +
        'named',
    );

    expect(stdout).toContain('Account: 1 to delete');
    expect(stdout).toContain(`${CALL_LINE}\n`);
    // Nothing deleted, nothing written to the sas.
    expect(org.deletes).toEqual([]);
  });

  it('gives the call under inFlightCall with --json, its line on stderr', async () => {
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, { at: CALL_AT, object: 'Contact', sending: 3 }]);

    expect(await remove('--preview', '--json')).toBe(3);

    expect(JSON.parse(stdout)).toMatchObject({ preview: true, inFlightCall: CALL });
    expect(stderr).toContain(`${CALL_LINE}\n`);
  });

  it('lists with --sweep-list what the call left, tied to the load, and names the call', async () => {
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, { at: CALL_AT, object: 'Contact', sending: 3 }]);

    expect(await remove('--sweep-list', '--json')).toBe(0);

    const answer = JSON.parse(stdout) as {
      inFlightCall?: unknown;
      posted: Array<{ type: string; payload: { listing?: { found: unknown[] } } }>;
    };
    expect(answer.inFlightCall).toEqual(CALL);
    expect(
      answer.posted.find((m) => m.type === 'frozen:remove:sweep:response')?.payload.listing?.found,
    ).toContainEqual(expect.objectContaining({ objectApiName: 'Contact', count: 3 }));
    expect(stderr).toContain(`${CALL_LINE}\n`);
    // Up to when it looked, a minute past the call, which went seconds after
    // the case: the listing holds its three contacts.
    expect(stderr).toMatch(
      / {2}this listing looked at Contact up to 2026-10-01T10:01:(09|10|11)Z \(the org's clock\), a minute past the call\n/,
    );
    expect(stderr).not.toContain('does not cover the call');
    expect(stderr).not.toContain('the call went after');
    expect(org.deletes).toEqual([]);
  });

  it('looks a minute past a call that went long after the load’s last record, its window moved to the call', async () => {
    // A call answered long after the load's last record — a job, a call tried
    // again after a wait — fell past the window the records date, and the
    // listing held nothing of it.
    const late = { at: '2026-10-01T10:05:00.000Z', object: 'Contact', sending: 3 };
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, late]);

    expect(await remove('--sweep-list')).toBe(0);

    expect(stdout).toMatch(
      / {2}this listing looked at Contact up to 2026-10-01T10:0(5:59|6:00|6:01)Z \(the org's clock\), a minute past the call\n/,
    );
    expect(stdout).not.toContain('the call went after');
  });

  it('says when its window, kept once the load was taken back, ends before the call, which it then lists nothing of', async () => {
    // The org's clock two minutes ahead as the load was taken back: the
    // sweep, its window moved to the call, left the call named, the clock
    // apart from where it stood as the load wrote. Kept as its records dated
    // it, the window is not moved to the call once they are gone.
    orgClockAhead = 120_000;
    const late = { at: '2026-10-01T10:05:00.000Z', object: 'Contact', sending: 3 };
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, late]);
    expect(await remove('--sweep', '--yes')).toBe(3);

    expect(await remove('--sweep-list')).toBe(3);

    expect(stdout).toContain(
      `  the call went after this listing's window ended (${WINDOW_TO}, the org's clock): ` +
        "nothing the load's call created is in it; the call's own line, below, says what settles it\n",
    );
  });

  it('names the call before a removal deletes anything, and every preview after it names it still', async () => {
    // Said by the preview alone, a removal run without one ended and named the
    // call nowhere; it wrote the load into the file, the journal went, and no
    // preview after it named the call.
    const journal = killedJournal(dir, [
      ...WROTE_ACCOUNT_AND_CASE,
      { at: CALL_AT, object: 'Contact', sending: 3 },
    ]);

    await remove('--yes', '--json');

    expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: CALL });
    const said = stderr.indexOf(CALL_LINE);
    expect(said).toBeGreaterThanOrEqual(0);
    expect(said).toBeLessThan(stderr.indexOf('deleting from TGT'));
    expect(org.deletes.length).toBeGreaterThan(0);
    expect(existsSync(journal)).toBe(false);

    expect(await remove('--preview', '--json')).toBe(3);

    // Named still, and no longer said to stay: what the removal took of the
    // call's records is recorded nowhere.
    expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: CALL });
    expect(stderr).toMatch(
      / {2}the load stopped during a call of 3 Contact row\(s\), whose records no file names; a removal of it ran on \S+, and what it deleted of them is not recorded: --sweep-list shows /,
    );
    expect(stderr).not.toContain('and stay');
  });

  describe('run from a folder no repository holds', () => {
    beforeEach(() => {
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
    });

    it('ends a removal with nothing recorded as done, the sas read all the same', async () => {
      // The error thrown as the store was made ended the step on it, exit 1;
      // then the sas was said unread.
      expect(await remove('--yes')).toBe(0);

      expect(stdout).toContain('No load into TGT is recorded in this sas: nothing to delete.');
      expect(stdout).not.toContain('could not be read');
    });

    it('previews the removal and names the call, as inside one', async () => {
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);

      expect(await remove('--preview', '--json')).toBe(3);

      expect(JSON.parse(stdout)).toMatchObject({ preview: true, inFlightCall: CALL });
      expect(stderr).toContain('Account: 1 to delete');
      expect(stderr).toContain(`${CALL_LINE}\n`);
    });
  });

  it('gives the calls of loads killed before they named a record beside the load a step reads', async () => {
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, { at: CALL_AT, object: 'Contact', sending: 3 }]);
    const first = { at: '2026-10-02T09:00:01.000Z', object: 'Account', sending: 1 };
    killedJournal(dir, [first], '2026-10-02T09:00:00.000Z');

    expect(await remove('--preview', '--json')).toBe(3);

    expect(JSON.parse(stdout)).toMatchObject({
      inFlightCall: CALL,
      unrecordedCalls: [{ objectApiName: 'Account', rows: 1, at: first.at }],
    });
    expect(stderr).toContain('  a load stopped during a call of 1 Account row(s), sent at ');
  });

  it('names no call of a load whose every call answered', async () => {
    killedJournal(dir, WROTE_ACCOUNT_AND_CASE);

    expect(await remove('--preview', '--json')).toBe(0);

    expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
    expect(stderr).not.toContain('stopped during a call');
  });

  it('says the call of a load killed during its first, which no removal reads, and the word that settles it', async () => {
    const journal = killedJournal(dir, [{ at: CALL_AT, object: 'Contact', sending: 3 }]);

    expect(await remove('--preview', '--json')).toBe(3);

    expect(stderr).toContain('No load into TGT is recorded in this sas: nothing to delete.');
    expect(stderr).toContain(
      `  a load stopped during a call of 3 Contact row(s), sent at ${CALL_AT}, ` +
        'before it named a record it created: those TGT took are named nowhere, and stay; no ' +
        'removal or sweep reads them\n',
    );
    const word = /(\S+ remove .*) (--accept-unread-call \S+) settles the call/.exec(stderr);
    expect(word?.[2]).toBe(`--accept-unread-call Contact@${CALL_AT}`);
    expect(stderr).toContain(`--config ${typedWord(configPath)} --target TGT --accept-unread-call`);
    // Deleted at a word of the line, the file took with it what refuses the next load.
    expect(stderr).not.toContain(typedWord(journal));
    expect(JSON.parse(stdout)).toMatchObject({
      ended: true,
      inFlightCall: CALL,
      unrecordedCalls: [CALL],
    });
    // The way out it names goes through.
    expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`)).toBe(0);
    expect(await remove('--preview', '--json')).toBe(0);
    expect(JSON.parse(stdout)).not.toHaveProperty('unrecordedCalls');
  });

  describe('a preview ends as the removal it says', () => {
    /** The call of contacts, gone right after the case answered: a sweep's window holds it. */
    const QUICK = { at: '2026-10-01T10:00:02.800Z', object: 'Contact', sending: 3 };
    const LATER = { at: CALL_AT, object: 'Contact', sending: 3 };
    const LEFT_OPEN = 'a removal now would end partial, exit 3: ';
    /** The call's contacts, created as it went. */
    const written = (): void => {
      const rows = CONTACTS.map((id) => rec(id, 3, { AccountId: ACCOUNT }, 'LastName'));
      org.rows.set('Contact', rows);
    };

    const states: ReadonlyArray<
      readonly [string, number, string[], () => Promise<unknown> | void]
    > = [
      [
        'a load whose every call answered',
        0,
        [],
        () => void killedJournal(dir, WROTE_ACCOUNT_AND_CASE),
      ],
      [
        'a load killed during a call, asked without its sweep',
        3,
        [],
        () => void killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, LATER]),
      ],
      [
        'a load killed during a call, all of which its sweep takes',
        0,
        ['--sweep'],
        () => {
          written();
          killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, QUICK]);
        },
      ],
      [
        'a load killed during a call its sweep leaves named, the org’s clock set since',
        3,
        ['--sweep'],
        () => {
          orgClockAhead = 120_000;
          killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, LATER]);
        },
      ],
      [
        'a load killed during a call its sweep keeps a record of, changed since',
        3,
        ['--sweep'],
        () => {
          written();
          const [first, ...rest] = org.rows.get('Contact') ?? [];
          const changed = '2026-10-02T10:00:00.000+0000';
          org.rows.set('Contact', [
            { ...first, LastModifiedDate: changed, SystemModstamp: changed },
            ...rest,
          ]);
          killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, QUICK]);
        },
      ],
      ['a load killed during its first call', 3, [], () => void killedJournal(dir, [LATER])],
      [
        'a load taken back whole, its call named still',
        3,
        [],
        async () => {
          killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, LATER]);
          await remove('--yes');
        },
      ],
      [
        'a load taken back whole, its call named still, asked with its sweep',
        3,
        ['--sweep'],
        async () => {
          killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, LATER]);
          await remove('--yes');
        },
      ],
    ];

    it.each(states)('of %s: exit %i', async (_state, exit, options, prepare) => {
      await prepare();
      const deleted = org.deletes.length;
      const { SasReferenceIdMappingStore } =
        await import('../src/modules/frozendataset/SasReferenceIdMappingStore.js');
      const open = () =>
        new SasReferenceIdMappingStore(dir, { orgId: ORG_ID })
          .stoppedCalls()
          .then((calls) => calls.length);
      const before = await open();

      expect(await remove('--preview', ...options)).toBe(exit);

      expect(stdout.includes(LEFT_OPEN)).toBe(exit === 3);
      // It deleted nothing, and settled nothing.
      expect(org.deletes).toHaveLength(deleted);
      expect(await open()).toBe(before);

      expect(await remove('--yes', ...options)).toBe(exit);
    });

    it('says what the sweep would make of the call, and gives it with --json', async () => {
      written();
      killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, QUICK]);

      expect(await remove('--preview', '--sweep', '--json')).toBe(0);

      expect(stderr).toContain(
        '  the call of 3 Contact row(s) the run stopped during would be settled: the sweep looks ' +
          "at Contact through the call's window, and would leave nothing of it there\n",
      );
      const answer = JSON.parse(stdout) as {
        status?: string;
        posted: Array<{ type: string; payload: { preview?: Record<string, unknown> } }>;
      };
      expect(answer).not.toHaveProperty('status');
      const previewed = answer.posted.find((m) => m.type === 'frozen:remove:preview:response');
      expect(previewed?.payload.preview).toMatchObject({
        inFlightCall: { objectApiName: 'Contact', rows: 3, settled: true },
      });
      expect(previewed?.payload.preview).not.toHaveProperty('leavesCallOpen');
    });
  });

  /** The status of the removal, as the JSON of the command gives its answer. */
  const removalStatus = (): string | undefined =>
    (
      JSON.parse(stdout) as {
        posted: Array<{ type: string; payload: { result?: { status?: string } } }>;
      }
    ).posted.find((m) => m.type === 'frozen:remove:response')?.payload.result?.status;

  describe('while the org may still be running the call', () => {
    const SENT = new Date(Date.now() - 6_000).toISOString();
    const RETRY = new Date(Math.ceil((Date.parse(SENT) + 600_000) / 1000) * 1000)
      .toISOString()
      .replace('.000Z', 'Z');

    it.each([['--preview'], ['--sweep-list'], ['--yes']])(
      'says of a load killed during its first call when to ask again, exit 3, and no file to delete: %s',
      async (option) => {
        // Told to look for the records at once and to delete the journal, a
        // person found none, and the next load wrote what the org had by then.
        const journal = killedJournal(dir, [{ at: SENT, object: 'Contact', sending: 3 }], SENT);

        expect(await remove(option, '--json')).toBe(3);

        expect(stderr).toContain(`ask again from ${RETRY}, in about 10 minute(s)`);
        expect(stderr).not.toContain('look for them');
        expect(stderr).not.toContain(typedWord(journal));
        expect(JSON.parse(stdout)).toMatchObject({
          unrecordedCalls: [{ objectApiName: 'Contact', rows: 3, at: SENT, retryAt: RETRY }],
        });
        expect(existsSync(journal)).toBe(true);
        // Nor does the word settle it before then.
        expect(await remove('--accept-unread-call', `Contact@${SENT}`)).toBe(1);
      },
    );

    it.each([['--preview'], ['--sweep-list'], ['--yes']])(
      'ends on 3 beside a load whose own calls all answered: %s',
      async (option) => {
        killedJournal(dir, WROTE_ACCOUNT_AND_CASE);
        killedJournal(dir, [{ at: SENT, object: 'Contact', sending: 3 }], SENT);

        expect(await remove(option, '--json')).toBe(3);

        expect(stderr).toContain(`ask again from ${RETRY}`);
        expect(JSON.parse(stdout)).toMatchObject({
          unrecordedCalls: [{ objectApiName: 'Contact', rows: 3, at: SENT, retryAt: RETRY }],
        });
        // What the removal was asked to take, it took; its result says partial
        // in the JSON too, as the line and the exit code do.
        if (option === '--yes') {
          expect(org.deletes.length).toBeGreaterThan(0);
          expect(removalStatus()).toBe('partial');
        }
      },
    );
  });

  it('ends partial, exit 3, a removal that finds no load to take while the call of one killed during its first is open', async () => {
    // It ended as done, exit 0: a script read the target clear, and the next
    // load of the sas was refused for the call.
    killedJournal(dir, [{ at: CALL_AT, object: 'Contact', sending: 3 }]);

    expect(await remove('--yes', '--json')).toBe(3);

    expect(JSON.parse(stdout)).toMatchObject({
      ended: true,
      status: 'partial',
      unrecordedCalls: [CALL],
    });
    expect(stderr).toContain('partial, exit 3: a call or a Bulk API job named above');
    // Settled at your word, nothing is left.
    expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`)).toBe(0);
    expect(await remove('--yes', '--json')).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ ended: true });
    expect(JSON.parse(stdout)).not.toHaveProperty('status');
  });

  /**
   * The call settled: the sweep of the load's removal, or its listing, looked
   * through the call's window on its object and found nothing of it left
   * there. The call went a split second after the case's answer, within the
   * window a minute past the case that the records date. Run before the mark,
   * every preview after a sweep that took all the call's contacts said what
   * it took of them was not recorded, and the next load of the sas was not
   * refused for the call either.
   */
  describe('settled', () => {
    /** The call of contacts, gone right after the case answered. */
    const QUICK_AT = '2026-10-01T10:00:02.800Z';
    const QUICK = { objectApiName: 'Contact', rows: 3, at: QUICK_AT };
    const QUICK_LINES = [
      ...WROTE_ACCOUNT_AND_CASE,
      { at: QUICK_AT, object: 'Contact', sending: 3 },
    ];

    /** The calls the sas names open, read as a load of it reads them. */
    async function openCalls(): Promise<unknown[]> {
      const { SasReferenceIdMappingStore } =
        await import('../src/modules/frozendataset/SasReferenceIdMappingStore.js');
      return new SasReferenceIdMappingStore(dir, { orgId: ORG_ID }).stoppedCalls();
    }

    /**
     * A read whatever dates it asks between: a window is widened by as long as
     * the org's clock took to answer, a second more on a busy machine.
     */
    const whateverItsDates = (soql: string): string =>
      soql.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'a date');

    /**
     * The connection to the org, its read of `soql`, or of what it picks,
     * failing, alone or in a composite request, as the org fails one.
     */
    function failingOn(soql: string | RegExp | undefined): void {
      const fails = (asked: string): boolean =>
        soql instanceof RegExp
          ? soql.test(asked)
          : soql !== undefined && whateverItsDates(asked) === whateverItsDates(soql);
      const query = async (asked: string, options?: { scanAll?: boolean }) => {
        if (fails(asked)) {
          throw new Error('UNKNOWN_EXCEPTION: the read failed');
        }
        if (asked.startsWith('SELECT Id, IsSandbox')) {
          return { records: [{ Id: ORG_ID, IsSandbox: true }] };
        }
        if (/\bFROM\s+Organization\b/i.test(asked)) return { records: [{ Id: ORG_ID }] };
        return org.conn.query(asked, options);
      };
      const conn = { ...org.conn, query, request: compositeOver(query).request };
      vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    }

    /** The org once the call's contacts are gone: deleted by hand, out of its window. */
    function withoutTheCallsContacts(): void {
      org.rows.set('Contact', []);
    }

    beforeEach(() => {
      // The call's contacts, created as the call went, a second into it.
      org.rows.set(
        'Contact',
        CONTACTS.map((id) => rec(id, 3, { AccountId: ACCOUNT }, 'LastName')),
      );
    });

    it('settles the call with --sweep-list once nothing of it is left in its window, and names it no more', async () => {
      killedJournal(dir, QUICK_LINES);
      withoutTheCallsContacts();

      expect(await remove('--sweep-list', '--json')).toBe(0);

      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { ...QUICK, settled: true, by: 'sweep-list' },
      });
      expect(stderr).toContain(
        '  the call of 3 Contact row(s) the run stopped during is settled: this listing looked ' +
          "at Contact through the call's window, and found nothing of it there; the run's file " +
          'names the call no more\n',
      );
      await expect(openCalls()).resolves.toEqual([]);
      expect(org.deletes).toEqual([]);

      expect(await remove('--preview', '--json')).toBe(0);
      expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      expect(stderr).not.toContain('stopped during a call');
    });

    it('leaves the call named when the listing was read as a user without View All Data, as its sweep would', async () => {
      killedJournal(dir, QUICK_LINES);
      withoutTheCallsContacts();
      org.session.viewAllData = false;

      expect(await remove('--sweep-list', '--json')).toBe(3);

      expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('settled');
      expect(stderr).toContain(
        '  the call of 3 Contact row(s) the run stopped during stays named: nothing of it was ' +
          'found, but the user the org is read as has no View All Data, and a record it cannot ' +
          "see may still be there: the run's removal, its sweep or its listing, settles the call " +
          'as a user who has View All Data\n',
      );
      await expect(openCalls()).resolves.toHaveLength(1);
    });

    it('leaves the call named while the listing finds its contacts, and says what takes them', async () => {
      killedJournal(dir, QUICK_LINES);

      expect(await remove('--sweep-list', '--json')).toBe(0);

      expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: QUICK });
      expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('settled');
      expect(stderr).toContain(
        '  the call of 3 Contact row(s) the run stopped during stays named: 3 Contact record(s) ' +
          "the run's user created in its window are still in the org — 3 tied to the run, which " +
          '--sweep deletes; --sweep-list lists them\n',
      );
      await expect(openCalls()).resolves.toHaveLength(1);
    });

    it('settles the call once the removal’s sweep took what it left, and no preview after it says it is not recorded', async () => {
      killedJournal(dir, QUICK_LINES);

      expect(await remove('--sweep', '--yes', '--json')).toBe(0);

      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: { ...QUICK, settled: true, by: 'sweep' },
      });
      expect(stderr).toContain(
        '  the call of 3 Contact row(s) the run stopped during is settled: this sweep looked at ' +
          "Contact through the call's window, and left nothing of it there; the run's file names " +
          'the call no more\n',
      );
      expect(org.deletes.flatMap(({ ids }) => ids)).toEqual(
        expect.arrayContaining([...CONTACTS, ACCOUNT, CASE]),
      );

      expect(await remove('--preview', '--json')).toBe(0);
      expect(stderr).not.toContain('what it deleted of them is not recorded');
      expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      await expect(openCalls()).resolves.toEqual([]);
    });

    it('ends partial, in the JSON too, once its sweep settled the call of the load and another load’s call still runs', async () => {
      const sent = new Date(Date.now() - 6_000).toISOString();
      killedJournal(dir, QUICK_LINES);
      killedJournal(dir, [{ at: sent, object: 'Contact', sending: 2 }], sent);

      expect(await remove('--sweep', '--yes', '--json')).toBe(3);

      expect(JSON.parse(stdout)).toMatchObject({
        status: 'partial',
        inFlightCall: { ...QUICK, settled: true, by: 'sweep' },
        unrecordedCalls: [{ objectApiName: 'Contact', rows: 2, at: sent }],
      });
      expect(removalStatus()).toBe('partial');
      expect(stderr).toContain('partial, exit 3: a call or a Bulk API job named above');
    });

    it('settles nothing by a listing once the load was taken back, nothing of it left to set the call in its window by, and names the word', async () => {
      // Kept as the records dated it, the window ends a minute past the case,
      // and is not moved to a call that went eight seconds after it: nothing
      // of the load is left to set the call in it by. The org's clock stood
      // two minutes ahead as the load was taken back, which left it named.
      orgClockAhead = 120_000;
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);
      withoutTheCallsContacts();
      expect(await remove('--sweep', '--yes')).toBe(3);
      expect(stdout).toContain("stays named: the org's clock stands ");

      expect(await remove('--sweep-list', '--json')).toBe(3);

      const removal = `${commandOf('frozen')} remove --config ${typedWord(configPath)} --target TGT`;
      expect(stderr).toContain(
        '  the call of 3 Contact row(s) the run stopped during stays named: nothing the load ' +
          'created is named in the sas any more to set the call in its window by: ' +
          `${removal} --accept-unread-call Contact@${CALL_AT} settles it at your word, deleting ` +
          'nothing\n',
      );
      await expect(openCalls()).resolves.toHaveLength(1);
    });

    /**
     * Every read before the mark, made to fail in turn: the listing's reads
     * of the org, its clock, the dates of the load's records. One that bears
     * on the call — a read of its object, the clock, the dates — never lets
     * it be settled; it stays named, and loads stay refused for it.
     */
    it('settles nothing when a read the mark rests on fails, each in turn', async () => {
      killedJournal(dir, QUICK_LINES);
      withoutTheCallsContacts();
      // The reads of one --sweep-list that settles the call, in the order it makes them.
      const before = org.queries.length;
      await remove('--sweep-list');
      await expect(openCalls()).resolves.toEqual([]);
      const reads = [...new Set(org.queries.slice(before))];
      // Those the mark rests on: the reads of the call's object, those that
      // date the load's records, in the org and its recycle bin, and the one
      // that tells whether the user it is read as sees them all.
      // Not the count of that object: cut, its records are read all the same.
      const resting = reads.filter(
        (soql) =>
          /^SELECT (?!COUNT\(\)).*\bFROM\s+(Contact|UserPermissionAccess)\b/i.test(soql) ||
          /^SELECT Id, CreatedDate FROM (Account|Case) WHERE Id IN/i.test(soql),
      );
      expect(resting.length).toBeGreaterThanOrEqual(3);
      for (const soql of resting) {
        // Written again, the journal names the call open.
        killedJournal(dir, QUICK_LINES);
        failingOn(soql);
        await remove('--sweep-list');
        expect({ soql, open: await openCalls() }).toEqual({ soql, open: [expect.anything()] });
      }
      failingOn(undefined);
      // And the org's clock, unread.
      killedJournal(dir, QUICK_LINES);
      const clock = org.conn.soap.getServerTimestamp;
      org.conn.soap.getServerTimestamp = async () => {
        throw new Error('the clock could not be read');
      };
      await remove('--sweep-list').finally(() => {
        org.conn.soap.getServerTimestamp = clock;
      });
      await expect(openCalls()).resolves.toHaveLength(1);
      expect(stdout).toContain(
        '  the call of 3 Contact row(s) the run stopped during stays named: ',
      );
    });

    it.each<[string, () => never[], string]>([
      [
        'cannot be read',
        () => {
          throw new Error('EBUSY: resource busy or locked');
        },
        'EBUSY: resource busy or locked',
      ],
      ['holds the load no more', () => [], `the load of ${QUICK_AT} is no longer recorded in it`],
    ])(
      'settles nothing when the mapping that names the load’s records %s, and says so',
      async (_, answer, why) => {
        // Read as none, a mapping that failed once let the mark go without the
        // check of the org's clock: the call's three contacts were in the org.
        killedJournal(dir, QUICK_LINES);
        withoutTheCallsContacts();
        const { SasReferenceIdMappingStore } =
          await import('../src/modules/frozendataset/SasReferenceIdMappingStore.js');
        const stopped = SasReferenceIdMappingStore.prototype.stoppedCalls;
        const recorded = SasReferenceIdMappingStore.prototype.loadsToTakeBack;
        // The calls are read twice: for the jobs among them, then to be said.
        let reads = 0;
        let armed = false;
        const spyCalls = vi.spyOn(SasReferenceIdMappingStore.prototype, 'stoppedCalls');
        spyCalls.mockImplementation(async function (
          this: InstanceType<typeof SasReferenceIdMappingStore>,
        ) {
          const calls = await stopped.call(this);
          armed = ++reads === 2;
          return calls;
        });
        const spyLoads = vi.spyOn(SasReferenceIdMappingStore.prototype, 'loadsToTakeBack');
        spyLoads.mockImplementation(async function (
          this: InstanceType<typeof SasReferenceIdMappingStore>,
        ) {
          if (armed) {
            armed = false;
            return answer();
          }
          return recorded.call(this);
        });

        expect(await remove('--sweep-list', '--json')).toBe(0);
        spyCalls.mockRestore();
        spyLoads.mockRestore();

        expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('settled');
        expect(stderr).toContain(
          '  the call of 3 Contact row(s) the run stopped during stays named: the records the load ' +
            `created could not be read from the sas (${why}), and the ` +
            "org's clock is checked against them\n",
        );
        await expect(openCalls()).resolves.toHaveLength(1);
      },
    );

    /** The case, changed since the load by someone else: a removal keeps it. */
    const CASE_CHANGED_SINCE = {
      ...rec(CASE, 2, { AccountId: ACCOUNT }),
      LastModifiedDate: '2026-10-05T08:00:00.000+0000',
      SystemModstamp: '2026-10-05T08:00:00.000+0000',
      LastModifiedById: fakeId('005', 9),
    };

    /**
     * The org's clock stood two minutes ahead as the load was taken back,
     * from where it stood as the load wrote: no sweep settles the call. The
     * case was changed since the load, which a removal keeps. The way out,
     * played as the line names it: look in the org, then the word.
     */
    it('names the way out of a call no sweep can place in its window, and it settles the call', async () => {
      orgClockAhead = 120_000;
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);
      org.rows.set('Case', [CASE_CHANGED_SINCE]);
      const removal = `${commandOf('frozen')} remove --config ${typedWord(configPath)} --target TGT`;

      // The case kept, changed since: the removal ends partial.
      expect(await remove('--sweep', '--yes')).toBe(3);
      expect(stdout).toContain("stays named: the org's clock stands ");
      expect(stdout).toContain(
        'look in the org for what the call wrote, 3 Contact record(s) at most, created in the ' +
          'ten minutes after ',
      );
      expect(stdout).toContain(`${removal} --accept-unread-call Contact@${CALL_AT} settles it`);

      expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`, '--json')).toBe(0);

      expect(JSON.parse(stdout).inFlightCall).toMatchObject({
        settled: true,
        by: 'accepted',
        unchecked: 'unplaced',
      });
      await expect(openCalls()).resolves.toEqual([]);
    });

    /**
     * The org's clock not read, the window of a sweep stops a minute past the
     * case, and the call went eight seconds later: the word is refused while
     * the case dates that window. The way out the refusal names, played: the
     * load taken back whole, changes included, then the word.
     */
    it('names the way out of a call past the window a sweep looks through, and it settles the call', async () => {
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);
      org.rows.set('Case', [CASE_CHANGED_SINCE]);
      orgClockUnread = true;
      const removal = `${commandOf('frozen')} remove --config ${typedWord(configPath)} --target TGT`;
      const wayOut =
        "a window the org's clock could not be read for, or kept once the load's records went, " +
        "stops a minute past the load's last record, and the call went later: delete all the " +
        `load created — ${removal} --yes, with --include-changed if it keeps records changed ` +
        `since —, then ${removal} --accept-unread-call Contact@${CALL_AT} settles it at your ` +
        'word, deleting nothing';

      expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`, '--json')).toBe(1);
      expect(JSON.parse(stdout).refused).toMatchObject({ code: 'UNREAD_CALL_READABLE' });
      expect(JSON.parse(stdout).refused.message).toContain(wayOut);
      orgClockUnread = false;

      // The way out it names: every record of the load gone, the call alone
      // keeps the removal partial, and so does the next, with no load to take.
      expect(await remove('--yes', '--include-changed', '--json')).toBe(3);
      expect(JSON.parse(stdout)).toMatchObject({ status: 'partial', inFlightCall: CALL });
      expect(stderr).toContain(
        'partial, exit 3: a call or a Bulk API job named above is not settled',
      );
      expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`)).toBe(0);

      await expect(openCalls()).resolves.toEqual([]);
      expect(await remove('--yes', '--json')).toBe(0);
      expect(JSON.parse(stdout)).not.toHaveProperty('status');
    });

    it('names no call held by the mapping of the org a refresh replaced, whose records left with it', async () => {
      writeFileSync(
        join(dir, referenceIdMappingFileName(ORG_ID)),
        JSON.stringify({
          version: 1,
          orgId: ORG_ID,
          // The org before its refresh.
          organizationId: '00D000000000001AAA',
          updatedAt: CALL_AT,
          mapping: { 'Account-000001': ACCOUNT, 'Case-000001': CASE },
          created: [
            { objectApiName: 'Account', referenceIds: ['Account-000001'] },
            { objectApiName: 'Case', referenceIds: ['Case-000001'] },
          ],
          load: { startedAt: STARTED, endedAt: CALL_AT },
          runUserId: USER,
          inFlight: { objectApiName: 'Contact', rows: 3, at: CALL_AT },
        }),
      );

      // Refused as its removal is: nothing the load created is left to take.
      expect(await remove('--preview', '--json')).toBe(1);

      expect(JSON.parse(stdout)).toMatchObject({ refusalCodes: ['TARGET_REFRESHED'] });
      expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
      expect(stderr).not.toContain('stopped during a call');
      // A journal names no org: the call of a load killed since stays open,
      // read as the command reads the sas, by the org's id now.
      killedJournal(dir, QUICK_LINES, '2026-10-02T10:00:00.000Z');
      const { SasReferenceIdMappingStore } =
        await import('../src/modules/frozendataset/SasReferenceIdMappingStore.js');
      await expect(
        new SasReferenceIdMappingStore(dir, {
          orgId: ORG_ID,
          organizationId: ORG_ID,
        }).stoppedCalls(),
      ).resolves.toMatchObject([{ startedAt: '2026-10-02T10:00:00.000Z' }]);
    });

    /**
     * A call whose connection dropped once it was out: its rows refused, the
     * load went on and ended, its mapping the only trace of the call. Kept as
     * a call that created nothing, what the org took of it was named nowhere.
     */
    describe('a call that broke once it was out, of a load that ended', () => {
      const BROKE = { objectApiName: 'Contact', rows: 3, at: QUICK_AT, broke: true };

      beforeEach(() => {
        writeFileSync(
          join(dir, referenceIdMappingFileName(ORG_ID)),
          JSON.stringify({
            version: 1,
            orgId: ORG_ID,
            updatedAt: QUICK_AT,
            mapping: { 'Account-000001': ACCOUNT, 'Case-000001': CASE },
            created: [
              { objectApiName: 'Account', referenceIds: ['Account-000001'] },
              { objectApiName: 'Case', referenceIds: ['Case-000001'] },
            ],
            load: { startedAt: STARTED, endedAt: '2026-10-01T10:00:04.000Z' },
            calls: { first: '2026-10-01T10:00:01.000Z', last: '2026-10-01T10:00:02.500Z' },
            runUserId: USER,
            unanswered: [{ ...BROKE, jobsNamed: true }],
          }),
        );
      });

      it('is named by the removal, and settled once its sweep took what it left', async () => {
        expect(await remove('--preview', '--json')).toBe(3);
        expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: BROKE });
        expect(stderr).toContain(
          '  a call of 3 Contact row(s) broke once it was out, its answer never back: ',
        );
        await expect(openCalls()).resolves.toHaveLength(1);

        expect(await remove('--sweep', '--yes', '--json')).toBe(0);

        expect(JSON.parse(stdout)).toMatchObject({
          inFlightCall: { ...BROKE, settled: true, by: 'sweep' },
        });
        expect(org.deletes.flatMap(({ ids }) => ids)).toEqual(
          expect.arrayContaining([...CONTACTS, ACCOUNT, CASE]),
        );
        await expect(openCalls()).resolves.toEqual([]);
      });
    });

    describe('a Bulk API job of the load', () => {
      const JOB = '750000000000001AAA';
      const JOB_LINES = [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: QUICK_AT, object: 'Contact', sending: 900, job: JOB },
      ];
      const UNANSWERED = { job: JOB, objectApiName: 'Contact', rows: 900, at: QUICK_AT };

      /** The org, its job in `state`, or gone: which wrote the call's contacts. */
      function withTheJob(state: string | undefined): void {
        const conn = makeConn({} as never);
        const job = {
          check: async () => {
            if (state === undefined) throw new Error('NOT_FOUND');
            return { state };
          },
          getSuccessfulResults: async () =>
            CONTACTS.map((id) => ({ sf__Id: id, sf__Created: 'true' })),
          abort: async () => undefined,
        };
        const withJob = { ...conn, bulk2: { job: () => job } };
        vi.mocked(makeConn).mockReturnValue(withJob as unknown as Connection);
        vi.mocked(getJsforceConnection).mockResolvedValue(withJob as never);
      }

      it('is read back by its id, what it created taken with the load, no word asked', async () => {
        killedJournal(dir, JOB_LINES);
        withTheJob('JobComplete');

        // A preview names the job, and reads nothing of it.
        expect(await remove('--preview', '--json')).toBe(0);
        expect(JSON.parse(stdout)).toMatchObject({ jobsUnanswered: [UNANSWERED] });
        expect(JSON.parse(stdout)).not.toHaveProperty('inFlightCall');
        expect(stderr).toContain(`  Bulk API job ${JOB} of 900 Contact row(s) runs on to its end`);

        expect(await remove('--yes', '--json')).toBe(0);

        expect(stderr).toContain(
          `  Bulk API job ${JOB} (Contact): it ended in TGT with 3 record(s) created, now named ` +
            `with the load of ${QUICK_AT}: a removal of that load deletes them\n`,
        );
        expect(JSON.parse(stdout)).not.toHaveProperty('jobsUnanswered');
        expect(org.deletes.flatMap(({ ids }) => ids).sort()).toEqual(
          [ACCOUNT, CASE, ...CONTACTS].sort(),
        );
        await expect(openCalls()).resolves.toEqual([]);
      });

      it('stays named while it runs on, the load’s own records taken', async () => {
        killedJournal(dir, JOB_LINES);
        withTheJob('InProgress');

        await remove('--yes', '--json');

        expect(JSON.parse(stdout)).toMatchObject({
          jobsUnanswered: [{ ...UNANSWERED, state: 'running' }],
        });
        expect(stderr).toContain(`  Bulk API job ${JOB} (Contact): still running in TGT`);
        await expect(openCalls()).resolves.toHaveLength(1);
      });

      it('ends partial, exit 3, each removal played while it runs, and is taken by the first after it', async () => {
        killedJournal(dir, JOB_LINES);
        withTheJob('InProgress');
        expect(await remove('--yes', '--json')).toBe(3);

        // Nothing else of the load is left to take.
        expect(await remove('--yes', '--json')).toBe(3);

        expect(JSON.parse(stdout)).toMatchObject({
          status: 'partial',
          jobsUnanswered: [{ ...UNANSWERED, state: 'running' }],
        });
        expect(stderr).toContain(
          'start the removal of the load again once it has, which deletes what it wrote',
        );
        expect(stderr).not.toContain('nothing to remove');

        withTheJob('JobComplete');
        expect(await remove('--yes', '--json')).toBe(0);
        expect(JSON.parse(stdout)).not.toHaveProperty('jobsUnanswered');
        expect(org.deletes.flatMap(({ ids }) => ids).sort()).toEqual(
          [ACCOUNT, CASE, ...CONTACTS].sort(),
        );
      });

      it('is settled at the person’s word once the org no longer holds it, deleting nothing', async () => {
        killedJournal(dir, JOB_LINES);
        withTheJob(undefined);

        // The step before it gives the id to name, apart from a job that still runs.
        expect(await remove('--sweep-list', '--json')).toBe(0);
        expect(JSON.parse(stdout)).toMatchObject({
          jobsUnanswered: [{ ...UNANSWERED, state: 'unread' }],
          unreadJobs: [JOB],
        });

        expect(await remove('--accept-unread-job', JOB, '--json')).toBe(0);

        expect(JSON.parse(stdout)).toMatchObject({ jobsSettled: [{ job: JOB }] });
        expect(org.deletes).toEqual([]);
        await expect(openCalls()).resolves.toEqual([]);
      });
    });

    describe('at your word', () => {
      it('refuses the word while the load’s records date the call’s window, nothing written', async () => {
        killedJournal(dir, QUICK_LINES);

        expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(1);

        expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'UNREAD_CALL_READABLE' } });
        expect(stderr).toContain(
          'refused (UNREAD_CALL_READABLE): --accept-unread-call: records the load of ' +
            `${QUICK_AT} created are still in TGT or its recycle bin, and date the window of its ` +
            `call of Contact@${QUICK_AT}: --sweep-list looks through it`,
        );
        expect(stderr).toContain('3 tied to the run, which --sweep deletes');
        expect(org.deletes).toEqual([]);
        await expect(openCalls()).resolves.toHaveLength(1);
      });

      it('takes the word for a call whose window holds what the call or a person made, looked at first, and deletes none of it', async () => {
        // Three contacts tied to nothing of the load, its user's: the call's,
        // or typed by the person whose user the load runs as. The listing sent
        // to deleting them by hand, the word to the listing, and every load
        // into the org was refused, for good.
        killedJournal(dir, QUICK_LINES);
        org.rows.set(
          'Contact',
          CONTACTS.map((id) => rec(id, 3, {}, 'LastName')),
        );

        await remove('--sweep-list', '--json');
        expect(stderr).toContain(
          '3 the call or a person made, which no sweep deletes, created from ',
        );
        expect(stderr).toContain(
          `--accept-unread-call Contact@${QUICK_AT} settles it at your word`,
        );
        expect(stderr).not.toContain('delete by hand');
        for (const id of CONTACTS) expect(stderr).toContain(id);
        expect(JSON.parse(stdout).inFlightCall).toMatchObject({ unchecked: 'handWork' });
        await expect(openCalls()).resolves.toHaveLength(1);

        expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(0);

        expect(JSON.parse(stdout).inFlightCall).toMatchObject({
          settled: true,
          by: 'accepted',
          unchecked: 'handWork',
        });
        expect(org.deletes).toEqual([]);
        expect(org.rows.get('Contact')).toHaveLength(3);
        await expect(openCalls()).resolves.toEqual([]);
      });

      it('settles the call of a load taken back whole, deleting nothing, and names it no more', async () => {
        // The call went eight seconds after the case: no sweep looks through
        // a minute past it. Taken back without a sweep, the load names no
        // record that dates the call's window any more.
        killedJournal(dir, [
          ...WROTE_ACCOUNT_AND_CASE,
          { at: CALL_AT, object: 'Contact', sending: 3 },
        ]);
        await remove('--yes');
        const deleted = org.deletes.length;

        expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`, '--json')).toBe(0);

        expect(JSON.parse(stdout)).toMatchObject({
          inFlightCall: { ...CALL, settled: true, by: 'accepted' },
        });
        expect(stderr).toContain(
          '  the call of 3 Contact row(s), sent 2026-10-01 10:00 UTC, was settled as you ' +
            'accepted: what it may have written is in TGT, in no file; no step names it again\n',
        );
        expect(stderr).toContain('nothing deleted: ');
        expect(org.deletes).toHaveLength(deleted);
        await expect(openCalls()).resolves.toEqual([]);
      });

      it('refuses the word to a user without View All Data, who may not see a record of the load, and takes it from one who has it', async () => {
        // The load's records deleted by hand, and out of the recycle bin: to
        // a user the org's sharing hides them from, they would read the same.
        killedJournal(dir, QUICK_LINES);
        org.rows.set('Case', []);
        org.rows.set('Account', []);
        const permissions = { Id: '0PU000000000001AAA', PermissionsViewAllData: false };
        org.shape('UserPermissionAccess', { fields: Object.keys(permissions) });
        org.add('UserPermissionAccess', permissions);

        expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(1);

        expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'UNREAD_CALL_READABLE' } });
        expect(stderr).toContain(
          '--accept-unread-call: the user TGT is read as has no View All Data: a record the load ' +
            `of ${QUICK_AT} created that it cannot see may still be in TGT or its recycle bin, ` +
            `and date the window of its call of Contact@${QUICK_AT}. Run the same command as a ` +
            'user who has View All Data. Nothing was deleted.',
        );
        await expect(openCalls()).resolves.toHaveLength(1);

        permissions.PermissionsViewAllData = true;
        expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(0);
        await expect(openCalls()).resolves.toEqual([]);
      });

      it('settles the call of a load stopped before it named a record', async () => {
        const first = { at: '2026-10-02T09:00:01.000Z', object: 'Account', sending: 1 };
        killedJournal(dir, [first], '2026-10-02T09:00:00.000Z');

        expect(await remove('--accept-unread-call', `Account@${first.at}`)).toBe(0);

        await expect(openCalls()).resolves.toEqual([]);
        expect(org.deletes).toEqual([]);
      });

      it('refuses the word, nothing written, when the calls or the loads of the sas cannot be read', async () => {
        killedJournal(dir, [
          ...WROTE_ACCOUNT_AND_CASE,
          { at: CALL_AT, object: 'Contact', sending: 3 },
        ]);
        await remove('--yes');
        const { SasReferenceIdMappingStore } =
          await import('../src/modules/frozendataset/SasReferenceIdMappingStore.js');

        for (const read of ['stoppedCalls', 'recordedLoads'] as const) {
          const spy = vi
            .spyOn(SasReferenceIdMappingStore.prototype, read)
            .mockRejectedValueOnce(new Error('EBUSY: resource busy or locked'));
          expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`, '--json')).toBe(1);
          expect(JSON.parse(stdout).refused).toEqual({
            code: 'UNREAD_CALL_READABLE',
            message:
              '--accept-unread-call: the calls the loads of the sas left open could not be ' +
              'read (EBUSY: resource busy or locked). Nothing was deleted.',
          });
          spy.mockRestore();
        }
        await expect(openCalls()).resolves.toHaveLength(1);
      });

      it('refuses the word, nothing written, when the sas records the call’s load no more', async () => {
        // Read as a load that created nothing, it let the call be settled
        // while its records, still in the org, dated the call's window.
        killedJournal(dir, QUICK_LINES);
        const { SasReferenceIdMappingStore } =
          await import('../src/modules/frozendataset/SasReferenceIdMappingStore.js');
        vi.spyOn(SasReferenceIdMappingStore.prototype, 'loadsToTakeBack').mockResolvedValueOnce([]);

        expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(1);

        expect(JSON.parse(stdout).refused.code).toBe('UNREAD_CALL_READABLE');
        expect(org.deletes).toEqual([]);
        await expect(openCalls()).resolves.toHaveLength(1);
      });

      it('refuses the word, nothing written, when the read of what dates the window fails', async () => {
        killedJournal(dir, QUICK_LINES);
        failingOn(`SELECT Id, CreatedDate FROM Case WHERE Id IN ('${CASE}')`);

        expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(1);

        failingOn(undefined);
        expect(JSON.parse(stdout).refused.code).toBe('UNREAD_CALL_READABLE');
        expect(JSON.parse(stdout).refused.message).toContain(
          `--accept-unread-call: whether a sweep can check the window of the call of Contact@${QUICK_AT} could not be read (`,
        );
        expect(org.deletes).toEqual([]);
        await expect(openCalls()).resolves.toHaveLength(1);
      });

      it.each([
        ['counted nor read', /^SELECT (COUNT\(\)|Id,.*) FROM Contact WHERE Created/],
        ['read', /^SELECT Id,.* FROM Contact WHERE Created/],
      ])(
        'refuses the word, nothing written, while what the call left cannot be %s, and says to ask again',
        async (_, failed) => {
          // The call's three contacts are in the org, tied to the load: settled
          // here, the next load of the sas wrote them a second time.
          killedJournal(dir, QUICK_LINES);
          failingOn(failed);

          // What a sweep would end on: what Contact holds is not known.
          expect(await remove('--sweep-list', '--json')).toBe(3);
          expect(JSON.parse(stdout).inFlightCall).not.toHaveProperty('unchecked');
          expect(stderr).toContain('UNKNOWN_EXCEPTION: the read failed');
          expect(stderr).toContain('run the same command again');
          expect(stderr).not.toContain('did not look at Contact');
          expect(stderr).not.toContain('--accept-unread-call');

          expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(1);
          const { refused } = JSON.parse(stdout) as { refused: { code: string; message: string } };
          expect(refused.code).toBe('UNREAD_CALL_READABLE');
          expect(refused.message).toContain('UNKNOWN_EXCEPTION: the read failed');
          expect(refused.message).toContain('run the same command again');
          await expect(openCalls()).resolves.toHaveLength(1);

          failingOn(undefined);
          expect(await remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--json')).toBe(1);
          expect(JSON.parse(stdout).refused.message).toContain('3 tied to the run');
          await expect(openCalls()).resolves.toHaveLength(1);
          expect(org.deletes).toEqual([]);
        },
      );

      it('takes no word that names no call open, nor one beside a listing or with another step', async () => {
        killedJournal(dir, QUICK_LINES);

        await expect(
          remove('--accept-unread-call', 'Contact@2026-10-01T10:00:09.000Z'),
        ).rejects.toThrow('process.exit(2)');
        expect(stderr).toContain(
          `--accept-unread-call Contact@2026-10-01T10:00:09.000Z: no load of this sas into TGT ` +
            `left such a call open (it names Contact@${QUICK_AT}).`,
        );
        await expect(
          remove('--accept-unread-call', `Contact@${QUICK_AT}`, '--sweep-list'),
        ).rejects.toThrow('process.exit(2)');
        await expect(openCalls()).resolves.toHaveLength(1);
      });
    });
  });

  /**
   * Two loads of the sas killed during a call, one after the other. Run before
   * the calls of the other loads were said, the removal of the last one wrote
   * both into the mapping, and the next removal, reading the one before it,
   * said its call alone: the last load's call, whose contacts no removal had
   * taken, was said by no step again.
   */
  describe('two loads killed', () => {
    const FIRST_STARTED = '2026-10-01T09:00:00.000Z';
    const FIRST_ACCOUNT = fakeId('001', 3);
    const FIRST_CALL = { objectApiName: 'Contact', rows: 2, at: '2026-10-01T09:00:03.000Z' };

    beforeEach(() => {
      org.add('Account', {
        ...rec(FIRST_ACCOUNT, 1),
        CreatedDate: '2026-10-01T09:00:01.000+0000',
        LastModifiedDate: '2026-10-01T09:00:01.000+0000',
        SystemModstamp: '2026-10-01T09:00:01.000+0000',
      });
      killedJournal(
        dir,
        [
          { at: '2026-10-01T09:00:01.000Z', object: 'Account', sending: 1 },
          {
            at: '2026-10-01T09:00:01.500Z',
            object: 'Account',
            created: [['Account-000001', FIRST_ACCOUNT]],
          },
          { at: FIRST_CALL.at, object: 'Contact', sending: 2 },
        ],
        FIRST_STARTED,
      );
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);
    });

    it('names the call of the other load beside the one it reads, and keeps both once it removed the last', async () => {
      expect(await remove('--yes', '--json')).toBe(3);

      // The last load's call, its own; the first's beside it.
      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: CALL,
        otherLoadCalls: [{ ...FIRST_CALL, loadedAt: FIRST_CALL.at }],
      });
      expect(stderr).toContain(
        `  the load of ${FIRST_CALL.at} stopped during a call of 2 Contact row(s), sent at ` +
          `${FIRST_CALL.at}: those TGT took are in no file, and stay; a removal of that load ` +
          'names it, and its --sweep-list or --sweep settles it once nothing of it is left in its ' +
          'window\n',
      );

      // The first load next: its call its own, and the last's, taken back
      // whole, said beside it with the word that settles it.
      expect(await remove('--preview', '--json')).toBe(3);

      expect(JSON.parse(stdout)).toMatchObject({
        inFlightCall: FIRST_CALL,
        otherLoadCalls: [{ ...CALL, loadedAt: CALL_AT }],
      });
      expect(stderr).toContain(
        `  the load of ${CALL_AT} stopped during a call of 3 Contact row(s), sent at ${CALL_AT}: ` +
          'those TGT took are in no file, and stay; ' +
          `${commandOf('frozen')} remove --config ${typedWord(configPath)} --target TGT ` +
          `--loaded-at ${CALL_AT} --sweep-list lists what the user of the load created in the ` +
          "call's window, and the same line with --sweep in its place deletes what is the call's " +
          'and settles the call once nothing of it is left there\n',
      );

      // The line it names goes through, and leaves the first load where it is.
      expect(await remove('--loaded-at', CALL_AT, '--sweep-list')).toBe(3);
      expect(stdout).toContain('Contact');
      // As the sweep of the same line ends, below.
      expect(stdout.trim().split('\n').at(-1)).toBe(
        'a sweep asked so would end partial, exit 3: a call of the load no answer came for would ' +
          'stay named',
      );
      const before = org.deletes.length;
      // Its account gone, nothing ties the call's contacts to it: they stay, named.
      expect(await remove('--loaded-at', CALL_AT, '--sweep', '--yes')).toBe(3);
      expect(org.deletes.length).toBe(before);
      expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`)).toBe(0);
      // The first load's own is named still, as its removal would leave it.
      expect(await remove('--preview', '--json')).toBe(3);
      expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: FIRST_CALL });
      expect(JSON.parse(stdout)).not.toHaveProperty('otherLoadCalls');
    });

    it('keeps both calls open once each load was taken back with its sweep, which settled neither', async () => {
      // The org's clock two minutes from where it stood as the loads wrote:
      // no sweep settles either call. Run before, the removal of the first
      // load, its records all gone, let its load go with the call.
      orgClockAhead = 120_000;
      const { SasReferenceIdMappingStore } =
        await import('../src/modules/frozendataset/SasReferenceIdMappingStore.js');
      const open = async () =>
        (await new SasReferenceIdMappingStore(dir, { orgId: ORG_ID }).stoppedCalls())
          .map(({ call }) => call.at)
          .sort();

      expect(await remove('--sweep', '--yes')).toBe(3);
      expect(await remove('--sweep', '--yes', '--json')).toBe(3);

      expect(stderr).toContain(
        "  the call of 2 Contact row(s) the run stopped during stays named: the org's clock stands ",
      );
      expect(await open()).toEqual([FIRST_CALL.at, CALL_AT]);
      // And a preview after them names both.
      expect(await remove('--preview', '--json')).toBe(3);
      const said = JSON.parse(stdout) as {
        inFlightCall?: { at: string };
        otherLoadCalls?: Array<{ at: string }>;
      };
      expect(
        [said.inFlightCall?.at, ...(said.otherLoadCalls ?? []).map(({ at }) => at)]
          .filter((at) => at !== undefined)
          .sort(),
      ).toEqual([FIRST_CALL.at, CALL_AT]);
    });

    it('settles at your word the call of the load taken back whole, the other load’s call still named', async () => {
      await remove('--yes');

      expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`)).toBe(0);
      expect(await remove('--preview', '--json')).toBe(3);

      expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: FIRST_CALL });
      expect(JSON.parse(stdout)).not.toHaveProperty('otherLoadCalls');
    });
  });

  /**
   * A sas holding a load before the one killed: the load killed is read from
   * its journal as the last one, and the one before it is kept under it. Run
   * for real, the load before had been killed too and a removal had taken it
   * back whole: its mapping named no record any more, and kept no window the
   * target had dated it by. Every removal with a sweep in that sas swept it
   * again, was refused it, and ended partial with exit 3, the org back to its
   * accounts all the same.
   */
  describe('after an earlier load', () => {
    const EARLIER_STARTED = '2026-09-24T14:03:44.000Z';
    const EARLIER_ENDED = '2026-09-24T14:03:50.000Z';
    /** The account the earlier load created, dated by the org as it wrote it. */
    const EARLIER_ACCOUNT = fakeId('001', 2);

    /** The sas's mapping, written by a removal or a load before the one killed. */
    function mappingOf(earlier: Record<string, unknown>): void {
      writeFileSync(
        join(dir, referenceIdMappingFileName(ORG_ID)),
        JSON.stringify({
          version: 1,
          orgId: ORG_ID,
          updatedAt: EARLIER_ENDED,
          load: { startedAt: EARLIER_STARTED, endedAt: EARLIER_ENDED },
          runUserId: USER,
          ...earlier,
        }),
      );
    }

    /** As the removal of the earlier load left it: no record named, no window kept. */
    const REMOVED_WHOLE = {
      updatedAt: '2026-09-24T14:08:55.000Z',
      mapping: {},
      created: [],
      removal: {
        removedAt: '2026-09-24T14:08:55.000Z',
        deleted: 151,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      },
      removalSpans: [
        { first: '2026-09-24T14:06:46.000Z', last: '2026-09-24T14:07:09.000Z', userId: USER },
        { first: '2026-09-24T14:08:49.000Z', last: '2026-09-24T14:09:05.000Z', userId: USER },
      ],
    };

    it('ends a sweep and removal of the load killed a success, the earlier one taken back whole swept no more', async () => {
      mappingOf(REMOVED_WHOLE);
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);

      expect(await remove('--sweep-list')).toBe(0);
      expect(stdout).not.toContain(`sweep of the load of ${EARLIER_ENDED}`);
      expect(stdout).not.toContain('cannot tell the window');

      expect(await remove('--sweep', '--yes')).toBe(0);

      expect(stdout).toContain('sweep: SUCCESS\n');
      expect(stdout).toContain('removal: SUCCESS\n');
      expect(stdout).not.toContain(`sweep of the load of ${EARLIER_ENDED}`);
      expect(stdout).not.toContain('did not date');
      // The call's contacts, swept, then the load's case and account.
      expect(org.deletes.flatMap(({ ids }) => ids).sort()).toEqual(
        [ACCOUNT, CASE, ...CONTACTS].sort(),
      );
    });

    it('removes an earlier load no removal took back with a sweep of its own, dated by its records', async () => {
      org.add('Account', {
        Id: EARLIER_ACCOUNT,
        Name: 'Earlier account',
        CreatedById: USER,
        CreatedDate: '2026-09-24T14:03:47.000+0000',
        LastModifiedDate: '2026-09-24T14:03:47.000+0000',
        LastModifiedById: USER,
        SystemModstamp: '2026-09-24T14:03:47.000+0000',
      });
      mappingOf({
        mapping: { 'Account-000001': EARLIER_ACCOUNT },
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
      });
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);

      // The load killed first, the newest whose records are still to take;
      // the earlier one, its records still there, is no part of its sweep.
      expect(await remove('--sweep', '--yes')).toBe(0);
      expect(stdout).toContain('removal: SUCCESS\n');
      expect(stdout).not.toContain('sweep of the load of');
      expect(org.deletes.flatMap(({ ids }) => ids)).not.toContain(EARLIER_ACCOUNT);

      // Then the earlier one, its sweep dated by the account it created; the
      // load killed, taken back whole and its window never dated, is not
      // swept again with it.
      expect(await remove('--sweep', '--yes')).toBe(0);
      expect(stdout).toContain(
        `a load before the last one, whose records the loads after it left in place, wrote to TGT at ${EARLIER_ENDED}; `,
      );
      // Dated, its sweep ran: undated, it is refused before it reads.
      expect(stdout).toContain('sweep: SUCCESS\n');
      expect(stdout).toContain('removal: SUCCESS\n');
      expect(stdout).not.toContain('sweep of the load of');
      expect(stdout).not.toContain('did not date');
      expect(org.deletes.flatMap(({ ids }) => ids)).toContain(EARLIER_ACCOUNT);
    });
  });
});
