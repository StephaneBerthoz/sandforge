/**
 * A sync of an email tied to its contacts: Salesforce deletes the task the
 * email names as its relations tie it, and writes one a contact. Seen between
 * two real orgs, each email had its tasks twice, the second pass wrote again
 * those Salesforce had deleted, and taking the first pass back ended partial.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync } from './DataSync.js';
import { ConflictResolver } from './ConflictResolver.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import type { SyncIdMapStore } from './SyncIdMap.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { EmailTarget, type Inserted } from '../../test/emailTarget.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import {
  CASE,
  EMAIL,
  KIM,
  LEE,
  TASK_OF_KIM,
  TASK_OF_LEE,
  TYPED,
  TYPED_HERE,
  emailOfAPerson,
  tasksHeld,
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

/** The pairs a saved configuration keeps from one pass to the next. */
function savedPairs(): SyncIdMapStore & { of: Map<string, string> } {
  const of = new Map<string, string>();
  return {
    of,
    load: async () => new Map([...of].map(([source, target]) => [source.slice(0, 15), target])),
    record: async (_config, _orgs, _object, pairs) => {
      for (const [source, target] of pairs) of.set(source, target);
    },
  };
}

function recorder() {
  const created: Record<string, string[]> = {};
  const creations: NonNullable<SyncOrchestratorDeps['creations']> = {
    runId: 'run-1',
    note: (object, ids) => (created[object] ??= []).push(...ids),
    flush: async () => undefined,
  };
  return { created, creations };
}

function orchestrator(
  target: EmailTarget,
  rows: Record<string, FakeRow[]> = tiedEmail(),
  extra: Partial<SyncOrchestratorDeps> = {},
): SyncOrchestrator {
  const unused = async (): Promise<Inserted[]> => [];
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: async (object, records) => target.insert(object, records),
      update: async (object, records) => target.update(object, records),
      upsert: unused,
      delete: unused,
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
