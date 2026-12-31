/**
 * Whether the word a company's name also is stands in a text for itself, on
 * the records of that company: "Total: 12 500 EUR", "Next step: call", "PO Box
 * 123", "Free shipping". Such a name is read as its record writes it, its
 * capitals included, and each of these has them by its place.
 *
 * It is the company after a label that says one, "Client: Total", before what
 * someone does, "Total called", and wherever nothing beside it says the word
 * and no other thing, "chez Total", "Total - renewal" (`wordItself`): a company
 * takes an article as a word does, "the Apple headquarters", "our Total
 * contact", and has numbers of its own, "Contrat Total 45 sites". What may be
 * either is the company: nothing lists it to read again.
 *
 * Pure: a text and where the name stands in it, a yes or a no out.
 */

import { asATextNames } from './companyShortNames.js';
import { folded } from './firstNameAlone.js';
import { doesSomething, mayDoSomething } from './lastNameAlone.js';
import type { KnownValue } from './textRedaction.js';
import { isAfterAnArticle, saysItself, saysMoney } from './wordItself.js';

/** How far beside it a company is told. */
const REACH = 48;

/** A label a company stands after, "Client: Total", "Product: Apple", and what one says of a company, "chez Total". */
const OF_A_COMPANY =
  /(?<![\p{L}\p{M}])(?:(?:brand|marque|marke|marca|make|products?|produits?|produkte?|productos?|produtos?|prodott[oi]|models?|mod[èe]les?|modell|modelos?|modello)[^\S\r\n]*:|(?:account|company|customer|client|cliente|kunde|kunden|supplier|fournisseur|lieferant|proveedor|fornecedor|vendor|partner|partenaire|compte|soci[ée]t[ée]|entreprise|firma|unternehmen|konto|cuenta|empresa|conta|azienda|organi[sz]ation|employer|employeur)[^\S\r\n]*:?|chez|at|bei|with|avec|mit|con|com)[^\S\r\n]+$/iu;

/** What one says of an amount, "the Total is wrong", and not of a place, "the Total is closed on Sundays". */
const SAID_OF_AN_AMOUNT =
  /^[^\S\r\n]+(?:(?:is|was|looks?|seems?|est|[ée]tait|semble|ist|war|es|era|est[áa]|[ée]|[èe])[^\S\r\n]+(?:(?:not|still|always|now|again|only|pas|encore|toujours|nicht|noch|no|n[ãa]o|non)[^\S\r\n]+)?(?:wrong|right|correct|incorrect|false|too|off|higher|lower|high|low|missing|empty|zero|different|due|\d|faux|fausse|juste|erron[ée]e?|diff[ée]rent|trop|vide|nul|falsch|richtig|zu|leer|incorrecto|correcto|err[óo]neo|errado|correto|sbagliato|corretto)|(?:does|did|do)(?:[^\S\r\n]+not|n['\u2019]t)[^\S\r\n]+(?:match|add|include|agree|change)|(?:should|must)[^\S\r\n]+be|includes?|excludes?|exceeds?|ne[^\S\r\n]+correspond|comprend|d[ée]passe|stimmt)(?![\p{L}\p{M}])/iu;

/** The articles of the languages that put one before a last name too, "le Total est faux". */
const ARTICLE = /(?<![\p{L}\p{M}\p{N}])(?:l[ea]s?|il|lo|gli|os?|as?)[^\S\r\n]+$/iu;

/** What a thing after its article is a part of, "the Black Box of the plane": no company is said to be of one. */
const OF_A_THING =
  /^[^\S\r\n]+of[^\S\r\n]+(?:the|an?|this|that|each|every|our|your)(?![\p{L}\p{M}])/iu;

/** Whether what a company is called by is the word it also is there, and not the company. */
export function saysACompanysWord(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - REACH), start);
  const after = text.slice(end, end + REACH);
  if (OF_A_COMPANY.test(before)) return false;
  if (doesSomething(after)) return false;
  const words = (text.slice(start, end).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).map(folded);
  const word = words.join(' ');
  const mayAct = mayDoSomething(after);
  if (saysItself({ text, start, end, word, mayAct, isACompany: true }) === 'word') return true;
  const isAThing = isAfterAnArticle(before);
  if (isAThing && OF_A_THING.test(after)) return true;
  return saysMoney(word) && (isAThing || ARTICLE.test(before)) && SAID_OF_AN_AMOUNT.test(after);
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
