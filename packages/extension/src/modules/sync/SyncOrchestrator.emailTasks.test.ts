/**
 * A sync of an email tied to its contacts: Salesforce deletes the task the
 * email names as its relations tie it, and writes one a contact. Seen between
 * two real orgs, each email had its tasks twice, the second pass wrote again
 * those Salesforce had deleted, and taking the first pass back ended partial.
 */

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync } from './DataSync.js';
import { ConflictResolver } from './ConflictResolver.js';
import { WriteCancelledError } from './WriteCancelledError.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import type { SyncIdMapStore } from './SyncIdMap.js';
import type { SyncCountedWrite, SyncWriteGate } from './SyncRunGate.js';
import { lateTieRequests } from '../forge/emailTasksAtTheGate.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { EmailTarget, type Inserted } from '../../test/emailTarget.js';
import { served, type Served } from '../../test/emailTargetServed.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import {
  CASE,
  EMAIL,
  KIM,
  LEE,
  REFUSES_THE_FIRST,
  TASK_OF_KIM,
  TASK_OF_LEE,
  TYPED,
  TYPED_HERE,
  emailOfAPerson,
  emailsOfTheirTasks,
  tasksHeld,
  tasksNamed,
  theirTasks,
  tiedEmail,
} from '../../test/tiedEmail.js';

type Row = Record<string, unknown>;

const FIXED_AT_CREATION = ['RelationAddress', 'TaskSubtype', 'ActivityId'];

const field = (name: string, type = 'string', referenceTo?: string[]) => ({
  name,
  type,
  createable: true,
  updateable: !FIXED_AT_CREATION.includes(name),
  nillable: true,
  ...(referenceTo ? { referenceTo } : {}),
});

const DESCRIBES: Record<string, TargetWriteFields> = {
  Account: targetWriteFieldsOf({ name: 'Account', fields: [field('Name')] }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [field('LastName'), field('Email', 'email')],
  }),
  Case: targetWriteFieldsOf({ name: 'Case', fields: [field('Subject')] }),
  EmailMessage: targetWriteFieldsOf({
    name: 'EmailMessage',
    fields: [
      field('Subject'),
      field('FromAddress', 'email'),
      field('ToAddress'),
      field('CcAddress'),
      field('ParentId', 'reference', ['Case']),
      field('RelatedToId', 'reference', ['Account', 'Case']),
      field('ActivityId', 'reference', ['Task']),
    ],
  }),
  EmailMessageRelation: targetWriteFieldsOf({
    name: 'EmailMessageRelation',
    fields: [
      field('EmailMessageId', 'reference', ['EmailMessage']),
      field('RelationId', 'reference', ['Contact', 'Lead', 'User']),
      field('RelationType', 'picklist'),
      field('RelationAddress'),
    ],
  }),
  Task: targetWriteFieldsOf({
    name: 'Task',
    fields: [
      field('Subject'),
      field('Description', 'textarea'),
      field('Status', 'picklist'),
      field('TaskSubtype', 'picklist'),
      field('ActivityDate', 'date'),
      field('WhoId', 'reference', ['Contact', 'Lead']),
      field('WhatId', 'reference', ['Account', 'Case']),
    ],
  }),
};

const objectConfig = (
  objectApiName: string,
  insertOrder: number,
  over: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
  ...over,
});

const config = (over: Partial<SyncConfig> = {}): SyncConfig => ({
  id: 'config-emails',
  name: 'Cases, their emails and their tasks',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: ['Case', 'Contact', 'EmailMessage', 'EmailMessageRelation', 'Task'].map((name, at) =>
    objectConfig(name, at),
  ),
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

/** The pairs a saved configuration keeps from one pass to the next, and which copies another stands for. */
function savedPairs(): SyncIdMapStore & { of: Map<string, string>; replaced: Mock } {
  const of = new Map<string, string>();
  return {
    of,
    replaced: vi.fn(async () => undefined),
    load: async () => new Map([...of].map(([source, target]) => [source.slice(0, 15), target])),
    record: async (_config, _orgs, _object, pairs) => {
      // By its first fifteen characters: a run may name a record of an earlier one's so.
      const known = (id: string) => [...of.keys()].find((key) => key.startsWith(id.slice(0, 15)));
      for (const [source, target] of pairs) of.set(known(source) ?? source, target);
    },
  };
}

function recorder() {
  const created: Record<string, string[]> = {};
  const deleted: Record<string, string[]> = {};
  const creations: NonNullable<SyncOrchestratorDeps['creations']> = {
    runId: 'run-1',
    note: (object, ids) => (created[object] ??= []).push(...ids),
    deleted: (object, ids) => (deleted[object] ??= []).push(...ids),
    flush: async () => undefined,
  };
  return { created, deleted, creations };
}

function orchestrator(
  target: EmailTarget,
  rows: Record<string, FakeRow[]> = tiedEmail(),
  extra: Partial<SyncOrchestratorDeps> = {},
  /** Where it inserts: a connection of the product to the target, when a test has one. */
  org: Pick<Served, 'insert'> | EmailTarget = target,
): SyncOrchestrator {
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: async (object, records) => org.insert(object, records),
      update: async (object, records) => target.update(object, records),
      upsert: async () => [],
      delete: async (_object, ids) => target.remove(ids),
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      (rows[objectApiName] ?? []).map((row): Row => ({ ...row })),
    querySourceRows: async (soql) => selectRows(rows, soql),
    queryTarget: async () => [],
    queryTargetRows: async (soql) => target.query(soql),
    describeTargetFields,
    readSourceIds: async ({ objectApiName }) =>
      (rows[objectApiName] ?? []).map((row) => String(row['Id'])),
    findInTarget: async (_org, { objectApiName }, _field, ids) =>
      new Map(
        ids.flatMap((id) =>
          (target.tables[objectApiName] ?? []).some((row) => row['Id'] === id)
            ? [[String(id).toLowerCase(), 1] as const]
            : [],
        ),
      ),
    ...extra,
  });
}

/** What the target holds of a task now. */
const heldNow = (target: EmailTarget, id: unknown): FakeRow | undefined =>
  target.tables['Task'].find((task) => task['Id'] === id);

const THEIRS = [
  `Kim: ${TYPED.Status}, ${TYPED.Description}`,
  'Lee: Completed, To: kim@example.com\nCC: lee@example.com',
];

describe('SyncOrchestrator — the tasks of an email', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ties the email before its tasks, and links these to the ones Salesforce writes then', async () => {
    const target = new EmailTarget();
    const { created, creations } = recorder();

    const result = await orchestrator(target, tiedEmail(), { creations }).execute(config());

    expect(tasksHeld(target)).toEqual(THEIRS);
    expect(target.sent['Task'] ?? []).toEqual([]);
    expect(target.deleted).toEqual([]);
    const tasks = result.objectResults.find(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks).toMatchObject({
      processed: 0,
      failed: 0,
      skipped: 2,
      writtenByThePlatform: { records: 2, given: 2 },
    });
    expect(result.status).toBe('success');
    // What the run's removal takes: the tasks Salesforce holds, none it deleted.
    expect(created['Task'].sort()).toEqual(target.tables['Task'].map((row) => row['Id']).sort());
  });

  it('leaves what someone typed on a task since Salesforce wrote it, and names it', async () => {
    const target = new EmailTarget();
    const query = target.query.bind(target);
    target.query = (soql) => {
      const asked = / FROM Task WHERE \(?Id IN \('(\w+)'/.exec(soql)?.[1];
      // A colleague opens Kim's task as the run is about to give the tasks their fields.
      if (asked && heldNow(target, asked)?.['Description'] !== 'Handled by phone') {
        Object.assign(heldNow(target, asked) ?? {}, {
          Description: 'Handled by phone',
          LastModifiedDate: '2099-01-01T00:00:00.000+0000',
          LastModifiedById: '005TGT000000002AAA',
        });
      }
      return query(soql);
    };

    const result = await orchestrator(target).execute(config());

    expect(result.valuesSetSince).toEqual([
      { objectApiName: 'Task', field: 'Description', count: 1, recordIds: [expect.any(String)] },
    ]);
    const [typedOn] = result.valuesSetSince?.[0].recordIds ?? [];
    expect(heldNow(target, typedOn)).toMatchObject({ Description: 'Handled by phone' });
    expect(result.status).toBe('success');
  });

  it('writes nothing on a second pass, which finds the tasks linked', async () => {
    const target = new EmailTarget();
    const idMap = savedPairs();
    await orchestrator(target, tiedEmail(), { idMap }).execute(config());
    const sent = Object.fromEntries(
      Object.entries(target.sent).map(([name, rows]) => [name, rows.length]),
    );
    const updated = target.updated['Task'].length;

    const second = await orchestrator(target, tiedEmail(), { idMap }).execute(config());

    expect(tasksHeld(target)).toEqual(THEIRS);
    expect(
      Object.fromEntries(Object.entries(target.sent).map(([name, rows]) => [name, rows.length])),
    ).toEqual(sent);
    expect(target.updated['Task']).toHaveLength(updated);
    expect(idMap.of.get(TASK_OF_KIM)).toBeDefined();
    expect(idMap.of.get(TASK_OF_LEE)).toBeDefined();
    expect(second.status).toBe('success');
    expect(second.totalSuccess).toBe(0);
  });

  it('writes a task of the email Salesforce made none for as any other', async () => {
    const target = new EmailTarget();
    const rows = tiedEmail();
    rows['Task'].push({
      Id: '00TSRC000000003AAA',
      TaskSubtype: 'Task',
      WhoId: KIM,
      WhatId: CASE,
      Subject: 'Call her',
      Description: null,
      Status: 'Not Started',
    });

    const result = await orchestrator(target, rows).execute(config());

    expect(target.sent['Task'].map((task) => task['Subject'])).toEqual(['Call her']);
    expect(target.tables['Task']).toHaveLength(3);
    expect(result.objectResults.find((r) => r.objectApiName === 'Task')).toMatchObject({
      success: 1,
      failed: 0,
      skipped: 2,
    });
  });

  it('writes the task of an email on a case tied to nobody before it, which then names it', async () => {
    const target = new EmailTarget();
    const rows = tiedEmail();
    rows['EmailMessageRelation'] = rows['EmailMessageRelation'].map((relation) => ({
      ...relation,
      RelationId: null,
    }));
    const idMap = savedPairs();

    const result = await orchestrator(target, rows, { idMap }).execute(config());

    const email = target.tables['EmailMessage'][0];
    expect(email['ActivityId']).toBe(idMap.of.get(TASK_OF_KIM));
    expect(target.tables['Task'].map((task) => task['Id'])).toContain(email['ActivityId']);
    expect(tasksHeld(target)).toEqual(THEIRS);
    const tasks = result.objectResults.filter(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ processed: 2, success: 2, failed: 0, skipped: 0 });
    expect(result.totalSuccess).toBe(6);
  });

  it('writes the task before an email whose recipients the run leaves out, which then names it', async () => {
    const target = new EmailTarget();
    const objects = config().objects.map((object) =>
      object.objectApiName === 'EmailMessage'
        ? { ...object, excludedFields: ['ToAddress', 'CcAddress'] }
        : object,
    );
    const idMap = savedPairs();

    const result = await orchestrator(target, tiedEmail(), { idMap }).execute(config({ objects }));

    expect(target.tied()).toEqual([]);
    expect(
      result.objectResults.find((o) => o.objectApiName === 'EmailMessageRelation')?.errors,
    ).toContainEqual(expect.stringMatching(/^2 email relations not written: /));
    expect(target.tables['EmailMessage'][0]['ActivityId']).toBe(idMap.of.get(TASK_OF_KIM));
    expect(tasksHeld(target)).toEqual(THEIRS);
    expect(result.status).toBe('success');
  });

  it.each<[string, string[]]>([
    ['holds none of their ids', []],
    ['holds its own under their ids', [KIM, LEE]],
  ])(
    'writes the task of an email before it when its contacts were refused, where the target %s',
    async (_, held) => {
      const target = new EmailTarget();
      target.tables['Contact'].push(...held.map((Id) => ({ Id, LastName: 'Other' })));
      const insert = target.insert.bind(target);
      target.insert = (object, records) =>
        object === 'Contact'
          ? records.map(() => ({ id: '', success: false, errors: ['DUPLICATES_DETECTED: no'] }))
          : insert(object, records);
      const rows = tiedEmail();
      rows['Task'] = [{ ...rows['Task'][0], WhoId: null }];

      await orchestrator(target, rows).execute(config());

      expect(target.order).toEqual(['Case', 'Task', 'EmailMessage']);
      expect(target.tables['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
      expect(target.tied()).toEqual([]);
    },
  );

  /** The run of `tiedEmail` that copies its cases and its emails, not their tasks nor whom they are tied to. */
  const withoutTheTasks = (over: Partial<SyncConfig> = {}): SyncConfig =>
    config({
      objects: ['Case', 'EmailMessage'].map((name, at) => objectConfig(name, at)),
      ...over,
    });

  it('sends the email of a case without the task of the source it names, which the target holds no copy of', async () => {
    const target = new EmailTarget();
    const { created, creations } = recorder();

    const result = await orchestrator(target, tiedEmail(), { creations }).execute(
      withoutTheTasks(),
    );

    expect(target.beyondDelete()).toEqual([]);
    const [email] = target.sent['EmailMessage'];
    expect(email).not.toHaveProperty('ActivityId');
    // Its case stays: the run copied it.
    expect(email['ParentId']).toBe(created['Case'][0]);
    expect(result.objectResults.find((o) => o.objectApiName === 'EmailMessage')).toMatchObject({
      success: 1,
      failed: 0,
      lookupsLeftOut: [{ records: 1, fields: ['ActivityId'], reason: 'notInTarget' }],
    });
  });

  it('sends it without that task where the target would not say whether it holds it, or could not be asked', async () => {
    const refusing = async (soql: string) => {
      if (/ FROM Task /.test(soql)) throw new Error('INVALID_TYPE: Task');
      return [];
    };
    for (const queryTargetRows of [refusing, undefined]) {
      const target = new EmailTarget();

      await orchestrator(target, tiedEmail(), { queryTargetRows }).execute(withoutTheTasks());

      expect(target.sent['EmailMessage']).toHaveLength(1);
      expect(target.beyondDelete()).toEqual([]);
    }
  });

  it('keeps the task the target holds under the id of the source, archived or not', async () => {
    const target = new EmailTarget();
    const [task] = tiedEmail()['Task'];
    const statements: Array<{ soql: string; scanAll?: boolean }> = [];
    const queryTargetRows: SyncOrchestratorDeps['queryTargetRows'] = async (soql, options) => {
      if (!/ FROM Task /.test(soql)) return target.query(soql);
      statements.push({ soql, ...options });
      // Archived: a plain query leaves it out.
      return options?.scanAll ? [{ Id: task['Id'] }] : [];
    };

    await orchestrator(target, tiedEmail(), { queryTargetRows }).execute(withoutTheTasks());

    expect(target.sent['EmailMessage'][0]['ActivityId']).toBe(TASK_OF_KIM);
    expect(statements.some(({ soql }) => soql.includes('IsDeleted = false'))).toBe(true);
  });

  it('sends it without the copy of its task somebody deleted from the target since', async () => {
    const target = new EmailTarget();
    const idMap = savedPairs();
    idMap.of.set(TASK_OF_KIM, '00TTGT0000000GONE'.padEnd(18, 'A'));

    await orchestrator(target, tiedEmail(), { idMap }).execute(withoutTheTasks());

    expect(target.sent['EmailMessage']).toHaveLength(1);
    expect(target.beyondDelete()).toEqual([]);
  });

  it('says in a simulation that the email goes without its task, as the run does', async () => {
    const target = new EmailTarget();

    const result = await orchestrator(target).simulate(withoutTheTasks());

    const emails = result.objects.find((o) => o.objectApiName === 'EmailMessage');
    expect(emails).toMatchObject({ insert: 1, refused: 0 });
    expect(emails?.notes).toContainEqual(
      expect.stringMatching(/^1 record\(s\) would be written without ActivityId: /),
    );
  });

  it('links the task of an email on an account to the one Salesforce writes with it', async () => {
    const target = new EmailTarget();
    const rows = tiedEmail();
    const ACCOUNT = '001SRC000000001AAA';
    rows['Account'] = [{ Id: ACCOUNT, Name: 'Acme' }];
    rows['EmailMessage'] = rows['EmailMessage'].map((email) => ({
      ...email,
      ParentId: null,
      RelatedToId: ACCOUNT,
    }));
    rows['EmailMessageRelation'] = [];
    rows['Task'] = [{ ...rows['Task'][0], WhoId: null, WhatId: ACCOUNT }];

    const result = await orchestrator(target, rows).execute(
      config({
        objects: ['Account', 'EmailMessage', 'Task'].map((name, at) => objectConfig(name, at)),
      }),
    );

    expect(tasksHeld(target)).toEqual([`nobody: ${TYPED.Status}, ${TYPED.Description}`]);
    expect(target.sent['Task'] ?? []).toEqual([]);
    expect(result.status).toBe('success');
  });

  it('says a field Salesforce would not let it give a task, and ends partial', async () => {
    class Refusing extends EmailTarget {
      override update(objectApiName: string, rows: readonly Row[]): Inserted[] {
        return rows.map((row) => {
          if (!('Status' in row)) return super.update(objectApiName, [row])[0];
          const message = 'bad value for restricted picklist field: In Progress';
          return {
            id: String(row['Id']),
            success: false,
            errors: [`INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: ${message}`],
            errorDetails: [
              {
                statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
                message,
                fields: ['Status'],
              },
            ],
          };
        });
      }
    }
    const target = new Refusing();

    const result = await orchestrator(target).execute(config());

    expect(tasksHeld(target)).toContain(`Kim: Completed, ${TYPED.Description}`);
    const tasks = result.objectResults.find(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks?.linkedWithout).toEqual([
      expect.objectContaining({ field: 'Status', records: 1, why: 'refused' }),
    ]);
    expect(result.status).toBe('partial');
  });

  it('says in a simulation what the run then does', async () => {
    const target = new EmailTarget();

    const simulation = await orchestrator(target).simulate(config());

    const tasks = simulation.objects.find(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks).toMatchObject({ insert: 0, refused: 0, writtenByThePlatform: 2 });
    expect(simulation.writeOrder?.objects).toEqual([
      'Case',
      'Contact',
      'EmailMessage',
      'EmailMessageRelation',
      'Task',
    ]);
    expect(target.sent).toEqual({});
    expect(target.updated).toEqual({});
  });

  it('links, on the next pass, the tasks of the emails a pass that ended before them wrote', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-02T08:00:00Z') });
    const target = new EmailTarget();
    const idMap = savedPairs();
    const rows = tiedEmail();
    const cut = orchestrator(target, rows, {
      idMap,
      querySource: async (_org, { objectApiName }) => {
        if (objectApiName === 'Task') throw new Error('INVALID_SESSION_ID: Session expired');
        return (rows[objectApiName] ?? []).map((row): Row => ({ ...row }));
      },
    }).execute(config());
    await expect(cut).rejects.toThrow('Session expired');
    // What a person wrote to the same contacts since, from the copied case.
    const [kim, lee] = target.tables['Contact'].map(({ Id: id }) => id);
    const on = target.tables['Case'][0]['Id'];
    const theirs = emailOfAPerson(target, {
      to: kim,
      cc: lee,
      on,
      at: new Date('2026-03-02T09:00:00Z'),
    });
    vi.setSystemTime(new Date('2026-03-02T12:00:00Z'));

    const { created, creations } = recorder();
    const second = await orchestrator(target, rows, { idMap, creations }).execute(config());

    expect(theirs.map(({ Id: id }) => heldNow(target, id))).toEqual(theirs);
    expect(tasksHeld(target)).toEqual(
      [...THEIRS, `Kim: ${TYPED_HERE}`, `Lee: ${TYPED_HERE}`].sort(),
    );
    for (const { Id: id } of theirs) expect(created['Task']).not.toContain(id);
    expect(target.sent['Task'] ?? []).toEqual([]);
    expect(target.sent['EmailMessage']).toHaveLength(1);
    expect(second.status).toBe('success');
  });

  it('leaves alone those of an email a person sent to the same contacts just before the run', async () => {
    const target = new EmailTarget();
    const rows = tiedEmail();
    // The source's are on no record: nothing but their subject and their date tells them.
    rows['EmailMessage'] = rows['EmailMessage'].map((email) => ({ ...email, ParentId: null }));
    rows['Task'] = rows['Task'].map((task) => ({ ...task, WhatId: null }));
    const idMap = savedPairs();
    for (const contact of rows['Contact']) {
      const id = String(contact['Id']);
      const copy = id.replace('SRC', 'TGT');
      target.tables['Contact'].push({ ...contact, Id: copy });
      idMap.of.set(id, copy);
    }
    const [kim, lee] = target.tables['Contact'].map(({ Id: id }) => id);
    const theirs = emailOfAPerson(target, {
      to: kim,
      cc: lee,
      at: new Date(Date.now() - 5 * 60_000),
    });
    // The source ties the email to Kim alone: Salesforce writes no task for Lee.
    rows['EmailMessageRelation'] = rows['EmailMessageRelation'].map((relation) =>
      relation['RelationId'] === LEE ? { ...relation, RelationId: null } : relation,
    );

    const { created, creations } = recorder();
    await orchestrator(target, rows, { idMap, creations }).execute(config());

    expect(theirs.map(({ Id: id }) => heldNow(target, id))).toEqual(theirs);
    expect(tasksHeld(target)).toEqual(
      [...THEIRS, `Kim: ${TYPED_HERE}`, `Lee: ${TYPED_HERE}`].sort(),
    );
    for (const { Id: id } of theirs) expect(created['Task']).not.toContain(id);
  });

  it('writes the tasks as read, and says so, where the target cannot be read', async () => {
    const target = new EmailTarget();

    const result = await orchestrator(target, tiedEmail(), { queryTargetRows: undefined }).execute(
      config(),
    );

    const tasks = result.objectResults.find(({ objectApiName }) => objectApiName === 'Task');
    expect(tasks).toMatchObject({ success: 2, skipped: 0 });
    expect(tasks?.errors.join(' ')).toContain('an email may have its task twice');
  });

  it('tells what keeps the values it writes over that the tasks are its own, before it updates them', async () => {
    const target = new EmailTarget();
    const told: string[] = [];
    let updatedBefore = -1;

    await orchestrator(target, tiedEmail(), {
      madeForTheRun: (object, ids) => {
        updatedBefore = (target.updated['Task'] ?? []).length;
        told.push(...ids.map((id) => `${object} ${id}`));
      },
    }).execute(config());

    expect(updatedBefore).toBe(0);
    expect(told.sort()).toEqual(target.tables['Task'].map(({ Id: id }) => `Task ${id}`).sort());
  });

  it('gives the task what an upsert on a field of its own finds it by the next time', async () => {
    const target = new EmailTarget();
    const rows = tiedEmail();
    rows['Task'].forEach((task, at) => (task['Key__c'] = `T-${at}`));
    const describe = DESCRIBES['Task'];
    const keyed = targetWriteFieldsOf({
      name: 'Task',
      fields: [
        ...(describe.fields ?? []).map(({ name, type, referenceTo }) =>
          field(name, type, referenceTo ? [...referenceTo] : undefined),
        ),
        { ...field('Key__c'), externalId: true, unique: true },
      ],
    });
    const objects = config().objects.map((object) =>
      object.objectApiName === 'Task'
        ? { ...object, operation: 'upsert' as const, externalIdField: 'Key__c' }
        : object,
    );

    const result = await orchestrator(target, rows, {
      describeTargetFields: async (object) => (object === 'Task' ? keyed : DESCRIBES[object]),
    }).execute(config({ objects }));

    expect(tasksHeld(target)).toEqual(THEIRS);
    expect(target.tables['Task'].map((task) => task['Key__c']).sort()).toEqual(['T-0', 'T-1']);
    expect(result.status).toBe('success');
  });

  it('copies the email changed since the last pass of a delta, and keeps its tasks', async () => {
    const target = new EmailTarget();
    const idMap = savedPairs();
    const rows = tiedEmail();
    const [email] = rows['EmailMessage'].splice(0, 1);
    const relations = rows['EmailMessageRelation'].splice(0);
    const tasks = rows['Task'].splice(0);
    await orchestrator(target, rows, { idMap }).execute(config());

    rows['EmailMessage'].push(email);
    rows['EmailMessageRelation'].push(...relations);
    rows['Task'].push(...tasks);
    await orchestrator(target, rows, { idMap }).execute(config());

    expect(target.tables['EmailMessage']).toHaveLength(1);
    expect(tasksHeld(target)).toEqual(THEIRS);
    expect(target.tied()).toHaveLength(2);
    expect([KIM, LEE, EMAIL].every((id) => idMap.of.has(id))).toBe(true);
  });
});

describe('SyncOrchestrator — the tasks of an email an earlier pass copied, tied by a later one', () => {
  /** The target of a pass whose relations were refused: each contact has its task, the email is tied to nobody. */
  async function relationsRefused() {
    const target = new EmailTarget();
    const idMap = savedPairs();
    const insert = target.insert.bind(target);
    target.insert = (object, rows) =>
      object === 'EmailMessageRelation'
        ? rows.map(() => ({ id: '', success: false, errors: ['UNKNOWN_EXCEPTION: Try again'] }))
        : insert(object, rows);
    await orchestrator(target, tiedEmail(), { idMap }).execute(config());
    target.insert = insert;
    return { target, idMap };
  }

  /**
   * The target of a pass that left every relation to the platform, as those of
   * 1.95 did: none is among the configuration's pairs, and the email names
   * the task the pass wrote, typed on since.
   */
  async function relationsLeft() {
    const target = new EmailTarget();
    const idMap = savedPairs();
    const objects = config().objects.filter((o) => o.objectApiName !== 'EmailMessageRelation');
    await orchestrator(target, tiedEmail(), { idMap }).execute(config({ objects }));
    const named = String(target.tables['EmailMessage'][0]['ActivityId']);
    expect(named).toBe(idMap.of.get(TASK_OF_KIM));
    target.update('Task', [{ Id: named, Description: 'Typed in the target', Status: 'Deferred' }]);
    return { target, idMap, named };
  }

  const TYPED_IN_THE_TARGET = ['Kim: Deferred, Typed in the target', THEIRS[1]];

  it('are two still once the target takes the relations it refused, and the pass after', async () => {
    const { target, idMap } = await relationsRefused();
    expect([target.tied(), tasksHeld(target)]).toEqual([[], THEIRS]);
    const wrote = target.tables['Task'].map(({ Id: id }) => id);
    const { created, creations } = recorder();

    const second = await orchestrator(target, tiedEmail(), { idMap, creations }).execute(config());

    expect(target.tied()).toHaveLength(2);
    expect(target.tables['Task'].map(({ Id: id }) => id)).toEqual(wrote);
    const relations = second.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    expect(relations?.errors.join(' ')).toContain(
      '2 task(s) the platform wrote as it tied emails an earlier run copied were deleted',
    );
    expect(created['Task'] ?? []).toEqual([]);
    expect(second.status).toBe('success');

    const third = await orchestrator(target, tiedEmail(), { idMap }).execute(config());

    expect(tasksHeld(target)).toEqual(THEIRS);
    expect([third.status, third.totalSuccess]).toEqual(['success', 0]);
  });

  it('keep what was typed in the target where Salesforce deletes the one the email names', async () => {
    const { target, idMap, named } = await relationsLeft();
    const { created, deleted, creations } = recorder();

    const result = await orchestrator(target, tiedEmail(), { idMap, creations }).execute(config());

    expect(target.deleted.map(({ Id: id }) => id)).toEqual([named]);
    expect(tasksHeld(target)).toEqual(TYPED_IN_THE_TARGET);
    expect(result.status).toBe('success');
    // Its copy from now on; a removal of this pass deletes it, and brings the other back.
    const now = idMap.of.get(TASK_OF_KIM);
    expect(heldNow(target, now)).toMatchObject({ Description: 'Typed in the target' });
    expect(created['Task']).toEqual([now]);
    expect(deleted['Task']).toEqual([named]);
    expect(idMap.replaced.mock.calls.map(([, , object, pairs]) => [object, pairs])).toEqual([
      ['Task', [[expect.stringContaining(TASK_OF_KIM.slice(0, 15)), named, now]]],
    ]);

    await orchestrator(target, tiedEmail(), { idMap }).execute(config());

    expect(tasksHeld(target)).toEqual(TYPED_IN_THE_TARGET);
  });

  it('are put right in a configuration that copies no tasks', async () => {
    const { target, idMap } = await relationsLeft();
    const objects = config().objects.filter(({ objectApiName }) => objectApiName !== 'Task');

    await orchestrator(target, tiedEmail(), { idMap }).execute(config({ objects }));

    expect(target.tied()).toHaveLength(2);
    expect(tasksHeld(target)).toEqual(TYPED_IN_THE_TARGET);
  });

  it('are named, and the run partial, where the target will not delete those Salesforce wrote', async () => {
    const { target, idMap } = await relationsRefused();
    const before = new Set(target.tables['Task'].map(({ Id: id }) => id));
    target.remove = (ids) =>
      ids.map((id) => ({
        id,
        success: false,
        errors: ['INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id'],
      }));

    const result = await orchestrator(target, tiedEmail(), { idMap }).execute(config());

    const twice = target.tables['Task'].flatMap(({ Id: id }) => (before.has(id) ? [] : [id]));
    expect(twice).toHaveLength(2);
    const relations = result.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    expect(relations?.emailTasksLeft).toBe(2);
    const said = relations?.errors.join(' ') ?? '';
    for (const id of twice) expect(said).toContain(id);
    expect(said).toContain('insufficient access rights');
    expect(result.status).toBe('partial');
  });

  it('are written again from the source where what the target deleted could not be read', async () => {
    const { target, idMap, named } = await relationsLeft();
    const query = async (soql: string): Promise<FakeRow[]> => {
      if (soql.includes('Description') && soql.includes(named)) throw new Error('QUERY_TIMEOUT');
      return target.query(soql);
    };

    const result = await orchestrator(target, tiedEmail(), {
      idMap,
      queryTargetRows: query,
    }).execute(config());

    expect(tasksHeld(target)).toEqual(THEIRS);
    const relations = result.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    expect(relations?.errors.join(' ')).toContain(named);
    expect(result.status).toBe('partial');
  });

  it('are said, the ones deleted for a removal to bring back, where the run stops as the relations go', async () => {
    const { target, idMap, named } = await relationsLeft();
    const { deleted, creations } = recorder();
    const stop = new AbortController();
    const insert = target.insert.bind(target);
    target.insert = (object, rows) => {
      const answers = insert(object, rows);
      if (object === 'EmailMessageRelation') stop.abort();
      return answers;
    };
    // The writer sends nothing more once the run is stopped.
    const stopped = (): never => {
      throw new WriteCancelledError('Task', []);
    };
    target.update = stopped;
    target.remove = stopped;

    const result = await orchestrator(target, tiedEmail(), {
      idMap,
      creations,
      signal: stop.signal,
    }).execute(config());

    expect(result.cancelled).toBe(true);
    expect(deleted['Task']).toEqual([named]);
    const relations = result.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    expect(relations?.linkedWithout?.map(({ field }) => field)).toContain('Description');
    expect(relations?.emailTasksLeft).toBe(1);
  });

  it('are left alone where the target refuses the relations again', async () => {
    const { target, idMap } = await relationsRefused();
    const held = target.tables['Task'].map((task) => ({ ...task }));
    const insert = target.insert.bind(target);
    target.insert = (object, rows) =>
      object === 'EmailMessageRelation'
        ? rows.map(() => ({ id: '', success: false, errors: ['UNKNOWN_EXCEPTION: Try again'] }))
        : insert(object, rows);

    const result = await orchestrator(target, tiedEmail(), { idMap }).execute(config());

    expect(target.tables['Task']).toEqual(held);
    const relations = result.objectResults.find((r) => r.objectApiName === 'EmailMessageRelation');
    expect(relations?.errors.join(' ')).not.toContain('earlier run copied');
  });

  it('are said in a simulation, and at the gate, which counts at least what the run asks', async () => {
    const { target, idMap } = await relationsLeft();
    let asked = 0;
    const queryTargetRows = async (soql: string): Promise<FakeRow[]> => {
      if (soql.includes('FROM Task') || soql.includes('ActivityId')) asked++;
      return target.query(soql);
    };

    const simulation = await orchestrator(target, tiedEmail(), {
      idMap,
      countSource: async (_org, { objectApiName }) => tiedEmail()[objectApiName]?.length ?? 0,
    }).simulate(config());

    const relations = simulation.objects.find((o) => o.objectApiName === 'EmailMessageRelation');
    expect(relations?.emailsTiedLate).toBe(1);
    expect(relations?.notes.join(' ')).toContain(
      '1 email(s) an earlier run copied would be tied to their contacts',
    );
    expect(target.tied()).toEqual([]);

    const held: SyncCountedWrite[] = [];
    await orchestrator(target, tiedEmail(), {
      idMap,
      queryTargetRows,
      countSource: async (_org, { objectApiName }) => tiedEmail()[objectApiName]?.length ?? 0,
      writeGate: {
        hold: async (counted: SyncCountedWrite) => {
          held.push(counted);
          asked = 0;
          return { answer: { go: true } };
        },
      } as unknown as SyncWriteGate,
    }).execute(config());

    expect(held[0].emailsTiedLate).toBe(1);
    expect(asked).toBeLessThanOrEqual(lateTieRequests(1, 3));
  });
});

describe('SyncOrchestrator — the tasks of emails tied to nobody, of which the target refuses one', () => {
  let org: Served | undefined;
  afterEach(() => org?.close());

  it('stay those the sync wrote, each named by its email', async () => {
    const target = new EmailTarget();
    target.rule = REFUSES_THE_FIRST;
    org = await served(target);
    const { created, creations } = recorder();

    const result = await orchestrator(target, emailsOfTheirTasks(6), { creations }, org).execute(
      config(),
    );

    expect(tasksNamed(target)).toEqual(theirTasks(6));
    expect(target.deleted).toEqual([]);
    expect(created['Task'].sort()).toEqual(target.tables['Task'].map((row) => row['Id']).sort());
    expect(
      result.objectResults.find(({ objectApiName }) => objectApiName === 'EmailMessage'),
    ).toMatchObject({ success: 5, failed: 1, errors: [expect.stringContaining('No copy here')] });
  });
});
