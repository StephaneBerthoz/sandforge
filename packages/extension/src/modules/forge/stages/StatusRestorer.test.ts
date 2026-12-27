import { describe, expect, it, vi } from 'vitest';
import type {
  ExecutionObjectError,
  ForgeExecutorDeps,
  ForgeProgressEvent,
  UpdateResult,
} from '../ForgeExecutor.js';
import { GOVERNOR_LIMIT_ALONE, limitSplitting } from '../../../core/common/governorLimit.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import type { StatusOrg } from './DraftStatuses.js';
import { LockedSends } from './lockedSends.js';
import { giveBackTheJournals, StatusRestorer, type OwedStatus } from './StatusRestorer.js';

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
  more: {
    stopped?: () => boolean;
    wait?: (ms: number) => Promise<void>;
    lockedSends?: LockedSends;
  } = {},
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

  it('counts the statuses sent again for a lock, given or refused for it to the last', async () => {
    const lockedSends = new LockedSends();

    await restore(
      (rows, call) =>
        rows.map((row) =>
          row['Id'] === orderId(0) || (call === 1 && row['Id'] === orderId(1))
            ? refused(row, LOCKED)
            : taken(row),
        ),
      [owed(3)],
      { lockedSends },
    );

    expect(lockedSends.summary().sentAgainForALock).toEqual([
      { objectApiName: ORDER, write: 'update', rows: 2, written: 1, stillLocked: 1, tries: 3 },
    ]);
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
        perhapsDraft: 2,
        samples: [
          {
            messages: [
              'socket hang up',
              'The answer never came: it has this status, or is still a draft. The run that takes ' +
                'this one up, or a retry, looks at it in the target, and gives it this status if ' +
                'it is; so does setting its Status to Activated there.',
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

describe('giveBackTheJournals', () => {
  /**
   * A part that takes up a run owing `Order` 1 to 4, and owes 5 itself: the
   * target holds 1 activated, 2 and 3 as drafts, and 4 no more.
   */
  async function takenUp(over: {
    lifecycleOf?: StatusOrg['lifecycleOf'];
    queryRecords?: StatusOrg['queryRecords'];
    cutShort?: string[];
  }) {
    const file = memoryRunFile();
    const first = ForgeRunStore.open(file);
    for (const n of [1, 2, 3, 4]) first.oweStatus(ORDER, orderId(n), 'Activated');
    first.close();
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());
    store.oweStatus(ORDER, orderId(5), 'Activated');
    const sent: string[] = [];
    const update: Update = async (_org, _object, rows) => {
      sent.push(...rows.map((row) => String(row['Id'])));
      return rows.map((row) =>
        row['Id'] === orderId(4)
          ? refused(row, 'ENTITY_IS_DELETED: entity is deleted')
          : taken(row),
      );
    };
    const errors: ExecutionObjectError[] = [];
    const restorer = new StatusRestorer({
      update,
      targetOrgId: 'tgt',
      splitting: limitSplitting(),
    });
    const asked: string[] = [];
    await giveBackTheJournals(
      {
        targetOrgId: 'tgt',
        errors,
        cutShort: new Set(over.cutShort ?? []),
        leftDrafts: new Set(),
      },
      {
        lifecycleOf:
          over.lifecycleOf ??
          (async () => ({
            draft: 'Draft',
            categoryOf: new Map([
              ['Draft', 'Draft'],
              ['Activated', 'Activated'],
            ]),
          })),
        queryRecords:
          over.queryRecords ??
          (async (_org, soql) => {
            asked.push(soql);
            return [
              { Id: orderId(1), Status: 'Activated' },
              { Id: orderId(2), Status: 'Draft' },
              { Id: orderId(3), Status: 'Draft' },
            ];
          }),
      },
      store,
      restorer,
    );
    await restorer.finish(() => undefined, errors);
    return { store, sent, asked, errors };
  }

  it('gives theirs to those a part before it owed that are drafts still, and to its own unasked', async () => {
    const { store, sent, asked, errors } = await takenUp({});

    expect(sent).toEqual([orderId(2), orderId(3), orderId(4), orderId(5)]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).not.toContain(orderId(5));
    expect(store.heldAs(orderId(1))).toBe('past');
    // The one deleted since is said, with the target's words.
    expect(errors).toMatchObject([
      { failedCount: 1, samples: [{ messages: ['ENTITY_IS_DELETED: entity is deleted', HOW] }] },
    ]);
    expect(errors[0]).not.toHaveProperty('perhapsDraft');
  });

  it.each([
    ['its records', { queryRecords: async () => Promise.reject(new Error('SERVER_UNAVAILABLE')) }],
    ['which statuses are drafts', { lifecycleOf: async () => undefined }],
  ])(
    'sends nothing to them while the target does not tell %s, and says so',
    async (_what, over) => {
      const { sent, errors } = await takenUp(over);

      expect(sent).toEqual([orderId(5)]);
      expect(errors).toMatchObject([
        {
          objectApiName: ORDER,
          failedCount: 4,
          attemptedCount: 5,
          leftDraft: true,
          perhapsDraft: 4,
        },
      ]);
      expect(errors[0]?.samples[0]?.messages[0]).toMatch(/^The target did not say whether/);
    },
  );

  it('leaves as drafts those whose products were never sent, but for one past Draft already', async () => {
    const { sent, errors } = await takenUp({ cutShort: ['OrderItem'] });

    expect(sent).toEqual([]);
    expect(errors).toMatchObject([{ failedCount: 4, leftDraft: true }]);
  });
});
