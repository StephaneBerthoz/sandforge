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
import { OrgConnectionError } from '../../core/connection/OrgConnectionError.js';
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

describe('ForgeExecutor, a target out of reach for some seconds', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  // Four calls in a row that never arrived were a target gone for good: a
  // pass of four calls or more met them in one go, without a wait.
  // Taken for sent, an update whose answer was lost left the lookup it carried
  // empty for good, and the run said nothing of the way out.
  it.each([
    ['the lookups', 'Contact', 'ECONNREFUSED', 'a call never reached the target'],
    ['the statuses', 'Order', 'ECONNREFUSED', 'a call never reached the target'],
    ['the lookups', 'Contact', 'ECONNRESET', 'the answer to an update was lost'],
    ['the statuses', 'Order', 'ECONNRESET', 'the answer to an update was lost'],
  ] as const)(
    'is waited for as %s of %s records are given (%s), and the run says it waits',
    async (_what, child, code, happened) => {
      const org = orgOf(child);
      let calls = 0;
      const said: string[] = [];
      const deps = {
        ...org.deps,
        updateRecords: async (...args: Parameters<typeof org.deps.updateRecords>) => {
          calls++;
          if (calls <= 3) throw Object.assign(new Error(`read ${code}`), { code });
          return org.deps.updateRecords(...args);
        },
      };
      const running = new ForgeExecutor(deps).execute(
        graphOf([graphNode('Account', 0), graphNode(child, 1)], [graphEdge('Account', child)]),
        'src',
        'tgt',
        ({ message }) => {
          if (message.startsWith('[waiting] ')) said.push(message);
        },
        { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' },
      );
      await vi.runAllTimersAsync();
      const summary = await running;

      expect(summary.errors).toEqual([]);
      expect(calls).toBe(6);
      expect(said).toHaveLength(3);
      expect(said[0]).toMatch(
        new RegExp(
          `^\\[waiting\\] ${child}: ${happened} \\(read ${code}\\)\\. ` +
            'Sent again in [12] s \\(1 of 3\\)\\.$',
        ),
      );
      expect(said[2]).toContain('(3 of 3)');
    },
  );
});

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

  // It ended "once the target org answers again", for a session that would never be back alone.
  it('says the session that ended while its records were inserted, and keeps the run to be resumed', async () => {
    const org = orgOf('Contact');
    let inserted = 0;
    const deps = {
      ...org.deps,
      insertRecords: async (...args: Parameters<typeof org.deps.insertRecords>) => {
        if (args[1] === 'Contact') {
          throw new OrgConnectionError(
            'ORG_AUTH_EXPIRED',
            'tgt',
            'The session with "UAT" has expired and could not be renewed.',
            undefined,
            { org: 'UAT' },
          );
        }
        inserted++;
        return org.deps.insertRecords(...args);
      },
    };
    const running = new ForgeExecutor(deps)
      .execute(
        graphOf(
          [graphNode('Account', 0), graphNode('Contact', 1)],
          [graphEdge('Account', 'Contact')],
        ),
        'src',
        'tgt',
        () => undefined,
        {
          rootRecordId: ACCOUNT,
          rootObjectApiName: 'Account',
          stream: { store: ForgeRunStore.open(memoryRunFile()) },
        },
      )
      .catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    const stopped = await running;

    expect(stopped).toBeInstanceOf(ForgeTargetLostError);
    expect(stopped).toMatchObject({
      loss: 'session',
      trouble: { code: 'ORG_AUTH_EXPIRED', orgId: 'tgt', facts: { org: 'UAT' } },
    });
    expect((stopped as Error).message).not.toContain('answers again');
    expect(inserted).toBe(1);
    expect(partialSummaryOf(stopped)?.successCount).toBe(1);
  });
});

describe('ForgeExecutor, a target no record reaches', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  // "Failed all Contact records: 401 failed" read as 401 refusals, and none
  // had left the machine.
  it.each([
    ['read whole', false],
    ['read page by page', true],
  ])('says the records of an object %s not sent, and why', async (_how, streamed) => {
    const org = orgOf('Contact');
    const insertRecords: typeof org.deps.insertRecords = async (orgId, objectApiName, rows) => {
      if (objectApiName !== 'Contact') return org.deps.insertRecords(orgId, objectApiName, rows);
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    };
    const said: string[] = [];
    const running = new ForgeExecutor({ ...org.deps, insertRecords })
      .execute(
        graphOf(
          [graphNode('Account', 0), graphNode('Contact', 1)],
          [graphEdge('Account', 'Contact')],
        ),
        'src',
        'tgt',
        ({ message }) => said.push(message),
        streamed
          ? { stream: { store: ForgeRunStore.open(memoryRunFile()) } }
          : { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' },
      )
      .catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    const stopped = await running;

    expect(stopped).toMatchObject({ code: 'ORG_TEMPORARILY_UNREACHABLE' });
    expect(said.filter((line) => line.includes('Failed all'))).toEqual([]);
    expect(said).toContain(`Sent no Contact record: ${ROWS} not sent`);
    expect(partialSummaryOf(stopped)?.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        failedCount: ROWS,
        notSent: ROWS,
        code: 'ORG_TEMPORARILY_UNREACHABLE',
      }),
    ]);
  });
});
