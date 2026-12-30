import { describe, expect, it } from 'vitest';
import {
  CHANGED_SINCE_SENT,
  leftAsChanged,
  MAY_BE_WRITTEN_THEN_CHANGED,
  mayHoldWhatWasSent,
} from './changedSinceSent.js';

describe('leftAsChanged', () => {
  it('tells a record left as someone changed it, of an update whose answer was lost too', () => {
    for (const code of [CHANGED_SINCE_SENT, MAY_BE_WRITTEN_THEN_CHANGED]) {
      expect(leftAsChanged([{ statusCode: code }])).toBe(true);
      expect(leftAsChanged({ errorCode: code })).toBe(true);
      expect(leftAsChanged(['DELETE_FAILED: no', `${code}: it was not deleted`])).toBe(true);
    }
  });

  it('tells nothing of a row refused for anything else, nor of none', () => {
    for (const errors of [undefined, null, [], [{}], ['DELETE_FAILED: it has cases']]) {
      expect(leftAsChanged(errors)).toBe(false);
    }
  });
});

describe('mayHoldWhatWasSent', () => {
  it('tells it from the code of an error, under each name one has, or from its words', () => {
    for (const name of ['statusCode', 'errorCode', 'code']) {
      expect(mayHoldWhatWasSent([{ [name]: MAY_BE_WRITTEN_THEN_CHANGED }])).toBe(true);
      expect(mayHoldWhatWasSent({ [name]: MAY_BE_WRITTEN_THEN_CHANGED })).toBe(true);
      expect(mayHoldWhatWasSent([{ [name]: CHANGED_SINCE_SENT }])).toBe(false);
    }
    expect(mayHoldWhatWasSent([`${MAY_BE_WRITTEN_THEN_CHANGED}: the answer was lost`])).toBe(true);
  });

  it('tells nothing of a row refused for anything else, nor of none', () => {
    for (const errors of [undefined, null, [], [{}], [undefined], ['ENTITY_IS_DELETED']]) {
      expect(mayHoldWhatWasSent(errors)).toBe(false);
    }
  });
});
