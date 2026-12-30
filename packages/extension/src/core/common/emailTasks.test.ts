import { describe, expect, it, vi } from 'vitest';
import {
  emailTaskUpdates,
  emailTasksOfTheTarget,
  emailsByTask,
  emailsNaming,
  emailsToTie,
  fieldsOfTheTask,
  giveTasksTheirFields,
  isAWho,
  isEmailTask,
  isTiedTo,
  pairedEmailTasks,
  relationsOfEmails,
  unlistedAmong,
  type TaskAnswer,
  type TaskToPair,
} from './emailTasks.js';
import type { AsLeft } from './fillWhereLeft.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const [KIM, LEE] = [id('003', 1), id('003', 2)];
const [CASE, OTHER_CASE] = [id('500', 1), id('500', 2)];

/** An org of these tables, and what it was asked. */
function org(tables: Record<string, FakeRow[]>) {
  const asked: string[] = [];
  return {
    asked,
    query: async (soql: string) => {
      asked.push(soql);
      return selectRows(tables, soql);
    },
  };
}

describe('isEmailTask, isAWho, isTiedTo', () => {
  it('tell the task of an email by its subtype, and a person Salesforce writes one for by its id', () => {
    expect(isEmailTask({ TaskSubtype: 'Email' })).toBe(true);
    expect(isEmailTask({ TaskSubtype: 'Call' })).toBe(false);
    expect(isEmailTask({})).toBe(false);
    expect([KIM, id('00Q', 1), id('005', 1), null, undefined].map(isAWho)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    expect([KIM, id('00Q', 1), id('005', 1), id('001', 1), null].map(isTiedTo)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe('relationsOfEmails, emailsNaming', () => {
  it('ask for two hundred ids at a time, each once', async () => {
    const emails = Array.from({ length: 201 }, (_, n) => id('02s', n + 1));
    const { query, asked } = org({
      EmailMessageRelation: [{ Id: id('0CZ', 1), EmailMessageId: emails[200], RelationId: KIM }],
    });

    const relations = await relationsOfEmails(query, [...emails, emails[0]]);

    expect(relations.map((row) => row['RelationId'])).toEqual([KIM]);
    expect(asked).toHaveLength(2);
    expect(await relationsOfEmails(query, [])).toEqual([]);
    expect(asked).toHaveLength(2);
  });

  it('asks for the relations the run reads, by its filter', async () => {
    const query = vi.fn(async () => []);

    await relationsOfEmails(query, [id('02s', 1)], "RelationType != 'BccAddress'");

    expect(query).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/ IN \('02s\w+'\) AND \(RelationType != 'BccAddress'\)$/),
    );
  });

  it('name the email of each task, with the fields that say what it is on, where the org has them', async () => {
    const email = { Id: id('02s', 1), ActivityId: id('00T', 1), ParentId: CASE, RelatedToId: CASE };
    const { query, asked } = org({ EmailMessage: [email] });

    const naming = await emailsNaming(
      query,
      [id('00T', 1), id('00T', 2)],
      (field) => field === 'ParentId',
    );

    expect([...naming.keys()]).toEqual([id('00T', 1)]);
    expect(asked[0]).toContain('SELECT Id, ActivityId, ParentId FROM EmailMessage');
    expect([...emailsByTask([email, { Id: id('02s', 2), ActivityId: null }]).keys()]).toEqual([
      id('00T', 1),
    ]);
  });
});

describe('emailsToTie', () => {
  const [ONE, TWO, THREE, FOUR] = [1, 2, 3, 4].map((n) => id('02s', n));
  const relations = [
    { EmailMessageId: ONE, RelationId: KIM },
    { EmailMessageId: TWO, RelationId: LEE },
    { EmailMessageId: THREE, RelationId: id('003', 3) },
    { EmailMessageId: FOUR, RelationId: id('005', 1) },
    { EmailMessageId: FOUR, RelationId: null },
  ];

  it('names those of a contact with a copy, or of a contact or a user the target holds under the same id', async () => {
    const { query, asked } = org({ Contact: [{ Id: LEE }], User: [{ Id: id('005', 1) }] });

    const tied = await emailsToTie(
      relations,
      (who) => (who === KIM ? id('003', 9) : undefined),
      query,
    );

    expect([...tied].sort()).toEqual([ONE, TWO, FOUR]);
    expect(asked).toHaveLength(2);
  });

  it('names none of an email that goes in without the address of each it is to be tied to', async () => {
    const of = (n: number, EmailMessageId: string, RelationId: string, RelationType: string) => ({
      Id: `r${n}`,
      EmailMessageId,
      RelationId,
      RelationType,
    });
    const sent: Record<string, FakeRow> = {
      [ONE]: { ToAddress: 'kim@example.com' },
      [TWO]: { ToAddress: null },
    };
    const read = [
      of(1, ONE, KIM, 'ToAddress'),
      of(2, ONE, LEE, 'CcAddress'),
      of(3, TWO, KIM, 'ToAddress'),
      of(4, THREE, KIM, 'ToAddress'),
    ];

    const tied = await emailsToTie(
      read,
      () => id('003', 9),
      undefined,
      undefined,
      (email) => sent[email],
    );

    expect([...tied]).toEqual([ONE, THREE]);
    // The other relation of an email that goes in tied is settled with it.
    expect(unlistedAmong(read, tied, (email) => sent[email])).toEqual(['r3']);
  });

  it('asks nothing when every person has a copy', async () => {
    const { query, asked } = org({});

    expect([...(await emailsToTie(relations.slice(0, 1), () => id('003', 9), query))]).toEqual([
      ONE,
    ]);
    expect(asked).toEqual([]);
  });

  it('holds an email tied where the target does not answer, as its relation goes as read', async () => {
    const refusing = async (): Promise<never> => {
      throw new Error('REQUEST_LIMIT_EXCEEDED');
    };

    expect([...(await emailsToTie(relations.slice(1, 2), () => undefined, refusing))]).toEqual([
      TWO,
    ]);
  });
});

describe('emailTasksOfTheTarget', () => {
  it('reads the email tasks of the people since the run began, and those the emails name whoever they are of', async () => {
    const task = (n: number, over: FakeRow): FakeRow => ({
      Id: id('00T', n),
      TaskSubtype: 'Email',
      WhoId: KIM,
      CreatedDate: '2026-11-01T10:00:05.000+0000',
      ...over,
    });
    const { query, asked } = org({
      Task: [
        task(1, {}),
        task(2, { CreatedDate: '2026-10-31T10:00:00.000+0000' }),
        task(3, { TaskSubtype: 'Task' }),
        task(4, { WhoId: null }),
        task(5, { WhoId: LEE }),
      ],
    });

    const held = await emailTasksOfTheTarget(query, {
      whos: [KIM, KIM, null, undefined],
      named: [id('00T', 1), id('00T', 4)],
      fields: ['Status', 'Subject'],
      since: '2026-11-01T10:00:00Z',
    });

    expect(held.map((row) => row['Id'])).toEqual([id('00T', 1), id('00T', 4)]);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain(
      'SELECT Id, WhoId, WhatId, Subject, CreatedDate, CreatedById, LastModifiedDate, ' +
        'LastModifiedById, Status FROM Task',
    );
  });

  it('refuses a field that is no name', async () => {
    const { query } = org({});
    await expect(
      emailTasksOfTheTarget(query, { whos: [KIM], named: [], fields: ['A, B'], since: '' }),
    ).rejects.toThrow();
  });
});

describe('pairedEmailTasks', () => {
  const held = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    Id: id('00T', n),
    WhoId: KIM,
    WhatId: CASE,
    Subject: 'Email: Hello',
    CreatedDate: `2026-11-01T10:00:0${n}.000+0000`,
    ...over,
  });
  const row = (over: Partial<TaskToPair> = {}): TaskToPair => ({
    who: KIM,
    what: CASE,
    subject: 'Email: Hello',
    ofAnEmail: true,
    ...over,
  });
  const pairs = (
    rows: TaskToPair[],
    tasks: Array<Record<string, unknown>>,
    taken?: (id: string) => boolean,
  ): Array<[number, unknown]> =>
    [...pairedEmailTasks(new Map(rows.entries()), tasks, taken)]
      .map(([index, task]): [number, unknown] => [index, task['Id']])
      .sort(([a], [b]) => a - b);

  it('takes the one the email names for the same person before another of theirs', () => {
    expect(pairs([row(), row({ named: id('00T', 1) })], [held(1), held(2)])).toEqual([
      [0, id('00T', 2)],
      [1, id('00T', 1)],
    ]);
  });

  it('tells one person from another, and one record from another', () => {
    expect(
      pairs(
        [row({ who: LEE }), row({ what: OTHER_CASE }), row()],
        [held(1), held(2, { WhatId: OTHER_CASE }), held(3, { WhoId: LEE })],
      ),
    ).toEqual([
      [0, id('00T', 3)],
      [1, id('00T', 2)],
      [2, id('00T', 1)],
    ]);
  });

  it('takes the same subject first, and one of another subject typed over since', () => {
    expect(
      pairs(
        [row({ subject: 'Call Kim' }), row({ subject: 'Email: Bye' })],
        [held(1, { Subject: 'Email: Bye' }), held(2)],
      ),
    ).toEqual([
      [0, id('00T', 2)],
      [1, id('00T', 1)],
    ]);
  });

  it('takes one of the same person and subject on another record, moved in the source since', () => {
    expect(pairs([row({ what: OTHER_CASE })], [held(1)])).toEqual([[0, id('00T', 1)]]);
    expect(pairs([row({ what: OTHER_CASE, subject: 'Else' })], [held(1)])).toEqual([]);
  });

  it('takes the latest of several alike, in the order they were made', () => {
    expect(pairs([row(), row()], [held(3), held(1), held(2)])).toEqual([
      [0, id('00T', 2)],
      [1, id('00T', 3)],
    ]);
  });

  it('leaves a task that is no email’s to its email alone, and gives none twice', () => {
    expect(
      pairs(
        [row({ ofAnEmail: false }), row({ ofAnEmail: false, who: null, named: id('00T', 1) })],
        [held(1), held(2)],
      ),
    ).toEqual([[1, id('00T', 1)]]);
    expect(pairs([row(), row()], [held(1)])).toEqual([[0, id('00T', 1)]]);
  });

  it('gives none of those taken', () => {
    expect(pairs([row()], [held(1)], (of) => of === id('00T', 1))).toEqual([]);
  });
});

describe('fieldsOfTheTask', () => {
  const held = {
    Id: id('00T', 1),
    TaskSubtype: 'Email',
    Subject: 'Email: Hello',
    Status: 'Completed',
    Description: 'To: kim@example.com',
    ActivityDate: '2026-11-01',
  };
  const anyField = (): boolean => true;

  it('gives what differs, but the subtype and what is owed', () => {
    const payload = {
      TaskSubtype: 'Task',
      Subject: 'Email: Hello',
      Status: 'Open',
      WhatId: null,
      OwnerId: id('005', 1),
      Region__c: 'North',
    };

    expect(fieldsOfTheTask(payload, payload, held, anyField, new Set(['Region__c']))).toEqual({
      given: { Status: 'Open', OwnerId: id('005', 1) },
      lost: [],
    });
  });

  it('empties what Salesforce filled from the email where the source holds nothing, and only what it read', () => {
    const source = { Description: null, ActivityDate: '2026-10-01' };

    expect(fieldsOfTheTask({ ActivityDate: '2026-10-01' }, source, held, anyField).given).toEqual({
      ActivityDate: '2026-10-01',
      Description: null,
    });
    expect(fieldsOfTheTask({}, {}, held, anyField).given).toEqual({});
  });

  it('names what no update sets', () => {
    expect(
      fieldsOfTheTask(
        { IsRecurrence: true, Status: 'Open' },
        {},
        held,
        (field) => field !== 'IsRecurrence',
      ),
    ).toEqual({ given: { Status: 'Open' }, lost: ['IsRecurrence'] });
  });
});

describe('giveTasksTheirFields', () => {
  const taken: TaskAnswer = { success: true, errors: [] };
  const refused = (fields: string[]): TaskAnswer => ({
    success: false,
    errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Not so'],
    errorDetails: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Not so', fields }],
  });

  it('sends two hundred a call, those with something to give alone', async () => {
    const send = vi.fn(async (rows: Array<Record<string, unknown>>) => rows.map(() => taken));
    const told = vi.fn();
    const tasks = Array.from({ length: 202 }, (_, n) => ({
      id: id('00T', n),
      given: n === 0 ? {} : { Status: 'Open' },
      lost: [],
    }));

    const given = await giveTasksTheirFields(tasks, send, told);

    expect(given).toEqual({ given: 201, without: [] });
    expect(send.mock.calls.map(([rows]) => rows.length)).toEqual([200, 1]);
    expect(told).toHaveBeenCalledTimes(201);
    // Each held to a read of its own, and all to the clock of the target.
    expect([0, 1, 201].map(emailTaskUpdates)).toEqual([0, 3, 5]);
  });

  it('sends a task again without the fields refused, and names them', async () => {
    const send = vi.fn(async (rows: Array<Record<string, unknown>>) =>
      rows.map((row) => ('Status' in row ? refused(['status']) : taken)),
    );

    const given = await giveTasksTheirFields(
      [
        { id: id('00T', 1), given: { Status: 'Open', Subject: 'Hello' }, lost: ['IsRecurrence'] },
        { id: id('00T', 2), given: { Status: 'Open' }, lost: [] },
      ],
      send,
    );

    expect(given.given).toBe(1);
    expect(send).toHaveBeenLastCalledWith(
      [{ Id: id('00T', 1), Subject: 'Hello' }],
      expect.any(Function),
    );
    expect(given.without).toEqual([
      { field: 'IsRecurrence', records: 1, why: 'fixed' },
      {
        field: 'Status',
        records: 2,
        why: 'refused',
        refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not so',
      },
    ]);
  });

  it('tells the send the words Salesforce put in a task from those someone typed there', async () => {
    const at = '2026-10-14T08:00:00.000+0000';
    const held = { Status: 'Completed', CreatedDate: at, LastModifiedDate: at };
    const send = vi.fn(async (rows: Array<Record<string, unknown>>, asLeft: AsLeft) =>
      rows.map((row) => (asLeft('Completed', 'Status', row) ? taken : refused(['status']))),
    );
    const given = { Status: 'Open' };

    const said = await giveTasksTheirFields(
      [
        { id: id('00T', 1), given, lost: [], held },
        // Typed in before the run read it, or never read: what it holds may be someone's.
        {
          id: id('00T', 2),
          given,
          lost: [],
          held: { ...held, LastModifiedDate: '2026-10-14T08:01:00.000+0000' },
        },
        { id: id('00T', 3), given, lost: [] },
      ],
      send,
    );

    expect(said.given).toBe(1);
    expect(said.without).toMatchObject([{ field: 'Status', records: 2, why: 'refused' }]);
  });

  it('names every field of the tasks it left as Salesforce wrote them, and why', async () => {
    const one = [{ id: id('00T', 1), given: { Status: 'Open', Subject: 'Hello' }, lost: [] }];
    const left = async (
      send: Parameters<typeof giveTasksTheirFields>[1],
      stopped: () => boolean = () => false,
    ) => (await giveTasksTheirFields(one, send, () => undefined, stopped)).without;
    const both = (why: string, refusal?: string) =>
      ['Status', 'Subject'].map((field) => ({
        field,
        records: 1,
        why,
        ...(refusal ? { refusal } : {}),
      }));

    expect(await left(async () => [refused([])])).toEqual(
      both('refused', 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not so'),
    );
    expect(await left(async () => [])).toEqual(both('refused', 'no answer came for it'));
    expect(
      await left(async () => {
        throw new Error('ECONNRESET');
      }),
    ).toEqual(both('refused', 'ECONNRESET'));
    expect(await left(undefined)).toEqual(both('refused', 'the run sends no update'));
    expect(
      await left(
        async () => [taken],
        () => true,
      ),
    ).toEqual(both('stopped'));
    let cancelled = false;
    expect(
      await left(
        async () => {
          cancelled = true;
          return [];
        },
        () => cancelled,
      ),
    ).toEqual(both('stopped'));
  });
});
