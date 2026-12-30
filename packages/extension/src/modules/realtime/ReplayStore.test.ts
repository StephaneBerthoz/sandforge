import { describe, it, expect } from 'vitest';
import { ReplayStore } from './ReplayStore';

function memoryConfigStore() {
  const data = new Map<string, { raw: string; category: string }>();
  return {
    data,
    get: <T>(key: string): T | undefined => {
      const entry = data.get(key);
      return entry === undefined ? undefined : (JSON.parse(entry.raw) as T);
    },
    set: <T>(key: string, value: T, category = 'general'): void => {
      data.set(key, { raw: JSON.stringify(value), category });
    },
    delete: (key: string): boolean => data.delete(key),
    getByCategory: (category: string): Record<string, unknown> =>
      Object.fromEntries(
        [...data]
          .filter(([, e]) => e.category === category)
          .map(([k, e]) => [k, JSON.parse(e.raw)]),
      ),
  };
}

describe('ReplayStore', () => {
  it('remembers how far each channel of an org was read, across instances', () => {
    const configStore = memoryConfigStore();
    new ReplayStore(configStore, 'org-a').save(new Map([['/data/LeadChangeEvent', 30_071_891]]));

    const next = new ReplayStore(configStore, 'org-a');
    expect(next.get('/data/LeadChangeEvent')).toBe(30_071_891);
    expect(next.get('/data/ContactChangeEvent')).toBeUndefined();
  });

  it('moves one channel on without losing the others', () => {
    const configStore = memoryConfigStore();
    const store = new ReplayStore(configStore, 'org-a');
    store.save(
      new Map([
        ['/data/LeadChangeEvent', 10],
        ['/data/ContactChangeEvent', 20],
      ]),
    );
    store.save(new Map([['/data/LeadChangeEvent', 11]]));

    expect(store.get('/data/LeadChangeEvent')).toBe(11);
    expect(store.get('/data/ContactChangeEvent')).toBe(20);
  });

  it('keeps each org to itself, and forgets one on request', () => {
    const configStore = memoryConfigStore();
    new ReplayStore(configStore, 'org-a').save(new Map([['/data/LeadChangeEvent', 1]]));
    new ReplayStore(configStore, 'org-b').save(new Map([['/data/LeadChangeEvent', 2]]));

    new ReplayStore(configStore, 'org-a').forget();

    expect(new ReplayStore(configStore, 'org-a').get('/data/LeadChangeEvent')).toBeUndefined();
    expect(new ReplayStore(configStore, 'org-b').get('/data/LeadChangeEvent')).toBe(2);
  });

  it('remembers when a channel was first listened to with no change yet', () => {
    const configStore = memoryConfigStore();
    new ReplayStore(configStore, 'org-a').markSince('/data/LeadChangeEvent', 1_000);
    new ReplayStore(configStore, 'org-a').markSince('/data/LeadChangeEvent', 2_000);

    const next = new ReplayStore(configStore, 'org-a');
    expect(next.since('/data/LeadChangeEvent')).toBe(1_000);
    expect(next.get('/data/LeadChangeEvent')).toBeUndefined();
    expect(next.since('/data/ContactChangeEvent')).toBeUndefined();
  });

  it('remembers until when a channel was listened to, never an earlier moment', () => {
    const store = new ReplayStore(memoryConfigStore(), 'org-a', 'org-b');
    store.markSince('/data/LeadChangeEvent', 1_000);
    store.quietUntil('/data/LeadChangeEvent', 5_000);
    store.quietUntil('/data/LeadChangeEvent', 3_000);
    expect(store.since('/data/LeadChangeEvent')).toBe(5_000);

    // One with a point to resume from, beside it.
    store.save(new Map([['/data/CaseChangeEvent', 7]]));
    store.quietUntil('/data/CaseChangeEvent', 6_000);
    expect(store.since('/data/CaseChangeEvent')).toBe(6_000);
    expect(store.get('/data/CaseChangeEvent')).toBe(7);
  });

  it('keeps the points of each target apart, and those of a session that writes nothing', () => {
    // Shared by every session of the source org, a watch-only session or one
    // writing to another org moved the points on past changes the first
    // target never got.
    const configStore = memoryConfigStore();
    new ReplayStore(configStore, 'org-a', 'target-1').save(new Map([['/data/LeadChangeEvent', 1]]));
    new ReplayStore(configStore, 'org-a', 'target-2').save(new Map([['/data/LeadChangeEvent', 2]]));
    new ReplayStore(configStore, 'org-a', 'watch').save(new Map([['/data/LeadChangeEvent', 3]]));

    expect(new ReplayStore(configStore, 'org-a', 'target-1').get('/data/LeadChangeEvent')).toBe(1);
    expect(new ReplayStore(configStore, 'org-a', 'target-2').get('/data/LeadChangeEvent')).toBe(2);
    expect(new ReplayStore(configStore, 'org-a', 'watch').get('/data/LeadChangeEvent')).toBe(3);
  });

  it('resumes from the point an earlier version kept for the whole org until it has its own', () => {
    const configStore = memoryConfigStore();
    configStore.set('realtime:replay:org-a', { '/data/LeadChangeEvent': 40 }, 'realtime');

    const store = new ReplayStore(configStore, 'org-a', 'target-1');
    expect(store.get('/data/LeadChangeEvent')).toBe(40);
    store.save(new Map([['/data/LeadChangeEvent', 41]]));
    expect(store.get('/data/LeadChangeEvent')).toBe(41);
  });

  it('forgets every point of an org, whatever it was read for, and no other org’s', () => {
    const configStore = memoryConfigStore();
    configStore.set('realtime:replay:org-a', { '/data/LeadChangeEvent': 40 }, 'realtime');
    new ReplayStore(configStore, 'org-a', 'target-1').save(new Map([['/data/LeadChangeEvent', 1]]));
    new ReplayStore(configStore, 'org-a', 'watch').save(new Map([['/data/LeadChangeEvent', 3]]));
    new ReplayStore(configStore, 'org-ab', 'target-1').save(
      new Map([['/data/LeadChangeEvent', 9]]),
    );

    new ReplayStore(configStore, 'org-a').forget();

    expect([...configStore.data.keys()]).toEqual(['realtime:replay:org-ab:target-1']);
  });

  it('ignores a stored position that is not a number', () => {
    const configStore = memoryConfigStore();
    configStore.set('realtime:replay:org-a', { '/data/LeadChangeEvent': 'soon' });

    expect(new ReplayStore(configStore, 'org-a').get('/data/LeadChangeEvent')).toBeUndefined();
  });
});
