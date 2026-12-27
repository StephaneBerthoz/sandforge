import { describe, expect, it } from 'vitest';
import {
  KEPT_ONCE_CHANGED_AGAIN,
  keptOnceChangedAgain,
  namedIn,
  redatedByAutomationLines,
} from './redatedByAutomation.js';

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

  it('says apart from what was changed as the run wrote what was seconds after it, the run ended', () => {
    expect(redatedByAutomationLines({ count: 4, users: [INTEGRATION], afterRun: 1 })[0]).toMatch(
      /^ {6}4 last changed as the run wrote, or within 10 s of being created once it had ended, by 005000000000003AAA, who changed nearly all it wrote/,
    );
  });

  it('calls what wrote the records as the command does', () => {
    expect(redatedByAutomationLines({ count: 1, users: [JOB] }, undefined, 'load')[0]).toMatch(
      /^ {6}1 last changed as the load wrote by 005000000000004AAA/,
    );
  });

  it('says nothing of an object it takes none of so', () => {
    expect(redatedByAutomationLines(undefined)).toEqual([]);
    expect(redatedByAutomationLines({ count: 0, users: [] })).toEqual([]);
  });

  it('says what keeps one of them', () => {
    expect(KEPT_ONCE_CHANGED_AGAIN).toBe(
      "to keep a record read as the target's automation's, change any field of it before the " +
        'removal: a record changed since the run stays, whoever changed it',
    );
    // An undo takes back what a rewind wrote, in an org that is no copy's target.
    expect(keptOnceChangedAgain('rewind', 'undo')).toBe(
      "to keep a record read as the org's automation's, change any field of it before the " +
        'undo: a record changed since the rewind stays, whoever changed it',
    );
  });
});
