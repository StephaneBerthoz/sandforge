import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  EMAIL_TASK_SLACK_MS,
  EmailTaskLinks,
  emailTasksPlanLines,
  findEmailTasks,
  giveEmailTasks,
  tasksOfTheTied,
  type EmailTasksSought,
  type EmailWritten,
  type TaskToWrite,
} from './emailTaskLinks.js';
import { relationsOfEmails } from './emailTasks.js';
import { selectRows } from '../../test/fakeSoql.js';
import { EmailTarget } from '../../test/emailTarget.js';
import {
  CASE,
  EMAIL,
  KIM,
  LEE,
  TASK_OF_KIM,
  TASK_OF_LEE,
  emailOfAPerson,
  tiedEmail,
} from '../../test/tiedEmail.js';

/** What a run is asked that holds no email but those its tasks are named by. */
const OF_THE_RUN = () => ({ taken: () => false, ours: () => false, firsts: new Map() });

/** The target once the email of `tiedEmail` is in and tied, and the target's id of each record. */
function tiedInTheTarget() {
  const target = new EmailTarget();
  const source = tiedEmail();
  const idOf = new Map<string, string>();
  const add = (objectApiName: string, row: Record<string, unknown>): string => {
    const { Id: id, ...fields } = row;
    const sent = Object.fromEntries(
      Object.entries(fields).map(([field, value]) => [field, idOf.get(String(value)) ?? value]),
    );
    const made = target.insert(objectApiName, [sent])[0].id;
    idOf.set(String(id), made);
    return made;
  };
  add('Case', source['Case'][0]);
  source['Contact'].forEach((row) => add('Contact', row));
  add('EmailMessage', { ...source['EmailMessage'][0], ActivityId: null });
  target.insert(
    'EmailMessageRelation',
    source['EmailMessageRelation'].slice(1).map(({ Id: _id, ...row }) => ({
      ...row,
      EmailMessageId: idOf.get(EMAIL),
      RelationId: idOf.get(String(row['RelationId'])),
    })),
  );
  const tasks = source['Task'].map((row): TaskToWrite => ({
    id: String(row['Id']),
    source: row,
    payload: Object.fromEntries(
      Object.entries(row)
        .filter(([field]) => field !== 'Id')
        .map(([field, value]) => [field, idOf.get(String(value)) ?? value]),
    ),
  }));
  const read = async (soql: string) => target.query(soql);
  return { target, source, idOf, tasks, read };
}

describe('findEmailTasks', () => {
  it('finds the task Salesforce wrote for each person of an email it tied', async () => {
    const { target, idOf, tasks, read } = tiedInTheTarget();

    const { records, withoutTheirs } = await findEmailTasks({
      tasks,
      emailOf: (task) =>
        task === TASK_OF_KIM
          ? { source: EMAIL, id: String(idOf.get(EMAIL)), onACase: true }
          : undefined,
      ties: true,
      query: read,
      began: new Date(),
      ...OF_THE_RUN(),
    });

    expect([...records].map(([at, task]) => [at, task['WhoId']])).toEqual([
      [0, idOf.get(KIM)],
      [1, idOf.get(LEE)],
    ]);
    expect(withoutTheirs.size).toBe(0);
    expect(target.tables['Task']).toHaveLength(2);
  });

  it('names the email on a case the target gave no task, and asks nothing of tasks no email names', async () => {
    const { target, idOf, tasks } = tiedInTheTarget();
    target.tables['EmailMessage'][0]['ActivityId'] = null;
    const email: EmailWritten = { source: EMAIL, id: String(idOf.get(EMAIL)), onACase: true };
    const query = vi.fn(async (soql: string) => target.query(soql));

    const found = await findEmailTasks({
      tasks,
      emailOf: (task) => (task === TASK_OF_KIM ? email : undefined),
      ties: false,
      query,
      began: new Date(),
      ...OF_THE_RUN(),
    });

    expect(found.withoutTheirs).toEqual(new Map([[TASK_OF_KIM, email]]));
    expect(found.records.size).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks for the fields the target has, from a while before the run began', async () => {
    const { tasks, target, idOf } = tiedInTheTarget();
    const query = vi.fn(async (soql: string) => target.query(soql));
    const began = new Date('2026-12-29T18:00:00.123Z');

    await findEmailTasks({
      tasks,
      emailOf: () => undefined,
      ties: true,
      query,
      readable: (field) => field !== 'Status',
      began,
      ...OF_THE_RUN(),
      ours: (email) => email === idOf.get(EMAIL),
    });

    const asked = query.mock.calls.map(([soql]) => soql).find((soql) => / FROM Task /.test(soql));
    expect(asked).not.toContain('Status');
    expect(asked).toContain('Description');
    expect(asked).toContain(
      `CreatedDate >= ${new Date(began.getTime() - EMAIL_TASK_SLACK_MS).toISOString().slice(0, 19)}Z`,
    );
  });
});

describe('findEmailTasks, beside the tasks of an email a person sent', () => {
  const LATER = new Date('2026-03-03T09:00:00Z');

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The email of the run tied at 8 o'clock, and what asks for its tasks. */
  function tiedAtEight() {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-02T08:00:00Z') });
    const { target, idOf, tasks, read } = tiedInTheTarget();
    const [kim, lee] = [KIM, LEE].map((id) => String(idOf.get(id)));
    const find = async (
      places: number[],
      over: Partial<EmailTasksSought> = {},
    ): Promise<unknown[]> => {
      const { records } = await findEmailTasks({
        ...OF_THE_RUN(),
        tasks: places.map((place) => tasks[place]),
        emailOf: () => undefined,
        ties: true,
        query: read,
        began: new Date('2026-03-02T08:00:00Z'),
        ours: (email) => email === idOf.get(EMAIL),
        ...over,
      });
      return places.map((_, at) => records.get(at)?.['Id']);
    };
    const [ofKim, ofLee] = target.tables['Task'];
    return { target, idOf, kim, lee, ofKim, ofLee, find };
  }

  it('takes those Salesforce wrote for the email of the run, and none of the person’s', async () => {
    const { target, idOf, kim, lee, ofKim, ofLee, find } = tiedAtEight();
    emailOfAPerson(target, { to: kim, cc: lee, on: idOf.get(CASE), at: LATER });
    emailOfAPerson(target, { to: lee, cc: kim, on: idOf.get(CASE), at: LATER });

    expect(await find([0, 1])).toEqual([ofKim['Id'], ofLee['Id']]);
    // Once Salesforce's are linked, those left are the person's.
    expect(
      await find([0, 1], { taken: (id) => [ofKim, ofLee].some((t) => t['Id'] === id) }),
    ).toEqual([undefined, undefined]);
  });

  it('takes none that another email names, though it was written at the same moment', async () => {
    const { target, idOf, kim, lee, ofLee, find } = tiedAtEight();
    emailOfAPerson(target, { to: lee, cc: kim, on: idOf.get(CASE), at: new Date() });

    expect(await find([1])).toEqual([ofLee['Id']]);
    expect(await find([1], { taken: (id) => id === ofLee['Id'] })).toEqual([undefined]);
  });

  it.each([
    ['of another user', { CreatedById: '005TGT000000002AAA' }],
    ['on another record', { WhatId: '500TGT000000099AAA' }],
    ['of another subject', { Subject: 'Email: Re: invoice' }],
    ['of another moment', { CreatedDate: '2026-03-02T08:00:03.000+0000' }],
  ])('takes none %s than the one the email names', async (_, over) => {
    const { ofLee, find } = tiedAtEight();
    Object.assign(ofLee, over);

    expect(await find([1])).toEqual([undefined]);
  });

  it('takes the second’s of a page after the first’s, given the source’s fields since', async () => {
    const { ofKim, ofLee, find } = tiedAtEight();
    const firsts = new Map();
    expect(await find([0], { firsts })).toEqual([ofKim['Id']]);
    ofKim['Subject'] = 'Email: typed over';

    const taken = (id: string): boolean => id === ofKim['Id'];
    expect(await find([1], { firsts, taken })).toEqual([ofLee['Id']]);
    // As does a run that goes on from the one that gave them.
    expect(await find([1], { taken })).toEqual([ofLee['Id']]);
  });

  it('takes one written by the first call of two that tied the email', async () => {
    const { target, idOf, ofLee, find } = tiedAtEight();
    vi.setSystemTime(new Date('2026-03-02T08:00:20Z'));
    const [max] = target.insert('Contact', [{ LastName: 'Max', Email: 'max@example.com' }]);
    target.insert('EmailMessageRelation', [
      {
        EmailMessageId: idOf.get(EMAIL),
        RelationId: max.id,
        RelationType: 'CcAddress',
        // The mailbox she shares with Lee.
        RelationAddress: 'lee@example.com',
      },
    ]);
    // The email names Max's now: Kim's, which it named, is deleted.
    expect(target.deleted).toHaveLength(1);

    expect(await find([0, 1])).toEqual([undefined, ofLee['Id']]);
  });
});

describe('giveEmailTasks', () => {
  it('gives each its own fields but those owed, and says which place took them', async () => {
    const update = vi.fn(async (rows: Array<Record<string, unknown>>) =>
      rows.map(() => ({ success: true, errors: [] })),
    );
    const gave = vi.fn();
    const task = (id: string, status: string): TaskToWrite => ({
      id,
      source: {},
      payload: { Status: status, IsReminderSet: true },
      owed: new Set(['IsReminderSet']),
    });

    const said = await giveEmailTasks(
      [task('a', 'Open'), task('b', 'Completed')],
      new Map([
        [0, { Id: 'T0', Status: 'Completed' }],
        [1, { Id: 'T1', Status: 'Completed' }],
      ]),
      { updatable: () => true, update, gave },
    );

    expect(said).toEqual({ given: 1, without: [] });
    expect(update).toHaveBeenCalledExactlyOnceWith(
      [{ Id: 'T0', Status: 'Open' }],
      expect.any(Function),
    );
    expect(gave).toHaveBeenCalledExactlyOnceWith(0, { Id: 'T0', Status: 'Open' });
  });
});

describe('EmailTaskLinks', () => {
  it('tells the emails on a case a relation is to tie, and all of them where nobody answers', async () => {
    const { source } = tiedInTheTarget();
    const links = new EmailTaskLinks();
    const ofAnAccount = {
      Id: '02sSRC000000002AAA',
      RelatedToId: '001SRC000000001AAA',
      ActivityId: '00TSRC000000003AAA',
    };
    links.read([...source['EmailMessage'], ofAnAccount]);
    const emails = [...source['EmailMessage'], ofAnAccount];
    const relations = (ids: string[]) =>
      relationsOfEmails(async (soql) => selectRows(source, soql), ids);

    expect(
      await links.tiedAmong(emails, relations, (id) => (id === LEE ? 'T' : undefined), undefined),
    ).toEqual(new Set([EMAIL]));
    expect(
      await links.tiedAmong(
        emails,
        relations,
        () => undefined,
        async () => [],
      ),
    ).toEqual(new Set());
    expect(
      await links.tiedAmong(
        emails,
        async () => {
          throw new Error('ECONNRESET');
        },
        () => undefined,
        undefined,
      ),
    ).toEqual(new Set([EMAIL]));
  });

  it('tells none of an email that goes in without the address of the one the target holds', async () => {
    const { source } = tiedInTheTarget();
    const links = new EmailTaskLinks();
    links.read(source['EmailMessage']);
    const withoutLees = { ...source['EmailMessage'][0], CcAddress: null };
    const tiedTo = (who: string) =>
      links.tiedAmong(
        [withoutLees],
        async (ids) => relationsOfEmails(async (soql) => selectRows(source, soql), ids),
        (id) => (id === who ? 'T' : undefined),
        async () => [],
      );

    expect(await tiedTo(LEE)).toEqual(new Set());
    expect(await tiedTo(KIM)).toEqual(new Set([EMAIL]));
  });

  it('links the tasks of a tied email once each, given what the source’s hold', async () => {
    const { target, source, idOf, tasks, read } = tiedInTheTarget();
    const links = new EmailTaskLinks();
    links.read(source['EmailMessage']);
    links.wrote(EMAIL, String(idOf.get(EMAIL)));
    const to = {
      ties: true,
      query: read,
      updatable: (field: string) => field !== 'TaskSubtype',
      update: async (rows: Array<Record<string, unknown>>) => target.update('Task', rows),
    };

    const first = await links.link(tasks, to);
    const again = await links.link(tasks, to);

    expect([...first.linked.keys()]).toEqual([TASK_OF_KIM, TASK_OF_LEE]);
    expect(first.without).toEqual([]);
    expect(target.tables['Task'].map(({ Status }) => Status)).toEqual(['In Progress', 'Completed']);
    expect(target.tables['Task'].every(({ WhatId }) => WhatId === idOf.get(CASE))).toBe(true);
    expect(again.linked.size).toBe(0);
  });

  it('links none of the tasks it was told are taken, and says a read that failed', async () => {
    const { target, idOf, tasks, read } = tiedInTheTarget();
    const links = new EmailTaskLinks();
    links.wrote(EMAIL, String(idOf.get(EMAIL)));
    links.take(target.tables['Task'].map((task) => String(task['Id'])));
    const to = { ties: true, query: read, updatable: () => true };

    expect((await links.link(tasks, to)).linked.size).toBe(0);
    expect(
      await links.link(tasks, {
        ...to,
        query: async () => {
          throw new Error('ECONNRESET');
        },
      }),
    ).toMatchObject({ unread: 'ECONNRESET', without: [] });
  });
});

describe('emailTasksPlanLines', () => {
  it('says what becomes of the tasks, of a plan that writes emails with them', () => {
    const plan = (...objects: string[]) =>
      emailTasksPlanLines(objects.map((objectApiName) => ({ objectApiName, rows: 3 })));

    expect(plan('EmailMessage', 'Task')).toHaveLength(1);
    expect(plan('EmailMessage', 'Task')[0]).toContain('The run links to it');
    expect(plan('Task')).toEqual([]);
  });
});

describe('tasksOfTheTied', () => {
  const relation = (n: number, email: string, person: string) => ({
    referenceId: `EmailMessageRelation-${n}`,
    fields: { EmailMessageId: email, RelationId: person, RelationType: 'ToAddress' },
  });
  const task = (n: number, who: string, what: string, subtype = 'Email') => ({
    referenceId: `Task/${n}`,
    fields: { TaskSubtype: subtype, WhoId: who, WhatId: what },
  });
  const email = (n: number, named: string) => ({
    referenceId: `Email-${n}`,
    fields: { ParentId: 'Case-1', ActivityId: named, ToAddress: 'kim@example.com' },
  });
  const HELD = new Set(['Kim', 'Lee', 'Case-1']);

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
        [email(1, 'Task/3')],
        [relation(1, 'Email-1', 'Kim'), relation(2, 'Email-1', 'Lee')],
        HELD,
      ),
    ).toEqual(
      new Map([
        ['Task/3', 'Email-1'],
        ['Task/2', 'Email-1'],
      ]),
    );
  });

  it('counts the task an email names of nobody only where the platform writes one more', () => {
    const named = { referenceId: 'Task/1', fields: { TaskSubtype: 'Email', WhatId: 'Case-1' } };
    const ofKim = task(2, 'Kim', 'Case-1');
    const relations = [relation(1, 'Email-1', 'Kim')];

    expect(tasksOfTheTied([named], [email(1, 'Task/1')], relations, HELD).size).toBe(1);
    expect([
      ...tasksOfTheTied([named, ofKim], [email(1, 'Task/1')], relations, HELD).keys(),
    ]).toEqual(['Task/2']);
  });
});
