/**
 * The removal of a Sync or a Seed run whose records someone else changed while
 * the run was still writing: a colleague's change is kept, counted and kept
 * again by the next removal; the target's own automation holds nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewSyncRun, removeSyncRun } from './SyncRunRemoval';
import { readRemovalState, type SyncRunKept, type SyncRunRemovalState } from './SyncRunCreations';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const COLLEAGUE = fakeId('005', 77);
const INTEGRATION = fakeId('005', 66);
const PLATFORM = fakeId('005', 88);
const ACCOUNTS = [1, 2, 3].map((n) => fakeId('001', n));
const CONTACTS = [1, 2].map((n) => fakeId('003', n));
const CASES = [1, 2, 3, 4, 5, 6].map((n) => fakeId('500', n));

/** When the run began: it wrote for a minute, eleven minutes ago. */
const BEGAN = Math.floor(Date.now() / 1000) * 1000 - 11 * 60_000;

/** `second` of the run, as the org dates a record. */
const sec = (second: number): string => new Date(BEGAN + second * 1000).toISOString();

/** The run: three accounts at its fifth second, two contacts at its tenth, six cases at its thirtieth. */
function run(state?: SyncRunRemovalState, found: Partial<SyncRunKept> = {}): SyncRunKept {
  return {
    ...found,
    runId: 'run-1',
    configId: 'cfg-1',
    configName: 'Accounts',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    startedAt: sec(0),
    firstWrittenAt: sec(5),
    lastWriteAt: sec(60),
    lastWrittenAt: sec(60),
    end: { at: sec(61), status: 'success' },
    runUserId: MEMORY_ORG_USER,
    created: [
      { objectApiName: 'Account', ids: ACCOUNTS },
      { objectApiName: 'Contact', ids: CONTACTS },
      { objectApiName: 'Case', ids: CASES },
    ],
    ...(state ? { removal: state } : {}),
  };
}

/** The target as the run left it. */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({
    Account: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
    ],
  });
  const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
  for (const Id of ACCOUNTS) org.add('Account', { Id, ...by }, sec(5));
  for (const [n, Id] of CONTACTS.entries()) {
    org.add('Contact', { Id, AccountId: ACCOUNTS[n], ...by }, sec(10));
  }
  for (const [n, Id] of CASES.entries()) {
    org.add('Case', { Id, AccountId: ACCOUNTS[n % 3], ...by }, sec(30));
  }
  for (const [Id, UserType, Name] of [
    [MEMORY_ORG_USER, 'Standard', 'Run'],
    [COLLEAGUE, 'Standard', 'Colleague'],
    [INTEGRATION, 'Standard', 'Integration'],
    [PLATFORM, 'AutomatedProcess', 'Automated Process'],
  ]) {
    org.add('User', { Id, UserType, Name });
  }
  return org;
}

/** Someone's change of a record at `second` of the run. */
function changed(
  org: MemoryRemovalOrg,
  objectApiName: string,
  id: string,
  second: number,
  by: string,
): void {
  org.edit(objectApiName, id, { Description: `changed at ${second}` }, by);
  org.touch(objectApiName, id, sec(second));
}

/** What the removals of the run did, written to its file and read back between two of them. */
function stateStore() {
  let state: SyncRunRemovalState = {};
  return {
    get state() {
      const read = readRemovalState(JSON.parse(JSON.stringify({ version: 1, ...state })));
      if (!read) throw new Error('The state a removal kept does not read back');
      return read;
    },
    updateRemoval: async (
      _runId: string,
      change: (s: SyncRunRemovalState) => SyncRunRemovalState,
    ) => {
      state = change(state);
    },
  };
}

describe('the removal of a run whose records someone changed while it wrote', () => {
  let org: MemoryRemovalOrg;
  let store: ReturnType<typeof stateStore>;

  /** What the run found changed before it wrote to it again. */
  let found: Pick<SyncRunKept, 'changedBefore'>;

  const remove = async (options: { includeChanged?: boolean; signal?: AbortSignal } = {}) => {
    const kept = Object.keys(store.state).length > 0 ? store.state : undefined;
    const { result } = await removeSyncRun({
      run: run(kept, found),
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      store,
      ...options,
    });
    return result;
  };
  const of = (result: Awaited<ReturnType<typeof remove>>, name: string) =>
    result.objects.find((object) => object.objectApiName === name);

  /** What an integration of the org does, twenty seconds after each record it is given. */
  const integrated = (): void => {
    for (const id of ACCOUNTS) changed(org, 'Account', id, 25, INTEGRATION);
    for (const id of CONTACTS) changed(org, 'Contact', id, 30, INTEGRATION);
    for (const id of CASES) changed(org, 'Case', id, 50, INTEGRATION);
  };

  beforeEach(() => {
    found = {};
    org = target();
    store = stateStore();
  });

  it('keeps the case a colleague changed, with its account, twice, and takes it once told to', async () => {
    changed(org, 'Case', CASES[0], 50, COLLEAGUE);

    const first = await remove();

    expect(first.status).toBe('partial');
    expect(of(first, 'Case')).toMatchObject({ deleted: 5, keptChanged: 1, keptChangedDuring: 1 });
    expect(of(first, 'Account')).toMatchObject({ deleted: 2, keptDependents: 1 });
    expect(org.all('Case').map((row) => row.Id)).toEqual([CASES[0]]);

    // Alone among what is left, the case is still theirs: counted by the first.
    const second = await remove();
    expect(of(second, 'Case')).toMatchObject({ deleted: 0, keptChanged: 1, keptChangedDuring: 1 });
    expect(org.all('Case').map((row) => row.Id)).toEqual([CASES[0]]);

    await remove({ includeChanged: true });
    expect(org.all('Case')).toEqual([]);
    expect(org.all('Account')).toEqual([]);
  });

  it('keeps the account a colleague changed before the run gave it its parent, twice, though the run was the last to write to it', async () => {
    changed(org, 'Account', ACCOUNTS[2], 45, MEMORY_ORG_USER);
    const before = [{ id: ACCOUNTS[2], at: sec(35), by: COLLEAGUE }];
    found = { changedBefore: [{ objectApiName: 'Account', records: 0, by: [], before }] };

    const { outcome } = await previewSyncRun({
      run: run(undefined, found),
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
    });
    const first = await remove();
    const second = await remove();

    for (const object of [
      outcome.preview?.objects.find((each) => each.objectApiName === 'Account'),
      of(first, 'Account'),
      of(second, 'Account'),
    ]) {
      expect(object).toMatchObject({ keptChanged: 1, keptChangedDuring: 1 });
    }
    expect(org.all('Account').map((row) => row.Id)).toEqual([ACCOUNTS[2]]);

    await remove({ includeChanged: true });
    expect(org.all('Account')).toEqual([]);
  });

  it('keeps for the next removal who had changed what, out of all the run created', async () => {
    changed(org, 'Account', ACCOUNTS[0], 20, COLLEAGUE);

    await remove();

    expect(store.state.removalSpans?.[0]?.counted).toEqual({
      parts: ['run-1'],
      lastModified: expect.arrayContaining([
        {
          objectApiName: 'Account',
          records: 3,
          by: expect.arrayContaining([{ userId: COLLEAGUE, records: 1, soon: 0 }]),
        },
        expect.objectContaining({ objectApiName: 'Contact', records: 2 }),
        expect.objectContaining({ objectApiName: 'Case', records: 6 }),
      ]),
    });
  });

  it('takes everything of an org whose integration writes to each record it is given, and names it', async () => {
    integrated();

    const result = await remove();

    expect(result.status).toBe('success');
    expect(of(result, 'Case')).toMatchObject({
      deleted: 6,
      keptChanged: 0,
      redatedByAutomation: { count: 6, users: [INTEGRATION] },
    });
    expect(of(result, 'Account')?.redatedByAutomation).toEqual({ count: 3, users: [INTEGRATION] });
    expect(org.all('Case')).toEqual([]);
    expect(org.all('Account')).toEqual([]);
  });

  it('takes the integration’s records of a removal cut part way, run again', async () => {
    integrated();
    const stop = new AbortController();
    org.beforeDelete = () => stop.abort();

    const cut = await remove({ signal: stop.signal });
    expect(cut.status).toBe('cancelled');
    expect(org.all('Case')).toEqual([]);
    expect(org.all('Account')).toHaveLength(3);

    org.beforeDelete = undefined;
    const again = await remove();
    expect(again.status).toBe('success');
    expect(org.all('Account')).toEqual([]);
  });

  it('takes what the platform’s own user changed, as the run’s', async () => {
    changed(org, 'Case', CASES[0], 55, PLATFORM);

    expect((await remove()).status).toBe('success');
    expect(org.all('Case')).toEqual([]);
  });

  it('says in the preview what the removal then does', async () => {
    changed(org, 'Case', CASES[0], 50, COLLEAGUE);

    const { outcome } = await previewSyncRun({
      run: run(),
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
    });

    const cases = outcome.preview?.objects.find((object) => object.objectApiName === 'Case');
    expect(cases).toMatchObject({ toDelete: 5, keptChanged: 1, keptChangedDuring: 1 });
  });
});
