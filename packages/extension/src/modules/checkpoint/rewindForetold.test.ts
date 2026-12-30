import { describe, expect, it } from 'vitest';
import type { RewindDiffObject, RewindSelectionPlan } from '@sandforge/shared';
import {
  foretoldRewindStatus,
  rewindEndedLeaving,
  rewindStaysOf,
  type RewindRead,
} from './rewindForetold.js';

const object = (objectApiName: string, over: Partial<RewindDiffObject> = {}): RewindDiffObject => ({
  objectApiName,
  toDelete: { createdSince: 0, broughtBackSince: 0, comesBackWithParent: 0 },
  toGiveBack: { records: 0, fields: 0, clearedLookups: 0 },
  toBringBack: { inBin: 0, withParent: 0, deletedWhileTaken: 0 },
  cannotUndo: [],
  outside: [],
  touched: 0,
  unexplained: 0,
  lastChangedBy: {},
  notCompared: [],
  ...over,
});

const read = (
  objects: RewindDiffObject[],
  over: Partial<RewindRead> & { unread?: string[] } = {},
): RewindRead => ({
  diff: {
    objects,
    unread: (over.unread ?? []).map((objectApiName) => ({ objectApiName, reason: 'x' })),
  },
  writes: over.writes ?? false,
  ...(over.plan ? { plan: over.plan } : {}),
});

describe('how a rewind ends by what still differs', () => {
  it('is a success when nothing does, partial when it did something, a failure when it did nothing', () => {
    expect(rewindEndedLeaving(0, false)).toBe('success');
    expect(rewindEndedLeaving(2, true)).toBe('partial');
    expect(rewindEndedLeaving(2, false)).toBe('failure');
  });
});

describe('what a rewind is known to leave differing, by its preview', () => {
  it('is what it cannot take back, but for what is gone for good and a file’s newer version, which end no rewind partial', () => {
    const lead = object('Lead', {
      cannotUndo: [
        { reason: 'goneForGood', count: 4 },
        { reason: 'newFileVersion', count: 1 },
      ],
    });
    expect(rewindStaysOf(read([lead]))).toEqual([]);
    expect(foretoldRewindStatus(read([lead]))).toBe('success');

    const converted = object('Lead', { cannotUndo: [{ reason: 'convertedLead', count: 2 }] });
    expect(rewindStaysOf(read([converted]))).toEqual([
      { objectApiName: 'Lead', count: 2, why: 'convertedLead' },
    ]);
    // With nothing to write it ends partial too, as the rewind that writes nothing does.
    expect(foretoldRewindStatus(read([converted]))).toBe('partial');
  });

  it('is what its plan leaves of the objects named, those no read could open, and no row a second pass brings back', () => {
    const plan: Pick<RewindSelectionPlan, 'left' | 'objects'> = {
      objects: ['Account', 'Setting__c'],
      left: [
        { objectApiName: 'Account', reason: 'holdsLeft', count: 1 },
        { objectApiName: 'Setting__c', reason: 'keyTaken', count: 1 },
        { objectApiName: 'Contact', reason: 'needsUnpickedParent', count: 3 },
      ],
    };

    expect(rewindStaysOf(read([], { plan, unread: ['Case'] }))).toEqual([
      { objectApiName: 'Account', count: 1, why: 'holdsLeft' },
      { objectApiName: 'Case', why: 'unread' },
    ]);
  });

  it('is a failure when all it writes is records made again that Salesforce refuses', () => {
    const required = object('Contact', {
      toRecreate: 2,
      toRecreateRequired: { refused: { count: 2, fields: ['LastName'] } },
    });
    expect(rewindStaysOf(read([required]))).toEqual([
      { objectApiName: 'Contact', count: 2, why: 'remakeRefused' },
    ]);
    expect(foretoldRewindStatus(read([required], { writes: true }))).toBe('failure');
    const some = { ...required, toRecreate: 3 };
    expect(foretoldRewindStatus(read([some], { writes: true }))).toBe('partial');
  });
});
