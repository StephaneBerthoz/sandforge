import { describe, expect, it } from 'vitest';
import { callOfRecord } from '../../src/modules/sync/unansweredCalls.js';
import { bringBackCounts, bringBackLines } from './bringBackLines.js';

const ids = ['500000000000001AAA', '500000000000002AAA', '500000000000003AAA'];

describe('bringBackCounts', () => {
  it('leaves what Salesforce brings back no more out of the most a removal brings back', () => {
    expect(
      bringBackCounts([
        { objectApiName: 'Case', ids, notComingBack: 2 },
        { objectApiName: 'Account', ids },
        { objectApiName: 'AccountContactRelation', ids, notComingBack: 1, madeAgain: 2 },
      ]),
    ).toEqual([
      { objectApiName: 'Case', upTo: 1, notComingBack: 2 },
      { objectApiName: 'Account', upTo: 3 },
      { objectApiName: 'AccountContactRelation', upTo: 0, notComingBack: 1, madeAgain: 2 },
    ]);
  });

  it('counts apart those of a call the org may still be running, with when to ask again', () => {
    const [first, second, third] = ids;
    const running = callOfRecord([
      {
        call: { objectApiName: 'Case', ids: [first, second], at: '2026-12-01T08:00:00Z' },
        retryAt: '2026-12-01T08:10:00Z',
        why: 'ask again from 2026-12-01T08:10:00Z',
      },
    ]);

    expect(
      bringBackCounts(
        [
          { objectApiName: 'Case', ids },
          { objectApiName: 'Account', ids: [third] },
        ],
        running,
      ),
    ).toEqual([
      { objectApiName: 'Case', upTo: 3, underway: 2, retryAt: '2026-12-01T08:10:00Z' },
      { objectApiName: 'Account', upTo: 1 },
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

  it('says those the removal makes again apart from those it brings back and those gone for good', () => {
    expect(
      bringBackLines(
        [{ objectApiName: 'AccountContactRelation', upTo: 1, notComingBack: 1, madeAgain: 2 }],
        (upTo) => `up to ${upTo} to bring back`,
      ),
    ).toEqual([
      '  AccountContactRelation: up to 1 to bring back',
      '  AccountContactRelation: 2 the run deleted that Salesforce brings back no more, to make ' +
        'again under new Ids with what the run kept of them',
      '  AccountContactRelation: 1 the run deleted that Salesforce brings back no more, deleted ' +
        'before a record they hang from or name',
    ]);
  });

  it('says under them what the org had deleted along with them, which comes back too', () => {
    const plan = [
      {
        objectApiName: 'Account',
        ids: ['001000000000001AAA'],
        along: [
          { objectApiName: 'Task', ids: ['00T000000000001AAA', '00T000000000002AAA'] },
          { objectApiName: 'AccountContactRelation', ids: ['07k000000000001AAA'] },
        ],
      },
    ];

    expect(bringBackLines(bringBackCounts(plan), (upTo) => `up to ${upTo} to bring back`)).toEqual([
      '  Account: up to 1 to bring back',
      '      with them comes back what the org had deleted along with them, whoever made it: ' +
        'Task: 2, AccountContactRelation: 1',
    ]);
  });

  it('says beside them those the org may still be deleting', () => {
    expect(
      bringBackLines(
        [{ objectApiName: 'Contact', upTo: 3, underway: 2 }],
        (upTo) => `up to ${upTo} to bring back`,
      ),
    ).toEqual([
      '  Contact: up to 3 to bring back; 2 the org may still be deleting, left for the next ' +
        'removal to bring back',
    ]);
  });
});
