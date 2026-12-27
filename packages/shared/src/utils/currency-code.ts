/** A currency by its ISO 4217 code: three capital letters. */
const CURRENCY_CODE = /^[A-Z]{3}$/;

/**
 * Whether `code` names a currency an org could activate. A record may hold a
 * `CurrencyIsoCode` that names none (`000`, read on a scratch org), which no
 * org can activate: it is set right on the record, in its own org.
 */
export function isCurrencyCode(code: string): boolean {
  return CURRENCY_CODE.test(code);
}
