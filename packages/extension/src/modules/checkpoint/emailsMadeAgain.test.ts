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

describe('withoutTask', () => {
  it.each([
    [2, {}],
    [0, { ActivityId: task(1) }],
  ] as const)('of an email on a case tied to %i contacts, leaves %o', async (people, left) => {
    const emails = await made(await emailOf(people), ALL);
    const written = { ActivityId: task(1) };

    emails.withoutTask(EMAIL, email(1), written);

    expect(written).toEqual(left);
  });
});

describe('the records Salesforce wrote with an email made again', () => {
  const emailNow = email(7);
  const pairOf = { objectApiName: EMAIL, from: email(1), to: emailNow };
  /** The email made again before, with Salesforce's relation by address. */
  async function madeBefore(begun: number) {
    const t = await emailOf();
    await Recreated.add(t.folder, [pairOf]);
    const before = await Recreated.read(t.folder);
    t.org.add(EMAIL, { Id: emailNow, ParentId: kase(1), ActivityId: null });
    t.org.add(RELATION, {
      Id: relation(7),
      EmailMessageId: emailNow,
      RelationType: 'ToAddress',
      RelationAddress: 'Desk@example.com',
      RelationId: null,
    });
    const emails = await made(t, { [RELATION]: [relation(3)] }, { made: before, begun });
    const record = {
      EmailMessageId: emailNow,
      RelationType: 'ToAddress',
      RelationAddress: 'desk@example.com',
      RelationId: null,
    };
    const batch = { from: [relation(3)], rows: [record], records: [record] };
    return { t, emails, batch, before };
  }

  it('are taken for the checkpoint’s, one an address, and go with the undo of the rewind that made the email', async () => {
    const { emails, batch, before } = await madeBefore(T0);

    const theirs = await emails.recordsOf(RELATION, batch, before, () => false);

    expect(theirs?.others(batch.records)).toEqual([]);
    expect(theirs?.among([])).toEqual([{ success: true, id: relation(7) }]);
    const pair = { objectApiName: RELATION, from: relation(3), to: relation(7) };
    expect(theirs?.journaled([pair])).toEqual([{ from: relation(3), id: relation(7) }]);
  });

  it('stay with the undo of a rewind that found them there', async () => {
    const { emails, batch, before } = await madeBefore(T0 + 60_000);

    const theirs = await emails.recordsOf(RELATION, batch, before, () => false);

    const pair = { objectApiName: RELATION, from: relation(3), to: relation(7) };
    expect(theirs?.journaled([pair])).toEqual([]);
  });

  it('are none for another object, and unread, with why, when the org gives no answer', async () => {
    const { t, emails, batch, before } = await madeBefore(T0);

    expect(await emails.recordsOf('Contact', batch, before, () => false)).toBeUndefined();

    vi.spyOn(t.org, 'query').mockRejectedValue(new Error('No answer'));
    const theirs = await emails.recordsOf(RELATION, batch, before, () => false);
    expect(theirs?.others(batch.records)).toEqual(batch.records);
    expect(theirs?.unread).toContain('No answer');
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
