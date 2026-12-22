import { runInNewContext } from 'node:vm';
import * as v8 from 'node:v8';
import type { ForgeGraph } from '@sandforge/shared';
import type { FieldInfo, ForgeExecutorDeps } from '../modules/forge/ForgeExecutor.js';
import { WHOLE_ORG_WINDOW } from '../modules/forge/ForgeExecutor.js';
import type { ForgeRunStore } from '../modules/forge/ForgeRunStore.js';

/*
 * The tables of a million rows the memory tests of a Forge run write, and how
 * they measure the heap. In three test files, which run side by side: in one,
 * its five tests followed each other for three minutes on a Linux runner and
 * five on a macOS one, and no part of the suite could be shorter.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

export const ROWS = 1_000_000;
/** Rows a page of the source's cursor holds, as an org answers. */
export const CURSOR_PAGE = 2_000;
export const MB = 1024 * 1024;
/**
 * The most the heap may grow, once collected, while a run of a million rows
 * goes: the journal's index of what it wrote, and a cache of a few pages.
 * Measured on 2026-10-25: about 100 MB as the extension ships, 103 MB under
 * coverage alone, up to 121 MB under coverage in the whole suite; held in
 * memory, the records took several hundred.
 */
export const MOST_HEAP_MB = 150;
/**
 * The most the heap may grow, once collected, while a clone of the whole org
 * of a million rows goes, or the part that takes one up half way: a window of
 * 10 000 rows and the job built of it, a page of 10 000 lookups owed, and the
 * journal's index of both parts. Measured on 2026-11-12: 123 MB for the run
 * and 140 MB for the part taken up, run alone as the extension ships; the
 * margin is the share the suite as a whole has added above, and held in
 * memory, the table alone took several hundred.
 */
export const MOST_HEAP_MB_ALL = 200;

export const FIELDS: FieldInfo[] = [
  { name: 'Id', queryable: true, createable: false, isReference: false },
  { name: 'Name', queryable: true, createable: true, updateable: true, isReference: false },
];

/** The `n`-th row's id: in the order of the ids, as the run asks for them. */
export const idOf = (prefix: string, n: number): string =>
  `${prefix}${String(n).padStart(15, '0')}`;

/** A graph of one table of accounts, of a million rows. */
export function graphOfAccounts(): ForgeGraph {
  return {
    nodes: [
      {
        objectApiName: 'Account',
        recordCount: ROWS,
        fieldCount: 2,
        status: 'idle',
        progress: 0,
        included: true,
        piiFields: [],
        anonymizeFields: [],
        level: 0,
        successCount: 0,
        failureCount: 0,
        errors: [],
        createableFieldCount: 1,
        estimatedSizeMB: 0,
        estimatedApiCalls: 0,
        batchStrategy: 'rest',
      },
    ],
    edges: [],
    totalRecords: ROWS,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

/**
 * Whether the tests run as the extension ships, and not under Stryker, which
 * names its workers (STRYKER_MUTATOR_WORKER): instrumented, the heap holds the
 * counters as well, and a million rows through counted code took past the five minutes
 * Stryker gives its initial test run on a CI runner, failing it with no test
 * failed.
 */
export const SHIPPED = process.env['STRYKER_MUTATOR_WORKER'] === undefined;

/*
 * A clone of the whole org (`stream.everything`) of a million rows, as the
 * orchestrator runs one: windows of 10 000 rows sent as Bulk API jobs, its
 * second pass 10 000 lookups at a time, each a job, and the journal on disk,
 * each lookup filled in marked there. What it holds is a window of rows, a
 * page of lookups and the journal's index, never the table: measured on the
 * heap left once the garbage is collected, sampled as each job goes.
 *
 * What it does not run: one table of invoices has no record the platform
 * writes with the run's — the task of an email, a person account's contact —
 * no file, and no date to read back per object. A record the platform wrote
 * is a mark in the same index as a lookup filled in (`ForgeRunStore.marks`),
 * a few bytes each, which the million lookups of this run fill already, and
 * there are at most as many of them as rows written; the files pass holds a
 * page of 2 000 files and the date read one row per object. The bound is set
 * on what is measured here, its margin the room the marks of such records
 * would take.
 */
/** Rows a clone of the whole org writes at a time, and lookups its second pass takes: a job's worth. */
export const WINDOW = WHOLE_ORG_WINDOW;
export const INVOICE_FIELDS: FieldInfo[] = [
  ...FIELDS,
  {
    name: 'Next__c',
    queryable: true,
    createable: true,
    updateable: true,
    isReference: true,
    referenceTo: ['Invoice__c'],
    nillable: true,
  },
];

/** One table of invoices, each naming the next: every lookup owed to the second pass. */
export function invoicesOf(count: number): ForgeGraph {
  const node = { ...graphOfAccounts().nodes[0], objectApiName: 'Invoice__c', recordCount: count };
  return {
    ...graphOfAccounts(),
    nodes: [{ ...node, batchStrategy: 'auto' }],
    edges: [
      {
        sourceObject: 'Invoice__c',
        targetObject: 'Invoice__c',
        relationshipName: 'Previous__r',
        type: 'lookup',
      },
    ],
    totalRecords: count,
  };
}

/**
 * A source of `count` invoices made a page at a time as they are asked
 * for, after the id a statement reads on from, and a Bulk API that writes
 * each job it is sent: what it was sent, and the heap sampled every
 * 100 000 rows of jobs.
 */
export function wholeOrgDeps(
  count: number,
  heapNow: () => number,
  options: { stopAfterJobs?: () => void; firstId?: number } = {},
) {
  const sampled = { most: 0, samples: 0, inserted: 0, updated: 0, jobs: 0, rest: 0, lastAt: 0 };
  const sample = (): void => {
    sampled.samples++;
    sampled.most = Math.max(sampled.most, heapNow());
  };
  const deps: ForgeExecutorDeps = {
    describeFields: async () => INVOICE_FIELDS,
    queryRecords: async () => [],
    queryPages: (_org, soql) =>
      (async function* cursor(): AsyncGenerator<Array<Record<string, unknown>>> {
        const after = /Id > '(\w+)'/.exec(soql)?.[1];
        const from = after === undefined ? 0 : Number(after.slice(3)) + 1;
        for (let at = from; at < count; at += CURSOR_PAGE) {
          yield Array.from({ length: Math.min(CURSOR_PAGE, count - at) }, (_, i) => {
            const n = at + i;
            return {
              Id: idOf('a0S', n),
              Name: `INV-${n}`,
              Next__c: n + 1 < count ? idOf('a0S', n + 1) : null,
            };
          });
        }
      })(),
    insertRecords: async (_org, _object, rows) => {
      sampled.rest += rows.length;
      return rows.map((_, i) => ({
        id: idOf('a0R', sampled.rest + i),
        success: true,
        errors: [],
      }));
    },
    updateRecords: async (_org, _object, rows) => {
      sampled.rest += rows.length;
      return rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] }));
    },
    bulkWriteRecords: async (_org, _object, operation, records) => {
      sampled.jobs++;
      const from = sampled.inserted;
      if (operation === 'insert') sampled.inserted += records.length;
      else sampled.updated += records.length;
      const done = sampled.inserted + sampled.updated;
      if (done - sampled.lastAt >= 100_000) {
        sampled.lastAt = done;
        sample();
      }
      options.stopAfterJobs?.();
      return {
        answers: records.map((record, i) => ({
          id:
            operation === 'insert'
              ? idOf('a0T', (options.firstId ?? 0) + from + i)
              : String(record['Id']),
          success: true,
          errors: [],
        })),
        rows: records.map(() => 'answered' as const),
        unmatchedIds: [],
        requests: 8,
      };
    },
  };
  return { deps, sampled };
}

/** The heap, and the buffers outside it the index's arrays live in, once collected. */
export function heapMeter(): () => number {
  v8.setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  return () => {
    collect();
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    return heapUsed + arrayBuffers;
  };
}

/** The stream a clone of the whole org is given by the orchestrator (`forgeExecuteOptions`). */
export const wholeOrgStream = (store: ForgeRunStore) =>
  ({
    everything: true,
    store,
    summaryBound: 1_000,
    writeWindow: WINDOW,
    secondPassPageSize: WINDOW,
  }) as const;
