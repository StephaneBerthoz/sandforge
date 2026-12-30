import { describe, expect, it } from 'vitest';
import { BrokenDeletes, brokenDeletesOf } from './brokenDeletes.js';

const A = '001000000000001AAA';
const B = '001000000000002AAA';
const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const unreachable = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const refused = Object.assign(new Error('no access'), {
  errorCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
});

describe('the deletes of a pass the network broke', () => {
  it('keeps when the first send of a record went, and whether the org may have had one', () => {
    const broken = new BrokenDeletes();
    broken.broke([A], 1_000, unreachable);
    expect(broken.before([A.slice(0, 15), B])).toEqual({ firstSentAt: 1_000, answerLost: false });
    broken.broke([A, B], 5_000, lost);
    expect(broken.before([A])).toEqual({ firstSentAt: 1_000, answerLost: true });
    expect(broken.before([B])).toEqual({ firstSentAt: 5_000, answerLost: true });
  });

  it('keeps nothing of a delete the org refused, nor of one it answered since', () => {
    const broken = new BrokenDeletes();
    broken.broke([A], 1_000, refused);
    expect(broken.has(A)).toBe(false);
    broken.broke([A], 2_000, lost);
    broken.answered([A], 3_000);
    expect(broken.before([A])).toBeUndefined();
  });

  it('says from when the pass went on: from the next call the org answered, or at once for a job', () => {
    const broken = new BrokenDeletes();
    broken.broke([A], 1_000, lost);
    broken.answered([B], 4_000);
    broken.answered([B], 6_000);
    expect(broken.before([A])).toMatchObject({ wentOnAt: 4_000 });
    broken.broke([B], 7_000, lost, true);
    expect(broken.before([B])).toMatchObject({ firstSentAt: 7_000, wentOnAt: 4_000 });
    const job = new BrokenDeletes();
    job.broke([B], 7_000, lost, true);
    expect(job.before([B])).toMatchObject({ firstSentAt: 7_000, wentOnAt: 7_000 });
  });

  it('keeps from its first send one the org deleted nothing of, until it answers for it', () => {
    const broken = new BrokenDeletes();
    broken.held([A], 1_000);
    expect(broken.before([A])).toEqual({ firstSentAt: 1_000, answerLost: false, wentOnAt: 1_000 });
    broken.broke([B], 2_000, lost);
    broken.held([A, B], 5_000);
    expect(broken.before([A])).toMatchObject({ firstSentAt: 1_000, answerLost: false });
    expect(broken.before([B])).toMatchObject({ firstSentAt: 2_000, answerLost: true });
    broken.answered([A], 6_000);
    expect(broken.has(A)).toBe(false);
  });

  it('is of one org, whoever deletes through it', () => {
    const org = {};
    brokenDeletesOf(org).broke([A], 1_000, lost);
    expect(brokenDeletesOf(org).has(A)).toBe(true);
    expect(brokenDeletesOf({}).has(A)).toBe(false);
  });
});
