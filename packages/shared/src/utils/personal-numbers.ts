/**
 * What tells a person's number held by a field of numbers: a mobile typed in
 * a Number field, a social security, passport or card number. The one rule
 * every engine reads in the mode `everything`, beside the words that give a
 * text to a phone number (`contact-points.ts`), which it takes as they are.
 *
 * A number says less of itself than a text: `Mobile__c` is a phone, and
 * `Mobile_Usage__c`, `Nb_Portables__c`, `Card_Limit__c`, `Passport_Fee__c`
 * are counts and amounts under the same words. So the name has to say it
 * whole: what comes before the words says whose or which number it is, and
 * never how many or how much; what follows is a word for a number, a rank,
 * whose it is or where it rings, and nothing else.
 */

import { PHONE_WORDS, apiNameWords } from './contact-points.js';

/** What a field of numbers holds of a person. */
export type PersonalNumberKind =
  /** A phone number. */
  | 'phone'
  /** A number that identifies someone: social security, national identity, passport, driving licence. */
  | 'identity'
  /** The number of a payment card or of a bank account. */
  | 'account';

/** What a describe says of the numbers a field takes; each absent when it does not say. */
export interface NumberRoom {
  /** Its digits in all, decimals included. */
  precision?: number;
  /** Its decimals. */
  scale?: number;
  /** The digits of an integer. */
  digits?: number;
}

/**
 * The types a person's number is held as a number in. An amount and a
 * percentage hold none: they are written with a currency or a sign.
 */
const NUMBER_TYPES: ReadonlySet<string> = new Set(['double', 'int', 'long']);

/** Whether a field of the type holds a number that is neither an amount nor a percentage. */
export function isNumberType(type: string): boolean {
  return NUMBER_TYPES.has(type.toLowerCase());
}

/** The least room a number to dial, or one that identifies someone, takes. */
const LEAST_DIGITS = 8;

/** A list of words, written as a sentence is. */
function wordsOf(list: string): ReadonlySet<string> {
  return new Set(list.split(' '));
}

/**
 * Words that count what follows them, where one opens a name:
 * `Total_Phone__c`. And what counts wherever it stands before it: `nb`,
 * `nombre` and "number of" qualify nobody's phone.
 */
const COUNTING = wordsOf(
  'count counts qty quantity quantite total totals sum avg average moyenne max min maximum minimum',
);
const COUNTED = /\b(?:nb|nbr|nbre|nombre|(?:number|num|no|nr|count) of)\b/;

/** Whether a name says at its start that it counts, whatever it counts: `Number_Of_Calls__c`. */
const OPENS_A_COUNT = new RegExp(`^${COUNTED.source}`);

/**
 * Words for what something costs, or how long it is used, where one opens a
 * name and what costs follows it at once: `Cout_Portable__c`,
 * `Solde_Du_Compte_Bancaire__c`. In `Cost_Center_Phone__c` or
 * `Budget_Owner_Phone__c` they say whose phone it is.
 */
const COSTING = wordsOf(
  'cost costs cout couts price prices prix tarif fee fees frais amount amounts montant montants ' +
    'budget spend depense depenses expenses revenue revenu facture factures balance solde limit ' +
    'limite plafond rate rates taux quota usage conso consommation minutes heures duree forfait ' +
    'abonnement',
);

/** Words that join a cost to what costs, or say how often it is paid. */
const JOINING = wordsOf(
  'of the for per by de du des d la le les l par pour due monthly yearly annual weekly daily ' +
    'mensuel mensuelle annuel annuelle month week year day mois an',
);

/** Words that count or measure what stands before them, where one ends a name: `Phone_Count__c`, `Passport_Fee__c`. */
const MEASURING = wordsOf(
  'count counts counter nombre quantity qty quantite total totals sum avg average moyenne max min ' +
    'maximum minimum cost costs cout couts price prices prix tarif fee fees frais charges amount ' +
    'amounts montant montants budget spend spent expense expenses depense depenses revenue revenu ' +
    'facture factures usage consumption conso consommation minute minutes hour hours heure heures ' +
    'seconds secondes duration duree calls appels limit limits limite plafond balance solde rate ' +
    'rates taux score ratio percent pct pourcentage quota quotas points days jours weeks semaines ' +
    'months mois years annees age anciennete attempts tentatives clicks visits visites sessions ' +
    'downloads users utilisateurs',
);

/** Words that may follow such a one, and change nothing to it: `Phone_Minutes_Used__c`, `Passport_Fee_EUR__c`. */
const AFTER_A_MEASURE = wordsOf(
  'used sent received made utilisees utilises envoyes recus eur euro euros usd gbp chf ht ttc',
);

/** A word for a number, or its rank. */
const NUMBER_WORD = /^(?:number|num|no|nr|nbr|n|numero|nummer|identifier|\d+)$/;

/** What may follow the words that say it: whose number it is, which one, where it rings, its form. */
const WHICH_WORDS: ReadonlySet<string> = new Set(
  (
    'main principal principale primary secondary secondaire alternate alternative alt other autre ' +
    'preferred default backup new old nouveau ancien previous current first second last ' +
    'home domicile work office bureau business pro professional professionnel personal personnel ' +
    'perso private prive direct landline fixe fixed international intl national local emergency ' +
    'urgence client customer contact patient parent mother father mere pere spouse conjoint ' +
    'partner guardian tuteur assistant manager owner employee employe salarie agent holder ' +
    'titulaire beneficiary beneficiaire applicant candidate candidat member membre adherent ' +
    'person personne caller sender driver tenant locataire buyer seller lead ' +
    'raw clean cleaned formatted normalized full complete complet value valeur digits e de du d l la le of the'
  ).split(' '),
);

/** Words that say a number, among them, and are not of the same thing: `Loyalty_Card_Number__c`. */
const OTHER_CARDS =
  '(?<!\\b(?:sim|gift|loyalty|membership|member|business|score|report|rate|green|health|insurance|fidelite|cadeau) )';

/**
 * The words that name a number of a person's, the widest first, and whether
 * they say it whatever the field's room: a passport alone, a card or a bank
 * account may be a fee's or a sum's field, `Passport__c`; a social security
 * number is nothing else.
 */
const IDENTITY_NUMBERS: ReadonlyArray<{
  words: RegExp;
  kind: Exclude<PersonalNumberKind, 'phone'>;
  certain: boolean;
}> = [
  {
    words:
      /\b(?:ssn|nir|social ?security|securite ?sociale|secu(?: sociale)?|national ?id|national identity|cni)\b/,
    kind: 'identity',
    certain: true,
  },
  {
    words:
      /\b(?:passport|passeport|driver ?s? licen[cs]e|drivers licen[cs]e|driving licen[cs]e|permis (?:de )?conduire|identity card|id card|carte (?:nationale )?(?:d )?identite)\b/,
    kind: 'identity',
    certain: false,
  },
  { words: /\biban\b|^pan$|\bprimary account number\b/, kind: 'account', certain: true },
  {
    words: new RegExp(
      `\\b${OTHER_CARDS}(?:credit |debit |bank |payment )?card (?:number|num|no|nr|pan)\\b|` +
        '\\bnumero (?:de )?carte\\b(?! (?:fidelite|cadeau|sim))',
    ),
    kind: 'account',
    certain: true,
  },
  {
    words:
      /\b(?:credit ?card|debit card|payment card|carte (?:bancaire|(?:de )?credit)|bank ?account|compte bancaire)\b/,
    kind: 'account',
    certain: false,
  },
];

/** What is counted or paid for under its own name, one or several: `Card_Limit__c`, `Nb_Portables__c`. */
const COUNTABLE =
  /(?:phones?|telephones?|mobiles?|cells?|portables?|cards?|accounts?)$|^(?:tel|fax|sms|gsm|whatsapp|cartes?|comptes?|passe?ports?|licen[cs]es?|permis|ssn|nir|security|securite|id|identity|identite|cni|iban|pan)$/;

/** The words of an API name that give a number to a phone: `Phones__c` and `SMS__c` alone count them. */
function isPhoneWord(word: string): boolean {
  return (PHONE_WORDS.has(word) && word !== 'phones') || word.endsWith('phone');
}

/** What the words of a name say the field holds, and the words before and after those that say it. */
interface NamedThing {
  kind: PersonalNumberKind;
  /** Whether they say it whatever the field's room. */
  certain: boolean;
  before: readonly string[];
  after: readonly string[];
}

/**
 * The numbers of a person's a name speaks of, whatever it says of them: held,
 * counted or paid for. A bank account's manager has a phone, and both are
 * there: `Bank_Account_Manager_Phone__c`.
 */
function thingsNamed(words: readonly string[]): NamedThing[] {
  const joined = words.join(' ');
  const wordsIn = (text: string): string[] => text.split(' ').filter(Boolean);
  const things = IDENTITY_NUMBERS.flatMap(({ words: named, kind, certain }): NamedThing[] => {
    const found = named.exec(joined);
    if (!found) return [];
    const before = wordsIn(joined.slice(0, found.index));
    const after = wordsIn(joined.slice(found.index + found[0].length));
    return [{ kind, certain, before, after }];
  });
  const at = words.map(isPhoneWord).lastIndexOf(true);
  if (at < 0) return things;
  const phone = { before: words.slice(0, at), after: words.slice(at + 1) };
  return [...things, { kind: 'phone', certain: false, ...phone }];
}

/**
 * Whether the words before a phone, a passport or a card say how many there
 * are, or what one costs. Any other says whose or which one it is, a word
 * that measures elsewhere among them: `After_Hours_Phone__c`,
 * `Plan_Member_SSN__c`, `Users_Phone__c`.
 */
function countsWhatFollows(before: readonly string[]): boolean {
  const [first, ...between] = before;
  if (first === undefined) return false;
  if (COUNTING.has(first) || COUNTED.test(before.join(' '))) return true;
  return COSTING.has(first) && between.every((word) => JOINING.has(word));
}

/** Whether words after it leave it so: each a word for a number, or says which one it is. */
function mayFollow(words: readonly string[]): boolean {
  return words.every((word) => NUMBER_WORD.test(word) || WHICH_WORDS.has(word));
}

/** What the words of a name say the field holds, and whether they say it for sure. */
function namedBy(
  words: readonly string[],
): { kind: PersonalNumberKind; certain: boolean } | undefined {
  // A name ends on what it holds: what only says whose it is comes before.
  const named = thingsNamed(words).find(({ after }) => mayFollow(after));
  if (!named || countsWhatFollows(named.before)) return undefined;
  const { kind, certain, before, after } = named;
  const said = [...before, ...after].some((word) => NUMBER_WORD.test(word));
  // Texts are counted as often as they are sent to a number: `SMS__c`.
  const textsAlone = kind === 'phone' && words[before.length] === 'sms';
  if (textsAlone && !said && !before.some(isPhoneWord)) return undefined;
  return { kind, certain: certain || said };
}

/** The digits a field takes before its decimals; undefined where the describe does not say. */
export function wholeDigitsOf({ precision, scale, digits }: NumberRoom): number | undefined {
  if (digits !== undefined && digits > 0) return digits;
  return precision !== undefined && precision > 0 ? precision - (scale ?? 0) : undefined;
}

/**
 * Whether a field of numbers holds a person's number, and which, by its name
 * and by the room the describe gives it: `Mobile__c`, `NIR__c`,
 * `Passport_Number__c`, `Compte_Bancaire__c`.
 *
 * Where the name leaves a doubt — `Passport__c` may be what one costs — the
 * field has to take whole numbers of eight digits or more; and a phone is
 * never held in fewer. A describe that does not say leaves the name alone to
 * tell: a number taken for a person's is made up, one missed is copied.
 *
 * What the org computes or assigns is for the caller to leave out: no write
 * sets it.
 *
 * @param apiName - The field's API name.
 * @param type - Its Salesforce type, as the describe gives it.
 * @param room - The digits it takes, as the describe gives them.
 */
export function personalNumberOf(
  apiName: string,
  type: string,
  room: NumberRoom = {},
): PersonalNumberKind | undefined {
  if (!isNumberType(type)) return undefined;
  const named = namedBy(apiNameWords(apiName));
  if (!named) return undefined;
  const digits = wholeDigitsOf(room);
  const isRoomy = digits === undefined || digits >= LEAST_DIGITS;
  if (named.kind === 'phone' && !isRoomy) return undefined;
  if (named.certain) return named.kind;
  return isRoomy && (room.scale ?? 0) === 0 ? named.kind : undefined;
}

/**
 * Whether a field of numbers counts phones, passports or cards, or measures
 * them, by its name: `Phone_Count__c`, `Passport_Fee__c`, `Nb_Portables__c`.
 * The detector names such a field from a label, "Phone Count", and nothing it
 * holds is anyone's.
 *
 * Its name has to say both, what is counted and that it is: a word that
 * measures ends the name, or one that counts or costs opens it. Any other
 * leaves a doubt, and the field to the detector, which empties it.
 */
export function countsOrMeasures(apiName: string, type: string): boolean {
  if (takesNoNumber(type)) return false;
  const words = apiNameWords(apiName);
  if (namedBy(words)) return false;
  if (OPENS_A_COUNT.test(words.join(' '))) return true;
  const [named] = thingsNamed(words);
  const thing = named ? named.before.length : words.findIndex((word) => COUNTABLE.test(word));
  if (thing < 0) return false;
  if (countsWhatFollows(words.slice(0, thing))) return true;
  const last = words
    .slice(thing + 1)
    .filter((word) => !saysNothingOfAMeasure(word))
    .at(-1);
  return last !== undefined && MEASURING.has(last);
}

/** Whether a word at the end of a name leaves what is counted or measured as the words before say it. */
function saysNothingOfAMeasure(word: string): boolean {
  return /^\d+$/.test(word) || JOINING.has(word) || AFTER_A_MEASURE.has(word);
}

/** Whether a field of the type holds no number at all, an amount and a percentage among numbers. */
function takesNoNumber(type: string): boolean {
  return !isNumberType(type) && !['currency', 'percent'].includes(type.toLowerCase());
}
