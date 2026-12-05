import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  ForgeWriteBoundary,
} from './ForgeExecutor.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A field the source lets the run write and the target does not was left
 * out of every row without a word: metadata pushed to a scratch org without
 * the permission set that grants it cloned as a success, the field empty.
 * The target's describe hides a field field-level security keeps from the
 * user as it hides one the org never had; its Tooling API's FieldDefinition
 * lists the first and not the second.
 */

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = id('001', 1);

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});

/** The source's account: every field createable. */
const SOURCE_FIELDS: FieldInfo[] = [
  field('Id'),
  field('Name'),
  field('Region__c'),
  field('Legacy__c'),
  field('Score__c'),
  field('Blank__c'),
  field('Kept__c'),
];

/**
 * The target's describe, for the user the run writes as: `Region__c`
 * hidden by field-level security, `Legacy__c` never deployed, `Score__c`
 * listed read only, `Blank__c` hidden and never given a value.
 */
const TARGET_FIELDS: FieldInfo[] = [
  field('Id'),
  field('Name'),
  field('Score__c', { createable: false }),
  field('Kept__c'),
];

/** What the target's `FieldDefinition` lists of the account: what it defines, hidden or not. */
const TARGET_DEFINES = ['Id', 'Name', 'Region__c', 'Score__c', 'Blank__c', 'Kept__c'];

const SOURCE: Record<string, FakeRow[]> = {
  Account: [
    {
      Id: ACCOUNT,
      Name: 'Acme',
      Region__c: 'EMEA',
      Legacy__c: 'L-1',
      Score__c: '7',
      Blank__c: null,
      Kept__c: 'yes',
    },
  ],
};

function node(objectApiName: string): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 7,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 6,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account')],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

/** The two orgs a test sets against each other: by default, those above. */
interface Orgs {
  source: FieldInfo[];
  target: FieldInfo[];
  defines: readonly string[];
  rows: Record<string, FakeRow[]>;
}

const ORGS: Orgs = {
  source: SOURCE_FIELDS,
  target: TARGET_FIELDS,
  defines: TARGET_DEFINES,
  rows: SOURCE,
};

/**
 * A source holding the account above and a target that takes every record it
 * is sent, whose Tooling API answers `FieldDefinition` — or refuses it with
 * `refusal`. Each request either org is sent is counted and kept in order,
 * with the gate's turn among them.
 */
function fakeOrgs(refusal?: string, orgs: Orgs = ORGS) {
  const sent: Array<Record<string, unknown>> = [];
  const events: string[] = [];
  let requests = 0;
  const deps = {
    describeFields: vi.fn(async (org: string, object: string) => {
      requests++;
      if (object !== 'Account') return [field('Id')];
      return org === 'tgt' ? orgs.target : orgs.source;
    }),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      requests++;
      return org === 'src' ? selectRows(orgs.rows, soql) : [];
    }),
    queryTooling: vi.fn(async (org: string, soql: string) => {
      requests++;
      if (!soql.includes('FROM FieldDefinition')) return [];
      events.push(`tooling ${org}`);
      if (refusal !== undefined) throw new Error(refusal);
      const names = /QualifiedApiName IN \((.*)\)$/.exec(soql)?.[1] ?? '';
      return names
        .split(', ')
        .map((quoted) => quoted.slice(1, -1))
        .filter((name) => orgs.defines.includes(name))
        .map((name) => ({ QualifiedApiName: name }));
    }),
    insertRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) => {
      requests++;
      sent.push(...rows.map((row) => ({ ...row })));
      return rows.map((_, n) => ({ id: id('001', 900 + n), success: true, errors: [] }));
    }),
    requestsSent: () => requests,
  } satisfies ForgeExecutorDeps;
  return { deps, sent, events, sentSoFar: () => requests };
}

const OF_THE_ACCOUNT: ExecuteOptions = {
  rootRecordId: ACCOUNT,
  rootObjectApiName: 'Account',
};

describe('ForgeExecutor, the source’s fields the target takes no value of', () => {
  it('names a column the target’s describe omits and FieldDefinition lists as hidden, one absent from both as absent, and one listed read only as not creatable, and writes the record without them', async () => {
    const { deps, sent } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OF_THE_ACCOUNT,
    );

    expect(sent).toEqual([{ Name: 'Acme', Kept__c: 'yes' }]);
    expect(summary.successCount).toBe(1);
    expect(summary.fieldsNotWritten).toEqual([
      { objectApiName: 'Account', field: 'Legacy__c', reason: 'absent', rows: 1 },
      { objectApiName: 'Account', field: 'Region__c', reason: 'hidden', rows: 1 },
      { objectApiName: 'Account', field: 'Score__c', reason: 'not-creatable', rows: 1 },
    ]);
  });

  it('says it on a dry run too, which writes nothing', async () => {
    const { deps, sent } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...OF_THE_ACCOUNT,
      dryRun: true,
    });

    expect(sent).toEqual([]);
    expect(summary.fieldsNotWritten?.map(({ field, reason }) => [field, reason])).toEqual([
      ['Legacy__c', 'absent'],
      ['Region__c', 'hidden'],
      ['Score__c', 'not-creatable'],
    ]);
  });

  it('reads FieldDefinition once, before the gate prices the run, so that the read is among what it counts as sent', async () => {
    const { deps, events, sentSoFar } = fakeOrgs();
    let sentAtTheGate: number | undefined;
    const beforeWrite = vi.fn(async (_boundary: ForgeWriteBoundary) => {
      events.push('gate');
      sentAtTheGate = sentSoFar();
    });

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...OF_THE_ACCOUNT,
      beforeWrite,
    });

    expect(events).toEqual(['tooling tgt', 'gate']);
    expect(
      deps.queryTooling.mock.calls.filter(([, soql]) => soql.includes('FieldDefinition')),
    ).toEqual([
      [
        'tgt',
        "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('Region__c', 'Legacy__c')",
      ],
    ]);
    expect(sentAtTheGate).toBeDefined();
    expect(summary.apiCalls).toBe(sentSoFar());
    expect(summary.fieldsNotWritten).toHaveLength(3);
  });

  it('leaves the fields unclassified, with the org’s answer, when the target refuses the read, and the run succeeds all the same', async () => {
    const { deps, sent } = fakeOrgs('INSUFFICIENT_ACCESS: FieldDefinition');

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OF_THE_ACCOUNT,
    );

    expect(sent).toEqual([{ Name: 'Acme', Kept__c: 'yes' }]);
    expect(summary.failedCount).toBe(0);
    expect(summary.fieldsNotWritten).toEqual([
      {
        objectApiName: 'Account',
        field: 'Legacy__c',
        reason: 'unclassified',
        rows: 1,
        unclassifiedBecause: 'INSUFFICIENT_ACCESS: FieldDefinition',
      },
      {
        objectApiName: 'Account',
        field: 'Region__c',
        reason: 'unclassified',
        rows: 1,
        unclassifiedBecause: 'INSUFFICIENT_ACCESS: FieldDefinition',
      },
      { objectApiName: 'Account', field: 'Score__c', reason: 'not-creatable', rows: 1 },
    ]);
  });

  it('names the parts of an address field-level security hides from the user as hidden, by the address FieldDefinition lists where it lists none of its parts', async () => {
    const address = ['BillingStreet', 'BillingCity', 'BillingPostalCode'];
    const { deps, sent } = fakeOrgs(undefined, {
      source: [field('Id'), field('Name'), ...address.map((name) => field(name))],
      // The billing address hidden whole from the user the run writes as.
      target: [field('Id'), field('Name')],
      // As probed: FieldDefinition lists the address, never its parts.
      defines: ['Id', 'Name', 'BillingAddress'],
      rows: {
        Account: [{ Id: ACCOUNT, Name: 'Acme', BillingStreet: '1 Main St', BillingCity: 'Lyon' }],
      },
    });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OF_THE_ACCOUNT,
    );

    expect(sent).toEqual([{ Name: 'Acme' }]);
    expect(summary.fieldsNotWritten?.map(({ field, reason }) => [field, reason])).toEqual([
      ['BillingCity', 'hidden'],
      ['BillingStreet', 'hidden'],
    ]);
    expect(
      deps.queryTooling.mock.calls.filter(([, soql]) => soql.includes('FieldDefinition')),
    ).toEqual([
      [
        'tgt',
        "SELECT QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account' AND QualifiedApiName IN ('BillingAddress')",
      ],
    ]);
  });

  it('names none of the fields of a person account the target, which has no person accounts, takes as a business account, whose write leaves them out for its kind', async () => {
    const { deps, sent } = fakeOrgs(undefined, {
      source: [
        field('Id'),
        field('Name'),
        field('IsPersonAccount', { createable: false }),
        field('PersonContactId', { createable: false }),
        field('FirstName'),
        field('LastName'),
        field('PersonEmail'),
        field('Region__pc'),
        field('Legacy__c'),
      ],
      // No person accounts: none of their fields, nor PersonContactId.
      target: [field('Id'), field('Name')],
      defines: ['Id', 'Name'],
      rows: {
        Account: [
          {
            Id: ACCOUNT,
            Name: 'Ada Example',
            IsPersonAccount: true,
            FirstName: 'Ada',
            LastName: 'Example',
            PersonEmail: 'ada@example.invalid',
            Region__pc: 'EMEA',
            Legacy__c: 'L-1',
          },
        ],
      },
    });

    const summary = await new ForgeExecutor(deps).execute(
      GRAPH,
      'src',
      'tgt',
      () => undefined,
      OF_THE_ACCOUNT,
    );

    expect(sent).toEqual([{ Name: 'Ada Example' }]);
    expect(summary.fieldsNotWritten).toEqual([
      { objectApiName: 'Account', field: 'Legacy__c', reason: 'absent', rows: 1 },
    ]);
  });

  it('names none of the fields the user left out or renamed, and asks nothing of them', async () => {
    const { deps } = fakeOrgs();

    const summary = await new ForgeExecutor(deps).execute(GRAPH, 'src', 'tgt', () => undefined, {
      ...OF_THE_ACCOUNT,
      fieldExclusions: { Account: ['Legacy__c', 'Score__c'] },
      fieldMappings: { Account: { Region__c: 'Kept__c' } },
    });

    expect(summary.fieldsNotWritten).toBeUndefined();
    expect(
      deps.queryTooling.mock.calls.filter(([, soql]) => soql.includes('FieldDefinition')),
    ).toEqual([]);
  });
});
