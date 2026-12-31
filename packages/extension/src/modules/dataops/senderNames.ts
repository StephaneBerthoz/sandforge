/**
 * Whether the name whoever wrote in gave is their own, by the address they
 * gave beside it: "Zoe Bell" at `zoe.bell@acme.example` is Zoe Bell, whom any
 * text of the run may name; "Microsoft Teams" at `noreply@teams.example` is a
 * tool, and "Help Desk" at `help.desk@acme.example` a shared box, that a text
 * about something else names for what they are.
 *
 * A name is someone's where the part of the address before its `@` holds both
 * the first and the last name, whole, in either order. Not where a word of
 * the name or of that part is one a service, a shared box or a program is
 * called by, nor where the address's domain is named so too: `acme.paris` at
 * `acme.example` is an office. In doubt, no: the name is then looked for in
 * the texts about its own message alone, and the run says how many are.
 *
 * And the made-up name they take: that of their record, where the run holds
 * one of that name (`nameOfTheirRecord`), else one for each address
 * (`madeUpSender`).
 *
 * Pure: folded words and an address in, a yes, a no or a name out.
 */

import type { AutopilotAnonymizationRule } from '@sandforge/shared';

import { type AddressBook, addressesOf } from '../../core/common/contactPointLists.js';
import { addressOfASender, namesSomeoneElse } from './everyPersonalField.js';
import type { NamesAround } from './textRedaction.js';
import { plainLetters } from './lettersFolded.js';

const setOf = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Words a shared box, a service or a program is called by, without accents, in the languages the texts are read in. */
const NOBODY: ReadonlySet<string> = setOf(`
  help helpdesk desk support service services team teams office offices front back reception sales
  marketing billing account accounts accounting payable receivable finance finances invoice invoices
  invoicing payment payments payroll treasury purchasing procurement purchase purchases order orders
  shipping delivery deliveries logistics warehouse supply chain store stores shop shops customer
  customers client clients contact contacts care success relations public press media news newsletter
  newsletters communication communications event events booking bookings reservation reservations
  travel travels job jobs career careers recruiting recruitment talent human resources people hr
  legal compliance privacy data protection security safety quality control audit risk operations
  operation maintenance facilities facility property properties building project projects product
  products engineering technical tech it network networks system systems server admin administration
  administrator info information general main central corporate group company department division
  branch region regional international global national local web website webmaster online internet
  digital cloud app apps mail mails mailer mailbox email emails inbox postmaster daemon bot robot
  noreply reply donotreply no notification notifications alert alerts update updates reminder
  reminders calendar meeting meetings room rooms conference lab labs training academy education
  school college university library museum hospital clinic pharmacy medical health dental hotel
  restaurant association foundation council committee board partner partners partnership supplier
  suppliers vendor vendors investor investors member members membership community forum survey
  surveys feedback complaint complaints claims warranty return returns repair repairs parts rental
  rentals lost found fleet garage transport workshop studio agency agencies test tests demo user
  users dev devs developer developers devops ops api power workspace drive docs sign forms monitoring
  azure microsoft google amazon aws adobe zoom slack jira confluence github gitlab salesforce
  linkedin facebook instagram whatsapp docusign dropbox outlook sharepoint excel oracle sap
  accueil standard aide assistance equipe direction commercial commerciale vente ventes achat achats
  compta comptabilite facturation facture factures paiement paie tresorerie juridique ressources
  humaines rh recrutement emploi emplois presse medias evenements livraison livraisons logistique
  expedition entrepot magasin boutique atelier technique informatique securite qualite clientele
  relation secretariat gestion agence agences bureau siege mairie ecole universite hopital clinique
  pharmacie cabinet syndicat conseil comite formation sav apres
  kundenservice kundendienst kundenbetreuung vertrieb verkauf einkauf buchhaltung rechnung rechnungen
  empfang zentrale buero buro personal personalabteilung bewerbung bewerbungen technik versand lager
  werkstatt verwaltung sekretariat geschaeftsstelle geschaftsstelle datenschutz sicherheit qualitat
  atencion cliente clientes ventas compras contabilidad facturacion recursos humanos soporte tecnico
  administracion recepcion oficina equipo tienda almacen pedidos reservas prensa comunicacion calidad
  seguridad servicio servicios
  assistenza servizio servizi clienti vendite acquisti amministrazione contabilita segreteria ufficio
  risorse umane stampa magazzino negozio
  atendimento vendas financeiro suporte recepcao equipe
  klantenservice verkoop inkoop administratie receptie boekhouding
`);

/** Whether a word is one a shared box, a service, a tool or a company is called by, folded. */
export const isAWordOfNobody = (word: string): boolean => NOBODY.has(word);

/** An address: the part before its `@`, a tag after a plus left out, and its domain. */
const ADDRESS = /^([^\s@+]+)(?:\+[^\s@]*)?@([^\s@]+)$/;

/** The words of a part of an address, without their accents, its digits left out: "zoe.bell2" is zoe and bell. */
function wordsOf(part: string): string[] {
  return plainLetters(
    part
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}+/gu, ''),
    true,
  )
    .split(/[^\p{L}]+/u)
    .filter((word) => word !== '');
}

/** The shortest a first and a last name are read in an address: "J Bell" at `j.bell` says no first name. */
const SHORTEST = 2;

/**
 * Whether the address someone gave bears out the name they gave: see the
 * module's comment.
 *
 * @param firsts - The words of the first name, without case nor accents.
 * @param lasts - Those of the last name, so written.
 * @param address - What the record holds for the address, as read.
 */
export function isNamedByTheirAddress(
  firsts: readonly string[],
  lasts: readonly string[],
  address: unknown,
): boolean {
  if (typeof address !== 'string') return false;
  const [, before, domain] = ADDRESS.exec(address.trim()) ?? [];
  if (before === undefined || domain === undefined) return false;
  const first = firsts.join('');
  const last = lasts.join('');
  if (first.length < SHORTEST || last.length < SHORTEST) return false;
  const words = wordsOf(before);
  const name = [...firsts, ...lasts];
  if ([...name, ...words].some((word) => NOBODY.has(word))) return false;
  const joined = [first + last, last + first];
  // A domain of the same name is a company's, or an office of it.
  const domains = wordsOf(domain);
  if ([...name, ...joined].some((word) => word.length > SHORTEST && domains.includes(word))) {
    return false;
  }
  const holds = (whole: string, parts: readonly string[]): boolean =>
    words.includes(whole) || parts.every((part) => words.includes(part));
  return (
    joined.some((both) => words.includes(both)) || (holds(first, firsts) && holds(last, lasts))
  );
}

/**
 * The made-up name of whoever wrote in from an address, `fake_` and eight hex
 * digits drawn from it: the same on every message from it, whatever name each
 * gave. Drawn for each record, one person who sent ten emails read as ten.
 * Undefined where no address was given.
 *
 * @param book - The run's addresses, whose key it is drawn with.
 */
export function madeUpSender(
  address: unknown,
  book: Pick<AddressBook, 'drawn'>,
): string | undefined {
  const [from] = typeof address === 'string' ? addressesOf(address) : [];
  return from === undefined ? undefined : book.drawn(from).split('@')[0];
}

/**
 * What the run writes, on the record it copies of them, for whoever wrote in:
 * a contact who opened the case by a web form has one made-up name, on the
 * case as in its texts, not one of the form's own beside that of their record.
 *
 * @param fieldName - The field the name was read in; undefined where the caller does not know it.
 * @param held - The name, as read.
 * @param names - The people the record's texts are read for.
 * @param encoded - Whether the text it stands in is one of encoded words.
 * @returns Undefined for any other field, and for a name no one of the run bears.
 */
export function nameOfTheirRecord(
  fieldName: string | undefined,
  held: unknown,
  names: Pick<NamesAround, 'foundIn'> | undefined,
  encoded = false,
): string | undefined {
  if (!names || fieldName === undefined || !namesSomeoneElse(fieldName)) return undefined;
  if (typeof held !== 'string') return undefined;
  const name = held.trim();
  const [found] = names.foundIn(name, [], undefined, undefined, undefined, encoded);
  return found?.start === 0 && found.end === name.length ? found.replacement : undefined;
}

/** The field of that address, as a rule of a run in the mode `everything` carries it: nothing for any other name. */
export function nameOfAddressRule(
  fieldName: string,
): Pick<AutopilotAnonymizationRule, 'nameOfAddress'> {
  const nameOfAddress = addressOfASender(fieldName);
  return nameOfAddress === undefined ? {} : { nameOfAddress };
}
