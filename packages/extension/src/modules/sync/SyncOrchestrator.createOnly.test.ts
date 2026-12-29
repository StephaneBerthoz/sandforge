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

/*
 * The same line held under another opportunity than the source's: written,
 * and left where it is, since no write moves it. Seen on a real org with the
 * details of a master that may not change: 948 of 949 stood under another
 * account, and the run said success and nothing else.
 */
describe('a record the target holds with another value in one of them', () => {
  const OPPORTUNITY = targetWriteFieldsOf({
    name: 'Opportunity',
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
      { name: 'Name', type: 'string', createable: true, updateable: true },
    ],
  });
  /** What the source calls `n`, and the copy the target holds of it. */
  const opportunity = (n: number): Row => ({
    Id: fakeId('006', n),
    Ext_Id__c: `O-${n}`,
    Name: `Deal ${n}`,
  });
  const copyOf = (n: number): string => fakeId('006', 500 + n);

  /** A target of two opportunities and lines under the first, answering the SOQL it is asked. */
  function targetOrg(held: Record<string, Row[]>) {
    const asked: string[] = [];
    const query = async (soql: string): Promise<Row[]> => {
      asked.push(soql);
      const [, columns, object, field, list] =
        /^SELECT (.+) FROM (\w+) WHERE (\w+) IN \((.+)\)$/.exec(soql) ?? [];
      const keys = new Set((list ?? '').split(', ').map((key) => key.replaceAll("'", '')));
      return (held[object] ?? [])
        .filter((row) => keys.has(String(row[field])))
        .map((row) => Object.fromEntries(columns.split(', ').map((name) => [name, row[name]])));
    };
    const refused = (row: Row, found: Row): OperationOutcome | undefined => {
      const fields = CREATE_ONLY.filter((name) => name in row && row[name] !== found[name]);
      if (fields.length === 0) return undefined;
      const message = `Unable to create/update fields: ${fields.join(', ')}.`;
      return {
        success: false,
        errors: [`INVALID_FIELD_FOR_INSERT_UPDATE: ${message}`],
        errorDetails: [{ statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE', message, fields }],
      };
    };
    const written = (found: Row | undefined, row: Row): OperationOutcome => {
      if (!found) return { success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
      const refusal = refused(row, found);
      if (refusal) return refusal;
      Object.assign(found, row);
      return { id: String(found.Id), success: true, errors: [], created: false };
    };
    return {
      asked,
      query,
      upsert: async (object: string, key: string, rows: Row[]) =>
        rows.map((row) =>
          written(
            (held[object] ?? []).find((one) => one[key] === row[key]),
            row,
          ),
        ),
      update: async (object: string, rows: Row[]) =>
        rows.map((row) =>
          written(
            (held[object] ?? []).find((one) => one.Id === row.Id),
            row,
          ),
        ),
    };
  }

  const describeTarget = async (object: string) => (object === 'Opportunity' ? OPPORTUNITY : LINE);

  function runOn(target: ReturnType<typeof targetOrg>, source: Record<string, Row[]>) {
    return new SyncOrchestrator({
      dataSync: new DataSync({
        insert: vi.fn(),
        update: target.update,
        upsert: target.upsert,
        delete: vi.fn(),
        describeTargetFields: describeTarget,
      }),
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      querySource: async (_org, object) =>
        (source[object.objectApiName] ?? []).map((row) => ({ ...row })),
      queryTarget: async () => [],
      describeTargetFields: describeTarget,
      queryTargetRows: target.query,
      findInTarget: async (_org, object, field, keys) => {
        const rows = await target.query(
          `SELECT ${field} FROM ${object.objectApiName} WHERE ${field} IN (${keys.join(', ')})`,
        );
        return new Map(rows.map((row) => [String(row[field]).toLowerCase(), 1]));
      },
    });
  }

  const both = (overrides: Partial<SyncObjectConfig> = {}): SyncConfig => {
    const config = lines(overrides);
    const [detail] = config.objects;
    return {
      ...config,
      objects: [
        {
          ...detail,
          operation: 'upsert',
          externalIdField: 'Ext_Id__c',
          matchKey: undefined,
          objectApiName: 'Opportunity',
        },
        { ...detail, insertOrder: 1 },
      ],
    };
  };

  const source = {
    Opportunity: [opportunity(1), opportunity(2)],
    OpportunityLineItem: [
      { ...line('L-1', 7), OpportunityId: fakeId('006', 1) },
      { ...line('L-2', 7), OpportunityId: fakeId('006', 2) },
      { ...line('L-3', 7), OpportunityId: fakeId('006', 2) },
    ],
  };
  /** Its opportunities by key, and its three lines, the first where the source has it. */
  const held = (): Record<string, Row[]> => ({
    Opportunity: [1, 2].map((n) => ({ ...opportunity(n), Id: copyOf(n) })),
    OpportunityLineItem: ['L-1', 'L-2', 'L-3'].map((key, at) => ({
      ...line(key, 1),
      Id: fakeId('00k', 700 + at),
      OpportunityId: copyOf(1),
    })),
  });
  const kept = { records: 2, fields: ['OpportunityId'] };

  it('is counted by an upsert that leaves it there, and by its simulation', async () => {
    const target = targetOrg(held());

    const simulated = await runOn(target, source).simulate(both());
    const result = await runOn(target, source).execute(both());

    expect(result.status).toBe('success');
    expect(result.objectResults[1]).toMatchObject({ success: 3, errors: [], createOnlyKept: kept });
    expect(result.objectResults[0]).not.toHaveProperty('createOnlyKept');
    expect(simulated.objects[1]).toMatchObject({ update: 3, createOnlyKept: kept });
    expect(simulated.objects[0]).not.toHaveProperty('createOnlyKept');
  });

  it('is counted by an update by id, whose lookups name the same records in both orgs', async () => {
    const own = held();
    // A sandbox of the source: its records under the source's ids.
    own.Opportunity = [opportunity(1), opportunity(2)];
    own.OpportunityLineItem = source.OpportunityLineItem.map((row) => ({
      ...row,
      OpportunityId: fakeId('006', 1),
    }));
    const target = targetOrg(own);
    const update = lines({ operation: 'update', externalIdField: undefined });

    const simulated = await runOn(target, source).simulate(update);
    const result = await runOn(target, source).execute(update);

    expect(result.objectResults[0]).toMatchObject({ success: 3, errors: [], createOnlyKept: kept });
    expect(simulated.objects[0]).toMatchObject({ update: 3, createOnlyKept: kept });
  });

  it('is counted of an object matched on fields', async () => {
    const target = targetOrg(held());
    const config = both({ externalIdField: undefined, matchKey: ['Ext_Id__c'] });

    const simulated = await runOn(target, source).simulate(config);
    const result = await runOn(target, source).execute(config);

    expect(result.objectResults[1]).toMatchObject({ success: 3, errors: [], createOnlyKept: kept });
    expect(simulated.objects[1]).toMatchObject({ update: 3, createOnlyKept: kept });
  });

  it('says a target that could not be read for them, whatever it holds', async () => {
    const target = targetOrg(held());
    const run = runOn(
      {
        ...target,
        query: async (soql) => {
          if (soql.includes('PricebookEntryId')) throw new Error('QUERY_TIMEOUT');
          return target.query(soql);
        },
      },
      source,
    );

    const result = await run.execute(both());

    expect(result.status).toBe('success');
    expect(result.objectResults[1].createOnlyKept).toEqual({
      records: 2,
      fields: ['OpportunityId', 'PricebookEntryId'],
      unread: 'QUERY_TIMEOUT',
    });
  });
});
