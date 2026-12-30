/**
 * What tells an email address or a phone number, in a field's name and in a
 * text: read by the extension, which writes them so that they reach nobody,
 * and by the panel, which names them before it does. Each with words of its
 * own, the panel announced nothing of a `Tel__c` the run then replaced.
 */

import type { ForgeContactPointKind } from '../types/forge.types.js';
import { saysWhoseOrWhich, wordsOf } from './name-words.js';
import { plainDigits } from './plain-digits.js';

/**
 * The types a value is written in as text, beside the email and phone types:
 * a picklist or a checkbox named like a contact point holds a choice or a flag
 * (`Phone_Type__c`, `Email_Opt_Out__c`), and no address or number.
 */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/** The types that take no text: a field of one holds a count, a flag or a date, whatever its name. */
const TYPES_WITHOUT_TEXT: ReadonlySet<string> = new Set([
  'boolean',
  'int',
  'long',
  'double',
  'currency',
  'percent',
  'date',
  'datetime',
  'time',
]);

/** Whether a field of this type takes a text, so an address or a number written in one. */
export function takesText(type: string): boolean {
  return !TYPES_WITHOUT_TEXT.has(type.toLowerCase());
}

/**
 * Words of an API name that give a field to email addresses: in English and
 * French, a "correo" in Spanish, and what German, Dutch and English write in
 * one word.
 */
const EMAIL_WORDS: ReadonlySet<string> = wordsOf(
  'email emails mail mails courriel courriels',
  'correo emailadresse mailadresse emailadres mailadres emailaddress',
);

/**
 * Words that say one thing together, read as one word: an electronic mail in
 * Spanish, Portuguese and Italian, whose "correio" and "posta" alone are the
 * post, and the post itself, which a "correo postal" is.
 */
const SAID_TOGETHER: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bcorreos? electronicos?\b|\bcorreio elec?tronico\b|\bposta elettronica\b/g, 'correo'],
  [/\bcorreo (?:postal|certificado|ordinario|urgente|fisico)\b/g, 'post'],
];

/**
 * The recipients of an email, kept as text: an email message's `ToAddress`,
 * `CcAddress` and `BccAddress` hold the addresses it went to, under no word
 * that names one, and the `RelationAddress` of its relations each of them.
 */
const RECIPIENT_FIELDS: ReadonlySet<string> = new Set([
  'ToAddress',
  'CcAddress',
  'BccAddress',
  'RelationAddress',
]);

/**
 * Whether a field holds the recipients of an email: one that takes addresses
 * and nothing else, whatever a text of another name takes.
 */
export function holdsRecipients(apiName: string): boolean {
  return RECIPIENT_FIELDS.has(apiName);
}

/**
 * The address an email was sent from, as the platform copies it beside its
 * `FromAddress`: a customer's, for an email received. Its describe calls it a
 * restricted picklist, and it holds addresses its list does not have.
 */
export const VALIDATED_SENDER = 'ValidatedFromAddress';

/** Words of an API name that give a field to phone numbers, in English and French. */
const PHONE_WORDS: ReadonlySet<string> = wordsOf(
  'phone phones telephone tel mobile cell fax sms gsm whatsapp portable',
);

/**
 * Those that say nothing else in Spanish, Portuguese, German, Italian, Dutch
 * and Japanese written in Latin letters.
 */
const PHONES_ELSEWHERE: ReadonlySet<string> = wordsOf(
  'telefono telefonos telf tlf tlfn tfno telefone telefones telemovel telemoveis telefoni telefoons ' +
    'telefax denwa denwabango keitaidenwa keitaibango',
);

/**
 * What German and Dutch write in one word: "Telefon", "Kundentelefon",
 * "Handynummer", "Diensthandy". Never "Telefonat", which is a call, nor
 * "Telefonkosten", nor what only ends like one, "Hotelnummer".
 */
const PHONE_COMPOUND = new RegExp(
  [
    'telef(?:on|oon)$',
    '(?:telefoon|telefon|handy|^(?:tel|fax|mobil|mobiel|mobilfunk|festnetz|ruf|gsm))(?:nummern?|nummers|nr)$',
    '(?:dienst|firmen|privat|geschaefts|kunden|notfall|arbeits|zweit|haupt)handy$',
  ].join('|'),
);

/**
 * Words for a mobile in Spanish, Portuguese and Italian that follow what they
 * describe, and then say something else: a plan, a bank, a therapy,
 * `Plan_Movil__c`, `Terapia_Celular__c`. What comes after says whose it is.
 */
const MOBILES_AFTER_A_NOUN: ReadonlySet<string> = wordsOf(
  'movil moviles celular celulares cellulare cellulari fone',
);

/**
 * The same in German, Dutch and Japanese, which say something else before any
 * noun: "handy" is an English adjective, `Handy_Tip__c`, "mobil" an app's.
 */
const MOBILES_BEFORE_A_NOUN: ReadonlySet<string> = wordsOf('handy mobil mobiel keitai');

/**
 * What is said of a phone in those languages, and is no number of one: its
 * model, who sells the line, a dialling code, what was noted of a call.
 */
const OF_THE_PHONE: ReadonlySet<string> = wordsOf(
  'tipo tipos type typ soort modelo modello modell model marca marke merk brand operador operadora ' +
    'operatore anbieter aanbieder provider plan plano piano tarif tarifa tariffa contrato contratto ' +
    'vertrag abonnement imei sistema system app apps aplicacion aplicativo applicazione anwendung ' +
    'estado stato status horario nota notas note notiz notizen observaciones observacoes comentario ' +
    'comentarios bemerkung bemerkungen opmerking opmerkingen motivo prefijo prefisso prefixo vorwahl ' +
    'landesvorwahl codigo codice ouvido',
);

/** Whether a word says a phone and nothing else, in a language besides English and French. */
function isPhoneElsewhere(word: string): boolean {
  return PHONES_ELSEWHERE.has(word) || PHONE_COMPOUND.test(word);
}

/**
 * Whether a word of an API name says the field holds a phone, by itself or by
 * the words beside it. An English or a French one says it wherever it stands.
 * In the other languages, what is said of the phone says none
 * ({@link OF_THE_PHONE}), and a word for a mobile that is as often an
 * adjective says one where the words it goes with only say whose it is, or
 * which one: `Kunden_Handy__c`, `Movil_2__c`, `Numero_Celular__c`.
 *
 * @param words - The words of the name, as {@link apiNameWords} gives them.
 * @param at - Which of them is asked about.
 */
export function saysAPhone(words: readonly string[], at: number): boolean {
  const word = words[at];
  if (word === undefined) return false;
  if (PHONE_WORDS.has(word) || word.endsWith('phone')) return true;
  const isSure = isPhoneElsewhere(word);
  const followsANoun = MOBILES_AFTER_A_NOUN.has(word);
  if (!isSure && !followsANoun && !MOBILES_BEFORE_A_NOUN.has(word)) return false;
  const before = words.slice(0, at);
  const after = words.slice(at + 1);
  const leavesItOne = (beside: string): boolean =>
    saysWhoseOrWhich(beside) || isPhoneElsewhere(beside);
  const saysNothingOfIt = (beside: string): boolean => !OF_THE_PHONE.has(beside);
  if (isSure) return before.every(saysNothingOfIt) && after.every(saysNothingOfIt);
  return before.every(leavesItOne) && after.every(followsANoun ? saysNothingOfIt : leavesItOne);
}

/**
 * Words an API name holds without their accents: Setup draws the name from
 * the label and writes an underscore for a letter it does not take, so
 * "Prénom" gives `Pr_nom__c` and "Móvil" `M_vil__c`. Of the words the names
 * of people, phones and national numbers are read by, and of those that say
 * something of a paper, those that are cut in two and say nothing else so.
 */
const CUT_BY_AN_ACCENT: ReadonlyMap<string, string> = new Map([
  ['pr_nom', 'prenom'],
  ['t_l_phone', 'telephone'],
  ['num_ro', 'numero'],
  ['s_curit', 'securite'],
  ['identit', 'identite'],
  ['m_vil', 'movil'],
  ['tel_fono', 'telefono'],
  ['n_mero', 'numero'],
  ['electr_nico', 'electronico'],
  ['eletr_nico', 'eletronico'],
  ['telem_vel', 'telemovel'],
  ['c_njuge', 'conjuge'],
  ['c_dula', 'cedula'],
  ['cumplea_os', 'cumpleanos'],
  ['f_hrerschein', 'fuehrerschein'],
  ['gesch_ftlich', 'geschaeftlich'],
  ['pa_s', 'pais'],
  ['r_gimen', 'regimen'],
  ['r_gime', 'regime'],
  ['cat_gorie', 'categorie'],
  ['categor_a', 'categoria'],
  ['d_livrance', 'delivrance'],
  ['d_livr', 'delivre'],
  ['validit', 'validite'],
  ['expedici_n', 'expedicion'],
  ['emisi_n', 'emision'],
  ['situaci_n', 'situacion'],
  ['emiss_o', 'emissao'],
  ['expedi_o', 'expedicao'],
  ['situa_o', 'situacao'],
  ['g_ltig', 'gueltig'],
  ['g_ltigkeit', 'gueltigkeit'],
  ['beh_rde', 'behoerde'],
  ['direcci_n', 'direccion'],
  ['facturaci_n', 'facturacion'],
  ['env_o', 'envio'],
  ['poblaci_n', 'poblacion'],
  ['c_digo', 'codigo'],
  ['munic_pio', 'municipio'],
  ['endere_o', 'endereco'],
  ['cobran_a', 'cobranca'],
  ['stra_e', 'strasse'],
  ['citt', 'citta'],
  ['localit', 'localita'],
  ['g_nero', 'genero'],
  ['religi_n', 'religion'],
  ['religi_o', 'religiao'],
  ['nationalit_t', 'nationalitaet'],
  ['nazionalit', 'nazionalita'],
  ['staatsangeh_rigkeit', 'staatsangehoerigkeit'],
  ['staatsb_rgerschaft', 'staatsbuergerschaft'],
  ['ciudadan_a', 'ciudadania'],
  ['ra_a', 'raca'],
  ['afiliaci_n', 'afiliacion'],
  ['filia_o', 'filiacao'],
  ['orientaci_n', 'orientacion'],
  ['orienta_o', 'orientacao'],
  ['opini_n', 'opinion'],
  ['opini_o', 'opiniao'],
  ['pol_tica', 'politica'],
  ['pol_tico', 'politico'],
  ['invalidit', 'invalidita'],
  ['minusval_a', 'minusvalia'],
  ['defici_ncia', 'deficiencia'],
  ['sa_de', 'saude'],
  ['doen_a', 'doenca'],
  ['cl_nica', 'clinica'],
  ['cl_nico', 'clinico'],
  ['m_dica', 'medica'],
  ['m_dico', 'medico'],
  ['sangu_neo', 'sanguineo'],
]);
const CUT_WORD = new RegExp(
  `(?<![a-z0-9])(?:${[...CUT_BY_AN_ACCENT.keys()].join('|')})(?=s?(?:_|\\d|$))`,
  'gi',
);

/**
 * The words of an API name, lowercased: split at underscores, where a small
 * letter meets a capital and between letters and digits, with its suffix and
 * a namespace left out. `Notification_Email__c` reads "notification email",
 * `SuppliedPhone` "supplied phone", `ns__SMSNumber__c` "sms number", and
 * `WhatsApp__c` "whatsapp": its own capital split it into two words. A word
 * an accent cut in two is read whole ({@link CUT_BY_AN_ACCENT}).
 * Exported for the names of people the mode `everything` reads by their words
 * (`personNameWords`).
 */
export function apiNameWords(apiName: string): string[] {
  return apiName
    .replace(/__[a-z]+$/i, '')
    .replace(/^[a-z0-9]+__/i, '')
    .replace(CUT_WORD, (cut) => CUT_BY_AN_ACCENT.get(cut.toLowerCase()) ?? cut)
    .replace(/WhatsApp/g, 'Whatsapp')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

/**
 * Whether a field holds a contact point, and which: an email or a phone field
 * by its type, a text field by the words of its API name — the last of them
 * that names one, as a name ends on what it holds. The patterns of the
 * extension's detector read the words of a label: `\bemail\b` finds
 * "Notification Email" and never `Notification_Email__c`, whose words an
 * underscore joins, and no pattern names a number for texts like
 * `SMS_Number__c`. Any other type holds none, whatever its name, but for
 * {@link VALIDATED_SENDER}.
 *
 * @param apiName - The field's API name.
 * @param type - Its Salesforce type, as the describe gives it.
 */
export function contactPointOf(apiName: string, type: string): ForgeContactPointKind | undefined {
  const lowerType = type.toLowerCase();
  if (lowerType === 'email') return 'email';
  if (lowerType === 'phone') return 'phone';
  if (apiName === VALIDATED_SENDER) return 'email';
  if (!TEXT_TYPES.has(lowerType)) return undefined;
  if (RECIPIENT_FIELDS.has(apiName)) return 'email';
  let read = apiNameWords(apiName).join(' ');
  for (const [together, word] of SAID_TOGETHER) read = read.replace(together, word);
  const words = read.split(' ');
  let kind: ForgeContactPointKind | undefined;
  for (const [at, word] of words.entries()) {
    if (EMAIL_WORDS.has(word) || word.endsWith('email')) kind = 'email';
    else if (saysAPhone(words, at)) kind = 'phone';
  }
  return kind;
}

/**
 * The second-level domains RFC 2606 reserves for examples, and the top-level
 * domains RFC 2606 and RFC 6761 reserve so that they are never delegated: no
 * mailbox under any of them belongs to anybody.
 */
const RESERVED_SECOND_LEVEL_DOMAINS: readonly string[] = [
  'example.com',
  'example.net',
  'example.org',
];
const RESERVED_TOP_LEVEL_DOMAINS: readonly string[] = ['example', 'invalid', 'test'];

/**
 * Whether mail to this domain reaches nobody: it is one of the reserved
 * second-level domains or under one, or it ends in a reserved top-level domain.
 */
export function isReservedEmailDomain(domain: string): boolean {
  const host = domain.toLowerCase().replace(/\.$/, '');
  return (
    RESERVED_SECOND_LEVEL_DOMAINS.some(
      (reserved) => host === reserved || host.endsWith(`.${reserved}`),
    ) || RESERVED_TOP_LEVEL_DOMAINS.some((tld) => host.endsWith(`.${tld}`))
  );
}

/**
 * An email address inside any text: its local part, and its domain. The local
 * part starts where a run of the characters it may hold starts, so a long run
 * with no '@' in it is read once and not once per character.
 */
export const EMAIL_ADDRESS =
  /(?<![\p{L}\p{N}._%+-])([\p{L}\p{N}._%+-]+)@((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+\p{L}{2,63})(?![\p{L}\p{N}-])/gu;

const PHONE_FIELD = /phone|mobile|fax|telef|^tel$/i;

/**
 * Whether a record's value is read as a phone number by its field's name
 * alone, without its `__c` or `__pc` suffix: `Phone`, `MobilePhone`, `Fax`,
 * `Telefono__c`, `Tel__c`, and what gives a text to one, `Celular__c`.
 */
export function namesAPhone(apiName: string): boolean {
  return (
    PHONE_FIELD.test(apiName.replace(/__p?c$/i, '')) ||
    contactPointOf(apiName, 'string') === 'phone'
  );
}

const PHONE_CHARACTERS = /^\+?[\d ()./-]+$/;

/** Whether a value is made of nothing but a phone number's characters, a digit of any script among them. */
export function isWholePhone(value: string): boolean {
  const read = plainDigits(value);
  return /\d/.test(read) && PHONE_CHARACTERS.test(read.trim());
}

/** The digits a number to dial has at least, in a text named for a phone. */
const LEAST_DIGITS_IN_A_TEXT = 7;

/** Whether a text named for a phone holds an extension or a code, too short for a number to dial. */
export function isShortOfAPhone(text: string): boolean {
  return plainDigits(text).replace(/\D/g, '').length < LEAST_DIGITS_IN_A_TEXT;
}

/**
 * Whether the whole of a value is the number of its field: any in a phone
 * field, and in a text named for one (`SMS_Number__c`) what has the digits of
 * a number to dial.
 *
 * @param type - The field's Salesforce type, as the describe gives it.
 */
export function isNumberOfPhoneField(apiName: string, type: string, value: string): boolean {
  if (contactPointOf(apiName, type) !== 'phone' || !isWholePhone(value)) return false;
  return type.toLowerCase() === 'phone' || !isShortOfAPhone(value);
}

/**
 * A number written to be dialled, inside free text: in international form
 * (+33 …), with an area code in brackets ((415) …), national with its leading
 * 0 (06 12 34 56 78), in the North American 3-3-4 grouping, or in the national
 * forms of Spain and Brazil, which have no leading 0: a Spanish number's nine
 * digits from 6 to 9 grouped 3-3-3 or 3-2-2-2 (912 345 678, 612 34 56 78),
 * and a Brazilian one's area code before a hyphenated number (11 91234-5678).
 * Its digit groups are joined by one separator, or follow a bracket: the full
 * stop ending a sentence does not join the next one's figures to it, and no
 * run of digits can be split two ways, which would let a long one stall the
 * match. A run of digits written any other way — an amount, an IBAN, a SIRET —
 * is left as it is: turned into a phone number it would be corrupted for
 * nothing. Written for the digits 0 to 9, it is matched against a text read by
 * `plainDigits`, or replaced in one by `replaceInPlainDigits`: the digits of
 * another script are no `\d`. A Spanish number is grouped as an amount written with spaces is, so
 * one next to a currency sign, followed by decimals or by more digit groups is
 * read as the amount or the identifier it is. None starts inside a word, an
 * email address or a longer run of digit groups.
 */
export const WRITTEN_PHONE =
  /(?<![\w+.@-])(?<!\d )(?:(?:\+\d+|\(\d{1,4}\)|0\d*)(?:[ ./-]?\(\d+\)|[ ./-]\d+|(?<=\))\d+)*|\d{3}[ .-]\d{3}[ .-]\d{4}|(?<![€$£¥] ?)(?:[6-9]\d{2}(?<sep>[ .-])\d{3}\k<sep>\d{3}|[6-9]\d{2} \d{2} \d{2} \d{2}|[1-9]{2} (?:9 ?)?\d{4}-\d{4})(?![ ./,-]?\d| ?[€$£¥%]))(?![\w@])/g;

/** A date, which a national number's leading 0 and its separators would otherwise take for one. */
const DATE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;

/**
 * Digits a phone number written in text has at least, and at most: fewer is a
 * short code or a fragment, more is longer than E.164 lets a number be.
 */
const PHONE_DIGITS = { least: 8, most: 15 } as const;

/** Whether a match of {@link WRITTEN_PHONE} has a phone number's digits, and is not a date. */
export function isWrittenPhone(number: string): boolean {
  const digits = number.replace(/\D/g, '').length;
  return digits >= PHONE_DIGITS.least && digits <= PHONE_DIGITS.most && !DATE.test(number);
}
