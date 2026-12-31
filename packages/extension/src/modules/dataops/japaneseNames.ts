/**
 * Last names in a text of Japanese, Chinese or Korean, which parts no words,
 * or joins to a name what is said of it: "佐藤様から電話がありました" says Mr
 * Sato to whoever reads it, and holds no word "佐藤"; "김민준님이" says Mr Kim.
 *
 * - After a last name, an honorific or a role says someone, "佐藤様", "佐藤
 *   さん", "王先生", "佐藤部長": of anyone the run copies, its given name
 *   between the two gone with it, "佐藤太郎様". After a last name of one
 *   letter, only the given name of someone who bears it: "王伟先生".
 * - Without one, the last name of whoever the text's record is about is
 *   theirs wherever it stands, but in a place, "山口県". One of a single
 *   letter, "林", is a wood as well, and wants its honorific or, right after
 *   it, the given name of its person: "王伟来电", "김민준 고객".
 * - Elsewhere, such a full name is left, and said to whoever reads the text
 *   again ({@link fullNamesInJapanese}): "高兴" is a Mr Gao and a word.
 *
 * A letter of a longer name is another name: "小林様" is no 林様.
 *
 * Pure: a text and the names to look for in, where they stand out.
 */

import { HONORIFIC, HONORIFIC_IN_ANY } from './civilities.js';

/** A letter of Japan or China. */
const LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆ヶ]/u;
const KANJI = /[\p{Script=Han}\p{Script=Hangul}々]/u;
const HANGUL = /\p{Script=Hangul}/u;

/** A letter of any of them. */
const ANY = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー々〆ヶ`;

/** What stands before an honorific on its line: its letters, one space among them. */
const NAME_BEFORE = new RegExp(`[${ANY}]+(?:[ \\u3000][${ANY}]{1,4})?[ \\u3000]?$`, 'u');

/** The rest of a text from its first sign that is no such letter. */
const NO_LETTER_ON = new RegExp(`[^${ANY}].*$`, 'su');

/** The letters of a text that stand together. */
const TOGETHER = new RegExp(`[${ANY}]+`, 'gu');

/** Last names of Korea that say which one as often before a role, "이 고객님", this customer, "한 사장님", a manager. */
const WHICH_ONE = /^[이한전양신구현주제본고]$/u;

/** What makes a place of the name before it: a prefecture, a town, a station. */
const PLACE_AFTER = /^[県市区町村駅都府道郡島县镇乡省岛]/u;

/** The most letters of a last name and of a given one. */
const LAST_MOST = 5;
const GIVEN_MOST = 4;
const REACH = LAST_MOST + GIVEN_MOST + 2;

/** What a company, a service or a desk is called by in these letters: "株式会社", "サポート", "営業部". */
const NO_ONE =
  /센터|고객|지원|회사|은행|영업|담당|서비스|주문|문의|배송|관리|会社|公司|法人|組合|銀行|大学|学校|病院|センター|サポート|デスク|システム|チーム|担当|窓口|受付|事務|営業|総務|経理|人事|客服|客户|售后|技术/u;

/** A name written in one word, its last name first: longer, it is a sentence. */
const ONE_WORD =
  /^\p{Script=Han}[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆ヶ]{1,6}$/u;

/** The same in Korean, by the letter most last names are: "김민준", and not "고객센터". */
const ONE_WORD_IN_KOREAN =
  /^[김이박최정강조윤장임한오서신권황안송류홍전고문손양배백허남심노하곽성차주우]\p{Script=Hangul}{2}$/u;

/** Letters a last name is written in, "々" of "佐々木" among them. */
const LAST_NAME = /^[\p{Script=Han}々〆ヶ]+/u;

/** Whether a name in these letters says a company, a service or a desk, and no one. */
export function isNoOneInJapanese(name: string): boolean {
  return NO_ONE.test(name);
}

/**
 * What someone whose name is written in one word is called by, "佐藤健": it
 * whole, then what may be its last name, the longest first, as nothing says
 * where that one ends: "佐藤" before "様", "王" of 王小明 before "先生". In
 * Korean, by its first letter, "김" of 김민준 before "부장님".
 */
export function beginningsOf(name: string): string[] {
  if (ONE_WORD_IN_KOREAN.test(name) && !isNoOneInJapanese(name)) return [name, name[0]];
  if (!ONE_WORD.test(name) || isNoOneInJapanese(name)) return [];
  const letters = LAST_NAME.exec(name)?.[0].length ?? 0;
  const found = [name];
  for (let most = Math.min(LAST_MOST, letters, name.length - 1); most > 0; most--) {
    found.push(name.slice(0, most));
  }
  return found;
}

/** Whether a text holds a letter of Japan or China. */
export function isInJapanese(text: string): boolean {
  return LETTER.test(text);
}

/** Whether a text holds one of Korea, whose words a particle ends: "김민준이". */
export function isInKorean(text: string): boolean {
  return HANGUL.test(text);
}

/** A last name found: where it stands, and a given name right after it, before the honorific. */
export interface JapaneseName<T> {
  start: number;
  end: number;
  of: T;
  given?: readonly [start: number, end: number];
}

/** What a text is read for: the last names of those it is about, `titled` before an honorific alone, any the run holds, and which given names go with one. */
export interface JapaneseNamesLooked<T> {
  about: ReadonlyArray<{ last: string; of: T; titled?: boolean | undefined }>;
  held: (last: string) => T | undefined;
  isGiven: (given: string, of: T) => boolean;
  /**
   * Whether a last name of one letter is found by the given name right after
   * it, and the honorifics of China and Korea are read: no rule someone wrote
   * reads them so.
   */
  everyForm?: boolean;
  /** Whether what may be a last name or another word is taken for one, of those the text is not about. */
  doubtful?: boolean;
}

/** The name an honorific at `at` calls someone by. */
function calledBefore<T>(
  text: string,
  at: number,
  { about, held, isGiven, doubtful = false }: JapaneseNamesLooked<T>,
): JapaneseName<T> | undefined {
  const run = NAME_BEFORE.exec(text.slice(Math.max(0, at - REACH), at))?.[0];
  if (run === undefined) return undefined;
  const from = at - run.length;
  const letters = run.replace(/[ \u3000]$/u, '');
  const isBeforeARole = run !== letters && !text.startsWith('씨', at);
  const of = (last: string): T | undefined =>
    about.find((one) => one.last === last)?.of ??
    (isBeforeARole && WHICH_ONE.test(last) && !doubtful ? undefined : held(last));
  // The longest last name that ends there, then one a given name follows.
  for (let given = 0; given <= GIVEN_MOST; given++) {
    const end = letters.length - given;
    for (let length = Math.min(LAST_MOST, end); length > 0; length--) {
      const start = end - length;
      // The end of a longer name is another one.
      if (start > 0 && KANJI.test(letters[start - 1]) && KANJI.test(letters[start])) continue;
      const last = letters.slice(start, end);
      const found = /[ \u3000]/u.test(last) ? undefined : of(last);
      if (found === undefined) continue;
      const space = /^[ \u3000]/u.test(letters.slice(end)) ? 1 : 0;
      // One letter, then letters no one of that name bears: "林太郎" is a name by itself.
      if (given > 0 && length === 1 && !isGiven(letters.slice(end + space), found)) continue;
      // "손님" is a guest, and no Mr Son: such a "님" wants the name whole, or a role.
      if (given === 0 && text.startsWith('님', at) && run === letters) continue;
      return {
        start: from + start,
        end: from + end,
        of: found,
        ...(given > space ? { given: [from + end + space, from + letters.length] } : {}),
      };
    }
  }
  return undefined;
}

/** The last names a text of Japanese holds, first to last, none over another: see the module's comment. */
export function lastNamesInJapanese<T>(
  text: string,
  looked: JapaneseNamesLooked<T>,
): Array<JapaneseName<T>> {
  const { everyForm = false } = looked;
  const found: Array<JapaneseName<T>> = [];
  for (const { index } of text.matchAll(everyForm ? HONORIFIC_IN_ANY : HONORIFIC)) {
    const name = calledBefore(text, index, looked);
    if (name) found.push(name);
  }
  for (const { last, of, titled } of looked.about) {
    if (!LETTER.test(last) && !(everyForm && HANGUL.test(last))) continue;
    const wantsGiven = titled === true || [...last].length < 2;
    if (wantsGiven && !everyForm) continue;
    for (let at = text.indexOf(last); at >= 0; at = text.indexOf(last, at + last.length)) {
      const end = at + last.length;
      const after = text.slice(end, end + GIVEN_MOST + 1);
      if (PLACE_AFTER.test(after)) continue;
      const space = /^[ \u3000]/u.test(after) ? 1 : 0;
      const from = end + space;
      let given = after.slice(space).replace(NO_LETTER_ON, '').length;
      while (given > 0 && !looked.isGiven(text.slice(from, from + given), of)) given--;
      // "上海张江区" is a district, on the records of 张江 too.
      if (wantsGiven && (given === 0 || PLACE_AFTER.test(text.slice(from + given)))) continue;
      found.push({ start: at, end, of, ...(given > 0 ? { given: [from, from + given] } : {}) });
    }
  }
  found.sort((a, b) => a.start - b.start || (b.given ? 1 : 0) - (a.given ? 1 : 0));
  let past = 0;
  return found.filter(({ start, end, given }) => {
    if (start < past) return false;
    past = given?.[1] ?? end;
    return true;
  });
}

/**
 * The full names a text of these letters writes with nothing between the two,
 * a last name then a given one, whoever's they are: where each stands.
 *
 * @param begins - Whether a letter begins the last name of someone.
 * @param isSomeone - Whether the two are someone's.
 */
export function fullNamesInJapanese(
  text: string,
  begins: (letter: string) => boolean,
  isSomeone: (last: string, given: string) => boolean,
): Array<{ start: number; middle: number; end: number }> {
  const found: Array<{ start: number; middle: number; end: number }> = [];
  for (const { 0: letters, index } of text.matchAll(TOGETHER)) {
    for (let at = 0; at < letters.length - 1; at++) {
      if (!begins(letters[at])) continue;
      const end = endOfAName(letters, at, isSomeone);
      if (!end) continue;
      found.push({ start: index + at, middle: index + end[0], end: index + end[1] });
      at = end[1] - 1;
    }
  }
  return found;
}

/** Where the last name that starts at a letter ends, and the given one after it, the longest of the two. */
function endOfAName(
  letters: string,
  at: number,
  isSomeone: (last: string, given: string) => boolean,
): readonly [middle: number, end: number] | undefined {
  const most = Math.min(letters.length, at + LAST_MOST + GIVEN_MOST);
  for (let end = most; end > at + 1; end--) {
    for (let middle = Math.min(at + LAST_MOST, end - 1); middle > at; middle--) {
      if (end - middle > GIVEN_MOST) break;
      if (isSomeone(letters.slice(at, middle), letters.slice(middle, end))) return [middle, end];
    }
  }
  return undefined;
}
