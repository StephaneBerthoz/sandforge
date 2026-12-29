import { beforeEach, describe, expect, it } from 'vitest';
import type { SyncConfig } from '@sandforge/shared';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { NamesAwaited, type NamesOfARun } from './namesAwaited.js';
import { SyncConfigStore } from './SyncConfigStore.js';

/*
 * One saved configuration run into several sandboxes, as a job that takes its
 * target from the line does: each pair of orgs awaits names of its own.
 */

const CONFIG: SyncConfig = {
  id: 'cfg-1',
  name: 'Contacts',
  sourceOrgId: 'SRC',
  targetOrgId: 'DEV',
  direction: 'source_to_target',
  conflictStrategy: 'source_wins',
  objects: [],
  createdAt: '2026-01-05T09:00:00.000Z',
  updatedAt: '2026-01-05T09:00:00.000Z',
} as unknown as SyncConfig;

const missing = (...objects: string[]): NamesOfARun => ({
  namesAsked: true,
  namesMissing: objects.length > 0,
  namesMissedForNow: new Set(objects),
});

describe('the names a configuration awaits, run into several orgs', () => {
  let store: SyncConfigStore;

  beforeEach(() => {
    store = new SyncConfigStore(new ConfigStore(new InMemoryConfigStoreBackend()));
    store.save(CONFIG);
  });

  /** One run into `targetOrgId`, its names read or not: whether its watermarks stayed. */
  function ran(targetOrgId: string, names: NamesOfARun): boolean {
    const awaited = new NamesAwaited(
      { id: CONFIG.id, sourceOrgId: CONFIG.sourceOrgId, targetOrgId },
      names,
      store.deltaStore(),
      store.loadDelta(CONFIG.id),
    );
    const held = awaited.holds;
    awaited.keep(false);
    return held;
  }

  it('holds the watermarks of each pair of orgs once, a run into another org between two', () => {
    expect(ran('DEV', missing('Contact'))).toBe(true);
    expect(ran('UAT', missing('Contact'))).toBe(true);

    // Each was awaited once: held again, every record would be written at every run.
    expect(ran('DEV', missing('Contact'))).toBe(false);
    expect(ran('UAT', missing('Contact'))).toBe(false);
  });

  it('awaits those of one pair still, once a run into another org read them all', () => {
    expect(ran('DEV', missing('Contact'))).toBe(true);
    expect(ran('UAT', missing())).toBe(false);

    expect(ran('DEV', missing('Contact'))).toBe(false);
    // Read at last, they are awaited afresh.
    expect(ran('DEV', missing())).toBe(false);
    expect(ran('DEV', missing('Contact'))).toBe(true);
  });
});
