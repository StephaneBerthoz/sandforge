import { describe, expect, it, vi } from 'vitest';
import type { ForgeSweepListing } from '@sandforge/shared';

import { settleLoadCallAtWord, type LoadCallWord } from './loadCallWord.js';
import type { StoppedCall } from './SasReferenceIdMappingStore.js';

const AT = '2026-10-01T10:00:10.000Z';
const ACCOUNT = '001000000000001AAA';
const CALL = { objectApiName: 'Contact', rows: 3, at: AT, jobsNamed: true as const };
const after = (minutes: number): Date => new Date(Date.parse(AT) + minutes * 60_000);

/** What a sweep of the load lists: its window through the call, `found` contacts tied to the load. */
const listing = (found = 0, over: Partial<ForgeSweepListing> = {}): ForgeSweepListing => ({
  window: { from: '2026-10-01T10:00:00Z', to: '2026-10-01T10:01:10Z' },
  readAt: after(15).toISOString(),
  looked: ['Contact'],
  found:
    found > 0
      ? [
          {
            objectApiName: 'Contact',
            count: found,
            names: [],
            classes: { made: found, madeOver: 0, late: 0, untied: 0 },
          },
        ]
      : [],
  handWork: [],
  unread: [],
  ...over,
});

const stopped = (over: Partial<StoppedCall> = {}): StoppedCall => ({
  call: CALL,
  startedAt: '2026-10-01T10:00:00.000Z',
  asLoad: AT,
  datedBy: { clock: [{ at: AT, ahead: 0 }] },
  ...over,
});

/** The word given `minutes` after the call, on an org whose user sees every record. */
function given(minutes: number, over: Partial<LoadCallWord> = {}, viewAllData = true) {
  const settleCall = vi.fn(async () => true);
  const word = settleLoadCallAtWord({
    store: { settleCall },
    stopped: stopped(),
    created: [],
    removal: {
      serverTime: async () => after(minutes).toISOString(),
      query: async () => ({ records: [{ PermissionsViewAllData: viewAllData }] }),
      queryDeleted: async () => ({ records: [] }),
    } as unknown as LoadCallWord['removal'],
    look: async () => listing(),
    now: () => after(minutes),
    ...over,
  });
  return { word, settleCall };
}

describe('settleLoadCallAtWord', () => {
  it('settles nothing while the org may still be running the call, its window not read', async () => {
    const look = vi.fn(async () => listing());
    const { word, settleCall } = given(4, { look });

    expect(await word).toMatchObject({
      settled: false,
      why: { code: 'stillRunning', retryAt: '2026-10-01T10:10:10Z' },
    });
    expect(look).not.toHaveBeenCalled();
    expect(settleCall).not.toHaveBeenCalled();
  });

  it('settles by its look a call whose window holds nothing, and at the word one nothing dates', async () => {
    const looked = given(15);
    expect(await looked.word).toMatchObject({ settled: true });
    expect(looked.settleCall).toHaveBeenCalledWith(
      CALL,
      undefined,
      'sweep-list',
      expect.any(String),
    );

    const undated = given(15, { stopped: stopped({ datedBy: undefined }) });
    expect(await undated.word).toMatchObject({ settled: true });
    expect(undated.settleCall).toHaveBeenCalledWith(
      CALL,
      undefined,
      'accepted',
      expect.any(String),
    );
  });

  it('settles nothing while a sweep has records of the call to delete', async () => {
    const { word, settleCall } = given(15, { look: async () => listing(3) });

    expect(await word).toMatchObject({ settled: false, why: { code: 'left', left: { tied: 3 } } });
    expect(settleCall).not.toHaveBeenCalled();
  });

  it('is heard over what no sweep judges, and over a sweep that is refused, once nothing of the load is left', async () => {
    const judged = given(15, {
      look: async () => listing(0, { handWork: [{ objectApiName: 'Contact', count: 2 }] }),
    });
    expect(await judged.word).toMatchObject({ settled: true });
    expect(judged.settleCall).toHaveBeenCalledWith(CALL, undefined, 'accepted', expect.any(String));

    const refused = given(15, {
      look: async () => listing(0, { refusal: 'the user cannot be told', window: undefined }),
    });
    expect(await refused.word).toMatchObject({ settled: true });
  });

  it('is not heard over a look that did not go through while records of the load date its window', async () => {
    const { word, settleCall } = given(15, {
      created: [{ objectApiName: 'Account', ids: [ACCOUNT] }],
      stopped: stopped({ loadedAt: AT, namesRecords: true }),
      removal: {
        serverTime: async () => after(15).toISOString(),
        query: async () => ({ records: [{ PermissionsViewAllData: true }] }),
        queryDeleted: async () => ({ records: [{ Id: ACCOUNT, CreatedDate: AT }] }),
      } as unknown as LoadCallWord['removal'],
      look: async () => listing(0, { refusal: 'the clock could not be read', window: undefined }),
    });

    expect(await word).toMatchObject({ settled: false, why: { code: 'refused' } });
    expect(settleCall).not.toHaveBeenCalled();
  });

  it('settles nothing as a user who may not see all the call left', async () => {
    const { word, settleCall } = given(
      15,
      {
        look: async () => listing(0, { handWork: [{ objectApiName: 'Contact', count: 1 }] }),
      },
      false,
    );

    expect(await word).toMatchObject({ settled: false, why: { code: 'unseen' } });
    expect(settleCall).not.toHaveBeenCalled();
  });

  it('settles no Bulk API job, nor a call the sas could not take the mark of, nor on a read that fails', async () => {
    const job = given(15, { stopped: stopped({ call: { ...CALL, job: '750000000000001AAA' } }) });
    expect(await job.word).toMatchObject({ settled: false, why: { code: 'job' } });

    const full = given(15, { store: { settleCall: async () => false } });
    expect(await full.word).toMatchObject({ settled: false, why: { code: 'fileRefused' } });

    const failed = given(15, {
      look: async () => {
        throw new Error('UNABLE_TO_LOCK_ROW');
      },
    });
    expect(await failed.word).toMatchObject({
      settled: false,
      why: { code: 'failed', said: 'UNABLE_TO_LOCK_ROW' },
    });
    expect(failed.settleCall).not.toHaveBeenCalled();
  });
});
