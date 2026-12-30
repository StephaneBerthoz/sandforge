import { describe, expect, it, vi } from 'vitest';
import { isForgeRunGateError } from '../ForgeRunGate.js';
import { WrittenBefore } from './ForgeStageConfig.js';
import {
  leaveOutRootsNotRead,
  noNamedRootStop,
  recordNotThereStop,
  type RunOfRoots,
} from './RootsRead.js';

const A = '001000000000001AAA';
const B = '001000000000002AAA';
const C = '001000000000003AAA';

/** The rows a read of those ids answers. */
const rowsOf = (...ids: string[]): Array<Record<string, unknown>> => ids.map((Id) => ({ Id }));

/** A run from `roots`, of which the source answered `read`. */
function runOf(
  read: readonly string[],
  over: Partial<Omit<RunOfRoots, 'config'>> & { config?: Partial<RunOfRoots['config']> } = {},
) {
  const forgotten: string[] = [];
  const run: RunOfRoots = {
    scopeCache: { forget: (_object, ids) => void forgotten.push(...ids) },
    idsRead: new Set(read),
    ...over,
    config: {
      rootObjectApiName: 'Account',
      rootRecordId: undefined,
      objectSoqlFilters: undefined,
      writtenBefore: new WrittenBefore(new Map()),
      ...over.config,
    },
  };
  return { run, forgotten };
}

const named = (...ids: string[]): NonNullable<RunOfRoots['roots']> => ({
  from: 'records',
  ids: new Set(ids),
  fromTheJournal: false,
});

/** The stop `settled` was refused with. */
async function stopOf(settled: Promise<void>): Promise<unknown> {
  try {
    await settled;
    return undefined;
  } catch (error: unknown) {
    if (!isForgeRunGateError(error)) throw error;
    return error.stop;
  }
}

describe('leaveOutRootsNotRead', () => {
  it('leaves a run whose roots were all read as it is, and asks the source nothing', async () => {
    const read = vi.fn();
    const { run, forgotten } = runOf([A, B], { roots: named(A, B) });

    await leaveOutRootsNotRead(run, 'Account', rowsOf(A, B), read);

    expect(forgotten).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a run whose one record the source did not answer', async () => {
    const { run } = runOf([], { config: { rootRecordId: A } });

    expect(await stopOf(leaveOutRootsNotRead(run, 'Account', [], vi.fn()))).toEqual({
      code: 'NO_ROOTS',
      roots: { objectApiName: 'Account', named: true },
    });
  });

  it('takes a record named by 15 characters as read under the 18 the org answers', async () => {
    const { run, forgotten } = runOf([A], { config: { rootRecordId: A.slice(0, 15) } });

    await leaveOutRootsNotRead(run, 'Account', rowsOf(A), vi.fn());

    expect(forgotten).toEqual([]);
  });

  it('takes the roots not read out of the scope, and tells those the filter leaves out', async () => {
    const read = vi.fn(async () => [{ Id: B }]);
    const { run, forgotten } = runOf([A], {
      roots: named(A, B, C),
      config: { objectSoqlFilters: { Account: "Industry = 'Energy'" } },
    });

    await leaveOutRootsNotRead(run, 'Account', rowsOf(A), read);

    expect(forgotten).toEqual([B, C]);
    expect(read).toHaveBeenCalledExactlyOnceWith(
      `SELECT Id FROM Account WHERE Id IN ('${B}', '${C}')`,
    );
    expect(run.roots?.outsideFilter).toEqual([B]);
  });

  it('goes on when the source will not say which the filter leaves out', async () => {
    const { run, forgotten } = runOf([A], {
      roots: named(A, B),
      config: { objectSoqlFilters: { Account: "Industry = 'Energy'" } },
    });

    await leaveOutRootsNotRead(run, 'Account', rowsOf(A), async () => {
      throw new Error('QUERY_TIMEOUT');
    });

    expect(forgotten).toEqual([B]);
    expect(run.roots?.outsideFilter).toBeUndefined();
  });

  it('refuses nothing of the records a query chose, gone since', async () => {
    const { run, forgotten } = runOf([], {
      roots: { ...named(A), from: 'plan', query: { where: "Industry = 'Energy'" } },
    });

    expect(await stopOf(leaveOutRootsNotRead(run, 'Account', [], vi.fn()))).toBeUndefined();
    expect(forgotten).toEqual([A]);
  });

  describe('of rows of a calendar no run writes', () => {
    const event = (Id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
      Id,
      IsChild: false,
      IsRecurrence: false,
      ...more,
    });
    const ofEvents = { config: { rootObjectApiName: 'Event' } };

    it('takes them out of the scope, and keeps which each is', async () => {
      const { run, forgotten } = runOf([A, B, C], { ...ofEvents, roots: named(A, B, C) });

      await leaveOutRootsNotRead(
        run,
        'Event',
        [event(A), event(B, { IsChild: true }), event(C, { IsRecurrence: true })],
        vi.fn(),
      );

      expect(forgotten).toEqual([B, C]);
      expect(run.roots?.notCloned).toEqual([
        { id: B, why: 'copy' },
        { id: C, why: 'series' },
      ]);
    });

    it('refuses a run that read no other root, whoever chose them, one gone since', async () => {
      const chosen: Array<NonNullable<RunOfRoots['roots']>> = [
        named(A, B),
        { ...named(A, B), from: 'query', query: { where: "Subject = 'Visit'" } },
      ];
      for (const roots of chosen) {
        const { run } = runOf([A], { ...ofEvents, roots });
        const rows = [event(A, { IsChild: true })];

        expect(await stopOf(leaveOutRootsNotRead(run, 'Event', rows, vi.fn()))).toEqual({
          code: 'NO_ROOTS',
          roots: { objectApiName: 'Event', notCloned: 'copy' },
        });
      }
    });

    it('refuses a clone of a tracked change alone, which ended as one that succeeds', async () => {
      const { run } = runOf([A], {
        config: { ...ofEvents.config, rootObjectApiName: 'FeedItem' },
        roots: named(A),
      });

      expect(
        await stopOf(
          leaveOutRootsNotRead(run, 'FeedItem', [{ Id: A, Type: 'TrackedChange' }], vi.fn()),
        ),
      ).toEqual({
        code: 'NO_ROOTS',
        roots: { objectApiName: 'FeedItem', notCloned: 'platform' },
      });
    });

    it('goes on with an event read beside a copy that is no root', async () => {
      const { run, forgotten } = runOf([A, B], { ...ofEvents, roots: named(A) });

      await leaveOutRootsNotRead(run, 'Event', [event(A), event(B, { IsChild: true })], vi.fn());

      expect(forgotten).toEqual([]);
      expect(run.roots?.notCloned).toBeUndefined();
    });

    it('says them of a run that resumes another, and refuses it nothing', async () => {
      const { run, forgotten } = runOf([A], {
        ...ofEvents,
        roots: named(A),
        store: { resumes: true },
      });

      await leaveOutRootsNotRead(run, 'Event', [event(A, { IsChild: true })], vi.fn());

      expect(forgotten).toEqual([]);
      expect(run.roots?.notCloned).toEqual([{ id: A, why: 'copy' }]);
    });
  });

  it.each<[string, Parameters<typeof runOf>[1]]>([
    ['a run that resumes another', { roots: named(A), store: { resumes: true } }],
    ['a run given the roots of its journal', { roots: { ...named(A), fromTheJournal: true } }],
    ['a retry', { roots: { ...named(A), ofTheRunRetried: true } }],
    [
      'a run that knows what another wrote',
      {
        config: {
          rootRecordId: A,
          writtenBefore: new WrittenBefore(new Map([[B, C]])),
        },
      },
    ],
  ])('leaves %s its roots, gone or not', async (_label, over) => {
    const { run, forgotten } = runOf([], over);

    await leaveOutRootsNotRead(run, 'Account', [], vi.fn());

    expect(forgotten).toEqual([]);
  });
});

describe('noNamedRootStop and recordNotThereStop', () => {
  it('says several records in the plural, under the filter given', () => {
    expect(noNamedRootStop('Account', 2, "Industry = 'Energy'").message).toBe(
      'None of the 2 Account records to clone is in the source org, or the run’s filter on Account ' +
        "(Industry = 'Energy') leaves them out: there is nothing to clone. Take that filter off, " +
        'or check their ids. Nothing was written.',
    );
  });

  it('refuses a record discovery counted none of, and says nothing of one it could not count', () => {
    const node = { objectApiName: 'Account', recordCount: 0 };

    expect(recordNotThereStop(node, {})?.code).toBe('NO_ROOTS');
    expect(recordNotThereStop(node, { account: "Name = 'x'" })?.message).toContain(
      "filter on Account (Name = 'x') leaves it out",
    );
    expect(recordNotThereStop({ ...node, recordCountUnknown: true }, {})).toBeUndefined();
    expect(recordNotThereStop({ ...node, recordCount: 1 }, {})).toBeUndefined();
    expect(recordNotThereStop(undefined, {})).toBeUndefined();
  });
});
