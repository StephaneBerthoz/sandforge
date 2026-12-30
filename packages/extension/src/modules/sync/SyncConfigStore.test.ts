import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SyncConfigStore } from './SyncConfigStore';
import type { SyncConfig, SyncObjectConfig } from '@sandforge/shared';
import {
  changedSinceLiteral,
  deletionsFrom,
  planObjectRead,
  type SyncWatermark,
} from './SyncDelta';
import type { SyncCopiedFile } from './SyncFiles';
import { textsOwedOf } from './textsOwed';

/** Minimal in-memory ConfigStore mock. */
function createMockConfigStore() {
  const data: Record<string, { value: string; category: string }> = {};

  return {
    get: vi.fn(<T>(key: string): T | undefined => {
      const entry = data[key];
      if (!entry) return undefined;
      return JSON.parse(entry.value) as T;
    }),
    set: vi.fn(<T>(key: string, value: T, category: string): void => {
      data[key] = { value: JSON.stringify(value), category };
    }),
    delete: vi.fn((key: string): boolean => {
      if (!(key in data)) return false;
      delete data[key];
      return true;
    }),
    has: vi.fn((key: string): boolean => key in data),
    getKeysByPrefix: vi.fn((prefix: string): string[] =>
      Object.keys(data).filter((k) => k.startsWith(prefix)),
    ),
    getByCategory: vi.fn((category: string): Record<string, unknown> => {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(data)) {
        if (entry.category === category) {
          result[key] = JSON.parse(entry.value);
        }
      }
      return result;
    }),
    getAllKeys: vi.fn((): string[] => Object.keys(data)),
    clearCategory: vi.fn(),
    clearAll: vi.fn(),
    initialize: vi.fn(),
  };
}

function createSyncConfig(overrides?: Partial<SyncConfig>): SyncConfig {
  return {
    id: 'cfg-1',
    name: 'Test Config',
    description: 'A test sync config',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    direction: 'source_to_target',
    mode: 'full',
    objects: [],
    conflictStrategy: 'source_wins',
    enableRollback: false,
    createdAt: '2026-03-01T00:00:00Z',
    updatedAt: '2026-03-01T00:00:00Z',
    ...overrides,
  };
}

describe('SyncConfigStore', () => {
  let store: SyncConfigStore;
  let configStore: ReturnType<typeof createMockConfigStore>;

  beforeEach(() => {
    configStore = createMockConfigStore();
    store = new SyncConfigStore(configStore as never);
  });

  describe('save / load', () => {
    it('should round-trip save and load a config', () => {
      const config = createSyncConfig();
      store.save(config);
      const loaded = store.load('cfg-1');
      expect(loaded).toBeDefined();
      expect(loaded?.id).toBe('cfg-1');
      expect(loaded?.name).toBe('Test Config');
    });

    it('should store with the correct key prefix and category', () => {
      const config = createSyncConfig();
      store.save(config);
      expect(configStore.set).toHaveBeenCalledWith('sync:config:cfg-1', config, 'syncConfigs');
    });

    it('should return undefined for non-existent config', () => {
      expect(store.load('non-existent')).toBeUndefined();
    });

    it('should overwrite an existing config on save', () => {
      store.save(createSyncConfig());
      store.save(createSyncConfig({ name: 'Updated Config' }));
      const loaded = store.load('cfg-1');
      expect(loaded?.name).toBe('Updated Config');
    });
  });

  describe('list', () => {
    it('should return empty array when no configs exist', () => {
      expect(store.list()).toEqual([]);
    });

    it('should return all configs sorted by updatedAt descending', () => {
      store.save(createSyncConfig({ id: 'old', updatedAt: '2026-01-01T00:00:00Z' }));
      store.save(createSyncConfig({ id: 'new', updatedAt: '2026-03-01T00:00:00Z' }));
      store.save(createSyncConfig({ id: 'mid', updatedAt: '2026-02-01T00:00:00Z' }));

      const list = store.list();
      expect(list).toHaveLength(3);
      expect(list[0].id).toBe('new');
      expect(list[1].id).toBe('mid');
      expect(list[2].id).toBe('old');
    });
  });

  describe('delete', () => {
    it('should delete an existing config and return true', () => {
      store.save(createSyncConfig());
      expect(store.delete('cfg-1')).toBe(true);
      expect(store.load('cfg-1')).toBeUndefined();
    });

    it('should return false when deleting a non-existent config', () => {
      expect(store.delete('non-existent')).toBe(false);
    });

    it('deletes the watermarks of the configuration with it', () => {
      store.save(createSyncConfig());
      store.recordWatermark('cfg-1', watermark());
      store.delete('cfg-1');
      expect(store.loadDelta('cfg-1')).toEqual({ kind: 'none' });
    });
  });

  describe('watermarks', () => {
    it('keeps them beside the configuration, never listed as one', () => {
      store.save(createSyncConfig());
      store.recordWatermark('cfg-1', watermark());
      expect(store.list().map((c) => c.id)).toEqual(['cfg-1']);
      expect(configStore.set).toHaveBeenLastCalledWith(
        'sync:delta:cfg-1',
        expect.anything(),
        'syncDelta',
      );
    });

    it("replaces an object's watermark for the same pair of orgs and keeps the others", () => {
      store.recordWatermark('cfg-1', watermark());
      store.recordWatermark('cfg-1', watermark({ objectApiName: 'Contact' }));
      store.recordWatermark('cfg-1', watermark({ targetOrgId: 'other-org' }));
      store.recordWatermark('cfg-1', watermark({ watermark: '2026-10-13T10:00:00.000Z' }));

      const load = store.loadDelta('cfg-1');
      expect(load.kind).toBe('stored');
      const entries = load.kind === 'stored' ? load.state.entries : [];
      expect(entries.map((e) => [e.objectApiName, e.targetOrgId, e.watermark])).toEqual([
        ['Contact', 'tgt-org', '2026-10-13T09:00:00.000Z'],
        ['Account', 'other-org', '2026-10-13T09:00:00.000Z'],
        ['Account', 'tgt-org', '2026-10-13T10:00:00.000Z'],
      ]);
    });

    it('reads stored data that is not watermarks as unreadable, and records over it', () => {
      configStore.set(
        'sync:delta:cfg-1',
        { version: 1, entries: [{ watermark: 42 }] },
        'syncDelta',
      );
      expect(store.loadDelta('cfg-1')).toMatchObject({ kind: 'unreadable' });

      store.recordWatermark('cfg-1', watermark());
      expect(store.loadDelta('cfg-1')).toMatchObject({
        kind: 'stored',
        state: { entries: [expect.objectContaining({ objectApiName: 'Account' })] },
      });
    });

    it('clears them for "Run full next time", says how many, and remembers it was asked', () => {
      store.recordWatermark('cfg-1', watermark());
      store.recordWatermark('cfg-1', watermark({ objectApiName: 'Contact' }));

      expect(store.clearDelta('cfg-1')).toBe(2);
      expect(store.loadDelta('cfg-1')).toMatchObject({
        kind: 'stored',
        state: { entries: [], resetAt: expect.any(String) },
      });
      expect(store.clearDelta('cfg-1')).toBe(0);
    });
  });

  describe('the names the next run is awaited to read', () => {
    const awaited = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org', objects: ['Contact'] };
    /** Every name read: none awaited. */
    const read = { ...awaited, objects: [] };
    const kept = () => {
      const load = store.loadDelta('cfg-1');
      return load.kind === 'stored' ? load.state.awaitedNames : load.kind;
    };

    it('keeps them beside the watermarks, before the first of them too, until they are read', () => {
      const awaitNames = store.deltaStore().awaitNames!;
      awaitNames('cfg-1', read);
      expect(kept()).toBe('none');
      awaitNames('cfg-1', awaited);
      store.recordWatermark('cfg-1', watermark());
      expect(kept()).toEqual([awaited]);
      awaitNames('cfg-1', read);
      expect(kept()).toBeUndefined();
      expect(store.loadDelta('cfg-1')).toMatchObject({ state: { entries: [watermark()] } });
    });

    it('keeps those of each pair of orgs, the one an earlier version kept alone among them', () => {
      const elsewhere = { ...awaited, targetOrgId: 'uat-org' };
      configStore.set(
        'sync:delta:cfg-1',
        { version: 1, entries: [watermark()], namesAwaited: awaited },
        'syncDelta',
      );
      const awaitNames = store.deltaStore().awaitNames!;

      awaitNames('cfg-1', elsewhere);
      expect(kept()).toEqual([awaited, elsewhere]);
      awaitNames('cfg-1', read);
      expect(kept()).toEqual([elsewhere]);
      expect(store.loadDelta('cfg-1')).toMatchObject({ state: { entries: [watermark()] } });
    });

    it('awaits none any more once the next run reads each object whole', () => {
      store.deltaStore().awaitNames!('cfg-1', awaited);
      store.clearDelta('cfg-1');
      expect(kept()).toBeUndefined();
    });
  });

  describe('the texts runs left out of an object', () => {
    const textsOwed = { since: '2026-10-13T09:00:00.000Z', names: ['Contact'] };
    const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
    const owed = () => textsOwedOf(store.loadDelta('cfg-1'), orgs);

    it('are kept on its watermark until a run that keeps none wrote them, the others kept', () => {
      store.recordWatermark('cfg-1', watermark({ textsOwed }));
      store.recordWatermark('cfg-1', watermark({ objectApiName: 'Contact', textsOwed }));
      expect(owed()).toEqual({ ...textsOwed, objects: ['Account', 'Contact'] });

      const settle = store.deltaStore().settleTexts!;
      settle('cfg-1', { ...orgs, targetOrgId: 'other-org' }, 'Account');
      expect(owed()?.objects).toEqual(['Account', 'Contact']);
      settle('cfg-1', orgs, 'Account');
      expect(owed()?.objects).toEqual(['Contact']);
      expect(store.loadDelta('cfg-1')).toMatchObject({
        state: { entries: [watermark(), { objectApiName: 'Contact', textsOwed }] },
      });
      expect(owed()).toBeDefined();
      store.clearDelta('cfg-1');
      expect(owed()).toBeUndefined();
    });

    it('changes nothing of a configuration that is owed none', () => {
      store.deltaStore().settleTexts!('cfg-1', orgs, 'Account');
      expect(store.loadDelta('cfg-1').kind).toBe('none');
    });
  });

  describe('the objects a run found emptied in the target', () => {
    const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
    const AT = '2026-10-14T08:00:00.000Z';
    const entries = () => {
      const load = store.loadDelta('cfg-1');
      return load.kind === 'stored' ? load.state.entries : [];
    };

    it('are marked on their watermark between these orgs, until a run records over it', () => {
      store.recordWatermark('cfg-1', watermark());
      store.recordWatermark('cfg-1', watermark({ objectApiName: 'Contact' }));
      store.recordWatermark('cfg-1', watermark({ targetOrgId: 'other-org' }));

      store.deltaStore().markEmptied?.('cfg-1', orgs, ['Account', 'Case'], AT);

      expect(entries()).toEqual([
        watermark({ emptiedAt: AT }),
        watermark({ objectApiName: 'Contact' }),
        watermark({ targetOrgId: 'other-org' }),
      ]);
      store.recordWatermark('cfg-1', watermark());
      expect(entries()).toContainEqual(watermark());
      expect(entries()).not.toContainEqual(watermark({ emptiedAt: AT }));
    });

    it('change nothing of a configuration that keeps no watermark', () => {
      store.deltaStore().markEmptied?.('cfg-1', orgs, ['Account'], AT);
      expect(store.loadDelta('cfg-1').kind).toBe('none');
    });
  });

  describe('where a run keeps its watermarks and copied files', () => {
    it('keeps them beside a saved configuration, read back by the next run', () => {
      store.save(createSyncConfig());
      const delta = store.deltaStore();
      const files = store.fileStore();

      delta.record('cfg-1', watermark());
      files.record('cfg-1', copiedFile());

      expect(store.isSaved('cfg-1')).toBe(true);
      expect(delta.load('cfg-1')).toEqual({
        kind: 'stored',
        state: { version: 1, entries: [watermark()] },
      });
      expect(files.load('cfg-1')).toEqual({
        kind: 'stored',
        map: { version: 1, entries: [copiedFile()] },
      });
    });

    it('has nothing for a configuration that is not saved: no run of it is made again', () => {
      store.recordWatermark('cfg-1', watermark());
      store.recordFile('cfg-1', copiedFile());

      expect(store.isSaved('cfg-1')).toBe(false);
      expect(store.deltaStore().load('cfg-1')).toBeNull();
      expect(store.fileStore().load('cfg-1')).toBeNull();
    });
  });

  describe('the files a configuration copied', () => {
    it('keeps each file once per source file and pair of orgs, the last copy winning', () => {
      store.recordFile('cfg-1', copiedFile());
      store.recordFile('cfg-1', copiedFile({ sourceVersionId: fakeId('068', 2) }));
      store.recordFile('cfg-1', copiedFile({ targetOrgId: 'other-org' }));

      const kept = store.loadFiles('cfg-1');
      expect(kept.kind === 'stored' ? kept.map.entries : []).toEqual([
        copiedFile({ sourceVersionId: fakeId('068', 2) }),
        copiedFile({ targetOrgId: 'other-org' }),
      ]);
    });

    it('keeps them through "Run full next time": a full read copies none of them twice', () => {
      store.recordFile('cfg-1', copiedFile());

      store.clearDelta('cfg-1');

      expect(store.loadFiles('cfg-1').kind).toBe('stored');
    });

    it('deletes them with the configuration', () => {
      store.save(createSyncConfig());
      store.recordFile('cfg-1', copiedFile());

      store.delete('cfg-1');

      expect(store.loadFiles('cfg-1')).toEqual({ kind: 'none' });
    });

    it('forgets what was written in an org a sandbox refresh replaced: the copies, and when', () => {
      store.save(createSyncConfig());
      store.recordFile('cfg-1', copiedFile());
      store.recordFile('cfg-1', copiedFile({ targetOrgId: 'other-org' }));
      const writes = store.ownWritesStore();
      const own = {
        sourceOrgId: 'src-org',
        targetOrgId: 'tgt-org',
        objectApiName: 'Account',
        readUpTo: '2026-10-01T10:00:00.000Z',
        from: '2026-10-01T10:01:00.000Z',
        to: '2026-10-01T10:02:00.000Z',
        userId: fakeId('005', 1),
      };
      writes.record('cfg-1', own);
      writes.record('cfg-1', { ...own, targetOrgId: 'other-org' });

      store.forgetOrg('tgt-org');

      expect(writes.load('cfg-1')).toEqual([{ ...own, targetOrgId: 'other-org' }]);
      const kept = store.loadFiles('cfg-1');
      expect(kept.kind === 'stored' ? kept.map.entries : []).toEqual([
        copiedFile({ targetOrgId: 'other-org' }),
      ]);
    });

    it('marks the watermarks of an org a sandbox refresh replaced: the next delta run reads it whole, and its deletions from the watermark it had', () => {
      const config = createSyncConfig();
      const object: SyncObjectConfig = {
        objectApiName: 'Account',
        operation: 'upsert',
        externalIdField: 'ExtId__c',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 0,
      };
      store.save(config);
      store.recordWatermark('cfg-1', watermark());
      store.clearDelta('cfg-1');
      store.recordWatermark('cfg-1', watermark());
      store.recordWatermark('cfg-1', watermark({ targetOrgId: 'other-org' }));

      store.forgetOrg('tgt-org');

      const load = store.loadDelta('cfg-1');
      expect(load.kind === 'stored' ? load.state.entries : []).toEqual([
        { ...watermark(), refreshedAt: expect.any(String) },
        watermark({ targetOrgId: 'other-org' }),
      ]);
      const plan = planObjectRead(config, object, load);
      expect(plan).toMatchObject({ read: 'full', reason: 'target_refreshed' });
      expect(deletionsFrom(plan)).toBe(
        changedSinceLiteral(watermark().watermark, watermark().readAt),
      );

      // Recorded by the first good run in the new org, it is read from again.
      store.recordWatermark('cfg-1', watermark());
      expect(store.loadDelta('cfg-1')).toMatchObject({
        state: {
          entries: expect.arrayContaining([
            expect.not.objectContaining({ refreshedAt: expect.anything() }),
          ]),
        },
      });
    });

    it('marks the watermarks read from an org a sandbox refresh replaced, and keeps what was written elsewhere', () => {
      store.save(createSyncConfig());
      store.recordWatermark('cfg-1', watermark());
      store.recordFile('cfg-1', copiedFile());

      store.forgetOrg('src-org');

      const load = store.loadDelta('cfg-1');
      expect(load.kind === 'stored' ? load.state.entries : []).toEqual([
        { ...watermark(), sourceRefreshedAt: expect.any(String) },
      ]);
      expect(store.loadFiles('cfg-1').kind === 'stored').toBe(true);
    });

    it('forgets what was written in a target another org answers for, once', () => {
      const [was, is] = [fakeId('00D', 1), fakeId('00D', 2)];
      const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
      const files = () => {
        const kept = store.loadFiles('cfg-1');
        return kept.kind === 'stored' ? kept.map.entries.length : 0;
      };
      store.save(createSyncConfig());
      store.recordWatermark('cfg-1', watermark({ targetOrganizationId: was }));
      store.recordFile('cfg-1', copiedFile());

      store.deltaStore().meetOrgs?.('cfg-1', orgs, { target: was });
      expect(files()).toBe(1);
      store.deltaStore().meetOrgs?.('cfg-1', orgs, { target: is });
      expect(files()).toBe(0);
      expect(store.loadDelta('cfg-1')).toMatchObject({
        state: { entries: [{ refreshedAt: expect.any(String), targetOrganizationId: is }] },
      });

      // Copied again by a run that then failed: its watermark still says refreshed,
      // and the copy is in the org that answers.
      store.recordFile('cfg-1', copiedFile());
      store.deltaStore().meetOrgs?.('cfg-1', orgs, { target: is });
      expect(files()).toBe(1);
    });

    it('reads a record that is not one as unreadable, and refuses to write over it', () => {
      configStore.set(
        'sync:files:cfg-1',
        { version: 1, entries: [{ sourceId: 'x' }] },
        'syncFiles',
      );

      expect(store.loadFiles('cfg-1')).toMatchObject({ kind: 'unreadable' });
      expect(() => store.recordFile('cfg-1', copiedFile())).toThrow(
        'the record of copied files does not read',
      );
    });
  });

  describe('after a removal of what a run created', () => {
    const orgs = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };

    it('forgets the copies the removal deleted, between those orgs, and says which', () => {
      store.recordFile('cfg-1', copiedFile());
      store.recordFile(
        'cfg-1',
        copiedFile({ sourceId: fakeId('069', 2), targetId: fakeId('069', 8) }),
      );
      store.recordFile('cfg-1', copiedFile({ targetOrgId: 'other-org' }));

      // Named by its 15-character id: the same copy.
      const forgotten = store.forgetFiles('cfg-1', orgs, [fakeId('069', 9).slice(0, 15)]);

      expect(forgotten).toEqual([copiedFile()]);
      const kept = store.loadFiles('cfg-1');
      expect(kept.kind === 'stored' ? kept.map.entries : []).toEqual([
        copiedFile({ sourceId: fakeId('069', 2), targetId: fakeId('069', 8) }),
        copiedFile({ targetOrgId: 'other-org' }),
      ]);
    });

    it('writes nothing when none of the copies deleted is kept', () => {
      store.recordFile('cfg-1', copiedFile());
      configStore.set.mockClear();

      expect(store.forgetFiles('cfg-1', orgs, [fakeId('069', 5)])).toEqual([]);
      expect(configStore.set).not.toHaveBeenCalled();
    });

    it('has the next run read whole the objects whose copies went, between those orgs only', () => {
      store.recordWatermark('cfg-1', watermark());
      store.recordWatermark('cfg-1', watermark({ objectApiName: 'Contact' }));
      store.recordWatermark('cfg-1', watermark({ targetOrgId: 'other-org' }));

      const marked = store.markRemoved('cfg-1', orgs, ['Account'], '2026-10-14T08:00:00.000Z');

      expect(marked).toEqual(['Account']);
      const delta = store.loadDelta('cfg-1');
      expect(delta.kind === 'stored' ? delta.state.entries : []).toEqual([
        watermark({ removedAt: '2026-10-14T08:00:00.000Z' }),
        watermark({ objectApiName: 'Contact' }),
        watermark({ targetOrgId: 'other-org' }),
      ]);
    });

    it('marks nothing for an object without a watermark: its next run reads it whole anyway', () => {
      store.recordWatermark('cfg-1', watermark());

      expect(store.markRemoved('cfg-1', orgs, ['Contact'], '2026-10-14T08:00:00.000Z')).toEqual([]);
    });

    it('lets the next clean run record over the mark', () => {
      store.recordWatermark('cfg-1', watermark());
      store.markRemoved('cfg-1', orgs, ['Account'], '2026-10-14T08:00:00.000Z');

      store.recordWatermark('cfg-1', watermark({ watermark: '2026-10-14T09:00:00.000Z' }));

      const delta = store.loadDelta('cfg-1');
      expect(delta.kind === 'stored' ? delta.state.entries : []).toEqual([
        watermark({ watermark: '2026-10-14T09:00:00.000Z' }),
      ]);
    });
  });
});

/** A fake id: the object's prefix and a counter, the length of a real one. */
function fakeId(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(12, '0')}AAA`;
}

/** One file a run copied, as it is recorded. */
function copiedFile(overrides: Partial<SyncCopiedFile> = {}): SyncCopiedFile {
  return {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objectApiName: 'Account',
    kind: 'document',
    sourceId: fakeId('069', 1),
    targetId: fakeId('069', 9),
    sourceVersionId: fakeId('068', 1),
    linked: [fakeId('001', 9)],
    copiedAt: '2026-10-13T09:01:00.000Z',
    ...overrides,
  };
}

/** One object's watermark as a run records it. */
function watermark(overrides: Partial<SyncWatermark> = {}): SyncWatermark {
  return {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objectApiName: 'Account',
    watermark: '2026-10-13T09:00:00.000Z',
    fingerprint: 'a'.repeat(64),
    recordedAt: '2026-10-13T09:01:00.000Z',
    ...overrides,
  };
}
