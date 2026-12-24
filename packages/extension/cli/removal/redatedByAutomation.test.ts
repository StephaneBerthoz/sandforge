import { describe, expect, it } from 'vitest';
import { namedIn, redatedByAutomationLines, redatedInAll } from './redatedByAutomation.js';

const INTEGRATION = '005000000000003AAA';
const JOB = '005000000000004AAA';

describe('what a removal says of the records it takes for the target’s automation', () => {
  it('names who last changed them, by Id where the org did not say who that is', () => {
    const named = namedIn({ [INTEGRATION]: 'Data Integration' });

    expect(redatedByAutomationLines({ count: 4, users: [INTEGRATION, JOB] }, named)).toEqual([
      expect.stringMatching(
        /^ {6}4 last changed as the run wrote by Data Integration, 005000000000004AAA, who changed nearly all it wrote/,
      ),
    ]);
    expect(namedIn(undefined)(JOB)).toBe(JOB);
  });

  it('says nothing of an object it takes none of so', () => {
    expect(redatedByAutomationLines(undefined)).toEqual([]);
    expect(redatedByAutomationLines({ count: 0, users: [] })).toEqual([]);
  });

  it('adds up the classes of a sweep, a user of two of them named once', () => {
    expect(
      redatedInAll([
        { count: 2, users: [INTEGRATION] },
        undefined,
        { count: 3, users: [INTEGRATION, JOB] },
      ]),
    ).toEqual({ count: 5, users: [INTEGRATION, JOB] });
    expect(redatedInAll([undefined])).toBeUndefined();
  });
});
