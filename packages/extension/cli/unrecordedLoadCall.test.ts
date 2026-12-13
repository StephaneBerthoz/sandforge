import { describe, expect, it } from 'vitest';
import { isUnrecordedLoadCall, unrecordedLoadCallWords } from './unrecordedLoadCall.js';

describe('a Frozen load killed during its first call', () => {
  it('is told by a Frozen row with no end, never by a load that named a record or another module', () => {
    expect(isUnrecordedLoadCall({ module: 'frozen' })).toBe(true);
    expect(isUnrecordedLoadCall({ module: 'frozen', endedAt: '2026-12-01T10:05:00.000Z' })).toBe(
      false,
    );
    expect(isUnrecordedLoadCall({ module: 'seed' })).toBe(false);
  });

  it('says that nothing reads the call, where to look, and what ends its naming, never --sweep-list', () => {
    const words = unrecordedLoadCallWords({
      rows: 150,
      objectApiName: 'Contact',
      at: '2026-12-01T10:02:00.000Z',
    });

    expect(words).toBe(
      'stopped during a call of 150 Contact row(s), 2026-12-01 10:02, before it named a record ' +
        'it created: what the org took of it is named nowhere, and no removal or sweep reads ' +
        "it; look for it among the Contact records the load's user created from then, and once " +
        'that is done, delete the journal that names the call, which remove --preview names',
    );
    expect(words).not.toContain('--sweep-list');
  });
});
