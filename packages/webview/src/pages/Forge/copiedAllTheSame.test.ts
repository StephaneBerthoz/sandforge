import { describe, it, expect } from 'vitest';

import { copiedAllTheSame } from './copiedAllTheSame';

describe('copiedAllTheSame', () => {
  const t = ((key: string) => key) as unknown as Parameters<typeof copiedAllTheSame>[0];

  it('says what a run that anonymizes copies all the same by its mode, and nothing of one that does not', () => {
    expect(copiedAllTheSame(t, { anonymizePII: true })).toBe('forgeRun.personalLeft.standard');
    expect(copiedAllTheSame(t, { anonymizePII: true, anonymizationMode: 'everything' })).toBe(
      'forgeRun.personalLeft.everything',
    );
    for (const run of [
      { anonymizePII: false },
      { anonymizePII: false, anonymizationMode: 'everything' as const },
      null,
    ]) {
      expect(copiedAllTheSame(t, run)).toBeUndefined();
    }
  });
});
