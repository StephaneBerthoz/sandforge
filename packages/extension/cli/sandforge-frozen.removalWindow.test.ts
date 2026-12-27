import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import {
  SasReferenceIdMappingStore,
  referenceIdMappingFileName,
} from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { commandOf, typedWord } from './invocation.js';
import { main } from './sandforge-frozen.js';

/**
 * The window the sweep of a Frozen load killed during a call looks through,
 * through the real `main`, handler, store and sweep, on a fake org that
 * refuses a column the real object lacks.
 *
 * Run for real (GF-d), the call of the contacts went two to four seconds
 * after the load's last record, past the minute the window gave that record:
 * no sweep could settle it. And once a removal had taken the load back whole,
 * nothing dated it any more: a removal asked to sweep alone was refused,
 * "The target did not date this run's writes", and ended partial.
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

/** The journal a load killed during its call of the three contacts left in the sas. */
function killedJournal(sas: string): void {
  const lines = [
    { journal: { startedAt: STARTED, pid: GONE, runUserId: USER } },
    { at: '2026-10-01T10:00:01.000Z', object: 'Account', sending: 1 },
    { at: '2026-10-01T10:00:01.500Z', object: 'Account', created: [['Account-000001', ACCOUNT]] },
    { at: '2026-10-01T10:00:02.000Z', object: 'Case', sending: 1 },
    { at: '2026-10-01T10:00:02.500Z', object: 'Case', created: [['Case-000001', CASE]] },
    { at: CALL_AT, object: 'Contact', sending: 3 },
  ];
  writeFileSync(
    join(
      sas,
      referenceIdMappingFileName(ORG_ID).replace(/\.json$/, `.load-${Date.parse(STARTED)}.ndjson`),
    ),
    lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
  );
}

describe('sandforge-frozen remove --sweep, of a load killed during a call', () => {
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

  /** The window the mapping keeps with the load, once a sweep kept one. */
  function keptWindow(): unknown {
    const payload = JSON.parse(readFileSync(join(dir, referenceIdMappingFileName(ORG_ID)), 'utf8'));
    return (payload as { sweepWindow?: unknown }).sweepWindow;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-window-'));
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
    killedJournal(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  it('settles the call that went seconds after the last record, its window reaching a minute past the call', async () => {
    expect(await remove('--sweep', '--yes', '--json')).toBe(0);

    expect(JSON.parse(stdout)).toMatchObject({
      inFlightCall: { objectApiName: 'Contact', rows: 3, at: CALL_AT, settled: true, by: 'sweep' },
    });
    expect(stderr).toContain(
      '  the call of 3 Contact row(s) the run stopped during is settled: this sweep looked at ' +
        "Contact through the call's window, and left nothing of it there; the run's file names " +
        'the call no more\n',
    );
    expect(stderr).not.toContain('does not reach a minute past the call');
    await expect(
      new SasReferenceIdMappingStore(dir, { orgId: ORG_ID }).stoppedCalls(),
    ).resolves.toEqual([]);
    expect(org.deletes.flatMap(({ ids }) => ids).sort()).toEqual(
      [ACCOUNT, CASE, ...CONTACTS].sort(),
    );
  });

  it('sweeps alone, a success, the load it took back whole, by the window it kept', async () => {
    expect(await remove('--sweep', '--yes')).toBe(0);
    const kept = keptWindow();

    // Asked again with the sweep alone, as a result that names what a sweep
    // left asks it: refused for a window nothing dated, it ended partial.
    expect(await remove('--sweep', '--yes')).toBe(0);

    expect(stdout).toContain('sweep: SUCCESS\n');
    expect(stdout).not.toContain('did not date');
    expect(stdout).not.toContain('PARTIAL');
    // As it was kept: never dated again, never widened.
    expect(kept).toEqual({ first: expect.any(String), last: expect.any(String) });
    expect(keptWindow()).toEqual(kept);
  });

  it('looks a minute past the call while the load’s records date it, and keeps their dates alone', async () => {
    expect(await remove('--sweep-list', '--json')).toBe(0);
    const { posted } = JSON.parse(stdout) as {
      posted: Array<{ type: string; payload: { listing?: { window?: { to: string } } } }>;
    };
    const to = posted.find((m) => m.type === 'frozen:remove:sweep:response')?.payload.listing
      ?.window?.to;
    // The call, at ten seconds by this machine's clock, on the org's, which
    // the fake org reads as this machine's; said to the second.
    expect(Date.parse(to ?? '')).toBeGreaterThanOrEqual(Date.parse(CALL_AT) + 60_000 - 1_000);

    expect(await remove('--sweep', '--yes')).toBe(0);

    // As the org dated the account and the case: nothing of this machine's
    // clock, and nothing but the records the load named.
    expect(keptWindow()).toEqual({
      first: '2026-10-01T10:00:01.000Z',
      last: '2026-10-01T10:00:02.000Z',
    });
  });

  it('keeps the dates of the records a removal without its sweep took, for a sweep after it', async () => {
    // Taken back with no sweep, as the command's removal does by default: the
    // sweep asked after it was refused for a window nothing dated, exit 3,
    // and so was its listing. Partial for the call of the load, still open.
    expect(await remove('--yes')).toBe(3);
    expect(keptWindow()).toEqual({
      first: '2026-10-01T10:00:01.000Z',
      last: '2026-10-01T10:00:02.000Z',
    });

    expect(await remove('--sweep-list')).toBe(0);
    expect(stdout).not.toContain('did not date');
    expect(await remove('--sweep', '--yes')).toBe(3);

    expect(stdout).toContain('sweep: SUCCESS\n');
    expect(stdout).not.toContain('did not date');
    // Nothing of the load is left to set the call in its window by: its word settles it.
    expect(stdout).toContain(`--accept-unread-call Contact@${CALL_AT} settles it at your word`);
    expect(stdout).toContain('partial, exit 3: a call or a Bulk API job named above');
  });

  it('says, the org’s clock unread, that its window stops short of the call, names what settles it, and leaves it open', async () => {
    // The call went eight seconds after the last record the load named, and
    // nothing set it on the org's clock: the line said the clock was not
    // read, and no way out of the call.
    org.conn.soap.getServerTimestamp = async () => {
      throw new Error('the clock could not be read');
    };
    const openCalls = async (): Promise<unknown[]> =>
      (await new SasReferenceIdMappingStore(dir, { orgId: ORG_ID }).stoppedCalls()).map(
        ({ call: { objectApiName, rows, at } }) => ({ objectApiName, rows, at }),
      );
    const call = { objectApiName: 'Contact', rows: 3, at: CALL_AT };
    const removal = `${commandOf('frozen')} remove --config ${typedWord(configPath)} --target TGT`;
    const stays =
      "  the call of 3 Contact row(s) the run stopped during stays named: the org's clock could " +
      "not be read, and the call's date is this machine's\n" +
      "  a window the org's clock could not be read for, or kept once the load's records went, " +
      "stops a minute past the load's last record, and the call went later: take the load back " +
      `whole — ${removal} --yes, with --include-changed if it keeps records changed since —, ` +
      `then ${removal} --accept-unread-call Contact@${CALL_AT} settles it at your word, deleting ` +
      'nothing\n';

    expect(await remove('--sweep-list')).toBe(0);

    expect(stdout).toContain(
      "  this listing looked at Contact up to 2026-10-01T10:01:02Z (the org's clock), a minute " +
        'past the last record the load named: what the call created after then is not in it\n',
    );
    expect(stdout).toContain(stays);
    await expect(openCalls()).resolves.toEqual([call]);

    // Swept, the load taken back whole: the call alone keeps it partial, and
    // the word its line names settles it.
    expect(await remove('--sweep', '--yes')).toBe(3);
    expect(stdout).toContain(stays);
    expect(stdout).toContain('partial, exit 3: a call or a Bulk API job named above');
    await expect(openCalls()).resolves.toEqual([call]);

    expect(await remove('--accept-unread-call', `Contact@${CALL_AT}`)).toBe(0);
    await expect(openCalls()).resolves.toEqual([]);
  });

  it('keeps no window from a listing, which writes nothing to the sas of the load', async () => {
    expect(await remove('--sweep-list')).toBe(0);

    expect(() => keptWindow()).toThrow(/ENOENT/);
    expect(org.deletes).toEqual([]);
  });
});
