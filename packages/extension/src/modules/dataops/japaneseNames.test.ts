import { describe, expect, it } from 'vitest';
import {
  beginningsOf,
  fullNamesInJapanese,
  isInJapanese,
  isInKorean,
  isNoOneInJapanese,
  lastNamesInJapanese,
} from './japaneseNames.js';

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

  it('finds one of a letter by its given name, in every form alone', () => {
    const inEveryForm = (text: string, everyForm: boolean): string[] =>
      lastNamesInJapanese(text, {
        about: ['王', '김'].map((last) => ({ last, of: last })),
        held: (last) => ('王김'.includes(last) ? last : undefined),
        isGiven: (given) => ['伟', '민준'].includes(given),
        everyForm,
      }).map(({ start, given }) => text.slice(start, given?.[1] ?? start + 1));
    expect(inEveryForm('客户王伟来电, 王经理, 김민준이, 김 부장님', true)).toEqual([
      '王伟',
      '王',
      '김민준',
      '김',
    ]);
    expect(inEveryForm('客户王伟来电, 王经理, 김민준이, 김 부장님', false)).toEqual([]);
    expect(inEveryForm('国王, 王国, 김치', true)).toEqual([]);
  });

  it('tells a text of Japan by its letters', () => {
    expect(isInJapanese('Lindqvist様')).toBe(true);
    expect(isInJapanese('Lindqvist')).toBe(false);
    expect([isInKorean('Lindqvist님'), isInKorean('佐藤様')]).toEqual([true, false]);
  });
});

describe('fullNamesInJapanese', () => {
  it('finds the full name of anyone, wherever it stands among other letters', () => {
    const text = '请联系张小明，或王伟。佐藤健一様';
    const people = [
      ['张', '小明'],
      ['王', '伟'],
      ['佐藤', '健一'],
      ['佐藤', '健'],
    ];
    const found = fullNamesInJapanese(
      text,
      (letter) => people.some(([last]) => last![0] === letter),
      (last, given) => people.some((one) => one[0] === last && one[1] === given),
    );
    expect(
      found.map(({ start, middle, end }) => [text.slice(start, middle), text.slice(middle, end)]),
    ).toEqual([
      ['张', '小明'],
      ['王', '伟'],
      ['佐藤', '健一'],
    ]);
  });
});

describe('beginningsOf', () => {
  it('gives a name of one word whole, then what its last name may be, the longest first', () => {
    expect(beginningsOf('佐藤健')).toEqual(['佐藤健', '佐藤', '佐']);
    expect(beginningsOf('王伟')).toEqual(['王伟', '王']);
    expect(beginningsOf('佐々木さくら')).toEqual(['佐々木さくら', '佐々木', '佐々', '佐']);
  });

  it('takes the first letter of a Korean name for its last one, of a last name of Korea', () => {
    expect(beginningsOf('김민준')).toEqual(['김민준', '김']);
    for (const name of ['지원팀장', '고객지원', '배송문의', '서비스', '김', '김민준님께']) {
      expect(beginningsOf(name), name).toEqual([]);
    }
  });

  it('gives none for a company, a sentence, a name in two words or in other letters', () => {
    for (const name of [
      '株式会社山田',
      '営業部',
      '王',
      '佐藤 健',
      'スミス',
      'Lindqvist',
      '商品が届いていませんので確認してください',
    ]) {
      expect(beginningsOf(name), name).toEqual([]);
    }
  });
});

describe('isNoOneInJapanese', () => {
  it('tells a company, a service and a desk from a last name', () => {
    for (const name of ['株式会社山田', 'センター', 'サポート', '営業部', '北京公司']) {
      expect(isNoOneInJapanese(name), name).toBe(true);
    }
    for (const name of ['長谷部', '服部', '佐藤', '王', 'スミス', 'lindqvist']) {
      expect(isNoOneInJapanese(name), name).toBe(false);
    }
  });
});
