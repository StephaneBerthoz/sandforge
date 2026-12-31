/**
 * Salesforce 15/18-character ID checksum utilities.
 *
 * The 18-character ID is the 15-character case-sensitive ID plus a
 * 3-character case checksum: the ID is split into three 5-character
 * blocks; within each block every uppercase letter sets one bit (the
 * leftmost character of a block is bit 0, value 1); the resulting 5-bit
 * number (0-31) indexes into 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'.
 *
 * The checksum is the ONLY reliable discriminator for "this string is a
 * Salesforce ID": length alone false-positives on 18-char business
 * identifiers, and the pod marker (chars 4-5) differs between record IDs
 * and RecordType IDs from the same org.
 *
 * Kept in `core/common` so that the core's own readers of ids — the
 * duplicate-value matcher (`existingRecordMatch.ts`) — and the modules share
 * one computation, the core importing nothing of a module's.
 */

import { EncodedRuns } from './encodedRuns.js';

/** Alphabet indexed by the 5-bit checksum value. */
const CHECKSUM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';

/** Characters allowed in the 15-char body of a Salesforce ID. */
const ID_BODY_REGEX = /^[a-zA-Z0-9]{15}$/;

/** Full 18-char shape: 15-char body + 3-char checksum. */
const ID_18_REGEX = /^[a-zA-Z0-9]{18}$/;

/**
 * Compute the 3-character checksum suffix for a 15-character ID body.
 *
 * @param id15 - The 15-character case-sensitive ID.
 * @returns The 3-character suffix that makes the ID an 18-char ID.
 * @throws {Error} When the input is not a 15-char alphanumeric string.
 */
export function computeChecksumSuffix(id15: string): string {
  if (!ID_BODY_REGEX.test(id15)) {
    throw new Error(`Not a 15-character Salesforce ID body: ${JSON.stringify(id15)}`);
  }
  let suffix = '';
  for (let block = 0; block < 3; block++) {
    let flags = 0;
    for (let i = 0; i < 5; i++) {
      const c = id15.charAt(block * 5 + i);
      if (c >= 'A' && c <= 'Z') {
        flags += 1 << i;
      }
    }
    suffix += CHECKSUM_ALPHABET.charAt(flags);
  }
  return suffix;
}

/** Convert a 15-character Salesforce ID to its 18-character form. */
export function to18(id15: string): string {
  return id15 + computeChecksumSuffix(id15);
}

/**
 * An id as the org answers it: the 15 characters of one copied from a report
 * or an old link lengthened to 18, anything else as it is. What a person
 * names by 15 characters is compared with the ids of the rows read, which
 * hold 18.
 */
export function asId18(id: string): string {
  return ID_BODY_REGEX.test(id) ? to18(id) : id;
}

/**
 * True when `value` is an 18-character string whose last three characters
 * are the valid case checksum of the first fifteen. This is the
 * discriminant used by the dead-ID sweep: it catches record IDs
 * AND RecordType IDs regardless of pod marker.
 */
export function isValidSalesforceId18(value: string): boolean {
  if (!ID_18_REGEX.test(value)) {
    return false;
  }
  const body = value.slice(0, 15);
  const suffix = value.slice(15);
  return computeChecksumSuffix(body) === suffix;
}

/**
 * True when `value` looks like a Salesforce ID in either form. The
 * 15-char form carries no checksum so only the charset is verified;
 * prefer {@link isValidSalesforceId18} wherever a reliable discriminant
 * is required.
 */
export function isSalesforceId(value: string): boolean {
  if (ID_BODY_REGEX.test(value)) {
    return true;
  }
  return isValidSalesforceId18(value);
}

/**
 * A record id standing in a text: fifteen or eighteen letters and digits, a
 * digit among them, no letter or digit on either side — a link's slashes, one
 * it writes escaped, `%2F`, and a sentence's spaces and commas end one. A run
 * a `__` suffix follows is a segment of a custom API name
 * (`Q_Region2024Budge__c`), and none.
 */
const ID_IN_TEXT =
  /(?:(?<![A-Za-z0-9]|%(?=[\dA-Fa-f]{2}))|(?<=%[\dA-Fa-f]{2}))(?=[A-Za-z]*\d)[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9])(?!\w*__)/g;

/**
 * What every id holds past its key prefix and the three characters of its
 * instance: a count of records on nine characters, whose first three are
 * zeros up to the fifty-six billionth. Letters and digits drawn at random
 * have them there once in 238,000.
 */
const COUNTED_FROM_ZERO = /^[A-Za-z0-9]{6}000/;

/**
 * The record ids of a text, start and end. The checksum of one of eighteen
 * characters tells it from a code as long; one of fifteen carries none, and
 * is told by what stands around it: none in the bytes of a picture or of an
 * attachment (`EncodedRuns`), one anywhere else, but for fifteen digits that
 * count no record.
 */
function* idsIn(text: string): Generator<[number, number]> {
  let runs: EncodedRuns | undefined;
  for (const { 0: found, index } of text.matchAll(ID_IN_TEXT)) {
    if (found.length !== 15 && !isValidSalesforceId18(found)) continue;
    // Fifteen digits: a time, the figures after a decimal point, a device's number, more often.
    if (/^\d{15}$/.test(found) && !COUNTED_FROM_ZERO.test(found)) continue;
    const end = index + found.length;
    const encoded = (runs ??= new EncodedRuns(text)).around(index, end);
    if (encoded === 'said' || (encoded === 'looks' && !COUNTED_FROM_ZERO.test(found))) continue;
    yield [index, end];
  }
}

/**
 * A text with each record id it holds replaced where it stands: "duplicate
 * of 500…", a record's link. Fifteen letters and digits with a digit in them
 * are taken for one, but within a picture or what else is written in base64,
 * which stays to the character.
 *
 * @returns The text itself when it holds none.
 */
export function withRecordIdsReplaced(text: string, token: string): string {
  let written = '';
  let from = 0;
  for (const [start, end] of idsIn(text)) {
    written += text.slice(from, start) + token;
    from = end;
  }
  return from === 0 ? text : written + text.slice(from);
}

/** Whether a text holds a record id, as {@link withRecordIdsReplaced} finds one. */
export function holdsRecordId(text: string): boolean {
  return idsIn(text).next().done !== true;
}
