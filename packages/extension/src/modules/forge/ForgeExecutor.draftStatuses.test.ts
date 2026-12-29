import { describe, it, expect, vi } from 'vitest';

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
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { partialSummaryOf } from './interruptedRun.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An order past Draft is written as a draft and given its status back at the
 * end of the run. One the target will not take back is in the target, and not
 * as the source has it: the run says so, and does not end a success.
 */

const ACCOUNT = '001000000000001AAA';
const REFUSED = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: an order needs a billing address';

const graph = graphOf(
  [graphNode('Account', 0), graphNode('Order', 1)],
  [graphEdge('Account', 'Order', true)],
);

/** An account with `count` activated orders, and a target that takes them only as drafts. */
function activatedOrders(count: number, refuses: (id: unknown) => boolean = () => true) {
  return keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      Order: [
        idField,
        textField('Name'),
        lookupField('AccountId', 'Account', { nillable: false }),
        textField('Status', { nillable: false }),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Order: Array.from({ length: count }, (_, i) => ({
        Id: `801${String(i + 1).padStart(12, '0')}AAA`,
        Name: `Order ${String(i + 1)}`,
        AccountId: ACCOUNT,
        Status: 'Activated',
      })),
    },
    {
      update: (_object, row) =>
        row['Status'] === 'Activated' && refuses(row['Id']) ? REFUSED : undefined,
    },
  );
}

async function clone(org: ReturnType<typeof activatedOrders>, journal: boolean) {
  const events: ForgeProgressEvent[] = [];
  const options: ExecuteOptions = {
    rootRecordId: ACCOUNT,
    rootObjectApiName: 'Account',
    ...(journal ? { stream: { store: ForgeRunStore.open(memoryRunFile()) } } : {}),
  };
  const summary = await new ForgeExecutor(org.deps).execute(
    graph,
    'src',
    'tgt',
    (event) => events.push(event),
    options,
  );
  const said = events
    .filter(({ message }) => message?.startsWith('Restored the status'))
    .map(({ status, message }) => `${status}: ${message ?? ''}`);
  return { summary, said };
}

describe('ForgeExecutor, orders the target will not take back past Draft', () => {
  for (const journal of [false, true]) {
    describe(journal ? 'a run that keeps a journal' : 'a run that keeps none', () => {
      it.each([1, 200, 201])('reports every one of %i, and ends partial', async (count) => {
        const org = activatedOrders(count);

        const { summary, said } = await clone(org, journal);

        expect(summary.errors).toEqual([
          expect.objectContaining({
            objectApiName: 'Order',
            stage: 'insert',
            failedCount: count,
            attemptedCount: count,
            leftDraft: true,
          }),
        ]);
        expect(summary.errors[0]?.samples[0]?.messages).toEqual([
          REFUSED,
          expect.stringContaining('so does setting its Status to Activated in the target.'),
        ]);
        expect(said).toEqual([
          `error: Restored the status of 0/${String(count)} Order records written as drafts`,
        ]);
        expect(finishedRunStatus(summary)).toBe('partial');
        // They are in the target, as drafts: created, and none of them failed.
        expect(summary.successCount).toBe(count + 1);
        expect(summary.failedCount).toBe(0);
        expect(org.rowsOf('Order').every((row) => row['Status'] === 'Draft')).toBe(true);
      });

      it('counts the one refused among those it gave their status back', async () => {
        const org = activatedOrders(3, (id) => id === '801TGT000000003AAA');

        const { summary, said } = await clone(org, journal);

        expect(summary.errors).toEqual([
          expect.objectContaining({ failedCount: 1, attemptedCount: 3, leftDraft: true }),
        ]);
        expect(said).toEqual(['error: Restored the status of 2/3 Order records written as drafts']);
        expect(org.rowsOf('Order').map((row) => row['Status'])).toEqual([
          'Activated',
          'Draft',
          'Activated',
        ]);
      });

      it('ends a success once every one has its status back', async () => {
        const org = activatedOrders(201, () => false);

        const { summary, said } = await clone(org, journal);

        expect(summary.errors).toEqual([]);
        expect(said).toEqual([
          'done: Restored the status of 201/201 Order records written as drafts',
        ]);
        expect(finishedRunStatus(summary)).toBe('success');
      });
    });
  }
});

/*
 * A call of a page can throw while the target still answers: the run goes to
 * its end, and its journal takes it up. What it leaves must be what the run
 * that takes it up can still write.
 */

const ordersAndLines = graphOf(
  [graphNode('Account', 0), graphNode('Order', 1), graphNode('OrderItem', 2)],
  [graphEdge('Account', 'Order', true), graphEdge('Order', 'OrderItem', true)],
);

const QUANTITY_RULE = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: no more than one of these';

/**
 * Activated orders of two products each, in a target that activates none
 * without one, nor takes one on an activated order, nor one `refuses` names.
 */
function ordersOfTwoProducts(
  count: number,
  refuses: (description: unknown) => boolean = () => false,
) {
  const orderId = (i: number): string => `801${String(i + 1).padStart(12, '0')}AAA`;
  const org = keptTargetOrg(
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
      Order: Array.from({ length: count }, (_, i) => ({
        Id: orderId(i),
        Name: `Order ${String(i + 1)}`,
        AccountId: ACCOUNT,
        Status: 'Activated',
      })),
      // The second product of each order comes after the first of every one.
      OrderItem: Array.from({ length: count * 2 }, (_, i) => ({
        Id: `802${String(i + 1).padStart(12, '0')}AAA`,
        Description: `Line ${String(i + 1)}`,
        OrderId: orderId(i % count),
      })),
    },
    {
      insert: (object, row) =>
        object === 'OrderItem' &&
        org.rowsOf('Order').find((order) => order['Id'] === row['OrderId'])?.['Status'] !== 'Draft'
          ? 'FIELD_INTEGRITY_EXCEPTION: no product on an activated order'
          : object === 'OrderItem' && refuses(row['Description'])
            ? QUANTITY_RULE
            : undefined,
      update: (object, row) =>
        object === 'Order' &&
        row['Status'] === 'Activated' &&
        !org.rowsOf('OrderItem').some((line) => line['OrderId'] === row['Id'])
          ? 'FAILED_ACTIVATION: an order needs a product'
          : undefined,
    },
  );
  return org;
}

describe('ForgeExecutor, a call that threw under orders past Draft', () => {
  /** A clone whose second call for `object` throws, then the one that takes it up. */
  async function cutThenTakenUp(object: string) {
    const org = ordersOfTwoProducts(150);
    let calls = 0;
    const run = async (journal: string | undefined) => {
      const file = memoryRunFile(journal);
      const store = ForgeRunStore.open(file);
      const summary = await new ForgeExecutor({
        ...org.deps,
        insertRecords: async (target, objectApiName, rows) => {
          if (objectApiName === object && ++calls === 2) {
            throw Object.assign(new Error('too many requests at once'), {
              errorCode: 'REQUEST_RUNNING_TOO_LONG',
            });
          }
          return org.deps.insertRecords(target, objectApiName, rows);
        },
      }).execute(ordersAndLines, 'src', 'tgt', () => {}, {
        rootRecordId: ACCOUNT,
        rootObjectApiName: 'Account',
        stream: { store },
      });
      store.close();
      return { summary, journal: file.text() };
    };
    const first = await run(undefined);
    const between = org.rowsOf('Order').map((row) => row['Status']);
    const second = await run(first.journal);
    return { org, first: first.summary, between, second: second.summary };
  }

  it('leaves the orders drafts when the call was of their products, and the run that takes it up activates them', async () => {
    const { org, first, between, second } = await cutThenTakenUp('OrderItem');

    expect(first.cutShort).toEqual(['OrderItem']);
    // Activated by the first part, none of them would have taken its second product.
    expect(new Set(between)).toEqual(new Set(['Draft']));
    expect(first.errors).toContainEqual(
      expect.objectContaining({
        objectApiName: 'Order',
        failedCount: 150,
        attemptedCount: 150,
        leftDraft: true,
      }),
    );
    expect(first.errors.find((error) => error.leftDraft)?.samples[0]?.messages).toEqual([
      'Left a draft: OrderItem records were never sent, and it takes none once it has this status. ' +
        'The run that takes this one up, or a retry, writes them and gives it back.',
    ]);
    expect(finishedRunStatus(first)).toBe('partial');

    expect(second.errors).toEqual([]);
    expect(finishedRunStatus(second)).toBe('success');
    expect(org.rowsOf('OrderItem')).toHaveLength(300);
    expect(new Set(org.rowsOf('Order').map((row) => row['Status']))).toEqual(
      new Set(['Activated']),
    );
  });
});

describe('ForgeExecutor, an activated order one product of which was refused', () => {
  it.each([
    ['keeps a journal', true],
    ['keeps none', false],
  ])(
    'names the order it activated without its product, in a run that %s',
    async (_run, journal) => {
      const org = ordersOfTwoProducts(2, (line) => line === 'Line 4');

      const summary = await new ForgeExecutor(org.deps).execute(
        ordersAndLines,
        'src',
        'tgt',
        () => {},
        {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
          ...(journal ? { stream: { store: ForgeRunStore.open(memoryRunFile()) } } : {}),
        },
      );

      expect(org.rowsOf('Order').map((row) => row['Status'])).toEqual(['Activated', 'Activated']);
      expect(org.rowsOf('OrderItem')).toHaveLength(3);
      expect(summary.errors).toEqual([
        expect.objectContaining({ objectApiName: 'OrderItem', stage: 'insert', failedCount: 1 }),
        {
          objectApiName: 'Order',
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: `Order ${String(org.rowsOf('Order')[1]?.['Id'])} Status=Activated`,
              messages: [
                expect.stringMatching(
                  /^Given this status without 1 of the OrderItem records it has in the source/,
                ),
              ],
            },
          ],
        },
      ]);
      // The order is in the target with its status: neither failed nor a draft.
      expect(summary.failedCount).toBe(1);
      expect(finishedRunStatus(summary)).toBe('partial');
    },
  );

  it.each<[string, ExecuteOptions]>([
    ['of whole tables, which reads no refused product again', { stream: { everything: true } }],
    ['of a record', { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' }],
  ])(
    'names it in the part that gives the status, a clone %s stopped between the products and the statuses',
    async (_clone, { stream, ...root }) => {
      const org = ordersOfTwoProducts(2, (line) => line === 'Line 4');
      const part = async (before: string | undefined, stopAt?: string) => {
        const file = memoryRunFile(before);
        const store = ForgeRunStore.open(file);
        const executor = new ForgeExecutor(org.deps);
        const ended = await executor
          .execute(
            ordersAndLines,
            'src',
            'tgt',
            ({ objectName, status }) => {
              if (objectName === stopAt && status === 'done') executor.abort();
            },
            { ...root, stream: { ...stream, store } },
          )
          .catch((error: unknown) => {
            const partial = partialSummaryOf(error);
            if (!partial) throw error;
            return partial;
          });
        store.close();
        return { ended, journal: file.text() };
      };
      const named = ({ errors }: Pick<ExecutionSummary, 'errors'>) =>
        errors.flatMap(({ samples }) =>
          samples.flatMap(({ recordSummary, messages }) =>
            messages.some((text) => text.startsWith('Given this status without 1 of the'))
              ? [recordSummary]
              : [],
          ),
        );

      const cut = await part(undefined, 'OrderItem');
      expect(org.rowsOf('OrderItem')).toHaveLength(3);
      expect(org.rowsOf('Order').map((row) => row['Status'])).toEqual(['Draft', 'Draft']);
      expect(named(cut.ended)).toEqual([]);

      const takenUp = await part(cut.journal);
      expect(org.rowsOf('OrderItem')).toHaveLength(3);
      expect(org.rowsOf('Order').map((row) => row['Status'])).toEqual(['Activated', 'Activated']);
      expect(named(takenUp.ended)).toEqual([
        `Order ${String(org.rowsOf('Order')[1]?.['Id'])} Status=Activated`,
      ]);
    },
  );
});
