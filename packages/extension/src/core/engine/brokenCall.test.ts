import { describe, expect, it } from 'vitest';
import {
  MAY_HAVE_BEEN_DONE,
  MAY_HAVE_BEEN_WRITTEN,
  mayHaveBeenWrittenWords,
  mayHaveWrittenOf,
  neverAnswered,
} from './brokenCall.js';

describe('mayHaveBeenWrittenWords', () => {
  it('says what the call threw, then that the org may hold the record', () => {
    const words = mayHaveBeenWrittenWords('request to the org failed, reason: ECONNRESET');

    expect(words).toBe(`request to the org failed, reason: ECONNRESET — ${MAY_HAVE_BEEN_WRITTEN}`);
    expect(words.endsWith(MAY_HAVE_BEEN_WRITTEN)).toBe(true);
  });

  it('never says of an update or a delete that it is not sent again, and says to run it again', () => {
    const words = mayHaveBeenWrittenWords('socket hang up', true);

    expect(words).toBe(`socket hang up — ${MAY_HAVE_BEEN_DONE}`);
    expect(words).not.toContain('never sent again');
    expect(words).toContain('Run this again once the org answers');
    expect([words, mayHaveBeenWrittenWords('socket hang up')].every(neverAnswered)).toBe(true);
    expect(neverAnswered('FIELD_CUSTOM_VALIDATION_EXCEPTION: Name is required')).toBe(false);
  });
});

describe('mayHaveWrittenOf', () => {
  it('says so of a run one call of which was never answered, and nothing of any other', () => {
    const refused = ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Name is required'];

    expect(mayHaveWrittenOf([refused, [mayHaveBeenWrittenWords('socket hang up')]])).toEqual({
      mayHaveWritten: true,
    });
    expect(mayHaveWrittenOf([refused, []])).toEqual({});
  });
});
