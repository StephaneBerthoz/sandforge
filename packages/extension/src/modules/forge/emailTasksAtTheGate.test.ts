import { describe, expect, it } from 'vitest';
import {
  emailTaskRequestsOf,
  emailTaskRequestsOfThePlan,
  emailTaskSourceReads,
  lateTieRequestsOf,
} from './emailTasksAtTheGate.js';

type Row = Record<string, unknown>;

/** The objects of a gate, their rows in hand. */
const holding = (rows: Record<string, Row[]>) =>
  Object.entries(rows).map(([objectApiName, of]) => ({ objectApiName, rows: of }));

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** An email on a case, or on an account, told of some people, with its task of each. */
const email = (n: number, whos: string[], on: Row = { ParentId: id('500', 1) }) => ({
  email: { Id: id('02s', n), ActivityId: id('00T', n * 1_000), ...on },
  relations: whos.map((RelationId) => ({ EmailMessageId: id('02s', n), RelationId })),
  tasks: whos.map((WhoId, i) => ({ Id: id('00T', n * 1_000 + i), TaskSubtype: 'Email', WhoId })),
});

const KIM = id('003', 1);
const LEE = id('003', 2);

describe('emailTaskRequestsOf', () => {
  it('counts the emails tied to its people, what each names, their tasks, whose each is, and one update, each held to a read right before it', () => {
    const { email: one, relations, tasks } = email(1, [KIM, LEE]);

    expect(
      emailTaskRequestsOf(
        holding({
          Contact: [{ Id: KIM }, { Id: LEE }],
          EmailMessage: [one],
          EmailMessageRelation: relations,
          Task: tasks,
        }),
      ),
    ).toBe(4 + 3);
  });

  it('counts whether the target holds the people the run copies none of', () => {
    const { email: one, relations, tasks } = email(1, [KIM]);
    const objects = { EmailMessage: [one], EmailMessageRelation: relations };

    expect(emailTaskRequestsOf(holding({ ...objects, Task: tasks }))).toBe(1 + 7);
    // Of a user alone: the task its email names, of somebody else, is read by itself.
    const ofAUser = [{ EmailMessageId: one.Id, RelationId: id('005', 1) }];
    expect(
      emailTaskRequestsOf(holding({ ...objects, EmailMessageRelation: ofAUser, Task: tasks })),
    ).toBe(1 + 7);
  });

  it('counts the read of a task its email names, of nobody the email is told of', () => {
    const { email: one, relations } = email(1, [KIM]);
    const task = { Id: one.ActivityId, TaskSubtype: 'Email' };

    expect(
      emailTaskRequestsOf(
        holding({
          Contact: [{ Id: KIM }],
          EmailMessage: [one],
          EmailMessageRelation: relations,
          Task: [task],
        }),
      ),
    ).toBe(1 + 1 + 3);
  });

  it('counts two hundred to a request, and nothing of a run that writes no email', () => {
    const many = Array.from({ length: 201 }, (_, n) => email(n + 1, [id('003', n + 1)]));

    expect(
      emailTaskRequestsOf(
        holding({
          Contact: many.map((_, n) => ({ Id: id('003', n + 1) })),
          EmailMessage: many.map((one) => one.email),
          EmailMessageRelation: many.flatMap((one) => one.relations),
          Task: many.flatMap((one) => one.tasks),
        }),
      ),
    ).toBe(4 * 2 + 2 * 2 + 1);
    expect(emailTaskRequestsOf(holding({ Task: email(1, [KIM]).tasks }))).toBe(0);
  });
});

describe('emailTaskRequestsOfThePlan', () => {
  const plan = (rows: Record<string, number>) =>
    Object.entries(rows).map(([objectApiName, of]) => ({ objectApiName, rows: of }));

  it('counts, of tasks counted, no more than Salesforce writes with the emails and their relations', () => {
    expect(emailTaskRequestsOfThePlan(plan({ Task: 3_000, EmailMessage: 1_200 }))).toBe(
      2 * 6 + 2 * 6 + 1,
    );
    expect(
      emailTaskRequestsOfThePlan(
        plan({ Task: 3_000, EmailMessage: 1_200, EmailMessageRelation: 2_000 }),
      ),
    ).toBe(2 * 6 + 2 * 15 + 2 * 10 + 2 * 15 + 1);
    expect(emailTaskRequestsOfThePlan(plan({ Task: 3_000 }))).toBe(0);
    expect(emailTaskRequestsOfThePlan(plan({ EmailMessage: 1_200 }))).toBe(0);
  });
});

describe('the emails a Retry ties that the run it retries wrote', () => {
  const { email: one, relations } = email(1, [KIM, LEE]);
  const retrying = (writtenBefore: number, rows: Row[] = []) => [
    { objectApiName: 'EmailMessage', rows, leftOut: { writtenBefore } },
    { objectApiName: 'EmailMessageRelation', rows: relations },
  ];

  it('count what tells the tasks of the emails tied from those that stood, and what puts them right', () => {
    expect(lateTieRequestsOf(retrying(1))).toBe(10 + 7 + 2);
    // Written by this run, or by none before it.
    expect(lateTieRequestsOf(retrying(1, [one]))).toBe(0);
    expect(lateTieRequestsOf(retrying(0))).toBe(0);
  });

  it('are at most its relations in a plan of rows counted', () => {
    const plan = [
      { objectApiName: 'EmailMessage', rows: 0, leftOut: { writtenBefore: 1_000 } },
      { objectApiName: 'EmailMessageRelation', rows: 201 },
    ];
    expect(emailTaskRequestsOfThePlan(plan)).toBe(10 * 2 + 7 * 2 + 2);
    expect(emailTaskRequestsOfThePlan([{ objectApiName: 'EmailMessage', rows: 0 }, plan[1]])).toBe(
      0,
    );
  });
});

describe('emailTaskSourceReads', () => {
  it('counts which email names each task, and whom each is told of in both passes', () => {
    expect(emailTaskSourceReads(3_000, 1_000, false)).toBe(15);
    expect(emailTaskSourceReads(3_000, 1_000, true)).toBe(15 + 2 * 5);
    expect(emailTaskSourceReads(3_000, 0, true)).toBe(0);
  });
});
