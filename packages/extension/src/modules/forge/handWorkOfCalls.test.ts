import { describe, expect, it } from 'vitest';

import { handWorkCounts, handWorkFound, mayBeOfCalls, unansweredOf } from './handWorkOfCalls.js';

describe('hand work, told apart from what the run’s own calls may have written', () => {
  it('names the most of it the run’s unanswered calls sent of that object, spelled either way', () => {
    const calls = [
      { objectApiName: 'Lead', rows: 25 },
      { objectApiName: 'lead', rows: 5 },
      { objectApiName: 'Contact', rows: 3 },
    ];

    expect(handWorkFound('Lead', 40, calls)).toEqual({
      objectApiName: 'Lead',
      count: 40,
      ofCalls: 30,
    });
    // Never more than what was found.
    expect(handWorkFound('Lead', 12, calls)).toEqual({
      objectApiName: 'Lead',
      count: 12,
      ofCalls: 12,
    });
    // A run whose calls of the object were all answered wrote none of it.
    expect(handWorkFound('Account', 2, calls)).toEqual({ objectApiName: 'Account', count: 2 });
    expect(handWorkFound('Account', 2)).toEqual({ objectApiName: 'Account', count: 2 });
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
