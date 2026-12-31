import { describe, it, expect, onTestFinished, vi } from 'vitest';
import type { ApiName, AutopilotEdge, ExecutionPlan } from '@sandforge/shared';
import {
  AutopilotExecutor,
  type AutopilotExecutorDeps,
  type InsertFn,
  type QueryFn,
} from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import type { SmartAnonymizer } from './SmartAnonymizer.js';
import { autopilotRunStatus, recordsOfRun } from './autopilotRunStatus.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { EmailTarget } from '../../test/emailTarget.js';
import { served, type Served } from '../../test/emailTargetServed.js';
import {
  REFUSES_THE_FIRST,
  TASK_OF_KIM,
  emailsOfTheirTasks,
  tasksHeld,
  tasksNamed,
  theirTasks,
  tiedEmail,
  withoutItsRecipients,
  KIM,
  LEE,
} from '../../test/tiedEmail.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An email on a case tied to its contacts: Salesforce deletes the task the
 * email names as it ties it, and writes one a contact.
 */

const WAVES = ['Case', 'Contact', 'EmailMessage', 'EmailMessageRelation', 'Task'];

const edge = (from: string, to: string, field: string, required = false): AutopilotEdge => ({
  from: from as ApiName,
  to: to as ApiName,
  fieldApiName: field,
  relationshipType: 'lookup',
  required,
});

const EDGES = [
  edge('Case', 'EmailMessage', 'ParentId'),
  edge('Task', 'EmailMessage', 'ActivityId'),
  edge('EmailMessage', 'EmailMessageRelation', 'EmailMessageId', true),
  edge('Contact', 'EmailMessageRelation', 'RelationId'),
  edge('Contact', 'Task', 'WhoId'),
  edge('Case', 'Task', 'WhatId'),
];

function planOf(objects: string[]): ExecutionPlan {
  return {
    waves: objects.map((name, order) => ({ order, objects: [name as ApiName], dependsOn: [] })),
    totalRecords: 5,
    estimatedDurationSec: 1,
    estimatedApiCalls: 2,
    complianceFramework: 'none',
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {
        fake: 0,
        mask: 0,
        hash: 0,
        nullify: 0,
        redact: 0,
        shuffle: 0,
        truncate: 0,
        preserve_format: 0,
        age_band: 0,
        generalize: 0,
        constant: 0,
      },
      objectsWithPii: [],
    },
    cycleResolutions: [],
  };
}

/** The copy of an email tied to two contacts, with the changes `with` makes to it. */
async function copy(
  given: {
    rows?: Record<string, FakeRow[]>;
    objects?: string[];
    target?: EmailTarget;
    /** The target reached through a connection of the product. */
    org?: Served;
    deps?: Partial<AutopilotExecutorDeps>;
  } = {},
) {
  const { rows = tiedEmail(), objects = WAVES, target = new EmailTarget() } = given;
  const query: QueryFn = async (objectApiName, afterId, limit) => {
    const list = rows[objectApiName] ?? [];
    const start = afterId === undefined ? 0 : list.findIndex((row) => row['Id'] === afterId) + 1;
    return list.slice(start, start + limit).map((row) => ({ ...row }));
  };
  const insert: InsertFn = async (objectApiName, records) =>
    (given.org ?? target).insert(
      objectApiName,
      records.map((record) =>
        Object.fromEntries(
          Object.entries(record).filter(([field, value]) => field !== 'Id' && value !== null),
        ),
      ),
    );
  const remapper = new RecordIdRemapper();
  const deps: AutopilotExecutorDeps = {
    query,
    insert,
    update: async (objectApiName, records) => target.update(objectApiName, records),
    querySource: async (soql) => selectRows(rows, soql),
    queryTarget: async (soql) => target.query(soql),
    describeFieldsFixedAtInsert: async () => new Set(['TaskSubtype']),
    anonymizer: { anonymize: (records: unknown[]) => records } as unknown as SmartAnonymizer,
    remapper,
    batchSize: 200,
    ...given.deps,
  };
  const result = await new AutopilotExecutor(deps).execute(
    planOf(objects),
    EDGES.filter(({ from, to }) => objects.includes(from) && objects.includes(to)),
    [],
    new Map(objects.map((name) => [name, rows[name].length])),
  );
  return { target, result, remapper };
}

const KIMS_OWN = 'Kim: In Progress, Called her back on Monday';
const LEES_OWN = 'Lee: Completed, To: kim@example.com\nCC: lee@example.com';

describe('AutopilotExecutor — the tasks of an email tied to its contacts', () => {
  it('leaves each contact one task of the email, holding what the source’s holds', async () => {
    // The first contact's was deleted with what a person had typed on it, and
    // the second contact had the email twice.
    const { target, result, remapper } = await copy();

    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(target.sent['Task']).toBeUndefined();
    expect(target.deleted).toEqual([]);
    const theirs = remapper.getTargetId('Task' as ApiName, TASK_OF_KIM);
    expect(target.tables['Task'].map((task) => task['Id'])).toContain(theirs);
    expect(result.objectOutcomes?.['Task']).toMatchObject({
      written: 0,
      linked: 2,
      failed: 0,
      withTheirEmail: 2,
    });
    expect(result.lookups?.['EmailMessage']).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('leaves what someone typed on a task since the target wrote it, and names it', async () => {
    const target = new EmailTarget();
    const query = target.query.bind(target);
    const held = (id: string) => target.tables['Task'].find((task) => task['Id'] === id);
    target.query = (soql) => {
      const asked = / FROM Task WHERE \(?Id IN \('(\w+)'/.exec(soql)?.[1];
      // A colleague opens a contact's task as the run is about to give the tasks their fields.
      if (asked && held(asked)?.['Description'] !== 'Handled by phone') {
        Object.assign(held(asked) ?? {}, {
          Description: 'Handled by phone',
          LastModifiedDate: '2099-01-01T00:00:00.000+0000',
          LastModifiedById: '005TGT000000002AAA',
        });
      }
      return query(soql);
    };

    const { result } = await copy({ target });

    expect(result.valuesSetSince).toEqual([
      { objectApiName: 'Task', field: 'Description', count: 1, recordIds: [expect.any(String)] },
    ]);
    const [typedOn] = result.valuesSetSince?.[0].recordIds ?? [];
    expect(held(typedOn)).toMatchObject({ Description: 'Handled by phone' });
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('names what the update could not give, and is partial', async () => {
    const { result } = await copy({ deps: { update: async () => [] } });

    expect(result.objectOutcomes?.['Task']?.linkedWithout).toContainEqual({
      field: 'Status',
      records: 1,
      why: 'refused',
      refusal: 'No result returned for the record',
    });
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('writes the task first of an email tied to nobody the target holds, and names it on the email', async () => {
    const rows = tiedEmail();
    rows['EmailMessageRelation'] = rows['EmailMessageRelation'].slice(0, 1);

    const { target } = await copy({ rows });

    expect(target.sent['Task']).toHaveLength(2);
    expect(target.sent['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
  });

  it('writes the task first of an email copied without the addresses it went to, and names it on the email', async () => {
    const { target, result } = await copy({ rows: withoutItsRecipients() });

    expect(target.tied()).toEqual([]);
    expect(result.objectOutcomes?.['EmailMessageRelation']).toMatchObject({
      written: 0,
      failed: 0,
    });
    expect(target.sent['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(result.lookups?.['EmailMessage']).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it.each<[string, string[], boolean]>([
    ['refused, the target holding none of their ids', [], false],
    ['refused, the target holding its own under their ids', [KIM, LEE], false],
    ['lost with their call, the target holding its own under their ids', [KIM, LEE], true],
  ])(
    'has an email name its task when the contacts it is tied to were %s',
    async (_, held, breaks) => {
      const rows = tiedEmail();
      rows['Task'] = [{ ...rows['Task'][0], WhoId: null }];
      const target = new EmailTarget();
      target.tables['Contact'].push(...held.map((Id) => ({ Id, LastName: 'Other' })));
      const insert: InsertFn = async (objectApiName, records) => {
        if (objectApiName !== 'Contact') {
          return target.insert(
            objectApiName,
            records.map(({ Id: _id, ...fields }) => fields),
          );
        }
        if (breaks) throw new Error('MALFORMED_QUERY: unexpected token');
        return records.map(() => ({ id: '', success: false, errors: ['DUPLICATES_DETECTED: no'] }));
      };

      const { result } = await copy({ rows, target, deps: { insert } });

      expect(target.sent['EmailMessage'][0]['ActivityId']).toBe(target.tables['Task'][0]['Id']);
      expect(target.tied()).toEqual([]);
      expect(result.lookups?.['EmailMessage']).toBeUndefined();
    },
  );

  describe('of a plan that leaves the tasks out', () => {
    const objects = WAVES.filter((name) => name !== 'Task');
    const lookups = [
      { name: 'ParentId', referenceTo: ['Case'], createable: true, updateable: false },
      { name: 'ActivityId', referenceTo: ['Task'], createable: true, updateable: false },
    ];

    it.each([
      ['the target describes', { describeLookups: async () => lookups }],
      ['no describe gives', {}],
      [
        'the target would not describe',
        { describeLookups: async () => Promise.reject(new Error('REQUEST_LIMIT_EXCEEDED')) },
      ],
    ])('writes the email without the task it names, a lookup %s', async (_, deps) => {
      // Sent with the source's, the target took it, and nobody could delete
      // the email afterwards, nor its case.
      const { target, result } = await copy({ objects, deps });

      expect(target.tables['EmailMessage']).toHaveLength(1);
      expect(target.sent['EmailMessage'][0]).not.toHaveProperty('ActivityId');
      expect(target.sent['EmailMessage'][0]['ParentId']).toBe(target.tables['Case'][0]['Id']);
      expect(target.beyondDelete()).toEqual([]);
      expect(result.objectOutcomes?.['EmailMessage']?.leftToDefault).toEqual([
        { field: 'ActivityId', count: 1 },
      ]);
    });
  });

  it('sends the tasks of an email whose relations the target refused, and says the email has none', async () => {
    const target = new EmailTarget();
    const insert: InsertFn = async (objectApiName, records) =>
      objectApiName === 'EmailMessageRelation'
        ? records.map(() => ({ id: '', success: false, errors: ['INVALID_OPERATION: no'] }))
        : target.insert(
            objectApiName,
            records.map(({ Id: _id, ...fields }) => fields),
          );

    const { result } = await copy({ target, deps: { insert } });

    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(result.lookups?.['EmailMessage']).toMatchObject({ filled: 0, leftEmpty: 1 });
    expect(autopilotRunStatus(result)).toBe('partial');
  });

  it('counts what is in the target when the org refuses the call of the emails that waited for their tasks', async () => {
    // Thrown on, the refusal took the counts of every object with it.
    const target = new EmailTarget();
    const insert: InsertFn = async (objectApiName, records) => {
      if (objectApiName === 'EmailMessage') throw new Error('LIMIT_EXCEEDED: too many requests');
      return target.insert(
        objectApiName,
        records.map(({ Id: _id, ...fields }) => fields),
      );
    };

    const { result } = await copy({
      rows: withoutItsRecipients(),
      objects: ['Case', 'Contact', 'EmailMessage', 'Task'],
      target,
      deps: { insert },
    });

    const written = Object.fromEntries(
      Object.entries(result.objectOutcomes ?? {}).map(([name, outcome]) => [name, outcome.written]),
    );
    expect(written).toEqual({ Case: 1, Contact: 2, EmailMessage: 0, Task: 2 });
    expect(result.totalSuccess).toBe(5);
    expect(result.objectOutcomes?.['EmailMessage']?.threw).toBe(
      'LIMIT_EXCEEDED: too many requests',
    );
    expect(result.failedObjects).toEqual(['EmailMessage']);
    expect(result.completedObjects).not.toContain('EmailMessage');
    expect(result.nodeErrors?.['EmailMessage']).toBe('LIMIT_EXCEEDED: too many requests');
    expect(autopilotRunStatus(result)).toBe('partial');
    // The email that stayed out is of the plan: "5 of 5" read as every record in.
    expect(result.objectOutcomes?.['EmailMessage']?.notSent).toBe(1);
    expect(result.totalNotSent).toBe(1);
    expect(recordsOfRun(result)).toBe(6);
  });

  it('keeps the tasks of an email whose relations could not be read', async () => {
    const { target } = await copy({
      deps: {
        querySource: async () => {
          throw new Error('ECONNRESET');
        },
      },
    });

    expect(tasksHeld(target)).toEqual([KIMS_OWN, LEES_OWN]);
    expect(target.deleted).toEqual([]);
  });

  it('keeps the tasks of the emails tied to nobody the target takes, when it refuses another of their call', async () => {
    const target = new EmailTarget();
    target.rule = REFUSES_THE_FIRST;
    const org = await served(target);
    onTestFinished(() => org.close());

    const { result } = await copy({ rows: emailsOfTheirTasks(6), target, org });

    expect(tasksNamed(target)).toEqual(theirTasks(6));
    expect(target.deleted).toEqual([]);
    expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({ written: 5, failed: 1 });
  });
});
