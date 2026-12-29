import { describe, expect, it, vi } from 'vitest';
import type { PendingFkUpdate } from './BatchWriter.js';
import { lookupsNoRetryFillsIn, withoutThoseFilledInSince } from './InsertOnlyLookups.js';

const owed = (n: number, more: Partial<PendingFkUpdate> = {}): PendingFkUpdate => ({
  objectApiName: 'Opportunity',
  newId: `006TGT00000000${n}AAA`,
  sourceId: `006SRC00000000${n}AAA`,
  fieldName: 'ContactId',
  sourceRefId: `003SRC00000000${n}AAA`,
  insertOnly: true,
  ...more,
});

describe('withoutThoseFilledInSince', () => {
  it('drops the lookups the platform filled in, and keeps the empty ones and those of a record it does not show', async () => {
    const queryRecords = vi.fn(async () => [
      { Id: owed(1).newId, ContactId: '003TGT000000001AAA' },
      { Id: owed(2).newId, ContactId: null },
    ]);
    const updates = [owed(1), owed(2), owed(3)];

    const left = await withoutThoseFilledInSince(
      { queryRecords, targetOrgId: 'tgt' },
      updates,
      () => true,
    );

    expect(left).toEqual([updates[1], updates[2]]);
    expect(queryRecords).toHaveBeenCalledTimes(1);
  });

  it('asks nothing of a lookup an update sets, nor of one whose record never went in', async () => {
    const queryRecords = vi.fn(async () => []);
    const updates = [owed(1, { insertOnly: undefined }), owed(2)];

    expect(
      await withoutThoseFilledInSince(
        { queryRecords, targetOrgId: 'tgt' },
        updates,
        (id) => id !== owed(2).sourceRefId,
      ),
    ).toEqual(updates);
    expect(queryRecords).not.toHaveBeenCalled();
  });

  it('keeps those the target will not say it of: they are said to be left empty', async () => {
    const queryRecords = vi.fn(async () => {
      throw new Error('REQUEST_LIMIT_EXCEEDED');
    });
    const updates = [owed(1)];
    expect(
      await withoutThoseFilledInSince({ queryRecords, targetOrgId: 'tgt' }, updates, () => true),
    ).toEqual(updates);
  });
});

describe('lookupsNoRetryFillsIn', () => {
  it('says how many a retry leaves empty, and what fills in an opportunity’s contact', () => {
    expect(lookupsNoRetryFillsIn('Opportunity', [owed(1), owed(2)])).toMatchObject({
      objectApiName: 'Opportunity',
      failedCount: 0,
      samples: [
        {
          recordSummary: 'ContactId (2 empty in the target)',
          messages: [expect.stringContaining('primary contact role')],
        },
      ],
    });
    const [other] = lookupsNoRetryFillsIn('Note__c', [
      owed(1, { objectApiName: 'Note__c', fieldName: 'Ticket__c' }),
    ]).samples;
    expect(other.messages[0]).not.toContain('contact role');
  });
});
