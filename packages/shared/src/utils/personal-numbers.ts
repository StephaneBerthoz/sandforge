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

import { apiNameWords, saysAPhone } from './contact-points.js';
import {
  NUMBER_WORD,
  PEOPLE_WORDS,
  WHICH_BEFORE,
  WHOSE,
  saysWhichOne,
  saysWhoseOrWhich,
  wordsOf,
} from './name-words.js';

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

/**
 * Words that count what follows them, where one opens a name:
 * `Total_Phone__c`. And what counts wherever it stands before it: `nb`,
 * `nombre` and "number of" qualify nobody's phone.
 */
const COUNTING = wordsOf(
  'count counts qty quantity quantite total totals sum avg average moyenne max min maximum minimum',
  'cantidad cant suma promedio maximo minimo quantidade qtd qtde soma quantita somma massimo anzahl ' +
    'summe gesamt gesamtzahl durchschnitt aantal totaal totale',
);
const COUNTED =
  /\b(?:nb|nbr|nbre|nombre|cantidad|quantidade|quantita|anzahl|gesamtzahl|aantal|(?:number|num|no|nr|count) of)\b/;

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
  'costo costos coste costes gasto gastos precio precios tarifa tarifas cuota importe importes saldo ' +
    'consumo minutos custo custos preco precos conta fatura costi prezzo prezzi canone spesa spese ' +
    'importo bolletta minuti kosten preis preise gebuehr gebuehren betrag verbrauch guthaben rechnung ' +
    'minuten prijs verbruik tegoed bedrag factuur',
);

/** Words that join a cost to what costs, or say how often it is paid. */
const JOINING = wordsOf(
  'of the for per by de du des d la le les l par pour due monthly yearly annual weekly daily ' +
    'mensuel mensuelle annuel annuelle month week year day mois an',
  'del el do da di della dello degli delle von vom der die das fuer van het een mensual mensal ' +
    'mensile monatlich maandelijks anual annuale jaehrlich jaarlijks',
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

/** The same in several words: when it rings, or whom it reaches first. */
const WHICH_IN_WORDS =
  /\b(?:(?:after|out of|business|office|working|opening) hours|on call|(?:level|tier|niveau) \d+)\b/g;

/**
 * Words for a phone that say a channel too, a device or what is sent to one.
 * `Orders_Mobile__c` counts what was ordered on a mobile, `Stock_Portable__c`
 * what is in stock: they are someone's number where the word before says whose.
 */
const CHANNELS = wordsOf(
  'mobile portable cell whatsapp gsm sms smartphone',
  'movil celular cellulare fone handy mobil mobiel keitai',
);

/**
 * What is counted by the way it came or was paid, where no word for a number
 * follows: `Orders_Phone__c`. Not `sales`, whose phone `Sales_Phone__c` is.
 */
const COUNTED_THINGS = wordsOf(
  'orders commandes calls appels contracts contrats lines lignes devices appareils units unites items ' +
    'articles products produits ventes sessions visits visites clicks clics views vues messages ' +
    'downloads subscriptions abonnements purchases achats transactions payments paiements invoices ' +
    'factures tickets cases opportunities opportunites deals quotes devis bookings connections ' +
    'connexions installs installations requests demandes responses reponses applications renewals ' +
    'campaigns campagnes emails mails stock stocks inventory inventaire attempts tentatives ' +
    'conversions shipments livraisons deliveries dossiers dossier',
  'pedidos llamadas contratos lineas dispositivos ventas visitas mensajes solicitudes compras chamadas ' +
    'ligacoes linhas aparelhos vendas mensagens ordini chiamate contratti linee dispositivi vendite ' +
    'messaggi richieste anrufe vertraege geraete leitungen verkaeufe besuche nachrichten bestellungen ' +
    'auftraege anfragen bestellingen oproepen contracten lijnen apparaten bezoeken berichten aanvragen',
);

/** What a cell is part of besides a phone. */
const OTHER_CELLS = wordsOf('battery batterie fuel solar stem blood');

/** Words that say a number, among them, and are not of the same thing: `Loyalty_Card_Number__c`. */
const OTHER_CARDS =
  '(?<!\\b(?:sim|gift|loyalty|membership|member|business|score|report|rate|green|health|insurance|fidelite|cadeau) )';

/**
 * The number a country knows someone by, in German, Spanish, Portuguese,
 * Italian, Dutch and Japanese: a tax number, a "Codice fiscale", a social
 * security number. A company has a tax number under the same words as often as
 * a person does, and both are read: nothing in the name tells them apart.
 */
const NATIONAL_NUMBERS = new RegExp(
  '\\b(?:steuer ?(?:nummer|nr|id)|steuer ?identifikations ?(?:nummer|nr)|steuerliche identifikationsnummer|' +
    '(?:sozial|renten|kranken)versicherungs ?(?:nummer|nr)|versicherten ?(?:nummer|nr)|ahv ?(?:nummer|nr)|' +
    'seguridad social|seguranca social|codice fiscale|burgerservice ?nummer|rijksregister ?nummer|' +
    'kojin bango|mainanba)\\b',
);

/** A passport, an identity card or a driving licence, there and in French. */
const PAPERS = new RegExp(
  '\\b(?:pasaporte|passaporte|passaporto|(?:reisepass|personalausweis|fuehrerschein|fuhrerschein)(?:nummer|nr)?|' +
    'ausweis ?(?:nummer|nr)|(?:paspoort|rijbewijs|identiteitskaart)(?:nummer|nr)?|' +
    'carta (?:d )?identit[ae]|(?:cedula|carteira|carne|carnet|documento|cartao) (?:nacional )?(?:de |d )?' +
    '(?:identidad|identidade|identit[ae]|ciudadania|cidadao)|(?:licencia|carne|carnet|permiso) (?:de )?conducir|' +
    'carteira (?:de |nacional de )?(?:motorista|habilitacao))\\b',
);

/**
 * The French words of {@link IDENTITY_NUMBERS} a text is read by too. Its NIR
 * and its "sécurité sociale" have a pattern of their own in the detector.
 */
const FRENCH_PAPERS =
  /\b(?:passeport|permis (?:de )?conduire|carte (?:nationale )?(?:d )?identite|(?:numero|num|no|n) (?:de )?secu)\b/;

/**
 * What is said of a paper or of a national number, and is none itself: its
 * type, the country or the place it is of, its category, its status, who
 * issued it, when, and until when, the scheme it comes under. In French and in
 * the other languages, and in the English beside them. `tat` is what Setup
 * leaves of "État" in an API name.
 */
const OF_THE_PAPER = wordsOf(
  'type category class status country place city date issue issued issuing issuer expiry expires expired ' +
    'expiration valid validity scheme authority renewal',
  'types categorie categories classe statut etat tat pays lieu ville delivrance delivre delivree echeance ' +
    'valide validite emission emetteur regime systeme autorite prefecture organisme renouvellement',
  'tipo tipos clase categoria estado situacion pais lugar ciudad fecha expedicion expedido expedida expedidor ' +
    'emision emitido emisor emisora vencimiento vence caducidad caduca vigencia vigente validez valido valida ' +
    'regimen sistema autoridad entidad grupo renovacion tasa situacao cidade expedicao emissao emissor ' +
    'emissora orgao vencimento validade autoridade entidade renovacao taxa',
  'typ art klasse kategorie land staat ort datum behoerde behorde verlaengerung verlangerung system',
  'tipologia stato paese luogo citta rilascio rilasciato rilasciata emissione scadenza scade validita ' +
    'autorita ente rinnovo tassa soort plaats afgifte afgegeven uitgifte vervaldatum verloopdatum verloopt ' +
    'geldig geldigheid stelsel verlenging',
  'shurui kuni yukokigen yuukoukigen hakkobi hakkoubi',
);

/** The same as German writes it in one word: `Reisepass_Ausstellungsland__c`, "gueltig bis", "Ablaufdatum". */
const OF_THE_PAPER_COMPOUND = /^(?:ausstell|ausgestellt|ablauf|gueltig|gultig)/;

/**
 * National numbers known by their letters: a Spanish DNI and NIE, a Brazilian
 * CPF and CNH, a Mexican CURP, an Argentine CUIL, a Dutch BSN. The same
 * letters say something else elsewhere, "nie" is never in German and the CPF
 * a training account in French: they are a person's number where the words
 * beside them only say whose it is, or that it is one.
 */
const ACRONYMS = /\b(?:dni|nie|cpf|cnh|curp|cuil|bsn|svnr)\b/;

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
  /** Three or four letters that say something else in another language: see {@link ACRONYMS}. */
  acronym?: true;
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
  { words: NATIONAL_NUMBERS, kind: 'identity', certain: true },
  { words: PAPERS, kind: 'identity', certain: false },
  { words: ACRONYMS, kind: 'identity', certain: false, acronym: true },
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

/** The words of {@link IDENTITY_NUMBERS} that say a number themselves, the last letter of an acronym among them. */
const SAYS_A_NUMBER =
  /^(?:ssn|nir|iban|pan|dni|nie|bsn|national ?id|numero .+|.+ (?:number|num|no|nr|pan)|.+(?:nummer|nr))$/;

/** What is counted or paid for under its own name, one or several: `Card_Limit__c`, `Nb_Portables__c`. */
const COUNTABLE =
  /(?:phones?|telephones?|mobiles?|cells?|portables?|cards?|accounts?)$|^(?:tel|fax|sms|gsm|whatsapp|cartes?|comptes?|passe?ports?|licen[cs]es?|permis|ssn|nir|security|securite|id|identity|identite|cni|iban|pan)$/;

/** What a word ending in "phone" is besides one: `Headphone__c`. */
const NO_PHONE = /^(?:head|ear|micro|mega|speaker|saxo|xylo)phone$/;

/** Words for several phones: a number under one counts them, `Phones__c`, `Numero_De_Celulares__c`. */
const SEVERAL_PHONES =
  /^(?:phones|telefonos|telefoni|telefones|telefoons|telemoveis|moviles|celulares|cellulari)$|numm(?:ern|ers)$/;

/** Whether a word of an API name gives a number to a phone: `Phones__c` and `SMS__c` alone count them. */
function isPhoneAt(words: readonly string[], at: number): boolean {
  const word = words[at] ?? '';
  return !SEVERAL_PHONES.test(word) && !NO_PHONE.test(word) && saysAPhone(words, at);
}

/** The same of a word alone, whatever stands beside. */
function isPhoneWord(word: string): boolean {
  return isPhoneAt([word], 0);
}

/** What the words of a name say the field holds, and the words before and after those that say it. */
interface NamedThing {
  kind: PersonalNumberKind;
  /** Whether they say it whatever the field's room. */
  certain: boolean;
  /** Whether they say themselves that it is a number: an SSN, a card number, and not a passport. */
  numbered: boolean;
  /** Whether they are letters that say something else in another language. */
  acronym?: true;
  /** For a phone, the word that says it. */
  phone?: string;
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
  const things = IDENTITY_NUMBERS.flatMap(
    ({ words: named, kind, certain, acronym }): NamedThing[] => {
      const found = named.exec(joined);
      if (!found) return [];
      const before = wordsIn(joined.slice(0, found.index));
      const after = wordsIn(joined.slice(found.index + found[0].length));
      const numbered = SAYS_A_NUMBER.test(found[0]);
      return [{ kind, certain, numbered, before, after, ...(acronym ? { acronym } : {}) }];
    },
  );
  const at = words.map((_, index) => isPhoneAt(words, index)).lastIndexOf(true);
  if (at < 0 || (words[at] === 'cell' && OTHER_CELLS.has(words[at - 1]))) return things;
  return [
    ...things,
    {
      kind: 'phone',
      certain: false,
      numbered: false,
      phone: words[at],
      before: words.slice(0, at),
      after: words.slice(at + 1),
    },
  ];
}

/**
 * Whether the words before a phone, a passport or a card say how many there
 * are, or what one costs. Any other says whose or which one it is, a word
 * that measures elsewhere among them: `After_Hours_Phone__c`,
 * `Plan_Member_SSN__c`, `Users_Phone__c`.
 */
function countsWhatFollows(before: readonly string[]): boolean {
  const [first] = before;
  if (first === undefined) return false;
  if (COUNTING.has(first) || COUNTED.test(before.join(' '))) return true;
  return costsWhatFollows(before);
}

/** Whether they say what it costs: `Costo_Pasaporte__c`, and not `Fee_Payer_SSN__c`. */
function costsWhatFollows([first = '', ...between]: readonly string[]): boolean {
  return COSTING.has(first) && between.every((word) => JOINING.has(word));
}

/**
 * Whether the words around a paper or a national number say something of it
 * ({@link OF_THE_PAPER}) and nothing of its number: `Pais_Pasaporte__c`,
 * `Statut_Numero_Secu__c`. One that says its number too holds it,
 * `Tipo_Y_Numero_Documento_Identidad__c`, and one that says whose it is,
 * `Country_Manager_Passport__c`.
 */
function saysSomethingOfThePaper(words: readonly string[]): boolean {
  const said = words.filter((word) => !JOINING.has(word));
  return (
    said.some((word, at) => isSaidOfAPaper(word) && !PEOPLE_WORDS.has(said[at + 1] ?? '')) &&
    !said.some((word, at) => NUMBER_WORD.test(word) && !isSaidOfAPaper(said[at - 1]))
  );
}

/** Whether a word says something of a paper, its country or its dates. */
function isSaidOfAPaper(word = ''): boolean {
  return OF_THE_PAPER.has(word) || OF_THE_PAPER_COMPOUND.test(word);
}

/** What says something of a paper after it alone: `Drivers_License_State__c`, and not `State_Drivers_License__c`. */
const AFTER_THE_PAPER = wordsOf('state province kind verified checked received');

/** The same as {@link saysSomethingOfAPaper}, of words nothing joins. */
function onlySaysSomethingOfIt(words: readonly string[]): boolean {
  if (AFTER_THE_PAPER.has(words.at(-1) ?? '')) return true;
  let said = words.length;
  while (said > 0 && OF_THE_PAPER.has(words[said - 1] ?? '')) said--;
  if (said < words.length && NUMBER_WORD.test(words[said - 1] ?? '')) return true;
  return saysSomethingOfThePaper(words);
}

/** Words that join two things one field holds, "license number and state". */
const JOINS_TWO = wordsOf(
  'and or with plus including incl et ou avec y o con e ed com und oder mit en met inkl',
);

/**
 * The words of a name between those that join them. The "e" of
 * `E_Passport_Country__c` joins nothing, nor does a French "en cours".
 */
function joinedParts(words: readonly string[]): string[][] {
  const parts: string[][] = [[]];
  words.forEach((word, at) => {
    const next = words[at + 1] ?? '';
    const joins =
      JOINS_TWO.has(word) && (word !== 'en' || isSaidOfAPaper(next) || NUMBER_WORD.test(next));
    if (joins) parts.push([]);
    else parts.at(-1)?.push(word);
  });
  return parts.filter((part) => part.length > 0);
}

/** A paper that is none of these, and shares what is said of both: "passport and visa status". */
const ANOTHER_PAPER = /^(?:visas?|visum|visado|visto|(?:(?:work|residence) )?permits?)\b/;

/** What the detector reads of an English name written in one word, `Driverslicense_and_State__c`. */
const RUN_TOGETHER = /licen[cs]e|socialsecurity/;

/**
 * Whether a name joins a paper, or its number, to what is said of it, and so
 * holds both: `Drivers_License_Number_and_State__c`, `SSN_and_State__c`,
 * `Pasaporte_y_Pais__c`. Not one that joins two things said of the paper,
 * `Passport_Type_and_Country__c`, nor one that says the same of two papers,
 * the first word said in French, `Date_Expiration_Passeport_et_Carte_Identite__c`,
 * the last one in English, `Passport_and_Visa_Status__c`.
 *
 * @param parts - The words of the name, {@link joinedParts}.
 */
function holdsItsNumberToo(parts: ReadonlyArray<readonly string[]>): boolean {
  if (parts.length < 2) return false;
  /** What a part names: a number that is one by itself, an SSN, or a paper that has one. */
  const namedIn = (part: readonly string[] = []): 'number' | 'paper' | undefined => {
    const joined = part.join(' ');
    const named = IDENTITY_NUMBERS.find(
      ({ kind, words: paper }) => kind === 'identity' && paper.test(joined),
    );
    if (named?.certain || named?.acronym || part.some((word) => NUMBER_WORD.test(word))) {
      return 'number';
    }
    return named || RUN_TOGETHER.test(joined) ? 'paper' : undefined;
  };
  return parts.some((part, at) => {
    const named = namedIn(part);
    if (named === undefined || onlySaysSomethingOfIt(part)) return false;
    if (named === 'number') return true;
    const [before, after] = [parts[at - 1], parts[at + 1] ?? []];
    const isSaidOfBoth =
      (isSaidOfAPaper(before?.[0]) && namedIn(before) !== undefined) ||
      (ANOTHER_PAPER.test(after.join(' ')) && onlySaysSomethingOfIt(after));
    return !isSaidOfBoth;
  });
}

/**
 * Whether the name of an English paper or national number says something of
 * it and holds no number: `Passport_Country__c`, `Drivers_License_State__c`,
 * `Passport_Number_Status__c`. Where English says its number first and what
 * is said of it last, the other languages say it the other way round
 * ({@link namesAnIdentityNumber}). One that joins the two holds both
 * ({@link holdsItsNumberToo}).
 *
 * @param words - The words of an API name, or of a label, without an accent.
 */
export function saysSomethingOfAPaper(words: readonly string[]): boolean {
  const parts = joinedParts(words);
  return parts.length > 1 ? !holdsItsNumberToo(parts) : onlySaysSomethingOfIt(words);
}

/** Whether words after it leave it so: each a word for a number, or says which one it is or whose. */
function mayFollow(words: readonly string[]): boolean {
  return words.every((word) => saysWhichOne(word) || PEOPLE_WORDS.has(word));
}

/**
 * Whether the words before leave a number someone's. The nearest that says
 * more than which one decides: `Plan_Member_Mobile__c` is a member's,
 * `Orders_New_Mobile__c` counts orders. A word that names a channel too asks
 * for one that says whose it is; the others, for none that is counted.
 */
function isSomeonesNumber({ kind, certain, acronym, phone, before, after }: NamedThing): boolean {
  if (acronym) return before.every(saysWhoseOrWhich);
  const isNumbered = NUMBER_WORD.test(after[0] ?? '');
  if (kind === 'identity' && !isNumbered && saysSomethingOfThePaper(before)) return false;
  if (certain || isNumbered) return true;
  const nearest = before
    .join(' ')
    .replace(WHICH_IN_WORDS, '')
    .split(' ')
    .filter(
      (word) => word !== '' && !saysWhichOne(word) && !WHICH_BEFORE.has(word) && !isPhoneWord(word),
    )
    .at(-1);
  if (nearest === undefined || PEOPLE_WORDS.has(nearest)) return true;
  if (phone === undefined) return nearest !== 'sales' && !COUNTED_THINGS.has(nearest);
  return CHANNELS.has(phone) ? WHOSE.has(nearest) : !COUNTED_THINGS.has(nearest);
}

/** What the words of a name say the field holds, for sure or not, and whether one of them is for a number. */
function namedBy(
  words: readonly string[],
): Pick<NamedThing, 'kind' | 'certain' | 'numbered'> | undefined {
  // A name ends on what it holds: what only says whose it is comes before.
  const named = thingsNamed(words).find(({ after }) => mayFollow(after));
  if (!named || countsWhatFollows(named.before) || !isSomeonesNumber(named)) return undefined;
  const { kind, certain, phone, before, after } = named;
  const numbered = named.numbered || [...before, ...after].some((word) => NUMBER_WORD.test(word));
  // Texts are counted as often as they are sent to a number: `SMS__c`.
  if (phone === 'sms' && !numbered && !before.some(isPhoneWord)) return undefined;
  return { kind, certain: certain || numbered, numbered };
}

/**
 * Whether the name of a text says it holds a number that identifies someone,
 * by the words a field of numbers is read by in French and in the other
 * languages: `DNI__c`, `Numero_Passeport__c`, `Steuernummer__c`,
 * `Codice_Fiscale__c`. The detector reads the English ones by patterns of its
 * own. The words beside tell one that says something of a paper from one that
 * holds its number, `Pais_Pasaporte__c` from `Pasaporte_Conyuge__c`, and the
 * letters that say something else ({@link ACRONYMS}).
 *
 * @param words - The words of an API name, or of a label, without an accent.
 */
export function namesAnIdentityNumber(words: readonly string[]): boolean {
  const joined = words.join(' ');
  const named = NATIONAL_NUMBERS.exec(joined) ?? PAPERS.exec(joined) ?? FRENCH_PAPERS.exec(joined);
  if (named) {
    const before = joined.slice(0, named.index).split(' ').filter(Boolean);
    if (costsWhatFollows(before)) return false;
    return holdsItsNumberToo(joinedParts(words)) || !saysSomethingOfThePaper(words);
  }
  const at = words.findIndex((word) => ACRONYMS.test(word) || word === 'cni');
  if (at < 0) return false;
  const isJoined = holdsItsNumberToo(joinedParts(words));
  return words.every(
    (word, index) =>
      index === at ||
      saysWhoseOrWhich(word) ||
      (isJoined && (JOINS_TWO.has(word) || isSaidOfAPaper(word))),
  );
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
 * field has to take eight digits or more; and a phone is never held in fewer.
 * Nor is a number held with decimals, which say an amount, unless a word of
 * the name says a number: `Securite_Sociale__c` with two is what was paid. A
 * describe that does not say leaves the name alone to tell: a number taken
 * for a person's is made up, one missed is copied.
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
  if ((room.scale ?? 0) > 0 && !named.numbered) return undefined;
  if (isRoomy) return named.kind;
  return named.certain && named.kind !== 'phone' ? named.kind : undefined;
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
