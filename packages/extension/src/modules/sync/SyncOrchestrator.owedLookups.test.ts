/**
 * The lookups of a cycle a run left unset, and the run of the configuration
 * after it: through the real orchestrator, `DataSync`, `BulkDataWriter`, the
 * run's file and the configuration's pairs on disk, against a target that
 * refuses a lookup at a record it does not hold and reads its rows back.
 *
 * An account names its primary contact, the contact its account: the
 * accounts go first without their contact, and the cycle's pass sets it once
 * the contacts are in. A run stopped, or failed, before that pass kept the
 * accounts' pairs; the next run left them as already copied, their contact
 * empty, and said `success`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncObjectConfig, SyncOperation } from '@sandforge/shared';
import { SyncOrchestrator } from './SyncOrchestrator.js';
import { SyncRunFailure } from './SyncRunFailure.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { FieldMappingService } from './FieldMapping.js';
import { TransformPipeline } from './TransformPipeline.js';
import { ConflictResolver } from './ConflictResolver.js';
import { targetWriteFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { nodeSyncIdMap, savedConfigIdMap } from './SyncIdMap.js';
import type { SyncDeltaReads, SyncDeltaStore, SyncWatermark } from './SyncDelta.js';
import { nodeSyncRunCreations, type SyncRunCreations } from './SyncRunCreations.js';
import { simulationKey } from './SyncSimulation.js';
import { syncOverwriteKeeper, type OverwriteBackup } from './syncOverwrites.js';
import { PauseGate } from './PauseGate.js';
import { removeSyncRun } from './SyncRunRemoval.js';
import type { BackupReader } from './SyncRunRestore.js';
import type { SyncRunRemovalState } from './SyncRunCreations.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { owedLookupsLines } from './owedLookups.js';
import { syncWriteGate, type SyncWriteMeasures } from './SyncRunGate.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { CHANGED_SINCE_REFUSAL } from '../../core/common/updateUnlessChanged.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const PRIMARY = 'Primary_Contact__c';

/** The key an upsert of either object matches its records on. */
const KEY = 'Ext_Id__c';

/** The source: three accounts, each naming the contact under it. */
function sourceOrg(): Record<string, Array<Record<string, unknown>>> {
  return {
    Account: [1, 2, 3].map((n) => ({
      Id: fakeId('001', n),
      Name: `Account ${n}`,
      [KEY]: `A-${n}`,
      [PRIMARY]: fakeId('003', n),
    })),
    Contact: [1, 2, 3].map((n) => ({
      Id: fakeId('003', n),
      LastName: `Contact ${n}`,
      [KEY]: `C-${n}`,
      AccountId: fakeId('001', n),
    })),
  };
}

/** The contact's fields, as the target describes them. */
const CONTACT_FIELDS = [
  { name: 'LastName', createable: true, updateable: true, type: 'string' },
  { name: KEY, createable: true, updateable: true, type: 'string', externalId: true },
  {
    name: 'AccountId',
    createable: true,
    updateable: true,
    nillable: true,
    type: 'reference',
    referenceTo: ['Account'],
  },
];

const DESCRIBES: Record<string, TargetWriteFields> = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    fields: [
      { name: 'Name', createable: true, updateable: true, type: 'string' },
      { name: KEY, createable: true, updateable: true, type: 'string', externalId: true },
      {
        name: PRIMARY,
        createable: true,
        updateable: true,
        nillable: true,
        type: 'reference',
        referenceTo: ['Contact'],
      },
      {
        name: 'ParentId',
        createable: true,
        updateable: true,
        nillable: true,
        type: 'reference',
        referenceTo: ['Account'],
      },
    ],
  }),
  Contact: targetWriteFieldsOf({ name: 'Contact', fields: CONTACT_FIELDS }),
};

/** The words the org refuses a lookup at a record it does not hold with. */
const CROSS_REFERENCE = {
  statusCode: 'INVALID_CROSS_REFERENCE_KEY',
  message: 'invalid cross reference id',
};

/**
 * The words it refuses a lookup at a record in its recycle bin with, and an
 * update of such a record: not those of an id it does not hold (a lookup at
 * an account in the bin, live, `runs/w44/probes/B.md` N6).
 */
const IN_THE_BIN = { statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted' };

/**
 * The target, as a jsforce connection takes the writer's calls: each create
 * held, a lookup at a record it does not hold refused, an update of a record
 * it holds applied; and its rows, as a statement over it reads them, every
 * field it does not hold a value of read `null`, as the org answers it.
 */
function targetOrg() {
  const held = new Map<string, Record<string, unknown>>();
  /** The records deleted, in the recycle bin: refused as the org refuses them. */
  const bin = new Set<string>();
  /** Every record an update named, in order. */
  const updated: Array<Record<string, unknown>> = [];
  let next = 900;
  const state: {
    /** Told each create, once it is answered. */
    created?: (object: string) => void;
    /** Answers a statement over the target instead, when set. */
    query?: (soql: string) => Promise<Array<Record<string, unknown>>>;
    /** The words an update of a record is refused with, when it is. */
    refuseUpdate?: (record: Record<string, unknown>) => string | undefined;
    /**
     * When each record was last changed, by its id, long ago where it is not
     * named: the target then dates its records, and refuses one changed since
     * the date an update carries. Absent, it dates none.
     */
    changedOn?: Map<string, string>;
  } = {};
  const dateOf = (id: string): string => state.changedOn?.get(id) ?? '2026-12-01T00:00:00.000Z';
  /** Why the org refuses the lookups a record carries, if it does. */
  const lookupRefusal = (record: Record<string, unknown>): typeof CROSS_REFERENCE | undefined => {
    for (const field of ['AccountId', PRIMARY]) {
      const value = record[field];
      if (typeof value !== 'string' || held.has(value)) continue;
      return bin.has(value) ? IN_THE_BIN : CROSS_REFERENCE;
    }
    return undefined;
  };
  const refusesALookup = (record: Record<string, unknown>): boolean =>
    lookupRefusal(record) !== undefined;
  const connection = {
    sobject: (object: string) => ({
      create: async (batch: Array<Record<string, unknown>>) => {
        const answered = batch.map((record) => {
          if (refusesALookup(record)) return { success: false, errors: [lookupRefusal(record)] };
          const id = fakeId(object === 'Account' ? '001' : '003', next++);
          held.set(id, { ...record, object });
          return { id, success: true, errors: [] };
        });
        state.created?.(object);
        return answered;
      },
      upsert: async (batch: Array<Record<string, unknown>>, key: string) => {
        const answered = batch.map((record) => {
          if (refusesALookup(record)) return { success: false, errors: [lookupRefusal(record)] };
          const found = [...held].find(
            ([, row]) => row.object === object && row[key] === record[key],
          );
          if (found) {
            held.set(found[0], { ...found[1], ...record });
            return { id: found[0], success: true, created: false, errors: [] };
          }
          const id = fakeId(object === 'Account' ? '001' : '003', next++);
          held.set(id, { ...record, object });
          return { id, success: true, created: true, errors: [] };
        });
        state.created?.(object);
        return answered;
      },
      update: async (
        batch: Array<Record<string, unknown>>,
        options?: { headers?: Record<string, string> },
      ) =>
        batch.map((record) => {
          updated.push(record);
          const id = String(record.Id);
          const known = held.get(id);
          if (!known) {
            return { success: false, errors: [IN_THE_BIN] };
          }
          const since = options?.headers?.['If-Unmodified-Since'];
          if (since !== undefined && Date.parse(dateOf(id)) > Date.parse(since)) {
            return { success: false, errors: [CHANGED_SINCE_REFUSAL] };
          }
          if (refusesALookup(record)) return { success: false, errors: [lookupRefusal(record)] };
          const refused = state.refuseUpdate?.(known);
          if (refused !== undefined) {
            return {
              success: false,
              errors: [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: refused }],
            };
          }
          held.set(id, { ...known, ...record });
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
  /**
   * `SELECT Id, <fields> FROM <object> WHERE Id IN (…)`, as the org reads it:
   * a field the object does not have refused in the org's words.
   */
  const readRows = async (soql: string): Promise<Array<Record<string, unknown>>> => {
    const statement = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.+)\)$/.exec(soql);
    if (!statement) throw new Error(`MALFORMED_QUERY: ${soql}`);
    const [, list, object, ids] = statement;
    const fields = list.split(',').map((field) => field.trim());
    const known = new Set([
      'Id',
      ...(DESCRIBES[object]?.fields ?? []).map((field) => field.name),
      ...(state.changedOn ? ['LastModifiedDate', 'LastModifiedById'] : []),
    ]);
    const unknown = fields.find((field) => !known.has(field));
    if (unknown !== undefined) {
      throw new Error(`INVALID_FIELD: No such column '${unknown}' on entity '${object}'.`);
    }
    const asked = new Set(ids.split(',').map((id) => id.trim().slice(1, 16)));
    return [...held]
      .filter(([id, record]) => record.object === object && asked.has(id.slice(0, 15)))
      .map(([id, record]) =>
        Object.fromEntries(
          fields.map((field) => [
            field,
            field === 'Id'
              ? id
              : field === 'LastModifiedDate'
                ? dateOf(id)
                : (record[field] ?? null),
          ]),
        ),
      );
  };
  /** Each account of the target, by name, with the name of the contact it names. */
  const accounts = (): Array<[unknown, unknown]> =>
    [...held.values()]
      .filter((record) => record.object === 'Account')
      .map((record) => [record.Name, held.get(record[PRIMARY] as string)?.LastName ?? null]);
  /** The rows, as `state.query` answers them when set. */
  const rows = (soql: string): Promise<Array<Record<string, unknown>>> =>
    state.query ? state.query(soql) : readRows(soql);
  /** Delete a record by hand: to the recycle bin, out of every read. */
  const trash = (id: string): void => {
    held.delete(id);
    bin.add(id);
  };
  return { held, updated, connection, find, rows, readRows, state, accounts, trash };
}

function objectOf(
  objectApiName: string,
  insertOrder: number,
  operation: SyncOperation = 'insert',
): SyncObjectConfig {
  return {
    objectApiName,
    operation,
    ...(operation === 'upsert' ? { externalIdField: KEY } : {}),
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder,
  };
}

const CONFIG: SyncConfig = {
  id: 'cfg-owed',
  name: 'Accounts and their primary contacts',
  description: '',
  sourceOrgId: 'src-org',
  targetOrgId: 'tgt-org',
  direction: 'source_to_target',
  mode: 'full',
  objects: [objectOf('Account', 0), objectOf('Contact', 1)],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-12-13T00:00:00Z',
  updatedAt: '2026-12-13T00:00:00Z',
};

describe('SyncOrchestrator — the lookups of a cycle a run left unset', () => {
  let dir: string;
  let runs: SyncRunCreations;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-owed-'));
    runs = nodeSyncRunCreations(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** One run of the configuration, as a command line builds it: its own writer, recorder and stores. */
  function runOf(
    target: ReturnType<typeof targetOrg>,
    runId: string,
    source: Record<string, Array<Record<string, unknown>>> = sourceOrg(),
    over: Partial<ConstructorParameters<typeof SyncOrchestrator>[0]> = {},
    config: SyncConfig = CONFIG,
    backup?: OverwriteBackup,
  ): SyncOrchestrator {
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
      // The run's cancel and pause, as the command line and the panel give them.
      ...(over.signal ? { signal: over.signal } : {}),
      ...(over.pauseGate ? { pauseGate: over.pauseGate } : {}),
      onProgress: () => undefined,
      log: () => undefined,
      // What it writes over kept first, as a command line given a backup store keeps it.
      calls: syncWriterCalls(
        recorder,
        backup ? syncOverwriteKeeper({ query: target.rows, backup, recorder }) : undefined,
      ),
      splitOnLimits: true,
    });
    const unused = async (): Promise<OperationOutcome[]> => [];
    const describeTargetFields = async (object: string) => DESCRIBES[object];
    return new SyncOrchestrator({
      dataSync: new DataSync({
        insert: (object, records, size, calls) => writer.insert(object, records, size, calls),
        upsert: (object, key, records, size, calls) =>
          writer.upsert(object, key, records, size, calls),
        update: (object, records, size, options) => writer.update(object, records, size, options),
        delete: unused,
        describeTargetFields,
      }),
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      // A delta read finds nothing the source changed since its watermark.
      querySource: async (_org, objectConfig, read) =>
        read?.changedSince !== undefined ? [] : source[objectConfig.objectApiName],
      queryTarget: async () => [],
      queryTargetRows: target.rows,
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
  }

  /** Run 1, stopped once the contacts' last call answered: before the cycle's pass. */
  async function stoppedAfterTheContacts(target: ReturnType<typeof targetOrg>) {
    const stop = new AbortController();
    target.state.created = (object) => {
      if (object === 'Contact') stop.abort();
    };
    const result = await runOf(target, 'run-1', sourceOrg(), { signal: stop.signal }).execute(
      CONFIG,
    );
    target.state.created = undefined;
    return result;
  }

  /** The lookups the configuration's records are owed, as a store of its own reads them on disk. */
  async function owedOnDisk(config: SyncConfig = CONFIG) {
    return nodeSyncIdMap(dir).owed(config.id, {
      sourceOrgId: config.sourceOrgId,
      targetOrgId: config.targetOrgId,
    });
  }

  /** The copy of each account in the target, by its name. */
  const copyOf = (target: ReturnType<typeof targetOrg>, name: string): string | undefined =>
    [...target.held].find(([, row]) => row.object === 'Account' && row.Name === name)?.[0];

  /**
   * The target's reads, given up past `most` of them: a payment that reads
   * again without waiting for a pause to end fails in finite time, rather
   * than reading without end in microtasks, which no timer then resumes.
   */
  const boundedReads = (target: ReturnType<typeof targetOrg>, most = 20) => {
    const rows = target.readRows;
    let reads = 0;
    return async (soql: string): Promise<Array<Record<string, unknown>>> => {
      reads++;
      if (reads > most) throw new Error(`read ${reads} times: the pause was not waited for`);
      return rows(soql);
    };
  };

  /** What account `n`'s copy is owed: its contact, by the source's id. */
  const owedOf = (target: ReturnType<typeof targetOrg>, n: number) => ({
    target: copyOf(target, `Account ${n}`),
    field: PRIMARY,
    parent: fakeId('003', n),
    source: fakeId('001', n),
  });

  describe('the lookups left unset, kept with the pairs of their records', () => {
    it('keeps what the accounts are owed as a run stops after the contacts, before the pass', async () => {
      const target = targetOrg();

      const stopped = await stoppedAfterTheContacts(target);

      expect([...(await owedOnDisk())]).toEqual([
        ['Account', [1, 2, 3].map((n) => owedOf(target, n))],
      ]);
      // Said with what sets them: the same configuration, run again.
      expect(stopped.objectResults[0].lookupsLeftOut).toEqual([
        { records: 3, fields: [PRIMARY], reason: 'notReached', runAgain: 'sets' },
      ]);
    });

    it('says that the same configuration sets it once the call that broke is settled, being refused until then', async () => {
      const target = targetOrg();
      const stop = new AbortController();
      // The contacts are written, and the answer that names them is lost.
      target.state.created = (object) => {
        if (object !== 'Contact') return;
        stop.abort();
        throw Object.assign(new Error('request to the org failed, reason: ECONNRESET'), {
          name: 'FetchError',
          type: 'system',
          code: 'ECONNRESET',
          errno: 'ECONNRESET',
        });
      };

      const stopped = await runOf(target, 'run-1', sourceOrg(), { signal: stop.signal }).execute(
        CONFIG,
      );
      target.state.created = undefined;

      expect(stopped.objectResults[0].lookupsLeftOut).toEqual([
        { records: 3, fields: [PRIMARY], reason: 'notReached', runAgain: 'setsOnceSettled' },
      ]);
      await expect(runOf(target, 'run-2').execute(CONFIG)).rejects.toMatchObject({
        code: 'SYNC_EARLIER_RUN_OPEN',
      });
    });

    it('says what the accounts are owed, and that the same configuration sets it, as a read ends the run on an error', async () => {
      const querySource = async (_org: string, objectConfig: SyncObjectConfig) => {
        if (objectConfig.objectApiName === 'Contact') {
          throw new Error('INVALID_SESSION_ID: Session expired or invalid');
        }
        return sourceOrg()[objectConfig.objectApiName];
      };

      const failed = await runOf(targetOrg(), 'run-1', sourceOrg(), { querySource })
        .execute(CONFIG)
        .catch((err: unknown) => err);

      expect((failed as SyncRunFailure).result.objectResults[0].lookupsLeftOut).toEqual([
        { records: 3, fields: [PRIMARY], reason: 'notReached', runAgain: 'sets' },
      ]);
    });

    it('keeps what the accounts a run wrote are owed as it is stopped between two calls of their write', async () => {
      // More accounts than a call takes: the run is stopped once the first
      // call answered, the others never sent, the contacts never written.
      const target = targetOrg();
      const config: SyncConfig = {
        ...CONFIG,
        objects: [{ ...objectOf('Account', 0), batchSize: 1 }, objectOf('Contact', 1)],
      };
      const stop = new AbortController();
      target.state.created = (object) => {
        if (object === 'Account') stop.abort();
      };

      const first = await runOf(
        target,
        'run-1',
        sourceOrg(),
        { signal: stop.signal },
        config,
      ).execute(config);
      target.state.created = undefined;

      expect(first.objectResults[0]).toMatchObject({ objectApiName: 'Account', success: 1 });
      expect([...(await owedOnDisk(config))]).toEqual([['Account', [owedOf(target, 1)]]]);

      const second = await runOf(target, 'run-2', sourceOrg(), {}, config).execute(config);

      expect(second.objectResults[0]).toMatchObject({ alreadyCopied: 1, success: 2 });
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 1,
        held: 0,
        kept: [],
        fields: [PRIMARY],
      });
      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Contact 2'],
        ['Account 3', 'Contact 3'],
      ]);
      expect((await owedOnDisk(config)).size).toBe(0);
    });

    it('keeps it as a run stops before the contacts', async () => {
      const target = targetOrg();
      const stop = new AbortController();
      target.state.created = (object) => {
        if (object === 'Account') stop.abort();
      };

      const result = await runOf(target, 'run-1', sourceOrg(), { signal: stop.signal }).execute(
        CONFIG,
      );

      expect(result.objectResults.map((o) => o.objectApiName)).toEqual(['Account']);
      expect([...(await owedOnDisk())]).toEqual([
        ['Account', [1, 2, 3].map((n) => owedOf(target, n))],
      ]);
    });

    it('has it on disk as the run fails on the contacts, before it rejects', async () => {
      const target = targetOrg();
      const failing = {
        ...sourceOrg(),
        get Contact(): Array<Record<string, unknown>> {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        },
      };

      const failed = await runOf(target, 'run-1', failing)
        .execute(CONFIG)
        .catch((err: unknown) => err);

      expect(failed).toBeInstanceOf(Error);
      // Read at once, as a command line ends on the rejection.
      expect([...(await owedOnDisk())]).toEqual([
        ['Account', [1, 2, 3].map((n) => owedOf(target, n))],
      ]);
    });

    it('keeps the lookup the pass could not set, of that record alone', async () => {
      const target = targetOrg();
      // A validation rule of the target refuses the second account's update.
      target.state.refuseUpdate = (record) => (record.Name === 'Account 2' ? 'locked' : undefined);

      const result = await runOf(target, 'run-1').execute(CONFIG);

      expect(result.objectResults[0].lookupsLeftOut).toEqual([
        expect.objectContaining({ records: 1, reason: 'notSet' }),
      ]);
      expect([...(await owedOnDisk())]).toEqual([['Account', [owedOf(target, 2)]]]);
    });

    it('keeps a lookup at a record of the same object its write could not set, and the next insert sets it', async () => {
      const target = targetOrg();
      const accounts: SyncConfig = { ...CONFIG, objects: [objectOf('Account', 0)] };
      const source = {
        Account: [
          { Id: fakeId('001', 1), Name: 'Account 1' },
          { Id: fakeId('001', 2), Name: 'Account 2', ParentId: fakeId('001', 1) },
          { Id: fakeId('001', 3), Name: 'Account 3', ParentId: fakeId('001', 1) },
        ],
      };
      const parents = () =>
        [...target.held.values()].map((row) => target.held.get(String(row.ParentId))?.Name ?? null);
      target.state.refuseUpdate = (record) => (record.Name === 'Account 2' ? 'locked' : undefined);

      const first = await runOf(target, 'run-1', source, {}, accounts).execute(accounts);

      expect(first.objectResults[0].lookupsLeftOut).toEqual([
        expect.objectContaining({ records: 1, fields: ['ParentId'], reason: 'notSet' }),
      ]);
      expect([...(await owedOnDisk(accounts))]).toEqual([
        [
          'Account',
          [
            {
              target: copyOf(target, 'Account 2'),
              field: 'ParentId',
              parent: fakeId('001', 1),
              source: fakeId('001', 2),
            },
          ],
        ],
      ]);

      // Left as already copied, its parent empty for good, and said a success.
      target.state.refuseUpdate = undefined;
      const second = await runOf(target, 'run-2', source, {}, accounts).execute(accounts);

      expect(parents()).toEqual([null, 'Account 1', 'Account 1']);
      expect(second.status).toBe('success');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 1, kept: [] });
      expect((await owedOnDisk(accounts)).size).toBe(0);
    });

    it('owes nothing once the pass has set every lookup', async () => {
      const target = targetOrg();

      await runOf(target, 'run-1').execute(CONFIG);

      expect(target.accounts().map(([, contact]) => contact)).toEqual([
        'Contact 1',
        'Contact 2',
        'Contact 3',
      ]);
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('keeps what the accounts are owed once a run ends, the cycle’s last object left out', async () => {
      // Contacts the target takes none of, left out as the gate let them be:
      // the cycle's pass never runs.
      const target = targetOrg();
      const describes: Record<string, TargetWriteFields> = {
        ...DESCRIBES,
        Contact: targetWriteFieldsOf({
          name: 'Contact',
          createable: false,
          updateable: false,
          fields: CONTACT_FIELDS,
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

      await runOf(target, 'run-1', sourceOrg(), {
        describeTargetFields: async (object) => describes[object],
        writeGate: {
          measure: async () => check,
          hold: async () => ({ check, answer: { go: true as const, asked: false } }),
        },
        countSource: async () => 3,
      }).execute(CONFIG);

      expect([...target.held.values()].some((row) => row.object === 'Contact')).toBe(false);
      expect([...(await owedOnDisk())]).toEqual([
        ['Account', [1, 2, 3].map((n) => owedOf(target, n))],
      ]);
    });

    it('owes nothing of a configuration that upserts: its next run writes the records again', async () => {
      const target = targetOrg();
      const config: SyncConfig = {
        ...CONFIG,
        id: 'cfg-upserts',
        objects: [objectOf('Account', 0, 'upsert'), objectOf('Contact', 1, 'upsert')],
      };
      const stop = new AbortController();
      target.state.created = (object) => {
        if (object === 'Contact') stop.abort();
      };

      await runOf(target, 'run-1', sourceOrg(), { signal: stop.signal }, config).execute(config);

      expect((await nodeSyncIdMap(dir).load(config.id, config)).size).toBe(6);
      expect((await owedOnDisk(config)).size).toBe(0);
    });
  });

  describe('the next run of the configuration', () => {
    it('gives the accounts a run stopped after the contacts left their contact, and owes them nothing more', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);

      const second = await runOf(target, 'run-2').execute(CONFIG);

      expect(second.objectResults.map((o) => [o.objectApiName, o.alreadyCopied])).toEqual([
        ['Account', 3],
        ['Contact', 3],
      ]);
      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Contact 2'],
        ['Account 3', 'Contact 3'],
      ]);
      expect((await owedOnDisk()).size).toBe(0);
      // And says it, on the accounts' result.
      expect(second.status).toBe('success');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 3,
        held: 0,
        kept: [],
        fields: [PRIMARY],
      });
      expect(second.objectResults[1].lookupsFromEarlierRuns).toBeUndefined();
      expect(second.objectResults[0].errors).toEqual([]);
    });

    it('gives the accounts their contact once it copies the contacts a failed read left out', async () => {
      const target = targetOrg();
      const failing = {
        ...sourceOrg(),
        get Contact(): Array<Record<string, unknown>> {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        },
      };
      await runOf(target, 'run-1', failing)
        .execute(CONFIG)
        .catch(() => undefined);

      const second = await runOf(target, 'run-2').execute(CONFIG);

      expect(
        second.objectResults.map((o) => [o.objectApiName, o.alreadyCopied, o.success]),
      ).toEqual([
        ['Account', 3, 0],
        ['Contact', undefined, 3],
      ]);
      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Contact 2'],
        ['Account 3', 'Contact 3'],
      ]);
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('leaves as it is a lookup set by hand between the two runs, and owes it no longer', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const other = fakeId('003', 777);
      target.held.set(other, { object: 'Contact', LastName: 'Set by hand' });
      target.held.set(copyOf(target, 'Account 3')!, {
        ...target.held.get(copyOf(target, 'Account 3')!),
        [PRIMARY]: other,
      });
      target.updated.length = 0;

      const second = await runOf(target, 'run-2').execute(CONFIG);

      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Contact 2'],
        ['Account 3', 'Set by hand'],
      ]);
      expect(second.status).toBe('success');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 2,
        held: 1,
        kept: [],
        fields: [PRIMARY],
      });
      // The update named the two empty ones alone.
      expect(target.updated.map((row) => row.Id)).toEqual([
        copyOf(target, 'Account 1'),
        copyOf(target, 'Account 2'),
      ]);
      expect((await owedOnDisk()).size).toBe(0);
    });

    it.each([
      ['the read and the update', 1],
      ['the read right before the update and the update itself', 2],
    ])(
      'leaves as it is a lookup set by hand between %s, and owes it no longer',
      async (_when, at) => {
        const target = targetOrg();
        await stoppedAfterTheContacts(target);
        const other = fakeId('003', 777);
        target.held.set(other, { object: 'Contact', LastName: 'Set by hand' });
        target.state.changedOn = new Map();
        const third = copyOf(target, 'Account 3')!;
        const kept: Array<Record<string, unknown>> = [];
        const backup: OverwriteBackup = {
          id: 'sync-run-2-backup',
          keep: async (_object, records) => void kept.push(...records),
        };
        let reads = 0;
        target.state.query = async (soql) => {
          const rows = await target.readRows(soql);
          // Once the run has read it empty, someone sets it.
          if (soql.includes(PRIMARY) && ++reads === at) {
            target.held.set(third, { ...target.held.get(third), [PRIMARY]: other });
            target.state.changedOn?.set(third, new Date().toISOString());
          }
          return rows;
        };

        const second = await runOf(target, 'run-2', sourceOrg(), {}, CONFIG, backup).execute(
          CONFIG,
        );

        expect(target.accounts()).toEqual([
          ['Account 1', 'Contact 1'],
          ['Account 2', 'Contact 2'],
          ['Account 3', 'Set by hand'],
        ]);
        expect(second.status).toBe('success');
        expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
          set: 2,
          held: 1,
          kept: [],
          fields: [PRIMARY],
        });
        // Not written over: a removal of the run has nothing of it to give back.
        const named = (await runs.get('run-2'))?.overwritten?.flatMap(({ ids }) => ids);
        expect(named).toEqual([copyOf(target, 'Account 1'), copyOf(target, 'Account 2')]);
        expect(kept.some((record) => PRIMARY in record && record[PRIMARY] !== null)).toBe(false);
        expect((await owedOnDisk()).size).toBe(0);
      },
    );

    it('keeps first the empty values it writes over, and names those records in its own file, for its removal to give them back', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const kept: Array<Record<string, unknown>> = [];
      const backup: OverwriteBackup = {
        id: 'sync-run-2-backup',
        keep: async (_object, records) => {
          kept.push(...records);
        },
      };

      await runOf(target, 'run-2', sourceOrg(), {}, CONFIG, backup).execute(CONFIG);

      const accounts = [1, 2, 3].map((n) => copyOf(target, `Account ${n}`));
      expect(kept).toEqual(accounts.map((Id) => ({ Id, [PRIMARY]: null })));
      expect((await runs.get('run-2'))?.overwritten).toEqual([
        { objectApiName: 'Account', backup: 'sync-run-2-backup', ids: accounts },
      ]);
    });

    it('sets nothing and keeps every lookup owed when the target cannot be read', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const owedBefore = await owedOnDisk();
      target.state.query = async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      };

      const second = await runOf(target, 'run-2').execute(CONFIG);

      expect(target.accounts().map(([, contact]) => contact)).toEqual([null, null, null]);
      expect(await owedOnDisk()).toEqual(owedBefore);
      // Said, and the run did not finish what it owed.
      expect(second.status).toBe('partial');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 0,
        held: 0,
        kept: [
          {
            records: 3,
            reason: 'unread',
            refusal: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
          },
        ],
        fields: [PRIMARY],
      });
    });

    it('sets nothing and keeps every lookup owed when the run is stopped during the read', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const owedBefore = await owedOnDisk();
      const stop = new AbortController();
      const rows = target.rows;
      target.state.query = async (soql) => {
        // Answered, but the run was stopped meanwhile: what it read is not set.
        const answered = await (async () => {
          target.state.query = undefined;
          return rows(soql);
        })();
        stop.abort();
        return answered;
      };

      const second = await runOf(target, 'run-2', sourceOrg(), { signal: stop.signal }).execute(
        CONFIG,
      );

      expect(target.accounts().map(([, contact]) => contact)).toEqual([null, null, null]);
      expect(await owedOnDisk()).toEqual(owedBefore);
      expect(second.objectResults[0].lookupsFromEarlierRuns?.kept).toEqual([
        { records: 3, reason: 'notReached' },
      ]);
    });

    it('says the lookups owed kept as it fails before it gets to them', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      // The contacts' ids read, their records not.
      const querySource = async (_org: string, objectConfig: SyncObjectConfig) => {
        if (objectConfig.objectApiName === 'Contact') {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        }
        return sourceOrg()[objectConfig.objectApiName];
      };

      const failed = await runOf(target, 'run-2', sourceOrg(), { querySource })
        .execute(CONFIG)
        .catch((err: unknown) => err);

      expect(failed).toBeInstanceOf(SyncRunFailure);
      expect((failed as SyncRunFailure).result.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 0,
        held: 0,
        kept: [{ records: 3, reason: 'notReached' }],
        fields: [PRIMARY],
      });
      expect((await owedOnDisk()).get('Account')).toHaveLength(3);
    });

    it('says apart a record the read did not return, gone or hidden, and owes it no longer', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const unseen = copyOf(target, 'Account 2')!;
      const rows = target.rows;
      // A record the user the run reads as cannot see, or a read that came back short.
      target.state.query = async (soql) => {
        target.state.query = undefined;
        const answered = await rows(soql);
        target.state.query = async (again) => rows(again);
        return answered.filter((row) => row.Id !== unseen);
      };

      const second = await runOf(target, 'run-2').execute(CONFIG);

      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', null],
        ['Account 3', 'Contact 3'],
      ]);
      // No read returns it: a run partial for it would be partial for good.
      expect((await owedOnDisk()).size).toBe(0);
      expect(second.status).toBe('success');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 2,
        held: 0,
        gone: 1,
        kept: [],
        fields: [PRIMARY],
      });
    });

    it('owes no longer the lookup of a copy gone from the target that the source no longer reads, and the run after says nothing of it', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      // Account 1's copy deleted by hand, and account 1 out of the source's read.
      target.held.delete(copyOf(target, 'Account 1')!);
      const source = sourceOrg();
      source.Account = source.Account.slice(1);

      const second = await runOf(target, 'run-2', source).execute(CONFIG);
      const third = await runOf(target, 'run-3', source).execute(CONFIG);

      expect(second.status).toBe('success');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 2, gone: 1 });
      expect(third.status).toBe('success');
      expect(third.objectResults[0].lookupsFromEarlierRuns).toBeUndefined();
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('keeps owed the lookup whose update the target refused, and the one whose contact it has no copy of', async () => {
      const target = targetOrg();
      const failing = {
        ...sourceOrg(),
        get Contact(): Array<Record<string, unknown>> {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        },
      };
      await runOf(target, 'run-1', failing)
        .execute(CONFIG)
        .catch(() => undefined);
      target.state.refuseUpdate = (record) => (record.Name === 'Account 1' ? 'locked' : undefined);
      // The source no longer reads contact 3: no run copies it.
      const source = sourceOrg();
      source.Contact = source.Contact.slice(0, 2);

      const second = await runOf(target, 'run-2', source).execute(CONFIG);

      expect(target.accounts()).toEqual([
        ['Account 1', null],
        ['Account 2', 'Contact 2'],
        ['Account 3', null],
      ]);
      expect([...(await owedOnDisk())]).toEqual([
        ['Account', [owedOf(target, 1), owedOf(target, 3)]],
      ]);
      expect(second.status).toBe('partial');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 1,
        held: 0,
        kept: [
          { records: 1, reason: 'parentNotCopied' },
          { records: 1, reason: 'notSet', refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: locked' },
        ],
        fields: [PRIMARY],
      });

      // The ways out its lines name: the rule lifted, and account 3's contact
      // set by hand, which the next run leaves as it is and owes no longer.
      target.state.refuseUpdate = undefined;
      const other = fakeId('003', 777);
      target.held.set(other, { object: 'Contact', LastName: 'Set by hand' });
      target.held.set(copyOf(target, 'Account 3')!, {
        ...target.held.get(copyOf(target, 'Account 3')!),
        [PRIMARY]: other,
      });
      const third = await runOf(target, 'run-3', source).execute(CONFIG);

      expect(third.status).toBe('success');
      expect(third.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 1,
        held: 1,
        kept: [],
        fields: [PRIMARY],
      });
      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Contact 2'],
        ['Account 3', 'Set by hand'],
      ]);
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('writes nothing it read before a pause asked during its update, a value set by hand meanwhile kept', async () => {
      // An update a record a call: the pause, asked as the first call
      // answers, holds the next one; account 3's contact is set by hand.
      const target = targetOrg();
      const config: SyncConfig = {
        ...CONFIG,
        objects: [{ ...objectOf('Account', 0), batchSize: 1 }, objectOf('Contact', 1)],
      };
      const stop = new AbortController();
      target.state.created = (object) => {
        if (object === 'Contact') stop.abort();
      };
      await runOf(target, 'run-1', sourceOrg(), { signal: stop.signal }, config).execute(config);
      target.state.created = undefined;
      const pauseGate = new PauseGate();
      target.state.query = boundedReads(target);
      const other = fakeId('003', 777);
      target.held.set(other, { object: 'Contact', LastName: 'Set by hand' });
      let asked = false;
      target.state.refuseUpdate = (record) => {
        if (record.Name !== 'Account 1' || asked) return undefined;
        asked = true;
        pauseGate.pause();
        setTimeout(() => {
          const third = copyOf(target, 'Account 3')!;
          target.held.set(third, { ...target.held.get(third), [PRIMARY]: other });
          pauseGate.resume();
        }, 50);
        return undefined;
      };

      const second = await runOf(target, 'run-2', sourceOrg(), { pauseGate }, config).execute(
        config,
      );

      expect(asked).toBe(true);
      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Contact 2'],
        ['Account 3', 'Set by hand'],
      ]);
      expect(second.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 2, held: 1 });
    });

    it('reads a slice again when a pause was asked while it read, and keeps a value set by hand meanwhile', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const pauseGate = new PauseGate();
      const other = fakeId('003', 777);
      target.held.set(other, { object: 'Contact', LastName: 'Set by hand' });
      const rows = boundedReads(target);
      target.state.query = async (soql) => {
        target.state.query = rows;
        // Read as it stood, then paused, and account 2's contact set by hand.
        const answered = await rows(soql);
        pauseGate.pause();
        setTimeout(() => {
          const second = copyOf(target, 'Account 2')!;
          target.held.set(second, { ...target.held.get(second), [PRIMARY]: other });
          pauseGate.resume();
        }, 50);
        return answered;
      };

      const second = await runOf(target, 'run-2', sourceOrg(), { pauseGate }).execute(CONFIG);

      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Set by hand'],
        ['Account 3', 'Contact 3'],
      ]);
      expect(second.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 2, held: 1 });
    });

    it('owes again the lookups it set once its removal gives them back empty, and the run after sets them again', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const kept: Array<Record<string, unknown>> = [];
      const backup: OverwriteBackup = {
        id: 'sync-run-2-backup',
        keep: async (_object, records) => {
          kept.push(...records);
        },
      };
      await runOf(target, 'run-2', sourceOrg(), {}, CONFIG, backup).execute(CONFIG);
      expect((await owedOnDisk()).size).toBe(0);

      // The target as run 2 left it, in the removal's org, and run 2's file:
      // account 2 changed since by someone else, which the removal keeps.
      const org = new MemoryRestoreOrg();
      const changed = copyOf(target, 'Account 2');
      for (const [id, row] of target.held) {
        if (row.object !== 'Account') continue;
        const later = id === changed ? new Date(Date.now() + 60_000).toISOString() : undefined;
        org.add('Account', { Id: id, [PRIMARY]: row[PRIMARY] }, later);
      }
      const run2 = await runs.get('run-2');
      expect(run2?.overwritten).toEqual([
        { objectApiName: 'Account', backup: 'sync-run-2-backup', ids: expect.any(Array) },
      ]);
      const backups: BackupReader = {
        batches: async (operationId, objectApiName) =>
          operationId === 'sync-run-2-backup' && objectApiName === 'Account'
            ? {
                async *[Symbol.asyncIterator]() {
                  yield kept;
                },
              }
            : null,
      };
      let state: SyncRunRemovalState = {};
      const { result, notes } = await removeSyncRun({
        run: run2!,
        org,
        includeChanged: false,
        store: {
          updateRemoval: async (_runId, change) => {
            state = change(state);
          },
        },
        backups,
        links: runs.idMap(),
      });

      expect(result.restored).toEqual([
        expect.objectContaining({ objectApiName: 'Account', restored: 2 }),
      ]);
      expect(org.all('Account').map((row) => (row[PRIMARY] === null ? null : 'set'))).toEqual([
        null,
        'set',
        null,
      ]);
      // Owed again: what it gave back, never the record it kept.
      expect(notes).toContain(
        '2 lookup(s) the run had set, which an earlier run of the configuration left owed, are ' +
          'given back empty and owed again: the next run sets them.',
      );
      expect([...(await owedOnDisk())]).toEqual([
        ['Account', [1, 3].map((n) => owedOf(target, n))],
      ]);

      // The target as the removal left it: what the org holds now.
      for (const row of org.all('Account')) {
        const id = String(row.Id);
        target.held.set(id, { ...target.held.get(id), [PRIMARY]: row[PRIMARY] ?? null });
      }
      const third = await runOf(target, 'run-3').execute(CONFIG);

      expect(third.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 2, held: 0 });
      expect(target.accounts().map(([, contact]) => contact)).toEqual([
        'Contact 1',
        'Contact 2',
        'Contact 3',
      ]);
    });

    /** The target's update, `refused` answering a call instead when it gives an answer. */
    const refusingUpdates = (
      target: ReturnType<typeof targetOrg>,
      refused: (batch: Array<Record<string, unknown>>) => unknown[] | undefined,
    ): number[] => {
      const sizes: number[] = [];
      const connection = target.connection as unknown as {
        sobject: (object: string) => Record<string, unknown>;
      };
      const sobject = connection.sobject.bind(connection);
      connection.sobject = (object: string) => {
        const api = sobject(object) as {
          update: (batch: Array<Record<string, unknown>>) => Promise<unknown[]>;
        };
        return {
          ...api,
          update: async (batch: Array<Record<string, unknown>>) => {
            sizes.push(batch.length);
            return refused(batch) ?? api.update(batch);
          },
        };
      };
      return sizes;
    };

    it('never sends again a row the target could not lock, keeps it owed with why, and the run after reads it before it sets it', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const third = copyOf(target, 'Account 3')!;
      let locked = false;
      const sizes = refusingUpdates(target, (batch) => {
        if (locked) return undefined;
        locked = true;
        return batch.map((row) =>
          row.Id === third
            ? {
                success: false,
                errors: [
                  {
                    statusCode: 'UNABLE_TO_LOCK_ROW',
                    message: 'unable to obtain exclusive access to this record',
                  },
                ],
              }
            : (() => {
                const id = String(row.Id);
                target.held.set(id, { ...target.held.get(id), ...row });
                return { id, success: true, errors: [] };
              })(),
        );
      });

      const second = await runOf(target, 'run-2').execute(CONFIG);

      // Sent once: never again after the lock, whatever was set meanwhile.
      expect(sizes).toEqual([3]);
      expect(target.accounts()).toEqual([
        ['Account 1', 'Contact 1'],
        ['Account 2', 'Contact 2'],
        ['Account 3', null],
      ]);
      expect(second.status).toBe('partial');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 2,
        held: 0,
        kept: [
          {
            records: 1,
            reason: 'notSet',
            refusal: 'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access to this record',
          },
        ],
        fields: [PRIMARY],
      });

      // Set by hand meanwhile: the run after reads it, and leaves it.
      const other = fakeId('003', 777);
      target.held.set(other, { object: 'Contact', LastName: 'Set by hand' });
      target.held.set(third, { ...target.held.get(third), [PRIMARY]: other });
      const third3 = await runOf(target, 'run-3').execute(CONFIG);

      expect(sizes).toEqual([3]);
      expect(third3.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 0, held: 1 });
      expect(target.accounts()[2]).toEqual(['Account 3', 'Set by hand']);
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('never sends again smaller a call refused for a limit of the target’s automation, and keeps it owed with why', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      let limited = false;
      const sizes = refusingUpdates(target, (batch) => {
        if (limited) return undefined;
        limited = true;
        return batch.map(() => ({
          success: false,
          errors: [
            {
              statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
              message:
                'AccountTrigger: execution of AfterUpdate caused by: System.LimitException: ' +
                'Too many SOQL queries: 101 Trigger.AccountTrigger: line 4, column 1',
            },
          ],
        }));
      });

      const second = await runOf(target, 'run-2').execute(CONFIG);

      expect(sizes).toEqual([3]);
      expect(target.accounts().map(([, contact]) => contact)).toEqual([null, null, null]);
      expect(second.status).toBe('partial');
      expect(second.objectResults[0].lookupsFromEarlierRuns?.kept).toEqual([
        {
          records: 3,
          reason: 'limit',
          refusal: expect.stringContaining('System.LimitException: Too many SOQL queries'),
        },
      ]);
      expect((await owedOnDisk()).get('Account')).toHaveLength(3);
    });

    it('says a limit of the rows it refused, and a rule of the row it refused, of one call', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const first = copyOf(target, 'Account 1')!;
      refusingUpdates(target, (batch) =>
        batch.map((row) => ({
          success: false,
          errors: [
            row.Id === first
              ? { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'locked' }
              : {
                  statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
                  message:
                    'AccountTrigger: execution of AfterUpdate caused by: System.LimitException: ' +
                    'Too many SOQL queries: 101 Trigger.AccountTrigger: line 4, column 1',
                },
          ],
        })),
      );

      const second = await runOf(target, 'run-2').execute(CONFIG);

      // All three were said refused by the rule, whose fix sets none of the two.
      expect(second.objectResults[0].lookupsFromEarlierRuns?.kept).toEqual([
        { records: 2, reason: 'limit', refusal: expect.stringContaining('System.LimitException') },
        {
          records: 1,
          reason: 'notSet',
          refusal: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: locked',
        },
      ]);
    });

    it('names the way out of a slice the target’s automation refuses at every run for a limit, and it works: a smaller batch size', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      // A trigger that takes one row a call, and refuses any call of more.
      const limited = () => ({
        success: false,
        errors: [
          {
            statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
            message:
              'AccountTrigger: execution of AfterUpdate caused by: System.LimitException: ' +
              'Too many SOQL queries: 101 Trigger.AccountTrigger: line 4, column 1',
          },
        ],
      });
      const sizes = refusingUpdates(target, (batch) =>
        batch.length > 1 ? batch.map(limited) : undefined,
      );

      const second = await runOf(target, 'run-2').execute(CONFIG);
      const third = await runOf(target, 'run-3').execute(CONFIG);

      expect([second.status, third.status]).toEqual(['partial', 'partial']);
      expect(third.objectResults[0].lookupsFromEarlierRuns?.kept).toEqual([
        expect.objectContaining({ records: 3, reason: 'limit' }),
      ]);
      expect(owedLookupsLines(third.objectResults[0].lookupsFromEarlierRuns)).toEqual([
        expect.stringContaining(
          "lower the object's batch size, and the next run sets it a smaller call at a time",
        ),
      ]);

      // Its way out: the accounts' batch size lowered, a record a call.
      const smaller: SyncConfig = {
        ...CONFIG,
        objects: [{ ...objectOf('Account', 0), batchSize: 1 }, objectOf('Contact', 1)],
      };
      const fourth = await runOf(target, 'run-4', sourceOrg(), {}, smaller).execute(smaller);

      expect(sizes).toEqual([3, 3, 1, 1, 1]);
      expect(fourth.status).toBe('success');
      expect(fourth.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 3, kept: [] });
      expect(target.accounts().map(([, contact]) => contact)).toEqual([
        'Contact 1',
        'Contact 2',
        'Contact 3',
      ]);
    });

    it('says apart, with the org’s words, a lookup at a copy in the recycle bin, which the org refuses as deleted', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      // Contact 1's copy deleted by hand, to the recycle bin; contact 1 out of the source's read.
      const contact = [...target.held].find(
        ([, row]) => row.object === 'Contact' && row.LastName === 'Contact 1',
      )![0];
      target.trash(contact);
      const source = sourceOrg();
      source.Contact = source.Contact.slice(1);

      const second = await runOf(target, 'run-2', source).execute(CONFIG);
      const third = await runOf(target, 'run-3', source).execute(CONFIG);

      for (const run of [second, third]) {
        expect(run.status).toBe('success');
        expect(run.objectResults[0].lookupsFromEarlierRuns?.kept).toEqual([
          { records: 1, reason: 'notInTarget', refusal: 'ENTITY_IS_DELETED: entity is deleted' },
        ]);
      }

      // Its way out: the lookup set by hand, left as it is and owed no longer.
      const other = fakeId('003', 777);
      target.held.set(other, { object: 'Contact', LastName: 'Set by hand' });
      const account = copyOf(target, 'Account 1')!;
      target.held.set(account, { ...target.held.get(account), [PRIMARY]: other });
      const fourth = await runOf(target, 'run-4', source).execute(CONFIG);

      expect(fourth.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ held: 1, kept: [] });
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('says apart, not partial, a lookup at a copy gone from the target, and its way out: the copy made again, or set by hand', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      // Contact 1's copy deleted by hand, and contact 1 out of the source's read.
      const contact = [...target.held].find(
        ([, row]) => row.object === 'Contact' && row.LastName === 'Contact 1',
      )![0];
      target.held.delete(contact);
      const source = sourceOrg();
      source.Contact = source.Contact.slice(1);

      const second = await runOf(target, 'run-2', source).execute(CONFIG);

      expect(second.status).toBe('success');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 2,
        held: 0,
        kept: [
          {
            records: 1,
            reason: 'notInTarget',
            refusal: 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id',
          },
        ],
        fields: [PRIMARY],
      });
      expect([...(await owedOnDisk())]).toEqual([['Account', [owedOf(target, 1)]]]);

      // Contact 1 read again: the run copies it, and sets the lookup at its copy.
      const third = await runOf(target, 'run-3').execute(CONFIG);

      expect(third.status).toBe('success');
      expect(third.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 1, kept: [] });
      expect(target.accounts().map(([, contact]) => contact)).toEqual([
        'Contact 1',
        'Contact 2',
        'Contact 3',
      ]);
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('ends cancelled, never a success, when stopped while it sets the lookups owed', async () => {
      const target = targetOrg();
      const config: SyncConfig = {
        ...CONFIG,
        objects: [{ ...objectOf('Account', 0), batchSize: 1 }, objectOf('Contact', 1)],
      };
      const first = new AbortController();
      target.state.created = (object) => {
        if (object === 'Contact') first.abort();
      };
      await runOf(target, 'run-1', sourceOrg(), { signal: first.signal }, config).execute(config);
      target.state.created = undefined;
      const stop = new AbortController();
      target.state.refuseUpdate = (record) => {
        if (record.Name === 'Account 1') stop.abort();
        return undefined;
      };

      const second = await runOf(
        target,
        'run-2',
        sourceOrg(),
        { signal: stop.signal },
        config,
      ).execute(config);

      expect(second.cancelled).toBe(true);
      expect(second.status).not.toBe('success');
      expect(second.error).toBe(
        'Cancelled while the lookups earlier runs left owed were set: those not set stay owed.',
      );
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 1,
        held: 0,
        kept: [{ records: 2, reason: 'notReached' }],
        fields: [PRIMARY],
      });
      expect((await owedOnDisk(config)).get('Account')).toHaveLength(2);
    });

    it('ends partial in its file’s words, never a success nor cancelled, when the file refuses the line of the update that sets them', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const before = target.updated.length;
      // A contact the source gained: the run writes, and its file is begun.
      const source = sourceOrg();
      source.Contact.push({
        Id: fakeId('003', 4),
        LastName: 'Contact 4',
        [KEY]: 'C-4',
        AccountId: fakeId('001', 1),
      });
      // A folder stands where the file was once the contact is in.
      const file = runs.pathOf('run-2');
      target.state.created = () => {
        rmSync(file, { force: true });
        mkdirSync(file);
      };

      const second = await runOf(target, 'run-2', source).execute(CONFIG);

      expect(second.status).toBe('partial');
      expect(second.cancelled).toBeUndefined();
      expect(second.error).toMatch(
        /^The run's file could not take the line of a call \(E\w+.*\): the call was not sent, nor any after it, and the run stopped there\.$/,
      );
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 0,
        held: 0,
        kept: [{ records: 3, reason: 'notReached' }],
        fields: [PRIMARY],
      });
      // Nothing sent past the line, and every lookup owed still.
      expect(target.updated).toHaveLength(before);
      expect((await owedOnDisk()).get('Account')).toHaveLength(3);
    });

    it('ends as it went when the stop came once every lookup owed was set', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const stop = new AbortController();
      target.state.refuseUpdate = (record) => {
        if (record.Name === 'Account 3') stop.abort();
        return undefined;
      };

      const second = await runOf(target, 'run-2', sourceOrg(), { signal: stop.signal }).execute(
        CONFIG,
      );

      // Said cancelled, "those not set stay owed", with none left to set.
      expect(second.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 3, kept: [] });
      expect(second.cancelled).toBeUndefined();
      expect(second.status).toBe('success');
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('says on the accounts’ result the payments its pairs would not keep', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      const base = savedConfigIdMap(runs.idMap(), () => true);
      const idMap = {
        ...base,
        settleOwed: async () => {
          throw new Error('EACCES: permission denied');
        },
      };

      const second = await runOf(target, 'run-2', sourceOrg(), { idMap }).execute(CONFIG);

      expect(target.accounts().map(([, contact]) => contact)).toEqual([
        'Contact 1',
        'Contact 2',
        'Contact 3',
      ]);
      expect(second.objectResults[0].errors).toEqual([
        'The lookups owed that this run set, found set or found gone could not all be kept ' +
          'as paid (EACCES: permission denied): the next run reads them again and leaves them ' +
          'as they are.',
      ]);
      // Still owed on disk: the next run finds them set, and leaves them.
      expect((await owedOnDisk()).get('Account')).toHaveLength(3);
      const third = await runOf(target, 'run-3').execute(CONFIG);
      expect(third.objectResults[0].lookupsFromEarlierRuns).toMatchObject({ set: 0, held: 3 });
      expect((await owedOnDisk()).size).toBe(0);
    });

    it('reads nothing of a copy deleted since, which the run copies again, and owes nothing of it', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      // Account 1's copy deleted in the target by hand: the next run copies it again.
      const gone = copyOf(target, 'Account 1')!;
      target.held.delete(gone);
      const queries: string[] = [];
      const rows = target.rows;
      target.state.query = async (soql) => {
        queries.push(soql);
        target.state.query = undefined;
        const answered = await rows(soql);
        target.state.query = async (again) => {
          queries.push(again);
          return rows(again);
        };
        return answered;
      };

      const second = await runOf(target, 'run-2').execute(CONFIG);

      expect(second.objectResults[0]).toMatchObject({ success: 1, alreadyCopied: 2 });
      expect(target.accounts()).toEqual([
        ['Account 2', 'Contact 2'],
        ['Account 3', 'Contact 3'],
        ['Account 1', 'Contact 1'],
      ]);
      expect(queries).toHaveLength(1);
      expect(queries[0]).not.toContain(gone.slice(0, 15));
      expect((await owedOnDisk()).size).toBe(0);
    });
  });

  describe('what the write gate of the next run counts', () => {
    const measures: SyncWriteMeasures = {
      readStorage: async () => ({ maxMB: 500, remainingMB: 500 }),
      readApiBudget: async () => ({ max: 15_000, remaining: 14_000 }),
      readAutomation: async () => ({
        objectsRead: [],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 1,
      }),
      readLimits: async () => ({}),
      readDeliverability: async () => ({ reading: { level: 'withheld' }, requests: 2 }),
      emails: { target: 'TARGET', accepted: false },
      confirmAboveRecords: 2,
    };
    /** A run held to a gate that asks past two records, `confirm` answering its question. */
    const gated = (confirm = vi.fn(async (_question: unknown) => 'declined' as const)) => ({
      confirm,
      deps: {
        countSource: async () => 3,
        writeGate: syncWriteGate(measures, {
          policy: 'ask',
          org: 'TARGET',
          orgTier: 'development',
          confirm,
        }),
      },
    });

    it('asks about the lookups it sets of earlier runs, where it said 0 records and updated 3', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      target.updated.length = 0;
      const { confirm, deps } = gated();

      const run = runOf(target, 'run-2', sourceOrg(), deps).execute(CONFIG);

      await expect(run).rejects.toMatchObject({ code: 'SYNC_WRITE_DECLINED' });
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          objects: [{ objectApiName: 'Account', rows: 3 }],
          total: 3,
          owedLookups: 3,
          alreadyCopied: 6,
        }),
      );
      expect(target.updated).toEqual([]);
    });

    it('counts those whose contact the run is about to copy, and none that hold a value by now', async () => {
      const target = targetOrg();
      const failing = {
        ...sourceOrg(),
        get Contact(): Array<Record<string, unknown>> {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        },
      };
      await runOf(target, 'run-1', failing)
        .execute(CONFIG)
        .catch(() => undefined);
      target.held.set(fakeId('003', 777), { object: 'Contact', LastName: 'Set by hand' });
      const byHand = copyOf(target, 'Account 3')!;
      target.held.set(byHand, { ...target.held.get(byHand)!, [PRIMARY]: fakeId('003', 777) });
      const { confirm, deps } = gated();

      const { writeCheck } = await runOf(target, 'run-2', sourceOrg(), deps).simulate(CONFIG);
      await runOf(target, 'run-2', sourceOrg(), deps)
        .execute(CONFIG)
        .catch(() => undefined);

      // Three contacts to create, and two of the three accounts to give theirs.
      const said = { total: 5, owedLookups: 2, alreadyCopied: 3 };
      expect(writeCheck).toMatchObject(said);
      expect(writeCheck).not.toHaveProperty('notWritten');
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining(said));
    });

    it('counts whole those it could not read, rather than none', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      target.state.query = async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      };

      const { writeCheck } = await runOf(target, 'run-2', sourceOrg(), gated().deps).simulate(
        CONFIG,
      );

      expect(writeCheck).toMatchObject({ owedLookups: 3, notWritten: 3 });
    });
  });

  describe('the dry run of the next run', () => {
    it('counts and says what a run would set, and what it would leave as it is, writing nothing', async () => {
      const target = targetOrg();
      await stoppedAfterTheContacts(target);
      target.held.set(fakeId('003', 777), { object: 'Contact', LastName: 'Set by hand' });
      target.held.set(copyOf(target, 'Account 3')!, {
        ...target.held.get(copyOf(target, 'Account 3')!),
        [PRIMARY]: fakeId('003', 777),
      });
      target.updated.length = 0;

      const simulation = await runOf(target, 'run-2').simulate(CONFIG);

      const accounts = simulation.objects.find((o) => o.objectApiName === 'Account');
      expect(accounts?.lookupsFromEarlierRuns).toEqual({
        set: 2,
        held: 1,
        kept: [],
        fields: [PRIMARY],
      });
      expect(accounts?.notes).toEqual(
        expect.arrayContaining([
          `2 record(s) an earlier run of this configuration left without ${PRIMARY}: a run would set it.`,
          `1 record(s) an earlier run of this configuration left without ${PRIMARY} hold a value by now: a run leaves it as it is.`,
        ]),
      );
      expect(target.updated).toEqual([]);
      expect((await owedOnDisk()).get('Account')).toHaveLength(3);
    });

    it('counts set the lookups at contacts the run would copy, and says those it cannot read', async () => {
      const target = targetOrg();
      const failing = {
        ...sourceOrg(),
        get Contact(): Array<Record<string, unknown>> {
          throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
        },
      };
      await runOf(target, 'run-1', failing)
        .execute(CONFIG)
        .catch(() => undefined);

      const would = await runOf(target, 'run-2').simulate(CONFIG);
      expect(would.objects[0].lookupsFromEarlierRuns).toEqual({
        set: 3,
        held: 0,
        kept: [],
        fields: [PRIMARY],
      });

      target.state.query = async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
      };
      const unread = await runOf(target, 'run-2').simulate(CONFIG);
      expect(unread.objects[0].lookupsFromEarlierRuns?.kept).toEqual([
        {
          records: 3,
          reason: 'unread',
          refusal: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
        },
      ]);
      expect(unread.objects[0].notes).toContain(
        `3 record(s) an earlier run of this configuration left without ${PRIMARY} would still ` +
          'lack it: it could not be read in the target (REQUEST_LIMIT_EXCEEDED: TotalRequests ' +
          'Limit exceeded.), so nothing was set; it stays owed until a run can read it.',
      );
    });
  });

  describe('of a configuration that upserts, or reads what changed', () => {
    /** The source's latest stamp, as the org answers it before each object is read. */
    const STAMP = '2026-12-13T09:00:00.000Z';

    /** Watermarks kept in memory, as a saved configuration keeps them. */
    function watermarks() {
      const kept = new Map<string, SyncWatermark>();
      const deltaStore: SyncDeltaStore = {
        load: () =>
          kept.size === 0
            ? { kind: 'none' }
            : { kind: 'stored', state: { version: 1, entries: [...kept.values()] } },
        record: (_configId, watermark) => {
          kept.set(watermark.objectApiName, watermark);
        },
      };
      const deltaReads = { latestModstamp: async () => STAMP } as unknown as SyncDeltaReads;
      return { kept, extra: { deltaStore, deltaReads } };
    }

    const upserts = (mode: SyncConfig['mode']): SyncConfig => ({
      ...CONFIG,
      id: `cfg-upsert-${mode}`,
      mode,
      objects: [objectOf('Account', 0, 'upsert'), objectOf('Contact', 1, 'upsert')],
    });

    it.each(['full', 'delta'] as const)(
      'sets them by itself once run again (%s): it writes the accounts again, and its pass gives them their contact',
      async (mode) => {
        const target = targetOrg();
        const config = upserts(mode);
        const { kept, extra } = watermarks();
        const stop = new AbortController();
        target.state.created = (object) => {
          if (object === 'Contact') stop.abort();
        };
        const first = await runOf(
          target,
          'run-1',
          sourceOrg(),
          { ...extra, signal: stop.signal },
          config,
        ).execute(config);
        target.state.created = undefined;
        expect(first.objectResults[0].lookupsLeftOut).toEqual([
          expect.objectContaining({ records: 3, reason: 'notReached' }),
        ]);
        // The accounts' watermark waits for their lookups; the contacts' moves.
        expect([...kept.keys()]).toEqual(mode === 'delta' ? ['Contact'] : []);

        const second = await runOf(target, 'run-2', sourceOrg(), extra, config).execute(config);

        expect(second.status).toBe('success');
        // Written again with the copy of its contact, which the pairs the
        // first run kept name: no pass is needed.
        expect(second.objectResults[0]).toMatchObject({
          objectApiName: 'Account',
          success: 3,
          upsertSplit: { created: 0, updated: 3 },
        });
        expect(second.objectResults[0].lookupsSetAfter).toBeUndefined();
        expect(second.objectResults[0].lookupsLeftOut).toBeUndefined();
        expect(target.accounts()).toEqual([
          ['Account 1', 'Contact 1'],
          ['Account 2', 'Contact 2'],
          ['Account 3', 'Contact 3'],
        ]);
      },
    );
  });
});
