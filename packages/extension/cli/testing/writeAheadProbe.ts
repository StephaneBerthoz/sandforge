/**
 * A script for the tests of a run's file written before each call
 * (`BulkDataWriter.writeAhead.test.ts`, `seedInsert.writeAhead.test.ts`,
 * `sandforge-sync.writeAhead.test.ts`): mounts the real store of the runs on
 * the folder it is given, and a real writer on an org that kills this process
 * the moment a gesture of it is entered, with SIGKILL, which runs no `finally`
 * and lets no queued write go: what the run's file holds then is what the
 * disk had before the gesture.
 *
 * usage: writeAheadProbe.ts <writer> <gesture> <folder>
 * - `sync`: Sync's writer (`BulkDataWriter`), its calls kept by the run's
 *   recorder (`syncWriterCalls`), as the panel's run keeps them;
 * - `sync-line`: the same, through the recorders of `sandforge-sync`
 *   (`bothRecorders`), its summary's in memory and its file's, as the
 *   command's run keeps them, of the configuration `write-ahead`;
 * - `seed`: Seed's own insert (`seedInsert`), its calls kept by the run's
 *   recorder (`seedInsertCalls`).
 *
 * The gesture killed: `call`, the second REST call of five contacts sent two
 * at a time, the first answered; `create`, the creation of the Bulk API job of
 * three contacts; `close`, the close of that job once the org opened it.
 */
import { writeSync } from 'node:fs';
import type { Connection } from 'jsforce';
import { BulkApiExecutor } from '../../src/core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../src/core/engine/BulkApiManager.js';
import { RetryableOperation } from '../../src/core/engine/RetryableOperation.js';
import { BulkDataWriter, syncWriterCalls } from '../../src/modules/sync/BulkDataWriter.js';
import { nodeSyncRunCreations } from '../../src/modules/sync/SyncRunCreations.js';
import { nodeSeedRunCreations } from '../../src/modules/seed/SeedRunCreations.js';
import { seedInsert, type SeedInsertConnection } from '../../src/modules/seed/seedInsert.js';
import { seedInsertCalls } from '../../src/modules/seed/seedRunCalls.js';
import { bothRecorders, memoryCreations } from '../syncRecorders.js';

/*
 * Nothing is exported: a test that imported this file would run it. The
 * tests name the run, its configuration, its orgs and its job as here.
 */
/** The run the probe writes, by the id its file is named after. */
const PROBE_RUN = 'write-ahead-run';
/** The saved configuration a run is of. */
const PROBE_CONFIGURATION = 'write-ahead';
/** The source and the target, by the Salesforce ids its file gives them. */
const PROBE_SOURCE = '00D000000000001AAA';
const PROBE_TARGET = '00D000000000002AAA';
/** The id the org gives the job it opens. */
const PROBE_JOB = '750000000000001AAA';

const [writer, gesture, folder] = process.argv.slice(2);

/** The process, gone at once: no `finally`, no write left in a queue. */
function killed(): never {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('SIGKILL did not end the process');
}

/** An org that answers each REST call with the contacts it created, and kills at `gesture`. */
function orgKilling(): SeedInsertConnection & Pick<Connection, 'sobject'> {
  let calls = 0;
  let made = 0;
  const created = (rows: readonly unknown[]) =>
    rows.map(() => ({
      id: `003${String(++made).padStart(12, '0')}AAA`,
      success: true,
      errors: [],
    }));
  return {
    sobject: () => ({
      create: async (rows: Array<Record<string, unknown>>) => {
        calls++;
        if (gesture === 'call' && calls === 2) killed();
        return created(rows);
      },
    }),
    query: async () => ({ records: [] }),
    bulk2: {
      createJob: () => {
        if (gesture === 'create') killed();
        let id: string | undefined;
        return {
          get id() {
            return id;
          },
          open: async () => {
            id = PROBE_JOB;
          },
          uploadData: async () => undefined,
          close: async () => {
            if (gesture === 'close') killed();
          },
          abort: async () => undefined,
          check: async () => ({ state: 'JobComplete', numberRecordsProcessed: 0 }),
          getAllResults: async () => [],
        };
      },
    },
  } as unknown as SeedInsertConnection & Pick<Connection, 'sobject'>;
}

/** Five contacts for a REST call, three for a job past a threshold of two. */
function contacts(): Array<Record<string, unknown>> {
  return Array.from({ length: gesture === 'call' ? 5 : 3 }, (_, n) => ({
    LastName: `Contact ${n + 1}`,
  }));
}

async function probe(): Promise<void> {
  if (folder === undefined || !['call', 'create', 'close'].includes(gesture ?? '')) {
    writeSync(2, 'usage: writeAheadProbe.ts sync|sync-line|seed call|create|close <folder>\n');
    process.exit(2);
  }
  const org = orgKilling();
  const threshold = gesture === 'call' ? 10_000 : 2;
  if (writer === 'seed') {
    const recorder = nodeSeedRunCreations(folder).recorder({
      runId: PROBE_RUN,
      targetOrgId: PROBE_TARGET,
      targetOrganizationId: PROBE_TARGET,
    });
    const stop = new AbortController();
    const insert = seedInsert({
      conn: org,
      bulkThreshold: threshold,
      bulkManager: new BulkApiManager(),
      retry: new RetryableOperation({
        retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
        signal: stop.signal,
      }),
      signal: stop.signal,
      label: 'seed:probe',
      log: () => undefined,
      onProgress: () => undefined,
      calls: seedInsertCalls(recorder),
    });
    await insert(PROBE_TARGET, 'Contact', contacts(), 2);
  } else if (writer === 'sync' || writer === 'sync-line') {
    // The command names the source by the alias it was given, the target by its own id.
    const file = nodeSyncRunCreations(folder).recorder({
      runId: PROBE_RUN,
      configId: PROBE_CONFIGURATION,
      configName: 'Write ahead',
      sourceOrgId: writer === 'sync-line' ? 'SRC' : PROBE_SOURCE,
      targetOrgId: PROBE_TARGET,
      targetOrganizationId: PROBE_TARGET,
      targetAlias: 'TGT',
    });
    const recorder =
      writer === 'sync-line' ? bothRecorders(memoryCreations(PROBE_RUN), file) : file;
    const written = new BulkDataWriter({
      connection: org as unknown as Connection,
      bulkExecutor: new BulkApiExecutor(threshold),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls: syncWriterCalls(recorder),
    });
    await written.insert('Contact', contacts(), 2);
  } else {
    writeSync(2, `no writer ${writer ?? ''}\n`);
    process.exit(2);
  }
  // Every gesture kills before here.
  writeSync(2, 'the gesture was never reached\n');
  process.exit(1);
}

void probe();
