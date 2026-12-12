/**
 * Redact, on a short text: a field of one line that a copy in the mode
 * `everything` reads for the personal data it holds, though no rule names it
 * (`shortTextsOf`).
 *
 * A short text holds codes more often than sentences: an order number of ten
 * digits, a product's reference, a barcode, a SIRET, an invoice or a build
 * number, alone or after a word that names it — "Commande 0123456789", "EAN
 * 3017620422003", "SIRET 732 829 320 00074". Read by the shapes a long text is
 * read by (`redactText`), each became a phone number, a social security
 * number or a card number. In a short text, a thing is replaced only where it
 * proves what it is, alone in the field or among other words:
 * - an email address;
 * - an IBAN whose check digits hold, run together or in groups of four;
 * - a French social security number of fifteen characters whose key holds, a
 *   US one as it is written;
 * - a card number of fifteen to nineteen digits that passes Luhn;
 * - a number written after its country code, of eight digits or more;
 * - a value the run writes over on the record — a name, an email, a phone —,
 *   a phone in any layout by its last eight digits.
 * Each takes what a long text takes there (`redactText`). Anything else stays
 * as it was read: a number of any length and layout, and the name of someone
 * the record does not hold.
 *
 * A value the run empties is not looked for, nor one of fewer than three
 * characters: found as a word, a state or a country code — "IT", "DE", "IN" —
 * took "Head of IT" and "Directeur de la communication" for the record's. Nor
 * is a placeholder a record holds for a name — "Unknown", "N/A", "TBD",
 * "None", whatever the case. A first name that is a common word is: which
 * field a value came from is not known here, and "Dean" took "Dean of
 * Students" for the record's.
 */

import {
  IBAN_PATTERN_SOURCE,
  ibanLengthAt,
  passesLuhn,
} from '../../core/precheck/paymentIdentifiers.js';
import {
  isContactPointValue,
  redactText,
  withinLength,
  type KnownValue,
  type RedactionOptions,
} from './textRedaction.js';

/** An email address within a text, as redact finds one. */
const ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;

/** Where an IBAN may start: its country, its check digits, the rest run together or in groups. */
const IBAN = new RegExp(`\\b${IBAN_PATTERN_SOURCE}\\b`, 'g');

/**
 * A French social security number of fifteen characters, its key included,
 * with or without spaces: sex, year, month, department — Corsica's 2A and 2B
 * among them —, town, order, key.
 */
const NIR_WITH_KEY =
  /(?<![\p{L}\p{N}])[1-478] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}(?![\p{L}\p{N}])/gu;

/**
 * A number as a text writes one, as redact reads one: digits with a space, a
 * dot or a dash between them, a leading `+`, an area code in brackets.
 */
const NUMBER =
  /(?<![\p{L}\p{N}+])(?:\+ ?)?(?:\(\d{1,4}\) ?)?\d(?:[ .-]?\d|[ .-]?\(\d{1,4}\)[ .-]?\d)*(?![\p{L}\p{N}])/gu;

/** A link: what it holds is its own. */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** A US social security number as it is written. */
const US_SSN = /^\d{3}-\d{2}-\d{4}$/;

/** A stretch of the text that proves to be personal data. */
interface Span {
  start: number;
  end: number;
}

/** Whether a French social security number's key is the one its first thirteen characters give. */
function nirKeyHolds(written: string): boolean {
  const nir = written.replace(/ /g, '');
  // Corsica's departments count as 19 and 18 for the key.
  const body = nir.slice(0, 13).replace('2A', '19').replace('2B', '18');
  return 97 - Number(BigInt(body) % 97n) === Number(nir.slice(13));
}

/** The last eight digits of a number: a phone in any layout, with or without its country code. */
function phoneKey(number: string): string {
  return number.replace(/\D/g, '').slice(-8);
}

/**
 * Whether a number proves to be someone's: written after its country code, a
 * US social security number, the record's phone by its last eight digits, or
 * a card number that passes Luhn.
 */
function numberProves(number: string, phones: ReadonlySet<string>): boolean {
  const digits = number.replace(/\D/g, '');
  if (number.startsWith('+')) return digits.length >= 8;
  if (US_SSN.test(number)) return true;
  if (digits.length >= 8 && phones.has(digits.slice(-8))) return true;
  return !number.includes('(') && digits.length >= 15 && digits.length <= 19 && passesLuhn(digits);
}

/** A value found as whole words whatever their case, any spacing between them. */
function wordsPattern(original: string): RegExp {
  const words = original
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'giu');
}

/**
 * What a record holds for a name it does not know, never looked for, in lower
 * case. The same placeholder is typed in its other fields: a contact whose
 * last name was "Unknown" had "Unknown" in its department rewritten to the
 * name the run drew for it, and "N/A" in every field that held it.
 */
const PLACEHOLDERS: ReadonlySet<string> = new Set(['unknown', 'n/a', 'tbd', 'none']);

/**
 * The values of the record a short text is read for: those the run writes
 * over with a value of its own, of three characters or more, none of them a
 * placeholder ({@link PLACEHOLDERS}).
 */
function lookedFor(values: readonly KnownValue[]): KnownValue[] {
  return values.filter((value) => {
    const original = value.original.trim();
    return (
      typeof value.masked === 'string' &&
      value.masked !== '' &&
      original.length >= 3 &&
      original !== value.masked &&
      !PLACEHOLDERS.has(original.toLowerCase())
    );
  });
}

/** The stretches of a text that prove to be personal data, the first to start winning, the longest of those. */
function provenSpans(text: string, known: readonly KnownValue[]): Span[] {
  const spans: Span[] = [];
  const links = [...text.matchAll(LINK)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
  const inLink = (at: number): boolean => links.some(([start, end]) => at >= start && at < end);
  const add = (start: number, length: number): void => {
    if (!inLink(start)) spans.push({ start, end: start + length });
  };
  for (const match of text.matchAll(ADDRESS)) add(match.index, match[0].length);
  const iban = new RegExp(IBAN.source, 'g');
  for (let found = iban.exec(text); found !== null; found = iban.exec(text)) {
    const length = ibanLengthAt(found[0]);
    if (length === undefined) {
      iban.lastIndex = found.index + 1;
      continue;
    }
    add(found.index, length);
    iban.lastIndex = found.index + length;
  }
  for (const match of text.matchAll(NIR_WITH_KEY)) {
    if (nirKeyHolds(match[0])) add(match.index, match[0].length);
  }
  const phones = new Set<string>();
  const words: KnownValue[] = [];
  for (const value of known) {
    if (!isContactPointValue(value.original)) words.push(value);
    else if (!value.original.includes('@')) phones.add(phoneKey(value.original));
  }
  for (const match of text.matchAll(NUMBER)) {
    if (numberProves(match[0], phones)) add(match.index, match[0].length);
  }
  for (const value of words) {
    for (const match of text.matchAll(wordsPattern(value.original.trim()))) {
      add(match.index, match[0].length);
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Span[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start < at) continue;
    kept.push(span);
    at = span.end;
  }
  return kept;
}

/**
 * A short text with the personal data it proves to hold replaced, and the
 * rest as it was read (see the module's comment). Given its field's length,
 * the redacted text is held to it.
 *
 * @returns The text itself when nothing in it is replaced.
 */
export function redactShortText(text: string, options: RedactionOptions): string {
  if (text.trim() === '') return text;
  const known = lookedFor(options.known ?? []);
  const spans = provenSpans(text, known);
  if (spans.length === 0) return text;
  let redacted = '';
  let at = 0;
  for (const { start, end } of spans) {
    // What a long text takes there: a token, an address or a number of the
    // run's own, or what the run wrote over the record's value.
    redacted +=
      text.slice(at, start) + redactText(text.slice(start, end), { known, digest: options.digest });
    at = end;
  }
  redacted += text.slice(at);
  const held = withinLength(redacted, options.length);
  return held === text ? text : held;
}
