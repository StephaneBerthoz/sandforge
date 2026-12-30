import { describe, expect, it } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import {
  AT_THE_TARGETS,
  FOLLOWED,
  FollowingPricesTarget,
  followingPricesSource,
} from '../../test/followingPrices.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncOrchestrator, type SyncOrchestratorDeps } from './SyncOrchestrator.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { TransformPipeline } from './TransformPipeline.js';

/*
 * A catalog whose prices use the standard one, and an order sold at them,
 * synced into an org that holds part of it at amounts of its own. Its products
 * are matched on their code, its standard prices linked to the target's.
 */

const field = (name: string, type = 'string', more: object = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  filterable: true,
  queryable: true,
  ...more,
});
const lookup = (name: string, to: string, more: object = {}) =>
  field(name, 'reference', { referenceTo: [to], ...more });
const money = (name: string, more: object = {}) => field(name, 'currency', { scale: 2, ...more });
const code = field('Code__c', 'string', { externalId: true, idLookup: true, unique: true });

const DESCRIBES: Record<string, TargetWriteFields> = Object.fromEntries(
  Object.entries({
    Product2: [field('Name'), code],
    PricebookEntry: [
      lookup('Pricebook2Id', 'Pricebook2', { updateable: false }),
      lookup('Product2Id', 'Product2', { updateable: false }),
      field('CurrencyIsoCode', 'picklist', { updateable: false }),
      money('UnitPrice'),
      field('UseStandardPrice', 'boolean'),
      field('IsActive', 'boolean'),
    ],
    Pricebook2: [field('Name')],
    Order: [field('Name'), lookup('Pricebook2Id', 'Pricebook2')],
    OrderItem: [
      lookup('OrderId', 'Order'),
      lookup('PricebookEntryId', 'PricebookEntry'),
      field('Quantity', 'double'),
      money('UnitPrice'),
      money('ListPrice', { updateable: false }),
    ],
  }).map(([name, fields]) => [name, targetWriteFieldsOf({ name, fields })]),
);

const objectConfig = (objectApiName: string, insertOrder: number): SyncObjectConfig => ({
  objectApiName,
  ...(objectApiName === 'Product2'
    ? { operation: 'upsert', externalIdField: 'Code__c' }
    : { operation: 'insert' }),
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
});

const CONFIG: SyncConfig = {
  id: 'config-standard-prices',
  name: 'Catalog and orders',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: ['Pricebook2', 'Product2', 'PricebookEntry', 'Order', 'OrderItem'].map(objectConfig),
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function orchestrator(
  target: FollowingPricesTarget,
  query = async (soql: string) => target.query(soql),
) {
  const rows = followingPricesSource();
  const standard = rows.Pricebook2[0]['Id'];
  const answer = (object: string, record: Record<string, unknown>): OperationOutcome => {
    const said = target.create(object, record);
    return 'id' in said
      ? { success: true, errors: [], id: said.id, created: true }
      : {
          success: false,
          errors: [said.refused],
          ...(said.existingId ? { existingId: said.existingId } : {}),
        };
  };
  const unused = async (): Promise<OperationOutcome[]> => [];
  const describeTargetFields = async (object: string) => DESCRIBES[object];
  return new SyncOrchestrator({
    dataSync: new DataSync({
      // As the writer does, the price of a refusal that names none found by its key.
      insert: async (object, records) =>
        records.map((record) => {
          const outcome = answer(object, record);
          if (outcome.success || !outcome.errors[0].includes('price definition')) return outcome;
          const same = target.held.PricebookEntry.find((price) =>
            ['Pricebook2Id', 'Product2Id', 'CurrencyIsoCode'].every((f) => price[f] === record[f]),
          );
          return { ...outcome, existingId: String(same?.['Id']) };
        }),
      update: unused,
      upsert: async (object, _key, records) =>
        records.map((record) => {
          const held = target.held[object].find((row) => row['Code__c'] === record['Code__c']);
          return held
            ? { success: true, errors: [], id: String(held['Id']), created: false }
            : answer(object, record);
        }),
      delete: unused,
      describeTargetFields,
      refusalReads: { records: query },
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      rows[objectApiName]
        .filter((row) => row['IsStandard'] !== true)
        .map(({ IsStandard: _standard, ...row }) => row),
    queryTarget: async () => [],
    findInTarget: async (_org, { objectApiName }, name, keys) =>
      new Map(
        (target.held[objectApiName] ?? []).flatMap((row) =>
          keys.includes(row[name] as string) ? [[String(row[name]).toLowerCase(), 1] as const] : [],
        ),
      ),
    queryTargetRows: query,
    describeTargetFields,
    standardPricebooks: async () => ({ source: String(standard), target: target.standardBook }),
  } as SyncOrchestratorDeps);
}

describe('SyncOrchestrator — prices that use the standard price', () => {
  it('writes each at the amount the target holds that price at, says how many, and writes the lines sold at them', async () => {
    const target = new FollowingPricesTarget();

    const result = await orchestrator(target).execute(CONFIG);

    const [, , prices, , lines] = result.objectResults;
    expect(target.followed()).toEqual(FOLLOWED);
    expect(prices).toMatchObject({ failed: 0, pricesAtStandard: AT_THE_TARGETS });
    expect(target.lines()).toEqual([
      [11, 77],
      [21, 20],
      [31, 33],
      [41, 48],
      [51, 50],
    ]);
    expect(lines).toMatchObject({ success: 5, failed: 0 });
    expect(result.status).toBe('success');
  });

  it('counts the same in a simulation, which writes nothing', async () => {
    const target = new FollowingPricesTarget();
    const before = target.held.PricebookEntry.length;

    const simulation = await orchestrator(target).simulate(CONFIG);

    const [, , prices, , lines] = simulation.objects;
    expect(target.held.PricebookEntry).toHaveLength(before);
    // The five that follow, and the standard price of the product it lacks.
    expect(prices).toMatchObject({ insert: 6, refused: 0, pricesAtStandard: AT_THE_TARGETS });
    expect(lines).toMatchObject({ insert: 5, refused: 0 });
  });

  it('sends them at the amount read where the target would not say its own, and says why', async () => {
    const target = new FollowingPricesTarget();
    const closed = async (soql: string) => {
      if (soql.includes('UnitPrice')) throw new Error('INSUFFICIENT_ACCESS');
      return target.query(soql);
    };

    const result = await orchestrator(target, closed).execute(CONFIG);
    const simulation = await orchestrator(new FollowingPricesTarget(), closed).simulate(CONFIG);

    expect(result.objectResults[2]).toMatchObject({ failed: AT_THE_TARGETS });
    expect(result.objectResults[2]).not.toHaveProperty('pricesAtStandard');
    expect(result.objectResults[2].errors.join(' ')).toMatch(
      /standard prices the target holds could not be read.*INSUFFICIENT_ACCESS/,
    );
    expect(simulation.objects[2]).not.toHaveProperty('pricesAtStandard');
    expect(simulation.objects[2].notes.join(' ')).toMatch(
      /standard prices the target holds could not be read.*INSUFFICIENT_ACCESS/,
    );
  });

  it('updates one by its id, whose product no update names, at the amount of the price it follows', async () => {
    const target = new FollowingPricesTarget();
    const [standard] = target.held.PricebookEntry;
    const follower = '01u000000000999AAA';
    target.held.PricebookEntry.push({
      ...standard,
      Id: follower,
      Pricebook2Id: '01s000000000999AAA',
    });
    const sent: Array<Record<string, unknown>> = [];
    const unused = async (): Promise<OperationOutcome[]> => [];

    const answer = await new DataSync({
      insert: unused,
      upsert: unused,
      delete: unused,
      update: async (_object, records) => {
        sent.push(...records.map((record) => ({ ...record })));
        return records.map(({ Id }) => ({ success: true, errors: [], id: String(Id) }));
      },
      describeTargetFields: async (object) => DESCRIBES[object],
      refusalReads: { records: async (soql) => target.query(soql) },
    }).write({ ...objectConfig('PricebookEntry', 0), operation: 'update', externalIdField: 'Id' }, [
      {
        Id: follower,
        Product2Id: standard['Product2Id'],
        UnitPrice: 12,
        UseStandardPrice: true,
      },
    ]);

    expect(sent).toEqual([{ Id: follower, UnitPrice: 77, UseStandardPrice: true }]);
    expect(answer).toMatchObject({ pricesAtStandard: 1, notes: [] });
  });
});
