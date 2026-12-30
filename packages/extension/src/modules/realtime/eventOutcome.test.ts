import { describe, it, expect } from 'vitest';
import { eventResultOf, partsOf, recordResultsOf } from './eventOutcome.js';

const leftOut = [{ field: 'Title', reason: 'STRING_TOO_LONG: too long' }];

describe('eventResultOf', () => {
  it('is what became of its records when they all ended the same way, for the same reason', () => {
    expect(
      eventResultOf([
        ['A', { outcome: 'applied' }],
        ['B', { outcome: 'applied' }],
      ]),
    ).toEqual({ outcome: 'applied' });
    expect(
      eventResultOf([
        ['A', { outcome: 'failed', error: 'locked' }],
        ['B', { outcome: 'failed', error: 'locked' }],
      ]),
    ).toEqual({ outcome: 'failed', error: 'locked' });
    expect(eventResultOf([['A', { outcome: 'applied', leftOut }]])).toEqual({
      outcome: 'applied',
      leftOut,
    });
  });

  it('tells the records that ended each way apart, those written first', () => {
    expect(
      eventResultOf([
        ['A', { outcome: 'kept-target' }],
        ['B', { outcome: 'applied', leftOut }],
        ['C', { outcome: 'held' }],
        ['D', { outcome: 'applied' }],
        ['E', { outcome: 'failed', error: 'locked' }],
        ['F', { outcome: 'applied', leftOut: [] }],
        ['G', { outcome: 'kept-target' }],
      ]),
    ).toEqual({
      outcome: 'in-part',
      parts: [
        { outcome: 'applied', recordIds: ['D', 'F'] },
        { outcome: 'applied', recordIds: ['B'], leftOut },
        { outcome: 'kept-target', recordIds: ['A', 'G'] },
        { outcome: 'held', recordIds: ['C'] },
        { outcome: 'failed', recordIds: ['E'], error: 'locked' },
      ],
    });
  });

  it('keeps the outcome of records refused each for its own reason, and says each reason', () => {
    expect(
      eventResultOf([
        ['A', { outcome: 'failed', error: 'locked' }],
        ['B', { outcome: 'failed', error: 'deleted' }],
      ]),
    ).toEqual({
      outcome: 'failed',
      parts: [
        { outcome: 'failed', recordIds: ['A'], error: 'locked' },
        { outcome: 'failed', recordIds: ['B'], error: 'deleted' },
      ],
    });
  });
});

describe('partsOf', () => {
  it('is one part of all the records of a change that ended one way', () => {
    expect(partsOf(['A', 'B'], { outcome: 'failed', error: 'locked' })).toEqual([
      { outcome: 'failed', recordIds: ['A', 'B'], error: 'locked' },
    ]);
  });
});

describe('recordResultsOf', () => {
  it('reads back what became of each record, in the order the change names them', () => {
    const records = [
      ['A', { outcome: 'held' }],
      ['B', { outcome: 'applied', leftOut }],
      ['C', { outcome: 'applied' }],
    ] as const;
    const ids = records.map(([id]) => id);

    expect([
      ...recordResultsOf(ids, eventResultOf(records.map(([id, r]) => [id, { ...r }]))),
    ]).toEqual(records);
    expect([...recordResultsOf(['A', 'B'], { outcome: 'watched' })]).toEqual([
      ['A', { outcome: 'watched' }],
      ['B', { outcome: 'watched' }],
    ]);
  });
});
