import { describe, expect, it } from 'vitest';

import {
  givenNamesIn,
  hasNoCapitals,
  MAY_NAME_THEM,
  NAMES_THEM,
  saysWithNoCapital,
} from './firstNameNoCapital.js';
import { isAWordWithNoCapital, lettersAlone } from './wordsWithNoCapital.js';

/** What a name says where it first stands in a text. */
const says = (name: string, text: string) => {
  const at = text.indexOf(name);
  return saysWithNoCapital(text, at, at + name.length);
};

describe('saysWithNoCapital', () => {
  it('answers in the scripts it knows, and in no other', () => {
    expect(['محمد', 'יעל', '美咲', '민준'].map((name) => says(name, name))).toEqual(
      Array.from({ length: 4 }, () => 'person'),
    );
    for (const name of ['Marie', 'marie', 'Мария', 'Μαρία', 'मोहन', 'สมชาย']) {
      expect(says(name, name), name).toBeUndefined();
    }
    expect(['محمد', '美咲', 'मोहन', 'Marie', 'мария'].map(hasNoCapitals)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it.each([
    ['محمد', 'اتصل محمد', 'person'],
    ['محمد', 'اجتمعنا في مسجد محمد', 'word'],
    ['محمد', 'أبو محمد اتصل', 'person'],
    ['محمد', 'رسالة من أبو محمد', 'either'],
    ['أمل', 'نحن على أمل أن', 'either'],
    ['أمل', 'أمل طلبت', 'person'],
    ['علي', 'اتصل علي العميل', 'either'],
    ['علي', 'السيد علي', 'person'],
    ['מור', 'תודה מור', 'either'],
    ['יעל', 'רחוב יעל 4', 'word'],
    ['לי', 'אמר לי', 'either'],
    ['שיר', 'כתבה שיר', 'either'],
    ['שיר', 'שיר התקשרה', 'person'],
    ['אור', 'ד"ר אור', 'person'],
    ['רן', 'שיחה עם רן', 'either'],
  ])('reads %s in %s', (name, text, expected) => {
    expect(says(name, text)).toBe(expected);
  });

  it.each([
    ['美咲', '株式会社美咲', 'either'],
    ['美咲', '佐藤美咲より', 'person'],
    ['光', '担当は光さん', 'person'],
    ['光', '光回線', 'word'],
    ['光', '観光', 'word'],
    ['新一', '更新一覧', 'either'],
    ['希望', '希望する', 'either'],
    ['アン', 'アンケート', 'word'],
    ['アン', 'アンさんから', 'person'],
    ['メアリー', 'メアリーから', 'person'],
    ['さくら', 'さくらさん', 'person'],
    ['ひなこ', '先日ひなこと話した', 'person'],
    ['ひなこ', 'ひなこめ', 'either'],
    ['はな', 'おはなし', 'word'],
    ['小明', '小明说', 'person'],
    ['小明', '已联系小明确认', 'person'],
    ['成功', '已联系成功', 'either'],
    ['민준', '김민준 고객님', 'either'],
    ['민준', '민준과 통화', 'person'],
    ['민준', '민준영', 'word'],
    ['지원', '지원이가 전화', 'person'],
    ['지원', '지원은 종료', 'either'],
    ['수정', '수정 부장님', 'person'],
  ])('reads %s in %s, whose words nothing parts', (name, text, expected) => {
    expect(says(name, text)).toBe(expected);
  });
});

describe('the questions a first name alone is asked', () => {
  it('are answered there by what the name says, and by its capital elsewhere', () => {
    expect(NAMES_THEM('Rappeler Marie', 9, 14)).toBe(true);
    expect(NAMES_THEM('la marie', 3, 8)).toBe(false);
    expect(NAMES_THEM('נדבר עם יעל', 8, 11)).toBe(true);
    expect(NAMES_THEM('קרן אור', 4, 7)).toBe(false);
    expect(MAY_NAME_THEM('קרן אור', 4, 7)).toBe(true);
  });
});

describe('givenNamesIn', () => {
  it('finds each where it stands, the longest first, and says which are sure', () => {
    const given = ['美咲', '美咲子', '希望', 'Marie'].map((name) => ({ name, of: name }));
    expect(givenNamesIn('美咲子と美咲へ。希望', given)).toEqual([
      { start: 0, end: 3, of: '美咲子', isSure: true },
      { start: 4, end: 6, of: '美咲', isSure: true },
      { start: 8, end: 10, of: '希望', isSure: false },
    ]);
  });
});

describe('isAWordWithNoCapital', () => {
  it('knows a word whatever points and whichever alef it is typed with', () => {
    for (const word of ['נור', 'أمل', 'امل', 'آمال', 'אוֹר', 'שִׁיר', '未来', '지원']) {
      expect(isAWordWithNoCapital(word), word).toBe(word !== 'נור');
    }
    for (const name of ['محمد', 'فاطمة', 'יעל', 'משה', '美咲', '太郎', '민준', '서연', '志明']) {
      expect(isAWordWithNoCapital(name), name).toBe(false);
    }
    expect(lettersAlone('ד"ר')).toBe('דר');
  });
});
