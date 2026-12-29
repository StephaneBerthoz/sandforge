import { beforeEach, describe, expect, it } from 'vitest';

import { ConfigStore } from '../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from './InMemoryConfigStoreBackend.js';
import {
  earlierKeyOf,
  editStoppingPoint,
  keptByEarlierVersion,
  stoppingKeysOf,
  stoppingPointOf,
} from './keptMaskings.js';

describe('the stopping points a test reads', () => {
  const LINE = 'a'.repeat(32);
  let store: ConfigStore;

  beforeEach(() => {
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    store.set(`${earlierKeyOf('org-1', 'tpl-10')}`, { id: 'other' }, 'anonymizationCheckpoints');
  });

  const keep = (): void =>
    store.set(
      `${earlierKeyOf('org-1', 'tpl-1')}:${LINE}`,
      { id: 'run-1', asked: { line: LINE }, left: 5 },
      'anonymizationCheckpoints',
    );

  it('are those of the template alone, under the key of either version', () => {
    expect(stoppingPointOf(store, 'org-1', 'tpl-1')).toBeUndefined();
    keep();
    expect(stoppingPointOf(store, 'org-1', 'tpl-1')).toMatchObject({ id: 'run-1', left: 5 });
    store.set(earlierKeyOf('org-1', 'tpl-1'), { id: 'run-0' }, 'anonymizationCheckpoints');
    expect(stoppingKeysOf(store, 'org-1', 'tpl-1')).toHaveLength(2);
    expect(() => stoppingPointOf(store, 'org-1', 'tpl-1')).toThrow('2 maskings of tpl-1 stopped');
  });

  it('are changed where they are, or kept as an earlier version did', () => {
    expect(() => keptByEarlierVersion(store, 'org-1', 'tpl-1')).toThrow(
      'No masking of tpl-1 stopped',
    );
    expect(() => editStoppingPoint(store, 'org-1', 'tpl-1', (kept) => kept)).toThrow(
      'No masking of tpl-1 stopped',
    );
    keep();
    editStoppingPoint(store, 'org-1', 'tpl-1', (kept) => ({ ...kept, id: 'run-2' }));
    expect(stoppingPointOf(store, 'org-1', 'tpl-1')).toMatchObject({ id: 'run-2', left: 5 });

    keptByEarlierVersion(store, 'org-1', 'tpl-1');

    expect(stoppingKeysOf(store, 'org-1', 'tpl-1')).toEqual([earlierKeyOf('org-1', 'tpl-1')]);
    expect(stoppingPointOf(store, 'org-1', 'tpl-1')).toEqual({ id: 'run-2' });
  });
});
