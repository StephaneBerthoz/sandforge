import { describe, expect, it } from 'vitest';
import { MAY_HAVE_BEEN_WRITTEN, mayHaveBeenWrittenWords } from './brokenCall.js';

describe('mayHaveBeenWrittenWords', () => {
  it('says what the call threw, then that the org may hold the record', () => {
    const words = mayHaveBeenWrittenWords('request to the org failed, reason: ECONNRESET');

    expect(words).toBe(`request to the org failed, reason: ECONNRESET — ${MAY_HAVE_BEEN_WRITTEN}`);
    expect(words.endsWith(MAY_HAVE_BEEN_WRITTEN)).toBe(true);
  });
});
