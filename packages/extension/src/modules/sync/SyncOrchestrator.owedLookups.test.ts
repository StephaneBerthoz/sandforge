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
import { mkdtempSync, rmSync } from 'node:fs';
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
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';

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
 * The target, as a jsforce connection takes the writer's calls: each create
 * held, a lookup at a record it does not hold refused, an update of a record
 * it holds applied; and its rows, as a statement over it reads them, every
 * field it does not hold a value of read `null`, as the org answers it.
 */
function targetOrg() {
  const held = new Map<string, Record<string, unknown>>();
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
  } = {};
  const refusesALookup = (record: Record<string, unknown>): boolean =>
    ['AccountId', PRIMARY].some((field) => {
      const value = record[field];
      return typeof value === 'string' && !held.has(value);
    });
  const connection = {
    sobject: (object: string) => ({
      create: async (batch: Array<Record<string, unknown>>) => {
        const answered = batch.map((record) => {
          if (refusesALookup(record)) return { success: false, errors: [CROSS_REFERENCE] };
          const id = fakeId(object === 'Account' ? '001' : '003', next++);
          held.set(id, { ...record, object });
          return { id, success: true, errors: [] };
        });
        state.created?.(object);
        return answered;
      },
      upsert: async (batch: Array<Record<string, unknown>>, key: string) => {
        const answered = batch.map((record) => {
          if (refusesALookup(record)) return { success: false, errors: [CROSS_REFERENCE] };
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
      update: async (batch: Array<Record<string, unknown>>) =>
        batch.map((record) => {
          updated.push(record);
          const id = String(record.Id);
          const known = held.get(id);
          if (!known) {
            return {
              success: false,
              errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted' }],
            };
          }
          if (refusesALookup(record)) return { success: false, errors: [CROSS_REFERENCE] };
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
  const rows = async (soql: string): Promise<Array<Record<string, unknown>>> => {
    if (state.query) return state.query(soql);
    const statement = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.+)\)$/.exec(soql);
    if (!statement) throw new Error(`MALFORMED_QUERY: ${soql}`);
    const [, list, object, ids] = statement;
    const fields = list.split(',').map((field) => field.trim());
    const known = new Set(['Id', ...(DESCRIBES[object]?.fields ?? []).map((field) => field.name)]);
    const unknown = fields.find((field) => !known.has(field));
    if (unknown !== undefined) {
      throw new Error(`INVALID_FIELD: No such column '${unknown}' on entity '${object}'.`);
    }
    const asked = new Set(ids.split(',').map((id) => id.trim().slice(1, 16)));
    return [...held]
      .filter(([id, record]) => record.object === object && asked.has(id.slice(0, 15)))
      .map(([id, record]) =>
        Object.fromEntries(
          fields.map((field) => [field, field === 'Id' ? id : (record[field] ?? null)]),
        ),
      );
  };
  /** Each account of the target, by name, with the name of the contact it names. */
  const accounts = (): Array<[unknown, unknown]> =>
    [...held.values()]
      .filter((record) => record.object === 'Account')
      .map((record) => [record.Name, held.get(record[PRIMARY] as string)?.LastName ?? null]);
  return { held, updated, connection, find, rows, state, accounts };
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
        update: (object, records, size) => writer.update(object, records, size),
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

      await stoppedAfterTheContacts(target);

      expect([...(await owedOnDisk())]).toEqual([
        ['Account', [1, 2, 3].map((n) => owedOf(target, n))],
      ]);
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

    it('sets only the records the read returned, and keeps owed the one it did not', async () => {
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
      expect([...(await owedOnDisk())]).toEqual([['Account', [owedOf(target, 2)]]]);
      expect(second.status).toBe('partial');
      expect(second.objectResults[0].lookupsFromEarlierRuns).toEqual({
        set: 2,
        held: 0,
        kept: [{ records: 1, reason: 'unread' }],
        fields: [PRIMARY],
      });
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
        'The lookups owed that this run set, or found set, could not all be kept as paid ' +
          '(EACCES: permission denied): the next run reads them again and leaves them as they are.',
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
          'Limit exceeded.), so nothing was set; the next run reads it again.',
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
