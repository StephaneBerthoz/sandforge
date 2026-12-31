/**
 * The read a real `sandforge seed` makes as it ends of what the target's
 * automation did (`orgReactionCli.ts`), through the real orchestrator over a
 * fake org whose flow opens a task on each account the seed inserts and
 * whose trigger queues a job that fails: its lines after the summary, on
 * stderr with --json; `orgReaction` in the summary and in the entry of this
 * machine's audit trail; none on a dry run, which prices it; skipped when
 * only it would take the run past the requests left; stopped by Ctrl-C, the
 * run's exit code kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias, username: `${alias}@example.invalid` })),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: ['Account'], objects: [], unread: [] }),
  })),
}));

import { makeConn } from './sfSession.js';
import { main, parseArgs } from './sandforge-seed.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { ORG_REACTION_MOST, orgReactionHelp } from '../src/modules/audit/orgReaction.js';
import { runsNotedIn } from '../src/modules/forge/storageWritten.js';
import { SyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { tiedTargetOrg } from '../src/test/tiedTargetOrg.js';

const RUN_USER = '005000000000001AAA';
const CANARY = 'W67 leak canary';
/** A 15- or 18-character id, a digit in it: what no line and no summary may hold. */
const RECORD_ID = /\b(?=[A-Za-z0-9]{0,17}\d)[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?\b/;

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

const ACCOUNT = {
  name: 'Account',
  createable: true,
  recordTypeInfos: [],
  fields: [
    field('Id', 'id', { createable: false, nillable: false }),
    field('Name', 'string', { nillable: false }),
  ],
};

/**
 * A sandbox that takes every account it is sent; its flow opens a task on
 * each, its trigger queues a job per call, which fails. `remaining` daily
 * requests left. `onJobsRead` is told when the read of the jobs comes.
 */
function fakeOrg(remaining = 15_000, onJobsRead: () => void = () => {}) {
  const org = tiedTargetOrg(RUN_USER);
  org.shape('Account', {
    children: [{ childSObject: 'Task', field: 'WhatId', cascadeDelete: true }],
  });
  org.shape('Task', {
    fields: ['Id', 'Subject', 'CreatedById', 'CreatedDate', 'LastModifiedDate', 'LastModifiedById'],
    references: { WhatId: ['Account'] },
  });
  org.shape('AsyncApexJob', {
    fields: [
      'Id',
      'JobType',
      'Status',
      'NumberOfErrors',
      'ExtendedStatus',
      'CreatedById',
      'CreatedDate',
    ],
  });
  org.shape('User', { fields: ['Id', 'UserType', 'CreatedById', 'CreatedDate'] });
  let made = 0;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    ...org.conn,
    sobject: (name: string) => ({
      describe: async () => ACCOUNT,
      create: async (sent: unknown[]) => {
        const at = new Date().toISOString();
        const answers = sent.map(() => {
          made++;
          const id = `001${String(made).padStart(12, '0')}AAA`;
          org.add('Account', {
            Id: id,
            Name: id,
            CreatedById: RUN_USER,
            CreatedDate: at,
            LastModifiedDate: at,
            LastModifiedById: RUN_USER,
            SystemModstamp: at,
          });
          org.add('Task', {
            Id: `00T${String(made).padStart(12, '0')}AAA`,
            Subject: `${CANARY} ${name}`,
            WhatId: id,
            CreatedById: RUN_USER,
            CreatedDate: at,
            LastModifiedDate: at,
            LastModifiedById: RUN_USER,
          });
          return { success: true, id };
        });
        org.add('AsyncApexJob', {
          Id: `707${String(made).padStart(12, '0')}AAA`,
          JobType: 'Queueable',
          Status: 'Failed',
          NumberOfErrors: 1,
          ExtendedStatus: `First error: ${CANARY}`,
          CreatedById: RUN_USER,
          CreatedDate: at,
        });
        return answers;
      },
    }),
    describeGlobal: async () => ({
      sobjects: [...org.rows.keys()].map((name) => ({
        name,
        label: name,
        queryable: true,
        deletable: true,
        createable: true,
        layoutable: true,
      })),
    }),
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (soql.includes('DefaultLocaleSidKey')) return page([{ DefaultLocaleSidKey: 'en_US' }]);
      if (soql.includes('FROM AsyncApexJob')) onJobsRead();
      try {
        return await org.conn.query(soql, options);
      } catch {
        return page([]);
      }
    },
    tooling: { query: async () => page([]) },
    request: async (request: { method?: string; url: string; body?: string }) => {
      if (request.url.includes('/composite')) return org.conn.request(request);
      return {
        DataStorageMB: { Max: 200, Remaining: 200 },
        DailyApiRequests: { Max: 15_000, Remaining: remaining },
        SingleEmail: { Max: 15, Remaining: 15 },
      };
    },
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return org;
}

function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-seed.ts',
    '--target',
    'TGT',
    '--object',
    'Account:3',
    '--locale',
    'en_US',
    '--seed',
    '7',
    ...extra,
  ];
}

describe('sandforge seed, what the target did after the run', () => {
  let stdout: string[];
  let stderr: string[];

  beforeEach(() => {
    stdout = [];
    stderr = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  const summary = (): Record<string, unknown> =>
    JSON.parse(stdout.join('')) as Record<string, unknown>;
  const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();

  it('says the read in its --help', () => {
    vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);

    expect(() => parseArgs(['node', 'sandforge-seed.ts', '--help'])).toThrow('exit');

    expect(stdout.join('')).toContain(`\n\n${orgReactionHelp()}\n\n`);
  });

  it('says after the summary what the automation made tied to the run, and the jobs its user queued', async () => {
    fakeOrg();

    await main(argv());

    const out = stdout.join('');
    expect(out).toContain(
      "\n  made by the target's automation, tied to the run's records: Task: 3\n",
    );
    expect(out).toContain(
      "  Apex jobs queued by that user in the run's window: Queueable: 1 (failed 1); Setup > Apex " +
        'Jobs names them\n',
    );
    // After the summary's counts, before its last line.
    expect(out.indexOf('after the run (about')).toBeGreaterThan(out.indexOf('status:'));
    expect(out.indexOf('after the run (about')).toBeLessThan(out.indexOf('done in'));
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('gives orgReaction in --json, its lines on stderr, and keeps its counts in the audit trail', async () => {
    fakeOrg();
    const before = trail().length;

    await main(argv('--json'));

    const read = summary()['orgReaction'] as Record<string, unknown>;
    expect(read).toMatchObject({
      made: [{ objectApiName: 'Task', count: 3 }],
      jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
    });
    expect(read['requests']).toBeLessThanOrEqual(ORG_REACTION_MOST);
    expect(read['notObserved']).toBeUndefined();
    expect(stderr.join('')).toContain(
      "made by the target's automation, tied to the run's records: Task: 3",
    );
    const [entry] = trail().slice(before);
    expect(entry.orgReaction).toMatchObject({
      made: [{ objectApiName: 'Task', count: 3 }],
      jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
    });
    // The extension, which reads the note alone, is not told that it wrote accounts and nothing else.
    const noted = runsNotedIn('00D000000000002AAA').at(-1);
    expect(noted).toMatchObject({ action: 'seed_execute', ended: true });
    expect(noted).not.toHaveProperty('objects');
    // No value of the org, no record id, anywhere it says it.
    const said = [stdout.join(''), stderr.join(''), JSON.stringify(entry)].join('\n');
    expect(said).not.toContain(CANARY);
    expect(JSON.stringify(read)).not.toMatch(RECORD_ID);
    expect(stderr.join('').split('after the run')[1] ?? '').not.toMatch(RECORD_ID);
  });

  it('never says hand work of a record of its own that its file, cut short, does not hold', async () => {
    fakeOrg();
    // A disk that filled up before the answer of the last call: the run
    // created three accounts, and its file names two.
    const get = SyncRunCreations.prototype.get;
    vi.spyOn(SyncRunCreations.prototype, 'get').mockImplementation(async function (
      this: SyncRunCreations,
      runId: string,
    ) {
      const kept = await get.call(this, runId);
      return (
        kept && {
          ...kept,
          created: kept.created.map((object) => ({ ...object, ids: object.ids.slice(0, 2) })),
        }
      );
    });

    await main(argv('--json'));

    const read = summary()['orgReaction'] as Record<string, unknown>;
    expect(read).toMatchObject({
      made: [{ objectApiName: 'Task', count: 3 }],
      handWork: [],
    });
    expect(stderr.join('')).not.toContain('hand work in the window');
  });

  it('says a contact may be the run’s own when a call of contacts broke once it was out', async () => {
    const org = fakeOrg();
    org.shape('Contact', { references: { AccountId: ['Account'] } });
    const get = SyncRunCreations.prototype.get;
    vi.spyOn(SyncRunCreations.prototype, 'get').mockImplementation(async function (
      this: SyncRunCreations,
      runId: string,
    ) {
      const kept = await get.call(this, runId);
      const at = new Date().toISOString();
      if (org.rows.get('Contact')?.length === 0) {
        org.add('Contact', {
          Id: '003000000000001AAA',
          CreatedById: RUN_USER,
          CreatedDate: at,
          LastModifiedDate: at,
          LastModifiedById: RUN_USER,
          SystemModstamp: at,
        });
      }
      return kept && { ...kept, brokenCalls: [{ objectApiName: 'Contact', rows: 2, at }] };
    });

    await main(argv('--json'));

    expect(summary()['orgReaction']).toMatchObject({
      handWork: [{ objectApiName: 'Contact', count: 1, ofCalls: 1 }],
    });
    expect(stderr.join('')).toContain(
      'hand work in the window, or what the run wrote in a call no answer came for, counted ' +
        "apart: Contact: 1 (at most 1 of them the run's own)",
    );
  });

  it('never says its own tasks made by the automation when a call of tasks broke once it was out', async () => {
    fakeOrg();
    const get = SyncRunCreations.prototype.get;
    vi.spyOn(SyncRunCreations.prototype, 'get').mockImplementation(async function (
      this: SyncRunCreations,
      runId: string,
    ) {
      const kept = await get.call(this, runId);
      const at = new Date().toISOString();
      // Three tasks hang from the run's accounts: the call carried two.
      return kept && { ...kept, brokenCalls: [{ objectApiName: 'Task', rows: 2, at }] };
    });

    await main(argv('--json'));

    expect(summary()['orgReaction']).toMatchObject({
      made: [{ objectApiName: 'Task', count: 1 }],
      ofCalls: [{ objectApiName: 'Task', count: 2 }],
    });
    const said = stderr.join('');
    expect(said).toContain("made by the target's automation, tied to the run's records: Task: 1");
    expect(said).toContain(
      'what the run may have written itself, in a call no answer came for, counted apart: Task: 2',
    );
    expect(trail().at(-1)).toMatchObject({
      orgReaction: { ofCalls: [{ objectApiName: 'Task', count: 2 }] },
    });
  });

  it('reads nothing after a dry run, and prices the read as its observe part', async () => {
    const org = fakeOrg();

    await main(argv('--dry-run', '--json'));

    const said = summary();
    expect(said).not.toHaveProperty('orgReaction');
    expect(said['apiRequests']).toMatchObject({ parts: { observe: ORG_REACTION_MOST } });
    expect(org.queries.some((soql) => soql.includes('AsyncApexJob'))).toBe(false);
  });

  it('goes without the read when only the read takes the run past the requests the org has left', async () => {
    fakeOrg();
    await main(argv('--json'));
    // Priced beside an earlier run, whose records it reads the dates of, as the one below.
    stdout.length = 0;
    await main(argv('--json'));
    const priced = (summary()['apiRequests'] as { estimate: number }).estimate;
    stdout.length = 0;
    stderr.length = 0;
    // What the run alone takes fits; with the read, it does not.
    const org = fakeOrg(priced - ORG_REACTION_MOST + 1);

    await main(argv('--json'));

    const said = summary();
    expect(said['refused']).toBeUndefined();
    expect(said['orgReaction']).toMatchObject({ notObserved: 'apiBudget', requests: 0 });
    expect(said['apiRequests']).toMatchObject({ observeSkipped: true });
    expect(stderr.join('')).toContain(
      `after the run: not observed: its ${ORG_REACTION_MOST} requests would have taken the run ` +
        `past what the org has left today: the org has ${priced - ORG_REACTION_MOST + 1} requests left today`,
    );
    expect(org.queries.some((soql) => soql.includes('AsyncApexJob'))).toBe(false);
  });

  it.each([
    ['SIGINT', 'stopped by Ctrl-C'],
    ['SIGTERM', 'stopped by a SIGTERM'],
  ] as const)('stops the read on %s, says %s, and ends as the run did', async (signal, words) => {
    fakeOrg(15_000, () => {
      process.emit(signal, signal);
    });

    await main(argv('--json'));

    expect(summary()['orgReaction']).toMatchObject({ notObserved: 'stopped', made: [], jobs: [] });
    expect(stderr.join('')).toContain(`after the run: not observed: ${words}\n`);
    expect(process.exitCode ?? 0).toBe(0);
  });
});
