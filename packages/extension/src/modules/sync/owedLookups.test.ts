import { describe, expect, it, vi } from 'vitest';
import { LookupsOwedByRun } from './owedLookups.js';
import type { SyncIdMapStore } from './SyncIdMap.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORGS = { sourceOrgId: 'src-org', targetOrgId: 'tgt-org' };
const PRIMARY = 'Primary_Contact__c';

/** A store that keeps what it is told, every method of one. */
function storeOf() {
  return {
    load: vi.fn(async () => new Map<string, string>()),
    record: vi.fn(async () => undefined),
    linked: vi.fn(async () => new Set<string>()),
    forget: vi.fn(async () => 0),
    owed: vi.fn(async () => new Map()),
    settleOwed: vi.fn(async () => undefined),
  } satisfies SyncIdMapStore;
}

describe('LookupsOwedByRun', () => {
  it('notes the lookups an insert left unset with the pair of their record, in the same call, once', async () => {
    const owing = new LookupsOwedByRun();
    const store = storeOf();
    const owedStore = owing.storeOf(store);
    owing.owe('insert', [
      { id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) },
      // The same lookup twice is owed once, whatever the case it is named in.
      { id: fakeId('001', 901), field: PRIMARY.toLowerCase(), parent: fakeId('003', 1) },
      { id: fakeId('001', 902), field: PRIMARY, parent: fakeId('003', 2) },
    ]);

    // Named by its fifteen characters, as the pairs may name it.
    await owedStore.record(
      'cfg',
      ORGS,
      'Account',
      [[fakeId('001', 1), fakeId('001', 901).slice(0, 15)]],
      false,
    );
    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false);
    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 3), fakeId('001', 903)]], false);

    expect(store.record.mock.calls).toEqual([
      [
        'cfg',
        ORGS,
        'Account',
        [[fakeId('001', 1), fakeId('001', 901).slice(0, 15)]],
        false,
        [{ target: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) }],
      ],
      ['cfg', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false],
      ['cfg', ORGS, 'Account', [[fakeId('001', 3), fakeId('001', 903)]], false],
    ]);
  });

  it('owes nothing of an upsert or an update, which the next run writes again, nor through a link', async () => {
    const owing = new LookupsOwedByRun();
    const store = storeOf();
    const owedStore = owing.storeOf(store);
    owing.owe('upsert', [{ id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) }]);
    owing.owe('update', [{ id: fakeId('001', 901), field: PRIMARY, parent: fakeId('003', 1) }]);
    owing.owe('insert', [{ id: fakeId('001', 902), field: PRIMARY, parent: fakeId('003', 2) }]);

    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 1), fakeId('001', 901)]], false);
    await owedStore.record('cfg', ORGS, 'Account', [[fakeId('001', 2), fakeId('001', 902)]], true);

    expect(store.record.mock.calls.map((call) => call.length)).toEqual([5, 5]);
  });

  it('hands every other call to the store it stands for, and nothing for no store', async () => {
    const owing = new LookupsOwedByRun();
    const store = storeOf();
    const owedStore = owing.storeOf(store);

    await owedStore.load('cfg', ORGS);
    await owedStore.linked?.('cfg', ORGS);
    await owedStore.forget?.('cfg', ORGS, [fakeId('001', 901)]);
    await owedStore.owed?.('cfg', ORGS);
    await owedStore.settleOwed?.('cfg', ORGS, 'Account', []);

    expect(store.load).toHaveBeenCalledWith('cfg', ORGS);
    expect(store.linked).toHaveBeenCalledWith('cfg', ORGS);
    expect(store.forget).toHaveBeenCalledWith('cfg', ORGS, [fakeId('001', 901)]);
    expect(store.owed).toHaveBeenCalledWith('cfg', ORGS);
    expect(store.settleOwed).toHaveBeenCalledWith('cfg', ORGS, 'Account', []);
    expect(owing.storeOf(undefined)).toBeUndefined();
    const bare = owing.storeOf({ load: store.load, record: store.record });
    expect(Object.keys(bare).sort()).toEqual(['load', 'record']);
  });
});
