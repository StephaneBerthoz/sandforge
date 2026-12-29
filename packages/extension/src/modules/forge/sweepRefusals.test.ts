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

  it('calls hand work nothing the run may have written itself, in a call no answer came for', () => {
    expect(
      sweepRefusalOf({
        code: 'handWork',
        objects: [{ objectApiName: 'Lead', count: 25, ofCalls: 25 }],
      }).refusal,
    ).toBe(
      "The run's user created records in the run's window tied to nothing of the run, on objects " +
        "people make by hand (Lead: 25 (at most 25 of them the run's own)): hand work, or what " +
        'the run wrote in a call no answer came for. They are left, and so is everything tied to ' +
        'nothing: nothing in the org tells one from the other.',
    );
  });

  it('says what a reason names, and what the org answered where it did', () => {
    expect(sweepRefusalOf({ code: 'otherRuns', runs: 3 }).refusal).toMatch(/^3 other runs of this/);
    expect(sweepRefusalOf({ code: 'severalUsers', users: 2 }).refusal).toContain(
      'created by 2 different users',
    );
    expect(sweepRefusalOf({ code: 'userUnread', said: 'QUERY_TIMEOUT' }).refusal).toBe(
      'The user the run wrote as could not be read (QUERY_TIMEOUT): the sweep deletes nothing.',
    );
    expect(sweepRefusalOf({ code: 'userGone' }).refusal).toMatch(
      /bin to tell it\. The sweep deletes nothing\./,
    );
    expect(sweepRefusalOf({ code: 'userGone', said: 'NO_ACCESS' }).refusal).toMatch(
      /bin to tell it \(NO_ACCESS\)\. The sweep deletes nothing\./,
    );
    expect(sweepRefusalOf({ code: 'guardBlocked', said: 'a production org' }).refusal).toBe(
      'Operation blocked by Production Guard: a production org',
    );
  });

  it('names a run beside it that never said it ended, up to when it counts, and what to do', () => {
    const killed = {
      action: 'backup_restore',
      begunAt: '2026-12-29T13:21:04.000Z',
      countedTo: '2026-12-29T13:56:03.000Z',
      stopped: true as const,
    };
    const writing = {
      action: 'anonymize_execute',
      begunAt: '2026-12-29T13:21:04.000Z',
      countedTo: '2026-12-30T13:21:04.000Z',
    };
    expect(
      sweepRefusalOf({ code: 'otherRuns', runs: 2, unended: [killed, writing] }).refusal,
    ).toMatch(
      new RegExp(
        'and is left\\. A restore begun at 2026-12-29 13:21 UTC was stopped before it said it had ' +
          'ended: it counts up to 2026-12-29 13:56 UTC, when it may still have written\\. ' +
          'A masking begun at 2026-12-29 13:21 UTC has not said it ended: it may write still, and ' +
          'counts up to 2026-12-30 13:21 UTC at most\\. ' +
          'Delete by hand, of what is left, what is this run’s\\.$',
      ),
    );
    expect(sweepRefusalOf({ code: 'lateOfAnotherRun', unended: [killed] }).refusal).toMatch(
      /made of it\. A restore begun at 2026-12-29 13:21 UTC was stopped .* still have written\.$/,
    );
    // Killed at 13:21, and rewound again two minutes later.
    const finished = {
      ...killed,
      action: 'checkpoint_rewind',
      finishedAt: '2026-12-29T13:23:40.000Z',
    };
    expect(sweepRefusalOf({ code: 'otherRuns', runs: 2, unended: [finished] }).refusal).toContain(
      ' A rewind begun at 2026-12-29 13:21 UTC was stopped part way, and a later one finished it ' +
        'at 2026-12-29 13:23 UTC: it counts up to 2026-12-29 13:56 UTC, when its last call may ' +
        'still have written. ',
    );
    // Of a version that writes an action this one has no words for.
    expect(
      sweepRefusalOf({ code: 'otherRuns', runs: 1, unended: [{ ...killed, action: 'org_fill' }] })
        .refusal,
    ).toContain('A run (org_fill) begun at');
  });
});
