import { describe, expect, it, vi } from 'vitest';
import type { ForgeSweepListing, ForgeSweepResult } from '@sandforge/shared';
import type { SweepInput } from '../forge/ForgeRunSweep.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import { CALL_PRINTS } from '../../core/common/callPrints.js';
import {
  callAfterSweep,
  callWrites,
  inFlightCallJson,
  inFlightCallLine,
  orgClock,
  restCallsOpen,
  runWrites,
  settleCoveredCall,
  sweepInputOfRun,
  unansweredRowsOf,
} from './inFlightCall.js';

const AT = '2026-09-20T10:02:05.000Z';

/** A listing that looked at Contact around the call, and found `made` of it tied to the run. */
const listing = (made: number): ForgeSweepListing => ({
  window: { from: '2026-09-20T10:01:59Z', to: '2026-09-20T10:03:10Z' },
  readAt: '2026-09-20T12:00:00.000Z',
  looked: ['Account', 'Contact'],
  found:
    made > 0
      ? [
          {
            objectApiName: 'Contact',
            count: made,
            names: [],
            classes: { made, madeOver: 0, late: 0, untied: 0 },
          },
        ]
      : [],
  unread: [],
  handWork: [],
});

/** An org read as a user who holds View All Data, or not. */
const readAs = (viewAllData: boolean) => ({
  query: vi.fn(async () => ({
    totalSize: 1,
    records: [{ PermissionsViewAllData: viewAllData }] as unknown[],
  })),
});

/** The org's clock, read once: as this machine's, the org read as a user who sees every record. */
async function clockReadNow(org = readAs(true)) {
  const clock = orgClock(() => Date.parse('2026-09-20T12:00:00.000Z'));
  await clock.of(async () => '2026-09-20T12:00:00.000Z')();
  clock.readsOrg(org);
  return clock;
}

describe('settleCoveredCall, as the Sync page settles a call', () => {
  const run = { runId: 'run-1', created: [] };
  const call = { objectApiName: 'Contact', rows: 2, at: AT };

  it('names an option of the sweep as it is, given no words of a command line', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({
      store,
      run,
      call,
      listing: listing(2),
      clock: await clockReadNow(),
      by: 'sweep-list',
    });

    expect(settled.settled).toBe(false);
    expect(settled.line).toContain('2 tied to the run, which --sweep deletes');
    expect(store.settleInFlight).not.toHaveBeenCalled();
  });

  it('names it in the words it is given, as a command line names its own removal', async () => {
    const settled = await settleCoveredCall({
      store: { settleInFlight: vi.fn(async () => true) },
      run,
      call,
      listing: listing(2),
      clock: await clockReadNow(),
      by: 'sweep-list',
      optionWords: (option) => `the removal with ${option}`,
    });

    expect(settled.line).toContain('which the removal with --sweep deletes');
  });

  it('settles the call once nothing of it is left in its window', async () => {
    const store = { settleInFlight: vi.fn(async () => true) };

    const settled = await settleCoveredCall({
      store,
      run,
      call,
      listing: listing(0),
      clock: await clockReadNow(),
      by: 'sweep',
    });

    expect(settled.settled).toBe(true);
    expect(store.settleInFlight).toHaveBeenCalledWith('run-1', call, 'sweep', expect.any(String));
  });

  it('settles nothing by a sweep that failed, or that says why it did not go through', async () => {
    // A part of the sweep that throws after its listing was read ends it in
    // failure, its objects none: counted from them, nothing was left, and the
    // call was settled with what the call wrote still in the org.
    const store = { settleInFlight: vi.fn(async () => true) };
    const swept: ForgeSweepResult[] = [
      {
        status: 'failure',
        refusal: 'the guard could not be consulted',
        objects: [],
        unread: [],
        handWork: [],
      },
      {
        status: 'success',
        refusal: 'refused, its status not said so',
        objects: [],
        unread: [],
        handWork: [],
      },
    ];

    for (const sweep of swept) {
      const settled = await settleCoveredCall({
        store,
        run,
        call,
        listing: listing(0),
        sweep,
        clock: await clockReadNow(),
        by: 'sweep',
      });
      expect(settled).toEqual({
        settled: false,
        line:
          '  the call of 2 Contact row(s) the run stopped during stays named: the sweep did not go ' +
          'through: --sweep-list looks again, and says what settles the call; if it ends the same ' +
          "way, delete the run's records without a sweep, empty them from the org's recycle bin, " +
          'and --sweep-list then gives the word that settles it',
        why: { code: 'notThrough' },
      });
    }
    expect(store.settleInFlight).not.toHaveBeenCalled();
  });

  it('settles by a sweep that ran to its end and kept something, its objects whole, as it counts them', async () => {
    // A sweep that deletes nothing and keeps a record changed since ends in
    // failure, with every object it read: nothing of the call left among
    // them, the call is settled, as before a sweep that threw was told apart.
    const store = { settleInFlight: vi.fn(async () => true) };
    const settled = await settleCoveredCall({
      store,
      run,
      call,
      listing: listing(0),
      sweep: { status: 'failure', objects: [], unread: [], handWork: [] },
      clock: await clockReadNow(),
      by: 'sweep',
    });

    expect(settled.settled).toBe(true);
    expect(store.settleInFlight).toHaveBeenCalledWith('run-1', call, 'sweep', expect.any(String));
  });
});

describe('settleCoveredCall, of a call whose records are known by the values it sent', () => {
  const run = { runId: 'run-1', created: [] };
  const call = { objectApiName: 'Contact', rows: 2, at: AT };
  const settle = async (handWork: ForgeSweepResult['handWork']) => {
    const store = { settleInFlight: vi.fn(async () => true) };
    return settleCoveredCall({
      store,
      run,
      call,
      listing: listing(2),
      sweep: {
        status: 'success',
        objects: [{ objectApiName: 'Contact', found: 2, deleted: 2, alreadyGone: 0, kept: 0 }],
        unread: [],
        handWork,
      } as never,
      clock: await clockReadNow(),
      by: 'sweep',
    });
  };

  it('is settled once one was deleted for each row it sent, whatever someone made beside them', async () => {
    // Told to look at a colleague's contact, one person was kept from the
    // next run by a call none of whose rows was left.
    const settled = await settle([{ objectApiName: 'Contact', count: 3, ofCalls: 0 }]);
    expect(settled.settled).toBe(true);
  });

  it('says of the others no more than the rows left can have made', async () => {
    const settled = await settle([{ objectApiName: 'Contact', count: 3, ofCalls: 1 }]);
    expect(settled).toMatchObject({
      settled: false,
      unchecked: 'handWork',
      why: { code: 'left', left: { handWork: 3, ofCall: 1 } },
    });
    expect(settled.line).toContain("at most 1 of them the call's");
  });
});

describe('settleCoveredCall, while the org may still be running the call', () => {
  const run = { runId: 'run-1', created: [] };
  const call = { objectApiName: 'Contact', rows: 2, at: AT };
  /** The listing, read `seconds` after the call went, by the org's clock. */
  const readAfter = (seconds: number, extra: Partial<ForgeSweepListing> = {}) => ({
    ...listing(0),
    readAt: new Date(Date.parse(AT) + seconds * 1_000).toISOString(),
    ...extra,
  });
  const settle = async (over: Partial<Parameters<typeof settleCoveredCall>[0]>) => {
    const settleInFlight = vi.fn(async () => true);
    const settled = await settleCoveredCall({
      store: { settleInFlight },
      run,
      call,
      listing: listing(0),
      clock: await clockReadNow(),
      by: 'sweep-list',
      now: () => new Date(Date.parse(AT) + 60_000),
      ...over,
    });
    expect(settleInFlight).toHaveBeenCalledTimes(settled.settled ? 1 : 0);
    return settled;
  };

  it('keeps it named, nothing of it found, and says from when the same line may settle it', async () => {
    // Listed a minute after a run was killed, the call was settled, and the
    // org, which held it on a lock, wrote its rows a moment later.
    expect(await settle({ listing: readAfter(60) })).toEqual({
      settled: false,
      line:
        '  the call of 2 Contact row(s) the run stopped during stays named: the org may still be ' +
        'running it, which Salesforce lets last ten minutes at most, and what it writes would ' +
        'come after this read: ask again from 2026-09-20T10:12:05Z, in about 9 minute(s)',
      why: { code: 'stillRunning', retryAt: '2026-09-20T10:12:05Z' },
      retryAt: '2026-09-20T10:12:05Z',
    });
    expect((await settle({ listing: readAfter(599) })).settled).toBe(false);
    expect((await settle({ listing: readAfter(600) })).settled).toBe(true);
  });

  it('gives the same time however long the list took to read', async () => {
    // Read a minute past the call, its objects then for four minutes more:
    // the time given was four minutes late, and drifted with each list.
    const settled = await settle({
      listing: readAfter(60),
      now: () => new Date(Date.parse(AT) + 300_000),
    });
    expect(settled.retryAt).toBe('2026-09-20T10:12:05Z');
    expect(settled.line).toContain('ask again from 2026-09-20T10:12:05Z, in about 5 minute(s)');
  });

  it('gives it by this machine’s clock, the org’s some way ahead', async () => {
    const clock = orgClock(() => Date.parse(AT) + 60_000);
    await clock.of(async () => new Date(Date.parse(AT) + 90_000).toISOString())();
    const settled = await settle({ listing: readAfter(90), clock });
    expect(settled.retryAt).toBe('2026-09-20T10:12:05Z');
  });

  it('counts the ten minutes by the org’s clock, as it stood when the call went', async () => {
    // The org five minutes ahead: read eleven minutes past the call's date as
    // the run's file gives it, only six had gone by there.
    const ahead = { clock: [{ at: AT, ahead: 5 * 60_000 }] };
    const window = { from: '2026-09-20T10:06:59Z', to: '2026-09-20T10:08:10Z' };
    const early = await settle({ run: { ...run, ...ahead }, listing: readAfter(660, { window }) });
    expect(early).toMatchObject({ settled: false, retryAt: expect.any(String) });
    const over = await settle({ run: { ...run, ...ahead }, listing: readAfter(900, { window }) });
    expect(over.settled).toBe(true);
  });

  it('comes before the person’s word: what is not in the org yet, no one can have looked for', async () => {
    const removed = {
      ...run,
      created: [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }],
    };
    const clock = await clockReadNow();
    clock.datesRecordsBy(async () => null);
    const early = await settle({ run: removed, listing: readAfter(60), clock });
    expect(early.unchecked).toBeUndefined();
    expect(early.line).not.toContain('--accept-unread-call');
    const over = await settle({ run: removed, listing: readAfter(601), clock });
    expect(over.unchecked).toBe('runGone');
  });

  it('settles nothing by a listing that does not say when it was read', async () => {
    const undated = listing(0);
    delete undated.readAt;
    const settled = await settle({ listing: undated });
    expect(settled).toMatchObject({ settled: false });
    expect(settled.line).toContain("the org's clock could not be read");
  });

  it('gives that time beside the call it leaves named', async () => {
    const after = await callAfterSweep({
      store: { settleInFlight: vi.fn(async () => true) },
      run: { ...run, brokenCalls: [], inFlight: call },
      call,
      listing: readAfter(60),
      clock: await clockReadNow(),
      by: 'sweep-list',
      say: vi.fn(),
      now: () => new Date(Date.parse(AT) + 60_000),
    });
    expect(after).toEqual({ ...call, retryAt: '2026-09-20T10:12:05Z' });
    expect(inFlightCallJson(after)).toEqual({
      inFlightCall: { ...call, retryAt: '2026-09-20T10:12:05Z' },
    });
  });
});

describe('settleCoveredCall, by what a user without View All Data was shown', () => {
  const run = { runId: 'run-1', created: [] };
  const call = { objectApiName: 'Contact', rows: 2, at: AT };
  const settledAs = async (org: ReturnType<typeof readAs>, made = 0) => {
    const store = { settleInFlight: vi.fn(async () => true) };
    const said = await settleCoveredCall({
      store,
      run,
      call,
      listing: listing(made),
      clock: await clockReadNow(org),
      by: 'sweep-list',
    });
    return { said, store };
  };

  it('keeps the call named: what sharing hides from that user is no record gone', async () => {
    // Records of the call the reader could not see were in the org: the listing
    // found nothing, the call was settled, and no removal named it again.
    const { said, store } = await settledAs(readAs(false));

    expect(said).toEqual({
      settled: false,
      line:
        '  the call of 2 Contact row(s) the run stopped during stays named: nothing of it was ' +
        'found, but the user the org is read as has no View All Data, and a record it cannot ' +
        "see may still be there: the run's removal, its sweep or its listing, settles the call " +
        'as a user who has View All Data',
      why: { code: 'unseen' },
    });
    expect(store.settleInFlight).not.toHaveBeenCalled();
  });

  it('keeps it named when the permission could not be read, or no org was given to read it', async () => {
    const refusing = readAs(true);
    refusing.query.mockRejectedValue(new Error('INVALID_TYPE: UserPermissionAccess'));
    const { said, store } = await settledAs(refusing);

    expect(said.settled).toBe(false);
    expect(said.line).toContain(
      'has View All Data could not be read (INVALID_TYPE: UserPermissionAccess)',
    );
    expect(store.settleInFlight).not.toHaveBeenCalled();
    expect(await orgClock().unseen()).toBe('the user the org is read as is not known');
  });

  it('asks for it once, and only of a call it would settle', async () => {
    const seesAll = readAs(true);
    expect((await settledAs(seesAll)).said.settled).toBe(true);
    expect(seesAll.query).toHaveBeenCalledTimes(1);

    const left = readAs(false);
    expect((await settledAs(left, 2)).said.line).toContain('2 tied to the run');
    expect(left.query).not.toHaveBeenCalled();

    const clock = await clockReadNow(seesAll);
    await Promise.all([clock.unseen(), clock.unseen()]);
    expect(seesAll.query).toHaveBeenCalledTimes(2);
  });
});

describe('settleCoveredCall, of a run that created nothing', () => {
  const run = { runId: 'run-1', created: [] };
  /** The call as a machine five minutes behind the org dated it: 10:02:05 by the org's clock. */
  const call = { objectApiName: 'Contact', rows: 2, at: '2026-09-20T09:57:05.000Z' };
  const clock = [{ at: '2026-09-20T09:56:59.000Z', ahead: 5 * 60_000 }];
  const settle = async (from: Pick<SyncRunKept, 'clock'>, at = call.at) => {
    const store = { settleInFlight: vi.fn(async () => true) };
    const settled = await settleCoveredCall({
      store,
      run: { ...run, ...from },
      call: { ...call, at },
      listing: listing(0),
      // The machine set right since: the two clocks agree at the removal.
      clock: await clockReadNow(),
      by: 'sweep-list',
    });
    return { settled, store };
  };

  it('sets the call in its window by how far the clocks stood as the run wrote, whatever they say since', async () => {
    const { settled, store } = await settle({ clock });

    expect(settled.settled).toBe(true);
    expect(store.settleInFlight).toHaveBeenCalledTimes(1);
  });

  it('leaves to the person’s word a call the window does not reach by that clock, though it does by the one of the removal', async () => {
    // 10:02:05 by this machine's clock then is 10:07:05 by the org's.
    const { settled, store } = await settle({ clock }, AT);

    expect(settled).toEqual({
      settled: false,
      line:
        '  the call of 2 Contact row(s) the run stopped during stays named: ' +
        "the sweep's window does not reach a minute past the call: look in the org for what the " +
        'call wrote, 2 Contact record(s) at most, created in the ten minutes after ' +
        `2026-09-20 10:02 UTC; once you have, --accept-unread-call Contact@${AT} of the removal of ` +
        "the run's file settles it at your word, deleting nothing of the call, as that removal " +
        'undoes the rest of the run',
      why: { code: 'windowShort' },
      // No list will ever reach it: asked again, each says the same.
      unchecked: 'unplaced',
    });
    expect(store.settleInFlight).not.toHaveBeenCalled();
  });

  it('sets it by the clock of the removal when the run’s file says none', async () => {
    expect((await settle({}, AT)).settled.settled).toBe(true);
    expect((await settle({})).settled.settled).toBe(false);
  });
});

describe('an upsert some of whose records are gone', () => {
  const call = { objectApiName: 'Account', rows: 10, at: AT, upsert: true as const };

  it('is said by how many are, which the org may have made anew, and gives them in the JSON', () => {
    const [one] = restCallsOpen({ inFlight: { ...call, gone: 1 } });
    const [two] = restCallsOpen({ brokenCalls: [{ ...call, gone: 2 }] });

    expect(one && inFlightCallLine(one, 'TGT', '--sweep-list')).toBe(
      '  the run stopped during a call of 10 Account row(s): 1 of the records this call wrote ' +
        'over is gone: the org may have made it anew, under an Id its file does not name; ' +
        "--sweep-list shows what the run's user created in the run's window",
    );
    expect(two && inFlightCallLine(two, 'TGT', '--sweep-list')).toContain(
      '2 of the records this call wrote over are gone: the org may have made them anew',
    );
    expect(inFlightCallJson(two)).toEqual({
      inFlightCall: { objectApiName: 'Account', rows: 10, at: AT, gone: 2, broke: true },
    });
  });

  it('can have made those alone, whatever its rows', async () => {
    expect(
      unansweredRowsOf({
        inFlight: { ...call, gone: 2 },
        brokenCalls: [{ objectApiName: 'Contact', rows: 3, at: AT }],
      }),
    ).toEqual([
      { objectApiName: 'Account', rows: 2 },
      { objectApiName: 'Contact', rows: 3 },
    ]);

    const settled = await settleCoveredCall({
      store: { settleInFlight: vi.fn(async () => true) },
      run: { runId: 'run-1', created: [] },
      call: { objectApiName: 'Contact', rows: 10, at: AT, gone: 2 },
      listing: {
        ...listing(0),
        handWork: [{ objectApiName: 'Contact', count: 5 }],
      },
      clock: await clockReadNow(),
      by: 'sweep-list',
    });
    expect(settled.settled).toBe(false);
    expect(settled.line).toContain("at most 2 of them the call's");
  });
});

describe('sweepInputOfRun, of a run that kept the prints of its call’s rows', () => {
  const prints = { key: 'k'.repeat(43), fields: ['LastName'], shapes: [] };
  const kept = (at: string): SyncRunKept =>
    ({
      runId: 'run-1',
      created: [],
      notAsRead: {},
      runUserId: '005000000000001AAA',
      inFlight: { objectApiName: 'Contact', rows: 2, at: AT },
      [CALL_PRINTS]: [{ ...prints, objectApiName: 'Contact', at }],
    }) as unknown as SyncRunKept;
  const input = async (at: string) => {
    const clock = await clockReadNow();
    const org = { ...readAs(true), queryDeleted: vi.fn(), serverTime: async () => AT };
    const built = { writtenBetween: { first: AT, last: AT } } as unknown as SweepInput;
    return sweepInputOfRun(kept(at), clock, org as never, async () => built);
  };

  it('hands the sweep those of the call it names, and none of another', async () => {
    expect((await input(AT)).calls).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', at: AT, prints }),
    ]);
    const [other] = (await input('2026-09-20T09:00:00.000Z')).calls ?? [];
    expect(other).not.toHaveProperty('prints');
  });
});

describe('runWrites and callWrites', () => {
  it('hand the sweep how far the clocks stood as the run wrote, when its file says it', () => {
    const serverTime = async () => AT;
    const clock = [{ at: AT, ahead: 300_000 }];
    const run = { firstWrittenAt: AT, lastWriteAt: AT };

    expect(runWrites({ ...run, clock }, serverTime)?.clock).toEqual(clock);
    expect(callWrites({ ...run, clock }, serverTime)?.clock).toEqual(clock);
    expect(runWrites(run, serverTime)).not.toHaveProperty('clock');
  });
});

describe('the dating of a run’s records a call is settled by, read past its ends', () => {
  /** A fake id: the object's prefix and a counter, the length of a real one. */
  const fakeId = (prefix: string, n: number): string =>
    `${prefix}${String(n).padStart(12, '0')}AAA`;
  /** 600 accounts: three statements of 200, its first and its last read first, the middle after. */
  const ids = Array.from({ length: 600 }, (_, n) => fakeId('001', 1000 + n));
  /** A run killed during its call of contacts, its accounts created first. */
  const run = {
    runId: 'run-1',
    created: [{ objectApiName: 'Account', ids }],
    inFlight: { objectApiName: 'Contact', rows: 3, at: AT },
    firstWrittenAt: '2026-09-20T10:02:00.000Z',
    lastWrittenAt: '2026-09-20T10:02:04.000Z',
  } as unknown as SyncRunKept;
  /** What the sweep was told: the run's records found in the org, its window dated by them. */
  const told = (signal: AbortSignal): SweepInput =>
    ({
      writtenBetween: { first: '2026-09-20T10:02:00.000Z', last: '2026-09-20T10:02:04.000Z' },
      created: run.created,
      createdReadWhole: true,
      signal,
    }) as unknown as SweepInput;

  /**
   * The org holding, of the run's accounts, `kept` alone, its middle
   * statement answered by `middle` when given.
   */
  function orgHolding(kept: readonly string[], middle?: () => void) {
    return {
      ...readAs(true),
      serverTime: async () => '2026-09-20T12:00:00.000Z',
      queryDeleted: vi.fn(async (soql: string) => {
        if (soql.includes(`'${ids[200]}'`)) middle?.();
        return {
          records: kept
            .filter((id) => soql.includes(`'${id}'`))
            .map((Id) => ({ Id, CreatedDate: '2026-09-20T10:02:02.000Z' })),
        };
      }),
    };
  }

  /** The call settled, or not, by a listing that found nothing, the records dated by `org`. */
  async function settledBy(
    org: Pick<ReturnType<typeof orgHolding>, 'serverTime' | 'queryDeleted' | 'query'>,
    stop: AbortController,
  ) {
    const clock = orgClock(() => Date.parse('2026-09-20T12:00:00.000Z'));
    await clock.of(async () => '2026-09-20T12:00:00.000Z')();
    await sweepInputOfRun(run, clock, org, async () => told(stop.signal), stop.signal);
    const store = { settleInFlight: vi.fn(async () => true) };
    const said = await settleCoveredCall({
      store,
      run,
      call: { objectApiName: 'Contact', rows: 3, at: AT },
      listing: listing(0),
      clock,
      by: 'sweep-list',
    });
    return { dated: await clock.recordsDated(), said, store };
  }

  it('reads as unread, never as gone, a run whose records its middle statement was reading when the stop came', async () => {
    // Read as gone, the call was said unchecked, nothing of the run left in
    // the org, and the word that settles it at your word named, while the
    // middle statement had not answered whole.
    const stop = new AbortController();
    const org = orgHolding([], () => stop.abort());

    const { dated, said, store } = await settledBy(org, stop);

    expect(org.queryDeleted).toHaveBeenCalledTimes(3);
    expect(dated).toBeUndefined();
    expect(said.settled).toBe(false);
    expect(said.unchecked).toBeUndefined();
    expect(said.line).not.toContain('--accept-unread-call');
    expect(said.line).toContain("the run's records could not be dated");
    expect(store.settleInFlight).not.toHaveBeenCalled();
  });

  /** The org failing the statement of the run's accounts that `fails` names, holding none of them. */
  function orgFailing(fails: (soql: string) => boolean) {
    return {
      ...readAs(true),
      serverTime: async () => '2026-09-20T12:00:00.000Z',
      queryDeleted: vi.fn(async (soql: string) => {
        if (fails(soql)) throw new Error('request to the org failed, reason: ECONNRESET');
        return { records: [] };
      }),
    };
  }

  for (const [which, fails] of [
    ['its first and last statements', (soql: string) => !soql.includes(`'${ids[200]}'`)],
    ['its middle statement', (soql: string) => soql.includes(`'${ids[200]}'`)],
  ] as const) {
    it(`reads as unread, never as gone, a run whose records ${which} failed to read`, async () => {
      // Taken for "nothing left", a reset connection said the call
      // unchecked, named the word that settles it at your word, and its
      // window was never read.
      const org = orgFailing(fails);

      const { dated, said, store } = await settledBy(org, new AbortController());

      expect(dated).toBeUndefined();
      expect(said.settled).toBe(false);
      expect(said.unchecked).toBeUndefined();
      expect(said.line).not.toContain('--accept-unread-call');
      expect(store.settleInFlight).not.toHaveBeenCalled();
    });
  }

  it('reads as gone a run none of whose records its three statements found, read whole', async () => {
    const stop = new AbortController();

    const { dated, said } = await settledBy(orgHolding([]), stop);

    expect(dated).toBeNull();
    expect(said.unchecked).toBe('runGone');
  });

  it('dates the run by the records its middle statement found, its ends holding none', async () => {
    const stop = new AbortController();

    const { dated } = await settledBy(orgHolding(ids.slice(300, 305)), stop);

    expect(dated).toEqual({
      first: '2026-09-20T10:02:02.000Z',
      last: '2026-09-20T10:02:02.000Z',
    });
  });
});
