import { describe, it, expect } from 'vitest';
import { partsIn, piecesIn, wording, wordsIn, type WordingLists } from './wordings.js';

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

  it('tells a list from the words after it by its form, a comma between two of its items or not', () => {
    const notes = [
      wording('counted', 'kept as in the target: {{counted}}'),
      wording('converted', 'converted {{pairs}}'),
      wording('replaced', '{{apiName}} {{quotedValues}} sent as "{{quotedValue}}"'),
      wording('typed', 'written under {{typeName}}'),
      ...PARTS,
    ];
    const told = (line: string) => partsIn(line, notes);
    expect(
      told(
        'kept as in the target: Case (3), Task (1), converted 4 GBP → USD, 1 JPY → USD, 2 failed',
      ),
    ).toEqual({
      parts: [
        { key: 'counted', params: { counted: 'Case (3), Task (1)' } },
        { key: 'converted', params: { pairs: '4 GBP → USD, 1 JPY → USD' } },
        { key: 'failed', params: { number: '2' } },
      ],
    });
    expect(
      told('Rating "Hot, very", "Warm" sent as "", written under Partner (Partner, EU), 1 failed')
        .parts,
    ).toEqual([
      {
        key: 'replaced',
        params: { apiName: 'Rating', quotedValues: '"Hot, very", "Warm"', quotedValue: '' },
      },
      { key: 'typed', params: { typeName: 'Partner (Partner, EU)' } },
      { key: 'failed', params: { number: '1' } },
    ]);
  });

  it('gives a note the words of the org to their end, up to the next note that opens on a count', () => {
    const notes = [wording('unread', 'the {{apiName}} records not read: {{refusal}}'), ...PARTS];
    const told = (line: string) => partsIn(line, notes);
    expect(told('the Case records not read: timed out, 2 tries; retry later, 3 failed')).toEqual({
      parts: [
        { key: 'unread', params: { apiName: 'Case', refusal: 'timed out, 2 tries; retry later' } },
        { key: 'failed', params: { number: '3' } },
      ],
    });
    expect(told('the Case records not read: no answer after 2 tries, at all').parts).toEqual([
      {
        key: 'unread',
        params: { apiName: 'Case', refusal: 'no answer after 2 tries, at all' },
      },
    ]);
  });

  it('knows no part in words that only begin as one', () => {
    expect(partsIn('3 failed on Account', PARTS)).toEqual({
      parts: [],
      asWritten: '3 failed on Account',
    });
    expect(partsIn('', PARTS)).toEqual({ parts: [] });
  });
});

describe('piecesIn', () => {
  const PIECES = [
    wording('seeded', 'Seeded {{org}}: {{number}} [record|records] created'),
    wording('wouldRun', 'Step "{{name}}" would run'),
    wording('refused', 'refused: {{why}}'),
    wording('undo', 'Undo reverses it until {{until}}'),
    wording('unread', '{{names}} could not be read ({{why}})'),
    wording('nothing', 'Nothing was written'),
    wording('mail', 'what still runs sends some: {{links}}'),
  ];
  const said = (text: string): unknown[] =>
    piecesIn(text, PIECES).pieces.map(({ joint, said: piece }) => [
      joint,
      typeof piece === 'string' ? piece : [piece[0].key, piece[0].params],
    ]);

  it('tells a text piece by piece, with what set each apart from the one before', () => {
    expect(
      piecesIn('Seeded dev: 1,200 records created; Undo reverses it until 2026-10-30T02:00Z.', [
        ...PIECES,
      ]),
    ).toEqual({
      pieces: [
        { joint: '', said: [{ key: 'seeded', params: { org: 'dev', number: '1,200' } }] },
        { joint: '; ', said: [{ key: 'undo', params: { until: '2026-10-30T02:00Z' } }] },
      ],
      end: '.',
    });
    expect(piecesIn('', PIECES)).toEqual({ pieces: [], end: '' });
  });

  it('gives what no wording knows as it came, and reads on after it', () => {
    expect(said('INVALID_LOGIN: no session, dev. Nothing was written.')).toEqual([
      ['', 'INVALID_LOGIN: no session, dev'],
      ['. ', ['nothing', {}]],
    ]);
  });

  it('ends what may hold anything where the next piece begins, or with the text', () => {
    expect(said('refused: Name: too long, at 80. Nothing was written.')).toEqual([
      ['', ['refused', { why: 'Name: too long, at 80' }]],
      ['. ', ['nothing', {}]],
    ]);
    expect(said('refused: Name: too long')).toEqual([['', ['refused', { why: 'Name: too long' }]]]);
    // What it holds is itself one of these pieces: it stops past that one.
    expect(said('refused: Case could not be read (E1). Nothing was written.')).toEqual([
      ['', ['refused', { why: 'Case could not be read (E1)' }]],
      ['. ', ['nothing', {}]],
    ]);
  });

  it('closes a reason in brackets with the bracket that opened it', () => {
    expect(said('Case could not be read (E1 (a retry) said no), Nothing was written')).toEqual([
      ['', ['unread', { names: 'Case', why: 'E1 (a retry) said no' }]],
      [', ', ['nothing', {}]],
    ]);
  });

  it('keeps a name in quotes to its quotes, one it holds included', () => {
    expect(said('Step "Load "all" of it" would run. An org said "no".')).toEqual([
      ['', 'Step "Load "all" of it" would run. An org said "no"'],
    ]);
    expect(said('Step "Load it" would run. An org said "no".')).toEqual([
      ['', ['wouldRun', { name: 'Load it' }]],
      ['. ', 'An org said "no"'],
    ]);
  });

  it('never lets the name of an org take the sentence before it', () => {
    expect(said('It was late. Seeded dev: 1 record created')).toEqual([
      ['', 'It was late'],
      ['. ', ['seeded', { org: 'dev', number: '1' }]],
    ]);
  });

  it('is done at once with a long text it knows nothing of', () => {
    const long = Array.from({ length: 400 }, (_, i) => `part ${i} (of "it"), and more: no;`);
    const asked = performance.now();
    expect(piecesIn(long.join(' '), PIECES).pieces).toHaveLength(1);
    expect(performance.now() - asked).toBeLessThan(2_000);
  });
});
