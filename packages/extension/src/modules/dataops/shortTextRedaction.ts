/**
 * Redact, on a short text: a field of one line that a copy in the mode
 * `everything` reads for the personal data it holds, though no rule names it
 * (`shortTextsOf`).
 *
 * A text of several words is one people write — "IBAN FR76 3000 …, Jeanne
 * Martinez", "call back on 06 12 34 56 78" — and is redacted as a long text
 * is (`redactText`): the same replacements, and what it does not recognize
 * stays, the name of someone the record does not hold among it.
 *
 * A value of one word is a code more often than a text: an order number of
 * ten digits, a product's reference, a barcode, which redact takes for a
 * phone number or a social security number, a code of thirteen digits
 * having the shape of a French one. Alone in its field, a word is replaced
 * only where it proves what it is: an email address in it, an IBAN whose
 * check digits hold, a French social security number of fifteen characters
 * whose key holds, a US one as it is written, a card number of fifteen to
 * nineteen digits that passes Luhn, a number written after its country code,
 * or a value the record holds in a field the run masks. Any other word stays
 * as it was read.
 */

import {
  IBAN_PATTERN_SOURCE,
  ibanLengthAt,
  passesLuhn,
} from '../../core/precheck/paymentIdentifiers.js';
import { knownValuesLeftIn, redactText, type RedactionOptions } from './textRedaction.js';

/** An email address within a word, as redact finds one in a text. */
const ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/u;

/** A word that may be an IBAN whole: its country, its check digits, the rest run together. */
const IBAN_WHOLE = new RegExp(`^${IBAN_PATTERN_SOURCE}$`);

/**
 * A French social security number of fifteen characters, its key included:
 * sex, year, month, department — Corsica's 2A and 2B among them —, town,
 * order, key.
 */
const NIR_WITH_KEY = /^([1-478]\d{2}(?:0[1-9]|1[0-2]|[2-9]\d)(?:\d{2}|2[AB])\d{6})(\d{2})$/;

/** A US social security number as it is written. */
const US_SSN = /^\d{3}-\d{2}-\d{4}$/;

/** A card number as one word: fifteen to nineteen digits. */
const CARD_DIGITS = /^\d{15,19}$/;

/** A number written after its country code: a phone. */
const INTERNATIONAL_NUMBER = /^\+[\d().-]+$/;

/** Whether a French social security number's key is the one its first thirteen characters give. */
function nirKeyHolds(body: string, key: string): boolean {
  // Corsica's departments count as 19 and 18 for the key.
  const digits = body.replace('2A', '19').replace('2B', '18');
  return 97 - Number(BigInt(digits) % 97n) === Number(key);
}

/** Whether a word alone in its field proves to be personal data, as a code never is. */
function provesPersonal(word: string, options: RedactionOptions): boolean {
  if (ADDRESS.test(word)) return true;
  if (IBAN_WHOLE.test(word) && ibanLengthAt(word) === word.length) return true;
  const nir = NIR_WITH_KEY.exec(word);
  if (nir && nirKeyHolds(nir[1], nir[2])) return true;
  if (US_SSN.test(word)) return true;
  if (CARD_DIGITS.test(word) && passesLuhn(word)) return true;
  if (INTERNATIONAL_NUMBER.test(word) && word.replace(/\D/g, '').length >= 8) return true;
  return knownValuesLeftIn(word, options.known ?? []).length > 0;
}

/**
 * A short text with the personal data it holds replaced, and the rest as it
 * was: redacted as a long text is when it holds several words, and a word
 * alone only where it proves to be personal data (see the module's comment).
 * Given its field's length, the redacted text is held to it.
 *
 * @returns The text itself when nothing in it is replaced.
 */
export function redactShortText(text: string, options: RedactionOptions): string {
  const word = text.trim();
  if (word === '') return text;
  if (!/\s/.test(word) && !provesPersonal(word, options)) return text;
  return redactText(text, options);
}
