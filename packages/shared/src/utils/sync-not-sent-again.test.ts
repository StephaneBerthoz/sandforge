import { describe, expect, it } from 'vitest';
import { syncNotSentAgainLine, syncRefusedForGood } from './sync-not-sent-again.js';

const refusal = 'INVALID_CROSS_REFERENCE_KEY: invalid cross reference id';

describe('syncRefusedForGood', () => {
  it('leaves out of the failures the records a stop kept from their second try', () => {
    expect(syncRefusedForGood({ failed: 7, notSentAgain: { records: 6, refusal } })).toBe(1);
    expect(syncRefusedForGood({ failed: 7 })).toBe(7);
  });

  it('never answers less than none', () => {
    expect(syncRefusedForGood({ failed: 0, notSentAgain: { records: 2, refusal } })).toBe(0);
  });
});

describe('syncNotSentAgainLine', () => {
  it('gives the way out: run it again, with nothing to change', () => {
    expect(syncNotSentAgainLine({ records: 6, refusal })).toBe(
      `6 record(s) not sent again: the target refused them as first sent (${refusal}), and the ` +
        'run was stopped before it sent them again without what was refused. Run it again: ' +
        'nothing is to change first.',
    );
  });
});
