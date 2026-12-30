import { describe, expect, it } from 'vitest';
import { runNoteWords } from './run-notes.js';
import { STANDARD_PRICES_UNREAD } from './standard-price-notes.js';
import { syncNoteWords } from './sync-notes.js';

describe('why a price goes in at its own amount', () => {
  const said =
    'The standard prices the target holds could not be read, so a price that uses one ' +
    '(UseStandardPrice) goes at its own amount, which the target refuses where its standard ' +
    'price has another. INSUFFICIENT_ACCESS';
  const [key] = STANDARD_PRICES_UNREAD.keys;
  const words = [{ key, params: { why: 'INSUFFICIENT_ACCESS' } }];

  it('is told by the same key in a result and in a note of a Sync', () => {
    expect(STANDARD_PRICES_UNREAD.keys).toEqual(['runResults.prices.standardUnread']);
    expect(runNoteWords(said)).toEqual({ before: '', words, after: '' });
    expect(syncNoteWords(said)).toEqual(words);
  });
});
