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

  it('says it did not compare what it could not read, was stopped before, or reads masked: an empty value of the backup too', async () => {
    const kept = [
      { Id: id(1), Secret__c: '123456789' },
      { Id: id(2), Secret__c: null },
      // A record of a Sync run's backup, which the run did not write the field of.
      { Id: id(3) },
    ];
    const fields = { closed: ['Secret__c'], gone: [] };
    const why = async (more: Partial<LeftAsHeldReads<Part>>) => {
      const { values, left } = comparison();
      left.of(CASES, fields);
      const held = [1, 2].map((n) => ({ Id: id(n), Secret__c: 'XXXXX6789' }));
      await left.compare(reads(kept, held, more));
      const answer = values.answer();
      expect(answer).toMatchObject({
        total: 2,
        fields: [{ leftOut: 'notCompared', count: 2, ids: [id(1), id(2)] }],
      });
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

  it('says which fields were neither written nor compared, until they are, and what compares them', async () => {
    const { left } = comparison();
    expect(left.notCompared()).toBeUndefined();
    left.of(CASES, { closed: [], gone: [] });
    expect(left.notCompared()).toBeUndefined();
    left.of(CASES, { closed: ['ClosedDate'], gone: [] });
    expect(left.notCompared()).toBe(
      'Case.ClosedDate was not written, and not compared with the backup: the same restore ' +
        'compares it once it has written the rest, and names each record that holds another value.',
    );
    // Two slices of one object name its fields once.
    left.of({ ...CASES }, { closed: ['ClosedDate'], gone: ['Old__c'] });
    expect(left.notCompared()).toContain('Case.ClosedDate, Case.Old__c were not written');
    expect(left.notComparedNotice()).toEqual({
      code: 'RESTORE_FIELDS_NOT_COMPARED',
      params: { count: 2, fields: 'Case.ClosedDate, Case.Old__c' },
    });
    await left.compare(reads([], []));
    expect(left.notCompared()).toBeUndefined();
    expect(left.notComparedNotice()).toEqual({});

    // Of a Sync run's backup, the same restore leaves the records this one wrote.
    const ofRun = new LeftAsHeld<Part>(new ValuesNotPutBack(vi.fn(), true), vi.fn());
    ofRun.of(CASES, { closed: ['ClosedDate'], gone: [] });
    expect(ofRun.notCompared()).toContain(
      'a restore that includes the records changed since the Sync run compares it',
    );
    expect(ofRun.notComparedNotice().code).toBe('RESTORE_SYNC_FIELDS_NOT_COMPARED');
  });

  it('has a slice noted without its fields until they are compared, then without those that differ alone', async () => {
    const slice = (index: number, state: BackupSlice['state'] = 'restored') =>
      ({ index, state }) as BackupSlice;
    const [differs, same, refused, before] = [
      slice(1),
      slice(2),
      slice(3, 'masked'),
      { ...slice(4), restoredBut: { at: 'then', fields: ['Email'] } },
    ];
    const set = { lastActivityAt: 'then' } as BackupSet;
    const save = vi.fn();
    const results = [{ index: 1, valuesRefused: 1 }, { index: 2 }, { index: 3 }, { index: 4 }];
    const { left } = comparison();
    const partOf = new Map<BackupSlice, Part>();
    for (const of of [differs, same, refused, before]) {
      const part = { objectApiName: 'Case', slice: of };
      partOf.set(of, part);
      left.of(part, { closed: ['ClosedDate'], gone: ['Old__c'] });
    }
    // Rows of the two others were refused: they are not noted put back.
    for (const of of [differs, same]) {
      const part = partOf.get(of) as Part;
      expect([...left.putBackBut(part, new Set(['Email']))]).toEqual([
        'Email',
        'ClosedDate',
        'Old__c',
      ]);
    }
    const whole = { objectApiName: 'Account' };
    expect(left.putBackBut(whole, new Set())).toEqual(new Set());

    await left.compare({
      ...reads([], []),
      rows: async (part) =>
        (async function* () {
          yield [{ Id: id(part.slice?.index ?? 0), ClosedDate: 'a' }];
        })(),
      org: {
        query: async (soql: string) => ({
          totalSize: 1,
          records: [1, 2, 3, 4]
            .filter((n) => soql.includes(id(n)))
            .map((n) => ({ Id: id(n), ClosedDate: n === 2 ? 'a' : 'b' })),
        }),
      },
      results,
      set: { of: set, save },
    });

    expect(differs.restoredBut?.fields).toEqual(['ClosedDate', 'Email']);
    // Held as the backup has it, nothing is left of it but what the org refused.
    expect(same.restoredBut?.fields).toEqual(['Email']);
    expect(refused).toEqual({ index: 3, state: 'masked' });
    expect(before.restoredBut?.fields).toEqual(['ClosedDate', 'Email']);
    expect(results).toEqual([
      { index: 1, valuesRefused: 2 },
      { index: 2 },
      { index: 3, valuesRefused: 1 },
      { index: 4, valuesRefused: 1 },
    ]);
    expect(save).toHaveBeenCalledTimes(3);
  });
});
