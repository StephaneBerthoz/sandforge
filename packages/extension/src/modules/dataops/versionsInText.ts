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

/** The words before a version, and the products whose own a slash stands before. */
const SAYS_A_VERSION = new RegExp(
  String.raw`(?<!\p{L})(?:versi(?:on|\u00f3n|one)|vers\u00e3o|ver|v|build|release|rel|revision|rev|firmware|driver|patch|sdk|oid)` +
    TO_THE_CODE.replace('[\\s.:#-]*', '[\\s.:/#-]*') +
    String.raw`|(?<!\p{L})(?:chrom(?:e|ium)|firefox|edge?|edga|safari|opr|outlook|office|java|node|npm|applewebkit|mozilla|dalvik|okhttp|curl)\/$`,
  'iu',
);

/**
 * The groups of a phone, which a product, a clause or a word that says a
 * version may stand before: North America's, those of three by three, after a
 * country's code or not, France's pairs, London's, and any after a zero in the
 * place of the one a country's code leaves out, "49.0.171.1234567".
 */
const OF_A_PHONE = [
  /^(?:1\.)?[2-9]\d{2}\.[2-9]\d{2}\.\d{4}$/,
  /^(?:[2-9]\d{1,2}\.)?[2-9]\d{2}\.\d{3}\.\d{3}$/,
  /^[2-9]\d{1,2}\.[1-9](?:\.\d{2}){4}$/,
  /^44\.\d{2,4}\.\d{3,4}\.\d{3,4}$/,
  /^[2-9]\d{1,2}\.0(?=(?:\.?\d){9,10}$)(?:\.\d+)+$/,
];

/** The start of one, a letter before its first group: "v12." before "0.4567.1234". */
const A_LETTER_AHEAD = /(?<![\p{L}\p{N}])\p{L}{1,4}\d{1,6}\.$/u;
/** The same of the five pairs of a French phone, "T06.12.34.56.78", and their first before the others. */
const FIRST_PAIR = /(?<!\d)0[1-9]\.$/;
const FOUR_PAIRS = /^\d{2}(?:\.\d{2}){3}$/;

/** Whether five pairs go up one by one, as no phone's do: "v01.02.03.04.05". */
const GO_UP = (pairs: readonly number[]): boolean =>
  pairs.every((pair, at) => at === 0 || pair === (pairs[at - 1] ?? 0) + 1);

/**
 * Where the version that stands at `at` ends; undefined where none does.
 *
 * @param at - A digit no other stands right before.
 * @param before - What stands before it, its last characters at least.
 */
export function versionAt(text: string, at: number, before: string): number | undefined {
  if (A_LETTER_AHEAD.test(before)) {
    const rest = /^\d+(?:\.\d{1,9})*(?![.-]?\d)/.exec(text.slice(at, at + 80))?.[0];
    if (rest !== undefined) {
      const mayBeAPhone = FOUR_PAIRS.test(rest) && FIRST_PAIR.test(before);
      const isAPhone =
        mayBeAPhone && !GO_UP([before.slice(-3, -1), ...rest.split('.')].map(Number));
      return isAPhone ? undefined : at + rest.length;
    }
  }
  IN_GROUPS.lastIndex = at;
  const written = IN_GROUPS.exec(text)?.[0];
  if (written === undefined || OF_A_PHONE.some((groups) => groups.test(written))) return undefined;
  const groups = written.split('.');
  const isOne =
    groups.slice(1).includes('0') || groups.filter(({ length }) => length === 1).length > 1;
  return isOne || SAYS_A_VERSION.test(before) ? at + written.length : undefined;
}
