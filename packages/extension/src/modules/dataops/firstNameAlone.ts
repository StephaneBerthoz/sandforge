/**
 * Whether a first name that stands alone in a text names the person it is
 * looked for: "Rappeler Marie demain" kept the name of the contact the task
 * is about, whom only "Marie Dupont" named.
 *
 * It is asked of a first name of the text's own record, or of someone that
 * record points at: whoever else is named Marie, a text about her says
 * nothing of them. It names her where it is written with its capital, and is
 * none of these:
 * - a word any sentence, a title or a calendar writes with a capital, "Dean
 *   of Students", "Grant request", "Due in May" (`isAWordAlone`);
 * - a town, a region or a country, "Livraison à Nancy", but beside a word that
 *   says someone, "Rappeler Nancy", "Nancy called" (`isAPlaceToo`);
 * - the start or the end of a compound name, "Jean-Marie";
 * - a saint, and what is named after one, "Saint-Pierre", "San Diego";
 * - a street, a school or a square, "place Victor Hugo", "Victoria Street",
 *   or a brand known by two names, "Thomas Cook" (`isKnownByBoth`).
 *
 * Someone else of the same first name, "Marie Martin" on a task about Marie
 * Dupont, takes it: a capital after a first name says a last name no better
 * than a day, "Call Marie Monday", or any noun of German.
 *
 * Pure: a text and where the name stands in it, a yes or a no out.
 */

import { isAPlaceToo, isAWordAlone, isKnownByBoth } from './commonWordNames.js';

const CAPITAL = /^\p{Lu}/u;

/** A word with its capital joined by a hyphen before, or after: a compound name's other half. */
const JOINED_BEFORE = /(?<![\p{L}\p{M}])\p{Lu}[\p{L}\p{M}]*-$/u;
const JOINED_AFTER = /^-\p{Lu}/u;

/** A saint's title, in the languages the texts are read in. */
const SAINT =
  /(?<![\p{L}\p{M}\p{N}])(?:saints?|saintes?|ste?|san|santa|santo|s[aã]o|sankt)[.\s-]+$/iu;

/** What makes a title of the word before it, whichever the word: "Dean of Students". */
const OF = /^\s+of\s/i;

/** Words, whatever their case, none within another. */
const words = (list: string, end: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${list.trim().split(/\s+/).join('|')})${end}`, 'iu');

/** What a street is called by, before its name. */
const STREET_BEFORE = words(
  'rue avenue av boulevard bd bld blvd all[ée]es? impasse quai calle avenida viale corso rua',
  '\\.?\\s+$',
);

/** What is named after someone, by both their names: alone, "Place Marie on hold" is a verb. */
const NAMED_AFTER = words(
  'place square cours route chemin pont port parc gare stade lyc[ée]e coll[èe]ge [ée]cole ' +
    'h[ôo]pital clinique universit[ée] institut fondation via piazza plaza pra[çc]a',
  '\\s+$',
);
const CAPITAL_AFTER = /^\s+\p{Lu}/u;

/** What a street, an airport or a county is called by, after its name. */
const STREET_AFTER =
  /^\s+(?:street|avenue|ave|road|rd|boulevard|blvd|airport|university|county)(?![\p{L}\p{M}])/iu;

/** What stands before someone: a call, a message, a greeting, the end of a letter, a title. */
const SOMEONE_BEFORE = words(
  'call(?:ed|ing)? phoned? e?mail(?:ed)? contact(?:ed|er|é|ée)? ask(?:ed)? tell told remind(?:ed)? ' +
    'meet met with dear hi hello thanks thank regards sincerely mrs? ms miss ' +
    'r?appel(?:er|é|ée|ez) relanc(?:er|é|ée) pr[ée]venir remercier avec bonjour ch[èe]re? merci ' +
    'cordialement cdt mme mlle madame mademoiselle monsieur ' +
    'llamar hola con gracias saludos sra? se[ñn]ora? ligar com ol[áa] obrigad[oa] ' +
    'mit hallo liebe[r]? danke gr(?:ü|ue)(?:ß|ss)en? frau herrn? ciao grazie ' +
    '(?:appel|e?mail|message|courriel|call|note)\\s+(?:de|from|to)',
  '[,.!]?\\s+$',
);

/** What someone does, right after their name: "Nancy called", "Florence nous a écrit". */
const SOMEONE_AFTER = new RegExp(
  "^\\s+(?:(?:(?:nous|vous|m['\u2019]|t['\u2019]|l['\u2019]|n['\u2019])\\s*)?a\\s+|has\\s+|had\\s+)?" +
    '(?:called|calls|said|says|asked|asks|told|wrote|writes|replied|replies|confirmed|approved|' +
    'signed|wants|wanted|r?appelée?|r?appelle|dit|demandée?|demande|répondu|répond|confirmée?|' +
    'confirme|écrit|signé|souhaite|veut|validé|refusé|llamó|dijo|pidió|ligou|disse|pediu)' +
    '(?![\\p{L}\\p{M}])',
  'iu',
);

/** The word right before a name and the one right after it, an apostrophe or spaces between. */
const WORD_BEFORE = /(\p{L}[\p{L}\p{M}]*)(?:\s+|\s*['\u2019]\s?)$/u;
const WORD_AFTER = /^\s+(\p{L}[\p{L}\p{M}]*)/u;

/** How far before and after a name the words beside it are read. */
const BESIDE_REACH = 40;

/** A word without its case nor its accents, as the words it is looked up among are. */
const folded = (word: string): string =>
  word
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

/**
 * Whether a first name names its person where it stands alone: see the
 * module's comment.
 *
 * @param text - The text, its spaces and hyphens written as such (`withPlainSeparators`).
 */
export function namesThemAlone(text: string, start: number, end: number): boolean {
  const name = text.slice(start, end);
  if (!CAPITAL.test(name)) return false;
  const before = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (JOINED_BEFORE.test(before) || JOINED_AFTER.test(after)) return false;
  if (SAINT.test(before) || OF.test(after)) return false;
  const first = folded(name);
  const next = folded(WORD_AFTER.exec(after)?.[1] ?? '');
  const isNext = CAPITAL_AFTER.test(after);
  if (STREET_BEFORE.test(before) || STREET_AFTER.test(after)) return false;
  if (isNext && (NAMED_AFTER.test(before) || isKnownByBoth(first, next))) return false;
  if (isAPlaceToo(first)) return SOMEONE_BEFORE.test(before) || SOMEONE_AFTER.test(after);
  return !isAWordAlone(first, folded(WORD_BEFORE.exec(before)?.[1] ?? ''), next);
}
