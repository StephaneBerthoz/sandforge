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
 * digit among them, no letter or digit on either side — a link's slashes and
 * a sentence's spaces and commas end one. A run a `__` suffix follows is a
 * segment of a custom API name (`Q_Region2024Budge__c`), and none.
 */
const ID_IN_TEXT =
  /(?<![A-Za-z0-9])(?=[A-Za-z]*\d)[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9])(?!\w*__)/g;

/**
 * Fifteen digits: a time in microseconds, the figures after a decimal point, a
 * device's number, as a text writes them more often than an id of digits
 * alone. That one holds, past its key prefix and its instance, a count of
 * records whose first three characters are zeros.
 */
const DIGITS_OF_NO_ID = /^(?!\d{6}000)\d{15}$/;

/**
 * Whether a run of that shape is an id: one of eighteen characters whose
 * checksum holds, or one of fifteen, which carries none to tell.
 */
function isIdInText(found: string): boolean {
  if (found.length === 15) return !DIGITS_OF_NO_ID.test(found);
  return isValidSalesforceId18(found);
}

/**
 * A text with each record id it holds replaced where it stands: "duplicate
 * of 500…", a record's link. The checksum tells an id of eighteen characters
 * from a code of the same length; one of fifteen has none, and a run of
 * fifteen letters and digits with a digit in it is taken for one.
 *
 * @returns The text itself when it holds none.
 */
export function withRecordIdsReplaced(text: string, token: string): string {
  return text.replace(ID_IN_TEXT, (found) => (isIdInText(found) ? token : found));
}

/** Whether a text holds a record id, as {@link withRecordIdsReplaced} finds one. */
export function holdsRecordId(text: string): boolean {
  for (const found of text.matchAll(ID_IN_TEXT)) {
    if (isIdInText(found[0])) return true;
  }
  return false;
}
