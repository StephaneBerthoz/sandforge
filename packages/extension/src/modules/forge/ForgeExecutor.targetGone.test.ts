import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { partialSummaryOf } from './interruptedRun.js';
import { ForgeTargetLostError } from './targetWatch.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The updates that follow the inserts go again, after a wait, when the target
 * never got them, three times at most. Once it is given up on, they wait for
 * nothing more: the run says why it stopped, not a quarter of a minute later
 * for every 200 statuses its journal owes.
 */

const ACCOUNT = '001000000000001AAA';
/** Three calls of updates: 200, 200 and 1. */
const ROWS = 401;
const contact = (at: number): string => `003${String(at).padStart(12, '0')}AAA`;

/** An account, with contacts that report to the last of them, or activated orders. */
function orgOf(child: 'Contact' | 'Order') {
  const [name, field, values] =
    child === 'Contact'
      ? ['LastName', lookupField('ReportsToId', 'Contact'), { ReportsToId: contact(ROWS) }]
      : ['Name', textField('Status', { nillable: false }), { Status: 'Activated' }];
  return keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      [child]: [idField, textField(name), lookupField('AccountId', 'Account'), field],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      [child]: Array.from({ length: ROWS }, (_, i) => ({
        Id: child === 'Contact' ? contact(i + 1) : `801${String(i + 1).padStart(12, '0')}AAA`,
        [name]: `${child} ${String(i + 1)}`,
        AccountId: ACCOUNT,
        ...values,
      })),
    },
  );
}

describe('ForgeExecutor, a target no update reaches any more', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  // Of three calls, the first goes four times: the next one that goes says
  // whether the target is back, and nothing is sent after it.
  it.each([
    ['the lookups are filled in', 'Contact', false, 5],
    ['the lookups its journal owes are filled in', 'Contact', true, 5],
    ['the statuses come back', 'Order', false, 5],
    ['the statuses its journal owes come back, 200 at a time', 'Order', true, 5],
  ] as const)('is given up on as %s', async (_when, child, journal, sent) => {
    const org = orgOf(child);
    let calls = 0;
    const deps = {
      ...org.deps,
      updateRecords: async (): Promise<never> => {
        calls++;
        throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      },
    };
    const running = new ForgeExecutor(deps)
      .execute(
        graphOf([graphNode('Account', 0), graphNode(child, 1)], [graphEdge('Account', child)]),
        'src',
        'tgt',
        () => undefined,
        {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
          ...(journal ? { stream: { store: ForgeRunStore.open(memoryRunFile()) } } : {}),
        },
      )
      .catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    const stopped = await running;

    expect(stopped).toBeInstanceOf(ForgeTargetLostError);
    expect(calls).toBe(sent);
    expect(partialSummaryOf(stopped)?.successCount).toBe(ROWS + 1);
  });
});
