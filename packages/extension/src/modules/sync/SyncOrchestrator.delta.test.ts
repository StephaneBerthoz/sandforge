/**
 * Delta runs through the real orchestrator, mapping, transforms, DataSync and
 * config store, against two in-memory orgs: a source whose records carry the
 * `SystemModstamp` the org stamps and a recycle bin, and a target that
 * upserts by External ID and deletes by Id.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import { SyncOrchestrator, type SourceRead } from './SyncOrchestrator';
import { DataSync, type OperationOutcome } from './DataSync';
import { FieldMappingService } from './FieldMapping';
import { TransformPipeline } from './TransformPipeline';
import { ConflictResolver } from './ConflictResolver';
import { SyncConfigStore } from './SyncConfigStore';
import { WriteCancelledError } from './WriteCancelledError';
import { targetWriteFieldsOf } from './targetWriteFields';
import type { SyncDeltaReads, SyncDeltaStore } from './SyncDelta';
import type { OrganizationIds } from './replacedOrgs';
import { fakeId } from '../../test/sampleSource';
import type { ConfigStore } from '../../core/storage/ConfigStore';

type Row = Record<string, unknown>;

/** A source record as the org holds it. */
interface SourceRecord {
  Id: string;
  Name: string;
  Ext_Id__c: string | null;
  Type?: string;
  SystemModstamp: string;
  IsDeleted?: boolean;
}

/** The two orgs, and what was asked of them. */
class OrgPair {
  source: SourceRecord[] = [];
  /** Target records by Id. */
  target = new Map<string, Row>();
  /** Every source read, with the bound it was asked from. */
  reads: Array<string | undefined> = [];
  /** The order the delta asks and reads came in. */
  calls: string[] = [];
  /** Target deletes refused, by Id. */
  refuseDelete = new Set<string>();
  /** Target upserts refused, by key. */
  refuseUpsert = new Set<string>();
  private nextId = 1;

  /** Set when a read is to be reported cut short by a bound. */
  cutReads = false;
  /** Set when the source refuses a SystemModstamp query. */
  noModstamp = false;
  /** Set when the recycle bin read fails. */
  recycleBinFails = false;
  /** What the source was asked to count under, and whether it refuses to. */
  counted: string[] = [];
  countFails = false;
  /** Set when the target does not say whether it holds a record of the object. */
  targetSilent = false;
  /** The Organization Id each org answers, asked by a run that reads watermarks. */
  organizations: OrganizationIds = {};
  /** The source's time when asked, `refused` for a source that will not say it; unset, it is never asked. */
  serverNow?: string;

  stamp(id: string, at: string, changes: Partial<SourceRecord> = {}): void {
    const record = this.source.find((r) => r.Id === id);
    if (!record) throw new Error(`no source record ${id}`);
    Object.assign(record, changes, { SystemModstamp: at });
  }

  live(): SourceRecord[] {
    return this.source.filter((r) => !r.IsDeleted);
  }

  targetByKey(key: string): Row[] {
    return [...this.target.values()].filter((r) => r.Ext_Id__c === key);
  }

  querySource = vi.fn(async (_org: string, oc: SyncObjectConfig, read?: SourceRead) => {
    this.calls.push('read');
    this.reads.push(read?.changedSince);
    if (this.cutReads) read?.onBoundReached?.(false);
    return this.live()
      .filter((r) => (oc.where ? r.Type === /'(.*)'/.exec(oc.where)?.[1] : true))
      .filter((r) => !read?.changedSince || r.SystemModstamp > toIso(read.changedSince))
      .map((r) => ({ attributes: { type: 'Account' }, ...r }) as Row);
  });

  deltaReads: SyncDeltaReads = {
    organizationIds: vi.fn(async () => this.organizations),
    serverTime: vi.fn(async () => {
      if (this.serverNow !== undefined) this.calls.push('time');
      if (this.serverNow === undefined || this.serverNow === 'refused') {
        throw new Error('getServerTimestamp: refused');
      }
      return this.serverNow;
    }),
    latestModstamp: vi.fn(async () => {
      this.calls.push('stamp');
      if (this.noModstamp) throw new Error('No such column SystemModstamp');
      const stamps = this.live().map((r) => r.SystemModstamp);
      return stamps.length === 0 ? null : stamps.sort().at(-1)!;
    }),
    deletedRows: vi.fn(async (_o: string, _fields: readonly string[], where: string) => {
      this.calls.push('recycle bin');
      if (this.recycleBinFails) throw new Error('INVALID_QUERY_LOCATOR');
      const since = toIso(/SystemModstamp > (\S+)/.exec(where)![1]);
      return {
        records: this.source
          .filter((r) => r.IsDeleted && r.SystemModstamp > since)
          .map((r) => ({ ...r }) as Row),
        truncated: false,
      };
    }),
    heldInSource: vi.fn(async (_o: string, _f: string, values: readonly unknown[]) => {
      const wanted = values.map((v) => String(v).toLowerCase());
      return new Set(
        this.live()
          .map((r) => String(r.Ext_Id__c).toLowerCase())
          .filter((k) => wanted.includes(k)),
      );
    }),
    countInSource: vi.fn(async (_o: string, where: string) => {
      this.counted.push(where);
      if (this.countFails) throw new Error('QUERY_TIMEOUT');
      const upTo = toIso(/SystemModstamp <= (\S+)/.exec(where)![1]);
      const held = [...where.matchAll(/(\w+) != null/g)].map((found) => found[1]);
      return this.live().filter(
        (r) =>
          r.SystemModstamp <= upTo &&
          held.some((name) => (r as unknown as Row)[name] !== undefined),
      ).length;
    }),
    targetHoldsNone: vi.fn(async () => {
      if (this.targetSilent) throw new Error('INSUFFICIENT_ACCESS');
      return this.target.size === 0;
    }),
    targetIdsByKey: vi.fn(async (_o: string, field: string, keys: readonly unknown[]) => {
      const wanted = keys.map((k) => String(k).toLowerCase());
      const held = new Map<string, string[]>();
      for (const row of this.target.values()) {
        const key = String(row[field]).toLowerCase();
        if (wanted.includes(key)) held.set(key, [...(held.get(key) ?? []), String(row.Id)]);
      }
      return held;
    }),
  };

  dataSync(): DataSync {
    return new DataSync({
      insert: async () => {
        throw new Error('a delta configuration never inserts');
      },
      update: async () => {
        throw new Error('not used');
      },
      upsert: async (_object, keyField, records) =>
        records.map((record): OperationOutcome => {
          const key = String(record[keyField]);
          if (this.refuseUpsert.has(key)) {
            return { success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: refused'] };
          }
          const held = this.targetByKey(key)[0];
          // The source's envelope and its own Id are never the target's.
          const fields = Object.fromEntries(
            Object.entries(record).filter(([field]) => field !== 'attributes' && field !== 'Id'),
          );
          if (held) {
            Object.assign(held, fields);
            return { id: String(held.Id), success: true, errors: [], created: false };
          }
          const id = `001T${this.nextId++}`;
          this.target.set(id, { ...fields, Id: id });
          return { id, success: true, errors: [], created: true };
        }),
      delete: async (_object, ids) =>
        ids.map((id): OperationOutcome => {
          if (this.refuseDelete.has(id)) {
            return { id, success: false, errors: ['ENTITY_IS_LOCKED: locked'] };
          }
          this.target.delete(id);
          return { id, success: true, errors: [] };
        }),
    });
  }
}

/** A SOQL datetime (to the second) as the ISO string the records carry. */
function toIso(literal: string): string {
  return new Date(literal).toISOString();
}

/** A ConfigStore holding JSON copies in memory, as the file-backed one does. */
function memoryConfigStore(): ConfigStore {
  const data = new Map<string, { value: string; category: string }>();
  return {
    get: (key: string) => {
      const entry = data.get(key);
      return entry ? JSON.parse(entry.value) : undefined;
    },
    set: (key: string, value: unknown, category = 'general') => {
      data.set(key, { value: JSON.stringify(value), category });
    },
    delete: (key: string) => data.delete(key),
    has: (key: string) => data.has(key),
    getByCategory: (category: string) =>
      Object.fromEntries(
        [...data]
          .filter(([, e]) => e.category === category)
          .map(([k, e]) => [k, JSON.parse(e.value)]),
      ),
  } as unknown as ConfigStore;
}

function accountObject(overrides: Partial<SyncObjectConfig> = {}): SyncObjectConfig {
  return {
    objectApiName: 'Account',
    operation: 'upsert',
    externalIdField: 'Ext_Id__c',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: 200,
    insertOrder: 0,
    ...overrides,
  };
}

function deltaConfig(overrides: Partial<SyncConfig> = {}): SyncConfig {
  return {
    id: 'cfg-delta',
    name: 'delta',
    description: '',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'delta',
    objects: [accountObject()],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

/** The account as the target describes it, with no lookup at another. */
const ACCOUNT_IN_TARGET = targetWriteFieldsOf({
  name: 'Account',
  fields: ['Ext_Id__c', 'Name', 'Type'].map((name) => ({
    name,
    type: 'string',
    createable: true,
    updateable: true,
  })),
});

/** Source records stamped by the org at 09:00 on the day of the run. */
function seed(orgs: OrgPair): void {
  orgs.source = [
    { Id: '001S1', Name: 'Acme', Ext_Id__c: 'K-1', SystemModstamp: '2026-10-13T08:00:00.000Z' },
    { Id: '001S2', Name: 'Globex', Ext_Id__c: 'K-2', SystemModstamp: '2026-10-13T08:30:00.000Z' },
    { Id: '001S3', Name: 'Initech', Ext_Id__c: 'K-3', SystemModstamp: '2026-10-13T09:00:00.000Z' },
  ];
}

describe('SyncOrchestrator — delta runs', () => {
  let orgs: OrgPair;
  let store: SyncConfigStore;

  beforeEach(() => {
    orgs = new OrgPair();
    seed(orgs);
    store = new SyncConfigStore(memoryConfigStore());
    store.save(deltaConfig());
    // This machine's clock stands years away from the org's: nothing the run
    // records may come from it.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The store the handler gives a run: watermarks of saved configurations only. */
  function deltaStore(): SyncDeltaStore {
    return {
      load: (id) => (store.load(id) ? store.loadDelta(id) : null),
      record: (id, watermark) => store.recordWatermark(id, watermark),
      meetOrgs: (id, between, now) => store.deltaStore().meetOrgs?.(id, between, now),
      markEmptied: (...marked) => store.deltaStore().markEmptied?.(...marked),
    };
  }

  function orchestrator(extra: Partial<ConstructorParameters<typeof SyncOrchestrator>[0]> = {}) {
    return new SyncOrchestrator({
      dataSync: orgs.dataSync(),
      conflictResolver: new ConflictResolver(),
      fieldMapping: new FieldMappingService(),
      transformPipeline: new TransformPipeline(),
      querySource: orgs.querySource,
      queryTarget: vi.fn().mockResolvedValue([]),
      describeTargetFields: async () => ACCOUNT_IN_TARGET,
      deltaStore: deltaStore(),
      deltaReads: orgs.deltaReads,
      ...extra,
    });
  }

  function storedWatermark(): string | undefined {
    const load = store.loadDelta('cfg-delta');
    return load.kind === 'stored' ? load.state.entries[0]?.watermark : undefined;
  }

  it("reads a first run whole, says so, and records the source's latest stamp taken before the read", async () => {
    const result = await orchestrator().execute(deltaConfig());

    expect(result.status).toBe('success');
    expect(orgs.reads).toEqual([undefined]);
    // Asked of the org before the object was read: what changes during the
    // read is above it, and is read next time.
    expect(orgs.calls).toEqual(['stamp', 'read']);
    expect(result.objectResults[0].delta).toEqual({
      read: 'full',
      reason: 'first_run',
      changed: 3,
      deletionsChecked: false,
      deleted: 0,
      deleteFailed: 0,
      recorded: '2026-10-13T09:00:00.000Z',
    });
    // The org's time, not this machine's (2031).
    expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
    expect(orgs.target.size).toBe(3);
  });

  describe('an org replaced behind the same name', () => {
    const [SOURCE, TARGET, NEW] = [fakeId('00D', 1), fakeId('00D', 2), fakeId('00D', 3)];

    it('reads the object whole once another org answers for the target, and copies every record there', async () => {
      orgs.organizations = { source: SOURCE, target: TARGET };
      await orchestrator().execute(deltaConfig());
      // The sandbox refreshed, the same alias answers from an org that holds none of them.
      orgs.organizations = { source: SOURCE, target: NEW };
      orgs.target.clear();

      const dry = await orchestrator({ findInTarget: async () => new Map() }).simulate(
        deltaConfig(),
      );
      const stored = store.loadDelta('cfg-delta');
      const run = await orchestrator().execute(deltaConfig());
      const next = await orchestrator().execute(deltaConfig());

      // It read what changed since the watermark, wrote nothing, and ended in success.
      expect(dry.objects[0].delta).toMatchObject({ read: 'full', reason: 'target_refreshed' });
      expect(JSON.stringify(stored)).not.toContain('refreshedAt');
      expect(run.objectResults[0].delta).toMatchObject({
        read: 'full',
        reason: 'target_refreshed',
        changed: 3,
      });
      expect(orgs.target.size).toBe(3);
      expect(next.objectResults[0].delta).toMatchObject({ read: 'delta' });
    });

    it('reads it whole once another org answers for the source, and looks for no deletion', async () => {
      const config = deltaConfig({ propagateDeletes: true });
      store.save(config);
      orgs.organizations = { source: SOURCE, target: TARGET };
      await orchestrator().execute(config);
      orgs.organizations = { source: NEW, target: TARGET };
      orgs.calls.length = 0;

      const run = await orchestrator().execute(config);

      expect(run.objectResults[0].delta).toMatchObject({
        read: 'full',
        reason: 'source_refreshed',
        deletionsChecked: false,
        deletionsNotLooked: 'noPoint',
      });
      expect(orgs.calls).not.toContain('recycle bin');

      // And says so still when that source gives no stamp to read from.
      orgs.organizations = { source: SOURCE, target: TARGET };
      orgs.noModstamp = true;
      const unstamped = await orchestrator().execute(config);
      expect(unstamped.objectResults[0].delta).toMatchObject({
        reason: 'no_modstamp',
        otherReasons: ['source_refreshed'],
      });
    });

    it('reads from a watermark recorded without ids as before, and records them with the next', async () => {
      await orchestrator().execute(deltaConfig());
      orgs.organizations = { source: SOURCE, target: TARGET };

      const run = await orchestrator().execute(deltaConfig());

      expect(run.objectResults[0].delta).toMatchObject({ read: 'delta' });
      expect(store.loadDelta('cfg-delta')).toMatchObject({
        state: { entries: [{ sourceOrganizationId: SOURCE, targetOrganizationId: TARGET }] },
      });
    });
  });

  it('reads the next run from the watermark less five minutes, and writes only what changed', async () => {
    await orchestrator().execute(deltaConfig());
    orgs.stamp('001S1', '2026-10-13T10:00:00.000Z', { Name: 'Acme Corp' });
    const upsert = vi.spyOn(orgs, 'targetByKey');

    const result = await orchestrator().execute(deltaConfig());

    expect(orgs.reads).toEqual([undefined, '2026-10-13T08:55:00Z']);
    // Initech, stamped at 09:00, is inside the overlap and read again.
    expect(result.objectResults[0]).toMatchObject({ processed: 2, success: 2, failed: 0 });
    expect(result.objectResults[0].delta).toMatchObject({
      read: 'delta',
      since: '2026-10-13T09:00:00.000Z',
      changed: 2,
      recorded: '2026-10-13T10:00:00.000Z',
    });
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(orgs.targetByKey('K-1')[0].Name).toBe('Acme Corp');
    expect(storedWatermark()).toBe('2026-10-13T10:00:00.000Z');
  });

  describe('a target emptied since the last run', () => {
    it('is read whole, said so by the simulation first, and gets every record again', async () => {
      const config = deltaConfig();
      store.save(config);
      await orchestrator().execute(config);
      orgs.target.clear();
      orgs.stamp('001S1', '2026-10-13T11:00:00.000Z', { Name: 'Acme 2' });

      const dry = await orchestrator({ findInTarget: async () => new Map() }).simulate(config);
      const run = await orchestrator().execute(config);
      const next = await orchestrator().execute(config);

      // It wrote the one record changed since, and ended in success on a target short of two.
      expect(dry.objects[0].delta).toMatchObject({
        read: 'full',
        reason: 'target_emptied',
        changed: 3,
      });
      expect(run.objectResults[0].delta).toMatchObject({
        read: 'full',
        reason: 'target_emptied',
        changed: 3,
      });
      expect(orgs.target.size).toBe(3);
      expect(next.objectResults[0].delta).toMatchObject({ read: 'delta' });
    });

    it('is asked once per object of a run, and only of those a delta read would pass over', async () => {
      const config = deltaConfig();
      store.save(config);
      await orchestrator().execute(config);
      expect(orgs.deltaReads.targetHoldsNone).not.toHaveBeenCalled();

      await orchestrator().execute(config);
      expect(orgs.deltaReads.targetHoldsNone).toHaveBeenCalledTimes(1);
    });

    it('keeps the delta read of a target that still holds one, and of one that does not say', async () => {
      const config = deltaConfig();
      store.save(config);
      await orchestrator().execute(config);
      const [first] = orgs.target.keys();
      for (const id of [...orgs.target.keys()]) if (id !== first) orgs.target.delete(id);

      const run = await orchestrator().execute(config);
      expect(run.objectResults[0].delta).toMatchObject({ read: 'delta' });

      orgs.target.clear();
      orgs.targetSilent = true;
      const silent = await orchestrator().execute(config);
      expect(silent.objectResults[0].delta).toMatchObject({ read: 'delta' });
    });

    describe('and filled again part way', () => {
      const config = deltaConfig();
      const keysInTarget = () => [...orgs.target.values()].map((row) => row.Ext_Id__c).sort();
      const EVERY_KEY = ['K-1', 'K-2', 'K-3'];

      beforeEach(async () => {
        await orchestrator().execute(config);
        orgs.target.clear();
      });

      /** The run after a refill that did not end clean, and the one after it. */
      async function theTwoAfter(): Promise<void> {
        const dry = await orchestrator({ findInTarget: async () => new Map() }).simulate(config);
        const second = await orchestrator().execute(config);
        const third = await orchestrator().execute(config);

        // It read from the watermark of before, and said success on what the refill left out.
        expect(dry.objects[0].delta).toMatchObject({ read: 'full', reason: 'target_emptied' });
        expect(second.objectResults[0].delta).toMatchObject({
          read: 'full',
          reason: 'target_emptied',
          changed: 3,
          recorded: '2026-10-13T09:00:00.000Z',
        });
        expect(keysInTarget()).toEqual(EVERY_KEY);
        expect(third.objectResults[0].delta).toMatchObject({ read: 'delta' });
      }

      it('is read whole again after a run in which a record was refused', async () => {
        orgs.refuseUpsert.add('K-1');
        const first = await orchestrator().execute(config);
        expect(first.status).toBe('partial');
        expect(keysInTarget()).toEqual(['K-2', 'K-3']);
        orgs.refuseUpsert.clear();

        await theTwoAfter();
      });

      it('is read whole again after a run stopped once it had written a record', async () => {
        const dataSync = orgs.dataSync();
        const write = dataSync.write.bind(dataSync);
        vi.spyOn(dataSync, 'write').mockImplementationOnce(async (object, records, ...rest) => {
          await write(object, records.slice(2), ...rest);
          throw new WriteCancelledError('Account', []);
        });
        const first = await orchestrator({ dataSync }).execute(config);
        expect(first.cancelled).toBe(true);
        expect(keysInTarget()).toEqual(['K-3']);

        await theTwoAfter();
      });

      it('is read whole again after a run whose read a bound cut', async () => {
        orgs.cutReads = true;
        const querySource = async (...asked: Parameters<typeof orgs.querySource>) =>
          (await orgs.querySource(...asked)).slice(1);
        const first = await orchestrator({ querySource }).execute(config);
        expect(first.objectResults[0].delta?.recorded).toBeUndefined();
        expect(keysInTarget()).toEqual(['K-2', 'K-3']);
        orgs.cutReads = false;

        await theTwoAfter();
      });

      it('is read whole again after a run whose source gave no stamp', async () => {
        orgs.noModstamp = true;
        orgs.refuseUpsert.add('K-1');
        const first = await orchestrator().execute(config);
        expect(first.objectResults[0].delta).toMatchObject({
          reason: 'no_modstamp',
          otherReasons: ['target_emptied'],
        });
        orgs.noModstamp = false;
        orgs.refuseUpsert.clear();

        await theTwoAfter();
      });

      it('is read whole again once the configuration, changed for that run, is back as it was', async () => {
        const changed = deltaConfig({ objects: [accountObject({ excludedFields: ['Type'] })] });
        store.save(changed);
        orgs.refuseUpsert.add('K-1');
        const first = await orchestrator().execute(changed);
        expect(first.objectResults[0].delta).toMatchObject({ reason: 'scope_changed' });
        store.save(config);
        orgs.refuseUpsert.clear();

        await theTwoAfter();
      });

      it('is not kept as emptied by a dry run: filled since by someone else, it is read from its watermark', async () => {
        const dry = await orchestrator({ findInTarget: async () => new Map() }).simulate(config);
        expect(dry.objects[0].delta).toMatchObject({ reason: 'target_emptied' });
        orgs.target.set('001T9', { Id: '001T9', Ext_Id__c: 'K-1', Name: 'Acme' });

        const run = await orchestrator().execute(config);
        expect(run.objectResults[0].delta).toMatchObject({ read: 'delta' });
      });

      it('says that it could not be kept as emptied, and how to have it read whole', async () => {
        orgs.refuseUpsert.add('K-1');
        const refusing: SyncDeltaStore = {
          ...deltaStore(),
          markEmptied: () => {
            throw new Error('ENOSPC: no space left on device, write');
          },
        };

        const run = await orchestrator({ deltaStore: refusing }).execute(config);

        expect(run.objectResults[0].errors).toContain(
          'The target held no record of this object, which could not be kept for the next run ' +
            '(ENOSPC: no space left on device, write): unless this run wrote every record, run ' +
            'the configuration in full the next time.',
        );
      });
    });

    it('is told before the first write: records the org makes under another object do not hide it', async () => {
      const contact = accountObject({ objectApiName: 'Contact', insertOrder: 1 });
      const config = deltaConfig({ objects: [accountObject(), contact] });
      store.save(config);
      await orchestrator().execute(config);
      orgs.target.clear();

      // An account written makes a contact of its own, as a flow or a person account does.
      const run = await orchestrator().execute(config);

      expect(run.objectResults.map(({ delta }) => delta?.reason)).toEqual([
        'target_emptied',
        'target_emptied',
      ]);
    });
  });

  describe('a field that came to the object since it was last read whole', () => {
    const described =
      (names: readonly string[], more: Record<string, object> = {}) =>
      async () => ({ fields: names.map((name) => ({ name, type: 'string', ...more[name] })) });
    const target = (names: readonly string[]) => async () =>
      targetWriteFieldsOf({
        name: 'Account',
        fields: names.map((name) => ({
          name,
          type: 'string',
          createable: true,
          updateable: true,
        })),
      });
    const BEFORE = ['Ext_Id__c', 'Name'];
    const source = described([...BEFORE, 'Type']);

    beforeEach(() => {
      for (const id of ['001S1', '001S2']) {
        const record = orgs.source.find((r) => r.Id === id);
        if (record) record.Type = 'Customer';
      }
    });

    it('is named with the records a delta read passes over that hold a value there, until a run reads them', async () => {
      const config = deltaConfig();
      store.save(config);
      await orchestrator({
        sourceFields: source,
        describeTargetFields: target(BEFORE),
      }).execute(config);
      // Deployed to the target since: the source changed no record for it.
      const after = { sourceFields: source, describeTargetFields: target([...BEFORE, 'Type']) };

      const dry = await orchestrator({ ...after, findInTarget: async () => new Map() }).simulate(
        config,
      );
      const run = await orchestrator(after).execute(config);
      const next = await orchestrator(after).execute(config);

      // Each said success, and nothing of the values the target lacks.
      const said = { fields: ['Type'], records: 2 };
      expect(dry.objects[0].delta).toMatchObject({ read: 'delta', fieldsSince: said });
      expect(run.objectResults[0].delta).toMatchObject({ read: 'delta', fieldsSince: said });
      expect(next.objectResults[0].delta).toMatchObject({ read: 'delta', fieldsSince: said });

      store.clearDelta(config.id);
      await orchestrator(after).execute(config);
      expect(orgs.targetByKey('K-1')[0].Type).toBe('Customer');
      const whole = await orchestrator(after).execute(config);
      expect(whole.objectResults[0].delta).toMatchObject({ read: 'delta' });
      expect(whole.objectResults[0].delta).not.toHaveProperty('fieldsSince');
    });

    it('is told as well of one the user was given to read in the source since', async () => {
      const config = deltaConfig();
      store.save(config);
      const describeTargetFields = target([...BEFORE, 'Type']);
      await orchestrator({ sourceFields: described(BEFORE), describeTargetFields }).execute(config);

      const run = await orchestrator({ sourceFields: source, describeTargetFields }).execute(
        config,
      );

      expect(run.objectResults[0].delta?.fieldsSince).toEqual({ fields: ['Type'], records: 2 });
    });

    it('is not told of when no record passed over holds a value there, and is counted once', async () => {
      for (const record of orgs.source) delete record.Type;
      const config = deltaConfig();
      store.save(config);
      await orchestrator({
        sourceFields: source,
        describeTargetFields: target(BEFORE),
      }).execute(config);
      const after = { sourceFields: source, describeTargetFields: target([...BEFORE, 'Type']) };

      const run = await orchestrator(after).execute(config);
      await orchestrator(after).execute(config);

      expect(run.objectResults[0].delta).not.toHaveProperty('fieldsSince');
      expect(orgs.counted).toHaveLength(1);
    });

    it('is still told of after a run that could not read the fields', async () => {
      const config = deltaConfig();
      store.save(config);
      await orchestrator({
        sourceFields: source,
        describeTargetFields: target(BEFORE),
      }).execute(config);
      const describeTargetFields = target([...BEFORE, 'Type']);
      const sourceFields = async () => {
        throw new Error('ETIMEDOUT');
      };

      const unread = await orchestrator({ sourceFields, describeTargetFields }).execute(config);
      const run = await orchestrator({ sourceFields: source, describeTargetFields }).execute(
        config,
      );

      expect(unread.objectResults[0].delta).toMatchObject({ read: 'delta' });
      expect(unread.objectResults[0].delta).not.toHaveProperty('fieldsSince');
      expect(run.objectResults[0].delta?.fieldsSince).toEqual({ fields: ['Type'], records: 2 });
    });

    it('is named without a number when the source cannot count it', async () => {
      const config = deltaConfig();
      store.save(config);
      await orchestrator({
        sourceFields: source,
        describeTargetFields: target(BEFORE),
      }).execute(config);
      const describeTargetFields = target([...BEFORE, 'Type']);

      const notes = described([...BEFORE, 'Type'], { Type: { filterable: false } });
      const long = await orchestrator({ sourceFields: notes, describeTargetFields }).execute(
        config,
      );
      expect(orgs.counted).toEqual([]);
      orgs.countFails = true;
      const refused = await orchestrator({ sourceFields: source, describeTargetFields }).execute(
        config,
      );

      expect(long.objectResults[0].delta?.fieldsSince).toEqual({ fields: ['Type'] });
      expect(refused.objectResults[0].delta?.fieldsSince).toEqual({ fields: ['Type'] });
    });
  });

  it('says what of a filter it does not follow, and copies the record once run in full', async () => {
    orgs.source[1].Type = 'Prospect';
    orgs.source[0].Type = orgs.source[2].Type = 'Customer';
    const filtered = deltaConfig({ objects: [accountObject({ where: "Type = 'Customer'" })] });
    store.save(filtered);
    const sourceFields = async () => ({
      fields: [
        { name: 'Type', calculated: true, calculatedFormula: 'TEXT(Parent.Type)' },
        { name: 'Name', calculated: false },
      ],
    });
    const first = await orchestrator({ sourceFields }).execute(filtered);
    // The parent's edit turned the formula: the record's own stamp stays.
    orgs.source[1].Type = 'Customer';

    const second = await orchestrator({ sourceFields }).execute(filtered);
    const simulated = await orchestrator({
      sourceFields,
      findInTarget: async () => new Map(),
    }).simulate(filtered);

    expect(orgs.targetByKey('K-2')).toHaveLength(0);
    // Every delta run after said success, and nothing of it.
    expect(second.objectResults[0].delta?.filterNotFollowed).toEqual(['Type']);
    expect(simulated.objects[0].delta?.filterNotFollowed).toEqual(['Type']);
    expect(first.objectResults[0].delta).not.toHaveProperty('filterNotFollowed');

    store.clearDelta(filtered.id);
    await orchestrator({ sourceFields }).execute(filtered);
    expect(orgs.targetByKey('K-2')).toHaveLength(1);
  });

  it('tells a filter from its words when the source does not describe the object', async () => {
    const filtered = deltaConfig({
      objects: [accountObject({ where: "Parent.Type = 'Customer'" })],
    });
    store.save(filtered);
    const sourceFields = async () => {
      throw new Error('INVALID_SESSION_ID');
    };
    orgs.target.set('001T0', { Id: '001T0', Ext_Id__c: 'K-9' });
    await orchestrator({ sourceFields }).execute(filtered);

    const result = await orchestrator({ sourceFields }).execute(filtered);

    expect(result.status).toBe('success');
    expect(result.objectResults[0].delta?.filterNotFollowed).toEqual(['Parent.Type']);
  });

  it('writes a record the overlap reads twice by its key again, and the target keeps one copy of it', async () => {
    await orchestrator().execute(deltaConfig());
    // Committed late: stamped two minutes before the watermark it missed.
    orgs.stamp('001S2', '2026-10-13T08:58:00.000Z', { Name: 'Globex (late)' });

    await orchestrator().execute(deltaConfig());
    await orchestrator().execute(deltaConfig());

    expect(orgs.target.size).toBe(3);
    expect(orgs.targetByKey('K-2')).toEqual([
      expect.objectContaining({ Name: 'Globex (late)', Ext_Id__c: 'K-2' }),
    ]);
  });

  it('keeps the previous watermark when a record of the object was refused', async () => {
    await orchestrator().execute(deltaConfig());
    orgs.stamp('001S1', '2026-10-13T10:00:00.000Z');
    orgs.refuseUpsert.add('K-1');

    const result = await orchestrator().execute(deltaConfig());

    expect(result.status).toBe('partial');
    expect(result.objectResults[0].delta).toMatchObject({ read: 'delta' });
    expect(result.objectResults[0].delta?.recorded).toBeUndefined();
    expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
  });

  it('keeps the previous watermark when the object failed, and reports the failure', async () => {
    await orchestrator().execute(deltaConfig());
    orgs.stamp('001S1', '2026-10-13T10:00:00.000Z');
    orgs.querySource.mockRejectedValueOnce(new Error('REQUEST_LIMIT_EXCEEDED'));

    await expect(orchestrator().execute(deltaConfig())).rejects.toMatchObject({
      result: expect.objectContaining({ status: 'failure' }),
    });
    expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
  });

  it('keeps the previous watermark when a cancel stopped the object', async () => {
    await orchestrator().execute(deltaConfig());
    orgs.stamp('001S1', '2026-10-13T10:00:00.000Z');
    const dataSync = orgs.dataSync();
    vi.spyOn(dataSync, 'write').mockRejectedValueOnce(new WriteCancelledError('Account', []));

    const result = await orchestrator({ dataSync }).execute(deltaConfig());

    expect(result.cancelled).toBe(true);
    expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
  });

  it('keeps the previous watermark when a bound cut the read short', async () => {
    await orchestrator().execute(deltaConfig());
    orgs.stamp('001S1', '2026-10-13T10:00:00.000Z');
    orgs.cutReads = true;

    const result = await orchestrator().execute(deltaConfig());

    expect(result.status).toBe('success');
    expect(result.objectResults[0].delta?.recorded).toBeUndefined();
    expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
  });

  it('reads whole once after the scope changed, says so, and records the new scope', async () => {
    await orchestrator().execute(deltaConfig());
    orgs.source[0].Type = 'Customer';
    const narrowed = deltaConfig({ objects: [accountObject({ where: "Type = 'Customer'" })] });
    store.save(narrowed);

    const first = await orchestrator().execute(narrowed);
    const second = await orchestrator().execute(narrowed);

    expect(first.objectResults[0].delta).toMatchObject({ read: 'full', reason: 'scope_changed' });
    expect(orgs.reads.slice(1)).toEqual([undefined, '2026-10-13T08:55:00Z']);
    expect(second.objectResults[0].delta).toMatchObject({ read: 'delta' });
  });

  it('reads whole and says so when the stored watermarks do not read, then records over them', async () => {
    const backing = memoryConfigStore();
    backing.set('sync:delta:cfg-delta', { version: 1, entries: [{ watermark: 'tomorrow' }] });
    store = new SyncConfigStore(backing);
    store.save(deltaConfig());

    const result = await orchestrator().execute(deltaConfig());

    expect(orgs.reads).toEqual([undefined]);
    expect(result.objectResults[0].delta).toMatchObject({ read: 'full', reason: 'unreadable' });
    expect(store.loadDelta('cfg-delta')).toMatchObject({ kind: 'stored' });
    expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
  });

  it('reads whole after "Run full next time", says it was asked, and reads delta after that', async () => {
    await orchestrator().execute(deltaConfig());
    expect(store.clearDelta('cfg-delta')).toBe(1);

    const reset = await orchestrator().execute(deltaConfig());
    const next = await orchestrator().execute(deltaConfig());

    expect(reset.objectResults[0].delta).toMatchObject({ read: 'full', reason: 'reset' });
    expect(next.objectResults[0].delta).toMatchObject({ read: 'delta' });
  });

  it('reads a configuration that is not saved whole, asks no stamp, and records nothing', async () => {
    const unsaved = deltaConfig({ id: 'cfg-elsewhere' });

    const result = await orchestrator().execute(unsaved);

    expect(result.objectResults[0].delta).toMatchObject({ read: 'full', reason: 'not_saved' });
    expect(orgs.deltaReads.latestModstamp).not.toHaveBeenCalled();
    expect(store.loadDelta('cfg-elsewhere')).toEqual({ kind: 'none' });
  });

  it('reads whole and records nothing when the source gives no SystemModstamp', async () => {
    orgs.noModstamp = true;

    const result = await orchestrator().execute(deltaConfig());

    expect(result.objectResults[0].delta).toMatchObject({ read: 'full', reason: 'no_modstamp' });
    expect(store.loadDelta('cfg-delta')).toEqual({ kind: 'none' });
  });

  it('leaves a full configuration as it was: no stamp, no bound, no delta said', async () => {
    const result = await orchestrator().execute(deltaConfig({ mode: 'full' }));

    expect(orgs.querySource).toHaveBeenCalledWith('src-org', expect.anything());
    expect(orgs.querySource.mock.calls[0]).toHaveLength(2);
    expect(orgs.deltaReads.latestModstamp).not.toHaveBeenCalled();
    expect(result.objectResults[0].delta).toBeUndefined();
  });

  describe('deletions', () => {
    /** A first run, then Globex deleted in the source after it. */
    async function deletedAfterFirstRun(): Promise<void> {
      await orchestrator().execute(deltaConfig({ propagateDeletes: true }));
      orgs.stamp('001S2', '2026-10-13T11:00:00.000Z', { IsDeleted: true });
    }

    it('are left alone unless asked for: the target keeps the record', async () => {
      await deletedAfterFirstRun();

      const result = await orchestrator().execute(deltaConfig());

      expect(orgs.deltaReads.deletedRows).not.toHaveBeenCalled();
      expect(orgs.targetByKey('K-2')).toHaveLength(1);
      expect(result.objectResults[0].delta).toMatchObject({ deletionsChecked: false, deleted: 0 });
    });

    it('delete the one target record tied to a deleted source record by the key, and count it', async () => {
      await deletedAfterFirstRun();
      // A record the target holds that no source record was ever matched to.
      orgs.target.set('001TX', { Id: '001TX', Name: 'Target only', Ext_Id__c: 'K-9' });

      const result = await orchestrator().execute(deltaConfig({ propagateDeletes: true }));

      expect(orgs.targetByKey('K-2')).toEqual([]);
      expect(orgs.target.has('001TX')).toBe(true);
      expect(orgs.target.size).toBe(3);
      expect(result.status).toBe('success');
      expect(result.objectResults[0].delta).toMatchObject({
        read: 'delta',
        deletionsChecked: true,
        deleted: 1,
        deleteFailed: 0,
        recorded: '2026-10-13T09:00:00.000Z',
      });
      // The deletes come after the changes, and the stamp before both.
      expect(orgs.calls.slice(2)).toEqual(['stamp', 'read', 'recycle bin']);
    });

    it("name what they deleted in the run's file and its result, for its removal to bring back", async () => {
      await deletedAfterFirstRun();
      const deleted: Array<{ objectApiName: string; ids: string[] }> = [];
      const creations = {
        runId: 'run-2',
        note: vi.fn(),
        flush: vi.fn(async () => undefined),
        deleted: (objectApiName: string, ids: readonly string[]) => {
          deleted.push({ objectApiName, ids: [...ids] });
        },
      };

      const result = await orchestrator({ creations }).execute(
        deltaConfig({ propagateDeletes: true }),
      );

      const [gone] = deleted;
      expect(deleted).toHaveLength(1);
      expect(gone.objectApiName).toBe('Account');
      expect(gone.ids).toHaveLength(1);
      expect(orgs.target.has(gone.ids[0])).toBe(false);
      expect(result.created).toMatchObject({ runId: 'run-2', deleted: 1 });
    });

    it('tell the run’s file who had last modified what they deleted, and when, as read before it', async () => {
      await deletedAfterFirstRun();
      const id = String(orgs.targetByKey('K-2')[0].Id);
      const stamp = { LastModifiedDate: '2026-10-13T10:15:00.000Z', LastModifiedById: '005C' };
      const deleted = vi.fn();
      const creations = { runId: 'run-2', note: vi.fn(), flush: async () => undefined, deleted };
      const queryTargetRows = vi.fn(async (soql: string) => {
        if (!soql.includes('LastModifiedById') || !orgs.target.has(id)) return [];
        return [{ Id: id, ...stamp }];
      });

      await orchestrator({ creations, queryTargetRows }).execute(
        deltaConfig({ propagateDeletes: true }),
      );

      expect(deleted.mock.calls).toEqual([
        ['Account', [id], [{ id, at: stamp.LastModifiedDate, by: '005C' }]],
      ]);
    });

    it('go on when the target does not say who had last modified them', async () => {
      await deletedAfterFirstRun();
      const deleted = vi.fn();
      const creations = { runId: 'run-2', note: vi.fn(), flush: async () => undefined, deleted };
      const queryTargetRows = async (soql: string) => {
        if (soql.includes('LastModifiedById')) throw new Error('INVALID_FIELD');
        return [];
      };

      const result = await orchestrator({ creations, queryTargetRows }).execute(
        deltaConfig({ propagateDeletes: true }),
      );

      expect(result.objectResults[0].delta).toMatchObject({ deleted: 1, deleteFailed: 0 });
      expect(deleted).toHaveBeenCalledWith('Account', [expect.any(String)], []);
    });

    it('keep a target record whose key a live source record still holds', async () => {
      await deletedAfterFirstRun();
      orgs.source.push({
        Id: '001S9',
        Name: 'Globex again',
        Ext_Id__c: 'K-2',
        SystemModstamp: '2026-10-13T11:05:00.000Z',
      });

      const result = await orchestrator().execute(deltaConfig({ propagateDeletes: true }));

      expect(orgs.targetByKey('K-2')).toHaveLength(1);
      expect(result.objectResults[0].delta).toMatchObject({ deleted: 0 });
      expect(result.objectResults[0].errors).toEqual([
        expect.stringContaining('a record the source still holds'),
      ]);
    });

    it('a delete the target refuses leaves the run partial and the watermark where it was', async () => {
      await deletedAfterFirstRun();
      orgs.stamp('001S1', '2026-10-13T10:30:00.000Z');
      orgs.refuseDelete.add(String(orgs.targetByKey('K-2')[0].Id));

      const result = await orchestrator().execute(deltaConfig({ propagateDeletes: true }));

      expect(result.status).toBe('partial');
      expect(result.objectResults[0].delta).toMatchObject({ deleted: 0, deleteFailed: 1 });
      expect(result.objectResults[0].delta?.recorded).toBeUndefined();
      expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
    });

    it('a recycle bin that cannot be read leaves the run partial, the watermark kept, the next object run', async () => {
      await deletedAfterFirstRun();
      // A change after the first run: a watermark recorded now would move.
      orgs.stamp('001S1', '2026-10-13T10:30:00.000Z');
      orgs.recycleBinFails = true;
      const two = deltaConfig({
        propagateDeletes: true,
        objects: [accountObject(), accountObject({ objectApiName: 'Contact', insertOrder: 1 })],
      });
      store.save(two);

      const result = await orchestrator().execute(two);

      expect(result.status).toBe('partial');
      expect(result.objectResults.map((o) => o.objectApiName)).toEqual(['Account', 'Contact']);
      expect(result.objectResults[0].delta?.deletionError).toContain('INVALID_QUERY_LOCATOR');
      expect(result.objectResults[0].delta?.recorded).toBeUndefined();
      expect(storedWatermark()).toBe('2026-10-13T09:00:00.000Z');
    });

    it('made before a full read a changed scope asked for are carried by that run', async () => {
      await orchestrator().execute(deltaConfig({ propagateDeletes: true }));
      orgs.stamp('001S1', '2026-10-13T11:00:00.000Z', { IsDeleted: true });
      orgs.stamp('001S3', '2026-10-13T12:00:00.000Z');
      const changed = deltaConfig({
        propagateDeletes: true,
        objects: [accountObject({ excludedFields: ['Type'] })],
      });
      store.save(changed);
      const simulated = await orchestrator({ findInTarget: async () => new Map() }).simulate(
        changed,
      );

      // Looked for on delta reads alone, a deletion made before the watermark
      // this whole read records was looked for by no run, then or later.
      const result = await orchestrator().execute(changed);

      expect(simulated.objects[0]).toMatchObject({
        delete: 1,
        delta: { read: 'full', reason: 'scope_changed', deletionsChecked: true, deleted: 1 },
      });
      expect(orgs.targetByKey('K-1')).toEqual([]);
      expect(orgs.target.size).toBe(2);
      expect(result.objectResults[0].delta).toMatchObject({
        read: 'full',
        reason: 'scope_changed',
        deletionsChecked: true,
        deleted: 1,
        recorded: '2026-10-13T12:00:00.000Z',
      });
      expect(result.objectResults[0].delta).not.toHaveProperty('deletionsNotLooked');
    });

    it('are not looked for on a first run, which has no point to start from, and it says so', async () => {
      orgs.source[1].IsDeleted = true;

      const result = await orchestrator().execute(deltaConfig({ propagateDeletes: true }));

      expect(orgs.deltaReads.deletedRows).not.toHaveBeenCalled();
      expect(result.objectResults[0].delta).toMatchObject({
        read: 'full',
        deletionsChecked: false,
        deletionsNotLooked: 'noPoint',
      });
    });
  });

  describe('simulation', () => {
    it('reads as the run would, counts the deletions it would carry, and writes and records nothing', async () => {
      await orchestrator().execute(deltaConfig({ propagateDeletes: true }));
      orgs.stamp('001S1', '2026-10-13T10:00:00.000Z', { Name: 'Acme Corp' });
      orgs.stamp('001S2', '2026-10-13T11:00:00.000Z', { IsDeleted: true });
      const before = JSON.stringify([...orgs.target]);
      const record = vi.spyOn(store, 'recordWatermark');

      const simulation = await orchestrator({
        findInTarget: async (_org, _oc, _field, keys) =>
          new Map(
            keys
              .filter((k) => orgs.targetByKey(String(k)).length > 0)
              .map((k) => [String(k).toLowerCase(), 1]),
          ),
      }).simulate(deltaConfig({ propagateDeletes: true }));

      expect(orgs.reads.at(-1)).toBe('2026-10-13T08:55:00Z');
      expect(simulation.objects[0]).toMatchObject({
        read: 2,
        update: 2,
        insert: 0,
        delete: 1,
        delta: { read: 'delta', since: '2026-10-13T09:00:00.000Z', changed: 2, deleted: 1 },
      });
      expect(simulation.objects[0].delta?.recorded).toBeUndefined();
      expect(JSON.stringify([...orgs.target])).toBe(before);
      expect(record).not.toHaveBeenCalled();
    });

    it('says a first run reads whole', async () => {
      const simulation = await orchestrator({
        findInTarget: async () => new Map(),
      }).simulate(deltaConfig());

      expect(simulation.objects[0]).toMatchObject({
        insert: 3,
        delta: { read: 'full', reason: 'first_run', changed: 3 },
      });
    });
  });

  describe("anchored on the org's time the watermark was read at", () => {
    function storedEntry() {
      const load = store.loadDelta('cfg-delta');
      return load.kind === 'stored' ? load.state.entries[0] : undefined;
    }

    it('reads nothing again from a source nothing changed in since, hours after its last stamp', async () => {
      orgs.serverNow = '2026-10-13T12:00:00.000Z';
      await orchestrator().execute(deltaConfig());
      const upsert = vi.spyOn(orgs, 'targetByKey');

      const second = await orchestrator().execute(deltaConfig());

      expect(storedEntry()).toMatchObject({ readAt: '2026-10-13T12:00:00.000Z' });
      // From the watermark itself: Initech, stamped at 09:00, is not read again.
      expect(orgs.reads).toEqual([undefined, '2026-10-13T09:00:00Z']);
      expect(second.objectResults[0].delta).toMatchObject({ read: 'delta', changed: 0 });
      expect(upsert).not.toHaveBeenCalled();
    });

    it('still reads again what a save in flight at the read could have stamped below the watermark', async () => {
      orgs.serverNow = '2026-10-13T09:02:00.000Z';
      await orchestrator().execute(deltaConfig());

      const second = await orchestrator().execute(deltaConfig());

      expect(orgs.reads).toEqual([undefined, '2026-10-13T08:57:00Z']);
      expect(second.objectResults[0].delta).toMatchObject({ read: 'delta', changed: 1 });
    });

    it("asks the org's time once a run, before the first watermark it takes", async () => {
      orgs.serverNow = '2026-10-13T12:00:00.000Z';
      const two = deltaConfig({
        objects: [accountObject(), accountObject({ objectApiName: 'Contact', insertOrder: 1 })],
      });
      store.save(two);

      await orchestrator().execute(two);

      expect(orgs.calls).toEqual(['time', 'stamp', 'read', 'stamp', 'read']);
    });

    it('records the watermark without it when the source will not say its time, and reads from five minutes before it', async () => {
      orgs.serverNow = 'refused';
      const first = await orchestrator().execute(deltaConfig());
      await orchestrator().execute(deltaConfig());

      expect(first.status).toBe('success');
      expect(storedEntry()?.readAt).toBeUndefined();
      expect(orgs.reads).toEqual([undefined, '2026-10-13T08:55:00Z']);
    });
  });

  describe('a configuration that starts anonymizing', () => {
    const SALT = 'a-team-salt-of-sixteen-characters';
    const anonymizing = {
      anonymization: {
        mode: 'everything' as const,
        salt: async () => ({ salt: SALT, source: 'environment' as const }),
      },
      describeTargetFields: async () =>
        targetWriteFieldsOf({
          name: 'Account',
          fields: [
            { name: 'Id', type: 'id', createable: false },
            { name: 'Name', type: 'string', createable: true, length: 255 },
            { name: 'Ext_Id__c', type: 'string', createable: true, length: 20 },
          ],
        }),
    };

    it('reads whole once, says why, and writes every record anonymized, then reads from its watermark', async () => {
      await orchestrator().execute(deltaConfig());
      expect(orgs.targetByKey('K-1')[0].Name).toBe('Acme');

      const first = await orchestrator(anonymizing).execute(deltaConfig());
      const second = await orchestrator(anonymizing).execute(deltaConfig());

      expect(first.objectResults[0].delta).toMatchObject({
        read: 'full',
        reason: 'anonymization_changed',
        changed: 3,
      });
      // Acme, unchanged since the first run, holds its pseudonym now.
      for (const key of ['K-1', 'K-2', 'K-3']) {
        expect(orgs.targetByKey(key)[0].Name).not.toMatch(/^(Acme|Globex|Initech)$/);
      }
      expect(second.objectResults[0].delta).toMatchObject({ read: 'delta' });
    });

    it('reads whole once more when the salt changes, and when it stops anonymizing', async () => {
      await orchestrator(anonymizing).execute(deltaConfig());
      const other = {
        ...anonymizing,
        anonymization: {
          mode: 'everything' as const,
          salt: async () => ({ salt: 'another-salt-of-sixteen-chars', source: 'file' as const }),
        },
      };

      const salted = await orchestrator(other).execute(deltaConfig());
      const plain = await orchestrator().execute(deltaConfig());

      expect(salted.objectResults[0].delta).toMatchObject({ reason: 'anonymization_changed' });
      expect(plain.objectResults[0].delta).toMatchObject({ reason: 'anonymization_changed' });
    });

    it('says a delta run that found nothing changed had no row to write, not that the object holds no personal field', async () => {
      orgs.serverNow = '2026-10-13T12:00:00.000Z';
      await orchestrator(anonymizing).execute(deltaConfig());

      const calm = await orchestrator(anonymizing).execute(deltaConfig());
      const simulation = await orchestrator({
        ...anonymizing,
        findInTarget: async () => new Map(),
      }).simulate(deltaConfig());

      expect(calm.objectResults[0].delta).toMatchObject({ read: 'delta', changed: 0 });
      expect(calm.anonymization).toMatchObject({ fields: {}, noRows: ['Account'], values: 0 });
      expect(simulation.anonymization).toMatchObject({ fields: {}, noRows: ['Account'] });
    });

    it('says so beside a refresh of the target, or a source without a stamp, which is why the object is read whole first', async () => {
      await orchestrator().execute(deltaConfig());
      store.forgetOrg('tgt-org');
      const simulating = orchestrator({ ...anonymizing, findInTarget: async () => new Map() });

      const refreshed = await simulating.simulate(deltaConfig());
      orgs.noModstamp = true;
      const unstamped = await simulating.simulate(deltaConfig());

      expect(refreshed.objects[0].delta).toMatchObject({
        read: 'full',
        reason: 'target_refreshed',
        otherReasons: ['anonymization_changed'],
      });
      expect(unstamped.objects[0].delta).toMatchObject({
        read: 'full',
        reason: 'no_modstamp',
        otherReasons: ['target_refreshed', 'anonymization_changed'],
      });
    });

    it('is said by the simulation as the run will read it', async () => {
      await orchestrator().execute(deltaConfig());

      const simulation = await orchestrator({
        ...anonymizing,
        findInTarget: async () => new Map(),
      }).simulate(deltaConfig());

      expect(simulation.objects[0].delta).toMatchObject({
        read: 'full',
        reason: 'anonymization_changed',
        changed: 3,
      });
    });
  });
});
