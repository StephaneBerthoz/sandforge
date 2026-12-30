/**
 * The first and the last name of someone run together, "ZelmirandeQuorvath",
 * and what a login is made of them, "zquorvath": a name looked for by its
 * words was in neither.
 *
 * - Both names run together, in either order, are theirs wherever they stand.
 *   A name of three letters or fewer is not looked for so, nor two that are
 *   words of a sentence, which make another: "rosewater" is no Rose Water.
 * - The last name with an initial is theirs only in what is a login: after an
 *   `@` or a domain's `\`, after a word that says one, "login: zquorvath", or
 *   where a link names its page by it.
 *
 * Pure: names and a text in, what stands there out.
 */

import { readsAs } from './commonLastNames.js';
import { initialsOf } from './lastNameParts.js';
import { REDACTED_VALUE_TOKEN, type KnownValue } from './textRedaction.js';
import { withoutAccents } from './wordsAsWritten.js';

/** The fewest letters of each of the two. */
const FEWEST = 4;

/** Someone's two names, their words folded and run together. */
export interface TwoNames {
  first: string;
  last: string;
}

/** Whether the two are looked for run together. */
export function areLookedForTogether({ first, last }: TwoNames): boolean {
  if (first.length < FEWEST || last.length < FEWEST) return false;
  if (!/^\p{L}+$/u.test(first + last)) return false;
  return readsAs(first) === 'name' || readsAs(last) === 'name';
}

/** Whether a last name is looked for with an initial, in a login: one that is a word makes another, "brose", "sprice". */
export const isLookedForInALogin = (last: string): boolean =>
  last.length >= FEWEST && /^\p{L}+$/u.test(last) && readsAs(last) === 'name';

/** A made-up name as a login or a word writes it: no space, no hyphen, no apostrophe. */
const inOneWord = (name: string | null): string =>
  (name ?? '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/** In the case of what it replaces: all small, all capitals, or as it is written. */
function inTheCaseOf(token: string, written: string): string {
  if (token === token.toLowerCase()) return written.toLowerCase();
  return token === token.toUpperCase() ? written.toUpperCase() : written;
}

/** Two made-up names run together as the two of a text were; the token where one of them is not written. */
export function writtenTogether(token: string, one: string | null, other: string | null): string {
  const [first, last] = [inOneWord(one), inOneWord(other)];
  return first === '' || last === ''
    ? REDACTED_VALUE_TOKEN
    : inTheCaseOf(token, first === last ? first : first + last);
}

/** A last name with the initial a login holds before it or after it. */
export interface NameOfALogin {
  last: string;
  /** The initial, folded, and whether it stands before the last name. */
  initial: string;
  isBefore: boolean;
}

/**
 * What a login may be made of, "zquorvath": each way of it.
 *
 * @param login - Its letters, folded.
 */
export function namesOfALogin(login: string): NameOfALogin[] {
  return [
    { last: login.slice(1), initial: login.charAt(0), isBefore: true },
    { last: login.slice(0, -1), initial: login.slice(-1), isBefore: false },
  ].filter(({ last }) => isLookedForInALogin(last));
}

/**
 * What a login becomes: the made-up last name and the initial of the made-up
 * first one.
 *
 * @param initials - The initials of someone's first names, each followed by
 *   the one written for it (`initialsOf`).
 */
export function loginWritten(
  token: string,
  { initial, isBefore }: NameOfALogin,
  last: string | null,
  initials = '',
): string {
  const name = inOneWord(last);
  if (name === '') return REDACTED_VALUE_TOKEN;
  let letter = initial;
  for (let at = 0; at < initials.length; at += 2) {
    if (initials[at] === initial) letter = initials[at + 1].trim();
  }
  return inTheCaseOf(token, isBefore ? letter + name : name + letter);
}

/** The two names of the record itself, as they are looked for run together. */
export interface OwnTogether extends TwoNames {
  /** What the run writes for each; null where it empties it. */
  firstWritten: string | null;
  lastWritten: string | null;
  initials: string;
  /** Whether they are looked for run together ({@link areLookedForTogether}), or in a login alone. */
  isInOneWord: boolean;
}

const lettersOf = (name: string): string => withoutAccents(name).replace(/[^\p{L}]+/gu, '');

/** The two names of a record, by the values of its fields: each first name with each last one. */
export function ownTogether(
  firsts: readonly KnownValue[],
  lasts: readonly KnownValue[],
): OwnTogether[] {
  return firsts.flatMap(({ original: of, masked: firstWritten }) => {
    const first = lettersOf(of);
    const initials = initialsOf(first, firstWritten);
    return lasts.map(({ original, masked: lastWritten }) => {
      const last = lettersOf(original);
      const isInOneWord = areLookedForTogether({ first, last });
      return { first, last, firstWritten, lastWritten, initials, isInOneWord };
    });
  });
}

/** Where a text runs together the two names of its record, and what takes their place. */
export function ownTogetherIn(
  text: string,
  plain: string,
  own: readonly OwnTogether[],
): Array<{ start: number; end: number; replacement: string }> {
  const held = own.filter(
    ({ first, last, isInOneWord }) =>
      isInOneWord && (plain.includes(first + last) || plain.includes(last + first)),
  );
  if (held.length === 0) return [];
  return Array.from(text.matchAll(/[\p{L}\p{M}]+/gu)).flatMap(({ 0: token, index }) => {
    const word = lettersOf(token);
    for (const { first, last, firstWritten, lastWritten } of held) {
      const isInOrder = word === first + last;
      if (!isInOrder && word !== last + first) continue;
      const names = isInOrder
        ? ([firstWritten, lastWritten] as const)
        : ([lastWritten, firstWritten] as const);
      const replacement = writtenTogether(token, ...names);
      return [{ start: index, end: index + token.length, replacement }];
    }
    return [];
  });
}

/** What a login made of the last name of its record and an initial becomes; undefined for any other. */
export function ownLogin(login: string, own: readonly OwnTogether[]): string | undefined {
  for (const name of namesOfALogin(lettersOf(login))) {
    const held = own.find(({ last }) => last === name.last);
    if (held) return loginWritten(login, name, held.lastWritten, held.initials);
  }
  return undefined;
}

/**
 * What a text that says a login has: the sign before one, or a word that says
 * one, each looked for by the rarest of its letters. Begun by their first
 * ones, `l`, `i`, `a`, they took three times as long to find in none.
 */
const MAY_SAY_ONE =
  /[@\\]|g(?<=log)-?[io]n|u(?:ser|id|su|tente|tilis|(?<=benu)tz|(?<=kennu)ng|ntname)|f(?<=identif)iant|lias|m(?<=anm)elde/;

/** Whether a text may hold a login out of its links: one that cannot is not read for them. */
export const mayHoldALogin = (text: string): boolean => MAY_SAY_ONE.test(text.toLowerCase());

const LETTERS = String.raw`\p{L}[\p{L}\p{M}]{3,}`;

/** Where a login ends, its number after it now and then: never at the `@` of an address nor within another name. */
const ENDS = String.raw`(?=\d{0,4}(?![\p{L}\p{M}\p{N}@]|[._-][\p{L}\p{N}]))`;

/** One after the word that says it: "login: zquorvath", "user name = zquorvath". */
const NAMED_ONE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:log-?in|logon|user[ _-]?(?:name|id)?|uid|alias|samaccountname|identifiant|` +
    String.raw`(?:nom d['\u2019])?utilisateur|benutzer(?:name|kennung)?|kennung|anmeldename|usu[a\u00e1]rio|utente)` +
    String.raw`["'\u201d\u00bb]?(?:\s*(?:[:=\u2013-]|\b(?:is|est|ist|es)\b)\s*|[ \t]{1,2})["'\u201c\u00ab(]?\s?(${LETTERS})${ENDS}`,
  'giu',
);

/** One after an `@` that is no address's, or after a domain: "@zquorvath", "ACME\zquorvath". */
const SIGNED_ONE = new RegExp(
  String.raw`(?:(?<![\p{L}\p{N}._%+-])@|(?<=[\p{L}\p{N}])\\)(${LETTERS})${ENDS}`,
  'gu',
);

/** The part of a link that names its page or answers its question: "/users/zquorvath", "?u=zquorvath". */
const PART_OF_A_LINK = new RegExp(
  String.raw`(?<=[/=@~:])(${LETTERS})(?=\d{0,4}(?:$|[/?&#]))`,
  'gu',
);

/** A field that holds one: `Login__c`, `User_Name__c`. */
const LOGIN_FIELD =
  /login|logon|user_?(?:name|id)|alias|nick_?name|samaccount|identifiant|benutzer|usuario/i;
const WHOLE_ONE = new RegExp(`^\\s*(${LETTERS})\\d{0,4}\\s*$`, 'u');

/** The letters of a login, where they stand. */
export interface LoginFound {
  start: number;
  end: number;
  login: string;
}

/**
 * The logins of a text, their number left out.
 *
 * @param links - Where its links stand.
 * @param field - The API name of the field a text of one line is of.
 */
export function loginsIn(
  text: string,
  links: ReadonlyArray<readonly [number, number]>,
  field = '',
): LoginFound[] {
  const found: LoginFound[] = [];
  const takeEach = (pattern: RegExp, from = 0, to = text.length, past = 0): void => {
    const part = from === 0 && to === text.length ? text : text.slice(from, to);
    for (const { 0: all, 1: login, index } of part.matchAll(pattern)) {
      if (index < past) continue;
      const end = from + index + all.length;
      found.push({ start: end - login.length, end, login });
    }
  };
  for (const [from, to] of links) {
    // Past its host: "https://acme" names no one.
    const page = text.slice(from, to).search(/(?<=[^/:])[/?]/);
    if (page !== -1) takeEach(PART_OF_A_LINK, from, to, page);
  }
  if (mayHoldALogin(text)) {
    takeEach(NAMED_ONE);
    takeEach(SIGNED_ONE);
  }
  const whole = LOGIN_FIELD.test(field) ? WHOLE_ONE.exec(text) : null;
  if (whole) {
    const start = text.indexOf(whole[1]);
    found.push({ start, end: start + whole[1].length, login: whole[1] });
  }
  return found;
}
