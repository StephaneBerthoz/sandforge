import { describe, expect, it, vi } from 'vitest';

import { ALONE_WITHIN_MS, tellsRecords, writtenByTheCall } from './callRowsProven.js';

const WENT = Date.parse('2026-10-20T10:00:00.000Z');
const MINUTE = 60_000;

/** A record created `ms` after the call went. */
const record = (id: string, ms: number): { id: string; created: number } => ({
  id,
  created: WENT + ms,
});

describe('writtenByTheCall', () => {
  const call = (rows: number, given: { clockKept?: boolean; tells?: boolean } = {}) => ({
    rows,
    went: WENT,
    clockKept: given.clockKept ?? true,
    tells: vi.fn(async () => given.tells ?? true),
  });
  const ids = (written: Set<{ id: string }>): string[] => [...written].map(({ id }) => id).sort();

  it('is those created together, whenever the org ran the call', async () => {
    const asked = call(3);
    expect(ids(await writtenByTheCall([record('a', 45_000), record('b', 46_000)], asked))).toEqual([
      'a',
      'b',
    ]);
    expect(asked.tells).toHaveBeenCalledTimes(1);

    const whole = call(2, { tells: false });
    expect(ids(await writtenByTheCall([record('a', 45_000), record('b', 45_000)], whole))).toEqual([
      'a',
      'b',
    ]);
    // Every row the call was owed, of one save: the fields of the object are not asked for.
    expect(whole.tells).not.toHaveBeenCalled();
  });

  it('is none of a few created together whose values are those of many records', async () => {
    const few = [record('a', 45_000), record('b', 45_000)];
    expect(ids(await writtenByTheCall(few, call(3, { tells: false })))).toEqual([]);
  });

  it('is a record alone only as the call went, by the clock the run kept', async () => {
    const at = async (ms: number, clockKept = true): Promise<string[]> =>
      ids(await writtenByTheCall([record('a', ms)], call(1, { clockKept })));
    expect(await at(0)).toEqual(['a']);
    expect(await at(ALONE_WITHIN_MS)).toEqual(['a']);
    expect(await at(ALONE_WITHIN_MS + 1_000)).toEqual([]);
    expect(await at(3_000, false)).toEqual([]);
  });

  it('is none of those typed in one after the other', async () => {
    const typed = [record('a', 40_000), record('b', 70_000), record('c', 100_000)];
    expect(ids(await writtenByTheCall(typed, call(3)))).toEqual([]);
  });

  it('is none when two groups hold different rows of the call', async () => {
    const loadedAgain = [
      record('a', 30_000),
      record('b', 30_000),
      record('c', 90_000),
      record('d', 90_000),
    ];
    expect(ids(await writtenByTheCall(loadedAgain, call(4)))).toEqual([]);
  });

  it('is what each send of a call that went twice created, one save each time', async () => {
    const twice = (rows: number, tells = true) => ({
      ...call(rows, { tells }),
      sends: [WENT, WENT + 8 * MINUTE],
    });
    const written = async (rows: number, ...at: number[]): Promise<string[]> =>
      ids(
        await writtenByTheCall(
          at.map((ms, n) => record('abcd'[n], ms)),
          twice(rows),
        ),
      );
    const again = 8 * MINUTE;

    expect(await written(4, 1_000, 1_000, again + 60_000, again + 60_000)).toEqual([...'abcd']);
    // The rows left to the second send, one of them alone as it went.
    expect(await written(3, 1_000, 1_000, again + 1_000)).toEqual([...'abc']);
    expect(await written(3, 1_000, again + 60_000, again + 60_000)).toEqual([...'abc']);
    expect(await written(2, 1_000, again + 1_000)).toEqual([...'ab']);
    // Alone long after either, one may be a person's.
    expect(await written(3, 1_000, 1_000, again + 60_000)).toEqual([...'ab']);
    // Two groups in the time of one send: one of them is not the call's.
    expect(await written(4, 1_000, 1_000, 60_000, 60_000)).toEqual([]);
    expect(await written(2, again + 9 * MINUTE, again + 9 * MINUTE)).toEqual([...'ab']);
    expect(await written(2, again + 11 * MINUTE, again + 11 * MINUTE)).toEqual([]);
  });

  it('is what each send of a call that went three times created, killed in the last or not', async () => {
    const thrice = { ...call(5), sends: [WENT, WENT + MINUTE, WENT + 2 * MINUTE] };
    const written = async (...at: number[]): Promise<string[]> =>
      ids(
        await writtenByTheCall(
          at.map((ms, n) => record('abcde'[n], ms)),
          thrice,
        ),
      );

    expect(await written(1_000, 1_000, MINUTE + 1_000, 2 * MINUTE, 2 * MINUTE)).toEqual([
      ...'abcde',
    ]);
    expect(await written(1_000, 1_000, MINUTE, MINUTE)).toEqual([...'abcd']);
    // Alone, long after the send whose time it is in.
    expect(await written(1_000, 1_000, MINUTE + 40_000)).toEqual([...'ab']);
    expect(await written(1_000, 1_000, 30_000, 30_000, MINUTE)).toEqual([]);
  });

  it('is none created before the call went, once it could run no more, or on no date', async () => {
    const pair = (ms: number) => [record('a', ms), record('b', ms)];
    expect(ids(await writtenByTheCall(pair(-MINUTE), call(2)))).toEqual([]);
    expect(ids(await writtenByTheCall(pair(11 * MINUTE), call(2)))).toEqual([]);
    expect(ids(await writtenByTheCall(pair(Number.NaN), call(2)))).toEqual([]);
    // Dated by a clock read since, the call went a minute or two off.
    expect(ids(await writtenByTheCall(pair(-MINUTE), call(2, { clockKept: false })))).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('tellsRecords', () => {
  const fields = [
    { name: 'Subject', type: 'string' },
    { name: 'AccountId', type: 'reference' },
    { name: 'RecordTypeId', type: 'reference' },
    { name: 'OwnerId', type: 'reference' },
    { name: 'Status', type: 'picklist' },
    { name: 'IsEscalated', type: 'boolean' },
  ];

  it('is a text, or a lookup other than the owner and the record type', () => {
    expect(tellsRecords(['Status', 'subject'], fields)).toBe(true);
    expect(tellsRecords(['AccountId'], fields)).toBe(true);
    expect(tellsRecords(['IsEscalated', 'OwnerId', 'RecordTypeId', 'Status'], fields)).toBe(false);
    expect(tellsRecords([], fields)).toBe(false);
    expect(tellsRecords(['Subject'], [])).toBe(false);
  });
});
