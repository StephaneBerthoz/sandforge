import { describe, expect, it } from 'vitest';
import { redatedInAll } from './redated-by-automation.js';

const INTEGRATION = '005000000000003AAA';
const JOB = '005000000000004AAA';

describe('redatedInAll', () => {
  it('adds up the counts, a user of two of them named once', () => {
    expect(
      redatedInAll([
        { count: 2, users: [INTEGRATION] },
        undefined,
        { count: 3, users: [INTEGRATION, JOB], afterRun: 1 },
        { count: 1, users: [JOB], afterRun: 1 },
      ]),
    ).toEqual({ count: 6, users: [INTEGRATION, JOB], afterRun: 2 });
  });

  it('says none were changed after the run where no count does, and nothing of no count', () => {
    expect(redatedInAll([{ count: 2, users: [JOB] }])).toEqual({ count: 2, users: [JOB] });
    expect(redatedInAll([undefined])).toBeUndefined();
    expect(redatedInAll([])).toBeUndefined();
  });
});
