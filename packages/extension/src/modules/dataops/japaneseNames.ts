/**
 * Last names in a text of Japanese or Chinese, which parts no words: "佐藤様
 * から電話がありました" says Mr Sato to whoever reads it, and holds no word
 * "佐藤".
 *
 * - After a last name, an honorific or a role says someone, "佐藤様", "佐藤
 *   さん", "王先生", "佐藤部長": of anyone the run copies, its given name
 *   between the two gone with it, "佐藤太郎様". After a last name of one
 *   letter, only the given name of someone who bears it: "王伟先生".
 * - Without one, the last name of whoever the text's record is about is
 *   theirs wherever it stands, but in a place, "山口県". One of a single
 *   letter, "林", is a wood as well, and wants its honorific.
 *
 * A letter of a longer name is another name: "小林様" is no 林様.
 *
 * Pure: a text and the names to look for in, where they stand out.
 */

import { HONORIFIC } from './civilities.js';

/** A letter of Japan or China. */
const LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆ヶ]/u;
const KANJI = /[\p{Script=Han}々]/u;

/** What stands before an honorific on its line: its letters, one space among them. */
const NAME_BEFORE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆ヶ]+(?:[ \u3000][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆ヶ]{1,4})?[ \u3000]?$/u;

/** The rest of a text from its first sign that is no letter of Japan. */
const NO_LETTER_ON = /[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆ヶ].*$/su;

/** What makes a place of the name before it: a prefecture, a town, a station. */
const PLACE_AFTER = /^[県市区町村駅都府道郡島]/u;

/** The most letters of a last name and of a given one. */
const LAST_MOST = 5;
const GIVEN_MOST = 4;
const REACH = LAST_MOST + GIVEN_MOST + 2;

/** Whether a text holds a letter of Japan or China. */
export function isInJapanese(text: string): boolean {
  return LETTER.test(text);
}

/** A last name found: where it stands, and a given name right after it, before the honorific. */
export interface JapaneseName<T> {
  start: number;
  end: number;
  of: T;
  given?: readonly [start: number, end: number];
}

/** What a text is read for: the last names of those it is about, any the run holds, and which given names go with one. */
export interface JapaneseNamesLooked<T> {
  about: ReadonlyArray<{ last: string; of: T }>;
  held: (last: string) => T | undefined;
  isGiven: (given: string, of: T) => boolean;
}

/** The name an honorific at `at` calls someone by. */
function calledBefore<T>(
  text: string,
  at: number,
  { about, held, isGiven }: JapaneseNamesLooked<T>,
): JapaneseName<T> | undefined {
  const run = NAME_BEFORE.exec(text.slice(Math.max(0, at - REACH), at))?.[0];
  if (run === undefined) return undefined;
  const from = at - run.length;
  const letters = run.replace(/[ \u3000]$/u, '');
  const of = (last: string): T | undefined =>
    about.find((one) => one.last === last)?.of ?? held(last);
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
  const found: Array<JapaneseName<T>> = [];
  for (const { index } of text.matchAll(HONORIFIC)) {
    const name = calledBefore(text, index, looked);
    if (name) found.push(name);
  }
  for (const { last, of } of looked.about) {
    if ([...last].length < 2 || !LETTER.test(last)) continue;
    for (let at = text.indexOf(last); at >= 0; at = text.indexOf(last, at + last.length)) {
      const end = at + last.length;
      const after = text.slice(end, end + GIVEN_MOST + 1);
      if (PLACE_AFTER.test(after)) continue;
      const space = /^[ \u3000]/u.test(after) ? 1 : 0;
      const from = end + space;
      let given = after.slice(space).replace(NO_LETTER_ON, '').length;
      while (given > 0 && !looked.isGiven(text.slice(from, from + given), of)) given--;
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
