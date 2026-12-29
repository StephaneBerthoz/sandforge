import { describe, it, expect } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { sourceReadWhere, type SyncDeltaReads } from './SyncDelta.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';

/*
 * The accounts of one industry with their contacts, of an org that holds
 * others: SFDMU copies the contacts of those accounts (`master: false`),
 * where a run read every contact of the org.
 */

type Row = Record<string, unknown>;

const text = (name: string) => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
  filterable: true,
});
const FIELDS: Readonly<Record<string, Array<ReturnType<typeof text>>>> = {
  Account: [
    { ...text('Id'), createable: false },
    { ...text('IsDeleted'), createable: false, updateable: false },
    text('Name'),
    text('Industry'),
    { ...text('Key__c'), ...{ externalId: true } },
  ],
  Contact: [
    { ...text('Id'), createable: false },
    text('LastName'),
    { ...text('Key__c'), ...{ externalId: true } },
    { ...text('AccountId'), type: 'reference', ...{ referenceTo: ['Account'] } },
  ],
};
const describeTarget = async (name: string) =>
  targetWriteFieldsOf({ name, createable: true, updateable: true, fields: FIELDS[name] ?? [] });

const ACCOUNT = (n: number) => `001SR000000000${n}AAA`;
const CONTACT = (n: number) => `003SR000000000${n}AAA`;
const SOURCE: Readonly<Record<string, Row[]>> = {
  Account: [
    { Id: ACCOUNT(1), Name: 'Acme', Industry: 'Energy', Key__c: 'A-7' },
    { Id: ACCOUNT(2), Name: 'Bolt', Industry: 'Media', Key__c: 'A-8' },
  ],
  Contact: [
    { Id: CONTACT(1), LastName: 'Lee', AccountId: ACCOUNT(1), Key__c: 'C-1' },
    { Id: CONTACT(2), LastName: 'Fay', AccountId: ACCOUNT(2), Key__c: 'C-2' },
    { Id: CONTACT(3), LastName: 'Kim', AccountId: null, Key__c: 'C-3' },
  ],
};

/** The rows of an object under a filter of `=` and `IN` clauses joined by AND. */
function under(name: string, where = ''): Row[] {
  const lists = [...where.matchAll(/(\w+) IN \(([^)]*)\)/g)];
  const equals = [...where.matchAll(/(\w+) = '([^']*)'/g)];
  return (SOURCE[name] ?? [])
    .filter((row) => lists.every(([, field, list]) => list.includes(`'${String(row[field])}'`)))
    .filter((row) => equals.every(([, field, value]) => row[field] === value))
    .map((row) => ({ ...row }));
}

const object = (
  objectApiName: string,
  extra: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...extra,
});

const config: SyncConfig = {
  id: 'config-related',
  name: 'Energy accounts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    object('Account', { where: "Industry = 'Energy'" }),
    object('Contact', { relatedOnly: true, insertOrder: 1 }),
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  keepContactPoints: true,
};

function run(extra: Partial<SyncOrchestratorDeps> = {}) {
  const written: Array<[string, unknown]> = [];
  const insert = async (name: string, rows: Row[]): Promise<OperationOutcome[]> =>
    rows.map((row) => {
      written.push([name, row.Name ?? row.LastName]);
      return { id: `001TG000000000${written.length}AAA`, success: true, errors: [] };
    });
  const refuse = async (): Promise<OperationOutcome[]> => {
    throw new Error('nothing but an insert is asked of the target');
  };
  const orchestrator = new SyncOrchestrator({
    dataSync: new DataSync({
      insert,
      update: refuse,
      upsert: refuse,
      delete: refuse,
      describeTargetFields: describeTarget,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, o, read) =>
      under(o.objectApiName, sourceReadWhere(o.where, read?.changedSince, read?.among)),
    queryTarget: async () => [],
    findInTarget: async () => new Map<string, number>(),
    describeTargetFields: describeTarget,
    sourceFields: async (name) => ({ fields: FIELDS[name] ?? [] }),
    readSourceRows: async (soql) => {
      const [, name, where] = /FROM (\w+)(?: WHERE (.+))?$/.exec(soql) ?? [];
      return under(name, where);
    },
    ...extra,
  });
  return { orchestrator, written };
}

describe('a sync that reads an object for its related records alone', () => {
  it('writes the contacts of the accounts its filter chose, and none of the others', async () => {
    const { orchestrator, written } = run();

    const result = await orchestrator.execute(config);

    expect(written).toEqual([
      ['Account', 'Acme'],
      ['Contact', 'Lee'],
    ]);
    expect(result.related).toEqual([{ objectApiName: 'Contact', records: 1 }]);
    expect(result.status).toBe('success');
  });

  it('simulates the same records, and says how many', async () => {
    const { orchestrator, written } = run();

    const simulation = await orchestrator.simulate(config);

    expect(simulation.objects.map((o) => [o.objectApiName, o.read, o.insert])).toEqual([
      ['Account', 1, 1],
      ['Contact', 1, 1],
    ]);
    expect(simulation.related).toEqual([{ objectApiName: 'Contact', records: 1 }]);
    expect(written).toEqual([]);
  });

  it('writes nothing when the related records cannot be told, and says why', async () => {
    const readSourceRows = async (): Promise<Row[]> => {
      throw new Error('QUERY_TIMEOUT');
    };
    const { orchestrator, written } = run({ readSourceRows });

    await expect(orchestrator.execute(config)).rejects.toThrow('so nothing was written');
    expect(written).toEqual([]);
    const simulation = await orchestrator.simulate(config);
    expect(simulation.error).toContain('QUERY_TIMEOUT');
    expect(simulation.objects).toEqual([]);
  });
});

/*
 * The same accounts and contacts, their runs after the first carrying what the
 * source deleted: a contact of another industry's account, which no run read,
 * was deleted in the target with those of the accounts covered.
 */
describe('a delta sync that reads an object for its related records alone, carrying deletions', () => {
  const GONE_ACCOUNT = (n: number) => `001SR000000008${n}AAA`;
  const deltaConfig: SyncConfig = {
    ...config,
    mode: 'delta',
    propagateDeletes: true,
    objects: config.objects.map((o) => ({
      ...o,
      operation: 'upsert',
      externalIdField: 'Key__c',
    })),
  };
  /** A contact the source deleted, under an account. */
  const gone = (n: number, account: string | null): Row => ({
    Id: CONTACT(n),
    Key__c: `C-${n}`,
    AccountId: account,
  });
  const NOT_RELATED =
    '1 record(s) deleted in the source are related to none of the records this run reads, and no ' +
    'earlier run of this configuration copied them: what the target holds under their Key__c ' +
    'was kept.';

  /** The run over a recycle bin, the target holding a record under every key asked. */
  function deltaRun(
    bin: Readonly<Record<string, Row[]>>,
    { copied = [], unread }: { copied?: string[]; unread?: string } = {},
  ) {
    const deleted: string[] = [];
    const deltaReads: SyncDeltaReads = {
      latestModstamp: async () => '2026-10-14T09:00:00.000Z',
      // A field not asked for is not answered, as in an org.
      deletedRows: async (name, fields, where) => {
        if (name === unread) throw new Error('QUERY_TIMEOUT');
        const rows = (bin[name] ?? []).filter(
          (row) => !where.includes("Industry = 'Energy'") || row.Industry === 'Energy',
        );
        return {
          records: rows.map((row) =>
            Object.fromEntries(['Id', ...fields].map((field) => [field, row[field]])),
          ),
          truncated: false,
        };
      },
      heldInSource: async () => new Set(),
      targetIdsByKey: async (_name, _field, keys) =>
        new Map(keys.map((key) => [String(key).toLowerCase(), [`copy of ${String(key)}`]])),
    };
    const { orchestrator } = run({
      // Nothing hangs from what goes.
      queryTargetRows: async () => [],
      dataSync: new DataSync({
        insert: async () => [],
        update: async () => [],
        upsert: async (_name, _key, rows) =>
          rows.map((_row, n) => ({ id: `001TG000000000${n}AAA`, success: true, errors: [] })),
        delete: async (_name, ids) => {
          deleted.push(...ids);
          return ids.map((id) => ({ id, success: true, errors: [] }));
        },
        describeTargetFields: describeTarget,
      }),
      deltaReads,
      deltaStore: {
        load: () => ({
          kind: 'stored',
          state: {
            version: 1,
            entries: ['Account', 'Contact'].map((objectApiName) => ({
              sourceOrgId: 'src-org',
              targetOrgId: 'tgt-org',
              objectApiName,
              watermark: '2026-10-13T09:00:00.000Z',
              fingerprint: 'f'.repeat(64),
              recordedAt: '2026-10-13T09:00:00.000Z',
            })),
          },
        }),
        record: () => undefined,
      },
      idMap: {
        load: async () => new Map(copied.map((id) => [id.slice(0, 15), '003TG0000000001AAA'])),
        record: async () => undefined,
      },
    });
    return { orchestrator, deleted };
  }

  it('deletes the copy of a contact of an account it covers, and leaves that of another industry', async () => {
    const bin = { Contact: [gone(8, ACCOUNT(1)), gone(9, ACCOUNT(2))] };
    const { orchestrator, deleted } = deltaRun(bin);

    const result = await orchestrator.execute(deltaConfig);

    expect(deleted).toEqual(['copy of C-8']);
    const contacts = result.objectResults.find((o) => o.objectApiName === 'Contact');
    expect(contacts?.delta).toMatchObject({ deletionsChecked: true, deleted: 1 });
    expect(contacts?.errors).toEqual([NOT_RELATED]);
    // Nothing is left to look for: the next run starts past them.
    expect(contacts?.delta?.recorded).toBe('2026-10-14T09:00:00.000Z');
    expect(result.status).toBe('success');
  });

  it('simulates the same deletions', async () => {
    const bin = { Contact: [gone(8, ACCOUNT(1)), gone(9, ACCOUNT(2))] };
    const { orchestrator, deleted } = deltaRun(bin);

    const simulation = await orchestrator.simulate(deltaConfig);

    const contacts = simulation.objects.find((o) => o.objectApiName === 'Contact');
    expect(contacts?.delete).toBe(1);
    expect(contacts?.notes).toContain(NOT_RELATED);
    expect(deleted).toEqual([]);
  });

  it('deletes the copy an earlier run made of a contact whose account the filter covers no longer', async () => {
    const { orchestrator, deleted } = deltaRun(
      { Contact: [gone(9, ACCOUNT(2))] },
      { copied: [CONTACT(9)] },
    );

    const result = await orchestrator.execute(deltaConfig);

    expect(deleted).toEqual(['copy of C-9']);
    expect(result.status).toBe('success');
  });

  it('deletes with an account its contacts, deleted with it in the source, and not those of another', async () => {
    const { orchestrator, deleted } = deltaRun({
      Account: [
        { Id: GONE_ACCOUNT(1), Key__c: 'A-1', Industry: 'Energy' },
        { Id: GONE_ACCOUNT(2), Key__c: 'A-2', Industry: 'Media' },
      ],
      Contact: [gone(6, GONE_ACCOUNT(1)), gone(7, GONE_ACCOUNT(2))],
    });

    const result = await orchestrator.execute(deltaConfig);

    expect(deleted).toEqual(['copy of C-6', 'copy of A-1']);
    expect(result.status).toBe('success');
  });

  it('deletes no contact when what the source deleted of the accounts cannot be read, and says so', async () => {
    const { orchestrator, deleted } = deltaRun(
      { Contact: [gone(8, ACCOUNT(1)), gone(6, GONE_ACCOUNT(1))] },
      { unread: 'Account' },
    );

    const result = await orchestrator.execute(deltaConfig);

    expect(deleted).toEqual([]);
    const contacts = result.objectResults.find((o) => o.objectApiName === 'Contact');
    expect(contacts?.delta?.deletionError).toContain('so none was carried');
    expect(contacts?.delta?.recorded).toBeUndefined();
    expect(result.status).toBe('partial');
  });
});
