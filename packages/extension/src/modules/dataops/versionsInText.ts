/**
 * The number of a version or of an object, in groups a dot parts: "version
 * 12.0.4567.1234", "16.0.17126.20132", "1.3.6.1.4.1.311.21.8". A phone is
 * written with dots too: what says a version is the word before it, a group
 * that is a zero alone, or two groups of one figure, which a country code and
 * a mobile's first figure make once, "33.6.12.34.56.78".
 *
 * Pure: a text and a place in, where the version that stands there ends.
 */

import { TO_THE_CODE } from './codeWords.js';

/** Three groups or more, a dot between each two, no zero before the first one's figures. */
const IN_GROUPS = /(?:0|[1-9]\d*)(?:\.\d{1,9}){2,40}(?![.-]?\d)/uy;

/** The words before a version, a release or the clause of a text. */
const SAYS_A_VERSION = new RegExp(
  String.raw`(?<!\p{L})(?:versi(?:on|\u00f3n|one)|vers\u00e3o|ver|v|build|release|rel|revision|rev|firmware|driver|patch|sdk|api|oid|` +
    String.raw`chrome|firefox|edge|safari|outlook|office|teams|excel|windows|android|ios|macos|linux|java|node|\.net|` +
    String.raw`section|clause|article|chapitre|chapter|kapitel|annexe?)${TO_THE_CODE.replace('[\\s.:#-]*', '[\\s.:/#-]*')}`,
  'iu',
);

/** The start of one, a letter before its first group: "v12." before "0.4567.1234". */
const A_LETTER_AHEAD = /(?<![\p{L}\p{N}])\p{L}{1,4}\d{1,6}\.$/u;

/**
 * Where the version that stands at `at` ends; undefined where none does.
 *
 * @param at - A digit no other stands right before.
 * @param before - What stands before it, its last characters at least.
 */
export function versionAt(text: string, at: number, before: string): number | undefined {
  if (A_LETTER_AHEAD.test(before)) {
    const rest = /^\d+(?:\.\d{1,9})*(?![.-]?\d)/.exec(text.slice(at, at + 80))?.[0];
    if (rest !== undefined) return at + rest.length;
  }
  IN_GROUPS.lastIndex = at;
  const written = IN_GROUPS.exec(text)?.[0];
  if (written === undefined) return undefined;
  const groups = written.split('.');
  const isOne =
    groups.slice(1).includes('0') || groups.filter(({ length }) => length === 1).length > 1;
  return isOne || SAYS_A_VERSION.test(before) ? at + written.length : undefined;
}
