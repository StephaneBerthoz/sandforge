import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig, SyncObjectResult } from '@sandforge/shared';
import type { OperationOutcome } from './DataSync.js';
import {
  SyncEmailTasks,
  emailTaskCallsOf,
  emailTaskRequestsOf,
  emailTasksCheckLines,
  movedWhy,
  tasksLinkedNote,
  tasksThePlatformMayWrite,
  type TaskLinking,
} from './syncEmailTasks.js';
import { SyncRunLinks } from './syncRowPreparation.js';
import { EmailTarget } from '../../test/emailTarget.js';
import {
  CASE,
  EMAIL,
  KIM,
  LEE,
  TASK_OF_KIM,
  TASK_OF_LEE,
  TYPED,
  tasksHeld,
  tiedEmail,
} from '../../test/tiedEmail.js';

type Row = Record<string, unknown>;

const OWNER = '005SRC000000001AAA';

const object = (
  objectApiName: string,
  operation: SyncObjectConfig['operation'] = 'insert',
): SyncObjectConfig => ({
  objectApiName,
  operation,
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
});

const OBJECTS = ['EmailMessage', 'EmailMessageRelation', 'Task'].map((name) => object(name));
const EMAILS = OBJECTS[0];

const preparedOf = (rows: Row[]) => ({
  records: rows.map((row) => ({ ...row })),
  sourceIds: rows.map(({ Id: id }) => String(id)),
  sources: rows,
  unsettled: [] as Row[],
});

const resultOf = (
  objectApiName: string,
  over: Partial<SyncObjectResult> = {},
): SyncObjectResult => ({
  objectApiName,
  operation: 'insert',
  processed: 0,
  success: 0,
  failed: 0,
  skipped: 0,
  conflictCount: 0,
  errors: [],
  ...over,
});

/** A run whose email and relations are in, about to write the tasks of `source`. */
function aboutToWriteTasks(source = tiedEmail()) {
  const target = new EmailTarget();
  const links = new SyncRunLinks();
  const put = (objectApiName: string, { Id: id, ...fields }: Row): string => {
    const sent = Object.fromEntries(
      Object.entries(fields).map(([name, value]) => [name, links.targetOf(String(value)) ?? value]),
    );
    const made = target.insert(objectApiName, [sent])[0];
    links.noteWritten(String(id), made.id);
    return made.id;
  };
  put('Case', source['Case'][0]);
  source['Contact'].forEach((row) => put('Contact', row));
  const tasks = SyncEmailTasks.of(OBJECTS)!;
  return { source, target, links, put, tasks };
}

/** The emails and their relations as the run writes them. */
async function writeEmails({
  source,
  target,
  links,
  put,
  tasks,
}: ReturnType<typeof aboutToWriteTasks>): Promise<void> {
  const { prepared } = await tasks.emailsRead(preparedOf(source['EmailMessage']), {
    copyOf: (id) => links.targetOf(id),
    relations: async () => source['EmailMessageRelation'],
  });
  const ids = prepared.records.map((row) => put('EmailMessage', row));
  tasks.noteEmails(
    EMAILS,
    ids.map((id) => ({ success: true, id, errors: [] })),
    prepared.sourceIds,
  );
  target.insert(
    'EmailMessageRelation',
    source['EmailMessageRelation']
      .filter((relation) => relation['RelationId'])
      .map(({ Id: _, ...relation }) => ({
        ...relation,
        EmailMessageId: links.targetOf(EMAIL),
        RelationId: links.targetOf(String(relation['RelationId'])),
      })),
  );
}

const linking = (
  { target, links, source }: ReturnType<typeof aboutToWriteTasks>,
  over: Partial<TaskLinking> = {},
): TaskLinking => ({
  rows: source['Task'].map(({ Id: _, ...task }, at) => ({
    at,
    payload: {
      ...task,
      WhoId: links.targetOf(String(task['WhoId'])),
      WhatId: links.targetOf(String(task['WhatId'])),
    },
    settled: new Set(['WhoId', 'WhatId']),
  })),
  target: null,
  query: async (soql) => target.query(soql),
  copyOf: (id) => links.targetOf(id),
  ready: () => undefined,
  linked: (pairs) => pairs.forEach(([from, to]) => links.noteWritten(from, to)),
  gave: () => undefined,
  update: async (records) => target.update('Task', records),
  stopped: () => false,
  ...over,
});

describe('SyncEmailTasks.of', () => {
  it('is of a run that creates both emails and tasks, and of no other', () => {
    expect(SyncEmailTasks.of(OBJECTS)?.tasks.objectApiName).toBe('Task');
    expect(SyncEmailTasks.of([object('Task'), object('Case')])).toBeUndefined();
    expect(SyncEmailTasks.of([object('EmailMessage')])).toBeUndefined();
    expect(SyncEmailTasks.of([object('EmailMessage'), object('Task', 'update')])).toBeUndefined();
  });
});

describe('SyncEmailTasks.emailsRead', () => {
  const read = async (relations: Row[]) => {
    const { tasks, links, source } = aboutToWriteTasks();
    return tasks.emailsRead(preparedOf(source['EmailMessage']), {
      copyOf: (id) => links.targetOf(id),
      relations: async () => relations,
    });
  };

  it('sends an email a relation is to tie without the task it names', async () => {
    const { prepared, first } = await read(tiedEmail()['EmailMessageRelation']);

    expect(prepared.records[0]).not.toHaveProperty('ActivityId');
    expect(first).toEqual([]);
  });

  it('asks for the task of an email on a case tied to nobody, which it names as it goes in', async () => {
    const { prepared, first } = await read([]);

    expect(prepared.records[0]['ActivityId']).toBe(TASK_OF_KIM);
    expect(first).toEqual([TASK_OF_KIM]);
  });
});

describe('SyncEmailTasks.link', () => {
  it("links the tasks to the platform's, each given what the source's holds, and sends none", async () => {
    const run = aboutToWriteTasks();
    await writeEmails(run);
    const { tasks, target, links, source } = run;

    const prepared = await tasks.link(preparedOf(source['Task']), linking(run));

    expect(prepared.records).toEqual([]);
    expect(tasksHeld(target)).toContain(`Kim: ${TYPED.Status}, ${TYPED.Description}`);
    expect([TASK_OF_KIM, TASK_OF_LEE].map((id) => links.targetOf(id)).sort()).toEqual(
      target.tables['Task'].map(({ Id: id }) => id).sort(),
    );
    expect(tasks.unsaid).toBe(true);
    // Another object's result says nothing of them, and the tasks' says it once.
    expect(tasks.joined(resultOf('Case'))).toEqual(resultOf('Case'));
    expect(tasks.joined(resultOf('Task'))).toMatchObject({
      skipped: 2,
      // The second holds the source's own words already.
      writtenByThePlatform: { records: 2, given: 1 },
    });
    expect(tasks.unsaid).toBe(false);
    expect(tasks.joined(resultOf('Task'))).toEqual(resultOf('Task'));
  });

  it('gives a task the rest where the target holds none of the owner the source names', async () => {
    const run = aboutToWriteTasks();
    await writeEmails(run);
    const { tasks, target, source } = run;
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: Owner ID: owner cannot be blank';
    const update = vi.fn(async (records: Row[]): Promise<OperationOutcome[]> =>
      records.map((record) =>
        'OwnerId' in record
          ? { success: false, id: String(record['Id']), errors: [refusal] }
          : target.update('Task', [record])[0],
      ),
    );
    const to = linking(run, {
      update,
      target: {
        fields: [
          { name: 'OwnerId', type: 'reference', referenceTo: ['User'] },
          { name: 'WhoId', type: 'reference', referenceTo: ['Contact'] },
          { name: 'WhatId', type: 'reference', referenceTo: ['Case'] },
          ...['Subject', 'Description', 'Status', 'TaskSubtype'].map((name) => ({
            name,
            type: 'string',
          })),
        ].map((field) => ({
          createable: true,
          updateable: true,
          nillable: true,
          ...field,
        })) as never,
        updatable: new Set(['OwnerId', 'WhoId', 'WhatId', 'Subject', 'Description', 'Status']),
      },
    });

    await tasks.link(preparedOf(source['Task']), {
      ...to,
      rows: to.rows.map((row) => ({ ...row, payload: { ...row.payload, OwnerId: OWNER } })),
    });

    expect(update).toHaveBeenCalledTimes(2);
    expect(tasksHeld(target)).toContain(`Kim: ${TYPED.Status}, ${TYPED.Description}`);
    const said = tasks.joined(resultOf('Task'));
    expect(said.lookupsLeftOut).toEqual([
      { records: 2, fields: ['OwnerId'], reason: 'notInTarget', refusal },
    ]);
    expect(said).not.toHaveProperty('linkedWithout');
  });

  it('leaves every task to the write, and says why, where the target cannot be read', async () => {
    const run = aboutToWriteTasks();
    await writeEmails(run);
    const { tasks, source } = run;

    const prepared = await tasks.link(
      preparedOf(source['Task']),
      linking(run, {
        query: async () => {
          throw new Error('INSUFFICIENT_ACCESS');
        },
      }),
    );

    expect(prepared.records).toHaveLength(2);
    const said = tasks.joined(resultOf('Task', { processed: 2, success: 2 }));
    expect(said.errors.join(' ')).toContain('INSUFFICIENT_ACCESS');
    expect(said).not.toHaveProperty('writtenByThePlatform');
  });

  it('reads nothing of the target for tasks no email of the run could have', async () => {
    const run = aboutToWriteTasks();
    const query = vi.fn(async () => []);

    const prepared = await run.tasks.link(preparedOf(run.source['Task']), linking(run, { query }));

    expect(prepared.records).toHaveLength(2);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('SyncEmailTasks.joined', () => {
  it('adds the tasks written before their emails to those written in their turn', () => {
    const tasks = SyncEmailTasks.of(OBJECTS)!;
    tasks.noteFirst(
      [TASK_OF_KIM],
      resultOf('Task', {
        processed: 1,
        success: 1,
        lookupsLeftOut: [{ records: 1, fields: ['OwnerId'], reason: 'notInTarget' }],
      }),
    );

    expect([...tasks.writtenFirst]).toEqual([TASK_OF_KIM.slice(0, 15)]);
    expect(
      tasks.joined(resultOf('Task', { processed: 3, success: 2, failed: 1, errors: ['no'] })),
    ).toEqual(
      resultOf('Task', {
        processed: 4,
        success: 3,
        failed: 1,
        errors: ['no'],
        lookupsLeftOut: [{ records: 1, fields: ['OwnerId'], reason: 'notInTarget' }],
      }),
    );
  });
});

describe('SyncEmailTasks.simulated', () => {
  it('takes out of the write the tasks the platform is to make, and leaves the others', async () => {
    const source = tiedEmail();
    source['Task'].push({ Id: '00TSRC000000003AAA', WhoId: KIM, WhatId: CASE, Subject: 'Call' });
    const links = new SyncRunLinks();
    for (const id of [CASE, KIM, LEE, EMAIL]) links.noteWritten(id, id);
    const tasks = SyncEmailTasks.of(OBJECTS)!;
    await tasks.emailsRead(preparedOf(source['EmailMessage']), {
      copyOf: (id) => links.targetOf(id),
      relations: async () => source['EmailMessageRelation'],
    });
    tasks.noteTied(source['EmailMessageRelation'].filter((relation) => relation['RelationId']));

    const { prepared, linked } = tasks.simulated(preparedOf(source['Task']), links);

    expect(linked).toBe(2);
    expect(prepared.records.map((task) => task['Subject'])).toEqual(['Call']);
    expect(links.targetOf(TASK_OF_LEE)).toBe(TASK_OF_LEE);
  });
});

describe('what the gate counts of the tasks of emails', () => {
  const counted = (emails: number, relations: number, tasks: number, batchSize = 200) => [
    { objectApiName: 'EmailMessage', operation: 'insert' as const, rows: emails, batchSize },
    {
      objectApiName: 'EmailMessageRelation',
      operation: 'insert' as const,
      rows: relations,
      batchSize,
    },
    { objectApiName: 'Task', operation: 'insert' as const, rows: tasks, batchSize },
  ];

  it('says one an email and one a relation at most, of the tasks the run writes', () => {
    expect(tasksThePlatformMayWrite(counted(3, 4, 50))).toBe(7);
    expect(tasksThePlatformMayWrite(counted(3, 4, 5))).toBe(5);
    expect(tasksThePlatformMayWrite(counted(0, 4, 5))).toBe(0);
  });

  it('counts an update in calls of the batch size of the tasks', () => {
    expect(emailTaskCallsOf(counted(300, 0, 300))).toEqual([200, 100]);
    expect(emailTaskCallsOf(counted(300, 0, 300, 100))).toEqual([100, 100, 100]);
    expect(emailTaskCallsOf(counted(300, 0, 0))).toEqual([]);
  });

  it('counts what is read of the emails an earlier run copied, whose tasks are still to write', () => {
    expect(emailTaskRequestsOf(counted(0, 0, 10))).toBe(0);
    // When they went in, and the email each task found is of: beside the reads of any run.
    expect(emailTaskRequestsOf(counted(0, 0, 10), 10)).toBe(6 + 2);
    expect(emailTaskRequestsOf(counted(10, 10, 10))).toBe(1 + 6);
    expect(emailTaskCallsOf(counted(0, 0, 10), 4)).toEqual([4]);
  });

  it('says them as the command does, and why the tasks go last', () => {
    expect(emailTasksCheckLines({})).toEqual([]);
    expect(emailTasksCheckLines({ tasksByThePlatform: 2 })[0]).toMatch(
      /^ {2}of them, up to 2 Task/,
    );
    expect(emailTasksCheckLines({ tasksLinked: 2 })[0]).toMatch(/^ {2}not counted: 2 Task/);
    expect(tasksLinkedNote(2)).toMatch(/^2 record\(s\) would be linked to the task/);
    expect(movedWhy({ field: 'AccountId' })).toBe('its AccountId names one');
    expect(movedWhy({ field: 'ActivityId', why: 'emailTasks' })).toContain(
      'the platform writes the tasks of an email itself',
    );
    expect(movedWhy({ field: 'ParentId', why: 'feedPosts' })).toBe(
      'the platform posts each to the feed itself, and the run links to those posts',
    );
  });
});
