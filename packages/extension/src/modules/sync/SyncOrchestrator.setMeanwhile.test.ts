/**
 * What someone types in a record a Sync run wrote, before the run gives it
 * the lookup it left for later, through the real orchestrator and DataSync:
 * an account's parent, set once every account is in; its primary contact,
 * once the contacts are. The target dates each write, and refuses alone the
 * record changed after the date an update is held to.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { OrgClock } from '../../core/common/orgClock.js';
import { CHANGED_SINCE_REFUSAL } from '../../core/common/updateUnlessChanged.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import type { UpdateOptions } from './BulkDataWriter.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const RUN = fakeId('005', 1);
const COLLEAGUE = fakeId('005', 2);
/** The accounts and the contact a colleague picks: the target held them before. */
const PICKED = fakeId('001', 500);
const JANE = fakeId('003', 500);

const lookup = (name: string, at: string) => ({
  name,
  createable: true,
  updateable: true,
  type: 'reference',
  referenceTo: [at],
  nillable: true,
});
const DESCRIBES: Record<string, TargetWriteFields> = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    fields: [
      { name: 'Name', createable: true, updateable: true, type: 'string' },
      lookup('ParentId', 'Account'),
      lookup('Primary_Contact__c', 'Contact'),
    ],
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [
      { name: 'LastName', createable: true, updateable: true, type: 'string' },
      lookup('AccountId', 'Account'),
    ],
  }),
};

/** A target that dates what it is sent, as {@link RUN} writes it. */
function target(meanwhile: (object: string, org: ReturnType<typeof target>) => void) {
  const held = new Map<string, Record<string, unknown>>();
  let now = Date.parse('2026-12-01T09:00:00.000Z');
  let next = 900;
  const date = (): string => {
    now += 1_000;
    return new Date(now).toISOString().replace('Z', '+0000');
  };
  const reads: string[] = [];
  const org = {
    held,
    reads,
    /** What a colleague types, dated as it is saved. */
    edit: (name: string, values: Record<string, unknown>): void => {
      const record = [...held.values()].find((one) => (one.Name ?? one.LastName) === name);
      Object.assign(record ?? {}, values, {
        LastModifiedDate: date(),
        LastModifiedById: COLLEAGUE,
      });
    },
    named: (name: string) =>
      [...held.values()].find((one) => (one.Name ?? one.LastName) === name) ?? {},
    insert: async (
      object: string,
      records: Record<string, unknown>[],
    ): Promise<OperationOutcome[]> => {
      const outcomes = records.map((record) => {
        const id = fakeId(object === 'Account' ? '001' : '003', next++);
        const at = date();
        held.set(id, {
          Primary_Contact__c: null,
          ParentId: null,
          ...record,
          Id: id,
          CreatedDate: at,
          CreatedById: RUN,
          LastModifiedDate: at,
          LastModifiedById: RUN,
        });
        return { id, success: true, errors: [], created: true };
      });
      meanwhile(object, org);
      return outcomes;
    },
    update: async (
      _object: string,
      records: Record<string, unknown>[],
      options: UpdateOptions = {},
    ): Promise<OperationOutcome[]> =>
      records.map((record) => {
        const id = String(record.Id);
        const known = held.get(id);
        const since = options.condition?.unmodifiedSince ?? Infinity;
        if (Date.parse(String(known?.LastModifiedDate)) > since) {
          const { statusCode, message } = CHANGED_SINCE_REFUSAL;
          return { success: false, errors: [`${statusCode}: ${message}`] };
        }
        held.set(id, { ...known, ...record, LastModifiedDate: date(), LastModifiedById: RUN });
        return { id, success: true, errors: [] };
      }),
    query: async (soql: string): Promise<Record<string, unknown>[]> => {
      reads.push(soql);
      return [...held.values()]
        .filter(({ Id }) => soql.includes(`'${String(Id)}'`))
        .map((record) => ({ ...record }));
    },
    clock: new OrgClock({ serverTime: async () => new Date((now += 2_000)).toISOString() }),
  };
  return org;
}

const insertOf = (objectApiName: string, insertOrder: number): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
});

const configOf = (...objects: string[]): SyncConfig => ({
  id: 'cfg-meanwhile',
  name: 'Accounts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: objects.map(insertOf),
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
});

function run(
  org: ReturnType<typeof target>,
  source: Record<string, Record<string, unknown>[]>,
): ReturnType<SyncOrchestrator['execute']> {
  const unused = async (): Promise<OperationOutcome[]> => [];
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      insert: (object, records) => org.insert(object, records),
      update: (object, records, _size, options) => org.update(object, records, options),
      upsert: unused,
      delete: unused,
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) => source[objectApiName],
    queryTarget: async () => [],
    describeTargetFields,
    queryTargetRows: org.query,
    targetClock: org.clock,
    runningUser: async () => RUN,
  }).execute(configOf(...Object.keys(source)));
}

describe('a Sync whose records someone opens before it is through with them', () => {
  it('leaves the parent account a colleague picked, gives the others theirs, and names it', async () => {
    const org = target((_object, { edit }) => edit('Acme France', { ParentId: PICKED }));

    const result = await run(org, {
      Account: [
        { Id: fakeId('001', 1), Name: 'Acme', ParentId: null },
        { Id: fakeId('001', 2), Name: 'Acme France', ParentId: fakeId('001', 1) },
        { Id: fakeId('001', 3), Name: 'Acme Spain', ParentId: fakeId('001', 1) },
      ],
    });

    expect(org.named('Acme France').ParentId).toBe(PICKED);
    expect(org.named('Acme Spain').ParentId).toBe(org.named('Acme').Id);
    // One read before the one call, and nothing owed or refused for the one kept.
    expect(org.reads.filter((soql) => soql.includes('LastModifiedDate'))).toHaveLength(1);
    expect(result.status).toBe('success');
    expect(result.objectResults[0].lookupsLeftOut).toBeUndefined();
    expect(result.valuesSetSince).toEqual([
      {
        objectApiName: 'Account',
        field: 'ParentId',
        count: 1,
        recordIds: [org.named('Acme France').Id],
      },
    ]);
  });

  it('leaves the primary contact a colleague gave an account as the contacts went in', async () => {
    const org = target((object, { edit }) => {
      if (object === 'Contact') edit('Acme', { Primary_Contact__c: JANE });
    });

    const result = await run(org, {
      Account: [
        { Id: fakeId('001', 1), Name: 'Acme', Primary_Contact__c: fakeId('003', 1) },
        { Id: fakeId('001', 2), Name: 'Globex', Primary_Contact__c: fakeId('003', 2) },
      ],
      Contact: [
        { Id: fakeId('003', 1), LastName: 'Roe', AccountId: fakeId('001', 1) },
        { Id: fakeId('003', 2), LastName: 'Doe', AccountId: fakeId('001', 2) },
      ],
    });

    expect(org.named('Acme').Primary_Contact__c).toBe(JANE);
    expect(org.named('Globex').Primary_Contact__c).toBe(org.named('Doe').Id);
    expect(result.objectResults[0].lookupsSetAfter).toEqual({
      records: 1,
      fields: ['Primary_Contact__c'],
      after: ['Contact'],
    });
    expect(result.valuesSetSince).toEqual([
      expect.objectContaining({ objectApiName: 'Account', field: 'Primary_Contact__c', count: 1 }),
    ]);
  });

  it('says nothing, and gives every lookup, where nobody touched its records', async () => {
    const org = target(() => undefined);

    const result = await run(org, {
      Account: [
        { Id: fakeId('001', 1), Name: 'Acme', ParentId: null },
        { Id: fakeId('001', 2), Name: 'Acme France', ParentId: fakeId('001', 1) },
      ],
    });

    expect(org.named('Acme France').ParentId).toBe(org.named('Acme').Id);
    expect(result).not.toHaveProperty('valuesSetSince');
  });
});
