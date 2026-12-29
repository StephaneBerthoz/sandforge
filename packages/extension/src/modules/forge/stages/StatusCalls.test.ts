import { describe, expect, it, vi } from 'vitest';

import { limitSplitting } from '../../../core/common/governorLimit.js';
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
