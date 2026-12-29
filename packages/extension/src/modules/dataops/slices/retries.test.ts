import { describe, expect, it, vi } from 'vitest';

import type { HistoryPurge } from '../maskingHistory.js';
import type { BackupSetObject, BackupSlice } from './backupSet.js';
import { aheadOf, keepRetries, toLastCheck } from './retries.js';
import { END_OF_OBJECT_REQUESTS, LAST_CHECK_REQUESTS, lateReadsOf } from './slicePlan.js';

const slice = (index: number, refused: number): BackupSlice => ({
  index,
  snapshotId: `set-1-${index}`,
  state: 'masked',
  rows: 1000,
  masked: 1000 - refused,
  refused,
  deletedSince: 0,
  nothingToMask: 0,
  sizeUsed: 1000,
});

const object = (
  objectApiName: string,
  refused: number[],
  rest: Partial<BackupSetObject> = {},
): BackupSetObject => ({
  objectApiName,
  done: true,
  slices: refused.map((rows, index) => slice(index, rows)),
  ...rest,
});

describe('aheadOf', () => {
  it('keeps the rows the org refused apart from those still to mask, and counts each slice of them on its own', () => {
    const ahead = aheadOf(object('Contact', [3, 0, 201], { done: false }), 1204, {});

    // Three updates, one of the first slice and two of the last, and a read before each.
    expect(ahead).toMatchObject({
      rows: 1000,
      ended: false,
      retries: { updates: 3, reads: 3 },
    });
  });

  it('counts the reads an update has beside it, and the times it went again with another phone', () => {
    const contacts = object('Contact', [5], { sentAgain: 2 });

    expect(aheadOf(contacts, 5, { duplicateRule: true, peopleReads: 2 }).retries).toEqual({
      updates: 3,
      reads: 1 + 2 + 3,
    });
  });

  it('counts the reads of the rules that refused them once, however many updates try them again', () => {
    const contacts = object('Contact', [5, 1], { rulesRead: 2 });

    // The org counts a query of its Tooling API for two requests.
    expect(aheadOf(contacts, 6, {}).retries).toEqual({ updates: 2, reads: 2 + 2 * 2 });
  });

  it('counts nothing to try again of a run that begins, or of a set the org refused nothing of', () => {
    const begins = aheadOf(undefined, 40, { peopleReads: 2 });
    expect(begins).toMatchObject({ rows: 40, ended: false, peopleReads: 2 });
    expect(begins).not.toHaveProperty('retries');
    expect(aheadOf(undefined, 0, {}).ended).toBe(true);
    expect(aheadOf(object('Contact', [0, 0]), 0, {})).not.toHaveProperty('retries');
  });
});

describe('aheadOf, of the check of what came while the run went', () => {
  it('counts the pages every row its slices hold would fill, twice where a resume checks it first', () => {
    const contacts = object('Contact', [0, 0, 0, 0]);
    expect(aheadOf(contacts, 0, {})).toMatchObject({
      ...{ lateReads: lateReadsOf(4000), checkedFirst: true },
    });

    const counted = aheadOf({ ...contacts, lateCounted: true }, 0, {});
    expect(counted.lateReads).toBe(3);
    expect(counted).not.toHaveProperty('checkedFirst');
    expect(aheadOf({ ...contacts, done: false }, 0, {})).not.toHaveProperty('checkedFirst');
    expect(aheadOf(object('Contact', []), 0, {})).not.toHaveProperty('lateReads');
  });
});

describe('keepRetries', () => {
  it('keeps the most a run of the set took, and nothing of a run that had no record to try again', () => {
    const contacts = object('Contact', [5]);
    keepRetries(contacts, {});
    expect(contacts).not.toHaveProperty('sentAgain');
    expect(contacts).not.toHaveProperty('rulesRead');

    keepRetries(contacts, { sentAgain: 4, rulesRead: 1 });
    keepRetries(contacts, { sentAgain: 2, rulesRead: 3 });
    expect(contacts).toMatchObject({ sentAgain: 4, rulesRead: 3 });
  });
});

describe('toLastCheck', () => {
  const run = { before: 20, lease: 3, pageSize: 2000 };

  it('takes what a run reads first and the check, when the org refused nothing', async () => {
    const besideOf = vi.fn(async () => ({}));
    const set = {
      size: 1000,
      objects: [object('Account', [0]), object('Contact', [0], { done: false })],
    };

    const left = await toLastCheck(set, { ...run, besideOf });

    const check = END_OF_OBJECT_REQUESTS + 2 * (LAST_CHECK_REQUESTS + 1);
    // One more than the run's own reads: an object read to its end is counted in two, and its
    // records created lately read.
    expect(left).toEqual({ requests: check, refused: 0, historyOf: 0, inAll: 20 + 2 + check });
    expect(besideOf).not.toHaveBeenCalled();
  });

  it('adds what sends the refused records again, with the mute they are written under', async () => {
    const set = { size: 1000, objects: [object('Account', [0]), object('Contact', [4, 1])] };

    const left = await toLastCheck(set, { ...run, besideOf: async () => ({ peopleReads: 1 }) });

    // Of two slices, each: the read of its records, that of whom their texts are about, an update.
    // Of each object, the resume's first check then its last: two counts, and a page or two.
    const check = 2 * 2 + 1 + 2;
    const first = 2 + 1 + 2;
    expect(left).toMatchObject({ requests: check, refused: 5, inAll: 20 + first + 3 + 6 + check });
  });

  it('counts the check at the most it reads, had every record been created lately, and twice of an object read to its end', async () => {
    const whole = object('Contact', [0, 0, 0, 0]);
    const cut = object('Account', [0, 0], { done: false });

    const left = await toLastCheck(
      { size: 1000, objects: [whole, cut] },
      { ...run, besideOf: async () => ({}) },
    );

    const check =
      END_OF_OBJECT_REQUESTS + 2 * LAST_CHECK_REQUESTS + lateReadsOf(4000) + lateReadsOf(2000);
    expect(left).toMatchObject({ requests: check, inAll: 20 + 1 + lateReadsOf(4000) + check });
  });

  it('adds the field history a run left, and that of the records it sends again', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `003${String(i).padStart(12, '0')}AAA`);
    const purge: Pick<HistoryPurge, 'pending' | 'requestsFor'> = {
      pending: () => [{ objectApiName: 'Contact', ids }],
      requestsFor: (name, calls) => (name === 'Contact' ? 4 * calls : 0),
    };
    const set = { size: 1000, objects: [object('Contact', [1])] };

    const left = await toLastCheck(set, { ...run, purge, besideOf: async () => ({}) });

    // Two hundred records and one, then the refused one on its own: three calls of four requests.
    expect(left).toMatchObject({
      ...{ refused: 1, historyOf: 201, inAll: 20 + 1 + 1 + 3 + 12 + 2 + 3 },
    });
  });
});
