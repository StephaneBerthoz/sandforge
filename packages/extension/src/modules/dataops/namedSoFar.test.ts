import { describe, expect, it } from 'vitest';
import { byFirstWord, NamedSoFar } from './namedSoFar.js';
import type { NamedInText } from './textRedaction.js';

const first = (words: string, written = 'Grace'): NamedInText => ({
  words: words.split(' '),
  written,
});
const last = (words: string): NamedInText => ({ ...first(words, 'Ashfield'), last: true });
const wordsOf = (names: Iterable<readonly NamedInText[]>): string[] =>
  [...names].flat().map(({ words }) => words.join(' '));

describe('byFirstWord', () => {
  it('holds first names by their first word, in the order given', () => {
    const names = byFirstWord([first('anna'), first('eva'), first('anna maria')]);
    expect(wordsOf([names.get('anna') ?? []])).toEqual(['anna', 'anna maria']);
    expect(names.get('maria')).toBeUndefined();
  });
});

describe('NamedSoFar', () => {
  it('tells the first names of the people a record is about from those of others', () => {
    const list = [first('astrid'), first('tor'), last('lindqvist')];
    const soFar = new NamedSoFar(list, byFirstWord([first('astrid')]));
    expect(wordsOf(soFar.theirs.values())).toEqual(['astrid']);
    expect(wordsOf(soFar.others.values())).toEqual(['tor']);
    expect([...soFar.lasts.keys()]).toEqual(['lindqvist']);
  });

  it('takes whom a text names once, in the list of its caller too', () => {
    const list: NamedInText[] = [];
    const soFar = new NamedSoFar(list, byFirstWord([]));
    expect(soFar.isEmpty).toBe(true);
    for (const one of [first('rose'), last('rose'), first('rose', 'Eve')]) soFar.add(one);
    expect(list).toEqual([first('rose'), last('rose')]);
    expect(soFar.isEmpty).toBe(false);
    expect(wordsOf(soFar.others.values())).toEqual(['rose']);
    expect([...soFar.lasts.keys()]).toEqual(['rose']);
  });
});
