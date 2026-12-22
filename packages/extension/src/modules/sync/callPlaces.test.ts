import { describe, expect, it } from 'vitest';
import type { OperationOutcome } from './DataSync.js';
import { PairsNotedByCall, answeredInOrder, callsAtPlaces } from './callPlaces.js';

const ok = (id: string, created?: boolean): OperationOutcome => ({
  id,
  success: true,
  errors: [],
  ...(created !== undefined ? { created } : {}),
});
const refused: OperationOutcome = { success: false, errors: ['REQUIRED_FIELD_MISSING: x'] };

describe('answeredInOrder', () => {
  it('tells each call at the place of its first record, the calls following one another', () => {
    const told: Array<[number, number]> = [];
    const calls = answeredInOrder((offset, outcomes) => told.push([offset, outcomes.length]));

    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('a'), ok('b')]);
    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('c'), ok('d')]);

    expect(told).toEqual([
      [0, 2],
      [2, 2],
    ]);
  });

  it('tells the rows of a call sent out of order each at its own place, and the next call still follows the last in order', () => {
    const told: Array<[number, string | undefined]> = [];
    const calls = answeredInOrder((offset, outcomes, at) =>
      outcomes.forEach((o, k) => told.push([at ? at[k] : offset + k, o.id])),
    );

    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [refused, ok('b')]);
    calls.sending('Contact', 'insert', 1);
    calls.answered('Contact', 'insert', [ok('a')], [0]);
    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('c'), ok('d')]);

    expect(told).toEqual([
      [0, undefined],
      [1, 'b'],
      [0, 'a'],
      [2, 'c'],
      [3, 'd'],
    ]);
  });

  it('tells a call of rows sent out of order once, with the place of each of its rows', () => {
    // Told row by row, a Frozen load's journal took a line per record of the
    // call, and its first already read as the call answered.
    const told: Array<[readonly number[] | undefined, Array<string | undefined>]> = [];
    const calls = answeredInOrder((_offset, outcomes, at) =>
      told.push([at, outcomes.map((o) => o.id)]),
    );

    calls.sending('Contact', 'insert', 4);
    calls.answered('Contact', 'insert', [refused, refused, refused, ok('d')]);
    calls.sending('Contact', 'insert', 3);
    calls.answered('Contact', 'insert', [ok('a'), ok('b'), ok('c')], [0, 1, 2]);

    expect(told).toEqual([
      [undefined, [undefined, undefined, undefined, 'd']],
      [
        [0, 1, 2],
        ['a', 'b', 'c'],
      ],
    ]);
  });

  it('tells each call before it goes, and again before each try after the first', () => {
    const told: string[] = [];
    const calls = answeredInOrder(
      (offset, outcomes) => told.push(`answered ${offset} ${outcomes.length}`),
      (rows) => {
        told.push(`sending ${rows}`);
      },
    );

    calls.sending('Contact', 'insert', 2);
    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('a'), ok('b')]);
    calls.sending('Contact', 'insert', 1);
    calls.answered('Contact', 'insert', [ok('c')]);

    expect(told).toEqual(['sending 2', 'sending 2', 'answered 0 2', 'sending 1', 'answered 2 1']);
  });

  it('tells once, with none, a call of rows sent out of order answered with none, and the next call keeps its place', () => {
    const told: Array<[number, number]> = [];
    const calls = answeredInOrder((offset, outcomes) => told.push([offset, outcomes.length]));

    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('a'), ok('b')]);
    calls.sending('Contact', 'insert', 1);
    calls.answered('Contact', 'insert', [], []);
    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('c'), ok('d')]);

    expect(told).toEqual([
      [0, 2],
      [2, 0],
      [2, 2],
    ]);
  });
});

describe('callsAtPlaces', () => {
  it('tells each row of a call at its place among the records the larger write began with', () => {
    const told: Array<[readonly number[], Array<string | undefined>]> = [];
    // The write's records are the larger write's 4th, 7th and 9th.
    const calls = callsAtPlaces([3, 6, 8], (places, outcomes) =>
      told.push([places, outcomes.map((o) => o.id)]),
    );

    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('a'), ok('b')]);
    calls.sending('Contact', 'insert', 1);
    calls.answered('Contact', 'insert', [ok('c')]);
    // The first row, sent again on its own, then the last two together.
    calls.sending('Contact', 'insert', 1);
    calls.answered('Contact', 'insert', [ok('a2')], [0]);
    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', [ok('b2'), ok('c2')], [1, 2]);

    expect(told).toEqual([
      [
        [3, 6],
        ['a', 'b'],
      ],
      [[8], ['c']],
      [[3], ['a2']],
      [
        [6, 8],
        ['b2', 'c2'],
      ],
    ]);
  });

  it('tells nothing of a call whose answer the cancel cut to none', () => {
    const told: unknown[] = [];
    const calls = callsAtPlaces([0, 1], (places) => told.push(places));

    calls.sending('Contact', 'insert', 2);
    calls.answered('Contact', 'insert', []);

    expect(told).toEqual([]);
  });
});

describe('PairsNotedByCall', () => {
  const sourceIds = ['s0', 's1', 's2', undefined];

  it('notes a record once its call answers, and not again once the write answers it alike', () => {
    const noted = new PairsNotedByCall();

    expect(noted.ofCall([0, 1], [ok('t0'), refused], sourceIds)).toEqual(['s0', undefined]);
    expect(noted.left([ok('t0'), refused, ok('t2')], sourceIds)).toEqual([
      undefined,
      's1',
      's2',
      undefined,
    ]);
  });

  it('notes again a record answered otherwise since: refused by a call, written when sent again', () => {
    const noted = new PairsNotedByCall();
    noted.ofCall([1], [refused], sourceIds);

    expect(noted.ofCall([1], [ok('t1')], sourceIds)).toEqual(['s1']);
    // Told again alike, it is not noted a second time.
    expect(noted.ofCall([1], [ok('t1')], sourceIds)).toEqual([undefined]);
    expect(noted.left([refused, ok('t1')], sourceIds)).toEqual(['s0', undefined, 's2', undefined]);
  });

  it('leaves to the write the record a call noted that the write answers with another record', () => {
    const noted = new PairsNotedByCall();
    noted.ofCall(
      [0],
      [{ success: false, errors: ['DUPLICATE_VALUE'], existingId: 'held' }],
      sourceIds,
    );

    expect(noted.left([ok('t0')], sourceIds)[0]).toBe('s0');
  });

  it('tells a created record from the same one said updated', () => {
    const noted = new PairsNotedByCall();
    noted.ofCall([0], [ok('t0', true)], sourceIds);

    expect(noted.left([ok('t0', true)], sourceIds)[0]).toBeUndefined();
    expect(noted.left([ok('t0', false)], sourceIds)[0]).toBe('s0');
  });
});
