import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import {
  AT_THE_TARGETS,
  FOLLOWED,
  FollowingPricesTarget,
  followingPricesSource,
} from '../../test/followingPrices.js';
import { FrozenDatasetLoader, type FrozenDatasetLoaderDeps } from './FrozenDatasetLoader.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import type { FrozenLoadProgressEvent } from './loadTypes.js';
import type { FrozenDataset } from './types.js';

/*
 * A dataset whose prices follow the standard one (`UseStandardPrice`), loaded
 * into an org that holds part of the catalog at amounts of its own.
 */

const ORG = '00D-target';
const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The catalog and its order as a dataset, every id a referenceId. */
function dataset(): FrozenDataset {
  const source = followingPricesSource();
  const names = new Map(
    Object.entries(source).flatMap(([object, rows]) =>
      rows.map((row, k) => [row['Id'], `${object}-${String(k + 1).padStart(6, '0')}`] as const),
    ),
  );
  return {
    datasetVersion: '1.0.0',
    objects: Object.entries(source).map(([objectApiName, rows]) => ({
      objectApiName,
      records: rows.map(({ Id, IsStandard: _standard, ...fields }) => ({
        referenceId: names.get(Id)!,
        fields: Object.fromEntries(
          Object.entries(fields).map(([name, value]) => [name, names.get(value) ?? value]),
        ),
      })),
    })),
    recordTypes: {},
    personContactSidecar: [],
    standardPricebook: 'Pricebook2-000001',
  };
}

/** The target, and a reload of the dataset into it, which finds its products by their code. */
function reload(unreadable?: RegExp) {
  const target = new FollowingPricesTarget();
  const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-standard-prices-'));
  tmpDirs.push(sasDir);
  const fields = new Map(
    Object.entries(followingPricesSource()).map(([object, rows]) => [
      object,
      Object.keys(rows[0]).filter((name) => name !== 'Id' && name !== 'IsStandard'),
    ]),
  );
  const insert = vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
    rows.map((row) => {
      const answer = target.create(object, row);
      return 'refused' in answer
        ? { success: false, errors: [answer.refused] }
        : { ...answer, success: true, errors: [] };
    }),
  );
  const deps: FrozenDatasetLoaderDeps = {
    orgAccess: {
      query: async (_org, soql) => {
        if (unreadable?.test(soql)) throw new Error('INSUFFICIENT_ACCESS: no prices for you');
        return target.query(soql);
      },
      describe: async (_org, name) => ({
        name,
        fields: (fields.get(name) ?? []).map((field) => ({
          name: field,
          type: 'string',
          createable: true,
          nillable: true,
          defaultedOnCreate: false,
        })),
      }),
      picklistValues: async () => [],
    },
    writer: {
      insert,
      update: async (_org, _object, rows) =>
        rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
      delete: async (_org, _object, ids) => ids.map((id) => ({ id, success: true, errors: [] })),
    },
    guard: new ProductionGuard(),
    mockDetector: { areCalloutsMocked: async () => true },
    recordTypeResolver: { resolveByDeveloperName: async () => null },
    mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
    sasGuard: new SasPathGuard(repoRoot),
    config: { identityKeys: { Product2: ['Code__c'] } },
  };
  const events: FrozenLoadProgressEvent[] = [];
  const options = {
    orgId: ORG,
    orgTier: 'development' as const,
    dataset: dataset(),
    sasDir,
    reload: true,
    onProgress: (event: FrozenLoadProgressEvent) => events.push(event),
  };
  const said = (object: string) =>
    events.find((e) => e.phase === 'insert' && e.objectName === object && e.status !== 'started')
      ?.message;
  const loader = new FrozenDatasetLoader(deps);
  return {
    target,
    insert,
    said,
    load: () => loader.load(options),
    plan: () => loader.planLoad(options),
  };
}

const of = <T extends { objectApiName: string }>(objects: readonly T[], name: string) =>
  objects.find((o) => o.objectApiName === name);

describe('the prices of a load that use the standard price', () => {
  it('go in at the amount the target holds it at, each line at the price it was sold at', async () => {
    const { target, load, said } = reload();

    const report = await load();

    expect(report.status).toBe('completed');
    expect(target.followed()).toEqual(FOLLOWED);
    // Their standard prices the target held, but for the one of the product it had not.
    expect(of(report.perObject, 'PricebookEntry')).toMatchObject({
      inserted: 6,
      reused: 4,
      failed: [],
      pricesAtStandard: AT_THE_TARGETS,
    });
    expect(target.lines()).toEqual([
      [11, 77],
      [21, 20],
      [31, 33],
      [41, 48],
      [51, 50],
    ]);
    expect(said('PricebookEntry')).toContain(
      `, ${AT_THE_TARGETS} price(s) that use the standard price (UseStandardPrice) go in at the ` +
        'amount the target org holds it at',
    );
    expect(said('OrderItem')).not.toContain('UseStandardPrice');
  });

  it('are counted so by the dry run, which writes nothing', async () => {
    const { target, insert, plan } = reload();

    const planned = await plan();

    expect(of(planned.perObject, 'PricebookEntry')).toMatchObject({
      toInsert: 6,
      reusedFromCatalog: 4,
      pricesAtStandard: AT_THE_TARGETS,
    });
    expect(of(planned.perObject, 'OrderItem')).toMatchObject({ toInsert: 5 });
    expect(insert).not.toHaveBeenCalled();
    // Of the product the load writes, the target is asked nothing.
    for (const soql of target.asked) expect(soql).not.toContain('Product2-');
  });

  it('go at the amount of the dataset, and say why, where the target will not say its own', async () => {
    const { target, load, said } = reload(/SELECT UnitPrice, .* FROM PricebookEntry/);

    const report = await load();

    expect(target.followed()).toEqual({ MADE: 20, SAME: 50 });
    const prices = of(report.perObject, 'PricebookEntry');
    expect(prices?.failed).toHaveLength(AT_THE_TARGETS);
    expect(prices).not.toHaveProperty('pricesAtStandard');
    expect(said('PricebookEntry')).toContain('INSUFFICIENT_ACCESS: no prices for you');
  });
});
