import { describe, expect, it } from 'vitest';

import { historyHoldsValues } from './masking-history.js';

describe('historyHoldsValues', () => {
  it('holds values where a field the run writes is tracked with them, or tracking is unknown', () => {
    expect(historyHoldsValues({ trackedFields: ['Email'] })).toBe(true);
    expect(historyHoldsValues({ trackedFields: [], unread: 'View Setup' })).toBe(true);
  });

  it('holds none where the only fields tracked are tracked without their value', () => {
    expect(historyHoldsValues({ trackedFields: [] })).toBe(false);
  });

  it('says one of a feed that a post was counted in, or whose posts were not all read', () => {
    const feed = { trackedFields: [], feed: true as const };
    expect(historyHoldsValues({ ...feed, rows: 2 })).toBe(true);
    expect(historyHoldsValues(feed)).toBe(true);
    expect(historyHoldsValues({ ...feed, rows: 0, atLeast: true })).toBe(true);
    expect(historyHoldsValues({ ...feed, rows: 0 })).toBe(false);
  });

  it('says one of the records that point at a person where something was found, read whole or not', () => {
    const elsewhere = { trackedFields: ['ContactId'], elsewhere: true as const };
    expect(historyHoldsValues({ ...elsewhere, rows: 2 })).toBe(true);
    expect(historyHoldsValues({ ...elsewhere, feed: true, rows: 1 })).toBe(true);
    expect(historyHoldsValues({ ...elsewhere, unread: 'QUERY_TIMEOUT' })).toBe(false);
    expect(historyHoldsValues({ ...elsewhere, feed: true, unread: 'QUERY_TIMEOUT' })).toBe(false);
  });
});
