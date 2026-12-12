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
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { inFlightCallLine } from './inFlightCall.js';
import { typedWord } from './invocation.js';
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
    const conn = {
      ...org.conn,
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

    expect(await remove('--preview')).toBe(0);

    expect(stdout).toContain('Account: 1 to delete');
    expect(stdout).toContain(`${CALL_LINE}\n`);
    // Nothing deleted, nothing written to the sas.
    expect(org.deletes).toEqual([]);
  });

  it('gives the call under inFlightCall with --json, its line on stderr', async () => {
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, { at: CALL_AT, object: 'Contact', sending: 3 }]);

    expect(await remove('--preview', '--json')).toBe(0);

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
    // Up to when it looked, its window a minute past the case: the call went
    // seconds after the case, and the listing holds its three contacts.
    expect(stderr).toContain(
      `  this listing looked at Contact up to ${WINDOW_TO} (the org's clock), a minute past the ` +
        'last record the load named: what the call created after then is not in it\n',
    );
    expect(stderr).not.toContain('does not cover the call');
    expect(stderr).not.toContain('the call went after');
    expect(org.deletes).toEqual([]);
  });

  it('says when its window does not reach a minute past the call, which it then lists nothing of', async () => {
    // A call answered long after the load's last record — a job, a call tried
    // again after a wait — falls past the window the records date.
    const late = { at: '2026-10-01T10:05:00.000Z', object: 'Contact', sending: 3 };
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, late]);

    expect(await remove('--sweep-list')).toBe(0);

    expect(stdout).toContain(
      `  the call went after this listing's window ended (${WINDOW_TO}, the org's clock): ` +
        "nothing the load's call created is in it, and what it left in Contact is to check by hand\n",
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
    expect(said).toBeLessThan(stderr.indexOf('removing from TGT'));
    expect(org.deletes.length).toBeGreaterThan(0);
    expect(existsSync(journal)).toBe(false);

    expect(await remove('--preview', '--json')).toBe(0);

    // Named still, and no longer said to stay: what the removal took of the
    // call's records is recorded nowhere.
    expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: CALL });
    expect(stderr).toMatch(
      / {2}the load stopped during a call of 3 Contact row\(s\), whose records no file names; a removal of it ran on \S+, and what it took of them is not recorded: --sweep-list shows /,
    );
    expect(stderr).not.toContain('and stay');
  });

  describe('run from a folder no repository holds', () => {
    beforeEach(() => {
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
    });

    it('ends a removal with nothing recorded as done, where the store it made threw', async () => {
      // The error thrown as the store was made ended the step on it, exit 1.
      expect(await remove('--yes')).toBe(0);

      expect(stdout).toContain('No load into TGT is recorded in this sas: nothing to remove.');
      expect(stdout).toContain(
        '  warning: the journals of the sas could not be read (No repository root found above ',
      );
    });

    it('answers a preview in JSON, the journals said unread, exit 0', async () => {
      killedJournal(dir, [
        ...WROTE_ACCOUNT_AND_CASE,
        { at: CALL_AT, object: 'Contact', sending: 3 },
      ]);

      expect(await remove('--preview', '--json')).toBe(0);

      expect(JSON.parse(stdout)).toMatchObject({ tool: 'sandforge-frozen', step: 'remove' });
      expect(stderr).toContain(
        '  warning: the journals of the sas could not be read (No repository root found above ',
      );
    });
  });

  it('gives the calls of loads killed before they named a record beside the load a step reads', async () => {
    killedJournal(dir, [...WROTE_ACCOUNT_AND_CASE, { at: CALL_AT, object: 'Contact', sending: 3 }]);
    const first = { at: '2026-10-02T09:00:01.000Z', object: 'Account', sending: 1 };
    killedJournal(dir, [first], '2026-10-02T09:00:00.000Z');

    expect(await remove('--preview', '--json')).toBe(0);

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

  it('says the call of a load killed during its first, which no removal reads, and how to stop it being named', async () => {
    const journal = killedJournal(dir, [{ at: CALL_AT, object: 'Contact', sending: 3 }]);

    expect(await remove('--preview', '--json')).toBe(0);

    expect(stderr).toContain('No load into TGT is recorded in this sas: nothing to remove.');
    expect(stderr).toContain(
      `  a load stopped during a call of 3 Contact row(s), sent at ${CALL_AT}, ` +
        'before it named a record it created: those TGT took are named nowhere, and stay; no ' +
        'removal or sweep reads them\n',
    );
    expect(stderr).toContain(`delete ${typedWord(journal)}, and no removal names the call again`);
    expect(JSON.parse(stdout)).toMatchObject({
      ended: true,
      inFlightCall: CALL,
      unrecordedCalls: [CALL],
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
