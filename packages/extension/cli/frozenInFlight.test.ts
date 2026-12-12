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

/** A listing of the load's window, looking at `looked`. */
const listingOf = (looked: string[], extra: Partial<ForgeSweepListing> = {}): ForgeSweepListing =>
  ({ looked, found: [], unread: [], ...extra }) as unknown as ForgeSweepListing;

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

  it('says when the listing of the sweep did not look at the call’s object', () => {
    const lines = loadCallLines({ own: OWN.call, unnamed: [] }, 'TGT', 'load', listingOf(['Case']));

    expect(lines[1]).toBe(
      '  the sweep does not look at Contact: what the call left there is to look for by hand, ' +
        `among the Contact records the load's user created from ${LOADED_AT}`,
    );
    expect(
      loadCallLines({ own: OWN.call, unnamed: [] }, 'TGT', 'load', listingOf(['Contact'])),
    ).toHaveLength(1);
    // Refused, the listing looked at nothing: its refusal says so already.
    expect(
      loadCallLines(
        { own: OWN.call, unnamed: [] },
        'TGT',
        'load',
        listingOf([], { refusal: 'refused' } as Partial<ForgeSweepListing>),
      ),
    ).toHaveLength(1);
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
  it('gives the load’s call under inFlightCall, and of a step that reads no load the newest unnamed one', () => {
    expect(loadCallJson({ own: OWN.call, unnamed: [UNNAMED] }, true)).toEqual({
      inFlightCall: OWN.call,
    });
    expect(loadCallJson({ unnamed: [UNNAMED] }, false)).toEqual({ inFlightCall: UNNAMED.call });
    // Beside another load's removal, the line names it, and the key no other load's call.
    expect(loadCallJson({ unnamed: [UNNAMED] }, true)).toEqual({});
  });
});
