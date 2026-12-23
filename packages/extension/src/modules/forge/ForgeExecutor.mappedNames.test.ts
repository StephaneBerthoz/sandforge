import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A field `--map` puts under a name the object has already, on a record that
 * holds nothing in the mapped field: the name keeps the value it had, which
 * the target may require. Left empty, an account went without its name, was
 * refused, and the cases under it were skipped.
 */

const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
const text = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, text('Name'), text('Phone'), text('Legal_Name__c'), text('Phone_Old__c')],
  Case: [
    idField,
    text('Subject'),
    {
      name: 'AccountId',
      queryable: true,
      createable: true,
      updateable: true,
      isReference: true,
      referenceTo: ['Account'],
      nillable: false,
    },
  ],
};

const ACCOUNT = '001000000000001AAA';
const CASE = '500000000000001AAA';

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 4,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 3,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account', 0), node('Case', 1)],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Case',
      relationshipName: 'Cases',
      type: 'lookup',
      required: true,
    },
  ],
  totalRecords: 0,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** Clone the account and its case into a target that refuses an account without a name. */
async function cloneTheAccount(account: FakeRow, options: ExecuteOptions) {
  const tables: Record<string, FakeRow[]> = {
    Account: [{ Id: ACCOUNT, Name: 'Acme', Phone: '555-0100', ...account }],
    Case: [{ Id: CASE, Subject: 'Printer', AccountId: ACCOUNT }],
  };
  const sent: Record<string, Record<string, unknown>[]> = {};
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [idField]),
    queryRecords: vi.fn(async (org: string, soql: string) =>
      org === 'src' ? selectRows(tables, soql) : [],
    ),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      rows.map((row, at) => {
        (sent[object] ??= []).push(row);
        return object === 'Account' && row['Name'] === undefined
          ? { id: '', success: false, errors: ['REQUIRED_FIELD_MISSING: [Name]'] }
          : { id: `${object.slice(0, 3)}NEW00000000${at}AAA`, success: true, errors: [] };
      }),
    ),
    updateRecords: vi.fn(async () => []),
  } satisfies ForgeExecutorDeps;
  const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
    rootRecordId: ACCOUNT,
    rootObjectApiName: 'Account',
    keepContactPoints: true,
    ...options,
  });
  return { summary, sent };
}

describe('ForgeExecutor, a field mapped under a name the object has', () => {
  it('leaves the name its own value on a record whose mapped field is empty, and writes what hangs from it', async () => {
    const { summary, sent } = await cloneTheAccount(
      { Legal_Name__c: null, Phone_Old__c: null },
      { fieldMappings: { Account: { Legal_Name__c: 'Name', Phone_Old__c: 'Phone' } } },
    );

    expect(sent['Account']).toEqual([{ Name: 'Acme', Phone: '555-0100' }]);
    expect(sent['Case']).toHaveLength(1);
    expect(summary).toMatchObject({ successCount: 2, failedCount: 0, errors: [] });
  });

  it('writes the mapped value over it on a record that holds one', async () => {
    const { sent } = await cloneTheAccount(
      { Legal_Name__c: 'Acme SA', Phone_Old__c: null },
      { fieldMappings: { Account: { Legal_Name__c: 'Name' } } },
    );

    expect(sent['Account']).toEqual([{ Name: 'Acme SA', Phone: '555-0100' }]);
  });
});
