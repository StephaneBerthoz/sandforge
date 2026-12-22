/**
 * A Sync run of a saved configuration killed during a call, then run again:
 * through the real orchestrator, `DataSync`, `BulkDataWriter`, the runs' files
 * and the configuration's pairs on disk, against a target whose fourth call
 * of contacts never answers. The kill is the call that never returns: no
 * `finally` of the run is played, as a SIGKILL plays none, and the run after
 * it is a new instance over the same store.
 *
 * Run between two orgs, a run killed during its fourth call of contacts left
 * 80 of them in the target and the pair of its account alone; the next run
 * of the configuration copied the 80 a second time, its dry run saying
 * `insert 150` without a word.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { SyncRunFailure, SyncRunRefused } from './SyncRunFailure.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { nodeSyncIdMap, savedConfigIdMap } from './SyncIdMap.js';
import { nodeSyncRunCreations, type SyncRunCreations } from './SyncRunCreations.js';
import { simulationKey } from './SyncSimulation.js';
import { SYNC_EARLIER_RUN_OPEN } from './earlierRunOpen.js';
import { SYNC_ALREADY_RUNNING, syncRunLockIn } from './syncRunLock.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** Contacts a call: the fourth call of the run's contacts is the one it is killed during. */
const BATCH = 2;

/** The source: an account, and ten contacts under it. */
const SOURCE: Record<string, Array<Record<string, unknown>>> = {
  Account: [{ Id: fakeId('001', 1), Name: 'Hub' }],
  Contact: Array.from({ length: 10 }, (_, n) => ({
    Id: fakeId('003', n + 1),
    LastName: `Contact ${n + 1}`,
    AccountId: fakeId('001', 1),
  })),
};

const DESCRIBES: Record<string, TargetWriteFields> = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    fields: [
      { name: 'Name', createable: true, type: 'string' },
      { name: 'ParentId', createable: true, type: 'reference', referenceTo: ['Account'] },
      {
        name: 'Primary_Contact__c',
        createable: true,
        updateable: true,
        nillable: true,
        type: 'reference',
        referenceTo: ['Contact'],
      },
    ],
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [
      { name: 'LastName', createable: true, type: 'string' },
      { name: 'AccountId', createable: true, type: 'reference', referenceTo: ['Account'] },
    ],
  }),
};

/**
 * The target, as a jsforce connection takes the writer's calls: each create
 * held, a lookup at a record it does not hold refused, and the call of
 * `hang.object` that `hang.call` counts never answered.
 */
function targetOrg() {
  const held = new Map<string, Record<string, unknown>>();
  let next = 900;
  const calls = new Map<string, number>();
  const state: {
    hang: { object: string; call: number };
    /** Told each create, once it is answered. */
    created?: (object: string) => void;
    /** Waited for before each create is answered. */
    before?: (object: string) => Promise<void>;
  } = { hang: { object: 'Contact', call: 0 } };
  const connection = {
    sobject: (object: string) => ({
      create: async (batch: Array<Record<string, unknown>>) => {
        calls.set(object, (calls.get(object) ?? 0) + 1);
        if (object === state.hang.object && calls.get(object) === state.hang.call) {
          return new Promise<never>(() => undefined);
        }
        await state.before?.(object);
        const answered = batch.map((record) => {
          const lookup = record.AccountId;
          if (typeof lookup === 'string' && !held.has(lookup)) {
            return {
              success: false,
              errors: [
                {
                  statusCode: 'INVALID_CROSS_REFERENCE_KEY',
                  message: 'invalid cross reference id',
                },
              ],
            };
          }
          const id = fakeId(object === 'Account' ? '001' : '003', next++);
          held.set(id, { ...record, object });
          return { id, success: true, errors: [] };
        });
        state.created?.(object);
        return answered;
      },
      update: async (batch: Array<Record<string, unknown>>) =>
        batch.map((record) => {
          const id = String(record.Id);
          held.set(id, { ...held.get(id), ...record });
          return { id, success: true, errors: [] };
        }),
    }),
  } as unknown as Connection;
  /** How many records the target holds of each key, as the orchestrator asks it. */
  const find = async (
    _org: string,
    _objectConfig: SyncObjectConfig,
    keyField: string,
    keys: readonly (string | number | boolean)[],
  ): Promise<ReadonlyMap<string, number>> => {
    const found = new Map<string, number>();
    for (const [id, record] of held) {
      const key = simulationKey(keyField === 'Id' ? id : record[keyField]);
      if (key !== null && keys.some((k) => simulationKey(k) === key)) found.set(key, 1);
    }
    return found;
  };
  const contacts = (): number => [...held.values()].filter((r) => r.object === 'Contact').length;
  return { held, connection, find, state, contacts };
}

function insertOf(objectApiName: string, insertOrder: number): SyncObjectConfig {
  return {
    objectApiName,
    operation: 'insert',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: BATCH,
    insertOrder,
  };
}

const CONFIG: SyncConfig = {
  id: 'cfg-killed',
  name: 'Hub and its contacts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [insertOf('Account', 0), insertOf('Contact', 1)],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

describe('SyncOrchestrator — a run killed during a call, then run again', () => {
  let dir: string;
  let runs: SyncRunCreations;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-killed-'));
    runs = nodeSyncRunCreations(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** One run of the configuration, as a command line builds it: its own writer, recorder and stores. */
  function runOf(
    target: ReturnType<typeof targetOrg>,
    runId: string,
    source: Record<string, Array<Record<string, unknown>>> = SOURCE,
    config: SyncConfig = CONFIG,
    over: Partial<ConstructorParameters<typeof SyncOrchestrator>[0]> = {},
    describes: Record<string, TargetWriteFields> = DESCRIBES,
  ) {
    const recorder = runs.recorder({
      runId,
      configId: config.id,
      configName: config.name,
      sourceOrgId: config.sourceOrgId,
      targetOrgId: config.targetOrgId,
    });
    const writer = new BulkDataWriter({
      connection: target.connection,
      bulkExecutor: new BulkApiExecutor(10_000),
      bulkManager: new BulkApiManager(),
      retryConfig: { maxRetries: 0, initialDelay: 0, jitter: false },
      onProgress: () => undefined,
      log: () => undefined,
      calls: syncWriterCalls(recorder),
      splitOnLimits: true,
    });
    const unused = async (): Promise<OperationOutcome[]> => [];
    const describeTargetFields = async (object: string) => describes[object];
    const update = (object: string, records: Record<string, unknown>[], size: number) =>
      writer.update(object, records, size);
    const orchestrator = new SyncOrchestrator({
      dataSync: new DataSync({
        insert: (object, records, size, calls) => writer.insert(object, records, size, calls),
        upsert: (object, key, records, size, calls) =>
          writer.upsert(object, key, records, size, calls),
        update,
        delete: unused,
        describeTargetFields,
      }),
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      querySource: async (_org, objectConfig) => source[objectConfig.objectApiName],
      queryTarget: async () => [],
      findInTarget: target.find,
      describeTargetFields,
      readSourceIds: async (objectConfig) =>
        source[objectConfig.objectApiName].map((row) => String(row.Id)),
      creations: recorder,
      idMap: savedConfigIdMap(runs.idMap(), () => true),
      earlierRuns: {
        list: () => runs.list(),
        pathOf: (id) => runs.pathOf(id),
        target: { targetOrgId: config.targetOrgId },
        wayOut: (file, whys) => `take ${file} back (${[...whys].join(', ')})`,
      },
      ...over,
    });
    return { orchestrator, recorder };
  }

  /** The pairs the configuration keeps on disk, read by a store of its own. */
  async function pairsOnDisk(config: SyncConfig = CONFIG): Promise<ReadonlyMap<string, string>> {
    return (
      (await nodeSyncIdMap(dir).load(config.id, {
        sourceOrgId: config.sourceOrgId,
        targetOrgId: config.targetOrgId,
      })) ?? new Map()
    );
  }

  /** Run 1, killed: its fourth call of contacts never answers, and nothing of the run returns. */
  async function killedRun(target: ReturnType<typeof targetOrg>): Promise<{ returned: boolean }> {
    target.state.hang = { object: 'Contact', call: 4 };
    const watch = { returned: false };
    void runOf(target, 'run-1')
      .orchestrator.execute(CONFIG)
      .finally(() => {
        watch.returned = true;
      });
    // The pairs in the store, and the run's file with its third answer and
    // its fourth call: two files, written apart, which a Windows runner's disk
    // took one after the other.
    await vi.waitFor(
      async () => {
        expect((await pairsOnDisk()).size).toBe(7);
        const kept = await runs.get('run-1');
        expect(Object.keys(kept?.copies ?? {})).toHaveLength(7);
        expect(kept?.inFlight).toBeDefined();
      },
      { timeout: 5_000 },
    );
    return watch;
  }

  it('keeps the pairs of the three calls answered before the one it was killed during, in the store and in its file', async () => {
    const target = targetOrg();

    const watch = await killedRun(target);

    expect(watch.returned).toBe(false);
    // The account and the six contacts of the three calls answered.
    const pairs = await pairsOnDisk();
    expect([...pairs.keys()].sort()).toEqual(
      [fakeId('001', 1), ...[1, 2, 3, 4, 5, 6].map((n) => fakeId('003', n))]
        .map((id) => id.slice(0, 15))
        .sort(),
    );
    const kept = await runs.get('run-1');
    expect(kept?.end).toBeUndefined();
    expect(kept?.inFlight).toMatchObject({ objectApiName: 'Contact', rows: BATCH });
    expect(Object.keys(kept?.copies ?? {}).sort()).toEqual(
      [fakeId('001', 1), ...[1, 2, 3, 4, 5, 6].map((n) => fakeId('003', n))].sort(),
    );
    // Each call's pairs right after its answer, not once the object returned.
    const lines = readFileSync(runs.pathOf('run-1'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => Object.keys(JSON.parse(line) as object)[0]);
    const answeredCall = ['sending', 'object', 'copies'];
    expect(lines).toEqual(['run', ...[1, 2, 3, 4].flatMap(() => answeredCall), 'sending']);
  });

  it('refuses the next run of the configuration before its first write, and its simulation names it', async () => {
    const target = targetOrg();
    await killedRun(target);
    const contactsBefore = target.contacts();

    const second = runOf(target, 'run-2').orchestrator;
    const refused = await second.execute(CONFIG).catch((err: unknown) => err);
    const simulation = await second.simulate(CONFIG);

    expect(refused).toBeInstanceOf(SyncRunRefused);
    expect((refused as SyncRunRefused).code).toBe(SYNC_EARLIER_RUN_OPEN);
    expect((refused as SyncRunRefused).message).toContain(runs.pathOf('run-1'));
    expect((refused as SyncRunRefused).message).toContain(
      `a call of ${BATCH} Contact row(s) it stopped during`,
    );
    expect((refused as SyncRunRefused).message).toContain('Nothing was written.');
    expect(target.contacts()).toBe(contactsBefore);
    expect(await runs.get('run-2')).toBeUndefined();
    expect(simulation.errorCode).toBe(SYNC_EARLIER_RUN_OPEN);
    expect(simulation.error).toBe((refused as SyncRunRefused).message);
  });

  it('refuses a second run while the first goes on, and copies nothing twice once it has ended', async () => {
    const target = targetOrg();
    /** What keeps the runs apart, and a run under way here that no other reads as stopped. */
    const apart = (): Partial<ConstructorParameters<typeof SyncOrchestrator>[0]> => ({
      runLock: syncRunLockIn({
        storagePath: dir,
        ranFrom: 'editor',
        target: CONFIG.targetOrgId,
        isSaved: () => true,
        log: () => undefined,
      }),
      earlierRuns: {
        list: () => runs.list(),
        pathOf: (id) => runs.pathOf(id),
        target: { targetOrgId: CONFIG.targetOrgId },
        running: () => true,
        wayOut: (file) => `take ${file} back`,
      },
    });
    const run = (id: string) =>
      runOf(target, id, SOURCE, CONFIG, apart()).orchestrator.execute(CONFIG);
    // The first run stops at its first call of contacts until it is let go.
    let letGo = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let gated = false;
    const reached = new Promise<void>((resolve) => {
      target.state.before = async (object) => {
        if (object !== 'Contact' || gated) return;
        gated = true;
        resolve();
        await gate;
      };
    });
    const first = run('run-1');
    await reached;

    const second = await run('run-2').catch((err: unknown) => err);
    letGo();
    const ended = await first;

    expect(second).toBeInstanceOf(SyncRunRefused);
    expect((second as SyncRunRefused).code).toBe(SYNC_ALREADY_RUNNING);
    expect((second as SyncRunRefused).message).toContain(
      '"Hub and its contacts" is already running into this org: a run in VS Code started at ',
    );
    expect(ended.status).toBe('success');
    expect(target.contacts()).toBe(10);
    // Let go as the run ended: the next one runs, and leaves what it copied.
    const third = await run('run-3');
    expect(third.status).toBe('success');
    expect(target.contacts()).toBe(10);
  });

  it('once the call is settled, leaves as they are the records the killed run copied and inserts the others', async () => {
    const target = targetOrg();
    await killedRun(target);
    const call = (await runs.get('run-1'))?.inFlight;
    expect(call).toBeDefined();
    // What a sweep of the run's removal writes once nothing of the call is left in its window.
    await runs.settleInFlight('run-1', call!, 'sweep', new Date().toISOString());
    const contactsBefore = target.contacts();

    const result = await runOf(target, 'run-2').orchestrator.execute(CONFIG);

    const contact = result.objectResults.find((o) => o.objectApiName === 'Contact');
    const account = result.objectResults.find((o) => o.objectApiName === 'Account');
    expect(account).toMatchObject({ alreadyCopied: 1, success: 0 });
    expect(contact).toMatchObject({ alreadyCopied: 6, success: 4, failed: 0 });
    expect(target.contacts()).toBe(contactsBefore + 4);
  });
  it('keeps no pair of a row that waits for a lookup at a row of its own write, and the next run is refused for it rather than leaving it without', async () => {
    // Six accounts, the first the parent of the five others: the parent is
    // set by the write's second pass, once every call is through. Paired as
    // its call answered, a run killed before that pass left three accounts
    // without their parent, and the next run left them so, saying success.
    const parent = fakeId('001', 1);
    const source = {
      Account: Array.from({ length: 6 }, (_, n) => ({
        Id: fakeId('001', n + 1),
        Name: `Account ${n + 1}`,
        ...(n > 0 ? { ParentId: parent } : {}),
      })),
    };
    const config: SyncConfig = { ...CONFIG, id: 'cfg-parents', objects: [insertOf('Account', 0)] };
    const target = targetOrg();
    target.state.hang = { object: 'Account', call: 3 };

    void runOf(target, 'run-1', source, config).orchestrator.execute(config);
    await vi.waitFor(
      async () => {
        const kept = await runs.get('run-1');
        expect(kept?.created[0]?.ids).toHaveLength(4);
        expect(kept?.inFlight).toMatchObject({ objectApiName: 'Account', rows: BATCH });
      },
      { timeout: 5_000 },
    );
    await vi.waitFor(async () => expect((await pairsOnDisk(config)).size).toBeGreaterThan(0));

    // The parent alone, which waits for nothing.
    expect([...(await pairsOnDisk(config)).keys()]).toEqual([parent.slice(0, 15)]);
    expect(Object.keys((await runs.get('run-1'))?.copies ?? {})).toEqual([parent]);

    const call = (await runs.get('run-1'))?.inFlight;
    expect(call).toBeDefined();
    await runs.settleInFlight('run-1', call!, 'sweep', new Date().toISOString());
    const held = target.held.size;
    const refused = await runOf(target, 'run-2', source, config)
      .orchestrator.execute(config)
      .catch((err: unknown) => err);

    expect(refused).toBeInstanceOf(SyncRunRefused);
    expect((refused as SyncRunRefused).code).toBe(SYNC_EARLIER_RUN_OPEN);
    expect((refused as SyncRunRefused).message).toContain(
      '3 Account record(s) it created whose source record no pair of the configuration names',
    );
    expect(target.held.size).toBe(held);
  });
  describe('of a cycle, the lookup of a record set once the next object is written', () => {
    // An account names its primary contact, the contact its account: the
    // account goes first without it, and the cycle's pass sets it once the
    // contacts are in.
    const config: SyncConfig = { ...CONFIG, id: 'cfg-cycle' };
    const source: Record<string, Array<Record<string, unknown>>> = {
      Account: [{ Id: fakeId('001', 1), Name: 'Hub', Primary_Contact__c: fakeId('003', 1) }],
      Contact: Array.from({ length: 6 }, (_, n) => ({
        Id: fakeId('003', n + 1),
        LastName: `Contact ${n + 1}`,
        AccountId: fakeId('001', 1),
      })),
    };
    const accountCopy = (target: ReturnType<typeof targetOrg>) =>
      [...target.held.entries()].find(([, row]) => row.object === 'Account');

    it('keeps the account’s pair once the pass has set its primary contact, left alone', async () => {
      const target = targetOrg();

      await runOf(target, 'run-whole', source, config).orchestrator.execute(config);

      const [copy, row] = accountCopy(target) ?? [];
      expect(row?.Primary_Contact__c).toBeDefined();
      expect((await pairsOnDisk(config)).get(fakeId('001', 1).slice(0, 15))).toBe(copy);
    });

    it('keeps no pair of the account when the run is killed while the contacts are written, and the next run is refused for it', async () => {
      // Paired as its write returned, the account was left without its primary
      // contact, and the next run left it so, saying success.
      const target = targetOrg();
      target.state.hang = { object: 'Contact', call: 2 };

      void runOf(target, 'run-1', source, config).orchestrator.execute(config);
      await vi.waitFor(
        async () => {
          const kept = await runs.get('run-1');
          expect(kept?.inFlight).toMatchObject({ objectApiName: 'Contact' });
          expect((kept?.created ?? []).flatMap((object) => object.ids)).toHaveLength(3);
        },
        { timeout: 5_000 },
      );
      await vi.waitFor(async () => expect((await pairsOnDisk(config)).size).toBe(2));

      expect((await pairsOnDisk(config)).has(fakeId('001', 1).slice(0, 15))).toBe(false);
      expect(accountCopy(target)?.[1].Primary_Contact__c).toBeUndefined();

      const call = (await runs.get('run-1'))?.inFlight;
      await runs.settleInFlight('run-1', call!, 'sweep', new Date().toISOString());
      const refused = await runOf(target, 'run-2', source, config)
        .orchestrator.execute(config)
        .catch((err: unknown) => err);

      expect((refused as SyncRunRefused).code).toBe(SYNC_EARLIER_RUN_OPEN);
      expect((refused as SyncRunRefused).message).toContain(
        '1 Account record(s) it created whose source record no pair',
      );
    });

    /** The account's pair on disk, by its source id. */
    const accountPair = async (): Promise<string | undefined> =>
      (await pairsOnDisk(config)).get(fakeId('001', 1).slice(0, 15));

    it('keeps the account’s pair when the run is stopped before the contacts, its lookup said left out', async () => {
      // Stopped there, nothing of the run keeps going: its pair is kept as it
      // ends, or the next run copied the account a second time.
      const target = targetOrg();
      const stop = new AbortController();
      target.state.created = (object) => {
        if (object === 'Account') stop.abort();
      };

      const result = await runOf(target, 'run-stopped', source, config, {
        signal: stop.signal,
      }).orchestrator.execute(config);

      expect(result.objectResults.map((o) => o.objectApiName)).toEqual(['Account']);
      expect(await accountPair()).toBe(accountCopy(target)?.[0]);
      expect(result.objectResults[0].lookupsLeftOut).toEqual([
        expect.objectContaining({ reason: 'notReached' }),
      ]);
    });

    it('has the account’s pair on disk as the run fails on the contacts, before it rejects', async () => {
      const target = targetOrg();
      const failing = {
        ...source,
        get Contact(): Array<Record<string, unknown>> {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        },
      };

      const failed = await runOf(target, 'run-failed', failing, config)
        .orchestrator.execute(config)
        .catch((err: unknown) => err);

      expect(failed).toBeInstanceOf(Error);
      // Read at once, as a command line ends on the rejection.
      expect(await accountPair()).toBe(accountCopy(target)?.[0]);
    });

    it('keeps the account’s pair once the run ends, the cycle’s last object left out', async () => {
      // Contacts the target takes none of, left out as the gate let them be:
      // the cycle's pass never runs, and the pair is kept as the run ends.
      const target = targetOrg();
      const describes = {
        ...DESCRIBES,
        Contact: targetWriteFieldsOf({
          name: 'Contact',
          createable: false,
          updateable: false,
          fields: [
            { name: 'LastName', createable: true, type: 'string' },
            { name: 'AccountId', createable: true, type: 'reference', referenceTo: ['Account'] },
          ],
        }),
      };
      const check = {
        objects: [],
        total: 0,
        alreadyCopied: 0,
        storage: { verdict: 'fits' as const, estimateMB: 0 },
        emails: [],
        verdict: 'writes' as const,
      };
      const writeGate = {
        measure: async () => check,
        hold: async () => ({ check, answer: { go: true as const, asked: false } }),
      };

      const result = await runOf(
        target,
        'run-left-out',
        source,
        config,
        {
          writeGate,
          countSource: async (_org, objectConfig) => source[objectConfig.objectApiName].length,
        },
        describes,
      ).orchestrator.execute(config);

      expect(result.objectResults.find((o) => o.objectApiName === 'Account')?.success).toBe(1);
      expect([...target.held.values()].some((row) => row.object === 'Contact')).toBe(false);
      expect(await accountPair()).toBe(accountCopy(target)?.[0]);
    });

    it('has the account’s pair on disk as the read of the cycle’s left-out last object fails, before it rejects', async () => {
      // The contacts the target takes none of are read all the same, to hold
      // back the rows that name them; that read failing ends the run there,
      // and the pairs held for the cycle's pass are kept before it does. Of a
      // delta configuration, the gate's read is not the run's: the contacts
      // are read a second time once the account is written, and that one fails.
      const target = targetOrg();
      let accountWritten = false;
      target.state.created = (object) => {
        if (object === 'Account') accountWritten = true;
      };
      const delta: SyncConfig = { ...config, mode: 'delta' };
      const describes = {
        ...DESCRIBES,
        Contact: targetWriteFieldsOf({
          name: 'Contact',
          createable: false,
          updateable: false,
          fields: [
            { name: 'LastName', createable: true, type: 'string' },
            { name: 'AccountId', createable: true, type: 'reference', referenceTo: ['Account'] },
          ],
        }),
      };
      const check = {
        objects: [],
        total: 0,
        alreadyCopied: 0,
        storage: { verdict: 'fits' as const, estimateMB: 0 },
        emails: [],
        verdict: 'writes' as const,
      };
      const writeGate = {
        measure: async () => check,
        hold: async () => ({ check, answer: { go: true as const, asked: false } }),
      };
      const failing = {
        ...source,
        get Contact(): Array<Record<string, unknown>> {
          if (!accountWritten) return source.Contact;
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        },
      };

      const failed = await runOf(
        target,
        'run-left-out-unread',
        failing,
        delta,
        {
          writeGate,
          countSource: async (_org, objectConfig) =>
            objectConfig.objectApiName === 'Contact' ? 6 : 1,
        },
        describes,
      )
        .orchestrator.execute(delta)
        .catch((err: unknown) => err);

      expect(failed).toBeInstanceOf(SyncRunFailure);
      expect((failed as SyncRunFailure).message).toContain('QUERY_TIMEOUT');
      expect([...target.held.values()].some((row) => row.object === 'Contact')).toBe(false);
      const copy = accountCopy(target)?.[0];
      expect(copy).toBeDefined();
      // Read at once, as a command line ends on the rejection.
      expect(await accountPair()).toBe(copy);
    });

    it('says on the account’s result a pair the store would not keep, as the run is stopped before the pass', async () => {
      const target = targetOrg();
      const stop = new AbortController();
      target.state.created = (object) => {
        if (object === 'Account') stop.abort();
      };
      const base = savedConfigIdMap(runs.idMap(), () => true);
      const idMap = {
        ...base,
        record: async (...args: Parameters<typeof base.record>): ReturnType<typeof base.record> => {
          if (args[2] === 'Account') throw new Error('EACCES: permission denied');
          return base.record(...args);
        },
      };

      const result = await runOf(target, 'run-stopped-unkept', source, config, {
        signal: stop.signal,
        idMap,
      }).orchestrator.execute(config);

      expect(result.objectResults.map((o) => o.objectApiName)).toEqual(['Account']);
      expect(result.objectResults[0].errors.join(' ')).toContain(
        'Which record of the target each record this run wrote became could not all be kept ' +
          '(EACCES: permission denied)',
      );
    });

    it('says on the account’s result a pair the store would not keep, noted once the pass has run', async () => {
      // Noted after the account's result was pushed, a pair the store refused
      // was said by no result, and the next run copied the account again.
      const target = targetOrg();
      const base = savedConfigIdMap(runs.idMap(), () => true);
      const idMap = {
        ...base,
        record: async (...args: Parameters<typeof base.record>): ReturnType<typeof base.record> => {
          if (args[2] === 'Account') throw new Error('EACCES: permission denied');
          return base.record(...args);
        },
      };

      const result = await runOf(target, 'run-unkept', source, config, {
        idMap,
      }).orchestrator.execute(config);

      const account = result.objectResults.find((o) => o.objectApiName === 'Account');
      expect(account?.errors.join(' ')).toContain(
        'Which record of the target each record this run wrote became could not all be kept ' +
          '(EACCES: permission denied)',
      );
    });
  });
});
