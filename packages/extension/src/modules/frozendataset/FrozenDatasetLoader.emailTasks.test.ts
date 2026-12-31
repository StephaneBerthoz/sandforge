/**
 * The tasks of an email a load ties to its contacts, against a target that
 * writes them itself as a real org does: tying the email deletes the task it
 * names and makes one a contact.
 */

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { EmailTarget } from '../../test/emailTarget.js';
import { served } from '../../test/emailTargetServed.js';
import type { FakeRow } from '../../test/fakeSoql.js';
import {
  CASE,
  EMAIL,
  REFUSES_THE_FIRST,
  TASK_OF_KIM,
  TASK_OF_LEE,
  TYPED,
  emailsOfTheirTasks,
  tasksHeld,
  tasksNamed,
  theirTasks,
  tiedEmail,
  withoutItsRecipients,
} from '../../test/tiedEmail.js';
import {
  FrozenDatasetLoader,
  type FrozenDatasetLoaderDeps,
  type FrozenLoadOptions,
} from './FrozenDatasetLoader.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { loadRecordsInfo, loadRecordsLeft } from './loadRecords.js';
import type { FrozenLoadProgressEvent } from './loadTypes.js';
import type { FrozenDataset } from './types.js';

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** The reference a dataset gives a row of the source, by the object it is of. */
const refsOf = (source: Record<string, FakeRow[]>): Map<string, string> =>
  new Map(
    Object.entries(source).flatMap(([objectApiName, rows]) =>
      rows.map((row, at): [string, string] => [
        String(row.Id),
        `${objectApiName}-${String(at + 1).padStart(6, '0')}`,
      ]),
    ),
  );

/** The rows of a source, less those of some objects. */
const without = (
  source: Record<string, FakeRow[]>,
  ...objects: string[]
): Record<string, FakeRow[]> =>
  Object.fromEntries(Object.entries(source).filter(([name]) => !objects.includes(name)));

/** The rows of a source as a dataset carries them: its lookups by reference, no empty value. */
function datasetOf(source: Record<string, FakeRow[]>): FrozenDataset {
  const refs = refsOf(source);
  return {
    datasetVersion: '1.0.0',
    objects: Object.entries(source).map(([objectApiName, rows]) => ({
      objectApiName,
      records: rows.map(({ Id, ...fields }) => ({
        referenceId: refs.get(String(Id)) as string,
        fields: Object.fromEntries(
          Object.entries(fields)
            .filter(([, value]) => value !== null)
            .map(([field, value]) => [field, refs.get(String(value)) ?? value]),
        ),
      })),
    })),
    recordTypes: {},
    personContactSidecar: [],
  };
}

function setup(
  data: FrozenDataset,
  target: EmailTarget,
  config?: FrozenDatasetLoaderDeps['config'],
) {
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-email-tasks-test-'));
  tmpDirs.push(sasDir);
  const guard = new ProductionGuard();
  const mappingStore = new SasReferenceIdMappingStore(sasDir, {
    guard: new SasPathGuard(repoRoot),
  });
  const deps: FrozenDatasetLoaderDeps = {
    orgAccess: {
      query: vi.fn(async (_org: string, soql: string) => target.query(soql)),
      describe: vi.fn(async (_org: string, objectApiName: string) => ({
        name: objectApiName,
        fields: [
          ...new Set(
            (data.objects.find((o) => o.objectApiName === objectApiName)?.records ?? []).flatMap(
              (r) => Object.keys(r.fields),
            ),
          ),
        ].map((name) => ({
          name,
          type: 'string',
          createable: true,
          updateable: !['TaskSubtype', 'ActivityId'].includes(name),
          nillable: true,
          defaultedOnCreate: false,
        })),
      })),
      picklistValues: vi.fn(async () => []),
    },
    writer: {
      insert: vi.fn(async (_org, objectApiName, records) => target.insert(objectApiName, records)),
      update: vi.fn(async (_org, objectApiName, records) => target.update(objectApiName, records)),
      delete: vi.fn(async (_org, _objectApiName, ids: string[]) =>
        ids.map((id) => ({ id, success: true, errors: [] })),
      ),
    },
    guard,
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => null) },
    mappingStore,
    sasGuard: new SasPathGuard(repoRoot),
    ...(config ? { config } : {}),
  };
  const progress: FrozenLoadProgressEvent[] = [];
  const options = (over: Partial<FrozenLoadOptions> = {}): FrozenLoadOptions => ({
    orgId: '00D-target',
    orgTier: 'development',
    dataset: data,
    sasDir,
    onProgress: (event) => progress.push(event),
    ...over,
  });
  return { loader: new FrozenDatasetLoader(deps), options, progress, deps, mappingStore };
}

const ofObject = <T extends { objectApiName: string }>(
  perObject: readonly T[],
  objectApiName: string,
): T | undefined => perObject.find((o) => o.objectApiName === objectApiName);

const HELD_AS_IN_THE_SOURCE = [
  `Kim: ${TYPED.Status}, ${TYPED.Description}`,
  'Lee: Completed, To: kim@example.com\nCC: lee@example.com',
];

describe('FrozenDatasetLoader — the tasks of an email tied to its contacts', () => {
  it('keeps one task a contact, with what was typed on it', async () => {
    const source = tiedEmail();
    const target = new EmailTarget();
    const { loader, options, progress, mappingStore } = setup(datasetOf(source), target);

    const report = await loader.load(options());

    expect(tasksHeld(target)).toEqual(HELD_AS_IN_THE_SOURCE);
    expect(target.deleted).toEqual([]);
    expect(target.tied()).toHaveLength(2);
    expect(target.order.indexOf('EmailMessageRelation')).toBeGreaterThan(
      target.order.indexOf('EmailMessage'),
    );
    expect(ofObject(report.perObject, 'Task')).toMatchObject({
      fromFiles: 2,
      inserted: 0,
      reused: 2,
      writtenByThePlatform: 2,
      failed: [],
    });
    expect(ofObject(report.perObject, 'EmailMessage')).toMatchObject({ inserted: 1, failed: [] });
    expect(report.pass2).toMatchObject({ unresolved: [] });
    expect(report.status).toBe('completed');
    expect(progress.filter((e) => e.objectName === 'Task').at(-1)?.message).toBe(
      'Task: 0 inserted, 2 reused, 0 duplicates skipped, 0 failed',
    );

    // Salesforce says it deletes the one the email names with it, and nothing
    // of the other: the load's removal deletes each, and says none stays.
    const refs = refsOf(source);
    const [kept] = await mappingStore.recordedLoads();
    expect(kept.withTheirRecord).toEqual(
      Object.fromEntries([TASK_OF_KIM, TASK_OF_LEE].map((id) => [refs.get(id), refs.get(EMAIL)])),
    );
    const [first] = loadRecordsLeft(kept);
    expect(first.objectApiName).toBe('Task');
    expect(first.ids.sort()).toEqual(target.tables['Task'].map(({ Id }) => Id).sort());
    expect(loadRecordsInfo(kept).linked).toBe(0);
  });

  it('ties them by the address of each when a rule empties that of the relations', async () => {
    const source = tiedEmail();
    for (const relation of source.EmailMessageRelation) relation['RelationAddress'] = null;
    const target = new EmailTarget();
    const { loader, options } = setup(datasetOf(source), target);

    const report = await loader.load(options());

    expect(target.tied()).toHaveLength(2);
    expect(tasksHeld(target)).toEqual(HELD_AS_IN_THE_SOURCE);
    expect(target.sent['EmailMessageRelation'].map((row) => row['RelationAddress'])).toEqual([
      'kim@example.com',
      'lee@example.com',
    ]);
    expect(report.status).toBe('completed');
  });

  it('are named by the journal of a load, for a removal of one killed part way to delete them', async () => {
    const target = new EmailTarget();
    const { loader, options, mappingStore } = setup(datasetOf(tiedEmail()), target);
    const journaled: unknown[] = [];
    const journal = mappingStore.journal.bind(mappingStore);
    mappingStore.journal = (startedAt) => {
      const kept = journal(startedAt);
      const created = kept.created.bind(kept);
      kept.created = (object, records) => {
        if (object === 'Task') journaled.push(...records.map(([, id]) => id));
        created(object, records);
      };
      return kept;
    };

    await loader.load(options());

    expect(journaled.sort()).toEqual(target.tables['Task'].map(({ Id }) => Id).sort());
  });

  it('holds back an email whose task the target refused, never sent with a task that is not there', async () => {
    const source = without(tiedEmail(), 'EmailMessageRelation');
    const target = new EmailTarget();
    const { loader, options, deps } = setup(datasetOf(source), target);
    const insert = deps.writer.insert;
    deps.writer.insert = vi.fn(async (org: string, objectApiName: string, records: FakeRow[]) =>
      objectApiName === 'Task'
        ? records.map(() => ({ id: '', success: false, errors: ['INVALID_OPERATION: no'] }))
        : insert(org, objectApiName, records),
    );

    const report = await loader.load(options());

    expect(target.tables['EmailMessage']).toEqual([]);
    expect(ofObject(report.perObject, 'EmailMessage')?.failed[0].errors).toEqual([
      expect.stringMatching(/^PARENT_REFUSED: the Task record its ActivityId names was refused/),
    ]);
    expect(report.status).toBe('completed-with-errors');
  });

  it('writes without a task an email of a dataset that holds none', async () => {
    const source = without(tiedEmail(), 'EmailMessageRelation', 'Task');
    const target = new EmailTarget();
    const data = datasetOf(source);
    // As the anonymization leaves a lookup at a record out of the dataset.
    for (const { objectApiName, records } of data.objects) {
      if (objectApiName === 'EmailMessage') records[0].fields['ActivityId'] = '';
    }
    const { loader, options } = setup(data, target);

    const report = await loader.load(options());

    expect(target.tables['EmailMessage']).toHaveLength(1);
    expect(target.beyondDelete()).toEqual([]);
    expect(report.status).toBe('completed');
  });

  it('plans them as written by the platform, and inserts none', async () => {
    const { loader, options } = setup(datasetOf(tiedEmail()), new EmailTarget());

    const plan = await loader.planLoad(options());

    expect(ofObject(plan.perObject, 'Task')).toMatchObject({
      toInsert: 0,
      writtenByThePlatform: 2,
    });
  });

  it('inserts a task the platform made none for, and leaves the others linked', async () => {
    const source = tiedEmail();
    source.Task.push({
      Id: '00TSRC000000009AAA',
      WhatId: CASE,
      Subject: 'Call her',
      Status: 'Not Started',
    });
    const target = new EmailTarget();
    const { loader, options } = setup(datasetOf(source), target);

    const report = await loader.load(options());

    expect(tasksHeld(target)).toEqual([...HELD_AS_IN_THE_SOURCE, 'nobody: Not Started, undefined']);
    expect(ofObject(report.perObject, 'Task')).toMatchObject({ inserted: 1, reused: 2 });
  });

  it('names a field the target keeps out of a linked task, and ends with errors', async () => {
    const target = new EmailTarget();
    const { loader, options, progress, deps } = setup(datasetOf(tiedEmail()), target);
    const update = deps.writer.update;
    deps.writer.update = vi.fn(async (org: string, objectApiName: string, records: FakeRow[]) => {
      if (objectApiName !== 'Task' || !records.some((r) => 'Status' in r)) {
        return update(org, objectApiName, records);
      }
      return records.map((record) => ({
        id: String(record.Id),
        success: false,
        errors: ['INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value: In Progress'],
        errorDetails: [
          {
            statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
            message: 'bad value: In Progress',
            fields: ['Status'],
          },
        ],
      }));
    });

    const report = await loader.load(options());

    expect(tasksHeld(target)[0]).toBe(`Kim: Completed, ${TYPED.Description}`);
    expect(ofObject(report.perObject, 'Task')?.linkedWithout).toEqual([
      expect.objectContaining({ field: 'Status', records: 1, why: 'refused' }),
    ]);
    expect(report.status).toBe('completed-with-errors');
    const line = progress.filter((e) => e.objectName === 'Task').at(-1);
    expect(line?.status).toBe('error');
    expect(line?.message).toContain('1 linked without Status');
  });

  describe('of an email a reload finds in the target, tied to nobody there', () => {
    /** Its case, its contacts and the email itself found by their keys, its tasks deleted by the purge. */
    const KEYS = { Case: ['Subject'], Contact: ['LastName'], EmailMessage: ['Subject'] };

    /** The target as a load of 1.95 left it, less the tasks. */
    function heldUntied(): EmailTarget {
      const target = new EmailTarget();
      const { Case, Contact, EmailMessage } = tiedEmail();
      const [broken] = target.insert(
        'Case',
        Case.map(({ Id: _, ...fields }) => fields),
      );
      target.insert(
        'Contact',
        Contact.map(({ Id: _, ...fields }) => fields),
      );
      target.insert(
        'EmailMessage',
        EmailMessage.map(({ Id: _, ActivityId: __, ...fields }) => ({
          ...fields,
          ParentId: broken.id,
        })),
      );
      return target;
    }

    it('are linked to those the platform writes as the load ties it, one a contact', async () => {
      const target = heldUntied();
      const { loader, options } = setup(datasetOf(tiedEmail()), target, { identityKeys: KEYS });

      const report = await loader.load(options({ reload: true }));

      expect(tasksHeld(target)).toEqual(HELD_AS_IN_THE_SOURCE);
      expect(ofObject(report.perObject, 'EmailMessage')).toMatchObject({ inserted: 0, reused: 1 });
      expect(ofObject(report.perObject, 'Task')).toMatchObject({ inserted: 0, reused: 2 });
      expect(report.status).toBe('completed');
    });

    it('stay as someone typed them, given to the ones the platform writes in their place', async () => {
      const target = heldUntied();
      const [email] = target.tables['EmailMessage'];
      const [typed] = target.insert('Task', [
        {
          TaskSubtype: 'Email',
          WhoId: String(target.tables['Contact'][0]['Id']),
          WhatId: String(email['ParentId']),
          Subject: 'Email: Re: broken',
          Status: 'Waiting on someone else',
          Description: 'Typed here',
        },
      ]);
      email['ActivityId'] = typed.id;
      const { loader, options } = setup(datasetOf(tiedEmail()), target, { identityKeys: KEYS });

      const report = await loader.load(options({ reload: true }));

      // Tasks have no key here: the dataset's go in beside, as any reload writes them.
      expect(tasksHeld(target)).toEqual([
        HELD_AS_IN_THE_SOURCE[0],
        'Kim: Waiting on someone else, Typed here',
        HELD_AS_IN_THE_SOURCE[1],
      ]);
      expect(report.status).toBe('completed');
    });
  });

  it('gives an email whose contact the target refused the task it names, as one tied to nobody', async () => {
    const target = new EmailTarget();
    const source = tiedEmail();
    source.EmailMessageRelation = source.EmailMessageRelation.map((row) => ({
      ...row,
      RelationId: null,
    }));
    const { loader, options } = setup(datasetOf(source), target);

    const report = await loader.load(options());

    expect(target.sent.EmailMessage).toEqual([
      expect.objectContaining({ ActivityId: target.tables.Task[0].Id }),
    ]);
    expect(ofObject(report.perObject, 'Task')).toMatchObject({ inserted: 2, reused: 0 });
    expect(target.tasks()).toHaveLength(2);
  });

  it('gives an email whose dataset leaves out the addresses it went to the task it names, as it plans', async () => {
    const target = new EmailTarget();
    const { loader, options } = setup(datasetOf(withoutItsRecipients()), target);

    const plan = await loader.planLoad(options());
    const report = await loader.load(options());

    expect(ofObject(plan.perObject, 'Task')).toMatchObject({ toInsert: 2 });
    // None of its relations is sent, and the plan says so beside the one tied to nobody.
    expect(ofObject(plan.perObject, 'EmailMessageRelation')).toMatchObject({
      fromFiles: 3,
      toInsert: 0,
      notSent: 3,
      emailRelationsWithoutAddress: 2,
    });
    expect(target.tied()).toEqual([]);
    expect(ofObject(report.perObject, 'EmailMessageRelation')).toMatchObject({ failed: [] });
    expect(report.leftToThePlatform).toContainEqual(
      expect.objectContaining({ untied: 'address', count: 2 }),
    );
    expect(report.status).toBe('completed');
    expect(target.tables.EmailMessage[0].ActivityId).toBe(target.tables.Task[0].Id);
    expect(ofObject(report.perObject, 'Task')).toMatchObject({ inserted: 2, reused: 0 });
    expect(tasksHeld(target)).toEqual(HELD_AS_IN_THE_SOURCE);
  });

  it('plans to insert the relations of an email that goes in with the address of each', async () => {
    const target = new EmailTarget();
    const { loader, options } = setup(datasetOf(tiedEmail()), target);

    const relations = ofObject(
      (await loader.planLoad(options())).perObject,
      'EmailMessageRelation',
    );

    expect(relations).toMatchObject({ toInsert: 2, notSent: 1 });
    expect(relations).not.toHaveProperty('emailRelationsWithoutAddress');
  });

  it('plans none of the relations of the contacts the target lets the load create none of, which it leaves out', async () => {
    const target = new EmailTarget();
    const { loader, options, deps } = setup(datasetOf(tiedEmail()), target);
    const describe = deps.orgAccess.describe;
    deps.orgAccess.describe = async (org, objectApiName) => ({
      ...(await describe(org, objectApiName)),
      ...(objectApiName === 'Contact' ? { createable: false } : {}),
    });

    const plan = await loader.planLoad(options());
    const report = await loader.load(options());

    expect(ofObject(report.perObject, 'EmailMessageRelation')).toMatchObject({ inserted: 0 });
    expect(report.leftToThePlatform).toContainEqual(
      expect.objectContaining({ untied: 'target', count: 2 }),
    );
    // Planned to insert, they were in the count of a load that sent none of them.
    expect(ofObject(plan.perObject, 'EmailMessageRelation')).toMatchObject({
      fromFiles: 3,
      toInsert: 0,
      notSent: 3,
      emailRelationsTiedToNobody: 2,
    });
  });

  it('stops on a refusal of the guard, as before any other write', async () => {
    const target = new EmailTarget();
    const { loader, options, deps } = setup(datasetOf(tiedEmail()), target);
    const check = deps.guard.check.bind(deps.guard);
    deps.guard.check = vi.fn((request) =>
      request.objectName === 'Task' && request.operation === 'update'
        ? { ...check(request), allowed: false, blockedReason: 'no update of tasks' }
        : check(request),
    ) as typeof deps.guard.check;

    await expect(loader.load(options())).rejects.toThrow(
      'Production guard refused update on Task: no update of tasks',
    );
  });
});

describe('FrozenDatasetLoader — the tasks of emails tied to nobody, of which the target refuses one', () => {
  it('stay those the load wrote, each named by its email, for its removal to delete', async () => {
    const target = new EmailTarget();
    target.rule = REFUSES_THE_FIRST;
    const org = await served(target);
    onTestFinished(() => org.close());
    const { loader, options, deps, mappingStore } = setup(datasetOf(emailsOfTheirTasks(6)), target);
    deps.writer.insert = (_org, objectApiName, records) => org.insert(objectApiName, records);

    const report = await loader.load(options());

    expect(tasksNamed(target)).toEqual(theirTasks(6));
    expect(target.deleted).toEqual([]);
    expect(ofObject(report.perObject, 'EmailMessage')).toMatchObject({
      inserted: 5,
      failed: [expect.objectContaining({ errors: [expect.stringContaining('No copy here')] })],
    });
    const [kept] = await mappingStore.recordedLoads();
    const left = loadRecordsLeft(kept).find(({ objectApiName }) => objectApiName === 'Task');
    expect([...(left?.ids ?? [])].sort()).toEqual(target.tables['Task'].map(({ Id }) => Id).sort());
  });
});
