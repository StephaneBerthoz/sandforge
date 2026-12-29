import { describe, expect, it } from 'vitest';
import { emailsTiedBy, withoutTheTaskOfTheTied } from './loadEmailTasks.js';

const relation = (n: number, email: string, person: string) => ({
  referenceId: `EmailMessageRelation-${n}`,
  fields: { EmailMessageId: email, RelationId: person, RelationType: 'ToAddress' },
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
    // Nobody by an address the email goes in without.
    expect([...emailsTiedBy(relations, HELD, [email(1)])]).toEqual([]);
  });

  it('sends a tied email without the task it names, and leaves the dataset as it is', () => {
    const emails = [email(1, 'Task/1'), email(2, 'Task/2')];

    const sent = withoutTheTaskOfTheTied(emails, new Set(['Email-1']));

    expect(sent.map(({ fields }) => fields)).toEqual([
      { ParentId: 'Case-1' },
      { ParentId: 'Case-1', ActivityId: 'Task/2' },
    ]);
    expect(emails[0].fields).toHaveProperty('ActivityId', 'Task/1');
  });
});
