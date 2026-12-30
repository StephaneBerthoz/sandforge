import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProductionGuard, type OperationRequest } from '../../core/precheck/ProductionGuard.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { fillsIn } from '../../core/engine/sameSentTwice.js';
import { ChangesAhead } from '../../core/removal/changesAhead.js';
import { NOT_DELETED } from '../../core/connection/changedSince.js';
import { BulkDataWriter } from '../sync/BulkDataWriter.js';
import { createBulkDmlWriter } from './BulkDmlWriterAdapter.js';
import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore, loadOfJournal } from './SasReferenceIdMappingStore.js';
import { contractCountsLoad, readCountingContract } from './CountingContract.js';
import {
  FrozenDatasetLoader,
  FrozenLoadCancelledError,
  FrozenLoadFailedError,
  LoadConfigError,
  loadPlanRecords,
  type FrozenDatasetLoaderDeps,
  type FrozenLoadOptions,
} from './FrozenDatasetLoader.js';
import { LoadGuardError } from './LoadGuards.js';
import { TargetRecordTypeIdResolver } from './TargetRecordTypeIdResolver.js';
import { loadCreatedRecords, loadRecordsInfo, loadToRemove } from './loadRecords.js';
import { standardPriceIds } from '../../core/common/platformRecords.js';
import { removeRunRecords, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { MOST_WIRE_CHARS, wireLength } from '../../test/sampleSourceOrg.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { FrozenDataset } from './types.js';
import type {
  FrozenDmlWriter,
  FrozenLoadConfig,
  FrozenLoadProgressEvent,
  FrozenLoadReport,
  TargetFieldDescribe,
  TargetObjectDescribe,
  PurgeReport,
} from './loadTypes.js';

/**
 * The shared rules of the platform's records, as they are, with the one that
 * tells standard prices apart watched: the purge asks it, not a copy of it.
 */
vi.mock('../../core/common/platformRecords.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/common/platformRecords.js')>();
  return { ...actual, standardPriceIds: vi.fn(actual.standardPriceIds) };
});

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-loader-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

/** DML call log entry, for order and payload assertions. */
interface DmlCall {
  op: 'insert' | 'update' | 'delete';
  objectApiName: string;
  payload: unknown;
}

/** Writer mock: every DML succeeds, real-looking IDs are generated. */
function makeWriter(calls: DmlCall[]): FrozenDmlWriter {
  let counter = 0;
  return {
    insert: vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'insert', objectApiName, payload: records });
        return records.map(() => ({
          id: `REAL-${objectApiName}-${++counter}`,
          success: true,
          errors: [],
        }));
      },
    ),
    update: vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'update', objectApiName, payload: records });
        return records.map((r) => ({ id: String(r.Id), success: true, errors: [] }));
      },
    ),
    delete: vi.fn(async (_org: string, objectApiName: string, recordIds: string[]) => {
      calls.push({ op: 'delete', objectApiName, payload: recordIds });
      return recordIds.map((id) => ({ id, success: true, errors: [] }));
    }),
  };
}

function field(overrides: Partial<TargetFieldDescribe>): TargetFieldDescribe {
  return {
    name: 'Field__c',
    type: 'string',
    createable: true,
    nillable: true,
    defaultedOnCreate: false,
    ...overrides,
  };
}

/** Echo describe: every dataset field exists, is createable and nillable. */
function describeFromDataset(
  dataset: FrozenDataset,
  extras?: Record<string, TargetFieldDescribe[]>,
): Record<string, TargetObjectDescribe> {
  const describes: Record<string, TargetObjectDescribe> = {};
  for (const objectData of dataset.objects) {
    const names = new Set<string>();
    for (const record of objectData.records) {
      for (const name of Object.keys(record.fields)) {
        names.add(name);
      }
    }
    describes[objectData.objectApiName] = {
      name: objectData.objectApiName,
      fields: [...names].map((name) => field({ name })),
    };
  }
  for (const [objectApiName, extraFields] of Object.entries(extras ?? {})) {
    describes[objectApiName] = describes[objectApiName] ?? { name: objectApiName, fields: [] };
    describes[objectApiName].fields.push(...extraFields);
  }
  return describes;
}

interface MakeDepsOptions {
  dataset: FrozenDataset;
  describes?: Record<string, TargetObjectDescribe>;
  writer?: FrozenDmlWriter;
  queryImpl?: (orgId: string, soql: string) => Promise<Array<Record<string, unknown>>>;
  config?: FrozenLoadConfig;
  sasDir?: string;
  guard?: ProductionGuard;
  /** The user the session writes as; absent, the target does not say. */
  userId?: string;
}

function makeDeps(options: MakeDepsOptions): FrozenDatasetLoaderDeps & { sasDir: string } {
  const sasDir = options.sasDir ?? makeTmpDir();
  const describes = options.describes ?? describeFromDataset(options.dataset);
  const user = options.userId;
  return {
    orgAccess: {
      query: vi.fn(options.queryImpl ?? (async () => [])),
      describe: vi.fn(async (_org: string, objectApiName: string) => {
        const describe = describes[objectApiName];
        if (!describe) {
          throw new Error(`sObject ${objectApiName} not found`);
        }
        return describe;
      }),
      picklistValues: vi.fn(async () => []),
      ...(user === undefined ? {} : { userId: vi.fn(async () => user) }),
    },
    writer: options.writer ?? makeWriter([]),
    guard: options.guard ?? new ProductionGuard(),
    mockDetector: { areCalloutsMocked: vi.fn(async () => true) },
    recordTypeResolver: { resolveByDeveloperName: vi.fn(async () => '012RT-RESOLVED') },
    mappingStore: new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }),
    config: options.config,
    sasGuard: new SasPathGuard(repoRoot),
    sasDir,
  };
}

function makeOptions(
  deps: FrozenDatasetLoaderDeps & { sasDir: string },
  dataset: FrozenDataset,
  overrides?: Partial<FrozenLoadOptions>,
): FrozenLoadOptions {
  return {
    orgId: '00D-target',
    orgTier: 'development',
    dataset,
    sasDir: deps.sasDir,
    ...overrides,
  };
}

/** Account ← Contact fixture (one account, one contact). */
function makeAccountContactDataset(): FrozenDataset {
  return {
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Account',
        records: [
          {
            referenceId: 'Account-000001',
            fields: { Name: 'Anon Account', ExternalId__c: 'ACC-1' },
          },
        ],
      },
      {
        objectApiName: 'Contact',
        records: [
          {
            referenceId: 'Contact-000001',
            fields: { LastName: 'Doe', AccountId: 'Account-000001', Email: 'a@example.invalid' },
          },
        ],
      },
    ],
    recordTypes: {},
    personContactSidecar: [],
  };
}

describe('FrozenDatasetLoader — guards', () => {
  it('refuses a non-sandbox org before any DML', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    const loader = new FrozenDatasetLoader(deps);

    await expect(
      loader.load(makeOptions(deps, dataset, { orgTier: 'production' })),
    ).rejects.toThrow(LoadGuardError);
    expect(calls).toEqual([]);
  });

  it('aborts before any DML when the guard withholds confirmation', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    // The entry guards only let development/scratch through, and those tiers
    // never ask ProductionGuard for a confirmation — so this is defence in
    // depth against a host-injected guard, not a path the stock guard reaches.
    // The check is stubbed to demand the confirmation the user then declines.
    const guard = new ProductionGuard({ requestConfirmation: async () => false });
    vi.spyOn(guard, 'check').mockReturnValue({
      allowed: true,
      requiresConfirmation: true,
      warnings: [],
      impactSummary: 'INSERT 1 Account record(s)',
    });
    const deps = makeDeps({ dataset, writer: makeWriter(calls), guard });
    const loader = new FrozenDatasetLoader(deps);

    const error: unknown = await loader.load(makeOptions(deps, dataset)).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LoadGuardError);
    expect((error as LoadGuardError).code).toBe('guard-refused');
    // What the panel says it from, as every module's page says a decline.
    expect((error as LoadGuardError).params).toEqual({ decision: 'declined' });
    // Refusal happens on the FIRST batch: nothing reached the target org.
    expect(calls).toEqual([]);
  });

  it('ends the line of the entry guards failed when one refuses the load, saying why', async () => {
    // The line was left at the step that began it: beside the refusal the
    // load ended on, the Load tab showed the guards still being evaluated.
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(
        makeOptions(deps, dataset, {
          orgTier: 'production',
          onProgress: (e) => progress.push(e),
        }),
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LoadGuardError);
    expect(progress.map((e) => [e.phase, e.status, e.message])).toEqual([
      ['guards', 'started', 'Running the safety checks'],
      ['guards', 'error', `Safety checks not passed — ${(error as Error).message}`],
    ]);
  });
});

describe('FrozenDatasetLoader — fresh load', () => {
  it('inserts parents before children, substitutes FKs, persists mapping and contract', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const guard = new ProductionGuard();
    const check = vi.spyOn(guard, 'check');
    const deps = makeDeps({ dataset, writer: makeWriter(calls), guard });
    const progress: string[] = [];
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e.phase) }),
    );

    expect(report.status).toBe('completed');
    // Parents (Account) insert before children (Contact).
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual([
      'insert:Account',
      'insert:Contact',
    ]);
    // The Contact FK carries the REAL Account ID captured at insert.
    const contactPayload = calls[1].payload as Array<Record<string, unknown>>;
    expect(contactPayload[0].AccountId).toBe('REAL-Account-1');
    // referenceId → real ID mapping persisted in the sas.
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.get('Account-000001')).toBe('REAL-Account-1');
    expect(mapping.get('Contact-000001')).toBe('REAL-Contact-2');
    // Counting contract: files minus exclusions.
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Account).toMatchObject({ fromFiles: 1, excluded: 0, expected: 1 });
    expect(contract.objects.Contact).toMatchObject({ fromFiles: 1, excluded: 0, expected: 1 });
    expect(report.mappingPath).toContain('referenceid-mapping.json');
    // The ProductionGuard judges every DML batch of the session —
    // exactly the two inserts of the fixture, no silent extra write.
    expect(check).toHaveBeenCalledTimes(2);
    expect(check.mock.calls[0][0].module).toBe('frozendataset');
    // Progress callbacks for the bridge.
    expect(progress).toContain('guards');
    expect(progress).toContain('insert');
    expect(progress).toContain('done');
  });

  it('removes fields absent from the target and lists them in the report', async () => {
    const dataset = makeAccountContactDataset();
    // Describe echo built BEFORE the ghost field is added: the target does not have it.
    const describes = describeFromDataset(dataset);
    dataset.objects[1].records[0].fields.GhostField__c = 'boo';
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, describes, writer: makeWriter(calls) });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(report.alignment.removals).toEqual([
      {
        objectApiName: 'Contact',
        field: 'GhostField__c',
        reason: 'not-in-target',
        affectedRecords: 1,
      },
    ]);
    const contactPayload = calls.find((c) => c.objectApiName === 'Contact')?.payload as Array<
      Record<string, unknown>
    >;
    expect(contactPayload[0]).not.toHaveProperty('GhostField__c');
  });

  it('excludes an object absent from the target org, lists it, and says the load had errors', async () => {
    // Its records are lost as surely as those of an object the target takes no
    // insert of, which end the load with errors: this one ended completed.
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const describes = describeFromDataset(dataset);
    delete describes.Contact; // Contact does not exist in the target
    const progress: Array<{ objectName?: string; status: string }> = [];
    const deps = makeDeps({ dataset, describes, writer: makeWriter(calls) });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(report.alignment.excludedObjects).toHaveLength(1);
    expect(report.alignment.excludedObjects[0].objectApiName).toBe('Contact');
    // Named by cause, which the panel's copy for the target's admin reads: a
    // deploy, or Read and Create, where the reason is the extension's English.
    expect(report.alignment.excludedObjects[0].cause).toBe('notInTarget');
    // And the org's own words apart, which the panel quotes in its language's sentence.
    expect(report.alignment.excludedObjects[0].detail).toBe('sObject Contact not found');
    expect(calls.map((c) => c.objectApiName)).toEqual(['Account']);
    expect(report.status).toBe('completed-with-errors');
    expect(progress).toContainEqual(
      expect.objectContaining({ objectName: 'Contact', status: 'error' }),
    );
    // Counted with the records the target refused, for the report and the audit trail.
    expect(report.perObject.find((o) => o.objectApiName === 'Contact')).toEqual({
      objectApiName: 'Contact',
      fromFiles: 1,
      inserted: 0,
      reused: 0,
      skippedDuplicates: [],
      failed: [
        {
          objectApiName: 'Contact',
          referenceId: 'Contact-000001',
          errors: [
            'Not present in target org: sObject Contact not found. Deploy it to the target, or ' +
              'give the loading user Read on it, then load again; or leave it out of the ' +
              'configuration (excludedObjects) and extract again',
          ],
        },
      ],
    });
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Contact).toEqual({
      fromFiles: 1,
      exclusionReasons: { 'object-not-loaded': 1 },
      excluded: 1,
      added: 0,
      expected: 0,
    });
  });

  it('sends nothing of an object the target takes no insert of, and says the load had errors', async () => {
    // Run for real, the error log a quote had went to the target, which
    // refused it: "entity type cannot be inserted". Its describe said so.
    const dataset = makeAccountContactDataset();
    dataset.objects.push({
      objectApiName: 'RevenueTransactionErrorLog',
      records: [
        {
          referenceId: 'RevenueTransactionErrorLog-000001',
          fields: { PrimaryRecordId: 'Account-000001', ErrorMessage: 'pricing failed' },
        },
      ],
    });
    const describes = describeFromDataset(dataset);
    describes.RevenueTransactionErrorLog.createable = false;
    const calls: DmlCall[] = [];
    const progress: Array<{ objectName?: string; status: string; message: string }> = [];
    const deps = makeDeps({ dataset, describes, writer: makeWriter(calls) });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(calls.map((c) => c.objectApiName)).toEqual(['Account', 'Contact']);
    expect(report.alignment.excludedObjects).toEqual([
      {
        objectApiName: 'RevenueTransactionErrorLog',
        reason:
          'Not createable in target org: 1 record of the dataset not loaded. Give the loading ' +
          'user Create on it in a permission set, where the platform lets a user create it; ' +
          'otherwise leave it out of the configuration (excludedObjects) and extract again',
        cause: 'notCreateable',
        // How many records it leaves, which the panel counts in its language.
        records: 1,
      },
    ]);
    expect(report.status).toBe('completed-with-errors');
    expect(progress).toContainEqual(
      expect.objectContaining({ objectName: 'RevenueTransactionErrorLog', status: 'error' }),
    );
    expect(
      report.perObject.find((o) => o.objectApiName === 'RevenueTransactionErrorLog'),
    ).toMatchObject({
      inserted: 0,
      reused: 0,
      failed: [
        {
          objectApiName: 'RevenueTransactionErrorLog',
          referenceId: 'RevenueTransactionErrorLog-000001',
          errors: ['Not createable in target org: the running user may not insert it'],
        },
      ],
    });
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.RevenueTransactionErrorLog).toMatchObject({
      exclusionReasons: { 'object-not-loaded': 1 },
      expected: 0,
    });
  });

  it('counts, of an object the target takes no insert of, the records it links and the ones it could not write', async () => {
    // Excluded whole, the standard book the load matches was counted nowhere,
    // and the custom book it had to write was in no failure and no audit.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Pricebook2',
          records: [
            { referenceId: 'Pricebook2-000001', fields: { Name: 'Standard' } },
            { referenceId: 'Pricebook2-000002', fields: { Name: 'Resellers' } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000001',
    };
    const describes = describeFromDataset(dataset);
    describes.Pricebook2.createable = false;
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.includes('IsStandard = true') ? [{ Id: '01sTARGETSTANDARD' }] : [],
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(calls).toEqual([]);
    expect(report.status).toBe('completed-with-errors');
    expect(report.alignment.excludedObjects).toEqual([
      {
        objectApiName: 'Pricebook2',
        reason:
          'Not createable in target org: 1 record of the dataset not loaded. Give the loading ' +
          'user Create on it in a permission set, where the platform lets a user create it; ' +
          'otherwise leave it out of the configuration (excludedObjects) and extract again',
        cause: 'notCreateable',
        records: 1,
      },
    ]);
    expect(report.perObject).toEqual([
      {
        objectApiName: 'Pricebook2',
        fromFiles: 2,
        inserted: 0,
        reused: 1,
        skippedDuplicates: [],
        failed: [
          {
            objectApiName: 'Pricebook2',
            referenceId: 'Pricebook2-000002',
            errors: ['Not createable in target org: the running user may not insert it'],
          },
        ],
      },
    ]);
    // The book it links is in the org, and the verification counts it.
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Pricebook2).toMatchObject({ fromFiles: 2, excluded: 1, expected: 1 });
  });

  it('counts no error for an object the target takes no insert of when it only links its records', async () => {
    // A running user who may not create price books still loads prices into
    // the standard one, which the load matches and never writes.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Pricebook2',
          records: [{ referenceId: 'Pricebook2-000001', fields: { Name: 'Standard' } }],
        },
        {
          objectApiName: 'Product2',
          records: [{ referenceId: 'Product2-000001', fields: { Name: 'A' } }],
        },
        {
          objectApiName: 'PricebookEntry',
          records: [
            {
              referenceId: 'PricebookEntry-000001',
              fields: {
                Pricebook2Id: 'Pricebook2-000001',
                Product2Id: 'Product2-000001',
                UnitPrice: 10,
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000001',
    };
    const describes = describeFromDataset(dataset);
    describes.Pricebook2.createable = false;
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.includes('IsStandard = true') ? [{ Id: '01sTARGETSTANDARD' }] : [],
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(report.status).toBe('completed');
    expect(report.alignment.excludedObjects).toEqual([]);
    expect(calls.map((c) => c.objectApiName)).toEqual(['Product2', 'PricebookEntry']);
    expect(report.perObject.find((o) => o.objectApiName === 'Pricebook2')).toMatchObject({
      inserted: 0,
      reused: 1,
    });
  });

  it('leaves out what the dataset cleared, so the target applies its own default', async () => {
    // '' is how the `clear` generator marks a removed value. Sent as-is, the
    // target read it as a value: an owner "cannot be blank".
    const dataset = makeAccountContactDataset();
    dataset.objects[0].records[0].fields = {
      Name: 'Anon Account',
      OwnerId: '',
      Description: null,
      ExternalId__c: 'ACC-1',
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    const loader = new FrozenDatasetLoader(deps);

    await loader.load(makeOptions(deps, dataset));

    const account = calls.find((c) => c.objectApiName === 'Account')?.payload as Array<
      Record<string, unknown>
    >;
    expect(account[0]).toEqual({ Name: 'Anon Account', ExternalId__c: 'ACC-1' });
  });

  it('leaves an object with no record alone: no describe, no default, no placeholder', async () => {
    // Run for real, the load stopped on "Required field X.Name is absent from
    // the dataset" for an object whose file held no record at all.
    const dataset = makeAccountContactDataset();
    dataset.objects.push({ objectApiName: 'EmptyThing__c', records: [] });
    const calls: DmlCall[] = [];
    const describes = describeFromDataset(dataset, {
      EmptyThing__c: [
        field({ name: 'Name', nillable: false }),
        field({ name: 'Parent__c', type: 'reference', nillable: false, referenceTo: ['Account'] }),
      ],
    });
    const deps = makeDeps({ dataset, describes, writer: makeWriter(calls) });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(report.status).toBe('completed');
    expect(report.placeholders).toEqual([]);
    expect(report.requiredDefaults).toEqual([]);
    expect(calls.map((c) => c.objectApiName)).toEqual(['Account', 'Contact']);
    expect(deps.orgAccess.describe).not.toHaveBeenCalledWith('00D-target', 'EmptyThing__c');
  });

  it('resolves RecordTypeId by DeveloperName, never by label', async () => {
    const dataset = makeAccountContactDataset();
    dataset.recordTypes = {
      Account: [{ name: 'Compte professionnel', developerName: 'Business_Account' }],
      Contact: [],
    };
    dataset.objects[0].records[0].fields.RecordTypeId = 'Compte professionnel';
    const resolveByDeveloperName = vi.fn(async () => '012RT-BUSINESS');
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    deps.recordTypeResolver = { resolveByDeveloperName };
    const loader = new FrozenDatasetLoader(deps);

    await loader.load(makeOptions(deps, dataset));

    expect(resolveByDeveloperName).toHaveBeenCalledWith(
      '00D-target',
      'Account',
      'Business_Account',
    );
    const accountPayload = calls.find((c) => c.objectApiName === 'Account')?.payload as Array<
      Record<string, unknown>
    >;
    expect(accountPayload[0].RecordTypeId).toBe('012RT-BUSINESS');
  });

  it('drops and lists a RecordType the running user cannot use', async () => {
    const dataset = makeAccountContactDataset();
    dataset.objects[0].records[0].fields.RecordTypeId = 'Business';
    dataset.recordTypes = { Account: [{ name: 'Business', developerName: 'Business_Account' }] };
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    deps.recordTypeResolver.resolveByDeveloperName = vi.fn(async () => ({
      unavailable: true as const,
      id: '012RT0000000001AAA',
    }));
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    const account = calls.find((c) => c.objectApiName === 'Account')?.payload as Array<
      Record<string, unknown>
    >;
    expect(account[0]).not.toHaveProperty('RecordTypeId');
    expect(report.alignment.recordTypeIssues).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        recordTypeName: 'Business',
        detail: expect.stringContaining('not available to the running user'),
      }),
    ]);
  });

  it('drops and lists a RecordType unknown to the target org', async () => {
    const dataset = makeAccountContactDataset();
    dataset.recordTypes = {
      Account: [{ name: 'Compte professionnel', developerName: 'Business_Account' }],
      Contact: [],
    };
    dataset.objects[0].records[0].fields.RecordTypeId = 'Compte professionnel';
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    deps.recordTypeResolver = { resolveByDeveloperName: vi.fn(async () => null) };
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(report.alignment.recordTypeIssues).toHaveLength(1);
    expect(report.alignment.recordTypeIssues[0]).toMatchObject({
      objectApiName: 'Account',
      referenceId: 'Account-000001',
      recordTypeName: 'Compte professionnel',
    });
    const accountPayload = calls.find((c) => c.objectApiName === 'Account')?.payload as Array<
      Record<string, unknown>
    >;
    expect(accountPayload[0]).not.toHaveProperty('RecordTypeId');
  });

  describe('a package’s record type beside the org’s own of the same DeveloperName', () => {
    const ORG_OWN = '012RT0000000001AAA';
    const PACKAGED = '012RT0000000002AAA';
    /** A target whose RecordType table answers as an org does, with these Account record types. */
    const targetWith = (
      deps: ReturnType<typeof makeDeps>,
      rows: Array<{ Id: string; NamespacePrefix: string | null }>,
    ) => {
      deps.orgAccess.query = vi.fn(async (_org: string, soql: string) =>
        soql.includes('FROM RecordType') && soql.includes("DeveloperName = 'Retail'")
          ? rows.map((row) => ({ ...row, DeveloperName: 'Retail' }))
          : [],
      );
      deps.recordTypeResolver = new TargetRecordTypeIdResolver(deps.orgAccess);
    };
    const accountTypeSent = (calls: DmlCall[]) =>
      (
        calls.find((c) => c.objectApiName === 'Account')?.payload as Array<Record<string, unknown>>
      )[0].RecordTypeId;

    it('loads a dataset extracted with namespaces as the same package’s record type', async () => {
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = {
        Account: [
          { name: 'Retail (org)', developerName: 'Retail', namespacePrefix: null },
          { name: 'Retail (package)', developerName: 'Retail', namespacePrefix: 'ns' },
        ],
      };
      dataset.objects[0].records[0].fields.RecordTypeId = 'Retail (package)';
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls) });
      targetWith(deps, [
        { Id: ORG_OWN, NamespacePrefix: null },
        { Id: PACKAGED, NamespacePrefix: 'ns' },
      ]);

      await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(accountTypeSent(calls)).toBe(PACKAGED);
    });

    it('never loads a package’s record type as the org’s own of its DeveloperName', async () => {
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = {
        Account: [{ name: 'Retail', developerName: 'Retail', namespacePrefix: 'ns' }],
      };
      dataset.objects[0].records[0].fields.RecordTypeId = 'Retail';
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls) });
      targetWith(deps, [{ Id: ORG_OWN, NamespacePrefix: null }]);

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(accountTypeSent(calls)).toBeUndefined();
      expect(report.alignment.recordTypeIssues).toEqual([
        expect.objectContaining({
          recordTypeName: 'Retail',
          detail: 'RecordType ns__Retail not found in target org — RecordTypeId dropped',
        }),
      ]);
    });

    it('loads as before a dataset extracted without namespaces whose name the target holds once', async () => {
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = { Account: [{ name: 'Retail', developerName: 'Retail' }] };
      dataset.objects[0].records[0].fields.RecordTypeId = 'Retail';
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls) });
      targetWith(deps, [{ Id: PACKAGED, NamespacePrefix: 'ns' }]);

      await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(accountTypeSent(calls)).toBe(PACKAGED);
    });

    it('refuses a dataset extracted without namespaces whose name the target holds twice, writing nothing', async () => {
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = { Account: [{ name: 'Retail', developerName: 'Retail' }] };
      dataset.objects[0].records[0].fields.RecordTypeId = 'Retail';
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls) });
      targetWith(deps, [
        { Id: ORG_OWN, NamespacePrefix: null },
        { Id: PACKAGED, NamespacePrefix: 'ns' },
      ]);

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LoadConfigError);
      expect((error as Error).message).toBe(
        'The dataset names Account record type Retail without its namespace — it was extracted ' +
          "before SandForge read one — and Retail names 2 Account record types in the target org: Retail, the org's own " +
          'and ns__Retail, of package ns. Extract the dataset again: a dataset extracted now ' +
          'names each record type with its namespace. Nothing was written.',
      );
      // Named for the panel to say it in the interface language.
      expect((error as LoadConfigError).recordTypesUntold).toEqual({
        reason: 'namespace',
        objectApiName: 'Account',
        name: 'Retail',
        recordTypes: ['Retail', 'ns__Retail'],
      });
      expect(calls).toEqual([]);
    });

    it('loads each record as the record type it kept the name of, where two of the object share its label', async () => {
      // Named by its label alone, which a package's record type and the org's
      // own shared, a record left nothing to tell which it had: the load was
      // refused.
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = {
        Account: [
          { name: 'Retail', developerName: 'Retail', namespacePrefix: null },
          { name: 'Retail', developerName: 'Retail', namespacePrefix: 'ns' },
        ],
      };
      const [account] = dataset.objects[0].records;
      account.fields.RecordTypeId = 'Retail';
      account.recordTypeDeveloperName = 'ns__Retail';
      dataset.objects[0].records.push({
        referenceId: 'Account-000002',
        fields: { Name: 'Anon Account 2', RecordTypeId: 'Retail' },
        recordTypeDeveloperName: 'Retail',
      });
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls) });
      targetWith(deps, [
        { Id: ORG_OWN, NamespacePrefix: null },
        { Id: PACKAGED, NamespacePrefix: 'ns' },
      ]);

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      const sent = calls.find((c) => c.objectApiName === 'Account')?.payload as Array<
        Record<string, unknown>
      >;
      expect(sent.map((row) => row.RecordTypeId)).toEqual([PACKAGED, ORG_OWN]);
      expect(report.alignment.recordTypeIssues).toEqual([]);
    });

    it('refuses a dataset extracted before records kept their record type’s name, whose label two record types share', async () => {
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = {
        Account: [
          { name: 'Retail', developerName: 'Retail', namespacePrefix: null },
          { name: 'Retail', developerName: 'Retail', namespacePrefix: 'ns' },
        ],
      };
      dataset.objects[0].records[0].fields.RecordTypeId = 'Retail';
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls) });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset))
        .catch((e: unknown) => e);

      expect((error as Error).message).toBe(
        'The dataset\'s Account records name record type "Retail" by its label, which Retail and ' +
          'ns__Retail share in the source: which one each record had cannot be told, the dataset ' +
          "having been extracted before SandForge kept each record's record type by its name. " +
          'Extract the dataset again. Nothing was written.',
      );
      // Its words were English in every locale: the panel says them from this.
      expect((error as LoadConfigError).recordTypesUntold).toEqual({
        reason: 'label',
        objectApiName: 'Account',
        name: 'Retail',
        recordTypes: ['Retail', 'ns__Retail'],
      });
      expect(calls).toEqual([]);
    });

    it('refuses such a dataset at its gate, before the mute and the checkpoint are taken, on the line of the record types', async () => {
      // Refused only once the load had started, it had the bypass assigned,
      // then taken back, for a load that wrote nothing: run for real on a trap
      // org, three times for three refusals.
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = {
        Account: [
          { name: 'Retail', developerName: 'Retail', namespacePrefix: null },
          { name: 'Retail', developerName: 'Retail', namespacePrefix: 'ns' },
        ],
      };
      dataset.objects[0].records[0].fields.RecordTypeId = 'Retail';
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls) });
      const lines: FrozenLoadProgressEvent[] = [];

      const error: unknown = await new FrozenDatasetLoader(deps)
        .gateLoad({ ...makeOptions(deps, dataset), onProgress: (event) => lines.push(event) })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(LoadConfigError);
      expect((error as LoadConfigError).recordTypesUntold).toMatchObject({ reason: 'label' });
      expect(lines.map((line) => [line.phase, line.status])).toEqual([
        ['align', 'started'],
        ['align', 'error'],
      ]);
      expect(vi.mocked(deps.orgAccess.describe)).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    });

    it('lets through its gate a dataset whose records each kept the name of their record type', async () => {
      const dataset = makeAccountContactDataset();
      dataset.recordTypes = {
        Account: [
          { name: 'Retail', developerName: 'Retail', namespacePrefix: null },
          { name: 'Retail', developerName: 'Retail', namespacePrefix: 'ns' },
        ],
      };
      dataset.objects[0].records[0].fields.RecordTypeId = 'Retail';
      dataset.objects[0].records[0].recordTypeDeveloperName = 'ns__Retail';
      const deps = makeDeps({ dataset, writer: makeWriter([]) });

      await expect(
        new FrozenDatasetLoader(deps).gateLoad(makeOptions(deps, dataset)),
      ).resolves.toBe('allowed');
    });
  });

  it('ends the line of the alignment failed when a record type cannot be read, saying why', async () => {
    // The line was left at the step that began it: beside the error the load
    // ended on, the Load tab showed the record types still being resolved.
    const dataset = makeAccountContactDataset();
    dataset.objects[0].records[0].fields.RecordTypeId = 'Business';
    dataset.recordTypes = { Account: [{ name: 'Business', developerName: 'Business_Account' }] };
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    deps.recordTypeResolver.resolveByDeveloperName = vi.fn(async () => {
      throw new Error('INVALID_SESSION_ID: Session expired or invalid');
    });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
      .catch((e: unknown) => e);

    expect((error as Error).message).toBe('INVALID_SESSION_ID: Session expired or invalid');
    expect(calls).toEqual([]);
    expect(progress.filter((e) => e.phase === 'align').map((e) => [e.status, e.message])).toEqual([
      ['started', 'Resolving record types'],
      ['error', 'Schema not aligned — INVALID_SESSION_ID: Session expired or invalid'],
    ]);
  });

  it('ends the line of the mapping of earlier loads failed when it cannot be read, saying why', async () => {
    // Read with no line open, a mapping the load could not read showed only
    // in the error banner, the Load tab's last line saying the entry guards
    // had passed.
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    fs.writeFileSync(
      path.join(deps.sasDir, 'referenceid-mapping.json'),
      '{"version": 1, "mapping": {',
    );

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
      .catch((e: unknown) => e);

    expect((error as Error).message).toContain(
      'does not read as JSON: a write of it was cut short',
    );
    expect(calls).toEqual([]);
    expect(progress.map((e) => [e.phase, e.status, e.message])).toEqual([
      ['guards', 'started', 'Running the safety checks'],
      ['guards', 'done', 'Safety checks passed'],
      ['mapping', 'started', 'Reading the mapping of earlier loads'],
      ['mapping', 'error', `Mapping not read, nothing written — ${(error as Error).message}`],
    ]);
  });

  it('does not say nothing was written when the mapping breaks as the load writes', async () => {
    // The load reads the mapping again to keep what it wrote with the loads
    // before it: cut short meanwhile, the error ended a load that had
    // created records on "Nothing was written."
    const dataset = makeAccountContactDataset();
    const writer = makeWriter([]);
    const deps = makeDeps({ dataset, writer });
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<typeof insert>) => {
      fs.writeFileSync(
        path.join(deps.sasDir, 'referenceid-mapping.json'),
        '{"version": 1, "mapping": {',
      );
      return insert(...args);
    });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect((error as Error).message).toContain('does not read as JSON');
    expect((error as Error).message).toContain('created 2 record(s) (Account: 1, Contact: 1)');
    expect((error as Error).message).not.toContain('Nothing was written');
  });

  it('says on a line of its own how many earlier loads the mapping names', async () => {
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset });
    const loader = new FrozenDatasetLoader(deps);
    await loader.load(makeOptions(deps, dataset));

    await loader.load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }));

    expect(progress.filter((e) => e.phase === 'mapping').map((e) => [e.status, e.message])).toEqual(
      [
        ['started', 'Reading the mapping of earlier loads'],
        ['done', 'Mapping read: 1 earlier load(s)'],
      ],
    );
  });
});

describe('FrozenDatasetLoader — required lookup placeholder', () => {
  it('creates ONE named, record-typed placeholder and points records at it', async () => {
    const dataset = makeAccountContactDataset();
    const describes = describeFromDataset(dataset, {
      Contact: [
        field({
          name: 'Mandatory_Lookup__c',
          type: 'reference',
          nillable: false,
          referenceTo: ['Account'],
        }),
      ],
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter(calls),
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': {
            name: 'TECH_PLACEHOLDER_DO_NOT_USE',
            recordTypeDeveloperName: 'Business_Account',
          },
        },
      },
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    // Placeholder inserted on Account FIRST (Contacts point at it).
    expect(calls[0]).toMatchObject({ op: 'insert', objectApiName: 'Account' });
    const placeholderPayload = calls[0].payload as Array<Record<string, unknown>>;
    expect(placeholderPayload[0]).toEqual({
      Name: 'TECH_PLACEHOLDER_DO_NOT_USE',
      RecordTypeId: '012RT-RESOLVED',
    });
    const contactPayload = calls.find((c) => c.objectApiName === 'Contact')?.payload as Array<
      Record<string, unknown>
    >;
    expect(contactPayload[0].Mandatory_Lookup__c).toBe('REAL-Account-1');
    // Listed in the report, persisted in the mapping, counted in the contract.
    expect(report.placeholders).toEqual([
      {
        objectApiName: 'Contact',
        field: 'Mandatory_Lookup__c',
        placeholderObjectApiName: 'Account',
        placeholderName: 'TECH_PLACEHOLDER_DO_NOT_USE',
        placeholderId: 'REAL-Account-1',
        affectedRecords: 1,
      },
    ]);
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.get('placeholder:Account:Contact.Mandatory_Lookup__c')).toBe('REAL-Account-1');
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Account).toMatchObject({ fromFiles: 1, added: 1, expected: 2 });
  });

  it('fails with an actionable error when no placeholder is configured', async () => {
    const dataset = makeAccountContactDataset();
    const describes = describeFromDataset(dataset, {
      Contact: [
        field({
          name: 'Mandatory_Lookup__c',
          type: 'reference',
          nillable: false,
          referenceTo: ['Account'],
        }),
      ],
    });
    const deps = makeDeps({ dataset, describes });
    const loader = new FrozenDatasetLoader(deps);

    await expect(loader.load(makeOptions(deps, dataset))).rejects.toThrow(LoadConfigError);
    await expect(loader.load(makeOptions(deps, dataset))).rejects.toThrow(
      /requiredLookupPlaceholders\["Contact\.Mandatory_Lookup__c"\]/,
    );
  });
});

describe('FrozenDatasetLoader — required fields the dataset leaves empty', () => {
  it('lists every gap in one refusal, and writes nothing', async () => {
    // One lookup has its placeholder declared, two scalars have no default.
    // Checked one at a time, the load created the placeholder and then
    // stopped on the first default: a technical record left in the target,
    // and one gap reported per attempt.
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const describes = describeFromDataset(dataset, {
      Contact: [
        field({
          name: 'Mandatory_Lookup__c',
          type: 'reference',
          nillable: false,
          referenceTo: ['Account'],
        }),
        field({ name: 'Region__c', nillable: false }),
      ],
      Account: [field({ name: 'Tier__c', nillable: false })],
    });
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter(calls),
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
        },
      },
    });
    const loader = new FrozenDatasetLoader(deps);

    const refusal = await loader.load(makeOptions(deps, dataset)).catch((e: unknown) => e);

    expect(refusal).toBeInstanceOf(LoadConfigError);
    const message = (refusal as Error).message;
    expect(message).toContain('requiredFieldDefaults["Account.Tier__c"]');
    expect(message).toContain('requiredFieldDefaults["Contact.Region__c"]');
    expect(message).toContain('Nothing was written.');
    expect(calls).toEqual([]);
  });

  it('refuses a placeholder whose record type the target lacks before creating any', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const describes = describeFromDataset(dataset, {
      Contact: [
        field({
          name: 'Mandatory_Lookup__c',
          type: 'reference',
          nillable: false,
          referenceTo: ['Account'],
        }),
      ],
    });
    const deps = makeDeps({
      dataset,
      describes,
      writer: makeWriter(calls),
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': {
            name: 'TECH_PLACEHOLDER_DO_NOT_USE',
            recordTypeDeveloperName: 'Missing_RT',
          },
        },
      },
    });
    deps.recordTypeResolver.resolveByDeveloperName = vi.fn(async () => null);
    const loader = new FrozenDatasetLoader(deps);

    await expect(loader.load(makeOptions(deps, dataset))).rejects.toThrow(
      /record type Missing_RT is not on Account/,
    );
    expect(calls).toEqual([]);
  });

  it('ends the line of their check failed when the configuration leaves one uncovered, saying why', async () => {
    // The line was left at the step that began it, beside the refusal the
    // load ended on.
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      describes: describeFromDataset(dataset, {
        Contact: [field({ name: 'Region__c', nillable: false })],
      }),
    });

    const refusal: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
      .catch((e: unknown) => e);

    expect(refusal).toBeInstanceOf(LoadConfigError);
    expect(
      progress.filter((e) => e.phase === 'placeholders').map((e) => [e.status, e.message]),
    ).toEqual([
      ['started', 'Checking required fields'],
      ['error', `Required fields not covered — ${(refusal as Error).message}`],
    ]);
  });

  it('says their check alone when they need no placeholder: a default writes nothing', async () => {
    // A default goes into the records the load sends, with no write of its
    // own: the check's line is the only one.
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      describes: describeFromDataset(dataset, {
        Contact: [field({ name: 'Region__c', nillable: false })],
      }),
      config: { requiredFieldDefaults: { 'Contact.Region__c': 'EMEA' } },
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
    );

    expect(report.requiredDefaults).toEqual([
      { objectApiName: 'Contact', field: 'Region__c', value: 'EMEA', affectedRecords: 1 },
    ]);
    expect(
      progress.filter((e) => e.phase === 'placeholders').map((e) => [e.status, e.message]),
    ).toEqual([
      ['started', 'Checking required fields'],
      ['done', 'Required fields checked'],
    ]);
  });

  describe('of the records it only links', () => {
    /**
     * Two price books, the standard one the load matches and one it writes,
     * and a selling model the target already holds under its key — each with
     * the name the rules cleared.
     */
    function linkedDataset(): FrozenDataset {
      return {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Pricebook2',
            records: [
              { referenceId: 'Pricebook2-000001', fields: { Name: '' } },
              { referenceId: 'Pricebook2-000002', fields: { Name: '' } },
            ],
          },
          {
            objectApiName: 'ProductSellingModel',
            records: [
              {
                referenceId: 'ProductSellingModel-000001',
                fields: {
                  Name: '',
                  SellingModelType: 'OneTime',
                  PricingTerm: null,
                  PricingTermUnit: null,
                },
              },
            ],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
        standardPricebook: 'Pricebook2-000001',
      };
    }

    /** The target: both objects want a name, and it holds the book and the model. */
    function linkingTarget(dataset: FrozenDataset) {
      const describes = describeFromDataset(dataset);
      for (const describe of Object.values(describes)) {
        describe.fields = describe.fields.map((f) =>
          f.name === 'Name' ? { ...f, nillable: false } : f,
        );
      }
      const queryImpl = async (_org: string, soql: string) => {
        if (soql.includes('IsStandard = true')) return [{ Id: '01sTARGETSTANDARD' }];
        if (soql.includes('FROM ProductSellingModel WHERE')) return [{ Id: '0jPTARGETONETIME' }];
        return [];
      };
      return { describes, queryImpl };
    }

    it('asks no default for a field the rules cleared on a record it never writes', async () => {
      // Asked, the load refused to write anything until a name was declared
      // for a selling model it only links.
      const dataset = linkedDataset();
      dataset.objects = dataset.objects.filter((o) => o.objectApiName === 'ProductSellingModel');
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, writer: makeWriter(calls), ...linkingTarget(dataset) });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(report.status).toBe('completed');
      expect(report.requiredDefaults).toEqual([]);
      expect(calls).toEqual([]);
      expect(report.perObject.find((o) => o.objectApiName === 'ProductSellingModel')).toMatchObject(
        { inserted: 0, reused: 1 },
      );
    });

    it('asks it for the records it writes, and fills only those', async () => {
      // The standard book is matched, the other one written: its name is what
      // the default is for, and the report counts the one record it went into.
      const dataset = linkedDataset();
      const calls: DmlCall[] = [];
      const deps = makeDeps({
        dataset,
        writer: makeWriter(calls),
        ...linkingTarget(dataset),
        config: { requiredFieldDefaults: { 'Pricebook2.Name': 'Loaded book' } },
      });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(report.requiredDefaults).toEqual([
        { objectApiName: 'Pricebook2', field: 'Name', value: 'Loaded book', affectedRecords: 1 },
      ]);
      expect(calls.map((c) => [c.objectApiName, c.payload])).toEqual([
        ['Pricebook2', [{ Name: 'Loaded book' }]],
      ]);
    });
  });
});

describe('FrozenDatasetLoader — insertion order', () => {
  it('keeps a cycle together and loads what depends on it after it', async () => {
    // Account → its key Contact, Contact → its Account: a cycle. The
    // relation between them needs both. Ordered by a sort that gave up at the
    // first cycle, the relation went in alphabetically — before its Contact.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [
            {
              referenceId: 'Account-000001',
              fields: { Name: 'A', KeyContact__c: 'Contact-000001' },
            },
          ],
        },
        {
          objectApiName: 'AccountContactRelation',
          records: [
            {
              referenceId: 'AccountContactRelation-000001',
              fields: { AccountId: 'Account-000001', ContactId: 'Contact-000001' },
            },
          ],
        },
        {
          objectApiName: 'Contact',
          records: [
            {
              referenceId: 'Contact-000001',
              fields: { LastName: 'Doe', AccountId: 'Account-000001' },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    const filledIn: string[] = [];
    const deps = makeDeps({
      dataset,
      writer: {
        ...writer,
        update: async (org, name, records) => {
          filledIn.push(...records.map((record) => String(record['Id'])).filter(fillsIn));
          return writer.update(org, name, records);
        },
      },
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    // The lookup it owed a record it created: `fillingIn`.
    expect(filledIn).toEqual(['REAL-Account-1']);
    expect(calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName)).toEqual([
      'Account',
      'Contact',
      'AccountContactRelation',
    ]);
    const relation = calls.find((c) => c.objectApiName === 'AccountContactRelation')
      ?.payload as Array<Record<string, unknown>>;
    expect(relation[0]).toEqual({ AccountId: 'REAL-Account-1', ContactId: 'REAL-Contact-2' });
    expect(report.pass2.unresolved).toEqual([]);
  });

  it('inside a cycle, loads first what a required lookup points at', async () => {
    // Alpha__c must name its Zulu__c; Zulu__c may name an Alpha__c. In
    // alphabetical order Alpha__c went first, with the required lookup empty.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Alpha__c',
          records: [{ referenceId: 'Alpha__c-000001', fields: { Zulu__c: 'Zulu__c-000001' } }],
        },
        {
          objectApiName: 'Zulu__c',
          records: [{ referenceId: 'Zulu__c-000001', fields: { Alpha__c: 'Alpha__c-000001' } }],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const describes: Record<string, TargetObjectDescribe> = {
      Alpha__c: {
        name: 'Alpha__c',
        fields: [
          field({ name: 'Zulu__c', type: 'reference', nillable: false, referenceTo: ['Zulu__c'] }),
        ],
      },
      Zulu__c: {
        name: 'Zulu__c',
        fields: [field({ name: 'Alpha__c', type: 'reference', referenceTo: ['Alpha__c'] })],
      },
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, describes, writer: makeWriter(calls) });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName)).toEqual([
      'Zulu__c',
      'Alpha__c',
    ]);
    const alpha = calls.find((c) => c.objectApiName === 'Alpha__c')?.payload as Array<
      Record<string, unknown>
    >;
    expect(alpha[0].Zulu__c).toBe('REAL-Zulu__c-1');
    // The optional side waits for pass 2, as a cycle FK always has.
    expect(report.pass2.resolved).toBe(1);
  });
});

describe('FrozenDatasetLoader — records the platform owns', () => {
  it('matches the standard price book and writes standard prices before custom ones', async () => {
    // The target takes no custom price for a product without a standard one,
    // and every org has exactly one standard book, which none can create.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Pricebook2',
          records: [
            { referenceId: 'Pricebook2-000001', fields: { Name: 'Resellers' } },
            { referenceId: 'Pricebook2-000002', fields: { Name: 'Standard' } },
          ],
        },
        {
          objectApiName: 'Product2',
          records: [{ referenceId: 'Product2-000001', fields: { Name: 'A' } }],
        },
        {
          objectApiName: 'PricebookEntry',
          records: [
            {
              referenceId: 'PricebookEntry-000001',
              fields: {
                Pricebook2Id: 'Pricebook2-000001',
                Product2Id: 'Product2-000001',
                UnitPrice: 9,
              },
            },
            {
              referenceId: 'PricebookEntry-000002',
              fields: {
                Pricebook2Id: 'Pricebook2-000002',
                Product2Id: 'Product2-000001',
                UnitPrice: 10,
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000002',
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.includes('IsStandard = true') ? [{ Id: '01sTARGETSTANDARD' }] : [],
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    const books = calls.filter((c) => c.objectApiName === 'Pricebook2');
    expect(books.flatMap((c) => c.payload as unknown[])).toEqual([{ Name: 'Resellers' }]);
    const prices = calls.filter((c) => c.objectApiName === 'PricebookEntry');
    expect(
      prices.map((c) => (c.payload as Array<Record<string, unknown>>)[0].Pricebook2Id),
    ).toEqual(['01sTARGETSTANDARD', 'REAL-Pricebook2-1']);
    expect(report.perObject.find((o) => o.objectApiName === 'Pricebook2')).toMatchObject({
      fromFiles: 2,
      inserted: 1,
      reused: 1,
    });
    expect(report.perObject.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
      fromFiles: 2,
      inserted: 2,
    });
  });

  it('finds the direct relation the platform made instead of inserting it again', async () => {
    // A Contact inserted with an AccountId gets its direct relation from
    // Salesforce; inserted a second time it is refused: "the contact already
    // has a relationship with this account".
    const dataset = makeAccountContactDataset();
    dataset.objects.push({
      objectApiName: 'AccountContactRelation',
      records: [
        {
          referenceId: 'AccountContactRelation-000001',
          fields: { AccountId: 'Account-000001', ContactId: 'Contact-000001' },
        },
      ],
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.includes('FROM AccountContactRelation WHERE IsDirect = true')
          ? [{ Id: '07kDIRECT', AccountId: 'REAL-Account-1', ContactId: 'REAL-Contact-2' }]
          : [],
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(calls.map((c) => c.objectApiName)).not.toContain('AccountContactRelation');
    expect(
      report.perObject.find((o) => o.objectApiName === 'AccountContactRelation'),
    ).toMatchObject({ fromFiles: 1, inserted: 0, reused: 1, failed: [] });
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.get('AccountContactRelation-000001')).toBe('07kDIRECT');
  });

  it('counts in its preview the direct relation of a contact it inserts as linked, written by the platform, as the load links it', async () => {
    // Its dry run said "AccountContactRelation: 1 to insert" of a load that
    // inserted none and linked the one the platform wrote with the contact.
    const dataset = makeAccountContactDataset();
    dataset.objects.push({
      objectApiName: 'AccountContactRelation',
      records: [
        {
          referenceId: 'AccountContactRelation-000001',
          fields: { AccountId: 'Account-000001', ContactId: 'Contact-000001' },
        },
      ],
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.includes('FROM AccountContactRelation WHERE IsDirect = true')
          ? [{ Id: '07kDIRECT', AccountId: 'REAL-Account-1', ContactId: 'REAL-Contact-2' }]
          : [],
    });
    const loader = new FrozenDatasetLoader(deps);

    const plan = await loader.planLoad(makeOptions(deps, dataset));

    expect(plan.perObject.find((o) => o.objectApiName === 'AccountContactRelation')).toMatchObject({
      fromFiles: 1,
      toInsert: 0,
      writtenByThePlatform: 1,
    });
    expect(loadPlanRecords(plan)).toBe(2);
    expect(calls).toEqual([]);
    // What the load then inserts, as its preview counted it.
    const report = await loader.load(makeOptions(deps, dataset));
    expect(report.perObject.reduce((sum, o) => sum + o.inserted, 0)).toBe(loadPlanRecords(plan));
  });

  it('counts to insert a relation of a contact to another account than the one it goes in with', async () => {
    const dataset = makeAccountContactDataset();
    dataset.objects[0].records.push({
      referenceId: 'Account-000002',
      fields: { Name: 'Other Account', ExternalId__c: 'ACC-2' },
    });
    dataset.objects.push({
      objectApiName: 'AccountContactRelation',
      records: [
        {
          referenceId: 'AccountContactRelation-000001',
          fields: { AccountId: 'Account-000002', ContactId: 'Contact-000001' },
        },
      ],
    });
    const deps = makeDeps({ dataset, writer: makeWriter([]), queryImpl: async () => [] });

    const plan = await new FrozenDatasetLoader(deps).planLoad(makeOptions(deps, dataset));

    // No direct relation of the platform's stands for it: the load inserts it.
    const relations = plan.perObject.find((o) => o.objectApiName === 'AccountContactRelation');
    expect(relations).toMatchObject({ toInsert: 1 });
    expect(relations).not.toHaveProperty('writtenByThePlatform');
  });

  it('keeps the direct relation with the contact it inserted, which a removal neither takes nor keeps', async () => {
    // "To remove a direct relationship between a contact and an account,
    // change the contact's primary account or delete the contact": counted
    // among the linked records, the removal's confirmation said it stayed in
    // the org, though it goes with the contact.
    const dataset = makeAccountContactDataset();
    dataset.objects.push({
      objectApiName: 'AccountContactRelation',
      records: [
        {
          referenceId: 'AccountContactRelation-000001',
          fields: { AccountId: 'Account-000001', ContactId: 'Contact-000001' },
        },
      ],
    });
    const RELATION = '07k000000000001AAA';
    const deps = makeDeps({
      dataset,
      queryImpl: async (_org, soql) =>
        soql.includes('FROM AccountContactRelation WHERE IsDirect = true')
          ? [{ Id: RELATION, AccountId: 'REAL-Account-1', ContactId: 'REAL-Contact-2' }]
          : [],
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const recorded = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).recorded();
    expect(recorded?.withTheirRecord).toEqual({
      'AccountContactRelation-000001': 'Contact-000001',
    });
    expect(recorded?.mapping.get('AccountContactRelation-000001')).toBe(RELATION);
    expect(recorded && loadRecordsInfo(recorded).linked).toBe(0);
    expect(recorded && loadCreatedRecords(recorded).flatMap(({ ids }) => ids)).not.toContain(
      RELATION,
    );
  });
});

describe('FrozenDatasetLoader — a load of thousands of contacts', () => {
  /** An id of `prefix` the target gives a record, numbered, in its 18 characters. */
  const targetId = (prefix: string, n: number): string =>
    `${prefix}${String(n).padStart(12, '0')}AAA`;

  it('links the direct relation of each of 3 500 contacts, the target refusing a URL past what it holds', async () => {
    // A replay of a checkpoint of 3 468 contacts read the relations the
    // platform wrote with them in one statement, every contact in its URL:
    // the org answered 431, and the load stopped after 3 900 records.
    const accounts = 35;
    const contacts = 3_500;
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: Array.from({ length: accounts }, (_, i) => ({
            referenceId: `Account-${String(i + 1).padStart(6, '0')}`,
            fields: { Name: `Account ${i + 1}` },
          })),
        },
        {
          objectApiName: 'Contact',
          records: Array.from({ length: contacts }, (_, i) => ({
            referenceId: `Contact-${String(i + 1).padStart(6, '0')}`,
            fields: {
              LastName: `Contact ${i + 1}`,
              AccountId: `Account-${String((i % accounts) + 1).padStart(6, '0')}`,
            },
          })),
        },
        {
          objectApiName: 'AccountContactRelation',
          records: Array.from({ length: contacts }, (_, i) => ({
            referenceId: `AccountContactRelation-${String(i + 1).padStart(6, '0')}`,
            fields: {
              AccountId: `Account-${String((i % accounts) + 1).padStart(6, '0')}`,
              ContactId: `Contact-${String(i + 1).padStart(6, '0')}`,
            },
          })),
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    // The target: ids of the shape it gives, the account each contact went in
    // with, and the direct relation the platform wrote with each contact.
    const prefixes: Record<string, string> = { Account: '001', Contact: '003' };
    const accountOf = new Map<string, string>();
    let made = 0;
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    writer.insert = vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'insert', objectApiName, payload: records });
        return records.map((record) => {
          const id = targetId(prefixes[objectApiName] ?? 'a0X', ++made);
          if (objectApiName === 'Contact') accountOf.set(id, String(record.AccountId));
          return { id, success: true, errors: [] };
        });
      },
    );
    const asked: string[] = [];
    const deps = makeDeps({
      dataset,
      writer,
      queryImpl: async (_org, soql) => {
        asked.push(soql);
        if (wireLength(soql) > MOST_WIRE_CHARS) {
          throw Object.assign(new Error('Request Header Fields Too Large'), {
            name: 'ERROR_HTTP_431',
            errorCode: 'ERROR_HTTP_431',
          });
        }
        if (!soql.includes('FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN')) {
          return [];
        }
        const ids = [...soql.matchAll(/'(003\w+)'/g)].map(([, id]) => id);
        return ids.map((id, n) => ({
          Id: targetId('07k', n + 1),
          AccountId: accountOf.get(id),
          ContactId: id,
        }));
      },
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(report.status).toBe('completed');
    expect(
      report.perObject.find((o) => o.objectApiName === 'AccountContactRelation'),
    ).toMatchObject({ fromFiles: contacts, inserted: 0, reused: contacts, failed: [] });
    expect(calls.map((c) => c.objectApiName)).not.toContain('AccountContactRelation');
    expect(asked.filter((soql) => wireLength(soql) > MOST_WIRE_CHARS)).toEqual([]);
  });
});

describe('FrozenDatasetLoader — what removing the load takes', () => {
  /** What the load's mapping says of it, read as the removal reads it. */
  async function recorded(sasDir: string) {
    return new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).recorded();
  }

  it('keeps in the sas what each batch created as it answers, before the object is written whole, and lets it go once the mapping holds it', async () => {
    // Kept at the load's end only, a load whose process was killed during
    // the contacts left the account and the first contacts in the target,
    // and nothing in the sas named them.
    const dataset = makeAccountContactDataset();
    dataset.objects[1].records.push({
      referenceId: 'Contact-000002',
      fields: { LastName: 'Roe', AccountId: 'Account-000001' },
    });
    const ids: Record<string, string[]> = {
      Account: ['001XX00000AbCdEAAA'],
      Contact: ['003XX00000AbCdEAAA', '003XX00000FgHiJAAA'],
    };
    let journalDuringTheContacts: string | undefined;
    const sasDir = makeTmpDir();
    const writer: FrozenDmlWriter = {
      ...makeWriter([]),
      insert: vi.fn<FrozenDmlWriter['insert']>(async (_org, objectApiName, records, onAnswered) => {
        const outcomes = records.map((_record, index) => ({
          id: ids[objectApiName]?.[index] ?? '',
          success: true,
          errors: [],
        }));
        if (objectApiName !== 'Contact') {
          onAnswered?.(0, outcomes);
          return outcomes;
        }
        // The first batch answers; while the second is under way, the sas
        // holds what the account and the first batch created.
        onAnswered?.(0, outcomes.slice(0, 1));
        await vi.waitFor(() => {
          const name = fs.readdirSync(sasDir).find((file) => file.endsWith('.ndjson'));
          const text = name ? fs.readFileSync(path.join(sasDir, name), 'utf8') : '';
          expect(text).toContain('Contact-000001');
          journalDuringTheContacts = text;
        });
        onAnswered?.(1, outcomes.slice(1));
        return outcomes;
      }),
    };
    const deps = makeDeps({ dataset, writer, sasDir });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(loadOfJournal(journalDuringTheContacts ?? '')?.load).toMatchObject({
      mapping: { 'Account-000001': ids.Account[0], 'Contact-000001': ids.Contact[0] },
      created: [
        { objectApiName: 'Account', referenceIds: ['Account-000001'] },
        { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
      ],
    });
    // Once the mapping is written, the journal goes.
    expect(fs.readdirSync(sasDir).filter((name) => name.endsWith('.ndjson'))).toEqual([]);
    expect((await recorded(sasDir))?.created).toEqual([
      { objectApiName: 'Account', referenceIds: ['Account-000001'] },
      { objectApiName: 'Contact', referenceIds: ['Contact-000001', 'Contact-000002'] },
    ]);
  });

  it('keeps with its mapping a record a Bulk API job created that no row was matched to, for its removal to take', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    const writer: FrozenDmlWriter = {
      ...makeWriter([]),
      insert: vi.fn<FrozenDmlWriter['insert']>(async (_org, objectApiName, records, onAnswered) => {
        const outcomes = records.map((_record, index) =>
          objectApiName === 'Contact'
            ? { success: false, errors: ['No result returned by Bulk API job'] }
            : { id: `001XX0000${index}AbCdEAAA`, success: true, errors: [] },
        );
        if (objectApiName === 'Contact') {
          onAnswered?.(0, outcomes, undefined, {
            job: '750XX00000AbCdEAAA',
            ids: ['003XX00000AbCdEAAA'],
            created: ['003XX00000AbCdEAAA'],
          });
        } else onAnswered?.(0, outcomes);
        return outcomes;
      }),
    };
    const deps = makeDeps({ dataset, writer, sasDir });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const contacts = report.perObject.find((o) => o.objectApiName === 'Contact');
    expect(contacts).toMatchObject({ inserted: 0, failed: [{ referenceId: 'Contact-000001' }] });
    const load = await recorded(sasDir);
    expect(load && loadCreatedRecords(load)[0]).toEqual({
      objectApiName: 'Contact',
      ids: ['003XX00000AbCdEAAA'],
    });
  });

  describe('killed while a call is under way', () => {
    /**
     * A writer over the real adapter and the real batch writer, two rows a
     * call, whose `hangsAt`-th call never answers: the process killed then.
     */
    function writerHangingAt(hangsAt: number): FrozenDmlWriter {
      let calls = 0;
      return createBulkDmlWriter(
        new BulkDataWriter({
          connection: {
            sobject: (objectApiName: string) => ({
              create: (rows: Array<Record<string, unknown>>) => {
                calls++;
                if (calls === hangsAt) return new Promise(() => undefined);
                const prefix = objectApiName === 'Account' ? '001' : '003';
                return Promise.resolve(
                  rows.map((_, i) => ({
                    success: true,
                    id: `${prefix}${String(calls * 10 + i).padStart(12, '0')}AAA`,
                  })),
                );
              },
            }),
          } as unknown as Connection,
          bulkExecutor: new BulkApiExecutor(200),
          bulkManager: new BulkApiManager(),
          retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
          onProgress: () => undefined,
          log: () => undefined,
        }),
        2,
      );
    }

    /** One account and three contacts: the account's call, then two of contacts. */
    function threeContacts(): FrozenDataset {
      const dataset = makeAccountContactDataset();
      for (const n of [2, 3]) {
        dataset.objects[1].records.push({
          referenceId: `Contact-00000${n}`,
          fields: { LastName: `Roe ${n}`, AccountId: 'Account-000001' },
        });
      }
      return dataset;
    }

    /**
     * The store of the sas, as another process reads it once this one is
     * killed: the store's module loaded afresh, which does not know the
     * journal as one it writes.
     */
    async function readAfterTheKill(sasDir: string) {
      vi.resetModules();
      const fresh = await import('./SasReferenceIdMappingStore.js');
      return new fresh.SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) });
    }

    /** The load's journal once it holds `count` calls said, read as it is on disk. */
    async function journalWithCalls(sasDir: string, count: number): Promise<void> {
      await vi.waitFor(() => {
        const name = fs.readdirSync(sasDir).find((file) => file.endsWith('.ndjson'));
        const text = name ? fs.readFileSync(path.join(sasDir, name), 'utf8') : '';
        expect(text.match(/"sending":/g)?.length ?? 0).toBe(count);
      });
    }

    it('names the call it was killed during, read back by another process, the load it wrote before with it', async () => {
      const dataset = threeContacts();
      const deps = makeDeps({ dataset, writer: writerHangingAt(3) });

      void new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)).catch(() => undefined);
      await journalWithCalls(deps.sasDir, 3);
      const store = await readAfterTheKill(deps.sasDir);

      const [stopped] = await store.stoppedCalls();
      expect(stopped).toMatchObject({ call: { objectApiName: 'Contact', rows: 1 } });
      const [load] = await store.recordedLoads();
      // The load is named by the call it stopped during, its last write.
      expect(load?.endedAt).toBe(stopped?.call.at);
      expect(stopped?.loadedAt).toBe(load?.endedAt);
      expect(load?.created).toEqual([
        { objectApiName: 'Account', referenceIds: ['Account-000001'] },
        { objectApiName: 'Contact', referenceIds: ['Contact-000001', 'Contact-000002'] },
      ]);
    });

    it('leaves a journal that names the call it was killed during, its first, and no load', async () => {
      const dataset = threeContacts();
      const deps = makeDeps({ dataset, writer: writerHangingAt(1) });

      void new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)).catch(() => undefined);
      await journalWithCalls(deps.sasDir, 1);
      const store = await readAfterTheKill(deps.sasDir);

      await expect(store.stoppedCalls()).resolves.toEqual([
        {
          call: { objectApiName: 'Account', rows: 1, at: expect.any(String), jobsNamed: true },
          startedAt: expect.any(String),
          journal: expect.stringMatching(/\.load-\d+\.ndjson$/),
          asLoad: expect.any(String),
        },
      ]);
      await expect(store.recordedLoads()).resolves.toEqual([]);
      // The rows it sent are told beside the journal: a print of each, no value of any.
      const fresh = await import('../../core/common/callPrints.js');
      const [load] = await store.loadsToTakeBack();
      expect(load?.[fresh.CALL_PRINTS]).toEqual([
        expect.objectContaining({ objectApiName: 'Account', at: load?.endedAt }),
      ]);
      const [prints] = fs.readdirSync(deps.sasDir).filter((name) => name.endsWith('.prints.json'));
      const kept = fs.readFileSync(path.join(deps.sasDir, prints), 'utf8');
      const values = dataset.objects.flatMap(({ records }) =>
        records.flatMap(({ fields }) => Object.values(fields)),
      );
      expect(values.length).toBeGreaterThan(0);
      for (const value of values) expect(kept).not.toContain(String(value));
    });

    /** The account and its contact, which a required lookup the dataset leaves empty points at a placeholder. */
    function withPlaceholder(hangsAt: number) {
      const dataset = makeAccountContactDataset();
      const deps = makeDeps({
        dataset,
        writer: writerHangingAt(hangsAt),
        describes: describeFromDataset(dataset, {
          Contact: [
            field({
              name: 'Mandatory_Lookup__c',
              type: 'reference',
              nillable: false,
              referenceTo: ['Account'],
            }),
          ],
        }),
        config: {
          requiredLookupPlaceholders: {
            'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
          },
        },
      });
      return { dataset, deps };
    }

    it('says the call of the placeholder it creates first, as the call of any other record', async () => {
      // Sent on its own, the placeholder's call was written down at its
      // answer alone: killed as it went, the load left nothing that said it.
      const { dataset, deps } = withPlaceholder(1);

      void new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)).catch(() => undefined);
      await journalWithCalls(deps.sasDir, 1);
      const store = await readAfterTheKill(deps.sasDir);

      await expect(store.stoppedCalls()).resolves.toMatchObject([
        { call: { objectApiName: 'Account', rows: 1 } },
      ]);
    });

    it('keeps the placeholder it created as its answer comes, the load killed during the next call', async () => {
      const { dataset, deps } = withPlaceholder(2);

      void new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)).catch(() => undefined);
      await journalWithCalls(deps.sasDir, 2);
      const store = await readAfterTheKill(deps.sasDir);

      const [load] = await store.recordedLoads();
      expect(load?.created).toEqual([
        {
          objectApiName: 'Account',
          referenceIds: ['placeholder:Account:Contact.Mandatory_Lookup__c'],
        },
      ]);
      await expect(store.stoppedCalls()).resolves.toMatchObject([
        { call: { objectApiName: 'Account', rows: 1 }, loadedAt: load?.endedAt },
      ]);
    });
  });

  it('keeps as created every record it inserted, and never the standard book it matched', async () => {
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Pricebook2',
          records: [
            { referenceId: 'Pricebook2-000001', fields: { Name: 'Resellers' } },
            { referenceId: 'Pricebook2-000002', fields: { Name: 'Standard' } },
          ],
        },
        {
          objectApiName: 'Product2',
          records: [{ referenceId: 'Product2-000001', fields: { Name: 'A' } }],
        },
        {
          objectApiName: 'PricebookEntry',
          records: [
            {
              referenceId: 'PricebookEntry-000001',
              fields: { Pricebook2Id: 'Pricebook2-000001', Product2Id: 'Product2-000001' },
            },
            {
              referenceId: 'PricebookEntry-000002',
              fields: { Pricebook2Id: 'Pricebook2-000002', Product2Id: 'Product2-000001' },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000002',
    };
    const deps = makeDeps({
      dataset,
      queryImpl: async (_org, soql) =>
        soql.includes('IsStandard = true') ? [{ Id: '01sTARGETSTANDARD' }] : [],
    });
    const started = new Date('2026-09-24T10:00:00.000Z');

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { now: () => started }));

    const load = await recorded(deps.sasDir);
    expect(load?.mapping.get('Pricebook2-000002')).toBe('01sTARGETSTANDARD');
    // One entry per object, in the order written: the standard price, in its
    // own call before the custom one, first.
    expect(load?.created).toEqual([
      { objectApiName: 'Pricebook2', referenceIds: ['Pricebook2-000001'] },
      { objectApiName: 'Product2', referenceIds: ['Product2-000001'] },
      {
        objectApiName: 'PricebookEntry',
        referenceIds: ['PricebookEntry-000002', 'PricebookEntry-000001'],
      },
    ]);
    expect(load?.startedAt).toBe(started.toISOString());
  });

  it('keeps as created the placeholder it made for a required lookup', async () => {
    const dataset = makeAccountContactDataset();
    const describes = describeFromDataset(dataset, {
      Contact: [
        field({
          name: 'Mandatory_Lookup__c',
          type: 'reference',
          nillable: false,
          referenceTo: ['Account'],
        }),
      ],
    });
    const deps = makeDeps({
      dataset,
      describes,
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
        },
      },
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect((await recorded(deps.sasDir))?.created).toEqual([
      {
        objectApiName: 'Account',
        referenceIds: ['placeholder:Account:Contact.Mandatory_Lookup__c', 'Account-000001'],
      },
      { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
    ]);
  });

  it('keeps as linked what a reload found by its identity keys and no load created', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    // The last load linked the account the target held, and created a contact.
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([
        ['Account-000001', '001TARGETS-OWN'],
        ['Contact-000001', '003OLD-CONTACT'],
      ]),
      {
        created: [{ objectApiName: 'Contact', referenceIds: ['Contact-000001'] }],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
    const deps = makeDeps({
      dataset,
      sasDir,
      config: { identityKeys: { Account: ['ExternalId__c'] } },
      queryImpl: async (_org, soql) =>
        soql.includes('FROM Account') ? [{ Id: '001TARGETS-OWN', ExternalId__c: 'ACC-1' }] : [],
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true }));

    const load = await recorded(sasDir);
    expect(load?.mapping.get('Account-000001')).toBe('001TARGETS-OWN');
    expect(load?.created).toEqual([{ objectApiName: 'Contact', referenceIds: ['Contact-000001'] }]);
  });

  it('keeps as created what a reload found again of the records the load before it created', async () => {
    // Kept as linked, the account would never go: neither with the removal
    // of this load, nor with the purge of the next reload, which takes only
    // what a load created.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([['Account-000001', '001OLD-ACCOUNT']]),
      {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      config: { identityKeys: { Account: ['ExternalId__c'] } },
      queryImpl: async (_org, soql) =>
        soql.includes('FROM Account') ? [{ Id: '001OLD-ACCOUNT', ExternalId__c: 'ACC-1' }] : [],
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true }));

    expect(calls.filter((c) => c.op === 'delete')).toEqual([]);
    const loads = await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).recordedLoads();
    // One load: the reload took the account over, and nothing of the load
    // before it is left to remove.
    expect(loads).toHaveLength(1);
    expect(loads[0].mapping.get('Account-000001')).toBe('001OLD-ACCOUNT');
    expect(loads[0].created).toEqual([
      { objectApiName: 'Account', referenceIds: ['Account-000001'] },
      { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
    ]);
  });

  it('keeps, after a cancel, the load before it with what the purge had not reached', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
      now: () => new Date('2026-09-23T10:05:00.000Z'),
    }).persist(
      new Map([
        ['Account-000001', '001OLD-ACCOUNT'],
        ['Contact-000001', '003OLD-CONTACT'],
        ['Pricebook2-000001', '01sTARGETSTANDARD'],
      ]),
      {
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
        ],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
    const stop = new AbortController();
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    const remove = writer.delete;
    writer.delete = vi.fn(async (...args: Parameters<FrozenDmlWriter['delete']>) => {
      stop.abort();
      return remove(...args);
    });
    const deps = makeDeps({ dataset, sasDir, writer });

    await expect(
      new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { reload: true, signal: stop.signal }),
      ),
    ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

    // The contact went before the cancel; the price book it linked never was the purge's.
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['delete:Contact']);
    const loads = await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).recordedLoads();
    expect(loads.map((load) => load.earlier === true)).toEqual([false, true]);
    // Removing the load before it takes the account, as the next reload would purge it.
    expect(loads[1]).toMatchObject({
      endedAt: '2026-09-23T10:05:00.000Z',
      created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
    });
    expect(loads[1].mapping).toEqual(
      new Map([
        ['Account-000001', '001OLD-ACCOUNT'],
        ['Pricebook2-000001', '01sTARGETSTANDARD'],
      ]),
    );
  });
});

describe("FrozenDatasetLoader — the target's dates of what it wrote", () => {
  /** What the load's mapping says of it, read as the removal reads it. */
  const recorded = (sasDir: string) =>
    new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).recorded();

  /** The target answering the read of its records' dates, and recording each one. */
  function targetDates(dates: Record<string, Record<string, string>>, reads: string[] = []) {
    return async (_org: string, soql: string): Promise<Array<Record<string, unknown>>> => {
      const match = /^SELECT Id, .+ FROM \w+ WHERE Id IN \((.*)\)$/.exec(soql);
      if (!match) return [];
      reads.push(soql);
      return match[1]
        .split(', ')
        .map((quoted) => quoted.slice(1, -1))
        .flatMap((id) => (dates[id] ? [{ Id: id, ...dates[id] }] : []));
    };
  }

  const at = (time: string) => ({
    CreatedDate: `2026-09-24T${time}.000+0000`,
    LastModifiedDate: `2026-09-24T${time}.000+0000`,
    SystemModstamp: `2026-09-24T${time}.000+0000`,
  });

  it('keeps the earliest creation and the latest modification the target gave what it created', async () => {
    const dataset = makeAccountContactDataset();
    const deps = makeDeps({
      dataset,
      queryImpl: targetDates({
        'REAL-Account-1': { ...at('10:00:01'), LastModifiedDate: '2026-09-24T10:00:07.000+0000' },
        'REAL-Contact-2': at('10:00:02'),
      }),
    });

    // This machine's clock runs an hour behind the org's: never compared.
    await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { now: () => new Date('2026-09-24T09:00:00.000Z') }),
    );

    expect((await recorded(deps.sasDir))?.writtenBetween).toEqual({
      first: '2026-09-24T10:00:01.000Z',
      last: '2026-09-24T10:00:07.000Z',
    });
  });

  it('dates by their system stamp the records it sent the audit dates of the source for', async () => {
    // The rules kept the source's creation date, and the target lets the
    // running user set it: the account says it was created years ago.
    const dataset = makeAccountContactDataset();
    dataset.objects[0].records[0].fields.CreatedDate = '2019-05-01T08:00:00.000Z';
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: targetDates({
        'REAL-Account-1': {
          CreatedDate: '2019-05-01T08:00:00.000+0000',
          LastModifiedDate: '2019-05-01T08:00:00.000+0000',
          SystemModstamp: '2026-09-24T10:00:03.000+0000',
        },
        'REAL-Contact-2': at('10:00:02'),
      }),
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const sent = calls.find((c) => c.op === 'insert' && c.objectApiName === 'Account');
    expect((sent?.payload as Array<Record<string, unknown>>)[0].CreatedDate).toBe(
      '2019-05-01T08:00:00.000Z',
    );
    expect((await recorded(deps.sasDir))?.writtenBetween).toEqual({
      first: '2026-09-24T10:00:02.000Z',
      last: '2026-09-24T10:00:03.000Z',
    });
  });

  it('leaves the load undated when the target does not give every date', async () => {
    const dataset = makeAccountContactDataset();
    const answer = targetDates({ 'REAL-Account-1': at('10:00:01') });
    const deps = makeDeps({
      dataset,
      queryImpl: async (org, soql) => {
        if (soql.includes('FROM Contact WHERE Id IN')) throw new Error('INVALID_TYPE');
        return answer(org, soql);
      },
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const load = await recorded(deps.sasDir);
    expect(load?.writtenBetween).toBeUndefined();
    // Dated by this machine's clock instead, as the removal falls back to.
    expect(load?.startedAt).toBeDefined();
  });

  it('reads no date of what an earlier load created and it reuses: written before it began', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([['Account-000001', '001OLD-ACCOUNT']]),
      {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
        startedAt: new Date('2026-09-20T10:00:00.000Z'),
      },
    );
    const reads: string[] = [];
    const dates = targetDates(
      {
        '001OLD-ACCOUNT': at('08:00:00'),
        'REAL-Contact-1': at('10:00:02'),
      },
      reads,
    );
    const deps = makeDeps({
      dataset,
      sasDir,
      config: { identityKeys: { Account: ['ExternalId__c'] } },
      queryImpl: async (org, soql) =>
        soql.includes('ExternalId__c')
          ? [{ Id: '001OLD-ACCOUNT', ExternalId__c: 'ACC-1' }]
          : dates(org, soql),
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true }));

    expect(reads.some((soql) => soql.includes('001OLD-ACCOUNT'))).toBe(false);
    expect((await recorded(sasDir))?.writtenBetween).toEqual({
      first: '2026-09-24T10:00:02.000Z',
      last: '2026-09-24T10:00:02.000Z',
    });
  });

  it('dates what it wrote before a cancel', async () => {
    const dataset = makeAccountContactDataset();
    const stop = new AbortController();
    const writer = makeWriter([]);
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      stop.abort();
      return insert(...args);
    });
    const deps = makeDeps({
      dataset,
      writer,
      queryImpl: targetDates({ 'REAL-Account-1': at('10:00:01') }),
    });

    await expect(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { signal: stop.signal })),
    ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

    expect((await recorded(deps.sasDir))?.writtenBetween).toEqual({
      first: '2026-09-24T10:00:01.000Z',
      last: '2026-09-24T10:00:01.000Z',
    });
  });

  it('dates what it wrote before a failure', async () => {
    const dataset = makeAccountContactDataset();
    const writer = makeWriter([]);
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      if (args[1] === 'Contact') throw new Error('Bulk job failed: the connection was reset');
      return insert(...args);
    });
    const deps = makeDeps({
      dataset,
      writer,
      queryImpl: targetDates({ 'REAL-Account-1': at('10:00:01') }),
    });

    await expect(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)),
    ).rejects.toBeInstanceOf(FrozenLoadFailedError);

    expect((await recorded(deps.sasDir))?.writtenBetween).toEqual({
      first: '2026-09-24T10:00:01.000Z',
      last: '2026-09-24T10:00:01.000Z',
    });
  });
});

describe('FrozenDatasetLoader — a catalog sold under selling models', () => {
  const TARGET_MODEL = '0jPTARGETONETIME';
  const TARGET_PRODUCT = '01tTARGETPRODUCT';
  const TARGET_OPTION = '0iOTARGETOPTION';

  /**
   * One product priced in the standard book under a one-time selling model,
   * with the option that lets it be sold so — as an extraction carries it.
   */
  function soldUnderAModel(sellingModelType: string = 'OneTime'): FrozenDataset {
    return {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Pricebook2',
          records: [{ referenceId: 'Pricebook2-000001', fields: { Name: 'Standard' } }],
        },
        {
          objectApiName: 'Product2',
          records: [{ referenceId: 'Product2-000001', fields: { Name: 'A', ProductCode: 'P-1' } }],
        },
        {
          objectApiName: 'ProductSellingModel',
          records: [
            {
              referenceId: 'ProductSellingModel-000001',
              fields: {
                Name: 'One-time',
                SellingModelType: sellingModelType,
                PricingTerm: null,
                PricingTermUnit: null,
              },
            },
          ],
        },
        {
          objectApiName: 'ProductSellingModelOption',
          records: [
            {
              referenceId: 'ProductSellingModelOption-000001',
              fields: {
                Product2Id: 'Product2-000001',
                ProductSellingModelId: 'ProductSellingModel-000001',
              },
            },
          ],
        },
        {
          objectApiName: 'PricebookEntry',
          records: [
            {
              referenceId: 'PricebookEntry-000001',
              fields: {
                Pricebook2Id: 'Pricebook2-000001',
                Product2Id: 'Product2-000001',
                ProductSellingModelId: 'ProductSellingModel-000001',
                UnitPrice: 10,
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000001',
    };
  }

  /**
   * A target that sells under a one-time selling model, as the real one did:
   * it keeps one model per type, term and unit and refuses a second without
   * naming the one it holds, and takes no price for a product under a model
   * the product has no option for.
   */
  function sellingTarget(held: { products?: boolean; options?: boolean } = {}) {
    const calls: DmlCall[] = [];
    const queries: string[] = [];
    const options = new Set<string>(held.options ? [`${TARGET_PRODUCT}|${TARGET_MODEL}`] : []);
    let counter = 0;
    const accepted = (objectApiName: string) => ({
      id: `REAL-${objectApiName}-${++counter}`,
      success: true,
      errors: [],
    });
    const refused = (error: string) => ({ success: false, errors: [error] });
    const writer = makeWriter(calls);
    writer.insert = vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'insert', objectApiName, payload: records });
        return records.map((record) => {
          if (objectApiName === 'ProductSellingModel') {
            // A model with no type is given the one-time type the target holds.
            return (record.SellingModelType ?? 'OneTime') === 'OneTime'
              ? refused(
                  'DUPLICATE_VALUE: a product selling model already exists for this combination',
                )
              : accepted(objectApiName);
          }
          const pair = `${String(record.Product2Id)}|${String(record.ProductSellingModelId)}`;
          if (objectApiName === 'ProductSellingModelOption') {
            if (!record.Product2Id || !record.ProductSellingModelId) {
              return refused('REQUIRED_FIELD_MISSING: Product2Id, ProductSellingModelId');
            }
            if (options.has(pair)) return refused('DUPLICATE_VALUE: duplicate value found');
            options.add(pair);
            return accepted(objectApiName);
          }
          if (objectApiName === 'PricebookEntry' && record.ProductSellingModelId) {
            if (!options.has(pair)) {
              return refused(
                'FIELD_INTEGRITY_EXCEPTION: add a product selling model option to the product first',
              );
            }
          }
          return accepted(objectApiName);
        });
      },
    );
    writer.update = vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'update', objectApiName, payload: records });
        // The platform takes the selling model of a price at insert or never.
        return records.map((r) =>
          objectApiName === 'PricebookEntry' && 'ProductSellingModelId' in r
            ? refused('INVALID_FIELD_FOR_INSERT_UPDATE: ProductSellingModelId')
            : { id: String(r.Id), success: true, errors: [] },
        );
      },
    );
    const queryImpl = async (_org: string, soql: string) => {
      queries.push(soql);
      if (soql === 'SELECT Id FROM Pricebook2 WHERE IsStandard = true LIMIT 1') {
        return [{ Id: '01sTARGETSTANDARD' }];
      }
      if (
        soql.includes('FROM ProductSellingModel WHERE') &&
        soql.includes("SellingModelType = 'OneTime'") &&
        soql.includes('PricingTerm = null') &&
        soql.includes('PricingTermUnit = null')
      ) {
        return [{ Id: TARGET_MODEL }];
      }
      if (soql.includes('FROM Product2 WHERE') && held.products) {
        return [{ Id: TARGET_PRODUCT, ProductCode: 'P-1' }];
      }
      if (soql.includes('FROM ProductSellingModelOption WHERE') && held.options) {
        return soql.includes(`'${TARGET_PRODUCT}'`)
          ? [{ Id: TARGET_OPTION, Product2Id: TARGET_PRODUCT, ProductSellingModelId: TARGET_MODEL }]
          : [];
      }
      return [];
    };
    return { calls, queries, writer, queryImpl };
  }

  it('links the selling model the target already holds, and writes the prices under it', async () => {
    // Inserted again, the model was refused and skipped as a duplicate: the
    // price went in without it, a lookup the platform takes at insert or
    // never, and pass 2 listed it unresolved.
    const dataset = soldUnderAModel();
    const target = sellingTarget();
    const deps = makeDeps({ dataset, writer: target.writer, queryImpl: target.queryImpl });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(target.calls.map((c) => c.objectApiName)).not.toContain('ProductSellingModel');
    expect(report.perObject.find((o) => o.objectApiName === 'ProductSellingModel')).toMatchObject({
      fromFiles: 1,
      inserted: 0,
      reused: 1,
      skippedDuplicates: [],
      failed: [],
    });
    const payloadOf = (objectApiName: string) =>
      (target.calls.find((c) => c.objectApiName === objectApiName)?.payload ?? []) as Array<
        Record<string, unknown>
      >;
    expect(payloadOf('ProductSellingModelOption')[0].ProductSellingModelId).toBe(TARGET_MODEL);
    expect(payloadOf('PricebookEntry')[0]).toMatchObject({
      Pricebook2Id: '01sTARGETSTANDARD',
      ProductSellingModelId: TARGET_MODEL,
    });
    expect(report.perObject.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
      inserted: 1,
      failed: [],
    });
    expect(report.pass2.unresolved).toEqual([]);
    expect(report.status).toBe('completed');
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.get('ProductSellingModel-000001')).toBe(TARGET_MODEL);
  });

  it('writes the options before the prices that need them', async () => {
    // A price points at no option, so by their lookups the two were ready
    // together and went in by name — the prices first, every one refused.
    const dataset = soldUnderAModel();
    const target = sellingTarget();
    const deps = makeDeps({ dataset, writer: target.writer, queryImpl: target.queryImpl });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const inserted = target.calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName);
    expect(inserted.indexOf('ProductSellingModelOption')).toBeGreaterThanOrEqual(0);
    expect(inserted.indexOf('ProductSellingModelOption')).toBeLessThan(
      inserted.indexOf('PricebookEntry'),
    );
    expect(report.perObject.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
      inserted: 1,
      failed: [],
    });
  });

  it('links the option the target holds for a product and a model it already holds', async () => {
    // Reloaded over a target whose product the identity keys find: the
    // target already sells it under the model, through its own option.
    // Inserted again, the option was refused; and the last load's link to it
    // was purged as a record that load wrote, with the model it joins.
    const dataset = soldUnderAModel();
    const sasDir = makeTmpDir();
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([
        ['Product2-000001', TARGET_PRODUCT],
        ['ProductSellingModel-000001', TARGET_MODEL],
        ['ProductSellingModelOption-000001', TARGET_OPTION],
        ['PricebookEntry-000001', '01uLASTLOAD'],
      ]),
    );
    const target = sellingTarget({ products: true, options: true });
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: target.writer,
      queryImpl: target.queryImpl,
      config: { identityKeys: { Product2: ['ProductCode'] } },
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true }),
    );

    const deleted = target.calls
      .filter((c) => c.op === 'delete')
      .flatMap((c) => c.payload as string[]);
    expect(deleted).toEqual(['01uLASTLOAD']);
    const inserted = target.calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName);
    expect(inserted).toEqual(['PricebookEntry']);
    expect(
      report.perObject.find((o) => o.objectApiName === 'ProductSellingModelOption'),
    ).toMatchObject({ inserted: 0, reused: 1, skippedDuplicates: [], failed: [] });
    expect(report.status).toBe('completed');
  });

  it('matches no model whose key the rules cleared', async () => {
    // '' is what the `clear` generator leaves: the dataset no longer says
    // which model it was, and a key read as empty could only find another.
    const dataset = soldUnderAModel('');
    const target = sellingTarget();
    const deps = makeDeps({ dataset, writer: target.writer, queryImpl: target.queryImpl });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(target.queries.filter((soql) => soql.includes('FROM ProductSellingModel '))).toEqual([]);
    expect(
      report.perObject.find((o) => o.objectApiName === 'ProductSellingModel')?.skippedDuplicates,
    ).toHaveLength(1);
  });

  describe('its line, which says what the target already holds of it', () => {
    // Looked up with no line open, a read of the catalog that threw left the
    // Load tab's last line at the step before it, ended done, and said why
    // only in the error banner. On a reload, the options were read inside the
    // line of what it reused, which a read of theirs that threw ended failed
    // as though the identity keys had.

    /** Each line the load said of the catalog, in order: its status and its words. */
    const catalogLines = (progress: readonly FrozenLoadProgressEvent[]) =>
      progress.filter((e) => e.phase === 'catalog').map((e) => [e.status, e.message]);

    /** The target of {@link sellingTarget}, whose reads of `failing` throw `error`. */
    function failingReads(
      target: ReturnType<typeof sellingTarget>,
      failing: string,
      error: string,
    ): (orgId: string, soql: string) => Promise<Array<Record<string, unknown>>> {
      return async (orgId, soql) => {
        if (soql.includes(failing)) throw new Error(error);
        return target.queryImpl(orgId, soql);
      };
    }

    it('says what it linked, between the mapping and the alignment, on a load without Reload', async () => {
      const dataset = soldUnderAModel();
      const target = sellingTarget();
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({ dataset, writer: target.writer, queryImpl: target.queryImpl });

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      );

      // The option joins a product this load writes: none is looked up.
      expect(catalogLines(progress)).toEqual([
        ['started', 'Looking up the catalog the target already holds'],
        [
          'done',
          'Catalog looked up: standard price book linked; ProductSellingModel: 1 linked; ' +
            'ProductSellingModelOption: 0 linked',
        ],
      ]);
      expect([...new Set(progress.map((e) => e.phase))].slice(0, 4)).toEqual([
        'guards',
        'mapping',
        'catalog',
        'align',
      ]);
    });

    it('ends it failed when the standard price book cannot be read, saying why', async () => {
      // The mapping's line, ended done, was the last the Load tab showed.
      const dataset = soldUnderAModel();
      const target = sellingTarget();
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: target.writer,
        queryImpl: failingReads(
          target,
          'IsStandard = true',
          'INVALID_SESSION_ID: Session expired or invalid',
        ),
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);

      expect((error as Error).message).toBe('INVALID_SESSION_ID: Session expired or invalid');
      expect(target.calls).toEqual([]);
      expect(progress.map((e) => [e.phase, e.status, e.message]).slice(-3)).toEqual([
        ['mapping', 'done', 'Mapping read: 0 earlier load(s)'],
        ['catalog', 'started', 'Looking up the catalog the target already holds'],
        [
          'catalog',
          'error',
          'Catalog not looked up — INVALID_SESSION_ID: Session expired or invalid',
        ],
      ]);
    });

    it("ends it failed on a reload when the options the target holds cannot be read, once the reload's line has said what it reused", async () => {
      const dataset = soldUnderAModel();
      const target = sellingTarget({ products: true, options: true });
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: target.writer,
        queryImpl: failingReads(
          target,
          'FROM ProductSellingModelOption WHERE',
          'QUERY_TIMEOUT: Your query request was running for too long.',
        ),
        config: { identityKeys: { Product2: ['ProductCode'] } },
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);

      expect((error as Error).message).toBe(
        'QUERY_TIMEOUT: Your query request was running for too long.',
      );
      expect(target.calls).toEqual([]);
      expect(
        progress
          .filter((e) => e.phase === 'reload' || e.phase === 'catalog')
          .map((e) => [e.phase, e.status, e.message]),
      ).toEqual([
        ['reload', 'started', 'Reusing reference data'],
        ['reload', 'done', 'Reference data: 1 reused'],
        ['catalog', 'started', 'Looking up the catalog the target already holds'],
        [
          'catalog',
          'error',
          'Catalog not looked up — QUERY_TIMEOUT: Your query request was running for too long.',
        ],
      ]);
      expect(progress.some((e) => e.phase === 'align')).toBe(false);
    });

    it('says, on a reload, what it linked once the identity keys found the product, before the purge, which leaves it in place', async () => {
      const dataset = soldUnderAModel();
      const sasDir = makeTmpDir();
      await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
        new Map([
          ['Product2-000001', TARGET_PRODUCT],
          ['ProductSellingModel-000001', TARGET_MODEL],
          ['ProductSellingModelOption-000001', TARGET_OPTION],
          ['PricebookEntry-000001', '01uLASTLOAD'],
        ]),
      );
      const target = sellingTarget({ products: true, options: true });
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        sasDir,
        writer: target.writer,
        queryImpl: target.queryImpl,
        config: { identityKeys: { Product2: ['ProductCode'] } },
      });

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }),
      );

      expect(
        progress
          .filter((e) => e.phase === 'reload' || e.phase === 'catalog')
          .map((e) => [e.phase, e.status, e.message]),
      ).toEqual([
        ['reload', 'started', 'Reusing reference data'],
        ['reload', 'done', 'Reference data: 1 reused'],
        ['catalog', 'started', 'Looking up the catalog the target already holds'],
        [
          'catalog',
          'done',
          'Catalog looked up: standard price book linked; ProductSellingModel: 1 linked; ' +
            'ProductSellingModelOption: 1 linked',
        ],
        ['reload', 'started', 'Deleting what earlier loads created'],
        ['reload', 'done', 'Reload pass done'],
      ]);
      expect(target.calls.filter((c) => c.op === 'delete').map((c) => c.payload)).toEqual([
        ['01uLASTLOAD'],
      ]);
    });

    it('says why the target could not be asked for a selling model, and goes on', async () => {
      // A target without the object cannot be asked, and the alignment lists
      // its absence: the line says why nothing of it was linked.
      const dataset = soldUnderAModel();
      const target = sellingTarget();
      const describes = describeFromDataset(dataset);
      delete describes.ProductSellingModel;
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        describes,
        writer: target.writer,
        queryImpl: failingReads(
          target,
          'FROM ProductSellingModel WHERE',
          "INVALID_TYPE: sObject type 'ProductSellingModel' is not supported.",
        ),
      });

      const report = await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      );

      expect(catalogLines(progress)).toEqual([
        ['started', 'Looking up the catalog the target already holds'],
        [
          'done',
          'Catalog looked up: standard price book linked; ProductSellingModelOption: 0 linked; ' +
            "ProductSellingModel not looked up — INVALID_TYPE: sObject type 'ProductSellingModel' " +
            'is not supported.',
        ],
      ]);
      expect(report.alignment.excludedObjects.map((o) => o.objectApiName)).toEqual([
        'ProductSellingModel',
      ]);
    });
  });
});

describe('FrozenDatasetLoader — statuses with a lifecycle', () => {
  function orderDataset(status: string): FrozenDataset {
    return {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Order',
          records: [{ referenceId: 'Order-000001', fields: { Status: status } }],
        },
        {
          objectApiName: 'OrderItem',
          records: [
            { referenceId: 'OrderItem-000001', fields: { OrderId: 'Order-000001', Quantity: 2 } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
  }
  const statusRows = async (_org: string, soql: string) =>
    soql.includes('FROM OrderStatus')
      ? [
          { ApiName: 'ST002', StatusCode: 'Activated' },
          { ApiName: 'ST001', StatusCode: 'Draft' },
        ]
      : [];

  it('creates an activated order as a draft, and activates it once its items are in', async () => {
    // Run for real: "for a new order, choose Draft" — an order is born a
    // draft, takes its products as a draft, and moves on afterwards.
    const dataset = orderDataset('ST002');
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls), queryImpl: statusRows });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual([
      'insert:Order',
      'insert:OrderItem',
      'update:Order',
    ]);
    expect((calls[0].payload as Array<Record<string, unknown>>)[0].Status).toBe('ST001');
    expect(calls[2].payload).toEqual([{ Id: 'REAL-Order-1', Status: 'ST002' }]);
    expect(report.statuses).toEqual({ restored: 1, refused: [] });
    expect(report.status).toBe('completed');
  });

  it('leaves a draft order as it is', async () => {
    const dataset = orderDataset('ST001');
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls), queryImpl: statusRows });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(calls.map((c) => c.op)).toEqual(['insert', 'insert']);
    expect(report.statuses).toEqual({ restored: 0, refused: [] });
  });

  it('lists a status the target refuses to apply, and says the load had errors', async () => {
    const dataset = orderDataset('ST002');
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    writer.update = vi.fn(
      async (_org: string, _object: string, records: Array<Record<string, unknown>>) =>
        records.map(() => ({ id: '', success: false, errors: ['Order has no products'] })),
    );
    const deps = makeDeps({ dataset, writer, queryImpl: statusRows });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(report.statuses.refused).toEqual([
      {
        objectApiName: 'Order',
        referenceId: 'Order-000001',
        status: 'ST002',
        detail: 'Order has no products',
      },
    ]);
    expect(report.status).toBe('completed-with-errors');
  });
});

describe('FrozenDatasetLoader — cycles', () => {
  it('handles a 2-object cycle with the 2-pass pattern (nullify then patch)', async () => {
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'ObjA__c',
          records: [
            { referenceId: 'ObjA__c-000001', fields: { Name: 'A', B__c: 'ObjB__c-000001' } },
          ],
        },
        {
          objectApiName: 'ObjB__c',
          records: [
            { referenceId: 'ObjB__c-000001', fields: { Name: 'B', A__c: 'ObjA__c-000001' } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, writer: makeWriter(calls) });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual([
      'insert:ObjA__c',
      'insert:ObjB__c',
      'update:ObjA__c',
    ]);
    // Pass 1: the cyclic FK of ObjA__c is left out (target not inserted yet);
    // ObjB__c inserts directly with the real ObjA__c ID.
    expect((calls[0].payload as Array<Record<string, unknown>>)[0]).not.toHaveProperty('B__c');
    expect((calls[1].payload as Array<Record<string, unknown>>)[0].A__c).toBe('REAL-ObjA__c-1');
    // Pass 2: targeted update patches the nullified FK.
    expect(calls[2].payload).toEqual([{ Id: 'REAL-ObjA__c-1', B__c: 'REAL-ObjB__c-2' }]);
    expect(report.pass2).toEqual({ resolved: 1, unresolved: [] });
  });

  describe('a link it could not make, and why', () => {
    /**
     * The writer of {@link makeWriter}, refusing the insert of each record
     * named in `names` and every update of the objects in `updates`, with the
     * error given for it.
     */
    function refusingWriter(
      calls: DmlCall[],
      names: readonly string[],
      updates: Readonly<Record<string, string>>,
    ): FrozenDmlWriter {
      let counter = 0;
      return {
        ...makeWriter(calls),
        insert: vi.fn(
          async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
            calls.push({ op: 'insert', objectApiName, payload: records });
            return records.map((record) =>
              names.includes(String(record.Name))
                ? {
                    success: false,
                    errors: [`FIELD_CUSTOM_VALIDATION_EXCEPTION: ${String(record.Name)}`],
                  }
                : { id: `REAL-${objectApiName}-${++counter}`, success: true, errors: [] },
            );
          },
        ),
        update: vi.fn(
          async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
            calls.push({ op: 'update', objectApiName, payload: records });
            const error = updates[objectApiName];
            return records.map((record) =>
              error
                ? { id: String(record.Id), success: false, errors: [error] }
                : { id: String(record.Id), success: true, errors: [] },
            );
          },
        ),
      };
    }

    it('says of each cycle lookup whether its record, the one it points at, or the update was missing', async () => {
      // The Load tab tells a lookup left empty on a record the load wrote from
      // one that went with a record it did not write: the detail alone, in
      // English, could not be grouped by.
      const a = (n: number, b: number) => ({
        referenceId: `ObjA__c-00000${n}`,
        fields: { Name: `A${n}`, B__c: `ObjB__c-00000${b}` },
      });
      const dataset: FrozenDataset = {
        datasetVersion: '1.0.0',
        objects: [
          { objectApiName: 'ObjA__c', records: [a(1, 1), a(2, 2), a(3, 1)] },
          {
            objectApiName: 'ObjB__c',
            records: [
              { referenceId: 'ObjB__c-000001', fields: { Name: 'B1', A__c: 'ObjA__c-000001' } },
              { referenceId: 'ObjB__c-000002', fields: { Name: 'B2', A__c: 'ObjA__c-000002' } },
            ],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      };
      const calls: DmlCall[] = [];
      const deps = makeDeps({
        dataset,
        writer: refusingWriter(calls, ['A3', 'B2'], {
          ObjA__c: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: B is locked',
        }),
      });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(report.pass2).toEqual({
        resolved: 0,
        unresolved: [
          {
            objectApiName: 'ObjA__c',
            referenceId: 'ObjA__c-000002',
            field: 'B__c',
            cause: 'target-not-loaded',
            detail: 'referenced record ObjB__c-000002 was not loaded (skipped, failed or excluded)',
          },
          {
            objectApiName: 'ObjA__c',
            referenceId: 'ObjA__c-000003',
            field: 'B__c',
            cause: 'record-not-loaded',
            detail: 'child record was not loaded (see perObject failures/skips)',
          },
          {
            objectApiName: 'ObjA__c',
            referenceId: 'ObjA__c-000001',
            field: 'B__c',
            cause: 'update-refused',
            detail: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: B is locked',
          },
        ],
      });
      expect(report.status).toBe('completed-with-errors');
    });
  });
});

describe('FrozenDatasetLoader — reload without refresh', () => {
  /** The mapping of a load that created every record it names. */
  async function seedPreviousMapping(
    sasDir: string,
    entries: Record<string, string>,
  ): Promise<void> {
    const created = new Map<string, string[]>();
    for (const key of Object.keys(entries)) {
      const objectApiName = key.slice(0, key.lastIndexOf('-'));
      created.set(objectApiName, [...(created.get(objectApiName) ?? []), key]);
    }
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map(Object.entries(entries)),
      {
        created: [...created].map(([objectApiName, referenceIds]) => ({
          objectApiName,
          referenceIds,
        })),
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
  }

  it('never purges a record the last load linked: the target held it before any load', async () => {
    // The last load found an account the target held by its identity keys,
    // and wrote a contact under it. The dataset has changed since: the
    // account is no longer in it, and nothing matches it again.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([
        ['Account-000009', '001TARGETS-OWN'],
        ['Contact-000009', '003OLD-CONTACT'],
      ]),
      {
        created: [{ objectApiName: 'Contact', referenceIds: ['Contact-000009'] }],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, sasDir, writer: makeWriter(calls) });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true }),
    );

    const deleted = calls.filter((c) => c.op === 'delete').flatMap((c) => c.payload as string[]);
    expect(deleted).toEqual(['003OLD-CONTACT']);
    expect(report.purge.deleted).toEqual({ Contact: 1 });
  });

  it('tells what looks at the records it deletes what its purge has yet to take, at each of its deletes', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const ahead = new ChangesAhead();
    const toGo: Array<Record<string, number>> = [];
    const writer = makeWriter([]);
    const { delete: deleted } = writer;
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: {
        ...writer,
        delete: async (...call) => {
          toGo.push(Object.fromEntries(ahead.toGo()));
          return deleted(...call);
        },
      },
    });

    await new FrozenDatasetLoader({
      ...deps,
      look: { staying: async () => new Map(), ahead },
    }).load(makeOptions(deps, dataset, { reload: true }));

    expect(toGo).toEqual([{ Contact: 1, Account: 1 }, { Account: 1 }]);
  });

  describe('the sweep its caller hands it around the purge', () => {
    /** The sweep's two parts, each noting how many writes went before it. */
    function sweepNoted(calls: DmlCall[]) {
      const at: { first?: number; after?: number } = {};
      return {
        at,
        first: vi.fn(async () => {
          at.first = calls.length;
        }),
        afterPurge: vi.fn(async () => {
          at.after = calls.length;
        }),
      };
    }

    it('runs its first part before the purge’s first delete and its last once the purge is through, before the inserts', async () => {
      // Purged alone, the loads replaced left what the target's automation
      // made for them: the tasks a flow opened on each contact, one set per load.
      const dataset = makeAccountContactDataset();
      const sasDir = makeTmpDir();
      await seedPreviousMapping(sasDir, {
        'Account-000001': '001OLD-ACCOUNT',
        'Contact-000001': '003OLD-CONTACT',
      });
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, sasDir, writer: makeWriter(calls) });
      const sweep = sweepNoted(calls);

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { reload: true, purgeSweep: sweep }),
      );

      const ops = calls.map((c) => c.op);
      // Nothing written before its first part; the purge's deletes, children
      // first, before its last; the inserts after it.
      expect(sweep.at.first).toBe(0);
      expect(ops.slice(0, 2)).toEqual(['delete', 'delete']);
      expect(calls.slice(0, 2).map((c) => c.objectApiName)).toEqual(['Contact', 'Account']);
      expect(sweep.at.after).toBe(2);
      expect(ops.indexOf('insert')).toBe(2);
      expect(sweep.first).toHaveBeenCalledTimes(1);
      expect(sweep.afterPurge).toHaveBeenCalledTimes(1);
    });

    it('runs it with nothing of the loads replaced left to purge: what the automation made for them may be', async () => {
      const dataset = makeAccountContactDataset();
      const sasDir = makeTmpDir();
      await seedPreviousMapping(sasDir, {});
      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, sasDir, writer: makeWriter(calls) });
      const sweep = sweepNoted(calls);

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { reload: true, purgeSweep: sweep }),
      );

      expect(sweep.first).toHaveBeenCalledTimes(1);
      expect(sweep.afterPurge).toHaveBeenCalledTimes(1);
    });

    it('keeps the load it replaced whose sweep still owes, its records purged, and lets the others go', async () => {
      // Dropped once the purge took its records, the load replaced took with
      // it what tied to it what its sweep left: the next sweep found nothing.
      const recorded = async (sasDir: string) =>
        new SasReferenceIdMappingStore(sasDir, {
          guard: new SasPathGuard(repoRoot),
        }).recordedLoads();
      const reloadOwing = async (owes: boolean) => {
        const dataset = makeAccountContactDataset();
        const sasDir = makeTmpDir();
        await seedPreviousMapping(sasDir, {
          'Account-000001': '001OLD-ACCOUNT',
          'Contact-000001': '003OLD-CONTACT',
        });
        const [replaced] = await recorded(sasDir);
        const calls: DmlCall[] = [];
        const deps = makeDeps({ dataset, sasDir, writer: makeWriter(calls) });
        const sweep = {
          ...sweepNoted(calls),
          stillToSweep: () => (owes ? [replaced.endedAt] : []),
        };
        await new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { reload: true, purgeSweep: sweep }),
        );
        return { replaced, after: await recorded(sasDir) };
      };

      const owing = await reloadOwing(true);
      expect(owing.after).toHaveLength(2);
      expect(owing.after[1]).toMatchObject({
        endedAt: owing.replaced.endedAt,
        created: [],
        earlier: true,
      });
      expect([...owing.after[1].mapping.values()]).toEqual([]);

      const through = await reloadOwing(false);
      expect(through.after.map((load) => load.endedAt)).not.toContain(through.replaced.endedAt);
    });

    it('runs none of it for a pilot, which purges nothing, nor its last part once a cancel stopped the purge', async () => {
      const dataset = makeAccountContactDataset();
      const sasDir = makeTmpDir();
      await seedPreviousMapping(sasDir, {
        'Account-000001': '001OLD-ACCOUNT',
        'Contact-000001': '003OLD-CONTACT',
      });
      const pilotCalls: DmlCall[] = [];
      const pilotDeps = makeDeps({
        dataset,
        sasDir,
        writer: makeWriter(pilotCalls),
        config: { rootObjectApiName: 'Account' },
      });
      const pilotSweep = sweepNoted(pilotCalls);
      await new FrozenDatasetLoader(pilotDeps).load(
        makeOptions(pilotDeps, dataset, { reload: true, pilot: {}, purgeSweep: pilotSweep }),
      );
      expect(pilotSweep.first).not.toHaveBeenCalled();
      expect(pilotSweep.afterPurge).not.toHaveBeenCalled();

      const calls: DmlCall[] = [];
      const deps = makeDeps({ dataset, sasDir, writer: makeWriter(calls) });
      const stop = new AbortController();
      const sweep = {
        first: vi.fn(async () => {
          // The cancel comes as the sweep's first part ends.
          stop.abort();
        }),
        afterPurge: vi.fn(async () => undefined),
      };
      await expect(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { reload: true, signal: stop.signal, purgeSweep: sweep }),
        ),
      ).rejects.toBeInstanceOf(FrozenLoadCancelledError);
      expect(sweep.first).toHaveBeenCalledTimes(1);
      expect(sweep.afterPurge).not.toHaveBeenCalled();
      expect(calls.filter((c) => c.op === 'delete')).toEqual([]);
    });
  });

  it('purges the record the last load created when its key now names another one', async () => {
    // The identity keys find another account under the key: the one the last
    // load created is a leftover, whichever key named it.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, { 'Account-000001': '001OLD-ACCOUNT' });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      config: { identityKeys: { Account: ['ExternalId__c'] } },
      queryImpl: async (_org, soql) =>
        soql.includes('ExternalId__c') ? [{ Id: '001TARGETS-OWN', ExternalId__c: 'ACC-1' }] : [],
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true }));

    expect(calls.filter((c) => c.op === 'delete')).toEqual([
      { op: 'delete', objectApiName: 'Account', payload: ['001OLD-ACCOUNT'] },
    ]);
  });

  it('purges what the loads before the last one created, which no reload purged', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    const calls: DmlCall[] = [];
    // One writer: each load's records get ids of their own.
    const writer = makeWriter(calls);
    const deps = makeDeps({ dataset, sasDir, writer });
    const loader = new FrozenDatasetLoader(deps);
    await loader.load(makeOptions(deps, dataset));
    await loader.load(makeOptions(deps, dataset));
    calls.length = 0;

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    // Both loads' records, children first.
    expect(calls.filter((c) => c.op === 'delete')).toEqual([
      { op: 'delete', objectApiName: 'Contact', payload: ['REAL-Contact-4', 'REAL-Contact-2'] },
      { op: 'delete', objectApiName: 'Account', payload: ['REAL-Account-3', 'REAL-Account-1'] },
    ]);
    expect(report.purge.deleted).toEqual({ Contact: 2, Account: 2 });
    // Reloaded over, neither is kept.
    await expect(
      new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).recordedLoads(),
    ).resolves.toHaveLength(1);
  });

  /**
   * The target, as the purge reads it back once its deletes went out: the
   * account it refused is still there.
   */
  const refusedAccountStays = async (
    _org: string,
    soql: string,
  ): Promise<Array<Record<string, unknown>>> =>
    soql.startsWith('SELECT Id FROM Account WHERE Id IN') ? [{ Id: '001OLD-ACCOUNT' }] : [];

  it('keeps what the target refused to purge, for the next reload and for a removal', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const writer = makeWriter([]);
    writer.delete = vi.fn(async (_org: string, objectApiName: string, ids: string[]) =>
      ids.map((id) =>
        objectApiName === 'Account'
          ? { id, success: false, errors: ['DELETE_FAILED: it has opportunities'] }
          : { id, success: true, errors: [] },
      ),
    );
    const deps = makeDeps({ dataset, sasDir, writer, queryImpl: refusedAccountStays });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true }),
    );

    expect(report.purge.failures).toEqual([
      {
        objectApiName: 'Account',
        recordId: '001OLD-ACCOUNT',
        errors: ['DELETE_FAILED: it has opportunities'],
      },
    ]);
    const loads = await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).recordedLoads();
    expect(loads).toHaveLength(2);
    expect(loads[1]).toMatchObject({
      earlier: true,
      mapping: new Map([['Account-000001', '001OLD-ACCOUNT']]),
      created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
    });
  });

  it('ends its line failed when the target refused some of what it purged, saying what it purged and what it refused', async () => {
    // The line said the reload pass was done, marked done, beside a report
    // that listed the records the target would not let it purge.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const writer = makeWriter([]);
    writer.delete = vi.fn(async (_org: string, objectApiName: string, ids: string[]) =>
      ids.map((id) =>
        objectApiName === 'Account'
          ? { id, success: false, errors: ['DELETE_FAILED: it has opportunities'] }
          : { id, success: true, errors: [] },
      ),
    );
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset, sasDir, writer, queryImpl: refusedAccountStays });

    await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }),
    );

    // What it reused ends a line of its own first, before the alignment.
    expect(
      progress
        .filter((e) => e.phase === 'reload' && e.status !== 'started')
        .map((e) => [e.status, e.message]),
    ).toEqual([
      ['done', 'Reference data: 0 reused'],
      [
        'error',
        'Purge: 1 deleted, 0 deactivated, 1 failed — 1 refused at first, sent again once the ' +
          'rest had gone: 1 refused again',
      ],
    ]);
  });

  it('says the check of the required fields, the purge and the placeholders in the order they run', async () => {
    // The purge ran inside the line of the required fields, begun before it
    // and ended after the placeholders: a purge that failed or was cancelled
    // left that line open.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      describes: describeFromDataset(dataset, {
        Contact: [
          field({
            name: 'Mandatory_Lookup__c',
            type: 'reference',
            nillable: false,
            referenceTo: ['Account'],
          }),
        ],
      }),
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
        },
      },
    });

    await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }),
    );

    expect(
      progress
        .filter((e) => e.phase === 'placeholders' || e.phase === 'reload')
        .map((e) => [e.phase, e.status, e.message]),
    ).toEqual([
      ['reload', 'started', 'Reusing reference data'],
      ['reload', 'done', 'Reference data: 0 reused'],
      ['placeholders', 'started', 'Checking required fields'],
      ['placeholders', 'done', 'Required fields checked'],
      ['reload', 'started', 'Deleting what earlier loads created'],
      ['reload', 'done', 'Reload pass done'],
      ['placeholders', 'started', 'Creating placeholders'],
      ['placeholders', 'done', 'Placeholders: 1 created'],
    ]);
    // Read in order on the Load tab: its share done never goes back.
    const percents = progress.map((e) => e.progress);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
  });

  describe('its line of the reference data it reuses', () => {
    // Begun before the alignment and ended by the purge's line alone, the
    // line was left at the step that began it whenever the load stopped
    // before the purge: a read of its own that threw, the alignment, the
    // check of the required fields.

    /** Each line the load said of the reload, in order: its status and its words. */
    const reloadLines = (progress: readonly FrozenLoadProgressEvent[]) =>
      progress.filter((e) => e.phase === 'reload').map((e) => [e.status, e.message]);

    /** Accounts reused by their external id: the target holds the dataset's one. */
    const reusingTheAccount = {
      config: { identityKeys: { Account: ['ExternalId__c'] } },
      queryImpl: async (_org: string, soql: string) =>
        soql.includes('ExternalId__c') ? [{ Id: '001TARGETS-OWN', ExternalId__c: 'ACC-1' }] : [],
    };

    it('ends it failed when a read of it throws, saying why', async () => {
      const dataset = makeAccountContactDataset();
      const calls: DmlCall[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: makeWriter(calls),
        config: { identityKeys: { Account: ['ExternalId__c'] } },
        queryImpl: async (_org, soql) => {
          if (soql.includes('ExternalId__c')) {
            throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
          }
          return [];
        },
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);

      expect((error as Error).message).toBe(
        'QUERY_TIMEOUT: Your query request was running for too long.',
      );
      expect(calls).toEqual([]);
      expect(reloadLines(progress)).toEqual([
        ['started', 'Reusing reference data'],
        [
          'error',
          'Reference data not reused — QUERY_TIMEOUT: Your query request was running for too long.',
        ],
      ]);
      // The alignment never began.
      expect(progress.some((e) => e.phase === 'align')).toBe(false);
    });

    it('ends it with what it reused before the alignment begins, whose failure then ends its own line alone', async () => {
      const dataset = makeAccountContactDataset();
      dataset.objects[1].records[0].fields.RecordTypeId = 'Business';
      dataset.recordTypes = { Contact: [{ name: 'Business', developerName: 'Business_Contact' }] };
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({ dataset, ...reusingTheAccount });
      deps.recordTypeResolver.resolveByDeveloperName = vi.fn(async () => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);

      expect((error as Error).message).toBe('INVALID_SESSION_ID: Session expired or invalid');
      expect(
        progress
          .filter((e) => e.phase === 'reload' || e.phase === 'align')
          .map((e) => [e.phase, e.status, e.message]),
      ).toEqual([
        ['reload', 'started', 'Reusing reference data'],
        ['reload', 'done', 'Reference data: 1 reused'],
        ['align', 'started', 'Resolving record types'],
        ['align', 'error', 'Schema not aligned — INVALID_SESSION_ID: Session expired or invalid'],
      ]);
    });

    it('ends it with what it reused before the check of the required fields, whose refusal then ends its own line alone', async () => {
      const dataset = makeAccountContactDataset();
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        ...reusingTheAccount,
        describes: describeFromDataset(dataset, {
          Contact: [field({ name: 'Region__c', nillable: false })],
        }),
      });

      const refusal: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(LoadConfigError);
      expect(reloadLines(progress)).toEqual([
        ['started', 'Reusing reference data'],
        ['done', 'Reference data: 1 reused'],
      ]);
      expect(
        progress.filter((e) => e.phase === 'placeholders').map((e) => [e.status, e.message]),
      ).toEqual([
        ['started', 'Checking required fields'],
        ['error', `Required fields not covered — ${(refusal as Error).message}`],
      ]);
    });

    it("ends a pilot's reload with what it reused alone: the purge it skips says nothing", async () => {
      const dataset = makeAccountContactDataset();
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        ...reusingTheAccount,
        config: { ...reusingTheAccount.config, rootObjectApiName: 'Account' },
      });

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, {
          reload: true,
          pilot: {},
          onProgress: (e) => progress.push(e),
        }),
      );

      expect(reloadLines(progress)).toEqual([
        ['started', 'Reusing reference data'],
        ['done', 'Reference data: 1 reused'],
      ]);
    });
  });

  it('keeps the loads before a pilot, whose reload purges nothing', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      config: { rootObjectApiName: 'Account' },
    });

    await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true, pilot: {} }),
    );

    expect(calls.filter((c) => c.op === 'delete')).toEqual([]);
    const loads = await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).recordedLoads();
    expect(loads[1]).toMatchObject({
      earlier: true,
      created: [
        { objectApiName: 'Account', referenceIds: ['Account-000001'] },
        { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
      ],
    });
  });

  describe('after a load recorded before loads kept what they created', () => {
    /** The mapping such a load wrote: which records it created, it does not say. */
    async function seedUnrecordedMapping(
      sasDir: string,
      entries: Record<string, string>,
    ): Promise<void> {
      await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
        new Map(Object.entries(entries)),
      );
    }

    const UNRECORDED = {
      'Account-000001': '001LOADED-OR-OWN',
      'Contact-000001': '003LOADED',
      'Pricebook2-000001': '01sSTANDARD',
      'Pricebook2-000002': '01sLOADED',
      'ProductSellingModel-000001': '0jPLOADED-OR-OWN',
      'ProductSellingModelOption-000001': '0iOLOADED-OR-OWN',
      'placeholder:Account:Contact.Mandatory_Lookup__c': '001PLACEHOLDER',
    };

    function depsFor(sasDir: string, calls: DmlCall[]) {
      return makeDeps({
        dataset: makeAccountContactDataset(),
        sasDir,
        writer: makeWriter(calls),
        config: { identityKeys: { Account: ['ExternalId__c'] } },
        queryImpl: async (_org, soql) =>
          soql.includes('IsStandard = true') ? [{ Id: '01sSTANDARD' }] : [],
      });
    }

    it('purges only what no load links, and says what it left in place', async () => {
      const sasDir = makeTmpDir();
      await seedUnrecordedMapping(sasDir, UNRECORDED);
      const calls: DmlCall[] = [];
      const deps = depsFor(sasDir, calls);
      const events: FrozenLoadProgressEvent[] = [];

      const report = await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, makeAccountContactDataset(), {
          reload: true,
          onProgress: (event) => events.push(event),
        }),
      );

      // Never an account — the configuration gives accounts identity keys, so
      // a load may have found it in the target — nor a selling model, an
      // option or the standard price book. What no load links goes: a
      // contact, a price book, a placeholder.
      const deleted = calls.filter((c) => c.op === 'delete').flatMap((c) => c.payload as string[]);
      expect(deleted.sort()).toEqual(['001PLACEHOLDER', '003LOADED', '01sLOADED']);
      expect(report.purge.leftUnrecorded).toEqual({
        Account: 1,
        Pricebook2: 1,
        ProductSellingModel: 1,
        ProductSellingModelOption: 1,
      });
      // Said by the line that ends the purge, after the one of what it reused.
      expect(
        events.filter((e) => e.phase === 'reload' && e.status === 'done').at(-1)?.message,
      ).toContain('4 record(s) left in place');
    });

    it('judges its records once: the next reload finds none of them', async () => {
      const sasDir = makeTmpDir();
      await seedUnrecordedMapping(sasDir, UNRECORDED);
      const calls: DmlCall[] = [];
      const deps = depsFor(sasDir, calls);
      const loader = new FrozenDatasetLoader(deps);
      await loader.load(makeOptions(deps, makeAccountContactDataset(), { reload: true }));
      calls.length = 0;

      const report = await loader.load(
        makeOptions(deps, makeAccountContactDataset(), { reload: true }),
      );

      expect(report.purge.leftUnrecorded).toBeUndefined();
      // What the reload before it wrote, and nothing of the old load.
      expect(
        calls.filter((c) => c.op === 'delete').flatMap((c) => c.payload as string[]),
      ).not.toContain('003LOADED');
    });

    it('never purges on its word a record a later load says it linked', async () => {
      // The old load names a contact; the load after it — one that says what
      // it created — found that contact in the target and linked it.
      const sasDir = makeTmpDir();
      await seedUnrecordedMapping(sasDir, { 'Contact-000001': '003TARGETS-OWN' });
      const store = new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) });
      await store.persist(new Map([['Contact-000007', '003TARGETS-OWN']]), {
        created: [],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
        earlier: { settled: [] },
      });
      const calls: DmlCall[] = [];
      const deps = depsFor(sasDir, calls);

      const report = await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, makeAccountContactDataset(), { reload: true }),
      );

      expect(calls.filter((c) => c.op === 'delete')).toEqual([]);
      expect(report.purge.leftUnrecorded).toEqual({ Contact: 1 });
    });

    it('is kept by a load without Reload, for the next reload to purge', async () => {
      const sasDir = makeTmpDir();
      await seedUnrecordedMapping(sasDir, { 'Contact-000001': '003LOADED' });
      const calls: DmlCall[] = [];
      const deps = depsFor(sasDir, calls);
      const loader = new FrozenDatasetLoader(deps);
      await loader.load(makeOptions(deps, makeAccountContactDataset()));
      calls.length = 0;

      await loader.load(makeOptions(deps, makeAccountContactDataset(), { reload: true }));

      expect(
        calls.filter((c) => c.op === 'delete').flatMap((c) => c.payload as string[]),
      ).toContain('003LOADED');
    });
  });

  it('reuses reference records matched by identity keys instead of re-inserting', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      config: { identityKeys: { Account: ['ExternalId__c'] } },
      queryImpl: async (_org, soql) => {
        if (soql.includes('FROM Account')) {
          return [{ Id: '001OLD-ACCOUNT', ExternalId__c: 'ACC-1' }];
        }
        return [];
      },
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    // Account reused (no insert), Contact inserted pointing at the reused ID.
    expect(calls.some((c) => c.op === 'insert' && c.objectApiName === 'Account')).toBe(false);
    const contactInsert = calls.find((c) => c.op === 'insert' && c.objectApiName === 'Contact');
    expect((contactInsert?.payload as Array<Record<string, unknown>>)[0].AccountId).toBe(
      '001OLD-ACCOUNT',
    );
    expect(report.perObject.find((o) => o.objectApiName === 'Account')).toMatchObject({
      inserted: 0,
      reused: 1,
    });
    // The stale Contact mapping (not reused) was purged.
    expect(report.purge.deleted).toEqual({ Contact: 1 });
  });

  it('purges residuals CHILDREN BEFORE PARENTS (verified by call order)', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, sasDir, writer: makeWriter(calls) }); // no identity keys → all residuals
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    const ops = calls.map((c) => `${c.op}:${c.objectApiName}`);
    // Contact (child) deleted before Account (parent) — lookups block parent deletion.
    expect(ops.indexOf('delete:Contact')).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf('delete:Contact')).toBeLessThan(ops.indexOf('delete:Account'));
    // Then fresh inserts, parents first.
    expect(ops.indexOf('insert:Account')).toBeLessThan(ops.indexOf('insert:Contact'));
    expect(ops.indexOf('delete:Account')).toBeLessThan(ops.indexOf('insert:Account'));
    expect(report.purge.deleted).toEqual({ Contact: 1, Account: 1 });
    // No duplicates: the mapping now points at the NEW ids only.
    const mapping = await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.get('Account-000001')).toMatch(/^REAL-Account-/);
    expect(mapping.get('Contact-000001')).toMatch(/^REAL-Contact-/);
  });

  it('returns an activated order to a draft before deleting what the last load wrote', async () => {
    // The last load activated it; activated, neither it nor its products can
    // be deleted — "unable to modify activated order". An order still in
    // Draft is left as it is.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Order-000001': '801OLD-ORDER',
      'Order-000002': '801OLD-DRAFT',
      'OrderItem-000001': '802OLD-ITEM',
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) => {
        if (soql.includes('FROM OrderStatus')) {
          return [
            { ApiName: 'ST001', StatusCode: 'Draft' },
            { ApiName: 'ST002', StatusCode: 'Activated' },
          ];
        }
        return soql.startsWith(
          'SELECT Id, Status, LastModifiedDate, LastModifiedById FROM Order WHERE',
        )
          ? [
              { Id: '801OLD-ORDER', Status: 'ST002', LastModifiedDate: '2026-09-23T10:00:05Z' },
              { Id: '801OLD-DRAFT', Status: 'ST001', LastModifiedDate: '2026-09-23T10:00:05Z' },
            ]
          : [];
      },
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    const ops = calls.map((c) => `${c.op}:${c.objectApiName}`);
    expect(ops.indexOf('update:Order')).toBeLessThan(ops.indexOf('delete:OrderItem'));
    expect(ops.indexOf('update:Order')).toBeLessThan(ops.indexOf('delete:Order'));
    expect(calls.filter((c) => c.op === 'update').map((c) => c.payload)).toEqual([
      [{ Id: '801OLD-ORDER', Status: 'ST001' }],
    ]);
    expect(report.purge.deleted).toMatchObject({ Order: 2, OrderItem: 1 });
  });

  it('deletes an activated contract of the last load as it stands: no Draft update, and nothing left at Draft', async () => {
    // A sandbox refused an activated contract its Draft, and deleted it as it
    // was. Sent all the same, the update asked Production Guard first, and a
    // contract whose status could not be read back on the way out was listed
    // among the purge's failures as set to Draft and left there.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Contract-000001': '800OLD-CONTRACT',
      'Order-000001': '801OLD-ORDER',
    });
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    const update = writer.update;
    writer.update = vi.fn(async (...args: Parameters<FrozenDmlWriter['update']>) => {
      const [, objectApiName, records] = args;
      if (objectApiName !== 'Contract') return update(...args);
      calls.push({ op: 'update', objectApiName, payload: records });
      return records.map((r) => ({
        id: String(r.Id),
        success: false,
        errors: ['FAILED_ACTIVATION: Choose a valid contract status and save your changes.'],
      }));
    });
    const deps = makeDeps({
      dataset,
      sasDir,
      writer,
      queryImpl: async (_org, soql) => {
        if (soql.includes('FROM OrderStatus') || soql.includes('FROM ContractStatus')) {
          return [
            { ApiName: 'Draft', StatusCode: 'Draft' },
            { ApiName: 'Activated', StatusCode: 'Activated' },
          ];
        }
        if (soql.startsWith('SELECT Id, Status FROM Contract WHERE')) {
          throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
        }
        const pastDraft = { Status: 'Activated', LastModifiedDate: '2026-09-23T10:00:05Z' };
        if (
          soql.startsWith(
            'SELECT Id, Status, LastModifiedDate, LastModifiedById FROM Contract WHERE',
          )
        ) {
          return [{ Id: '800OLD-CONTRACT', ...pastDraft }];
        }
        return soql.startsWith(
          'SELECT Id, Status, LastModifiedDate, LastModifiedById FROM Order WHERE',
        )
          ? [{ Id: '801OLD-ORDER', ...pastDraft }]
          : [];
      },
    });
    const check = vi.spyOn(deps.guard, 'check');

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true }),
    );

    // The order still goes back to Draft first; the contract is left as it is.
    expect(calls.filter((c) => c.op === 'update').map((c) => c.payload)).toEqual([
      [{ Id: '801OLD-ORDER', Status: 'Draft' }],
    ]);
    expect(
      check.mock.calls.filter(
        ([request]) => request.operation === 'update' && request.objectName === 'Contract',
      ),
    ).toEqual([]);
    expect(report.purge.deleted).toMatchObject({ Contract: 1, Order: 1 });
    expect(report.purge.failures).toEqual([]);
  });

  it('deletes the custom prices of the last load before the standard ones', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'PricebookEntry-000001': '01uSTANDARD',
      'PricebookEntry-000002': '01uCUSTOM',
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.includes('Pricebook2.IsStandard = true') ? [{ Id: '01uSTANDARD' }] : [],
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    const deletes = calls.filter((c) => c.op === 'delete' && c.objectApiName === 'PricebookEntry');
    expect(deletes.map((c) => c.payload)).toEqual([['01uCUSTOM'], ['01uSTANDARD']]);
    expect(report.purge.deleted).toMatchObject({ PricebookEntry: 2 });
    // Told apart by the rule Forge's removal reads too, so a fix to it
    // reaches both: the purge used to carry a copy of it.
    expect(standardPriceIds).toHaveBeenCalledWith(expect.any(Function), [
      '01uSTANDARD',
      '01uCUSTOM',
    ]);
  });

  it('leaves a direct relation to go with its contact', async () => {
    // "A direct relationship cannot be deleted — delete the contact."
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'AccountContactRelation-000001': '07kDIRECT',
      'Contact-000001': '003OLD-CONTACT',
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.includes('IsDirect = true') && soql.includes("'07kDIRECT'")
          ? [{ Id: '07kDIRECT' }]
          : [],
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    const deleted = calls.filter((c) => c.op === 'delete').flatMap((c) => c.payload as string[]);
    expect(deleted).toEqual(['003OLD-CONTACT']);
    expect(report.purge.failures).toEqual([]);
  });

  it.each<[string, () => Promise<Array<Record<string, unknown>>>, Partial<PurgeReport>]>([
    [
      'its parent took along, as deleted: it was there before the purge',
      async () => [{ Id: '003OLD-CONTACT' }],
      { deleted: { Contact: 1 } },
    ],
    [
      'gone before the purge, apart from those it deleted',
      async () => [],
      { deleted: {}, alreadyGone: { Contact: 1 } },
    ],
    [
      'it could not read before the purge, as deleted: whether it was gone is not known',
      async () => {
        throw new Error('INVALID_TYPE: sObject type is not supported');
      },
      { deleted: { Contact: 1 } },
    ],
  ])('counts a residual already deleted as purged: one %s', async (_which, read, purge) => {
    // A parent's deletion takes its cascading children with it; asked to
    // delete them a step later, the target answers ENTITY_IS_DELETED, as it
    // does of a record deleted days before.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, { 'Contact-000001': '003OLD-CONTACT' });
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    writer.delete = vi.fn(async (_org: string, _object: string, ids: string[]) =>
      ids.map((id) => ({ id, success: false, errors: ['ENTITY_IS_DELETED: entité supprimée'] })),
    );
    const deps = makeDeps({
      dataset,
      sasDir,
      writer,
      queryImpl: async (_org, soql) => (soql.includes("'003OLD-CONTACT'") ? read() : []),
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    expect(report.purge).toEqual({ ...purge, deactivated: {}, failures: [] });
    expect(report.status).toBe('completed');
  });

  it('DEACTIVATES undeletable objects instead of deleting them', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedPreviousMapping(sasDir, {
      'Account-000001': '001OLD-ACCOUNT',
      'Contact-000001': '003OLD-CONTACT',
      'ServiceResource-000001': '0HnOLD-RESOURCE',
    });
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeWriter(calls),
      config: { undeletableObjects: { ServiceResource: 'IsActive' } },
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset, { reload: true }));

    expect(calls.some((c) => c.op === 'delete' && c.objectApiName === 'ServiceResource')).toBe(
      false,
    );
    const deactivation = calls.find(
      (c) => c.op === 'update' && c.objectApiName === 'ServiceResource',
    );
    expect(deactivation?.payload).toEqual([{ Id: '0HnOLD-RESOURCE', IsActive: false }]);
    expect(report.purge.deactivated).toEqual({ ServiceResource: 1 });
  });
});

describe('FrozenDatasetLoader — pilot mode', () => {
  it('loads one root folder only: descendants plus needed referential', async () => {
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Account',
          records: [{ referenceId: 'Account-000001', fields: { Name: 'Shared Referential' } }],
        },
        {
          objectApiName: 'Contact',
          records: [
            {
              referenceId: 'Contact-000001',
              fields: { LastName: 'One', AccountId: 'Account-000001' },
            },
            {
              referenceId: 'Contact-000002',
              fields: { LastName: 'Two', AccountId: 'Account-000001' },
            },
          ],
        },
        {
          objectApiName: 'Case',
          records: [
            {
              referenceId: 'Case-000001',
              fields: { Subject: 'Root 1', ContactId: 'Contact-000001' },
            },
            {
              referenceId: 'Case-000002',
              fields: { Subject: 'Root 2', ContactId: 'Contact-000002' },
            },
          ],
        },
        {
          objectApiName: 'Asset',
          records: [
            {
              referenceId: 'Asset-000001',
              fields: { Name: 'Child of root 1', Case__c: 'Case-000001' },
            },
            {
              referenceId: 'Asset-000002',
              fields: { Name: 'Child of root 2', Case__c: 'Case-000002' },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      config: { rootObjectApiName: 'Case' },
    });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(
      makeOptions(deps, dataset, { pilot: { rootReferenceId: 'Case-000001' } }),
    );

    expect(report.mode.pilot).toBe(true);
    // Only folder 1: Case-000001, its descendant Asset-000001, and the
    // referential it needs (Contact-000001 → Account-000001). Folder 2 excluded.
    const insertedIds = calls
      .filter((c) => c.op === 'insert')
      .flatMap((c) =>
        (c.payload as Array<Record<string, unknown>>).map((r) => r.Subject ?? r.Name ?? r.LastName),
      );
    expect(insertedIds.sort()).toEqual(['Child of root 1', 'One', 'Root 1', 'Shared Referential']);
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Case.fromFiles).toBe(1);
    expect(contract.objects.Contact.fromFiles).toBe(1);
    expect(contract.objects.Asset.fromFiles).toBe(1);
  });

  it("carries what the folder's prices need, which none of its records points at", async () => {
    // A line names its custom price. The standard price of its product under
    // its model, and the option that lets the product be sold under it, are
    // named by nothing: left out, the pilot sent its prices without either,
    // and the platform refuses such a price.
    const price = (referenceId: string, book: string, product: string, unitPrice: number) => ({
      referenceId,
      fields: {
        Pricebook2Id: book,
        Product2Id: product,
        ProductSellingModelId: 'ProductSellingModel-000001',
        UnitPrice: unitPrice,
      },
    });
    const option = (referenceId: string, product: string) => ({
      referenceId,
      fields: { Product2Id: product, ProductSellingModelId: 'ProductSellingModel-000001' },
    });
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Opportunity',
          records: [
            { referenceId: 'Opportunity-000001', fields: { Name: 'Pilot' } },
            { referenceId: 'Opportunity-000002', fields: { Name: 'Other' } },
          ],
        },
        {
          objectApiName: 'OpportunityLineItem',
          records: [
            {
              referenceId: 'OpportunityLineItem-000001',
              fields: {
                OpportunityId: 'Opportunity-000001',
                PricebookEntryId: 'PricebookEntry-000001',
              },
            },
            {
              referenceId: 'OpportunityLineItem-000002',
              fields: {
                OpportunityId: 'Opportunity-000002',
                PricebookEntryId: 'PricebookEntry-000002',
              },
            },
          ],
        },
        {
          objectApiName: 'Pricebook2',
          records: [
            { referenceId: 'Pricebook2-000001', fields: { Name: 'Resellers' } },
            { referenceId: 'Pricebook2-000002', fields: { Name: 'Standard' } },
          ],
        },
        {
          objectApiName: 'Product2',
          records: [
            { referenceId: 'Product2-000001', fields: { Name: 'Sold in the pilot' } },
            { referenceId: 'Product2-000002', fields: { Name: 'Sold elsewhere' } },
          ],
        },
        {
          objectApiName: 'ProductSellingModel',
          records: [
            {
              referenceId: 'ProductSellingModel-000001',
              fields: { Name: 'One-time', SellingModelType: 'OneTime' },
            },
          ],
        },
        {
          objectApiName: 'ProductSellingModelOption',
          records: [
            option('ProductSellingModelOption-000001', 'Product2-000001'),
            option('ProductSellingModelOption-000002', 'Product2-000002'),
          ],
        },
        {
          objectApiName: 'PricebookEntry',
          records: [
            price('PricebookEntry-000001', 'Pricebook2-000001', 'Product2-000001', 9),
            price('PricebookEntry-000002', 'Pricebook2-000001', 'Product2-000002', 19),
            price('PricebookEntry-000003', 'Pricebook2-000002', 'Product2-000001', 10),
            price('PricebookEntry-000004', 'Pricebook2-000002', 'Product2-000002', 20),
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000002',
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      config: { rootObjectApiName: 'Opportunity' },
      queryImpl: async (_org, soql) =>
        soql.includes('IsStandard = true') ? [{ Id: '01sTARGETSTANDARD' }] : [],
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { pilot: { rootReferenceId: 'Opportunity-000001' } }),
    );

    const sent = (objectApiName: string) =>
      calls
        .filter((c) => c.op === 'insert' && c.objectApiName === objectApiName)
        .map((c) => c.payload as Array<Record<string, unknown>>);
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    const product = mapping.get('Product2-000001');
    const model = mapping.get('ProductSellingModel-000001');
    // The standard price first, in a call of its own, then the custom one.
    expect(sent('PricebookEntry')).toEqual([
      [
        {
          Pricebook2Id: '01sTARGETSTANDARD',
          Product2Id: product,
          ProductSellingModelId: model,
          UnitPrice: 10,
        },
      ],
      [
        {
          Pricebook2Id: mapping.get('Pricebook2-000001'),
          Product2Id: product,
          ProductSellingModelId: model,
          UnitPrice: 9,
        },
      ],
    ]);
    expect(sent('ProductSellingModelOption')).toEqual([
      [{ Product2Id: product, ProductSellingModelId: model }],
    ]);
    // The standard book is matched, never written; nothing of the other folder comes.
    expect(mapping.get('Pricebook2-000002')).toBe('01sTARGETSTANDARD');
    expect(sent('Pricebook2')).toEqual([[{ Name: 'Resellers' }]]);
    expect(sent('Product2')).toEqual([[{ Name: 'Sold in the pilot' }]]);
    expect(sent('Opportunity')).toEqual([[{ Name: 'Pilot' }]]);
    expect(report.perObject.find((o) => o.objectApiName === 'Pricebook2')).toMatchObject({
      fromFiles: 2,
      inserted: 1,
      reused: 1,
    });
    expect(report.status).toBe('completed');
  });

  it('requires a root object configuration for pilot mode', async () => {
    const dataset = makeAccountContactDataset();
    const deps = makeDeps({ dataset });
    const loader = new FrozenDatasetLoader(deps);
    await expect(loader.load(makeOptions(deps, dataset, { pilot: {} }))).rejects.toThrow(
      LoadConfigError,
    );
  });

  it('ends the line of the root folder failed when the configuration names no root object, saying why', async () => {
    // Selected with no line open, a pilot the configuration could not scope
    // showed only in the error banner.
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { pilot: {}, onProgress: (e) => progress.push(e) }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LoadConfigError);
    expect(progress.filter((e) => e.phase === 'pilot').map((e) => [e.status, e.message])).toEqual([
      ['started', 'Selecting the root folder'],
      ['error', `Root folder not selected — ${(error as Error).message}`],
    ]);
  });

  it('says on a line of its own how many records the root folder it selected holds, between the mapping and the alignment', async () => {
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({ dataset, config: { rootObjectApiName: 'Account' } });

    await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { pilot: {}, onProgress: (e) => progress.push(e) }),
    );

    expect(progress.filter((e) => e.phase === 'pilot').map((e) => [e.status, e.message])).toEqual([
      ['started', 'Selecting the root folder'],
      ['done', 'Root folder selected: 2 record(s)'],
    ]);
    // In the order the steps run: the guards, the mapping, the root folder, the alignment.
    expect([...new Set(progress.map((e) => e.phase))].slice(0, 4)).toEqual([
      'guards',
      'mapping',
      'pilot',
      'align',
    ]);
  });
});

describe('FrozenDatasetLoader — degraded mode (native anti-duplicate)', () => {
  it('skips and lists duplicate rejections — never an opaque error', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    writer.insert = vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'insert', objectApiName, payload: records });
        if (objectApiName === 'Contact') {
          return records.map(() => ({
            success: false,
            errors: [
              'DUPLICATE_VALUE: duplicate value found: Email duplicates value on record with id: 003xx',
            ],
          }));
        }
        return records.map(() => ({ id: `REAL-${objectApiName}-1`, success: true, errors: [] }));
      },
    );
    const deps = makeDeps({ dataset, writer });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    // Explicit degraded mode: skipped + listed, load still 'completed'.
    expect(report.status).toBe('completed');
    const contact = report.perObject.find((o) => o.objectApiName === 'Contact');
    expect(contact?.skippedDuplicates).toHaveLength(1);
    expect(contact?.skippedDuplicates[0].referenceId).toBe('Contact-000001');
    expect(contact?.failed).toEqual([]);
    // The skipped record is not in the mapping and is excluded from the contract.
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.has('Contact-000001')).toBe(false);
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects.Contact).toMatchObject({
      fromFiles: 1,
      excluded: 1,
      expected: 0,
      exclusionReasons: { 'duplicate-skipped': 1 },
    });
  });

  it('lists non-duplicate DML failures and marks the report completed-with-errors', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    writer.insert = vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'insert', objectApiName, payload: records });
        if (objectApiName === 'Contact') {
          return records.map(() => ({
            success: false,
            errors: ['REQUIRED_FIELD_MISSING: LastName'],
          }));
        }
        return records.map(() => ({ id: `REAL-${objectApiName}-1`, success: true, errors: [] }));
      },
    );
    const deps = makeDeps({ dataset, writer });
    const loader = new FrozenDatasetLoader(deps);

    const report = await loader.load(makeOptions(deps, dataset));

    expect(report.status).toBe('completed-with-errors');
    expect(report.perObject.find((o) => o.objectApiName === 'Contact')?.failed).toHaveLength(1);
  });
});

describe('FrozenDatasetLoader — a cancel', () => {
  /** The mapping the load kept in the sas. */
  async function keptMapping(sasDir: string): Promise<Map<string, string>> {
    return new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).load();
  }

  it('writes no object after the cancel, and keeps the mapping of what it wrote', async () => {
    // A load read no cancel: once started, it purged, inserted and patched to
    // its end.
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const stop = new AbortController();
    const writer = makeWriter(calls);
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      stop.abort();
      return insert(...args);
    });
    const deps = makeDeps({ dataset, writer });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { signal: stop.signal }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['insert:Account']);
    // What it wrote is counted for the audit trail...
    expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
      expect.objectContaining({ objectApiName: 'Account', inserted: 1 }),
    ]);
    // ...with what the stop came before: read alone, the account was the dataset...
    expect((error as FrozenLoadCancelledError).written.left?.records).toEqual([
      { objectApiName: 'Contact', records: 1 },
    ]);
    // ...and kept where a reload looks for it.
    expect(await keptMapping(deps.sasDir)).toEqual(new Map([['Account-000001', 'REAL-Account-1']]));
  });

  it('sends nothing when the cancel came while Production Guard asked about its first write', async () => {
    // The panel lists a load, and takes its Cancel, before the guard is asked
    // about a batch: the question waits on a person, and the write it lets go
    // goes through the writer the cancel stops, which sends nothing.
    const dataset = makeAccountContactDataset();
    const stop = new AbortController();
    const sent: Array<{ objectApiName: string; rows: unknown[] }> = [];
    const writer = createBulkDmlWriter(
      new BulkDataWriter({
        connection: {
          sobject: (objectApiName: string) => ({
            create: async (rows: Array<Record<string, unknown>>) => {
              sent.push({ objectApiName, rows });
              return rows.map((_, i) => ({ success: true, id: `REAL-${objectApiName}-${i}` }));
            },
          }),
        } as unknown as Connection,
        bulkExecutor: new BulkApiExecutor(200),
        bulkManager: new BulkApiManager(),
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        signal: stop.signal,
        onProgress: () => undefined,
        log: () => undefined,
      }),
    );
    const guard = {
      check: () => ({
        allowed: true,
        requiresConfirmation: true,
        warnings: [],
        impactSummary: 'INSERT on Account',
      }),
      // The Cancel comes while the question is up, and the user then confirms.
      confirmIfNeeded: async () => {
        stop.abort();
        return true;
      },
      canAskForConfirmation: true,
    } as unknown as ProductionGuard;
    const deps = makeDeps({ dataset, writer, guard });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { signal: stop.signal }))
      .catch((e: unknown) => e);

    expect(sent).toEqual([]);
    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    // Nothing written: the bridge records it as stopped under LOAD_CANCELLED.
    expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
      expect.objectContaining({ objectApiName: 'Account', inserted: 0 }),
    ]);
    // Nothing went in: there is no part of the dataset to tell from the rest.
    expect((error as FrozenLoadCancelledError).written.left).toBeUndefined();
  });

  it('keeps the residuals it had not purged yet when the cancel comes during a reload', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([
        ['Account-000001', '001OLD-ACCOUNT'],
        ['Contact-000001', '003OLD-CONTACT'],
      ]),
    );
    const calls: DmlCall[] = [];
    const stop = new AbortController();
    const writer = makeWriter(calls);
    const remove = writer.delete;
    writer.delete = vi.fn(async (...args: Parameters<FrozenDmlWriter['delete']>) => {
      stop.abort();
      return remove(...args);
    });
    const deps = makeDeps({ dataset, sasDir, writer });

    await expect(
      new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { reload: true, signal: stop.signal }),
      ),
    ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

    // Contact purged, then the cancel: Account is neither purged nor inserted.
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['delete:Contact']);
    // Kept as the load's own mapping alone, the Account the purge had not
    // reached would be known to no later reload. The next one purges it, and
    // not the contact again.
    calls.length = 0;
    const next = makeDeps({ dataset, sasDir, writer: makeWriter(calls) });
    await new FrozenDatasetLoader(next).load(makeOptions(next, dataset, { reload: true }));
    expect(calls.filter((c) => c.op === 'delete')).toEqual([
      { op: 'delete', objectApiName: 'Account', payload: ['001OLD-ACCOUNT'] },
    ]);
  });

  describe('its message', () => {
    // It named the reload alone: "What it wrote is kept in the mapping: a
    // reload reuses or purges it." Cancelled after the quotes, a real load
    // had created 65 records, which a removal took back, all 65, without
    // loading again.

    /** What a removal would take next, per object, as its confirmation lists it. */
    async function removalPlan(sasDir: string) {
      const load = loadToRemove(
        await new SasReferenceIdMappingStore(sasDir, {
          guard: new SasPathGuard(repoRoot),
        }).recordedLoads(),
      );
      return load ? loadCreatedRecords(load) : [];
    }

    it('says what the load created, and that a removal takes it back as a reload purges it', async () => {
      const dataset = makeAccountContactDataset();
      const calls: DmlCall[] = [];
      const stop = new AbortController();
      const writer = makeWriter(calls);
      // A record id, the only kind a removal takes.
      writer.insert = vi.fn(
        async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          calls.push({ op: 'insert', objectApiName, payload: records });
          stop.abort();
          return records.map(() => ({ id: '001000000000001', success: true, errors: [] }));
        },
      );
      const deps = makeDeps({ dataset, writer });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { signal: stop.signal }))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect((error as Error).message).toBe(
        'The load was cancelled after it had created 1 record(s) (Account: 1). Still to write ' +
          '(Contact: 1). What it created is kept in the mapping: a removal deletes it, and a ' +
          'reload deletes it or finds it again. The reload then writes the whole dataset.',
      );
      expect(await removalPlan(deps.sasDir)).toEqual([
        { objectApiName: 'Account', ids: ['001000000000001'] },
      ]);
    });

    it('says what a reload purged, and that what the earlier load created and it did not purge is still named for a removal', async () => {
      const dataset = makeAccountContactDataset();
      const sasDir = makeTmpDir();
      await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
        new Map([
          ['Account-000001', '001000000000091'],
          ['Contact-000001', '003000000000092'],
        ]),
        {
          created: [
            { objectApiName: 'Account', referenceIds: ['Account-000001'] },
            { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
          ],
          startedAt: new Date('2026-09-23T10:00:00.000Z'),
        },
      );
      const calls: DmlCall[] = [];
      const stop = new AbortController();
      const writer = makeWriter(calls);
      const remove = writer.delete;
      writer.delete = vi.fn(async (...args: Parameters<FrozenDmlWriter['delete']>) => {
        stop.abort();
        return remove(...args);
      });
      const deps = makeDeps({ dataset, sasDir, writer });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { reload: true, signal: stop.signal }))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['delete:Contact']);
      expect((error as Error).message).toBe(
        'The load was cancelled after it had deleted 1 record(s) that earlier loads created. Still ' +
          'to write (Account: 1, Contact: 1). What the earlier loads created and it did not delete ' +
          'is still named in the mapping, for a removal or the next reload. The reload then writes ' +
          'the whole dataset.',
      );
      expect((error as FrozenLoadCancelledError).written.left?.records).toEqual([
        { objectApiName: 'Account', records: 1 },
        { objectApiName: 'Contact', records: 1 },
      ]);
      expect(await removalPlan(sasDir)).toEqual([
        { objectApiName: 'Account', ids: ['001000000000091'] },
      ]);
    });
  });

  it('ends the placeholders stopped when the cancel comes before one, saying what they created and what it kept back', async () => {
    // Their line was left at the step that began it.
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const stop = new AbortController();
    const writer = makeWriter(calls);
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      stop.abort();
      return insert(...args);
    });
    const deps = makeDeps({
      dataset,
      writer,
      describes: describeFromDataset(dataset, {
        Contact: ['Mandatory_Lookup__c', 'Second_Lookup__c'].map((name) =>
          field({ name, type: 'reference', nillable: false, referenceTo: ['Account'] }),
        ),
      }),
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_ONE' },
          'Contact.Second_Lookup__c': { name: 'TECH_PLACEHOLDER_TWO' },
        },
      },
    });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(
        makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['insert:Account']);
    expect(
      progress.filter((e) => e.phase === 'placeholders').map((e) => [e.status, e.message]),
    ).toEqual([
      ['started', 'Checking required fields'],
      ['done', 'Required fields checked'],
      ['started', 'Creating placeholders'],
      ['stopped', 'Placeholders: 1 created, 1 not created: the load was cancelled first'],
    ]);
    // Nor had it written a record of the dataset: every object is said.
    expect((error as Error).message).toContain(
      'after it had created 1 record(s) (Account: 1). Still to write (Account: 1, Contact: 1).',
    );
  });

  it('begins no line of placeholders when the cancel came before them, as for a pass after the inserts', async () => {
    // The cancel comes as the schema is aligned, where nothing looks at it:
    // the load stops before the placeholders begin, and says none of them.
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const stop = new AbortController();
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      describes: describeFromDataset(dataset, {
        Contact: [
          field({
            name: 'Mandatory_Lookup__c',
            type: 'reference',
            nillable: false,
            referenceTo: ['Account'],
          }),
        ],
      }),
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
        },
      },
    });
    const describe = deps.orgAccess.describe;
    deps.orgAccess.describe = vi.fn(async (...args: Parameters<typeof describe>) => {
      stop.abort();
      return describe(...args);
    });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(
        makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(calls).toEqual([]);
    expect(
      progress.filter((e) => e.phase === 'placeholders').map((e) => [e.status, e.message]),
    ).toEqual([
      ['started', 'Checking required fields'],
      ['done', 'Required fields checked'],
    ]);
  });

  describe('that comes during the standard prices', () => {
    /** A product with a standard price and a custom one, in a book of resellers. */
    const prices: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Pricebook2',
          records: [
            { referenceId: 'Pricebook2-000001', fields: { Name: 'Resellers' } },
            { referenceId: 'Pricebook2-000002', fields: { Name: 'Standard' } },
          ],
        },
        {
          objectApiName: 'Product2',
          records: [{ referenceId: 'Product2-000001', fields: { Name: 'A' } }],
        },
        {
          objectApiName: 'PricebookEntry',
          records: [
            {
              referenceId: 'PricebookEntry-000001',
              fields: {
                Pricebook2Id: 'Pricebook2-000001',
                Product2Id: 'Product2-000001',
                UnitPrice: 9,
              },
            },
            {
              referenceId: 'PricebookEntry-000002',
              fields: {
                Pricebook2Id: 'Pricebook2-000002',
                Product2Id: 'Product2-000001',
                UnitPrice: 10,
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000002',
    };

    /** Load `prices`, the load's cancel coming as the standard prices are written. */
    async function loadCancelledAtTheStandardPrices() {
      const calls: DmlCall[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const stop = new AbortController();
      const writer = makeWriter(calls);
      const insert = writer.insert;
      writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
        if (args[1] === 'PricebookEntry') stop.abort();
        return insert(...args);
      });
      const deps = makeDeps({
        dataset: prices,
        writer,
        queryImpl: async (_org, soql) =>
          soql.includes('IsStandard = true') ? [{ Id: '01sTARGETSTANDARD' }] : [],
      });
      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, prices, {
            signal: stop.signal,
            onProgress: (e) => progress.push(e),
          }),
        )
        .catch((e: unknown) => e);
      return { error, calls, progress };
    }

    it('writes no custom price', async () => {
      // The two price writes had nothing between them to look at the cancel:
      // the custom prices were written after it.
      const { error, calls } = await loadCancelledAtTheStandardPrices();

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      const sent = calls.filter((c) => c.objectApiName === 'PricebookEntry');
      expect(
        sent.map((c) => (c.payload as Array<Record<string, unknown>>)[0].Pricebook2Id),
      ).toEqual(['01sTARGETSTANDARD']);
      // The standard price it did write is counted for the audit trail, with
      // the custom one the cancel kept from the target.
      expect((error as FrozenLoadCancelledError).written.perObject).toContainEqual(
        expect.objectContaining({
          objectApiName: 'PricebookEntry',
          fromFiles: 2,
          inserted: 1,
          notInserted: 1,
        }),
      );
    });

    it('ends the object stopped, on a line that says what it wrote and what the cancel kept back', async () => {
      // Counted for the audit trail, the standard prices were said nowhere:
      // the object's last word was that it was inserting its rows. Ended
      // done, it then read as written whole.
      const { progress } = await loadCancelledAtTheStandardPrices();

      expect(
        progress
          .filter((e) => e.objectName === 'PricebookEntry' && e.status !== 'started')
          .map((e) => [e.status, e.message]),
      ).toEqual([
        [
          'stopped',
          'PricebookEntry: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, ' +
            '1 not inserted: the load was cancelled first',
        ],
      ]);
    });
  });

  it('names in its contract the load it counts, which a load it stopped is not', async () => {
    // Verified after a cancel, the stopped load's records were counted
    // against the contract of the load before it.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    const guard = new SasPathGuard(repoRoot);
    const store = new SasReferenceIdMappingStore(sasDir, { guard });
    const ended = makeDeps({ dataset, sasDir });
    const report = await new FrozenDatasetLoader(ended).load(
      makeOptions(ended, dataset, { now: () => new Date('2026-09-24T10:00:00.000Z') }),
    );
    const counted = readCountingContract(guard, report.contractPath);
    expect(counted.loadStartedAt).toBe('2026-09-24T10:00:00.000Z');
    expect(contractCountsLoad(counted, (await store.recorded()) ?? { endedAt: '' })).toBe(true);

    const stop = new AbortController();
    const writer = makeWriter([]);
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      stop.abort();
      return insert(...args);
    });
    const stopped = makeDeps({ dataset, sasDir, writer });
    await expect(
      new FrozenDatasetLoader(stopped).load(
        makeOptions(stopped, dataset, {
          signal: stop.signal,
          now: () => new Date('2026-09-24T11:00:00.000Z'),
        }),
      ),
    ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

    const last = await store.recorded();
    expect(last?.startedAt).toBe('2026-09-24T11:00:00.000Z');
    expect(
      contractCountsLoad(readCountingContract(guard, report.contractPath), last ?? { endedAt: '' }),
    ).toBe(false);
  });

  it('keeps no mapping of its own when a reload is cancelled before it wrote anything', async () => {
    // Cancelled at its first purge, a reload kept a mapping of its own, with
    // nothing in it: the load before it read as an earlier one, and the last
    // load as one that stopped part way, which no verification would take.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    const store = new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) });
    await store.persist(
      new Map([
        ['Account-000001', '001OLD-ACCOUNT'],
        ['Contact-000001', '003OLD-CONTACT'],
      ]),
      {
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
        ],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
    const before = fs.readFileSync(store.filePath, 'utf8');
    const stop = new AbortController();
    stop.abort();
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, sasDir, writer: makeWriter(calls) });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { reload: true, signal: stop.signal }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect((error as Error).message).toBe(
      'The load was cancelled before it created or deleted a record: the mapping is left as it was.',
    );
    expect(calls).toEqual([]);
    expect(fs.readFileSync(store.filePath, 'utf8')).toBe(before);
  });

  it('keeps no mapping when a first load is cancelled before its first write', async () => {
    const dataset = makeAccountContactDataset();
    const stop = new AbortController();
    stop.abort();
    const deps = makeDeps({ dataset });

    await expect(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { signal: stop.signal })),
    ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

    expect(fs.existsSync(path.join(deps.sasDir, 'referenceid-mapping.json'))).toBe(false);
  });

  it('counts no object the target lacks when the cancel came before its turn', async () => {
    // The object comes first in the insert order, and was counted before the
    // insert pass looked at the cancel: its rows, never sent, went to the
    // audit trail as failed, and a load that wrote nothing as a failure.
    const dataset = makeAccountContactDataset();
    dataset.objects.unshift({
      objectApiName: 'Absence__c',
      records: [{ referenceId: 'Absence__c-000001', fields: { Name: 'Leave' } }],
    });
    const describes = describeFromDataset(dataset);
    delete describes['Absence__c'];
    const stop = new AbortController();
    stop.abort();
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, describes, writer: makeWriter(calls) });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { signal: stop.signal }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(calls).toEqual([]);
    expect((error as FrozenLoadCancelledError).written.perObject).toEqual([]);
  });

  it('still counts an object the target lacks when the load reached its turn before the cancel', async () => {
    // Its rows are lost with it at its turn, between the account and the
    // contact, as at the end of a load.
    const dataset = makeAccountContactDataset();
    dataset.objects.push({
      objectApiName: 'Branch__c',
      records: [
        {
          referenceId: 'Branch__c-000001',
          fields: { Name: 'North', Account__c: 'Account-000001' },
        },
      ],
    });
    const describes = describeFromDataset(dataset);
    delete describes['Branch__c'];
    const stop = new AbortController();
    const calls: DmlCall[] = [];
    const writer = makeWriter(calls);
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      if (args[1] === 'Contact') stop.abort();
      return insert(...args);
    });
    const deps = makeDeps({ dataset, describes, writer });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { signal: stop.signal }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
      expect.objectContaining({ objectApiName: 'Account', inserted: 1 }),
      expect.objectContaining({
        objectApiName: 'Branch__c',
        inserted: 0,
        failed: [expect.objectContaining({ referenceId: 'Branch__c-000001' })],
      }),
      expect.objectContaining({ objectApiName: 'Contact', inserted: 1 }),
    ]);
  });

  it('writes no contract over a load whose last pass the cancel came during', async () => {
    const dataset = makeAccountContactDataset();
    dataset.objects.push({
      objectApiName: 'Order',
      records: [
        {
          referenceId: 'Order-000001',
          fields: { Name: 'Repair', Status: 'Activated', AccountId: 'Account-000001' },
        },
      ],
    });
    const stop = new AbortController();
    const writer = makeWriter([]);
    writer.update = vi.fn(async () => {
      // The statuses' update is the one the cancel aborts: nothing written.
      stop.abort();
      return [];
    });
    const deps = makeDeps({
      dataset,
      writer,
      queryImpl: async (_org, soql) =>
        soql.includes('FROM OrderStatus')
          ? [
              { ApiName: 'Activated', StatusCode: 'Activated' },
              { ApiName: 'Draft', StatusCode: 'Draft' },
            ]
          : [],
    });

    await expect(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { signal: stop.signal })),
    ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

    expect(writer.update).toHaveBeenCalledTimes(1);
    // A contract would count the status as applied.
    expect(fs.existsSync(path.join(deps.sasDir, 'counting-contract.00D-target.json'))).toBe(false);
  });

  it('counts for the audit trail the rows of an object it stopped before their insert, though it linked none of them', async () => {
    // Its line said how many rows the cancel kept from the target; left out
    // of what the load wrote, the audit trail counted none of them.
    const dataset = makeAccountContactDataset();
    dataset.objects.push({
      objectApiName: 'Order',
      records: [
        {
          referenceId: 'Order-000001',
          fields: { Name: 'Repair', Status: 'Activated', AccountId: 'Account-000001' },
        },
      ],
    });
    const stop = new AbortController();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter([]),
      queryImpl: async (_org, soql) => {
        if (!soql.includes('FROM OrderStatus')) return [];
        // The cancel comes as the order's statuses are read.
        stop.abort();
        return [
          { ApiName: 'Activated', StatusCode: 'Activated' },
          { ApiName: 'Draft', StatusCode: 'Draft' },
        ];
      },
    });

    const error: unknown = await new FrozenDatasetLoader(deps)
      .load(
        makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
      )
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(
      progress
        .filter((e) => e.objectName === 'Order' && e.status !== 'started')
        .map((e) => [e.status, e.message]),
    ).toEqual([
      [
        'stopped',
        'Order: 0 inserted, 0 reused, 0 duplicates skipped, 0 failed, ' +
          '1 not inserted: the load was cancelled first',
      ],
    ]);
    expect((error as FrozenLoadCancelledError).written.perObject).toContainEqual({
      objectApiName: 'Order',
      fromFiles: 1,
      inserted: 0,
      reused: 0,
      skippedDuplicates: [],
      failed: [],
      notInserted: 1,
    });
  });

  describe("that cuts short a reload's purge or a pass after the inserts", () => {
    /** The lines that end `phase`, as the load said them: each one's status and words. */
    const endsOfPhase = (
      progress: readonly FrozenLoadProgressEvent[],
      phase: FrozenLoadProgressEvent['phase'],
    ) =>
      progress
        .filter((e) => e.phase === phase && e.status !== 'started')
        .map((e) => [e.status, e.message]);

    /**
     * A writer whose writes of `objectApiName` answer for the first `answered`
     * of their records, the load's cancel coming as they do: what the bulk
     * writer hands back when the cancel stops it before its next call.
     */
    function cutShortAt(
      stop: AbortController,
      op: 'update' | 'delete',
      objectApiName: string,
      answered: number,
    ): FrozenDmlWriter {
      const writer = makeWriter([]);
      const cut = (object: string, outcomes: OperationOutcome[]): OperationOutcome[] => {
        if (object !== objectApiName) return outcomes;
        stop.abort();
        return outcomes.slice(0, answered);
      };
      const { update, delete: remove } = writer;
      if (op === 'update') {
        writer.update = vi.fn(async (...args: Parameters<FrozenDmlWriter['update']>) =>
          cut(args[1], await update(...args)),
        );
      } else {
        writer.delete = vi.fn(async (...args: Parameters<FrozenDmlWriter['delete']>) =>
          cut(args[1], await remove(...args)),
        );
      }
      return writer;
    }

    /** ObjA__c and ObjB__c, each record naming one of the other: pass 2 patches ObjA__c's. */
    function cycle(records: number, prefix = 'Obj'): FrozenDataset['objects'] {
      const a = `${prefix}A__c`;
      const b = `${prefix}B__c`;
      return [
        {
          objectApiName: a,
          records: Array.from({ length: records }, (_, i) => ({
            referenceId: `${a}-${String(i + 1).padStart(6, '0')}`,
            fields: { Name: `A${i + 1}`, B__c: `${b}-000001` },
          })),
        },
        {
          objectApiName: b,
          records: [{ referenceId: `${b}-000001`, fields: { Name: 'B', A__c: `${a}-000001` } }],
        },
      ];
    }

    it('ends the cycle pass stopped when the cancel cuts its write short, saying what it resolved and what it kept back', async () => {
      // The links past the writer's answer were counted nowhere, and the
      // pass ended done: all of them read as resolved.
      const dataset: FrozenDataset = {
        datasetVersion: '1.0.0',
        objects: cycle(3),
        recordTypes: {},
        personContactSidecar: [],
      };
      const stop = new AbortController();
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({ dataset, writer: cutShortAt(stop, 'update', 'ObjA__c', 2) });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(endsOfPhase(progress, 'pass2')).toEqual([
        [
          'stopped',
          'Pass 2: 2 resolved, 0 unresolved, 1 not resolved: the load was cancelled first',
        ],
      ]);
    });

    it('names each lookup left to set when the cancel comes between the inserts and the pass that sets them', async () => {
      // It named what it had created alone: the records it left without
      // their lookup read as whole.
      const dataset: FrozenDataset = {
        datasetVersion: '1.0.0',
        objects: cycle(3),
        recordTypes: {},
        personContactSidecar: [],
      };
      const stop = new AbortController();
      const calls: DmlCall[] = [];
      const writer = makeWriter(calls);
      const insert = writer.insert;
      writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
        const answer = await insert(...args);
        if (args[1] === 'ObjB__c') stop.abort();
        return answer;
      });
      const deps = makeDeps({ dataset, writer });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { signal: stop.signal }))
        .catch((e: unknown) => e);

      expect(calls.filter((c) => c.op === 'update')).toHaveLength(0);
      expect((error as FrozenLoadCancelledError).written.left).toEqual({
        records: [],
        lookups: [{ objectApiName: 'ObjA__c', field: 'B__c', records: 3 }],
        statuses: [],
      });
      expect((error as Error).message).toBe(
        'The load was cancelled after it had created 4 record(s) (ObjA__c: 3, ObjB__c: 1). ' +
          'Lookups still to set (ObjA__c.B__c: 3). What it created is kept in the mapping: a ' +
          'removal deletes it, and a reload deletes it or finds it again. The reload then writes ' +
          'the whole dataset.',
      );
    });

    it('names the lookups its pass did not get to alone, those it set and the records written left out', async () => {
      const dataset: FrozenDataset = {
        datasetVersion: '1.0.0',
        objects: cycle(3),
        recordTypes: {},
        personContactSidecar: [],
      };
      const stop = new AbortController();
      const deps = makeDeps({ dataset, writer: cutShortAt(stop, 'update', 'ObjA__c', 2) });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { signal: stop.signal }))
        .catch((e: unknown) => e);

      expect((error as FrozenLoadCancelledError).written.left).toEqual({
        records: [],
        lookups: [{ objectApiName: 'ObjA__c', field: 'B__c', records: 1 }],
        statuses: [],
      });
    });

    it('neither judges nor sends the patches of an object after the cancel, and counts their links as kept back', async () => {
      // Each object of the pass is a write of its own: the ones after the
      // cancel were judged by Production Guard and handed to the writer all
      // the same.
      const dataset: FrozenDataset = {
        datasetVersion: '1.0.0',
        objects: [...cycle(1), ...cycle(1, 'Other')],
        recordTypes: {},
        personContactSidecar: [],
      };
      const stop = new AbortController();
      const calls: DmlCall[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = makeWriter(calls);
      const update = writer.update;
      writer.update = vi.fn(async (...args: Parameters<FrozenDmlWriter['update']>) => {
        stop.abort();
        return update(...args);
      });
      const guard = new ProductionGuard();
      const judged = vi.spyOn(guard, 'check');
      const deps = makeDeps({ dataset, writer, guard });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(judged.mock.calls.filter(([request]) => request.operation === 'update')).toHaveLength(
        1,
      );
      expect(calls.filter((c) => c.op === 'update')).toHaveLength(1);
      expect(endsOfPhase(progress, 'pass2')).toEqual([
        [
          'stopped',
          'Pass 2: 1 resolved, 0 unresolved, 1 not resolved: the load was cancelled first',
        ],
      ]);
    });

    /** Orders the source had activated: they go in as drafts, and take their status last. */
    const ordersPastDraft = (records: number): FrozenDataset => ({
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Order',
          records: Array.from({ length: records }, (_, i) => ({
            referenceId: `Order-00000${i + 1}`,
            fields: { Name: `Repair ${i + 1}`, Status: 'Activated' },
          })),
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    });
    /** The statuses of an order, as the target lists them. */
    const orderStatuses = async (_org: string, soql: string) =>
      soql.includes('FROM OrderStatus')
        ? [
            { ApiName: 'Activated', StatusCode: 'Activated' },
            { ApiName: 'Draft', StatusCode: 'Draft' },
          ]
        : [];

    it('ends the statuses stopped when the cancel cuts their write short, saying what it applied and what it kept back', async () => {
      const dataset = ordersPastDraft(2);
      const stop = new AbortController();
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: cutShortAt(stop, 'update', 'Order', 1),
        queryImpl: orderStatuses,
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(endsOfPhase(progress, 'pass2')).toEqual([
        ['done', 'Pass 2: 0 resolved, 0 unresolved'],
        ['stopped', 'Statuses: 1 applied, 0 refused, 1 not applied: the load was cancelled first'],
      ]);
      expect((error as FrozenLoadCancelledError).written.left).toEqual({
        records: [],
        lookups: [],
        statuses: [{ objectApiName: 'Order', records: 1 }],
      });
    });

    it('says the orders it leaves in Draft once it is stopped before their statuses, and the way on', async () => {
      const dataset = ordersPastDraft(2);
      const stop = new AbortController();
      const writer = makeWriter([]);
      const deps = makeDeps({ dataset, writer, queryImpl: orderStatuses });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, {
            signal: stop.signal,
            // Every order is in, each a draft, and none has its own status yet.
            onProgress: (e) => {
              if (e.phase === 'pass2' && e.status === 'done') stop.abort();
            },
          }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(writer.update).not.toHaveBeenCalled();
      expect((error as Error).message).toBe(
        'The load was cancelled after it had created 2 record(s) (Order: 2). Statuses still to ' +
          'set, the records created still drafts (Order: 2). What it created is kept in the ' +
          'mapping: a removal deletes it, and a reload deletes it or finds it again. The reload ' +
          'then writes the whole dataset.',
      );
    });

    describe("of a reload's purge", () => {
      /** The mapping of an earlier load that created every record it names, in `sasDir`. */
      async function earlierLoad(sasDir: string, ids: Record<string, string>): Promise<void> {
        const created = new Map<string, string[]>();
        for (const key of Object.keys(ids)) {
          const objectApiName = key.slice(0, key.lastIndexOf('-'));
          created.set(objectApiName, [...(created.get(objectApiName) ?? []), key]);
        }
        await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
          new Map(Object.entries(ids)),
          {
            created: [...created].map(([objectApiName, referenceIds]) => ({
              objectApiName,
              referenceIds,
            })),
            startedAt: new Date('2026-09-23T10:00:00.000Z'),
          },
        );
      }

      it('ends the purge stopped when the cancel stops it between two deletes, saying what it purged and what it kept back', async () => {
        // The purge's line was left at the step that began it.
        const dataset = makeAccountContactDataset();
        const sasDir = makeTmpDir();
        await earlierLoad(sasDir, {
          'Account-000001': '001OLD-ACCOUNT',
          'Contact-000001': '003OLD-CONTACT',
        });
        const stop = new AbortController();
        const progress: FrozenLoadProgressEvent[] = [];
        const writer = makeWriter([]);
        const remove = writer.delete;
        writer.delete = vi.fn(async (...args: Parameters<FrozenDmlWriter['delete']>) => {
          stop.abort();
          return remove(...args);
        });
        const deps = makeDeps({ dataset, sasDir, writer });

        const error: unknown = await new FrozenDatasetLoader(deps)
          .load(
            makeOptions(deps, dataset, {
              reload: true,
              signal: stop.signal,
              onProgress: (e) => progress.push(e),
            }),
          )
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(FrozenLoadCancelledError);
        // What it reused ends its own line first, before the alignment.
        expect(endsOfPhase(progress, 'reload')).toEqual([
          ['done', 'Reference data: 0 reused'],
          [
            'stopped',
            'Purge: 1 deleted, 0 deactivated, 0 failed, 1 not purged: the load was cancelled first',
          ],
        ]);
      });

      it('leaves no line of the required fields open when the cancel stops it', async () => {
        // Their line, begun before the purge, was left at the step that began it.
        const dataset = makeAccountContactDataset();
        const sasDir = makeTmpDir();
        await earlierLoad(sasDir, {
          'Account-000001': '001OLD-ACCOUNT',
          'Contact-000001': '003OLD-CONTACT',
        });
        const stop = new AbortController();
        const progress: FrozenLoadProgressEvent[] = [];
        const writer = makeWriter([]);
        const remove = writer.delete;
        writer.delete = vi.fn(async (...args: Parameters<FrozenDmlWriter['delete']>) => {
          stop.abort();
          return remove(...args);
        });
        const deps = makeDeps({ dataset, sasDir, writer });

        const error: unknown = await new FrozenDatasetLoader(deps)
          .load(
            makeOptions(deps, dataset, {
              reload: true,
              signal: stop.signal,
              onProgress: (e) => progress.push(e),
            }),
          )
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(FrozenLoadCancelledError);
        expect(
          progress.filter((e) => e.phase === 'placeholders').map((e) => [e.status, e.message]),
        ).toEqual([
          ['started', 'Checking required fields'],
          ['done', 'Required fields checked'],
        ]);
      });

      it('ends the purge stopped when the cancel cuts its last delete short, saying what it purged and what it kept back', async () => {
        // The residuals past the writer's answer were counted nowhere, and the
        // reload said its pass was done.
        const dataset = makeAccountContactDataset();
        const sasDir = makeTmpDir();
        await earlierLoad(sasDir, {
          'Account-000001': '001OLDACCOUNT01',
          'Account-000002': '001OLDACCOUNT02',
          'Contact-000001': '003OLDCONTACT01',
        });
        const stop = new AbortController();
        const progress: FrozenLoadProgressEvent[] = [];
        const deps = makeDeps({
          dataset,
          sasDir,
          writer: cutShortAt(stop, 'delete', 'Account', 1),
        });

        const error: unknown = await new FrozenDatasetLoader(deps)
          .load(
            makeOptions(deps, dataset, {
              reload: true,
              signal: stop.signal,
              onProgress: (e) => progress.push(e),
            }),
          )
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(FrozenLoadCancelledError);
        expect(endsOfPhase(progress, 'reload')).toEqual([
          ['done', 'Reference data: 0 reused'],
          [
            'stopped',
            'Purge: 2 deleted, 0 deactivated, 0 failed, 1 not purged: the load was cancelled first',
          ],
        ]);
      });
    });
  });

  describe('through the writer a load writes with', () => {
    /**
     * The bulk writer a load gets, bound to its cancel, over a target that
     * takes every row it is sent but the ones `calls.refuses` names; `sent`
     * gets each call's rows as they go. `calls.batchSize` rows go in a call,
     * and the cancel comes as the first call of `calls.cancelsAt` is answered.
     */
    function bulkWriterTo(
      stop: AbortController,
      sent: Array<{ objectApiName: string; rows: unknown[] }>,
      calls: {
        batchSize?: number;
        cancelsAt?: string;
        refuses?: (row: Record<string, unknown>) => boolean;
      } = {},
    ): FrozenDmlWriter {
      let counter = 0;
      const sobject = (objectApiName: string) => ({
        create: async (rows: Array<Record<string, unknown>>) => {
          sent.push({ objectApiName, rows });
          if (objectApiName === calls.cancelsAt) stop.abort();
          return rows.map((row) =>
            calls.refuses?.(row)
              ? {
                  success: false,
                  errors: [
                    { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'Name refused' },
                  ],
                }
              : { success: true, id: `REAL-${objectApiName}-${++counter}` },
          );
        },
      });
      return createBulkDmlWriter(
        new BulkDataWriter({
          connection: { sobject } as unknown as Connection,
          bulkExecutor: new BulkApiExecutor(200),
          bulkManager: new BulkApiManager(),
          retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
          signal: stop.signal,
          onProgress: () => undefined,
          log: () => undefined,
        }),
        calls.batchSize,
      );
    }

    /** Three accounts and a contact: the accounts go in two calls of two. */
    function threeAccounts(): FrozenDataset {
      const dataset = makeAccountContactDataset();
      dataset.objects[0].records.push(
        { referenceId: 'Account-000002', fields: { Name: 'Second', ExternalId__c: 'ACC-2' } },
        { referenceId: 'Account-000003', fields: { Name: 'Third', ExternalId__c: 'ACC-3' } },
      );
      return dataset;
    }

    /** The lines that end `objectApiName`, as the load said them. */
    const endsOf = (progress: readonly FrozenLoadProgressEvent[], objectApiName: string) =>
      progress
        .filter((e) => e.objectName === objectApiName && e.status !== 'started')
        .map((e) => [e.status, e.message]);

    it('ends an object the cancel cut short between two calls stopped, on a line that says what the cancel kept back', async () => {
      // The writer stops before its next call and hands back what the calls
      // before it wrote. The object's line said what they inserted, and ended
      // done: the row the cancel kept from the target was said nowhere, nor
      // counted in what the load wrote.
      const dataset = threeAccounts();
      const stop = new AbortController();
      const sent: Array<{ objectApiName: string; rows: unknown[] }> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: bulkWriterTo(stop, sent, { batchSize: 2, cancelsAt: 'Account' }),
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        )
        .catch((e: unknown) => e);

      expect(sent.map((s) => [s.objectApiName, s.rows.length])).toEqual([['Account', 2]]);
      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(endsOf(progress, 'Account')).toEqual([
        [
          'stopped',
          'Account: 2 inserted, 0 reused, 0 duplicates skipped, 0 failed, ' +
            '1 not inserted: the load was cancelled first',
        ],
      ]);
      expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
        {
          objectApiName: 'Account',
          fromFiles: 3,
          inserted: 2,
          reused: 0,
          skippedDuplicates: [],
          failed: [],
          notInserted: 1,
        },
      ]);
    });

    it('ends an object the cancel cut short as a failure when the target refused a row of it', async () => {
      // What there is to act on is the refusal; the line still says what the
      // cancel kept back.
      const dataset = threeAccounts();
      const stop = new AbortController();
      const sent: Array<{ objectApiName: string; rows: unknown[] }> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: bulkWriterTo(stop, sent, {
          batchSize: 2,
          cancelsAt: 'Account',
          refuses: (row) => row.Name === 'Second',
        }),
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(endsOf(progress, 'Account')).toEqual([
        [
          'error',
          'Account: 1 inserted, 0 reused, 0 duplicates skipped, 1 failed, ' +
            '1 not inserted: the load was cancelled first',
        ],
      ]);
      expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
        expect.objectContaining({
          objectApiName: 'Account',
          inserted: 1,
          failed: [expect.objectContaining({ referenceId: 'Account-000002' })],
          notInserted: 1,
        }),
      ]);
    });

    it('ends an object whose every call went out before the cancel as it would have', async () => {
      // The cancel came as its last call was answered: nothing of it was kept
      // back, and the load stops before the next object.
      const dataset = makeAccountContactDataset();
      const stop = new AbortController();
      const sent: Array<{ objectApiName: string; rows: unknown[] }> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: bulkWriterTo(stop, sent, { batchSize: 2, cancelsAt: 'Account' }),
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(endsOf(progress, 'Account')).toEqual([
        ['done', 'Account: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed'],
      ]);
      expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
        {
          objectApiName: 'Account',
          fromFiles: 1,
          inserted: 1,
          reused: 0,
          skippedDuplicates: [],
          failed: [],
        },
      ]);
    });

    /** Production Guard, the load's cancel coming as it judges the first insert of `objectApiName`. */
    function guardCancellingAt(stop: AbortController, objectApiName: string): ProductionGuard {
      const guard = new ProductionGuard();
      const check = guard.check.bind(guard);
      vi.spyOn(guard, 'check').mockImplementation((request: OperationRequest) => {
        if (request.operation === 'insert' && request.objectName === objectApiName) stop.abort();
        return check(request);
      });
      return guard;
    }

    it('sends none of an object the cancel came before as its insert was judged', async () => {
      // The last check of the cancel is the object's, before its guard: the
      // writer sent the first batch of a write the cancel had come before.
      const dataset = makeAccountContactDataset();
      const stop = new AbortController();
      const sent: Array<{ objectApiName: string; rows: unknown[] }> = [];
      const deps = makeDeps({
        dataset,
        writer: bulkWriterTo(stop, sent),
        guard: guardCancellingAt(stop, 'Contact'),
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { signal: stop.signal }))
        .catch((e: unknown) => e);

      expect(sent.map((s) => s.objectApiName)).toEqual(['Account']);
      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect((error as FrozenLoadCancelledError).written.perObject).toEqual([
        expect.objectContaining({ objectApiName: 'Account', inserted: 1 }),
        expect.objectContaining({ objectApiName: 'Contact', inserted: 0, failed: [] }),
      ]);
      expect(await keptMapping(deps.sasDir)).toEqual(
        new Map([['Account-000001', 'REAL-Account-1']]),
      );
    });

    it('creates no placeholder the cancel came before, and ends cancelled rather than failed', async () => {
      // The placeholder went in after the cancel. Kept from the target, it is
      // answered for by nothing, and read as a refusal the load would end as
      // a failure over a record it never sent.
      const dataset = makeAccountContactDataset();
      const stop = new AbortController();
      const sent: Array<{ objectApiName: string; rows: unknown[] }> = [];
      const deps = makeDeps({
        dataset,
        describes: describeFromDataset(dataset, {
          Contact: [
            field({
              name: 'Mandatory_Lookup__c',
              type: 'reference',
              nillable: false,
              referenceTo: ['Account'],
            }),
          ],
        }),
        writer: bulkWriterTo(stop, sent),
        guard: guardCancellingAt(stop, 'Account'),
        config: {
          requiredLookupPlaceholders: {
            'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
          },
        },
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { signal: stop.signal }))
        .catch((e: unknown) => e);

      expect(sent).toEqual([]);
      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect((error as FrozenLoadCancelledError).written.placeholders).toEqual([]);
      expect(fs.existsSync(path.join(deps.sasDir, 'referenceid-mapping.json'))).toBe(false);
    });

    it('ends the placeholders stopped, not done, when the cancel comes as one is judged', async () => {
      // The placeholder the cancel kept from the target was said nowhere, and
      // the line said the required fields were handled.
      const dataset = makeAccountContactDataset();
      const stop = new AbortController();
      const sent: Array<{ objectApiName: string; rows: unknown[] }> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        describes: describeFromDataset(dataset, {
          Contact: [
            field({
              name: 'Mandatory_Lookup__c',
              type: 'reference',
              nillable: false,
              referenceTo: ['Account'],
            }),
          ],
        }),
        writer: bulkWriterTo(stop, sent),
        guard: guardCancellingAt(stop, 'Account'),
        config: {
          requiredLookupPlaceholders: {
            'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
          },
        },
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, { signal: stop.signal, onProgress: (e) => progress.push(e) }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(
        progress
          .filter((e) => e.phase === 'placeholders' && e.status !== 'started')
          .map((e) => [e.status, e.message]),
      ).toEqual([
        ['done', 'Required fields checked'],
        ['stopped', 'Placeholders: 0 created, 1 not created: the load was cancelled first'],
      ]);
    });
  });
});

describe('FrozenDatasetLoader — a load that fails part way', () => {
  // Kept only at its end and at a cancel, the mapping of a load that failed
  // part way named nothing it had written: no reload purged it, no removal
  // could take it back, and the next load did not know it.

  /** The loads the sas records, the last first, as a removal and a reload read them. */
  const recordedLoads = (sasDir: string) =>
    new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).recordedLoads();

  /** What a removal would take next, per object, as its confirmation lists it. */
  async function removalPlan(sasDir: string) {
    const load = loadToRemove(await recordedLoads(sasDir));
    return load ? loadCreatedRecords(load) : [];
  }

  /** Key prefixes of the ids the writer below answers with. */
  const KEY_PREFIX: Record<string, string> = {
    Account: '001',
    Contact: '003',
    Order: '801',
    OrderItem: '802',
    Pricebook2: '01s',
    PricebookEntry: '01u',
    Product2: '01t',
    ObjA__c: 'a00',
    ObjB__c: 'a01',
  };

  /**
   * Writer mock whose inserts answer with record ids — fifteen letters and
   * digits, the only ids a removal takes — numbered in the order written.
   */
  function makeIdWriter(calls: DmlCall[]): FrozenDmlWriter {
    const writer = makeWriter(calls);
    let counter = 0;
    writer.insert = vi.fn(
      async (_org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        calls.push({ op: 'insert', objectApiName, payload: records });
        return records.map(() => ({
          id: `${KEY_PREFIX[objectApiName]}${String(++counter).padStart(12, '0')}`,
          success: true,
          errors: [],
        }));
      },
    );
    return writer;
  }

  /** Production Guard refusing the writes `refuses` picks, and judging the others as it does. */
  function refusingGuard(refuses: (request: OperationRequest) => boolean): ProductionGuard {
    const guard = new ProductionGuard();
    const judge = guard.check.bind(guard);
    vi.spyOn(guard, 'check').mockImplementation((request) =>
      refuses(request)
        ? {
            allowed: false,
            requiresConfirmation: false,
            blockedReason: 'not on this org',
            warnings: [],
            impactSummary: '',
          }
        : judge(request),
    );
    return guard;
  }

  /** What a load ended with, thrown or returned. */
  const failureOf = (load: Promise<unknown>): Promise<unknown> => load.catch((e: unknown) => e);

  const OLD_ACCOUNT = '001OLDACCOUNT01';
  const OLD_CONTACT = '003OLDCONTACT01';

  /** The mapping of an earlier load that created an account and a contact. */
  async function seedEarlierLoad(sasDir: string): Promise<void> {
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([
        ['Account-000001', OLD_ACCOUNT],
        ['Contact-000001', OLD_CONTACT],
      ]),
      {
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
        ],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
  }

  it('keeps what it wrote when Production Guard refuses a batch after others went through', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeIdWriter(calls),
      guard: refusingGuard((request) => request.objectName === 'Contact'),
    });

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect((error as Error).cause).toBeInstanceOf(LoadGuardError);
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['insert:Account']);
    const [load] = await recordedLoads(deps.sasDir);
    expect(load.mapping.get('Account-000001')).toBe('001000000000001');
    expect(load.created).toEqual([{ objectApiName: 'Account', referenceIds: ['Account-000001'] }]);
    expect(await removalPlan(deps.sasDir)).toEqual([
      { objectApiName: 'Account', ids: ['001000000000001'] },
    ]);
    // The report says the load failed, why, and what it left.
    const message = (error as Error).message;
    expect(message).toMatch(/^Production guard refused insert on Contact: not on this org\n/);
    expect(message).toContain('The load failed after it had created 1 record(s) (Account: 1).');
    // The contact the guard refused is counted with what it wrote, as the
    // audit trail counts it: never sent.
    expect((error as FrozenLoadFailedError).written.perObject).toEqual([
      expect.objectContaining({ objectApiName: 'Account', inserted: 1 }),
      expect.objectContaining({ objectApiName: 'Contact', inserted: 0, notInserted: 1 }),
    ]);
  });

  it('keeps the placeholder it made when the target refuses the next one', async () => {
    const dataset = makeAccountContactDataset();
    const describes = describeFromDataset(dataset, {
      Contact: [
        field({
          name: 'Mandatory_Lookup__c',
          type: 'reference',
          nillable: false,
          referenceTo: ['Account'],
        }),
        field({
          name: 'Second_Lookup__c',
          type: 'reference',
          nillable: false,
          referenceTo: ['Account'],
        }),
      ],
    });
    const calls: DmlCall[] = [];
    const writer = makeIdWriter(calls);
    const insert = writer.insert;
    let inserts = 0;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) =>
      ++inserts === 2
        ? [{ success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no technical record'] }]
        : insert(...args),
    );
    const deps = makeDeps({
      dataset,
      describes,
      writer,
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_ONE' },
          'Contact.Second_Lookup__c': { name: 'TECH_PLACEHOLDER_TWO' },
        },
      },
    });

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect((error as Error).cause).toBeInstanceOf(LoadConfigError);
    expect((error as Error).message).toContain(
      'Placeholder insert failed for required lookup Contact.Second_Lookup__c',
    );
    const [load] = await recordedLoads(deps.sasDir);
    expect(load.created).toEqual([
      {
        objectApiName: 'Account',
        referenceIds: ['placeholder:Account:Contact.Mandatory_Lookup__c'],
      },
    ]);
    expect(await removalPlan(deps.sasDir)).toEqual([
      { objectApiName: 'Account', ids: ['001000000000001'] },
    ]);
  });

  it('ends the placeholders failed when the insert of one throws, saying what they created, what they did not, and why', async () => {
    // Their line was left at the step that began it, beside the failure the
    // load ended on.
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const writer = makeIdWriter([]);
    const insert = writer.insert;
    let inserts = 0;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      if (++inserts === 2) throw new Error('Bulk job failed: the connection was reset');
      return insert(...args);
    });
    const deps = makeDeps({
      dataset,
      writer,
      describes: describeFromDataset(dataset, {
        Contact: ['Mandatory_Lookup__c', 'Second_Lookup__c'].map((name) =>
          field({ name, type: 'reference', nillable: false, referenceTo: ['Account'] }),
        ),
      }),
      config: {
        requiredLookupPlaceholders: {
          'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_ONE' },
          'Contact.Second_Lookup__c': { name: 'TECH_PLACEHOLDER_TWO' },
        },
      },
    });

    const error = await failureOf(
      new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      ),
    );

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect(
      progress.filter((e) => e.phase === 'placeholders').map((e) => [e.status, e.message]),
    ).toEqual([
      ['started', 'Checking required fields'],
      ['done', 'Required fields checked'],
      ['started', 'Creating placeholders'],
      [
        'error',
        'Placeholders: 1 created, 1 not created: the load failed — ' +
          'Bulk job failed: the connection was reset',
      ],
    ]);
  });

  it('keeps what it wrote when a write throws part way, and the next reload purges it', async () => {
    const dataset = makeAccountContactDataset();
    const calls: DmlCall[] = [];
    const writer = makeIdWriter(calls);
    const insert = writer.insert;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      if (args[1] === 'Contact') throw new Error('Bulk job failed: the connection was reset');
      return insert(...args);
    });
    const deps = makeDeps({ dataset, writer });

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect((error as Error).message).toMatch(/^Bulk job failed: the connection was reset\n/);
    expect((await recordedLoads(deps.sasDir))[0].created).toEqual([
      { objectApiName: 'Account', referenceIds: ['Account-000001'] },
    ]);
    expect(await removalPlan(deps.sasDir)).toEqual([
      { objectApiName: 'Account', ids: ['001000000000001'] },
    ]);
    // The next reload knows it, and purges it.
    calls.length = 0;
    const next = makeDeps({ dataset, sasDir: deps.sasDir, writer: makeWriter(calls) });
    await new FrozenDatasetLoader(next).load(makeOptions(next, dataset, { reload: true }));
    expect(calls.filter((c) => c.op === 'delete')).toEqual([
      { op: 'delete', objectApiName: 'Account', payload: ['001000000000001'] },
    ]);
  });

  it('counts and keeps the standard prices it wrote when the custom prices throw', async () => {
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Pricebook2',
          records: [
            { referenceId: 'Pricebook2-000001', fields: { Name: 'Resellers' } },
            { referenceId: 'Pricebook2-000002', fields: { Name: 'Standard' } },
          ],
        },
        {
          objectApiName: 'Product2',
          records: [{ referenceId: 'Product2-000001', fields: { Name: 'A' } }],
        },
        {
          objectApiName: 'PricebookEntry',
          records: [
            {
              referenceId: 'PricebookEntry-000001',
              fields: { Pricebook2Id: 'Pricebook2-000001', Product2Id: 'Product2-000001' },
            },
            {
              referenceId: 'PricebookEntry-000002',
              fields: { Pricebook2Id: 'Pricebook2-000002', Product2Id: 'Product2-000001' },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
      standardPricebook: 'Pricebook2-000002',
    };
    const calls: DmlCall[] = [];
    const progress: FrozenLoadProgressEvent[] = [];
    const writer = makeIdWriter(calls);
    const insert = writer.insert;
    let prices = 0;
    writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
      if (args[1] === 'PricebookEntry' && ++prices === 2) {
        throw new Error('UNKNOWN_EXCEPTION: An unexpected error occurred');
      }
      return insert(...args);
    });
    const deps = makeDeps({
      dataset,
      writer,
      queryImpl: async (_org, soql) =>
        soql.includes('IsStandard = true') ? [{ Id: '01s000000000STD' }] : [],
    });

    const error = await failureOf(
      new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      ),
    );

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    // The standard price is in the target: counted for the audit trail and
    // in what the report says the load left — and the custom price the
    // failure kept from the target, as the object's line says.
    expect((error as FrozenLoadFailedError).written.perObject).toContainEqual({
      objectApiName: 'PricebookEntry',
      fromFiles: 2,
      inserted: 1,
      reused: 0,
      skippedDuplicates: [],
      failed: [],
      notInserted: 1,
    });
    // And said on the line that ends the object, with the custom price the
    // failure kept from the target, and why: the line was left at the step
    // that began the object's turn.
    expect(
      progress
        .filter((e) => e.objectName === 'PricebookEntry' && e.status !== 'started')
        .map((e) => [e.status, e.message]),
    ).toEqual([
      [
        'error',
        'PricebookEntry: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 1 not inserted: ' +
          'the load failed — UNKNOWN_EXCEPTION: An unexpected error occurred',
      ],
    ]);
    expect((error as Error).message).toContain(
      'created 3 record(s) (Pricebook2: 1, Product2: 1, PricebookEntry: 1)',
    );
    // Named in the mapping, and taken by a removal; the standard book it
    // matched never is.
    expect((await recordedLoads(deps.sasDir))[0].created).toEqual([
      { objectApiName: 'Pricebook2', referenceIds: ['Pricebook2-000001'] },
      { objectApiName: 'Product2', referenceIds: ['Product2-000001'] },
      { objectApiName: 'PricebookEntry', referenceIds: ['PricebookEntry-000002'] },
    ]);
    expect(await removalPlan(deps.sasDir)).toEqual([
      { objectApiName: 'PricebookEntry', ids: ['01u000000000003'] },
      { objectApiName: 'Product2', ids: ['01t000000000002'] },
      { objectApiName: 'Pricebook2', ids: ['01s000000000001'] },
    ]);
  });

  it('keeps what it wrote when the patch of a cycle throws', async () => {
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'ObjA__c',
          records: [
            { referenceId: 'ObjA__c-000001', fields: { Name: 'A', B__c: 'ObjB__c-000001' } },
          ],
        },
        {
          objectApiName: 'ObjB__c',
          records: [
            { referenceId: 'ObjB__c-000001', fields: { Name: 'B', A__c: 'ObjA__c-000001' } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const writer = makeIdWriter([]);
    writer.update = vi.fn(async () => {
      throw new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record');
    });
    const deps = makeDeps({ dataset, writer });

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect(writer.update).toHaveBeenCalledTimes(1);
    expect((await recordedLoads(deps.sasDir))[0].created).toEqual([
      { objectApiName: 'ObjA__c', referenceIds: ['ObjA__c-000001'] },
      { objectApiName: 'ObjB__c', referenceIds: ['ObjB__c-000001'] },
    ]);
    expect(await removalPlan(deps.sasDir)).toEqual([
      { objectApiName: 'ObjB__c', ids: ['a01000000000002'] },
      { objectApiName: 'ObjA__c', ids: ['a00000000000001'] },
    ]);
  });

  it('keeps what it wrote when the statuses set aside at insert throw', async () => {
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Order',
          records: [{ referenceId: 'Order-000001', fields: { Status: 'ST002' } }],
        },
        {
          objectApiName: 'OrderItem',
          records: [
            { referenceId: 'OrderItem-000001', fields: { OrderId: 'Order-000001', Quantity: 2 } },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const writer = makeIdWriter([]);
    writer.update = vi.fn(async () => {
      throw new Error('REQUEST_RUNNING_TOO_LONG: Your request was running for too long');
    });
    const deps = makeDeps({
      dataset,
      writer,
      queryImpl: async (_org, soql) =>
        soql.includes('FROM OrderStatus')
          ? [
              { ApiName: 'ST002', StatusCode: 'Activated' },
              { ApiName: 'ST001', StatusCode: 'Draft' },
            ]
          : [],
    });

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect(writer.update).toHaveBeenCalledWith(
      '00D-target',
      'Order',
      [{ Id: '801000000000001', Status: 'ST002' }],
      undefined,
      // Told of its calls: the load's journal keeps it while it is out.
      expect.objectContaining({ sending: expect.any(Function) }),
    );
    expect((await recordedLoads(deps.sasDir))[0].created).toEqual([
      { objectApiName: 'Order', referenceIds: ['Order-000001'] },
      { objectApiName: 'OrderItem', referenceIds: ['OrderItem-000001'] },
    ]);
    expect(await removalPlan(deps.sasDir)).toEqual([
      { objectApiName: 'OrderItem', ids: ['802000000000002'] },
      { objectApiName: 'Order', ids: ['801000000000001'] },
    ]);
  });

  it('keeps what the purge left of the earlier load when Production Guard refuses it part way', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedEarlierLoad(sasDir);
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeIdWriter(calls),
      guard: refusingGuard(
        (request) => request.operation === 'delete' && request.objectName === 'Account',
      ),
    });

    const error = await failureOf(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true })),
    );

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect(calls.map((c) => `${c.op}:${c.objectApiName}`)).toEqual(['delete:Contact']);
    expect((error as Error).message).toContain(
      'The load failed after it had deleted 1 record(s) that earlier loads created.',
    );
    // The contact it purged is named nowhere any more; the account it did
    // not reach is still the earlier load's, and the removal takes it alone.
    const loads = await recordedLoads(sasDir);
    expect(loads.map((load) => [...load.mapping.values()])).toEqual([[], [OLD_ACCOUNT]]);
    expect(await removalPlan(sasDir)).toEqual([{ objectApiName: 'Account', ids: [OLD_ACCOUNT] }]);
  });

  it('refuses a reload whose configuration leaves a required field uncovered before it purges anything', async () => {
    // The purge came first: refused for a default nobody had declared, the
    // reload had already deleted what the load before it created, for a load
    // that wrote no record of the dataset.
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedEarlierLoad(sasDir);
    const file = path.join(sasDir, 'referenceid-mapping.json');
    const before = fs.readFileSync(file, 'utf8');
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeIdWriter(calls),
      describes: describeFromDataset(dataset, {
        Contact: [field({ name: 'Region__c', nillable: false })],
      }),
    });

    const error = await failureOf(
      new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true })),
    );

    expect(error).toBeInstanceOf(LoadConfigError);
    const message = (error as Error).message;
    expect(message).toContain('requiredFieldDefaults["Contact.Region__c"]');
    expect(message).toContain('Nothing was written.');
    expect(calls).toEqual([]);
    // The load before it is as it was: its removal, or the next reload, still takes both.
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(await removalPlan(sasDir)).toEqual([
      { objectApiName: 'Contact', ids: [OLD_CONTACT] },
      { objectApiName: 'Account', ids: [OLD_ACCOUNT] },
    ]);
  });

  it('keeps its mapping once when what fails comes after it was kept', async () => {
    // The counting contract is written after the mapping. Kept a second time,
    // the load would be one of the loads before it too, offered for removal
    // twice.
    const dataset = makeAccountContactDataset();
    const deps = makeDeps({ dataset, writer: makeIdWriter([]) });
    fs.mkdirSync(path.join(deps.sasDir, 'counting-contract.00D-target.json'));

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect((error as Error).cause).toMatchObject({ code: 'EISDIR' });
    expect(await recordedLoads(deps.sasDir)).toHaveLength(1);
    expect(await removalPlan(deps.sasDir)).toEqual([
      { objectApiName: 'Contact', ids: ['003000000000002'] },
      { objectApiName: 'Account', ids: ['001000000000001'] },
    ]);
  });

  it('says so when the mapping that would name what it wrote cannot be written', async () => {
    const dataset = makeAccountContactDataset();
    const deps = makeDeps({
      dataset,
      writer: makeIdWriter([]),
      guard: refusingGuard((request) => request.objectName === 'Contact'),
    });
    vi.spyOn(deps.mappingStore, 'persist').mockRejectedValue(
      new Error('ENOSPC: no space left on device'),
    );

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(FrozenLoadFailedError);
    expect((error as FrozenLoadFailedError).mappingKept).toBe(false);
    const message = (error as Error).message;
    expect(message).toMatch(/^Production guard refused insert on Contact/);
    expect(message).toContain(
      'The mapping could not be written, and nothing names what it created — no removal or ' +
        'reload will find it: ENOSPC: no space left on device',
    );
  });

  it('leaves the mapping as it was, and ends on what it failed on, when it failed before writing', async () => {
    const dataset = makeAccountContactDataset();
    const sasDir = makeTmpDir();
    await seedEarlierLoad(sasDir);
    const file = path.join(sasDir, 'referenceid-mapping.json');
    const before = fs.readFileSync(file, 'utf8');
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: makeIdWriter(calls),
      guard: refusingGuard((request) => request.objectName === 'Account'),
    });

    const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

    expect(error).toBeInstanceOf(LoadGuardError);
    expect(calls).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  describe('at an object whose own write throws', () => {
    // The object's line was left at the step that began its turn: beside the
    // failure, the Load tab showed it still being inserted.

    /** Each line the load said of `objectApiName`, in order: its status and its words. */
    const linesOf = (progress: readonly FrozenLoadProgressEvent[], objectApiName: string) =>
      progress.filter((e) => e.objectName === objectApiName).map((e) => [e.status, e.message]);

    it('ends it failed when Production Guard refuses its insert, saying why and what it did not insert', async () => {
      const dataset = makeAccountContactDataset();
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: makeIdWriter([]),
        guard: refusingGuard((request) => request.objectName === 'Contact'),
      });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(linesOf(progress, 'Contact')).toEqual([
        ['started', 'Inserting Contact'],
        [
          'error',
          'Contact: 0 inserted, 0 reused, 0 duplicates skipped, 0 failed, 1 not inserted: ' +
            'the load failed — Production guard refused insert on Contact: not on this org',
        ],
      ]);
    });

    it('ends it failed when its lookup of what the target holds throws, saying why', async () => {
      const dataset = makeAccountContactDataset();
      dataset.objects.push({
        objectApiName: 'AccountContactRelation',
        records: [
          {
            referenceId: 'AccountContactRelation-000001',
            fields: { AccountId: 'Account-000001', ContactId: 'Contact-000001' },
          },
        ],
      });
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: makeIdWriter([]),
        queryImpl: async (_org, soql) => {
          if (soql.includes('FROM AccountContactRelation WHERE IsDirect = true')) {
            throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
          }
          return [];
        },
      });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(linesOf(progress, 'AccountContactRelation')).toEqual([
        ['started', 'Inserting AccountContactRelation'],
        [
          'error',
          'AccountContactRelation: 0 inserted, 0 reused, 0 duplicates skipped, 0 failed, ' +
            '1 not inserted: the load failed — QUERY_TIMEOUT: Your query request was running ' +
            'for too long.',
        ],
      ]);
    });

    it('counts for the audit trail the rows the failure kept from the target, as its line does', async () => {
      // Left out of what the load wrote, the object the load failed on was
      // missing from the audit trail, its rows counted nowhere.
      const dataset = makeAccountContactDataset();
      const writer = makeIdWriter([]);
      const insert = writer.insert;
      writer.insert = vi.fn(async (...args: Parameters<FrozenDmlWriter['insert']>) => {
        if (args[1] === 'Contact') throw new Error('Bulk job failed: the connection was reset');
        return insert(...args);
      });
      const deps = makeDeps({ dataset, writer });

      const error = await failureOf(new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset)));

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect((error as FrozenLoadFailedError).written.perObject).toEqual([
        expect.objectContaining({ objectApiName: 'Account', inserted: 1 }),
        {
          objectApiName: 'Contact',
          fromFiles: 1,
          inserted: 0,
          reused: 0,
          skippedDuplicates: [],
          failed: [],
          notInserted: 1,
        },
      ]);
      // The error says what the load left: what it created, not the rows it never sent.
      expect((error as Error).message).toContain(
        'The load failed after it had created 1 record(s) (Account: 1).',
      );
    });
  });

  describe("at a reload's purge, or a pass after the inserts, whose own write throws", () => {
    // Its line was left at the step that began it, and the statuses, which
    // say nothing before their write, were said nowhere: what the step had
    // done, and why it stopped, went unsaid beside the failure.

    /** Each line the load said of `phase`, in order: its status and its words. */
    const linesOfPhase = (
      progress: readonly FrozenLoadProgressEvent[],
      phase: FrozenLoadProgressEvent['phase'],
    ) => progress.filter((e) => e.phase === phase).map((e) => [e.status, e.message]);

    /** Two cycles of two objects each: pass 2 patches the first object of each. */
    const twoCycles: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: ['Obj', 'Other'].flatMap((prefix) => [
        {
          objectApiName: `${prefix}A__c`,
          records: [
            {
              referenceId: `${prefix}A__c-000001`,
              fields: { Name: 'A', B__c: `${prefix}B__c-000001` },
            },
          ],
        },
        {
          objectApiName: `${prefix}B__c`,
          records: [
            {
              referenceId: `${prefix}B__c-000001`,
              fields: { Name: 'B', A__c: `${prefix}A__c-000001` },
            },
          ],
        },
      ]),
      recordTypes: {},
      personContactSidecar: [],
    };

    it('ends the cycle pass failed when a write of it throws, saying what it resolved, what it did not, and why', async () => {
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = makeWriter([]);
      const update = writer.update;
      let updates = 0;
      writer.update = vi.fn(async (...args: Parameters<FrozenDmlWriter['update']>) => {
        if (++updates === 2) {
          throw new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record');
        }
        return update(...args);
      });
      const deps = makeDeps({ dataset: twoCycles, writer });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, twoCycles, { onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(linesOfPhase(progress, 'pass2')).toEqual([
        ['started', 'Patching cycle FKs'],
        [
          'error',
          'Pass 2: 1 resolved, 0 unresolved, 1 not resolved: the load failed — ' +
            'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record',
        ],
      ]);
    });

    it('ends the statuses failed when a write of them throws, saying what they applied, what they did not, and why', async () => {
      const dataset: FrozenDataset = {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Contract',
            records: [{ referenceId: 'Contract-000001', fields: { Status: 'Activated' } }],
          },
          {
            objectApiName: 'Order',
            records: [{ referenceId: 'Order-000001', fields: { Status: 'Activated' } }],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      };
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = makeIdWriter([]);
      const update = writer.update;
      let updates = 0;
      writer.update = vi.fn(async (...args: Parameters<FrozenDmlWriter['update']>) => {
        if (++updates === 2) {
          throw new Error('REQUEST_RUNNING_TOO_LONG: Your request was running for too long');
        }
        return update(...args);
      });
      const deps = makeDeps({
        dataset,
        writer,
        queryImpl: async (_org, soql) =>
          soql.includes('FROM OrderStatus') || soql.includes('FROM ContractStatus')
            ? [
                { ApiName: 'Activated', StatusCode: 'Activated' },
                { ApiName: 'Draft', StatusCode: 'Draft' },
              ]
            : [],
      });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(linesOfPhase(progress, 'pass2')).toEqual([
        ['started', 'Patching cycle FKs'],
        ['done', 'Pass 2: 0 resolved, 0 unresolved'],
        [
          'error',
          'Statuses: 1 applied, 0 refused, 1 not applied: the load failed — ' +
            'REQUEST_RUNNING_TOO_LONG: Your request was running for too long',
        ],
      ]);
    });

    it("ends a reload's purge failed when Production Guard refuses a delete of it, saying what it purged, what it did not, and why", async () => {
      const dataset = makeAccountContactDataset();
      const sasDir = makeTmpDir();
      await seedEarlierLoad(sasDir);
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        sasDir,
        writer: makeIdWriter([]),
        guard: refusingGuard(
          (request) => request.operation === 'delete' && request.objectName === 'Account',
        ),
      });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      // What it reused ends its own line before the alignment; the purge has one of its own.
      expect(linesOfPhase(progress, 'reload')).toEqual([
        ['started', 'Reusing reference data'],
        ['done', 'Reference data: 0 reused'],
        ['started', 'Deleting what earlier loads created'],
        [
          'error',
          'Purge: 1 deleted, 0 deactivated, 0 failed, 1 not purged: the load failed — ' +
            'Production guard refused delete on Account: not on this org',
        ],
      ]);
    });

    it("ends the check of the required fields before a reload's purge, whose failure then ends the purge's line alone", async () => {
      // The check's line, begun before the purge, was left at the step that
      // began it when the purge failed.
      const dataset = makeAccountContactDataset();
      const sasDir = makeTmpDir();
      await seedEarlierLoad(sasDir);
      const calls: DmlCall[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        sasDir,
        writer: makeIdWriter(calls),
        describes: describeFromDataset(dataset, {
          Contact: [
            field({
              name: 'Mandatory_Lookup__c',
              type: 'reference',
              nillable: false,
              referenceTo: ['Account'],
            }),
          ],
        }),
        config: {
          requiredLookupPlaceholders: {
            'Contact.Mandatory_Lookup__c': { name: 'TECH_PLACEHOLDER_DO_NOT_USE' },
          },
        },
        guard: refusingGuard(
          (request) => request.operation === 'delete' && request.objectName === 'Account',
        ),
      });

      const error = await failureOf(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }),
        ),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      // The placeholder was never begun: the purge failed first.
      expect(calls.filter((c) => c.op === 'insert')).toEqual([]);
      expect(
        progress
          .filter((e) => e.phase === 'placeholders' || e.phase === 'reload')
          .map((e) => [e.phase, e.status, e.message]),
      ).toEqual([
        ['reload', 'started', 'Reusing reference data'],
        ['reload', 'done', 'Reference data: 0 reused'],
        ['placeholders', 'started', 'Checking required fields'],
        ['placeholders', 'done', 'Required fields checked'],
        ['reload', 'started', 'Deleting what earlier loads created'],
        [
          'reload',
          'error',
          'Purge: 1 deleted, 0 deactivated, 0 failed, 1 not purged: the load failed — ' +
            'Production guard refused delete on Account: not on this org',
        ],
      ]);
    });
  });
});

describe('FrozenDatasetLoader — the orders a reload set to Draft for deletes that did not come', () => {
  // An activated order is set to Draft before the purge deletes it. Stopped
  // between the two, a reload left the order deactivated, and the load that
  // created it named with an order modified after it: that load's removal
  // kept the order as changed since.

  /** The user the session to the target writes as, and someone else. */
  const USER = '005000000000001AAA';
  const COLLEAGUE = '005000000000002AAA';
  const ORDER = '801000000000001AAA';
  const OTHER_ORDER = '801000000000002AAA';
  const ITEM = '802000000000001AAA';
  /** The target's dates of what the earlier load wrote: its order, activated last. */
  const LOADED = { first: '2026-09-23T10:00:01.000Z', last: '2026-09-23T10:00:05.000Z' };
  const AT_LOAD = '2026-09-23T10:00:05.000+0000';

  type Row = Record<string, unknown> & { Id: string };

  /**
   * The target in memory, as the reload and a removal both reach it: the
   * statuses an order goes through, the earlier load's activated order and
   * its item, a write dated by the org's clock as the running user, a delete
   * that takes an order's items along — and that an activated order, or an
   * item of one, is refused — and what `refuse` refuses besides.
   */
  class OrderTarget {
    readonly rows = new Map<string, Row[]>([
      [
        'OrderStatus',
        [
          { Id: 'status-1', ApiName: 'ST001', StatusCode: 'Draft' },
          { Id: 'status-2', ApiName: 'ST002', StatusCode: 'Activated' },
        ],
      ],
      ['Order', [this.loaded(ORDER, { Status: 'ST002' })]],
      ['OrderItem', [this.loaded(ITEM, { OrderId: ORDER })]],
    ]);
    /** A write the target refuses, with its error. */
    refuse?: (
      operation: 'update' | 'delete',
      object: string,
      record: Record<string, unknown>,
    ) => string | undefined;
    private tick = 0;
    private inserted = 0;

    /** A record the earlier load created, as it left it. */
    loaded(id: string, fields: Record<string, unknown>): Row {
      return {
        Id: id,
        CreatedDate: AT_LOAD,
        LastModifiedDate: AT_LOAD,
        CreatedById: USER,
        LastModifiedById: USER,
        ...fields,
      };
    }

    /** The org's clock: a second on at every reading. */
    now(): string {
      return new Date(Date.parse('2026-09-24T12:00:00.000Z') + 1_000 * ++this.tick).toISOString();
    }

    row(object: string, id: string): Row | undefined {
      return (this.rows.get(object) ?? []).find((row) => row.Id === id);
    }

    /** What a query of the shapes the loader and the removal send answers. */
    select(soql: string): Row[] {
      const match = /^SELECT (.+?) FROM (\w+)(?: WHERE (\w+) IN \((.*?)\))?(?: LIMIT \d+)?$/.exec(
        soql,
      );
      if (!match) return [];
      const [, columns, object, field, list] = match;
      const wanted = list?.split(', ').map((quoted) => quoted.slice(1, -1));
      return (this.rows.get(object) ?? [])
        .filter((row) => !wanted || wanted.includes(String(row[field])))
        .map((row) => ({
          Id: row.Id,
          ...Object.fromEntries(columns.split(', ').map((c) => [c, row[c]])),
        }));
    }

    private activated(order: Row | undefined): boolean {
      return order?.Status === 'ST002';
    }

    update(object: string, records: Array<Record<string, unknown>>): OperationOutcome[] {
      return records.map((record) => {
        const id = String(record.Id);
        const row = this.row(object, id);
        if (!row) return { id, success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
        const refusal = this.refuse?.('update', object, record);
        if (refusal) return { id, success: false, errors: [refusal] };
        Object.assign(row, record, { LastModifiedDate: this.now(), LastModifiedById: USER });
        return { id, success: true, errors: [] };
      });
    }

    delete(object: string, ids: string[]): OperationOutcome[] {
      return ids.map((id) => {
        const row = this.row(object, id);
        if (!row) return { id, success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
        const order = object === 'Order' ? row : this.row('Order', String(row.OrderId));
        const refusal =
          this.refuse?.('delete', object, row) ??
          (this.activated(order)
            ? 'FIELD_INTEGRITY_EXCEPTION: unable to modify activated order'
            : undefined);
        if (refusal) return { id, success: false, errors: [refusal] };
        this.rows.set(
          object,
          (this.rows.get(object) ?? []).filter((r) => r.Id !== id),
        );
        if (object === 'Order') {
          this.rows.set(
            'OrderItem',
            (this.rows.get('OrderItem') ?? []).filter((item) => item.OrderId !== id),
          );
        }
        return { id, success: true, errors: [] };
      });
    }

    /** The loader's writer: every write answered as the target answers it. */
    writer(): FrozenDmlWriter {
      return {
        insert: vi.fn(async (_org: string, object: string, records: Record<string, unknown>[]) =>
          records.map((record) => {
            const id = `${object.slice(0, 3)}${String(++this.inserted).padStart(12, '0')}AAA`;
            const at = this.now();
            const created = { CreatedDate: at, LastModifiedDate: at, SystemModstamp: at };
            this.rows.set(object, [
              ...(this.rows.get(object) ?? []),
              { ...record, ...created, Id: id, CreatedById: USER, LastModifiedById: USER },
            ]);
            return { id, success: true, errors: [] };
          }),
        ),
        update: vi.fn(async (_org: string, object: string, records: Record<string, unknown>[]) =>
          this.update(object, records),
        ),
        delete: vi.fn(async (_org: string, object: string, ids: string[]) =>
          this.delete(object, ids),
        ),
      };
    }

    /** The target as a removal of a load reaches it. */
    removalOrg(): RemovalOrg {
      const answer = (outcomes: OperationOutcome[]) =>
        outcomes.map(({ id, success, errors }) => ({
          id,
          success,
          errors: errors.map((error) => ({ statusCode: error.split(':')[0], message: error })),
        }));
      return {
        query: async (soql) => {
          const records = this.select(soql);
          return { totalSize: records.length, done: true, records };
        },
        destroy: async (object, ids) => answer(this.delete(object, ids)),
        update: async (object, records) => answer(this.update(object, records)),
        describe: async (object) => ({
          name: object,
          label: object,
          fields: [],
          childRelationships:
            object === 'Order'
              ? [{ childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true }]
              : [],
        }),
        describeGlobal: async () => ({
          sobjects: ['Order', 'OrderItem'].map((name) => ({
            name,
            label: name,
            queryable: true,
            createable: true,
            layoutable: true,
          })),
        }),
        serverTime: async () => this.now(),
        userId: async () => USER,
        // Every record a removal here reads is found: the recycle bin is never asked.
        queryDeleted: async () => ({ records: [] }),
      };
    }
  }

  /** The mapping of the load that created the order and its item. */
  async function orderLoaded(sasDir: string): Promise<void> {
    await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
      now: () => new Date('2026-09-23T10:00:06.000Z'),
    }).persist(
      new Map([
        ['Order-000001', ORDER],
        ['OrderItem-000001', ITEM],
      ]),
      {
        created: [
          { objectApiName: 'Order', referenceIds: ['Order-000001'] },
          { objectApiName: 'OrderItem', referenceIds: ['OrderItem-000001'] },
        ],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
        writtenBetween: LOADED,
      },
    );
  }

  /** The loads the sas records, the last first. */
  const recordedLoads = (sasDir: string) =>
    new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).recordedLoads();

  /**
   * Remove the load a removal takes next, as the Load tab's card removes it:
   * dated by the target's dates of what it wrote, or, for a load the target
   * did not date, by this machine's clock as it began and as it ended.
   */
  async function removeNextLoad(sasDir: string, target: OrderTarget) {
    const load = loadToRemove(await recordedLoads(sasDir));
    if (!load) throw new Error('no load to remove');
    const span = load.writtenBetween;
    const began = Date.parse(load.startedAt ?? '');
    const ended = Date.parse(load.endedAt);
    const outcome = await removeRunRecords(target.removalOrg(), loadCreatedRecords(load), {
      ...(span
        ? { runStartedAt: new Date(span.first), runEndedAt: new Date(span.last) }
        : { runDurationMs: ended - began, runRecordedAt: new Date(ended) }),
      removalStamps: load.removalStamps,
      removalSpans: load.removalSpans,
      includeChanged: false,
    });
    return outcome.objects.map(
      (o) =>
        `${o.objectApiName}: ${o.deleted} deleted, ${o.keptChanged} kept changed, ` +
        `${o.keptDependents} kept for ${o.heldBy.join(', ') || 'nothing'}, ${o.refused} refused`,
    );
  }

  /**
   * A reload of a dataset without the order, over its target, with the load's
   * writer stopped by the cancel as the bulk writer is — a write sent once the
   * cancel came writes nothing — and the cancel coming as the order is set to
   * Draft.
   *
   * @param afterGiveBack - What happens in the target once the order's status
   *   is given back, before anything else is asked of it.
   */
  function reloadCancelledAtTheDraft(
    target: OrderTarget,
    sasDir: string,
    more: Pick<FrozenDatasetLoaderDeps, 'serverTime' | 'look'> = {},
    afterGiveBack?: () => void,
  ) {
    const dataset = makeAccountContactDataset();
    const stop = new AbortController();
    const writes = target.writer();
    const writer: FrozenDmlWriter = {
      insert: async (...args) => (stop.signal.aborted ? [] : writes.insert(...args)),
      update: async (...args) => {
        if (stop.signal.aborted) return [];
        const outcomes = await writes.update(...args);
        if (args[1] === 'Order') stop.abort();
        return outcomes;
      },
      delete: async (...args) => (stop.signal.aborted ? [] : writes.delete(...args)),
    };
    const deps = {
      ...makeDeps({
        dataset,
        sasDir,
        writer,
        queryImpl: async (_org: string, soql: string) => target.select(soql),
        userId: USER,
      }),
      restoringWriter: {
        ...writes,
        update: async (...args: Parameters<FrozenDmlWriter['update']>) => {
          const outcomes = await writes.update(...args);
          afterGiveBack?.();
          return outcomes;
        },
      },
      ...more,
    };
    return new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { reload: true, signal: stop.signal }))
      .catch((e: unknown) => e);
  }

  it('gives the order its status back when a cancel stops the reload before its delete, and its removal takes it', async () => {
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);

    const error = await reloadCancelledAtTheDraft(target, sasDir);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    // Set to Draft for its delete, and given its status back: nothing was deleted.
    expect(target.row('Order', ORDER)?.Status).toBe('ST002');
    expect(target.row('OrderItem', ITEM)).toBeDefined();
    // What the reload left on it is its doing, not a change: the removal of
    // the load that created the order takes it.
    expect(await removeNextLoad(sasDir, target)).toEqual([
      'OrderItem: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
      'Order: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
    ]);
  });

  it('gives no status back to an order someone cancelled right after the reload read it at its draft', async () => {
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);
    const select = target.select.bind(target);
    target.select = (soql) => {
      const rows = select(soql);
      const order = target.row('Order', ORDER);
      // The read that finds it at the draft the reload gave it, just before its status goes back.
      if (soql.startsWith('SELECT Id, Status FROM Order ') && order?.Status === 'ST001') {
        Object.assign(order, { Status: 'ST009', LastModifiedDate: target.now() });
      }
      return rows;
    };

    const error = await reloadCancelledAtTheDraft(target, sasDir);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(target.row('Order', ORDER)?.Status).toBe('ST009');
  });

  it('leaves the status of an order someone changed as the reload began: its delete is to find their change', async () => {
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);
    const deps = makeDeps({
      dataset: makeAccountContactDataset(),
      sasDir,
      writer: target.writer(),
      queryImpl: async (_org: string, soql: string) => target.select(soql),
      userId: USER,
    });
    const asked: Array<[string, readonly string[]]> = [];

    await new FrozenDatasetLoader({
      ...deps,
      look: {
        ahead: new ChangesAhead(),
        staying: async (objectApiName, ids) => {
          asked.push([objectApiName, ids]);
          return new Map([[ORDER, { code: 'CHANGED_SINCE_SENT', reason: 'Changed.' }]]);
        },
      },
    }).load(makeOptions(deps, makeAccountContactDataset(), { reload: true }));

    expect(asked).toEqual([['Order', [ORDER]]]);
    // Past Draft, the org refuses its delete here; the writer would not have sent it.
    expect(target.row('Order', ORDER)?.Status).toBe('ST002');
  });

  it('gives it back when Production Guard refuses the delete that follows, without keeping a mapping of its own', async () => {
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);
    const guard = new ProductionGuard();
    const judge = guard.check.bind(guard);
    vi.spyOn(guard, 'check').mockImplementation((request) =>
      request.operation === 'delete'
        ? {
            allowed: false,
            requiresConfirmation: false,
            blockedReason: 'not on this org',
            warnings: [],
            impactSummary: '',
          }
        : judge(request),
    );
    const dataset = makeAccountContactDataset();
    const deps = makeDeps({
      dataset,
      sasDir,
      guard,
      writer: target.writer(),
      queryImpl: async (_org, soql) => target.select(soql),
      userId: USER,
    });

    const error = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { reload: true }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LoadGuardError);
    expect(target.row('Order', ORDER)?.Status).toBe('ST002');
    // Nothing created or purged: the mapping names the load that created the
    // order, with what the reload left on it.
    const loads = await recordedLoads(sasDir);
    expect(loads).toHaveLength(1);
    expect(loads[0].removalStamps).toEqual({
      [ORDER]: target.row('Order', ORDER)?.LastModifiedDate,
    });
    expect(await removeNextLoad(sasDir, target)).toEqual([
      'OrderItem: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
      'Order: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
    ]);
  });

  it('gives back the status of an order the target would not let it delete, and names one it could not', async () => {
    const target = new OrderTarget();
    target.rows.set('Order', [
      target.loaded(ORDER, { Status: 'ST002' }),
      target.loaded(OTHER_ORDER, { Status: 'ST002' }),
    ]);
    target.refuse = (operation, object, record) => {
      if (operation === 'delete' && object === 'Order') return 'DELETE_FAILED: it has invoices';
      if (operation === 'update' && record.Id === OTHER_ORDER && record.Status === 'ST002') {
        return 'FIELD_CUSTOM_VALIDATION_EXCEPTION: activation is closed this month';
      }
      return undefined;
    };
    const sasDir = makeTmpDir();
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([
        ['Order-000001', ORDER],
        ['Order-000002', OTHER_ORDER],
      ]),
      {
        created: [{ objectApiName: 'Order', referenceIds: ['Order-000001', 'Order-000002'] }],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
        writtenBetween: LOADED,
      },
    );
    const dataset = makeAccountContactDataset();
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: target.writer(),
      queryImpl: async (_org, soql) => target.select(soql),
      userId: USER,
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true }),
    );

    expect(target.row('Order', ORDER)?.Status).toBe('ST002');
    expect(target.row('Order', OTHER_ORDER)?.Status).toBe('ST001');
    expect(report.status).toBe('completed-with-errors');
    expect(report.purge.failures).toEqual([
      { objectApiName: 'Order', recordId: ORDER, errors: ['DELETE_FAILED: it has invoices'] },
      {
        objectApiName: 'Order',
        recordId: OTHER_ORDER,
        errors: [
          'DELETE_FAILED: it has invoices',
          'Status set to ST001 for the purge, and left there: ST002 could not be given back — ' +
            'FIELD_CUSTOM_VALIDATION_EXCEPTION: activation is closed this month',
        ],
      },
    ]);
    // Both stay named with the load that created them, with what the purge left on them.
    const [, earlier] = await recordedLoads(sasDir);
    expect(Object.keys(earlier.removalStamps).sort()).toEqual([ORDER, OTHER_ORDER]);
  });

  it('stamps no order someone changed since the load that created it: that change stays one', async () => {
    const target = new OrderTarget();
    Object.assign(target.row('Order', ORDER) ?? {}, {
      LastModifiedDate: '2026-09-23T15:00:00.000+0000',
      LastModifiedById: COLLEAGUE,
    });
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);

    const error = await reloadCancelledAtTheDraft(target, sasDir);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(target.row('Order', ORDER)?.Status).toBe('ST002');
    // Nothing created or purged: the mapping names the load that created the
    // order, and nothing the reload left on it.
    const loads = await recordedLoads(sasDir);
    expect(loads).toHaveLength(1);
    expect(loads[0].removalStamps).toEqual({});
    // Its item stays with the order, still activated, which the platform
    // locks it under: kept for the order, and never sent to be refused.
    expect(await removeNextLoad(sasDir, target)).toEqual([
      'OrderItem: 0 deleted, 0 kept changed, 1 kept for Order, 0 refused',
      'Order: 0 deleted, 1 kept changed, 0 kept for nothing, 0 refused',
    ]);
  });

  describe('of a load the target did not date', () => {
    // A load whose dates could not all be read back is dated, by its removal,
    // by this machine's clock as it ended, read on the target's. The purge
    // judged its records by no date at all: the order it gave back was never
    // stamped, and the removal of that load kept it as changed since.

    /** The mapping of the load that created the order and its item, undated by the target. */
    async function orderLoadedUndated(sasDir: string): Promise<void> {
      await new SasReferenceIdMappingStore(sasDir, {
        guard: new SasPathGuard(repoRoot),
        now: () => new Date('2026-09-23T10:00:06.000Z'),
      }).persist(
        new Map([
          ['Order-000001', ORDER],
          ['OrderItem-000001', ITEM],
        ]),
        {
          created: [
            { objectApiName: 'Order', referenceIds: ['Order-000001'] },
            { objectApiName: 'OrderItem', referenceIds: ['OrderItem-000001'] },
          ],
          startedAt: new Date('2026-09-23T10:00:00.000Z'),
        },
      );
    }

    beforeEach(() => {
      // This machine's clock, a few seconds behind the target's.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-09-24T12:00:00.000Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('stamps what it gave back of a record as that load left it, and the removal of that load takes it', async () => {
      const target = new OrderTarget();
      const sasDir = makeTmpDir();
      await orderLoadedUndated(sasDir);

      const error = await reloadCancelledAtTheDraft(target, sasDir, {
        serverTime: async () => target.now(),
      });

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(target.row('Order', ORDER)?.Status).toBe('ST002');
      const [load] = await recordedLoads(sasDir);
      expect(load.writtenBetween).toBeUndefined();
      expect(load.removalStamps).toEqual({
        [ORDER]: target.row('Order', ORDER)?.LastModifiedDate,
      });
      expect(await removeNextLoad(sasDir, target)).toEqual([
        'OrderItem: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
        'Order: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
      ]);
    });

    describe('killed as it gave its order its status', () => {
      /** The journal of that load: its order and item in, the update sent and never answered. */
      async function killedAtItsStatus(sasDir: string): Promise<void> {
        let at = Date.parse('2026-09-23T10:00:00.000Z');
        const journal = new SasReferenceIdMappingStore(sasDir, {
          guard: new SasPathGuard(repoRoot),
          now: () => new Date((at += 1_000)),
        }).journal(new Date('2026-09-23T10:00:00.000Z'));
        journal.writtenAs(USER);
        await journal.sending('Order', 1);
        journal.created('Order', [['Order-000001', ORDER]]);
        journal.created('OrderItem', [['OrderItem-000001', ITEM]]);
        await journal.updating?.('Order', [{ Id: ORDER, Status: 'ST002' }])?.line;
        await journal.close();
      }
      /** The target ends that update a quarter of a minute after the last line of the load. */
      const activatedAfter = (target: OrderTarget, by = USER): void => {
        Object.assign(target.row('Order', ORDER) ?? {}, {
          LastModifiedDate: '2026-09-23T10:00:20.000+0000',
          LastModifiedById: by,
        });
      };

      it('stamps what it gave back of that order, and the removal of that load takes it', async () => {
        const target = new OrderTarget();
        activatedAfter(target);
        const sasDir = makeTmpDir();
        await killedAtItsStatus(sasDir);

        await reloadCancelledAtTheDraft(target, sasDir, { serverTime: async () => target.now() });

        expect(target.row('Order', ORDER)?.Status).toBe('ST002');
        const [load] = await recordedLoads(sasDir);
        expect(load.removalStamps).toEqual({
          [ORDER]: target.row('Order', ORDER)?.LastModifiedDate,
        });
        expect(await removeNextLoad(sasDir, target)).toEqual([
          'OrderItem: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
          'Order: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
        ]);
      });

      it('stamps nothing of it once a colleague was the last to change it', async () => {
        const target = new OrderTarget();
        activatedAfter(target, COLLEAGUE);
        const sasDir = makeTmpDir();
        await killedAtItsStatus(sasDir);

        await reloadCancelledAtTheDraft(target, sasDir, { serverTime: async () => target.now() });

        const [load] = await recordedLoads(sasDir);
        expect(load.removalStamps).toEqual({});
      });
    });

    it('stamps no order someone changed since that load', async () => {
      const target = new OrderTarget();
      Object.assign(target.row('Order', ORDER) ?? {}, {
        LastModifiedDate: '2026-09-23T15:00:00.000+0000',
        LastModifiedById: COLLEAGUE,
      });
      const sasDir = makeTmpDir();
      await orderLoadedUndated(sasDir);

      await reloadCancelledAtTheDraft(target, sasDir, { serverTime: async () => target.now() });

      const [load] = await recordedLoads(sasDir);
      expect(load.removalStamps).toEqual({});
      expect(await removeNextLoad(sasDir, target)).toEqual([
        'OrderItem: 0 deleted, 0 kept changed, 1 kept for Order, 0 refused',
        'Order: 0 deleted, 1 kept changed, 0 kept for nothing, 0 refused',
      ]);
    });

    it('stamps nothing when the target does not tell its clock: no date says what is as that load left it', async () => {
      const target = new OrderTarget();
      const sasDir = makeTmpDir();
      await orderLoadedUndated(sasDir);

      await reloadCancelledAtTheDraft(target, sasDir, {
        serverTime: async () => {
          throw new Error('INVALID_SESSION_ID');
        },
      });

      const [load] = await recordedLoads(sasDir);
      expect(load.removalStamps).toEqual({});
    });
  });

  it('keeps at once what it left on an order it set to Draft: killed during its deletes, it leaves that order to the removal of its load', async () => {
    // Kept once the purge had given the status back, a reload killed before
    // that left an order at Draft its load's removal kept as changed since,
    // and over which the next reload was refused.
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);
    const dataset = makeAccountContactDataset();
    let deleting!: () => void;
    const killed = new Promise<void>((resolve) => {
      deleting = resolve;
    });
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: {
        ...target.writer(),
        // Never answered, and nothing of the load runs after it.
        delete: () => {
          deleting();
          return new Promise(() => undefined);
        },
      },
      queryImpl: async (_org, soql) => target.select(soql),
      userId: USER,
    });

    void new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true }));
    await killed;

    expect(target.row('Order', ORDER)?.Status).toBe('ST001');
    expect(await removeNextLoad(sasDir, target)).toEqual([
      'OrderItem: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
      'Order: 1 deleted, 0 kept changed, 0 kept for nothing, 0 refused',
    ]);
  });

  it('stamps no order a colleague edits between its status given back and the stamp read', async () => {
    // Read by its date alone, the colleague's edit was kept as the reload's
    // doing, and the removal of the load deleted the order it was made on.
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);

    const error = await reloadCancelledAtTheDraft(target, sasDir, {}, () => {
      Object.assign(target.row('Order', ORDER) ?? {}, {
        Description: 'Keep for the audit',
        LastModifiedDate: target.now(),
        LastModifiedById: COLLEAGUE,
      });
    });

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(target.row('Order', ORDER)?.Status).toBe('ST002');
    const loads = await recordedLoads(sasDir);
    expect(loads).toHaveLength(1);
    // The stamp is what its Draft left on it, before the edit.
    expect(Date.parse(loads[0].removalStamps[ORDER] ?? '')).toBeLessThan(
      Date.parse(String(target.row('Order', ORDER)?.LastModifiedDate)),
    );
    expect(await removeNextLoad(sasDir, target)).toEqual([
      'OrderItem: 0 deleted, 0 kept changed, 1 kept for Order, 0 refused',
      'Order: 0 deleted, 1 kept changed, 0 kept for nothing, 0 refused',
    ]);
    expect(target.row('Order', ORDER)?.Description).toBe('Keep for the audit');
  });

  it('stamps no order someone was seen to change before a call of the reload signed it anew', async () => {
    // From then on the org names the reload as the last to have changed it:
    // kept as its doing, the edit went with the order as the load was removed.
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);
    const written: string[] = [];

    await reloadCancelledAtTheDraft(target, sasDir, {
      look: {
        ahead: new ChangesAhead(),
        staying: async () => new Map(),
        seenChanged: async (_objectApiName, ids) => new Set(ids.map((id) => id.slice(0, 15))),
        beforeWriting: async (objectApiName) => void written.push(objectApiName),
      },
    });

    // Read before the write that gives the status back, which no stop holds.
    expect(written).toEqual(['Order']);
    expect(target.row('Order', ORDER)).toMatchObject({ Status: 'ST002', LastModifiedById: USER });
    expect((await recordedLoads(sasDir))[0].removalStamps).toEqual({});
  });

  it('stamps nothing when the target does not say which user the reload writes as', async () => {
    const target = new OrderTarget();
    const sasDir = makeTmpDir();
    await orderLoaded(sasDir);
    const dataset = makeAccountContactDataset();
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: target.writer(),
      queryImpl: async (_org, soql) => target.select(soql),
    });
    target.refuse = (operation, object) =>
      operation === 'delete' && object === 'Order' ? 'DELETE_FAILED: it has invoices' : undefined;

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset, { reload: true }));

    expect(target.row('Order', ORDER)?.Status).toBe('ST002');
    const [, earlier] = await recordedLoads(sasDir);
    expect(earlier.removalStamps).toEqual({});
  });
});

describe("FrozenDatasetLoader — what a reload's purge is refused, and a parent then takes along", () => {
  // A sandbox would not delete a contract item price under its activated
  // contract, then deleted the contract, and the price with it. Purged
  // children first, the price was counted among the failures: the purge's
  // line ended failed, and the load with errors, for a record that was gone.

  const CONTRACT = '800000000000001AAA';
  const PRICE = '1Au000000000001AAA';
  const AT_LOAD = '2026-09-23T10:00:05.000+0000';

  type Row = Record<string, unknown> & { Id: string };

  /**
   * The target in memory: the earlier load's activated contract and its item
   * price. It refuses to delete an item price while its contract is
   * activated, and deletes the contract, and its item prices with it.
   */
  class ContractTarget {
    readonly rows = new Map<string, Row[]>([
      [
        'ContractStatus',
        [
          { Id: 'status-1', ApiName: 'Draft', StatusCode: 'Draft' },
          { Id: 'status-2', ApiName: 'Activated', StatusCode: 'Activated' },
        ],
      ],
      [
        'Contract',
        [{ Id: CONTRACT, Status: 'Activated', CreatedDate: AT_LOAD, LastModifiedDate: AT_LOAD }],
      ],
      [
        'ContractItemPrice',
        [{ Id: PRICE, ContractId: CONTRACT, CreatedDate: AT_LOAD, LastModifiedDate: AT_LOAD }],
      ],
    ]);
    readonly queries: string[] = [];
    private inserted = 0;

    /** What a query of the shapes the loader sends answers. */
    select(soql: string): Row[] {
      this.queries.push(soql);
      const match = /^SELECT (.+?) FROM (\w+)(?: WHERE (\w+) IN \((.*?)\))?(?: LIMIT \d+)?$/.exec(
        soql,
      );
      if (!match) return [];
      const [, columns, object, field, list] = match;
      const wanted = list?.split(', ').map((quoted) => quoted.slice(1, -1));
      return (this.rows.get(object) ?? [])
        .filter((row) => !wanted || wanted.includes(String(row[field])))
        .map((row) => ({
          Id: row.Id,
          ...Object.fromEntries(columns.split(', ').map((c) => [c, row[c]])),
        }));
    }

    delete(object: string, ids: string[]): OperationOutcome[] {
      return ids.map((id) => {
        const row = (this.rows.get(object) ?? []).find((r) => r.Id === id);
        if (!row) return { id, success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
        const contract = (this.rows.get('Contract') ?? []).find((c) => c.Id === row.ContractId);
        if (object === 'ContractItemPrice' && contract?.Status === 'Activated') {
          return {
            id,
            success: false,
            errors: ['INVALID_INPUT: cannot delete a contract item price in an active contract'],
          };
        }
        this.rows.set(
          object,
          (this.rows.get(object) ?? []).filter((r) => r.Id !== id),
        );
        if (object === 'Contract') {
          this.rows.set(
            'ContractItemPrice',
            (this.rows.get('ContractItemPrice') ?? []).filter((price) => price.ContractId !== id),
          );
        }
        return { id, success: true, errors: [] };
      });
    }

    /** The loader's writer, answering as the target answers. */
    writer(): FrozenDmlWriter {
      return {
        insert: vi.fn(async (_org: string, object: string, records: Record<string, unknown>[]) =>
          records.map((record) => {
            const id = `${object.slice(0, 3)}${String(++this.inserted).padStart(12, '0')}NEW`;
            this.rows.set(object, [...(this.rows.get(object) ?? []), { ...record, Id: id }]);
            return { id, success: true, errors: [] };
          }),
        ),
        update: vi.fn(async (_org: string, _object: string, records: Record<string, unknown>[]) =>
          records.map((record) => ({ id: String(record.Id), success: true, errors: [] })),
        ),
        delete: vi.fn(async (_org: string, object: string, ids: string[]) =>
          this.delete(object, ids),
        ),
      };
    }
  }

  /** The mapping of the load that created the contract and its item price. */
  async function contractLoaded(sasDir: string): Promise<void> {
    await new SasReferenceIdMappingStore(sasDir, {
      guard: new SasPathGuard(repoRoot),
      now: () => new Date('2026-09-23T10:00:06.000Z'),
    }).persist(
      new Map([
        ['Contract-000001', CONTRACT],
        ['ContractItemPrice-000001', PRICE],
      ]),
      {
        created: [
          { objectApiName: 'Contract', referenceIds: ['Contract-000001'] },
          { objectApiName: 'ContractItemPrice', referenceIds: ['ContractItemPrice-000001'] },
        ],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
  }

  /** The dataset loaded again: a contract, and an item price under it, written after it. */
  const contractDataset = (): FrozenDataset => ({
    datasetVersion: '1.0.0',
    objects: [
      {
        objectApiName: 'Contract',
        records: [{ referenceId: 'Contract-000001', fields: { Status: 'Draft' } }],
      },
      {
        objectApiName: 'ContractItemPrice',
        records: [
          { referenceId: 'ContractItemPrice-000001', fields: { ContractId: 'Contract-000001' } },
        ],
      },
    ],
    recordTypes: {},
    personContactSidecar: [],
  });

  /** The loads the sas records, the last first. */
  const recordedLoads = (sasDir: string) =>
    new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).recordedLoads();

  /** Whether a load the sas records still names the item price. */
  const namesThePrice = async (sasDir: string): Promise<boolean> =>
    (await recordedLoads(sasDir)).some((load) =>
      loadCreatedRecords(load).some(({ ids }) => ids.includes(PRICE)),
    );

  it('counts as purged an item price the target refused under its activated contract, which the contract took along', async () => {
    const target = new ContractTarget();
    const sasDir = makeTmpDir();
    await contractLoaded(sasDir);
    const dataset = contractDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: target.writer(),
      queryImpl: async (_org, soql) => target.select(soql),
    });

    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }),
    );

    expect(target.rows.get('ContractItemPrice')?.map((row) => row.Id)).not.toContain(PRICE);
    expect(report.purge.deleted).toEqual({ ContractItemPrice: 1, Contract: 1 });
    expect(report.purge.failures).toEqual([]);
    expect(report.status).toBe('completed');
    // Sent again once the contract had gone, the price answers it is gone.
    expect(
      progress
        .filter((e) => e.phase === 'reload' && e.status !== 'started')
        .map((e) => [e.status, e.message])
        .at(-1),
    ).toEqual([
      'done',
      'Reload pass done — 1 refused at first, sent again once the rest had gone: 1 went',
    ]);
    // No longer the earlier load's: neither the next reload nor a removal
    // sets out to take it again.
    expect(await namesThePrice(sasDir)).toBe(false);
    expect(await recordedLoads(sasDir)).toHaveLength(1);
  });

  it('leaves an item price the cancel came after to the next reload, which finds it gone', async () => {
    const target = new ContractTarget();
    const sasDir = makeTmpDir();
    await contractLoaded(sasDir);
    const dataset = contractDataset();
    // Cancelled as the contract's delete goes out: the purge sends nothing
    // more, neither the item price again nor the read that would find it gone.
    const stop = new AbortController();
    const writes = target.writer();
    let queriesAtTheCancel = 0;
    const deletes: string[] = [];
    const writer: FrozenDmlWriter = {
      ...writes,
      delete: async (...args) => {
        deletes.push(args[1]);
        const outcomes = await writes.delete(...args);
        if (args[1] === 'Contract') {
          stop.abort();
          queriesAtTheCancel = target.queries.length;
        }
        return outcomes;
      },
    };
    const deps = makeDeps({
      dataset,
      sasDir,
      writer,
      queryImpl: async (_org, soql) => target.select(soql),
    });

    const error = await new FrozenDatasetLoader(deps)
      .load(makeOptions(deps, dataset, { reload: true, signal: stop.signal }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FrozenLoadCancelledError);
    expect(deletes).toEqual(['ContractItemPrice', 'Contract']);
    expect(
      target.queries
        .slice(queriesAtTheCancel)
        .filter((q) => q.startsWith('SELECT Id FROM ContractItemPrice')),
    ).toEqual([]);
    // Kept with the earlier load: what a removal of it would take, and find gone.
    expect(await namesThePrice(sasDir)).toBe(true);

    const deps2 = makeDeps({
      dataset,
      sasDir,
      writer: target.writer(),
      queryImpl: async (_org, soql) => target.select(soql),
    });
    const report = await new FrozenDatasetLoader(deps2).load(
      makeOptions(deps2, dataset, { reload: true }),
    );

    expect(report.purge.deleted).toEqual({});
    expect(report.purge.alreadyGone).toEqual({ ContractItemPrice: 1 });
    expect(report.purge.failures).toEqual([]);
    expect(await namesThePrice(sasDir)).toBe(false);
  });
});

describe("FrozenDatasetLoader — a reload's purge, once the rest has gone", () => {
  const ACCOUNT = '001000000000001AAA';
  const CONTACT = '003000000000001AAA';
  const OPPORTUNITY = '006000000000001AAA';
  const INSUFFICIENT_ACCESS =
    'INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id';

  type Row = Record<string, unknown> & { Id: string };

  /**
   * The target in memory, holding what an earlier load created: an account,
   * a contact, and an opportunity of the account's — an object the dataset
   * loaded again no longer has, so the purge reaches it last.
   */
  class Target {
    readonly rows = new Map<string, Row[]>([
      ['Account', [{ Id: ACCOUNT }]],
      ['Contact', [{ Id: CONTACT }]],
      ['Opportunity', [{ Id: OPPORTUNITY, AccountId: ACCOUNT }]],
    ]);
    readonly deletes: Array<{ object: string; ids: string[] }> = [];
    /** Records the session cannot see: no query answers them, and their delete is refused. */
    readonly outOfSight = new Set<string>();
    /** Refuses a delete, in the target's words. */
    refuse?: (object: string, row: Row) => string | undefined;
    /** Fails a read, by its text. */
    failRead?: (soql: string) => boolean;
    private inserted = 0;

    select(soql: string): Row[] {
      if (this.failRead?.(soql))
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      const match = /^SELECT (.+?) FROM (\w+) WHERE Id IN \((.*?)\)$/.exec(soql);
      if (!match) return [];
      const [, columns, object, list] = match;
      const wanted = list.split(', ').map((quoted) => quoted.slice(1, -1));
      const read = columns.split(', ');
      return (this.rows.get(object) ?? [])
        .filter((row) => wanted.includes(row.Id) && !this.outOfSight.has(row.Id))
        .map((row) => ({
          ...Object.fromEntries(Object.entries(row).filter(([name]) => read.includes(name))),
          Id: row.Id,
        }));
    }

    delete(object: string, ids: string[]): OperationOutcome[] {
      this.deletes.push({ object, ids: [...ids] });
      return ids.map((id) => {
        if (this.outOfSight.has(id)) return { id, success: false, errors: [INSUFFICIENT_ACCESS] };
        const row = (this.rows.get(object) ?? []).find((r) => r.Id === id);
        if (!row) return { id, success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
        const refused = this.refuse?.(object, row);
        if (refused) return { id, success: false, errors: [refused] };
        this.rows.set(
          object,
          (this.rows.get(object) ?? []).filter((r) => r.Id !== id),
        );
        return { id, success: true, errors: [] };
      });
    }

    writer(): FrozenDmlWriter {
      return {
        insert: vi.fn(async (_org: string, object: string, records: Record<string, unknown>[]) =>
          records.map((record) => {
            const id = `${object.slice(0, 3)}${String(++this.inserted).padStart(12, '0')}NEW`;
            this.rows.set(object, [...(this.rows.get(object) ?? []), { ...record, Id: id }]);
            return { id, success: true, errors: [] };
          }),
        ),
        update: vi.fn(async (_org: string, _object: string, records: Record<string, unknown>[]) =>
          records.map((record) => ({ id: String(record.Id), success: true, errors: [] })),
        ),
        delete: vi.fn(async (_org: string, object: string, ids: string[]) =>
          this.delete(object, ids),
        ),
      };
    }
  }

  /** The mapping of the earlier load, which created the three records. */
  async function earlierLoad(sasDir: string): Promise<void> {
    await new SasReferenceIdMappingStore(sasDir, { guard: new SasPathGuard(repoRoot) }).persist(
      new Map([
        ['Account-000001', ACCOUNT],
        ['Contact-000001', CONTACT],
        ['Opportunity-000001', OPPORTUNITY],
      ]),
      {
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
          { objectApiName: 'Opportunity', referenceIds: ['Opportunity-000001'] },
        ],
        startedAt: new Date('2026-09-23T10:00:00.000Z'),
      },
    );
  }

  /** The records the loads the sas records say they created, by id. */
  const namedByLoads = async (sasDir: string): Promise<string[]> =>
    (
      await new SasReferenceIdMappingStore(sasDir, {
        guard: new SasPathGuard(repoRoot),
      }).recordedLoads()
    ).flatMap((load) => loadCreatedRecords(load).flatMap(({ ids }) => ids));

  /** Reload the account and its contact over what the earlier load created. */
  async function reload(
    target: Target,
    describes?: Record<string, TargetObjectDescribe>,
  ): Promise<{
    report: FrozenLoadReport;
    lines: Array<[string, string]>;
    sasDir: string;
  }> {
    const sasDir = makeTmpDir();
    await earlierLoad(sasDir);
    const dataset = makeAccountContactDataset();
    const progress: FrozenLoadProgressEvent[] = [];
    const deps = makeDeps({
      dataset,
      sasDir,
      writer: target.writer(),
      ...(describes ? { describes } : {}),
      queryImpl: async (_org, soql) => target.select(soql),
    });
    const report = await new FrozenDatasetLoader(deps).load(
      makeOptions(deps, dataset, { reload: true, onProgress: (e) => progress.push(e) }),
    );
    const lines = progress
      .filter((e) => e.phase === 'reload' && e.status !== 'started')
      .map((e): [string, string] => [e.status, e.message]);
    return { report, lines, sasDir };
  }

  it('sends again what the target refused while a record purged after it stood, and purges it then', async () => {
    // Children go first, objects the dataset no longer has last: the account
    // was refused for its opportunity, which went after it, and stayed named
    // with the earlier load for the next reload or a removal.
    const target = new Target();
    target.refuse = (object, row) =>
      object === 'Account' &&
      (target.rows.get('Opportunity') ?? []).some((o) => o.AccountId === row.Id)
        ? 'DELETE_FAILED: some opportunities of this account were closed won'
        : undefined;

    const { report, lines, sasDir } = await reload(target);

    expect(target.deletes.map((d) => d.object)).toEqual([
      'Contact',
      'Account',
      'Opportunity',
      'Account',
    ]);
    expect(report.purge.deleted).toEqual({ Contact: 1, Account: 1, Opportunity: 1 });
    expect(report.purge.failures).toEqual([]);
    expect(report.status).toBe('completed');
    expect(lines.at(-1)).toEqual([
      'done',
      'Reload pass done — 1 refused at first, sent again once the rest had gone: 1 went',
    ]);
    expect(await namedByLoads(sasDir)).not.toContain(ACCOUNT);
  });

  it('never counts as purged a refused record it could not read before the purge: it may be out of sight', async () => {
    // A record the session cannot see comes back from no query: read back
    // once the purge was through, it was counted purged, and dropped from
    // the earlier load's records, while it stayed in the org.
    const target = new Target();
    target.outOfSight.add(CONTACT);

    const { report, lines, sasDir } = await reload(target);

    expect(report.purge.deleted).toEqual({ Account: 1, Opportunity: 1 });
    expect(report.purge.failures).toEqual([
      {
        objectApiName: 'Contact',
        recordId: CONTACT,
        errors: [
          INSUFFICIENT_ACCESS,
          "Not checked: the purge could not read it before its delete, nor after — gone, or out of the session's sight",
        ],
      },
    ]);
    expect(report.status).toBe('completed-with-errors');
    expect(lines.at(-1)).toEqual([
      'error',
      'Purge: 2 deleted, 0 deactivated, 1 failed — 1 refused at first, sent again once the ' +
        'rest had gone: 1 refused again',
    ]);
    // Still the earlier load's: the next reload or a removal sets out to take it.
    expect(await namedByLoads(sasDir)).toContain(CONTACT);
  });

  it('says a refused record it could not read back was not checked, and keeps it a failure', async () => {
    const target = new Target();
    let tries = 0;
    target.refuse = (object) => {
      if (object !== 'Account') return undefined;
      tries++;
      return 'DELETE_FAILED: it has cases';
    };
    // Read before the purge, the account is no longer read once it was
    // refused twice.
    target.failRead = (soql) => tries >= 2 && soql.startsWith('SELECT Id FROM Account');

    const { report, sasDir } = await reload(target);

    expect(report.purge.failures).toEqual([
      {
        objectApiName: 'Account',
        recordId: ACCOUNT,
        errors: [
          'DELETE_FAILED: it has cases',
          'Not checked: not read back once the purge was through, to tell whether deleting a ' +
            'parent after it deleted it too — REQUEST_LIMIT_EXCEEDED: TotalRequests Limit ' +
            'exceeded.',
        ],
      },
    ]);
    expect(await namedByLoads(sasDir)).toContain(ACCOUNT);
  });

  describe('when someone changed a record while its delete waited to go again', () => {
    const CHANGED = `CHANGED_SINCE_SENT: ${NOT_DELETED}`;

    /** The contact hangs from the account, which the target deletes with it. */
    function contactUnderTheAccount(): Target {
      const target = new Target();
      target.rows.set('Contact', [{ Id: CONTACT, AccountId: ACCOUNT }]);
      return target;
    }

    function describesOfThem(): Record<string, TargetObjectDescribe> {
      const describes = describeFromDataset(makeAccountContactDataset());
      describes.Account.cascadeChildren = [{ childSObject: 'Contact', field: 'AccountId' }];
      describes.Contact.fields = describes.Contact.fields.map((field) =>
        field.name === 'AccountId'
          ? { ...field, type: 'reference', referenceTo: ['Account'] }
          : field,
      );
      return describes;
    }

    it('leaves it, and the account that would take it along, and sends neither again', async () => {
      const target = contactUnderTheAccount();
      target.refuse = (object) => (object === 'Contact' ? CHANGED : undefined);

      const { report, lines, sasDir } = await reload(target, describesOfThem());

      expect(target.deletes.map((d) => d.object)).toEqual(['Contact', 'Opportunity']);
      expect(report.purge.deleted).toEqual({ Opportunity: 1 });
      expect(report.purge.failures).toEqual([
        { objectApiName: 'Contact', recordId: CONTACT, errors: [CHANGED] },
        {
          objectApiName: 'Account',
          recordId: ACCOUNT,
          errors: [
            'Kept: Contact records that stay hang from them, and the org deletes such records along.',
          ],
        },
      ]);
      expect(report.status).toBe('completed-with-errors');
      expect(lines.at(-1)).toEqual(['error', 'Purge: 1 deleted, 0 deactivated, 2 failed']);
      // Still the earlier load's: the next reload or a removal sets out to take them.
      expect(await namedByLoads(sasDir)).toEqual(expect.arrayContaining([CONTACT, ACCOUNT]));
    });

    it('leaves the account when the contact was changed as it went a second time', async () => {
      const target = contactUnderTheAccount();
      const refusedFirst = new Set<string>();
      target.refuse = (object, row) => {
        if (object === 'Opportunity') return undefined;
        const again = refusedFirst.has(row.Id);
        refusedFirst.add(row.Id);
        if (!again) return 'DELETE_FAILED: the opportunity names it';
        return object === 'Contact' ? CHANGED : undefined;
      };

      const { report } = await reload(target, describesOfThem());

      expect(target.deletes.map((d) => d.object)).toEqual([
        'Contact',
        'Account',
        'Opportunity',
        'Contact',
      ]);
      expect(
        report.purge.failures.map(({ objectApiName, errors }) => [objectApiName, errors]),
      ).toEqual([
        ['Contact', [CHANGED]],
        ['Account', [expect.stringMatching(/^Kept: Contact records that stay hang from them/)]],
      ]);
    });

    it('leaves all it has still to purge when the target does not say what the record hangs from', async () => {
      const target = contactUnderTheAccount();
      target.refuse = (object) => (object === 'Contact' ? CHANGED : undefined);
      target.failRead = (soql) => soql.includes('AccountId') && soql.includes('FROM Contact');

      const { report } = await reload(target, describesOfThem());

      expect(target.deletes.map((d) => d.object)).toEqual(['Contact']);
      expect(
        report.purge.failures.map(({ objectApiName, errors }) => [objectApiName, errors]),
      ).toEqual([
        ['Contact', [CHANGED]],
        [
          'Account',
          [expect.stringMatching(/did not say what the Contact records .*TotalRequests/)],
        ],
        ['Opportunity', [expect.stringMatching(/did not say what the Contact records/)]],
      ]);
    });
  });
});

describe('FrozenDatasetLoader — a feed item the platform writes itself', () => {
  /**
   * An opportunity, a post and a tracked change on its feed, and a comment on
   * each: a dataset frozen before extractions left tracked changes out, by
   * rules that kept the type of a feed item.
   */
  function feedDataset(feed: 'post and change' | 'change only' = 'post and change'): FrozenDataset {
    const post = {
      referenceId: 'FeedItem-000001',
      fields: { Type: 'TextPost', Body: 'Kick-off', ParentId: 'Opportunity-000001' },
    };
    const change = {
      referenceId: 'FeedItem-000002',
      fields: { Type: 'TrackedChange', ParentId: 'Opportunity-000001' },
    };
    const onPost = {
      referenceId: 'FeedComment-000001',
      fields: { CommentBody: 'On the post', FeedItemId: 'FeedItem-000001' },
    };
    const onChange = {
      referenceId: 'FeedComment-000002',
      fields: { CommentBody: 'On the change', FeedItemId: 'FeedItem-000002' },
    };
    return {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Opportunity',
          records: [{ referenceId: 'Opportunity-000001', fields: { Name: 'Deal' } }],
        },
        {
          objectApiName: 'FeedItem',
          records: feed === 'change only' ? [change] : [post, change],
        },
        {
          objectApiName: 'FeedComment',
          records: feed === 'change only' ? [onChange] : [onPost, onChange],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
  }

  /** The target as it describes a comment: it may not leave its feed item empty. */
  function describesOf(dataset: FrozenDataset): Record<string, TargetObjectDescribe> {
    const describes = describeFromDataset(dataset);
    describes.FeedComment.fields = describes.FeedComment.fields.map((f) =>
      f.name === 'FeedItemId' ? { ...f, nillable: false, referenceTo: ['FeedItem'] } : f,
    );
    return describes;
  }

  /** What each insert of an object sent, in order. */
  function insertedOf(calls: DmlCall[], objectApiName: string): Array<Record<string, unknown>> {
    return calls
      .filter((c) => c.op === 'insert' && c.objectApiName === objectApiName)
      .flatMap((c) => c.payload as Array<Record<string, unknown>>);
  }

  it('leaves out a tracked change a dataset carries, and the comment on it, and says so', async () => {
    // Sent, the platform refuses a tracked change — "Cannot directly insert
    // FeedItem with type TrackedChange" — and the comment on it, which cannot
    // go in without the feed item it answers.
    const dataset = feedDataset();
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, describes: describesOf(dataset), writer: makeWriter(calls) });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'FeedItem').map((r) => r.Type)).toEqual(['TextPost']);
    expect(insertedOf(calls, 'FeedComment').map((r) => r.CommentBody)).toEqual(['On the post']);
    expect(report.status).toBe('completed');
    expect(report.leftToThePlatform).toEqual([
      {
        objectApiName: 'FeedItem',
        count: 1,
        note: '1 tracked change left out: the platform writes them itself',
      },
      {
        objectApiName: 'FeedComment',
        count: 1,
        note: '1 left out: FeedItemId names a tracked change, which the platform writes itself',
      },
    ]);
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    for (const objectApiName of ['FeedItem', 'FeedComment']) {
      expect(contract.objects[objectApiName]).toEqual({
        fromFiles: 2,
        exclusionReasons: { 'left-to-the-platform': 1 },
        excluded: 1,
        added: 0,
        expected: 1,
      });
    }
  });

  it('counts in the contract an object whose every record it left to the platform', async () => {
    const dataset = feedDataset('change only');
    const calls: DmlCall[] = [];
    const deps = makeDeps({ dataset, describes: describesOf(dataset), writer: makeWriter(calls) });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'FeedItem')).toEqual([]);
    expect(insertedOf(calls, 'FeedComment')).toEqual([]);
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects['FeedItem']).toEqual({
      fromFiles: 1,
      exclusionReasons: { 'left-to-the-platform': 1 },
      excluded: 1,
      added: 0,
      expected: 0,
    });
  });

  describe('in a dataset that does not carry their type', () => {
    /**
     * As extracted before 1.38.2: the rules cleared the type of every feed
     * item — the tracked change's among them — or the extraction left it out.
     */
    function untypedDataset(): FrozenDataset {
      const dataset = feedDataset();
      const [post, change] = dataset.objects[1].records;
      post.fields.Type = '';
      delete change.fields.Type;
      return dataset;
    }

    it('leaves those feed items out, and what hangs from them, and says to extract it again', async () => {
      // Sent untyped, a feed item goes in as a post, and the tracked change
      // was refused as one: "Required fields are missing: [Body]".
      const dataset = untypedDataset();
      const calls: DmlCall[] = [];
      const deps = makeDeps({
        dataset,
        describes: describesOf(dataset),
        writer: makeWriter(calls),
      });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(insertedOf(calls, 'FeedItem')).toEqual([]);
      expect(insertedOf(calls, 'FeedComment')).toEqual([]);
      expect(insertedOf(calls, 'Opportunity')).toEqual([{ Name: 'Deal' }]);
      expect(report.untypedFeedItems).toEqual([
        {
          objectApiName: 'FeedItem',
          count: 2,
          note:
            '2 feed items left out: the dataset does not carry their type, and a tracked ' +
            'change cannot be told from a post — extract the dataset again, with rules that ' +
            'keep FeedItem.Type',
        },
        {
          objectApiName: 'FeedComment',
          count: 2,
          note:
            '2 left out: FeedItemId names a feed item whose type the dataset does not carry ' +
            '— extract the dataset again, with rules that keep FeedItem.Type',
        },
      ]);
      expect(report).not.toHaveProperty('leftToThePlatform');
      // Left out before anything is asked of them: what the target requires
      // of a feed item never sent is nothing the load should ask a default for.
      expect(deps.orgAccess.describe).not.toHaveBeenCalledWith('00D-target', 'FeedItem');
      const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
      expect(contract.objects['FeedItem']).toEqual({
        fromFiles: 2,
        exclusionReasons: { 'untyped-feed-item': 2 },
        excluded: 2,
        added: 0,
        expected: 0,
      });
      expect(contract.objects['FeedComment']).toEqual({
        fromFiles: 2,
        exclusionReasons: { 'untyped-feed-item': 2 },
        excluded: 2,
        added: 0,
        expected: 0,
      });
    });

    it('still sends the feed items whose type it carries', async () => {
      const dataset = untypedDataset();
      dataset.objects[1].records[0].fields.Type = 'TextPost';
      const calls: DmlCall[] = [];
      const deps = makeDeps({
        dataset,
        describes: describesOf(dataset),
        writer: makeWriter(calls),
      });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      expect(insertedOf(calls, 'FeedItem').map((r) => r.Body)).toEqual(['Kick-off']);
      expect(insertedOf(calls, 'FeedComment').map((r) => r.CommentBody)).toEqual(['On the post']);
      expect(report.untypedFeedItems?.map((left) => [left.objectApiName, left.count])).toEqual([
        ['FeedItem', 1],
        ['FeedComment', 1],
      ]);
      expect(report.status).toBe('completed');
    });
  });
});

describe('FrozenDatasetLoader — an email, its task and their relations', () => {
  /** A record's referenceId as an extraction writes it: its object, then its number on six digits. */
  const ref = (objectApiName: string, n = 1): string =>
    `${objectApiName}-${String(n).padStart(6, '0')}`;
  /** The id the writer gives a record the load inserts: its object, then its rank among all inserts. */
  const real = (objectApiName: string, rank: number): string => `REAL-${objectApiName}-${rank}`;

  /**
   * An email sent from a quote, as a real dataset carried it once its rules
   * had cleared what they keep no value of: the email names its task and its
   * quote, the task its quote; the task's relation to its what lost `IsWhat`,
   * and the email's three relations their addresses.
   */
  function emailDataset(onACase = false): FrozenDataset {
    const parent = onACase
      ? {
          objectApiName: 'Case',
          records: [{ referenceId: ref('Case'), fields: { Subject: 'Broken' } }],
        }
      : {
          objectApiName: 'Quote',
          records: [{ referenceId: ref('Quote'), fields: { Name: 'Offer' } }],
        };
    const parentRef = parent.records[0].referenceId;
    return {
      datasetVersion: '1.0.0',
      objects: [
        parent,
        {
          objectApiName: 'Task',
          records: [{ referenceId: ref('Task'), fields: { Subject: '', WhatId: parentRef } }],
        },
        {
          objectApiName: 'EmailMessage',
          records: [
            {
              referenceId: ref('EmailMessage'),
              fields: {
                Subject: '',
                Status: '3',
                ActivityId: ref('Task'),
                ...(onACase ? { ParentId: parentRef } : { RelatedToId: parentRef }),
              },
            },
          ],
        },
        {
          objectApiName: 'TaskRelation',
          records: [
            {
              referenceId: ref('TaskRelation'),
              fields: { TaskId: ref('Task'), RelationId: parentRef, IsWhat: '' },
            },
          ],
        },
        {
          objectApiName: 'EmailMessageRelation',
          records: ['FromAddress', 'ToAddress', 'BccAddress'].map((type, i) => ({
            referenceId: ref('EmailMessageRelation', i + 1),
            fields: {
              EmailMessageId: ref('EmailMessage'),
              RelationType: type,
              RelationId: '',
              RelationAddress: '',
            },
          })),
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
  }

  /**
   * A writer answering as the target does: it refuses an email naming its
   * task unless the email is on a case — its ParentId, or a case, whose id
   * begins with 500, in its RelatedToId — and an email's task given later, a
   * field it takes at insert or never — a task's relation to anything but a
   * contact that does not say it is to the task's what, and an email's
   * relation that names no one; and it keeps the emails it took.
   */
  function platformWriter(
    calls: DmlCall[],
    emails: Array<Record<string, unknown>>,
  ): FrozenDmlWriter {
    const writer = makeWriter(calls);
    const update = writer.update;
    writer.update = vi.fn(
      async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        const outcomes = await update(org, objectApiName, records);
        return outcomes.map((outcome, i) =>
          objectApiName === 'EmailMessage' && 'ActivityId' in records[i]
            ? {
                id: outcome.id,
                success: false,
                errors: ['INSUFFICIENT_ACCESS_OR_READONLY: you cannot modify this field'],
              }
            : outcome,
        );
      },
    );
    const insert = writer.insert;
    writer.insert = vi.fn(
      async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
        const outcomes = await insert(org, objectApiName, records);
        return outcomes.map((outcome, i) => {
          const record = records[i];
          const refused = (error: string) => ({ id: '', success: false, errors: [error] });
          const onACase =
            Boolean(record.ParentId) || String(record.RelatedToId ?? '').startsWith('500');
          if (objectApiName === 'EmailMessage' && record.ActivityId && !onACase) {
            return refused('INSUFFICIENT_ACCESS_OR_READONLY: you cannot modify this field');
          }
          if (
            objectApiName === 'TaskRelation' &&
            record.IsWhat !== true &&
            !String(record.RelationId).startsWith('REAL-Contact')
          ) {
            return refused(
              'FIELD_INTEGRITY_EXCEPTION: RelationId must be a contact or lead when isWhat is false.',
            );
          }
          if (
            objectApiName === 'EmailMessageRelation' &&
            !record.RelationId &&
            !record.RelationAddress
          ) {
            return refused(
              'INVALID_OPERATION: an email relation needs a RelationId or a RelationAddress',
            );
          }
          if (objectApiName === 'EmailMessage') emails.push({ Id: outcome.id, ...record });
          return outcome;
        });
      },
    );
    return writer;
  }

  /**
   * The target's answer to the load's reads: the task each email it took
   * names — the one the load gave an email on a case, or the one the platform
   * wrote with any other related to a record, when it writes one.
   */
  function platformReads(emails: Array<Record<string, unknown>>, writesTasks = true) {
    return async (_org: string, soql: string): Promise<Array<Record<string, unknown>>> =>
      soql.startsWith('SELECT Id, ActivityId FROM EmailMessage')
        ? emails.map((email) => ({
            Id: email.Id,
            ActivityId:
              email.ActivityId ?? (writesTasks && email.RelatedToId ? '00TPLATFORM' : null),
          }))
        : [];
  }

  /** What each insert of an object sent, in order. */
  function insertedOf(calls: DmlCall[], objectApiName: string): Array<Record<string, unknown>> {
    return calls
      .filter((c) => c.op === 'insert' && c.objectApiName === objectApiName)
      .flatMap((c) => c.payload as Array<Record<string, unknown>>);
  }

  it('sends the email before its task and without it, and links the task the platform wrote with it', async () => {
    // Run for real, the load sent the email with its task and the target
    // refused it: INSUFFICIENT_ACCESS_OR_READONLY, "you cannot modify this field".
    const dataset = emailDataset();
    const calls: DmlCall[] = [];
    const emails: Array<Record<string, unknown>> = [];
    const deps = makeDeps({
      dataset,
      writer: platformWriter(calls, emails),
      queryImpl: platformReads(emails),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'EmailMessage')).toEqual([
      { Status: '3', RelatedToId: real('Quote', 1) },
    ]);
    expect(insertedOf(calls, 'Task')).toEqual([]);
    expect(report.perObject.find((o) => o.objectApiName === 'Task')).toMatchObject({
      fromFiles: 1,
      inserted: 0,
      reused: 1,
      writtenByThePlatform: 1,
      failed: [],
    });
    expect(report.pass2.unresolved).toEqual([]);
    expect(report.status).toBe('completed');
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.get(ref('Task'))).toBe('00TPLATFORM');
  });

  it('writes an email frozen with the address its sender’s copy held under one sender, which the target copies itself', async () => {
    // Frozen before that copy was made up too, the dataset holds the source's
    // address beside the made-up one. Sent, it is a second sender: refused
    // outside of the target's list as in it, and both load the same.
    const dataset = emailDataset(true);
    const email = dataset.objects.find((o) => o.objectApiName === 'EmailMessage')!.records[0];
    email.fields = {
      ...email.fields,
      FromAddress: 'made-up@example.invalid',
      ValidatedFromAddress: 'help@example.com',
    };
    const describes = describeFromDataset(dataset);
    describes['EmailMessage'].fields = describes['EmailMessage'].fields.map((f) =>
      f.name === 'ValidatedFromAddress'
        ? field({
            name: f.name,
            type: 'picklist',
            restrictedPicklist: true,
            picklistValues: [{ value: 'sales@example.com', active: true }],
          })
        : f,
    );
    const calls: DmlCall[] = [];
    const emails: Array<Record<string, unknown>> = [];
    const deps = makeDeps({
      dataset,
      describes,
      writer: platformWriter(calls, emails),
      queryImpl: platformReads(emails),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const [sent] = insertedOf(calls, 'EmailMessage');
    expect(sent).toMatchObject({ FromAddress: 'made-up@example.invalid', Status: '3' });
    expect(sent).not.toHaveProperty('ValidatedFromAddress');
    expect(report.perObject.find((o) => o.objectApiName === 'EmailMessage')).toMatchObject({
      inserted: 1,
      failed: [],
    });
    expect(JSON.stringify(report)).not.toContain('ValidatedFromAddress');
    expect(report.status).toBe('completed');
  });

  it('keeps the task the platform wrote with an email it inserted among what a removal deletes, by its own id', async () => {
    // Salesforce deletes with an email the one task the email names: counted
    // among the linked records, the removal's confirmation said it stayed, and
    // the task of another contact of the email was named nowhere.
    const dataset = emailDataset();
    const emails: Array<Record<string, unknown>> = [];
    const TASK = '00T000000000001AAA';
    const reads = platformReads(emails);
    const deps = makeDeps({
      dataset,
      writer: platformWriter([], emails),
      // The task the platform wrote, under an id a removal reads as a record's.
      queryImpl: async (org, soql) =>
        (await reads(org, soql)).map((row) =>
          row.ActivityId === '00TPLATFORM' ? { ...row, ActivityId: TASK } : row,
        ),
    });

    await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const recorded = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).recorded();
    expect(recorded?.withTheirRecord).toEqual({ [ref('Task')]: ref('EmailMessage') });
    expect(recorded?.mapping.get(ref('Task'))).toBe(TASK);
    expect(recorded && loadRecordsInfo(recorded).linked).toBe(0);
    expect(recorded && loadCreatedRecords(recorded).flatMap(({ ids }) => ids)).toContain(TASK);
  });

  it('counts in its preview the task of an email it inserts related to a record as linked, written by the platform, as the load links it', async () => {
    // Its dry run said "Task: 1 to insert" of a load that inserted none and
    // linked the one the platform wrote as it took the email.
    const dataset = emailDataset();
    const calls: DmlCall[] = [];
    const emails: Array<Record<string, unknown>> = [];
    const deps = makeDeps({
      dataset,
      writer: platformWriter(calls, emails),
      queryImpl: platformReads(emails),
    });
    const loader = new FrozenDatasetLoader(deps);

    const plan = await loader.planLoad(makeOptions(deps, dataset));

    expect(plan.perObject.find((o) => o.objectApiName === 'Task')).toMatchObject({
      fromFiles: 1,
      toInsert: 0,
      writtenByThePlatform: 1,
    });
    expect(calls).toEqual([]);
    const report = await loader.load(makeOptions(deps, dataset));
    expect(report.perObject.find((o) => o.objectApiName === 'Task')).toMatchObject({
      inserted: 0,
      reused: 1,
    });
    expect(report.perObject.reduce((sum, o) => sum + o.inserted, 0)).toBe(loadPlanRecords(plan));
  });

  it('counts to insert the task an email on a case names, and that of an email related to nothing', async () => {
    // On a case, the email names its task from the copy, which the load
    // inserts first; related to no record, the platform writes it no task.
    const onACase = emailDataset(true);
    const deps = makeDeps({ dataset: onACase, writer: makeWriter([]), queryImpl: async () => [] });
    const plan = await new FrozenDatasetLoader(deps).planLoad(makeOptions(deps, onACase));
    const tasks = plan.perObject.find((o) => o.objectApiName === 'Task');
    expect(tasks).toMatchObject({ toInsert: 1 });
    expect(tasks).not.toHaveProperty('writtenByThePlatform');

    const unrelated = emailDataset();
    delete unrelated.objects[2].records[0].fields.RelatedToId;
    const alone = makeDeps({
      dataset: unrelated,
      writer: makeWriter([]),
      queryImpl: async () => [],
    });
    const planned = await new FrozenDatasetLoader(alone).planLoad(makeOptions(alone, unrelated));
    expect(planned.perObject.find((o) => o.objectApiName === 'Task')).toMatchObject({
      toInsert: 1,
    });
  });

  it('inserts the task after the email when the platform wrote none with it', async () => {
    const dataset = emailDataset();
    const calls: DmlCall[] = [];
    const emails: Array<Record<string, unknown>> = [];
    const deps = makeDeps({
      dataset,
      writer: platformWriter(calls, emails),
      queryImpl: platformReads(emails, false),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const inserts = calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName);
    expect(inserts.indexOf('EmailMessage')).toBeLessThan(inserts.indexOf('Task'));
    expect(insertedOf(calls, 'Task')).toEqual([{ WhatId: real('Quote', 1) }]);
    // Nor is the task given to the email afterwards: the platform takes it at
    // insert or never.
    expect(calls.filter((c) => c.op === 'update' && c.objectApiName === 'EmailMessage')).toEqual(
      [],
    );
    expect(report.pass2.unresolved).toEqual([]);
    expect(report.status).toBe('completed');
  });

  it("leaves the task's relation to its what and the email's relations to the platform, and says so", async () => {
    // Run for real, the load sent the relation to the quote without IsWhat,
    // which its rules had cleared, and the email's three relations without
    // their addresses: all four were refused.
    const dataset = emailDataset();
    const calls: DmlCall[] = [];
    const emails: Array<Record<string, unknown>> = [];
    const deps = makeDeps({
      dataset,
      writer: platformWriter(calls, emails),
      queryImpl: platformReads(emails),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'TaskRelation')).toEqual([]);
    expect(insertedOf(calls, 'EmailMessageRelation')).toEqual([]);
    expect(report.perObject.flatMap((o) => o.failed)).toEqual([]);
    expect(report.leftToThePlatform).toEqual([
      {
        objectApiName: 'TaskRelation',
        count: 1,
        note: "1 what relation left out: the platform writes them itself, from the task's WhatId",
      },
      {
        objectApiName: 'EmailMessageRelation',
        count: 3,
        note: "3 email relations left out: the platform writes them itself, from the email's addresses",
      },
    ]);
    const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
    expect(contract.objects['EmailMessageRelation']).toEqual({
      fromFiles: 3,
      exclusionReasons: { 'left-to-the-platform': 3 },
      excluded: 3,
      added: 0,
      expected: 0,
    });
  });

  describe('tied to a contact', () => {
    /** The email's three relations: the second to a contact of the dataset, `with` more in it. */
    function tiedDataset(withFields: Record<string, unknown> = {}): FrozenDataset {
      const dataset = emailDataset(true);
      dataset.objects.unshift({
        objectApiName: 'Contact',
        records: [{ referenceId: ref('Contact'), fields: { LastName: 'Kim' } }],
      });
      const of = (name: string) => dataset.objects.find((o) => o.objectApiName === name);
      Object.assign(of('EmailMessage')?.records[0].fields ?? {}, {
        ToAddress: 'someone@example.com',
      });
      Object.assign(of('EmailMessageRelation')?.records[1].fields ?? {}, {
        RelationId: ref('Contact'),
        RelationAddress: 'someone@example.com',
        ...withFields,
      });
      return dataset;
    }

    /**
     * A load of `dataset` whose target holds these relations of the email it
     * wrote, and the task it writes of the email as it ties it.
     */
    async function loadOf(
      dataset: FrozenDataset,
      held: Array<Record<string, unknown>> = [],
      writer: (calls: DmlCall[]) => FrozenDmlWriter = (calls) => platformWriter(calls, []),
    ) {
      const calls: DmlCall[] = [];
      const deps = makeDeps({
        dataset,
        writer: writer(calls),
        queryImpl: async (_org, soql) => {
          const email = soql.match(/'(REAL-EmailMessage-\d+)'/)?.[1];
          if (soql.startsWith('SELECT Id, ActivityId FROM EmailMessage')) {
            const tied = insertedOf(calls, 'EmailMessageRelation').length > 0;
            return tied ? [{ Id: email, ActivityId: '00TPLATFORM' }] : [];
          }
          if (soql.startsWith('SELECT Id, ToAddress FROM EmailMessage ')) {
            const listed = held.map(({ RelationAddress }) => RelationAddress);
            return [{ Id: email, ToAddress: listed.join('; ') }];
          }
          if (!soql.includes(' FROM EmailMessageRelation ')) return [];
          return held.map((row) => ({ Id: '0CZPLATFORM', EmailMessageId: email, ...row }));
        },
      });
      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));
      return { calls, report, sent: insertedOf(calls, 'EmailMessageRelation') };
    }

    it('sends the relation to the contact after the email, and leaves the others', async () => {
      const { calls, report, sent } = await loadOf(tiedDataset(), [
        { RelationType: 'ToAddress', RelationAddress: 'someone@example.com', RelationId: null },
      ]);

      expect(sent).toEqual([
        {
          EmailMessageId: expect.stringContaining('REAL-EmailMessage'),
          RelationType: 'ToAddress',
          RelationId: expect.stringContaining('REAL-Contact'),
          RelationAddress: 'someone@example.com',
        },
      ]);
      const order = calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName);
      expect(order.indexOf('EmailMessageRelation')).toBeGreaterThan(
        order.lastIndexOf('EmailMessage'),
      );
      expect(
        report.perObject.find((o) => o.objectApiName === 'EmailMessageRelation'),
      ).toMatchObject({ fromFiles: 3, inserted: 1, failed: [] });
      expect(report.leftToThePlatform).toContainEqual({
        objectApiName: 'EmailMessageRelation',
        count: 2,
        note: "2 email relations left out: the platform writes them itself, from the email's addresses",
      });
      expect(report.status).toBe('completed');
    });

    it("does not send it of an address the target's email does not hold, and says so", async () => {
      const { report, sent } = await loadOf(tiedDataset(), [
        { RelationType: 'ToAddress', RelationAddress: 'other@example.com', RelationId: null },
      ]);

      expect(sent).toEqual([]);
      expect(
        report.perObject.find((o) => o.objectApiName === 'EmailMessageRelation'),
      ).toMatchObject({ inserted: 0, failed: [] });
      expect(report.leftToThePlatform?.filter(({ untied }) => untied === 'address')).toEqual([
        {
          objectApiName: 'EmailMessageRelation',
          count: 1,
          note: expect.stringContaining(
            '1 email relation not written: its email in the target does not hold its address',
          ),
          untied: 'address',
        },
      ]);
      // The email went in without its task, for the tie to have it written
      // again: not tied, it names none, which only its creation sets.
      expect(report.status).toBe('completed-with-errors');
      expect(report.pass2.unresolved).toEqual([
        expect.objectContaining({ objectApiName: 'EmailMessage', field: 'ActivityId' }),
      ]);
      const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
      expect(contract.objects['EmailMessageRelation']).toMatchObject({ fromFiles: 3, excluded: 3 });
    });

    it('sends the relation of a second contact of the same address with it', async () => {
      const dataset = tiedDataset();
      const of = (objectApiName: string) =>
        dataset.objects.find((o) => o.objectApiName === objectApiName)?.records ?? [];
      of('Contact').push({ referenceId: ref('Contact', 2), fields: { LastName: 'Lee' } });
      const relations = of('EmailMessageRelation');
      relations.push({
        referenceId: ref('EmailMessageRelation', 9),
        fields: { ...relations[1].fields, RelationId: ref('Contact', 2) },
      });

      const { report, sent } = await loadOf(dataset, [
        { RelationType: 'ToAddress', RelationAddress: 'someone@example.com', RelationId: null },
      ]);

      expect(sent.map((row) => row.RelationAddress)).toEqual([
        'someone@example.com',
        'someone@example.com',
      ]);
      expect(new Set(sent.map((row) => row.RelationId)).size).toBe(2);
      expect(report.status).toBe('completed');
    });

    it('sends it with the ending its address went in under, a rule of the target having refused the first', async () => {
      const { sent } = await loadOf(tiedDataset({ RelationAddress: 'kim@example.com.invalid' }), [
        { RelationType: 'ToAddress', RelationAddress: 'kim@example.com.test', RelationId: null },
      ]);

      expect(sent.map((row) => row.RelationAddress)).toEqual(['kim@example.com.test']);
    });

    it('leaves to the platform, and says so, a relation whose contact did not go in', async () => {
      const { report, sent } = await loadOf(tiedDataset(), [], (calls) => {
        const writer = platformWriter(calls, []);
        const insert = writer.insert;
        writer.insert = vi.fn(async (org, objectApiName, records) =>
          objectApiName === 'Contact'
            ? records.map(() => ({ id: '', success: false, errors: ['REQUIRED: no'] }))
            : insert(org, objectApiName, records),
        );
        return writer;
      });

      expect(sent).toEqual([]);
      expect(
        report.perObject.find((o) => o.objectApiName === 'EmailMessageRelation'),
      ).toMatchObject({ inserted: 0, failed: [] });
      expect(report.leftToThePlatform).toContainEqual({
        objectApiName: 'EmailMessageRelation',
        count: 1,
        note:
          '1 email relation tied to nobody: no match was found in the target for the contact, lead or ' +
          "user named, and the platform writes it, from the email's addresses",
        untied: 'target',
      });
      const contract = readCountingContract(new SasPathGuard(repoRoot), report.contractPath);
      expect(contract.objects['EmailMessageRelation']).toMatchObject({ fromFiles: 3, excluded: 3 });
    });

    it('leaves out one whose type the rules cleared, and says which rule to keep', async () => {
      const { report, sent } = await loadOf(tiedDataset({ RelationType: '' }));

      expect(sent).toEqual([]);
      expect(report.leftToThePlatform).toContainEqual({
        objectApiName: 'EmailMessageRelation',
        count: 1,
        note:
          '1 email relation tied to nobody: the dataset does not carry its type, and the platform ' +
          "writes it, from the email's addresses — extract the dataset again, with rules that keep " +
          'EmailMessageRelation.RelationType',
        untied: 'type',
      });
      expect(report.status).toBe('completed');
    });
  });

  it("links a relation to the task's who the platform wrote with the task, and inserts one to another contact", async () => {
    const dataset = emailDataset();
    dataset.objects.unshift({
      objectApiName: 'Contact',
      records: [
        { referenceId: ref('Contact', 1), fields: { LastName: 'Who' } },
        { referenceId: ref('Contact', 2), fields: { LastName: 'Shared' } },
      ],
    });
    dataset.objects
      .find((o) => o.objectApiName === 'TaskRelation')
      ?.records.push(
        {
          referenceId: ref('TaskRelation', 2),
          fields: { TaskId: ref('Task'), RelationId: ref('Contact', 1), IsWhat: false },
        },
        {
          referenceId: ref('TaskRelation', 3),
          fields: { TaskId: ref('Task'), RelationId: ref('Contact', 2), IsWhat: false },
        },
      );
    const calls: DmlCall[] = [];
    const emails: Array<Record<string, unknown>> = [];
    const reads = platformReads(emails, false);
    const deps = makeDeps({
      dataset,
      writer: platformWriter(calls, emails),
      queryImpl: async (org, soql) =>
        soql.startsWith('SELECT Id, TaskId, RelationId FROM TaskRelation')
          ? // The relation the platform wrote from the task's who.
            [{ Id: '0RTPLATFORM', TaskId: real('Task', 5), RelationId: real('Contact', 1) }]
          : reads(org, soql),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'TaskRelation')).toEqual([
      { TaskId: real('Task', 5), RelationId: real('Contact', 2), IsWhat: false },
    ]);
    expect(report.perObject.find((o) => o.objectApiName === 'TaskRelation')).toMatchObject({
      inserted: 1,
      reused: 1,
      failed: [],
    });
  });

  it("links a relation to the event's who the platform wrote with the event, and inserts one to an invitee", async () => {
    // The platform writes an event's relation to its who as it writes the
    // event, as it does a task's.
    const dataset: FrozenDataset = {
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Contact',
          records: [
            { referenceId: ref('Contact', 1), fields: { LastName: 'Who' } },
            { referenceId: ref('Contact', 2), fields: { LastName: 'Invited' } },
          ],
        },
        {
          objectApiName: 'Event',
          records: [
            { referenceId: ref('Event'), fields: { Subject: 'Visit', WhoId: ref('Contact', 1) } },
          ],
        },
        {
          objectApiName: 'EventRelation',
          records: [
            {
              referenceId: ref('EventRelation', 1),
              fields: { EventId: ref('Event'), RelationId: ref('Contact', 1), IsWhat: false },
            },
            {
              referenceId: ref('EventRelation', 2),
              fields: {
                EventId: ref('Event'),
                RelationId: ref('Contact', 2),
                IsInvitee: true,
                IsWhat: false,
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    };
    const calls: DmlCall[] = [];
    const deps = makeDeps({
      dataset,
      writer: makeWriter(calls),
      queryImpl: async (_org, soql) =>
        soql.startsWith('SELECT Id, EventId, RelationId FROM EventRelation')
          ? // The relation the platform wrote from the event's who.
            [{ Id: '0REPLATFORM', EventId: real('Event', 3), RelationId: real('Contact', 1) }]
          : [],
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    expect(insertedOf(calls, 'Event')).toEqual([{ Subject: 'Visit', WhoId: real('Contact', 1) }]);
    expect(insertedOf(calls, 'EventRelation')).toEqual([
      {
        EventId: real('Event', 3),
        RelationId: real('Contact', 2),
        IsInvitee: true,
        IsWhat: false,
      },
    ]);
    expect(report.perObject.find((o) => o.objectApiName === 'EventRelation')).toMatchObject({
      inserted: 1,
      reused: 1,
      failed: [],
    });
    const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
      guard: new SasPathGuard(repoRoot),
    }).load();
    expect(mapping.get(ref('EventRelation', 1))).toBe('0REPLATFORM');
  });

  describe("an event's who the event also invites", () => {
    /**
     * A contact, an event whose who it is, and the event's one relation to
     * it, a parent and an invitee at once, as a dataset keeps the flags: in
     * text.
     */
    const invitedWho = (): FrozenDataset => ({
      datasetVersion: '1.0.0',
      objects: [
        {
          objectApiName: 'Contact',
          records: [{ referenceId: ref('Contact'), fields: { LastName: 'Who' } }],
        },
        {
          objectApiName: 'Event',
          records: [
            { referenceId: ref('Event'), fields: { Subject: 'Visit', WhoId: ref('Contact') } },
          ],
        },
        {
          objectApiName: 'EventRelation',
          records: [
            {
              referenceId: ref('EventRelation'),
              fields: {
                EventId: ref('Event'),
                RelationId: ref('Contact'),
                IsParent: 'true',
                IsInvitee: 'true',
                IsWhat: 'false',
              },
            },
          ],
        },
      ],
      recordTypes: {},
      personContactSidecar: [],
    });

    /**
     * Load it into a target that holds the relation the platform wrote for
     * the event's who, not an invitee, and describes `IsInvitee` as
     * `updateable`.
     */
    async function load(updateable: boolean) {
      const dataset = invitedWho();
      const describes = describeFromDataset(dataset);
      describes.EventRelation.fields = describes.EventRelation.fields.map((f) =>
        f.name === 'IsInvitee' ? { ...f, updateable } : f,
      );
      const calls: DmlCall[] = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        describes,
        writer: makeWriter(calls),
        queryImpl: async (_org, soql) =>
          soql.startsWith('SELECT Id, EventId, RelationId FROM EventRelation')
            ? [{ Id: '0REPLATFORM', EventId: real('Event', 2), RelationId: real('Contact', 1) }]
            : [],
      });
      const report = await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      );
      const line = progress.filter(
        (e) => e.objectName === 'EventRelation' && e.status !== 'started',
      );
      return { calls, report, line };
    }

    it('gives the relation it links the invitee flag the row carried', async () => {
      // Linked to in place of the row, the who was no longer invited.
      const { calls, report, line } = await load(true);

      expect(insertedOf(calls, 'EventRelation')).toEqual([]);
      expect(calls.filter((c) => c.op === 'update' && c.objectApiName === 'EventRelation')).toEqual(
        [
          {
            op: 'update',
            objectApiName: 'EventRelation',
            payload: [{ Id: '0REPLATFORM', IsInvitee: true }],
          },
        ],
      );
      expect(report.perObject.find((o) => o.objectApiName === 'EventRelation')).toMatchObject({
        inserted: 0,
        reused: 1,
        failed: [],
      });
      expect(line.map((e) => e.message)).toEqual([
        'EventRelation: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed',
      ]);
    });

    it("writes nothing to it and says so on the object's line when the target does not let the flag be updated", async () => {
      const { calls, line } = await load(false);

      expect(calls.filter((c) => c.op === 'update' && c.objectApiName === 'EventRelation')).toEqual(
        [],
      );
      expect(line.map((e) => e.message)).toEqual([
        'EventRelation: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed, ' +
          '1 linked without IsInvitee: the target does not let it be updated',
      ]);
    });

    it('ends the object failed, saying why, when the flag it gives back to the relation it linked throws', async () => {
      // The load fails on it, and the object's line was left at the step
      // that began its turn. Its one relation is linked: nothing was left to
      // insert.
      const dataset = invitedWho();
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = makeWriter([]);
      writer.update = vi.fn(async () => {
        throw new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record');
      });
      const deps = makeDeps({
        dataset,
        writer,
        queryImpl: async (_org, soql) =>
          soql.startsWith('SELECT Id, EventId, RelationId FROM EventRelation')
            ? [{ Id: '0REPLATFORM', EventId: real('Event', 2), RelationId: real('Contact', 1) }]
            : [],
      });

      const error = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(
        progress
          .filter((e) => e.objectName === 'EventRelation' && e.status !== 'started')
          .map((e) => [e.status, e.message]),
      ).toEqual([
        [
          'error',
          'EventRelation: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed — ' +
            'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record',
        ],
      ]);
    });

    describe('when the load is cancelled while the relation is updated', () => {
      /** The target's refusal of a status it does not hold. */
      const TENTATIVE =
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Tentative';

      /**
       * Load it, the row carrying the invitee's `status` as well, into the
       * same target, where `answer` answers each update of the relation in
       * place of the target, handed the load's cancel.
       */
      async function loadCancelled(
        answer: (records: Array<Record<string, unknown>>, cancel: () => void) => OperationOutcome[],
        status?: string,
      ) {
        const dataset = invitedWho();
        const relation = dataset.objects.find((o) => o.objectApiName === 'EventRelation')
          ?.records[0];
        if (relation && status !== undefined) relation.fields.Status = status;
        const calls: DmlCall[] = [];
        const progress: FrozenLoadProgressEvent[] = [];
        const controller = new AbortController();
        const writer = makeWriter(calls);
        const update = writer.update;
        writer.update = vi.fn(
          async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
            if (objectApiName !== 'EventRelation') return update(org, objectApiName, records);
            calls.push({ op: 'update', objectApiName, payload: records });
            return answer(records, () => controller.abort());
          },
        );
        const deps = makeDeps({
          dataset,
          writer,
          queryImpl: async (_org, soql) =>
            soql.startsWith('SELECT Id, EventId, RelationId FROM EventRelation')
              ? [{ Id: '0REPLATFORM', EventId: real('Event', 2), RelationId: real('Contact', 1) }]
              : [],
        });
        const error = await new FrozenDatasetLoader(deps)
          .load(
            makeOptions(deps, dataset, {
              onProgress: (e) => progress.push(e),
              signal: controller.signal,
            }),
          )
          .catch((err: unknown) => err);
        return {
          error,
          updates: calls
            .filter((c) => c.op === 'update' && c.objectApiName === 'EventRelation')
            .map((c) => c.payload),
          line: progress
            .filter((e) => e.objectName === 'EventRelation' && e.status !== 'started')
            .map((e) => e.message),
        };
      }

      it('sends no update after the cancel, and says the refusal the target gave', async () => {
        // The update answered for its one relation: the cancel went unseen,
        // and the flag and the status the target refused went again, one at a
        // time, after it.
        const { error, updates, line } = await loadCancelled((records, cancel) => {
          cancel();
          return records.map(() => ({ success: false, errors: [TENTATIVE] }));
        }, 'Tentative');

        expect(error).toBeInstanceOf(FrozenLoadCancelledError);
        expect(updates).toEqual([[{ Id: '0REPLATFORM', IsInvitee: true, Status: 'Tentative' }]]);
        expect(line).toEqual([
          'EventRelation: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed, ' +
            `1 linked without IsInvitee: the target refused the update, ${TENTATIVE}, ` +
            `1 linked without Status: the target refused the update, ${TENTATIVE}`,
        ]);
      });

      it("says on the object's line the relation an aborted update never reached was cancelled, not refused", async () => {
        // An upload the cancel aborted wrote nothing and answers for nothing:
        // the relation was said refused "without saying why".
        const { error, line } = await loadCancelled((_records, cancel) => {
          cancel();
          return [];
        });

        expect(error).toBeInstanceOf(FrozenLoadCancelledError);
        expect(line).toEqual([
          'EventRelation: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed, ' +
            '1 linked without IsInvitee: the run was cancelled before it was updated',
        ]);
      });
    });

    describe('beside a contact the event also invites, whose relation the load inserts', () => {
      /**
       * `invitedWho`, the event inviting a second contact as well, whose
       * relation is not one the platform wrote: it goes in with the insert.
       * Loaded into the target of the other tests, where `cancelAt` is the
       * moment the load's cancel comes: as the relations the target holds
       * are looked up, or as the flag goes back to the one it linked.
       */
      async function loadInviting(cancelAt: 'lookup' | 'update') {
        const dataset = invitedWho();
        dataset.objects
          .find((o) => o.objectApiName === 'Contact')
          ?.records.push({ referenceId: ref('Contact', 2), fields: { LastName: 'Invited' } });
        dataset.objects
          .find((o) => o.objectApiName === 'EventRelation')
          ?.records.push({
            referenceId: ref('EventRelation', 2),
            fields: {
              EventId: ref('Event'),
              RelationId: ref('Contact', 2),
              IsInvitee: 'true',
              IsWhat: 'false',
            },
          });
        const calls: DmlCall[] = [];
        const progress: FrozenLoadProgressEvent[] = [];
        const controller = new AbortController();
        const writer = makeWriter(calls);
        const update = writer.update;
        writer.update = vi.fn(
          async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
            if (objectApiName === 'EventRelation' && cancelAt === 'update') {
              calls.push({ op: 'update', objectApiName, payload: records });
              controller.abort();
              // An update the cancel aborted answers for nothing.
              return [];
            }
            return update(org, objectApiName, records);
          },
        );
        const deps = makeDeps({
          dataset,
          writer,
          queryImpl: async (_org, soql) => {
            if (!soql.startsWith('SELECT Id, EventId, RelationId FROM EventRelation')) return [];
            if (cancelAt === 'lookup') controller.abort();
            // The relation the platform wrote for the event's who.
            return [
              { Id: '0REPLATFORM', EventId: real('Event', 3), RelationId: real('Contact', 1) },
            ];
          },
        });
        const error = await new FrozenDatasetLoader(deps)
          .load(
            makeOptions(deps, dataset, {
              onProgress: (e) => progress.push(e),
              signal: controller.signal,
            }),
          )
          .catch((err: unknown) => err);
        return {
          error,
          calls,
          line: progress
            .filter((e) => e.objectName === 'EventRelation' && e.status !== 'started')
            .map((e) => e.message),
        };
      }

      it('inserts none of the other relations after a cancel that came as the flag went back', async () => {
        // Nothing looked at the cancel between the flag and the insert: the
        // relation to the second contact went in after it.
        const { error, calls, line } = await loadInviting('update');

        expect(error).toBeInstanceOf(FrozenLoadCancelledError);
        expect(insertedOf(calls, 'EventRelation')).toEqual([]);
        expect(line).toEqual([
          'EventRelation: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed, ' +
            '1 not inserted: the load was cancelled first, ' +
            '1 linked without IsInvitee: the run was cancelled before it was updated',
        ]);
        // The relation it linked is said with what the load wrote.
        expect((error as FrozenLoadCancelledError).written.perObject).toContainEqual(
          expect.objectContaining({ objectApiName: 'EventRelation', inserted: 0, reused: 1 }),
        );
      });

      it('gives no flag back and inserts none of the relations after a cancel that came as they were looked up', async () => {
        const { error, calls, line } = await loadInviting('lookup');

        expect(error).toBeInstanceOf(FrozenLoadCancelledError);
        expect(calls.filter((c) => c.objectApiName === 'EventRelation')).toEqual([]);
        expect(line).toEqual([
          'EventRelation: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed, ' +
            '1 not inserted: the load was cancelled first, ' +
            '1 linked without IsInvitee: the run was cancelled before it was updated',
        ]);
      });
    });
  });

  it('writes the task first and names it on an email on a case, which may name it', async () => {
    const dataset = emailDataset(true);
    const calls: DmlCall[] = [];
    const emails: Array<Record<string, unknown>> = [];
    const deps = makeDeps({
      dataset,
      writer: platformWriter(calls, emails),
      queryImpl: platformReads(emails),
    });

    const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

    const inserts = calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName);
    expect(inserts.indexOf('Task')).toBeLessThan(inserts.indexOf('EmailMessage'));
    expect(insertedOf(calls, 'EmailMessage')).toEqual([
      { Status: '3', ActivityId: real('Task', 2), ParentId: real('Case', 1) },
    ]);
    expect(report.perObject.flatMap((o) => o.failed)).toEqual([]);
  });

  describe('emails on a case and others in one dataset', () => {
    /** A case's id in the target: it begins with 500, as in every org. */
    const CASE_ID = '500NEW000000001AAA';

    /**
     * An email sent from a quote, one on a case and one related to the case
     * alone, each with its task: what a dataset of an account's records held
     * once it carried both.
     */
    function mixedDataset(): FrozenDataset {
      const email = (n: number, fields: Record<string, unknown>) => ({
        referenceId: ref('EmailMessage', n),
        fields: { Subject: '', Status: '3', ActivityId: ref('Task', n), ...fields },
      });
      return {
        datasetVersion: '1.0.0',
        objects: [
          {
            objectApiName: 'Quote',
            records: [{ referenceId: ref('Quote'), fields: { Name: 'Offer' } }],
          },
          {
            objectApiName: 'Case',
            records: [{ referenceId: ref('Case'), fields: { Subject: 'Broken' } }],
          },
          {
            objectApiName: 'Task',
            records: [
              { referenceId: ref('Task', 1), fields: { Subject: 'Offer', WhatId: ref('Quote') } },
              { referenceId: ref('Task', 2), fields: { Subject: 'Unread', WhatId: ref('Case') } },
              { referenceId: ref('Task', 3), fields: { Subject: 'Second', WhatId: ref('Case') } },
            ],
          },
          {
            objectApiName: 'EmailMessage',
            records: [
              email(1, { RelatedToId: ref('Quote') }),
              email(2, { ParentId: ref('Case') }),
              email(3, { RelatedToId: ref('Case') }),
            ],
          },
        ],
        recordTypes: {},
        personContactSidecar: [],
      };
    }

    /** The platform's writer, giving each case it takes an id that begins with 500. */
    function withCaseIds(writer: FrozenDmlWriter): FrozenDmlWriter {
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          const outcomes = await insert(org, objectApiName, records);
          return objectApiName === 'Case'
            ? outcomes.map((outcome) => ({ ...outcome, id: CASE_ID }))
            : outcomes;
        },
      );
      return writer;
    }

    it('inserts an email on a case after the task it names, with it, and the others before theirs', async () => {
      // A load that held an email on a case inserted every task first, and
      // the quote's email then went in with a task of its own from the
      // platform, beside the one the dataset carried: two for one email.
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const deps = makeDeps({
        dataset,
        writer: withCaseIds(platformWriter(calls, emails)),
        queryImpl: platformReads(emails),
      });

      const report = await new FrozenDatasetLoader(deps).load(makeOptions(deps, dataset));

      const inserts = calls.filter((c) => c.op === 'insert').map((c) => c.objectApiName);
      expect(inserts.slice(-3)).toEqual(['EmailMessage', 'Task', 'EmailMessage']);
      expect(insertedOf(calls, 'Task').map((t) => t.Subject)).toEqual(['Unread', 'Second']);
      const [tasksWritten] = calls.filter((c) => c.op === 'insert' && c.objectApiName === 'Task');
      expect(insertedOf(calls, 'EmailMessage')).toEqual([
        { Status: '3', RelatedToId: real('Quote', 2) },
        { Status: '3', ActivityId: real('Task', 4), ParentId: CASE_ID },
        { Status: '3', ActivityId: real('Task', 5), RelatedToId: CASE_ID },
      ]);
      expect(tasksWritten.payload).toHaveLength(2);
      expect(report.perObject.find((o) => o.objectApiName === 'Task')).toMatchObject({
        fromFiles: 3,
        inserted: 2,
        reused: 1,
        failed: [],
      });
      expect(report.perObject.find((o) => o.objectApiName === 'EmailMessage')).toMatchObject({
        fromFiles: 3,
        inserted: 3,
        failed: [],
      });
      expect(report.status).toBe('completed');
      const mapping = await new SasReferenceIdMappingStore(deps.sasDir, {
        guard: new SasPathGuard(repoRoot),
      }).load();
      expect(mapping.get(ref('Task', 1))).toBe('00TPLATFORM');
    });

    /** The lines that end the email object, as the load said them. */
    function emailEnds(progress: readonly FrozenLoadProgressEvent[]): FrozenLoadProgressEvent[] {
      return progress.filter((e) => e.objectName === 'EmailMessage' && e.status !== 'started');
    }

    it('ends the email object in one line, with what each of its two writes came to', async () => {
      // Said as each write ended, the emails ended in two lines, the second
      // with the emails that had waited for their task alone: two read as
      // two objects.
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        writer: withCaseIds(platformWriter(calls, emails)),
        queryImpl: platformReads(emails),
      });

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      );

      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'done',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks; after their task: 2 inserted, 0 reused, 0 duplicates ' +
            'skipped, 0 failed',
        ],
      ]);
      // The first write's end is a step on the way, said as one.
      expect(
        progress.filter((e) => e.objectName === 'EmailMessage').map((e) => [e.status, e.message]),
      ).toContainEqual([
        'started',
        'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
          'waiting for their tasks',
      ]);
    });

    it('ends the email object in one line as a failure when its first write failed', async () => {
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) =>
          objectApiName === 'EmailMessage' && records.some((r) => !r.ActivityId)
            ? records.map(() => ({
                id: '',
                success: false,
                errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no offer by email'],
              }))
            : insert(org, objectApiName, records),
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      );

      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'error',
          'EmailMessage: 0 inserted, 0 reused, 0 duplicates skipped, 1 failed, 2 on a case ' +
            'waiting for their tasks; after their task: 2 inserted, 0 reused, 0 duplicates ' +
            'skipped, 0 failed',
        ],
      ]);
    });

    it('ends the email object stopped, with its first write, when a cancel stops the load before the emails that waited', async () => {
      // Ended done, an object two of whose emails never went in read as
      // written whole.
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const stop = new AbortController();
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          if (objectApiName === 'Task') stop.abort();
          return insert(org, objectApiName, records);
        },
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      await expect(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, {
            signal: stop.signal,
            onProgress: (e) => progress.push(e),
          }),
        ),
      ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'stopped',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load was cancelled first',
        ],
      ]);
    });

    it('ends the email object stopped, with its first write, when a cancel stops the load before the task object', async () => {
      // The end of the first write is a step on the way, kept for the write
      // of the emails that wait for their task. The load stopped before the
      // task object's turn, and the object's last word was that step: what it
      // inserted, and what it held back, was said nowhere.
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const stop = new AbortController();
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          if (objectApiName === 'EmailMessage') stop.abort();
          return insert(org, objectApiName, records);
        },
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, {
            signal: stop.signal,
            onProgress: (e) => progress.push(e),
          }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(insertedOf(calls, 'Task')).toEqual([]);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'stopped',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load was cancelled first',
        ],
      ]);
      // The audit trail counts them as the line does.
      expect((error as FrozenLoadCancelledError).written.perObject).toContainEqual(
        expect.objectContaining({ objectApiName: 'EmailMessage', inserted: 1, notInserted: 2 }),
      );
    });

    it('ends the email object stopped, with its first write, when a cancel stops the load at an object before the task object', async () => {
      // An order on the case goes in between the emails and the tasks, and
      // the cancel came as its statuses were read: the order ended on its
      // line, the email object on the step its first write had said.
      const dataset = mixedDataset();
      dataset.objects.push({
        objectApiName: 'Order',
        records: [
          {
            referenceId: ref('Order'),
            fields: { Name: 'Repair', Status: 'Activated', Case__c: ref('Case') },
          },
        ],
      });
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const stop = new AbortController();
      const reads = platformReads(emails);
      const deps = makeDeps({
        dataset,
        writer: withCaseIds(platformWriter(calls, emails)),
        queryImpl: async (org, soql) => {
          if (soql.includes('FROM OrderStatus')) stop.abort();
          return reads(org, soql);
        },
      });

      await expect(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, {
            signal: stop.signal,
            onProgress: (e) => progress.push(e),
          }),
        ),
      ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

      expect(insertedOf(calls, 'Order')).toEqual([]);
      expect(insertedOf(calls, 'Task')).toEqual([]);
      expect(
        progress
          .filter((e) => e.objectName === 'Order' && e.status !== 'started')
          .map((e) => [e.status, e.message]),
      ).toEqual([
        [
          'stopped',
          'Order: 0 inserted, 0 reused, 0 duplicates skipped, 0 failed, ' +
            '1 not inserted: the load was cancelled first',
        ],
      ]);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'stopped',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load was cancelled first',
        ],
      ]);
    });

    it('counts the emails that wait for their task with the rest when a cancel cuts the first write short', async () => {
      // The load stops once the object's line is said, before the task
      // object's turn: the emails that waited never go in either.
      const dataset = mixedDataset();
      dataset.objects
        .find((o) => o.objectApiName === 'Task')
        ?.records.push({
          referenceId: ref('Task', 4),
          fields: { Subject: 'Reminder', WhatId: ref('Quote') },
        });
      dataset.objects
        .find((o) => o.objectApiName === 'EmailMessage')
        ?.records.push({
          referenceId: ref('EmailMessage', 4),
          fields: {
            Subject: '',
            Status: '3',
            ActivityId: ref('Task', 4),
            RelatedToId: ref('Quote'),
          },
        });
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const stop = new AbortController();
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          const outcomes = await insert(org, objectApiName, records);
          if (objectApiName !== 'EmailMessage') return outcomes;
          // What the writer hands back when the cancel stops it before its
          // second call: the answer of the first.
          stop.abort();
          return outcomes.slice(0, 1);
        },
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, {
            signal: stop.signal,
            onProgress: (e) => progress.push(e),
          }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(
        progress.filter((e) => e.objectName === 'EmailMessage').map((e) => [e.status, e.message]),
      ).toEqual([
        ['started', 'Inserting EmailMessage'],
        [
          'stopped',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 3 not inserted: the load was cancelled first',
        ],
      ]);
      expect((error as FrozenLoadCancelledError).written.perObject).toContainEqual(
        expect.objectContaining({ objectApiName: 'EmailMessage', inserted: 1, notInserted: 3 }),
      );
    });

    it('ends the email object stopped when a cancel cuts short the write of the emails that waited', async () => {
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const stop = new AbortController();
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          const outcomes = await insert(org, objectApiName, records);
          if (objectApiName !== 'EmailMessage' || !records.some((r) => r.ActivityId)) {
            return outcomes;
          }
          stop.abort();
          return outcomes.slice(0, 1);
        },
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(
          makeOptions(deps, dataset, {
            signal: stop.signal,
            onProgress: (e) => progress.push(e),
          }),
        )
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadCancelledError);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'stopped',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks; after their task: 1 inserted, 0 reused, 0 duplicates ' +
            'skipped, 0 failed, 1 not inserted: the load was cancelled first',
        ],
      ]);
      expect((error as FrozenLoadCancelledError).written.perObject).toContainEqual(
        expect.objectContaining({ objectApiName: 'EmailMessage', inserted: 2, notInserted: 1 }),
      );
    });

    it('ends the email object with its first write when the task write fails', async () => {
      // A failure between the emails and the tasks stopped the load with the
      // object's last word the step its first write had said: what it
      // inserted, and what it held back, went unsaid, as it did at a cancel.
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          if (objectApiName === 'Task') {
            throw new Error('UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record');
          }
          return insert(org, objectApiName, records);
        },
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      await expect(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      ).rejects.toBeInstanceOf(FrozenLoadFailedError);

      expect(insertedOf(calls, 'EmailMessage')).toHaveLength(1);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'done',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load failed',
        ],
      ]);
    });

    it('ends the email object with its first write when Production Guard refuses an object before the task object', async () => {
      const dataset = mixedDataset();
      dataset.objects.push({
        objectApiName: 'Order',
        records: [{ referenceId: ref('Order'), fields: { Name: 'Repair', Case__c: ref('Case') } }],
      });
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const guard = new ProductionGuard();
      const judge = guard.check.bind(guard);
      vi.spyOn(guard, 'check').mockImplementation((request: OperationRequest) =>
        request.objectName === 'Order'
          ? {
              allowed: false,
              requiresConfirmation: false,
              blockedReason: 'not on this org',
              warnings: [],
              impactSummary: '',
            }
          : judge(request),
      );
      const deps = makeDeps({
        dataset,
        guard,
        writer: withCaseIds(platformWriter(calls, emails)),
        queryImpl: platformReads(emails),
      });

      const error: unknown = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect((error as Error).cause).toBeInstanceOf(LoadGuardError);
      expect(insertedOf(calls, 'Task')).toEqual([]);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'done',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load failed',
        ],
      ]);
    });

    it('ends the email object with its first write, as a failure it stays, when the write of the emails that waited fails', async () => {
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          if (objectApiName === 'EmailMessage' && records.some((r) => r.ActivityId)) {
            throw new Error('Bulk job failed: the connection was reset');
          }
          if (objectApiName === 'EmailMessage') {
            return records.map(() => ({
              id: '',
              success: false,
              errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no offer by email'],
            }));
          }
          return insert(org, objectApiName, records);
        },
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      await expect(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
        ),
      ).rejects.toBeInstanceOf(FrozenLoadFailedError);

      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'error',
          'EmailMessage: 0 inserted, 0 reused, 0 duplicates skipped, 1 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load failed — Bulk job failed: the ' +
            'connection was reset',
        ],
      ]);
    });

    /**
     * Load `mixedDataset`, the writer throwing on the write of the emails
     * `throwsOn` picks, and the target's reads going through `reads`.
     */
    async function loadFailingAt(
      throwsOn: (records: Array<Record<string, unknown>>) => boolean,
      reads?: (
        read: (org: string, soql: string) => Promise<Array<Record<string, unknown>>>,
      ) => (org: string, soql: string) => Promise<Array<Record<string, unknown>>>,
    ) {
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          if (objectApiName === 'EmailMessage' && throwsOn(records)) {
            throw new Error('Bulk job failed: the connection was reset');
          }
          return insert(org, objectApiName, records);
        },
      );
      const read = platformReads(emails);
      const deps = makeDeps({ dataset, writer, queryImpl: reads ? reads(read) : read });
      const error = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);
      return { error, progress };
    }

    it('ends the email object failed when its first write throws, the emails that wait for their task among what it did not insert', async () => {
      // Its line was left at the step that began its turn.
      const { error, progress } = await loadFailingAt((records) =>
        records.some((r) => !r.ActivityId),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'error',
          'EmailMessage: 0 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 3 not inserted: the load failed — Bulk job failed: the ' +
            'connection was reset',
        ],
      ]);
    });

    it('ends the email object failed, saying why, when the write of the emails that waited throws after a first write that went in', async () => {
      // The write that threw is the object's own: ended done, beside the
      // failure, the object read as one another write had stopped.
      const { error, progress } = await loadFailingAt((records) =>
        records.some((r) => r.ActivityId),
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'error',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load failed — Bulk job failed: the ' +
            'connection was reset',
        ],
      ]);
      // The audit trail counts them as the line does.
      expect((error as FrozenLoadFailedError).written.perObject).toContainEqual(
        expect.objectContaining({ objectApiName: 'EmailMessage', inserted: 1, notInserted: 2 }),
      );
    });

    it('counts what the emails that waited came to when the write sending one of them again throws', async () => {
      // A record the target refused on a field it named goes again in a write
      // of its own. When that one threw, the emails the write before it had
      // put in would have read as kept from the target.
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const writer = withCaseIds(platformWriter(calls, emails));
      const insert = writer.insert;
      let waited = 0;
      writer.insert = vi.fn(
        async (org: string, objectApiName: string, records: Array<Record<string, unknown>>) => {
          if (objectApiName !== 'EmailMessage' || !records.every((r) => r.ActivityId)) {
            return insert(org, objectApiName, records);
          }
          if (++waited === 2) throw new Error('Bulk job failed: the connection was reset');
          const outcomes = await insert(org, objectApiName, records);
          // The email related to the case alone is refused by a rule on that relation.
          return outcomes.map((outcome, i) =>
            records[i].RelatedToId
              ? {
                  id: '',
                  success: false,
                  errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: not on a case alone [RelatedToId]'],
                  errorDetails: [
                    {
                      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                      message: 'not on a case alone',
                      fields: ['RelatedToId'],
                    },
                  ],
                }
              : outcome,
          );
        },
      );
      const deps = makeDeps({ dataset, writer, queryImpl: platformReads(emails) });

      const error = await new FrozenDatasetLoader(deps)
        .load(makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'error',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks; after their task: 1 inserted, 0 reused, 0 duplicates ' +
            'skipped, 1 failed — Bulk job failed: the connection was reset',
        ],
      ]);
      // The audit trail counts them as the line does: none kept from the target.
      expect(
        (error as FrozenLoadFailedError).written.perObject.find(
          (o) => o.objectApiName === 'EmailMessage',
        ),
      ).toEqual({
        objectApiName: 'EmailMessage',
        fromFiles: 3,
        inserted: 2,
        reused: 0,
        skippedDuplicates: [],
        failed: [
          {
            objectApiName: 'EmailMessage',
            referenceId: ref('EmailMessage', 3),
            errors: [
              'FIELD_CUSTOM_VALIDATION_EXCEPTION: not on a case alone [RelatedToId]',
              'Not written again without RelatedToId: Bulk job failed: the connection was reset',
            ],
          },
        ],
      });
    });

    it('ends the task object failed, and then the email object with its first write, when the lookup of the tasks written with the emails throws', async () => {
      const { error, progress } = await loadFailingAt(
        () => false,
        (read) => async (org, soql) => {
          if (soql.startsWith('SELECT Id, ActivityId FROM EmailMessage')) {
            throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
          }
          return read(org, soql);
        },
      );

      expect(error).toBeInstanceOf(FrozenLoadFailedError);
      expect(
        progress
          .filter(
            (e) => ['Task', 'EmailMessage'].includes(e.objectName ?? '') && e.status !== 'started',
          )
          .map((e) => [e.objectName, e.status, e.message]),
      ).toEqual([
        [
          'Task',
          'error',
          'Task: 0 inserted, 0 reused, 0 duplicates skipped, 0 failed, 3 not inserted: the load ' +
            'failed — QUERY_TIMEOUT: Your query request was running for too long.',
        ],
        [
          'EmailMessage',
          'done',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load failed',
        ],
      ]);
      // The audit trail counts both as their lines do.
      const written = (error as FrozenLoadFailedError).written.perObject;
      expect(written).toContainEqual(
        expect.objectContaining({ objectApiName: 'Task', inserted: 0, notInserted: 3 }),
      );
      expect(written).toContainEqual(
        expect.objectContaining({ objectApiName: 'EmailMessage', inserted: 1, notInserted: 2 }),
      );
    });

    it('inserts no task after a cancel that came as the tasks written with the emails were looked up', async () => {
      // Nothing looked at the cancel between the lookup and the insert: the
      // tasks the platform had not written went in after it.
      const dataset = mixedDataset();
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const stop = new AbortController();
      const reads = platformReads(emails);
      const deps = makeDeps({
        dataset,
        writer: withCaseIds(platformWriter(calls, emails)),
        queryImpl: async (org, soql) => {
          if (soql.startsWith('SELECT Id, ActivityId FROM EmailMessage')) stop.abort();
          return reads(org, soql);
        },
      });

      await expect(
        new FrozenDatasetLoader(deps).load(
          makeOptions(deps, dataset, {
            signal: stop.signal,
            onProgress: (e) => progress.push(e),
          }),
        ),
      ).rejects.toBeInstanceOf(FrozenLoadCancelledError);

      expect(insertedOf(calls, 'Task')).toEqual([]);
      expect(
        progress
          .filter((e) => e.objectName === 'Task' && e.status !== 'started')
          .map((e) => [e.status, e.message]),
      ).toEqual([
        [
          'stopped',
          'Task: 0 inserted, 1 reused, 0 duplicates skipped, 0 failed, ' +
            '2 not inserted: the load was cancelled first, 1 linked without Subject: the run ' +
            'was cancelled before it was updated, 1 linked without WhatId: the run was ' +
            'cancelled before it was updated',
        ],
      ]);
      // The emails that waited for the tasks are not written, and the email
      // object ends on its first write's line.
      expect(insertedOf(calls, 'EmailMessage')).toHaveLength(1);
      expect(emailEnds(progress).map((e) => [e.status, e.message])).toEqual([
        [
          'stopped',
          'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
            'waiting for their tasks, 2 not inserted: the load was cancelled first',
        ],
      ]);
    });

    it("says what became of the object's other rows on the line that ends it", async () => {
      // An email that cannot go in without a row the platform writes itself
      // is left out with it: said on the step, the note was followed by a
      // line that ended the object without it.
      const dataset = mixedDataset();
      dataset.objects.unshift({
        objectApiName: 'FeedItem',
        records: [{ referenceId: ref('FeedItem'), fields: { Type: 'TrackedChange' } }],
      });
      dataset.objects
        .find((o) => o.objectApiName === 'EmailMessage')
        ?.records.push({
          referenceId: ref('EmailMessage', 4),
          fields: { Subject: '', Status: '3', Change__c: ref('FeedItem') },
        });
      const describes = describeFromDataset(dataset);
      describes.EmailMessage.fields = describes.EmailMessage.fields.map((f) =>
        f.name === 'Change__c' ? { ...f, nillable: false, referenceTo: ['FeedItem'] } : f,
      );
      const calls: DmlCall[] = [];
      const emails: Array<Record<string, unknown>> = [];
      const progress: FrozenLoadProgressEvent[] = [];
      const deps = makeDeps({
        dataset,
        describes,
        writer: withCaseIds(platformWriter(calls, emails)),
        queryImpl: platformReads(emails),
      });

      await new FrozenDatasetLoader(deps).load(
        makeOptions(deps, dataset, { onProgress: (e) => progress.push(e) }),
      );

      const note = '1 left out: Change__c names a tracked change, which the platform writes itself';
      expect(emailEnds(progress).map((e) => e.message)).toEqual([
        'EmailMessage: 1 inserted, 0 reused, 0 duplicates skipped, 0 failed, 2 on a case ' +
          'waiting for their tasks; after their task: 2 inserted, 0 reused, 0 duplicates ' +
          `skipped, 0 failed, ${note}`,
      ]);
      expect(
        progress.filter((e) => e.objectName === 'EmailMessage' && e.message.includes(note)),
      ).toHaveLength(1);
    });
  });
});
