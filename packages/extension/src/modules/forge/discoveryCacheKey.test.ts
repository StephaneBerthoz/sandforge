import { describe, expect, it, vi } from 'vitest';
import type { ForgeConfig, ForgeSampleOptions } from '@sandforge/shared';

import type { GlobalObject } from '../checkpoint/checkpointScope.js';
import { NOT_READ_BY_A_DISCOVERY, discoveryCacheKeys } from './discoveryCacheKey.js';
import { GraphDiscoveryService } from './GraphDiscoveryService.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** An option of a run a discovery may read: those its key holds. */
type Read = Exclude<keyof ForgeConfig, (typeof NOT_READ_BY_A_DISCOVERY)[number]>;

/** A clone of one record. */
const RECORD: ForgeConfig = {
  inputMode: 'record',
  recordId: '001000000000001AAA',
  depth: 'direct',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  anonymizePII: false,
  skipEmpty: false,
  batchSize: 'auto',
};

/** A clone of the whole org, one of its objects left out. */
const ORG: ForgeConfig = {
  ...RECORD,
  inputMode: 'org',
  depth: 'all',
  recordId: undefined,
  excludedObjects: ['Lead'],
};

/** A clone from a query, of the records it chooses or of whole tables. */
const QUERY: ForgeConfig = {
  ...RECORD,
  inputMode: 'soql',
  recordId: undefined,
  soqlQuery: "SELECT Id FROM Account WHERE Type = 'Customer' LIMIT 5",
};

/**
 * Another value of each option a discovery may read. An option added to a run
 * is either named among those no discovery reads, or given one here: this
 * object holds them all, or does not compile.
 */
const ANOTHER: { [K in Read]-?: ForgeConfig[K] } = {
  inputMode: 'soql',
  recordId: '001000000000002AAA',
  soqlQuery: 'SELECT Id FROM Contact',
  queryScope: 'records',
  maxRoots: 7,
  templateId: 'another',
  aiPrompt: 'another',
  depth: 'full',
  customDepth: 4,
  sourceOrgId: 'src2',
  targetOrgId: 'tgt2',
  anonymizePII: true,
  anonymizationMode: 'everything',
  skipEmpty: true,
  expandOrphanParents: true,
  maxRecordsPerObject: 10,
  objectSoqlFilters: { Account: "Type = 'Other'" },
  excludedObjects: ['Case'],
};

/** What a discovery of `config` read of it, each option by name. */
async function readBy(config: ForgeConfig): Promise<Set<keyof ForgeConfig>> {
  const read = new Set<keyof ForgeConfig>();
  const watched = new Proxy(config, {
    get: (target, option, receiver) => {
      read.add(option as keyof ForgeConfig);
      return Reflect.get(target, option, receiver) as unknown;
    },
    has: (target, option) => {
      read.add(option as keyof ForgeConfig);
      return Reflect.has(target, option);
    },
    // Copied whole, every option it holds is read.
    ownKeys: (target) => {
      for (const option of Reflect.ownKeys(target)) read.add(option as keyof ForgeConfig);
      return Reflect.ownKeys(target);
    },
  });
  const objects = ['Account', 'Contact', 'Lead'].map((name, at): GlobalObject => ({
    name,
    keyPrefix: `00${at + 1}`,
    queryable: true,
    createable: true,
    updateable: true,
    deletable: true,
    layoutable: true,
  }));
  const graph = await new GraphDiscoveryService({
    describeGlobal: async () => objects,
    describeObject: async (_org, name) => ({
      name,
      fields: [
        {
          name: 'Name',
          type: 'string',
          referenceTo: [],
          relationshipName: null,
          isMasterDetail: false,
        },
      ],
      childRelationships:
        name === 'Account'
          ? [
              {
                childSObject: 'Contact',
                field: 'AccountId',
                relationshipName: 'Contacts',
                isCascadeDelete: false,
              },
            ]
          : [],
    }),
    queryCount: async () => 3,
    detectPII: () => [],
  }).discover(watched);
  expect(graph.nodes.length).toBeGreaterThan(1);
  return read;
}

describe('discoveryCacheKeys', () => {
  it.each([
    ['a record', RECORD],
    ['a record, to a depth of its own', { ...RECORD, depth: 'custom' as const, customDepth: 2 }],
    ['a query read as whole tables', QUERY],
    ['the records of a query', { ...QUERY, queryScope: 'records' as const, maxRoots: 5 }],
    ['the whole org', ORG],
  ])('holds every option a discovery of %s reads', async (_from, config) => {
    const read = await readBy(config);
    // A sample is read only to say whether the config is one a clone of the
    // whole org can take: the graph is the same with it.
    if (config.inputMode === 'org') read.delete('sample');

    expect([...read].filter((option) => NOT_READ_BY_A_DISCOVERY.some((o) => o === option))).toEqual(
      [],
    );
    expect(read).toContain('anonymizationMode');
  });

  it('changes with each of them', () => {
    // An object left out changes the key of a clone of the whole org alone.
    const { excludedObjects, ...ofAnyRun } = ANOTHER;
    for (const [option, value] of Object.entries(ofAnyRun)) {
      expect(discoveryCacheKeys({ ...RECORD, [option]: value })[0], option).not.toBe(
        discoveryCacheKeys(RECORD)[0],
      );
    }
    expect(discoveryCacheKeys({ ...ORG, excludedObjects })[0]).not.toBe(discoveryCacheKeys(ORG)[0]);
    expect(discoveryCacheKeys(RECORD, 200)).not.toEqual(discoveryCacheKeys(RECORD));
  });

  it('stays the same for what a run does with its rows, and for a default said or left out', () => {
    const sample: ForgeSampleOptions = { seed: 3, draw: 'recent' };
    expect(discoveryCacheKeys({ ...ORG, sample })).toEqual(discoveryCacheKeys(ORG));
    const decided: ForgeConfig = {
      ...RECORD,
      batchSize: 200,
      keepContactPoints: true,
      fieldExclusions: { Account: ['Description'] },
      owners: 'me',
      ignoredGaps: ['value_too_long|Account|Name||'],
      excludedObjects: ['Contact'],
      dryRun: true,
    };
    expect(discoveryCacheKeys(decided)).toEqual(discoveryCacheKeys(RECORD));
    expect(
      discoveryCacheKeys({
        ...RECORD,
        anonymizationMode: 'standard',
        expandOrphanParents: false,
        customDepth: undefined,
      }),
    ).toEqual(discoveryCacheKeys(RECORD));
    // Filters are the same in any order.
    const filters = { Account: "Type = 'A'", Contact: 'AccountId != null' };
    expect(discoveryCacheKeys({ ...RECORD, objectSoqlFilters: filters })).toEqual(
      discoveryCacheKeys({
        ...RECORD,
        objectSoqlFilters: Object.fromEntries(Object.entries(filters).reverse()),
      }),
    );
  });

  it('answers a clone of the whole org that leaves an object out with the graph that holds it, never the other way round', () => {
    const all = discoveryCacheKeys({ ...ORG, excludedObjects: [] });
    expect(all).toEqual(discoveryCacheKeys({ ...ORG, excludedObjects: undefined }));
    expect(all).toHaveLength(1);
    expect(discoveryCacheKeys(ORG)).toContain(all[0]);
    expect(all).not.toContain(discoveryCacheKeys(ORG)[0]);
    expect(discoveryCacheKeys({ ...ORG, excludedObjects: ['Case', 'Lead', 'Case'] })).toEqual(
      discoveryCacheKeys({ ...ORG, excludedObjects: ['Lead', 'Case'] }),
    );
  });
});
