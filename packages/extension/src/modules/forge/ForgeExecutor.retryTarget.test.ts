import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';

import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { WroteToRead } from './changedAtResume.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, ExecutionSummary, ForgeProgressEvent } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile, type RunFile } from './ForgeRunStore.js';
import { partialSummaryOf } from './interruptedRun.js';
import { finishedRunStatus } from './runResult.js';
import { whatTheLineLeft } from './runRetried.js';
import { ForgeTargetLostError } from './targetWatch.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A retry, against the target as the run it retries left it: what it fills
 * in, what it gives back, and what it leaves as it found it.
 */

// An update the network breaks is waited for: no test waits with it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  vi.setTimerTickMode('nextTimerAsync');
});
afterEach(() => void vi.useRealTimers());

const ACCOUNT = '001000000000001AAA';
const REPORT = '003000000000001AAA';
const BOSS = '003000000000002AAA';

type Org = ReturnType<typeof keptTargetOrg>;

const ROOT: ExecuteOptions = { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' };

/**
 * What the handler hands a retry of `last`, built on the runs `before` it, the
 * latest first: its ids, and what the line left beside them.
 */
function retryOf(last: ExecutionSummary, ...before: ExecutionSummary[]): ExecuteOptions {
  return {
    ...ROOT,
    writtenBefore: last.remapTable,
    retried: whatTheLineLeft([last, ...before].map(lineRunOf)),
  };
}

/** A run, as the history keeps it for the line of a retry to be read from. */
function lineRunOf(run: ExecutionSummary) {
  return {
    status: finishedRunStatus(run),
    idRemapTable: run.remapTable,
    idRemapExisting: run.existingSourceIds,
    errors: run.errors,
    lookupsLeftEmptyByFilter: run.lookupsLeftEmptyByFilter,
  };
}

/** Runs of one clone against `org`, one after the other. */
function clones(org: Org, graph: () => ForgeGraph) {
  const said: string[] = [];
  return {
    said,
    run: (options: ExecuteOptions = ROOT): Promise<ExecutionSummary> =>
      new ForgeExecutor(org.deps).execute(
        graph(),
        'src',
        'tgt',
        ({ objectName, message }: ForgeProgressEvent) =>
          said.push(`${objectName}: ${message ?? ''}`),
        options,
      ),
  };
}

/** Stop a run as soon as the target took the rows of `object`, created or updated. */
async function stoppedAfter(
  org: Org,
  object: string,
  graph: () => ForgeGraph,
  options: ExecuteOptions = ROOT,
  op: 'insert' | 'update' = 'insert',
): Promise<ExecutionSummary> {
  const { insertRecords, updateRecords } = org.deps;
  const executor = new ForgeExecutor(org.deps);
  org.deps.insertRecords = async (at, name, rows) => {
    const results = await insertRecords(at, name, rows);
    if (op === 'insert' && name === object) executor.abort();
    return results;
  };
  org.deps.updateRecords = async (at, name, rows) => {
    const results = await updateRecords(at, name, rows);
    if (op === 'update' && name === object) executor.abort();
    return results;
  };
  const stopped = await executor
    .execute(graph(), 'src', 'tgt', () => undefined, options)
    .catch((err: unknown) => partialSummaryOf(err));
  Object.assign(org.deps, { insertRecords, updateRecords });
  org.sent.length = 0;
  if (!stopped) throw new Error('The run held nothing when it stopped.');
  return stopped;
}

const contactGraph = () =>
  graphOf([graphNode('Account', 0), graphNode('Contact', 1)], [graphEdge('Account', 'Contact')]);

/** An account and two contacts, one reporting to the other. */
function reportAndBoss(): Org {
  return keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      Contact: [
        idField,
        textField('LastName'),
        lookupField('AccountId', 'Account'),
        lookupField('ReportsToId', 'Contact'),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Contact: [
        { Id: REPORT, LastName: 'Report', AccountId: ACCOUNT, ReportsToId: BOSS },
        { Id: BOSS, LastName: 'Boss', AccountId: ACCOUNT, ReportsToId: null },
      ],
    },
  );
}

describe('ForgeExecutor, a record the run retried only linked to', () => {
  /** The target's own Boss, under an account of its own, and the clone's account refused at first. */
  function bossHeldAlready() {
    const org = reportAndBoss();
    const held = { Id: '003T99999999999IAA', LastName: 'Boss', AccountId: '001T00000000REAAAA' };
    org.rowsOf('Contact').push(held);
    org.rules.insert = (object, row) => {
      if (object === 'Account') return 'FIELD_CUSTOM_VALIDATION_EXCEPTION: no';
      return row['LastName'] === 'Boss'
        ? `DUPLICATE_VALUE: duplicate value found: Ext__c duplicates value on record with id: ${held.Id}`
        : undefined;
    };
    return { org, held, before: { ...held } };
  }

  it('keeps the lookups it had, those of the records the run wrote filled in', async () => {
    const { org, held, before } = bossHeldAlready();
    const { run } = clones(org, contactGraph);

    const first = await run();
    expect(first.existingSourceIds).toEqual([BOSS]);
    org.rules.insert = undefined;
    const second = await run(retryOf(first));

    expect(finishedRunStatus(second)).toBe('success');
    expect(held).toEqual(before);
    const [account] = org.rowsOf('Account');
    expect(org.rowsOf('Contact')[1]).toMatchObject({
      LastName: 'Report',
      AccountId: account?.['Id'],
    });
  });

  it('keeps them too when the run is taken up from its journal instead', async () => {
    const { org, held, before } = bossHeldAlready();
    const file: RunFile = memoryRunFile();
    const { run } = clones(org, contactGraph);

    await run({ ...ROOT, stream: { store: ForgeRunStore.open(file) } });
    org.rules.insert = undefined;
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    await run({ ...ROOT, stream: { store } });

    expect(held).toEqual(before);
  });
});

describe('ForgeExecutor, a lookup between two records the run retried wrote', () => {
  /** The first run writes both contacts, and its second pass is lost, refused or never reached. */
  async function secondPassCut(how: 'lost' | 'refused') {
    const org = reportAndBoss();
    const { run, said } = clones(org, contactGraph);
    const update = org.deps.updateRecords;
    if (how === 'lost') {
      org.deps.updateRecords = async () => {
        throw new Error('ECONNRESET');
      };
    } else {
      org.rules.update = () => 'FIELD_FILTER_VALIDATION_EXCEPTION: the boss must be a manager';
    }
    const first = await run();
    org.deps.updateRecords = update;
    org.rules.update = undefined;
    org.sent.length = 0;
    org.asked.length = 0;
    return { org, run, said, first };
  }
  const bossOf = (org: Org) => org.rowsOf('Contact').find((row) => row['LastName'] === 'Boss');
  const reportOf = (org: Org) => org.rowsOf('Contact').find((row) => row['LastName'] === 'Report');

  it.each(['lost', 'refused'] as const)(
    'is filled in by the retry when the second pass was %s, and nothing else is written',
    async (how) => {
      const { org, run, first } = await secondPassCut(how);
      expect(finishedRunStatus(first)).toBe('partial');
      expect(reportOf(org)?.['ReportsToId']).toBeUndefined();

      const second = await run(retryOf(first));

      expect(org.sent).toEqual([
        {
          op: 'update',
          objectApiName: 'Contact',
          rows: [{ Id: reportOf(org)?.['Id'], ReportsToId: bossOf(org)?.['Id'] }],
        },
      ]);
      expect(finishedRunStatus(second)).toBe('success');
    },
  );

  it('is filled in with a journal too, read a page at a time', async () => {
    const { org, run, first } = await secondPassCut('lost');

    const { writtenBefore, retried } = retryOf(first);
    const second = await run({
      writtenBefore,
      retried,
      stream: { store: ForgeRunStore.open(memoryRunFile()) },
    });

    expect(reportOf(org)?.['ReportsToId']).toBe(bossOf(org)?.['Id']);
    expect(finishedRunStatus(second)).toBe('success');
  });

  it('is said, and left empty, when the run that wrote the records is gone from the history', async () => {
    const { org, run, first } = await secondPassCut('lost');
    // A retry that lost its own second pass, then twenty runs that took the first's place.
    const { updateRecords } = org.deps;
    org.deps.updateRecords = async () => {
      throw new Error('ECONNRESET');
    };
    const second = await run(retryOf(first));
    org.deps.updateRecords = updateRecords;
    org.sent.length = 0;

    const { retried, ...options } = retryOf(second);
    const third = await run({
      ...options,
      retried: { ...retried, ...whatTheLineLeft([lineRunOf(second), undefined]) },
    });

    expect(org.sent).toEqual([]);
    expect(reportOf(org)?.['ReportsToId']).toBeUndefined();
    expect(third.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        stage: 'scope',
        failedCount: 0,
        samples: [
          expect.objectContaining({
            recordSummary: expect.stringMatching(
              /^Contact \(\d lookups? left as (it is|they are)\)$/,
            ),
          }),
        ],
      }),
    ]);
  });

  it('is left as it is when someone filled it in since', async () => {
    const { org, run, first } = await secondPassCut('refused');
    const report = reportOf(org);
    if (report) report['ReportsToId'] = '003T00000000HANAAA';

    const second = await run(retryOf(first));

    expect(org.sent).toEqual([]);
    expect(report?.['ReportsToId']).toBe('003T00000000HANAAA');
    expect(finishedRunStatus(second)).toBe('success');
  });

  it.each([
    ['from memory', () => ({})],
    ['from its journal', () => ({ stream: { store: ForgeRunStore.open(memoryRunFile()) } })],
  ])(
    'is left as it is when someone fills it in between the reading and the pass, %s',
    async (_, more) => {
      const { org, run, first } = await secondPassCut('refused');
      const report = reportOf(org);
      const query = org.deps.queryRecords;
      org.deps.queryRecords = async (at, soql) => {
        const rows = (await query(at, soql)).map((row) => ({ ...row }));
        if (at === 'tgt' && report && soql.includes('ReportsToId')) {
          report['ReportsToId'] ??= '003T00000000HANAAA';
        }
        return rows;
      };

      const second = await run({ ...retryOf(first), ...more() });

      expect(org.sent).toEqual([]);
      expect(report?.['ReportsToId']).toBe('003T00000000HANAAA');
      expect(finishedRunStatus(second)).toBe('success');
    },
  );

  it('is not asked for of a run whose second pass filled in every one', async () => {
    const org = reportAndBoss();
    const { run } = clones(org, contactGraph);
    const first = await run();
    org.asked.length = 0;

    await run(retryOf(first));

    expect(org.asked).toEqual([]);
  });

  it('is said when the target would not tell whether it is empty, and the run ends partial', async () => {
    const { org, run, first } = await secondPassCut('lost');
    const query = org.deps.queryRecords;
    org.deps.queryRecords = async (at, soql) => {
      if (at === 'tgt' && soql.includes('FROM Contact')) throw new Error('SERVER_UNAVAILABLE: no');
      return query(at, soql);
    };

    const second = await run(retryOf(first));

    expect(org.sent).toEqual([]);
    // The account of each contact, and the boss of one.
    expect(second.errors).toEqual([
      expect.objectContaining({ objectApiName: '__pass2__', stage: 'query', failedCount: 3 }),
    ]);
    expect(finishedRunStatus(second)).toBe('partial');
    // The next retry finds it empty, and fills it in.
    org.deps.queryRecords = query;
    await run(retryOf(second, first));
    expect(reportOf(org)?.['ReportsToId']).toBe(bossOf(org)?.['Id']);
  });

  it('is counted by a dry run, which fills none in', async () => {
    const { org, run, first } = await secondPassCut('lost');

    const dry = await run({ ...retryOf(first), dryRun: true });

    expect(org.sent).toEqual([]);
    expect(dry.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        stage: 'scope',
        failedCount: 0,
        samples: [
          expect.objectContaining({ recordSummary: 'Contact (1 lookup empty in the target)' }),
        ],
      }),
    ]);
  });
});

const ORDER = '801000000000001AAA';
const GOOD_ITEM = '802000000000001AAA';
const BAD_ITEM = '802000000000002AAA';

const orderGraph = () =>
  graphOf(
    [graphNode('Account', 0), graphNode('Order', 1), graphNode('OrderItem', 2)],
    [graphEdge('Account', 'Order', true), graphEdge('Order', 'OrderItem', true)],
  );

/**
 * An account, an activated order and its two items, against a target that
 * refuses what the platform refuses: an item under an order past Draft, and
 * an order past Draft without an item.
 */
function activatedOrder(): Org {
  const org: Org = keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      Order: [
        idField,
        textField('Name'),
        lookupField('AccountId', 'Account', { nillable: false }),
        textField('Status', { nillable: false }),
      ],
      OrderItem: [
        idField,
        textField('Description'),
        lookupField('OrderId', 'Order', { nillable: false }),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Order: [{ Id: ORDER, Name: 'First', AccountId: ACCOUNT, Status: 'Activated' }],
      OrderItem: [
        { Id: GOOD_ITEM, Description: 'good', OrderId: ORDER },
        { Id: BAD_ITEM, Description: 'bad', OrderId: ORDER },
      ],
    },
    {
      insert: (object, row) => {
        const order = org.rowsOf('Order').find((held) => held['Id'] === row['OrderId']);
        return object === 'OrderItem' && order?.['Status'] !== 'Draft'
          ? 'FIELD_INTEGRITY_EXCEPTION: the order is activated'
          : undefined;
      },
      update: (object, row, held) =>
        object === 'Order' &&
        row['Status'] === 'Activated' &&
        !org.rowsOf('OrderItem').some((item) => item['OrderId'] === held['Id'])
          ? 'FAILED_ACTIVATION: an order needs a product'
          : undefined,
    },
  );
  return org;
}

describe('ForgeExecutor, an order the run retried wrote and left a draft', () => {
  it('gets its status back once the retry of a cancelled run wrote its items', async () => {
    const org = activatedOrder();
    const first = await stoppedAfter(org, 'Order', orderGraph);
    expect(org.rowsOf('Order')[0]?.['Status']).toBe('Draft');

    const second = await clones(org, orderGraph).run({
      ...retryOf(first),
      retried: { lookupsFilledIn: false },
    });

    expect(org.rowsOf('OrderItem')).toHaveLength(2);
    expect(org.rowsOf('Order')[0]?.['Status']).toBe('Activated');
    expect(finishedRunStatus(second)).toBe('success');
  });

  it.each([false, true])(
    'gets it back when the target refused it at first (journal: %s)',
    async (journal) => {
      const org = activatedOrder();
      const refuse = org.rules.update;
      org.rules.update = () =>
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: an order needs a billing address';
      const { run } = clones(org, orderGraph);
      const first = await run();
      expect(finishedRunStatus(first)).toBe('partial');
      org.rules.update = refuse;
      org.sent.length = 0;

      const second = await run({
        ...retryOf(first),
        ...(journal ? { stream: { store: ForgeRunStore.open(memoryRunFile()) } } : {}),
      });

      expect(org.sent).toEqual([
        {
          op: 'update',
          objectApiName: 'Order',
          rows: [{ Id: org.rowsOf('Order')[0]?.['Id'], Status: 'Activated' }],
        },
      ]);
      expect(finishedRunStatus(second)).toBe('success');
    },
  );

  it('gets it back once when the retry itself is stopped, then taken up', async () => {
    const org = activatedOrder();
    const first = await stoppedAfter(org, 'Order', orderGraph);
    const file = memoryRunFile();
    const inItsJournal = (store: ForgeRunStore) => ({ ...retryOf(first), stream: { store } });
    await stoppedAfter(org, 'OrderItem', orderGraph, inItsJournal(ForgeRunStore.open(file)));

    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    const last = await clones(org, orderGraph).run({ ...ROOT, stream: { store } });

    expect(org.sent).toEqual([
      {
        op: 'update',
        objectApiName: 'Order',
        rows: [{ Id: org.rowsOf('Order')[0]?.['Id'], Status: 'Activated' }],
      },
    ]);
    expect(finishedRunStatus(last)).toBe('success');
    expect(store.statusesOwed().size).toBe(0);
  });

  it('is said, and given nothing, when the target would not tell its status', async () => {
    const org = activatedOrder();
    const first = await stoppedAfter(org, 'OrderItem', orderGraph);
    const query = org.deps.queryRecords;
    org.deps.queryRecords = async (at, soql) => {
      if (at === 'tgt' && soql.includes('FROM Order ')) throw new Error('SERVER_UNAVAILABLE: no');
      return query(at, soql);
    };

    const second = await clones(org, orderGraph).run(retryOf(first));

    expect(org.sent).toEqual([]);
    expect(second.errors).toEqual([
      expect.objectContaining({ objectApiName: 'Order', failedCount: 1, leftDraft: true }),
    ]);
    expect(finishedRunStatus(second)).toBe('partial');
  });

  it('is counted by a dry run, which gives none its status back', async () => {
    const org = activatedOrder();
    const first = await stoppedAfter(org, 'OrderItem', orderGraph);

    const dry = await clones(org, orderGraph).run({ ...retryOf(first), dryRun: true });

    expect(org.sent).toEqual([]);
    expect(dry.errors.flatMap(({ samples }) => samples.map((one) => one.recordSummary))).toEqual([
      'Order (1 left as a draft)',
    ]);
  });

  it('is left as the target had it when the run only linked to it', async () => {
    const org = activatedOrder();
    const held = { Id: '801T99999999999IAA', Name: 'First', Status: 'Draft' };
    org.rowsOf('Order').push(held);
    const refuse = org.rules.insert;
    org.rules.insert = (object, row) => {
      if (object === 'Order') {
        return `DUPLICATE_VALUE: duplicate value found: Ext__c duplicates value on record with id: ${held.Id}`;
      }
      return object === 'OrderItem'
        ? 'FIELD_CUSTOM_VALIDATION_EXCEPTION: no'
        : refuse?.(object, row);
    };
    const { run } = clones(org, orderGraph);
    const first = await run();
    org.rules.insert = refuse;

    await run(retryOf(first));

    expect(held.Status).toBe('Draft');
  });
});

describe('ForgeExecutor, an order whose status went back in a call the run never had the answer of', () => {
  /** A clone whose last call lost its answer, the target having applied it or not; its journal. */
  async function answerLost(applied: boolean) {
    const org = activatedOrder();
    const { updateRecords } = org.deps;
    org.deps.updateRecords = async (at, name, rows) => {
      if (applied) await updateRecords(at, name, rows);
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    };
    const file = memoryRunFile();
    const first = await clones(org, orderGraph).run({
      ...ROOT,
      stream: { store: ForgeRunStore.open(file) },
    });
    org.deps.updateRecords = updateRecords;
    org.sent.length = 0;
    expect(first.errors).toEqual([
      expect.objectContaining({ objectApiName: 'Order', failedCount: 1, perhapsDraft: 1 }),
    ]);
    return { org, file };
  }
  const takenUp = (org: Org, file: RunFile) => {
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    return clones(org, orderGraph).run({ ...ROOT, stream: { store } });
  };
  const activated = (org: Org) => [
    {
      op: 'update',
      objectApiName: 'Order',
      rows: [{ Id: org.rowsOf('Order')[0]?.['Id'], Status: 'Activated' }],
    },
  ];

  it('is sent nothing by the run that takes this one up when the target activated it', async () => {
    const { org, file } = await answerLost(true);

    const second = await takenUp(org, file);

    expect(org.sent).toEqual([]);
    expect(org.rowsOf('Order')[0]?.['Status']).toBe('Activated');
    expect(finishedRunStatus(second)).toBe('success');
  });

  it('gets its status from the run that takes this one up when it is still a draft', async () => {
    const { org, file } = await answerLost(false);

    const second = await takenUp(org, file);

    expect(org.sent).toEqual(activated(org));
    expect(finishedRunStatus(second)).toBe('success');
  });

  it('is sent nothing while the target does not say whether it is, and stays owed its status', async () => {
    const { org, file } = await answerLost(false);
    const query = org.deps.queryRecords;
    org.deps.queryRecords = async (at, soql) => {
      if (at === 'tgt' && soql.includes('FROM Order ')) throw new Error('SERVER_UNAVAILABLE: no');
      return query(at, soql);
    };

    const second = await takenUp(org, file);

    expect(org.sent).toEqual([]);
    expect(second.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'Order',
        failedCount: 1,
        leftDraft: true,
        perhapsDraft: 1,
        samples: [
          expect.objectContaining({
            messages: [expect.stringContaining('SERVER_UNAVAILABLE: no'), expect.anything()],
          }),
        ],
      }),
    ]);
    org.deps.queryRecords = query;
    expect(finishedRunStatus(await takenUp(org, file))).toBe('success');
    expect(org.sent).toEqual(activated(org));
  });
});

describe('ForgeExecutor, the products of an order the run retried activated', () => {
  /** The first run is refused one item, and activates the order on the other. */
  async function oneItemRefused() {
    const org = activatedOrder();
    const allowed = org.rules.insert;
    org.rules.insert = (object, row) =>
      row['Description'] === 'bad'
        ? 'FIELD_CUSTOM_VALIDATION_EXCEPTION: no'
        : allowed?.(object, row);
    const { run, said } = clones(org, orderGraph);
    const first = await run();
    org.rules.insert = allowed;
    org.sent.length = 0;
    const [order] = org.rowsOf('Order');
    if (!order) throw new Error('The order was not written.');
    expect(order['Status']).toBe('Activated');
    return { org, run, said, first, order };
  }
  /** What the run sent, a line a call. */
  const calls = (org: Org) =>
    org.sent.map(({ op, objectApiName, rows }) =>
      [op, objectApiName, ...rows.map((row) => String(row['Status'] ?? row['Description']))].join(
        ' ',
      ),
    );

  it.each([false, true])(
    'go in under it set back to a draft, which then gets its status back (journal: %s)',
    async (journal) => {
      const { org, run, said, first, order } = await oneItemRefused();

      const second = await run({
        ...retryOf(first),
        ...(journal ? { stream: { store: ForgeRunStore.open(memoryRunFile()) } } : {}),
      });

      expect(calls(org)).toEqual([
        'update Order Draft',
        'insert OrderItem bad',
        'update Order Activated',
      ]);
      expect(order['Status']).toBe('Activated');
      expect(finishedRunStatus(second)).toBe('success');
      expect(said).toContain('Order: Set 1 Order record back to Draft to write OrderItem under it');
    },
  );

  it('are said missing of the order by the run that activated it without one, and by the retry no more', async () => {
    const { run, first, order } = await oneItemRefused();
    const short = ({ errors }: ExecutionSummary) =>
      errors.flatMap(({ samples }) =>
        samples.flatMap(({ recordSummary, messages }) =>
          messages.some((text) => text.includes('it is not whole')) ? [recordSummary] : [],
        ),
      );

    expect(short(first)).toEqual([`Order ${String(order['Id'])} Status=Activated`]);
    expect(short(await run(retryOf(first)))).toEqual([]);
  });

  it('leave it the status someone gave it since', async () => {
    const { org, run, first, order } = await oneItemRefused();
    order['Status'] = 'Shipped';

    await run(retryOf(first));

    expect(calls(org).at(-1)).toBe('update Order Shipped');
    expect(order['Status']).toBe('Shipped');
  });

  it('are refused when the target keeps it past Draft, with what to do about it', async () => {
    const { org, run, first, order } = await oneItemRefused();
    org.rules.update = () => 'FIELD_CUSTOM_VALIDATION_EXCEPTION: an invoiced order stays activated';

    const file = memoryRunFile();
    const second = await run({
      ...retryOf(first),
      stream: { store: ForgeRunStore.open(file) },
    });

    expect(calls(org)).toEqual(['update Order Draft', 'insert OrderItem bad']);
    expect(order['Status']).toBe('Activated');
    // Its journal says it wrote to no order: a change of someone's to it is not the run's.
    const wrote = new WroteToRead();
    for (const line of file.text().split('\n')) wrote.take(line);
    expect(wrote.ids).toEqual([]);
    expect(finishedRunStatus(second)).toBe('partial');
    const why = second.errors.find(({ stage }) => stage === 'scope')?.samples[0]?.messages ?? [];
    expect(why[0]).toContain('an invoiced order stays activated');
    expect(why[1]).toContain('set it to Draft in the target, retry');
    // What it says to do works.
    order['Status'] = 'Draft';
    org.rules.update = undefined;
    expect(finishedRunStatus(await run(retryOf(second, first)))).toBe('success');
    expect(org.rowsOf('OrderItem')).toHaveLength(2);
  });

  it('are counted by a dry run, which sends nothing', async () => {
    const { org, run, first } = await oneItemRefused();

    const dry = await run({ ...retryOf(first), dryRun: true });

    expect(org.sent).toEqual([]);
    expect(dry.errors.flatMap(({ samples }) => samples.map((one) => one.recordSummary))).toEqual([
      'Order (1 past Draft in the target)',
    ]);
  });

  it('are written by the run that takes up a retry whose target went before it was set back', async () => {
    const { org, first, order } = await oneItemRefused();
    const { updateRecords } = org.deps;
    const file = memoryRunFile();
    org.deps.updateRecords = async () => {
      throw Object.assign(new Error('Session expired'), { errorCode: 'INVALID_SESSION_ID' });
    };

    const stopped: unknown = await clones(org, orderGraph)
      .run({ ...retryOf(first), stream: { store: ForgeRunStore.open(file) } })
      .catch((err: unknown) => err);

    expect(stopped).toBeInstanceOf(ForgeTargetLostError);
    // Still activated, it is said a draft of nowhere.
    expect(order['Status']).toBe('Activated');
    expect(partialSummaryOf(stopped)?.errors.filter((error) => error.leftDraft)).toEqual([]);

    org.deps.updateRecords = updateRecords;
    org.sent.length = 0;
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    const last = await clones(org, orderGraph).run({ ...ROOT, stream: { store } });

    expect(calls(org)).toEqual([
      'update Order Draft',
      'insert OrderItem bad',
      'update Order Activated',
    ]);
    expect(finishedRunStatus(last)).toBe('success');
  });

  it('are written by the run that takes up a retry cancelled while the order waited to be set back', async () => {
    const { org, first, order } = await oneItemRefused();
    const { updateRecords } = org.deps;
    const file = memoryRunFile();
    const executor = new ForgeExecutor(org.deps);
    org.deps.updateRecords = async (_at, _name, rows) => {
      executor.abort();
      return rows.map(({ Id }) => ({
        id: String(Id),
        success: false,
        errors: ['UNABLE_TO_LOCK_ROW: unable to obtain exclusive access'],
      }));
    };
    const stopped = await executor
      .execute(orderGraph(), 'src', 'tgt', () => undefined, {
        ...retryOf(first),
        stream: { store: ForgeRunStore.open(file) },
      })
      .catch((err: unknown) => partialSummaryOf(err));

    org.deps.updateRecords = updateRecords;
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    const last = await clones(org, orderGraph).run({ ...ROOT, stream: { store } });

    expect(calls(org)).toEqual([
      'update Order Draft',
      'insert OrderItem bad',
      'update Order Activated',
    ]);
    expect(order['Status']).toBe('Activated');
    expect(finishedRunStatus(last)).toBe('success');
    // Nor did the cancelled retry say what to do by hand of an order Resume sets back.
    expect(stopped?.errors).toEqual([]);
  });

  /** Take up the run of `file`, cancelled as it reads the products; what it says it left in Draft. */
  async function takenUpThenCancelled(org: Org, file: RunFile) {
    const { queryRecords } = org.deps;
    const executor = new ForgeExecutor(org.deps);
    org.deps.queryRecords = async (at, soql) => {
      if (at === 'src' && soql.includes('FROM OrderItem')) executor.abort();
      return queryRecords(at, soql);
    };
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    const stopped = await executor
      .execute(orderGraph(), 'src', 'tgt', () => undefined, { ...ROOT, stream: { store } })
      .catch((err: unknown) => partialSummaryOf(err));
    org.deps.queryRecords = queryRecords;
    if (!stopped) throw new Error('The run held nothing when it stopped.');
    return stopped.errors.filter(({ leftDraft }) => leftDraft);
  }

  it.each([
    ['never reached it', false, []],
    [
      'lost its answer',
      true,
      [
        expect.objectContaining({
          objectApiName: 'Order',
          failedCount: 1,
          samples: [
            expect.objectContaining({ messages: [expect.stringContaining('it may be a draft')] }),
          ],
        }),
      ],
    ],
  ])(
    'leave it said what the target holds it as when the call for the draft %s, by the part that takes the retry up',
    async (_how, sent, left) => {
      const { org, first, order } = await oneItemRefused();
      const { updateRecords, insertRecords } = org.deps;
      const file = memoryRunFile();
      const gone = async () => {
        throw Object.assign(new Error('Session expired'), { errorCode: 'INVALID_SESSION_ID' });
      };
      org.deps.updateRecords = sent
        ? async () => {
            throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          }
        : gone;
      org.deps.insertRecords = gone;
      const stopped: unknown = await clones(org, orderGraph)
        .run({ ...retryOf(first), stream: { store: ForgeRunStore.open(file) } })
        .catch((err: unknown) => err);
      expect(stopped).toBeInstanceOf(ForgeTargetLostError);
      Object.assign(org.deps, { updateRecords, insertRecords });

      expect(await takenUpThenCancelled(org, file)).toEqual(left);
      expect(order['Status']).toBe('Activated');
    },
  );

  it('are refused, and it keeps its status, when the run retried only linked to it', async () => {
    const org = activatedOrder();
    const held = { Id: '801T99999999999IAA', Name: 'First', Status: 'Activated' };
    org.rowsOf('Order').push(held);
    const refuse = org.rules.insert;
    org.rules.insert = (object, row) =>
      object === 'Order'
        ? `DUPLICATE_VALUE: duplicate value found: Ext__c duplicates value on record with id: ${held.Id}`
        : refuse?.(object, row);
    const { run } = clones(org, orderGraph);
    const first = await run();
    org.sent.length = 0;

    await run(retryOf(first));

    // Not the run's order: nothing of it is changed, even for its products.
    expect(calls(org)).toEqual(['insert OrderItem good bad']);
    expect(held.Status).toBe('Activated');
  });

  it('leave it alone when the retry has none to write', async () => {
    const org = activatedOrder();
    const { run } = clones(org, orderGraph);
    const first = await run();
    org.sent.length = 0;

    await run(retryOf(first));

    expect(org.sent).toEqual([]);
  });

  it('leave it its status when the retry is stopped before they went in, then taken up', async () => {
    const { org, first, order } = await oneItemRefused();
    const file = memoryRunFile();
    const inItsJournal = { ...retryOf(first), stream: { store: ForgeRunStore.open(file) } };
    const stopped = await stoppedAfter(org, 'Order', orderGraph, inItsJournal, 'update');
    expect(order['Status']).toBe('Draft');
    expect(stopped.errors).toEqual([
      expect.objectContaining({ objectApiName: 'Order', failedCount: 1, leftDraft: true }),
    ]);

    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    const last = await clones(org, orderGraph).run({ ...ROOT, stream: { store } });

    expect(calls(org)).toEqual(['insert OrderItem bad', 'update Order Activated']);
    expect(finishedRunStatus(last)).toBe('success');
  });
});
