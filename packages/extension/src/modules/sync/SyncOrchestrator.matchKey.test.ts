import { describe, it, expect, vi } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import { syncRemapTable } from './SyncRunVerifier.js';
import { unwritableRefusal } from './SyncRunGate.js';
import type { SyncLinkPair } from './SyncIdMap.js';
import { SfdmuImporter } from '../migration/SfdmuImporter.js';

/*
 * A catalogue synced again into a scratch org that shares no id with the
 * source, and has no External ID: the products are matched on their code, the
 * features under them on their product and their name. The fake target
 * answers what the org answers: a key read by its IN lists, compared in any
 * case; a WHERE on a field it cannot filter refused; an update that carries a
 * field the user may set only at creation refused, as an update of a price
 * that carries its product is.
 */

const PRODUCT_FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false, filterable: true },
  { name: 'Name', type: 'string', createable: true, updateable: true, filterable: true },
  { name: 'ProductCode', type: 'string', createable: true, updateable: true, filterable: true },
  {
    name: 'Description',
    type: 'textarea',
    createable: true,
    updateable: true,
    filterable: false,
  },
  { name: 'RecordTypeId', type: 'reference', createable: true, updateable: true, filterable: true },
  // Set once, as the record is created.
  { name: 'Origin__c', type: 'string', createable: true, updateable: false, filterable: true },
];

const FEATURE_FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false, filterable: true },
  { name: 'Name', type: 'string', createable: true, updateable: true, filterable: true },
  {
    name: 'Product__c',
    type: 'reference',
    referenceTo: ['Product2'],
    createable: true,
    updateable: false,
    filterable: true,
    nillable: false,
  },
  { name: 'Level__c', type: 'string', createable: true, updateable: true, filterable: true },
];

/** Accounts of an org with person accounts. */
const ACCOUNT_FIELDS = [
  { name: 'Id', type: 'id', createable: false, updateable: false, filterable: true },
  {
    name: 'IsPersonAccount',
    type: 'boolean',
    createable: false,
    updateable: false,
    filterable: true,
  },
  // What tells an org has person accounts.
  {
    name: 'PersonContactId',
    type: 'reference',
    createable: false,
    updateable: false,
    filterable: true,
  },
  ...['Name', 'LastName', 'FirstName', 'Industry'].map((name) => ({
    name,
    type: 'string',
    createable: true,
    updateable: true,
    filterable: true,
  })),
  { name: 'PersonEmail', type: 'email', createable: true, updateable: true, filterable: true },
];

const FIELDS: Readonly<Record<string, typeof FEATURE_FIELDS>> = {
  Account: ACCOUNT_FIELDS,
  Product2: PRODUCT_FIELDS,
  Feature__c: FEATURE_FIELDS,
};

const describeTarget = async (objectApiName: string) =>
  targetWriteFieldsOf({
    name: objectApiName,
    createable: true,
    updateable: true,
    fields: FIELDS[objectApiName] ?? [],
  });

/** Source ids, and target ids the scratch org gave its own records. */
const S = (n: number) => `01tSR000000000${n}AAA`;
const SF = (n: number) => `a0FSR000000000${n}AAA`;
const T = (n: number) => `01tTG000000000${n}AAA`;
const TF = (n: number) => `a0FTG000000000${n}AAA`;

/** The source: five products, a feature under the first and the fifth. */
function sourceRows(): Record<string, Array<Record<string, unknown>>> {
  const products = [1, 2, 3, 4, 5].map((n) => ({
    Id: S(n),
    Name: `W67FA7-0${n}`,
    ProductCode: `W67FA7-0${n}`,
    Description: 'source v1',
    Origin__c: 'source',
  }));
  return {
    Product2: products,
    Feature__c: [
      { Id: SF(1), Name: 'Colour', Product__c: S(1), Level__c: 'source v1' },
      { Id: SF(5), Name: 'Colour', Product__c: S(5), Level__c: 'source v1' },
    ],
  };
}

/** The target: four products of its own, the fourth's code in lower case, and a feature under the first. */
function targetOrg(extra: Array<{ object: string; record: Record<string, unknown> }> = []) {
  const held: Record<string, Array<Record<string, unknown>>> = {
    Product2: [
      { Id: T(1), ProductCode: 'W67FA7-01', Description: 'target v0', Origin__c: 'target' },
      { Id: T(2), ProductCode: 'W67FA7-02', Description: 'target v0', Origin__c: 'target' },
      { Id: T(3), ProductCode: 'W67FA7-03', Description: 'target v0', Origin__c: 'target' },
      { Id: T(4), ProductCode: 'w67fa7-04', Description: 'target v0', Origin__c: 'target' },
    ],
    Feature__c: [{ Id: TF(1), Name: 'Colour', Product__c: T(1), Level__c: 'target v0' }],
  };
  for (const { object, record } of extra) held[object].push(record);
  let next = 100;
  const statements: string[] = [];
  const queryTargetRows = vi.fn(async (soql: string) => {
    statements.push(soql);
    const match = /^SELECT (.+) FROM (\w+) WHERE (.+)$/.exec(soql);
    if (!match) throw new Error(`unread statement ${soql}`);
    const [, , object, where] = match;
    const clauses = where.split(' AND ').map((clause) => {
      const [, field, list] = /^(\w+) IN \((.*)\)$/.exec(clause) ?? [];
      const described = FIELDS[object]?.find((f) => f.name === field);
      if (described && described.filterable === false) {
        throw new Error(`INVALID_FIELD: field '${field}' can not be filtered in a query call`);
      }
      const values = new Set(
        [...list.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].toLowerCase()),
      );
      return { field, values };
    });
    return (held[object] ?? []).filter((record) =>
      clauses.every(({ field, values }) => values.has(String(record[field]).toLowerCase())),
    );
  });
  const insert = vi.fn(async (object: string, rows: Array<Record<string, unknown>>) =>
    rows.map((row): OperationOutcome => {
      const id = `${object === 'Product2' ? '01t' : 'a0F'}TG0000000${next++}AAA`;
      held[object].push({ ...row, Id: id });
      return { id, success: true, errors: [] };
    }),
  );
  const update = vi.fn(async (object: string, rows: Array<Record<string, unknown>>) =>
    rows.map((row): OperationOutcome => {
      const createOnly = (FIELDS[object] ?? []).filter(
        (f) => f.createable && !f.updateable && f.name in row,
      );
      if (createOnly.length > 0) {
        return {
          success: false,
          errors: [
            `INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: ` +
              `${createOnly.map((f) => f.name).join(', ')}. Please check the security settings ` +
              `of this field and verify that it is read/write for your profile or permission set.`,
          ],
        };
      }
      const record = held[object].find((each) => each.Id === row.Id);
      if (!record) return { success: false, errors: ['INVALID_ID_FIELD: invalid record id'] };
      Object.assign(record, row);
      return { id: String(row.Id), success: true, errors: [] };
    }),
  );
  const upsert = vi.fn(async (): Promise<OperationOutcome[]> => {
    throw new Error('a write matched on fields never upserts');
  });
  return { held, statements, queryTargetRows, insert, update, upsert };
}

function product(overrides: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return {
    objectApiName: 'Product2',
    operation: 'upsert',
    matchKey: ['ProductCode'],
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...overrides,
  };
}

function feature(overrides: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return product({
    objectApiName: 'Feature__c',
    matchKey: ['Product__c', 'Name'],
    insertOrder: 1,
    ...overrides,
  });
}

function config(objects: SyncObjectConfig[] = [product(), feature()]): SyncConfig {
  return {
    id: 'config-match-key',
    name: 'Catalogue',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects,
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    keepContactPoints: true,
  };
}

/** What the run kept: what it created, its copies, and the pairs of the configuration. */
function keepers() {
  const created: Array<{ object: string; ids: string[] }> = [];
  const copies: Array<{ object: string; pairs: SyncLinkPair[] }> = [];
  const pairs: Array<{ object: string; pairs: SyncLinkPair[]; linked: boolean }> = [];
  const creations: NonNullable<SyncOrchestratorDeps['creations']> = {
    runId: 'run-match-key',
    note: (object, ids) => created.push({ object, ids: [...ids] }),
    copies: (object, kept) => copies.push({ object, pairs: [...kept] }),
    flush: async () => undefined,
  };
  const idMap: NonNullable<SyncOrchestratorDeps['idMap']> = {
    load: async () => null,
    record: async (_config, _orgs, object, kept, linked) => {
      pairs.push({ object, pairs: [...kept], linked: linked === true });
    },
  };
  return { created, copies, pairs, creations, idMap };
}

function orchestrator(
  target: ReturnType<typeof targetOrg>,
  extra: Partial<SyncOrchestratorDeps> = {},
) {
  const source = sourceRows();
  const findInTarget = vi.fn(async () => new Map<string, number>());
  const orchestrated = new SyncOrchestrator({
    dataSync: new DataSync({
      insert: (object, records) => target.insert(object, records),
      update: (object, records) => target.update(object, records),
      upsert: target.upsert,
      delete: async () => [],
      describeTargetFields: describeTarget,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, objectConfig) =>
      (source[objectConfig.objectApiName] ?? []).map((row) => ({ ...row })),
    queryTarget: async () => [],
    findInTarget,
    describeTargetFields: describeTarget,
    queryTargetRows: target.queryTargetRows,
    ...extra,
  });
  return { orchestrated, findInTarget };
}

describe('a sync matched on fields', () => {
  it('updates the four products the target holds by their target id, and creates the fifth', async () => {
    const target = targetOrg();
    const kept = keepers();

    const result = await orchestrator(target, {
      creations: kept.creations,
      idMap: kept.idMap,
    }).orchestrated.execute(config([product()]));

    const [products] = result.objectResults;
    expect(products).toMatchObject({
      success: 5,
      failed: 0,
      upsertSplit: { created: 1, updated: 4 },
    });
    expect(products.matchKey).toEqual({
      fields: ['ProductCode'],
      found: 4,
      notFound: 1,
      ambiguous: 0,
      repeated: 0,
      empty: 0,
      keptAsRead: [],
    });
    // Updated by the target's ids, without the field set at creation alone.
    const updated = target.update.mock.calls.flatMap(([, rows]) => rows);
    expect(updated.map((row) => row.Id).sort()).toEqual([T(1), T(2), T(3), T(4)]);
    for (const row of updated) expect(row).not.toHaveProperty('Origin__c');
    expect(target.upsert).not.toHaveBeenCalled();
    // Five products, not nine; the four kept their ids and took the source's description.
    expect(target.held.Product2).toHaveLength(5);
    for (const n of [1, 2, 3, 4]) {
      expect(target.held.Product2.find((p) => p.Id === T(n))).toMatchObject({
        Description: 'source v1',
        Origin__c: 'target',
      });
    }
    // The new one went in with every field it holds.
    expect(target.insert.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ ProductCode: 'W67FA7-05', Origin__c: 'source' }),
    ]);
    expect(target.insert.mock.calls[0]?.[1][0]).not.toHaveProperty('Id');
  });

  it('keeps the found records as found: in the copies, in the pairs as linked, never as created', async () => {
    const target = targetOrg();
    const kept = keepers();

    await orchestrator(target, {
      creations: kept.creations,
      idMap: kept.idMap,
    }).orchestrated.execute(config([product()]));

    const createdIds = kept.created.flatMap(({ ids }) => ids);
    expect(createdIds).toHaveLength(1);
    expect(createdIds).not.toEqual(expect.arrayContaining([T(1), T(2), T(3), T(4)]));
    const copies = Object.fromEntries(kept.copies.flatMap(({ pairs }) => pairs));
    expect(copies).toMatchObject({ [S(1)]: T(1), [S(2)]: T(2), [S(3)]: T(3), [S(4)]: T(4) });
    expect(copies[S(5)]).toBe(createdIds[0]);
    const linked = kept.pairs.filter((entry) => entry.linked).flatMap(({ pairs }) => pairs);
    expect(Object.fromEntries(linked)).toEqual({
      [S(1)]: T(1),
      [S(2)]: T(2),
      [S(3)]: T(3),
      [S(4)]: T(4),
    });
    const written = kept.pairs.filter((entry) => !entry.linked).flatMap(({ pairs }) => pairs);
    expect(written).toEqual([[S(5), createdIds[0]]]);
  });

  it('points a child’s lookup at the found record, and matches the child on it', async () => {
    const target = targetOrg();

    const result = await orchestrator(target).orchestrated.execute(config());

    const features = result.objectResults.find((r) => r.objectApiName === 'Feature__c');
    expect(features?.matchKey).toMatchObject({ found: 1, notFound: 1 });
    // The feature under product 01 found the target's own, by its product's target id.
    expect(target.held.Feature__c.find((f) => f.Id === TF(1))).toMatchObject({
      Level__c: 'source v1',
      Product__c: T(1),
    });
    // Its update left out the product, which the user sets at creation alone.
    const updated = target.update.mock.calls
      .filter(([object]) => object === 'Feature__c')
      .flatMap(([, rows]) => rows);
    expect(updated).toEqual([{ Id: TF(1), Name: 'Colour', Level__c: 'source v1' }]);
    // The feature under product 05 went in under the product the run created.
    const created05 = target.held.Product2.find((p) => p.ProductCode === 'W67FA7-05');
    expect(target.held.Feature__c.find((f) => f.Id !== TF(1))).toMatchObject({
      Product__c: created05?.Id,
    });
  });

  it('counts in a simulation what the run then does, reading the key in place of the lookup', async () => {
    const { orchestrated, findInTarget } = orchestrator(targetOrg());

    const simulated = await orchestrated.simulate(config());
    const ran = await orchestrator(targetOrg()).orchestrated.execute(config());

    const [products, features] = simulated.objects;
    expect(products).toMatchObject({ insert: 1, update: 4, refused: 0 });
    expect(features).toMatchObject({ insert: 1, update: 1, refused: 0 });
    for (const object of simulated.objects) {
      const result = ran.objectResults.find((r) => r.objectApiName === object.objectApiName);
      expect(object.matchKey).toEqual(result?.matchKey);
      expect(object.insert).toBe(result?.upsertSplit?.created);
      expect(object.update).toBe(result?.upsertSplit?.updated);
    }
    expect(findInTarget).not.toHaveBeenCalled();
  });

  it('refuses a key two target records hold and a key two rows hold, and holds back their children', async () => {
    const target = targetOrg([
      { object: 'Product2', record: { Id: T(9), ProductCode: 'W67FA7-03', Description: 'x' } },
    ]);
    const source = sourceRows();
    source.Product2.push({
      Id: S(6),
      Name: 'W67FA7-06',
      ProductCode: 'w67fa7-05',
      Description: 'source v1',
      Origin__c: 'source',
    });
    source.Feature__c.push({ Id: SF(3), Name: 'Colour', Product__c: S(3), Level__c: 'v' });

    const { orchestrated } = orchestrator(target, {
      querySource: async (_org, objectConfig) =>
        (source[objectConfig.objectApiName] ?? []).map((row) => ({ ...row })),
    });
    const simulated = await orchestrated.simulate(config());
    const result = await orchestrated.execute(config());

    const [products, features] = result.objectResults;
    expect(products.matchKey).toMatchObject({ found: 3, ambiguous: 1, repeated: 2, notFound: 0 });
    expect(products).toMatchObject({ success: 3, failed: 3 });
    expect(products.errors.join(' ')).toContain('MATCH_KEY_AMBIGUOUS');
    expect(products.errors.join(' ')).toContain('MATCH_KEY_REPEATED');
    expect(products.errors.join(' ')).not.toMatch(/W67FA7/i);
    // The features under 03 and 05: held back as under a refused parent, never written.
    expect(features).toMatchObject({ success: 1, failed: 2 });
    expect(target.held.Feature__c).toHaveLength(1);
    expect(simulated.objects[0]).toMatchObject({ update: 3, insert: 0, refused: 3 });
    expect(simulated.objects[0].matchKey).toEqual(products.matchKey);
  });

  it('refuses an object whose key the target cannot filter on before any read of it', async () => {
    const target = targetOrg();

    const result = await orchestrator(target).orchestrated.execute(
      config([product({ matchKey: ['Description'] })]),
    );

    expect(result.objectResults[0]?.errors[0]).toContain('Product2 is matched on Description');
    expect(target.statements).toEqual([]);
    expect(target.insert).not.toHaveBeenCalled();
    expect(target.update).not.toHaveBeenCalled();
  });

  it('links no record its key found to another one the target refuses its update for', async () => {
    const target = targetOrg();
    const { update } = target;
    target.update = vi.fn(async (object: string, rows: Array<Record<string, unknown>>) =>
      object === 'Product2'
        ? rows.map((row): OperationOutcome =>
            row.Id === T(1)
              ? {
                  success: false,
                  errors: [
                    'DUPLICATE_VALUE: duplicate value found: Name duplicates value on record with ' +
                      `id: ${T(2).slice(0, 15)}`,
                  ],
                  existingId: T(2),
                }
              : { id: String(row.Id), success: true, errors: [] },
          )
        : update(object, rows),
    );

    const result = await orchestrator(target).orchestrated.execute(config());

    expect(result.objectResults[0]).toMatchObject({ success: 4, failed: 1, skipped: 0 });
    // The feature under it is held back with it, never put under the other product.
    expect(target.held.Feature__c.filter((f) => f.Product__c === T(2))).toEqual([]);
    expect(result.objectResults[1]).toMatchObject({ failed: 1 });
  });

  it('refuses an update’s rows whose key the target does not hold, and creates nothing', async () => {
    const target = targetOrg();

    const result = await orchestrator(target).orchestrated.execute(
      config([product({ operation: 'update' })]),
    );

    expect(result.objectResults[0]).toMatchObject({ success: 4, failed: 1 });
    expect(result.objectResults[0]?.errors.join(' ')).toContain('MATCH_KEY_NOT_FOUND');
    expect(target.insert).not.toHaveBeenCalled();
  });
});

describe('an object whose key the target cannot find a record by', () => {
  it('is named in the gate’s refusal, with what lifts it: no access does', () => {
    const said = unwritableRefusal(
      [{ objectApiName: 'Product2', rows: 5, why: 'notAMatchKey', key: 'Description' }],
      'TGT',
    );

    expect(said).toContain(
      'Product2 (5 records): it is matched on Description, which TGT cannot find a record by',
    );
    expect(said).toContain(
      'or match on an External ID field of TGT or, in a run that writes one way only, on other fields.',
    );
    expect(said).not.toContain('access');
  });
});

describe('what keeps the found records apart from the created ones', () => {
  it('gives the verification each found record’s own source record through the copies', () => {
    const remap = syncRemapTable({ copies: { [S(1)]: T(1), [S(5)]: T(9) } }, [
      { objectApiName: 'Product2', created: [T(9)], updated: [T(1)] },
    ]);

    expect(remap[S(1)]).toBe(T(1));
    // Not read as a record of the source's own id.
    expect(remap[T(1)]).toBeUndefined();
  });
});

describe('an SFDMU export run as it was imported', () => {
  /** The configuration an export.json of these objects imports as. */
  const imported = async (objects: unknown[]): Promise<SyncConfig> => {
    const importer = new SfdmuImporter({
      readFile: async (path) => {
        if (path.endsWith('.json')) return JSON.stringify({ objects });
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    });
    return { ...(await importer.import('/path/to/export.json')).config, keepContactPoints: true };
  };

  it('updates on its second run the records the first wrote, a child found through its parent’s key', async () => {
    // Its keys were carried as External IDs, or not at all: the first run was
    // refused, "matches on ProductCode, which the target org does not match an
    // upsert on", and the child could not be saved for want of a key.
    const run = await imported([
      {
        query: 'SELECT Id, Name, ProductCode, Description FROM Product2',
        operation: 'Upsert',
        externalId: 'ProductCode',
      },
      {
        query: 'SELECT Id, Name, Level__c FROM Feature__c',
        operation: 'Upsert',
        externalId: 'Product__r.ProductCode;Name',
      },
    ]);
    const target = targetOrg();
    const simulated = await orchestrator(target).orchestrated.simulate(run);
    expect(simulated.objects.map((o) => [o.objectApiName, o.matchKey?.found, o.refused])).toEqual([
      ['Product2', 4, 0],
      ['Feature__c', 1, 0],
    ]);

    const first = await orchestrator(target).orchestrated.execute(run);
    expect(first.objectResults.map((o) => [o.objectApiName, o.success, o.failed])).toEqual([
      ['Product2', 5, 0],
      ['Feature__c', 2, 0],
    ]);
    const held = () => [target.held.Product2.length, target.held.Feature__c.length];
    expect(held()).toEqual([5, 2]);

    const second = await orchestrator(target).orchestrated.execute(run);
    expect(second.objectResults.map((o) => o.upsertSplit)).toEqual([
      { created: 0, updated: 5 },
      { created: 0, updated: 2 },
    ]);
    expect(held()).toEqual([5, 2]);
  });

  it('names the key that finds the person accounts a key made of Name finds none of, in a run and a dry run alike', async () => {
    const business = {
      Id: '001SR0000000001AAA',
      IsPersonAccount: false,
      Name: 'Acme',
      LastName: null,
      FirstName: null,
      PersonEmail: null,
      Industry: 'source v1',
    };
    const person = {
      Id: '001SR0000000002AAA',
      IsPersonAccount: true,
      Name: 'Jane Doe',
      LastName: 'Doe',
      FirstName: 'Jane',
      PersonEmail: 'jane.doe@example.com',
      Industry: 'source v1',
    };
    const org = () => {
      const target = targetOrg();
      target.held.Account = [
        { Id: '001TG0000000001AAA', Name: 'Acme', Industry: 'target v0' },
        {
          Id: '001TG0000000002AAA',
          Name: 'Jane Doe',
          LastName: 'Doe',
          PersonEmail: 'jane.doe@example.com',
          Industry: 'target v0',
        },
      ];
      return target;
    };
    const matchedOn = (matchKey: string[]) =>
      config([product({ objectApiName: 'Account', matchKey })]);
    const both = { querySource: async () => [{ ...business }, { ...person }] };

    const simulated = await orchestrator(org(), both).orchestrated.simulate(matchedOn(['Name']));
    expect(simulated.objects[0]).toMatchObject({ update: 1, refused: 1, matchKey: { empty: 1 } });
    expect(simulated.objects[0]?.notes.join(' ')).toContain('1 record(s) are person accounts');
    expect(simulated.objects[0]?.notes.join(' ')).toContain('matched on PersonEmail');

    const refused = await orchestrator(org(), both).orchestrated.execute(matchedOn(['Name']));
    expect(refused.objectResults[0]).toMatchObject({ success: 1, failed: 1 });
    expect(refused.objectResults[0]?.errors[0]).toContain('MATCH_KEY_EMPTY: Name is empty');
    expect(refused.objectResults[0]?.errors[0]).toContain('IsPersonAccount = true and matched on');

    // The way out it names, taken: the same person account is found by it.
    const target = org();
    const found = await orchestrator(target, {
      querySource: async () => [{ ...person }],
    }).orchestrated.execute(matchedOn(['PersonEmail']));
    expect(found.objectResults[0]).toMatchObject({ success: 1, failed: 0 });
    expect(found.objectResults[0]?.matchKey).toMatchObject({ found: 1, empty: 0 });
    expect(target.held.Account?.[1]?.Industry).toBe('source v1');
  });

  it('tells two records of one name apart by their record type, whose id is each org’s own', async () => {
    const RETAIL = { source: '012SR0000000001AAA', target: '012TG0000000001AAA' };
    const TRADE = { source: '012SR0000000002AAA', target: '012TG0000000002AAA' };
    const type = (id: string, developerName: string) => ({
      id,
      name: developerName,
      developerName,
      sobjectType: 'Product2',
    });
    const run = await imported([
      {
        query: 'SELECT Id, Name, Description, RecordTypeId FROM Product2',
        operation: 'Upsert',
        externalId: 'Name;RecordType.DeveloperName',
      },
    ]);
    const target = targetOrg();
    target.held.Product2 = [
      { Id: T(1), Name: 'Bolt', RecordTypeId: RETAIL.target, Description: 'target v0' },
      { Id: T(2), Name: 'Bolt', RecordTypeId: TRADE.target, Description: 'target v0' },
    ];
    const read = {
      querySource: async () => [
        { Id: S(1), Name: 'Bolt', RecordTypeId: TRADE.source, Description: 'trade v1' },
        { Id: S(2), Name: 'Nut', RecordTypeId: RETAIL.source, Description: 'retail v1' },
      ],
      recordTypes: async () => ({
        source: [type(RETAIL.source, 'Retail'), type(TRADE.source, 'Trade')],
        target: [type(RETAIL.target, 'Retail'), type(TRADE.target, 'Trade')],
        mappings: [
          {
            sourceId: RETAIL.source,
            targetId: RETAIL.target,
            developerName: 'Retail',
          },
          {
            sourceId: TRADE.source,
            targetId: TRADE.target,
            developerName: 'Trade',
          },
        ],
      }),
    };

    const simulated = await orchestrator(target, read).orchestrated.simulate(run);
    expect(simulated.objects[0]).toMatchObject({ matchKey: { found: 1, notFound: 1 }, refused: 0 });

    const result = await orchestrator(target, read).orchestrated.execute(run);
    expect(result.objectResults[0]).toMatchObject({
      success: 2,
      failed: 0,
      upsertSplit: { created: 1, updated: 1 },
    });
    expect(target.held.Product2.map((p) => [p.Name, p.RecordTypeId, p.Description])).toEqual([
      ['Bolt', RETAIL.target, 'target v0'],
      ['Bolt', TRADE.target, 'trade v1'],
      ['Nut', RETAIL.target, 'retail v1'],
    ]);
  });
});
