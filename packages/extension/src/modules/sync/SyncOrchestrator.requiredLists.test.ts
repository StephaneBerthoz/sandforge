/**
 * A Sync of records whose values the lists of the target do not hold: its
 * simulation says what its run writes in their place.
 *
 * The run left such a value out, or wrote the first of its list in a field
 * the target requires, while the simulation counted the records written and
 * said nothing of it.
 */
import { describe, expect, it, vi } from 'vitest';
import { syncNoteWords, type SyncConfig } from '@sandforge/shared';
import { ConflictResolver } from './ConflictResolver';
import { DataSync, type OperationOutcome } from './DataSync';
import { FieldMappingService } from './FieldMapping';
import { SyncOrchestrator } from './SyncOrchestrator';
import { TransformPipeline } from './TransformPipeline';
import { targetWriteFieldsOf } from './targetWriteFields';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fakeId = (n: number): string => `a01${String(n).padStart(12, '0')}AAA`;

const list = (name: string, nillable: boolean) => ({
  name,
  type: 'picklist',
  createable: true,
  nillable,
  defaultedOnCreate: false,
  restrictedPicklist: true,
  picklistValues: ['Low', 'High', 'Top'].map((value) => ({ value, active: true })),
});
const describeTargetFields = async () =>
  targetWriteFieldsOf({
    name: 'Visit__c',
    createable: true,
    fields: [
      { name: 'Id', type: 'id', createable: false },
      { name: 'Name', type: 'string', createable: true, nillable: true, length: 80 },
      { name: 'RecordTypeId', type: 'reference', createable: true, nillable: true },
      list('Tier__c', true),
      list('Kind__c', false),
    ],
  });
/** The values the record type the target gives the visits takes in the field it requires. */
const TAKES = ['High', 'Low'];

const refusal = (statusCode: string, field: string): OperationOutcome => ({
  success: false,
  errors: [`${statusCode}: Not so`],
  errorDetails: [{ statusCode, message: 'Not so', fields: [field] }],
});

function visits() {
  const written: Record<string, unknown>[] = [];
  const reads = {
    recordTypePicklists: vi.fn(
      async () => new Map([['Kind__c', { values: TAKES, defaultValue: null }]]),
    ),
  };
  const unused = async (): Promise<never> => {
    throw new Error('not used');
  };
  const sync = new SyncOrchestrator({
    dataSync: new DataSync({
      describeTargetFields,
      refusalReads: reads,
      insert: async (_object, rows) =>
        rows.map((row): OperationOutcome => {
          const { Tier__c: tier, Kind__c: kind } = row;
          if (kind === undefined) return refusal('REQUIRED_FIELD_MISSING', 'Kind__c');
          for (const [field, value] of [
            ['Tier__c', tier],
            ['Kind__c', kind],
          ] as const) {
            if (value !== undefined && !TAKES.includes(String(value))) {
              return refusal('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST', field);
            }
          }
          written.push(row);
          return { id: fakeId(100 + written.length), success: true, errors: [] };
        }),
      upsert: unused,
      update: unused,
      delete: unused,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async () => [
      { Id: fakeId(1), Name: 'One', Tier__c: 'Gold', Kind__c: 'Odd' },
      { Id: fakeId(2), Name: 'Two', Tier__c: 'high', Kind__c: 'Low' },
    ],
    queryTarget: async () => [],
    describeTargetFields,
    findInTarget: async () => new Map<string, number>(),
    refusalReads: reads,
  });
  return { sync, written };
}

const CONFIG: SyncConfig = {
  id: 'visits',
  name: 'Visits',
  description: '',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    {
      objectApiName: 'Visit__c',
      operation: 'insert',
      externalIdField: '',
      batchSize: 200,
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
    },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-01T09:00:00.000Z',
} as SyncConfig;

describe('SyncOrchestrator, values the lists of the target do not hold', () => {
  it('says in the simulation, field by field, what the run writes in their place', async () => {
    const run = visits();
    const result = await run.sync.execute(CONFIG);
    const dry = await visits().sync.simulate(CONFIG);

    expect(run.written).toEqual([
      { Name: 'Two', Tier__c: 'High', Kind__c: 'Low' },
      { Name: 'One', Kind__c: 'High' },
    ]);
    expect(
      result.objectResults[0].writtenWithoutFields?.fields.map((f) => [
        f.field,
        f.replacedWith,
        f.firstOf,
      ]),
    ).toEqual([
      ['Tier__c', undefined, undefined],
      ['Kind__c', 'High', 'record-type'],
    ]);
    const [visit] = dry.objects;
    expect(visit).toMatchObject({ insert: 2, refused: 0 });
    expect(visit.notes.flatMap((note) => syncNoteWords(note) ?? [])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'syncNotes.notListed',
          params: { count: 1, field: 'Tier__c' },
        }),
        expect.objectContaining({
          key: 'syncNotes.notListedFirstOfType',
          params: { count: 1, field: 'Kind__c', value: 'High' },
        }),
      ]),
    );
  });
});
