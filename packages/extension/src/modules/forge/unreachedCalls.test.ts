import { describe, it, expect, vi } from 'vitest';
import { CallsSentAgain } from '../../core/common/callsSentAgain.js';
import type { ForgeProgressEvent } from './ForgeExecutor.js';
import { UnreachedCalls, UPDATES_ALONE, waitingForTheTarget } from './unreachedCalls.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const unreachable = (): Error =>
  Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const lost = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

/** The writes of a run whose calls answer what `answers` holds, in turn, and are taken after. */
function aRun(answers: Array<() => Error>, state: { gone?: boolean; stopped?: boolean } = {}) {
  const waited: number[] = [];
  const said: ForgeProgressEvent[] = [];
  const answer = vi.fn(async (..._args: unknown[]): Promise<string> => {
    const next = answers.shift();
    if (next) throw next();
    return 'taken';
  });
  const calls = new UnreachedCalls(
    () => state.gone === true,
    () => state.stopped === true,
    async (ms) => void waited.push(ms),
  );
  const again = new CallsSentAgain();
  calls.begin((event) => void said.push(event), again);
  const deps = {
    updateRecords: answer,
    insertRecords: answer,
    insertAlone: answer,
    insertFile: answer,
    publishArticle: answer,
    bulkWriteRecords: answer,
    queryRecords: answer,
  };
  return { calls, deps, answer, waited, said, state, again };
}

describe('the waits of a run for a target no call reaches', () => {
  it.each([
    ['updateRecords', ['tgt', 'Contact', []], 'Contact'],
    ['insertRecords', ['tgt', 'Contact', []], 'Contact'],
    ['insertAlone', ['tgt', 'Contact', {}], 'Contact'],
    ['insertFile', ['tgt', { title: 'a' }], 'Files'],
    ['publishArticle', ['tgt', 'an id'], 'Articles'],
  ] as const)(
    'sends a call of %s again after a wait doubled each time',
    async (write, args, what) => {
      const { calls, deps, answer, waited, said, again } = aRun([
        unreachable,
        unreachable,
        unreachable,
      ]);

      await expect(calls.waitingOut(deps)[write](...args)).resolves.toBe('taken');

      expect(answer).toHaveBeenCalledTimes(4);
      // Three more requests than its gate priced, which the run's end says.
      expect(again.list()).toEqual([{ why: 'unreached', calls: 3 }]);
      expect(answer.mock.calls.every((sent) => sent[0] === 'tgt')).toBe(true);
      expect(waited).toHaveLength(3);
      // As the resends of a row: up to half of each wait is left to chance.
      [2_000, 4_000, 8_000].forEach((most, at) => {
        expect(waited[at]).toBeGreaterThanOrEqual(most / 2);
        expect(waited[at]).toBeLessThanOrEqual(most);
      });
      expect(said.map(({ message }) => message.replace(/in \d+ s/, 'in N s'))).toEqual(
        [1, 2, 3].map(
          (n) =>
            `[waiting] ${what}: a call never reached the target (connect ECONNREFUSED). ` +
            `Sent again in N s (${n} of 3).`,
        ),
      );
    },
  );

  it('throws what the fourth call threw', async () => {
    const { calls, deps, answer } = aRun(Array.from({ length: 5 }, () => unreachable));
    await expect(calls.waitingOut(deps).updateRecords('tgt', 'Case', [])).rejects.toThrow(
      'ECONNREFUSED',
    );
    expect(answer).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['one that may have written', 'updateRecords', lost, {}],
    ['a job', 'bulkWriteRecords', unreachable, {}],
    ['a read', 'queryRecords', unreachable, {}],
    ['any once the target was given up on', 'updateRecords', unreachable, { gone: true }],
    ['any once the run was cancelled', 'updateRecords', unreachable, { stopped: true }],
  ] as const)('never sends again %s', async (_what, write, threw, state) => {
    const { calls, deps, answer, waited, said } = aRun([threw], state);
    await expect(calls.waitingOut(deps)[write]('tgt', 'Case', [])).rejects.toThrow();
    expect(answer).toHaveBeenCalledTimes(1);
    expect([waited, said]).toEqual([[], []]);
  });

  it('sends nothing more once cancelled while it waited', async () => {
    const state: { stopped?: boolean } = {};
    const { calls, deps, answer } = aRun([unreachable], state);
    calls.begin(() => {
      state.stopped = true;
    });
    await expect(calls.waitingOut(deps).updateRecords('tgt', 'Case', [])).rejects.toThrow();
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it('leaves the inserts of rows to their writer, which waits for them itself', async () => {
    const { calls, deps, answer, waited } = aRun([unreachable, unreachable, unreachable]);
    const ofTheRows = calls.waitingOut(deps, UPDATES_ALONE);
    await expect(ofTheRows.insertRecords('tgt', 'Case', [])).rejects.toThrow();
    await expect(ofTheRows.insertAlone('tgt', 'Case', {})).rejects.toThrow();
    expect(waited).toEqual([]);
    await expect(ofTheRows.updateRecords('tgt', 'Case', [])).resolves.toBe('taken');
    expect(answer).toHaveBeenCalledTimes(4);
  });

  it('is said of no object of the graph, whose status it is not', () => {
    expect(waitingForTheTarget('Case', unreachable(), 2_400, 0)).toEqual({
      objectName: '__target__',
      status: 'running',
      progress: 0,
      message:
        '[waiting] Case: a call never reached the target (connect ECONNREFUSED). ' +
        'Sent again in 3 s (1 of 3).',
    });
  });
});
