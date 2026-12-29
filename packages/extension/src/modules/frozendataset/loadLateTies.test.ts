import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK } from '../../core/common/platformRecords.js';
import { EmailTarget } from '../../test/emailTarget.js';
import { LoadLateTies, type LateTiesDeps } from './loadLateTies.js';

const EMAIL = 'EmailMessage-000001';
const KIM = 'Contact-000001';
const LEE = 'Contact-000002';
const TASK_OF_KIM = `${TASK}-000001`;
const TASK_OF_LEE = `${TASK}-000002`;
const TYPED = { Status: 'Waiting on someone else', Description: 'Typed here' };

const relation = (n: number, email: string, who: string) => ({
  referenceId: `EmailMessageRelation-00000${n}`,
  fields: { EmailMessageId: email, RelationId: who },
});
const RELATIONS = [relation(1, EMAIL, KIM), relation(2, EMAIL, LEE)];

describe('LoadLateTies', () => {
  let target: EmailTarget;
  let mapping: Map<string, string>;
  let reused: Set<string>;
  let judge: ReturnType<typeof vi.fn<LateTiesDeps['judge']>>;
  let typed: string;

  /** The target ties the email to both contacts, as the load's relations have it. */
  const tie = (): void => {
    const [EmailMessageId, kim, lee] = [EMAIL, KIM, LEE].map((key) => mapping.get(key) as string);
    target.insert('EmailMessageRelation', [
      {
        EmailMessageId,
        RelationId: kim,
        RelationType: 'ToAddress',
        RelationAddress: 'kim@example.com',
      },
      {
        EmailMessageId,
        RelationId: lee,
        RelationType: 'CcAddress',
        RelationAddress: 'lee@example.com',
      },
    ]);
  };
  const late = (writes: Partial<LateTiesDeps['writes']> = {}): LoadLateTies =>
    new LoadLateTies({
      query: async (soql) => target.query(soql),
      fields: async () =>
        ['Status', 'Description', 'WhoId', 'WhatId', 'Subject'].map((name) => ({
          name,
          createable: true,
          updateable: true,
        })),
      judge,
      writes: {
        insert: async (rows) => target.insert('Task', rows),
        update: async (rows) => target.update('Task', rows),
        remove: async (ids) => target.remove(ids),
        ...writes,
      },
    });
  const tasks = (): string[] =>
    target.tables['Task'].map((task) => `${task['WhoId']} ${task['Status']}`);

  beforeEach(() => {
    judge = vi.fn<LateTiesDeps['judge']>(async () => undefined);
    target = new EmailTarget();
    const [kim, lee] = target
      .insert('Contact', [
        { LastName: 'Kim', Email: 'kim@example.com' },
        { LastName: 'Lee', Email: 'lee@example.com' },
      ])
      .map(({ id }) => id);
    const [email] = target.insert('EmailMessage', [
      {
        Subject: 'Hi',
        ParentId: '500TGT000000009AAA',
        ToAddress: 'kim@example.com',
        CcAddress: 'lee@example.com',
      },
    ]);
    [{ id: typed }] = target.insert('Task', [
      { TaskSubtype: 'Email', WhoId: kim, WhatId: '500TGT000000009AAA', Subject: 'Hi', ...TYPED },
    ]);
    target.tables['EmailMessage'][0]['ActivityId'] = typed;
    mapping = new Map([
      [EMAIL, email.id],
      [KIM, kim],
      [LEE, lee],
    ]);
    reused = new Set([EMAIL]);
  });

  it('gives the task written in place of one the platform deleted what that one held, and leaves the other to the dataset’s', async () => {
    const ties = late();
    await ties.about(RELATIONS, mapping, reused);
    tie();

    const said = await ties.settle(mapping, reused);

    expect(tasks()).toEqual([
      `${mapping.get(KIM)} ${TYPED.Status}`,
      `${mapping.get(LEE)} Completed`,
    ]);
    expect([...ties.free]).toEqual([String(target.tables['Task'][1]['Id']).slice(0, 15)]);
    expect(said).toEqual({
      emails: 1,
      notes: [
        '1 task(s) the platform deleted as the load tied their emails: the ones it wrote in ' +
          'their place were given what they held',
      ],
    });
    expect(judge.mock.calls).toEqual([['update', 1]]);
  });

  it('maps the dataset’s task found by its key to the one in its place, and deletes the one written beside another', async () => {
    const [own] = target.insert('Task', [
      {
        TaskSubtype: 'Email',
        WhoId: mapping.get(LEE),
        WhatId: '500TGT000000009AAA',
        Subject: 'Hi',
        Status: 'Deferred',
      },
    ]);
    mapping.set(TASK_OF_KIM, typed).set(TASK_OF_LEE, own.id);
    reused.add(TASK_OF_KIM).add(TASK_OF_LEE);
    const ties = late();
    await ties.about(RELATIONS, mapping, reused);
    tie();

    const said = await ties.settle(mapping, reused);

    expect(tasks().sort()).toEqual(
      [`${mapping.get(KIM)} ${TYPED.Status}`, `${mapping.get(LEE)} Deferred`].sort(),
    );
    expect(mapping.get(TASK_OF_KIM)).not.toBe(typed);
    expect(target.tables['Task'].map(({ Id }) => Id)).toContain(mapping.get(TASK_OF_KIM));
    expect(ties.free.size).toBe(0);
    expect(said?.notes[1]).toBe(
      '1 task(s) the platform wrote for a contact who had theirs already: deleted',
    );
    expect(said?.short).toBeUndefined();
  });

  it('leaves the dataset’s task to the load where the one it stood for is deleted and cannot be made again', async () => {
    mapping.set(TASK_OF_KIM, typed);
    reused.add(TASK_OF_KIM);
    const [email, lee] = [EMAIL, LEE].map((key) => mapping.get(key) as string);
    const ties = late({
      insert: async () => [{ id: '', success: false, errors: ['STORAGE_LIMIT_EXCEEDED: full'] }],
    });
    await ties.about([RELATIONS[1]], mapping, reused);
    target.insert('EmailMessageRelation', [
      {
        EmailMessageId: email,
        RelationId: lee,
        RelationType: 'CcAddress',
        RelationAddress: 'lee@example.com',
      },
    ]);

    const said = await ties.settle(mapping, reused);

    expect(said).toEqual({
      emails: 1,
      notes: [
        '1 task(s) the platform deleted as the load tied their emails, not made again, in the ' +
          `target's recycle bin (${typed}): STORAGE_LIMIT_EXCEEDED: full`,
      ],
      short: true,
    });
    expect([mapping.has(TASK_OF_KIM), reused.has(TASK_OF_KIM)]).toEqual([false, false]);
  });

  it('names what Production Guard kept it from putting right, and is short of it', async () => {
    judge.mockRejectedValue(new Error('no update of tasks'));
    const ties = late();
    await ties.about(RELATIONS, mapping, reused);
    tie();

    const said = await ties.settle(mapping, reused);

    expect(said?.short).toBe(true);
    expect(said?.notes.join(' ')).toContain('no update of tasks');
  });

  it('asks nothing of an email the load wrote, nor of one the relations tied already', async () => {
    const query = vi.spyOn(target, 'query');
    const ties = late();

    await ties.about(RELATIONS, mapping, new Set());
    await ties.about(
      RELATIONS,
      mapping,
      new Set([EMAIL, ...RELATIONS.map(({ referenceId }) => referenceId)]),
    );

    expect(await ties.settle(mapping, reused)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
});
