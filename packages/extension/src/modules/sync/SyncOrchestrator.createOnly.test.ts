import { describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/*
 * A line of an opportunity names its opportunity and its price once, as it is
 * created: the describe says both createable and not updateable, and an org
 * refuses a record it already holds that carries one of them, even at the
 * value it has (a REST PATCH of a price with its own Product2Id was refused
 * so). The fake org refuses as it does, whichever call names them.
 */

type Row = Record<string, unknown>;

const CREATE_ONLY = ['OpportunityId', 'PricebookEntryId'];

const LINE = targetWriteFieldsOf({
  name: 'OpportunityLineItem',
  createable: true,
  updateable: true,
  fields: [
    { name: 'Id', type: 'id', createable: false, updateable: false, idLookup: true },
    {
      name: 'Ext_Id__c',
      type: 'string',
      createable: true,
      updateable: true,
      externalId: true,
      idLookup: true,
    },
    { name: 'Quantity', type: 'double', createable: true, updateable: true },
    { name: 'OpportunityId', type: 'reference', createable: true, updateable: false },
    { name: 'PricebookEntryId', type: 'reference', createable: true, updateable: false },
  ],
});

/** The target's lines, by key, and every row it was sent. */
function lineOrg() {
  const held = new Map<string, Row>();
  const sent: Row[] = [];
  const refusal = (row: Row): OperationOutcome | undefined => {
    const fields = CREATE_ONLY.filter((field) => field in row);
    if (fields.length === 0) return undefined;
    const message = `Unable to create/update fields: ${fields.join(', ')}.`;
    return {
      success: false,
      errors: [`INVALID_FIELD_FOR_INSERT_UPDATE: ${message}`],
      errorDetails: [{ statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE', message, fields }],
    };
  };
  const upsert = async (_object: string, key: string, rows: Row[]): Promise<OperationOutcome[]> =>
    rows.map((row) => {
      sent.push({ ...row });
      const found = [...held.values()].find((line) => line[key] === row[key]);
      if (!found) {
        const id = fakeId('00k', 901 + held.size);
        held.set(id, { ...row, Id: id });
        return { id, success: true, errors: [], created: true };
      }
      const refused = refusal(row);
      if (refused) return refused;
      Object.assign(found, row);
      return { id: String(found.Id), success: true, errors: [], created: false };
    });
  const update = async (_object: string, rows: Row[]): Promise<OperationOutcome[]> =>
    rows.map((row) => {
      sent.push({ ...row });
      return refusal(row) ?? { id: String(row.Id), success: true, errors: [] };
    });
  return { held, sent, upsert, update };
}

const line = (key: string, quantity: number): Row => ({
  Id: fakeId('00k', Number(key.slice(2))),
  Ext_Id__c: key,
  Quantity: quantity,
  OpportunityId: fakeId('006', 1),
  PricebookEntryId: fakeId('01u', 1),
});

const lines = (overrides: Partial<SyncObjectConfig> = {}): SyncConfig => ({
  id: 'cfg-lines',
  name: 'Lines',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  objects: [
    {
      objectApiName: 'OpportunityLineItem',
      operation: 'upsert',
      externalIdField: 'Ext_Id__c',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      batchSize: 200,
      insertOrder: 0,
      ...overrides,
    },
  ],
});

function orchestrator(org: ReturnType<typeof lineOrg>, source: Row[]): SyncOrchestrator {
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: vi.fn(),
      update: org.update,
      upsert: org.upsert,
      delete: vi.fn(),
      describeTargetFields: async () => LINE,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async () => source.map((row) => ({ ...row })),
    queryTarget: async () => [],
    describeTargetFields: async () => LINE,
  });
}

describe('fields the target takes only as a record is created', () => {
  it('an upsert run again updates the lines it finds without them, and creates the new one with them', async () => {
    const org = lineOrg();
    await orchestrator(org, [line('L-1', 1)]).execute(lines());

    const again = await orchestrator(org, [line('L-1', 2), line('L-2', 5)]).execute(lines());

    expect(again.status).toBe('success');
    expect(again.objectResults[0]).toMatchObject({
      success: 2,
      failed: 0,
      errors: [],
      upsertSplit: { created: 1, updated: 1 },
    });
    expect([...org.held.values()]).toEqual([
      expect.objectContaining({ Ext_Id__c: 'L-1', Quantity: 2, OpportunityId: fakeId('006', 1) }),
      expect.objectContaining({ Ext_Id__c: 'L-2', Quantity: 5, OpportunityId: fakeId('006', 1) }),
    ]);
  });

  it('an update by id never sends them', async () => {
    const org = lineOrg();

    const result = await orchestrator(org, [line('L-1', 2)]).execute(
      lines({ operation: 'update', externalIdField: undefined }),
    );

    expect(result.status).toBe('success');
    expect(org.sent).toEqual([{ Id: fakeId('00k', 1), Ext_Id__c: 'L-1', Quantity: 2 }]);
  });

  it('a line refused for another field under the same code keeps the refusal of the target', async () => {
    const org = lineOrg();
    await orchestrator(org, [line('L-1', 1)]).execute(lines());
    const refusing: typeof org = {
      ...org,
      upsert: async (_object, _key, rows) =>
        rows.map(() => ({
          success: false,
          errors: ['INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: Quantity.'],
        })),
    };

    const again = await orchestrator(refusing, [line('L-1', 2)]).execute(lines());

    expect(again.status).toBe('failure');
    expect(again.objectResults[0].errors).toEqual([
      'INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: Quantity.',
    ]);
  });
});
