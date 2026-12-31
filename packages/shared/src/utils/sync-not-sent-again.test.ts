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
  const why =
    `6 record(s) not sent again: the target refused them as first sent (${refusal}), and the ` +
    'run was stopped before it sent them again without what was refused.';

  it('gives the way out: run it again, with nothing to change, where that copies nothing twice', () => {
    expect(syncNotSentAgainLine({ records: 6, refusal, runAgain: 'sets' })).toBe(
      `${why} Run it again: there is nothing to change first.`,
    );
  });

  it('says what settles first the call no answer came for, which refuses the same run', () => {
    expect(syncNotSentAgainLine({ records: 6, refusal, runAgain: 'setsOnceSettled' })).toBe(
      `${why} Run it again once the call no answer came for is settled: until then it is refused.`,
    );
  });

  it('asks to delete what the run created first, where the same run would copy it again', () => {
    expect(syncNotSentAgainLine({ records: 6, refusal, runAgain: 'copiesAgain' })).toBe(
      `${why} Run again, it would copy a second time what it created: delete that first, with ` +
        "--remove and this run's file, then run it again.",
    );
  });

  it('gives no advice where the run did not say what the same one does', () => {
    expect(syncNotSentAgainLine({ records: 6, refusal })).toBe(why);
  });
});
