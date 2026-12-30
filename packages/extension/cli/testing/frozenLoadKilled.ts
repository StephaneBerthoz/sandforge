/**
 * A Frozen load in a process of its own, killed outright as one of its calls
 * goes: the real loader, its real journal in the sas, the real adapter and
 * batch writer, on a connection whose `n`-th call to create records sends
 * SIGKILL to the process as it is entered — what a closed window or a killed
 * job does between a call's line and its answer. The `finally` a SIGKILL skips
 * never runs, nor does anything after the call.
 *
 *   node --import tsx frozenLoadKilled.ts <sas dir> <n>|create|close|break|update
 *
 * The dataset is an account and three contacts, two rows a call: the
 * account's call, then two of contacts. `create` and `close` load 201
 * contacts, past the Bulk API threshold, and kill the process as their job is
 * created, or once the org opened it, as it is closed. `break` kills nothing:
 * the connection of the second call drops once it is out, and the load goes
 * on to its end. `update` has the first contact report to the second, and
 * kills the process as that lookup is filled in, once both are in. Nothing of
 * an org is reached.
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

/** The id the org gives the job it opens, named by the test as here. */
const KILLED_LOAD_JOB = '750000000000001AAA';

const [sasDir, killAt] = process.argv.slice(2);
if (sasDir === undefined || !/^(\d+|create|close|break|update)$/.test(killAt ?? '')) {
  process.stderr.write('usage: frozenLoadKilled.ts <sas dir> <n>|create|close|break|update\n');
  process.exit(2);
}
const CONTACTS = killAt === 'create' || killAt === 'close' ? 201 : 3;

const dataset: FrozenDataset = {
  datasetVersion: '1.0.0',
  objects: [
    {
      objectApiName: 'Account',
      records: [{ referenceId: 'Account-000001', fields: { Name: 'Anon Account' } }],
    },
    {
      objectApiName: 'Contact',
      records: Array.from({ length: CONTACTS }, (_, n) => ({
        referenceId: `Contact-${String(n + 1).padStart(6, '0')}`,
        fields: {
          LastName: `Doe ${n + 1}`,
          AccountId: 'Account-000001',
          ...(killAt === 'update' && n === 0 ? { ReportsToId: 'Contact-000002' } : {}),
        },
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
      {
        name: 'ReportsToId',
        type: 'reference',
        createable: true,
        updateable: true,
        nillable: true,
        referenceTo: ['Contact'],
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
      if (killAt === 'break' && calls === 2) {
        return Promise.reject(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
      }
      const prefix = objectApiName === 'Account' ? '001' : '003';
      return Promise.resolve(
        rows.map((_, i) => ({
          success: true,
          id: `${prefix}${String(calls * 10 + i).padStart(12, '0')}AAA`,
        })),
      );
    },
    update: () => {
      process.kill(process.pid, 'SIGKILL');
      return Promise.resolve([]);
    },
  }),
  bulk2: {
    createJob: () => {
      if (killAt === 'create') process.kill(process.pid, 'SIGKILL');
      let id: string | undefined;
      return {
        get id() {
          return id;
        },
        open: () => {
          id = KILLED_LOAD_JOB;
          return Promise.resolve({ id });
        },
        uploadData: () => Promise.resolve(),
        close: () => {
          process.kill(process.pid, 'SIGKILL');
          return Promise.resolve();
        },
        abort: () => Promise.resolve(),
      };
    },
  },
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
