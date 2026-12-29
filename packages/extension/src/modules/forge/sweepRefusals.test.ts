import { describe, expect, it } from 'vitest';

import { sweepRefusalOf } from './sweepRefusals.js';

describe('sweepRefusalOf', () => {
  it('says the reasons in their order, and keeps each with what it names', () => {
    const reasons = [
      { code: 'handWork', objects: [{ objectApiName: 'Asset', count: 2 }] },
      { code: 'otherRuns', runs: 1 },
      { code: 'otherMachines' },
    ] as const;

    const said = sweepRefusalOf(
      { ...reasons[0], objects: [...reasons[0].objects] },
      reasons[1],
      reasons[2],
    );

    expect(said.refusalReasons).toEqual(reasons);
    expect(said.refusal).toMatch(
      /^The run's user created records .*\(Asset: 2\): hand work, likely.* Another run of this machine wrote .* The runs of another machine, or of a CI, in the same window are not seen\.$/,
    );
  });

  it('says what a reason names, and what the org answered where it did', () => {
    expect(sweepRefusalOf({ code: 'otherRuns', runs: 3 }).refusal).toMatch(/^3 other runs of this/);
    expect(sweepRefusalOf({ code: 'severalUsers', users: 2 }).refusal).toContain(
      'created by 2 different users',
    );
    expect(sweepRefusalOf({ code: 'userUnread', said: 'QUERY_TIMEOUT' }).refusal).toBe(
      'The user the run wrote as could not be read (QUERY_TIMEOUT): nothing is swept.',
    );
    expect(sweepRefusalOf({ code: 'userGone' }).refusal).toMatch(/bin to tell it\. Nothing is/);
    expect(sweepRefusalOf({ code: 'userGone', said: 'NO_ACCESS' }).refusal).toMatch(
      /bin to tell it \(NO_ACCESS\)\. Nothing is/,
    );
    expect(sweepRefusalOf({ code: 'guardBlocked', said: 'a production org' }).refusal).toBe(
      'Operation blocked by Production Guard: a production org',
    );
  });
});
