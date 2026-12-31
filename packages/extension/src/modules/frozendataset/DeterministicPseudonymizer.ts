/**
 * Deterministic pseudonymizer — the heart of the Frozen Reference Dataset
 * module.
 *
 * Every generator derives its output from `HMAC-SHA256(salt,
 * "<generator>|<value>")`. The object and field carrying the value are
 * deliberately NOT part of the HMAC input: the same value therefore
 * produces the same pseudonym on any object/field, which is exactly what
 * makes cross-object joins (dedup, beneficiary search) behave like
 * production.
 *
 * The salt comes from what keeps it (`FrozenSalt`): VS Code's secret
 * storage in the editor, made on the first extraction and kept from then on,
 * or `SANDFORGE_FROZEN_SALT`, which wins where it is set, and on the command
 * line a file — never the repo. Only its SHA-256 fingerprint (12 hex chars)
 * is consigned in the manifest. A second salt is never made while one is
 * kept: cross-version determinism would be lost.
 */

import { createHash, createHmac } from 'node:crypto';

import { withOwnNames } from '../dataops/ownNames.js';
import {
  addressesOf,
  addressWithin,
  eachAddress,
  eachNumber,
} from '../../core/common/contactPointLists.js';
import { holdsLetterOrDigit, readsAs, redrawn } from '../../core/common/redrawnText.js';
import type { NamesOfARun } from '../dataops/runNames.js';
import { redactText, type KnownValue } from '../dataops/textRedaction.js';
import { ValuesApart } from '../dataops/valuesApart.js';
import type { GeneralizingGenerator } from './generalForm.js';

/** Environment variable carrying the pseudonymization salt. */
export const FROZEN_SALT_ENV_VAR = 'SANDFORGE_FROZEN_SALT';

/** All generator names supported by {@link DeterministicPseudonymizer}. */
export const PSEUDONYM_GENERATORS = [
  'keep',
  'clear',
  'firstName',
  'lastName',
  'fullName',
  'companyName',
  'phoneE164',
  'email',
  'registrationSIV',
  'contractNumber',
  'postalCodeGeneralize',
  'dateMonthStart',
  'dateShift',
  'geoRound1',
  'kmRound10',
  'redact',
] as const;

/** Union of supported generator names. */
export type PseudonymGenerator = (typeof PSEUDONYM_GENERATORS)[number];

/**
 * Thrown when the engine is started without a salt: on the command line,
 * given none; in the editor, when its secret storage could not keep the one
 * the first extraction made. The message said to `export` a variable — a
 * bash line, which PowerShell does not read — and to restart nothing.
 */
export class MissingSaltError extends Error {
  constructor() {
    super(
      'No pseudonymization salt. In VS Code, the first extraction makes one and keeps it in ' +
        "the editor's secret storage, which could not keep it here. On the command line, give " +
        `it with --salt-file <file>, or set ${FROZEN_SALT_ENV_VAR} (bash or zsh: export ` +
        `${FROZEN_SALT_ENV_VAR}="<salt>"; PowerShell: $env:${FROZEN_SALT_ENV_VAR} = "<salt>") ` +
        'and start VS Code from that shell. Use the salt the dataset was built with: another ' +
        'one gives the same records other pseudonyms.',
    );
    this.name = 'MissingSaltError';
  }
}

/** Fictional first-name pool (output vocabulary — not client data). */
const FIRST_NAMES = [
  'Alix',
  'Camille',
  'Dominique',
  'Éloi',
  'Faustine',
  'Gabin',
  'Héloïse',
  'Ibrahim',
  'Jasmine',
  'Kylian',
  'Léa',
  'Mathis',
  'Nour',
  'Océane',
  'Paul',
  'Quitterie',
  'Rayan',
  'Salomé',
  'Théo',
  'Ursule',
  'Victor',
  'Wendy',
  'Xavier',
  'Yasmine',
  'Zacharie',
  'Ambre',
  'Bastien',
  'Chloé',
  'Dorian',
  'Emma',
  'Fabien',
  'Gabrielle',
  'Hugo',
  'Inès',
  'Jules',
  'Klara',
  'Louis',
  'Manon',
  'Noé',
  'Ophélie',
] as const;

/** Fictional last-name pool (output vocabulary — not client data). */
const LAST_NAMES = [
  'Arnaud',
  'Berthelot',
  'Chevallier',
  'Deschamps',
  'Etcheverry',
  'Fontaine',
  'Guibert',
  'Hamonic',
  'Imbert',
  'Jacquin',
  'Kermarrec',
  'Lefebvre',
  'Mignard',
  'Noirot',
  'Ollivier',
  'Perrin',
  'Quentin',
  'Rochefort',
  'Seguin',
  'Thibault',
  'Uberti',
  'Vasseur',
  'Wagner',
  'Xuereb',
  'Yverneau',
  'Zimmermann',
  'Aubry',
  'Barbier',
  'Charpentier',
  'Delattre',
  'Esnault',
  'Fournier',
  'Gosselin',
  'Hervieux',
  'Leloup',
  'Marchand',
  'Navarro',
  'Pasquier',
  'Renard',
  'Sauvage',
] as const;

/** Company-name building blocks. */
const COMPANY_CORES = [
  'Aster',
  'Boreal',
  'Cédrat',
  'Delta',
  'Ellipse',
  'Fulmen',
  'Granit',
  'Halcyon',
  'Isatis',
  'Jaspe',
  'Kelvin',
  'Lumen',
  'Méridien',
  'Noroit',
  'Obsidienne',
  'Pulsar',
] as const;

/** Company legal/activity suffixes. */
const COMPANY_SUFFIXES = [
  'Conseil',
  'Services',
  'Industries',
  'Solutions',
  'Groupe',
  'SAS',
  'Partenaires',
  'Logistique',
] as const;

/** SIV letter alphabet: A-Z without I, O, Q (never used in French SIV series). */
const SIV_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
/**
 * A datetime as Salesforce writes one, or as it takes one: UTC with a `Z`, or
 * with an offset, with or without its colon. The REST API answers
 * `2026-10-01T08:00:00.000+0000`; a `Z`-only pattern took that for no date at
 * all, and a datetime under a date rule that is no date is cleared — run
 * against a real org, every service appointment's start and due dates came out
 * empty, and the load refused them.
 */
const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * The instant a datetime matched by {@link ISO_DATETIME_REGEX} names. An offset
 * written without its colon is given one: the form the ECMAScript date format
 * defines, which every engine parses.
 */
function instantOf(value: string): number {
  return Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
}

const MS_PER_DAY = 86_400_000;

/**
 * First two characters kept, the rest zeroed AT LENGTH: '75012' → '75000',
 * and foreign 4-digit codes too: '8011' → '8000' (4-digit foreign postcodes
 * must not slip through a 5-digit-oriented generalization). Any other code is
 * masked by its shape past its first two characters, in every script: 'SW1A
 * 1AA' → 'SW0X 0XX'.
 */
function generalizedPostalCode(value: string): string {
  const s = value.trim();
  return s.slice(0, 2) + s.slice(2).replace(/\p{N}/gu, '0').replace(/\p{L}/gu, 'X');
}

/**
 * Birthdate generalization: keep year and month, snap the day to the 1st. A
 * datetime stays one, at midnight in UTC, as `dateShift` writes it: a date
 * alone is no value of a datetime field, and the draft gives this rule to an
 * email's bounce date.
 */
function monthStart(value: string): string {
  const day = DATE_ONLY_REGEX.exec(value);
  if (day) return `${day[1]}-${day[2]}-01`;
  const instant = ISO_DATETIME_REGEX.exec(value);
  // Unparseable date under a date rule: never leak — clear.
  return instant ? `${instant[1]}-${instant[2]}-01T00:00:00.000Z` : '';
}

/** Round a number with `round`, a number written as text staying text; what is no number is cleared. */
function roundedNumber(value: unknown, round: (num: number) => number): unknown {
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num)) {
    return '';
  }
  const rounded = round(num);
  return typeof value === 'number' ? rounded : String(rounded);
}

/**
 * The generators that keep what is general of a value and drop the rest. A
 * value already in its general form — a birthdate on the 1st, the postal code
 * 75000 — is written as it was. The control holds each to what its rule lets
 * the dataset say on its own (`isGeneralFormOf`), never by asking here.
 */
const GENERALIZERS: Record<GeneralizingGenerator, (value: unknown) => unknown> = {
  postalCodeGeneralize: (value) => generalizedPostalCode(String(value)),
  dateMonthStart: (value) => monthStart(String(value)),
  // One decimal place: a grid of about 11 km.
  geoRound1: (value) => roundedNumber(value, (num) => Math.round(num * 10) / 10),
  // A counter, such as a vehicle's mileage, to the nearest ten.
  kmRound10: (value) => roundedNumber(value, (num) => Math.round(num / 10) * 10),
};

/** The first and the last name of someone, where a field holds each. */
export interface HalvesOfAName {
  first?: string;
  last?: string;
}

/**
 * The first and the last name of someone whose whole one a field holds.
 *
 * @param held - Those the record holds in fields of their own: they say which
 *   words of the whole one are which, "Jean Pierre Roy", or name the person
 *   where it says something else.
 */
export function halvesOf(name: string, held: HalvesOfAName = {}): Required<HalvesOfAName> {
  const read = readInHalves(name);
  return { first: held.first?.trim() || read.first, last: held.last?.trim() || read.last };
}

/**
 * Which words of a whole name are its first and its last one: the first word,
 * and the others; a comma or capitals say the last name first, "Durand,
 * Marie", "DURAND Marie". One word may be either.
 */
function readInHalves(name: string): Required<HalvesOfAName> {
  const [before = '', ...after] = name.split(',').map((part) => part.trim());
  const rest = after.join(' ').trim();
  if (before !== '' && rest !== '') return { first: rest, last: before };
  const words = name.trim().split(/\s+/);
  const inCapitals = (word: string): boolean =>
    word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase();
  const capitals = words.findIndex((word) => !inCapitals(word));
  if (capitals > 0) {
    return { first: words.slice(capitals).join(' '), last: words.slice(0, capitals).join(' ') };
  }
  const [first = '', ...last] = words;
  return { first, last: last.length > 0 ? last.join(' ') : first };
}

/** A name as two spellings of it compare: 'LEA', 'léa ' and 'Léa' are one name. */
function nameKey(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}

/**
 * The name of `list` a digest points at, or the next one when that is the
 * value itself: a person called Manon kept her own name, or lost the whole
 * extraction to the control, which finds the original still in its field and
 * finds it again on every run with that salt.
 */
function pickedUnlike(value: string, list: readonly string[], digest: number): string {
  const at = digest % list.length;
  return nameKey(list[at]) === nameKey(value) ? list[(at + 1) % list.length] : list[at];
}

/**
 * What `draw` gives, drawn again while it is the value itself: a code of two
 * digits is drawn for itself once in a hundred.
 *
 * @param same - Whether what was drawn is the value: the very text, by default.
 */
function drawnUnlike(
  value: string,
  draw: () => string,
  same: (drawn: string, value: string) => boolean = (drawn) => drawn === value,
): string {
  let drawn = draw();
  while (same(drawn, value)) drawn = draw();
  return drawn;
}

/**
 * HMAC-based deterministic pseudonymizer. One instance per freeze run, built
 * with the salt its keeper gives (`FrozenSaltKeeper.forExtraction`), so the
 * salt never appears in the repository.
 */
export class DeterministicPseudonymizer {
  private readonly salt: string;

  /**
   * @param salt - The pseudonymization salt. Must be non-empty: the one its
   *               keeper gives, never one made up beside it.
   */
  constructor(salt: string) {
    if (!salt) {
      throw new MissingSaltError();
    }
    this.salt = salt;
  }

  /**
   * SHA-256 fingerprint of the salt (first 12 hex chars) — the only
   * salt-derived value allowed in the manifest.
   */
  get saltFingerprint(): string {
    return createHash('sha256').update(this.salt).digest('hex').slice(0, 12);
  }

  /**
   * Uniform date-shift offset in days, in [200, 400], derived from the
   * salt ONLY (not per value): the whole dataset shifts by the same
   * amount, which breaks absolute dating while preserving every duration.
   */
  get dateShiftDays(): number {
    const digest = createHash('sha256').update(`${this.salt}|dateShift-offset`).digest();
    return 200 + (digest.readUInt32BE(0) % 201);
  }

  /**
   * Pseudonymize a single value with the named generator.
   *
   * `null`/`undefined` pass through untouched: an absent field stays
   * absent and a null stays null (tree exports omit null fields; absence
   * must not be confused with emptiness).
   *
   * A value that holds several addresses, or several numbers, is given one
   * for each: an email's recipients were given one address for them all.
   *
   * @param maxLength - The most characters the field takes, when known: a
   *   list is held to it by whole addresses or numbers, and an address by a
   *   shorter one (`addressWithin`), or by none: empty.
   * @param held - Of a whole name, the first and the last one the record holds
   *   in fields of their own ({@link halvesOf}).
   */
  pseudonymize(
    generator: PseudonymGenerator,
    value: unknown,
    maxLength?: number,
    held?: HalvesOfAName,
  ): unknown {
    if (value === null || value === undefined) {
      return value;
    }
    switch (generator) {
      case 'keep':
        return value;
      case 'clear':
        return '';
      case 'firstName':
        return this.pick(generator, String(value), FIRST_NAMES);
      case 'lastName':
        return this.pick(generator, String(value), LAST_NAMES);
      case 'fullName':
        return this.fullName(halvesOf(String(value), held));
      case 'companyName':
        return this.companyName(String(value));
      case 'phoneE164': {
        const each = (number: string): string => this.phoneE164(number);
        return eachNumber(String(value), each, { maxLength }) ?? each(String(value));
      }
      case 'email': {
        const each = (address: string): string => this.email(address);
        // One value for a text that holds no address, drawn from it as it was read.
        const text = String(value);
        return addressesOf(text).length > 0
          ? eachAddress(text, each, { maxLength })
          : (addressWithin(each(text), maxLength) ?? '');
      }
      case 'registrationSIV':
        return this.registrationSIV(String(value));
      case 'contractNumber':
        return this.contractNumber(String(value));
      case 'postalCodeGeneralize':
      case 'dateMonthStart':
      case 'geoRound1':
      case 'kmRound10':
        return GENERALIZERS[generator](value);
      case 'dateShift':
        return this.dateShift(value);
      case 'redact':
        return this.redact(value);
    }
  }

  /**
   * Redact, the text kept and the personal data it holds replaced where it
   * stands: DataOps' own (`redactText`), keyed with the salt, so an address
   * or a number gets the same replacement wherever the dataset holds it, and
   * the next dataset frozen with the salt the same again.
   *
   * A description, a case's subject, a comment: cleared, they took with them
   * everything a tester reads; kept, they kept the person. A value that is no
   * text has no text to keep, and is cleared, never kept: a number under a
   * text's rule is no text that was reviewed.
   *
   * @param known - The values the record holds in its other fields, and what
   *   the dataset holds there instead: a name the text repeats becomes the
   *   name the record was given.
   * @param names - The other people the text may name, and what becomes of
   *   their names; absent, no one is looked for but the record's own.
   * @param readWithin - The most characters its field takes: a text as long
   *   may end within an address. It is held to no length here.
   */
  redact(
    value: unknown,
    known: readonly KnownValue[] = [],
    names?: NamesOfARun,
    readWithin?: number,
  ): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value !== 'string') return '';
    return redactText(value, {
      known,
      names: withOwnNames(known, names),
      digest: (input) => createHmac('sha256', this.salt).update(`redact|${input}`).digest('hex'),
      // An address in a text is the one its field is given.
      addressOf: (address) => this.email(address),
      machines: true,
      readWithin,
    });
  }

  /**
   * What keeps apart the values of a field no two records may hold one of,
   * drawn with the salt: a generator picks among forty names, and draws an
   * address or a number two values may share. One per dataset, or per run.
   */
  valuesApart(): ValuesApart {
    return new ValuesApart(this.salt);
  }

  /** Raw HMAC-SHA256 digest of `"<generator>|<value>"`. */
  private digest(generator: string, value: string): Buffer {
    return createHmac('sha256', this.salt).update(`${generator}|${value}`).digest();
  }

  /**
   * Deterministic byte stream for multi-symbol outputs. The first 32
   * bytes are the base digest; longer needs chain
   * `HMAC(salt, "<generator>|<value>|#<n>")` blocks.
   */
  private *bytes(generator: string, value: string): Generator<number> {
    let block = this.digest(generator, value);
    let counter = 0;
    for (;;) {
      for (const byte of block) {
        yield byte;
      }
      counter += 1;
      block = createHmac('sha256', this.salt).update(`${generator}|${value}|#${counter}`).digest();
    }
  }

  /** Pick one element of `list` via the base digest, never the value itself. */
  private pick(generator: string, value: string, list: readonly string[]): string {
    return pickedUnlike(value, list, this.digest(generator, value).readUInt32BE(0));
  }

  /**
   * A first and a last name for a person's whole one, each what the field that
   * holds it alone is given: "Marie Durand" becomes what "Marie" and what
   * "Durand" become, on whatever record.
   */
  private fullName({ first, last }: Required<HalvesOfAName>): string {
    return `${this.pick('firstName', first, FIRST_NAMES)} ${this.pick('lastName', last, LAST_NAMES)}`;
  }

  private companyName(value: string): string {
    const digest = this.digest('companyName', value);
    const core = COMPANY_CORES[digest.readUInt32BE(0) % COMPANY_CORES.length];
    const names = COMPANY_SUFFIXES.map((suffix) => `${core} ${suffix}`);
    return pickedUnlike(value, names, digest.readUInt32BE(4));
  }

  /** Fictional ARCEP mobile range: +33 6 39 98 XX XX. */
  private phoneE164(value: string): string {
    const stream = this.bytes('phoneE164', value);
    return drawnUnlike(value, () => {
      let digits = '';
      for (let i = 0; i < 4; i++) {
        digits += String(stream.next().value % 10);
      }
      return `+3363998${digits}`;
    });
  }

  /** The pseudonym of one address or of one number, whatever else the value may read as. */
  oneOf(generator: 'email' | 'phoneE164', value: string): string {
    return generator === 'email' ? this.email(value) : this.phoneE164(value);
  }

  /** The same for an address whatever its case: an email field holds it in lower case, a text as typed. */
  private email(value: string): string {
    const digest = this.digest('email', value.toLowerCase());
    return `user-${digest.subarray(0, 4).toString('hex')}@example.invalid`;
  }

  /**
   * The made-up name of whoever wrote in, on a web form or as an email's
   * sender, whom no record of the run names: `user-` and eight hex digits, as
   * a made-up address begins. Drawn among the forty last names, it was that of
   * a contact of the same run as often as not.
   */
  sender(name: string): string {
    return this.email(name.trim()).split('@')[0];
  }

  /** French SIV plate: two letters, three digits, two letters (AA-123-BB). */
  private registrationSIV(value: string): string {
    const stream = this.bytes('registrationSIV', value);
    const letter = (): string => SIV_LETTERS[stream.next().value % SIV_LETTERS.length];
    const digit = (): string => String(stream.next().value % 10);
    return `${letter()}${letter()}-${digit()}${digit()}${digit()}-${letter()}${letter()}`;
  }

  /**
   * Shape-preserving: digit→digit, letter→letter (case kept), rest kept, in
   * any script (`redrawn`). What was typed in A to Z and 0 to 9 is given what
   * it always was, so a dataset or a Sync done again matches the last one.
   */
  private contractNumber(value: string): string {
    // A value with nothing to redraw stays as it is, and the control says so.
    if (!holdsLetterOrDigit(value)) return value;
    const stream = this.bytes('contractNumber', value);
    return drawnUnlike(value, () => redrawn(value, () => stream.next().value), readsAs);
  }

  /**
   * Uniform shift of the whole dataset by `dateShiftDays` BACKWARD.
   * Date-only values stay date-only; ISO datetimes shift as instants
   * (time-of-day preserved), whatever offset the org wrote them with, and are
   * written in UTC with a `Z`, a form every Salesforce API takes. Durations
   * are preserved because the offset is identical for every value of every
   * field.
   */
  private dateShift(value: unknown): unknown {
    if (typeof value === 'string' && DATE_ONLY_REGEX.test(value)) {
      const shifted = new Date(Date.parse(`${value}T00:00:00Z`) - this.dateShiftDays * MS_PER_DAY);
      return shifted.toISOString().slice(0, 10);
    }
    if (typeof value === 'string' && ISO_DATETIME_REGEX.test(value)) {
      const at = instantOf(value);
      if (Number.isFinite(at)) return new Date(at - this.dateShiftDays * MS_PER_DAY).toISOString();
    }
    // Unparseable date under a date rule: never leak — clear.
    return '';
  }
}
