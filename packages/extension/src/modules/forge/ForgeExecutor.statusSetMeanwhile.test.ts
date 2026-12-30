import { describe, expect, it, vi } from 'vitest';

import { datedTargetOrg, type Meanwhile } from '../../test/datedTargetOrg.js';
import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { ForgeExecutor, type ExecuteOptions } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile, type RunFile } from './ForgeRunStore.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone writes orders as drafts, and gives each its status once their
 * products are in. A colleague cancelled one of them in between: the clone
 * activated it all the same, and said nothing.
 */

const ACCOUNT = '001000000000001AAA';
const order = (n: number): string => `80100000000000${String(n)}AAA`;

const FIELDS = {
  Account: [idField, textField('Name')],
  Order: [idField, textField('Name'), lookupField('AccountId', 'Account'), textField('Status')],
};

const orgWith = (meanwhile: Meanwhile = {}) =>
  datedTargetOrg(
    [
      FIELDS,
      {
        Account: [{ Id: ACCOUNT, Name: 'Acme' }],
        Order: [1, 2, 3].map((n) => ({
          Id: order(n),
          Name: `Order ${String(n)}`,
          AccountId: ACCOUNT,
          Status: 'Activated',
        })),
      },
    ],
    meanwhile,
  );
type Org = ReturnType<typeof orgWith>;

const READS: ReadonlyArray<readonly [string, ExecuteOptions]> = [
  ['from a record', { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' }],
  ['of whole tables', {}],
];

async function clone(org: Org, options: ExecuteOptions, file?: RunFile, takesUp = false) {
  const store = file && ForgeRunStore.open(file);
  if (takesUp) store?.beginPart(new Date());
  const said: string[] = [];
  const summary = await new ForgeExecutor(org.deps).execute(
    graphOf([graphNode('Account', 0), graphNode('Order', 1)], [graphEdge('Account', 'Order')]),
    'src',
    'tgt',
    ({ message }) => said.push(message),
    { ...options, ...(store ? { stream: { store } } : {}) },
  );
  return { summary, said };
}

const statuses = (org: Org): unknown[] => org.rowsOf('Order').map((row) => row['Status']);
const idOf = (org: Org, n: number): string => String(org.rowsOf('Order')[n - 1]?.['Id']);
/** Someone cancels the second order. */
const cancels = (org: Org): void => org.edit('Order', idOf(org, 2), { Status: 'Cancelled' });

/** The note a run ends with on the status someone gave the second order. */
const leftAsSet = (org: Org) =>
  expect.objectContaining({
    objectApiName: 'Order',
    stage: 'scope',
    failedCount: 0,
    samples: [
      {
        recordSummary: `${idOf(org, 2)}: Status`,
        messages: ['Set to another value since the run wrote the record: left as it is.'],
      },
    ],
    valuesSetSince: [
      { objectApiName: 'Order', field: 'Status', count: 1, recordIds: [idOf(org, 2)] },
    ],
  });

describe.each(READS)('ForgeExecutor, a clone %s that gives its orders their status', (_, how) => {
  it.each([
    ['keeping a journal', memoryRunFile],
    ['keeping none', () => undefined],
  ])(
    'leaves the one a colleague cancelled once it was written, and says so, %s',
    async (_, file) => {
      const org = orgWith();
      org.meanwhile.inserted = (objectApiName) => {
        if (objectApiName === 'Order') cancels(org);
      };

      const { summary, said } = await clone(org, how, file());

      expect(statuses(org)).toEqual(['Activated', 'Cancelled', 'Activated']);
      expect(summary.errors).toEqual([leftAsSet(org)]);
      expect(finishedRunStatus(summary)).toBe('success');
      expect(said).toContain(
        'Restored the status of 2/3 Order records written as drafts; 1 given another status since, left as it is',
      );
    },
  );

  it('leaves the one a colleague cancels as the call goes, the org refusing it alone', async () => {
    const org = orgWith();
    let looked = false;
    org.meanwhile.read = (soql) => {
      if (looked || !soql.startsWith('SELECT Id, Status, ')) return;
      looked = true;
      cancels(org);
    };

    const { summary } = await clone(org, how, memoryRunFile());

    expect(statuses(org)).toEqual(['Activated', 'Cancelled', 'Activated']);
    expect(summary.errors).toEqual([leftAsSet(org)]);
  });

  it('gives its status to the one a colleague changed otherwise, and owes none of them after', async () => {
    const org = orgWith();
    org.meanwhile.inserted = (objectApiName) => {
      if (objectApiName !== 'Order') return;
      org.edit('Order', idOf(org, 1), { Name: 'Renamed' });
      cancels(org);
    };
    const file = memoryRunFile();
    await clone(org, how, file);
    expect(org.rowOf('Order', idOf(org, 1))).toMatchObject({
      Name: 'Renamed',
      Status: 'Activated',
    });

    expect(ForgeRunStore.open(file).statusGiven(idOf(org, 2))).toBe(true);
    expect(file.text()).toContain(`["g","Order","${idOf(org, 2)}","kept"]`);
  });
});

it('names, once taken up, the status someone gave an order the run had stopped before', async () => {
  const org = orgWith();
  const file = memoryRunFile();
  const { updateRecords } = org.deps;
  org.deps.updateRecords = async () => {
    throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  };
  const options = READS[0][1];
  await expect(clone(org, options, file)).rejects.toThrow('ENOTFOUND');
  expect(statuses(org)).toEqual(['Draft', 'Draft', 'Draft']);

  org.deps.updateRecords = updateRecords;
  cancels(org);
  const { summary } = await clone(org, options, file, true);

  expect(statuses(org)).toEqual(['Activated', 'Cancelled', 'Activated']);
  expect(summary.errors).toEqual([leftAsSet(org)]);
});
