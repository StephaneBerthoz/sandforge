import { describe, expect, it } from 'vitest';

import { otherPartsHoldWords } from './otherPartsHold.js';

describe('otherPartsHoldWords', () => {
  it('says how many records the other parts hold, and where they are removed', () => {
    expect(
      otherPartsHoldWords([
        { objectApiName: 'Contact', count: 180 },
        { objectApiName: 'Account', count: 1 },
      ]),
    ).toBe(
      ' It went in parts, one taking up or retrying another, and the others still hold ' +
        '181 record(s) in the org: delete them from the part that wrote them, on its own line in the history.',
    );
  });

  it('says nothing when they hold none', () => {
    expect(otherPartsHoldWords([])).toBe('');
  });
});
