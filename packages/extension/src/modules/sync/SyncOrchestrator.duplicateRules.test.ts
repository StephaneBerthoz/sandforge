/**
 * What a run does of the records a blocking duplicate rule of its target
 * refuses, from the read of the source to the objects written after them: the
 * whole run, its real writer, over an org that answers as Salesforce does
 * (`duplicateRuleOrg`).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { duplicateRuleOrg, type DuplicateRuleOrg } from '../../test/duplicateRuleOrg.js';
import { BulkDataWriter } from './BulkDataWriter.js';
import { ConflictResolver } from './ConflictResolver.js';
import { DataSync } from './DataSync.js';
import { FieldMappingService } from './FieldMapping.js';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { TransformPipeline } from './TransformPipeline.js';
import type { SyncAnonymizationDeps } from './syncAnonymization.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The record the target holds, which its rule matches every twin to. */
const HELD = fakeId('a01', 7);

const field = (name: string, type = 'string') => ({
  name,
  type,
  createable: true,
  nillable: true,
  length: 80,
});

const DESCRIBES: Record<string, TargetWriteFields> = {
  Visitor__c: targetWriteFieldsOf({
    name: 'Visitor__c',
    fields: [field('Name'), field('Email__c', 'email'), field('Site__c')],
  }),
  Visit__c: targetWriteFieldsOf({
    name: 'Visit__c',
    fields: [
      field('Name'),
      { ...field('Visitor__c', 'reference'), referenceTo: ['Visitor__c'], length: 18 },
    ],
  }),
};

/** Two visitors, the target's rule matching the first, and a visit of each. */
const SOURCE: Record<string, Array<Record<string, unknown>>> = {
  Visitor__c: [
    { Id: fakeId('a01', 1), Name: 'Twin 1', Email__c: 'jane.roe@acme.com', Town__c: 'Lyon' },
    { Id: fakeId('a01', 2), Name: 'Someone', Email__c: 'john.doe@acme.com', Town__c: 'Nice' },
  ],
  Visit__c: [
    { Id: fakeId('a02', 1), Name: 'First', Visitor__c: fakeId('a01', 1) },
    { Id: fakeId('a02', 2), Name: 'Second', Visitor__c: fakeId('a01', 2) },
  ],
};

const objectConfig = (
  objectApiName: string,
  insertOrder: number,
  over: Partial<SyncObjectConfig> = {},
): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder,
  ...over,
});

/** A run of the visitors, as `visitors` configures them, then of their visits. */
async function runInto(
  org: DuplicateRuleOrg,
  visitors: Partial<SyncObjectConfig> = {},
  anonymization?: SyncAnonymizationDeps,
  source = SOURCE,
) {
  const writer = new BulkDataWriter({
    connection: org.connection as unknown as Connection,
    bulkExecutor: new BulkApiExecutor(200),
    bulkManager: new BulkApiManager(5),
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    onProgress: () => {},
    log: () => {},
    splitOnLimits: true,
  });
  const describeTargetFields = async (name: string): Promise<TargetWriteFields> => DESCRIBES[name];
  const config: SyncConfig = {
    id: 'config-visits',
    name: 'Visitors and their visits',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [objectConfig('Visitor__c', 0, visitors), objectConfig('Visit__c', 1)],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const { objectResults } = await new SyncOrchestrator({
    dataSync: new DataSync({
      insert: (name, records, size, calls) => writer.insert(name, records, size, calls),
      upsert: (name, key, records, size, calls) => writer.upsert(name, key, records, size, calls),
      update: (name, records, size) => writer.update(name, records, size),
      delete: (name, ids, size) => writer.delete(name, ids, size),
      describeTargetFields,
    }),
    conflictResolver: new ConflictResolver(),
    fieldMapping: new FieldMappingService(),
    transformPipeline: new TransformPipeline(),
    querySource: async (_org, { objectApiName }) =>
      source[objectApiName].map((record) => ({ ...record })),
    queryTarget: async () => [],
    describeTargetFields,
    ...(anonymization ? { anonymization } : {}),
  }).execute(config);
  /** The visits the target was sent, by the visitor each names. */
  const visits = org.rest
    .filter((call) => call.object === 'Visit__c')
    .flatMap((call) => call.rows)
    .map((row) => [row['Name'], row['Visitor__c']]);
  return { visitors: objectResults[0], visits };
}

describe('SyncOrchestrator — the records a duplicate rule of the target refuses', () => {
  it('links the record the rule matched on what the source holds, and writes under it what names it', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD, compares: ['Name', 'Email__c'] });

    const { visitors, visits } = await runInto(org);

    expect(visitors.linkedToExisting?.records).toBe(1);
    expect(visitors.success).toBe(1);
    expect(visits).toEqual([
      ['First', HELD],
      ['Second', expect.any(String)],
    ]);
    expect(visits[1][1]).not.toBe(HELD);
  });

  it('links nothing on a value the run anonymized: the record stays refused with what names it, and its answer says why', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD, compares: ['Email__c'] });

    const { visitors, visits } = await runInto(
      org,
      {},
      {
        mode: 'everything',
        salt: async () => ({
          salt: 'a-team-salt-of-sixteen-characters',
          source: 'secretStorage',
        }),
      },
    );

    expect(org.rest[0].rows[0]['Email__c']).not.toBe('jane.roe@acme.com');
    expect(visitors.linkedToExisting).toBeUndefined();
    expect(visitors.failed).toBe(1);
    expect(visitors.errors.join(' ')).toContain('the rule matched this one on Email__c');
    expect(visits.map(([name]) => name)).toEqual(['Second']);
  });

  it('counts apart a record linked to one this run created, which its removal deletes', async () => {
    const org = duplicateRuleOrg({ blocks: true, matchesItsOwn: true });
    const twins = SOURCE['Visitor__c'].map((visitor) => ({ ...visitor, Name: 'Twin 1' }));

    const { visitors, visits } = await runInto(org, { batchSize: 1 }, undefined, {
      ...SOURCE,
      Visitor__c: twins,
    });

    expect(visitors).toMatchObject({ processed: 2, success: 1, failed: 0, skipped: 1 });
    expect(visitors.linkedToExisting).toBeUndefined();
    expect(visitors.linkedToCreated).toEqual({
      records: 1,
      refusal: expect.stringContaining('DUPLICATES_DETECTED'),
    });
    // Both visits go under the one record of that name the run created.
    expect(visits.map(([name]) => name)).toEqual(['First', 'Second']);
    expect(visits[1][1]).toBe(visits[0][1]);
  });

  it('reads a field a mapping renames under its name in the source, and a transformed one as the run’s own', async () => {
    const compares = ['Site__c'];
    const renamed = await runInto(duplicateRuleOrg({ blocks: true, twinOf: HELD, compares }), {
      fieldMappings: [{ sourceField: 'Town__c', targetField: 'Site__c', type: 'rename' }],
    });
    const transformed = await runInto(duplicateRuleOrg({ blocks: true, twinOf: HELD, compares }), {
      fieldMappings: [
        {
          sourceField: 'Town__c',
          targetField: 'Site__c',
          type: 'transform',
          transformRules: [{ type: 'prefix', config: { prefix: 'Near ' } }],
        },
      ],
    });

    expect(renamed.visitors.linkedToExisting?.records).toBe(1);
    expect(renamed.visits[0]).toEqual(['First', HELD]);
    expect(transformed.visitors.linkedToExisting).toBeUndefined();
    expect(transformed.visitors.errors.join(' ')).toContain('Site__c');
    expect(transformed.visits.map(([name]) => name)).toEqual(['Second']);
  });
});
