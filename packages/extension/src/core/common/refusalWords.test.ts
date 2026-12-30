import { describe, expect, it } from 'vitest';
import { RULE_WORDS, RULE_WORDS_SAID } from '../../test/refusalSaid.js';
import { refusalWords, withoutEntities } from './refusalWords.js';

describe('withoutEntities', () => {
  it('gives the characters an org writes as entities back, each once', () => {
    expect(withoutEntities(RULE_WORDS_SAID)).toBe(RULE_WORDS);
    expect(withoutEntities('&amp;amp;lt;')).toBe('&amp;lt;');
  });

  it('leaves any other text as it is, its lines and other entities with it', () => {
    const words = 'Fish & chips;\n 1 < 2 &nbsp; &eacute; &QUOT; &quot';
    expect(withoutEntities(words)).toBe(words);
    expect(withoutEntities('')).toBe('');
  });
});

describe('refusalWords', () => {
  it('gives the words of a refusal as their author wrote them, on one line', () => {
    expect(refusalWords('Not &quot;faux&quot;:\r\n  see the page &amp; its list\n')).toBe(
      'Not "faux": see the page & its list',
    );
  });
});
