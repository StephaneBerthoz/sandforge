import {
  apiNameWords,
  contactPointOf,
  namesAnIdentityNumber,
  plainDigits,
  saysSomethingOfAPaper,
  saysWhoseOrWhich,
} from '@sandforge/shared';
import { attributeSaidIn, type AttributeReading } from './attributeWords.js';
import { halvesOfNamesIn, numbersReadBeside } from './fieldsReadTogether.js';
import { IBAN_PATTERN_SOURCE, ibanLengthAt, passesLuhn } from './paymentIdentifiers.js';
import { saysAnOptOut } from './personChoices.js';
import { wordsRegex } from './wordsRegex.js';

/** Describes a Salesforce field from the describe API */
export interface FieldDescribe {
  apiName: string;
  label: string;
  type: string;
  length?: number;
  /**
   * Whether the describe marks the field an External ID, or unique: a key a
   * write may match its rows on, which the words of its name alone do not
   * name (`NamePattern.wordTypes`). Absent reads as no key.
   */
  externalId?: boolean;
  unique?: boolean;
}

/** A field identified as containing personally identifiable or sensitive information */
export interface PIIField {
  fieldApiName: string;
  fieldLabel: string;
  classification: 'PII' | 'PHI' | 'PCI' | 'Confidential';
  detectionMethod: 'name_pattern' | 'content_pattern' | 'type_analysis';
  confidence: number;
  pattern?: string;
}

/** Result of PII detection on a single Salesforce object */
export interface PIIDetectionResult {
  objectName: string;
  totalFields: number;
  piiFields: PIIField[];
  riskLevel: 'none' | 'low' | 'medium' | 'high' | 'critical';
}

interface NamePattern {
  regex: Pick<RegExp, 'test'>;
  classification: PIIField['classification'];
  confidence: number;
  label: string;
  /** The field types the pattern holds for; every type when absent. */
  types?: ReadonlySet<string>;
  /**
   * Read on the words of the API name — split at underscores and capitals,
   * its suffix left out (`apiNameWords`) — rather than on the name run
   * together, and on the label: `GenderIdentity` and `Marital_Status__pc` read
   * "gender identity" and "marital status".
   */
  words?: true;
  /**
   * For a pattern read on the name run together: the types of the fields it
   * is read on the words of their API name too (`wordRuns`), text when
   * absent. A picklist or a checkbox named like personal data holds a choice
   * or a flag (`Address_Type__c`, `Passport_Verified__c`), and a key a write
   * may match on is not named by its words alone.
   */
  wordTypes?: ReadonlySet<string>;
  /**
   * A key a write may match on is not named by the pattern at all, whole
   * name, words or label: a name in another language than English, a French
   * social security number. No key was named by them before, and a value a
   * key held, cleared or redacted, no longer finds the record it matched.
   */
  notOnKeys?: true;
  /**
   * It names a paper or a national number: a name that says its type, its
   * country, its dates or its status holds none, `Passport_Country__c`.
   */
  paper?: true;
  /**
   * Read on the API name as the org gives it, suffix included, and on nothing
   * else: a word too common to be looked for in a longer name or a label.
   */
  wholeApiName?: true;
}

/**
 * What a field says a person is, rather than how to reach them: their
 * gender, their marital status, their nationality — and, kept apart as
 * sensitive, what the GDPR names special categories (article 9): their
 * ethnic origin, religion, sexual orientation, political opinions, union
 * membership, and a disability, which is health data. In the English of
 * standard and custom API names, and in the French of labels and of custom
 * names in French orgs; in the other languages names are read in, by
 * `attributeWords.ts`. A word that means something else as often stays out:
 * "genre", which is a kind; "origin", a case's own field; "disabled", a
 * record switched off; "union" alone.
 *
 * A restricted picklist of these looked like the schema's own words, and a
 * dataset kept it: no pattern named one.
 */
const PERSONAL_ATTRIBUTES: readonly NamePattern[] = [
  {
    regex: wordsRegex('sexual orientation', 'sexual preference', 'orientation sexuelle'),
    classification: 'Confidential',
    confidence: 0.85,
    label: 'sexual_orientation',
    words: true,
  },
  {
    regex: wordsRegex(
      'gender identity',
      'gender',
      'sexe?',
      'pronouns?',
      'pronoms?',
      'identit[e\u00e9] de genre',
    ),
    classification: 'PII',
    confidence: 0.85,
    label: 'gender',
    words: true,
  },
  {
    // A salutation says the gender it was chosen for: a dataset that cleared
    // the gender field kept a restricted salutation picklist, Mr. and Ms. intact.
    regex: wordsRegex('salutations?', 'civility', 'honorifics?', 'civilit[eé]s?'),
    classification: 'PII',
    confidence: 0.8,
    label: 'salutation',
    words: true,
  },
  {
    regex: wordsRegex('marital status', 'marital', 'situation familiale', 'situation matrimoniale'),
    classification: 'PII',
    confidence: 0.85,
    label: 'marital_status',
    words: true,
  },
  {
    regex: wordsRegex(
      'nationality',
      'nationalities',
      'citizenship',
      'nationalit[e\u00e9]s?',
      'citoyennet[e\u00e9]',
    ),
    classification: 'PII',
    confidence: 0.85,
    label: 'nationality',
    words: true,
  },
  {
    regex: wordsRegex('ethnicity', 'ethnic', 'race', 'racial', 'ethnie', 'ethnique'),
    classification: 'Confidential',
    confidence: 0.85,
    label: 'ethnic_origin',
    words: true,
  },
  {
    regex: wordsRegex('religion', 'religions', 'religious', 'religieux', 'religieuse'),
    classification: 'Confidential',
    confidence: 0.85,
    label: 'religion',
    words: true,
  },
  {
    regex: wordsRegex(
      'political (?:opinion|affiliation|party|view)s?',
      'opinions? politiques?',
      'parti politique',
    ),
    classification: 'Confidential',
    confidence: 0.85,
    label: 'political_opinion',
    words: true,
  },
  {
    regex: wordsRegex(
      'trade union',
      'labou?r union',
      'union member(?:ship)?',
      'syndicat',
      'syndicale?',
    ),
    classification: 'Confidential',
    confidence: 0.85,
    label: 'union_membership',
    words: true,
  },
  {
    regex: wordsRegex('disability', 'disabilities', 'handicaps?'),
    classification: 'PHI',
    confidence: 0.85,
    label: 'disability',
    words: true,
  },
];

/**
 * The labels of the patterns that name what someone is
 * ({@link PERSONAL_ATTRIBUTES}): what a checkbox may say of a person by its
 * label. "Email Opt Out" and "Passport Verified" name an email and a
 * passport, and hold neither.
 */
export const PERSONAL_ATTRIBUTE_PATTERNS: ReadonlySet<string> = new Set(
  PERSONAL_ATTRIBUTES.map((pattern) => pattern.label),
);

/** The class and the confidence of each, for the words of another language: those of its pattern. */
const ATTRIBUTE_FOUND: ReadonlyMap<
  string,
  Pick<NamePattern, 'classification' | 'confidence'>
> = new Map<string, Pick<NamePattern, 'classification' | 'confidence'>>([
  ...PERSONAL_ATTRIBUTES.map((pattern) => [pattern.label, pattern] as const),
  ['health', { classification: 'PHI', confidence: 0.8 }],
]);

/**
 * The types a card number, a security code or a stripe's data is written in:
 * a text, or a number. A checkbox (`Card_Verified__c`) and a picklist
 * (`Card_Type__c`) hold none.
 */
const CARD_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'encryptedstring',
  'int',
  'long',
  'double',
]);

/** The types a card's expiry is written in: those, a date, or a month and a year picked. */
const CARD_EXPIRY_TYPES: ReadonlySet<string> = new Set([
  ...CARD_TYPES,
  'date',
  'datetime',
  'picklist',
  'combobox',
]);

/** A payment card, "card" or "cc": not a loyalty, gift, SIM or identity card, which the word before says. */
const CARD =
  '(?<!(?:id|identity|sim|gift|loyalty|membership|member|business|score|report|rate|green|health|insurance) )(?:card|cc)';

/**
 * Payment card data: what authenticates the card — its security code, its PIN,
 * the data of its stripe —, its expiry, and its number. Only a field named
 * "credit card" was: `Card_Number__c`, `CVV__c` and `Card_Expiration_Date__c`
 * went as the source held them, under PCI-DSS too. Read before "credit card",
 * which "credit card expiry" holds as well.
 */
const CARD_DATA: readonly NamePattern[] = [
  {
    regex: wordsRegex(
      'cvv',
      'cvc',
      `${CARD} (?:security|verification)(?: (?:code|value|number))?`,
      `${CARD} pin`,
      'cryptogramme',
      'mag(?:netic)? stripe?',
      `${CARD} track`,
    ),
    classification: 'PCI',
    confidence: 0.95,
    label: 'credit_card_security',
    words: true,
    types: CARD_TYPES,
    notOnKeys: true,
  },
  {
    regex: wordsRegex(
      `${CARD} (?:exp|expiry|expires|expiration)`,
      'expiration (?:de (?:la )?)?carte',
    ),
    classification: 'PCI',
    confidence: 0.95,
    label: 'credit_card_expiry',
    words: true,
    types: CARD_EXPIRY_TYPES,
    notOnKeys: true,
  },
  {
    // "PAN" alone, the whole name: "pan size" is a kitchen's.
    regex: wordsRegex(
      `${CARD} ?(?:number|num|no|pan)`,
      'primary account number',
      '(?<!.)pan(?!.)',
      'num[e\u00e9]ro (?:de )?carte(?: (?:bancaire|de cr[e\u00e9]dit))?',
    ),
    classification: 'PCI',
    confidence: 0.95,
    label: 'credit_card_number',
    words: true,
    types: CARD_TYPES,
    notOnKeys: true,
  },
];

/**
 * A person's name or a part of it, in a lowercased API name or label: first,
 * last and middle names (`FirstName`, `Last_Name__c`, "Middle Name", the
 * `FirstNameLocal` some locales add), a surname, and the name a web form
 * supplied on a case. Not the record's own name — "Account Name", "Contact
 * Name" on a lookup — nor the full name a contact composes from its parts,
 * which nobody writes and which follows the parts.
 */
const PERSON_NAME =
  /(?<![a-z])(?:(?:first|last|middle|maiden)[\s_]?name(?:local)?|surname|suppliedname)(?![a-z])/;

/**
 * A person's name in French, German, Spanish, Portuguese, Italian and Dutch: a
 * "prénom", a "nom de famille" or "de naissance", a "Vorname" or "Nachname",
 * an "apellido", a "sobrenome", a "cognome", a "voornaam" or "achternaam". Not
 * "nom", "nome" or "nombre" alone, which are the record's own name as often,
 * and a count in French: those are read beside the other half of the name
 * (`halvesOfNamesIn`). And a "given name", which names no key either: a key
 * named so went as read before, and a write may match on it.
 */
const PERSON_NAME_OTHER_LANGUAGES = new RegExp(
  '(?<![a-z])(?:' +
    [
      'pr[eé]noms?|nom[\\s_]?de[\\s_]?(?:famille|naissance)',
      '(?:vor|nach|zu|familien|geburts)namen?',
      'apellidos?|(?:primer|segundo)[\\s_]?nombre|nombre[\\s_]?de[\\s_]?pila',
      'sobrenomes?|prenomes?|(?:primeiro|segundo|[uú]ltimo)[\\s_]?nome|nome[\\s_]?do[\\s_]?meio',
      'nome[\\s_]?de[\\s_]?fam[ií]lia',
      'cognom[ei]|(?:voor|achter|familie|geboorte|roep)na(?:am|men)',
      'my[oō]u?ji',
      'given[\\s_]?names?',
    ].join('|') +
    ')(?![a-z])',
);

/** The words of a label, without an accent, as {@link apiNameWords} gives those of an API name. */
function plainWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
}

/**
 * A birthdate in the languages names are read in: "DOB", "birthday", "date de
 * naissance", "Geburtsdatum", "seinengappi". A company's birthday is nobody's.
 */
const BIRTHDATE_WORDS =
  /\b(?:dob|d o b|birth ?date|date of birth|(?<!\b(?:company|store|shop|brand|product|website|club) )birth ?day|date (?:de )?naissance|geburts ?(?:datum|tag)|fecha (?:de )?(?:nacimiento|nac)|data (?:de )?(?:nascimento|nasc)|data (?:di )?nascita|geboorte ?(?:datum|dag)|seinengappi|tanjou?bi)\b/;

/** What a name says besides the date: that it is one, or its text, `DOB_Date__c`, `Fecha_Nacimiento_Texto__c`. */
const AS_A_DATE = /^(?:date|text|txt|texte|texto)$/;

/** A word for a number, which is no birthdate's: `DOB_Number__c`. */
const NUMBER_OF_IT = /^(?:number|num|no|nbr|nr|numero|nummer)$/;

/**
 * Whether words say someone's birthdate in one of those languages, and after
 * it only whose it is: `Date_Naissance_Verifiee_Le__c` is the day it was
 * checked, and `Birthday_Card_Date__c` the day a card was sent.
 */
function saysABirthdate(text: string): boolean {
  const words = plainWords(text).join(' ');
  const found = BIRTHDATE_WORDS.exec(words);
  if (!found) return false;
  return words
    .slice(found.index + found[0].length)
    .split(' ')
    .every(
      (word) =>
        word === '' || AS_A_DATE.test(word) || (saysWhoseOrWhich(word) && !NUMBER_OF_IT.test(word)),
    );
}

/** The words of a label that names a paper: a sign joins its number to what is said of it, "License # & State". */
function wordsOfAPaper(label: string): string[] {
  return plainWords(label.replace(/[&+/]/g, ' and '));
}

/** Whether words say a number that identifies someone, in French or another language ({@link namesAnIdentityNumber}). */
function saysAnIdentityNumber(text: string): boolean {
  return namesAnIdentityNumber(wordsOfAPaper(text));
}

/**
 * The types a value is written in as text, beside the email and phone types.
 * A picklist or a checkbox whose name starts like a person's name
 * (`Last_Name_Changed__c`) holds no name, and a made-up name written into it
 * would cost the row; one named like a contact point holds a flag or a choice
 * — `Email_Opt_Out__c`, `Phone_Type__c` — and no address or number.
 */
const TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'encryptedstring']);

/** The types a birth date is written in: a date, or a text. */
const BIRTH_DATE_TYPES: ReadonlySet<string> = new Set([...TEXT_TYPES, 'date', 'datetime']);

/**
 * What ends the API name of a field an admin added: `__c`, or `__pc` where a
 * person account shows its contact's. Left on, `SSN__pc` was no `ssn` on a
 * key, a number or a date, whose words are not read apart.
 */
const CUSTOM_SUFFIX = /__p?c$/i;

/**
 * Whether a field's API name says it holds a person's name, as the detector
 * reads it: run together, or by its words (`CustomerFirstName__c`,
 * `ContactPrenom__c`), in English, French, German, Spanish, Portuguese, Italian
 * or Dutch.
 * Exported for the anonymizers, which pick a method by what a field holds and
 * must not take a name for something else.
 *
 * @param apiName - The field's API name, custom suffix included or not.
 */
export function isPersonNameField(apiName: string): boolean {
  const readings = [
    apiName.toLowerCase().replace(CUSTOM_SUFFIX, ''),
    ...wordRuns(apiNameWords(apiName)),
  ];
  return readings.some((name) => PERSON_NAME.test(name) || PERSON_NAME_OTHER_LANGUAGES.test(name));
}

/**
 * Whether an object's fields hold someone's name, whole or a half of it: what
 * a word that says what someone is, and something else as often, is read
 * beside (`attributeWords.ts`).
 */
export function holdsSomeonesName(
  fields: ReadonlyArray<{ apiName: string; type: string }>,
): boolean {
  const texts = fields
    .filter((field) => TEXT_TYPES.has(field.type.toLowerCase()))
    .map((field) => field.apiName);
  return texts.some(isPersonNameField) || halvesOfNamesIn(texts).size > 0;
}

/** What the words of a field's API name say it holds, read by the panel with the same words. */
export { apiNameWords, contactPointOf } from '@sandforge/shared';
export type { ForgeContactPointKind as ContactPointKind } from '@sandforge/shared';

/**
 * Each run of consecutive words of an API name, written together and joined
 * by underscores: `Bank_Account_Number__c` gives "bankaccount" and
 * "bank_account" among its runs. The patterns read on a name run together
 * name a whole word with `\b`, which an underscore does not end: `\bssn\b`
 * never found `Customer_SSN__c`, nor `\bpassport\b` `Passport_Number__c`. A
 * run spells the word they name wherever the name puts it.
 */
function wordRuns(words: readonly string[]): string[] {
  const runs: string[] = [];
  for (let start = 0; start < words.length; start++) {
    for (let end = start + 1; end <= words.length; end++) {
      const run = words.slice(start, end);
      runs.push(run.join(''));
      if (run.length > 1) runs.push(run.join('_'));
    }
  }
  return runs;
}

/**
 * The personal fields among fields known by API name and type alone, as a
 * describe kept without labels has them — Forge's. The API name stands in for
 * the label, as it always did, and the detector reads its words too; a text
 * field named for an email address or a phone number is added by the words of
 * that name (`contactPointOf`).
 *
 * A checkbox that says what the person refused is none of them, whatever it is
 * of (`Religion_Opt_Out__c`): a run that anonymizes unticks a checkbox, and
 * the copy would say the person agreed ({@link saysAnOptOut}). Nor is a
 * lookup, whatever its name (`Patient__c`, `Address__c`): it holds the Id of a
 * record, which is anonymized itself, and a made-up value would cut the two
 * apart.
 *
 * @param detector - The detector the session runs.
 * @param fields - The object's fields, in the describe's order, kept in it;
 *   with whether each is an External ID or unique, and a checkbox's label,
 *   when the describe kept them.
 */
export function personalFieldsByApiName(
  detector: Pick<PIIDetector, 'detectPII'>,
  fields: ReadonlyArray<{
    name: string;
    type: string;
    label?: string;
    externalId?: boolean;
    unique?: boolean;
  }>,
): string[] {
  const detected = new Set(
    detector
      .detectPII(
        'unknown',
        fields.map((f) => ({
          apiName: f.name,
          label: f.name,
          type: f.type,
          ...(f.externalId === true ? { externalId: true } : {}),
          ...(f.unique === true ? { unique: true } : {}),
        })),
      )
      .piiFields.map((p) => p.fieldApiName),
  );
  return fields
    .filter((f) => f.type.toLowerCase() !== 'reference')
    .filter((f) => detected.has(f.name) || contactPointOf(f.name, f.type) !== undefined)
    .filter((f) => f.type.toLowerCase() !== 'boolean' || !saysAnOptOut(f.name, f.label ?? f.name))
    .map((f) => f.name);
}

interface ContentPattern {
  regex: RegExp;
  classification: PIIField['classification'];
  confidence: number;
  label: string;
  /** The check a match must pass besides its shape: an IBAN's mod 97, a card's Luhn. */
  holds?: (found: string) => boolean;
}

/**
 * Whether a value holds a match of `pattern` that passes its check: every
 * place it matches is tried, so a code of the right shape before an IBAN
 * does not hide it. Its digits are read by their value, whatever their script.
 */
function holdsMatch(pattern: ContentPattern, written: string): boolean {
  const { holds } = pattern;
  const value = plainDigits(written);
  if (!holds) return pattern.regex.test(value);
  const search = new RegExp(pattern.regex.source, `${pattern.regex.flags.replace('g', '')}g`);
  for (let found = search.exec(value); found !== null; found = search.exec(value)) {
    if (holds(found[0])) return true;
    search.lastIndex = found.index + 1;
  }
  return false;
}

/**
 * Scans Salesforce field metadata and optional sample data to detect
 * fields that may contain PII, PHI, PCI, or other confidential data.
 */
export class PIIDetector {
  private readonly namePatterns: NamePattern[];
  private readonly contentPatterns: ContentPattern[];

  constructor() {
    this.namePatterns = buildNamePatterns();
    this.contentPatterns = buildContentPatterns();
  }

  /**
   * Detect PII fields on a Salesforce object by analyzing field names,
   * field types, and optionally sample record data.
   */
  detectPII(
    objectName: string,
    fields: FieldDescribe[],
    sampleData?: Array<Record<string, unknown>>,
  ): PIIDetectionResult {
    const detected = new Map<string, PIIField>();

    for (const field of fields) {
      this.detectByName(field, detected);
      this.detectByType(field, detected);
    }
    const beside = this.detectAttributes(fields, detected);
    this.detectTogether(fields, detected, beside);

    if (sampleData && sampleData.length > 0) {
      for (const field of fields) {
        this.detectByContent(field, sampleData, detected);
      }
    }

    const piiFields = Array.from(detected.values());

    return {
      objectName,
      totalFields: fields.length,
      piiFields,
      riskLevel: computeRiskLevel(piiFields.length),
    };
  }

  /** Return the content detection patterns used by this detector */
  getPatterns(): Record<string, RegExp> {
    const result: Record<string, RegExp> = {};
    for (const pattern of this.contentPatterns) {
      result[pattern.label] = pattern.regex;
    }
    return result;
  }

  /**
   * Whether a value holds what the content pattern `label` names, its check
   * included: an IBAN whose check digits hold, a card number that passes Luhn.
   * The shape alone, which {@link getPatterns} gives, takes a part number for
   * an IBAN.
   */
  contentMatches(label: string, value: string): boolean {
    const pattern = this.contentPatterns.find((p) => p.label === label);
    return pattern !== undefined && holdsMatch(pattern, value);
  }

  /**
   * Check a field's API name and label against known PII name patterns, and
   * the words of its API name (`wordRuns`) for a field of the pattern's
   * `wordTypes` that is no key.
   */
  private detectByName(field: FieldDescribe, detected: Map<string, PIIField>): void {
    const nameToCheck = field.apiName.toLowerCase().replace(CUSTOM_SUFFIX, '');
    const words = apiNameWords(field.apiName);
    const wordsToCheck = words.join(' ');
    const labelToCheck = field.label.toLowerCase();
    const typeToCheck = field.type.toLowerCase();
    const isKey = field.externalId === true || field.unique === true;
    let runs: string[] | undefined;

    for (const pattern of this.namePatterns) {
      if (pattern.types && !pattern.types.has(typeToCheck)) continue;
      if (pattern.notOnKeys && isKey) continue;
      const name = pattern.words ? wordsToCheck : nameToCheck;
      if (
        pattern.wholeApiName
          ? pattern.regex.test(field.apiName)
          : pattern.regex.test(name) ||
            pattern.regex.test(labelToCheck) ||
            (!pattern.words &&
              !isKey &&
              (pattern.wordTypes ?? TEXT_TYPES).has(typeToCheck) &&
              (runs ??= wordRuns(words)).some((run) => pattern.regex.test(run)))
      ) {
        if (pattern.paper) {
          // The API name tells, where it names the paper, whatever the type.
          const isInName = (runs ??= wordRuns(words)).some((run) => pattern.regex.test(run));
          if (saysSomethingOfAPaper(isInName ? words : wordsOfAPaper(field.label))) continue;
        }
        this.addDetection(detected, field, {
          classification: pattern.classification,
          detectionMethod: 'name_pattern',
          confidence: pattern.confidence,
          pattern: pattern.label,
        });
        return;
      }
    }
  }

  /**
   * Name what someone is in the words of another language than English and
   * French (`attributeWords.ts`), by the API name, then by the label. Never a
   * key a write may match on.
   *
   * @returns The fields whose word means something else as often, with what
   *   each says beside someone's name.
   */
  private detectAttributes(
    fields: readonly FieldDescribe[],
    detected: Map<string, PIIField>,
  ): Array<{ field: FieldDescribe; reading: AttributeReading }> {
    const beside: Array<{ field: FieldDescribe; reading: AttributeReading }> = [];
    for (const field of fields) {
      if (detected.has(field.apiName) || field.externalId === true || field.unique === true) {
        continue;
      }
      const type = field.type.toLowerCase();
      const reading =
        attributeSaidIn(apiNameWords(field.apiName).join(' '), type) ??
        attributeSaidIn(plainWords(field.label).join(' '), type);
      if (reading?.beside) beside.push({ field, reading });
      else if (reading) this.addAttribute(detected, field, reading);
    }
    return beside;
  }

  /** Add what a field says a person is, by the class and the confidence of its pattern. */
  private addAttribute(
    detected: Map<string, PIIField>,
    field: FieldDescribe,
    { label }: AttributeReading,
  ): void {
    const { classification, confidence } = ATTRIBUTE_FOUND.get(label)!;
    this.addDetection(detected, field, {
      classification,
      detectionMethod: 'name_pattern',
      confidence,
      pattern: label,
    });
  }

  /**
   * Name the texts only the fields beside them tell, which their own name
   * leaves in doubt (`fieldsReadTogether.ts`), and what someone is where its
   * word means something else as often. Never a key a write may match on, as
   * the names in another language are none.
   */
  private detectTogether(
    fields: readonly FieldDescribe[],
    detected: Map<string, PIIField>,
    attributes: ReadonlyArray<{ field: FieldDescribe; reading: AttributeReading }>,
  ): void {
    const texts = fields.filter(
      (field) =>
        TEXT_TYPES.has(field.type.toLowerCase()) &&
        field.externalId !== true &&
        field.unique !== true,
    );
    const names = texts.map((field) => field.apiName);
    const halves = halvesOfNamesIn(names);
    const numbers = numbersReadBeside(names, isPersonNameField);
    for (const field of texts) {
      if (detected.has(field.apiName)) continue;
      const isHalf = halves.has(field.apiName);
      if (!isHalf && !numbers.has(field.apiName)) continue;
      this.addDetection(detected, field, {
        classification: 'PII',
        detectionMethod: 'name_pattern',
        confidence: isHalf ? 0.85 : 0.95,
        pattern: isHalf ? 'person_name' : 'national_id',
      });
    }
    if (attributes.length === 0 || !holdsSomeonesName(fields)) return;
    for (const { field, reading } of attributes) this.addAttribute(detected, field, reading);
  }

  /** Check a field's Salesforce type to infer PII classification */
  private detectByType(field: FieldDescribe, detected: Map<string, PIIField>): void {
    if (detected.has(field.apiName)) {
      return;
    }

    const fieldType = field.type.toLowerCase();

    if (fieldType === 'email') {
      this.addDetection(detected, field, {
        classification: 'PII',
        detectionMethod: 'type_analysis',
        confidence: 0.95,
        pattern: 'email_type',
      });
    } else if (fieldType === 'phone') {
      this.addDetection(detected, field, {
        classification: 'PII',
        detectionMethod: 'type_analysis',
        confidence: 0.9,
        pattern: 'phone_type',
      });
    }
  }

  /** Scan sample data values for content matching PII regex patterns */
  private detectByContent(
    field: FieldDescribe,
    sampleData: Array<Record<string, unknown>>,
    detected: Map<string, PIIField>,
  ): void {
    if (detected.has(field.apiName)) {
      return;
    }

    for (const pattern of this.contentPatterns) {
      const matchCount = countContentMatches(field.apiName, sampleData, pattern);

      if (matchCount > 0) {
        const matchRatio = matchCount / sampleData.length;
        const adjustedConfidence = pattern.confidence * Math.min(matchRatio * 2, 1);

        this.addDetection(detected, field, {
          classification: pattern.classification,
          detectionMethod: 'content_pattern',
          confidence: adjustedConfidence,
          pattern: pattern.label,
        });
        return;
      }
    }
  }

  /** Add or update a PII detection entry, keeping the higher-confidence result */
  private addDetection(
    detected: Map<string, PIIField>,
    field: FieldDescribe,
    info: {
      classification: PIIField['classification'];
      detectionMethod: PIIField['detectionMethod'];
      confidence: number;
      pattern: string;
    },
  ): void {
    const existing = detected.get(field.apiName);
    if (existing && existing.confidence >= info.confidence) {
      return;
    }

    detected.set(field.apiName, {
      fieldApiName: field.apiName,
      fieldLabel: field.label,
      classification: info.classification,
      detectionMethod: info.detectionMethod,
      confidence: info.confidence,
      pattern: info.pattern,
    });
  }
}

/** Build the set of regex patterns for matching field API names and labels */
function buildNamePatterns(): NamePattern[] {
  return [
    { regex: /\bemail\b/i, classification: 'PII', confidence: 0.95, label: 'email' },
    { regex: /\bphone\b/i, classification: 'PII', confidence: 0.9, label: 'phone' },
    { regex: /\bmobilephone\b/i, classification: 'PII', confidence: 0.9, label: 'mobile_phone' },
    { regex: /\bpersonemail\b/i, classification: 'PII', confidence: 0.95, label: 'person_email' },
    {
      regex: /\bmailingstreet\b/i,
      classification: 'PII',
      confidence: 0.85,
      label: 'mailing_street',
    },
    {
      regex: /\bbillingstreet\b/i,
      classification: 'PII',
      confidence: 0.85,
      label: 'billing_street',
    },
    {
      // A lead's street, whose address has no prefix: a contact's mailing
      // street was replaced, and the same person's was copied once a lead.
      regex: /^street$/i,
      classification: 'PII',
      confidence: 0.85,
      label: 'street',
      types: TEXT_TYPES,
      wholeApiName: true,
    },
    { regex: /\bssn\b/i, classification: 'PII', confidence: 0.99, label: 'ssn', paper: true },
    {
      regex: /\bsocialsecuritynumber\b/i,
      classification: 'PII',
      confidence: 0.99,
      label: 'social_security_number',
      paper: true,
    },
    {
      regex: /\bsocial_security\b/i,
      classification: 'PII',
      confidence: 0.99,
      label: 'social_security',
      paper: true,
    },
    {
      // A French social security number: its NIR, or the words that name it
      // ("n° de sécurité sociale", `Numero_Securite_Sociale__c`).
      regex: /\b(?:nir|s[eé]curit[eé][\s_]?sociale)\b/i,
      classification: 'PII',
      confidence: 0.99,
      label: 'social_security_fr',
      types: TEXT_TYPES,
      notOnKeys: true,
    },
    {
      regex: /\bbirthdate\b/i,
      classification: 'PII',
      confidence: 0.9,
      label: 'birthdate',
      wordTypes: BIRTH_DATE_TYPES,
    },
    {
      regex: /\bdateofbirth\b/i,
      classification: 'PII',
      confidence: 0.9,
      label: 'date_of_birth',
      wordTypes: BIRTH_DATE_TYPES,
    },
    {
      regex: /\bdate_of_birth\b/i,
      classification: 'PII',
      confidence: 0.9,
      label: 'date_of_birth_underscore',
      wordTypes: BIRTH_DATE_TYPES,
    },
    {
      regex: { test: saysABirthdate },
      classification: 'PII',
      confidence: 0.9,
      label: 'birthdate',
      words: true,
      types: BIRTH_DATE_TYPES,
      notOnKeys: true,
    },
    {
      regex: /\bnationalid\b/i,
      classification: 'PII',
      confidence: 0.95,
      label: 'national_id',
      paper: true,
    },
    {
      regex: /\bnational_id\b/i,
      classification: 'PII',
      confidence: 0.95,
      label: 'national_id_underscore',
      paper: true,
    },
    {
      // A DNI, a CPF, a "Steuernummer", a "Codice fiscale", a passport in
      // French: the words a field of numbers is read by, for a text.
      regex: { test: saysAnIdentityNumber },
      classification: 'PII',
      confidence: 0.95,
      label: 'national_id',
      words: true,
      types: TEXT_TYPES,
      notOnKeys: true,
    },
    ...CARD_DATA,
    {
      regex: /\bcreditcardnumber\b/i,
      classification: 'PCI',
      confidence: 0.99,
      label: 'credit_card_number',
    },
    { regex: /\bcreditcard\b/i, classification: 'PCI', confidence: 0.95, label: 'credit_card' },
    {
      regex: /\bcredit_card\b/i,
      classification: 'PCI',
      confidence: 0.95,
      label: 'credit_card_underscore',
    },
    { regex: /\biban\b/i, classification: 'PCI', confidence: 0.95, label: 'iban' },
    { regex: /\bbankaccount\b/i, classification: 'PCI', confidence: 0.95, label: 'bank_account' },
    {
      regex: /\bbank_account\b/i,
      classification: 'PCI',
      confidence: 0.95,
      label: 'bank_account_underscore',
    },
    { regex: /\bmedical\b/i, classification: 'PHI', confidence: 0.85, label: 'medical' },
    { regex: /\bdiagnos/i, classification: 'PHI', confidence: 0.9, label: 'diagnosis' },
    { regex: /\bhealth\b/i, classification: 'PHI', confidence: 0.8, label: 'health' },
    { regex: /\bpatient\b/i, classification: 'PHI', confidence: 0.8, label: 'patient' },
    {
      regex: /\bpassport\b/i,
      classification: 'PII',
      confidence: 0.95,
      label: 'passport',
      paper: true,
    },
    {
      // "Driver's License", "Drivers' License", and not the drivers licensed.
      regex: /\b(?:driver(?:['’]?s['’]?)?.?|driving[\s_]?)licen(?!sed\b)/i,
      classification: 'PII',
      confidence: 0.95,
      label: 'driver_license',
      paper: true,
    },
    { regex: /\baddress\b/i, classification: 'PII', confidence: 0.8, label: 'address' },
    // Names were never flagged: with "Anonymize PII" on, Forge wrote every
    // contact's first and last name as the source held them.
    {
      regex: PERSON_NAME,
      classification: 'PII',
      confidence: 0.85,
      label: 'person_name',
      types: TEXT_TYPES,
    },
    {
      regex: PERSON_NAME_OTHER_LANGUAGES,
      classification: 'PII',
      confidence: 0.85,
      label: 'person_name',
      types: TEXT_TYPES,
      notOnKeys: true,
    },
    ...PERSONAL_ATTRIBUTES,
  ];
}

/** Build the set of regex patterns for matching field content values */
function buildContentPatterns(): ContentPattern[] {
  // Order matters: more specific patterns must come before broader ones
  // (e.g. SSN and credit card before phone, which is very greedy)
  return [
    {
      regex: /[\w.-]+@[\w.-]+\.\w{2,}/,
      classification: 'PII',
      confidence: 0.9,
      label: 'email_content',
    },
    { regex: /\d{3}-\d{2}-\d{4}/, classification: 'PII', confidence: 0.95, label: 'ssn_content' },
    {
      // Not glued to a letter or a digit: sixteen digits inside an IBAN pass
      // the Luhn check one time in ten, and are the IBAN's.
      regex: /(?<![A-Za-z0-9])\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/,
      classification: 'PCI',
      confidence: 0.95,
      label: 'credit_card_content',
      holds: (found) => passesLuhn(found.replace(/\D/g, '')),
    },
    {
      // A country that gives IBANs, and the check digits: two capitals, two
      // digits and a run took the subjects of a scratch org's sample cases,
      // a product's code and an id, for bank details.
      regex: new RegExp(IBAN_PATTERN_SOURCE),
      classification: 'PCI',
      confidence: 0.85,
      label: 'iban_content',
      holds: (found) => ibanLengthAt(found) !== undefined,
    },
    { regex: /\+?\d[\d\s-]{7,}/, classification: 'PII', confidence: 0.7, label: 'phone_content' },
  ];
}

/** Count how many sample data records have a field value holding a match of the pattern, its check passed */
function countContentMatches(
  fieldApiName: string,
  sampleData: Array<Record<string, unknown>>,
  pattern: ContentPattern,
): number {
  let count = 0;
  for (const record of sampleData) {
    const value = record[fieldApiName];
    if (typeof value === 'string' && holdsMatch(pattern, value)) {
      count++;
    }
  }
  return count;
}

/** Determine risk level based on the number of detected PII fields */
function computeRiskLevel(piiCount: number): PIIDetectionResult['riskLevel'] {
  if (piiCount === 0) {
    return 'none';
  }
  if (piiCount <= 2) {
    return 'low';
  }
  if (piiCount <= 5) {
    return 'medium';
  }
  if (piiCount <= 10) {
    return 'high';
  }
  return 'critical';
}
