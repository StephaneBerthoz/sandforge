/**
 * The source of an email tied to two contacts: a case, the email sent to one
 * and copied to the other, the relations that say so, and the task Salesforce
 * holds of it for each, the first with what a person typed on it.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { RUN_USER, type EmailTarget } from './emailTarget.js';
import type { FakeRow } from './fakeSoql.js';

export const CASE = '500SRC000000001AAA';
export const KIM = '003SRC000000001AAA';
export const LEE = '003SRC000000002AAA';
export const EMAIL = '02sSRC000000001AAA';
export const TASK_OF_KIM = '00TSRC000000001AAA';
export const TASK_OF_LEE = '00TSRC000000002AAA';

/** What a person typed on the first contact's task: Salesforce writes neither with an email. */
export const TYPED = { Description: 'Called her back on Monday', Status: 'In Progress' };

const relation = (n: number, type: string, to: string | null, address: string): FakeRow => ({
  Id: `0CZSRC00000000${n}AAA`,
  EmailMessageId: EMAIL,
  RelationId: to,
  RelationType: type,
  RelationAddress: address,
});

/** The rows of the source, by object; each call gives its own. */
export const tiedEmail = (): Record<string, FakeRow[]> => ({
  Case: [{ Id: CASE, Subject: 'Broken' }],
  Contact: [
    { Id: KIM, LastName: 'Kim', Email: 'kim@example.com' },
    { Id: LEE, LastName: 'Lee', Email: 'lee@example.com' },
  ],
  EmailMessage: [
    {
      Id: EMAIL,
      Subject: 'Re: broken',
      FromAddress: 'help@example.com',
      ToAddress: 'kim@example.com',
      CcAddress: 'lee@example.com',
      ParentId: CASE,
      ActivityId: TASK_OF_KIM,
    },
  ],
  EmailMessageRelation: [
    relation(1, 'FromAddress', null, 'help@example.com'),
    relation(2, 'ToAddress', KIM, 'kim@example.com'),
    relation(3, 'CcAddress', LEE, 'lee@example.com'),
  ],
  Task: [
    {
      Id: TASK_OF_KIM,
      TaskSubtype: 'Email',
      WhoId: KIM,
      WhatId: CASE,
      Subject: 'Email: Re: broken',
      ...TYPED,
    },
    {
      Id: TASK_OF_LEE,
      TaskSubtype: 'Email',
      WhoId: LEE,
      WhatId: CASE,
      Subject: 'Email: Re: broken',
      Description: 'To: kim@example.com\nCC: lee@example.com',
      Status: 'Completed',
    },
  ],
});

/**
 * A case of `count` emails tied to nobody, each with the task it names, on
 * which a person typed: the emails go in after their tasks, and name them.
 */
export function emailsOfTheirTasks(count: number): Record<string, FakeRow[]> {
  const places = Array.from({ length: count }, (_, at) => at + 1);
  const task = (n: number): string => `00TSRC00000001${n}AAA`;
  return {
    Case: [{ Id: CASE, Subject: 'Broken' }],
    Contact: [],
    EmailMessage: places.map((n): FakeRow => ({
      Id: `02sSRC00000001${n}AAA`,
      Subject: `Email ${n}`,
      FromAddress: 'someone@example.com',
      ToAddress: 'help@example.com',
      ParentId: CASE,
      ActivityId: task(n),
    })),
    EmailMessageRelation: [],
    Task: places.map((n): FakeRow => ({
      Id: task(n),
      TaskSubtype: 'Email',
      WhoId: null,
      WhatId: CASE,
      Subject: `Email: Email ${n}`,
      Description: `${TYPED.Description}, ${n}`,
      Status: TYPED.Status,
    })),
  };
}

/** The task each email of the target names, as `subject of the email: status, description`. */
export function tasksNamed(target: EmailTarget): string[] {
  const held = new Map(target.tables['Task'].map((task) => [task['Id'], task]));
  return target.tables['EmailMessage'].map((email) => {
    const task = held.get(email['ActivityId'] ?? null);
    return `${email['Subject']}: ${task ? `${task['Status']}, ${task['Description']}` : 'no task'}`;
  });
}

/** The same source, its email read without the addresses it went to: left out of a run, or hidden from its user. */
export function withoutItsRecipients(): Record<string, FakeRow[]> {
  const tables = tiedEmail();
  for (const email of tables['EmailMessage']) {
    delete email['ToAddress'];
    delete email['CcAddress'];
  }
  return tables;
}

/**
 * The tasks the target holds, each as `last name of its contact: status,
 * description`, by name: how many an email has there, and with whose words.
 */
export function tasksHeld(target: EmailTarget): string[] {
  const nameOf = new Map(target.tables['Contact'].map((row) => [row['Id'], row['LastName']]));
  return target.tables['Task']
    .map(
      (task) =>
        `${nameOf.get(task['WhoId'] ?? null) ?? 'nobody'}: ${task['Status']}, ${task['Description']}`,
    )
    .sort();
}

/** What is said of the tasks of {@link emailOfAPerson}, whoever each is of. */
export const TYPED_HERE = 'Waiting on someone else, Typed here';

/**
 * An email a person of the target sends to `to`, `cc` in copy, under the
 * subject of the source's, as the user the runs write as: Salesforce writes a
 * task each, the email naming the first, and the person types on both.
 *
 * @param at - When it is sent.
 * @param on - The case it is sent from; none, unless said.
 * @returns The two tasks, as they stand then.
 */
export function emailOfAPerson(
  target: EmailTarget,
  { to, cc, at, on = null }: { to: unknown; cc: unknown; at: Date; on?: unknown },
): FakeRow[] {
  const made = { CreatedDate: at.toISOString().replace('Z', '+0000'), CreatedById: RUN_USER };
  const place = target.tables['EmailMessage'].length;
  const email = `02sTGTPERSON${String(place).padStart(3, '0')}AAA`;
  const tasks = [to, cc].map((who, n): FakeRow => ({
    Id: `00TTGTPERSON${place}0${n}AAA`,
    TaskSubtype: 'Email',
    WhoId: String(who),
    WhatId: on === null ? null : String(on),
    Subject: 'Email: Re: broken',
    Status: 'Waiting on someone else',
    Description: 'Typed here',
    ...made,
  }));
  const [first] = tasks;
  target.tables['Task'].push(...tasks);
  target.tables['EmailMessage'].push({
    Id: email,
    Subject: 'Re: broken',
    ParentId: first['WhatId'],
    ActivityId: first['Id'],
    ...made,
  });
  target.tables['EmailMessageRelation'].push(
    ...tasks.map(({ WhoId }, n): FakeRow => ({
      Id: `0CZTGTPERSON${place}0${n}AAA`,
      EmailMessageId: email,
      RelationId: WhoId,
      RelationType: n === 0 ? 'ToAddress' : 'CcAddress',
      CreatedDate: made.CreatedDate,
      SystemModstamp: made.CreatedDate,
    })),
  );
  return tasks.map((task) => ({ ...task }));
}

/** The rule of a target that refuses the first of {@link emailsOfTheirTasks}. */
export const REFUSES_THE_FIRST = ({
  Subject,
}: Readonly<Record<string, unknown>>): { message: string } | undefined =>
  Subject === 'Email 1' ? { message: 'No copy here' } : undefined;

/** The tasks of {@link emailsOfTheirTasks} as {@link tasksNamed} says them, less the first email's. */
export const theirTasks = (count: number): string[] =>
  Array.from({ length: count - 1 }, (_, at) => at + 2).map(
    (n) => `Email ${n}: ${TYPED.Status}, ${TYPED.Description}, ${n}`,
  );
