import { describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeSweepListing } from '@sandforge/shared';
import type { StoppedCall } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { loadCallJson, loadCallLines, loadCallsOf } from './frozenInFlight.js';
import { inFlightCallLine } from './inFlightCall.js';
import { typedWord } from './invocation.js';

const LOADED_AT = '2026-10-01T10:00:03.000Z';
const JOURNAL = join(tmpdir(), 'sas', 'referenceid-mapping.org.load-1.ndjson');

/** The call of contacts the load of `LOADED_AT` stopped during. */
const OWN: StoppedCall = {
  call: { objectApiName: 'Contact', rows: 150, at: LOADED_AT },
  startedAt: '2026-10-01T10:00:00.000Z',
  journal: JOURNAL,
  loadedAt: LOADED_AT,
};

/** The call of a load killed before it named a record. */
const UNNAMED: StoppedCall = {
  call: { objectApiName: 'Account', rows: 1, at: '2026-10-02T09:00:01.000Z' },
  startedAt: '2026-10-02T09:00:00.000Z',
  journal: JOURNAL,
};

const storeOf = (calls: StoppedCall[]) => ({ stoppedCalls: async () => calls });

/** A listing of the load's window, from a second before the call to two minutes after, looking at `looked`. */
const listingOf = (looked: string[], extra: Partial<ForgeSweepListing> = {}): ForgeSweepListing =>
  ({
    looked,
    found: [],
    unread: [],
    window: { from: '2026-10-01T10:00:02.000Z', to: '2026-10-01T10:02:03.000Z' },
    ...extra,
  }) as unknown as ForgeSweepListing;

describe('loadCallsOf', () => {
  it('takes the call of the load the step reads, and apart those of loads that named no record', async () => {
    await expect(loadCallsOf(storeOf([UNNAMED, OWN]), LOADED_AT)).resolves.toEqual({
      own: OWN.call,
      unnamed: [UNNAMED],
    });
  });

  it('takes no call of another load as the load’s own', async () => {
    await expect(
      loadCallsOf(storeOf([{ ...OWN, loadedAt: '2026-09-30T08:00:00.000Z' }]), LOADED_AT),
    ).resolves.toEqual({ unnamed: [] });
    await expect(loadCallsOf(storeOf([OWN]), undefined)).resolves.toEqual({ unnamed: [] });
  });

  it('says why the journals could not be read, rather than naming no call', async () => {
    const store = {
      stoppedCalls: async (): Promise<StoppedCall[]> => {
        throw new Error('EACCES: permission denied');
      },
    };

    const calls = await loadCallsOf(store, LOADED_AT);

    expect(calls).toEqual({ unnamed: [], unread: 'EACCES: permission denied' });
    expect(loadCallLines(calls, 'TGT', 'load')).toEqual([
      '  warning: the journals of the sas could not be read (EACCES: permission denied): a load ' +
        'stopped during a call is not named here',
    ]);
  });
});

describe('loadCallLines', () => {
  it('names the load’s call with the words of Seed and Sync', () => {
    expect(loadCallLines({ own: OWN.call, unnamed: [] }, 'TGT', 'load')).toEqual([
      inFlightCallLine(OWN.call, 'TGT', '--sweep-list'),
    ]);
  });

  it('says why the listing of the sweep does not cover the call, as Seed and Sync say it', () => {
    const own = { own: OWN.call, unnamed: [] };
    const cover = (listing: ForgeSweepListing, ahead: number | undefined) =>
      loadCallLines(own, 'TGT', 'load', { listing, ahead }).slice(1);
    const said =
      '  this listing does not cover the call of 150 Contact row(s) the load stopped during: ';

    expect(cover(listingOf(['Case']), 0)).toEqual([
      `${said}the sweep did not look at Contact: what the call left there is to check by hand`,
    ]);
    expect(cover(listingOf(['Contact']), undefined)).toEqual([
      `${said}the org's clock could not be read, and the call's date is this machine's`,
    ]);
    // The org's clock two minutes ahead: the window ends short of a minute past the call.
    expect(cover(listingOf(['Contact']), 120_000)).toEqual([
      `${said}the sweep's window does not reach a minute past the call`,
    ]);
    expect(cover(listingOf(['Contact']), 0)).toEqual([]);
    // Refused, the listing looked at nothing: its refusal says so already.
    expect(cover(listingOf([], { refusal: 'refused' } as Partial<ForgeSweepListing>), 0)).toEqual(
      [],
    );
  });

  it('says the call of a load that named no record, where to look, and the journal that names it', () => {
    expect(loadCallLines({ unnamed: [UNNAMED] }, 'TGT', 'replay')).toEqual([
      '  a replay stopped during a call of 1 Account row(s), sent at 2026-10-02T09:00:01.000Z, ' +
        'before it named a record it created: those TGT took are named nowhere, and stay; no ' +
        'removal or sweep reads them',
      "    look for them in TGT among the Account records the replay's user created from then; " +
        `once dealt with, delete ${typedWord(JOURNAL)}, and no removal names the call again`,
    ]);
  });

  it('says nothing when no call was under way', () => {
    expect(loadCallLines({ unnamed: [] }, 'TGT', 'load')).toEqual([]);
  });
});

describe('loadCallJson', () => {
  it('gives the load’s call under inFlightCall, and every call of a load that named no record under unrecordedCalls', () => {
    expect(loadCallJson({ own: OWN.call, unnamed: [UNNAMED] }, true)).toEqual({
      inFlightCall: OWN.call,
      unrecordedCalls: [UNNAMED.call],
    });
    expect(loadCallJson({ unnamed: [UNNAMED] }, false)).toEqual({
      inFlightCall: UNNAMED.call,
      unrecordedCalls: [UNNAMED.call],
    });
    // Beside another load's removal, inFlightCall names no other load's call.
    expect(loadCallJson({ unnamed: [UNNAMED] }, true)).toEqual({ unrecordedCalls: [UNNAMED.call] });
    expect(loadCallJson({ own: OWN.call, unnamed: [] }, true)).toEqual({ inFlightCall: OWN.call });
  });
});
