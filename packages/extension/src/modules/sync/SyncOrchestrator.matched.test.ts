import { describe, it, expect, vi } from 'vitest';
import type { SyncConfig, SyncMatchedObject, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import type { SyncLinkPair } from './SyncIdMap.js';

/*
 * Sites that hang from regions and belong to users both orgs hold under ids of
 * their own: SFDMU reads the regions and the users (`Readonly`), and points
 * each site at the target's. The fake target refuses a lookup at an id it has
 * not issued, as the org does.
 */

const text = (name: string) => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
  filterable: true,
});
const lookup = (name: string, referenceTo: string[]) => ({
  ...text(name),
  type: 'reference',
  referenceTo,
});
const id = { ...text('Id'), type: 'id', createable: false, updateable: false };

const FIELDS: Readonly<Record<string, Array<ReturnType<typeof text>>>> = {
  Site__c: [id, text('Name'), lookup('Region__c', ['Region__c']), lookup('OwnerId', ['User'])],
  Region__c: [id, text('Name'), text('Code__c'), lookup('Country__c', ['Country__c'])],
  Country__c: [id, text('Iso__c')],
  // No one may write a user here, nor any user's Name.
  User: [id, { ...text('Name'), createable: false }, { ...text('Username'), createable: false }],
};

const describeTarget = async (objectApiName: string) =>
  targetWriteFieldsOf({
    name: objectApiName,
    createable: objectApiName !== 'User',
    updateable: objectApiName !== 'User',
    fields: FIELDS[objectApiName] ?? [],
  });

const SITE = (n: number) => `a01SR000000000${n}AAA`;
const SR = (n: number) => `a02SR000000000${n}AAA`;
const TR = (n: number) => `a02TG000000000${n}AAA`;
const SU = (n: number) => `005SR000000000${n}AAA`;
const TU = (n: number) => `005TG000000000${n}AAA`;

type Row = Record<string, unknown>;

/** An org that answers `SELECT … FROM … [WHERE <field> IN (…) AND …]`, its WHERE's other clauses taken as true. */
function orgOf(records: Record<string, Row[]>) {
  const statements: string[] = [];
  const rows = vi.fn(async (soql: string): Promise<Row[]> => {
    statements.push(soql);
    const [, select, object, where = ''] =
      /^SELECT (.+) FROM (\w+)(?: WHERE (.+))?$/.exec(soql) ?? [];
    if (!object) throw new Error(`unread statement ${soql}`);
    for (const column of select.split(', ')) {
      if (column.includes('.') || (FIELDS[object] ?? []).some((f) => f.name === column)) continue;
      throw new Error(`INVALID_FIELD: No such column '${column}' on entity '${object}'`);
    }
    const lists = [...where.matchAll(/([\w.]+) IN \(([^)]*)\)/g)].map(([, path, list]) => ({
      path: path.split('.'),
      values: new Set([...list.matchAll(/'([^']*)'/g)].map(([, value]) => value.toLowerCase())),
    }));
    return (records[object] ?? []).filter((record) =>
      lists.every(({ path, values }) => {
        const held = path.reduce<unknown>((at, step) => (at as Row | undefined)?.[step], record);
        return values.has(String(held).toLowerCase());
      }),
    );
  });
  return { rows, statements };
}

function orgs() {
  const source = {
    Site__c: [
      { Id: SITE(1), Name: 'Lyon', Region__c: SR(1), OwnerId: SU(1) },
      { Id: SITE(2), Name: 'Lille', Region__c: SR(2), OwnerId: SU(1) },
      { Id: SITE(3), Name: 'Metz', Region__c: SR(3), OwnerId: SU(2) },
    ],
    Region__c: [
      { Id: SR(1), Name: 'South', Code__c: 'S-1', Country__c: null, Country__r: { Iso__c: 'FR' } },
      { Id: SR(2), Name: 'North', Code__c: 'N-1', Country__c: null, Country__r: { Iso__c: 'FR' } },
      { Id: SR(3), Name: 'East', Code__c: 'E-1', Country__c: null, Country__r: { Iso__c: 'FR' } },
      { Id: SR(9), Name: 'Unused', Code__c: 'U-1' },
    ],
    User: [
      { Id: SU(1), Name: 'Ann Lee', Username: 'ann@example.test' },
      { Id: SU(2), Name: 'Bo Fay', Username: 'bo@example.test' },
    ],
  };
  const target = {
    Region__c: [
      { Id: TR(1), Name: 'south', Code__c: 'S-1', Country__r: { Iso__c: 'FR' } },
      // Two of the same name, and none of the third.
      { Id: TR(2), Name: 'North', Code__c: 'N-1', Country__r: { Iso__c: 'FR' } },
      { Id: TR(3), Name: 'North', Code__c: 'N-9', Country__r: { Iso__c: 'BE' } },
    ],
    User: [{ Id: TU(1), Name: 'Ann Lee', Username: 'ann@example.test' }],
  };
  return { source, target };
}

const site: SyncObjectConfig = {
  objectApiName: 'Site__c',
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
};

function configOf(matched: SyncMatchedObject[]): SyncConfig {
  return {
    id: 'config-matched',
    name: 'Sites',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [site],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    keepContactPoints: true,
    matched,
  };
}

function run(held = orgs(), extra: Partial<SyncOrchestratorDeps> = {}) {
  const from = orgOf(held.source);
  const to = orgOf(held.target);
  const issued = new Set(
    Object.values(held.target)
      .flat()
      .map((row) => String(row.Id)),
  );
  const written: Array<{ object: string; row: Row }> = [];
  let next = 1;
  const insert = async (object: string, rows: Row[]): Promise<OperationOutcome[]> =>
    rows.map((row) => {
      const foreign = Object.entries(row).find(
        ([, value]) => /^[a-zA-Z0-9]{18}$/.test(String(value)) && !issued.has(String(value)),
      );
      if (foreign) {
        return {
          success: false,
          errors: [`INVALID_CROSS_REFERENCE_KEY: invalid cross reference id: [${foreign[0]}]`],
        };
      }
      written.push({ object, row });
      return { id: `a01TG000000000${next++}AAA`, success: true, errors: [] };
    });
  const refuse = async (): Promise<OperationOutcome[]> => {
    throw new Error('nothing but an insert of the sites is asked of the target');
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
    querySource: async (_org, { objectApiName }) =>
      (held.source[objectApiName as 'Site__c'] ?? []).map((row) => ({ ...row })),
    queryTarget: async () => [],
    findInTarget: async () => new Map<string, number>(),
    describeTargetFields: describeTarget,
    sourceFields: async (name) => ({ fields: FIELDS[name] ?? [] }),
    readSourceRows: from.rows,
    queryTargetRows: to.rows,
    ...extra,
  });
  return { orchestrator, written, from, to };
}

const REGION: SyncMatchedObject = { objectApiName: 'Region__c', matchKey: ['Code__c'] };
const USER: SyncMatchedObject = { objectApiName: 'User', matchKey: ['Username'] };

describe('a sync that matches objects it never writes', () => {
  it('points each lookup at the record the target holds by the key, and writes nothing of the object', async () => {
    const { orchestrator, written, from } = run();

    const result = await orchestrator.execute(configOf([REGION, USER]));

    expect(
      written.map(({ object, row }) => [object, row.Name, row.Region__c, row.OwnerId]),
    ).toEqual([
      ['Site__c', 'Lyon', TR(1), TU(1)],
      ['Site__c', 'Lille', TR(2), TU(1)],
      // Its region and its owner are not in the target: written without them.
      ['Site__c', 'Metz', undefined, undefined],
    ]);
    expect(result.matched).toEqual([
      {
        objectApiName: 'Region__c',
        matchKey: ['Code__c'],
        named: 3,
        found: 2,
        notFound: 1,
        ambiguous: 0,
        empty: 0,
      },
      {
        objectApiName: 'User',
        matchKey: ['Username'],
        named: 2,
        found: 1,
        notFound: 1,
        ambiguous: 0,
        empty: 0,
      },
    ]);
    expect(result.objectResults.map(({ objectApiName }) => objectApiName)).toEqual(['Site__c']);
    // The key of the records named alone is read, not the whole object.
    const regions = from.statements.filter((soql) => soql.includes('FROM Region__c'));
    expect(regions).toHaveLength(1);
    expect(regions[0]).not.toContain(SR(9));
  });

  it('finds a record by a parent’s field, or by a name no one may write', async () => {
    const { orchestrator, written } = run();

    const result = await orchestrator.execute(
      configOf([
        { objectApiName: 'Region__c', matchKey: ['Name', 'Country__r.Iso__c'] },
        { objectApiName: 'User', matchKey: ['Name'] },
      ]),
    );

    expect(written.map(({ row }) => [row.Region__c, row.OwnerId])).toEqual([
      [TR(1), TU(1)],
      // Two regions of that name; one of that country.
      [TR(2), TU(1)],
      [undefined, undefined],
    ]);
    expect(result.matched?.map(({ found, notFound }) => [found, notFound])).toEqual([
      [2, 1],
      [1, 1],
    ]);
  });

  it('leaves a lookup whose record the target holds twice, and counts it', async () => {
    const { orchestrator, written } = run();

    const result = await orchestrator.execute(
      configOf([{ objectApiName: 'Region__c', matchKey: ['Name'] }, USER]),
    );

    expect(result.matched?.[0]).toMatchObject({ named: 3, found: 1, notFound: 1, ambiguous: 1 });
    expect(written.map(({ row }) => row.Region__c)).toEqual([TR(1), undefined, undefined]);
  });

  it('says the same in a simulation, which writes nothing', async () => {
    const { orchestrator, written } = run();

    const simulated = await orchestrator.simulate(configOf([REGION, USER]));

    expect(simulated.error).toBeUndefined();
    expect(simulated.matched?.map(({ objectApiName, found }) => [objectApiName, found])).toEqual([
      ['Region__c', 2],
      ['User', 1],
    ]);
    expect(written).toEqual([]);
  });

  it('writes nothing when a read of them fails, or a key names no field of the target', async () => {
    const failing = run(orgs(), {
      queryTargetRows: async () => {
        throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
      },
    });
    await expect(failing.orchestrator.execute(configOf([REGION]))).rejects.toThrow(
      /Region__c records .* could not be matched in the target \(QUERY_TIMEOUT.*nothing was written/,
    );
    expect(failing.written).toEqual([]);

    const unknown = run();
    const simulated = await unknown.orchestrator.simulate(
      configOf([{ objectApiName: 'Region__c', matchKey: ['Zone__c'] }]),
    );
    expect(simulated.error).toMatch(/Region__c is matched on Zone__c, which is not in the target/);
    await expect(
      unknown.orchestrator.execute(
        configOf([{ objectApiName: 'Region__c', matchKey: ['Zone__c'] }]),
      ),
    ).rejects.toThrow(/Match it on another field/);
    expect(unknown.written).toEqual([]);
  });

  it('runs when nothing names an object, whatever its key', async () => {
    const held = orgs();
    for (const row of held.source.Site__c as Row[]) row.Region__c = null;
    const { orchestrator, written } = run(held);

    const result = await orchestrator.execute(
      configOf([{ objectApiName: 'Region__c', matchKey: ['Zone__c'] }, USER]),
    );

    expect(result.status).toBe('success');
    expect(written).toHaveLength(3);
    expect(result.matched?.map(({ objectApiName, named }) => [objectApiName, named])).toEqual([
      ['Region__c', 0],
      ['User', 2],
    ]);
  });

  it('keeps the pairs in the run’s file, for its verification, and none for a later run', async () => {
    const copies: Array<{ object: string; pairs: SyncLinkPair[] }> = [];
    const recorded: string[] = [];
    const { orchestrator } = run(orgs(), {
      creations: {
        runId: 'run-matched',
        note: () => undefined,
        copies: (object, pairs) => copies.push({ object, pairs: [...pairs] }),
        flush: async () => undefined,
      },
      idMap: {
        load: async () => null,
        record: async (_config, _orgs, object) => {
          recorded.push(object);
        },
      },
    });

    await orchestrator.execute(configOf([REGION, USER]));

    expect(copies.filter(({ object }) => object !== 'Site__c')).toEqual([
      {
        object: 'Region__c',
        pairs: [
          [SR(1), TR(1)],
          [SR(2), TR(2)],
        ],
      },
      { object: 'User', pairs: [[SU(1), TU(1)]] },
    ]);
    expect(recorded).toEqual(['Site__c']);
  });
});
