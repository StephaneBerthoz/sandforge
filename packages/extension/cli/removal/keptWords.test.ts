import { describe, expect, it } from 'vitest';
import {
  changedRuleLines,
  heldLines,
  keepAutomationsLines,
  keptAsChangedWords,
  keptForThoseThatStay,
  keptLines,
  redatedLines,
  underKeptLines,
} from './keptWords.js';

const INTEGRATION = '005000000000003AAA';
const named = (userId: string): string => (userId === INTEGRATION ? 'Data Integration' : userId);

const said = (words: readonly string[]): string[] => words.filter(Boolean);

describe('what a removal says of the records it keeps, whatever wrote them', () => {
  it('counts apart those changed since, those changed while it was still writing and those dated anew', () => {
    const kept = { keptChanged: 6, keptRedated: 1, keptChangedDuring: 2 };

    expect(said(keptAsChangedWords(kept))).toEqual([
      '3 kept, changed since the run',
      '2 kept, changed by someone else while the run was still writing',
      '1 kept, dated anew since the run',
    ]);
    // A load says "load", and a value given back is left as it is, not kept.
    expect(said(keptAsChangedWords(kept, 'load', 'left as they are'))).toEqual([
      '3 left as they are, changed since the load',
      '2 left as they are, changed by someone else while the load was still writing',
      '1 left as they are, dated anew since the load',
    ]);
  });

  it('says nothing of a count that is zero, and never a change since the run for one made as it wrote', () => {
    expect(said(keptAsChangedWords({ keptChanged: 0 }))).toEqual([]);
    expect(said(keptAsChangedWords({ keptChanged: 2, keptChangedDuring: 2 }, 'rewind'))).toEqual([
      '2 kept, changed by someone else while the rewind was still writing',
    ]);
  });

  it('counts those kept for records that stay, with the objects of these', () => {
    expect(keptForThoseThatStay({})).toBe('');
    expect(keptForThoseThatStay({ keptDependents: 2, heldBy: ['Case', 'Contact'] })).toBe(
      '2 kept for records that stay (Case, Contact)',
    );
  });

  it('says of those the org would not give what hangs from that it could not be read, not that records that stay hold them', () => {
    expect(keptForThoseThatStay({ keptDependents: 1, heldBy: [] })).toBe(
      '1 kept (what hangs from it could not be read)',
    );
    expect(
      keptForThoseThatStay({ keptDependents: 200, heldBy: ['Contact'], heldUnread: 199 }),
    ).toBe(
      '1 kept for records that stay (Contact), 199 kept (what hangs from them could not be read)',
    );
    // Kept for neither, as its reasons say.
    expect(keptForThoseThatStay({ keptDependents: 2, heldBy: [], heldUnread: 0 })).toBe('2 kept');
  });

  it('advises no --include-changed for them, which takes them no more', () => {
    expect(heldLines([{ keptDependents: 1, heldBy: [] }])).toEqual([]);
    expect(heldLines([{ keptDependents: 2, heldBy: [], heldUnread: 0 }])).toEqual([]);
    expect(
      heldLines([
        { keptDependents: 5, heldBy: ['Contact'], heldUnread: 4 },
        { keptDependents: 3, heldBy: [] },
      ]),
    ).toEqual([
      expect.stringMatching(
        /^1 record\(s\) of the run kept for records that stay \(Contact\): --include-changed deletes /,
      ),
    ]);
  });

  it('says what holds those kept for records that stay, and the option that takes them, but of those the automation holds', () => {
    expect(heldLines([{ keptDependents: 0 }, {}])).toEqual([]);
    expect(heldLines([{ keptDependents: 2, heldByAutomation: 2, heldBy: ['Task'] }])).toEqual([]);
    expect(
      heldLines([
        { keptDependents: 2, heldBy: ['FeedItem'] },
        { keptDependents: 3, heldByAutomation: 1, heldBy: ['FeedItem', 'Case'] },
      ]),
    ).toEqual([
      '4 record(s) of the run kept for records that stay (FeedItem, Case): --include-changed ' +
        'deletes them, with what was added or changed under them since the run; one that a ' +
        'record older than the run hangs from stays',
    ]);
    expect(
      heldLines([{ keptDependents: 1, heldBy: ['Task'] }], {
        of: 'load',
        kept: 'would be kept',
      })[0],
    ).toMatch(
      /^1 record\(s\) of the load would be kept for records that stay \(Task\): --include-changed deletes /,
    );
  });

  it('sends those kept with a record of the run the org refused to that refusal, never to an option that takes none of them', () => {
    const items = {
      keptDependents: 3,
      heldBy: ['Order', 'Task'],
      heldByRefused: 2,
      refusedHolders: ['Order'],
    };
    const price = {
      keptDependents: 1,
      heldBy: ['OrderItem'],
      heldByRefused: 1,
      refusedHolders: ['Order'],
    };
    expect(heldLines([price])).toEqual([
      '1 record(s) of the run kept, as they go with records of the run the org refused (Order): ' +
        '--include-changed deletes none of them; settle what is said under Order, then run the ' +
        'removal again',
    ]);
    expect(heldLines([items, price])).toEqual([
      expect.stringMatching(/^1 record\(s\) .* \(Order, Task\): --include-changed deletes them, /),
      expect.stringMatching(/^3 record\(s\) .* the org refused \(Order\): /),
    ]);
    // Asked to take what changed since, it is not offered the option, and still says the refusal.
    expect(heldLines([items, price], { includeChanged: true, of: 'load' })).toEqual([
      '3 record(s) of the load kept, as they go with records of the load the org refused (Order): ' +
        'settle what is said under Order, then run the removal again',
    ]);
    expect(heldLines([price], { kept: 'would be kept' })).toEqual([
      '1 record(s) of the run would be kept, as they go with records of the run the org would ' +
        'refuse (Order): --include-changed would delete none of them; settle what is said under ' +
        'Order, then run the removal again',
    ]);
  });

  it('says of the records only dated anew that nobody may have changed them, and what takes them', () => {
    expect(redatedLines({})).toEqual([]);
    expect(redatedLines({ keptRedated: 1 }, 'load')).toEqual([
      expect.stringMatching(
        /^ {6}the org dated it anew as the user the load wrote as, .* cannot be told, and --include-changed deletes it$/,
      ),
    ]);
    expect(redatedLines({ keptRedated: 3 })[0]).toMatch(/dated 3 of them anew .* deletes them$/);
  });

  it('says what goes, or went, from under the records it keeps', () => {
    const under = { keptChanged: 1, takenUnderKept: { count: 3, objects: ['OrderItem'] } };

    expect(underKeptLines({ keptChanged: 1 }, 'goes')).toEqual([]);
    expect(underKeptLines(under, 'goes')).toEqual([
      '      what the run wrote under it is deleted all the same: 3 record(s) (OrderItem)',
    ]);
    expect(underKeptLines({ ...under, keptChanged: 2 }, 'went', 'replay')).toEqual([
      '      what the replay wrote under them was deleted all the same: 3 record(s) (OrderItem)',
    ]);
  });

  it('gives an object’s lines in one order: dated anew, read as the automation’s, gone from under', () => {
    const lines = keptLines(
      {
        keptChanged: 2,
        keptRedated: 1,
        redatedByAutomation: { count: 4, users: [INTEGRATION] },
        takenUnderKept: { count: 1, objects: ['Task'] },
      },
      named,
      'went',
      'load',
    );

    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('the user the load wrote as');
    expect(lines[1]).toContain('4 last changed as the load wrote by Data Integration');
    expect(lines[2]).toContain(
      'what the load wrote under them was deleted all the same: 1 record(s)',
    );
    expect(keptLines({ keptChanged: 2 }, named, 'went')).toEqual([]);
  });

  it('says what keeps a record read as the automation’s where one was read so alone', () => {
    expect(keepAutomationsLines([{}, {}])).toEqual([]);
    expect(
      keepAutomationsLines(
        [{}, { redatedByAutomation: { count: 1, users: [INTEGRATION] } }],
        'load',
      ),
    ).toEqual([
      "to keep a record read as the target's automation's, change any field of it before the " +
        'removal: a record changed since the load stays, whoever changed it',
    ]);
  });
});

describe('the rule of what someone changed, said with the plan of a removal', () => {
  it('says what stays, whose changes are the automation’s, and what goes from under what stays', () => {
    const rule = changedRuleLines(false);

    expect(rule).toHaveLength(3);
    expect(rule[0]).toBe(
      'records changed since the run, or by someone else while it was still writing, stay, as do ' +
        'those records added since depend on (--include-changed deletes them)',
    );
    expect(rule[1]).toContain(
      "is read as the target's automation, and is deleted (--preview counts it",
    );
    expect(rule[2]).toContain(
      'what the run wrote under a record that stays is deleted all the same',
    );
  });

  it('calls what wrote the records, and what previews the removal, as the command does', () => {
    const rule = changedRuleLines(false, { of: 'load', preview: 'a preview' }).join('\n');

    expect(rule).not.toMatch(/\brun\b/);
    expect(rule).not.toContain('--preview');
    expect(rule).toContain('nearly all the load wrote');
    expect(rule).toContain('(a preview counts it)');
  });

  it('says of a sync that a record is deleted, or gets its values back', () => {
    const rule = changedRuleLines(false, { givesBack: true });

    expect(rule).toHaveLength(3);
    expect(rule[0]).toMatch(
      /\(--include-changed deletes them, or gives them back their values from before the run\)$/,
    );
    expect(rule[1]).toContain('and is deleted, or gets its values back (--preview counts it');
    expect(changedRuleLines(true, { givesBack: true })).toEqual([
      'records changed since the run are deleted too, and what was added to them since; those ' +
        'the run wrote over get their values from before it back',
    ]);
  });

  it('says, where asked, that a change of the user the run wrote as is deleted with the rest', () => {
    const told = (options: Parameters<typeof changedRuleLines>[1]) =>
      changedRuleLines(false, { ...options, sameUser: true }).filter((line) =>
        line.startsWith('a record changed by hand'),
      );
    const change =
      'a record changed by hand as the run was writing, signed in as the user it writes as, ' +
      'cannot be told from what the run wrote: it ';

    expect(told({})).toEqual([`${change}is deleted with the rest`]);
    expect(told({ givesBack: true })).toEqual([
      `${change}is deleted, or gets its values back, with the rest`,
    ]);
    expect(told({ givesBack: true, deletes: false })).toEqual([
      `${change}gets its values back with the rest`,
    ]);
    // Included, every record changed goes: nothing is left to tell apart.
    expect(changedRuleLines(true, { sameUser: true })).toHaveLength(1);
  });

  it('says nothing of what goes from under a record where none is deleted', () => {
    const rule = changedRuleLines(false, { givesBack: true, deletes: false });

    expect(rule).toEqual([
      'records changed since the run, or by someone else while it was still writing, stay as ' +
        'they are (--include-changed gives them back their values from before the run)',
      expect.stringContaining('and is deleted, or gets its values back (--preview counts it'),
    ]);
    expect(changedRuleLines(true, { givesBack: true, deletes: false })).toEqual([
      'records changed since the run get their values from before it back too',
    ]);
  });

  it('says only that they go too once they are included', () => {
    expect(changedRuleLines(true)).toEqual([
      'records changed since the run are deleted too, and what was added to them since',
    ]);
    expect(changedRuleLines(true, { of: 'replay' })).toEqual([
      'records changed since the replay are deleted too, and what was added to them since',
    ]);
  });
});
