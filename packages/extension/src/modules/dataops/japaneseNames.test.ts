import { describe, expect, it } from 'vitest';
import { isInJapanese, lastNamesInJapanese } from './japaneseNames.js';

/** The names found in a text, each with a given name after it. */
const found = (
  text: string,
  about: string[],
  held: string[] = [],
  givens: string[] = [],
): string[] =>
  lastNamesInJapanese(text, {
    about: about.map((last) => ({ last, of: last })),
    held: (last) => (held.includes(last) ? last : undefined),
    isGiven: (given) => givens.includes(given),
  }).map(({ start, end, given }) =>
    [text.slice(start, end), ...(given ? [text.slice(...given)] : [])].join('+'),
  );

describe('lastNamesInJapanese', () => {
  it('finds the name of anyone before an honorific or a role', () => {
    expect(found('佐藤様、田中さん、鈴木部長', [], ['佐藤', '鈴木'])).toEqual(['佐藤', '鈴木']);
    expect(found('佐藤 様', [], ['佐藤'])).toEqual(['佐藤']);
    expect(found('王先生', [], ['王'])).toEqual(['王']);
  });

  it('takes the given name between the two', () => {
    expect(found('佐藤太郎様', [], ['佐藤'])).toEqual(['佐藤+太郎']);
    expect(found('佐藤 太郎様', [], ['佐藤'])).toEqual(['佐藤+太郎']);
    // A last name of one letter wants the given name of someone who bears it: "林太郎" is a name.
    expect(found('王伟先生', [], ['王'], ['伟'])).toEqual(['王+伟']);
    expect(found('林太郎様', [], ['林'])).toEqual([]);
  });

  it('finds without one only whom the text is about', () => {
    expect(found('佐藤から電話', ['佐藤'])).toEqual(['佐藤']);
    expect(found('佐藤太郎から電話', ['佐藤'], [], ['太郎'])).toEqual(['佐藤+太郎']);
    expect(found('佐藤から電話', [], ['佐藤'])).toEqual([]);
  });

  it('leaves a longer name, a place, and one letter with no honorific', () => {
    expect(found('小林様', [], ['林'])).toEqual([]);
    expect(found('山口県', ['山口'])).toEqual([]);
    expect(found('森林', ['林'])).toEqual([]);
  });

  it('tells a text of Japan by its letters', () => {
    expect(isInJapanese('Lindqvist様')).toBe(true);
    expect(isInJapanese('Lindqvist')).toBe(false);
  });
});
