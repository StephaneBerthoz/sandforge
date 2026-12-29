import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { FieldInfo, ForgeExecutorDeps, ForgeProgressEvent } from './ForgeExecutor.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A retry runs the clone again against what the run it retries wrote: the
 * rows that run wrote are in the target, linked to and never written twice;
 * the others are written against them.
 */

const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
const text = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: false,
});
const lookup = (name: string, target: string, nillable: boolean): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  isReference: true,
  referenceTo: [target],
  nillable,
});

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 2,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

function graphOf(nodes: ForgeGraphNode[], edges: ForgeGraphEdge[]): ForgeGraph {
  return { nodes, edges, totalRecords: 4, estimatedSizeMB: 0, estimatedDurationSeconds: 0 };
}

/**
 * A source org holding `tables`, described by `fields`, and a target that
 * creates what it is sent under the ids `created` gives, object by object.
 */
function orgs(
  fields: Record<string, FieldInfo[]>,
  tables: Record<string, Record<string, unknown>[]>,
  created: Record<string, string[]>,
) {
  const inserted: Array<{ object: string; rows: Record<string, unknown>[] }> = [];
  const updated: Array<{ object: string; rows: Record<string, unknown>[] }> = [];
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => fields[object] ?? [idField]),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org !== 'src') return [];
      const object = /FROM (\w+)/.exec(soql)?.[1] ?? '';
      return (tables[object] ?? []).map((row) => ({ ...row }));
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) => {
      inserted.push({ object, rows });
      const ids = created[object] ?? [];
      return rows.map((_, i) => ({ id: ids[i] ?? '', success: ids[i] !== undefined, errors: [] }));
    }),
    updateRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) => {
      updated.push({ object, rows });
      return rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] }));
    }),
  } satisfies ForgeExecutorDeps;
  return { deps, inserted, updated };
}

describe('ForgeExecutor, retrying a run', () => {
  const ACCOUNT = '001000000000001SRC';
  const KEPT = '003000000000001SRC';
  const REFUSED = '003000000000002SRC';

  const fields = {
    Account: [idField, text('Name')],
    Contact: [idField, text('LastName'), lookup('AccountId', 'Account', false)],
  };
  const graph = graphOf(
    [node('Account', 0), node('Contact', 1)],
    [
      {
        sourceObject: 'Account',
        targetObject: 'Contact',
        relationshipName: 'AccountId',
        type: 'lookup',
        required: true,
      },
    ],
  );
  const tables = {
    Account: [{ Id: ACCOUNT, Name: 'Acme' }],
    Contact: [
      { Id: KEPT, LastName: 'Kept', AccountId: ACCOUNT },
      { Id: REFUSED, LastName: 'Refused', AccountId: ACCOUNT },
    ],
  };
  /** What the run retried wrote: the account and one of its two contacts. */
  const writtenBefore = {
    [ACCOUNT]: '001000000000001TGT',
    [KEPT]: '003000000000001TGT',
  };

  it('writes only the rows the run it retries did not, against the records it did', async () => {
    const { deps, inserted } = orgs(fields, tables, { Contact: ['003000000000002TGT'] });

    const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
      writtenBefore,
    });

    expect(inserted).toEqual([
      {
        object: 'Contact',
        rows: [{ LastName: 'Refused', AccountId: '001000000000001TGT' }],
      },
    ]);
    expect(summary.successCount).toBe(1);
    // In the target, so the clone's: counted with the rows the target held.
    expect(summary.linkedCount).toBe(2);
    expect(summary.failedCount).toBe(0);
    expect(finishedRunStatus(summary)).toBe('success');
  });

  it('fills in, on a row the run it retries wrote, the lookup --map puts under a name, never the name’s own over it', async () => {
    const BUYER = '001000000000002SRC';
    const { deps, updated } = orgs(
      {
        Account: fields.Account,
        Contact: [
          idField,
          text('LastName'),
          lookup('AccountId', 'Account', true),
          lookup('Buyer__c', 'Account', true),
        ],
      },
      {
        Account: [...tables.Account, { Id: BUYER, Name: 'Buyer' }],
        Contact: [
          { Id: KEPT, LastName: 'Kept', Buyer__c: BUYER, AccountId: ACCOUNT },
          { Id: REFUSED, LastName: 'No buyer', Buyer__c: null, AccountId: ACCOUNT },
        ],
      },
      { Account: ['001000000000001TGT', '001000000000002TGT'] },
    );
    const optional = graphOf(graph.nodes, [{ ...graph.edges[0], required: false }]);

    await new ForgeExecutor(deps).execute(optional, 'src', 'tgt', () => undefined, {
      // The run retried wrote both contacts, and neither account.
      writtenBefore: { [KEPT]: '003000000000001TGT', [REFUSED]: '003000000000002TGT' },
      fieldMappings: { Contact: { Buyer__c: 'AccountId' } },
    });

    expect(updated.flatMap(({ rows }) => rows)).toEqual([
      { Id: '003000000000001TGT', AccountId: '001000000000002TGT' },
      { Id: '003000000000002TGT', AccountId: '001000000000001TGT' },
    ]);
  });

  it('takes back, when removed, only the rows it wrote itself', async () => {
    const { deps } = orgs(fields, tables, { Contact: ['003000000000002TGT'] });

    const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
      writtenBefore,
    });

    expect(summary.createdByObject).toEqual([{ objectApiName: 'Contact', sourceIds: [REFUSED] }]);
    expect(summary.remapByObject).toEqual([{ objectApiName: 'Contact', created: 1, linked: 0 }]);
    // Its Id map is the clone's whole, the rows the run retried wrote among
    // those the target already held.
    expect(summary.remapTable).toEqual({ ...writtenBefore, [REFUSED]: '003000000000002TGT' });
    expect(summary.existingSourceIds).toEqual([ACCOUNT, KEPT]);
  });

  it('says of each object how many of its rows the run retried had written', async () => {
    const { deps } = orgs(fields, tables, { Contact: ['003000000000002TGT'] });
    const events: ForgeProgressEvent[] = [];

    await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', (e) => events.push(e), {
      writtenBefore,
    });

    const last = (object: string): string | undefined =>
      events.filter((e) => e.objectName === object && e.status === 'done').pop()?.message;
    expect(last('Account')).toBe(
      'Completed Account: 0 succeeded, 1 already in the target from the run retried, 0 failed',
    );
    expect(last('Contact')).toBe(
      'Completed Contact: 1 succeeded, 1 already in the target from the run retried, 0 failed',
    );
  });

  it('counts as failed, of an object skipped for a parent that failed, only the rows the run retried did not write', async () => {
    // The run retried wrote the project, a task and the step under it; this
    // one fails the tasks before sending the other, and skips the steps. The
    // step it wrote is in the target: no row of it was lost.
    const PROJECT = 'a01000000000001SRC';
    const TASK_WRITTEN = 'a03000000000001SRC';
    const STEP_WRITTEN = 'a05000000000001SRC';
    const { deps } = orgs(
      {
        Project__c: [idField, text('Name')],
        Task__c: [idField, text('Name'), lookup('Project__c', 'Project__c', false)],
        Step__c: [idField, text('Name'), lookup('Task__c', 'Task__c', false)],
      },
      {
        Project__c: [{ Id: PROJECT, Name: 'Launch' }],
        Task__c: [
          { Id: TASK_WRITTEN, Name: 'Plan', Project__c: PROJECT },
          { Id: 'a03000000000002SRC', Name: 'Build', Project__c: PROJECT },
        ],
        Step__c: [
          { Id: STEP_WRITTEN, Name: 'Draft', Task__c: TASK_WRITTEN },
          { Id: 'a05000000000002SRC', Name: 'Ship', Task__c: 'a03000000000002SRC' },
        ],
      },
      {},
    );
    const failingTasks: ForgeExecutorDeps = {
      ...deps,
      anonymize: (request) => {
        if (request.objectApiName === 'Task__c') throw new Error('The anonymizer stopped');
        return request.records;
      },
    };
    const required = (parent: string, child: string): ForgeGraphEdge => ({
      sourceObject: parent,
      targetObject: child,
      relationshipName: parent,
      type: 'lookup',
      required: true,
    });

    const summary = await new ForgeExecutor(failingTasks).execute(
      graphOf(
        [node('Project__c', 0), node('Task__c', 1), node('Step__c', 2)],
        [required('Project__c', 'Task__c'), required('Task__c', 'Step__c')],
      ),
      'src',
      'tgt',
      () => undefined,
      {
        rootRecordId: PROJECT,
        rootObjectApiName: 'Project__c',
        writtenBefore: {
          [PROJECT]: 'a01000000000001TGT',
          [TASK_WRITTEN]: 'a03000000000001TGT',
          [STEP_WRITTEN]: 'a05000000000001TGT',
        },
        anonymization: { fields: { Task__c: ['Name'] }, methods: {} },
      },
    );

    expect(summary.errors).toContainEqual({
      objectApiName: 'Step__c',
      stage: 'scope',
      failedCount: 1,
      attemptedCount: 0,
      skipped: true,
      samples: [
        {
          recordSummary: '(node-level skip)',
          messages: [
            'Not written: its records cannot be written without Task__c, which failed in this run.',
          ],
        },
      ],
    });
    // The task this run failed to send, and the step under it.
    expect(summary.failedCount).toBe(2);
  });

  describe('a lookup the run it retries had to leave empty', () => {
    const PROJECT = 'a01000000000001SRC';
    const SPONSOR = 'a02000000000001SRC';
    const projectFields = {
      Sponsor__c: [idField, text('Name')],
      Project__c: [idField, text('Name'), lookup('Lead_Sponsor__c', 'Sponsor__c', true)],
    };
    const projectGraph = graphOf(
      [node('Sponsor__c', 0), node('Project__c', 1)],
      [
        {
          sourceObject: 'Sponsor__c',
          targetObject: 'Project__c',
          relationshipName: 'Lead_Sponsor__c',
          type: 'lookup',
        },
      ],
    );
    /** The run retried wrote the project; its sponsor failed, so the lookup went in empty. */
    const projectWrittenBefore = { [PROJECT]: 'a01000000000001TGT' };

    it('is filled in on the row it wrote once this run writes the record named', async () => {
      const { deps, inserted, updated } = orgs(
        projectFields,
        {
          Sponsor__c: [{ Id: SPONSOR, Name: 'Sponsor' }],
          Project__c: [{ Id: PROJECT, Name: 'Project', Lead_Sponsor__c: SPONSOR }],
        },
        { Sponsor__c: ['a02000000000001TGT'] },
      );

      const summary = await new ForgeExecutor(deps).execute(
        projectGraph,
        'src',
        'tgt',
        () => undefined,
        { writtenBefore: projectWrittenBefore },
      );

      expect(inserted.map((i) => i.object)).toEqual(['Sponsor__c']);
      expect(updated).toEqual([
        {
          object: 'Project__c',
          rows: [{ Id: 'a01000000000001TGT', Lead_Sponsor__c: 'a02000000000001TGT' }],
        },
      ]);
      expect(summary.errors).toEqual([]);
    });

    it('is said to be left empty when only an insert sets it, no update being sent', async () => {
      // An update is all that reaches a row written before, and the platform
      // refuses one of such a field — with the row's other lookups in it.
      // Dropped without a word, the retry ended a success with a link gone.
      const { deps, inserted, updated } = orgs(
        {
          ...projectFields,
          Project__c: [
            idField,
            text('Name'),
            { ...lookup('Lead_Sponsor__c', 'Sponsor__c', true), updateable: false },
          ],
        },
        {
          Sponsor__c: [{ Id: SPONSOR, Name: 'Sponsor' }],
          Project__c: [{ Id: PROJECT, Name: 'Project', Lead_Sponsor__c: SPONSOR }],
        },
        { Sponsor__c: ['a02000000000001TGT'] },
      );

      const summary = await new ForgeExecutor(deps).execute(
        projectGraph,
        'src',
        'tgt',
        () => undefined,
        { writtenBefore: projectWrittenBefore },
      );

      expect(inserted.map((i) => i.object)).toEqual(['Sponsor__c']);
      expect(updated).toEqual([]);
      expect(summary.errors).toEqual([
        expect.objectContaining({
          objectApiName: '__pass2__',
          failedCount: 1,
          samples: [
            expect.objectContaining({
              messages: [expect.stringContaining('left empty: only an insert sets it')],
            }),
          ],
        }),
      ]);
    });

    it('is left unsaid when this run does not write the record named either', async () => {
      // The run retried reported it; the sponsor is gone from the source.
      const { deps, updated } = orgs(
        projectFields,
        {
          Sponsor__c: [],
          Project__c: [{ Id: PROJECT, Name: 'Project', Lead_Sponsor__c: SPONSOR }],
        },
        {},
      );

      const summary = await new ForgeExecutor(deps).execute(
        projectGraph,
        'src',
        'tgt',
        () => undefined,
        { writtenBefore: projectWrittenBefore },
      );

      expect(updated).toEqual([]);
      expect(summary.errors).toEqual([]);
    });

    it('is filled in before a record-scoped run writes what reads it', async () => {
      // A scoped run writes node by node, settling each lookup it can before
      // the next node goes in: an opportunity's price book has to be there
      // before its line items are.
      const LINE = 'a03000000000001SRC';
      const { deps } = orgs(
        {
          ...projectFields,
          Task__c: [idField, text('Name'), lookup('Project__c', 'Project__c', false)],
        },
        {
          Sponsor__c: [{ Id: SPONSOR, Name: 'Sponsor' }],
          Project__c: [{ Id: PROJECT, Name: 'Project', Lead_Sponsor__c: SPONSOR }],
          Task__c: [{ Id: LINE, Name: 'Task', Project__c: PROJECT }],
        },
        { Sponsor__c: ['a02000000000001TGT'], Task__c: ['a03000000000001TGT'] },
      );
      const calls: string[] = [];
      deps.insertRecords.mockImplementation(async (_org, object, rows) => {
        calls.push(`insert ${object}`);
        return rows.map(() => ({
          id: object === 'Sponsor__c' ? 'a02000000000001TGT' : 'a03000000000001TGT',
          success: true,
          errors: [],
        }));
      });
      deps.updateRecords.mockImplementation(async (_org, object, rows) => {
        calls.push(`update ${object}`);
        return rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] }));
      });
      const scopedGraph = graphOf(
        [node('Project__c', 0), node('Sponsor__c', 1), node('Task__c', 1)],
        [
          ...projectGraph.edges,
          {
            sourceObject: 'Project__c',
            targetObject: 'Task__c',
            relationshipName: 'Project__c',
            type: 'lookup',
            required: true,
          },
        ],
      );

      await new ForgeExecutor(deps).execute(scopedGraph, 'src', 'tgt', () => undefined, {
        rootRecordId: PROJECT,
        rootObjectApiName: 'Project__c',
        writtenBefore: projectWrittenBefore,
      });

      expect(calls.indexOf('update Project__c')).toBeGreaterThan(-1);
      expect(calls.indexOf('update Project__c')).toBeLessThan(calls.indexOf('insert Task__c'));
    });
  });
});
