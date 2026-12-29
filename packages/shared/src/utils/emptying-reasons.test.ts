import { describe, expect, it } from 'vitest';
import { emptyingReasonKeys, emptyingReasonWords } from './emptying-reasons.js';

describe('emptyingReasonWords', () => {
  it('gives the words of a reason SandForge wrote, and what they hold', () => {
    expect(emptyingReasonWords('The org gave no reason.')).toEqual({
      key: 'dataopsEmpty.said.noReason',
      params: {},
    });
    expect(
      emptyingReasonWords('Status set to Draft for the delete, then back to Activated.'),
    ).toEqual({
      key: 'dataopsEmpty.said.draftGivenBack',
      params: { draft: 'Draft', status: 'Activated' },
    });
    expect(
      emptyingReasonWords(
        'Status set to Draft for the delete, and left there: the org refused Activated back — ' +
          'FAILED_ACTIVATION: a rule\nof two lines',
      ),
    ).toEqual({
      key: 'dataopsEmpty.said.draftLeft',
      params: {
        draft: 'Draft',
        status: 'Activated',
        why: 'FAILED_ACTIVATION: a rule\nof two lines',
      },
    });
  });

  it('gives a number as one, and none for what a note of locks leaves out', () => {
    expect(
      emptyingReasonWords(
        'The org could not lock 1200 record(s) (UNABLE_TO_LOCK_ROW), each sent again up to 3 ' +
          'times, a wait before each: 1199 deleted, 1 still refused.',
      ),
    ).toEqual({
      key: 'dataopsEmpty.said.lockResent',
      params: { count: 1200, max: 3, deleted: 1199, gone: 0, refused: 1 },
    });
  });

  it("does not know the org's own words, nor a sentence it only begins", () => {
    for (const said of [
      'DELETE_FAILED: a Case still names it in AccountId',
      'The org gave no reason. Try again.',
      '',
    ]) {
      expect(emptyingReasonWords(said)).toBeUndefined();
    }
  });

  it('names each key once', () => {
    const keys = emptyingReasonKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => /^dataopsEmpty\.(?:said|options)\./.test(key))).toBe(true);
  });
});
