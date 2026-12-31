import { describe, expect, it } from 'vitest';

import {
  closingAt,
  entitiesIn,
  saysSomething,
  showsSomething,
  startOfATagOver,
} from './cutPage.js';
import { everyMarkupIn } from './pageTags.js';

const closing = (text: string, at: number): string => closingAt(everyMarkupIn(text), at);

describe('entitiesIn', () => {
  it('finds the letters a page writes by their name or their code, and no other ampersand', () => {
    expect(entitiesIn('a &eacute;&#233; b &#xE9;')).toEqual([
      [2, 10],
      [10, 16],
      [19, 25],
    ]);
    expect(entitiesIn('AT&T, a & b; c&d')).toEqual([]);
    expect(entitiesIn('no ampersand')).toEqual([]);
  });
});

describe('startOfATagOver', () => {
  it('finds the tag a place falls in, a bracket in an attribute being none that closes it', () => {
    const text = 'before <img alt="a > b" src="x.png"> after';

    expect(startOfATagOver(text, text.indexOf(' b"'))).toBe(7);
    expect(startOfATagOver(text, text.indexOf('src'))).toBe(7);
    expect(startOfATagOver(text, 7)).toBeUndefined();
    expect(startOfATagOver(text, text.indexOf(' after'))).toBeUndefined();
    expect(startOfATagOver('a < b and c', 6)).toBeUndefined();
    expect(startOfATagOver('a <b nothing closes', 12)).toBeUndefined();
  });
});

describe('closingAt', () => {
  it('closes what was opened before the cut and is closed after it, innermost first', () => {
    const text = '<div><p>one <b>two</b></p><p>three<br>four</p></div>';

    expect(closing(text, text.indexOf('two'))).toBe('</b></p></div>');
    expect(closing(text, text.indexOf('four'))).toBe('</p></div>');
    expect(closing(text, text.length)).toBe('');
    expect(closing(text, 0)).toBe('');
  });

  it('closes nothing the text itself left open, and nothing that holds nothing', () => {
    expect(closing('<p>one<p>two three', 12)).toBe('');
    expect(closing('<hr><img src="a.png"/>one two', 24)).toBe('');
    // Opened and closed past the cut: none of what stands before is open.
    expect(closing('<p>one <p>two</p>', 7)).toBe('');
  });
});

describe('saysSomething', () => {
  it('is false of spaces and of the tags that close what stands before', () => {
    expect(saysSomething(' \n&nbsp;</p></div>')).toBe(false);
    expect(saysSomething('')).toBe(false);
    expect(saysSomething('</p><p>and then</p>')).toBe(true);
    expect(saysSomething('<img src="a.png">')).toBe(true);
  });
});

describe('showsSomething', () => {
  it('is false of tags and spaces alone', () => {
    expect(showsSomething('<table><tr><td> &nbsp;')).toBe(false);
    expect(showsSomething('<p>&eacute;')).toBe(true);
  });
});
