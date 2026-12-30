import { describe, expect, it } from 'vitest';
import type { RemovalPreviewObject } from '../forge/ForgeRunRemoval.js';
import { previewedObjects, removalSpanOf } from './loadRemovalReads.js';
import type { RecordedLoad } from './SasReferenceIdMappingStore.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** A load that created two contacts and an account, and linked a price book. */
const LOAD: RecordedLoad = {
  orgId: 'org-dev',
  mapping: new Map([
    ['Pricebook2-000001', fakeId('01s', 1)],
    ['Account-000001', fakeId('001', 1)],
    ['Contact-000001', fakeId('003', 1)],
    ['Contact-000002', fakeId('003', 2)],
  ]),
  created: [
    { objectApiName: 'Account', referenceIds: ['Account-000001'] },
    { objectApiName: 'Contact', referenceIds: ['Contact-000001', 'Contact-000002'] },
  ],
  startedAt: '2026-09-20T10:00:00.000Z',
  endedAt: '2026-09-20T10:05:00.000Z',
  removalStamps: {},
  removalSpans: [],
};

describe('removalSpanOf', () => {
  it('dates a load by what the target said of it, and by this machine where it said nothing', () => {
    expect(
      removalSpanOf({
        ...LOAD,
        writtenBetween: { first: '2026-09-20T10:01:00.000Z', last: '2026-09-20T10:04:00.000Z' },
      }),
    ).toMatchObject({
      runStartedAt: new Date('2026-09-20T10:01:00.000Z'),
      runEndedAt: new Date('2026-09-20T10:04:00.000Z'),
    });
    expect(removalSpanOf(LOAD)).toMatchObject({
      runDurationMs: 300_000,
      runRecordedAt: new Date('2026-09-20T10:05:00.000Z'),
      endedByItsWrites: true,
    });
  });

  it('hands the removal the updates the load had no answer of, whoever dated the load', () => {
    const updatesSent = [
      {
        objectApiName: 'Contact',
        at: '2026-09-20T10:05:00.000Z',
        rows: [{ fields: ['ReportsToId'], records: [[fakeId('003', 1), 'digest']] }],
      },
    ] as NonNullable<RecordedLoad['updatesSent']>;
    const dated = {
      writtenBetween: { first: '2026-09-20T10:01:00.000Z', last: '2026-09-20T10:04:00.000Z' },
    };

    expect(removalSpanOf({ ...LOAD, updatesSent })).toMatchObject({ updatesSent });
    expect(removalSpanOf({ ...LOAD, ...dated, updatesSent })).toMatchObject({ updatesSent });
    expect(removalSpanOf(LOAD)).not.toHaveProperty('updatesSent');
  });

  it('says all the load created until a removal took some, and not what is left after', () => {
    expect(removalSpanOf(LOAD).ofPart).toEqual({
      part: 'load',
      created: [
        { objectApiName: 'Contact', count: 2 },
        { objectApiName: 'Account', count: 1 },
      ],
    });
    const span = {
      first: '2026-09-21T10:00:00.000Z',
      last: '2026-09-21T10:00:05.000Z',
      userId: fakeId('005', 1),
    };
    expect(removalSpanOf({ ...LOAD, removalSpans: [span] }).ofPart).toEqual({ part: 'load' });
    expect(
      removalSpanOf({
        ...LOAD,
        removal: { removedAt: span.last, deleted: 1, alreadyGone: 0, kept: 2, refused: 0 },
      }).ofPart,
    ).toEqual({ part: 'load' });
  });
});

describe('removalSpanOf, of a load that wrote to records someone else had changed', () => {
  it('hands the removal what the load found of them', () => {
    const changedBefore = [
      {
        objectApiName: 'Contact',
        records: 0,
        by: [],
        before: [{ id: fakeId('003', 1), at: '2026-09-20T10:02:00.000Z', by: fakeId('005', 2) }],
      },
    ];

    expect(removalSpanOf({ ...LOAD, changedBefore }).lastModified).toEqual(changedBefore);
    expect(removalSpanOf(LOAD)).not.toHaveProperty('lastModified');
  });
});

describe('previewedObjects', () => {
  it('says what someone changed as the load wrote, and what the automation dated, only when there is some', () => {
    const read: RemovalPreviewObject = {
      objectApiName: 'Contact',
      planned: 6,
      toDelete: 5,
      alreadyGone: 0,
      changedSince: 0,
      keptChanged: 1,
      changedBy: {},
      undeletable: 0,
      notVisible: 0,
      unread: 0,
      reasons: [],
    };
    const redated = { count: 2, users: [fakeId('005', 6)] };

    expect(previewedObjects([read])).toEqual([{ ...read, keptDependents: 0 }]);
    expect(
      previewedObjects([{ ...read, keptChangedDuring: 1, redatedByAutomation: redated }]),
    ).toEqual([{ ...read, keptDependents: 0, keptChangedDuring: 1, redatedByAutomation: redated }]);
  });

  it('says what hangs from the records it keeps and sends, and nothing of an object it could not read', () => {
    const hung = {
      keptDependents: 2,
      heldBy: ['Task'],
      heldByAutomation: 1,
      cameAlong: { count: 3, objects: ['FeedItem'] },
      tookAlong: { count: 1, objects: ['Note'] },
      takenUnderKept: { count: 4, objects: ['Contact'] },
    };
    const read: RemovalPreviewObject = {
      objectApiName: 'Account',
      planned: 6,
      toDelete: 3,
      alreadyGone: 0,
      changedSince: 1,
      keptChanged: 1,
      changedBy: { [fakeId('005', 6)]: 1 },
      undeletable: 0,
      notVisible: 0,
      unread: 0,
      reasons: [],
      ...hung,
    };

    expect(previewedObjects([read])).toEqual([read]);
    expect(
      previewedObjects([{ ...read, unread: 6, toDelete: 0, keptDependents: undefined }])[0],
    ).not.toHaveProperty('keptDependents');
  });
});
