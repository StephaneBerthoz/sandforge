import { describe, expect, it } from 'vitest';

import { otherPartsHold } from './otherPartsHold.js';

describe('otherPartsHold', () => {
  it('says how many records the other parts hold, and where they are removed', () => {
    expect(
      otherPartsHold([
        { objectApiName: 'Contact', count: 180 },
        { objectApiName: 'Account', count: 1 },
      ]),
    ).toEqual({
      words:
        ' It went in parts, one taking up or retrying another, and the others still hold ' +
        '181 record(s) in the org: delete them from the part that wrote them, on its own line in the history.',
      facts: { otherPartsHold: 181 },
    });
  });

  it('says nothing when they hold none', () => {
    expect(otherPartsHold([])).toEqual({ words: '', facts: {} });
  });
});
