import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { partialSummaryOf } from './interruptedRun.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { shortWaits } from '../../test/droppingOrg.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { clockOf } from './journalClock.js';
import { JOURNAL_LAST_WRITE_SLACK_MS } from './journalDates.js';
import { lastModifiedOf } from './changedWhileWriting.js';
import { changedAsItWroteOf } from './journalChanges.js';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = id('001', 1);
const CONTACT = id('003', 1);

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [field('Id'), field('Name')],
  Contact: [
    field('Id'),
    field('LastName'),
    field('AccountId', { isReference: true, referenceTo: ['Account'] }),
  ],
};

function node(objectApiName: string): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 2,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 1,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account'), node('Contact')],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
  ],
  totalRecords: 2,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const SOURCE: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Root' }],
  Contact: [{ Id: CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
};

/** The audit dates a source record carries, from long before any run. */
const SOURCE_AUDIT_DATES = {
  CreatedDate: '2019-05-01T08:00:00.000+0000',
  LastModifiedDate: '2019-06-01T08:00:00.000+0000',
};

/**
 * A target that dates what it writes by its own clock, whatever this
 * machine's says: the account at 10:00:05, the contact at 10:00:06, and the
 * account touched again at 10:00:08 by what the run did after it.
 *
 * @param options.refuseDates - Every read of the target is refused.
 * @param options.refuseDatesOf - Only a read of this object's dates is refused.
 * @param options.auditDates - Both orgs let the run's user set a record's
 *   audit dates: the describes call them createable, and the target keeps the
 *   ones a record is written with, its system stamp still dating the write.
 * @param options.stampOnlyOf - This object keeps no `LastModifiedDate`, only
 *   a system stamp, which the platform set at 10:00:09.
 */
function fakeOrgs(
  options: {
    refuseDates?: boolean;
    refuseDatesOf?: string;
    auditDates?: boolean;
    stampOnlyOf?: string;
  } = {},
) {
  const target: Record<string, FakeRow[]> = { Account: [], Contact: [] };
  const dates: Record<string, { CreatedDate: string; LastModifiedDate: string }> = {
    Account: {
      CreatedDate: '2026-09-20T10:00:05.000+0000',
      LastModifiedDate: '2026-09-20T10:00:08.000+0000',
    },
    Contact: {
      CreatedDate: '2026-09-20T10:00:06.000+0000',
      LastModifiedDate: '2026-09-20T10:00:06.000+0000',
    },
  };
  const source: Record<string, FakeRow[]> = options.auditDates
    ? Object.fromEntries(
        Object.entries(SOURCE).map(([object, rows]) => [
          object,
          rows.map((row) => ({ ...row, ...SOURCE_AUDIT_DATES })),
        ]),
      )
    : SOURCE;
  const auditFields = options.auditDates
    ? [field('CreatedDate', { type: 'datetime' }), field('LastModifiedDate', { type: 'datetime' })]
    : [];
  let next = 0;
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => [
      ...(FIELDS[object] ?? [field('Id')]),
      ...auditFields,
    ]),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') return selectRows(source, soql);
      if (options.refuseDates) throw new Error('INSUFFICIENT_ACCESS: read refused');
      if (
        options.refuseDatesOf &&
        new RegExp(
          `^SELECT Id, .*\\b(CreatedDate|SystemModstamp)\\b.* FROM ${options.refuseDatesOf} `,
        ).test(soql)
      ) {
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      }
      if (
        options.stampOnlyOf &&
        new RegExp(`^SELECT .*\\bLastModifiedDate\\b.* FROM ${options.stampOnlyOf} `).test(soql)
      ) {
        throw new Error(
          `INVALID_FIELD: No such column 'LastModifiedDate' on entity '${options.stampOnlyOf}'`,
        );
      }
      return selectRows(target, soql);
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => {
        const created = id(object === 'Account' ? '001' : '003', 900 + ++next);
        const written = dates[object];
        target[object].push(
          object === options.stampOnlyOf
            ? {
                Id: created,
                CreatedDate: written.CreatedDate,
                SystemModstamp: '2026-09-20T10:00:09.000+0000',
              }
            : {
                Id: created,
                ...written,
                ...(options.auditDates
                  ? {
                      CreatedDate: String(row['CreatedDate']),
                      LastModifiedDate: String(row['LastModifiedDate']),
                      SystemModstamp: written.CreatedDate,
                    }
                  : {}),
              },
        );
        return { id: created, success: true, errors: [] };
      }),
    ),
  } satisfies ForgeExecutorDeps;
  return { deps, target, dates };
}

const SCOPED: ExecuteOptions = { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' };

describe('ForgeExecutor, the dates the target gave the run', () => {
  it('reads them back from the records it created: the first creation and the last stamp it left', async () => {
    const { deps } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      SCOPED,
    );

    expect(summary.writtenBetween).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:08.000Z',
    });
  });

  it('reads them for a run stopped part way, which is removed by them too', async () => {
    const { deps, target, dates } = fakeOrgs();
    const executor = new ForgeExecutor(deps);
    // Stopped once the account is written, before the contact.
    deps.insertRecords.mockImplementationOnce(async (_org, _object, rows) => {
      executor.abort();
      target.Account.push({ Id: id('001', 950), ...dates.Account });
      return rows.map(() => ({ id: id('001', 950), success: true, errors: [] }));
    });
    let stopped: unknown;

    await executor
      .execute(GRAPH, 'src', 'tgt', () => undefined, SCOPED)
      .catch((err: unknown) => {
        stopped = err;
      });

    expect(partialSummaryOf(stopped)?.createdByObject).toEqual([
      { objectApiName: 'Account', sourceIds: [ACCOUNT] },
    ]);
    expect(partialSummaryOf(stopped)?.writtenBetween).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:08.000Z',
    });
  });

  it('leaves a dry run undated: it wrote nothing', async () => {
    const { deps } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      dryRun: true,
    });

    expect(summary.writtenBetween).toBeUndefined();
    expect(deps.queryRecords.mock.calls.some(([org]) => org === 'tgt')).toBe(false);
  });

  it('leaves the run undated, and written all the same, when the target will not say', async () => {
    const { deps } = fakeOrgs({ refuseDates: true });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      SCOPED,
    );

    expect(summary.successCount).toBe(2);
    expect(summary.writtenBetween).toBeUndefined();
  });

  it('leaves the run undated when the dates of one object it wrote could not be read', async () => {
    // Dated by the contact alone, the run ended at 10:00:06, before the stamp
    // it left on the account at 10:00:08: a removal would read the account as
    // changed since the run, and keep it.
    const { deps } = fakeOrgs({ refuseDatesOf: 'Account' });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      SCOPED,
    );

    expect(summary.successCount).toBe(2);
    expect(summary.writtenBetween).toBeUndefined();
  });

  it('dates the records of an object that keeps no modified date by their system stamp', async () => {
    // An email message's relations keep a creation date and a system stamp,
    // and no LastModifiedDate: read by it, the run went undated.
    const { deps } = fakeOrgs({ stampOnlyOf: 'Contact' });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      SCOPED,
    );

    expect(summary.writtenBetween).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:09.000Z',
    });
  });

  it('dates the run by the target, not by the audit dates it copied from the source', async () => {
    // Both orgs let the run's user set audit fields: the clone writes the
    // source's creation date, years before the run, and only the system stamp
    // says when the target took the record.
    const { deps, target } = fakeOrgs({ auditDates: true });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      SCOPED,
    );

    expect(target.Account[0]).toMatchObject({ CreatedDate: SOURCE_AUDIT_DATES.CreatedDate });
    expect(summary.writtenBetween).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:06.000Z',
    });
  });
});

describe('ForgeExecutor, the dates the target gave a clone of the whole org', () => {
  const PARENT_FIELDS: FieldInfo[] = [
    field('Id'),
    field('Name'),
    field('ParentId', { isReference: true, referenceTo: ['Account'], nillable: true }),
  ];
  /** Three accounts, the first naming the last: its parent is filled in by the second pass. */
  const ACCOUNTS = [1, 2, 3].map((n) => ({
    Id: id('001', n),
    Name: `Account ${n}`,
    ParentId: n === 1 ? id('001', 3) : null,
  }));

  /**
   * A source read page by page, and a target that dates what it writes by a
   * clock of its own — the accounts created five seconds after it starts, the
   * parent of the first filled in at thirty — and sums those dates as the org
   * does, `MIN(…) f, MAX(…) l … WHERE <date> >= <since>`.
   *
   * @param refuseSums - The target refuses to sum the dates of any object.
   */
  function datedOrgs(refuseSums = false) {
    const clock = Date.now();
    const at = (seconds: number): string => new Date(clock + seconds * 1_000).toISOString();
    const target = new Map<string, Record<string, unknown>>();
    const sums: string[] = [];
    let next = 0;
    const deps = {
      describeFields: vi.fn(async () => PARENT_FIELDS),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        if (org === 'src') {
          const statement = parseSoql(soql);
          return selectFrom(ACCOUNTS, statement);
        }
        const sum =
          /^SELECT MIN\((\w+)\) f, MAX\((\w+)\) l FROM Account WHERE (\w+) >= (\S+)$/.exec(soql);
        if (!sum) return [];
        sums.push(soql);
        if (refuseSums) throw new Error('INVALID_FIELD: aggregate not supported');
        const [, min, max, by, since] = sum;
        const rows = [...target.values()].filter(
          (row) => Date.parse(String(row[by])) >= Date.parse(since),
        );
        const dates = (column: string): number[] =>
          rows.map((row) => Date.parse(String(row[column])));
        return rows.length === 0
          ? [{ f: null, l: null }]
          : [
              {
                f: new Date(Math.min(...dates(min))).toISOString(),
                l: new Date(Math.max(...dates(max))).toISOString(),
              },
            ];
      }),
      queryPages: (org: string, soql: string) =>
        (async function* pages(): AsyncGenerator<Record<string, unknown>[]> {
          if (org === 'src') yield selectFrom(ACCOUNTS, parseSoql(soql));
        })(),
      insertRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
        rows.map(() => {
          const created = id('001', 900 + ++next);
          target.set(created, { CreatedDate: at(5), SystemModstamp: at(5) });
          return { id: created, success: true, errors: [] };
        }),
      ),
      updateRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
        rows.map((row) => {
          const record = target.get(String(row['Id']));
          if (record) record['SystemModstamp'] = at(30);
          return { id: String(row['Id']), success: true, errors: [] };
        }),
      ),
    } satisfies ForgeExecutorDeps;
    return { deps, sums, at };
  }

  const graph: ForgeGraph = {
    nodes: [node('Account')],
    edges: [
      {
        sourceObject: 'Account',
        targetObject: 'Account',
        relationshipName: 'ChildAccounts',
        type: 'lookup',
      },
    ],
    totalRecords: 3,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  it('sums them by object, through the latest stamp: a record the second pass wrote to after its object stays within the run', async () => {
    const { deps, sums, at } = datedOrgs();
    const store = ForgeRunStore.open(memoryRunFile());

    const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
      stream: { everything: true, store },
    });

    // The first account's parent filled in at 30 s, after every insert.
    expect(deps.updateRecords).toHaveBeenCalledTimes(1);
    expect(summary.writtenBetween).toEqual({ first: at(5), last: at(30) });
    // One sum for the object, never a read of each record's dates.
    expect(sums).toEqual([
      expect.stringMatching(
        /^SELECT MIN\(CreatedDate\) f, MAX\(SystemModstamp\) l FROM Account WHERE CreatedDate >= \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/,
      ),
    ]);
    // But of the one whose parent is filled in, looked at first.
    expect(
      deps.queryRecords.mock.calls.filter(
        ([org, soql]) => org === 'tgt' && / WHERE Id IN /.test(soql),
      ),
    ).toEqual([['tgt', expect.stringMatching(/^SELECT Id, ParentId, .+ IN \('\w+'\)$/)]]);
  });

  it('names, with its dates, the update whose answer it never had: the org may end it after', async () => {
    vi.stubGlobal('setTimeout', shortWaits());
    const { deps, at } = datedOrgs();
    deps.updateRecords.mockRejectedValue(
      Object.assign(new Error('The answer is unknown'), { code: 'ETIMEDOUT' }),
    );

    const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
      stream: { everything: true, store: ForgeRunStore.open(memoryRunFile()) },
    });
    vi.unstubAllGlobals();

    expect(summary.writtenBetween).toEqual({
      first: at(5),
      last: at(5),
      updatesSent: [
        {
          objectApiName: 'Account',
          rows: [{ fields: ['ParentId'], records: [[id('001', 901), expect.any(String)]] }],
          at: expect.any(String),
          lastAt: expect.any(String),
        },
      ],
    });
  });

  it('dates a part that takes a run up from its own first write, by the org’s clock, and not from what the part before it wrote minutes earlier', async () => {
    // Live, a clone of the whole org killed then resumed within ten minutes:
    // its window began with the killed part, whose 270 contacts its
    // verification then counted as written twice.
    const { deps, sums, at } = datedOrgs();
    const answered = deps.queryRecords.getMockImplementation()!;
    /** An account the killed part wrote two minutes before, in what the target sums. */
    const before = at(-120);
    deps.queryRecords.mockImplementation(async (org: string, soql: string) => {
      const rows = await answered(org, soql);
      const since = / f, MAX.* >= (\S+)$/.exec(soql)?.[1];
      if (!since || Date.parse(since) > Date.parse(before)) return rows;
      return [{ f: before, l: at(30) }];
    });
    const written = async (orgTime?: () => Promise<string>) => {
      const store = ForgeRunStore.open(memoryRunFile());
      const summary = await new ForgeExecutor({
        ...deps,
        ...(orgTime ? { orgTime } : {}),
      }).execute(graph, 'src', 'tgt', () => undefined, { stream: { everything: true, store } });
      return summary.writtenBetween?.first;
    };

    expect(await written(async () => new Date().toISOString())).toBe(at(5));
    expect(Date.parse(/>= (\S+)$/.exec(sums[0])?.[1] ?? '')).toBeGreaterThan(Date.parse(before));
    // Its clock unread, the org's may be behind this machine's: from a while before.
    expect(await written()).toBe(before);
  });

  it('dates the run to the slack past now when the target will not sum the dates of an object it wrote', async () => {
    const { deps, sums } = datedOrgs(true);
    const store = ForgeRunStore.open(memoryRunFile());
    const before = Date.now();

    const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
      stream: { everything: true, store },
    });

    // By the creation date, then by the stamp alone: both refused.
    expect(sums).toHaveLength(2);
    expect(sums[1]).toMatch(
      /^SELECT MIN\(SystemModstamp\) f, MAX\(SystemModstamp\) l FROM Account /,
    );
    const last = Date.parse(summary.writtenBetween?.last ?? '');
    expect(last).toBeGreaterThanOrEqual(before + JOURNAL_LAST_WRITE_SLACK_MS);
    expect(Date.parse(summary.writtenBetween?.first ?? '')).toBeLessThanOrEqual(Date.now());
  });
});

describe('ForgeExecutor, the target’s clock kept in the journal', () => {
  /** The readings a run of the graph kept, and how often the target was asked its time. */
  async function clockedBy(options: Partial<ExecuteOptions> = {}) {
    const { deps } = fakeOrgs();
    const orgTime = vi.fn(async () => new Date(Date.now() - 3_600_000).toISOString());
    const file = memoryRunFile();
    await new ForgeExecutor({ ...deps, orgTime }).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      ...options,
      stream: { store: ForgeRunStore.open(file) },
    });
    return {
      orgTime,
      kept: file
        .text()
        .split('\n')
        .flatMap((line) => clockOf(line) ?? []),
    };
  }

  it('reads it as the run first writes, and as it ends', async () => {
    // The clock stands still, or the time the machine takes would count as the target's.
    vi.setSystemTime(Date.now());
    const { orgTime, kept } = await clockedBy();

    expect(orgTime.mock.calls).toEqual([['tgt'], ['tgt']]);
    expect(kept).toHaveLength(2);
    for (const { ahead } of kept) expect(ahead).toBe(-3_600_000);
  });

  it('asks nothing for a dry run, which keeps no journal of writes', async () => {
    const { orgTime, kept } = await clockedBy({ dryRun: true });

    expect(orgTime).not.toHaveBeenCalled();
    expect(kept).toEqual([]);
  });
});

describe('ForgeExecutor, what the run under way has done so far', () => {
  it('names the records created by the end of each object, and nothing between runs', async () => {
    const { deps } = fakeOrgs();
    const executor = new ForgeExecutor(deps);
    const soFar: string[][] = [];
    expect(executor.summarySoFar()).toBeUndefined();

    await executor.execute(
      GRAPH,
      'src',
      'tgt',
      (event) => {
        if (event.status !== 'done') return;
        const summary = executor.summarySoFar();
        soFar.push((summary?.createdByObject ?? []).map((o) => o.objectApiName));
      },
      SCOPED,
    );

    expect(soFar[0]).toEqual(['Account']);
    expect(soFar.at(-1)).toEqual(['Account', 'Contact']);
    expect(executor.summarySoFar()).toBeUndefined();
  });
});

describe('ForgeExecutor, who last modified the records of the run as it ended', () => {
  const RUNNER = '005000000000001AAA';
  const INTEGRATION = '005000000000002AAA';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-09-20T10:00:04.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A run whose account `accountBy` was the last to modify, its contact left as its user wrote it. */
  async function ran(accountBy: string, unreadable = false) {
    const { deps, dates } = fakeOrgs();
    if (!unreadable) {
      Object.assign(dates.Account, { CreatedById: RUNNER, LastModifiedById: accountBy });
      Object.assign(dates.Contact, { CreatedById: RUNNER, LastModifiedById: RUNNER });
    }
    const read = deps.queryRecords.getMockImplementation();
    const asked: string[] = [];
    deps.queryRecords.mockImplementation(async (org, soql) => {
      if (org === 'tgt' && / LastModifiedDate, /.test(soql)) asked.push(soql);
      if (unreadable && /LastModifiedById/.test(soql)) {
        throw new Error("INVALID_FIELD: No such column 'LastModifiedById'");
      }
      return read?.(org, soql) ?? [];
    });
    const file = memoryRunFile();
    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...SCOPED,
      stream: { store: ForgeRunStore.open(file) },
    });
    const journaled = file
      .text()
      .split('\n')
      .flatMap((line) => lastModifiedOf(line) ?? []);
    return { span: summary.writtenBetween, journaled, asked };
  }

  it('keeps with its dates and in its journal, per object, how many someone else was, in the reads its dates take', async () => {
    const { span, journaled, asked } = await ran(INTEGRATION);

    // The account three seconds after it was created.
    const kept = [
      {
        objectApiName: 'Account',
        records: 1,
        by: [{ userId: INTEGRATION, records: 1, soon: 1 }],
      },
      { objectApiName: 'Contact', records: 1, by: [{ userId: RUNNER, records: 1, soon: 1 }] },
    ];
    expect(span).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:08.000Z',
      lastModified: kept,
    });
    expect(journaled).toEqual(kept);
    // One read an object, as the dates alone took.
    expect(asked).toHaveLength(2);
  });

  it('keeps nothing of a run nobody else wrote to', async () => {
    const { span, journaled } = await ran(RUNNER);

    expect(span).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:08.000Z',
    });
    expect(journaled).toEqual([]);
  });

  it('still dates the run where the org does not say who modified a record', async () => {
    const { span, journaled } = await ran(INTEGRATION, true);

    expect(span).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:08.000Z',
    });
    expect(journaled).toEqual([]);
  });
});

describe('ForgeExecutor, the records someone changed while a call of it waited to go again', () => {
  /** A run whose connection tells, as its contact goes, that someone changed its account. */
  async function ran(options: Parameters<typeof fakeOrgs>[0] = {}) {
    const { deps, target } = fakeOrgs(options);
    const insert = deps.insertRecords.getMockImplementation();
    deps.insertRecords.mockImplementation(async (org, object, rows) => {
      if (object === 'Contact') {
        const [account] = target.Account.map(({ Id }) => String(Id));
        changedAsItWrote('Account', [account]);
        changedAsItWrote('Account', [account]);
      }
      return insert?.(org, object, rows) ?? [];
    });
    const file = memoryRunFile();
    const summary = await inItsOwnRun(() =>
      new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
        ...SCOPED,
        stream: { store: ForgeRunStore.open(file) },
      }),
    );
    const journaled = file
      .text()
      .split('\n')
      .flatMap((line) => changedAsItWroteOf(line) ?? []);
    return { summary, journaled, account: String(target.Account[0]['Id']) };
  }

  it('go with its dates and in its journal, once each', async () => {
    const { summary, journaled, account } = await ran();
    expect(summary.writtenBetween).toEqual({
      first: '2026-09-20T10:00:05.000Z',
      last: '2026-09-20T10:00:08.000Z',
      changedAsItWrote: [account],
    });
    expect(summary.changedAsItWrote).toBeUndefined();
    expect(journaled).toEqual([account]);
  });

  it('go on their own in what a run the target did not date says', async () => {
    const { summary, account } = await ran({ refuseDatesOf: 'Contact' });
    expect(summary.writtenBetween).toBeUndefined();
    expect(summary.changedAsItWrote).toEqual([account]);
  });
});
