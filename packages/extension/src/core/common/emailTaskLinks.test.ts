import { describe, it, expect, vi } from 'vitest';
import {
  EMAIL_TASK_SLACK_MS,
  EmailTaskLinks,
  emailTasksPlanLines,
  findEmailTasks,
  giveEmailTasks,
  tasksOfTheTied,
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
  tiedEmail,
} from '../../test/tiedEmail.js';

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
      taken: () => false,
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
      taken: () => false,
    });

    expect(found.withoutTheirs).toEqual(new Map([[TASK_OF_KIM, email]]));
    expect(found.records.size).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('asks for the fields the target has, from a while before the run began', async () => {
    const { tasks, target } = tiedInTheTarget();
    const query = vi.fn(async (soql: string) => target.query(soql));
    const began = new Date('2026-12-29T18:00:00.123Z');

    await findEmailTasks({
      tasks,
      emailOf: () => undefined,
      ties: true,
      query,
      readable: (field) => field !== 'Status',
      began,
      taken: () => false,
    });

    const asked = query.mock.calls[0][0];
    expect(asked).not.toContain('Status');
    expect(asked).toContain('Description');
    expect(asked).toContain(
      `CreatedDate >= ${new Date(began.getTime() - EMAIL_TASK_SLACK_MS).toISOString().slice(0, 19)}Z`,
    );
  });
});

describe('findEmailTasks, of an email an earlier run wrote', () => {
  it('leaves the task of an email no run made, written on the same record since', async () => {
    const { target, idOf, tasks, read } = tiedInTheTarget();
    // A person answers the contact from the copied case, before the run is taken up.
    const kim = String(idOf.get(KIM));
    const theirs = target.insert('EmailMessage', [
      { Subject: 'Re: broken', ToAddress: 'kim@example.com', ParentId: idOf.get(CASE) },
    ])[0].id;
    target.insert('EmailMessageRelation', [
      {
        EmailMessageId: theirs,
        RelationId: kim,
        RelationType: 'ToAddress',
        RelationAddress: 'kim@example.com',
      },
    ]);
    const copy = String(idOf.get(EMAIL));
    // The copy names the other contact's task: Kim's is told by who it is of.
    target.tables['EmailMessage'][0]['ActivityId'] = target.tables['Task'].find(
      (row) => row['WhoId'] === idOf.get(LEE),
    )!['Id'];
    const sought = {
      tasks: [tasks[0]],
      emailOf: () => undefined,
      ties: true,
      query: read,
      began: new Date(),
      taken: () => false,
    };

    const { records } = await findEmailTasks({ ...sought, ours: (id) => id === copy });

    const named = target.tables['EmailMessage'][1]['ActivityId'];
    expect(target.tables['Task'].filter((row) => row['WhoId'] === kim)).toHaveLength(2);
    expect([...records.values()].map((row) => row['Id'])).toHaveLength(1);
    expect(records.get(0)?.['Id']).not.toBe(named);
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
    expect(update).toHaveBeenCalledExactlyOnceWith([{ Id: 'T0', Status: 'Open' }]);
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
    const emails = [EMAIL, ofAnAccount.Id];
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

  it('links the tasks of a tied email once each, given what the source’s hold', async () => {
    const { target, source, idOf, tasks, read } = tiedInTheTarget();
    const links = new EmailTaskLinks();
    links.read(source['EmailMessage']);
    const to = {
      ties: true,
      query: read,
      writtenAs: (email: string) => idOf.get(email),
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
    const { target, tasks, read } = tiedInTheTarget();
    const links = new EmailTaskLinks();
    links.take(target.tables['Task'].map((task) => String(task['Id'])));
    const to = { ties: true, query: read, writtenAs: () => undefined, updatable: () => true };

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
    referenceId: `Task-${n}`,
    fields: { TaskSubtype: subtype, WhoId: who, WhatId: what },
  });
  const email = (n: number, named: string) => ({
    referenceId: `Email-${n}`,
    fields: { ParentId: 'Case-1', ActivityId: named },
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
        [email(1, 'Task-3')],
        [relation(1, 'Email-1', 'Kim'), relation(2, 'Email-1', 'Lee')],
        HELD,
      ),
    ).toEqual(
      new Map([
        ['Task-3', 'Email-1'],
        ['Task-2', 'Email-1'],
      ]),
    );
  });

  it('counts the task an email names of nobody only where the platform writes one more', () => {
    const named = { referenceId: 'Task-1', fields: { TaskSubtype: 'Email', WhatId: 'Case-1' } };
    const ofKim = task(2, 'Kim', 'Case-1');
    const relations = [relation(1, 'Email-1', 'Kim')];

    expect(tasksOfTheTied([named], [email(1, 'Task-1')], relations, HELD).size).toBe(1);
    expect([
      ...tasksOfTheTied([named, ofKim], [email(1, 'Task-1')], relations, HELD).keys(),
    ]).toEqual(['Task-2']);
  });
});
