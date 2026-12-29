/**
 * What goes with a last name replaced alone, so that no half of its person
 * is left beside the made-up one:
 *
 * - the initial of their first name, before it or after it: "J. Lindqvist",
 *   "J.-P. Martin", "Lindqvist J.", which becomes the one of the first name
 *   the run writes. An initial of no one the text is about stays, and "M.",
 *   which French writes for "Mr";
 * - the other name a hyphen joins to it, the one they took or go by:
 *   "Lindqvist-Berg" became "Ashfield-Berg", which cuts someone's name in two
 *   and leaves one half readable. What a hyphen joins and is no name stays:
 *   "Lindqvist-Vertrag", "dossier-Lindqvist", "Lindqvist-led".
 *
 * Pure: a text and where the last name stands in it, what else goes out.
 */

import { civilityBefore, isHonorificAfter } from './civilities.js';
import { isAParticle, isAWordOfWork } from './commonLastNames.js';
import { BESIDE_REACH, folded } from './firstNameAlone.js';

/** Something beside a last name, and what is written in its place. */
export interface PartBeside {
  start: number;
  end: number;
  replacement: string;
}

/**
 * The first letters of someone's first names, each followed by the one of
 * what the run writes for it, a space where it writes none: "jr" of Jean,
 * given the name Rory. Kept so for each person of a run, it weighs nothing.
 */
export function initialsOf(first: string | undefined, written: string | null): string {
  const letter = folded(first ?? '').charAt(0);
  if (!/\p{L}/u.test(letter)) return '';
  const given = folded(written ?? '').charAt(0);
  return letter + (/\p{L}/u.test(given) ? given : ' ');
}

/** What starts a word: no letter, number, apostrophe, hyphen nor dot before it. */
const STARTS = String.raw`(?<![\p{L}\p{M}\p{N}'\u2019.-])`;

/** Initials before a last name: with their dots whatever their case, "J.-P. ", or one capital alone, "J ". */
const INITIALS_BEFORE = new RegExp(
  String.raw`${STARTS}(?:(\p{L})\.(?:[^\S\r\n]?-?\p{L}\.){0,2}([^\S\r\n]*)|(\p{Lu})(?:-\p{Lu})?([^\S\r\n]+))$`,
  'u',
);

/** The same after it, "Lindqvist, J.", "LINDQVIST J": without its dot, where nothing goes on. */
const INITIALS_AFTER = new RegExp(
  String.raw`^([^\S\r\n]*,?[^\S\r\n]+)(\p{Lu})(?:\.(?:-?\p{Lu}\.){0,2}|(?=[^\S\r\n]*(?:$|[,;:/)\r\n])))(?![\p{L}\p{M}\p{N}])`,
  'u',
);

/** Capitals that are a word of a sentence as well, with no dot after: "A Lindqvist order", "Y García". */
const A_WORD = /^[AEIOUYÀ]$/;

/** The letter written for an initial, in its case; none where the run writes no first name; undefined for no one's. */
function writtenFor(letter: string, initials: string): string | undefined {
  const own = folded(letter);
  for (let at = 0; at < initials.length; at += 2) {
    if (initials[at] !== own) continue;
    const given = initials[at + 1].trim();
    return letter === letter.toLowerCase() ? given : given.toUpperCase();
  }
  return undefined;
}

/** The initial of their first name right before a last name that starts at `start`. */
function initialBefore(text: string, start: number, initials: string): PartBeside | undefined {
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const read = INITIALS_BEFORE.exec(before);
  if (!read) return undefined;
  const [all, dotted, spaces, bare, apart] = read;
  const letter = dotted ?? bare;
  if (bare !== undefined && A_WORD.test(bare)) return undefined;
  // "M. Martin" is Mr Martin, and "Dr M. Martin" is Marc.
  const ahead = before.slice(0, read.index);
  if (/^m$/i.test(letter) && civilityBefore(ahead) === undefined) return undefined;
  const given = writtenFor(letter, initials);
  if (given === undefined) return undefined;
  const written = given === '' ? '' : `${given}${dotted === undefined ? apart : `.${spaces}`}`;
  return { start: start - all.length, end: start, replacement: written };
}

/** The same right after one that ends at `end`. */
function initialAfter(text: string, end: number, initials: string): PartBeside | undefined {
  const read = INITIALS_AFTER.exec(text.slice(end, end + BESIDE_REACH));
  if (!read) return undefined;
  const [all, between, letter] = read;
  const given = writtenFor(letter, initials);
  if (given === undefined) return undefined;
  const dot = all.endsWith('.') ? '.' : '';
  return {
    start: end,
    end: end + all.length,
    replacement: given === '' ? '' : `${between}${given}${dot}`,
  };
}

/** The initial of someone's first name beside their last name, before it or after it; undefined for none. */
export function initialBeside(
  text: string,
  start: number,
  end: number,
  initials: string,
): PartBeside | undefined {
  if (initials === '') return undefined;
  return initialBefore(text, start, initials) ?? initialAfter(text, end, initials);
}

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** What a hyphen joins to the name of a client, a colleague or a family, and is no name. */
const NO_NAME = setOf(`
  account accounts agreement approved based brand call case cases claim claims contract controlled
  credit deal demo dispute driven event family file files final folder friendly funded house household
  invoice invoices issue led like loan made managed meeting only order orders owned paid parcel
  project proposal quote quotes related report request review run signed specific sponsored state style
  template test ticket type version visit website
  affaire appel avenant bis colis commande compte contrat courrier demande devis dossier facture
  famille fils groupe la lettre litige mail pere projet rappel reclamation relance rendez rdv reunion
  sinistre suivi ter visite vous
  akte akten angebot angebote anfrage anruf antrag auftrag auftrage bericht besprechung besuch
  bestellung beschwerde brief daten erben fall falle familie firma gmbh gruppe haus konto kunde kunden
  liste lieferung mappe paket pakete police projekt projekte protokoll rechnung rechnungen reklamation
  schaden schreiben seite termin termine thema unterlagen vertrag vertrage vorgang
  caso contrato cuenta expediente factura familia hijo llamada pedido proyecto conta fatura filho
  neto projeto chamada
  anti cher chere co contra contre ehemals el al ex herr frau mid mini mme mlle monsieur madame mr mrs
  multi neo nicht no non nouveau nouvelle post pre pro pseudo quasi sans semi sub super ultra vice
  st ste saint sainte san santa
`);

/** The parts a hyphen joins, right after a name and right before it. */
const JOINED_AFTER = /^(?:-\p{L}[\p{L}\p{M}'\u2019]*)+/u;
/** A name of several words after its particles: "Müller-Le Goff", "Müller-van der Berg". */
const PARTICLES_AFTER = /^-((?:\p{L}{1,4}[^\S\r\n]+){1,3})\p{Lu}[\p{L}\p{M}'\u2019]*/u;
const JOINED_BEFORE = /(?<![\p{L}\p{M}\p{N}'\u2019.&-])(?:\p{L}[\p{L}\p{M}'\u2019]*-)+$/u;

/** Whether a part joined to a last name is one as well: no initial, nor a word a text joins to anyone's. */
function isAName(part: string): boolean {
  const word = folded(part);
  return word.length > 1 && !NO_NAME.has(word) && !isAWordOfWork(word);
}

/** How many of the parts nearest to a name are names, a particle before one of them among them. */
function namesAmong(parts: readonly string[]): number {
  const end = parts.findIndex((part) => !isAName(part));
  let count = end === -1 ? parts.length : end;
  while (count > 0 && isAParticle(folded(parts[count - 1]))) count--;
  return count;
}

/** The names a hyphen joins to a last name, on both sides: each goes with it, and nothing is written for it. */
export function namesJoinedTo(text: string, start: number, end: number): PartBeside[] {
  const joined: PartBeside[] = [];
  if (text.charAt(start - 1) === '-') {
    const [all = ''] =
      JOINED_BEFORE.exec(text.slice(Math.max(0, start - BESIDE_REACH), start)) ?? [];
    // "Suivi-Lindqvist" and "suivi-Lindqvist": a name has its capital where the other has it.
    const isCapital = /^\p{Lu}/u.test(text.slice(start, end));
    const parts = all.split('-').slice(0, -1).reverse();
    const lower = isCapital ? parts.findIndex((part) => /^\p{Ll}/u.test(part)) : -1;
    if (lower !== -1) parts.length = lower;
    const taken = parts
      .slice(0, namesAmong(parts))
      .reduce((length, one) => length + one.length + 1, 0);
    if (taken > 0) joined.push({ start: start - taken, end: start, replacement: '' });
  }
  const after = text.slice(end, end + BESIDE_REACH);
  const particled = PARTICLES_AFTER.exec(after);
  if (
    particled?.[1]
      .trim()
      .split(/\s+/)
      .every((word) => isAParticle(folded(word)))
  ) {
    joined.push({ start: end, end: end + particled[0].length, replacement: '' });
  } else if (text.charAt(end) === '-' && !isHonorificAfter(after)) {
    const parts = (JOINED_AFTER.exec(after)?.[0] ?? '').split('-').slice(1);
    const taken = parts
      .slice(0, namesAmong(parts))
      .reduce((length, one) => length + one.length + 1, 0);
    if (taken > 0) joined.push({ start: end, end: end + taken, replacement: '' });
  }
  return joined;
}
