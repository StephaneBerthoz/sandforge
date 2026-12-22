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

/** What the handler hands a retry of `first`: its ids, and what it left beside them. */
function retryOf(first: ExecutionSummary): ExecuteOptions {
  return {
    ...ROOT,
    writtenBefore: first.remapTable,
    retried: whatTheLineLeft([
      {
        status: finishedRunStatus(first),
        idRemapTable: first.remapTable,
        idRemapExisting: first.existingSourceIds,
        errors: first.errors,
        lookupsLeftEmptyByFilter: first.lookupsLeftEmptyByFilter,
      },
    ]),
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
