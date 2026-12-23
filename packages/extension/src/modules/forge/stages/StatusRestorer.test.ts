import { describe, expect, it, vi } from 'vitest';
import type {
  ExecutionObjectError,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  UpdateResult,
} from '../ForgeExecutor.js';
import { GOVERNOR_LIMIT_ALONE, limitSplitting } from '../../../core/common/governorLimit.js';
import { StatusRestorer, type OwedStatus } from './StatusRestorer.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Update = NonNullable<ForgeExecutorDeps['updateRecords']>;
type Row = Record<string, unknown>;

const ORDER = 'Order';
const orderId = (n: number): string => `801T${String(n).padStart(11, '0')}AAA`;

/** `n` orders owed the status they had in the source. */
const owed = (n: number): OwedStatus[] =>
  Array.from({ length: n }, (_, i) => ({ id: orderId(i), status: 'Activated' }));

const taken = (row: Row): UpdateResult => ({ id: String(row['Id']), success: true, errors: [] });
const refused = (row: Row, error: string): UpdateResult => ({
  id: String(row['Id']),
  success: false,
  errors: [error],
});

const LIMIT =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Order_Trigger: System.LimitException: Too many SOQL queries: 101';
const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
const HOW =
  'It stays a draft. Once the target takes it, a retry, or the run that takes this one up, gives ' +
  'it this status back; so does setting its Status to Activated in the target.';

/** Give `statuses` back through `answer`, one `give` per list, and what came of it. */
async function restore(
  answer: (rows: Row[], call: number) => UpdateResult[],
  statuses: readonly OwedStatus[][],
  more: { stopped?: () => boolean; wait?: (ms: number) => Promise<void> } = {},
) {
  const calls: Row[][] = [];
  const update = vi.fn<Update>(async (_org, _object, rows) => {
    calls.push(rows);
    return answer(rows, calls.length);
  });
  const given: string[] = [];
  const wait = vi.fn(more.wait ?? (async () => undefined));
  const events: ForgeProgressEvent[] = [];
  const errors: ExecutionObjectError[] = [];
  const restorer = new StatusRestorer({
    update,
    targetOrgId: 'tgt',
    splitting: limitSplitting(),
    onGiven: (_object, id) => given.push(id),
    ...more,
    wait,
  });
  for (const list of statuses) await restorer.give(ORDER, list);
  await restorer.finish((event) => events.push(event), errors);
  return { calls, given, wait, events, errors };
}

describe('StatusRestorer', () => {
  it('sends the statuses a call was refused for a limit again in smaller calls, and gives each back', async () => {
    const { calls, given, events, errors } = await restore(
      (rows) => rows.map((row) => (rows.length > 60 ? refused(row, LIMIT) : taken(row))),
      [owed(200)],
    );

    expect(calls[0]).toHaveLength(200);
    expect(calls[0][0]).toEqual({ Id: orderId(0), Status: 'Activated' });
    expect(Math.max(...calls.slice(-2).map((rows) => rows.length))).toBeLessThanOrEqual(60);
    expect([...given].sort()).toEqual(owed(200).map(({ id }) => id));
    expect(errors).toEqual([]);
    expect(events).toEqual([
      {
        objectName: ORDER,
        status: 'done',
        progress: 100,
        message: 'Restored the status of 200/200 Order records written as drafts',
      },
    ]);
  });

  it('says of a status refused for a limit on its own that it was sent so', async () => {
    const { errors } = await restore((rows) => rows.map((row) => refused(row, LIMIT)), [owed(1)]);

    expect(errors).toEqual([
      {
        objectApiName: ORDER,
        stage: 'insert',
        failedCount: 1,
        attemptedCount: 1,
        samples: [
          {
            recordSummary: `Order ${orderId(0)} Status=Activated`,
            messages: [LIMIT, GOVERNOR_LIMIT_ALONE, HOW],
          },
        ],
        leftDraft: true,
      },
    ]);
  });

  it('reports those the target refused as left drafts, the last call with those before it, each object apart', async () => {
    const update = vi.fn<Update>(async (_org, _object, rows) =>
      rows.map((row) => refused(row, 'FIELD_CUSTOM_VALIDATION_EXCEPTION: not today')),
    );
    const errors: ExecutionObjectError[] = [];
    const restorer = new StatusRestorer({
      update,
      targetOrgId: 'tgt',
      splitting: limitSplitting(),
    });
    await restorer.give(ORDER, owed(200));
    await restorer.give(ORDER, owed(1));
    await restorer.give('Contract', [{ id: '800T00000000001AAA', status: 'Activated' }]);
    await restorer.finish(() => undefined, errors);

    expect(errors).toEqual([
      expect.objectContaining({
        objectApiName: ORDER,
        failedCount: 201,
        attemptedCount: 201,
        leftDraft: true,
      }),
      expect.objectContaining({
        objectApiName: 'Contract',
        failedCount: 1,
        attemptedCount: 1,
        leftDraft: true,
      }),
    ]);
  });

  it('sends again, after a wait, only the statuses a locked record had refused', async () => {
    const { calls, given, wait, errors } = await restore(
      (rows, call) =>
        rows.map((row, i) => (call === 1 && i === 1 ? refused(row, LOCKED) : taken(row))),
      [owed(3)],
    );

    expect(calls.map((rows) => rows.map((row) => row['Id']))).toEqual([
      [orderId(0), orderId(1), orderId(2)],
      [orderId(1)],
    ]);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(given).toEqual([orderId(0), orderId(2), orderId(1)]);
    expect(errors).toEqual([]);
  });

  it('sends again a call that never reached the target', async () => {
    const { calls, errors } = await restore(
      (rows, call) => {
        if (call === 1) {
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        }
        return rows.map(taken);
      },
      [owed(2)],
    );

    expect(calls).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('gives their status to the orders of a call the target went before, once it took those after them', async () => {
    const { calls, given, events, errors } = await restore(
      (rows, call) => {
        if (call <= 4) {
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        }
        return rows.map(taken);
      },
      [owed(2), [{ id: orderId(2), status: 'Activated' }]],
    );

    expect(calls).toHaveLength(6);
    expect(given).toEqual([orderId(2), orderId(0), orderId(1)]);
    expect(errors).toEqual([]);
    expect(events.map((event) => event.message)).toEqual([
      'Restored the status of 3/3 Order records written as drafts',
    ]);
  });

  it('gives their status once more to the orders set aside, the run cancelled since', async () => {
    let calls = 0;
    const { given, errors } = await restore(
      (rows, call) => {
        calls = call;
        if (call <= 4) {
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        }
        return rows.map(taken);
      },
      [owed(2), [{ id: orderId(2), status: 'Activated' }]],
      { stopped: () => calls > 4 },
    );

    expect(given).toEqual([orderId(2), orderId(0), orderId(1)]);
    expect(errors).toEqual([]);
  });

  it('never sends again a call whose answer was lost: what an update fires would fire twice', async () => {
    const { calls, given, errors } = await restore(() => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }, [owed(2)]);

    expect(calls).toHaveLength(1);
    expect(given).toEqual([]);
    expect(errors).toMatchObject([
      {
        failedCount: 2,
        attemptedCount: 2,
        samples: [
          {
            messages: [
              'socket hang up',
              'The answer never came: it has this status, or is still a draft. Look at it in the ' +
                'target, and set its Status to Activated if it is.',
            ],
          },
          {},
        ],
      },
    ]);
  });

  it('fails with the refusal it had once sent again three times', async () => {
    const { calls, errors } = await restore(
      (rows) => rows.map((row) => refused(row, LOCKED)),
      [owed(1)],
    );

    expect(calls).toHaveLength(4);
    expect(errors).toMatchObject([{ failedCount: 1, samples: [{ messages: [LOCKED, HOW] }] }]);
  });

  it('sends nothing again once the run is cancelled, and keeps the refusal', async () => {
    let cancelled = false;
    const { calls, errors } = await restore(
      (rows) => rows.map((row) => refused(row, LOCKED)),
      [owed(1)],
      {
        stopped: () => cancelled,
        wait: async () => {
          cancelled = true;
        },
      },
    );

    expect(calls).toHaveLength(1);
    expect(errors).toMatchObject([{ failedCount: 1, samples: [{ messages: [LOCKED, HOW] }] }]);
  });

  it('counts an object given back in several parts as one, and a short answer as no success', async () => {
    const { events, errors } = await restore(
      (rows, call) => (call === 1 ? rows.slice(1).map(taken) : rows.map(taken)),
      [owed(2), owed(3)],
    );

    expect(events.map((event) => event.message)).toEqual([
      'Restored the status of 4/5 Order records written as drafts',
    ]);
    expect(errors).toMatchObject([
      {
        failedCount: 1,
        attemptedCount: 5,
        samples: [{ messages: ['No result returned for the status update', HOW] }],
      },
    ]);
  });
});
