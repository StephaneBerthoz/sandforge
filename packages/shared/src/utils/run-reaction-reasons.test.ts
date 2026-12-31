import { describe, expect, it } from 'vitest';
import { runReactionReasonKeys, runReactionReasonWords } from './run-reaction-reasons.js';

describe('runReactionReasonWords', () => {
  it('says a count cut at its limit, whichever read of it was, by one key and the limit', () => {
    const cut = { key: 'runReaction.reason.cut', params: { number: 200 } };
    expect(runReactionReasonWords('cut at its budget of 200 requests')).toEqual(cut);
    expect(runReactionReasonWords('the read stopped at its limit of 200 requests')).toEqual(cut);
  });

  it('keeps what the org said as the org said it', () => {
    expect(
      runReactionReasonWords("the run's window could not be read (INVALID_TYPE: no (such) object)"),
    ).toEqual({
      key: 'runReaction.reason.window',
      params: { why: 'INVALID_TYPE: no (such) object' },
    });
  });

  it('tells the file that kept the ids apart from an answer of the org', () => {
    expect(
      runReactionReasonWords(
        "the run's window could not be read (the file of this machine that kept the ids of its " +
          'records is gone)',
      ),
    ).toEqual({ key: 'runReaction.reason.idsGone', params: {} });
  });

  it('gives what the count would have cost and what the org has left, each a number', () => {
    expect(
      runReactionReasonWords(
        'its 200 requests would have taken the run past what the org has left today: the org has ' +
          '150 requests left today',
      ),
    ).toEqual({ key: 'runReaction.reason.apiBudget', params: { max: 200, number: 150 } });
  });

  it('knows nothing of a sentence it does not hold', () => {
    expect(runReactionReasonWords('INSUFFICIENT_ACCESS')).toBeUndefined();
  });

  it('names each key once', () => {
    const keys = runReactionReasonKeys();
    expect(new Set(keys).size).toBe(keys.length);
  });
});
