import { describe, expect, it } from 'vitest';

import { heldUnreadOf } from './held-unread.js';

describe('heldUnreadOf', () => {
  it('counts those a removal says it could not read, beside those a record that stays holds', () => {
    expect(heldUnreadOf({ keptDependents: 200, heldBy: ['Contact'], heldUnread: 199 })).toBe(199);
    expect(heldUnreadOf({ keptDependents: 2, heldBy: ['Contact'] })).toBe(0);
  });

  it('counts every record kept that nothing is named to hold, as a removal made before counts them', () => {
    expect(heldUnreadOf({ keptDependents: 3, heldBy: [] })).toBe(3);
    expect(heldUnreadOf({ keptDependents: 3 })).toBe(3);
  });

  it('counts none where none is kept, and never more than are', () => {
    expect(heldUnreadOf({})).toBe(0);
    expect(heldUnreadOf({ keptDependents: 0, heldBy: [], heldUnread: 2 })).toBe(0);
    expect(heldUnreadOf({ keptDependents: 1, heldBy: [], heldUnread: 2 })).toBe(1);
  });
});
