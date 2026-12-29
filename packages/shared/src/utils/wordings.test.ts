import { describe, it, expect } from 'vitest';
import { partsIn, wording, wordsIn, type WordingLists } from './wordings.js';

const LISTS: WordingLists = {
  why: [wording('why.gone', '{{field}} is gone'), wording('why.hidden', '{{field}} is hidden')],
};
const WORDINGS = [
  wording('left', '{{count}} record[|s] left: {{why:why}}.'),
  wording('read', 'Reading {{apiName}}'),
  wording(['refused', 'answer'], 'The org refused it ({{refusal}}).'),
];

describe('wordsIn', () => {
  it('tells a text sentence by sentence, a count as a number and a list item by item', () => {
    expect(
      wordsIn('2 records left: Name is gone; Fax is hidden. Reading Case', WORDINGS, LISTS),
    ).toEqual([
      {
        key: 'left',
        params: {
          count: 2,
          why: [
            { key: 'why.gone', params: { field: 'Name' } },
            { key: 'why.hidden', params: { field: 'Fax' } },
          ],
        },
      },
      { key: 'read', params: { apiName: 'Case' } },
    ]);
  });

  it('says a wording of two sentences by both, each with what the wording holds', () => {
    expect(wordsIn('The org refused it (a flow (Close_Case) failed).', WORDINGS, LISTS)).toEqual([
      { key: 'refused', params: { refusal: 'a flow (Close_Case) failed' } },
      { key: 'answer', params: { refusal: 'a flow (Close_Case) failed' } },
    ]);
  });

  it('tells two items of a list apart, whatever the words of the org each holds', () => {
    const lists: WordingLists = { jobs: [wording('unread', '{{apiName}} not read ({{why}})')] };
    const jobs = (text: string) =>
      wordsIn(`It waits: ${text}.`, [wording('waits', 'It waits: {{jobs:jobs}}.')], lists)?.[0]
        .params.jobs;
    expect(jobs('Lead not read (hang up); Case not read (reset; read)')).toEqual([
      { key: 'unread', params: { apiName: 'Lead', why: 'hang up' } },
      { key: 'unread', params: { apiName: 'Case', why: 'reset; read' } },
    ]);
  });

  it('knows nothing of a text when one part of it is not known', () => {
    for (const text of [
      '2 records left: Name is late.',
      'Reading Case Writing Case',
      'Reading the records of Case',
      'some records left: Name is gone.',
    ]) {
      expect(wordsIn(text, WORDINGS, LISTS), text).toBeUndefined();
    }
  });
});

describe('partsIn', () => {
  const PARTS = [
    wording('failed', '{{number}} failed'),
    wording('needs', 'needs {{apiNames}}'),
    wording('left', 'left out of this run'),
  ];

  it('tells a line part by part, whatever sets one apart from the next', () => {
    expect(
      partsIn(': 1,200 failed (needs Account, Contact, left out of this run). ', PARTS),
    ).toEqual({
      parts: [
        { key: 'failed', params: { number: '1,200' } },
        { key: 'needs', params: { apiNames: 'Account, Contact' } },
        { key: 'left', params: {} },
      ],
    });
  });

  it('gives as it was written what follows the last part it knows', () => {
    expect(partsIn('3 failed — a flow (Close_Case) failed', PARTS)).toEqual({
      parts: [{ key: 'failed', params: { number: '3' } }],
      asWritten: 'a flow (Close_Case) failed',
    });
    // The bracket a part before it opened is not the end of what is left.
    expect(partsIn('(left out of this run: Name is gone)', PARTS).asWritten).toBe('Name is gone');
  });

  it('knows no part in words that only begin as one', () => {
    expect(partsIn('3 failed on Account', PARTS)).toEqual({
      parts: [],
      asWritten: '3 failed on Account',
    });
    expect(partsIn('', PARTS)).toEqual({ parts: [] });
  });
});
