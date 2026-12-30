import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EMAIL,
  EMAIL_OBJECTS,
  RELATION,
  EmailOrg,
  anEmail,
  email,
  kase,
  relation,
  task,
} from '../../test/rewindEmailOrg.js';
import { T0, clock, contact, removeTaken, taken, type Taken } from '../../test/rewindTestOrg.js';
import { EmailsMadeAgain, type RecreateTurn } from './emailsMadeAgain.js';
import { Recreated } from './snapshotIndex.js';
import { RecordKeySet } from './spooledRunRecords.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The emails a pass makes again, in which order and with what of Salesforce's;
 * the whole path, on the memory org, is in rewindOrg.emailTasks.test.ts.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

const emailOf = (people: 0 | 1 | 2 = 2): Promise<Taken> =>
  taken((org) => anEmail(org, { people }), new EmailOrg(), EMAIL_OBJECTS);

/** What a pass over `t` makes again: `ids` of each object, parents first. */
async function made(
  t: Taken,
  ids: Record<string, string[]>,
  { made: before = Recreated.none, begun = T0 } = {},
): Promise<EmailsMadeAgain> {
  const planned = new RecordKeySet();
  for (const id of Object.values(ids).flat()) planned.add(id);
  return EmailsMadeAgain.read({
    org: t.org,
    folder: t.folder,
    checkpoint: t.checkpoint,
    spool: {
      objects: Object.entries(ids).map(([objectApiName, { length: count }]) => ({
        objectApiName,
        count,
      })),
      pages: async function* (name) {
        yield ids[name];
      },
    },
    planned,
    made: before,
    begun,
  });
}

const ALL = {
  Task: [task(1), task(2)],
  Attachment: ['00P000000000001AAA'],
  [EMAIL]: [email(1)],
  [RELATION]: [relation(1), relation(2), relation(3)],
  Contact: [contact(1)],
};

/** The turns, each with the ids it makes. */
async function turnsOf({ turns }: { turns: readonly RecreateTurn[] }): Promise<unknown[]> {
  const of: unknown[] = [];
  for (const turn of turns) {
    const ids: string[] = [];
    for await (const page of turn.pages()) ids.push(...page);
    expect(ids).toHaveLength(turn.count);
    of.push([turn.objectApiName, ids]);
  }
  return of;
}

describe('the turns of a pass that makes emails again', () => {
  it('puts the tasks after the relations of an email tied to a contact, and what hangs from a task after them', async () => {
    const emails = await made(await emailOf(), ALL);

    expect(await turnsOf(emails)).toEqual([
      [EMAIL, ALL[EMAIL]],
      [RELATION, ALL[RELATION]],
      ['Task', ALL.Task],
      ['Attachment', ALL.Attachment],
      ['Contact', ALL.Contact],
    ]);
  });

  it('puts an email on a case tied to nobody after the task it names, its relations with it', async () => {
    const emails = await made(await emailOf(0), { ...ALL, Task: [task(1)] });

    expect((await turnsOf(emails)).slice(0, 3)).toEqual([
      ['Task', [task(1)]],
      [EMAIL, ALL[EMAIL]],
      [RELATION, ALL[RELATION]],
    ]);
  });

  it('leaves the order as it is, and asks the org nothing, for a pass that makes no email', async () => {
    const t = await emailOf();
    const query = vi.spyOn(t.org, 'query');

    const emails = await made(t, { Task: ALL.Task, Contact: ALL.Contact });

    expect(await turnsOf(emails)).toEqual([
      ['Task', ALL.Task],
      ['Contact', ALL.Contact],
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it('takes an email for tied when the org would not say whether its contacts are there', async () => {
    const t = await emailOf();
    vi.spyOn(t.org, 'query').mockRejectedValue(new Error('No answer'));

    const [first] = await turnsOf(await made(t, ALL));

    expect(first).toEqual([EMAIL, ALL[EMAIL]]);
  });
});

describe('leaveOut', () => {
  it.each([
    [2, {}],
    [0, { ActivityId: task(1) }],
  ] as const)('of an email on a case tied to %i contacts, leaves %o', async (people, left) => {
    const emails = await made(await emailOf(people), ALL);
    const written = { ActivityId: task(1) };

    emails.leaveOut(EMAIL, email(1), written);

    expect(written).toEqual(left);
  });
});

describe('the tasks Salesforce wrote with an email made again', () => {
  const emailNow = email(7);
  const pairOf = { objectApiName: EMAIL, from: email(1), to: emailNow };
  /** The email made again before, with the task Salesforce wrote as it was tied. */
  async function madeBefore(begun: number) {
    const t = await emailOf();
    await Recreated.add(t.folder, [pairOf]);
    const before = await Recreated.read(t.folder);
    const record = { WhoId: contact(1), WhatId: kase(1), Subject: 'Email: Your request' };
    t.org.add(EMAIL, { Id: emailNow, ParentId: kase(1), ActivityId: task(7) });
    t.org.add('Task', { Id: task(7), TaskSubtype: 'Email', ...record });
    const emails = await made(t, { Task: [task(1)] }, { made: before, begun });
    const batch = { from: [task(1)], rows: [record], records: [record] };
    return { t, emails, batch, before };
  }
  const pair = { objectApiName: 'Task', from: task(1), to: task(7) };

  it('are taken for the checkpoint’s, and go with the undo of the rewind that made the email', async () => {
    const { emails, batch, before } = await madeBefore(T0);

    const theirs = await emails.recordsOf('Task', batch, before, () => false);

    expect(theirs?.others(batch.records)).toEqual([]);
    expect(theirs?.among([])).toEqual([{ success: true, id: task(7) }]);
    expect(theirs?.journaled([pair])).toEqual([{ from: task(1), id: task(7) }]);
  });

  it('stay with the undo of a rewind that found them there', async () => {
    const { emails, batch, before } = await madeBefore(T0 + 60_000);

    const theirs = await emails.recordsOf('Task', batch, before, () => false);

    expect(theirs?.journaled([pair])).toEqual([]);
  });

  it('are none for another object, and unread, with why, when the org gives no answer', async () => {
    const { t, emails, batch, before } = await madeBefore(T0);

    expect(await emails.recordsOf(RELATION, batch, before, () => false)).toBeUndefined();

    vi.spyOn(t.org, 'query').mockRejectedValue(new Error('No answer'));
    const theirs = await emails.recordsOf('Task', batch, before, () => false);
    expect(theirs?.others(batch.records)).toEqual(batch.records);
    expect(theirs?.unread).toContain('No answer');
  });
});

describe('the lookups of an email at a record the org does not hold', () => {
  const REPLIED = '02s000000000009AAA';
  const ASKED = [ALL[EMAIL], ALL[RELATION]] as const;
  /** The email of `t`, made again without its task, as the insert would send it. */
  async function sent(t: Taken, row: Record<string, unknown>) {
    const emails = await made(t, { [EMAIL]: ASKED[0], [RELATION]: ASKED[1] });
    const written = { ...row };
    emails.leaveOut(EMAIL, email(1), written);
    return written;
  }
  const ROW = { Subject: 'Your request', ActivityId: task(1), RelatedToId: kase(1) };

  it('go when the org holds the record, an archived task among them', async () => {
    const t = await emailOf(0);
    const query = vi.spyOn(t.org, 'query');

    expect(await sent(t, ROW)).toEqual(ROW);
    expect(query.mock.calls).toContainEqual([
      `SELECT Id FROM Task WHERE (Id IN ('${task(1)}')) AND IsDeleted = false`,
      { scanAll: true },
    ]);
  });

  it('are left out when it does not, and when it would not say', async () => {
    const t = await emailOf(0);
    t.org.edit(EMAIL, email(1), { ReplyToEmailMessageId: REPLIED });
    t.org.trash('Task', task(1), 'x');

    expect(await sent(t, ROW)).toEqual({ Subject: ROW.Subject, RelatedToId: kase(1) });
    vi.spyOn(t.org, 'query').mockRejectedValue(new Error('QUERY_TIMEOUT'));
    expect(await sent(t, ROW)).toEqual({ Subject: ROW.Subject });
  });

  const VISIT = 'a0P000000000001AAA';
  /** A checkpoint of an email related to `visit`, over an org whose visits are `held`. */
  async function relatedTo(visit: string, held: string[] = []) {
    const t = await taken(
      (org) => {
        anEmail(org, { people: 0 });
        org.edit(EMAIL, email(1), { RelatedToId: visit });
      },
      new EmailOrg(),
      EMAIL_OBJECTS,
    );
    t.org.add('Visit__c', { Id: 'a0P000000000009AAA' });
    for (const Id of held) t.org.add('Visit__c', { Id });
    const lists = vi.spyOn(t.org, 'describeGlobal').mockResolvedValue({
      sobjects: [{ name: 'Visit__c', keyPrefix: 'a0P' }],
    });
    return { t, lists };
  }

  it.each([
    ['go at a record of a custom object the org holds', VISIT, [VISIT], true],
    ['are left out at one it does not hold', VISIT, [], false],
    ['are left out at one of an object it does not have', 'a0Q000000000001AAA', [], false],
  ])('%s', async (_, visit, held, goes) => {
    const { t } = await relatedTo(visit, held);
    const row = { Subject: ROW.Subject, RelatedToId: visit };

    expect(await sent(t, row)).toEqual(goes ? row : { Subject: ROW.Subject });
  });

  it('are left out at a record of a custom object when the org would not list its objects', async () => {
    const { t, lists } = await relatedTo(VISIT, [VISIT]);
    lists.mockRejectedValue(new Error('QUERY_TIMEOUT'));

    expect(await sent(t, { RelatedToId: VISIT })).toEqual({});
  });

  it('are left as they are on another object', async () => {
    const emails = await made(await emailOf(0), { [EMAIL]: ALL[EMAIL] });
    const relationSent = { RelatedToId: kase(9) };

    emails.leaveOut(RELATION, email(1), relationSent);

    expect(relationSent).toEqual({ RelatedToId: kase(9) });
  });
});

describe('notes', () => {
  it('count the emails that name no task any more, once made again', async () => {
    const t = await emailOf();
    // Its tasks stand: Salesforce would delete the one it names.
    const emails = await made(t, { [EMAIL]: [email(1)], [RELATION]: ALL[RELATION] });

    expect(emails.notes(Recreated.none)).toEqual([]);
    await Recreated.add(t.folder, [{ objectApiName: EMAIL, from: email(1), to: email(7) }]);
    expect(emails.notes(await Recreated.read(t.folder))).toEqual([
      expect.stringMatching(/^1 email\(s\) made again do not name the task they named: Salesforce/),
    ]);
  });
});
