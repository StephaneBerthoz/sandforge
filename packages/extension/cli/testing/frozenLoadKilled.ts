/**
 * A Frozen load in a process of its own, killed outright as one of its calls
 * goes: the real loader, its real journal in the sas, the real adapter and
 * batch writer, on a connection whose `n`-th call to create records sends
 * SIGKILL to the process as it is entered — what a closed window or a killed
 * job does between a call's line and its answer. The `finally` a SIGKILL skips
 * never runs, nor does anything after the call.
 *
 *   node --import tsx frozenLoadKilled.ts <sas dir> <n>
 *
 * The dataset is an account and three contacts, two rows a call: the
 * account's call, then two of contacts. Nothing of an org is reached.
 */

import type { Connection } from 'jsforce';
import { ProductionGuard } from '../../src/core/precheck/ProductionGuard.js';
import { BulkApiExecutor } from '../../src/core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../src/core/engine/BulkApiManager.js';
import { BulkDataWriter } from '../../src/modules/sync/BulkDataWriter.js';
import { createBulkDmlWriter } from '../../src/modules/frozendataset/BulkDmlWriterAdapter.js';
import { FrozenDatasetLoader } from '../../src/modules/frozendataset/FrozenDatasetLoader.js';
import { SasPathGuard } from '../../src/modules/frozendataset/SasPathGuard.js';
import { SasReferenceIdMappingStore } from '../../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import type { TargetObjectDescribe } from '../../src/modules/frozendataset/loadTypes.js';
import type { FrozenDataset } from '../../src/modules/frozendataset/types.js';

/** The org the load writes to, as the sas names its files. */
const KILLED_LOAD_ORG = 'org-dev';

const [sasDir, killAt] = process.argv.slice(2);
if (sasDir === undefined || !/^\d+$/.test(killAt ?? '')) {
  process.stderr.write('usage: frozenLoadKilled.ts <sas dir> <n>\n');
  process.exit(2);
}

const dataset: FrozenDataset = {
  datasetVersion: '1.0.0',
  objects: [
    {
      objectApiName: 'Account',
      records: [{ referenceId: 'Account-000001', fields: { Name: 'Anon Account' } }],
    },
    {
      objectApiName: 'Contact',
      records: [1, 2, 3].map((n) => ({
        referenceId: `Contact-00000${n}`,
        fields: { LastName: `Doe ${n}`, AccountId: 'Account-000001' },
      })),
    },
  ],
  recordTypes: {},
  personContactSidecar: [],
};

const describes = {
  Account: {
    name: 'Account',
    fields: [{ name: 'Name', type: 'string', createable: true, nillable: false }],
  },
  Contact: {
    name: 'Contact',
    fields: [
      { name: 'LastName', type: 'string', createable: true, nillable: false },
      {
        name: 'AccountId',
        type: 'reference',
        createable: true,
        nillable: true,
        referenceTo: ['Account'],
      },
    ],
  },
} as unknown as Record<string, TargetObjectDescribe>;

let calls = 0;
const connection = {
  sobject: (objectApiName: string) => ({
    create: (rows: Array<Record<string, unknown>>) => {
      calls++;
      // Killed as the call goes: whatever its line had not reached the disk by now never will.
      if (calls === Number(killAt)) process.kill(process.pid, 'SIGKILL');
      const prefix = objectApiName === 'Account' ? '001' : '003';
      return Promise.resolve(
        rows.map((_, i) => ({
          success: true,
          id: `${prefix}${String(calls * 10 + i).padStart(12, '0')}AAA`,
        })),
      );
    },
  }),
} as unknown as Connection;

const writer = createBulkDmlWriter(
  new BulkDataWriter({
    connection,
    bulkExecutor: new BulkApiExecutor(200),
    bulkManager: new BulkApiManager(),
    retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
    onProgress: () => undefined,
    log: () => undefined,
  }),
  2,
);

new FrozenDatasetLoader({
  orgAccess: {
    query: async () => [],
    describe: async (_org: string, objectApiName: string) => {
      const describe = describes[objectApiName];
      if (!describe) throw new Error(`sObject ${objectApiName} not found`);
      return describe;
    },
    picklistValues: async () => [],
  },
  writer,
  guard: new ProductionGuard(),
  mockDetector: { areCalloutsMocked: async () => true },
  recordTypeResolver: { resolveByDeveloperName: async () => '012RT-RESOLVED' },
  mappingStore: new SasReferenceIdMappingStore(sasDir, { orgId: KILLED_LOAD_ORG }),
  sasGuard: new SasPathGuard(),
})
  .load({ orgId: KILLED_LOAD_ORG, orgTier: 'development', dataset, sasDir })
  .then(
    () => process.stdout.write('the load ended: no call was killed\n'),
    (err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
