import { describe, expect, it } from 'vitest';
import {
  EMAIL_LOOKUPS_HELD_ONLY,
  leftOutUnlessHeld,
  takesLookupsUnchecked,
} from './lookupsTaken.js';

describe('leftOutUnlessHeld', () => {
  it('holds back the lookups of an email the target does not check: its task first', () => {
    expect(EMAIL_LOOKUPS_HELD_ONLY[0]).toBe('ActivityId');
    for (const field of EMAIL_LOOKUPS_HELD_ONLY) {
      expect(leftOutUnlessHeld('EmailMessage', field)).toBe(true);
    }
  });

  it('leaves to the target what it checks: the case of an email, the lookups of other objects', () => {
    expect(leftOutUnlessHeld('EmailMessage', 'ParentId')).toBe(false);
    expect(leftOutUnlessHeld('Task', 'WhatId')).toBe(false);
    expect(takesLookupsUnchecked('Case')).toBe(false);
  });
});
