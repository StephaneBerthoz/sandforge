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
import type { ExecuteOptions, ForgeProgressEvent } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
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
        expect(summary.errors[0]?.samples[0]?.messages).toEqual([REFUSED]);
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
