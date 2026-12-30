import { describe, expect, it, vi } from 'vitest';

import { OrgToFill } from '../../../core/common/fillWhereLeft.js';
import { limitSplitting } from '../../../core/common/governorLimit.js';
import { OrgClock } from '../../../core/common/orgClock.js';
import type { ForgeExecutorDeps, UpdateResult } from '../ForgeExecutor.js';
import { StatusCalls, type StatusNotWritten, type StatusToWrite } from './StatusCalls.js';

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Update = NonNullable<ForgeExecutorDeps['updateRecords']>;
type Row = Record<string, unknown>;

const drafts = (...ids: string[]): StatusToWrite[] => ids.map((id) => ({ id, status: 'Draft' }));
const taken = (row: Row): UpdateResult => ({ id: String(row['Id']), success: true, errors: [] });
const never = (): never => {
  throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
};

/** Send each of `lists` through `answer`, then again what never arrived. */
async function send(
  answer: (rows: Row[], call: number) => UpdateResult[],
  lists: StatusToWrite[][],
  gone: () => boolean = () => false,
  leaveAfter?: number,
) {
  const calls: string[] = [];
  const update = vi.fn<Update>(async (_org, _object, rows) => {
    calls.push(rows.map((row) => String(row['Id'])).join(' '));
    return answer(rows, calls.length);
  });
  const settled = new Map<string, StatusNotWritten | undefined>();
  const statuses = new StatusCalls({
    update,
    targetOrgId: 'tgt',
    splitting: limitSplitting(),
    wait: async () => undefined,
    targetGone: gone,
  });
  const settle = ({ id }: StatusToWrite, notWritten?: StatusNotWritten): void => {
    // Told of each once: nothing is counted twice.
    expect(settled.has(id)).toBe(false);
    settled.set(id, notWritten);
  };
  for (const list of lists) await statuses.send('Order', list, settle);
  const before = new Set(settled.keys());
  await statuses.sendAgain(leaveAfter === undefined ? undefined : () => calls.length >= leaveAfter);
  return { calls, settled, before };
}

describe('the statuses of records someone may have given another', () => {
  const OF_SOMEONE = '005000000000002AAA';
  const CREATED = { CreatedDate: '2026-10-14T08:00:00.000+0000', CreatedById: '005RUN000000001' };

  /** Give `Activated` back to `held` drafts, of a target that answers `reads` in turn. */
  async function give(reads: Array<() => Row[]>, leftAs?: string) {
    const update = vi.fn<Update>(async (_org, _object, rows) => rows.map(taken));
    const sending = vi.fn();
    const settled = new Map<string, StatusNotWritten | undefined>();
    const queryRecords = vi.fn(async () => (reads.length > 1 ? reads.shift() : reads[0])?.() ?? []);
    const statuses = new StatusCalls({
      update,
      targetOrgId: 'tgt',
      splitting: limitSplitting(),
      wait: async () => undefined,
      sending,
      whereLeft: {
        org: new OrgToFill(queryRecords, new OrgClock({})),
        leftAs: async () => leftAs,
      },
    });
    const list = ['801a', '801b'].map((id) => ({ id, status: 'Activated' }));
    await statuses.send('Order', list, ({ id }, notWritten) => settled.set(id, notWritten));
    await statuses.sendAgain();
    return { sent: update.mock.calls.flatMap(([, , rows]) => rows), settled, sending };
  }
  const holding = (Id: string, Status: string): Row => ({
    Id,
    Status,
    ...CREATED,
    LastModifiedDate: '2026-10-14T08:05:00.000+0000',
    LastModifiedById: OF_SOMEONE,
  });

  it('go where the record is still a draft, and leave one it was given since', async () => {
    const { sent, settled, sending } = await give(
      [() => [holding('801a', 'Draft'), holding('801b', 'Cancelled')]],
      'Draft',
    );
    expect(sent).toEqual([{ Id: '801a', Status: 'Activated' }]);
    expect(sending.mock.calls).toEqual([['Order', [{ id: '801a', status: 'Activated' }]]]);
    expect([...settled]).toEqual([
      ['801a', undefined],
      ['801b', { errors: [], leftAsSet: true }],
    ]);
  });

  it('are as given where the record has that very status already', async () => {
    const { sent, settled } = await give(
      [() => [holding('801a', 'Activated'), holding('801b', 'Activated')]],
      'Draft',
    );
    expect(sent).toEqual([]);
    expect([...settled.values()]).toEqual([undefined, undefined]);
  });

  it('go again once a read the target did not answer has passed, and are left unsent when it never does', async () => {
    const cut = (): never => {
      throw new Error('socket hang up');
    };
    const drafts = (): Row[] => [holding('801a', 'Draft'), holding('801b', 'Draft')];
    expect((await give([cut, drafts], 'Draft')).sent).toHaveLength(2);

    const { sent, settled } = await give([cut], 'Draft');
    expect(sent).toEqual([]);
    expect([...settled.values()]).toEqual([
      { errors: [], unread: 'socket hang up' },
      { errors: [], unread: 'socket hang up' },
    ]);
  });

  it('are left unsent when the target would not say which status is a draft', async () => {
    const { sent, settled } = await give([() => []]);
    expect(sent).toEqual([]);
    expect(settled.get('801a')).toEqual({
      errors: [],
      unread: 'its Order statuses could not be read',
    });
  });
});

describe('StatusCalls', () => {
  it('sends the status each record is given, and tells what became of it', async () => {
    const { calls, settled } = await send(
      (rows) =>
        rows.map((row) =>
          row['Id'] === 'b' ? { id: 'b', success: false, errors: ['NO: not today'] } : taken(row),
        ),
      [drafts('a', 'b')],
    );

    expect(calls).toEqual(['a b']);
    expect([...settled]).toEqual([
      ['a', undefined],
      ['b', { errors: ['NO: not today'] }],
    ]);
  });

  it('sends once more, after the others, those no call brought to the target', async () => {
    const { calls, settled, before } = await send(
      (rows, call) => (call <= 4 ? never() : rows.map(taken)),
      [drafts('a', 'b'), drafts('c')],
    );

    expect(calls).toEqual(['a b', 'a b', 'a b', 'a b', 'c', 'a b']);
    expect([...before]).toEqual(['c']);
    expect([...settled.values()]).toEqual([undefined, undefined, undefined]);
  });

  it('sends no more of them once told to stop, and settles those left as never written', async () => {
    // The first list went once more, and the second was set aside for good.
    const { calls, settled } = await send(
      (rows, call) => (call <= 8 ? never() : rows.map(taken)),
      [drafts('a'), drafts('b')],
      undefined,
      9,
    );

    expect(calls).toHaveLength(9);
    expect([...settled]).toEqual([
      ['a', undefined],
      ['b', { errors: [] }],
    ]);
  });

  it('fails them when the target is still not there', async () => {
    const { settled } = await send(never, [drafts('a')]);

    expect(settled.get('a')).toEqual({ errors: ['connect ECONNREFUSED'] });
  });

  it('keeps aside none sent to a target already gone', async () => {
    const { calls, before } = await send(never, [drafts('a'), drafts('b')], () => true);

    expect(calls).toEqual(['a', 'b']);
    expect([...before]).toEqual(['a', 'b']);
  });

  it('says of one refused after an answer was lost that the target may have it', async () => {
    const { settled } = await send(
      () => [{ id: 'a', success: false, errors: ['NO: activated'], afterALostAnswer: true }],
      [drafts('a')],
    );

    expect(settled.get('a')).toEqual({ errors: ['NO: activated'], answerLost: true });
  });

  it('says of a call whose answer was lost that the target may have it, and sends it once', async () => {
    const { calls, settled } = await send(() => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }, [drafts('a')]);

    expect(calls).toEqual(['a']);
    expect(settled.get('a')).toEqual({ errors: ['socket hang up'], answerLost: true });
  });
});
