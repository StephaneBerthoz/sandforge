import { describe, expect, it } from 'vitest';
import { leftOutUnlessHeld, takesLookupsUnchecked } from './lookupsTaken.js';

describe('leftOutUnlessHeld', () => {
  it('holds back the lookups of an email the target does not check: its task first', () => {
    expect(leftOutUnlessHeld('EmailMessage', 'ActivityId')).toBe(true);
    expect(leftOutUnlessHeld('EmailMessage', 'ReplyToEmailMessageId')).toBe(true);
    expect(leftOutUnlessHeld('EmailMessage', 'RelatedToId')).toBe(true);
  });

  it('leaves to the target what it checks: the case of an email, the lookups of other objects', () => {
    expect(leftOutUnlessHeld('EmailMessage', 'ParentId')).toBe(false);
    expect(leftOutUnlessHeld('Task', 'WhatId')).toBe(false);
    expect(takesLookupsUnchecked('Case')).toBe(false);
  });
});
