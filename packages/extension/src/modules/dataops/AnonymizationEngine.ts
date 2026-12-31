import { createHmac, randomBytes } from 'node:crypto';

import type {
  AnonymizedPersona,
  DataOpsAnonymizationRule,
  AnonymizationMethod,
} from '@sandforge/shared';

import {
  NOWHERE,
  addressWithin,
  addressesOf,
  eachAddress,
  digitsOf,
  eachNumber,
} from '../../core/common/contactPointLists.js';
import { together, type GivenBook } from '../../core/common/keptAddresses.js';
import { halfOfAName } from '../../core/precheck/fieldsReadTogether.js';
import { contactPointOf, isPersonNameField } from '../../core/precheck/PIIDetector.js';
import {
  keyedShuffle,
  namesHeldBy,
  ownEmailFirst,
  personaPartOf,
  PersonaRegistry,
} from '../autopilot/SmartAnonymizer.js';
import type { HeldNames, PersonaPart } from '../autopilot/SmartAnonymizer.js';
import { addressOfASender, namesAParty, namesSomeoneWhole } from './everyPersonalField.js';
import { withItsCompany } from './companiesOfTheRows.js';
import { isLookedForInOneLine, readsAsOneLine } from './oneLineTextsInPlace.js';
import { isOfCompaniesAlone, withOwnNames } from './ownNames.js';
import { partOfAPersonsAddress } from './personAddress.js';
import { withNameParts } from './personNameParts.js';
import { numberAsTyped } from './madeUpNumbers.js';
import { madeUpSender, nameOfTheirRecord } from './senderNames.js';
import { redactShortText } from './shortTextRedaction.js';
import { TextsCutOfRecords } from './textsCut.js';
import { isContactPointValue, redactText } from './textRedaction.js';
import type { KnownValue, NamesAround } from './textRedaction.js';
import type { RuleOnItsField } from './fieldTakes.js';
import { ValuesApart, type GivenApart } from './valuesApart.js';

/**
 * The rest of a lead's address, which a persona fills as it fills a contact's
 * mailing one: its street is among the persona's fields.
 */
const LEAD_ADDRESS_FIELDS: Readonly<Record<string, keyof AnonymizedPersona>> = {
  City: 'city',
  PostalCode: 'postalCode',
};

/** The part of a persona a field of an object takes, when it takes one. */
function personaFieldOf(objectApiName: string, fieldApiName: string): PersonaPart | undefined {
  const part = personaPartOf(objectApiName, fieldApiName);
  if (part !== undefined) return part;
  if (Object.hasOwn(LEAD_ADDRESS_FIELDS, fieldApiName)) return LEAD_ADDRESS_FIELDS[fieldApiName];
  return undefined;
}

/** The part of a persona a rule writes: the one it says, its field's, or a part of a custom address of the person. */
function personaPartIn(
  { objectApiName, fieldApiName, namePart }: RuleOnItsField,
  everything: boolean,
): PersonaPart | undefined {
  return (
    namePart ??
    personaFieldOf(objectApiName, fieldApiName) ??
    (everything ? partOfAPersonsAddress(objectApiName, fieldApiName) : undefined)
  );
}

/**
 * The values of a record that its text may name it by, and that the run masks
 * in their own fields: its names, in parts or whole, addresses, emails and
 * phones. A picklist's value or a state's code is left out: "Other" or "ME"
 * would be taken out of every sentence that holds the word.
 *
 * @param original - The record as it was read.
 * @param masked - The record once the rules other than redact were applied.
 * @param everything - Whether the run masks everything: a custom address of
 *   the person is then one of these values.
 */
export function knownValuesOf(
  original: Record<string, unknown>,
  masked: Record<string, unknown>,
  rules: readonly RuleOnItsField[],
  everything: boolean,
): KnownValue[] {
  return rules.flatMap((rule) => {
    if (rule.method === 'redact') return [];
    const field = rule.fieldApiName;
    const made = masked[field];
    if (everything && typeof made === 'number' && made !== original[field]) {
      const typed = numberAsTyped(original[field]);
      return typed === undefined ? [] : [{ original: typed, masked: String(made), field }];
    }
    const value = original[field];
    if (typeof value !== 'string') return [];
    if (
      !isPersonNameField(field) &&
      halfOfAName(field) === undefined &&
      !namesSomeoneWhole(rule.objectApiName, field) &&
      !namesAParty(field) &&
      personaPartIn(rule, everything) === undefined &&
      !isContactPointValue(value)
    ) {
      return [];
    }
    const written = masked[field];
    return [
      {
        original: value,
        masked: written === null || written === undefined ? null : String(written),
        // Its field said: of its values, a text keeps a first name alone where it is a word.
        field,
        ...(rule.namePart === 'wholeName' ? { whole: true as const } : {}),
      },
    ];
  });
}

/** The web addresses of a record that its rules empty, a website or a profile. */
function emptiedLinksOf(
  original: Readonly<Record<string, unknown>>,
  masked: Readonly<Record<string, unknown>>,
  rules: readonly RuleOnItsField[],
): KnownValue[] {
  return rules.flatMap(({ fieldApiName: field, takes }) => {
    const value = original[field];
    return takes?.type === 'url' && typeof value === 'string' && masked[field] === null
      ? [{ original: value, masked: null, field }]
      : [];
  });
}

/**
 * Number of characters a `truncate` rule keeps.
 *
 * A rule that says nothing keeps nothing. Zero is the only safe default — the
 * caller who never thought about N must not get a plaintext fragment by
 * accident — and anything that is not a positive number counts as saying
 * nothing.
 */
function truncateLengthOf(config: DataOpsAnonymizationRule['config']): number {
  const raw: unknown = config.truncateLength;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

/**
 * Number of characters a `mask` rule leaves at the end of a value of
 * `length`, from `config.maskKeepLast`. A value no longer than that is masked
 * whole: kept, it would be the value itself. Anything that is not a positive
 * number keeps nothing.
 */
function keptAtEnd(config: DataOpsAnonymizationRule['config'], length: number): number {
  const raw: unknown = config.maskKeepLast;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  const keep = Math.floor(raw);
  return length > keep ? keep : 0;
}

/** A value an Email field would hold: something, an @, something, and no space. */
const EMAIL_ADDRESS = /^[^\s@]+@[^\s@]+$/;

/** How many made-up values a field is offered before one in the layout of what it held (`maskedValues.ts`). */
const DRAWN_BEFORE_ITS_LIKE = 3;

/** The local part of an address, kept, at {@link NOWHERE}. */
function undeliverable(address: string): string {
  const at = address.lastIndexOf('@');
  return `${at === -1 ? address : address.slice(0, at)}${NOWHERE}`;
}

/**
 * Whether a value is written over address by address: one address, whatever
 * its field, or a text named for an email that holds some among other words.
 * The rules of a masking say no type: a value is read as the text it is.
 */
function holdsAddresses(value: string, { fieldApiName }: DataOpsAnonymizationRule): boolean {
  return (
    EMAIL_ADDRESS.test(value) ||
    (contactPointOf(fieldApiName, 'string') === 'email' && addressesOf(value).length > 0)
  );
}

/** What the texts of a record are redacted with: see {@link AnonymizationEngine.anonymize}. */
interface MaskedBy {
  rules: readonly RuleOnItsField[];
  lengths?: ReadonlyMap<string, number>;
  around?: NamesAround;
}

/** Thrown when a hash rule would produce an unkeyed, brute-forceable digest. */
export class MissingHashSaltError extends Error {
  constructor(fieldApiName: string) {
    super(
      `Hash rule for ${fieldApiName} has no hashSalt. The values being hashed are ` +
        `low-entropy PII (emails, phone numbers, names), so an unkeyed digest is ` +
        `recovered by enumeration in seconds. Set config.hashSalt to a secret value.`,
    );
    this.name = 'MissingHashSaltError';
  }
}

/**
 * Applies anonymization rules to records in order to protect
 * sensitive data (PII, PHI, etc.) before moving data between environments.
 * Supports 9 rule types: mask, hash, fake, nullify, shuffle, truncate,
 * constant, preserve_format, and redact.
 */
export class AnonymizationEngine {
  private readonly personaRegistry: PersonaRegistry;

  /** HMAC key used by rules that carry no `config.hashSalt`. See the constructor. */
  private readonly fallbackKey: string;

  /**
   * Whether `fake` writes over each phone number one of its own, in its layout
   * and the same wherever the run meets it (`FictionalNumbers`), as one that
   * masks everything does and an erasure too. Without it, a phone takes the
   * persona's, one for all those of a record.
   */
  keepsLayouts: boolean;

  /**
   * @param personaRegistry - Shared persona source for rules that carry no
   *   `config.hashSalt`. Pass the same registry as the
   *   autopilot run to keep a record's fake identity consistent across modules.
   *   A salted rule draws from its own registry instead, so that its output is
   *   reproducible from the salt alone.
   * @param fallbackKey - HMAC key for `shuffle` and `fake` when the rule carries
   *   no `config.hashSalt`, and the key a registry built here picks personas
   *   with. When omitted a random per-instance key
   *   is generated: outputs stay consistent within a run but differ between
   *   runs. There is
   *   deliberately no fixed default — a hardcoded key would make every
   *   installation's permutations identical and therefore invertible by anyone.
   *   `hash` is excluded: it throws instead, because a digest that silently
   *   changes between runs breaks the foreign keys it is meant to preserve.
   * @param everything - Whether the run masks everything it recognizes, as the
   *   automatic template does: a custom address of a person takes their
   *   made-up one, and is looked for in their texts. A template of rules
   *   writes there what it wrote.
   */
  constructor(
    personaRegistry?: PersonaRegistry,
    fallbackKey?: string,
    private readonly everything = false,
  ) {
    this.keepsLayouts = everything;
    this.fallbackKey = fallbackKey ?? randomBytes(32).toString('hex');
    this.personaRegistry = personaRegistry ?? new PersonaRegistry(this.fallbackKey);
  }

  /**
   * Persona sources keyed by the salt that picks from them, one per salt.
   *
   * A `fake` rule used to draw from the instance registry alone, whose key is
   * random unless the caller passed one: the same record got a different
   * person on every run, while `hash` and `shuffle` on the same rule were
   * already reproducible from its `hashSalt`. Keying the registry by that salt
   * too makes the whole rule reproducible.
   */
  private readonly saltedRegistries = new Map<string, PersonaRegistry>();

  /**
   * The persona source a rule draws from: its own, keyed by `config.hashSalt`,
   * or the instance registry when the rule carries no salt.
   */
  private registryFor(rule: DataOpsAnonymizationRule): PersonaRegistry {
    const salt = rule.config.hashSalt;
    if (!salt) return this.personaRegistry;
    let registry = this.saltedRegistries.get(salt);
    if (!registry) {
      registry = new PersonaRegistry(salt);
      this.saltedRegistries.set(salt, registry);
    }
    return registry;
  }

  /** The values of the fields no two records may hold one of, by the key they are drawn with. */
  private readonly apart = new Map<string, ValuesApart>();

  private apartFor(rule: DataOpsAnonymizationRule): ValuesApart {
    const key = rule.config.hashSalt ?? this.fallbackKey;
    // A mobile held as a number is given the one of the phone fields that hold it.
    const numberOf = (written: string): string | undefined =>
      this.keepsLayouts ? this.registryFor(rule).numbers.inAText(written) : undefined;
    const apart = this.apart.get(key) ?? new ValuesApart(key, undefined, numberOf);
    this.apart.set(key, apart);
    return apart;
  }

  /** The number the run writes in a text over one it holds, that of the phone fields that hold it: see {@link keepsLayouts}. */
  numberInAText(written: string): string {
    return this.personaRegistry.numbers.inAText(written);
  }

  /**
   * A value made up for a record that holds `read` in the field of `rule`, in
   * place of one the org refused: no other record's of the run, and another
   * for each `attempt`, in the layout of `read` when `likeIt` says so
   * (`ValuesApart.madeUp`).
   */
  madeUpFor(
    rule: RuleOnItsField,
    read: unknown,
    attempt: number,
    likeIt = false,
  ): string | number | undefined {
    // A person's number has one layout: written like it, it is one more draw.
    const number = this.numberFor(rule, read, attempt + (likeIt ? DRAWN_BEFORE_ITS_LIKE : 0));
    if (number !== undefined) return number ?? undefined;
    return this.apartFor(rule).madeUp(rule, read, attempt, likeIt);
  }

  /** The fields a method writes one value in for several records, or one too long, and how many were given their own. */
  givenApart(): GivenApart[] {
    return [...this.apart.values()].flatMap((apart) => apart.said());
  }

  /**
   * What the run drew so far that a run carrying on from it must not draw
   * again: how many times each made-up name was given, and the names it gave
   * to people ahead of their own record ({@link anonymizeAhead},
   * {@link PersonaRegistry.namesGiven}). It covers the registry every rule
   * without a salt draws from: every Fake rule of a masking run, which gives a
   * salt to hash rules alone.
   */
  namesGiven(): string {
    return this.personaRegistry.namesGiven();
  }

  /**
   * Carry on from what a run drew, as {@link namesGiven} wrote it: a resume
   * gives no name and no address the run it resumes gave.
   *
   * @returns Whether it could: false, changing nothing, for anything else.
   */
  continueFrom(namesGiven: string): boolean {
    return this.personaRegistry.continueFrom(namesGiven);
  }

  /**
   * Forget the people given to the records masked so far, every registry's,
   * and keep the names given (`PersonaRegistry.forgetRecords`): a run in
   * slices calls it as each slice ends, so it holds one slice's people.
   */
  forgetRecords(): void {
    this.personaRegistry.forgetRecords();
    for (const registry of this.saltedRegistries.values()) registry.forgetRecords();
  }

  /** The addresses and the numbers it gives, but those a rule draws with a salt of its own. */
  get given(): GivenBook {
    return together(this.personaRegistry.addresses, this.personaRegistry.numbers);
  }

  /** The people held now, every registry's: one per record masked since they were last forgotten. */
  peopleHeld(): number {
    let held = this.personaRegistry.size;
    for (const registry of this.saltedRegistries.values()) held += registry.size;
    return held;
  }

  /**
   * Anonymize all records according to the provided rules.
   * Each rule targets a specific object/field combination.
   * @param records - The records to anonymize
   * @param rules - The anonymization rules to apply; one told what its field
   *   takes writes there a value the field takes, no two records one of a
   *   field the org holds unique (`valuesApart.ts`).
   * @param lengths - The most characters each field of the object takes, by
   *   API name, as the describe the run reads gives it: a redacted text and
   *   the address `preserve_format` writes are held to it.
   * @param around - The names of the people the records point at, which a
   *   redacted text is read for too (`PeopleOfTheRows`).
   * @returns A new array of anonymized records (originals are not mutated)
   */
  anonymize(
    records: Record<string, unknown>[],
    rules: RuleOnItsField[],
    lengths?: ReadonlyMap<string, number>,
    around?: NamesAround,
  ): Record<string, unknown>[] {
    const told = this.everything ? withNameParts(rules) : rules;
    const ordered = ownEmailFirst(told);
    return records.map((record) => {
      const copy = { ...record };
      // Every field of a record must draw from the same persona, or a "fake"
      // Contact ends up with one person's name and another's email.
      const recordId = String(record['Id'] ?? record['id'] ?? '');
      const names = namesHeldBy(record, told);
      const redacted: RuleOnItsField[] = [];
      for (const rule of ordered) {
        if (!(rule.fieldApiName in copy)) continue;
        // Redact writes into a text what the other rules write in their
        // fields: it goes once they have, wherever the template lists it.
        const number = this.numberFor(rule, record[rule.fieldApiName]);
        if (rule.method === 'redact') redacted.push(rule);
        else if (number !== undefined) copy[rule.fieldApiName] = number;
        else {
          const written =
            this.senderOver(rule, record, around) ??
            this.applyRule(
              copy[rule.fieldApiName],
              rule,
              recordId,
              lengths?.get(rule.fieldApiName),
              names,
            );
          copy[rule.fieldApiName] = this.apartFor(rule).of(
            rule,
            record[rule.fieldApiName],
            written,
            this.everything,
            !this.ahead,
          );
        }
      }
      if (redacted.length > 0) {
        this.redactInto(copy, record, redacted, { rules: told, lengths, around });
      }
      return copy;
    });
  }

  /** Write in `copy` the texts of `record` its `redacted` rules are for, beside what its other fields hold there. */
  private redactInto(
    copy: Record<string, unknown>,
    record: Readonly<Record<string, unknown>>,
    redacted: readonly RuleOnItsField[],
    { rules, lengths, around }: MaskedBy,
  ): void {
    const recordId = String(record['Id'] ?? '');
    this.cut.reading(recordId);
    const known = knownValuesOf(record, copy, rules, this.everything);
    const emptied = emptiedLinksOf(record, copy, rules);
    for (const rule of redacted) {
      const read = record[rule.fieldApiName];
      const length = lengths?.get(rule.fieldApiName);
      const written = this.applyRedact(read, rule, known, length, around, emptied, () =>
        this.cut.note(recordId, rule.fieldApiName),
      );
      // Two texts apart by a name or a number alone are one once it is redacted.
      copy[rule.fieldApiName] = rule.takes?.unique
        ? this.apartFor(rule).of(rule, read, written, this.everything, !this.ahead)
        : written;
    }
  }

  /**
   * The texts of a record whose other fields end up holding `written`: the org
   * refused what {@link anonymize} gave one, and it is written another way. The
   * number, the name or the address its texts say is the one the field holds,
   * and so is the address the run gives wherever it meets the person's next.
   *
   * @param written - What each field of the record holds, or is about to.
   */
  textsBeside(
    record: Readonly<Record<string, unknown>>,
    written: Readonly<Record<string, unknown>>,
    masked: MaskedBy,
  ): Record<string, unknown> {
    const told = this.everything ? withNameParts(masked.rules) : masked.rules;
    for (const rule of told) {
      const [read, made] = [record[rule.fieldApiName], written[rule.fieldApiName]];
      if (rule.method !== 'fake' || personaPartIn(rule, this.everything) !== 'email') continue;
      if (typeof read !== 'string' || typeof made !== 'string' || !EMAIL_ADDRESS.test(made)) {
        continue;
      }
      this.registryFor(rule).addresses.own(read, String(record['Id'] ?? ''), made);
    }
    const redacted = told.filter(
      ({ method, fieldApiName }) => method === 'redact' && fieldApiName in record,
    );
    const copy = { ...written };
    this.redactInto(copy, record, redacted, { ...masked, rules: told });
    return Object.fromEntries(redacted.map(({ fieldApiName: of }) => [of, copy[of]]));
  }

  /**
   * What `fake` writes in a number field its name gives to a person's number,
   * a mobile or a passport: a made-up number, the same for the same one, where
   * the token it writes in a text has the org refuse the whole record.
   * Undefined for any other field, and empty where none fits. Outside the
   * mode `everything`, one the org holds unique takes any number of its own,
   * as it did ({@link ValuesApart.of}).
   */
  private numberFor(rule: RuleOnItsField, held: unknown, attempt = 0): number | null | undefined {
    if (rule.method !== 'fake' || (!this.everything && rule.takes?.unique)) return undefined;
    return this.apartFor(rule).personalNumber(rule, held, this.everything, attempt);
  }

  /**
   * What `fake` writes, in the mode `everything`, over the name whoever wrote
   * in gave: the one the run writes on their record, where it masks one of that
   * name (`nameOfTheirRecord`), else the same on each record that holds the
   * address they gave, a case's and an email's (`madeUpSender`).
   */
  private senderOver(
    rule: RuleOnItsField,
    record: Readonly<Record<string, unknown>>,
    names: NamesAround | undefined,
  ): string | undefined {
    if (!this.everything || rule.method !== 'fake') return undefined;
    const held = record[rule.fieldApiName];
    if (held === null || held === undefined || held === '') return undefined;
    const isUnique = rule.takes?.unique === true;
    const theirs = isUnique ? undefined : nameOfTheirRecord(rule.fieldApiName, held, names);
    if (theirs !== undefined) return theirs;
    const beside = addressOfASender(rule.fieldApiName);
    return beside && madeUpSender(record[beside], this.registryFor(rule).addresses);
  }

  /** The texts it cut to the length of their field, of the records whose update is not answered. */
  readonly cut = new TextsCutOfRecords();
  /** Whether the record anonymized now is one whose own turn comes later: {@link anonymizeAhead}. */
  private ahead = false;

  /**
   * One record as {@link anonymize} will give it when its turn comes, for a
   * text masked before it that names the person: the name made up for them now
   * is the one their record takes, once their slice ended
   * ({@link forgetRecords}) and in a resume ({@link continueFrom}) too.
   */
  anonymizeAhead(
    record: Record<string, unknown>,
    rules: DataOpsAnonymizationRule[],
    lengths?: ReadonlyMap<string, number>,
  ): Record<string, unknown> {
    this.ahead = true;
    try {
      return this.anonymize([record], rules, lengths)[0];
    } finally {
      this.ahead = false;
    }
  }

  /**
   * Apply a single anonymization rule to a value.
   * Dispatches to the appropriate handler based on rule type.
   * @param value - The original field value
   * @param rule - The anonymization rule to apply
   * @param recordId - Id of the record the value came from, when known. Only
   *   `fake` uses it, to keep one record's fields on one persona.
   * @param length - The most characters the field takes, when known: the
   *   addresses written there are held to it.
   * @param names - The names the record holds, which `fake` does not give back
   *   to it: the value's own, by default.
   * @returns The anonymized value
   */
  applyRule(
    value: unknown,
    rule: RuleOnItsField,
    recordId = '',
    length?: number,
    names: HeldNames = namesHeldBy({ [rule.fieldApiName]: value }),
  ): unknown {
    const handlers: Partial<
      Record<AnonymizationMethod, (v: unknown, r: RuleOnItsField) => unknown>
    > = {
      mask: (v, r) => this.applyMask(v, r),
      hash: (v, r) => this.applyHash(v, r, length),
      fake: (v, r) => this.applyFake(v, r, recordId, names, length),
      // A checkbox is never empty: it is unticked, where the org refuses a null.
      nullify: (v) => (typeof v === 'boolean' ? false : null),
      shuffle: (v, r) => this.applyShuffle(v, r),
      truncate: (v, r) => this.applyTruncate(v, r),
      constant: (_v, r) => r.config.constantValue ?? '',
      preserve_format: (v, r) => this.applyPreserveFormat(v, r, length),
      redact: (v, r) => this.applyRedact(v, r, []),
    };

    const handler = handlers[rule.method];
    if (!handler) {
      return value;
    }
    return handler(value, rule);
  }

  /**
   * Preview anonymization on a limited sample of records.
   * @param records - The full record set
   * @param rules - The anonymization rules to apply
   * @param sampleSize - Maximum number of records to include in the preview
   * @returns Anonymized sample records
   */
  preview(
    records: Record<string, unknown>[],
    rules: DataOpsAnonymizationRule[],
    sampleSize: number,
  ): Record<string, unknown>[] {
    const sample = records.slice(0, Math.max(0, sampleSize));
    return this.anonymize(sample, rules);
  }

  /**
   * Validate a set of anonymization rules and return any errors found.
   * @param rules - The rules to validate
   * @returns Array of validation error messages; empty if all rules are valid
   */
  validateRules(rules: DataOpsAnonymizationRule[]): string[] {
    const errors: string[] = [];

    for (const rule of rules) {
      if (!rule.fieldApiName) {
        errors.push('Rule must specify a fieldApiName');
      }
      if (!rule.objectApiName) {
        errors.push('Rule must specify an objectApiName');
      }
      if (rule.method === 'mask' && !rule.config.maskChar) {
        errors.push(`Mask rule for ${rule.fieldApiName} must specify a maskChar`);
      }
      if (
        rule.method === 'hash' &&
        rule.config.hashAlgorithm !== 'sha256' &&
        rule.config.hashAlgorithm !== 'md5'
      ) {
        errors.push(
          `Hash rule for ${rule.fieldApiName} must specify hashAlgorithm as sha256 or md5`,
        );
      }
      if (rule.method === 'hash' && !rule.config.hashSalt) {
        errors.push(
          `Hash rule for ${rule.fieldApiName} must specify a hashSalt — an unkeyed ` +
            `digest of low-entropy PII is trivially reversible`,
        );
      }
      if (rule.method === 'constant' && rule.config.constantValue === undefined) {
        errors.push(`Constant rule for ${rule.fieldApiName} must specify a constantValue`);
      }
    }

    return errors;
  }

  private applyMask(value: unknown, rule: DataOpsAnonymizationRule): string {
    const str = String(value ?? '');
    const maskChar = rule.config.maskChar ?? '*';
    // By character: one written in two halves is masked, or kept, whole.
    const chars = [...str];
    const start = rule.config.maskStart ?? 0;
    const end = rule.config.maskEnd ?? chars.length - keptAtEnd(rule.config, chars.length);

    for (let i = start; i < Math.min(end, chars.length); i++) {
      chars[i] = maskChar;
    }
    return chars.join('');
  }

  /**
   * Hash: keyed HMAC over the value.
   *
   * Uses HMAC rather than a bare digest because the inputs are low-entropy PII:
   * an unkeyed hash of a phone number or an email is recovered by enumerating
   * the keyspace, so the salt is the only thing providing real protection —
   * hence {@link MissingHashSaltError} instead of a silent `?? ''` fallback.
   * This mirrors the ADR-0003 model already used by DeterministicPseudonymizer.
   *
   * The digest is truncated to 32 hex chars (128 bits): far beyond collision
   * range for a sandbox dataset, and short enough that the result still fits
   * the Salesforce text fields these values are written back into.
   *
   * An address is hashed into an address. An Email field takes an address or
   * nothing, and `sha256:…` is neither: the org refuses the whole record, so
   * its name and phone keep their real values along with the email. The digest
   * becomes the local part at {@link NOWHERE}, and the same address still
   * gives the same pseudonym on every object it appears on. A text named for an
   * email has each of its addresses hashed so.
   */
  private applyHash(value: unknown, rule: DataOpsAnonymizationRule, maxLength?: number): string {
    const salt = rule.config.hashSalt;
    if (!salt) {
      throw new MissingHashSaltError(rule.fieldApiName);
    }
    const algo = rule.config.hashAlgorithm ?? 'sha256';
    const input = String(value ?? '');
    const digest = (of: string): string =>
      createHmac(algo, salt).update(of).digest('hex').slice(0, 32);
    if (EMAIL_ADDRESS.test(input)) {
      const address = addressWithin(`${algo}-${digest(input)}${NOWHERE}`, maxLength);
      if (address !== undefined) return address;
    }
    // An email field holds its address in lower case, a list as it was typed.
    const list = holdsAddresses(input, rule)
      ? eachAddress(input, (one) => `${algo}-${digest(one.toLowerCase())}${NOWHERE}`, { maxLength })
      : '';
    return list === '' ? `${algo}:${digest(input)}` : list;
  }

  /**
   * Fake: substitute a field-appropriate value drawn from a coherent persona.
   *
   * A `fake_<method>_<locale>_<length>` placeholder fails twice over: the
   * character count alone re-identifies a record inside a known population, and
   * the string is not a valid email, phone or postal code, so the anonymized org
   * trips validation rules the real one passed. {@link PersonaRegistry} already
   * produces well-formed values for autopilot; reuse it rather than re-inventing.
   *
   * Personas are keyed by record id when the caller has one. A bare `applyRule`
   * has none, so the key is a keyed digest of the value instead: same value,
   * same persona, and the registry never holds plaintext PII as a map key.
   *
   * Which registry answers is decided by the rule's salt — see
   * {@link registryFor}.
   *
   * A made-up address goes where a hashed one does, at
   * {@link NOWHERE}. The persona's own is at `example.com`,
   * a registered domain that resolves and that nothing promises will never
   * take mail, while the masked org's alerts and flows go on sending it.
   *
   * One address of the source is given one made-up address, wherever the run
   * meets it: a contact's email, the web form they opened a case by, a custom
   * text that holds several (`AddressBook`).
   */
  private applyFake(
    value: unknown,
    rule: RuleOnItsField,
    recordId: string,
    names: HeldNames,
    maxLength?: number,
  ): string {
    const personaKey = recordId !== '' ? recordId : this.keyedDigest(String(value ?? ''), rule);
    const registry = this.registryFor(rule);
    const persona = registry.getPersona(personaKey, names, this.ahead);
    const personaField = personaPartIn(rule, this.everything);
    const { addresses, numbers } = registry;
    if (personaField === 'email') {
      const drawn = undeliverable(persona.email);
      return typeof value === 'string' && value.trim() !== ''
        ? addresses.own(value, personaKey, drawn)
        : drawn;
    }
    const text = String(value ?? '');
    const numberIn = this.keepsLayouts ? this.phoneHeldBy(rule, personaField) : undefined;
    if (numberIn !== undefined && text.trim() !== '') {
      const number =
        numberIn === 'field'
          ? numbers.over(text, maxLength, rule.takes?.unique)
          : numbers.overEach(text, maxLength);
      if (number !== undefined) return number;
    }
    if (personaField) {
      return registry.valueOver(persona, personaField, value);
    }
    // Unmapped field: a fixed-width opaque token, so nothing about the original
    // — its length least of all — survives in the shape of the replacement.
    const token = this.keyedDigest(`${rule.fieldApiName}:${personaKey}`, rule).slice(0, 8);
    // An address in a field the persona does not name — a second email field,
    // a custom one — is replaced by an address, as a hash replaces it: an Email
    // field takes an address or nothing, and refuses the whole record over
    // `fake_…`, its name and phone included.
    if (holdsAddresses(text, rule)) {
      const list = eachAddress(
        text,
        (one) => addresses.of(one, addresses.drawn(one).replace('_', '-')),
        { maxLength },
      );
      if (list !== '') return list;
    }
    if (contactPointOf(rule.fieldApiName, 'string') === 'phone') {
      const numbers = eachNumber(text, (one) => this.numberOver(one, rule), { maxLength });
      if (numbers !== undefined && numbers !== '') return numbers;
    }
    return `fake_${token}`;
  }

  /** Where the field of a rule holds phone numbers: alone in it, or in a text its name gives to one. */
  private phoneHeldBy(
    { fieldApiName, takes }: RuleOnItsField,
    part: PersonaPart | undefined,
  ): 'field' | 'text' | undefined {
    if (part === 'phone' || takes?.type === 'phone') return 'field';
    if (part !== undefined) return undefined;
    return contactPointOf(fieldApiName, 'string') === 'phone' ? 'text' : undefined;
  }

  /** A number of the range kept for fiction, the same for the same digits. */
  private numberOver(number: string, rule: DataOpsAnonymizationRule): string {
    const drawn = this.keyedDigest(`phone:${digitsOf(number)}`, rule).slice(0, 8);
    return `+3363998${String(parseInt(drawn, 16) % 10_000).padStart(4, '0')}`;
  }

  /**
   * Shuffle: keyed permutation of the characters.
   *
   * A rotation — or any permutation fixed by the algorithm rather than by a
   * secret — is a public transformation that anyone holding the output can run
   * backwards. See {@link keyedShuffle} for why the key matters, and why
   * `shuffle` is still not a substitute for `fake` or `hash`.
   */
  private applyShuffle(value: unknown, rule: DataOpsAnonymizationRule): string {
    return keyedShuffle(String(value ?? ''), rule.config.hashSalt ?? this.fallbackKey);
  }

  /**
   * Truncate: keep N characters, N from `config.truncateLength` — the last N
   * unless `config.truncateKeep` says `first`.
   *
   * The last N by default: the opening characters of a name, an email local
   * part or a record id are the identifying ones, so a kept prefix leaves
   * "Ale…" standing for Alexander. A suffix narrows far less, and N defaults to
   * 0 so a rule that never specified a length keeps nothing at all. A postal
   * code runs the other way: its opening characters name a region and the rest
   * narrow it to a street, which is why HIPAA's de-identification keeps the
   * first three digits of a ZIP code. The first N are kept only when a rule
   * asks for them.
   */
  private applyTruncate(value: unknown, rule: DataOpsAnonymizationRule): string {
    const keep = truncateLengthOf(rule.config);
    // `slice(-0)` returns the whole string, so zero has to short-circuit.
    if (keep === 0) return '';
    const chars = [...String(value ?? '')];
    const kept = rule.config.truncateKeep === 'first' ? chars.slice(0, keep) : chars.slice(-keep);
    return kept.join('');
  }

  /**
   * Redact: the personal data a text holds replaced where it stands, the rest
   * of the text kept (`redactText`). What it writes for an address or a number
   * the record does not hold is keyed as `fake` and `hash` are, by the rule's
   * salt or the run's key: the same in every record of the run, and another in
   * the next window. A value that is no text is left as it is.
   *
   * @param known - The values the run masks in the record's other fields, and
   *   what it writes there.
   * @param length - The most characters the field takes, as its describe
   *   gives it: the redacted text is held to it (`withinLength`). The text
   *   was read from the field it goes back to, whose length the org counts
   *   in UTF-16 code units as `String.length` does: as read, it fits, and it
   *   is never cut shorter than it was read.
   * @param names - The names of the people the record points at, its own
   *   among them; absent, its own is read from `known`.
   * @param emptied - The web addresses the run empties on the record, looked
   *   for in its texts of one line.
   * @param lostItsEnd - Told when it is cut to that length.
   */
  private applyRedact(
    value: unknown,
    rule: RuleOnItsField,
    known: readonly KnownValue[],
    length?: number,
    names?: NamesAround,
    emptied: readonly KnownValue[] = [],
    lostItsEnd?: () => void,
  ): unknown {
    if (typeof value !== 'string') return value;
    const options = {
      known,
      names: withItsCompany(
        known,
        !names || isOfCompaniesAlone(names) ? withOwnNames(known, names, this.everything) : names,
      ),
      digest: (input: string) => this.keyedDigest(input, rule),
      addressOf: (address: string, drawn: string) =>
        this.registryFor(rule).addresses.of(address, drawn),
      numberOf: this.keepsLayouts
        ? (written: string) => this.registryFor(rule).numbers.inAText(written)
        : undefined,
      length: length !== undefined && length > 0 ? Math.max(length, value.length) : undefined,
      lostItsEnd,
    };
    // A text of one line holds codes more often than sentences: read by the
    // shapes a long one is, an order number became a phone number.
    return this.everything && readsAsOneLine(rule)
      ? redactShortText(value, {
          ...options,
          known: known.filter(({ field }) => isLookedForInOneLine(field)),
          addresses: emptied,
          field: rule.fieldApiName,
        })
      : redactText(value, { ...options, machines: this.everything });
  }

  /** HMAC over `input`, keyed by the rule salt when set and the instance key otherwise. */
  private keyedDigest(input: string, rule: DataOpsAnonymizationRule): string {
    return createHmac('sha256', rule.config.hashSalt ?? this.fallbackKey)
      .update(input)
      .digest('hex');
  }

  /**
   * Preserve format: each letter written `x`, each digit `0`, the rest kept.
   *
   * A letter or a digit of any script: with A to Z and 0 to 9 alone, a name
   * written in Cyrillic or in Chinese went back as it was, and the accented
   * letters of a French one stayed.
   *
   * An address keeps the shape of its local part alone, at
   * {@link NOWHERE} as `hash` and `fake` write theirs:
   * `acme.com` became `xxxx.xxx`, and `.xxx` is a domain anyone can register
   * under. That domain can be longer than the one it replaces, and the org
   * refuses a value too long with its whole record: the local part is cut to
   * the field, and a field too short for any address there takes the shape of
   * the local part alone.
   *
   * @param length - The most characters the field takes, when known.
   */
  private applyPreserveFormat(
    value: unknown,
    rule: DataOpsAnonymizationRule,
    length?: number,
  ): string {
    const text = String(value ?? '');
    const shapeOf = (of: string): string =>
      of.replace(/\p{L}\p{M}*/gu, 'x').replace(/\p{N}/gu, '0');
    const shape = shapeOf(text);
    if (!holdsAddresses(text, rule)) return shape;
    if (!EMAIL_ADDRESS.test(text)) {
      const list = eachAddress(text, (one) => undeliverable(shapeOf(one)), { maxLength: length });
      return list === '' ? shape.replace(/@.*/s, '') : list;
    }
    const address = undeliverable(shape);
    if (length === undefined || length <= 0 || address.length <= length) return address;
    const room = length - NOWHERE.length;
    const local = shape.slice(0, Math.max(room, 0)).replace(/[^x0]+$/, '');
    return local === '' ? shape.slice(0, shape.lastIndexOf('@')) : `${local}${NOWHERE}`;
  }
}
