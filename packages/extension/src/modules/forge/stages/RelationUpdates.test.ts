import { describe, expect, it } from 'vitest';
import { limitSplitting } from '../../../core/common/governorLimit.js';
import type { UpdateResult } from '../ForgeExecutor.js';
import { LockedSends } from './lockedSends.js';
import { RelationUpdates, RELATIONS_PER_UPDATE } from './RelationUpdates.js';

type Row = Record<string, unknown>;

const LOCKED = 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record';
const LIMITED =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: Relation_Trigger: System.LimitException: Too many SOQL queries: 101';

const relations = (count: number): Row[] =>
  Array.from({ length: count }, (_, n) => ({
    Id: `07kT${n}`,
    Roles: 'Evaluator',
    IsActive: false,
  }));

/** The updates of a run whose target answers each call as `answer` says, and what was sent and waited. */
function updates(answer: (rows: Row[], call: number) => Array<string | undefined>) {
  const calls: Row[][] = [];
  const waits: number[] = [];
  const splitting = limitSplitting();
  const lockedSends = new LockedSends();
  const through = new RelationUpdates({
    splitting,
    lockedSends,
    wait: async (ms) => void waits.push(ms),
  });
  const send = (records: Row[], stopped: () => boolean = () => false) =>
    through.send(
      async (_org, _object, rows) => {
        calls.push(rows);
        return answer(rows, calls.length).map((words, at): UpdateResult => ({
          id: String(rows[at]['Id']),
          success: words === undefined,
          errors: words === undefined ? [] : [words],
        }));
      },
      'tgt',
      records,
      { stopped },
    );
  return { send, calls, waits, splitting, lockedSends };
}

describe('RelationUpdates, the updates that give relations their fields', () => {
  it('sends again whole, after a wait, those alone the target could not lock a record for', async () => {
    const run = updates((rows, call) =>
      rows.map((row) => (call < 3 && row['Id'] === '07kT1' ? LOCKED : undefined)),
    );

    const { answers, stoppedBy } = await run.send(relations(3));

    expect(run.calls.map((rows) => rows.map((row) => row['Id']))).toEqual([
      ['07kT0', '07kT1', '07kT2'],
      ['07kT1'],
      ['07kT1'],
    ]);
    expect(run.calls[2][0]).toEqual({ Id: '07kT1', Roles: 'Evaluator', IsActive: false });
    expect(run.waits).toHaveLength(2);
    expect(answers.map((answer) => answer?.success)).toEqual([true, true, true]);
    expect(stoppedBy).toBeUndefined();
    expect(run.splitting.again.list()).toEqual([{ why: 'lock', calls: 2 }]);
    expect(run.lockedSends.summary().sentAgainForALock).toMatchObject([
      { write: 'update', rows: 1, tries: 2, written: 1, stillLocked: 0 },
    ]);
  });

  it('gives up on one after three sends more, and says how many times it went', async () => {
    const run = updates((rows) => rows.map(() => LOCKED));

    const { answers } = await run.send(relations(1));

    expect(run.calls).toHaveLength(4);
    expect(answers[0]?.errors[0]).toContain(`${LOCKED} — sent again 3 times`);
  });

  it('sends in smaller calls those a limit of the target’s automation refused', async () => {
    const run = updates((rows) => rows.map(() => (rows.length > 50 ? LIMITED : undefined)));

    const { answers } = await run.send(relations(RELATIONS_PER_UPDATE));

    expect(answers.every((answer) => answer?.success)).toBe(true);
    expect(run.calls.at(-1)?.length).toBeLessThanOrEqual(50);
  });

  it('sends nothing more once the run is cancelled: those locked keep their refusal, for the part that takes it up', async () => {
    const run = updates((rows) => rows.map(() => LOCKED));

    const { answers, stoppedBy } = await run.send(relations(2), () => run.calls.length > 0);

    expect(run.calls).toHaveLength(1);
    expect(run.waits).toEqual([]);
    expect(answers.map((answer) => answer?.errors)).toEqual([[LOCKED], [LOCKED]]);
    expect(stoppedBy).toBe('the run was cancelled before it was updated');
  });

  it('never sends again a call whose answer was lost, nor the ones after it', async () => {
    const run = updates((rows, call) => {
      if (call === 2) throw new Error('socket hang up');
      return rows.map(() => undefined);
    });

    const { answers, stoppedBy } = await run.send(relations(2 * RELATIONS_PER_UPDATE + 1));

    expect(run.calls).toHaveLength(2);
    expect(answers.filter((answer) => answer?.success)).toHaveLength(RELATIONS_PER_UPDATE);
    expect(answers[RELATIONS_PER_UPDATE]).toBeUndefined();
    expect(stoppedBy).toBe('socket hang up');
  });

  it('answers for every record, of the object it is made for, in the words of what stopped it', async () => {
    const calls: Array<[string, number]> = [];
    const tasks = new RelationUpdates({}, 'Task');

    const answers = await tasks.sendAll(
      async (_org, object, rows) => {
        calls.push([object, rows.length]);
        if (calls.length === 2) throw new Error('socket hang up');
        return rows.map((row): UpdateResult => ({
          id: String(row['Id']),
          success: true,
          errors: [],
        }));
      },
      'tgt',
      relations(RELATIONS_PER_UPDATE + 1),
      { stopped: () => false },
    );

    expect(calls).toEqual([
      ['Task', RELATIONS_PER_UPDATE],
      ['Task', 1],
    ]);
    expect(answers).toHaveLength(RELATIONS_PER_UPDATE + 1);
    expect(answers.at(-1)).toEqual({ success: false, errors: ['socket hang up'] });
  });
});
