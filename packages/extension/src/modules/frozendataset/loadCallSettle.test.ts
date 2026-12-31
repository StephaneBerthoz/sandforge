import { describe, expect, it, vi } from 'vitest';
import type { ForgeSweepListing, ForgeSweepResult } from '@sandforge/shared';
import {
  callInfoOf,
  calledOf,
  loadRemovalStatus,
  mayBeAJob,
  jobReadBackWords,
  listedLoad,
  openCallsOfLoad,
  loadCallsAhead,
  removalCallsAhead,
  removalCallsOf,
  settleLoadCall,
  type LoadCallToSettle,
} from './loadCallSettle.js';
import type { RecordedLoad, StoppedCall } from './SasReferenceIdMappingStore.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT = id('001', 1);
const CALL = { objectApiName: 'Contact', rows: 3, at: '2026-10-01T10:00:10.000Z' };
const STOPPED: StoppedCall = {
  call: CALL,
  startedAt: '2026-10-01T10:00:00.000Z',
  loadedAt: CALL.at,
  calls: { first: '2026-10-01T10:00:01.000Z', last: '2026-10-01T10:00:01.500Z' },
  namesRecords: true,
};
const CREATED = [{ objectApiName: 'Account', ids: [ACCOUNT] }];

/** What a sweep's listing says of a window that reaches a minute past the call, nothing found. */
const COVERING: ForgeSweepListing = {
  window: { from: '2026-10-01T10:00:00Z', to: '2026-10-01T10:01:10Z' },
  readAt: '2026-10-01T11:00:00.000Z',
  looked: ['Account', 'Contact'],
  found: [],
  unread: [],
  handWork: [],
};
const SWEPT: ForgeSweepResult = { status: 'success', objects: [], unread: [], handWork: [] };

/** The org: its clock this machine's, the account dated a second into the load. */
function orgOf() {
  return {
    serverTime: vi.fn(async () => new Date().toISOString()),
    // Read as a user who holds View All Data.
    query: vi.fn(async () => ({
      totalSize: 1,
      records: [{ PermissionsViewAllData: true }] as unknown[],
    })),
    queryDeleted: vi.fn(async () => ({
      records: [{ Id: ACCOUNT, CreatedDate: '2026-10-01T10:00:01.000+0000' }],
    })),
  };
}

function settling(over: Partial<LoadCallToSettle> = {}) {
  const store = { settleCall: vi.fn(async () => true) };
  return {
    store,
    settled: settleLoadCall({
      store,
      stopped: STOPPED,
      created: CREATED,
      removal: orgOf(),
      listing: COVERING,
      sweep: SWEPT,
      by: 'sweep',
      ...over,
    }),
  };
}

describe('loadRemovalStatus', () => {
  it('is partial for a call or a job left open, and for a sweep of any load that left some', () => {
    const swept = (status: ForgeSweepResult['status']) => ({ status });
    expect(loadRemovalStatus('success', [], undefined)).toBe('success');
    expect(loadRemovalStatus('success', [undefined, swept('success')], undefined)).toBe('success');
    expect(loadRemovalStatus('success', [], { objectApiName: 'Contact' })).toBe('partial');
    expect(loadRemovalStatus('success', [swept('success'), swept('partial')], undefined)).toBe(
      'partial',
    );
  });

  it('leaves a removal cancelled, or that left records of its own, as it ended', () => {
    const left = { objectApiName: 'Contact' };
    expect(loadRemovalStatus('cancelled', [], left)).toBe('cancelled');
    expect(loadRemovalStatus('failure', [{ status: 'partial' }], left)).toBe('failure');
  });
});

describe('listedLoad', () => {
  const MINUTE = 60_000;
  const LOAD: Parameters<typeof listedLoad>[0] = {
    startedAt: STOPPED.startedAt,
    endedAt: CALL.at,
    created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
    mapping: new Map([['Account-000001', ACCOUNT]]),
    calls: STOPPED.calls!,
    inFlight: CALL,
  };
  const at = (ms: number) => Date.parse(CALL.at) + ms;

  it('says with the list which call the org may still be running, and from when it can no longer', () => {
    expect(listedLoad(LOAD, COVERING, undefined, at(MINUTE))).toEqual({
      loadedAt: CALL.at,
      listing: COVERING,
      callsRunning: [{ ...CALL, datable: true, retryAt: '2026-10-01T10:10:10Z' }],
    });
  });

  it('says nothing of it from that time on, nor of a call no list settles, nor of a load stopped during none', () => {
    const plain = { loadedAt: CALL.at, listing: COVERING };
    expect(listedLoad(LOAD, COVERING, undefined, at(10 * MINUTE))).toEqual(plain);
    // No record of the load answered: nothing dates the call, and no sweep settles it.
    const alone = { ...LOAD, created: [], mapping: new Map() };
    expect(listedLoad(alone, COVERING, undefined, at(MINUTE))).toEqual(plain);
    expect(listedLoad({ ...LOAD, inFlight: undefined }, COVERING, undefined, at(MINUTE))).toEqual(
      plain,
    );
  });
});

describe('settleLoadCall', () => {
  it('settles the call a sweep looked through to a minute past, nothing of it left, the clock set against the load’s records', async () => {
    const { store, settled } = settling();

    await expect(settled).resolves.toMatchObject({ settled: true });
    expect(store.settleCall).toHaveBeenCalledWith(CALL, CALL.at, 'sweep', expect.any(String));
  });

  it('settles nothing by what a user without View All Data was shown, and says who settles it', async () => {
    // Its sweep found nothing of the call: records of it that user cannot see
    // stayed in the org, and no step of the load named the call again.
    const org = orgOf();
    org.query.mockResolvedValue({ totalSize: 1, records: [{ PermissionsViewAllData: false }] });
    const { store, settled } = settling({ removal: org });

    const said = await settled;
    expect(said.settled).toBe(false);
    expect(said.line).toContain('stays named: nothing of it was found, but the user the org is ');
    expect(said.line).toContain('as a user who has View All Data');
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('settles nothing when the mapping that names the load’s records could not be read', async () => {
    const { store, settled } = settling({ created: { unread: 'EBUSY' } });

    await expect(settled).resolves.toMatchObject({ settled: false });
    expect((await settled).line).toContain('could not be read from the sas (EBUSY)');
    expect((await settled).why).toEqual({ code: 'recordsUnread', said: 'EBUSY' });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('settles nothing by a sweep once the load names no record to set the clock against, and names the word', async () => {
    // Taken back whole: a window kept, nothing of the load to check the
    // org's clock by. Settled by a sweep, nothing checked where the call
    // stood in that window.
    const { store, settled } = settling({ created: [], removalLine: 'remove --target TGT' });

    await expect(settled).resolves.toEqual({
      settled: false,
      unchecked: 'runGone',
      why: { code: 'runGone' },
      line:
        '  the call of 3 Contact row(s) the run stopped during stays named: nothing the load ' +
        'created is named in the sas any more to set the call in its window by: remove --target ' +
        `TGT --accept-unread-call Contact@${CALL.at} settles it at your word, deleting nothing`,
    });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('settles the call by the dates kept of the load’s records, or by the clock its journal read, once none is left', async () => {
    // Only a line of the command line settled it, and every load of the same
    // data stayed refused until then.
    const window = { first: '2026-10-01T10:00:01.000Z', last: '2026-10-01T10:00:01.000Z' };
    const kept = settling({ created: [], stopped: { ...STOPPED, datedBy: { window } } });
    await expect(kept.settled).resolves.toMatchObject({ settled: true });
    expect(kept.store.settleCall).toHaveBeenCalledWith(CALL, CALL.at, 'sweep', expect.any(String));

    const first = { ...STOPPED };
    delete first.loadedAt;
    delete first.namesRecords;
    const clock = [{ at: STOPPED.startedAt!, ahead: 0 }];
    const alone = settling({
      created: [],
      stopped: { ...first, asLoad: CALL.at, datedBy: { clock } },
    });
    await expect(alone.settled).resolves.toMatchObject({ settled: true });
    expect(alone.store.settleCall).toHaveBeenCalledWith(
      CALL,
      undefined,
      'sweep',
      expect.any(String),
    );
  });

  it.each([
    ['refused', { ...COVERING, refusal: 'The user the load wrote as could not be read.' }, orgOf()],
    [
      'read by no clock of the org',
      COVERING,
      { ...orgOf(), serverTime: vi.fn().mockRejectedValue(new Error('UNKNOWN_EXCEPTION')) },
    ],
  ])(
    'gives the word of a load of which nothing is left whose sweep is %s, asked again for nothing',
    async (_why, listing, removal) => {
      const datedBy = {
        window: { first: '2026-10-01T10:00:01.000Z', last: '2026-10-01T10:00:01.000Z' },
      };
      const { store, settled } = settling({
        created: [],
        listing,
        removal,
        sweep: undefined,
        by: 'sweep-list',
        stopped: { ...STOPPED, datedBy },
      });

      await expect(settled).resolves.toMatchObject({ settled: false, unchecked: 'runGone' });
      expect(store.settleCall).not.toHaveBeenCalled();

      // The same of a load whose records are still there: asked again, it may be told.
      const left = settling({ listing, removal, sweep: undefined, by: 'sweep-list' });
      expect(await left.settled).not.toHaveProperty('unchecked');
      expect((await left.settled).line).toContain('--sweep-list looks again');
    },
  );

  it('settles nothing by dates kept that the org’s clock no longer agrees with', async () => {
    const window = { first: '2026-10-01T11:00:01.000Z', last: '2026-10-01T11:00:01.000Z' };
    const { store, settled } = settling({
      created: [],
      stopped: { ...STOPPED, datedBy: { window } },
    });
    await expect(settled).resolves.toMatchObject({ settled: false, why: { code: 'clockApart' } });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('says a call the org may still be running before that nothing dates it or that it may be a job, and when to ask again', async () => {
    // Read a minute after the call went: nothing is to be found of it yet, and
    // the word both would send to is refused until its ten minutes are over.
    const now = () => new Date('2026-10-01T10:01:10.000Z');
    const retryAt = '2026-10-01T10:10:10Z';
    for (const over of [
      { created: [], removalLine: 'remove --target TGT' },
      { bulkThreshold: 2, removalLine: 'remove --target TGT' },
    ]) {
      const { store, settled } = settling({ ...over, now });

      const said = await settled;
      expect(said).toMatchObject({
        settled: false,
        why: { code: 'stillRunning', retryAt },
        retryAt,
      });
      expect(said.line).toContain('the org may still be running it');
      expect(said.line).not.toContain('--accept-unread-call');
      expect(store.settleCall).not.toHaveBeenCalled();
    }
  });

  it('settles by no sweep a call that may have been a Bulk API job, and names the way out', async () => {
    const { store, settled } = settling({
      stopped: { ...STOPPED, call: { ...CALL, rows: 5_000 } },
      removalLine: 'remove --target TGT',
    });

    await expect(settled).resolves.toEqual({
      settled: false,
      line:
        '  the call of 5000 Contact row(s) the run stopped during stays named: 5000 row(s) may ' +
        'have gone as a Bulk API job, which the org runs on to its end whatever stopped the ' +
        'load, and which nothing names by its id: no sweep can tell what it wrote, nor that it ' +
        'ended; once you have dealt with what it left, delete all the load created — remove ' +
        '--target TGT --yes, with --include-changed if a record changed since —, then remove ' +
        '--target TGT --accept-unread-call ' +
        `Contact@${CALL.at} settles it at your word, deleting nothing`,
      why: { code: 'mayBeJob' },
    });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('settles a call that broke once it was out as the one a load stopped during', async () => {
    const broke = { ...CALL, broke: true as const };
    const { store, settled } = settling({ stopped: { ...STOPPED, call: broke } });

    await expect(settled).resolves.toMatchObject({ settled: true });
    expect(store.settleCall).toHaveBeenCalledWith(
      expect.objectContaining({ objectApiName: 'Contact', at: CALL.at }),
      CALL.at,
      'sweep',
      expect.any(String),
    );
    const undated = settling({ stopped: { ...STOPPED, call: broke }, created: [] });
    expect((await undated.settled).line).toContain(
      'the call of 3 Contact row(s) that broke once it was out stays named: ',
    );
  });

  it('settles a Bulk API job named by its id by no sweep: it is read back by that id', async () => {
    const job = '750000000000001AAA';
    const { store, settled } = settling({
      stopped: { ...STOPPED, call: { ...CALL, rows: 5_000, job, jobsNamed: true } },
      removalLine: 'remove --target TGT',
    });

    await expect(settled).resolves.toEqual({
      settled: false,
      line: `  ${jobReadBackWords({ ...CALL, rows: 5_000, job }, 'remove --target TGT')}`,
      why: { code: 'job' },
    });
    expect((await settled).line).toContain(`Bulk API job ${job} of 5000 Contact row(s)`);
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('guesses at no job in a journal that names its jobs, nor of a call that broke', () => {
    expect(mayBeAJob({ rows: 150, jobsNamed: true }, 100)).toBe(false);
    expect(mayBeAJob({ rows: 150, broke: true }, 100)).toBe(false);
    expect(mayBeAJob({ rows: 5_000, job: '750000000000001AAA' })).toBe(false);
  });

  it('tells a call that may have gone as a job by its rows and the Bulk API threshold', () => {
    expect(mayBeAJob({ rows: 200 })).toBe(false);
    expect(mayBeAJob({ rows: 201 })).toBe(true);
    // Lowered, the threshold sends one job of every insert past it.
    expect(mayBeAJob({ rows: 3 }, 2)).toBe(true);
    expect(mayBeAJob({ rows: 2 }, 2)).toBe(false);
    // Raised, a REST call still carries no more than 200 rows.
    expect(mayBeAJob({ rows: 201 }, 10_000)).toBe(true);
  });

  it('settles nothing when the org’s clock cannot be read', async () => {
    const removal = orgOf();
    removal.serverTime.mockRejectedValue(new Error('UNKNOWN_EXCEPTION'));
    const { store, settled } = settling({ removal });

    await expect(settled).resolves.toMatchObject({ settled: false });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('settles nothing when the load’s records cannot be dated to set the clock against', async () => {
    const removal = orgOf();
    removal.queryDeleted.mockRejectedValue(new Error('INVALID_SESSION_ID'));
    const { store, settled } = settling({ removal });

    await expect(settled).resolves.toMatchObject({ settled: false });
    expect((await settled).line).toContain("the run's records could not be dated");
    expect((await settled).why).toEqual({ code: 'undated' });
    expect(store.settleCall).not.toHaveBeenCalled();
  });
});

describe('the call of a load, as the panel names it', () => {
  const load: Pick<
    RecordedLoad,
    'endedAt' | 'startedAt' | 'inFlight' | 'unanswered' | 'calls' | 'created' | 'mapping'
  > = {
    endedAt: CALL.at,
    startedAt: STOPPED.startedAt,
    inFlight: CALL,
    calls: STOPPED.calls!,
    created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
    mapping: new Map([['Account-000001', ACCOUNT]]),
  };

  it('names the call open, datable while the load names records', () => {
    expect(openCallsOfLoad(load)).toEqual([STOPPED]);
    expect(callInfoOf(load)).toEqual({ inFlightCall: { ...CALL, datable: true } });
    expect(callInfoOf({ ...load, created: [], mapping: new Map() })).toEqual({
      inFlightCall: { ...CALL, datable: false },
    });
  });

  it('names every call open of a load, those it went on after beside the one it stopped during', () => {
    const broke = { ...CALL, rows: 2, at: '2026-10-01T10:00:05.000Z', broke: true as const };
    const job = {
      ...CALL,
      rows: 900,
      at: '2026-10-01T10:00:06.000Z',
      job: '750000000000001AAA',
      jobsNamed: true as const,
    };

    expect(callInfoOf({ ...load, unanswered: [broke, job] })).toEqual({
      inFlightCall: { ...CALL, datable: true },
      otherCalls: [
        { ...broke, datable: true },
        {
          objectApiName: 'Contact',
          rows: 900,
          at: job.at,
          datable: false,
          jobId: '750000000000001AAA',
        },
      ],
    });
    expect(calledOf({ inFlight: CALL, unanswered: [{ ...broke, objectApiName: 'Case' }] })).toEqual(
      {
        calledObjects: ['Contact', 'Case'],
        unansweredRows: [
          { objectApiName: 'Contact', rows: CALL.rows },
          { objectApiName: 'Case', rows: broke.rows },
        ],
        calls: [
          { objectApiName: 'Contact', at: CALL.at },
          { objectApiName: 'Case', at: broke.at },
        ],
      },
    );
  });

  it('names a call that may have been a job not datable, a job', () => {
    expect(callInfoOf({ ...load, inFlight: { ...CALL, rows: 5_000 } })).toEqual({
      inFlightCall: { ...CALL, rows: 5_000, datable: false, job: true },
    });
    expect(callInfoOf(load, 2)).toEqual({
      inFlightCall: { ...CALL, datable: false, job: true },
    });
  });

  it('has the sweep look at the object of the call open, and of none settled', () => {
    const settled = { ...CALL, settlement: { by: 'sweep' as const, settledAt: CALL.at } };

    expect(calledOf(load)).toEqual({
      calledObjects: ['Contact'],
      unansweredRows: [{ objectApiName: 'Contact', rows: CALL.rows }],
      calls: [{ objectApiName: 'Contact', at: CALL.at }],
    });
    expect(calledOf({ inFlight: settled })).toEqual({});
    expect(calledOf({})).toEqual({});
  });

  it('names no call settled, nor one of a load that stopped between two calls', () => {
    const settled = { ...CALL, settlement: { by: 'sweep' as const, settledAt: CALL.at } };

    expect(openCallsOfLoad({ ...load, inFlight: settled })).toEqual([]);
    expect(callInfoOf({ ...load, inFlight: undefined })).toEqual({});
  });

  it('settles nothing after a removal asked without its sweep, which looked through no window, and says the call is left', async () => {
    const store = { settleCall: vi.fn(async () => true) };

    await expect(
      removalCallsOf({ store, load, removal: orgOf(), sweeping: undefined, sweep: undefined }),
    ).resolves.toEqual({ said: {}, left: CALL });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('leaves the call named, and says why, when settling it throws', async () => {
    const store = { settleCall: vi.fn(async () => true) };
    const sweeping = {
      get listing(): ForgeSweepListing {
        throw new Error('the listing could not be read back');
      },
    };

    await expect(
      removalCallsOf({ store, load, removal: orgOf(), sweeping, sweep: SWEPT }),
    ).resolves.toMatchObject({
      said: {
        inFlightCall: {
          settled: false,
          said: expect.stringContaining('stays named: the listing could not be read back'),
          why: { code: 'failed', said: 'the listing could not be read back' },
        },
      },
      left: { objectApiName: 'Contact' },
    });
    expect(store.settleCall).not.toHaveBeenCalled();
  });

  it('says what the removal’s sweep made of the call', async () => {
    const store = { settleCall: vi.fn(async () => true) };

    await expect(
      removalCallsOf({
        store,
        load,
        removal: orgOf(),
        sweeping: { listing: COVERING },
        sweep: SWEPT,
      }),
    ).resolves.toEqual({
      said: { inFlightCall: { ...CALL, datable: true, settled: true, said: expect.any(String) } },
    });
  });

  it('says first the call the sweep left open, of a load that left several', async () => {
    const store = { settleCall: vi.fn(async () => true) };
    // Past the window the sweep looked through.
    const late = { ...CALL, rows: 2, at: '2026-10-01T10:09:00.000Z', broke: true as const };

    const calls = await removalCallsOf({
      store,
      load: { ...load, unanswered: [late] },
      removal: orgOf(),
      sweeping: { listing: COVERING },
      sweep: SWEPT,
    });

    expect(calls.said.inFlightCall).toMatchObject({ at: late.at, broke: true, settled: false });
    expect(calls.said.otherCalls).toEqual([expect.objectContaining({ ...CALL, settled: true })]);
    expect(calls.left).toMatchObject({ objectApiName: 'Contact', at: late.at });
  });

  describe('of a removal that is previewed', () => {
    const ahead = (over: Partial<Parameters<typeof removalCallsAhead>[0]> = {}) => {
      const store = { settleCall: vi.fn(async () => true) };
      const foreseen = vi.fn((_goes: (key: string) => boolean) => SWEPT);
      return {
        store,
        foreseen,
        calls: removalCallsAhead({
          store,
          load,
          removal: orgOf(),
          parts: { listing: COVERING, foreseen },
          runGoes: () => true,
          ...over,
        }),
      };
    };

    it('says the call its sweep would settle, and writes no mark', async () => {
      const { calls, store } = ahead();

      const { said, left } = await calls;
      expect(said.inFlightCall).toMatchObject({
        settled: true,
        said: expect.stringContaining('would be settled: the sweep looks at Contact'),
      });
      expect(left).toBeUndefined();
      expect(store.settleCall).not.toHaveBeenCalled();
    });

    it('leaves the call open without a sweep, and a Bulk API job to the removal, which reads it back', async () => {
      await expect(ahead({ parts: undefined }).calls).resolves.toEqual({ said: {}, left: CALL });
      const inAJob = { ...load, inFlight: { ...CALL, job: '750000000000001AAA' } };
      await expect(ahead({ parts: undefined, load: inAJob }).calls).resolves.toEqual({ said: {} });
    });

    it('judges the sweep by the records of the load the removal would take', async () => {
      const runGoes = (key: string): boolean => key !== ACCOUNT.slice(0, 15);
      const { calls, foreseen } = ahead({ runGoes });
      await calls;
      expect(foreseen).toHaveBeenCalledWith(runGoes);
    });
  });

  describe('of the list of its sweep', () => {
    const listed = async (over: { listing?: ForgeSweepListing; sweep?: ForgeSweepResult } = {}) => {
      const store = { settleCall: vi.fn(async () => true) };
      const foreseen = vi.fn((_goes: (key: string) => boolean) => over.sweep ?? SWEPT);
      const left = await loadCallsAhead({
        store,
        load,
        removal: orgOf(),
        parts: { listing: over.listing ?? COVERING, foreseen },
      });
      expect(store.settleCall).not.toHaveBeenCalled();
      return { left, foreseen };
    };

    it('leaves none its sweep would settle, the load’s records gone with it', async () => {
      const { left, foreseen } = await listed();

      expect(left).toBeUndefined();
      expect(foreseen.mock.calls[0][0](ACCOUNT.slice(0, 15))).toBe(true);
      expect(foreseen.mock.calls[0][0]('001zzzzzzzzzzzz')).toBe(false);
    });

    it('names the one that sweep would leave: what it finds of its object stays, or it is refused', async () => {
      const handWork = [{ objectApiName: 'Contact', count: 2 }];

      await expect(listed({ sweep: { ...SWEPT, handWork } })).resolves.toMatchObject({
        left: { ...CALL },
      });
      await expect(
        listed({ listing: { ...COVERING, refusal: 'No window.' } }),
      ).resolves.toMatchObject({ left: { ...CALL } });
    });
  });
});
