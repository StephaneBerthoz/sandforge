import { describe, it, expect, vi } from 'vitest';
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
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, ExecutionSummary, ForgeProgressEvent } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile, type RunFile } from './ForgeRunStore.js';
import { finishedRunStatus } from './runResult.js';
import { whatTheLineLeft } from './runRetried.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A retry, against the target as the run it retries left it: what it fills
 * in, what it gives back, and what it leaves as it found it.
 */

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
    retried: whatTheLineLeft(
      [last, ...before].map((run) => ({
        status: finishedRunStatus(run),
        idRemapTable: run.remapTable,
        idRemapExisting: run.existingSourceIds,
        errors: run.errors,
        lookupsLeftEmptyByFilter: run.lookupsLeftEmptyByFilter,
      })),
    ),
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

  it('is left as it is when someone filled it in since', async () => {
    const { org, run, first } = await secondPassCut('refused');
    const report = reportOf(org);
    if (report) report['ReportsToId'] = '003T00000000HANAAA';

    const second = await run(retryOf(first));

    expect(org.sent).toEqual([]);
    expect(report?.['ReportsToId']).toBe('003T00000000HANAAA');
    expect(finishedRunStatus(second)).toBe('success');
  });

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
