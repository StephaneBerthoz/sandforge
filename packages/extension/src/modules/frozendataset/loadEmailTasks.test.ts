import { describe, expect, it } from 'vitest';
import { emailsTiedBy, tasksOfTheTied, withoutTheTaskOfTheTied } from './loadEmailTasks.js';

const relation = (n: number, email: string, person: string) => ({
  referenceId: `EmailMessageRelation-${n}`,
  fields: { EmailMessageId: email, RelationId: person, RelationType: 'ToAddress' },
});
const task = (n: number, who: string, what: string, subtype = 'Email') => ({
  referenceId: `Task-${n}`,
  fields: { TaskSubtype: subtype, WhoId: who, WhatId: what },
});
const email = (n: number, named?: string) => ({
  referenceId: `Email-${n}`,
  fields: { ParentId: 'Case-1', ...(named ? { ActivityId: named } : {}) },
});

const HELD = new Set(['Kim', 'Lee', 'Case-1']);

describe('the tasks of the emails a load ties', () => {
  it('ties an email to somebody the load has alone', () => {
    const relations = [
      relation(1, 'Email-1', 'Kim'),
      relation(2, 'Email-2', 'Nobody'),
      relation(3, 'Email-3', ''),
    ];

    expect([...emailsTiedBy(relations, HELD)]).toEqual(['Email-1']);
  });

  it('sends a tied email without the task it names, and leaves the dataset as it is', () => {
    const emails = [email(1, 'Task-1'), email(2, 'Task-2')];

    const sent = withoutTheTaskOfTheTied(emails, new Set(['Email-1']));

    expect(sent.map(({ fields }) => fields)).toEqual([
      { ParentId: 'Case-1' },
      { ParentId: 'Case-1', ActivityId: 'Task-2' },
    ]);
    expect(emails[0].fields).toHaveProperty('ActivityId', 'Task-1');
  });

  it('counts one task a person an email is tied to, the one it names first', () => {
    const tasks = [
      task(1, 'Kim', 'Case-1'),
      task(2, 'Lee', 'Case-1'),
      // A second of the same person, a call, and one on another record: no
      // email of the load makes the platform write them.
      task(3, 'Kim', 'Case-1'),
      task(4, 'Lee', 'Case-1', 'Call'),
      task(5, 'Lee', 'Case-2'),
    ];

    expect(
      tasksOfTheTied(
        tasks,
        [email(1, 'Task-3')],
        [relation(1, 'Email-1', 'Kim'), relation(2, 'Email-1', 'Lee')],
        HELD,
      ),
    ).toEqual(
      new Map([
        ['Task-3', 'Email-1'],
        ['Task-2', 'Email-1'],
      ]),
    );
  });

  it('counts the task an email names of nobody only where the platform writes one more', () => {
    const named = { referenceId: 'Task-1', fields: { TaskSubtype: 'Email', WhatId: 'Case-1' } };
    const ofKim = task(2, 'Kim', 'Case-1');
    const relations = [relation(1, 'Email-1', 'Kim')];

    expect(tasksOfTheTied([named], [email(1, 'Task-1')], relations, HELD).size).toBe(1);
    expect([
      ...tasksOfTheTied([named, ofKim], [email(1, 'Task-1')], relations, HELD).keys(),
    ]).toEqual(['Task-2']);
  });
});
