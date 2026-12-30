import { describe, expect, it } from 'vitest';
import { cloneCallWords, isCloneCall } from './cloneOpenCall.js';

const call = { objectApiName: 'Account', rows: 200, at: '2026-12-02T09:01:30.000Z' };

describe('cloneOpenCall', () => {
  it('tells a clone that stopped during a call from any other row', () => {
    expect(isCloneCall({ module: 'forge', inFlightCall: call })).toBe(true);
    expect(isCloneCall({ module: 'forge' })).toBe(false);
    expect(isCloneCall({ module: 'seed', inFlightCall: call })).toBe(false);
  });

  it('says the call, when it went, and that the removal looks for its rows, never a sweep', () => {
    const words = cloneCallWords(call);
    expect(words).toContain('stopped during a call of 200 Account row(s), 2026-12-02 09:01 UTC');
    expect(words).toContain('its removal looks for those rows in the org first');
    expect(words).not.toContain('--sweep');
  });
});
