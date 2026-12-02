/**
 * What tells an IBAN and a card number from a code that only looks like one:
 * the checks the numbers carry themselves.
 *
 * Two capitals, two digits and a run of letters and digits was taken for an
 * IBAN: read on a scratch org, the subjects of its sample cases, which name a
 * product and hold ids, came out as bank details, and the masking proposed to
 * hash them. An IBAN starts with a country that gives IBANs, is as long as
 * that country writes them, and its check digits make the whole number leave
 * 1 when divided by 97 (ISO 13616); a card number passes the Luhn check. A
 * code of the right shape that fails them is a code, and stays.
 *
 * Read by the personal data detector, which names a field from its values,
 * and by redact, which takes an IBAN or a card number out of a text.
 */

/**
 * How many characters each country's IBAN has, its country and check digits
 * included, as the IBAN registry lists them.
 */
export const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  AZ: 28,
  BA: 20,
  BE: 16,
  BG: 22,
  BH: 22,
  BI: 27,
  BR: 29,
  BY: 28,
  CH: 21,
  CR: 22,
  CY: 28,
  CZ: 24,
  DE: 22,
  DJ: 27,
  DK: 18,
  DO: 28,
  EE: 20,
  EG: 29,
  ES: 24,
  FI: 18,
  FK: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GE: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  GT: 28,
  HN: 28,
  HR: 21,
  HU: 28,
  IE: 22,
  IL: 23,
  IQ: 23,
  IS: 26,
  IT: 27,
  JO: 30,
  KW: 30,
  KZ: 20,
  LB: 28,
  LC: 32,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  LY: 25,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MN: 20,
  MR: 27,
  MT: 31,
  MU: 30,
  NI: 28,
  NL: 18,
  NO: 15,
  OM: 23,
  PK: 24,
  PL: 28,
  PS: 29,
  PT: 25,
  QA: 29,
  RO: 24,
  RS: 22,
  RU: 33,
  SA: 24,
  SC: 31,
  SD: 18,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  SO: 23,
  ST: 25,
  SV: 28,
  TL: 23,
  TN: 24,
  TR: 26,
  UA: 29,
  VA: 22,
  VG: 24,
  XK: 20,
  YE: 30,
};

/**
 * Where an IBAN may start and run: a country of {@link IBAN_LENGTHS}, two
 * check digits, then letters and digits run together or in groups of four.
 * A pattern finds the candidates; {@link ibanLengthAt} says which is one.
 */
export const IBAN_PATTERN_SOURCE = `(?:${Object.keys(IBAN_LENGTHS).join('|')})\\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?`;

/** The remainder of an IBAN, its first four characters moved to its end and its letters as numbers, by 97. */
function ibanRemainder(compact: string): number {
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = char >= 'A' && char <= 'Z' ? char.charCodeAt(0) - 55 : Number(char);
    remainder = (remainder * (value > 9 ? 100 : 10) + value) % 97;
  }
  return remainder;
}

/**
 * How many characters of `candidate`, from its start, are an IBAN: as many as
 * its country's IBAN has, the single spaces between its groups counted, and
 * only when its check digits hold. A word written after it is not counted.
 *
 * @returns The IBAN's length in `candidate`, or undefined when it holds none from its start.
 */
export function ibanLengthAt(candidate: string): number | undefined {
  const country = candidate.slice(0, 2);
  if (!Object.hasOwn(IBAN_LENGTHS, country)) return undefined;
  const length = IBAN_LENGTHS[country];
  let compact = '';
  let end = 0;
  while (end < candidate.length && compact.length < length) {
    const char = candidate[end];
    end += 1;
    if (char === ' ') continue;
    if (!/[A-Z0-9]/.test(char)) return undefined;
    compact += char;
  }
  if (compact.length < length || !/^[A-Z]{2}\d{2}/.test(compact)) return undefined;
  return ibanRemainder(compact) === 1 ? end : undefined;
}

/** A digit string passes the Luhn check card numbers carry. */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}
