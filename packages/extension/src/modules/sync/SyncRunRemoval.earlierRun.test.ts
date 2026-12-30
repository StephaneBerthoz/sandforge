/**
 * Two runs of the target over the same records, the later one taken back
 * first: its removal gives them back as the earlier run left them, and tells
 * that run which of those are its own again. A record a colleague changed
 * while the earlier run was still writing is not: its own removal keeps it,
 * and keeps it again. What the target's automation dated anew then is.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { removeSyncRun } from './SyncRunRemoval';
import { readRemovalState, type SyncRunKept, type SyncRunRemovalState } from './SyncRunCreations';
import type { BackupReader } from './SyncRunRestore';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote';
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
/** What the earlier run wrote over, then what it created. */
const ACCOUNTS = ids('001', 24);
const CASES = ids('500', 5);

/** When the earlier run began: it wrote for a minute, the later one half an hour after. */
const BEGAN = Math.floor(Date.now() / 1000) * 1000 - 50 * 60_000;
/** `second` of the earlier run, as the org dates a record. */
const sec = (second: number): string => new Date(BEGAN + second * 1000).toISOString();
/** When each object's records were written, in seconds since the earlier run began. */
const WRITTEN = { Account: 5, Case: 20 } as const;
const LATER = 1_800;

type Row = { Id: string; [field: string]: unknown };

describe('the removal of the later of two runs over the same records, then of the earlier', () => {
  let org: MemoryRestoreOrg;
  let kept: Map<string, SyncRunRemovalState>;
  /** What the later run found of the records it wrote over. */
  let held: NonNullable<SyncRunKept['heldBefore']>;
  /** Their values before the later run. */
  let found: Record<string, Row[]>;
  /** The cases the later run deleted, their source records deleted since the earlier one. */
  let gone: string[];

  const row = (objectApiName: string, id: string) =>
    org.all(objectApiName).find((record) => record.Id === id);

  /** Someone's change of a record at `second` of the earlier run. */
  const changed = (objectApiName: string, id: string, second: number, by: string): void => {
    org.edit(objectApiName, id, { Description: `Theirs at ${second}` }, by);
    org.touch(objectApiName, id, sec(second));
  };
  /** The integration of the org writes to every record it is given, five seconds after the run. */
  const integrated = (accounts = ACCOUNTS): void => {
    for (const id of accounts) changed('Account', id, WRITTEN.Account + 5, INTEGRATION);
    for (const id of CASES) changed('Case', id, WRITTEN.Case + 5, INTEGRATION);
  };
  /** The later run reads who last modified a record, and when, before its first write to it. */
  const read = ({ Id, LastModifiedDate, LastModifiedById }: Row): void => {
    held[Id.slice(0, 15)] = { at: String(LastModifiedDate), by: String(LastModifiedById) };
  };
  /** The later run writes over `accounts` and the cases, as an upsert of them all does. */
  const wroteAgain = (accounts = ACCOUNTS): void => {
    for (const [objectApiName, of] of Object.entries({ Account: accounts, Case: CASES })) {
      found[objectApiName] = of.map((Id) => ({ ...row(objectApiName, Id), Id }));
      for (const before of found[objectApiName]) {
        const { Id } = before;
        read(before);
        org.edit(objectApiName, Id, { Description: 'Later' });
        org.touch(objectApiName, Id, sec(LATER));
      }
    }
  };

  /** The later run deletes `cases`, as the source did. */
  const deletedAgain = (cases: readonly string[]): void => {
    for (const Id of cases) {
      read({ ...row('Case', Id), Id });
      org.trash('Case', Id);
      gone.push(Id);
    }
  };

  const backups: BackupReader = {
    batches: async (operationId, objectApiName) => {
      const rows =
        operationId === 'before-earlier'
          ? ACCOUNTS.map((Id) => ({ Id, Description: 'Before' }))
          : found[objectApiName].map(({ Id, Description }) => ({ Id, Description }));
      return {
        async *[Symbol.asyncIterator]() {
          yield rows;
        },
      };
    },
  };

  /** What the removals of a run did, written to its file and read back. */
  const stateOf = (runId: string): Pick<SyncRunKept, 'removal'> => {
    const state = kept.get(runId);
    if (!state) return {};
    const read = readRemovalState(JSON.parse(JSON.stringify({ version: 1, ...state })));
    if (!read) throw new Error('The state a removal kept does not read back');
    return { removal: read };
  };
  const base = {
    configId: 'cfg-1',
    configName: 'Accounts',
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    runUserId: MEMORY_ORG_USER,
  };
  const earlier = (over: Partial<SyncRunKept> = {}): SyncRunKept => ({
    ...base,
    runId: 'earlier',
    startedAt: sec(0),
    firstWrittenAt: sec(2),
    lastWriteAt: sec(60),
    lastWrittenAt: sec(60),
    end: { at: sec(61), status: 'success' },
    created: [{ objectApiName: 'Case', ids: CASES }],
    overwritten: [{ objectApiName: 'Account', backup: 'before-earlier', ids: ACCOUNTS }],
    ...over,
    ...stateOf('earlier'),
  });
  const later = (): SyncRunKept => ({
    ...base,
    runId: 'later',
    startedAt: sec(LATER - 2),
    firstWrittenAt: sec(LATER - 1),
    lastWriteAt: sec(LATER + 5),
    lastWrittenAt: sec(LATER + 5),
    end: { at: sec(LATER + 6), status: 'success' },
    created: [],
    overwritten: Object.entries(found).map(([objectApiName, rows]) => ({
      objectApiName,
      backup: 'before-later',
      ids: rows.map(({ Id }) => Id),
    })),
    ...(gone.length > 0 ? { deleted: [{ objectApiName: 'Case', ids: gone }] } : {}),
    heldBefore: held,
    ...stateOf('later'),
  });
  const remove = (run: SyncRunKept, earlierRuns: readonly SyncRunKept[] = []) =>
    removeSyncRun({
      run,
      org,
      includeChanged: false,
      runUserId: MEMORY_ORG_USER,
      store: {
        updateRemoval: async (runId, change) => {
          kept.set(runId, change(kept.get(runId) ?? {}));
        },
      },
      backups,
      undelete: (asked) => org.undelete(asked),
      earlierRuns,
    });
  const counts = ({ result }: Awaited<ReturnType<typeof remove>>) => {
    const accounts = result.restored?.find((object) => object.objectApiName === 'Account');
    const cases = result.objects.find((object) => object.objectApiName === 'Case');
    return {
      status: result.status,
      back: accounts?.restored ?? 0,
      left: accounts?.keptChanged ?? 0,
      deleted: cases?.deleted ?? 0,
      kept: cases?.keptChanged ?? 0,
    };
  };

  beforeEach(() => {
    org = new MemoryRestoreOrg({});
    kept = new Map();
    held = {};
    found = {};
    gone = [];
    const own = { Description: 'Earlier', LastModifiedById: MEMORY_ORG_USER };
    for (const Id of ACCOUNTS) {
      const old = { CreatedById: INTEGRATION, CreatedDate: '2025-01-15T08:00:00.000Z' };
      org.add('Account', { Id, ...old, ...own }, sec(WRITTEN.Account));
    }
    for (const Id of CASES) {
      org.add('Case', { Id, CreatedById: MEMORY_ORG_USER, ...own }, sec(WRITTEN.Case));
    }
    for (const [Id, Name] of [
      [MEMORY_ORG_USER, 'Run'],
      [COLLEAGUE, 'Colleague'],
      [INTEGRATION, 'Integration'],
    ]) {
      org.add('User', { Id, UserType: 'Standard', Name });
    }
  });

  it.each([
    ['while the earlier one was still writing', 40],
    ['once the earlier one had ended', 300],
  ])(
    'keeps the account and the case a colleague changed %s, and keeps them again',
    async (_, at) => {
      changed('Account', ACCOUNTS[0], at, COLLEAGUE);
      changed('Case', CASES[0], at, COLLEAGUE);
      wroteAgain();

      expect(counts(await remove(later(), [earlier()]))).toMatchObject({
        status: 'success',
        back: 24,
      });
      expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: `Theirs at ${at}` });

      expect(counts(await remove(earlier()))).toEqual({
        status: 'partial',
        back: 23,
        left: 1,
        deleted: 4,
        kept: 1,
      });
      expect(counts(await remove(earlier()))).toMatchObject({ left: 1, kept: 1, deleted: 0 });
      expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: `Theirs at ${at}` });
      expect(row('Case', CASES[0])).toMatchObject({ Description: `Theirs at ${at}` });
      expect(row('Account', ACCOUNTS[1])).toMatchObject({ Description: 'Before' });
    },
  );

  it.each([40, 300])(
    'keeps the case a colleague changed at second %i, which the later run deleted as the source had',
    async (at) => {
      changed('Case', CASES[0], at, COLLEAGUE);
      deletedAgain(CASES.slice(0, 2));

      expect(counts(await remove(later(), [earlier()]))).toMatchObject({ status: 'success' });
      expect(row('Case', CASES[0])).toMatchObject({ Description: `Theirs at ${at}` });

      expect(counts(await remove(earlier()))).toMatchObject({ deleted: 4, kept: 1 });
      expect(org.all('Case').map(({ Id }) => Id)).toEqual([CASES[0]]);
    },
  );

  it('gives everything back in an org whose integration writes to each record it is given, and names it', async () => {
    integrated();
    wroteAgain();

    const { notes } = await remove(later(), [earlier()]);

    expect(notes).toEqual([
      expect.stringMatching(/^29 record\(s\) the run earlier wrote were last changed as it wrote/),
    ]);
    expect(notes[0]).toContain('by Integration,');
    expect(counts(await remove(earlier()))).toEqual({
      status: 'success',
      back: 24,
      left: 0,
      deleted: 5,
      kept: 0,
    });
    expect(row('Account', ACCOUNTS[0])).toMatchObject({ Description: 'Before' });
  });

  it('gives back too the records of that integration the later run did not write', async () => {
    // Read once the later run is gone, the org says the integration was the
    // last to modify twelve of twenty-nine records: a person's part of them.
    integrated();
    wroteAgain(ACCOUNTS.slice(0, 12));

    await remove(later(), [earlier()]);

    // Counted then, of all the earlier run wrote, for its own removal.
    const [span] = earlier().removal?.removalSpans ?? [];
    expect(span?.counted?.parts).toEqual(['earlier']);
    expect(
      span?.counted?.lastModified.map(({ objectApiName, records, by }) => [
        objectApiName,
        records,
        by.map(({ userId, records: changedBy }) => [userId, changedBy]),
      ]),
    ).toEqual([
      ['Case', 5, [[INTEGRATION, 5]]],
      ['Account', 24, [[INTEGRATION, 24]]],
    ]);
    expect(counts(await remove(earlier()))).toMatchObject({ status: 'success', back: 24 });
  });

  it('tells the earlier run of a record its own user changed as a call of the removal waited', async () => {
    wroteAgain();
    const update = org.update.bind(org);
    vi.spyOn(org, 'update').mockImplementationOnce(async (...call) => {
      const answers = await update(...call);
      changedAsItWrote('Account', [ACCOUNTS[0]]);
      return answers;
    });

    await remove(later(), [earlier()]);

    const [span] = earlier().removal?.removalSpans ?? [];
    expect(span?.changedAsItWrote).toEqual([ACCOUNTS[0]]);
  });

  it('gives everything back in an org whose integration reacts to each case alone', async () => {
    for (const id of CASES) changed('Case', id, WRITTEN.Case + 5, INTEGRATION);
    wroteAgain();

    await remove(later(), [earlier()]);

    expect(counts(await remove(earlier()))).toMatchObject({ status: 'success', deleted: 5 });
  });

  it('gives back what the platform itself changed as the earlier run wrote', async () => {
    const platform = fakeId('005', 55);
    org.add('User', { Id: platform, UserType: 'AutomatedProcess', Name: 'Automated Process' });
    changed('Account', ACCOUNTS[0], 40, platform);
    wroteAgain();

    await remove(later(), [earlier()]);

    expect(counts(await remove(earlier()))).toMatchObject({ status: 'success', back: 24 });
  });

  it('knows a colleague of an earlier run that kept no user, by the one the removal writes as', async () => {
    changed('Account', ACCOUNTS[0], 40, COLLEAGUE);
    wroteAgain();
    const unnamed = (): SyncRunKept => {
      const run = earlier();
      delete run.runUserId;
      return run;
    };

    await remove(later(), [unnamed()]);

    expect(counts(await remove(unnamed()))).toMatchObject({ status: 'partial', back: 23, left: 1 });
  });

  describe.each([
    ['behind', 3_600_000],
    ['ahead of', -3_600_000],
  ])('when this machine’s clock stood an hour %s the org’s as it wrote', (_, ahead) => {
    /** The earlier run, dated by that clock, which was set right before the later one. */
    const misdated = (): SyncRunKept => {
      const said = (second: number): string =>
        new Date(Date.parse(sec(second)) - ahead).toISOString();
      return earlier({
        startedAt: said(0),
        firstWrittenAt: said(2),
        lastWriteAt: said(60),
        lastWrittenAt: said(60),
        end: { at: said(61), status: 'success' },
        clock: [{ at: said(2), ahead }],
      });
    };

    it('keeps what a colleague changed during it, and between the two', async () => {
      for (const [n, at] of [40, 300].entries()) {
        changed('Account', ACCOUNTS[n], at, COLLEAGUE);
        changed('Case', CASES[n], at, COLLEAGUE);
      }
      wroteAgain();

      await remove(later(), [misdated()]);

      expect(counts(await remove(misdated()))).toEqual({
        status: 'partial',
        back: 22,
        left: 2,
        deleted: 3,
        kept: 2,
      });
    });

    it('gives everything back in an org whose integration writes to each record it is given', async () => {
      integrated();
      wroteAgain();

      await remove(later(), [misdated()]);

      expect(counts(await remove(misdated()))).toMatchObject({ status: 'success', back: 24 });
    });
  });

  it('takes a record whose creation the org does not say for the colleague’s', async () => {
    for (const id of CASES) changed('Case', id, WRITTEN.Case + 5, COLLEAGUE);
    wroteAgain();
    const query = org.query.bind(org);
    org.query = async (soql) => {
      if (/CreatedDate.* FROM Case/.test(soql)) throw new Error('UNABLE_TO_LOCK_ROW');
      return query(soql);
    };
    await remove(later(), [earlier()]);
    org.query = query;

    expect(counts(await remove(earlier()))).toMatchObject({ status: 'partial', kept: 5 });
  });

  it('asks the org of nobody, nor of who changed the earlier run’s records, when nobody did', async () => {
    wroteAgain();
    const asked = vi.spyOn(org, 'query');

    await remove(later(), [earlier()]);
    const alone = asked.mock.calls.length;
    asked.mockClear();
    kept.clear();
    wroteAgain();
    held = {};
    await remove(later(), [earlier()]);

    expect(alone).toBe(asked.mock.calls.length);
  });
});
