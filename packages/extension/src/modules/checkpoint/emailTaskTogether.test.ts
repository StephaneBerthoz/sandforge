import { describe, expect, it } from 'vitest';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { EmailsDeletedWithTheirTask, tasksBackWith, tasksInBinWith } from './emailTaskTogether.js';

const EMAIL = '02s000000000001AAA';
const OTHER = '02s000000000002AAA';
const TASK = '00T000000000001AAA';

const key = (id: string): string => id.slice(0, 15);

/** An org that holds these rows of emails and of tasks, whatever the bin holds. */
const org =
  (rows: { emails: Array<Record<string, unknown>>; tasks?: string[] }): SoqlQuery =>
  async (soql) =>
    soql.includes(' FROM EmailMessage ') ? rows.emails : (rows.tasks ?? []).map((Id) => ({ Id }));

const refusing: SoqlQuery = async () => {
  throw new Error('No such column');
};

describe('tasksInBinWith', () => {
  it('names the task of a deleted email the bin holds, and the emails that tell none', async () => {
    const query = org({
      emails: [
        { Id: EMAIL, ActivityId: TASK },
        { Id: OTHER, ActivityId: null },
      ],
      tasks: [TASK],
    });

    expect(await tasksInBinWith(query, [EMAIL, OTHER])).toEqual({
      tasks: [{ id: TASK, email: EMAIL }],
      untold: [OTHER],
    });
  });

  it('names no task the bin no longer holds: it does not come back', async () => {
    const query = org({ emails: [{ Id: EMAIL, ActivityId: TASK }] });

    expect(await tasksInBinWith(query, [EMAIL])).toEqual({ tasks: [], untold: [] });
  });

  it('leaves every email untold where the org will not say, and asks nothing for none', async () => {
    expect(await tasksInBinWith(refusing, [EMAIL])).toEqual({ tasks: [], untold: [EMAIL] });
    expect(await tasksInBinWith(refusing, [])).toEqual({ tasks: [], untold: [] });
  });
});

describe('tasksBackWith', () => {
  it('names the task of each email back in the org, none where the org will not say', async () => {
    const query = org({ emails: [{ Id: EMAIL, ActivityId: TASK }] });

    expect(await tasksBackWith(query, [EMAIL])).toEqual([{ id: TASK, email: EMAIL }]);
    expect(await tasksBackWith(refusing, [EMAIL])).toEqual([]);
  });
});

describe('EmailsDeletedWithTheirTask', () => {
  const AT = Date.parse('2026-12-29T10:00:00.000Z');
  const linked = (taskAt: number) => {
    const emails = new EmailsDeletedWithTheirTask();
    emails.told('EmailMessage', { Id: EMAIL, ActivityId: TASK });
    const task = { stamp: taskAt, parents: ['003000000000001'] };
    emails.linkIn(
      new Map([[key(TASK), task]]),
      new Map([[key(EMAIL), { stamp: AT, parents: [] as string[] }]]),
    );
    return { parents: task.parents, of: emails.of(key(TASK)) };
  };

  it('names the email beside what its task hangs from, deleted with it', () => {
    expect(linked(AT)).toEqual({
      parents: ['003000000000001', key(EMAIL)],
      of: [key(EMAIL)],
    });
    // One delete the org dated over two seconds.
    expect(linked(AT + 1_000).of).toEqual([key(EMAIL)]);
  });

  it('leaves on its own a task deleted at another moment', () => {
    expect(linked(AT - 60_000)).toEqual({ parents: ['003000000000001'], of: [] });
  });

  it('takes no other object for an email', () => {
    const emails = new EmailsDeletedWithTheirTask();
    emails.told('Event', { Id: EMAIL, ActivityId: TASK });
    emails.linkIn(new Map([[key(TASK), { stamp: AT, parents: [] }]]));
    expect(emails.of(key(TASK))).toEqual([]);
  });
});
