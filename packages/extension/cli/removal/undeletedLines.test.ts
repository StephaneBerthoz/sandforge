import { describe, expect, it } from 'vitest';

import { undeletedLines } from './undeletedLines.js';

describe('undeletedLines', () => {
  it('says per object what the run deleted that was brought back, and what stays deleted', () => {
    expect(
      undeletedLines([
        {
          objectApiName: 'Contact',
          planned: 4,
          undeleted: 2,
          alreadyBack: 1,
          goneForGood: 1,
          refused: 0,
          reasons: [],
        },
      ]),
    ).toEqual([
      '  Contact: 2 of 4 the run deleted brought back from the recycle bin; 1 back in the org ' +
        'already, 1 no longer in the recycle bin, gone for good',
    ]);
  });
});
