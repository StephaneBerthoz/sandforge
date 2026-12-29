import { describe, expect, it, vi } from 'vitest';
import {
  SET_AT_CREATION,
  emailTaskUpdates,
  emailTasksOfTheTarget,
  emailTasksShortWords,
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
  type TaskAnswer,
  type TaskToPair,
} from './emailTasks.js';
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
    expect(asked[0]).toContain('SELECT Id, WhoId, WhatId, Subject, CreatedDate, Status FROM Task');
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
    expect(emailTaskUpdates(201)).toBe(2);
    expect(emailTasksShortWords(given)).toEqual([]);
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
    expect(send).toHaveBeenLastCalledWith([{ Id: id('00T', 1), Subject: 'Hello' }]);
    expect(emailTasksShortWords(given)).toEqual([
      `1 linked without IsRecurrence: ${SET_AT_CREATION}`,
      '2 linked without Status: FIELD_CUSTOM_VALIDATION_EXCEPTION: Not so',
    ]);
  });

  it('says the tasks it left as Salesforce wrote them, and the first reason', async () => {
    const one = [{ id: id('00T', 1), given: { Status: 'Open' }, lost: [] }];
    const words = async (
      send: Parameters<typeof giveTasksTheirFields>[1],
      stopped = false,
    ): Promise<string[]> =>
      emailTasksShortWords(
        await giveTasksTheirFields(
          one,
          send,
          () => undefined,
          () => stopped,
        ),
      );
    const left = '1 linked and left as Salesforce wrote it, without the fields of the source’s: ';

    const said = [
      await words(async () => [refused([])]),
      await words(async () => []),
      await words(async () => {
        throw new Error('ECONNRESET');
      }),
      await words(undefined),
      await words(async () => [taken], true),
    ].flat();

    expect(said).toEqual(
      [
        'FIELD_CUSTOM_VALIDATION_EXCEPTION: Not so',
        'no answer came for it',
        'ECONNRESET',
        'the run sends no update',
        'the run was cancelled first',
      ].map((why) => `${left.replace('’', "'")}${why}`),
    );
  });
});
