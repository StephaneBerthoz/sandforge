import { describe, expect, it } from 'vitest';

import type { BackupSetObject, BackupSlice } from './backupSet.js';
import { countedPast, lateNotCountedWords, notReachedWords, shortOfSet } from './setReach.js';

/** A slice of 100 rows, masked. */
function slice(index: number, over: Partial<BackupSlice> = {}): BackupSlice {
  return {
    index,
    rows: 100,
    snapshotId: `set-1-s000${index}`,
    state: 'masked',
    masked: 100,
    refused: 0,
    deletedSince: 0,
    nothingToMask: 0,
    sizeUsed: 100,
    ...over,
  };
}

/** Contacts of a set, two slices of them masked, stopped there. */
function contacts(over: Partial<BackupSetObject> = {}): BackupSetObject {
  return { objectApiName: 'Contact', done: false, slices: [slice(1), slice(2)], ...over };
}

describe('how far a set of slices reached', () => {
  it('counts the rows past the last slice, those created late apart and a slice not taken left out', () => {
    const entry = contacts({
      slices: [
        slice(1),
        slice(2),
        slice(3, { late: true, rows: 7 }),
        slice(4, { state: 'pending', rows: 0 }),
      ],
    });
    countedPast(entry, 50);

    expect(entry.counted).toBe(250);
    expect(shortOfSet({ state: 'open', objects: [entry] })).toEqual({
      notReached: [{ objectApiName: 'Contact', records: 50 }],
    });
  });

  it('counts again, as a run takes an object up, what came past its last slice and what came in its ranges', () => {
    const entry = contacts({ tailLeft: 3, lateCounted: true });
    countedPast(entry, 3);

    expect(entry).toMatchObject({ counted: 203 });
    expect(entry).not.toHaveProperty('tailLeft');
    expect(entry).not.toHaveProperty('lateCounted');
  });

  it('gives no number the org gave as approximate, nor one an earlier version did not keep, nor one its slices went past', () => {
    const approximate = contacts({ counted: 900 });
    countedPast(approximate, undefined);

    for (const entry of [approximate, contacts(), contacts({ counted: 150 })]) {
      expect(shortOfSet({ state: 'open', objects: [entry] })).toEqual({
        notReached: [{ objectApiName: 'Contact' }],
      });
    }
  });

  it('names an object read to its end whose late rows were not counted, and nothing of one counted', () => {
    const read = contacts({ done: true });

    expect(shortOfSet({ state: 'open', objects: [read] })).toEqual({
      lateNotCounted: ['Contact'],
    });
    expect(shortOfSet({ state: 'open', objects: [{ ...read, lateCounted: true }] })).toEqual({});
  });

  it('says nothing of a set that ended, whatever version kept it', () => {
    expect(shortOfSet({ state: 'done', objects: [contacts({ done: true })] })).toEqual({});
  });

  it('puts it in words, a number only when there is one', () => {
    const short = {
      notReached: [{ objectApiName: 'Contact', records: 50 }, { objectApiName: 'Lead' }],
      lateNotCounted: ['Account'],
    };

    expect(notReachedWords(short)).toEqual([
      '50 Contact record(s) no slice reached',
      'Lead records no slice reached, how many is not known',
    ]);
    expect(lateNotCountedWords(short)).toEqual([
      'Account records created during the run not counted',
    ]);
    expect([...notReachedWords(undefined), ...lateNotCountedWords({})]).toEqual([]);
  });
});
