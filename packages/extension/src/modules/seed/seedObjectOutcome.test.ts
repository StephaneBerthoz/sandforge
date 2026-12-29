import { describe, expect, it } from 'vitest';
import {
  leftUnwritten,
  seedObjectResultOf,
  withAiFallback,
  withSeedEntry,
  type SeedEntryOutcome,
  type SeedObjectOutcome,
} from './seedObjectOutcome.js';

const NOTHING_BESIDE = { platform: { linkedIds: [], notes: [] }, drawsFigures: false };

const entry = (outcome: Partial<SeedEntryOutcome> = {}): SeedEntryOutcome => ({
  created: [],
  refused: [],
  why: [],
  notes: [],
  ...outcome,
});

const of = (...entries: SeedEntryOutcome[]): SeedObjectOutcome =>
  entries.reduce<SeedObjectOutcome | undefined>(withSeedEntry, undefined) as SeedObjectOutcome;

describe('the result of an object the template gives more than once', () => {
  it('adds up what its entries wrote and were refused', () => {
    const result = seedObjectResultOf(
      'Account',
      of(
        entry({ created: ['a', 'b'], refused: ['REQUIRED: Industry'] }),
        entry({ created: ['c'], refused: ['REQUIRED: Industry'] }),
      ),
      NOTHING_BESIDE,
    );
    expect(result).toEqual({
      objectApiName: 'Account',
      recordsCreated: 3,
      recordsFailed: 2,
      createdIds: ['a', 'b', 'c'],
      // One line for each record refused, the same words or not.
      errors: ['REQUIRED: Industry', 'REQUIRED: Industry'],
    });
  });

  it('says once what both entries say, and counts the rest together', () => {
    const note = 'Written without Region__c: this org does not have that field.';
    const sent = (rows: number): SeedEntryOutcome['sent'] => ({
      written: {
        rows,
        fields: [{ field: 'Phone', reason: 'a phone', rows }],
      } as never,
      forms: [{ field: 'Email', kind: 'email', otherForm: rows, withoutField: 0 }] as never,
    });
    const result = seedObjectResultOf(
      'Contact',
      of(
        entry({ created: ['a'], notes: [note], sent: sent(2), why: ['The file is full.'] }),
        entry({ created: ['b'], notes: [note], sent: sent(3), why: ['The file is full.'] }),
      ),
      { ...NOTHING_BESIDE, limit: { notes: ['8 calls more.'] } },
    );

    expect(result.errors).toEqual(['The file is full.']);
    expect(result.contactPointForms).toEqual([
      { field: 'Email', kind: 'email', otherForm: 5, withoutField: 0 },
    ]);
    expect(result.notes?.filter((said) => said === note)).toHaveLength(1);
    expect(result.notes?.[1]).toContain('5 record(s) written again');
    expect(result.notes?.[2]).toContain('Email: 5 written under .test');
    expect(result.notes?.[3]).toBe('8 calls more.');
    expect(result.notes).toHaveLength(4);
  });

  it('is optional only when every entry of it is', () => {
    const skipped = entry({ why: ['Skipped: no such object.'], optional: true });
    const asked = entry({ why: ['Skipped: no such object.'] });
    const result = (...entries: SeedEntryOutcome[]) =>
      seedObjectResultOf('Knowledge__kav', of(...entries), NOTHING_BESIDE);

    expect(result(skipped, skipped)).toMatchObject({
      optional: true,
      errors: ['Skipped: no such object.'],
    });
    expect(result(skipped, asked).optional).toBeUndefined();
    expect([skipped, asked].map(leftUnwritten)).toEqual([false, true]);
  });

  it('says a fallback had no answer only while no entry got one', () => {
    const none = { fields: ['Description'], reason: 'no-answer' as const };
    const short = { fields: ['Name'], reason: 'short-answer' as const };
    expect(withAiFallback(none, none)).toEqual(none);
    expect(withAiFallback(none, short)).toEqual({
      fields: ['Description', 'Name'],
      reason: 'short-answer',
    });
  });
});
