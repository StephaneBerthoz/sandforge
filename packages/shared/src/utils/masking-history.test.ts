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
});
