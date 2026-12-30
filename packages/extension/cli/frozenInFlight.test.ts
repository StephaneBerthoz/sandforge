import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeSweepListing, FrozenRemovalResult } from '@sandforge/shared';
import {
  SasReferenceIdMappingStore,
  type StoppedCall,
} from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { jobWords } from '../src/modules/frozendataset/loadCallSettle.js';
import {
  acceptLoadCalls,
  anyCallOpen,
  anyCallRunning,
  callsAheadLines,
  earlierLoadOpenOf,
  earlierLoadWayOut,
  loadCallJson,
  loadCallLines,
  loadCallsOf,
  partialForItsCallsAlone,
  pastTheWindowWords,
  sasStoreOf,
  settleLoadCall,
  type OwnCall,
} from './frozenInFlight.js';
import { inFlightCallLine } from './inFlightCall.js';
import { commandOf, typedWord } from './invocation.js';

const LOADED_AT = '2026-10-01T10:00:03.000Z';
const JOURNAL = join(tmpdir(), 'sas', 'referenceid-mapping.org.load-1.ndjson');

/** The call of contacts the load of `LOADED_AT` stopped during. */
const OWN: StoppedCall = {
  call: { objectApiName: 'Contact', rows: 150, at: LOADED_AT },
  startedAt: '2026-10-01T10:00:00.000Z',
  journal: JOURNAL,
  loadedAt: LOADED_AT,
  namesRecords: true,
};

/** The call of a load killed before it named a record. */
const UNNAMED: StoppedCall = {
  call: { objectApiName: 'Account', rows: 1, at: '2026-10-02T09:00:01.000Z' },
  startedAt: '2026-10-02T09:00:00.000Z',
  journal: JOURNAL,
};

/** A call that broke once it was out, the load going on after it. */
const BROKE: StoppedCall = {
  ...OWN,
  call: {
    objectApiName: 'Case',
    rows: 200,
    at: '2026-10-01T10:00:02.000Z',
    broke: true,
    jobsNamed: true,
  },
};

const JOB = '750000000000001AAA';
/** A Bulk API job of the load whose state could not be read. */
const IN_A_JOB: StoppedCall = {
  ...OWN,
  call: { ...OWN.call, rows: 900, job: JOB, jobsNamed: true },
};

/** A call of the load the step reads, as `loadCallsOf` names it. */
const ownOf = (stopped: StoppedCall): OwnCall => ({
  objectApiName: stopped.call.objectApiName,
  rows: stopped.call.rows,
  at: stopped.call.at,
  ...(stopped.call.broke ? { broke: true as const } : {}),
  stopped,
});

const storeOf = (calls: StoppedCall[]) => () => ({ stoppedCalls: async () => calls });

/** The store as a load reads it before it writes: the calls open, and no load under way elsewhere. */
const openOf = (calls: StoppedCall[]) => () => ({
  openCalls: async () => ({ stopped: calls, elsewhere: [] }),
});

/** A listing of a load's window, looking at `looked`. */
const listingOf = (looked: string[], extra: Partial<ForgeSweepListing> = {}): ForgeSweepListing =>
  ({
    looked,
    found: [],
    unread: [],
    window: { from: '2026-10-01T10:00:02.000Z', to: '2026-10-01T10:02:03.000Z' },
    ...extra,
  }) as unknown as ForgeSweepListing;

/** No job read back by the step. */
const NONE: ReadonlySet<string> = new Set();

describe('loadCallsOf', () => {
  it('takes the call of the load the step reads, and apart those of loads that named no record', async () => {
    await expect(loadCallsOf(storeOf([UNNAMED, OWN]), LOADED_AT)).resolves.toEqual({
      own: [ownOf(OWN)],
      unnamed: [UNNAMED],
    });
  });

  it('takes every call of the load the step reads, one that broke while it went on included', async () => {
    await expect(loadCallsOf(storeOf([OWN, BROKE]), LOADED_AT)).resolves.toEqual({
      own: [ownOf(OWN), ownOf(BROKE)],
      unnamed: [],
    });
  });

  it('takes no call of another load as the load’s own, and keeps it apart', async () => {
    const other = { ...OWN, loadedAt: '2026-09-30T08:00:00.000Z' };
    await expect(loadCallsOf(storeOf([other]), LOADED_AT)).resolves.toEqual({
      own: [],
      unnamed: [],
      others: [other],
    });
    await expect(loadCallsOf(storeOf([OWN]), undefined)).resolves.toEqual({
      own: [],
      unnamed: [],
      others: [OWN],
    });
  });

  it('says why the journals could not be read, rather than naming no call', async () => {
    const store = () => ({
      stoppedCalls: async (): Promise<StoppedCall[]> => {
        throw new Error('EACCES: permission denied');
      },
    });

    const calls = await loadCallsOf(store, LOADED_AT);

    expect(calls).toEqual({ own: [], unnamed: [], unread: 'EACCES: permission denied' });
    expect(loadCallLines(calls, 'TGT', 'load')).toEqual([
      '  warning: the journals of the sas could not be read (EACCES: permission denied): a load ' +
        'stopped during a call is not named here',
    ]);
  });

  it('reads a store that cannot be made as journals unread, where its making threw out of the step', async () => {
    // Outside any checkout the store's guard throws as the store is made:
    // made before the read, every removal ended on it, exit 1.
    const store = () => {
      throw new Error('No repository root found above /outside');
    };

    await expect(loadCallsOf(store, LOADED_AT)).resolves.toEqual({
      own: [],
      unnamed: [],
      unread: 'No repository root found above /outside',
    });
  });

  it('keeps when a removal of the load ran since, beside its call', async () => {
    const removed = { ...OWN, removedAt: '2026-10-02T08:00:00.000Z' };

    await expect(loadCallsOf(storeOf([removed]), LOADED_AT)).resolves.toEqual({
      own: [ownOf(removed)],
      unnamed: [],
    });
  });
});

describe('a removal that leaves calls open', () => {
  const NONE = { own: [], unnamed: [] };
  const removed = (over: Partial<FrozenRemovalResult> = {}) =>
    ({ status: 'partial', objects: [], ...over }) as FrozenRemovalResult;
  const swept = (status: string) => ({ status }) as NonNullable<FrozenRemovalResult['sweep']>;

  it('tells a call of a load no removal reads, one of another load, or the sas unread', () => {
    expect(anyCallOpen(undefined)).toBe(false);
    expect(anyCallOpen(NONE)).toBe(false);
    expect(anyCallOpen({ ...NONE, unnamed: [UNNAMED] })).toBe(true);
    expect(anyCallOpen({ ...NONE, others: [OWN] })).toBe(true);
    expect(anyCallOpen({ ...NONE, unread: 'EACCES' })).toBe(true);
  });

  it('counts the load’s own call until the step settled it, and a job as a call', () => {
    expect(anyCallOpen({ ...NONE, own: [ownOf(OWN)] })).toBe(true);
    expect(anyCallOpen({ ...NONE, own: [{ ...ownOf(OWN), settled: true }] })).toBe(false);
    expect(anyCallOpen({ ...NONE, others: [IN_A_JOB] })).toBe(true);
  });

  it('gives what the sweep of a previewed removal would make of each call, under the line that removes', () => {
    const call = { objectApiName: 'Contact', rows: 3, at: LOADED_AT, datable: true };
    const word = 'sandforge frozen remove … --accept-unread-call Contact@x settles it';

    expect(
      callsAheadLines(
        {
          inFlightCall: { ...call, settled: false, said: `stays named: ${word}` },
          otherCalls: [{ ...call, settled: true, said: 'would be settled' }],
        },
        'sandforge frozen remove --config f.json --target TGT',
      ),
    ).toEqual([
      '  stays named: sandforge frozen remove --config f.json --target TGT ' +
        '--accept-unread-call Contact@x settles it',
      '  would be settled',
    ]);
    expect(callsAheadLines({}, 'sandforge frozen remove')).toEqual([]);
  });

  it('is partial for its calls alone when neither a record nor a sweep is left', () => {
    expect(partialForItsCallsAlone(removed())).toBe(true);
    expect(partialForItsCallsAlone(removed({ sweep: swept('success') }))).toBe(true);
    expect(partialForItsCallsAlone(removed({ sweep: swept('partial') }))).toBe(false);
    expect(
      partialForItsCallsAlone(
        removed({ otherLoadSweeps: [{ loadedAt: LOADED_AT, result: swept('failure') }] }),
      ),
    ).toBe(false);
    expect(partialForItsCallsAlone(removed({ status: 'success' }))).toBe(false);
  });
});

describe('loadCallLines', () => {
  it('names the load’s call with the words of Seed and Sync', () => {
    expect(loadCallLines({ own: [ownOf(OWN)], unnamed: [] }, 'TGT', 'load')).toEqual([
      inFlightCallLine(OWN.call, 'TGT', '--sweep-list'),
    ]);
  });

  it('names each call of a load that left several, and a Bulk API job by its id until it is read', () => {
    const calls = { own: [OWN, BROKE, IN_A_JOB].map(ownOf), unnamed: [] };

    const lines = loadCallLines(calls, 'TGT', 'load');
    expect(lines[0]).toBe(inFlightCallLine(OWN.call, 'TGT', '--sweep-list'));
    expect(lines[1]).toContain(
      'a call of 200 Case row(s) broke once it was out, its answer never back',
    );
    expect(lines[2]).toContain(`Bulk API job ${JOB} of 900 Contact row(s) runs on to its end`);
    // Read back by the step, which said what the org answered.
    expect(loadCallLines(calls, 'TGT', 'load', undefined, new Set([JOB]))).toEqual(
      lines.slice(0, 2),
    );
  });

  it('says how a call of another load went: broken once it was out, or the load stopped during it', () => {
    const lines = loadCallLines({ own: [], others: [BROKE, OWN], unnamed: [] }, 'TGT', 'load');

    expect(lines[0]).toContain(
      `the load of ${LOADED_AT} sent a call that broke once it was out, of 200 Case row(s)`,
    );
    expect(lines[1]).toContain(
      `the load of ${LOADED_AT} stopped during a call of 150 Contact row(s)`,
    );
  });

  it('says up to when the listing looked, and that what the call created after then is not in it', () => {
    // The window of a stopped load reaches a minute past its call while its
    // records date it; dated otherwise, it ends a minute past the last record
    // its journal names: held to reach a minute past the call, a listing that
    // showed the call's records said it did not cover it.
    const own = { own: [ownOf(OWN)], unnamed: [] };
    const cover = (listing: ForgeSweepListing, ahead: number | undefined) =>
      loadCallLines(own, 'TGT', 'load', { listing, ahead }).slice(1);
    const to = '2026-10-01T10:01:03.000Z';
    const window = { window: { from: '2026-10-01T10:00:00.000Z', to } };

    expect(cover(listingOf(['Contact'], window), 0)).toEqual([
      `  this listing looked at Contact up to ${to} (the org's clock), a minute past the call`,
    ]);
    // A window kept once the load's records went is not moved to the call,
    // whatever the org's clock now sets it at: never said to reach it.
    expect(
      loadCallLines(
        { own: [ownOf({ ...OWN, namesRecords: undefined })], unnamed: [] },
        'TGT',
        'load',
        { listing: listingOf(['Contact'], window), ahead: 0 },
      ).slice(1),
    ).toEqual([
      `  this listing looked at Contact up to ${to} (the org's clock), a minute past the last ` +
        'record the load named: what the call created after then is not in it',
    ]);
    // The org's clock five seconds ahead: the window, not moved to the call,
    // ends before a minute past it.
    expect(cover(listingOf(['Contact'], window), 5_000)).toEqual([
      `  this listing looked at Contact up to ${to} (the org's clock), a minute past the last ` +
        'record the load named: what the call created after then is not in it',
    ]);
    // Its clock unread, the call cannot be set against the window: the same words.
    expect(cover(listingOf(['Contact'], window), undefined)).toEqual(
      cover(listingOf(['Contact'], window), 5_000),
    );
    // The org's clock two minutes ahead: the call went after the window ended.
    expect(cover(listingOf(['Contact'], window), 120_000)).toEqual([
      `  the call went after this listing's window ended (${to}, the org's clock): nothing the ` +
        "load's call created is in it; the call's own line, below, says what settles it",
    ]);
    expect(cover(listingOf(['Case'], window), 0)).toEqual([
      '  this listing does not cover the call of 150 Contact row(s): the sweep did not look at ' +
        "Contact, and what the call left there is not in it; the call's own line, below, says what " +
        'settles it',
    ]);
    // Refused, the listing looked at nothing: its refusal says so already.
    expect(cover(listingOf([], { refusal: 'refused' } as Partial<ForgeSweepListing>), 0)).toEqual(
      [],
    );
  });

  it('no longer says the call’s records stay once a removal of the load ran', () => {
    const lines = loadCallLines(
      { own: [ownOf({ ...OWN, removedAt: '2026-10-02T08:00:00.000Z' })], unnamed: [] },
      'TGT',
      'load',
    );

    expect(lines).toEqual([
      '  the load stopped during a call of 150 Contact row(s), whose records no file names; a ' +
        'removal of it ran on 2026-10-02T08:00:00.000Z, and what it deleted of them is not ' +
        "recorded: --sweep-list shows what is left of what the load's user created in its window",
    ]);
    expect(lines.join('\n')).not.toContain('and stay');
  });

  it('names the word that settles the call once the removal took the load back whole', () => {
    const removed = { ...OWN, removedAt: '2026-10-02T08:00:00.000Z' };
    // Taken back whole: its mapping names none of the records it created.
    const whole = { ...removed, namesRecords: undefined };

    expect(loadCallLines({ own: [ownOf(whole)], unnamed: [] }, 'TGT', 'load').join('\n')).toContain(
      '; nothing of the load is left to set the call in that window by now: ' +
        `--accept-unread-call Contact@${LOADED_AT} settles the call at your word, deleting nothing`,
    );
    expect(
      loadCallLines({ own: [ownOf(removed)], unnamed: [] }, 'TGT', 'load').join('\n'),
    ).not.toContain('--accept-unread-call');
  });

  it('says the call of a load that named no record, where to look, and the word that settles it, no file to delete', () => {
    const lines = loadCallLines({ own: [], unnamed: [UNNAMED] }, 'TGT', 'replay', undefined, NONE, {
      removal: 'the removal (--remove)',
    });

    expect(lines).toEqual([
      '  a replay stopped during a call of 1 Account row(s), sent at 2026-10-02T09:00:01.000Z, ' +
        'before it named a record it created: those TGT took are named nowhere, and stay; no ' +
        'removal or sweep reads them',
      "    look for them in TGT among the Account records the replay's user created from then and " +
        'in the ten minutes after, the longest a call runs; once that is done, the removal ' +
        '(--remove) --accept-unread-call Account@2026-10-02T09:00:01.000Z settles the call at ' +
        'your word, deleting nothing',
    ]);
    // Deleted, the journal took with it what refuses the next load, which wrote the rows again.
    expect(lines.join('\n')).not.toContain(JOURNAL);
  });

  it('says of a call the org may still be running from when to ask again, and names neither the word nor a file', () => {
    const sentAt = Date.parse(UNNAMED.call.at);
    const other = { ...OWN, loadedAt: '2026-10-02T08:00:00.000Z', namesRecords: undefined };
    const at = { now: sentAt + 6_000 };
    const words = (stopped: StoppedCall, as: 'own' | 'others' | 'unnamed'): string =>
      loadCallLines(
        { own: [], unnamed: [], ...{ [as]: [as === 'own' ? ownOf(stopped) : stopped] } },
        'TGT',
        'load',
        undefined,
        NONE,
        at,
      ).join('\n');
    const quick = { ...other, call: { ...other.call, at: UNNAMED.call.at } };

    for (const said of [
      words(UNNAMED, 'unnamed'),
      words({ ...UNNAMED, call: { ...UNNAMED.call, broke: true } }, 'unnamed'),
      words(quick, 'others'),
      words({ ...quick, namesRecords: true }, 'others'),
      words(quick, 'own'),
      words({ ...quick, removedAt: '2026-10-02T09:00:05.000Z' }, 'own'),
    ]) {
      expect(said).toContain(
        'the org may still be running it, which Salesforce lets last ten minutes at most, and ' +
          'what it writes would come after this read: ask again from 2026-10-02T09:10:01Z, in ' +
          'about 10 minute(s)',
      );
      expect(said).not.toContain('--accept-unread-call');
      expect(said).not.toContain(JOURNAL);
    }
    // Its ten minutes over, the word is named.
    expect(
      loadCallLines({ own: [], unnamed: [UNNAMED] }, 'TGT', 'load', undefined, NONE, {
        now: sentAt + 600_000,
      }).join('\n'),
    ).toContain('--accept-unread-call Account@2026-10-02T09:00:01.000Z');
  });

  it('says of a call of many rows that it may have gone as a job, which ten minutes do not end', () => {
    const many = { ...UNNAMED, call: { ...UNNAMED.call, rows: 5_000 } };

    const lines = loadCallLines({ own: [], unnamed: [many] }, 'TGT', 'load').join('\n');

    expect(lines).toContain('may have gone as a Bulk API job, which the org runs on to its end');
    expect(lines).toContain('--accept-unread-call Account@2026-10-02T09:00:01.000Z');
    expect(lines).not.toContain(JOURNAL);
  });

  it('says nothing when no call was under way', () => {
    expect(loadCallLines({ own: [], unnamed: [] }, 'TGT', 'load')).toEqual([]);
  });
});

describe('loadCallLines, with the listing of --sweep-list', () => {
  const own = { own: [ownOf(OWN)], unnamed: [] };

  it('says the listing does not cover the call when it could not read the call’s object', () => {
    const lines = loadCallLines(own, 'TGT', 'load', {
      listing: listingOf(['Account', 'Contact'], {
        unread: [{ objectApiName: 'Contact', reason: 'INVALID_FIELD' }],
      }),
      ahead: 0,
    });

    expect(lines).toContain(
      '  this listing does not cover the call of 150 Contact row(s): the sweep could not read ' +
        'Contact (INVALID_FIELD): run the same command again; should the org refuse it each time, ' +
        'run it as a user who may read Contact',
    );
  });

  it('says it of an object past what it looks at, and of one it did not look at', () => {
    for (const listing of [
      listingOf(['Account', 'Contact'], { notLooked: ['Contact'] }),
      listingOf(['Account']),
    ]) {
      expect(loadCallLines(own, 'TGT', 'load', { listing, ahead: 0 })).toContain(
        '  this listing does not cover the call of 150 Contact row(s): the sweep did not look at ' +
          "Contact, and what the call left there is not in it; the call's own line, below, says what " +
          'settles it',
      );
    }
  });
});

describe('loadCallJson', () => {
  it('gives the load’s call under inFlightCall, and every call of a load that named no record under unrecordedCalls', () => {
    expect(loadCallJson({ own: [ownOf(OWN)], unnamed: [UNNAMED] }, true)).toEqual({
      inFlightCall: OWN.call,
      unrecordedCalls: [UNNAMED.call],
    });
    expect(loadCallJson({ own: [], unnamed: [UNNAMED] }, false)).toEqual({
      inFlightCall: UNNAMED.call,
      unrecordedCalls: [UNNAMED.call],
    });
    // Beside another load's removal, inFlightCall names no other load's call.
    expect(loadCallJson({ own: [], unnamed: [UNNAMED] }, true)).toEqual({
      unrecordedCalls: [UNNAMED.call],
    });
    expect(loadCallJson({ own: [ownOf(OWN)], unnamed: [] }, true)).toEqual({
      inFlightCall: OWN.call,
    });
  });

  it('gives with each call the org may still be running the time to ask again from', () => {
    const calls = { own: [ownOf(OWN)], unnamed: [UNNAMED], others: [] };
    const now = Date.parse(UNNAMED.call.at) + 6_000;

    expect(loadCallJson(calls, true, NONE, now)).toEqual({
      inFlightCall: OWN.call,
      unrecordedCalls: [{ ...UNNAMED.call, retryAt: '2026-10-02T09:10:01Z' }],
    });
    expect(anyCallRunning(calls, now)).toBe(true);
    expect(anyCallRunning(calls, now + 600_000)).toBe(false);
    // A Bulk API job is read back by its id, whatever the time.
    expect(
      anyCallRunning({ own: [], unnamed: [IN_A_JOB] }, Date.parse(IN_A_JOB.call.at) + 1_000),
    ).toBe(false);
  });

  it('gives a load’s other calls under otherCalls, one still open first, and its jobs apart, by their ids', () => {
    const settled = { ...ownOf(OWN), settled: true as const, by: 'sweep' as const };
    const broke = {
      objectApiName: 'Case',
      rows: 200,
      at: '2026-10-01T10:00:02.000Z',
      broke: true,
    };
    const calls = { own: [settled, ownOf(BROKE), ownOf(IN_A_JOB)], unnamed: [] };

    expect(loadCallJson(calls, true)).toEqual({
      inFlightCall: broke,
      otherCalls: [{ ...OWN.call, settled: true, by: 'sweep' }],
      jobsUnanswered: [
        { job: JOB, objectApiName: 'Contact', rows: 900, at: LOADED_AT, loadedAt: LOADED_AT },
      ],
    });
    // Read back by the step, whose own state of the job stands there.
    expect(loadCallJson(calls, true, new Set([JOB]))).not.toHaveProperty('jobsUnanswered');
  });
});

describe('earlierLoadOpenOf', () => {
  const LINE = { configPath: join(tmpdir(), 'my frozen.json'), target: 'TGT' };

  it('refuses a load while an earlier one holds a call open, the removal named by its line', async () => {
    const refused = await earlierLoadOpenOf(
      openOf([OWN]),
      'TGT',
      earlierLoadWayOut(LINE, '`remove`'),
    );

    expect(refused?.code).toBe('FROZEN_EARLIER_LOAD_OPEN');
    expect(refused?.message).toContain(
      `the load of ${LOADED_AT} stopped during a call of 150 Contact row(s), sent at ${LOADED_AT}.`,
    );
    expect(refused?.message).toContain(
      `Run ${commandOf('frozen')} remove --config ${typedWord(LINE.configPath)} --target TGT ` +
        '--sweep-list: ',
    );
    // Past the window a sweep looks through, the way out of the call is the load taken back whole.
    expect(refused?.message).toContain(
      pastTheWindowWords(
        OWN.call,
        `${commandOf('frozen')} remove --config ${typedWord(LINE.configPath)} --target TGT`,
      ),
    );
  });

  it('names the sas the line gave, and a replay’s removal by its option', () => {
    const sasDir = join(tmpdir(), 'the sas');

    expect(earlierLoadWayOut({ ...LINE, sasDir }, '`remove`')([OWN])).toContain(
      ` --sas-dir ${typedWord(sasDir)} --target TGT --sweep-list`,
    );
    expect(earlierLoadWayOut(undefined, '--remove')([OWN])).toMatch(
      /^run the removal \(--remove\) --sweep-list: /,
    );
  });

  it('names the word, the load taken back first, for a call that may have gone as a Bulk API job', () => {
    const job = { ...OWN, call: { ...OWN.call, rows: 5_000 }, namesRecords: true as const };
    const removal = `${commandOf('frozen')} remove --config ${typedWord(LINE.configPath)} --target TGT`;

    expect(earlierLoadWayOut(LINE, '`remove`')([job])).toBe(jobWords(job.call, removal));
    expect(
      loadCallLines({ own: [], others: [job], unnamed: [] }, 'TGT', 'load').join('\n'),
    ).toContain(jobWords(job.call, 'its removal'));
  });

  it('names the word that settles a call no sweep can check, with the call as its line names it', () => {
    expect(earlierLoadWayOut(LINE, '`remove`')([UNNAMED])).toBe(
      'nothing of the load that sent the call of Account@2026-10-02T09:00:01.000Z is ' +
        'left in TGT to set the call in its window by, and no sweep settles it: run ' +
        `${commandOf('frozen')} remove --config ${typedWord(LINE.configPath)} --target TGT ` +
        '--accept-unread-call Account@2026-10-02T09:00:01.000Z to settle it at your word, ' +
        'deleting nothing',
    );
  });

  it('reads a Bulk API job back before it refuses for it, and names the job while it runs', async () => {
    let answered = false;
    const store = () => ({
      openCalls: async () => ({ stopped: answered ? [] : [IN_A_JOB], elsewhere: [] }),
    });
    const read = (state: 'ended' | 'running') => () => async (open: readonly StoppedCall[]) => {
      answered = state === 'ended';
      return open.map(({ call }) => ({
        job: call.job ?? '',
        objectApiName: call.objectApiName,
        rows: call.rows,
        at: call.at,
        startedAt: OWN.startedAt,
        answered,
        read: state === 'ended' ? { state, created: ['003000000000001AAA'] } : { state },
      }));
    };
    const way = earlierLoadWayOut(LINE, '`remove`');

    const running = await earlierLoadOpenOf(store, 'TGT', way, read('running'));
    expect(running?.message).toContain(
      `Bulk API job ${JOB} is still running in the org: load again once it has ended`,
    );
    await expect(earlierLoadOpenOf(store, 'TGT', way, read('ended'))).resolves.toBeUndefined();
  });

  it('lets a load go when no call is open', async () => {
    await expect(earlierLoadOpenOf(openOf([]), 'TGT', () => 'way')).resolves.toBeUndefined();
  });

  it('refuses a load whose sas could not be read, or whose store could not be made', async () => {
    const unread = await earlierLoadOpenOf(
      () => ({
        openCalls: async () => {
          throw new Error('EACCES: permission denied');
        },
      }),
      'TGT',
      () => 'way',
    );
    const unmade = await earlierLoadOpenOf(
      () => {
        throw new Error('Not an org id a file of the sas can be named after: ""');
      },
      'TGT',
      () => 'way',
    );

    expect(unread).toMatchObject({ code: 'FROZEN_EARLIER_LOAD_OPEN' });
    expect(unread?.message).toContain('could not be read (EACCES: permission denied)');
    expect(unmade).toMatchObject({ code: 'FROZEN_EARLIER_LOAD_OPEN' });
    expect(unmade?.message).toContain('could not be read (Not an org id');
  });
});

describe('acceptLoadCalls', () => {
  it('names the word of a job for a call that is one, which the removal reads back', async () => {
    const said: string[] = [];
    await expect(
      acceptLoadCalls({
        accepted: [`Contact@${LOADED_AT}`],
        open: [IN_A_JOB],
        createdOf: () => [],
        store: { settleCall: async () => true },
        removal: {
          serverTime: async () => new Date().toISOString(),
          query: async () => ({ totalSize: 0, records: [] }),
          queryDeleted: async () => ({ records: [] }),
        },
        target: 'TGT',
        badLine: (why) => {
          said.push(why);
          throw new Error('exit 2');
        },
      }),
    ).rejects.toThrow('exit 2');
    expect(said[0]).toContain(`--accept-unread-job ${JOB} settles it once the org can no longer`);
  });
});

describe('settleLoadCall', () => {
  /** The call, gone right after the load's last answer, its window looked through a minute past it. */
  const CALL_OPEN: StoppedCall = {
    ...OWN,
    calls: { first: '2026-10-01T10:00:00.500Z', last: '2026-10-01T10:00:02.900Z' },
  };
  const SWEPT = {
    looked: ['Account', 'Contact'],
    found: [],
    unread: [],
    handWork: [],
    window: { from: '2026-10-01T10:00:01.000Z', to: '2026-10-01T10:01:04.000Z' },
    readAt: '2026-10-01T11:00:00.000Z',
  } as unknown as ForgeSweepListing;
  const CREATED = [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }];

  /** The org: its clock this machine's, `now` for both, the load's account dated as it wrote it. */
  const orgAt = (now: () => Date) => ({
    serverTime: async () => now().toISOString(),
    query: async () => ({ totalSize: 1, records: [{ PermissionsViewAllData: true }] }),
    queryDeleted: async () => ({
      records: [{ Id: '001000000000001AAA', CreatedDate: '2026-10-01T10:00:02.000+0000' }],
    }),
  });
  const readNow = () => new Date(SWEPT.readAt ?? '');
  const org = orgAt(readNow);

  async function settle(over: Partial<Parameters<typeof settleLoadCall>[0]> = {}) {
    const marks: unknown[] = [];
    const now = over.now ?? readNow;
    const settled = await settleLoadCall({
      store: {
        settleCall: async (...args) => {
          marks.push(args);
          return true;
        },
      },
      stopped: CALL_OPEN,
      created: CREATED,
      removal: orgAt(now),
      listing: SWEPT,
      by: 'sweep-list',
      now,
      ...over,
    });
    return { settled, marks };
  }

  it('writes the mark once the listing looked through the call’s window and found nothing of it', async () => {
    const { settled, marks } = await settle();

    expect(settled.settled).toBe(true);
    expect(marks).toEqual([[CALL_OPEN.call, LOADED_AT, 'sweep-list', SWEPT.readAt]]);
  });

  it('writes no mark while the org may still be running the call, and says from when it may', async () => {
    // Read four minutes after the call went: its rows may come after the list.
    const { settled, marks } = await settle({
      listing: { ...SWEPT, readAt: '2026-10-01T10:04:03.000Z' },
      now: () => new Date('2026-10-01T10:04:03.000Z'),
    });

    expect(settled).toMatchObject({ settled: false, retryAt: '2026-10-01T10:10:03Z' });
    expect(settled.line).toContain('stays named: the org may still be running it');
    expect(marks).toEqual([]);
  });

  it.each([
    ['the listing refused', { listing: { ...SWEPT, refusal: 'did not date' } }],
    [
      'the call’s object unread',
      { listing: { ...SWEPT, unread: [{ objectApiName: 'Contact', reason: 'failed' }] } },
    ],
    [
      'the call’s object past what a sweep takes',
      {
        listing: {
          ...SWEPT,
          found: [{ objectApiName: 'Contact', count: 2_001, overBound: true }],
        },
      },
    ],
    [
      'a sweep stopped',
      {
        by: 'sweep' as const,
        sweep: { status: 'cancelled', objects: [], unread: [], handWork: [] },
      },
    ],
    [
      'a sweep refused',
      {
        by: 'sweep' as const,
        sweep: { status: 'refused', objects: [], unread: [], handWork: [] },
      },
    ],
    [
      'the org’s clock unread',
      {
        removal: {
          ...org,
          serverTime: async () => {
            throw new Error('timed out');
          },
        },
      },
    ],
    [
      'the load’s records undated',
      {
        removal: {
          ...org,
          queryDeleted: async () => {
            throw new Error('timed out');
          },
        },
      },
    ],
  ])('writes no mark with %s', async (_name, over) => {
    const { settled, marks } = await settle(over as Partial<Parameters<typeof settleLoadCall>[0]>);

    expect(settled.settled).toBe(false);
    expect(settled.line).toContain(' stays named: ');
    expect(marks).toEqual([]);
  });
});

describe('sasStoreOf', () => {
  it('reads a load of the page into a sandbox refreshed since it was registered, and tells it of the Id it answers with', async () => {
    const REGISTERED = '00D000000000001AAA';
    const NOW = '00D000000000002AAA';
    const sas = mkdtempSync(join(tmpdir(), 'sandforge-frozen-in-flight-'));
    try {
      const ofThePage = new SasReferenceIdMappingStore(sas, {
        orgId: REGISTERED,
        organizationId: NOW,
      });
      await ofThePage.persist(new Map([['Account-1', '001000000000001AAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
        startedAt: new Date('2026-11-12T09:00:00.000Z'),
      });

      const store = sasStoreOf(sas, NOW);

      expect(store.filePath).toBe(ofThePage.filePath);
      expect(await store.recorded()).toMatchObject({ orgId: NOW });
      expect((await sasStoreOf(sas, '00D000000000003AAA').recorded())?.created).toBeUndefined();
    } finally {
      rmSync(sas, { recursive: true, force: true });
    }
  });

  it('reads the loads of the page beside its own, of a sas both loaded that sandbox from', async () => {
    const REGISTERED = '00D000000000001AAA';
    const NOW = '00D000000000002AAA';
    const sas = mkdtempSync(join(tmpdir(), 'sandforge-frozen-in-flight-'));
    try {
      const load = async (orgId: string, id: string, startedAt: string): Promise<void> => {
        await new SasReferenceIdMappingStore(sas, {
          orgId,
          organizationId: NOW,
          now: () => new Date(startedAt),
        }).persist(new Map([['Account-1', id]]), {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
          startedAt: new Date(startedAt),
          earlier: { settled: [] },
        });
      };
      await load(NOW, '001000000000001AAA', '2026-11-12T09:00:00.000Z');
      await load(REGISTERED, '001000000000002AAA', '2026-11-12T10:00:00.000Z');

      const loads = await sasStoreOf(sas, NOW).recordedLoads();

      expect(loads.map(({ endedAt }) => endedAt)).toEqual([
        '2026-11-12T10:00:00.000Z',
        '2026-11-12T09:00:00.000Z',
      ]);
    } finally {
      rmSync(sas, { recursive: true, force: true });
    }
  });
});
