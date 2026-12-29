import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeSweepListing, ForgeSweepResult } from '@sandforge/shared';

vi.mock('../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../sfSession.js', async (original) => ({
  ...(await original<typeof import('../sfSession.js')>()),
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));

import { makeConn } from '../sfSession.js';
import { insertCallsIn } from '../../src/modules/forge/insertCallJournal.js';
import { nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { TargetAutomationReader } from '../../src/modules/forge/TargetAutomationReader.js';
import { tiedTargetOrg, type TiedRow, type TiedTargetOrg } from '../../src/test/tiedTargetOrg.js';
import { main } from '../sandforge-clone.js';
import { unansweredCallsOf } from './writtenOver.js';

/** Thrown in place of `process.exit`, with its code. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
/** A moment of the run's day, on both clocks. */
const at = (time: string): string => `2026-10-01T${time}.000Z`;

const ORG_ID = '00D000000000001AAA';
const USER = fakeId('005', 1);
const SOURCE = { account: fakeId('001', 901), opportunity: fakeId('006', 901) };
const TARGET = { account: fakeId('001', 1), opportunity: fakeId('006', 1) };

/** A record the run's user made at `time`. */
const made = (id: string, time: string, lookups: Record<string, string> = {}): TiedRow => ({
  Id: id,
  Name: id,
  CreatedById: USER,
  CreatedDate: at(time),
  LastModifiedById: USER,
  LastModifiedDate: at(time),
  SystemModstamp: at(time),
  ...lookups,
});

/** What `--json` printed, as far as these tests read it. */
interface Answer {
  action: string;
  result?: { status: string; sweep?: ForgeSweepResult };
  listing?: ForgeSweepListing;
  sweepListing?: ForgeSweepListing;
}

describe('sandforge-clone --remove of a run whose --upsert wrote over records of the target', () => {
  let dir: string;
  let org: TiedTargetOrg;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(at('09:59:00')) });
    vi.mocked(makeConn).mockClear();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-written-over-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    org = tiedTargetOrg(USER);
    org.shape('Account', {
      children: [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
      ],
    });
    org.shape('Contact', { references: { AccountId: ['Account'] } });
    org.shape('Opportunity', { references: { AccountId: ['Account'] } });
    // The target held the account a year before the run.
    org.add('Account', {
      ...made(TARGET.account, '10:00:01'),
      CreatedDate: '2025-10-01T09:00:00.000Z',
    });
    vi.mocked(makeConn).mockReturnValue({
      ...org.conn,
      query: async (soql: string, options?: { scanAll?: boolean }) =>
        /\bFROM Organization\b/.test(soql)
          ? { records: [{ Id: ORG_ID, IsSandbox: true }] }
          : org.conn.query(soql, options),
      describeGlobal: async () => ({
        sobjects: (await org.conn.describeGlobal()).sobjects.map((object) => ({
          ...object,
          keyPrefix: { Account: '001', Contact: '003', Opportunity: '006' }[object.name] ?? null,
        })),
      }),
    } as unknown as Connection);
    vi.spyOn(TargetAutomationReader.prototype, 'read').mockImplementation(
      async (_org, objects) =>
        ({
          objectsRead: [...objects],
          objects: [],
          bypassGrants: [],
          unread: [],
        }) as unknown as Awaited<ReturnType<TargetAutomationReader['read']>>,
    );
    stdout = '';
    stderr = '';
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
    vi.spyOn(console, 'log').mockImplementation((line?: unknown) => {
      stdout += `${String(line)}\n`;
    });
    vi.spyOn(console, 'error').mockImplementation((line?: unknown) => {
      stderr += `${String(line)}\n`;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  /**
   * The journal of a run that sent the account by upsert at 10:00:01, which
   * wrote over the target's; then, unless told not to, created the
   * opportunity at 10:00:04, or `minutes` later, the run ending two seconds after.
   * Its machine's clock, which the org's then stood `ahead` milliseconds ahead
   * of, was set right since.
   */
  async function upserted(creates = true, minutes = 0, ahead = 0): Promise<string> {
    const later = (time: string): string =>
      at(time.replace(':00:', `:${String(minutes).padStart(2, '0')}:`));
    /** Set this machine's clock, which the org's stands `ahead` milliseconds ahead of. */
    const setMachine = (time: string): void => void vi.setSystemTime(Date.parse(time) - ahead);
    const journals = nodeRunJournal(join(dir, 'journal'));
    setMachine(at('10:00:00'));
    await journals.begin('upserted', ORG_ID, new Date(), undefined, USER);
    const store = journals.open('upserted');
    store.beginPart(new Date());
    if (ahead !== 0) store.orgClock(async () => ({ at: new Date().toISOString(), ahead }));
    const calls = insertCallsIn(store);
    setMachine(at('10:00:01'));
    const upsert = calls.sending(
      'Account',
      [{ sourceId: SOURCE.account, payload: { Name: 'A', Ref__c: 'R1' } }],
      'Ref__c',
    );
    store.setMapping('updated', SOURCE.account, TARGET.account, 'Account');
    calls.answered(upsert ?? '');
    if (creates) {
      setMachine(later('10:00:04'));
      const insert = calls.sending('Opportunity', [
        { sourceId: SOURCE.opportunity, payload: { Name: 'O' } },
      ]);
      store.setMapping('created', SOURCE.opportunity, TARGET.opportunity, 'Opportunity');
      calls.answered(insert ?? '');
      org.add('Opportunity', {
        ...made(TARGET.opportunity, '10:00:04', { AccountId: TARGET.account }),
        CreatedDate: later('10:00:04'),
        LastModifiedDate: later('10:00:04'),
      });
    }
    await store.settleClock();
    store.close();
    setMachine(later('10:00:06'));
    await journals.stop('upserted', 'success', 'upserted#0');
    vi.setSystemTime(minutes > 0 ? at('11:00:00') : at('10:05:00'));
    return journals.pathOf('upserted');
  }

  /** The summary `--json` printed of that run, its journal named unless told it is gone. */
  function summaryOf(journal: string | undefined, creates = true): string {
    const path = join(dir, 'run.json');
    writeFileSync(
      path,
      JSON.stringify({
        tool: 'sandforge-clone',
        version: 1,
        source: 'SRC',
        target: 'TGT',
        targetOrgId: ORG_ID,
        record: SOURCE.account,
        dryRun: false,
        elapsedMs: 6_000,
        finishedAt: at('10:00:06'),
        ...(journal !== undefined ? { journal, part: 0 } : {}),
        result: {
          remapTable: {
            [SOURCE.account]: TARGET.account,
            ...(creates ? { [SOURCE.opportunity]: TARGET.opportunity } : {}),
          },
          existingSourceIds: [],
          updatedSourceIds: [SOURCE.account],
          createdByObject: creates
            ? [{ objectApiName: 'Opportunity', sourceIds: [SOURCE.opportunity] }]
            : [],
          ...(creates ? { writtenBetween: { first: at('10:00:04'), last: at('10:00:04') } } : {}),
          runUserId: USER,
        },
      }),
    );
    return path;
  }

  /** The command on `file`: its exit code, undefined when it ended, and what it printed. */
  async function remove(file: string, ...args: string[]): Promise<Answer & { exit?: number }> {
    stdout = '';
    stderr = '';
    let exit: number | undefined;
    try {
      await main([
        'node',
        'sandforge-clone.ts',
        '--remove',
        file,
        '--target',
        'TGT',
        '--json',
        ...args,
      ]);
    } catch (err: unknown) {
      if (!(err instanceof ExitCalled)) throw err;
      exit = err.code;
    }
    return { ...(JSON.parse(stdout) as Answer), ...(exit !== undefined ? { exit } : {}) };
  }

  describe('and that created none', () => {
    it('lists what the run’s user created as the run wrote, from its journal and from its summary', async () => {
      const journal = await upserted(false);
      org.add('Contact', made(fakeId('003', 1), '10:00:02'));

      for (const file of [journal, summaryOf(journal, false)]) {
        const listed = await remove(file, '--sweep-list');

        expect(listed.action).toBe('sweep-list');
        expect(listed.exit).toBeUndefined();
        expect(listed.listing?.refusal).toBeUndefined();
        // From the first call the run sent to its last line.
        expect(listed.listing?.window).toEqual({
          from: '2026-10-01T10:00:00Z',
          to: '2026-10-01T10:01:06Z',
        });
      }
    });

    it.each([
      ['behind', 3_600_000],
      ['ahead of', -3_600_000],
    ])(
      'looks in the same minutes when its machine, then an hour %s the org, was set right since',
      async (_way, ahead) => {
        const journal = await upserted(false, 0, ahead);

        const listed = await remove(journal, '--sweep-list');

        expect(listed.listing?.window).toEqual({
          from: '2026-10-01T10:00:00Z',
          to: '2026-10-01T10:01:06Z',
        });
      },
    );

    it('says why it lists nothing when nothing dates the run, rather than ending as a success', async () => {
      const listed = await remove(summaryOf(undefined, false), '--sweep-list');

      expect(listed.action).toBe('sweep-list');
      expect(listed.exit).toBe(3);
      expect(listed.listing?.refusal).toContain('did not date this run’s writes');

      const swept = await remove(summaryOf(undefined, false), '--sweep');
      expect(swept.exit).toBe(3);
      expect(swept.result?.sweep?.status).toBe('refused');
    });

    it('previews the sweep asked with the removal', async () => {
      const previewed = await remove(await upserted(false), '--preview', '--sweep');

      expect(previewed.sweepListing?.window).toBeDefined();
      expect(previewed.sweepListing?.refusal).toBeUndefined();
    });

    it('still ends at once when no sweep is asked', async () => {
      const removed = await remove(await upserted(false));

      expect(removed.result?.status).toBe('success');
      expect(makeConn).not.toHaveBeenCalled();
      expect(stderr).toContain('The run created no record: there is nothing of it to delete.');
    });
  });

  describe('and that created records too', () => {
    it('ties to the run what was made under a record it wrote over before its first creation, from its journal and from its summary', async () => {
      const journal = await upserted();
      // Made by the target's automation as it updated the account.
      org.add('Contact', made(fakeId('003', 1), '10:00:02', { AccountId: TARGET.account }));

      for (const file of [journal, summaryOf(journal)]) {
        const listed = await remove(file, '--sweep-list');

        expect(listed.listing?.found).toMatchObject([
          { objectApiName: 'Contact', count: 1, classes: { madeOver: 1 } },
        ]);
        expect(listed.listing?.handWork).toEqual([]);
      }
    });

    it('ties it to the run whose machine, then an hour behind the org, was set right since', async () => {
      const journal = await upserted(true, 0, 3_600_000);
      org.add('Contact', made(fakeId('003', 1), '10:00:02', { AccountId: TARGET.account }));

      const listed = await remove(journal, '--sweep-list');

      expect(listed.listing?.found).toMatchObject([
        { objectApiName: 'Contact', count: 1, classes: { madeOver: 1 } },
      ]);
      expect(listed.listing?.handWork).toEqual([]);
    });

    it('tells the objects of what it wrote over by the ids once its journal is gone', async () => {
      await upserted();
      org.add('Contact', made(fakeId('003', 1), '10:00:04', { AccountId: TARGET.account }));

      const listed = await remove(summaryOf(undefined), '--sweep-list');

      expect(listed.listing?.found).toMatchObject([
        { objectApiName: 'Contact', count: 1, classes: { madeOver: 1 } },
      ]);
      expect(listed.listing?.handWork).toEqual([]);
    });

    it('says that what it wrote over could not be told by object when the org will not list its objects', async () => {
      await upserted();
      const conn = vi.mocked(makeConn)({} as never) as unknown as Record<string, unknown>;
      conn.describeGlobal = async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      };

      const listed = await remove(summaryOf(undefined), '--sweep-list');

      expect(listed.listing?.automationGaps?.error).toBe(
        'the objects of what the run wrote over: REQUEST_LIMIT_EXCEEDED',
      );
    });

    it('takes it with --sweep, and leaves the record the run wrote over', async () => {
      const journal = await upserted();
      org.add('Contact', made(fakeId('003', 1), '10:00:02', { AccountId: TARGET.account }));

      const removed = await remove(journal, '--sweep');

      expect(removed.exit).toBeUndefined();
      expect(removed.result?.sweep?.objects).toMatchObject([
        { objectApiName: 'Contact', deleted: 1 },
      ]);
      expect(org.ids('Contact')).toEqual([]);
      expect(org.ids('Opportunity')).toEqual([]);
      expect(org.ids('Account')).toEqual([TARGET.account]);
    });

    it('leaves a task typed by hand under the account it wrote over, minutes after, while the run went on', async () => {
      const journal = await upserted(true, 40);
      org.shape('Task', { references: { WhatId: ['Account', 'Opportunity'] } });
      // By the target's automation as the run updated the account; then by a
      // person signed in as the run's user, the run writing something else.
      org.add('Task', made(fakeId('00T', 1), '10:00:02', { WhatId: TARGET.account }));
      org.add('Task', made(fakeId('00T', 2), '10:05:00', { WhatId: TARGET.account }));
      org.add('Task', made(fakeId('00T', 3), '10:20:00', { WhatId: TARGET.account }));

      const listed = await remove(journal, '--sweep-list');
      expect(listed.listing?.found).toMatchObject([
        { objectApiName: 'Task', classes: { madeOver: 1, late: 1, untied: 1 } },
      ]);

      const removed = await remove(journal, '--sweep');

      expect(removed.result?.sweep?.objects).toMatchObject([{ objectApiName: 'Task', deleted: 1 }]);
      expect(org.ids('Task')).toEqual([fakeId('00T', 2), fakeId('00T', 3)]);
    });

    it('leaves the window of a run that wrote over nothing to its creations', async () => {
      const journal = await upserted();
      const path = summaryOf(undefined);
      const summary = JSON.parse(readFileSync(path, 'utf8')) as {
        result: { updatedSourceIds: string[]; remapTable: Record<string, string> };
      };
      summary.result.updatedSourceIds = [];
      delete summary.result.remapTable[SOURCE.account];
      writeFileSync(path, JSON.stringify(summary));

      const listed = await remove(path, '--sweep-list');

      expect(listed.listing?.window?.from).toBe('2026-10-01T10:00:03Z');
      expect((await remove(journal, '--sweep-list')).listing?.window?.from).toBe(
        '2026-10-01T10:00:00Z',
      );
    });
  });

  it('lists the object of a call that lost its answer, which none of the run’s records names', async () => {
    const journals = nodeRunJournal(join(dir, 'journal'));
    vi.setSystemTime(at('10:00:00'));
    await journals.begin('lost', ORG_ID, new Date(), undefined, USER);
    const store = journals.open('lost');
    store.beginPart(new Date());
    vi.setSystemTime(at('10:00:01'));
    insertCallsIn(store).sending('Invoice__c', [
      { sourceId: fakeId('a01', 901), payload: { Name: 'I1' } },
      { sourceId: fakeId('a01', 902), payload: { Name: 'I2' } },
    ]);
    store.close();
    vi.setSystemTime(at('10:00:06'));
    await journals.stop('lost', 'failure', 'lost#0');
    // Past the ten minutes the org may run the call for.
    vi.setSystemTime(at('10:12:00'));
    // The org renamed what it wrote: neither row is told from the other.
    org.shape('Invoice__c', {});
    org.add('Invoice__c', made(fakeId('a01', 1), '10:00:02'), made(fakeId('a01', 2), '10:00:02'));

    const listed = await remove(journals.pathOf('lost'), '--sweep-list');

    expect(stderr).toContain('--sweep-list shows what the run');
    expect(listed.action).toBe('sweep-list');
    expect(listed.listing?.found).toMatchObject([
      { objectApiName: 'Invoice__c', count: 2, classes: { untied: 2 } },
    ]);
  });

  it('says the leads of a call that lost its answer may be the run’s own, from its journal and from its summary', async () => {
    const journals = nodeRunJournal(join(dir, 'journal'));
    vi.setSystemTime(at('10:00:00'));
    await journals.begin('leads', ORG_ID, new Date(), undefined, USER);
    const store = journals.open('leads');
    store.beginPart(new Date());
    vi.setSystemTime(at('10:00:01'));
    insertCallsIn(store).sending('Lead', [
      { sourceId: fakeId('00Q', 901), payload: { LastName: 'L1' } },
      { sourceId: fakeId('00Q', 902), payload: { LastName: 'L2' } },
    ]);
    store.close();
    vi.setSystemTime(at('10:00:06'));
    await journals.stop('leads', 'failure', 'leads#0');
    vi.setSystemTime(at('10:05:00'));
    org.shape('Lead', {});
    org.add('Lead', made(fakeId('00Q', 1), '10:00:02'), made(fakeId('00Q', 2), '10:00:02'));

    const listed = await remove(journals.pathOf('leads'), '--sweep-list');

    expect(listed.listing?.handWork).toEqual([
      {
        objectApiName: 'Lead',
        count: 2,
        ofCalls: 2,
        records: [{ id: fakeId('00Q', 1) }, { id: fakeId('00Q', 2) }],
      },
    ]);
    expect(stderr).toContain('hand work, or what the run wrote in a call no answer came for');
    expect(
      unansweredCallsOf({
        result: { mayHaveBeenWritten: [{ objectApiName: 'Lead', sourceIds: ['a', 'b'] }] },
      } as never),
    ).toEqual({ calledObjects: ['Lead'], unansweredRows: [{ objectApiName: 'Lead', rows: 2 }] });
  });
});
