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
 *   and leaves one half readable. It becomes the token, "Projet Orion-Lindqvist"
 *   being a project's name as well; it goes without a trace where the words
 *   are surely someone's, after a civility, a first name or its initial. What
 *   a hyphen joins and is no name stays: "Lindqvist-Vertrag",
 *   "Lindqvist-Renewal", "SAV-Lindqvist", and any part of a code, "SKU-LINDQVIST-4417".
 *
 * Pure: a text and where the last name stands in it, what else goes out.
 */

import { civilityBefore, isHonorificAfter } from './civilities.js';
import { isAParticle, isAWordOfWork } from './commonLastNames.js';
import { BESIDE_REACH, folded } from './firstNameAlone.js';
import { REDACTED_VALUE_TOKEN } from './textRedaction.js';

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
  account accounts agreement approved audit based brand bundle call case cases claim claims contract
  controlled credit deal demo dispute downgrade draft driven event expansion family file files final
  folder follow friendly funded hosting house household implementation invoice invoices issue kickoff
  led license licenses like loan made maintenance managed meeting migration new notes offboarding
  onboarding only opportunity opp order orders owned package paid parcel payment payments phase pilot
  plan project proposal purchase quote quotes refund related renewal renewals report request return
  returns review rollout run shipment signed specific sponsored state style subscription summary
  survey template tender test ticket training trial type update updates upgrade upgrades upsell
  version visit website workshop
  abonnement abonnements achat achats affaire annulation appel atelier avenant bilan bis chantier
  colis commande compte contrat copie courrier demande deploiement devis dossier echeance essai
  facture famille fiche fils formation groupe installation la lancement lettre licence licences litige
  livraison lot mail maintenance montee offre offres paiement paiements pere prolongation projet
  proposition rappel reclamation reconduction relance remboursement rendez renouvellement
  renouvellements resiliation retour retours reunion sinistre suivi ter travaux urgent visite vous
  abo akte akten angebot angebote anfrage anlage anruf antrag auftrag auftrage bericht besprechung
  besuch bestellung beschwerde brief daten einfuhrung entwurf erben erneuerung erweiterung fall falle
  familie firma gmbh gruppe gutschrift haus kauf konto kopie kunde kunden kundigung liste lieferung
  lizenz lizenzen mahnung mappe nachtrag paket pakete police projekt projekte protokoll rechnung
  rechnungen reklamation schaden schreiben schulung seite termin termine testphase thema umbau umzug
  unterlagen verkauf verlangerung verlaengerung vertrag vertrage vorgang wartung
  ampliacion caso compra contrato cotizacion cuenta devolucion entrega envio expediente factura
  familia formacion hijo instalacion licencia licencias llamada mantenimiento migracion oferta pago
  pagos pedido piloto propuesta prorroga proyecto reembolso renovacion renovaciones suscripcion
  ampliacao assinatura chamada conta devolucao extensao fatura filho formacao instalacao licenca
  licencas manutencao migracao neto pagamento pagamentos projeto proposta prorrogacao renovacao
  renovacoes treinamento
  api app ceo cfo crm csm csv cto doc docx dsi erp eurl faq gdpr hq hr inc it kyc llc ltd msa nda
  num pdf plc pmo poc qa rdv ref rfi rfp rfq rgpd rh rma sarl sas sasu sav sci sku sla tva vat
  vip xls xlsx
  anti cher chere co contra contre ehemals el al ex herr frau mid mini mme mlle monsieur madame mr mrs
  multi neo nicht no non nouveau nouvelle post pre pro pseudo quasi sans semi sub super ultra vice
  st ste saint sainte san santa
`);

/** An action, as four languages end it: "Extension", "Prolongation", "Kapazität". */
const AN_ACTION = /..(?:tion|sion|xion|itat)$/;

/** The parts a hyphen joins, right after a name and right before it. */
const JOINED_AFTER = /^(?:-\p{L}[\p{L}\p{M}'\u2019]*)+/u;
/** A name of several words after its particles: "Müller-Le Goff", "Müller-van der Berg". */
const PARTICLES_AFTER = /^-((?:\p{L}{1,4}[^\S\r\n]+){1,3})\p{Lu}[\p{L}\p{M}'\u2019]*/u;
const JOINED_BEFORE = /(?<![\p{L}\p{M}\p{N}'\u2019.&-])(?:\p{L}[\p{L}\p{M}'\u2019]*-)+$/u;

/** Letters in capitals beside a name that is not all in capitals: "SAV-Lindqvist", "Lindqvist-XL". */
const ACRONYM = /^\p{Lu}{1,4}$/u;

/** The words a hyphen joins to a name on both sides, whatever they are: a number among them makes a code. */
const CHAIN_BEFORE = /[\p{L}\p{M}\p{N}'\u2019_-]*$/u;
const CHAIN_AFTER = /^[\p{L}\p{M}\p{N}'\u2019_-]*/u;

/** How the parts beside a last name are read. */
interface Joined {
  /** The last name, as the text writes it. */
  name: string;
  /** Whether the words are surely someone's. */
  isSure: boolean;
}

/** Whether a part joined to a last name is one as well: no initial, nor a word a text joins to anyone's. */
function isAName(part: string, { name, isSure }: Joined): boolean {
  const word = folded(part);
  if (word.length < 2 || NO_NAME.has(word) || isAWordOfWork(word)) return false;
  return isSure || !(AN_ACTION.test(word) || (ACRONYM.test(part) && /\p{Ll}/u.test(name)));
}

/** How many of the parts nearest to a name are names, a particle before one of them among them. */
function namesAmong(parts: readonly string[], joined: Joined): number {
  const end = parts.findIndex((part) => !isAName(part, joined));
  let count = end === -1 ? parts.length : end;
  while (count > 0 && isAParticle(folded(parts[count - 1]))) count--;
  return count;
}

/** How many characters the parts nearest to a name that are names take, their hyphens among them. */
function lengthOfNames(parts: readonly string[], joined: Joined): number {
  return parts
    .slice(0, namesAmong(parts, joined))
    .reduce((length, one) => length + one.length + 1, 0);
}

/**
 * The names a hyphen joins to a last name, on both sides: each goes with it.
 * The token says so, but where the words are surely someone's.
 *
 * @param isSure - Whether they are, by what stands beside them; after a civility they are.
 */
export function namesJoinedTo(
  text: string,
  start: number,
  end: number,
  isSure = false,
): PartBeside[] {
  const ahead = text.slice(Math.max(0, start - BESIDE_REACH), start);
  const after = text.slice(end, end + BESIDE_REACH);
  if (!ahead.endsWith('-') && !after.startsWith('-')) return [];
  const chain = CHAIN_BEFORE.exec(ahead)?.[0] ?? '';
  if (/\p{N}/u.test(chain + (CHAIN_AFTER.exec(after)?.[0] ?? ''))) return [];
  const isCalled =
    isHonorificAfter(after) ||
    civilityBefore(ahead.slice(0, ahead.length - chain.length)) !== undefined;
  const name = text.slice(start, end);
  const read: Joined = { name, isSure: isSure || isCalled };
  const joined: PartBeside[] = [];
  if (ahead.endsWith('-')) {
    const [all = ''] = JOINED_BEFORE.exec(ahead) ?? [];
    // "Suivi-Lindqvist" and "suivi-Lindqvist": a name has its capital where the other has it.
    const parts = all.split('-').slice(0, -1).reverse();
    const lower = /^\p{Lu}/u.test(name) ? parts.findIndex((part) => /^\p{Ll}/u.test(part)) : -1;
    if (lower !== -1) parts.length = lower;
    const taken = lengthOfNames(parts, read);
    const replacement = read.isSure ? '' : `${REDACTED_VALUE_TOKEN}-`;
    if (taken > 0) joined.push({ start: start - taken, end: start, replacement });
  }
  const particled = PARTICLES_AFTER.exec(after);
  if (
    particled?.[1]
      .trim()
      .split(/\s+/)
      .every((word) => isAParticle(folded(word)))
  ) {
    joined.push({ start: end, end: end + particled[0].length, replacement: '' });
  } else if (after.startsWith('-') && !isHonorificAfter(after)) {
    const taken = lengthOfNames((JOINED_AFTER.exec(after)?.[0] ?? '').split('-').slice(1), read);
    const replacement = read.isSure ? '' : `-${REDACTED_VALUE_TOKEN}`;
    if (taken > 0) joined.push({ start: end, end: end + taken, replacement });
  }
  return joined;
}
