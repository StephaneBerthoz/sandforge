import { describe, it, expect, vi } from 'vitest';

import { OrgToFill } from '../../../core/common/fillWhereLeft.js';
import { limitSplitting } from '../../../core/common/governorLimit.js';
import { OrgClock } from '../../../core/common/orgClock.js';
import type { StatusCategories } from '../../../core/common/platformRecords.js';
import { ForgeRunStore, memoryRunFile, type HeldAs } from '../ForgeRunStore.js';
import {
  draftsAgain,
  draftsLeftAtAStop,
  draftsLeftByAStop,
  statusesToGiveBackNote,
  StatusesLookedAt,
  stillDrafts,
  type StatusOwed,
} from './DraftStatuses.js';
import type { StatusCallsInput } from './StatusCalls.js';

const owedTo = (count: number, objectApiName = 'Order'): StatusOwed[] =>
  Array.from({ length: count }, (_, i) => ({
    objectApiName,
    id: `${objectApiName}-${String(i + 1)}`,
    status: 'Activated',
  }));

describe('draftsLeftByAStop', () => {
  it('counts every record left a draft and names three of them with the status owed', () => {
    const report = draftsLeftByAStop('Order', 12, owedTo(12));

    expect(report).toMatchObject({ failedCount: 12, attemptedCount: 12, leftDraft: true });
    expect(report.samples.map(({ recordSummary }) => recordSummary)).toEqual([
      'Order Order-1 Status=Activated',
      'Order Order-2 Status=Activated',
      'Order Order-3 Status=Activated',
    ]);
  });

  it('says what gives each its status back, a status that needs records under it once they are in', () => {
    const [order] = draftsLeftByAStop('Order', 1, owedTo(1)).samples;
    const [contract] = draftsLeftByAStop('Contract', 1, owedTo(1, 'Contract')).samples;

    expect(order?.messages).toEqual([
      'The run stopped before giving it this status back: it stays a draft. The run that takes ' +
        'this one up, or a retry, gives it back; so does setting its Status to Activated in the ' +
        'target, once its OrderItem records are in.',
    ]);
    expect(contract?.messages[0]).toMatch(/ Status to Activated in the target\.$/);
  });
});

describe('draftsLeftAtAStop', () => {
  /** What a run that owes `Order-1` to `Order-4` leaves, one given back, one never made a draft. */
  const left = (store: ForgeRunStore | undefined, takenUp = false) => {
    const statusesLookedAt = new StatusesLookedAt();
    for (const { objectApiName, id, status } of store && !takenUp ? owedTo(4) : []) {
      store?.oweStatus(objectApiName, id, status);
    }
    if (!takenUp) {
      const [first, second, third] = owedTo(4);
      store?.gaveStatus('Order', first.id);
      statusesLookedAt.noteHeldAs(store, second, 'past');
      statusesLookedAt.noteHeldAs(store, third, 'unknown');
    }
    return draftsLeftAtAStop({
      ...(store ? { store } : {}),
      deferredStatuses: store ? [] : owedTo(4).slice(1),
      statusesLookedAt,
    });
  };
  const said = [
    expect.objectContaining({
      objectApiName: 'Order',
      failedCount: 2,
      leftDraft: true,
      samples: [
        {
          recordSummary: 'Order Order-3 Status=Activated',
          messages: [expect.stringContaining('never had its answer')],
        },
        {
          recordSummary: 'Order Order-4 Status=Activated',
          messages: [expect.stringContaining('it stays a draft')],
        },
      ],
    }),
  ];

  it.each([
    ['its journal owes', () => ForgeRunStore.open(memoryRunFile())],
    ['it holds', () => undefined],
  ])('leaves out those it never set back, of the statuses %s', (_which, store) => {
    expect(left(store())).toEqual(said);
  });

  it('leaves out those a part before it never set back', () => {
    const file = memoryRunFile();
    left(ForgeRunStore.open(file));
    const store = ForgeRunStore.open(file);
    store.beginPart(new Date());

    expect(left(store, true)).toEqual(said);
  });
});

const known: StatusCategories = {
  draft: 'Draft',
  categoryOf: new Map([
    ['Draft', 'Draft'],
    ['Being written', 'Draft'],
    ['Activated', 'Activated'],
  ]),
};

describe('stillDrafts', () => {
  const holding = (statuses: Record<string, string>) => ({
    targetOrgId: 'tgt',
    queryRecords: vi.fn(async () =>
      Object.entries(statuses).map(([Id, Status]) => ({ Id, Status })),
    ),
  });

  it('owes their status to the records any draft status still holds, and to no other', async () => {
    const org = holding({ 'Order-1': 'Draft', 'Order-2': 'Activated', 'Order-3': 'Being written' });

    // The fourth is no longer in the target.
    const { drafts, unread } = await stillDrafts(org, 'Order', owedTo(4), known);

    expect(drafts.map(({ id }) => id)).toEqual(['Order-1', 'Order-3']);
    expect(unread).toBeUndefined();
  });

  it('reports those the target would not tell of, and owes them nothing', async () => {
    const org = {
      targetOrgId: 'tgt',
      queryRecords: async () => {
        throw new Error('SERVER_UNAVAILABLE: later');
      },
    };

    const { drafts, unread } = await stillDrafts(org, 'Order', owedTo(5), known);

    expect(drafts).toEqual([]);
    expect(unread).toMatchObject({ failedCount: 5, attemptedCount: 5, leftDraft: true });
    expect(unread?.samples).toHaveLength(3);
    expect(unread?.samples[0]?.messages[0]).toContain('SERVER_UNAVAILABLE: later');
  });

  it('asks nothing when no status is owed', async () => {
    const org = holding({});
    expect(await stillDrafts(org, 'Order', [], known)).toEqual({ drafts: [] });
    expect(org.queryRecords).not.toHaveBeenCalled();
  });
});

describe('statusesToGiveBackNote', () => {
  it('counts the drafts without calling them failures', () => {
    expect(statusesToGiveBackNote('Order', 2)).toMatchObject({
      failedCount: 0,
      stage: 'scope',
      samples: [{ recordSummary: 'Order (2 left as drafts)' }],
    });
  });
});

describe('draftsAgain', () => {
  const run = async (
    update: StatusCallsInput['update'],
    statuses: Record<string, string>,
    {
      dryRun = false,
      gone = () => false,
      stopped = () => false,
      toFill,
    }: {
      dryRun?: boolean;
      gone?: () => boolean;
      stopped?: () => boolean;
      toFill?: OrgToFill;
    } = {},
  ) => {
    const owed: string[] = [];
    const released: string[] = [];
    const heldAs = new Map<string, HeldAs>();
    const done = await draftsAgain({
      org: {
        targetOrgId: 'tgt',
        queryRecords: async () => Object.entries(statuses).map(([Id, Status]) => ({ Id, Status })),
      },
      calls: {
        update,
        targetOrgId: 'tgt',
        splitting: limitSplitting(),
        wait: async () => undefined,
        targetGone: gone,
        stopped,
      },
      ...(toFill ? { toFill } : {}),
      objectApiName: 'Order',
      childApiName: 'OrderItem',
      ids: Object.keys(statuses),
      known,
      dryRun,
      owe: ({ id, status }) => owed.push(`${id} ${status}`),
      release: ({ id }) => released.push(id),
      noteHeldAs: ({ id }, as) => heldAs.set(id, as),
    });
    const held = (as: HeldAs) => [...heldAs].filter(([, is]) => is === as).map(([id]) => id);
    return { ...done, owed, released, asIs: held('past'), perhaps: held('unknown') };
  };

  it('leaves the status someone gives a record between its read and the call, and says so', async () => {
    const update = vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    );
    const toFill = new OrgToFill(
      async () => [
        { Id: '801A', Status: 'Activated' },
        { Id: '801B', Status: 'Cancelled' },
      ],
      new OrgClock({}),
    );
    const { count, report, released } = await run(
      update,
      { '801A': 'Activated', '801B': 'Activated' },
      { toFill },
    );
    expect(update.mock.calls.flatMap(([, , rows]) => rows)).toEqual([
      { Id: '801A', Status: 'Draft' },
    ]);
    expect(count).toBe(1);
    expect(released).toEqual(['801B']);
    expect(report?.samples).toEqual([
      {
        recordSummary: 'Order 801B Status=Activated',
        messages: [
          'Given another status since the run read it: left as it is.',
          expect.stringContaining('It takes no OrderItem as it is'),
        ],
      },
    ]);
  });

  it('asks only those past Draft, and owes each its status before the call', async () => {
    const update = vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    );

    // The last status is one the target does not list: nothing says it is past Draft.
    const done = await run(update, { a: 'Activated', b: 'Being written', c: 'Unlisted' });

    expect(update).toHaveBeenCalledExactlyOnceWith('tgt', 'Order', [{ Id: 'a', Status: 'Draft' }]);
    expect(done).toEqual({ count: 1, owed: ['a Activated'], released: [], asIs: [], perhaps: [] });
  });

  it('keeps owing the statuses of a call that threw, which may have been applied', async () => {
    const done = await run(
      async () => {
        throw new Error('ECONNRESET');
      },
      { a: 'Activated' },
    );

    expect(done).toEqual({
      count: 0,
      owed: ['a Activated'],
      released: [],
      asIs: [],
      perhaps: ['a'],
    });
  });

  it('keeps owing the status of one its target went before, and says it was never set back', async () => {
    let calls = 0;
    const done = await run(
      async () => {
        calls++;
        throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      },
      { a: 'Activated' },
      { gone: () => calls >= 4 },
    );

    expect(done).toEqual({
      count: 0,
      owed: ['a Activated'],
      released: [],
      asIs: ['a'],
      perhaps: [],
    });
  });

  it('asks again, in smaller calls, those refused together for a limit, and those locked', async () => {
    const LIMIT =
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Order_Trigger: System.LimitException: Too many SOQL queries: 101';
    let locked = true;
    const done = await run(
      async (_org, _object, rows) =>
        rows.map(({ Id }) => {
          const refusal =
            rows.length > 60 ? LIMIT : Id === 'Order-7' && locked ? 'UNABLE_TO_LOCK_ROW: no' : '';
          if (Id === 'Order-7' && rows.length <= 60) locked = false;
          return { id: String(Id), success: !refusal, errors: refusal ? [refusal] : [] };
        }),
      Object.fromEntries(owedTo(150).map(({ id }) => [id, 'Activated'])),
    );

    expect(done).toMatchObject({ count: 150, released: [] });
    expect(done.report).toBeUndefined();
  });

  it('makes no more drafts once the run is cancelled', async () => {
    let calls = 0;
    const done = await run(
      async (_org, _object, rows) => {
        calls++;
        return rows.map(({ Id }) => ({ id: String(Id), success: true, errors: [] }));
      },
      Object.fromEntries(owedTo(401).map(({ id }) => [id, 'Activated'])),
      { stopped: () => calls > 0 },
    );

    expect(done.count).toBe(200);
    expect(done.owed).toHaveLength(200);
  });

  it('sends no draft again once the run is cancelled, and keeps owing the statuses it asked for', async () => {
    let calls = 0;
    const done = await run(
      async (_org, _object, rows) => {
        calls++;
        if (calls <= 4) {
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        }
        return rows.map(({ Id }) => ({ id: String(Id), success: true, errors: [] }));
      },
      Object.fromEntries(owedTo(401).map(({ id }) => [id, 'Activated'])),
      // Cancelled once the second two hundred went, the first set aside.
      { stopped: () => calls > 4 },
    );

    expect(calls).toBe(5);
    expect(done).toMatchObject({ count: 200, released: [], perhaps: [] });
    expect(done.asIs).toEqual(owedTo(200).map(({ id }) => id));
    expect(done.owed).toHaveLength(400);
  });

  it('keeps owing the status of an order locked when the run was cancelled', async () => {
    let calls = 0;
    const done = await run(
      async (_org, _object, rows) => {
        calls++;
        return rows.map(({ Id }) => ({
          id: String(Id),
          success: false,
          errors: ['UNABLE_TO_LOCK_ROW: no'],
        }));
      },
      { a: 'Activated' },
      { stopped: () => calls > 0 },
    );

    expect(calls).toBe(1);
    expect(done).toEqual({
      count: 0,
      owed: ['a Activated'],
      released: [],
      asIs: ['a'],
      perhaps: [],
    });
  });

  it('says in a dry run that one the target would not take back stays a draft', async () => {
    const update = vi.fn();
    const { report } = await run(update, { a: 'Activated' }, { dryRun: true });

    expect(update).not.toHaveBeenCalled();
    expect(report?.samples[0]?.messages[0]).toContain(
      'Should the target refuse it that status then, it stays a draft, and the run says so.',
    );
  });

  it('releases each the target refused, and says its reason and what to do', async () => {
    const done = await run(
      async (_org, _object, rows) =>
        rows.map(({ Id }) => ({ id: String(Id), success: Id === 'a', errors: ['LOCKED: no'] })),
      { a: 'Activated', b: 'Activated' },
    );

    expect(done).toMatchObject({ count: 1, released: ['b'] });
    expect(done.report?.samples).toEqual([
      {
        recordSummary: 'Order b Status=Activated',
        messages: ['LOCKED: no', expect.stringContaining('set it to Draft in the target, retry')],
      },
    ]);
  });
});
