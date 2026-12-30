/**
 * What the removal of a Sync run gives back of the records it wrote over, when
 * someone else changed them while the run was still writing: a colleague's
 * value stays, counted, and stays again at the next removal; what the
 * target's own automation dated anew is given back, and named. Its preview
 * says each beforehand.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { previewSyncRun, removeSyncRun } from './SyncRunRemoval';
import {
  readRemovalState,
  syncRestorePlan,
  type SyncRunKept,
  type SyncRunRemovalState,
} from './SyncRunCreations';
import type { BackupReader } from './SyncRunRestore';
import { EMAIL_RELATION } from '../../core/common/emailRelations';
import { MEMORY_ORG_USER } from '../../test/memoryRemovalOrg';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ids = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, n) => fakeId(prefix, n + 1));

const COLLEAGUE = fakeId('005', 77);
const INTEGRATION = fakeId('005', 66);
/** What the run updated: twelve accounts, then twelve contacts. */
const ACCOUNTS = ids('001', 12);
const CONTACTS = ids('003', 12);
/** What it created last. */
const CASES = ids('500', 3);
/** The contact its source had deleted, which the first contact reports to. */
const BOSS = fakeId('003', 90);
const BACKUP = 'sync-before-run-1';

/** When the run began: it wrote for a minute, eleven minutes ago. */
const BEGAN = Math.floor(Date.now() / 1000) * 1000 - 11 * 60_000;
/** `second` of the run, as the org dates a record. */
const sec = (second: number): string => new Date(BEGAN + second * 1000).toISOString();

const backups: BackupReader = {
  batches: async (operationId, objectApiName) => {
    const of = { Account: ACCOUNTS, Contact: CONTACTS }[objectApiName];
    if (operationId !== BACKUP || !of) return null;
    return {
      async *[Symbol.asyncIterator]() {
        yield of.map((Id) => ({ Id, Description: 'Before' }));
      },
    };
  },
};

function run(state?: SyncRunRemovalState, over: Partial<SyncRunKept> = {}): SyncRunKept {
  return {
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
    created: [{ objectApiName: 'Case', ids: CASES }],
    overwritten: [
      { objectApiName: 'Account', backup: BACKUP, ids: ACCOUNTS },
      { objectApiName: 'Contact', backup: BACKUP, ids: CONTACTS },
    ],
    ...over,
    ...(state ? { removal: state } : {}),
  };
}

/** The target as the run left it: its accounts and contacts a year old, brought in by an integration. */
function target(): MemoryRestoreOrg {
  const org = new MemoryRestoreOrg({
    Contact: [{ childSObject: 'Contact', field: 'ReportsToId' }],
  });
  const old = { CreatedById: INTEGRATION, CreatedDate: '2025-01-15T08:00:00.000Z' };
  const written = { Description: 'After', LastModifiedById: MEMORY_ORG_USER };
  for (const Id of ACCOUNTS) org.add('Account', { Id, ...old, ...written }, sec(5));
  for (const Id of CONTACTS) org.add('Contact', { Id, ...old, ...written }, sec(20));
  for (const Id of CASES) {
    org.add(
      'Case',
      { Id, CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER },
      sec(40),
    );
  }
  for (const [Id, Name] of [
    [MEMORY_ORG_USER, 'Run'],
    [COLLEAGUE, 'Colleague'],
    [INTEGRATION, 'Integration'],
  ]) {
    org.add('User', { Id, UserType: 'Standard', Name });
  }
  return org;
}

/** Someone's change of a record at `second` of the run. */
function changed(
  org: MemoryRestoreOrg,
  objectApiName: string,
  id: string,
  second: number,
  by: string,
): void {
  org.edit(objectApiName, id, { Phone: `changed at ${second}` }, by);
  org.touch(objectApiName, id, sec(second));
}

/** What the removals of the runs did, written to their files and read back between two of them. */
function states() {
  const kept = new Map<string, SyncRunRemovalState>();
  return {
    of(runId = 'run-1'): SyncRunRemovalState | undefined {
      const state = kept.get(runId);
      if (!state) return undefined;
      const read = readRemovalState(JSON.parse(JSON.stringify({ version: 1, ...state })));
      if (!read) throw new Error('The state a removal kept does not read back');
      return read;
    },
    updateRemoval: async (
      runId: string,
      change: (s: SyncRunRemovalState) => SyncRunRemovalState,
    ) => {
      kept.set(runId, change(kept.get(runId) ?? {}));
    },
  };
}

describe('the removal of a run whose overwritten records someone changed while it wrote', () => {
  let org: MemoryRestoreOrg;
  let store: ReturnType<typeof states>;

  const remove = async (
    options: Partial<Parameters<typeof removeSyncRun>[0]> = {},
    over: Partial<SyncRunKept> = {},
  ) => {
    const { result } = await removeSyncRun({
      run: run(store.of(), over),
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      store,
      backups,
      undelete: (asked) => org.undelete(asked),
      ...options,
    });
    return result;
  };
  const back = (result: Awaited<ReturnType<typeof remove>>, name: string) =>
    result.restored?.find((object) => object.objectApiName === name);
  const row = (objectApiName: string, id: string) =>
    org.all(objectApiName).find((record) => record.Id === id);
  /** What an integration of the org does, as the run goes on. */
  const integrated = (): void => {
    for (const id of ACCOUNTS) changed(org, 'Account', id, 25, INTEGRATION);
    for (const id of CONTACTS) changed(org, 'Contact', id, 40, INTEGRATION);
    for (const id of CASES) changed(org, 'Case', id, 55, INTEGRATION);
  };

  beforeEach(() => {
    org = target();
    store = states();
  });

  it('leaves the account a colleague changed as they made it, twice, and gives it back once told to', async () => {
    changed(org, 'Account', ACCOUNTS[0], 50, COLLEAGUE);

    const first = await remove();

    expect(first.status).toBe('partial');
    expect(back(first, 'Account')).toMatchObject({
      planned: 12,
      restored: 11,
      keptChanged: 1,
      keptChangedDuring: 1,
    });
    expect(back(first, 'Contact')).toMatchObject({ restored: 12, keptChanged: 0 });
    expect(row('Account', ACCOUNTS[0])).toMatchObject({
      Description: 'After',
      Phone: 'changed at 50',
      LastModifiedById: COLLEAGUE,
    });
    expect(row('Account', ACCOUNTS[1])).toMatchObject({ Description: 'Before' });
    expect(syncRestorePlan(run(store.of()))).toEqual([
      { objectApiName: 'Account', backup: BACKUP, ids: [ACCOUNTS[0]] },
    ]);

    const second = await remove();
    expect(back(second, 'Account')).toMatchObject({ planned: 1, keptChangedDuring: 1 });
    expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: 'After' });

    const told = await remove({ includeChanged: true });
    expect(back(told, 'Account')).toMatchObject({ restored: 1, keptChanged: 0 });
    expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: 'Before' });
  });

  it.each([
    ['leaves the account a colleague changed once the run had written over it', 30, 1],
    ['gives back the one they had changed before it did, whose values are of then', -1, 0],
  ])('%s, the run having written to it again after them', async (_what, second, keptChanged) => {
    changed(org, 'Account', ACCOUNTS[0], 45, MEMORY_ORG_USER);
    const before = [{ id: ACCOUNTS[0], at: sec(second), by: COLLEAGUE }];

    const result = await remove(
      {},
      {
        heldBefore: { [ACCOUNTS[0].slice(0, 15)]: { at: sec(-1), by: COLLEAGUE } },
        changedBefore: [{ objectApiName: 'Account', records: 0, by: [], before }],
      },
    );

    expect(back(result, 'Account')).toMatchObject({ restored: 12 - keptChanged, keptChanged });
    expect(row('Account', ACCOUNTS[0])).toMatchObject({
      Description: keptChanged > 0 ? 'After' : 'Before',
    });
  });

  it('leaves the account a colleague changes as its update is on its way, twice, and gives the others of the call back', async () => {
    const update = org.update.bind(org);
    let theirs = false;
    org.update = async (...call) => {
      if (!theirs && call[0] === 'Account') {
        theirs = true;
        org.edit('Account', ACCOUNTS[0], { Phone: 'Theirs' }, COLLEAGUE);
      }
      return update(...call);
    };

    const first = await remove();

    expect(theirs).toBe(true);
    expect(first.status).toBe('partial');
    expect(back(first, 'Account')).toMatchObject({ planned: 12, restored: 11, keptChanged: 1 });
    expect(back(first, 'Contact')).toMatchObject({ restored: 12, keptChanged: 0 });
    expect(row('Account', ACCOUNTS[0])).toMatchObject({
      Description: 'After',
      Phone: 'Theirs',
      LastModifiedById: COLLEAGUE,
    });
    expect(syncRestorePlan(run(store.of()))).toEqual([
      { objectApiName: 'Account', backup: BACKUP, ids: [ACCOUNTS[0]] },
    ]);

    const second = await remove();
    expect(back(second, 'Account')).toMatchObject({ planned: 1, restored: 0, keptChanged: 1 });
    expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: 'After', Phone: 'Theirs' });
  });

  it.each([
    ['while the run wrote', 50, 1],
    ['once it had ended', 300, 0],
  ])(
    'leaves empty the value a colleague emptied %s, the one from before with it',
    async (_, second, during) => {
      org.edit('Account', ACCOUNTS[0], { Description: null }, COLLEAGUE);
      org.touch('Account', ACCOUNTS[0], sec(second));

      const result = await remove();

      expect(result.status).toBe('partial');
      expect(back(result, 'Account')).toMatchObject({
        restored: 11,
        keptChanged: 1,
        ...(during > 0 ? { keptChangedDuring: during } : {}),
      });
      expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: null });
      expect(row('Account', ACCOUNTS[1])).toMatchObject({ Description: 'Before' });
    },
  );

  it('keeps for the next removal who had changed what, out of all the run wrote', async () => {
    changed(org, 'Contact', CONTACTS[0], 50, COLLEAGUE);

    await remove();

    const counted = store.of()?.removalSpans?.[0]?.counted;
    expect(counted?.parts).toEqual(['run-1']);
    expect(counted?.lastModified.map(({ objectApiName, records }) => [objectApiName, records]))
      // Its three cases, and every record it wrote over, those given back by then too.
      .toEqual([
        ['Case', 3],
        ['Account', 12],
        ['Contact', 12],
      ]);
  });

  it('gives everything back in an org whose integration writes to each record it is given, and names it', async () => {
    integrated();

    const result = await remove();

    expect(result.status).toBe('success');
    expect(back(result, 'Account')).toMatchObject({
      restored: 12,
      keptChanged: 0,
      redatedByAutomation: { count: 12, users: [INTEGRATION] },
    });
    expect(back(result, 'Account')).not.toHaveProperty('keptChangedDuring');
    expect(result.userNames).toEqual({ [INTEGRATION]: 'Integration' });
    expect(row('Contact', CONTACTS[0])).toMatchObject({ Description: 'Before' });
    expect(org.all('Case')).toEqual([]);
  });

  it('gives back the integration’s records of a removal cut part way, run again', async () => {
    integrated();
    const stop = new AbortController();
    const update = org.update.bind(org);
    org.update = async (...call) => {
      stop.abort();
      return update(...call);
    };

    const cut = await remove({ signal: stop.signal });
    expect(cut.status).toBe('cancelled');
    expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: 'Before' });
    expect(row('Contact', CONTACTS[0])).toMatchObject({ Description: 'After' });

    org.update = update;
    const again = await remove();
    expect(again.status).toBe('success');
    expect(back(again, 'Contact')).toMatchObject({ restored: 12, keptChanged: 0 });
    expect(org.all('Case')).toEqual([]);
  });

  it('keeps the twenty cases a colleague went through, all the run created, told by what it wrote over', async () => {
    // Counted without the twenty-four records it wrote over, a user who changed
    // every record of the run reads as the org's automation.
    const cases = ids('500', 20);
    for (const Id of cases.slice(CASES.length)) {
      org.add('Case', { Id, CreatedById: MEMORY_ORG_USER }, sec(40));
    }
    for (const id of cases) changed(org, 'Case', id, 55, COLLEAGUE);

    const result = await remove({}, { created: [{ objectApiName: 'Case', ids: cases }] });

    expect(result.objects.find((object) => object.objectApiName === 'Case')).toMatchObject({
      deleted: 0,
      keptChangedDuring: 20,
    });
    expect(back(result, 'Account')).toMatchObject({ restored: 12 });
  });

  it('leaves the colleague’s account of a run that created nothing, twice', async () => {
    changed(org, 'Account', ACCOUNTS[0], 50, COLLEAGUE);

    for (const planned of [12, 1]) {
      const result = await remove({}, { created: [] });
      expect(back(result, 'Account')).toMatchObject({ planned, keptChangedDuring: 1 });
    }
    expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: 'After' });
    expect(store.of()?.removalSpans?.[0]?.counted?.parts).toEqual(['run-1']);
  });

  it('knows the colleague’s contact though its own undelete dates it anew as the removal’s user', async () => {
    org.add('Contact', { Id: BOSS }, sec(1));
    org.edit('Contact', CONTACTS[0], { ReportsToId: BOSS });
    org.trash('Contact', BOSS);
    changed(org, 'Contact', CONTACTS[0], 50, COLLEAGUE);

    const deleted = [{ objectApiName: 'Contact', ids: [BOSS] }];
    const result = await remove({}, { deleted });

    expect(result.undeleted).toEqual([expect.objectContaining({ undeleted: 1 })]);
    expect(row('Contact', CONTACTS[0])).toMatchObject({
      Description: 'After',
      LastModifiedById: MEMORY_ORG_USER,
    });
    expect(back(result, 'Contact')).toMatchObject({ keptChanged: 1, keptChangedDuring: 1 });

    // Nor does the next one take that date for a removal's own doing alone.
    expect(back(await remove({}, { deleted }), 'Contact')).toMatchObject({ keptChanged: 1 });
    expect(row('Contact', CONTACTS[0])).toMatchObject({ Description: 'After' });
  });

  it('asks the org nothing more of a run nobody touched', async () => {
    const asked = vi.spyOn(org, 'query');

    await remove();

    const statements = asked.mock.calls.map(([soql]) => soql);
    expect(statements.filter((soql) => soql.includes('FROM User'))).toEqual([]);
    // Read once, then again right before the call that writes them.
    expect(statements.filter((soql) => soql.includes('FROM Account'))).toHaveLength(2);
  });

  it('tells an earlier run of the target when it ran, not what it counted: those are its own run’s records', async () => {
    // One of each: what it counts goes with its span once a record it created shows someone.
    changed(org, 'Account', ACCOUNTS[0], 50, COLLEAGUE);
    changed(org, 'Case', CASES[0], 50, COLLEAGUE);
    const earlier = {
      ...run(undefined, { runId: 'run-0', created: [], startedAt: sec(-600) }),
      lastWriteAt: sec(-540),
    };

    await remove({ earlierRuns: [earlier] });

    expect(store.of()?.removalSpans?.[0]).toHaveProperty('counted');
    const [told] = store.of('run-0')?.removalSpans ?? [];
    expect(told).toBeDefined();
    expect(told).not.toHaveProperty('counted');
  });

  /** What a preview says of the records to give back, beside what the removal then does of them. */
  const previewed = async (
    includeChanged = false,
    signal?: AbortSignal,
    over: Partial<SyncRunKept> = {},
  ): Promise<Awaited<ReturnType<typeof previewSyncRun>>> => {
    const of = run(store.of(), over);
    return previewSyncRun({
      run: of,
      org,
      includeChanged,
      runUserId: MEMORY_ORG_USER,
      givesBack: syncRestorePlan(of),
      ...(signal ? { signal } : {}),
    });
  };

  it('counts in its preview what the removal then keeps and gives back, twice', async () => {
    changed(org, 'Account', ACCOUNTS[0], 50, COLLEAGUE);
    changed(org, 'Account', ACCOUNTS[1], 300, COLLEAGUE);

    for (const planned of [12, 2]) {
      const { givenBack, outcome } = await previewed();
      expect(givenBack?.[0]).toEqual({
        objectApiName: 'Account',
        planned,
        toGiveBack: planned - 2,
        changedSince: 2,
        keptChanged: 2,
        keptChangedDuring: 1,
        changedBy: { [COLLEAGUE]: 2 },
        alreadyGone: 0,
        unread: 0,
        reasons: [],
      });
      expect(outcome.preview?.userNames).toEqual({ [COLLEAGUE]: 'Colleague' });
      expect(back(await remove(), 'Account')).toMatchObject({
        restored: planned - 2,
        keptChanged: 2,
        keptChangedDuring: 1,
      });
    }

    const { givenBack } = await previewed(true);
    expect(givenBack?.[0]).toMatchObject({ toGiveBack: 2, changedSince: 2, keptChanged: 0 });
  });

  it('names in its preview the integration whose changes the removal does not keep', async () => {
    integrated();

    const { givenBack, outcome } = await previewed();

    expect(
      givenBack?.map(({ toGiveBack, redatedByAutomation }) => [toGiveBack, redatedByAutomation]),
    ).toEqual([
      [12, { count: 12, users: [INTEGRATION] }],
      [12, { count: 12, users: [INTEGRATION] }],
    ]);
    expect(outcome.preview?.userNames).toEqual({ [INTEGRATION]: 'Integration' });
    expect(org.updates).toEqual([]);
  });

  it('says nothing of a preview stopped while it read what to give back', async () => {
    const stop = new AbortController();
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (soql.includes('FROM Account')) stop.abort();
      return query(soql);
    };

    const { outcome, givenBack } = await previewed(false, stop.signal);

    expect(outcome.preview).toBeUndefined();
    expect(givenBack).toBeUndefined();
  });

  it('gives back the records of an object that does not say who changed them, and says so', async () => {
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (/LastModifiedById.* FROM Contact/.test(soql)) {
        throw new Error("INVALID_FIELD: No such column 'LastModifiedById' on entity 'Contact'.");
      }
      return query(soql);
    };
    changed(org, 'Contact', CONTACTS[0], 50, COLLEAGUE);

    const { givenBack } = await previewed();
    expect(givenBack?.[1]).toMatchObject({
      toGiveBack: 12,
      reasons: [expect.stringContaining('Who last modified them could not be read')],
    });

    const result = await remove();

    expect(back(result, 'Contact')).toMatchObject({ restored: 12, keptChanged: 0 });
    expect(back(result, 'Contact')?.reasons).toEqual([
      expect.stringContaining('Who last modified them could not be read'),
    ]);
  });

  it.each([
    ['since the run', false],
    ['as its update is on its way', true],
  ])(
    `gives back the relations of emails, which keep no date of their last change, but for the one changed %s`,
    async (_when, onItsWay) => {
      const [mine, theirs] = ids('0CZ', 2);
      for (const Id of [mine, theirs]) {
        org.add(EMAIL_RELATION, { Id, CreatedById: INTEGRATION, RelationId: CONTACTS[0] }, sec(20));
      }
      // Tied to someone else since the run.
      const changed = (): void => org.touch(EMAIL_RELATION, theirs, sec(400));
      if (!onItsWay) changed();
      const update = org.update.bind(org);
      let updates = 0;
      org.update = async (...call) => {
        if (onItsWay && ++updates === 1) changed();
        return update(...call);
      };
      const query = org.query.bind(org);
      org.query = async (soql) => {
        const [column] = /LastModified(?:Date|ById)/.exec(soql) ?? [];
        if (column !== undefined && soql.includes(` FROM ${EMAIL_RELATION}`)) {
          throw new Error(
            `INVALID_FIELD: No such column '${column}' on entity '${EMAIL_RELATION}'.`,
          );
        }
        return query(soql);
      };
      const over = {
        created: [],
        overwritten: [{ objectApiName: EMAIL_RELATION, backup: BACKUP, ids: [mine, theirs] }],
      };
      const before: BackupReader = {
        batches: async () => ({
          async *[Symbol.asyncIterator]() {
            yield [mine, theirs].map((Id) => ({ Id, RelationId: BOSS }));
          },
        }),
      };

      const { givenBack } = await previewed(false, undefined, over);
      expect(givenBack).toMatchObject([
        onItsWay ? { toGiveBack: 2 } : { toGiveBack: 1, changedSince: 1 },
      ]);

      const result = await remove({ backups: before }, over);

      expect(back(result, EMAIL_RELATION)).toMatchObject({ restored: 1, keptChanged: 1 });
      expect(row(EMAIL_RELATION, mine)?.RelationId).toBe(BOSS);
      expect(row(EMAIL_RELATION, theirs)?.RelationId).toBe(CONTACTS[0]);
    },
  );
});
