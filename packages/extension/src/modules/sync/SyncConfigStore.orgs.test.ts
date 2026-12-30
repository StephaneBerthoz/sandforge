/**
 * What a saved configuration keeps between two orgs, as a run of the command
 * line reads it, which names its orgs by aliases: watermarks, the names it
 * awaits, texts owed, copied files and the dates of its writes are found by
 * the Organization Ids of the two orgs, whichever aliases kept them.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { SyncConfig } from '@sandforge/shared';
import { fakeId } from '../../test/sampleSource.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { SyncConfigStore } from './SyncConfigStore.js';
import type { SyncWatermark } from './SyncDelta.js';
import type { SyncCopiedFile } from './SyncFiles.js';
import { SYNC_FILE_MAP_MAX } from './SyncFiles.js';
import type { OwnWrite } from './ownWrites.js';
import type { RunOrgs } from './runOrganization.js';
import { configOrgsOf } from './SyncRunCreations.js';

const [SOURCE, TARGET, OTHER] = [1, 2, 3].map((n) => fakeId('00D', n));
const IDS = { sourceOrganizationId: SOURCE, targetOrganizationId: TARGET };
const RUN: RunOrgs = { sourceOrgId: 'prod', targetOrgId: 'uat', ...IDS };
/** The same two orgs under other aliases. */
const RENAMED: RunOrgs = { sourceOrgId: 'ci-prod', targetOrgId: 'ci-uat', ...IDS };
/** The aliases of the first run, one of them another org's since. */
const REPOINTED: RunOrgs = { ...RUN, targetOrganizationId: OTHER };

const names = ({ sourceOrgId, targetOrgId }: RunOrgs) => ({ sourceOrgId, targetOrgId });
const watermark = (run: RunOrgs, more: Partial<SyncWatermark> = {}): SyncWatermark => ({
  ...names(run),
  objectApiName: 'Account',
  watermark: '2026-10-14T08:00:00.000Z',
  fingerprint: 'a'.repeat(64),
  recordedAt: '2026-10-14T08:01:00.000Z',
  ...more,
});
const copied = (run: RunOrgs, n: number, more: Partial<SyncCopiedFile> = {}): SyncCopiedFile => ({
  ...names(run),
  objectApiName: 'Account',
  kind: 'document',
  sourceId: fakeId('069', n),
  targetId: fakeId('069', 900 + n),
  linked: [],
  copiedAt: '2026-10-14T08:01:00.000Z',
  ...more,
});

const written = (run: RunOrgs): OwnWrite => ({
  ...names(run),
  objectApiName: 'Account',
  readUpTo: '2026-10-14T07:59:00.000Z',
  from: '2026-10-14T08:00:00.000Z',
  to: '2026-10-14T08:01:00.000Z',
  userId: fakeId('005', 1),
});

/** A store of settings in memory, as a file keeps them. */
function memoryStore(): ConfigStore {
  const kept = new Map<string, string>();
  return {
    get: (key: string) => {
      const value = kept.get(key);
      return value === undefined ? undefined : (JSON.parse(value) as unknown);
    },
    set: (key: string, value: unknown) => void kept.set(key, JSON.stringify(value)),
    delete: (key: string) => kept.delete(key),
    has: (key: string) => kept.has(key),
    getKeysByPrefix: (prefix: string) => [...kept.keys()].filter((key) => key.startsWith(prefix)),
  } as unknown as ConfigStore;
}

describe('what a configuration keeps between two orgs, under other aliases of them', () => {
  let store: SyncConfigStore;
  const marks = (run: RunOrgs) => {
    const load = store.deltaStore(run).load('cfg-1');
    return load?.kind === 'stored' ? load.state.entries : [];
  };
  const marksOf = (run: RunOrgs) =>
    marks(run).filter(
      (entry) => entry.sourceOrgId === run.sourceOrgId && entry.targetOrgId === run.targetOrgId,
    );
  const filesOf = (run: RunOrgs) => {
    const load = store.fileStore(run).load('cfg-1');
    return (load?.kind === 'stored' ? load.map.entries : [])
      .filter(
        (entry) => entry.sourceOrgId === run.sourceOrgId && entry.targetOrgId === run.targetOrgId,
      )
      .map(({ sourceId, targetId }) => [sourceId, targetId]);
  };

  beforeEach(() => {
    store = new SyncConfigStore(memoryStore());
    store.save({ id: 'cfg-1', name: 'Nightly', objects: [] } as unknown as SyncConfig);
  });

  it('hands a run the watermark of its orgs, and keeps one of them once it records its own', () => {
    store.deltaStore(RUN).record('cfg-1', watermark(RUN));

    expect(marksOf(RENAMED)).toEqual([{ ...watermark(RENAMED), ...IDS }]);

    const later = watermark(RENAMED, { watermark: '2026-10-15T08:00:00.000Z' });
    store.deltaStore(RENAMED).record('cfg-1', later);
    expect(marks(RUN)).toEqual([{ ...later, ...IDS, ...names(RUN) }]);
  });

  it('hands it the names awaited and the texts owed of its orgs, settled under either alias', () => {
    const textsOwed = { since: '2026-10-13T09:00:00.000Z', names: ['Contact'] };
    store.deltaStore(RUN).record('cfg-1', watermark(RUN, { textsOwed }));
    store.deltaStore(RUN).awaitNames?.('cfg-1', { ...names(RUN), objects: ['Contact'] });

    const load = store.deltaStore(RENAMED).load('cfg-1');
    expect(load).toMatchObject({
      state: { awaitedNames: [{ ...names(RENAMED), ...IDS, objects: ['Contact'] }] },
    });
    expect(marksOf(RENAMED)[0]?.textsOwed).toEqual(textsOwed);
    store.deltaStore(RENAMED).settleTexts?.('cfg-1', names(RENAMED), 'Account');
    expect(marksOf(RUN)).toEqual([{ ...watermark(RUN), ...IDS }]);
    store.deltaStore(RENAMED).awaitNames?.('cfg-1', { ...names(RENAMED), objects: [] });
    expect(store.deltaStore(RUN).load('cfg-1')).not.toHaveProperty('state.awaitedNames');
  });

  it('keeps an object found emptied in the target, whichever alias the run that found it used', () => {
    store.deltaStore(RUN).record('cfg-1', watermark(RUN));

    const emptiedAt = '2026-10-15T08:00:00.000Z';
    store.deltaStore(RENAMED).markEmptied?.('cfg-1', names(RENAMED), ['Account'], emptiedAt);

    expect(marksOf(RUN)).toEqual([{ ...watermark(RUN), ...IDS, emptiedAt }]);
  });

  it('hands it the files copied between its orgs, and none a second time', () => {
    store.fileStore(RUN).record('cfg-1', copied(RUN, 1));
    store.fileStore(RENAMED).record('cfg-1', copied(RENAMED, 2));
    store.fileStore(RENAMED).record('cfg-1', copied(RENAMED, 1, { targetId: fakeId('069', 950) }));

    const both = [
      [fakeId('069', 2), fakeId('069', 902)],
      [fakeId('069', 1), fakeId('069', 950)],
    ];
    expect(filesOf(RUN)).toEqual(both);
    expect(filesOf(RENAMED)).toEqual(both);
  });

  it('hands it when its runs wrote to its orgs', () => {
    const write = written(RUN);
    store.ownWritesStore(RUN).record('cfg-1', write);

    expect(store.ownWritesStore(RENAMED).load('cfg-1')).toEqual([
      { ...write, ...IDS, ...names(RENAMED) },
    ]);
  });

  it('gives none of them to another org one of its aliases names since, nor loses them for it', () => {
    store.deltaStore(RUN).record('cfg-1', watermark(RUN));
    store.fileStore(RUN).record('cfg-1', copied(RUN, 1));

    // Said as an org replaced, so its objects are read whole, and says why.
    expect(marksOf(REPOINTED)).toEqual([
      expect.objectContaining({ refreshedAt: expect.any(String), targetOrganizationId: OTHER }),
    ]);
    expect(filesOf(REPOINTED)).toEqual([]);
    store
      .deltaStore(REPOINTED)
      .meetOrgs?.('cfg-1', names(REPOINTED), { source: SOURCE, target: OTHER });
    store
      .fileStore(REPOINTED)
      .record('cfg-1', copied(REPOINTED, 1, { targetId: fakeId('069', 950) }));

    // The alias given back to the first org, or that org under another one.
    for (const run of [RUN, RENAMED]) {
      expect(filesOf(run)).toEqual([[fakeId('069', 1), fakeId('069', 901)]]);
    }
  });

  it('gives a source refreshed since what its runs kept, under its alias and those it had with it', () => {
    const refreshed: RunOrgs = { ...RUN, sourceOrganizationId: OTHER };
    const renamed: RunOrgs = {
      ...RENAMED,
      sourceOrganizationId: OTHER,
      sourcesBefore: [{ sourceOrgId: 'prod', sourceOrganizationId: OTHER }],
    };
    const textsOwed = { since: '2026-10-13T09:00:00.000Z', names: ['Contact'] };
    store.deltaStore(RUN).record('cfg-1', watermark(RUN, { textsOwed }));
    store.deltaStore(RUN).awaitNames?.('cfg-1', { ...names(RUN), objects: ['Contact'] });
    store.fileStore(RUN).record('cfg-1', copied(RUN, 1));
    store.ownWritesStore(RUN).record('cfg-1', written(RUN));

    for (const run of [refreshed, renamed]) {
      // Read whole, its records being another org's, which the run says.
      expect(marksOf(run)).toEqual([
        expect.objectContaining({ sourceRefreshedAt: expect.any(String), textsOwed }),
      ]);
      expect(filesOf(run)).toEqual([[fakeId('069', 1), fakeId('069', 901)]]);
      expect(store.ownWritesStore(run).load('cfg-1')).toHaveLength(1);
    }
    store.deltaStore(renamed).settleTexts?.('cfg-1', names(renamed), 'Account');
    expect(marksOf(refreshed)[0]).not.toHaveProperty('textsOwed');
    store.deltaStore(renamed).awaitNames?.('cfg-1', { ...names(renamed), objects: [] });
    expect(store.loadDelta('cfg-1')).not.toHaveProperty('state.awaitedNames');
    // One of each, whichever of them recorded it last, and what the source was never kept.
    store.fileStore(renamed).record('cfg-1', copied(renamed, 1, { targetId: fakeId('069', 950) }));
    expect(filesOf(refreshed)).toEqual([[fakeId('069', 1), fakeId('069', 950)]]);
    store.deltaStore(renamed).record('cfg-1', watermark(renamed));
    const load = store.loadDelta('cfg-1');
    expect(load).toMatchObject({ state: { entries: [names(renamed)] } });
    expect(JSON.stringify([load, store.loadFiles('cfg-1')])).not.toContain('sourcesBefore');
  });

  it('has read whole what a removal took of a source before its refresh', () => {
    const at = '2026-10-15T08:00:00.000Z';
    const refreshed: RunOrgs = { ...RUN, sourceOrganizationId: OTHER };
    store.deltaStore(refreshed).record('cfg-1', watermark(refreshed));

    expect(store.markRemoved('cfg-1', RUN, ['Account'], at)).toEqual(['Account']);

    const renamed: RunOrgs = { ...RENAMED, sourceOrganizationId: OTHER };
    store.deltaStore({ ...renamed, sourcesBefore: [RUN] }).record('cfg-1', watermark(renamed));
    expect(store.markRemoved('cfg-1', RUN, ['Account'], at)).toEqual([]);
    const known = { ...RUN, sourcesBefore: [{ sourceOrgId: 'prod', sourceOrganizationId: OTHER }] };
    expect(store.markRemoved('cfg-1', known, ['Account'], at)).toEqual(['Account']);
  });

  it('finds what an earlier version kept under the names alone, and under any alias once said', () => {
    store.recordWatermark('cfg-1', watermark(RUN));
    store.recordFile('cfg-1', copied(RUN, 1));
    store.ownWritesStore().record('cfg-1', written(RUN));
    expect(marksOf(RUN)).toHaveLength(1);
    expect(filesOf(RUN)).toHaveLength(1);
    expect(marksOf(RENAMED)).toEqual([]);

    store.sayOrgs('cfg-1', RUN);

    expect(marksOf(RENAMED)).toHaveLength(1);
    expect(filesOf(RENAMED)).toHaveLength(1);
    expect(store.ownWritesStore(RENAMED).load('cfg-1')).toEqual([
      expect.objectContaining(names(RENAMED)),
    ]);
  });

  it('forgets the files a removal took and has their objects read whole, whichever alias kept them', () => {
    store.deltaStore(RUN).record('cfg-1', watermark(RUN));
    store.fileStore(RUN).record('cfg-1', copied(RUN, 1));
    store.fileStore(REPOINTED).record('cfg-1', copied(REPOINTED, 1));

    // The run's summary says its source by an alias alone.
    const removed = { ...names(RENAMED), targetOrganizationId: TARGET };
    expect(store.forgetFiles('cfg-1', removed, [fakeId('069', 901)])).toHaveLength(1);
    expect(store.markRemoved('cfg-1', removed, ['Account'], '2026-10-15T08:00:00.000Z')).toEqual([
      'Account',
    ]);

    expect(filesOf(RUN)).toEqual([]);
    expect(filesOf(REPOINTED)).toHaveLength(1);
    expect(marksOf(RENAMED)[0]?.removedAt).toBe('2026-10-15T08:00:00.000Z');
  });

  it('makes room in a full record of files with those of an org its alias named before', () => {
    const config = memoryStore();
    store = new SyncConfigStore(config);
    store.save({ id: 'cfg-1', name: 'Nightly', objects: [] } as unknown as SyncConfig);
    const entries = Array.from({ length: SYNC_FILE_MAP_MAX }, (_, n) => ({
      ...copied(RUN, n + 1, { targetId: fakeId('069', 1) }),
      ...IDS,
    }));
    config.set('sync:files:cfg-1', { version: 1, entries }, 'syncFiles');

    expect(() => store.fileStore(RENAMED).record('cfg-1', copied(RENAMED, 0))).toThrow('already');
    store.fileStore(REPOINTED).record('cfg-1', copied(REPOINTED, 1));

    expect(filesOf(REPOINTED)).toHaveLength(1);
    expect(filesOf(RUN)).toEqual([]);
  });
});

describe('what a configuration of the panel keeps, whose registry names an org by an id a refresh leaves', () => {
  /** The names of the two orgs in the registry, and the ids they answer with. */
  const [FROM, TO, LIVE_FROM, LIVE_TO] = [4, 5, 6, 7].map((n) => fakeId('00D', n));
  const PANEL: RunOrgs = { sourceOrgId: FROM, targetOrgId: TO };
  const AT = '2026-10-15T08:00:00.000Z';
  const textsOwed = { since: '2026-10-13T09:00:00.000Z', names: ['Contact'] };
  let store: SyncConfigStore;
  const kept = () => {
    const load = store.loadDelta('cfg-1');
    return load.kind === 'stored' ? load.state.entries : [];
  };

  beforeEach(() => {
    store = new SyncConfigStore(memoryStore());
    store.save({ id: 'cfg-1', name: 'Nightly', objects: [] } as unknown as SyncConfig);
  });

  // The org refreshed since it was registered: the id it answers with is not its name.
  describe.each([
    ['the target', { sourceOrganizationId: FROM, targetOrganizationId: LIVE_TO }],
    ['the source', { sourceOrganizationId: LIVE_FROM, targetOrganizationId: TO }],
    ['both orgs', { sourceOrganizationId: LIVE_FROM, targetOrganizationId: LIVE_TO }],
  ])('%s refreshed', (_, ids) => {
    beforeEach(() => {
      store.deltaStore().record('cfg-1', watermark(PANEL, { ...ids, textsOwed }));
    });

    it.each([
      ['the id its source answers with', ids.sourceOrganizationId],
      // Signed in again outside the panel, which holds the id of before still.
      ['the id its source had before', FROM],
      ['no id of its source', undefined],
    ])('has an object read whole after the removal of a run that says %s', (_how, sourceId) => {
      const removed = configOrgsOf({
        ...PANEL,
        ...(sourceId !== undefined ? { sourceOrganizationId: sourceId } : {}),
      });

      expect(store.markRemoved('cfg-1', removed, ['Account'], AT)).toEqual(['Account']);

      expect(kept()).toEqual([expect.objectContaining({ removedAt: AT })]);
    });

    it('has the texts owed settled by a run that read the object whole', () => {
      store.deltaStore().settleTexts?.('cfg-1', PANEL, 'Account');

      expect(kept()).toHaveLength(1);
      expect(kept()[0]).not.toHaveProperty('textsOwed');
    });

    it('keeps one watermark of an object, whether or not the orgs said their ids', () => {
      const later = watermark(PANEL, { watermark: '2026-10-15T08:00:00.000Z' });
      store.deltaStore().record('cfg-1', later);
      expect(kept()).toEqual([later]);

      store.deltaStore().record('cfg-1', { ...later, ...ids });
      expect(kept()).toEqual([{ ...later, ...ids }]);

      // Nor of the orgs that answered before, which the registry names alike.
      const before = { ...later, sourceOrganizationId: FROM, targetOrganizationId: TO };
      store.deltaStore().record('cfg-1', before);
      expect(kept()).toEqual([before]);
    });
  });

  it('is of two orgs still where the registry names two', () => {
    store.deltaStore().record('cfg-1', watermark(PANEL, { targetOrganizationId: LIVE_TO }));
    const other = { ...PANEL, targetOrgId: OTHER };

    expect(store.markRemoved('cfg-1', other, ['Account'], AT)).toEqual([]);
    store.deltaStore().record('cfg-1', watermark(other));
    expect(kept()).toHaveLength(2);
  });
});
