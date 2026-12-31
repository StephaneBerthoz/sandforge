import { describe, expect, it } from 'vitest';
import { cpuTimer } from '../../test/cpuTime.js';
import { isAComment, isWithinALine, saidInAComment, tagsOf } from './pageTags.js';

describe('isWithinALine', () => {
  it('ends a line on a block, a cell, a line break and an image, and on no tag of a few words', () => {
    for (const tag of ['</p>', '<td>', '<br>', '<br/>', '<img src="x">', '<div>', '<li>', '<hr>']) {
      expect([isWithinALine(tag, true), isWithinALine(tag, false)], tag).toEqual([false, false]);
    }
    for (const tag of ['<b>', '</span>', '<a href="x">', '<FONT color="red">']) {
      expect([isWithinALine(tag, true), isWithinALine(tag, false)], tag).toEqual([true, true]);
    }
    // What a run that reads every form a text writes a name in reads as well.
    for (const tag of ['<!-- x -->', '<label>', '</o:p>', '<st1:PersonName w:st="on">', '<wbr>']) {
      expect([isWithinALine(tag, true), isWithinALine(tag, false)], tag).toEqual([true, false]);
    }
  });
});

describe('isWithinALine, for a run that reads every form', () => {
  it.each([
    ['a tag of another namespace', '<h:em>'],
    ['one of a component', '<x-foo>'],
    ['a button', '<button type="submit">'],
    ['what a gloss is written over', '<ruby>'],
    ['a drawing', '<svg width="10">'],
    ['a condition of Word', '<![if !supportLists]>'],
    ['the end of one', '<![endif]>'],
    ['an instruction of Word', '<?xml:namespace prefix = o />'],
  ])('goes on over %s', (_, tag) => {
    expect(isWithinALine(tag, true)).toBe(true);
  });

  it('ends on what shows something else between two words', () => {
    for (const tag of ['<iframe src="x">', '<select>', '<option value="1">', '<video>', '<h2>']) {
      expect(isWithinALine(tag, true), tag).toBe(false);
    }
  });
});

describe('tagsOf', () => {
  const found = (text: string, everyForm = true): string[] =>
    tagsOf(text, everyForm).map(({ found: tag }) => tag);

  it('finds each tag of a page in order, and where it starts', () => {
    expect(tagsOf('Vu <b>Ada</b><br/>', true)).toEqual([
      { index: 3, found: '<b>' },
      { index: 9, found: '</b>' },
      { index: 13, found: '<br/>' },
    ]);
    expect(tagsOf('nothing here', true)).toEqual([]);
  });

  it('finds a comment, a declaration and an instruction', () => {
    expect(found('<!doctype html><!-- a > b --><![if !x]><?xml:namespace prefix = o />')).toEqual([
      '<!doctype html>',
      '<!-- a > b -->',
      '<![if !x]>',
      '<?xml:namespace prefix = o />',
    ]);
  });

  it.each([
    '<Astrid Lindqvist>',
    'From: <Lindqvist, Astrid>',
    'login <Lindqvist>',
    '<zq@acme.example>',
    '3 < 4 et 5 > 2',
    '<tel:+33612345678>',
  ])('reads as text what no page writes between brackets: %s', (text) => {
    expect(found(text)).toEqual([]);
  });

  it('knows a tag of nobody by the one that closes it, and by what it says', () => {
    expect(found('<note>Ada</note> <lone> <own id="1">')).toEqual([
      '<note>',
      '</note>',
      '<own id="1">',
    ]);
    expect(found('<td nowrap><input disabled checked/>')).toEqual([
      '<td nowrap>',
      '<input disabled checked/>',
    ]);
  });

  it('reads any word between brackets as a tag for rules someone wrote, as it did', () => {
    expect(found('<Astrid Lindqvist> <!-- a --><![endif]>', false)).toEqual([
      '<Astrid Lindqvist>',
      '<!-- a -->',
    ]);
  });

  it('costs no more a tag however many a text of a million characters holds', () => {
    const text = '<note>Ada</note> <b>Lo</b> '.repeat(40_000);
    const worked = cpuTimer();
    expect(tagsOf(text, true)).toHaveLength(160_000);
    expect(worked()).toBeLessThan(4_000);
  });
});

describe('saidInAComment', () => {
  it('gives what a comment and a declaration say, where it stands in them', () => {
    expect(saidInAComment('<!-- vu Ada -->')).toEqual({ said: ' vu Ada ', at: 4 });
    expect(saidInAComment('<![endif]>')).toEqual({ said: '[endif]', at: 2 });
    expect([isAComment('<!-- a -->'), isAComment('<?xml?>'), isAComment('<b>')]).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('a comment nothing closes', () => {
  const found = (text: string, everyForm = true): string[] =>
    tagsOf(text, everyForm).map(({ found: tag }) => tag);

  it('is text, and the tags after it are tags', () => {
    expect(found('<!-- a --><b>x</b><!-- b <i>y</i>')).toEqual([
      '<!-- a -->',
      '<b>',
      '</b>',
      '<i>',
      '</i>',
    ]);
    expect(found('<!-- a <b>x</b>', false)).toEqual(['<b>', '</b>']);
    expect(found('--> <!-->')).toEqual([]);
  });

  it('is read once, however many a text opens', () => {
    for (const text of ['<!--', '<!-- a ', '<!-- <b>']) {
      for (const everyForm of [true, false]) {
        const start = performance.now();
        tagsOf(`<!-- a -->${text.repeat(400_000 / text.length)}`, everyForm);
        expect(performance.now() - start, text).toBeLessThan(2_000);
      }
    }
  });
});
