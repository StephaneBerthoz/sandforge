import { describe, expect, it, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphNode } from '@sandforge/shared';

import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import type { RecordTypePicklists } from '../../core/metadata/recordTypePicklists.js';
import { runAnonymization } from './ForgeAnonymizer.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type {
  ExecuteOptions,
  FieldInfo,
  ForgeExecutorDeps,
  InsertResult,
} from './ForgeExecutor.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A clone that anonymizes, on an object whose birthdate and gender the target
 * requires. No method of a category writes a date or a picked value: both
 * were emptied, and the target refused every record for them.
 */

type Row = Record<string, unknown>;

const field = (name: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  isReference: false,
  type: 'string',
  nillable: true,
  ...more,
});

const PATIENT = '012000000000001AAA';
const PATIENT_IN_THE_TARGET = '012000000000009AAA';

const PERSONAL: FieldInfo[] = [
  field('Birthdate__c', { type: 'date', nillable: false }),
  field('Gender__c', {
    type: 'picklist',
    nillable: false,
    restrictedPicklist: true,
    picklistValues: ['Undisclosed', 'Female', 'Male'],
  }),
];

const FIELDS: Record<string, FieldInfo[]> = {
  Visit__c: [
    field('Id', { type: 'id' }),
    field('Name'),
    field('Patient__c', {
      type: 'reference',
      isReference: true,
      referenceTo: ['Patient__c'],
      nillable: false,
    }),
    field('Address__c', {
      type: 'reference',
      isReference: true,
      referenceTo: ['Address__c'],
      nillable: false,
    }),
  ],
  Address__c: [field('Id', { type: 'id' }), field('Email__c', { type: 'email' })],
  Patient__c: [
    field('Id', { type: 'id' }),
    field('Name'),
    field('RecordTypeId', { type: 'reference', isReference: true, referenceTo: ['RecordType'] }),
    ...PERSONAL,
  ],
};

const ROWS: Record<string, Row[]> = {
  Visit__c: [
    {
      Id: 'a01000000000001AAA',
      Name: 'Check-up',
      Patient__c: 'a02000000000001AAA',
      Address__c: 'a03000000000001AAA',
    },
  ],
  Address__c: [{ Id: 'a03000000000001AAA', Email__c: 'mia.field@kept.test' }],
  Patient__c: [
    {
      Id: 'a02000000000001AAA',
      Name: 'P-1',
      RecordTypeId: PATIENT,
      Birthdate__c: '1984-02-09',
      Gender__c: 'Male',
    },
    {
      Id: 'a02000000000002AAA',
      Name: 'P-2',
      RecordTypeId: PATIENT,
      Birthdate__c: '1991-11-30',
      Gender__c: 'Female',
    },
  ],
};

function node(objectApiName: string): ForgeGraphNode {
  const personal = PERSONAL.map(({ name }) => name).filter((name) =>
    FIELDS[objectApiName].some((f) => f.name === name),
  );
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: FIELDS[objectApiName].length,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: personal,
    anonymizeFields: personal,
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: FIELDS[objectApiName].length - 1,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

const graphOf = (objectApiName: string): ForgeGraph => ({
  nodes: [node(objectApiName)],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
});

/** The patient record type keeps two of the three values, and sets no default. */
const ALLOWED: RecordTypePicklists = new Map([
  ['Gender__c', { values: ['Female', 'Male'], defaultValue: null }],
]);

/** A target that refuses what an org refuses: a required field empty, a value the record type does not keep. */
function orgs() {
  const inserted: Record<string, Row[]> = {};
  const refusalOf = (object: string, row: Row): string | undefined => {
    const missing = FIELDS[object]
      .filter((f) => f.createable && f.nillable === false && row[f.name] == null)
      .map((f) => f.name);
    if (missing.length > 0) {
      return `REQUIRED_FIELD_MISSING: Required fields are missing: [${missing.join(', ')}]`;
    }
    const kept =
      row['RecordTypeId'] === PATIENT_IN_THE_TARGET
        ? ALLOWED.get('Gender__c')?.values
        : PERSONAL[1].picklistValues;
    if (object === 'Patient__c' && kept?.includes(String(row['Gender__c'])) !== true) {
      return `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: ${String(row['Gender__c'])}`;
    }
    return undefined;
  };
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
    describeObject: vi.fn(async () => ({ keyPrefix: 'a02', recordTypes: [] })),
    recordTypePicklists: vi.fn(async () => ALLOWED),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      const object = /\bFROM (\w+)/.exec(soql)?.[1] ?? '';
      if (org !== 'src') return [];
      const asked = /\bId (?:=|IN) \(?'(\w+)'/.exec(soql)?.[1];
      return (ROWS[object] ?? []).filter((row) => asked === undefined || row['Id'] === asked);
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Row[]) =>
      rows.map((row, index): InsertResult => {
        const refused = refusalOf(object, row);
        if (refused) return { id: '', success: false, errors: [refused] };
        (inserted[object] ??= []).push({ ...row });
        return { id: `${object}-${index}`, success: true, errors: [] };
      }),
    ),
  } satisfies ForgeExecutorDeps;
  return { deps, inserted };
}

const options = (graph: ForgeGraph, more: Partial<ExecuteOptions> = {}): ExecuteOptions => ({
  anonymization: runAnonymization(true, graph, {}, (fields) =>
    personalFieldsByApiName(new PIIDetector(), fields),
  ),
  recordTypeMappings: [
    { sourceId: PATIENT, targetId: PATIENT_IN_THE_TARGET, developerName: 'Patient' },
  ],
  ...more,
});

/** What the results say of the gender: no value read, the one written, and of what it is the first. */
const GIVEN = {
  objectApiName: 'Patient__c',
  field: 'Gender__c',
  reason: 'anonymized',
  values: [],
  recordType: 'Patient',
  replacedBy: 'Female',
  replacement: 'first',
};

describe('ForgeExecutor, a personal field the target requires', () => {
  it('is written with one date and one value of the list, the same for every record, and no record is refused', async () => {
    const { deps, inserted } = orgs();
    const graph = graphOf('Patient__c');

    const summary = await new ForgeExecutor(deps).execute(
      graph,
      'src',
      'tgt',
      () => undefined,
      options(graph),
    );

    expect(summary.errors).toEqual([]);
    expect(inserted['Patient__c']).toEqual([
      // The first value the record type keeps, not the first of the list.
      expect.objectContaining({ Birthdate__c: '1970-01-01', Gender__c: 'Female' }),
      expect.objectContaining({ Birthdate__c: '1970-01-01', Gender__c: 'Female' }),
    ]);
  });

  it('is named in the results with the value its records were given, whatever they held, and on the line of its object', async () => {
    for (const dryRun of [false, true]) {
      const { deps } = orgs();
      const graph = graphOf('Patient__c');
      const said: string[] = [];

      const summary = await new ForgeExecutor(deps).execute(
        graph,
        'src',
        'tgt',
        (event) => said.push(event.message ?? ''),
        options(graph, { dryRun }),
      );

      expect(summary.picklistValuesChanged).toEqual([{ ...GIVEN, rows: 2 }]);
      expect(said.filter((line) => line.includes('Gender__c'))).toEqual([
        expect.stringContaining(
          'picklist values not written as read: Gender__c on 2 rows: emptied by the ' +
            'anonymization, replaced by "Female", the first value record type Patient allows',
        ),
      ]);
    }
  });

  it('names none of the values read, of a record type or a list that takes none of them', async () => {
    const { deps, inserted } = orgs();
    deps.queryRecords.mockImplementation(async (org) =>
      org === 'src' ? [{ ...ROWS['Patient__c'][0], Gender__c: 'Withheld' }] : [],
    );
    deps.recordTypePicklists.mockResolvedValue(
      new Map([['Gender__c', { values: ['Female', 'Male'], defaultValue: 'Male' }]]),
    );
    const graph = graphOf('Patient__c');

    const summary = await new ForgeExecutor(deps).execute(
      graph,
      'src',
      'tgt',
      () => undefined,
      options(graph),
    );

    expect(inserted['Patient__c']).toEqual([expect.objectContaining({ Gender__c: 'Male' })]);
    expect(summary.picklistValuesChanged).toEqual([
      { ...GIVEN, rows: 1, replacedBy: 'Male', replacement: 'default' },
    ]);
  });

  it('says no value of a list the run empties, which the target would have refused, in the results of a run nor of its simulation', async () => {
    const faith = field('Faith__c', {
      type: 'picklist',
      restrictedPicklist: true,
      picklistValues: ['None'],
    });
    const described = [...FIELDS['Patient__c'], faith];
    for (const dryRun of [false, true]) {
      const { deps } = orgs();
      deps.describeFields.mockResolvedValue(described);
      deps.queryRecords.mockImplementation(async (org) =>
        org === 'src'
          ? [{ ...ROWS['Patient__c'][0], Gender__c: 'Withheld', Faith__c: 'Pastafarian' }]
          : [],
      );
      const graph = graphOf('Patient__c');
      graph.nodes[0]!.piiFields = [...graph.nodes[0]!.piiFields, 'Faith__c'];
      graph.nodes[0]!.anonymizeFields = [...graph.nodes[0]!.anonymizeFields, 'Faith__c'];

      const summary = await new ForgeExecutor(deps).execute(
        graph,
        'src',
        'tgt',
        () => undefined,
        options(graph, { dryRun }),
      );

      expect(summary.picklistValuesChanged).toEqual([{ ...GIVEN, rows: 1 }]);
      expect(JSON.stringify(summary)).not.toMatch(/Withheld|Pastafarian/);
    }
  });

  it('is written so on a parent copied from outside the graph, and named with it', async () => {
    const { deps, inserted } = orgs();
    const graph = graphOf('Visit__c');

    const summary = await new ForgeExecutor(deps).execute(
      graph,
      'src',
      'tgt',
      () => undefined,
      options(graph, { expandOrphanParents: true }),
    );

    expect(summary.errors).toEqual([]);
    expect(inserted['Patient__c']).toEqual([
      expect.objectContaining({ Birthdate__c: '1970-01-01', Gender__c: 'Female' }),
    ]);
    expect(inserted['Visit__c']).toEqual([expect.objectContaining({ Patient__c: 'Patient__c-0' })]);
    expect(summary.picklistValuesChanged).toEqual([{ ...GIVEN, rows: 1 }]);
  });

  it.each(['standard', 'everything'] as const)(
    'leaves a lookup named like one tied to the copy of its record, in the mode %s, on a node that names it too',
    async (mode) => {
      for (const kept of [[], ['Patient__c', 'Address__c']]) {
        const { deps, inserted } = orgs();
        const graph = graphOf('Visit__c');
        Object.assign(graph.nodes[0]!, { piiFields: kept, anonymizeFields: kept });
        const named = (fields: Parameters<typeof personalFieldsByApiName>[1]): string[] =>
          personalFieldsByApiName(new PIIDetector(), fields);

        const summary = await new ForgeExecutor(deps).execute(
          graph,
          'src',
          'tgt',
          () => undefined,
          options(graph, {
            expandOrphanParents: true,
            anonymization: runAnonymization(true, graph, {}, named, mode),
          }),
        );

        // The patient, met as the visit is read, is said to have its Name replaced as a person's.
        expect(summary.errors.map((e) => [e.objectApiName, e.failedCount])).toEqual(
          mode === 'everything' ? [['Patient__c', 0]] : [],
        );
        expect(inserted['Visit__c']).toEqual([
          expect.objectContaining({ Patient__c: 'Patient__c-0', Address__c: 'Address__c-0' }),
        ]);
        // The address it points at is copied, its own personal field replaced.
        expect(inserted['Address__c']).toHaveLength(1);
        expect(inserted['Address__c']?.[0]).not.toMatchObject({ Email__c: 'mia.field@kept.test' });
      }
    },
  );
});
