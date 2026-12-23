import { describe, expect, it } from 'vitest';
import { mayKeepEarlierAnonymization } from './sync-conflicts.js';

describe('mayKeepEarlierAnonymization', () => {
  it.each(['anonymization_changed', 'anonymization_rule_changed'] as const)(
    'is true of a read made whole for %s, under a strategy that keeps the target’s value',
    (reason) => {
      expect(mayKeepEarlierAnonymization({ reason }, 'target_wins')).toBe(true);
      expect(mayKeepEarlierAnonymization({ reason }, 'newest_wins')).toBe(true);
      expect(mayKeepEarlierAnonymization({ reason }, 'merge')).toBe(false);
      expect(mayKeepEarlierAnonymization({ reason }, 'source_wins')).toBe(false);
    },
  );

  it('is true whatever reason of the whole read comes first, once the anonymization changed too', () => {
    for (const reason of ['target_refreshed', 'scope_changed', 'no_modstamp'] as const) {
      const delta = { reason, otherReasons: ['anonymization_rule_changed' as const] };
      expect(mayKeepEarlierAnonymization(delta, 'target_wins')).toBe(true);
      expect(mayKeepEarlierAnonymization(delta, 'source_wins')).toBe(false);
    }
    expect(
      mayKeepEarlierAnonymization(
        { reason: 'target_refreshed', otherReasons: ['scope_changed'] },
        'target_wins',
      ),
    ).toBe(false);
  });

  it('is false of any other read', () => {
    expect(mayKeepEarlierAnonymization({ reason: 'scope_changed' }, 'target_wins')).toBe(false);
    expect(mayKeepEarlierAnonymization({}, 'target_wins')).toBe(false);
    expect(mayKeepEarlierAnonymization(undefined, 'target_wins')).toBe(false);
  });
});
