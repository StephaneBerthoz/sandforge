import { describe, expect, it, vi } from 'vitest';

import { LeftAsHeld, type LeftAsHeldReads } from './leftAsHeld.js';
import { ValuesNotPutBack } from './putBackWithout.js';
import type { BackupSet, BackupSlice } from './slices/backupSet.js';

type Row = Record<string, unknown>;
interface Part {
  objectApiName: string;
  slice?: BackupSlice;
}

const id = (n: number): string => `500${String(n).padStart(12, '0')}AAA`;
const CASES: Part = { objectApiName: 'Case' };

/** What the backup holds of the cases, and the org now. */
function reads(
  kept: Row[],
  held: Row[],
  more: Partial<LeftAsHeldReads<Part>> = {},
): LeftAsHeldReads<Part> & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    rows: async () =>
      (async function* () {
        yield kept;
      })(),
    org: {
      query: async (soql: string) => {
        asked.push(soql);
        return { totalSize: held.length, records: held };
      },
    },
    readMasked: async () => [],
    stopped: () => false,
    ...more,
  };
}

function comparison(): { values: ValuesNotPutBack; left: LeftAsHeld<Part>; log: string[] } {
  const log: string[] = [];
  const values = new ValuesNotPutBack(vi.fn());
  return { values, left: new LeftAsHeld<Part>(values, (line) => log.push(line)), log };
}

describe('LeftAsHeld', () => {
  it('asks the org nothing for a part whose every field goes back', async () => {
    const { values, left } = comparison();
    const org = reads([{ Id: id(1), Subject: 'x' }], []);
    left.of(CASES, { closed: [], gone: [] });
    await left.compare(org);
    expect(org.asked).toEqual([]);
    expect(values.total()).toBe(0);
  });

  it('names the records whose field holds another value than the backup, and why, by the kind of field', async () => {
    const { values, left, log } = comparison();
    const kept = [1, 2].map((n) => ({ Id: id(n), Subject: 'x', ClosedDate: 'a', Tier__c: 'Gold' }));
    const org = reads(kept, [
      { Id: id(1), ClosedDate: 'b', Tier__c: 'Gold' },
      { Id: id(2), ClosedDate: 'a', Tier__c: null },
    ]);
    left.of(CASES, { closed: ['ClosedDate', 'Tier__c'], gone: [] });
    await left.compare(org);

    // The fields it may not write, and no other.
    expect(org.asked).toHaveLength(1);
    expect(org.asked[0]).not.toContain('Subject');
    expect(values.answer()).toEqual({
      total: 2,
      fields: [
        {
          objectApiName: 'Case',
          field: 'ClosedDate',
          leftOut: 'notWritable',
          reason:
            'the user SandForge connects as may not write it: Salesforce sets it itself, or that ' +
            'user has no edit access to it',
          count: 1,
          ids: [id(1)],
        },
        {
          objectApiName: 'Case',
          field: 'Tier__c',
          leftOut: 'notWritable',
          reason: 'the user SandForge connects as has no edit access to it',
          count: 1,
          ids: [id(2)],
        },
      ],
    });
    expect(log).toEqual([
      "[WARN] Rollback on Case: 2 record(s) hold, or may hold, another value than the backup's in " +
        'ClosedDate, Tier__c, which the restore does not write',
    ]);
  });

  it('says nothing of a record the org no longer holds, nor of a field a run did not write on it', async () => {
    const { values, left } = comparison();
    const kept = [{ Id: id(1), ClosedDate: 'a' }, { Id: id(2) }];
    left.of(CASES, { closed: ['ClosedDate'], gone: [] });
    await left.compare(reads(kept, [{ Id: id(2), ClosedDate: 'b' }]));
    expect(values.total()).toBe(0);
  });

  it('names a field the org no longer has for the records the backup holds a value of', async () => {
    const { values, left } = comparison();
    const org = reads(
      [
        { Id: id(1), Old__c: 'x' },
        { Id: id(2), Old__c: null },
      ],
      [],
    );
    left.of(CASES, { closed: [], gone: ['Old__c'] });
    await left.compare(org);
    expect(org.asked).toEqual([]);
    expect(values.answer()?.fields).toEqual([
      expect.objectContaining({ field: 'Old__c', leftOut: 'notInOrg', count: 1, ids: [id(1)] }),
    ]);
  });

  it('says it did not compare what it could not read, was stopped before, or reads masked', async () => {
    const kept = [
      { Id: id(1), Secret__c: '123456789' },
      { Id: id(2), Secret__c: null },
    ];
    const fields = { closed: ['Secret__c'], gone: [] };
    const why = async (more: Partial<LeftAsHeldReads<Part>>) => {
      const { values, left } = comparison();
      left.of(CASES, fields);
      await left.compare(reads(kept, [{ Id: id(1), Secret__c: 'XXXXX6789' }], more));
      const answer = values.answer();
      expect(answer).toMatchObject({ total: 1, fields: [{ leftOut: 'notCompared', count: 1 }] });
      return answer?.fields[0].reason;
    };
    const unread = { query: () => Promise.reject(new Error('QUERY_TIMEOUT')) };
    expect(await why({ org: unread })).toContain('QUERY_TIMEOUT');
    expect(await why({ stopped: () => true })).toContain('the restore was stopped');
    expect(await why({ readMasked: async () => ['Secret__c'] })).toBe(
      'the user SandForge connects as may not write it, and reads it masked: that user lacks ' +
        'View Encrypted Data',
    );
  });

  it('notes the slice it is of as put back but for them, and leaves alone one with rows refused', async () => {
    const slice = { index: 2, state: 'restored', restoredAt: 'then' } as BackupSlice;
    const refused = { index: 3, state: 'masked' } as BackupSlice;
    const set = { lastActivityAt: 'then' } as BackupSet;
    const save = vi.fn();
    const results = [{ index: 2, valuesRefused: 1 }, { index: 3 }];
    const { left } = comparison();
    for (const of of [slice, refused]) {
      left.of({ objectApiName: 'Case', slice: of }, { closed: ['ClosedDate'], gone: [] });
    }
    let n = 0;
    await left.compare({
      ...reads([], []),
      rows: async () =>
        (async function* () {
          yield [{ Id: id(++n), ClosedDate: 'a' }];
        })(),
      org: {
        query: async () => ({ totalSize: 1, records: [{ Id: id(n), ClosedDate: 'b' }] }),
      },
      results,
      set: { of: set, save },
    });
    expect(slice.restoredAt).toBeUndefined();
    expect(slice.restoredBut?.fields).toEqual(['ClosedDate']);
    expect(refused).toEqual({ index: 3, state: 'masked' });
    expect(results).toEqual([
      { index: 2, valuesRefused: 2 },
      { index: 3, valuesRefused: 1 },
    ]);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
