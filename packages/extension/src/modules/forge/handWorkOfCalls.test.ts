import { describe, expect, it } from 'vitest';

import {
  handWorkCounted,
  handWorkCounts,
  handWorkFound,
  mayBeOfCalls,
  unansweredOf,
} from './handWorkOfCalls.js';

/** `count` records found of an object, without a name. */
const found = (count: number) => Array.from({ length: count }, (_, n) => ({ id: `id-${n}` }));

describe('hand work, told apart from what the run’s own calls may have written', () => {
  it('names the most of it the run’s unanswered calls sent of that object, spelled either way', () => {
    const calls = [
      { objectApiName: 'Lead', rows: 25 },
      { objectApiName: 'lead', rows: 5 },
      { objectApiName: 'Contact', rows: 3 },
    ];

    expect(handWorkFound('Lead', found(40), calls)).toEqual({
      objectApiName: 'Lead',
      count: 40,
      ofCalls: 30,
      records: found(40),
    });
    // Never more than what was found.
    expect(handWorkFound('Lead', found(12), calls)).toMatchObject({
      objectApiName: 'Lead',
      count: 12,
      ofCalls: 12,
    });
    // A run whose calls of the object were all answered wrote none of it.
    const answered = { objectApiName: 'Account', count: 2, records: found(2) };
    expect(handWorkFound('Account', found(2), calls)).toEqual(answered);
    expect(handWorkFound('Account', found(2))).toEqual(answered);
  });

  it('leaves to the calls no more than the rows none of whose records were told, and none once all were', () => {
    const calls = [{ objectApiName: 'Lead', rows: 25 }];

    expect(handWorkFound('Lead', found(5), calls, 23).ofCalls).toBe(2);
    // One was told for each row sent: what else is there is someone's.
    const typed = handWorkFound('Lead', found(5), calls, 25);
    expect(typed.ofCalls).toBe(0);
    expect(mayBeOfCalls([typed])).toBe(false);
    expect(handWorkCounts([typed])).toBe('Lead: 5');
  });

  it('names first, and marks, those that hold the values of a row a call sent', () => {
    const { records } = handWorkFound('Lead', [
      { id: 'id-1', name: 'My own lead' },
      { id: 'id-2', name: 'Riverside Clinic', alike: true },
    ]);
    expect(records).toEqual([
      { id: 'id-2', name: 'Riverside Clinic', alike: true },
      { id: 'id-1', name: 'My own lead' },
    ]);
  });

  it('gives the Id and the name of each, a name that is its Id left out, and only counts them once swept', () => {
    // Counted alone, the person told to look at them had nothing to find them by.
    const listed = handWorkFound('Case', [
      { id: '500000000000001AAA', name: '00001026' },
      { id: '500000000000002AAA', name: '500000000000002AAA' },
    ]);

    expect(listed.records).toEqual([
      { id: '500000000000001AAA', name: '00001026' },
      { id: '500000000000002AAA' },
    ]);
    expect(handWorkCounted([listed])).toEqual([{ objectApiName: 'Case', count: 2 }]);
    expect(handWorkCounted([{ ...listed, ofCalls: 1 }])).toEqual([
      { objectApiName: 'Case', count: 2, ofCalls: 1 },
    ]);
  });

  it('says in a line how many of each may be the run’s own, and nothing of it when none is', () => {
    const typed = { objectApiName: 'Asset', count: 2 };
    const sent = { objectApiName: 'Lead', count: 40, ofCalls: 25 };

    expect(handWorkCounts([typed, sent])).toBe(
      "Asset: 2, Lead: 40 (at most 25 of them the run's own)",
    );
    expect(mayBeOfCalls([typed, sent])).toBe(true);
    expect(mayBeOfCalls([typed])).toBe(false);
  });

  it('has the sweep of a clone look at the objects of the rows whose answer was lost, and count them', () => {
    expect(unansweredOf([{ objectApiName: 'Contact', sourceIds: ['a', 'b', 'c'] }])).toEqual({
      calledObjects: ['Contact'],
      unansweredRows: [{ objectApiName: 'Contact', rows: 3 }],
    });
    expect(unansweredOf([])).toEqual({});
    expect(unansweredOf(undefined)).toEqual({});
  });
});
