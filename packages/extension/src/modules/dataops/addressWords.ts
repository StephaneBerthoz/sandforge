/**
 * The words that give a field to an address in the languages the detector
 * reads a name in, besides those of English and French the mode `everything`
 * reads (`everyPersonalField`): `Strasse__c`, `PLZ__c`, `Indirizzo__c`. An org
 * names its fields in its own language, and a `Calle__c` said where someone
 * lives as a `Street__c` does.
 *
 * Some of those words mean something else as often: a "dirección" is a
 * company's management too, "Ort" the place of an event, "CAP" a cap on an
 * amount. Those are read by the fields beside them ({@link AddressBeside}), or
 * by the type and the length that go with them: a text of five characters
 * for an Italian postal code.
 *
 * Pure: it reads names, types and lengths.
 */

import { apiNameWords, wordsOf } from '@sandforge/shared';

/** What the reading takes of a field: a describe gives it, or a record its name alone. */
export interface AddressCandidate {
  name: string;
  /** Absent, a text. */
  type?: string;
  /** The most characters a text takes, when the describe says. */
  length?: number;
  /** The digits of a number, and those after its point. */
  precision?: number;
  scale?: number;
}

/**
 * What the fields of an object say of an address together. A word that means
 * something else as well is one's beside another field that names a part of
 * one, and not alone.
 */
export interface AddressBeside {
  /** Whether the object has a part of an address of the platform's, `MailingCity`. */
  standard: boolean;
  /** The custom fields named for a part of an address, by name in lower case, with what each name says. */
  named: ReadonlyMap<string, AddressReading>;
}

/** What the name of a field says of an address. */
export interface AddressReading {
  /** The word it is read by where it means something else too; empty where it does not. */
  word: string;
  /** What must stand beside it: any address, or one of custom fields. Absent, nothing. */
  beside?: 'any' | 'custom';
  /** Whether it says too little to tell another word by: an acronym, a channel. Two such words do. */
  weak?: true;
}

/** Said of an address and of nothing else, whatever stands beside. */
export const SURELY_AN_ADDRESS: AddressReading = { word: '' };

/** Whose address or which one, before a German word for a part of it: `Rechnungsadresse`, `Lieferort`. */
const GERMAN_WHICH =
  '(?:absender|arbeits|empfaenger|firmen|heim|heimat|kontakt|kunden|liefer|lieferungs|melde|post|' +
  'privat|rechnungs|versand|wohn|zustell|zweit)';

/** The same before a Dutch one: `Factuuradres`, `Woonplaats`. */
const DUTCH_WHICH =
  '(?:aflever|bezoek|bezorg|correspondentie|factuur|huis|klant|lever|post|prive|thuis|verzend|werk|woon)';

/** A postal code that can be nothing else, by its words joined: `PLZ__c`, `Codigo_Postal__c`. */
const POSTAL_CODE_WORDS =
  `${GERMAN_WHICH}?(?:plz|postleitzahl)|cod(?:igo|ice)?_postale?|codice_(?:di_)?avviamento_postale|` +
  `${DUTCH_WHICH}?postcode|yuu?bin_?(?:bangou?|no)`;

/**
 * The words that say an address or a part of one and nothing else, joined by
 * underscores. A street, a town, a house number, a postal code, and the
 * address itself; a coordinate, whatever the type it is kept in.
 */
const SURE_WORDS = new RegExp(
  `(?:^|_)(?:${[
    POSTAL_CODE_WORDS,
    // Spanish and Portuguese, then what French has besides.
    'calle|domicilio|ciudad',
    'enderecos?|logradouro|rua|bairro|cidade|morada',
    'rue',
    // German.
    `${GERMAN_WHICH}?(?:strasse|strassenname|adresse|anschrift|hausnummer|hausnr|haus_nr|stadt)`,
    '(?:wohn|liefer|rechnungs|heimat|melde)ort|postfach|adress(?:e_?)?(?:zeile|zusatz)',
    // Italian.
    'indirizz[oi]|citta|numero_civico',
    // Dutch.
    `${DUTCH_WHICH}?(?:straat|straatnaam|adres|huisnummer|huisnr|stad)|adresregel|woonplaats|postbus`,
    'huisnummer_?toevoeging|(?:factuur|aflever|bezoek|post)plaats',
    // Japanese written in Latin letters.
    '(?:gen)?jy?uu?sho|shiku?choson|honseki',
    // A coordinate.
    'latitudine|longitudine|breitengrad|laengengrad|langengrad|breedtegraad|lengtegraad|latitud',
  ].join('|')})(?=_|$)`,
);

/** A word that means something else as often, and what makes an address's of it. */
interface DoubtfulWord {
  words: RegExp;
  /** What must stand beside it: an address of the platform's as well, or custom fields alone. */
  beside: 'any' | 'custom';
  /** The lengths of a text that say it alone: those of a postal code. */
  lengths?: readonly [number, number];
  /** Whether a text of several lines says it alone, as an address is written. */
  onLines?: true;
  /** The words beside it in the name that say it alone: `Direccion_Envio__c`. */
  sureWith?: ReadonlySet<string>;
  /** The only words that leave it an address's, where {@link LEAVE_IT_ONE} is too many. */
  leaves?: ReadonlySet<string>;
  /** Too little to tell another word by. */
  weak?: true;
}

/** Which address, in the words that stand after or before a part of one, and are said of nothing else. */
const OF_AN_ADDRESS = wordsOf(
  // Spanish and Portuguese.
  'envio entrega facturacion postal residencia residencial domicilio vivienda hogar correspondencia ' +
    'notificacion notificaciones cobranca faturamento faturacao calle rua',
  // German, Italian and Dutch.
  'wohnsitz lieferung rechnung lieferanschrift rechnungsanschrift strasse plz ' +
    'residenza abitazione spedizione fatturazione consegna corrispondenza indirizzo ' +
    'adres straat postcode levering facturatie bezorging',
);

/** Whose address it is: a management is of a company, and of none of these. */
const OF_SOMEONE = wordsOf(
  'cliente clienta paciente contacto titular empleado empleada alumno alumna socio socia persona ' +
    'beneficiario beneficiaria usuario usuaria solicitante propietario propietaria inquilino familiar ' +
    'particular padre madre conyuge tutor',
);

/** Where someone was born, which a town is said of. */
const OF_A_BIRTH = wordsOf('nacimiento nascimento nascita geburt geboorte');

/**
 * The words that mean something else, and when they do not. A province and a
 * municipality are a market's and a sales area's as well: beside a street
 * of its own alone. An acronym is a company's own as often.
 */
const DOUBTFUL_WORDS: readonly DoubtfulWord[] = [
  {
    // The management of a company, as well as an address.
    words: /(?:^|_)(direccion(?:es)?)(?=_|$)/,
    beside: 'any',
    onLines: true,
    sureWith: new Set([...OF_AN_ADDRESS, ...OF_SOMEONE]),
  },
  {
    // The place of an event, of a store, of a work; the town of an address.
    words: /(?:^|_)(ort|ortsname|plaats|plaatsnaam|poblacion|localidade?s?|localita)(?=_|$)/,
    beside: 'any',
    sureWith: new Set([...OF_AN_ADDRESS, ...OF_A_BIRTH]),
  },
  {
    words:
      /(?:^|_)(provincia|provincie|bundesland|municipio|comune|commune|gemeinde|gemeente|ortsteil|stadtteil|bezirk|barrio|colonia|distrito|concelho|freguesia|frazione|residencia|residenza|todou?fuken)(?=_|$)/,
    beside: 'custom',
    sureWith: new Set([...OF_AN_ADDRESS, ...OF_A_BIRTH]),
  },
  {
    // The Italian postal code, a cap on an amount.
    words: /(?:^|_)(cap)(?=_|$)/,
    beside: 'custom',
    weak: true,
    lengths: [5, 5],
    sureWith: new Set([...OF_AN_ADDRESS, ...OF_A_BIRTH]),
  },
  {
    // The Brazilian one, "01310-100", with its hyphen or without.
    words: /(?:^|_)(cep)(?=_|$)/,
    beside: 'custom',
    weak: true,
    lengths: [8, 9],
    sureWith: OF_AN_ADDRESS,
  },
  {
    // The Spanish and the French one, a cost price, a contact person.
    words: /(?:^|_)(cp)(?=_|$)/,
    beside: 'custom',
    weak: true,
    lengths: [5, 5],
    sureWith: OF_AN_ADDRESS,
  },
  {
    // An Italian and a Spanish street, the channel something came by.
    words: /(?:^|_)(via|viale|piazza|plaza|avenida|str)(?=_|$)/,
    beside: 'custom',
    weak: true,
    sureWith: wordsOf('residenza domicilio civico'),
    leaves: wordsOf('residenza domicilio civico nome nombre numero'),
  },
  {
    // What a Brazilian address adds to its number: a flat, a block.
    words: /(?:^|_)(complemento)(?=_|$)/,
    beside: 'custom',
    weak: true,
    sureWith: wordsOf('endereco'),
  },
  {
    // A length in Spanish, as well as a longitude.
    words: /(?:^|_)(longitud)(?=_|$)/,
    beside: 'custom',
    weak: true,
  },
];

/**
 * The words that stand beside a part of an address and leave it one: which
 * one, whose, its number. Any other makes something else of a doubtful word:
 * a `Direccion_Comercial__c` is a sales management, a `CAP_Limit__c` a cap, an
 * `Ort_der_Veranstaltung__c` the place of an event.
 */
const LEAVE_IT_ONE: ReadonlySet<string> = new Set([
  ...OF_AN_ADDRESS,
  ...OF_SOMEONE,
  ...OF_A_BIRTH,
  ...wordsOf(
    'principal actual anterior nueva nuevo antigua fiscal laboral trabajo casa completa completo linea ' +
      'secundaria secundario alternativa alternativo empresa nombre codigo numero social legal de del la el los',
    'atual nova novo antigo trabalho linha pessoa nome da do das dos',
    'principale attuale nuova nuovo secondaria secondario azienda sede legale lavoro privata privato cliente ' +
      'paziente titolare contatto persona nome codice civico via di della dello delle',
    'aktuell neu neue alt privat arbeit firma kunde patient kontakt name nr nummer zusatz der die das des von',
    'huidig nieuw oud prive werk bedrijf klant naam code van het toevoeging',
    'cap cep cp ort plaats provincia comune municipio localita localidad poblacion',
  ),
]);

/**
 * What a text named for a part of an address says besides where it is: how it
 * is kept, whether it was checked, when it changed, and the addresses of a
 * network, a mailbox and a site. `Tipo_Endereco__c` holds "Residencial",
 * `Indirizzo_Email__c` an email address.
 */
const SAYS_SOMETHING_ELSE = new RegExp(
  `(?:^|_)(?:${[
    // Its kind, its state, how many.
    'tipos?|typ|type|art|soort|classe|categoria|kategorie|categorie|formato',
    'estado|status|stato|statut|situac(?:ion|ao)|situazione',
    'anzahl|cantidad|quantidade|quantita|aantal|total(?:e|es)?|count',
    // Checked, or changed, and where it came from.
    '(?:verificad|validad|comprobad|confirmad|valid)[oa]s?|(?:verificat|validat|confermat|controllat)[oa]',
    'verified|validated|geprueft|gepruft|validiert|bestaetigt|bestatigt|gueltig|gultig|ueberprueft',
    'gecontroleerd|geverifieerd|bevestigd|geldig',
    'fecha|data|datum|cambios?|aenderung|anderung|wijziging|modifica|origen|origem|origine|quelle|bron|fuente',
    // A mailbox's, a site's, a machine's.
    'e_?mails?|mails?|correo(?!_postal)|electronic[oa]|eletronic[oa]|elettronic[oa]|posta|pec|digitale?',
    'ip|mac|web|url|uri|website|site|sito|sitio|internet|intranet|ftp|https?|dns|server|servidor|servizio',
    'red|rede|rete|netzwerk|netwerk|network|wallet|blockchain|call_center|callcenter',
    // The key of its record.
    'id|ids|guid|uuid',
    // A service brought home, the account a bank draws on, a course of studies.
    'a_domicilio|visitas?|servicios?|bancari[oa]|studi[oi]?|scolastico|scuola|strategico|politico|didattico',
  ].join('|')})(?=_|$)`,
);

/** The number that comes last where there are several: `Direccion_2__c`. */
const isNumber = (word: string): boolean => /^\d+$/.test(word);

/** The same words wherever a name has them, to see what else it says. */
const EACH_SURE_WORD = new RegExp(SURE_WORDS, 'g');

/** Types a text of one line or of several is written in. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/** The names read, each once for the type and the size it was read with: rows of records ask the same. */
const readings = new Map<string, AddressReading | undefined>();

/** The most digits of a postal code kept as a number. */
const POSTAL_CODE_DIGITS = 8;

/** Whether every word of a name but the one read leaves it a part of an address. */
function saysNothingElse(joined: string, read: string, leaves = LEAVE_IT_ONE): boolean {
  return joined
    .replace(read, '')
    .split('_')
    .every((word) => word === '' || isNumber(word) || leaves.has(word));
}

/**
 * What the name of a custom field says of an address in Spanish, Portuguese,
 * German, Italian, Dutch or Japanese: undefined for none, and for a name that
 * says something else besides. A list or a number is a part of one by its
 * words alone, each of them saying so: `Calle_Longitud_Km__c` measures one.
 *
 * @param field - The field, its length and its digits where the describe gives them.
 */
export function readAsAnAddress(field: AddressCandidate): AddressReading | undefined {
  if (!/__p?c$/i.test(field.name)) return undefined;
  const type = (field.type ?? 'string').toLowerCase();
  const { length, precision, scale } = field;
  const key = [field.name, type, length, precision, scale].join('|');
  if (!readings.has(key)) readings.set(key, readWords(field, type));
  return readings.get(key);
}

function readWords(field: AddressCandidate, type: string): AddressReading | undefined {
  const joined = apiNameWords(field.name).join('_');
  const isText = TEXT_TYPES.has(type);
  const sure = SURE_WORDS.exec(joined);
  if (sure) {
    if (SAYS_SOMETHING_ELSE.test(joined)) return undefined;
    return isText || saysNothingElse(joined.replace(EACH_SURE_WORD, ''), '')
      ? SURELY_AN_ADDRESS
      : undefined;
  }
  for (const doubtful of DOUBTFUL_WORDS) {
    const found = doubtful.words.exec(joined);
    if (!found) continue;
    if (!saysNothingElse(joined, found[0], doubtful.leaves)) return undefined;
    const others = joined.replace(found[0], '').split('_');
    if (isText) {
      const { length } = field;
      const fits =
        doubtful.lengths !== undefined &&
        length !== undefined &&
        length >= doubtful.lengths[0] &&
        length <= doubtful.lengths[1];
      const onLines = doubtful.onLines === true && type === 'textarea';
      if (fits || onLines) return SURELY_AN_ADDRESS;
    } else if (type === 'double' && !holdsADigitsCode(field)) {
      // An amount, a rate: a postal code has no decimals, and few digits.
      if (doubtful.lengths !== undefined) return undefined;
    }
    if (others.some((word) => doubtful.sureWith?.has(word))) return SURELY_AN_ADDRESS;
    return {
      word: found[1]!,
      beside: doubtful.beside,
      ...(doubtful.weak ? { weak: true } : {}),
    };
  }
  return undefined;
}

/** Whether a number may hold a postal code: whole, of eight digits at most. */
function holdsADigitsCode({ precision, scale }: AddressCandidate): boolean {
  return (scale ?? 0) === 0 && (precision ?? POSTAL_CODE_DIGITS) <= POSTAL_CODE_DIGITS;
}

/**
 * Whether the fields beside a field named by a word that means something else
 * too say an address: one of them named for a part of one by another word, or
 * two by words that say as little.
 *
 * @param name - The field's API name, which says nothing of itself.
 */
export function isBesideAnAddress(
  name: string,
  reading: AddressReading,
  beside: AddressBeside,
): boolean {
  if (reading.beside === undefined) return true;
  if (reading.beside === 'any' && beside.standard) return true;
  const own = name.toLowerCase();
  const others = [...beside.named].flatMap(([other, said]) =>
    other !== own && said.word !== reading.word ? [said] : [],
  );
  return others.some(({ weak }) => weak !== true) || new Set(others.map((o) => o.word)).size > 1;
}

/** A postal code's words, alone in a name or beside those that say which. */
const NAMES_A_POSTAL_CODE = new RegExp(`(?:^|_)(?:${POSTAL_CODE_WORDS}|cap|cep|cp)(?=_|$)`);

/** A name that says more than a postal code: `PLZ_Ort__c` holds the town too. */
const NAMES_MORE =
  /(?:^|_)(?:ort|plaats|citta|cidade|ciudad|calle|strasse|straat|stadt|stad)(?=_|$)/;

/**
 * Whether a field an address was read in holds a postal code, which is cut
 * short or generalized where a street is replaced. Asked of a field named
 * already: a `CAP__c` nothing took for one is no address.
 */
export function namesAPostalCode(fieldName: string): boolean {
  const joined = apiNameWords(fieldName).join('_');
  return (
    NAMES_A_POSTAL_CODE.test(joined) &&
    !NAMES_MORE.test(joined) &&
    readAsAnAddress({ name: fieldName }) !== undefined
  );
}

/** A province or a federal state, in the words of its field: written empty where the org takes it so. */
const NAMES_A_PROVINCE = /(?:^|_)(?:provincia|provincie|bundesland|todou?fuken)(?=_|$)/;

/** Whether a field an address was read in holds a province or a federal state, as `Billing_State__c` holds a state. */
export function namesAProvince(fieldName: string): boolean {
  return NAMES_A_PROVINCE.test(apiNameWords(fieldName).join('_'));
}
