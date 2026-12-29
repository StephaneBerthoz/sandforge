import { describe, expect, it } from 'vitest';

import { earlierCopiesLines, earlierCopiesWords } from './earlierRunCopies.js';

describe('the records an earlier run copied, read past by a run that anonymizes', () => {
  it('are said not anonymized, with the condition and what to do, in the number they are', () => {
    expect(earlierCopiesLines(2, true)).toEqual([
      '2 already copied by an earlier run of this configuration, left as they are',
      "not anonymized by this run: if that earlier run did not anonymize, they keep the source's " +
        'personal data, and if it ran in SandForge 1.95 or earlier, what a name such as an ' +
        "opportunity's holds of it; delete what that run created and run this again, or mask " +
        'them in the target with Data operations',
    ]);
    expect(earlierCopiesLines(1, true)).toEqual([
      '1 already copied by an earlier run of this configuration, left as they are',
      "not anonymized by this run: if that earlier run did not anonymize, it keeps the source's " +
        'personal data, and if it ran in SandForge 1.95 or earlier, what a name such as an ' +
        "opportunity's holds of it; delete what that run created and run this again, or mask " +
        'it in the target with Data operations',
    ]);
  });

  it('are counted over every object in the line of a step', () => {
    const objects = [{ alreadyCopied: 2 }, {}, { alreadyCopied: 1 }];
    expect(earlierCopiesWords({}, 'everything', objects)).toMatch(
      /^; 3 records an earlier run copied left as they are, not anonymized by this run: /,
    );
    expect(earlierCopiesWords({ anonymize: true }, 'standard', [{ alreadyCopied: 1 }])).toMatch(
      /^; 1 record an earlier run copied left as it is, not anonymized by this run: /,
    );
  });

  it('are not spoken of when the run anonymizes nothing, or read past none', () => {
    expect(earlierCopiesLines(2, false)).toEqual([
      '2 already copied by an earlier run of this configuration, left as they are',
    ]);
    expect(earlierCopiesLines(undefined, true)).toEqual([]);
    expect(earlierCopiesWords({}, 'standard', [{ alreadyCopied: 2 }])).toBe('');
    expect(earlierCopiesWords({ anonymize: false }, 'everything', [{ alreadyCopied: 2 }])).toBe('');
    expect(earlierCopiesWords({}, 'everything', [{}])).toBe('');
  });
});
