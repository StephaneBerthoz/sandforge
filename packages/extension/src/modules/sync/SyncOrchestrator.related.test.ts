import { describe, it, expect } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { sourceReadWhere } from './SyncDelta.js';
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
  Account: [{ ...text('Id'), createable: false }, text('Name'), text('Industry')],
  Contact: [
    { ...text('Id'), createable: false },
    text('LastName'),
    { ...text('AccountId'), type: 'reference', ...{ referenceTo: ['Account'] } },
  ],
};
const describeTarget = async (name: string) =>
  targetWriteFieldsOf({ name, createable: true, updateable: true, fields: FIELDS[name] ?? [] });

const ACCOUNT = (n: number) => `001SR000000000${n}AAA`;
const CONTACT = (n: number) => `003SR000000000${n}AAA`;
const SOURCE: Readonly<Record<string, Row[]>> = {
  Account: [
    { Id: ACCOUNT(1), Name: 'Acme', Industry: 'Energy' },
    { Id: ACCOUNT(2), Name: 'Bolt', Industry: 'Media' },
  ],
  Contact: [
    { Id: CONTACT(1), LastName: 'Lee', AccountId: ACCOUNT(1) },
    { Id: CONTACT(2), LastName: 'Fay', AccountId: ACCOUNT(2) },
    { Id: CONTACT(3), LastName: 'Kim', AccountId: null },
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
