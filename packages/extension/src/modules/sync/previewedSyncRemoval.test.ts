import { describe, expect, it } from 'vitest';
import { notBroughtBack, notGivenBack, previewedSyncStatus } from './previewedSyncRemoval.js';

/** Two accounts to delete, none kept. */
const ACCOUNTS = {
  objectApiName: 'Account',
  planned: 2,
  toDelete: 2,
  alreadyGone: 0,
  keptChanged: 0,
  undeletable: 0,
  notVisible: 0,
  unread: 0,
};
/** Three accounts to give back, all of them. */
const GIVE_BACK = { objectApiName: 'Account', upTo: 3, toGiveBack: 3 };

describe('previewedSyncStatus', () => {
  it('is a success when all is deleted, given back and brought back', () => {
    expect(
      previewedSyncStatus({
        objects: [ACCOUNTS],
        giveBack: { objects: [GIVE_BACK] },
        bringBack: [{ objectApiName: 'Contact', upTo: 2, madeAgain: 1 }],
      }),
    ).toBe('success');
    expect(previewedSyncStatus({ objects: [] })).toBe('success');
  });

  it('is partial for a record of the run it would keep, as for a clone', () => {
    expect(previewedSyncStatus({ objects: [{ ...ACCOUNTS, toDelete: 1, keptChanged: 1 }] })).toBe(
      'partial',
    );
  });

  it.each([
    ['someone changed since', { toGiveBack: 2, keptChanged: 1 }],
    ['that could not be read', { toGiveBack: 2, unread: 1 }],
    ['the org may still be writing', { toGiveBack: 2, underway: 1 }],
  ])('is partial for a record it wrote over %s', (_why, left) => {
    expect(
      previewedSyncStatus({ objects: [], giveBack: { objects: [{ ...GIVE_BACK, ...left }] } }),
    ).toBe('partial');
  });

  it('is partial for a record it wrote over whose values from before are no longer kept, a failure when it does nothing else', () => {
    const notKept = { objects: [], notKept: 1 };

    expect(previewedSyncStatus({ objects: [ACCOUNTS], giveBack: notKept })).toBe('partial');
    expect(
      previewedSyncStatus({ objects: [], giveBack: { objects: [GIVE_BACK], notKept: 1 } }),
    ).toBe('partial');
    expect(previewedSyncStatus({ objects: [], giveBack: notKept })).toBe('failure');
    expect(
      previewedSyncStatus({ objects: [ACCOUNTS], giveBack: { objects: [], notKept: 0 } }),
    ).toBe('success');
  });

  it('is a failure when it would give back none of those it leaves, nothing else to do', () => {
    const none = { objectApiName: 'Account', upTo: 1, toGiveBack: 0, keptChanged: 1 };

    expect(previewedSyncStatus({ objects: [], giveBack: { objects: [none] } })).toBe('failure');
  });

  it.each([{ notComingBack: 1 }, { underway: 1 }])(
    'is partial for a record the run deleted that stays deleted: %o',
    (left) => {
      expect(
        previewedSyncStatus({
          objects: [ACCOUNTS],
          bringBack: [{ objectApiName: 'Contact', upTo: 2, ...left }],
        }),
      ).toBe('partial');
    },
  );

  it('counts no record gone from the org as one left with the run’s values', () => {
    const gone = { ...GIVE_BACK, toGiveBack: 2, alreadyGone: 1 };

    expect(previewedSyncStatus({ objects: [], giveBack: { objects: [gone] } })).toBe('success');
    expect(notGivenBack(gone)).toBe(0);
    expect(notBroughtBack({ objectApiName: 'Contact', upTo: 1, madeAgain: 1 })).toBe(0);
  });
});
