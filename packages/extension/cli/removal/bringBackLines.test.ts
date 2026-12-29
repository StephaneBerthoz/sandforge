import { describe, expect, it } from 'vitest';
import { bringBackCounts, bringBackLines } from './bringBackLines.js';

const ids = ['500000000000001AAA', '500000000000002AAA', '500000000000003AAA'];

describe('bringBackCounts', () => {
  it('leaves what Salesforce brings back no more out of the most a removal brings back', () => {
    expect(
      bringBackCounts([
        { objectApiName: 'Case', ids, notComingBack: 2 },
        { objectApiName: 'Account', ids },
      ]),
    ).toEqual([
      { objectApiName: 'Case', upTo: 1, notComingBack: 2 },
      { objectApiName: 'Account', upTo: 3 },
    ]);
  });
});

describe('bringBackLines', () => {
  it('says each count on its own line, and none of a count of nothing', () => {
    const lost =
      'the run deleted that Salesforce brings back no more, deleted before a record they hang ' +
      'from or name';

    expect(
      bringBackLines(
        [
          { objectApiName: 'Case', upTo: 1, notComingBack: 2 },
          { objectApiName: 'Contact', upTo: 0, notComingBack: 1 },
          { objectApiName: 'Account', upTo: 3 },
        ],
        (upTo) => `up to ${upTo} to bring back`,
      ),
    ).toEqual([
      '  Case: up to 1 to bring back',
      `  Case: 2 ${lost}`,
      `  Contact: 1 ${lost}`,
      '  Account: up to 3 to bring back',
    ]);
  });
});
