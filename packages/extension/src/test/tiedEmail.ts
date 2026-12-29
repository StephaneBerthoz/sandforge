/**
 * The source of an email tied to two contacts: a case, the email sent to one
 * and copied to the other, the relations that say so, and the task Salesforce
 * holds of it for each, the first with what a person typed on it.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { EmailTarget } from './emailTarget.js';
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
