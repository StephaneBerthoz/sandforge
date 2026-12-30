import { describe, expect, it, vi } from 'vitest';
import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import {
  CopiesReadAgain,
  copiesSentence,
  takeUpCopies,
  type ReadsOfCopies,
} from './copiesReadAgain.js';
import { progressSchema, type MaskingProgress } from './MaskingCheckpointStore.js';
import { maskingResultObjects, maskingStatus, maskingTotals } from './maskingTally.js';
import type { MaskingTally } from './maskingTally.js';

/*
 * What a masking says of the copies of events it read and did not write: read
 * again, one that holds what it held is not masked.
 */

type Row = Record<string, unknown>;

const rule = (fieldApiName: string, method: string, config?: object): DataOpsAnonymizationRule =>
  ({
    objectApiName: 'Event',
    fieldApiName,
    method,
    ...(config ? { config } : {}),
  }) as DataOpsAnonymizationRule;

const idOf = (n: number): string => `00U${String(n).padStart(12, '0')}`;
const aCopy = (n: number, more: Row = {}): Row => ({
  Id: idOf(n),
  IsChild: true,
  Subject: 'Visit',
  ...more,
});

/** An org of copies, and how a run reads them again. */
function reading(rows: Row[], more: Partial<ReadsOfCopies> = {}) {
  const held = new Map(rows.map((row) => [String(row['Id']), row]));
  const read = vi.fn(async (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const row = held.get(id);
      return row ? [{ ...row }] : [];
    }),
  );
  const reads: ReadsOfCopies = {
    rows: read,
    may: async () => true,
    redacted: async (asked) => asked.map((row) => ({ ...row })),
    ...more,
  };
  return { held, read, reads };
}

function work(progress: Partial<MaskingProgress> = {}, total = 0) {
  const tally: MaskingTally = {
    objectApiName: 'Event',
    total,
    masked: 0,
    nothingToMask: 0,
    refused: 0,
    unanswered: 0,
    done: false,
  };
  return {
    tally,
    progress: { objectApiName: 'Event', done: false, refused: [], ...progress } as MaskingProgress,
  };
}

/** Read `rows` as a page of the run, which counts each copy as done. */
function readPage(copies: CopiesReadAgain, tally: MaskingTally, rows: readonly Row[]): void {
  tally.nothingToMask += rows.length;
  copies.read(rows);
}

const HASHED = [rule('Subject', 'hash')];

describe('CopiesReadAgain', () => {
  it('settles the copies that took what their event was written, and counts the others as not masked', async () => {
    const rows = [aCopy(1), aCopy(2), aCopy(3)];
    const { held, read, reads } = reading(rows);
    const { tally, progress } = work({}, 3);
    const copies = new CopiesReadAgain({ tally, progress }, HASHED, reads);

    readPage(copies, tally, rows);
    held.set(idOf(1), aCopy(1, { Subject: 'a1b2' }));
    held.delete(idOf(2));
    await copies.end();
    tally.done = true;

    expect(read).toHaveBeenCalledTimes(1);
    expect(tally.copiesLeft).toEqual({ records: 1, ids: [idOf(3)], unread: 0, before: 0 });
    expect(maskingTotals([tally])).toMatchObject({ recordsProcessed: 2, recordsNotMasked: 1 });
    expect(maskingStatus([tally], false)).toBe('partial');
    expect(maskingResultObjects([tally])).toMatchObject([
      { processed: 2, notMasked: 1, nothingToMask: 2, copiesLeft: 1, copiesLeftIds: [idOf(3)] },
    ]);
  });

  it('leaves no trace once every copy followed its event', async () => {
    const rows = [aCopy(1)];
    const { held, reads } = reading(rows);
    const { tally, progress } = work({}, 1);
    const copies = new CopiesReadAgain({ tally, progress }, HASHED, reads);

    readPage(copies, tally, rows);
    expect(progress.copies).toEqual({ records: 1, ids: [idOf(1)] });
    held.set(idOf(1), aCopy(1, { Subject: 'a1b2' }));
    await copies.end();

    expect(tally.copiesLeft).toBeUndefined();
    expect(progress.copies).toBeUndefined();
    expect(copiesSentence([{ ...tally, copies: 1 }])).toBe(
      " 1 copy of an event in an invitee's calendar was not written: Salesforce writes it with the event.",
    );
  });

  it('counts one that kept a field of two, whatever became of the other', async () => {
    const rows = [aCopy(1, { Location: 'Room 1' })];
    const { held, reads } = reading(rows);
    const { tally, progress } = work({}, 1);
    const rules = [rule('Subject', 'hash'), rule('Location', 'hash')];
    const copies = new CopiesReadAgain({ tally, progress }, rules, reads);

    readPage(copies, tally, rows);
    held.set(idOf(1), aCopy(1, { Subject: 'a1b2', Location: 'Room 1' }));
    await copies.end();

    expect(tally.copiesLeft?.records).toBe(1);
  });

  it('remembers the copies alone, of an event alone', async () => {
    const { read, reads } = reading([]);
    const { tally, progress } = work({}, 2);
    const copies = new CopiesReadAgain({ tally, progress }, HASHED, reads);
    copies.read([aCopy(1, { IsChild: false })]);
    const ofTasks = { tally: { ...tally, objectApiName: 'Task' }, progress };
    const tasks = new CopiesReadAgain(ofTasks, HASHED, reads);
    tasks.read([aCopy(1)]);
    await copies.end();
    await tasks.end();

    expect(read).not.toHaveBeenCalled();
    expect([tally.copiesLeft, ofTasks.tally.copiesLeft]).toEqual([undefined, undefined]);
  });

  it('asks nothing for a copy that holds nothing, or what its rule writes already', async () => {
    const rows = [
      aCopy(1, { Subject: null }),
      aCopy(2, { Subject: 'Masked' }),
      aCopy(3, { Subject: '' }),
    ];
    const { read, reads } = reading(rows);
    const { tally, progress } = work({}, 3);
    const rules = [rule('Subject', 'constant', { constantValue: 'Masked' })];
    const copies = new CopiesReadAgain({ tally, progress }, rules, reads);

    readPage(copies, tally, rows);
    await copies.end();

    expect(read).not.toHaveBeenCalled();
    expect(tally.copiesLeft).toBeUndefined();
  });

  it('counts a text left as it was only where a redaction finds something to take out', async () => {
    const rows = [
      aCopy(1, { Subject: undefined, Description: 'Call 0601020304' }),
      aCopy(2, { Subject: undefined, Description: 'Bring the plans' }),
    ];
    const { reads } = reading(rows, {
      redacted: async (asked) =>
        asked.map((row) => ({
          ...row,
          Description: String(row['Description']).replace(/\d{10}/, 'x'),
        })),
    });
    const { tally, progress } = work({}, 2);
    const copies = new CopiesReadAgain({ tally, progress }, [rule('Description', 'redact')], reads);

    readPage(copies, tally, rows);
    await copies.end();

    expect(tally.copiesLeft).toMatchObject({ records: 1, ids: [idOf(1)] });
  });

  it('reads the copies of each page or so as it goes, and once more at the end those whose event may come after', async () => {
    const rows = Array.from({ length: 2_000 }, (_, i) => aCopy(i));
    const { held, read, reads } = reading(rows);
    const { tally, progress } = work({}, 2_000);
    const copies = new CopiesReadAgain({ tally, progress }, HASHED, reads);

    readPage(copies, tally, rows);
    for (const row of rows.slice(0, 1_999)) held.set(String(row['Id']), { ...row, Subject: 'x' });
    await copies.pageWritten();
    expect(read).toHaveBeenCalledTimes(10);
    expect(tally.copiesLeft?.records).toBe(1);

    held.set(idOf(1_999), aCopy(1_999, { Subject: 'x' }));
    await copies.end();
    expect(read).toHaveBeenCalledTimes(11);
    expect(tally.copiesLeft).toBeUndefined();
  });

  it('says a copy it could not read again may still hold its value, with the code of the refusal', async () => {
    const rows = [aCopy(1), aCopy(2)];
    const { reads } = reading(rows, {
      rows: () => Promise.reject(Object.assign(new Error('Visit'), { errorCode: 'QUERY_TIMEOUT' })),
    });
    const { tally, progress } = work({}, 2);
    const copies = new CopiesReadAgain({ tally, progress }, HASHED, reads);

    readPage(copies, tally, rows);
    await copies.end();
    tally.done = true;

    expect(tally.copiesLeft).toMatchObject({ records: 2, unread: 2, why: 'QUERY_TIMEOUT' });
    expect(maskingStatus([tally], false)).toBe('partial');
    expect(maskingResultObjects([tally])).toMatchObject([{ copiesLeft: 2, copiesNotRead: 2 }]);
    expect(copiesSentence([{ ...tally, copies: 2 }])).toContain(
      "2 copies of events in invitees' calendars were not read again once the events were written " +
        '(QUERY_TIMEOUT), and may still hold what the masking was to replace: verify the masking, ' +
        'or mask the events again.',
    );
  });

  it('reads none again once the run is to make no call more', async () => {
    const rows = [aCopy(1)];
    const { read, reads } = reading(rows, { may: async () => false });
    const { tally, progress } = work({}, 1);
    const copies = new CopiesReadAgain({ tally, progress }, HASHED, reads);

    readPage(copies, tally, rows);
    await copies.end();

    expect(read).not.toHaveBeenCalled();
    expect(tally.copiesLeft).toMatchObject({ records: 1, unread: 1 });
  });

  it('keeps with where the run stopped the copies it could not tell masked, for its resume to say', async () => {
    const rows = [aCopy(1), aCopy(2)];
    const first = reading(rows);
    const stopped = work({}, 2);
    const copies = new CopiesReadAgain(stopped, HASHED, first.reads);
    readPage(copies, stopped.tally, rows);
    first.held.set(idOf(1), aCopy(1, { Subject: 'x' }));
    await copies.stopped();

    const kept = progressSchema.parse(stopped.progress);
    expect(kept.copies).toEqual({ records: 1, ids: [idOf(2)] });

    const resumed = { tally: work().tally, progress: kept };
    takeUpCopies(resumed);
    const again = new CopiesReadAgain(resumed, HASHED, reading([]).reads);
    await again.end();
    resumed.tally.done = true;

    expect(resumed.tally.copiesLeft).toEqual({
      records: 1,
      ids: [idOf(2)],
      unread: 1,
      before: 1,
    });
    expect(maskingTotals([resumed.tally])).toMatchObject({
      recordsProcessed: 0,
      recordsNotMasked: 1,
    });
    expect(copiesSentence([resumed.tally])).toBe(
      " 1 copy of an event in an invitee's calendar was not read again once the events were " +
        'written, and may still hold what the masking was to replace: verify the masking, or ' +
        'mask the events again.',
    );
  });

  it('counts once a copy the run it carries on had read, and that it reads itself', async () => {
    const resumed = work({ copies: { records: 2, ids: [idOf(2), idOf(1)] } }, 1);
    takeUpCopies(resumed);
    const { held, reads } = reading([aCopy(2)]);
    const copies = new CopiesReadAgain(resumed, HASHED, reads);

    readPage(copies, resumed.tally, [aCopy(2)]);
    held.set(idOf(2), aCopy(2, { Subject: 'x' }));
    await copies.end();

    expect(resumed.tally.copiesLeft).toEqual({
      records: 1,
      ids: [idOf(1)],
      unread: 1,
      before: 1,
    });
  });

  it('holds a run of 200,000 copies none of whose events it took', async () => {
    const rows = Array.from({ length: 200_000 }, (_, i) => aCopy(i));
    const { reads } = reading(rows);
    const { tally, progress } = work({}, rows.length);
    const copies = new CopiesReadAgain({ tally, progress }, HASHED, reads);
    for (let i = 0; i < rows.length; i += 2_000) {
      readPage(copies, tally, rows.slice(i, i + 2_000));
      await copies.pageWritten();
    }
    await copies.end();

    expect(tally.copiesLeft?.records).toBe(200_000);
    expect(tally.copiesLeft?.ids).toHaveLength(2_000);
    expect(progress.copies?.ids).toHaveLength(2_000);
  });
});
