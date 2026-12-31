/**
 * The first name of someone the run does not hold, beside a last name it just
 * replaced: "Tor Lindqvist", the husband of a contact, became "Tor Ashfield",
 * which names him as well as before to whoever knows the family.
 *
 * It is a word with its capital, on the same line, right before the last name
 * or right after it, "Lindqvist Tor", "Lindqvist, Tor", that people have for a
 * first name (`isAFirstName`); or, within a sentence and before the last name
 * alone, one no list knows: "avec Torvald Lindqvist". It is not:
 * - a civility, "Mme Lindqvist", nor what a text names a thing by,
 *   "Dossier Lindqvist", "Groupe Lindqvist";
 * - the verb a sentence starts with, "Will Lindqvist call?", "Mark Lindqvist
 *   as done", nor a month, "Lindqvist May 5";
 * - a town after the last name, "Lindqvist, Paris", nor the start of another
 *   full name, "Lindqvist, Paul Durand".
 *
 * Pure: a text and where the last name stands in it, where the first one does out.
 */

import { civilityBefore } from './civilities.js';
import { isAGermanWord, isAWordOfWork, isOfTheCalendar, readsAs } from './commonLastNames.js';
import { isAPlaceToo, isAVerbToo, joinsAList } from './commonWordNames.js';
import { BESIDE_REACH, folded } from './firstNameAlone.js';
import { isAFirstName } from './firstNamesKnown.js';
import { opensASentence } from './lastNameAlone.js';
import { titleBefore } from './titlesOfPeople.js';

/** A first name with its capital, two joined by a hyphen among them. */
const FIRST = String.raw`(\p{Lu}[\p{L}\p{M}]*(?:-\p{Lu}?[\p{L}\p{M}]+)?)`;

/** Right before it, their middle initial between them or not: "Tor K. Lindqvist". */
const BEFORE = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}'\u2019.&-])${FIRST}[^\S\r\n]+(?:\p{Lu}\.[^\S\r\n]*)?$`,
  'u',
);
const AFTER = new RegExp(
  String.raw`^([^\S\r\n]+|[^\S\r\n]*,[^\S\r\n]*)${FIRST}(?![\p{L}\p{M}\p{N}-])`,
  'u',
);

/** Another name right after a first one, and the word that joins a list: "Paul Durand", "Rose et Paul". */
const NAME_NEXT = /^[^\S\r\n]+\p{Lu}/u;
const WORD_NEXT = /^[^\S\r\n]+(\p{L}+|&)[^\S\r\n]+\p{Lu}/u;

/** A name written with its capital alone: "SAV Lindqvist" names a service. */
const CAPITAL_ALONE = /^\p{Lu}[\p{Ll}\p{M}]{2,}(?:-\p{Lu}?\p{Ll}+)?$/u;

/** The word before a first name no list knows, in lower case. */
const LOWER_BEFORE = /(?<![\p{L}\p{M}])(\p{Ll}[\p{Ll}\p{M}]*)[^\S\r\n]+$/u;

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Words a thing follows and no one's first name: an article, what German puts before a noun. */
const BEFORE_A_THING = setOf(`
  the a an this that our your his her its their my le la les l un une des du au aux ce cet cette ces
  notre votre leur nos vos mon ma mes son sa ses der die das den dem ein eine einen einem einer kein
  keine unser unsere ihr ihre sein seine mit fur von bei zum zur im am und oder wegen nach aus auf an
  uber gegen ohne vom beim ins ist hat el los las una unos unas al del su sus nuestro nuestra este
  esta o os as um uma do da dos das no na ao seu sua nosso nossa il lo gli
`);

/** What a text writes with a capital before the name of its client: no one's first name. */
const NAMES_A_THING = setOf(`
  dossier dossiers affaire affaires commande contrat facture devis projet groupe societe maison
  cabinet garage atelier hotel restaurant banque etablissements ets entreprise famille transports
  transport colis livraison reclamation relance rappel appel rendez reunion visite compte famille
  file case order contract invoice quote project group company house office family estate household
  account ticket request complaint delivery parcel meeting call visit follow bank store shop farm
  president directeur directrice director manager captain lieutenant general chef patron gerant gerante
  responsable assistant assistante secretaire veuve feu akte fall auftrag vertrag angebot firma familie
  gruppe projekt rechnung paket anruf termin geschaftsfuhrer leiter leiterin caso pedido contrato
  factura proyecto grupo sociedad familia casa cuenta llamada visita fatura projeto conta chamada
  attorney counsel coach sister brother sir lady lord saint aunt uncle
`);

/** Where a first name stands in a text. */
export type FirstNameBeside = [start: number, end: number];

/** Whether a first name is as well a word that starts a sentence: a verb, "Will", "Grant"; a month. */
const startsASentenceToo = (word: string): boolean =>
  isAVerbToo(word) || isOfTheCalendar(word) || readsAs(word) === 'small';

/** The first name right before a last name that starts at `start`; undefined for none. */
function firstNameBefore(
  text: string,
  start: number,
  everyTitle: boolean,
): FirstNameBeside | undefined {
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const read = BEFORE.exec(before);
  if (!read || civilityBefore(before) !== undefined) return undefined;
  // "Seen with Sgt Lindqvist": a title no list of first names knows.
  if (everyTitle && titleBefore(before, '', '') !== undefined) return undefined;
  const parts = folded(read[1]).split('-');
  const ahead = before.slice(0, read.index);
  const opens = opensASentence(ahead);
  const at = start - before.length + read.index;
  const there: FirstNameBeside = [at, at + read[1].length];
  if (parts.some(isAFirstName)) return opens && startsASentenceToo(parts[0]) ? undefined : there;
  if (opens || !CAPITAL_ALONE.test(read[1])) return undefined;
  const previous = folded(LOWER_BEFORE.exec(ahead)?.[1] ?? '');
  if (previous === '' || BEFORE_A_THING.has(previous)) return undefined;
  const isAThing = parts.some(
    (part) =>
      readsAs(part) !== 'name' ||
      NAMES_A_THING.has(part) ||
      isAWordOfWork(part) ||
      isAGermanWord(part),
  );
  return isAThing ? undefined : there;
}

/** The first name right after a last name that ends at `end`; undefined for none. */
function firstNameAfter(text: string, start: number, end: number): FirstNameBeside | undefined {
  const after = text.slice(end, end + BESIDE_REACH);
  const read = AFTER.exec(after);
  if (!read) return undefined;
  const [all, between, first] = read;
  const word = folded(first).split('-')[0];
  if (!isAFirstName(word) || startsASentenceToo(word) || isAPlaceToo(word)) return undefined;
  if (between.includes(',')) {
    // "Mme Lindqvist, Tor a appelé" goes on with someone else, as a list does.
    const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
    const next = after.slice(all.length);
    if (civilityBefore(before) !== undefined || NAME_NEXT.test(next)) return undefined;
    const joined = folded(WORD_NEXT.exec(next)?.[1] ?? '');
    if (joined === '&' || joinsAList(joined)) return undefined;
  }
  return [end + between.length, end + all.length];
}

/**
 * The first names beside a last name, before it and after it: see the module's comment.
 *
 * @param everyTitle - Whether a title is told by every one known (`titlesOfPeople`).
 */
export function firstNamesBeside(
  text: string,
  start: number,
  end: number,
  everyTitle = false,
): FirstNameBeside[] {
  const before = firstNameBefore(text, start, everyTitle);
  if (before) return [before];
  const after = firstNameAfter(text, start, end);
  return after ? [after] : [];
}
