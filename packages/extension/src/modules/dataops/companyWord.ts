/**
 * Whether the word a company's name also is stands in a text for itself, on
 * the records of that company: "Total: 12 500 EUR", "Next step: call", "PO Box
 * 123", "Free shipping". Such a name is read as its record writes it, its
 * capitals included, and each of these has them by its place.
 *
 * It is the company after a label that says one, "Client: Total", before what
 * someone does, "Total called", and wherever nothing beside it says the word,
 * "chez Total", "Total - renewal" (`wordItself`).
 *
 * Pure: a text and where the name stands in it, a yes or a no out.
 */

import { asATextNames } from './companyShortNames.js';
import { folded } from './firstNameAlone.js';
import { doesSomething } from './lastNameAlone.js';
import type { KnownValue } from './textRedaction.js';
import { saysItself } from './wordItself.js';

/** How far beside it a company is told. */
const REACH = 48;

/** A label a company stands after, "Client: Total", and what one says of a company, "chez Total". */
const OF_A_COMPANY =
  /(?<![\p{L}\p{M}])(?:(?:account|company|customer|client|cliente|kunde|kunden|supplier|fournisseur|lieferant|proveedor|fornecedor|vendor|partner|partenaire|compte|soci[ée]t[ée]|entreprise|firma|unternehmen|konto|cuenta|empresa|conta|azienda|organi[sz]ation|employer|employeur)[^\S\r\n]*:?|chez|at|bei|with|avec|mit|con|com)[^\S\r\n]+$/iu;

/** Whether what a company is called by is the word it also is there, and not the company. */
export function saysACompanysWord(text: string, start: number, end: number): boolean {
  if (OF_A_COMPANY.test(text.slice(Math.max(0, start - REACH), start))) return false;
  if (doesSomething(text.slice(end, end + REACH))) return false;
  const words = (text.slice(start, end).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map(folded);
  return saysItself({ text, start, end, word: words.join(' ') }) !== undefined;
}

/** Whether a field holds the name of a company, of a record that holds no last name. */
const isOfACompany = ({ field, whole }: KnownValue, isSomeone: boolean): boolean =>
  field === 'Company' || (field === 'Name' && whole !== true && !isSomeone);

/**
 * The name a record holds of its own company, read as a text tied to that
 * company is for it: "total", in the description of the account Total, is a word.
 *
 * @param isSomeone - Whether the record holds the last name of someone.
 */
export function asItsCompany(value: KnownValue, isSomeone: boolean): KnownValue {
  if (value.asWritten || !isOfACompany(value, isSomeone)) return value;
  const { asWritten } = asATextNames(value.original);
  return asWritten ? { ...value, asWritten } : value;
}
