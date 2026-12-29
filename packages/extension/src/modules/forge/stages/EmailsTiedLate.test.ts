import { describe, expect, it, vi } from 'vitest';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import { EmailsTiedLate, type TiesOfTheRun } from './EmailsTiedLate.js';
import type { CleanedRecord } from './RecordCleaner.js';

/*
 * What Salesforce does of the tasks of an email a Retry ties; a whole run is
 * in ForgeExecutor.emailTasks.test.ts.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
/** The copy of a record. */
const copy = (sourceId: string): string => `${sourceId.slice(0, 3)}9${sourceId.slice(4)}`;

const EMAIL = id('02s', 1);
const CASE = id('500', 1);
const [KIM, LEE] = [id('003', 1), id('003', 2)];
const [OF_KIM, OF_LEE] = [id('00T', 1), id('00T', 2)];
const [AGAIN_KIM, AGAIN_LEE, BY_HAND] = [id('00T', 71), id('00T', 72), id('00T', 73)];

const task = (Id: string, WhoId: string) => ({ Id, TaskSubtype: 'Email', WhoId, WhatId: CASE });
const ROWS = [task(OF_KIM, KIM), task(OF_LEE, LEE)];

const run = (over: Partial<TiesOfTheRun> = {}): TiesOfTheRun => ({
  config: { writtenBefore: { byTheRunRetried: () => true } },
  remapper: { get: (sourceId) => (sourceId === '' ? undefined : copy(sourceId)) },
  simulated: null,
  ...over,
});

const relation = (who: string | null): CleanedRecord =>
  ({
    source: { EmailMessageId: EMAIL, RelationId: who },
    cleaned: { EmailMessageId: copy(EMAIL), RelationId: who && copy(who) },
  }) as unknown as CleanedRecord;

/** Salesforce's task of a contact, as it made it. */
const theirs = (Id: string, who: string, over: FakeRow = {}): FakeRow => ({
  ...task(Id, copy(who)),
  WhatId: copy(CASE),
  Subject: 'Email: Hello',
  CreatedById: id('005', 1),
  CreatedDate: '2026-03-01T10:00:00.000+0000',
  LastModifiedDate: '2026-03-01T10:00:00.000+0000',
  ...over,
});

/** A target whose email names `named` until it is tied, then Salesforce's of Kim. */
function target(named: string | null, standing: string[]) {
  const tables: Record<string, FakeRow[]> = {
    EmailMessage: [{ Id: copy(EMAIL), ActivityId: named }],
    Task: standing.map((each) => ({ Id: each })),
  };
  const query = vi.fn(async (soql: string) => selectRows(tables, soql));
  const tie = (...tasks: FakeRow[]): void => {
    tables['EmailMessage'][0]['ActivityId'] = tasks[0]['Id'];
    tables['Task'] = [...tables['Task'].filter((each) => each['Id'] !== named), ...tasks];
  };
  return { query, tie };
}

const removing = () =>
  vi.fn(async (ids: string[]) => ids.map((each) => ({ id: each, success: true, errors: [] })));

const words = (errors: Array<{ samples: Array<{ messages: string[] }> }>): string =>
  errors.flatMap(({ samples }) => samples.flatMap(({ messages }) => messages)).join(' ');

describe('EmailsTiedLate', () => {
  it('deletes Salesforce’s tasks where the run retried wrote them, and none a person made since', async () => {
    const { query, tie } = target(null, [copy(OF_KIM), copy(OF_LEE)]);
    const taken = new Set([OF_KIM, OF_LEE].map((each) => copy(each).slice(0, 15)));
    const late = new EmailsTiedLate(query, taken);
    await late.about(run(), [relation(KIM), relation(LEE)]);
    tie(
      theirs(AGAIN_KIM, KIM),
      theirs(AGAIN_LEE, LEE),
      theirs(BY_HAND, LEE, { CreatedDate: '2026-03-01T10:05:00.000+0000' }),
    );
    const remove = removing();

    const { again, errors } = await late.settle(run(), ROWS, remove);

    expect(again.size).toBe(0);
    expect(remove.mock.calls).toEqual([[[AGAIN_KIM, AGAIN_LEE]]]);
    expect(words(errors)).toBe('2 deleted: the run retried had written them already.');
    // Deleted, they stand for none another email may name.
    expect(taken.has(AGAIN_KIM.slice(0, 15))).toBe(true);
  });

  it('writes again the task Salesforce deleted, whose own is kept for it', async () => {
    const { query, tie } = target(copy(OF_KIM), [copy(OF_KIM), copy(OF_LEE)]);
    const late = new EmailsTiedLate(query, new Set());
    await late.about(run(), [relation(KIM), relation(LEE)]);
    tie(theirs(AGAIN_KIM, KIM), theirs(AGAIN_LEE, LEE));
    const remove = removing();

    const { again } = await late.settle(run(), ROWS, remove);

    expect([...again]).toEqual([ROWS[0]]);
    expect(remove.mock.calls).toEqual([[[AGAIN_LEE]]]);
    // With the relations that went to the recycle bin with it.
    const relations = ROWS.map((row) => ({ Id: row.Id.replace('00T', '0RT'), TaskId: row.Id }));
    expect([...late.relationsAgain('TaskRelation', relations)]).toEqual([relations[0]]);
    expect(late.relationsAgain('Contact', relations).size).toBe(0);
  });

  it('writes again a task that is not there, rather than delete the one that stands for it', async () => {
    const { query, tie } = target(null, [copy(OF_KIM)]);
    const late = new EmailsTiedLate(query, new Set());
    await late.about(run(), [relation(LEE)]);
    tie(theirs(AGAIN_LEE, LEE));
    const remove = removing();

    const { again } = await late.settle(run(), ROWS, remove);

    expect([...again]).toEqual([ROWS[1]]);
    expect(remove).not.toHaveBeenCalled();
  });

  it('asks nothing of emails the run writes itself, of relations by address, nor for a simulation', async () => {
    const { query } = target(null, []);
    const late = new EmailsTiedLate(query, new Set());

    await late.about(run({ config: { writtenBefore: { byTheRunRetried: () => false } } }), [
      relation(KIM),
    ]);
    await late.about(run(), [relation(null)]);
    await late.about(run({ simulated: {} }), [relation(KIM)]);
    const { again, errors } = await late.settle(run(), ROWS, removing());

    expect([again.size, errors]).toEqual([0, []]);
    expect(query).not.toHaveBeenCalled();
  });

  it('says those it could not delete, and why', async () => {
    const { query, tie } = target(null, [copy(OF_KIM)]);
    const late = new EmailsTiedLate(query, new Set());
    await late.about(run(), [relation(KIM)]);
    tie(theirs(AGAIN_KIM, KIM));

    const { errors } = await late.settle(run(), ROWS, async () => {
      throw new Error('No delete on tasks');
    });

    expect(words(errors)).toBe(
      `1 stand beside those the run retried wrote, for you to delete (${AGAIN_KIM}): ` +
        'No delete on tasks',
    );
  });

  it('says, once, what it could not read, and deletes nothing then', async () => {
    const { query, tie } = target(null, [copy(OF_KIM)]);
    const late = new EmailsTiedLate(query, new Set());
    query.mockRejectedValueOnce(new Error('First'));
    await late.about(run(), [relation(KIM)]);
    tie(theirs(AGAIN_KIM, KIM));
    query.mockRejectedValue(new Error('Then'));
    const remove = removing();

    const said = words((await late.settle(run(), ROWS, remove)).errors);

    expect(said).toContain('was not read before it was tied (First)');
    expect(said).toContain(
      'Not looked up: they may stand beside those the run retried wrote. Then',
    );
    expect(remove).not.toHaveBeenCalled();
    expect((await late.settle(run(), ROWS, remove)).errors).toEqual([]);
  });
});
