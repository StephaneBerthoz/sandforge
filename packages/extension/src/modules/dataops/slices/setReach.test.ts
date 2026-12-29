import { describe, expect, it } from 'vitest';

import type { BackupSet, BackupSetObject, BackupSlice } from './backupSet.js';
import {
  countedPast,
  heldOpen,
  lateNotCountedWords,
  lateToCount,
  lateUnreadSentence,
  notReachedWords,
  shortOfSet,
} from './setReach.js';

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

/** A set of these objects. */
function setOf(state: BackupSet['state'], ...objects: BackupSetObject[]): BackupSet {
  return {
    setId: 'set-1',
    kind: 'masking',
    orgId: 'UAT',
    size: 100,
    state,
    startedAt: '2026-12-01T09:00:00.000Z',
    lastActivityAt: '2026-12-01T10:00:00.000Z',
    requestsSpent: 10,
    objects,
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

  it('gives no number the org gave as approximate, nor one an earlier version did not keep', () => {
    const approximate = contacts({ counted: 900 });
    countedPast(approximate, undefined);

    for (const entry of [approximate, contacts()]) {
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

  it('names so an object stopped once its slices held every row counted, before the read that finds its end', () => {
    const through = contacts();
    countedPast(through, 0);
    const nothing = contacts({ objectApiName: 'Lead', slices: [], counted: 0 });
    // Its slices took what came past its last record as it ran.
    const past = contacts({ objectApiName: 'Case', counted: 150 });

    expect(shortOfSet({ state: 'open', objects: [through, nothing, past] })).toEqual({
      lateNotCounted: ['Contact', 'Lead', 'Case'],
    });
    // The resume reads its end itself, and counts then.
    expect(lateToCount(setOf('open', through, nothing)).objects).toEqual([]);
  });

  it('says nothing of a set that ended, whatever version kept it', () => {
    expect(shortOfSet({ state: 'done', objects: [contacts({ done: true })] })).toEqual({});
  });

  it('gives a resume the objects to count first: those read to their end and not counted', () => {
    const lead = contacts({ objectApiName: 'Lead', done: true });
    const account = contacts({ objectApiName: 'Account', done: true, lateCounted: true });

    expect(lateToCount(setOf('open', contacts(), lead, account)).objects).toEqual([lead]);
  });

  it('holds a run partial for a set left open, and for one with no slice left to resume whose rows were not counted', () => {
    const empty = contacts({ done: true, slices: [] });

    expect(heldOpen(undefined)).toBe(false);
    expect(heldOpen(setOf('done', contacts({ done: true })))).toBe(false);
    expect(heldOpen(setOf('open', contacts()))).toBe(true);
    expect(heldOpen(setOf('abandoned', empty))).toBe(true);
    expect(heldOpen(setOf('abandoned', { ...empty, lateCounted: true }))).toBe(false);
  });

  it('says why the rows created during a run were not counted: the refusal, or a stop once all was read', () => {
    const read = contacts({ done: true });

    expect(lateUnreadSentence(setOf('open', read), ['Contact (QUERY_TIMEOUT: x)'])).toEqual([
      'Whether records were created during the run in a range a slice had masked could not be ' +
        'read for Contact (QUERY_TIMEOUT: x): any such record was not masked.',
    ]);
    expect(lateUnreadSentence(setOf('open', read), []).join('')).toContain(
      'for Contact (the run was stopped first)',
    );
    // Stopped between two slices, the run says what it left another way.
    expect(
      lateUnreadSentence(setOf('open', contacts({ objectApiName: 'Lead' }), read), []),
    ).toEqual([]);
    expect(lateUnreadSentence(setOf('done', read), [])).toEqual([]);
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
