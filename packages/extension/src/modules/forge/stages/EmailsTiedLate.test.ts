import { describe, expect, it, vi } from 'vitest';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import { EmailsTiedLate, type TasksOfTheTies, type TiesOfTheRun } from './EmailsTiedLate.js';
import type { CleanedRecord } from './RecordCleaner.js';

/*
 * What a Retry makes of the tasks of the emails it ties; what Salesforce does
 * of them is in lateEmailTies.test.ts, a whole run in
 * ForgeExecutor.emailTasks.test.ts.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
/** The copy of a record. */
const copy = (sourceId: string): string => `${sourceId.slice(0, 3)}9${sourceId.slice(4)}`;

const EMAIL = id('02s', 1);
const CASE = id('500', 1);
const [KIM, LEE] = [id('003', 1), id('003', 2)];
const [OF_KIM, OF_LEE] = [id('00T', 1), id('00T', 2)];
const [AGAIN_KIM, AGAIN_LEE] = [id('00T', 71), id('00T', 72)];
const FIELDS = ['Subject', 'Description', 'WhoId', 'WhatId', 'TaskSubtype'].map((name) => ({
  name,
  createable: true,
  updateable: name !== 'TaskSubtype',
}));

const task = (Id: string, WhoId: string) => ({ Id, TaskSubtype: 'Email', WhoId, WhatId: CASE });
const ROWS = [task(OF_KIM, KIM), task(OF_LEE, LEE)];

/** A run whose tables are in `map`, by source id: the run retried wrote them all. */
const run = (over: Partial<TiesOfTheRun> = {}) => {
  const map = new Map([EMAIL, CASE, KIM, LEE, OF_KIM, OF_LEE].map((each) => [each, copy(each)]));
  const created = new Set<string>();
  return {
    map,
    created,
    config: { writtenBefore: { byTheRunRetried: () => true } },
    remapper: {
      get: (sourceId: string) => map.get(sourceId),
      add: (sourceId: string, targetId: string) => {
        map.set(sourceId, targetId);
        created.add(sourceId);
      },
      addExisting: (sourceId: string, targetId: string) => void map.set(sourceId, targetId),
    },
    simulated: null,
    ...over,
  };
};

const relation = (who: string | null): CleanedRecord =>
  ({
    source: { EmailMessageId: EMAIL, RelationId: who },
    cleaned: { EmailMessageId: copy(EMAIL), RelationId: who && copy(who) },
  }) as unknown as CleanedRecord;

/** A task of the target, of a contact's copy. */
const held = (Id: string, who: string, over: FakeRow = {}): FakeRow => ({
  ...task(Id, copy(who)),
  WhatId: copy(CASE),
  Subject: 'Email: Hello',
  Description: 'By Salesforce',
  CreatedById: id('005', 1),
  CreatedDate: new Date().toISOString(),
  ...over,
});

/**
 * A target whose email names `named` until it is tied, then the first of the
 * tasks Salesforce wrote; and the Retry that ties it.
 */
function late(named: string | null, standing: string[]) {
  const tables: Record<string, FakeRow[]> = {
    EmailMessage: [{ Id: copy(EMAIL), ActivityId: named }],
    EmailMessageRelation: [],
    Task: standing.map((each) =>
      held(each, each === copy(OF_LEE) ? LEE : KIM, {
        Description: 'Typed',
        CreatedDate: '2026-02-01T10:00:00.000+0000',
      }),
    ),
  };
  const query = vi.fn(async (soql: string) => selectRows(tables, soql));
  const taken = new Set([OF_KIM, OF_LEE].map((each) => copy(each).slice(0, 15)));
  const ties = new EmailsTiedLate(query, async () => FIELDS, taken);
  for (const each of [OF_KIM, OF_LEE]) ties.wroteBefore(each, copy(each));
  const tie = (...tasks: FakeRow[]): void => {
    tables['EmailMessage'][0]['ActivityId'] = tasks[0]['Id'];
    tables['Task'] = [...tables['Task'].filter((each) => each['Id'] !== named), ...tasks];
    tables['EmailMessageRelation'] = tasks.map((each, n) => ({
      Id: id('0CZ', n),
      EmailMessageId: copy(EMAIL),
      RelationId: each['WhoId'],
      SystemModstamp: each['CreatedDate'],
    }));
  };
  const to = {
    withItsEmail: vi.fn(),
    remove: vi.fn(async (ids: string[]) => ids.map(() => ({ success: true, errors: [] }))),
    update: vi.fn(async (rows: Array<Record<string, unknown>>) =>
      rows.map(() => ({ success: true, errors: [] })),
    ),
    insert: vi.fn(async (rows: Array<Record<string, unknown>>) =>
      rows.map((_, n) => ({ id: id('00T', 90 + n), success: true, errors: [] })),
    ),
  } satisfies TasksOfTheTies;
  return { query, taken, ties, tie, to, tables };
}

const words = (errors: Array<{ samples: Array<{ messages: string[] }> }>): string =>
  errors.flatMap(({ samples }) => samples.flatMap(({ messages }) => messages)).join(' ');

describe('EmailsTiedLate', () => {
  it('deletes Salesforce’s tasks where the run retried wrote them, and says it', async () => {
    const { ties, tie, to, taken } = late(null, [copy(OF_KIM), copy(OF_LEE)]);
    await ties.about(run(), [relation(KIM), relation(LEE)]);
    tie(held(AGAIN_KIM, KIM), held(AGAIN_LEE, LEE));

    const errors = await ties.settle(run(), to);

    expect(to.remove.mock.calls).toEqual([[[AGAIN_KIM, AGAIN_LEE]]]);
    expect(words(errors)).toBe('2 deleted: the run retried had written them already.');
    // Deleted, they stand for none another email may name.
    expect(taken.has(AGAIN_KIM.slice(0, 15))).toBe(true);
  });

  it('maps the source’s task to the one Salesforce wrote for the one it deleted, and writes its relations again', async () => {
    const { ties, tie, to } = late(copy(OF_KIM), [copy(OF_KIM), copy(OF_LEE)]);
    const retry = run();
    await ties.about(retry, [relation(KIM), relation(LEE)]);
    tie(held(AGAIN_KIM, KIM), held(AGAIN_LEE, LEE));

    const errors = await ties.settle(retry, to);

    expect(retry.map.get(OF_KIM)).toBe(AGAIN_KIM);
    expect(to.update.mock.calls).toEqual([
      [[{ Id: AGAIN_KIM, Description: 'Typed' }], expect.any(Function)],
    ]);
    expect(to.withItsEmail.mock.calls).toEqual([[OF_KIM]]);
    expect(to.remove.mock.calls).toEqual([[[AGAIN_LEE]]]);
    expect(words(errors)).toContain('1 written by the platform in place of one it deleted');
    // The task is in the target; its relations went to the recycle bin with the other.
    expect((await ties.writtenAgain(retry, 'Task', ROWS)).size).toBe(0);
    const relations = ROWS.map((row) => ({ Id: row.Id.replace('00T', '0RT'), TaskId: row.Id }));
    expect([...(await ties.writtenAgain(retry, 'TaskRelation', relations))]).toEqual([
      relations[0],
    ]);
    expect((await ties.writtenAgain(retry, 'Contact', relations)).size).toBe(0);
  });

  it('counts as the run’s own the task it makes again, Salesforce having written none for its contact', async () => {
    const { ties, tie, to } = late(copy(OF_KIM), [copy(OF_KIM), copy(OF_LEE)]);
    const retry = run();
    await ties.about(retry, [relation(LEE)]);
    tie(held(AGAIN_LEE, LEE));

    const errors = await ties.settle(retry, to);

    expect(to.insert.mock.calls[0][0]).toEqual([
      expect.objectContaining({ Description: 'Typed', WhoId: copy(KIM), TaskSubtype: 'Email' }),
    ]);
    expect(retry.map.get(OF_KIM)).toBe(id('00T', 90));
    expect([...retry.created]).toEqual([OF_KIM]);
    expect(to.withItsEmail).not.toHaveBeenCalled();
    expect(words(errors)).toContain('1 made again as it was');
  });

  it('writes again a task that is not there, rather than delete the one that stands for it', async () => {
    const { ties, tie, to } = late(null, [copy(OF_KIM)]);
    const retry = run();
    await ties.about(retry, [relation(LEE)]);
    tie(held(AGAIN_LEE, LEE));

    await ties.settle(retry, to);

    expect(to.remove).not.toHaveBeenCalled();
    expect([...ties.free]).toEqual([AGAIN_LEE.slice(0, 15)]);
    expect([...(await ties.writtenAgain(retry, 'Task', ROWS))]).toEqual([ROWS[1]]);
  });

  it('asks nothing of emails the run writes itself, of relations by address, nor for a simulation', async () => {
    const { query, ties, to } = late(null, []);

    await ties.about(run({ config: { writtenBefore: { byTheRunRetried: () => false } } }), [
      relation(KIM),
    ]);
    await ties.about(run(), [relation(null)]);
    await ties.about(run({ simulated: {} }), [relation(KIM)]);

    expect(await ties.settle(run(), to)).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('says those it could not delete, and those it could not make again, and why', async () => {
    const { ties, tie, to } = late(copy(OF_KIM), [copy(OF_KIM), copy(OF_LEE)]);
    await ties.about(run(), [relation(LEE)]);
    tie(held(AGAIN_LEE, LEE));

    const errors = await ties.settle(run(), {
      ...to,
      remove: async () => {
        throw new Error('No delete on tasks');
      },
      insert: async () => [{ success: false, errors: ['A rule wants a phone'] }],
    });

    expect(words(errors)).toContain(
      `1 stand beside those the run retried wrote, for you to delete (${AGAIN_LEE}): ` +
        'No delete on tasks',
    );
    expect(words(errors)).toContain(
      `1 deleted by the platform and not made again, in the target's recycle bin ` +
        `(${copy(OF_KIM)}): A rule wants a phone`,
    );
  });

  it('says what it could not read', async () => {
    const { query, ties, tie, to } = late(null, [copy(OF_KIM)]);
    await ties.about(run(), [relation(KIM)]);
    tie(held(AGAIN_KIM, KIM));
    query.mockRejectedValue(new Error('Then'));

    expect(words(await ties.settle(run(), to))).toBe(
      'Not all looked up: some may stand beside those the run retried wrote. Then',
    );
    expect(to.remove).not.toHaveBeenCalled();
  });
});
