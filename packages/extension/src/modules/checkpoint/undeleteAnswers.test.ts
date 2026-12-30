import { describe, expect, it } from 'vitest';

import { answeredBack, answeredNotInBin, answeredRefused } from './undeleteAnswers.js';

const NOT_IN_BIN = { statusCode: 'UNDELETE_FAILED', message: 'Entity is not in the recycle bin' };
const batch = ['A', 'B', 'C', 'D', 'E'];
const answer = [
  { success: true, errors: [] },
  { success: false, errors: [NOT_IN_BIN] },
  { success: false, errors: NOT_IN_BIN },
  { success: false, errors: ['insufficient access rights on object id'] },
  null,
];

describe('what the org answers an undelete', () => {
  it('tells what came back, what was refused, and of it what is no longer in the bin', () => {
    expect(answeredBack(answer, batch)).toEqual(['A']);
    expect(answeredRefused(answer, batch)).toEqual(['B', 'C', 'D']);
    expect(answeredNotInBin(answer, batch)).toEqual(['B', 'C']);
  });

  it('reads one answer alone, which the org gives for one record', () => {
    expect(answeredBack({ success: true }, ['A'])).toEqual(['A']);
    expect(
      answeredNotInBin({ success: false, errors: 'Entity is not in the recycle bin' }, ['A']),
    ).toEqual(['A']);
  });

  it('takes no missing answer for a refusal, nor for a record brought back', () => {
    expect(answeredRefused(undefined, batch)).toEqual([]);
    expect(answeredBack([{}], batch)).toEqual([]);
    expect(answeredNotInBin([{}], batch)).toEqual([]);
  });
});
