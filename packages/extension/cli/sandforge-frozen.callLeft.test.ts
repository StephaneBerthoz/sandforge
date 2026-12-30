import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { TargetAutomationReader } from '../src/modules/forge/TargetAutomationReader.js';
import { SasReferenceIdMappingStore } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import type { LoadJournal } from '../src/modules/frozendataset/types.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../src/test/tiedTargetOrg.js';
import { removeLineOf } from './env/envKinds.js';
import { main } from './sandforge-frozen.js';
import { makeConn } from './sfSession.js';

/*
 * `remove` of a load a call alone is left of: taken back within the ten
 * minutes the org may still run that call, or killed as its very first call
 * went. The command's own steps against an org in memory, the journal the one
 * a load writes.
 */

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000009AAA';
const USER = fakeId('005', 1);
const ACCOUNT = fakeId('001', 1);
const CONTACTS = [1, 2, 3].map((n) => fakeId('003', n));
const TYPED = fakeId('003', 9);
/** A process that is not running: the one whose load was killed. */
const GONE = 2_147_483_646;
const MINUTE = 60_000;
const STARTED = Date.parse('2026-10-01T10:00:00.000Z');
/** How far the org's clock stands ahead of this machine's. */
const AHEAD = 90_000;
const ROWS = ['Ada', 'Grace', 'Edith'].map((LastName) => ({ LastName, Title: `Dr ${LastName}` }));

const orgDate = (ms: number): string =>
  new Date(STARTED + AHEAD + ms).toISOString().replace(/\.\d+Z$/, '.000+0000');

const rec = (id: string, ms: number, values: Record<string, unknown>): TiedRow => ({
  Id: id,
  ...values,
  CreatedById: USER,
  CreatedDate: orgDate(ms),
  LastModifiedDate: orgDate(ms),
  LastModifiedById: USER,
  SystemModstamp: orgDate(ms),
});

describe('sandforge-frozen remove, of a load a call alone is left of', () => {
  let dir: string;
  let configPath: string;
  let org: TiedTargetOrg;
  let stdout: string;
  let stderr: string;

  const at = (ms: number): void => void vi.setSystemTime(STARTED + ms);
  const store = () => new SasReferenceIdMappingStore(dir, { orgId: ORG_ID });

  /** The command's removal with `args`: how it ended. */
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

  /** The sas as a load begun `begun` in left it whose process was killed, `work` told to its journal. */
  async function killed(
    begun: number,
    work: (journal: LoadJournal) => Promise<void>,
  ): Promise<void> {
    const elsewhere = mkdtempSync(join(tmpdir(), 'sandforge-frozen-killed-'));
    try {
      at(begun);
      const journal = new SasReferenceIdMappingStore(elsewhere, {
        orgId: ORG_ID,
        serverTime: async () => new Date(Date.now() + AHEAD).toISOString(),
      }).journal(new Date(STARTED + begun));
      journal.writtenAs(USER);
      await work(journal);
      for (const name of readdirSync(elsewhere)) {
        const text = readFileSync(join(elsewhere, name), 'utf8');
        writeFileSync(join(dir, name), text.replace(`"pid":${process.pid}`, `"pid":${GONE}`));
      }
      await journal.close();
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  }

  /** What the org made of the call, `ms` in: its three contacts, saved together. */
  const callLands = (ms: number): void =>
    org.add('Contact', ...CONTACTS.map((id, index) => rec(id, ms, { ...ROWS[index] })));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-call-left-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    configPath = join(dir, 'frozen.json');
    writeFileSync(
      configPath,
      JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [], sasDir: dir }),
    );
    org = tiedTargetOrg(USER, { describes: { mode: 'refuse' } });
    org.shape('Account', { children: [{ childSObject: 'Contact', field: 'AccountId' }] });
    org.shape('Contact', {
      references: { AccountId: ['Account'] },
      fields: [
        'Id',
        'LastName',
        'Title',
        'CreatedById',
        'CreatedDate',
        'LastModifiedDate',
        'LastModifiedById',
        'SystemModstamp',
      ],
    });
    org.add('Account', rec(ACCOUNT, 1_000, { Name: 'Acme' }));
    org.rows.set('Contact', []);
    const conn = {
      ...org.conn,
      soap: {
        ...org.conn.soap,
        getServerTimestamp: async () => ({
          timestamp: new Date(Date.now() + AHEAD).toISOString(),
        }),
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  /** Its account written, then killed as the call of the three contacts went, ten seconds in. */
  const killedAfterItsAccount = (): Promise<void> =>
    killed(0, async (journal) => {
      at(1_000);
      await journal.sending('Account', 1, undefined, [{ Name: 'Acme' }]);
      at(1_500);
      journal.created('Account', [['Account-000001', ACCOUNT]]);
      at(10_000);
      await journal.sending('Contact', 3, undefined, ROWS);
    });

  it('settles the call with its sweep at the time given, the load taken back meanwhile and the recycle bin emptied', async () => {
    await killedAfterItsAccount();
    at(MINUTE);
    expect(await remove('--yes')).toBe(3);
    expect(org.ids('Account')).toEqual([]);
    callLands(2 * MINUTE);
    org.add('Contact', rec(TYPED, 3 * MINUTE, { LastName: 'Lovelace', Title: 'Countess' }));
    org.bin.clear();

    at(12 * MINUTE);
    // The word, which deletes nothing, is refused for what a sweep deletes.
    const [call] = await store().stoppedCalls();
    const word = `Contact@${call?.call.at ?? ''}`;
    expect(await remove('--accept-unread-call', word, '--json')).toBe(1);
    expect(JSON.parse(stdout).refused).toMatchObject({
      code: 'UNREAD_CALL_READABLE',
      message: expect.stringContaining(' --sweep-list lists '),
    });

    expect(await remove('--sweep', '--yes', '--json')).toBe(0);

    expect(org.ids('Contact')).toEqual([TYPED]);
    expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: { settled: true, by: 'sweep' } });
    await expect(store().stoppedCalls()).resolves.toEqual([]);
  });

  it('settles the call of an environment’s load at the time its destroy gave, through the lines an environment sends', async () => {
    const destroy = async (sweep: boolean): Promise<number> => {
      const { args } = removeLineOf('frozen', {
        target: 'TGT',
        subject: configPath,
        includeChanged: false,
        acceptAutomation: false,
        sweep,
      });
      return remove(...args.slice(args.indexOf('TGT') + 1));
    };
    await killedAfterItsAccount();
    at(MINUTE);
    expect(await destroy(false)).toBe(3);
    expect(stderr).toContain('ask again from 2026-10-01T10:10:10Z');
    callLands(2 * MINUTE);

    at(10 * MINUTE + 10_000);
    expect(await destroy(false)).toBe(3);
    expect(stderr).toContain('--sweep-list shows what is left');
    expect(org.ids('Contact')).toEqual(CONTACTS);

    expect(await destroy(true)).toBe(0);
    expect(org.ids('Contact')).toEqual([]);
    await expect(store().stoppedCalls()).resolves.toEqual([]);
  });

  it('settles it at your word once nothing of it is known in its window, what a person made there named', async () => {
    await killedAfterItsAccount();
    at(MINUTE);
    await remove('--yes');
    // The org wrote nothing of the call, and a person typed a contact.
    org.add('Contact', rec(TYPED, 3 * MINUTE, { LastName: 'Lovelace', Title: 'Countess' }));

    at(12 * MINUTE);
    const [call] = await store().stoppedCalls();
    expect(await remove('--accept-unread-call', `Contact@${call?.call.at ?? ''}`, '--json')).toBe(
      0,
    );

    expect(JSON.parse(stdout)).toMatchObject({ inFlightCall: { settled: true, by: 'accepted' } });
    expect(org.ids('Contact')).toEqual([TYPED]);
    await expect(store().stoppedCalls()).resolves.toEqual([]);
  });

  describe('killed as its very first call went', () => {
    const BEGUN = 30 * MINUTE;
    /** The load before it, whose account is still in the org. */
    const loadedBefore = (): Promise<unknown> =>
      new SasReferenceIdMappingStore(dir, {
        orgId: ORG_ID,
        now: () => new Date(STARTED + 5_000),
      }).persist(new Map([['Account-000001', ACCOUNT]]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
        startedAt: new Date(STARTED),
        earlier: { settled: [] },
      });
    const killedAsItBegan = (): Promise<void> =>
      killed(BEGUN, async (journal) => {
        at(BEGUN + 10_000);
        await journal.sending('Contact', 3, undefined, ROWS);
      });

    it('is named beside the load before it with the line that takes what its call wrote, and that line does', async () => {
      await loadedBefore();
      await killedAsItBegan();
      callLands(BEGUN + MINUTE);

      at(BEGUN + 15 * MINUTE);
      expect(await remove('--preview')).toBe(0);
      expect(stdout).toContain('Account: 1 to delete');
      const line = / remove --config \S+ --target TGT (--loaded-at \S+ --sweep-list) lists /.exec(
        stdout,
      );
      expect(line).not.toBeNull();
      const asked = (line?.[1] ?? '').split(' ');

      expect(await remove(...asked)).toBe(0);
      expect(stdout).toMatch(/Contact: 3/);
      expect(org.deletes).toEqual([]);

      const [option, loadedAt] = asked;
      expect(await remove(option, loadedAt, '--sweep', '--yes')).toBe(0);
      expect(org.ids('Contact')).toEqual([]);
      expect(org.ids('Account')).toEqual([ACCOUNT]);
      await expect(store().stoppedCalls()).resolves.toEqual([]);
    });

    it('is what a removal takes when no other load is recorded, with its sweep alone', async () => {
      org.rows.set('Account', []);
      await killedAsItBegan();
      callLands(BEGUN + MINUTE);

      at(BEGUN + 15 * MINUTE);
      expect(await remove('--yes')).toBe(3);
      expect(stdout).toContain('nothing to delete without its sweep');
      expect(org.deletes).toEqual([]);

      expect(await remove('--sweep', '--yes')).toBe(0);
      expect(org.ids('Contact')).toEqual([]);
      await expect(store().stoppedCalls()).resolves.toEqual([]);
    });

    it('refuses a date that names no load it takes, nothing deleted', async () => {
      await loadedBefore();
      await killedAsItBegan();
      at(BEGUN + 15 * MINUTE);

      expect(await remove('--loaded-at', '2026-01-01T00:00:00.000Z', '--yes', '--json')).toBe(1);

      expect(JSON.parse(stdout).refused).toMatchObject({ code: 'LOAD_CHANGED' });
      expect(org.deletes).toEqual([]);
      expect(stderr).toContain('Nothing was deleted');
    });
  });
});
