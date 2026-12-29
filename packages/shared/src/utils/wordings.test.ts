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

  it('gives up at once on a long list it does not know the end of', () => {
    const lists = { jobs: [wording('job', '{{count}} job[|s] not read ({{why}})')] };
    const wordings = [wording('waits', 'Waits for {{jobs:jobs}}. Ask again.')];
    const jobs = Array.from({ length: 200 }, (_, i) => `${i + 1} jobs not read (E${i}; x)`);
    const waits = `Waits for ${jobs.join('; ')}.`;
    const asked = performance.now();
    expect(wordsIn(`${waits} Ask later.`, wordings, lists)).toBeUndefined();
    expect(performance.now() - asked).toBeLessThan(2_000);
    expect(wordsIn(`${waits} Ask again.`, wordings, lists)?.[0].params.jobs).toHaveLength(200);
  });

  it('reads at once a line of many names, where a list may hold any name', () => {
    const lists: WordingLists = {
      who: [wording('who.org', 'The org'), wording('who.named', '{{name}}')],
    };
    const hit = [wording('hit', '{{who:who}} hit {{what:who}} on a call.')];
    expect(wordsIn('The org hit CPU, or heap on a call.', hit, lists)).toEqual([
      {
        key: 'hit',
        params: {
          who: [{ key: 'who.org', params: {} }],
          what: [{ key: 'who.named', params: { name: 'CPU, or heap' } }],
        },
      },
    ]);
    const names = Array.from({ length: 13 }, (_, at) => `Field_${String(at)}__c`).join(', ');
    const before = performance.now();
    expect(wordsIn(`${names} hit ${names} on a caller.`, hit, lists)).toBeUndefined();
    expect(performance.now() - before).toBeLessThan(1_000);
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
