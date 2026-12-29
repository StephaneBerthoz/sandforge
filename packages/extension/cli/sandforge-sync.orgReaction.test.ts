/**
 * The read a real `sandforge sync` makes as it ends of what the target's
 * automation did (`orgReactionCli.ts`), through the real orchestrator over a
 * source of three accounts and a target whose flow opens a task on each
 * account the run creates and whose trigger queues a job that fails: its
 * lines on stderr with --json, `orgReaction` in the summary and in the entry
 * of this machine's audit trail; none on a dry run; skipped when only it
 * would take the run past the requests left; stopped by Ctrl-C, the run's
 * exit code kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  })),
  makeConn: vi.fn(),
}));
const QUIET: ForgeTargetAutomation = {
  objectsRead: ['Account'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 0,
};
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: async () => QUIET }),
}));

import { makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { ORG_REACTION_MOST, orgReactionHelp } from '../src/modules/audit/orgReaction.js';
import { tiedTargetOrg } from '../src/test/tiedTargetOrg.js';

const RUN_USER = '005000000000007AAA';
const CANARY = 'W67 leak canary';

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

/** The account as both orgs describe it: its name to copy, its system dates read only. */
const DESCRIBED = {
  name: 'Account',
  createable: true,
  updateable: true,
  queryable: true,
  deletable: true,
  recordTypeInfos: [],
  fields: [
    field('Id', 'id', { createable: false, updateable: false }),
    field('Name', 'string'),
    ...['CreatedById', 'LastModifiedById'].map((name) =>
      field(name, 'reference', { createable: false, updateable: false, referenceTo: ['User'] }),
    ),
    ...['CreatedDate', 'LastModifiedDate', 'SystemModstamp'].map((name) =>
      field(name, 'datetime', { createable: false, updateable: false }),
    ),
  ],
  childRelationships: [{ childSObject: 'Task', field: 'WhatId', cascadeDelete: true }],
};

const ACCOUNTS = Array.from({ length: 3 }, (_, i) => ({
  Id: `001${String(i + 1).padStart(12, '0')}AAA`,
  Name: `Account ${i + 1}`,
}));

/**
 * A source of three accounts, and a sandbox target with `remaining` daily
 * requests left whose flow opens a task on each account it creates and whose
 * trigger queues a job per call, which fails. `onJobsRead` is told when the
 * read of the jobs comes.
 */
function orgs(remaining = 14_000, onJobsRead: () => void = () => {}) {
  const tied = tiedTargetOrg(RUN_USER);
  tied.shape('Account', {});
  tied.shape('Task', {
    fields: ['Id', 'Subject', 'CreatedById', 'CreatedDate', 'LastModifiedDate', 'LastModifiedById'],
    references: { WhatId: ['Account'] },
  });
  tied.shape('AsyncApexJob', {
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
  tied.shape('User', { fields: ['Id', 'UserType', 'CreatedById', 'CreatedDate'] });
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  let made = 0;
  const limits = {
    DataStorageMB: { Max: 200, Remaining: 150 },
    DailyApiRequests: { Max: 15_000, Remaining: remaining },
    SingleEmail: { Max: 5_000, Remaining: 5_000 },
  };
  const source = {
    version: '66.0',
    request: async () => limits,
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000001AAA', IsSandbox: true }]);
      }
      if (/COUNT\(\)/.test(soql)) return { records: [], totalSize: ACCOUNTS.length, done: true };
      return soql.includes('FROM Account') ? page(ACCOUNTS) : page([]);
    },
    queryMore: async () => page([]),
    describe: async () => DESCRIBED,
    sobject: () => ({ describe: async () => DESCRIBED }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
  };
  const target = {
    ...tied.conn,
    request: async (request: string | { method?: string; url: string; body?: string }) => {
      const asked = typeof request === 'string' ? { url: request } : request;
      return asked.url.includes('/composite') ? tied.conn.request(asked) : limits;
    },
    queryMore: async () => page([]),
    describe: async (name: string) => (name === 'Account' ? DESCRIBED : tied.conn.describe(name)),
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (soql.includes('FROM AsyncApexJob')) onJobsRead();
      try {
        return await tied.conn.query(soql, options);
      } catch {
        return page([]);
      }
    },
    sobject: (name: string) => ({
      describe: async () => DESCRIBED,
      create: async (records: unknown[]) => {
        const at = new Date().toISOString();
        const answers = records.map(() => {
          made++;
          const id = `001${String(900 + made).padStart(12, '0')}AAA`;
          tied.add('Account', {
            Id: id,
            Name: id,
            CreatedById: RUN_USER,
            CreatedDate: at,
            LastModifiedDate: at,
            LastModifiedById: RUN_USER,
            SystemModstamp: at,
          });
          tied.add('Task', {
            Id: `00T${String(made).padStart(12, '0')}AAA`,
            Subject: `${CANARY} ${name}`,
            WhatId: id,
            CreatedById: RUN_USER,
            CreatedDate: at,
            LastModifiedDate: at,
            LastModifiedById: RUN_USER,
          });
          return { id, success: true, errors: [] };
        });
        tied.add('AsyncApexJob', {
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
      update: async (records: Array<{ Id: string }>) =>
        records.map((record) => ({ id: record.Id, success: true, errors: [] })),
    }),
    identity: async () => ({ user_id: RUN_USER, organization_id: '00D000000000002AAA' }),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
  };
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
  return tied;
}

const argv = (...rest: string[]): string[] => [
  'node',
  'sandforge-sync.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Account',
  ...rest,
];

/** Thrown where the command would exit: a test reads the code. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

describe('sandforge sync, what the target did after the run', () => {
  let out: string[];
  let err: string[];

  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Exited(code);
    }) as never);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  const summary = (): Record<string, unknown> =>
    JSON.parse(out.join('')) as Record<string, unknown>;
  const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();

  it('says the read in its --help', async () => {
    await expect(main(['node', 'sandforge-sync.ts', '--help'])).rejects.toThrow(Exited);

    expect(out.join('')).toContain(`\n\n${orgReactionHelp()}\n\n`);
  });

  it('gives orgReaction in --json, its lines on stderr, and keeps its counts in the audit trail', async () => {
    orgs();
    const before = trail().length;

    await main(argv('--json'));

    const read = summary()['orgReaction'] as Record<string, unknown>;
    expect(read).toMatchObject({
      made: [{ objectApiName: 'Task', count: 3 }],
      jobs: [{ jobType: 'Queueable', status: 'Failed', count: 1, errors: 1 }],
    });
    expect(read['requests']).toBeLessThanOrEqual(ORG_REACTION_MOST);
    expect(err.join('')).toContain(
      "made by the target's automation, tied to the run's records: Task: 3",
    );
    const [entry] = trail().slice(before);
    expect(entry).toMatchObject({
      action: 'sync_execute',
      orgReaction: { made: [{ objectApiName: 'Task', count: 3 }] },
    });
    expect([out.join(''), err.join(''), JSON.stringify(entry)].join('\n')).not.toContain(CANARY);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('reads nothing after a dry run', async () => {
    const tied = orgs();

    await main(argv('--dry-run', '--json'));

    expect(summary()).not.toHaveProperty('orgReaction');
    expect(tied.queries.some((soql) => soql.includes('AsyncApexJob'))).toBe(false);
  });

  it('gives the parts of its price in --json as seed and clone do, the read after the run among them', async () => {
    orgs();

    await main(argv('--dry-run', '--json'));

    const priced = summary()['apiRequests'] as {
      estimate: number;
      parts?: Record<string, number>;
    };
    expect(priced.parts).toMatchObject({ observe: ORG_REACTION_MOST });
    // Every part together is the price.
    expect(Object.values(priced.parts ?? {}).reduce((sum, part) => sum + part, 0)).toBe(
      priced.estimate,
    );
  });

  it('goes without the read when only the read takes the run past the requests the org has left', async () => {
    orgs();
    await main(argv('--json'));
    // Priced beside an earlier run, whose records it reads the dates of, as the one below.
    out.length = 0;
    await main(argv('--json'));
    const priced = (summary()['apiRequests'] as { estimate: number }).estimate;
    out.length = 0;
    err.length = 0;
    const tied = orgs(priced - ORG_REACTION_MOST + 1);

    await main(argv('--json'));

    const said = summary();
    expect(said['refused']).toBeUndefined();
    expect(said['orgReaction']).toMatchObject({ notObserved: 'apiBudget', requests: 0 });
    expect(err.join('')).toContain(
      `the org has ${priced - ORG_REACTION_MOST + 1} requests left today`,
    );
    expect(tied.queries.some((soql) => soql.includes('AsyncApexJob'))).toBe(false);
  });

  it.each([
    ['SIGINT', 'stopped by Ctrl-C'],
    ['SIGTERM', 'stopped by a SIGTERM'],
  ] as const)('stops the read on %s, says %s, and ends as the run did', async (signal, words) => {
    orgs(14_000, () => {
      process.emit(signal, signal);
    });

    await main(argv('--json'));

    expect(summary()['orgReaction']).toMatchObject({ notObserved: 'stopped', made: [] });
    expect(err.join('')).toContain(`after the run: not observed: ${words}\n`);
    expect(process.exitCode ?? 0).toBe(0);
  });
});
