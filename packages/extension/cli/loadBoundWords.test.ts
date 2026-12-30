import { describe, expect, it } from 'vitest';

import { loadRecordsRefusal } from '../src/modules/frozendataset/FrozenDatasetLoader.js';
import { loadPastItsBound, pastItsBoundOf, replayPastItsBound } from './loadBoundWords.js';

const TOO_MANY = loadRecordsRefusal(1200, 900) ?? '';
const count = (records: number): string => records.toLocaleString('en-US');

describe('the words of a load refused for its count', () => {
  it('read the loader’s own numbers, and keep a count before it only when it was lower', () => {
    expect(pastItsBoundOf(TOO_MANY)).toEqual({ records: 1200, bound: 900 });
    expect(pastItsBoundOf(TOO_MANY, 1200)).toEqual({ records: 1200, bound: 900 });
    expect(pastItsBoundOf(TOO_MANY, 850)).toEqual({
      records: 1200,
      bound: 900,
      countedBefore: 850,
    });
    expect(pastItsBoundOf('The load was cancelled.', 850)).toBeUndefined();
  });

  it('keep a load’s as the loader says it, unless its plan counted fewer: then it changed since', () => {
    expect(loadPastItsBound(TOO_MANY)).toBe(TOO_MANY);
    expect(loadPastItsBound(TOO_MANY, 1200)).toBe(TOO_MANY);
    expect(TOO_MANY).not.toMatch(/changed/);
    expect(loadPastItsBound(TOO_MANY, 900)).toBe(
      'This load would insert 1200 record(s), more than the 900 its plan counted: nothing was ' +
        'written. The dataset or the target changed since. Plan again.',
    );
  });

  it('say a replay’s in its own words, with a change only since a dry run that counted fewer', () => {
    expect(replayPastItsBound(TOO_MANY, 'DEV2', count)).toBe(
      'This replay would create 1,200 record(s), more than the 900 it may: nothing was written. ' +
        'Its dry run counts them per object: to create them all, give a bound that holds them ' +
        '(--max-records).',
    );
    expect(replayPastItsBound(TOO_MANY, 'DEV2', count, 900)).toBe(
      'This replay would create 1,200 record(s), more than the 900 its dry run counted: nothing ' +
        "was written. The checkpoint's records or DEV2 changed since: run its dry run again, and " +
        'replay with the count it gives (--max-records).',
    );
    expect(replayPastItsBound('The load was cancelled.', 'DEV2', count)).toBeUndefined();
  });
});
