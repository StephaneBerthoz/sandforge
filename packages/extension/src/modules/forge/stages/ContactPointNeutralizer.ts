/**
 * Contact point stage of the Forge execution pipeline.
 *
 * Every row a run writes has its email addresses and phone numbers made
 * unreachable before it goes, whether the run anonymizes or not, unless it is
 * told to keep them as the source holds them (`ExecuteOptions.keepContactPoints`).
 * Run into a client's sandbox, a clone met record-triggered flows that email
 * and text the contacts they are created for, and anonymization was off by
 * default: the copies were real people, reachable from the sandbox.
 *
 * - An email field's address goes in under `.invalid`, the top-level domain
 *   kept from ever resolving (RFC 2606): `jane@acme.com` becomes
 *   `jane@acme.com.invalid`, readable and never delivered, as Salesforce
 *   leaves the users' addresses of a refreshed sandbox — or under `.test`,
 *   reserved and never resolving as well, when the target refuses `.invalid`:
 *   a validation rule of `\.[A-Z]{2,4}$`, the commonest of Salesforce orgs,
 *   refuses its seven letters, and the row goes again with
 *   `jane@acme.com.test` (`contactPointForms`). An address already under
 *   either is left. One the field cannot hold with the suffix becomes a short
 *   address of its own under `example.invalid`.
 * - A phone field's number becomes a fictional one, in the mobile range the
 *   French regulator keeps for fiction (+33 6 39 98 XX XX), drawn as the
 *   Frozen dataset draws its numbers: the same number gives the same one
 *   throughout a run, so two records that shared it still share one, and two
 *   numbers never share one. The range holds 10 000 numbers: drawn freely, a
 *   run of 100 numbers had about a 39 % chance of giving two of them the same
 *   fictional one, and a unique field or a duplicate rule that matches on it
 *   then refused one of the records. Past the 10 000, a number is left out.
 *   It is written in the layout of the number it replaces — its spaces,
 *   dots, dashes and parentheses where they were, as many digits — wherever
 *   the fiction can take that many: `+33 1 23 45 67 89` becomes
 *   `+33 6 39 98 XX XX`, `01.23.45.67.89` becomes `06.39.98.XX.XX`. Written
 *   `+3363998XXXX` whatever the source, it was refused by a target whose
 *   validation rule wants `+33 X XX XX XX XX`, a rule the source number met.
 *   A target whose rule refuses that layout too has the row sent again with
 *   the same number in up to three other layouts (`contactPointForms`), and
 *   without the field once every one is refused.
 * - A text field whose API name gives it to either (`contactPointOf`) has
 *   each address in its value, or each run of seven digits or more, treated
 *   so, one the tags of a rich text cut among them, "<b>06 12</b> 34 56 78",
 *   and the rest of the text left as it is: a text that holds neither is no
 *   contact point, whatever the field's name.
 *
 * Wired where a row is cleaned for its insert — `cleanNodeRecords` for the
 * rows of a node, the orphan parent's own cleaning for a parent copied from
 * outside the graph — so anonymization, when the run asks for it, works on
 * values already neutralized.
 */

import { randomBytes } from 'node:crypto';

import type {
  ForgeContactPointField,
  ForgeContactPointKind,
  ForgeContactPointRefusal,
  ForgeContactPointsReport,
} from '@sandforge/shared';
import { PHONE_IN_TEXT, digitsOf, numbersOf } from '../../../core/common/contactPointLists.js';
import { isNumberOfNoOne } from '../../../core/common/numbersOfNoOne.js';
import { contactPointOf } from '../../../core/precheck/PIIDetector.js';
import { DeterministicPseudonymizer } from '../../frozendataset/DeterministicPseudonymizer.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import {
  INVALID_TLD,
  NEUTRALIZED_ADDRESS,
  keyShortAddressOf,
  requiredFieldsOf,
  type FormOutcome,
  type UnreachableField,
} from './contactPointForms.js';
import { readOverTags, writtenOverTags } from './contactPointsOverTags.js';

/** The most characters an email field takes: 80, whatever the object. */
export const EMAIL_FIELD_LENGTH = 80;

/** The most characters a phone field takes: 40, whatever the object. */
const PHONE_FIELD_LENGTH = 40;

/**
 * How many numbers the range kept for fiction holds: `+33 6 39 98` and four
 * digits. Past them a number goes in empty: a clone of the whole org tells
 * its gate how many may (`WholeOrgMeasures.contactPointsBlanked`).
 */
export const FICTIONAL_NUMBERS = 10_000;

/** The draws tried for a number before the next free one is taken in order. */
const REDRAWS = 64;

/**
 * An address that already ends under a domain kept from resolving: `.invalid`,
 * or `.test`, the form a run writes when the target refuses `.invalid`.
 */
const ENDS_INVALID = NEUTRALIZED_ADDRESS;

/**
 * An address within a text: a local part, `@`, and a domain of two labels or
 * more. A domain written with a trailing dot leaves the dot out.
 */
const ADDRESS_IN_TEXT = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/**
 * Whether a number is already one of the range kept for fiction, written with
 * its country code — `+33`, `0033`, with `(0)` or not — or in the national
 * form.
 */
export function isFictionalNumber(value: string): boolean {
  return /^(?:(?:00)?330?|0)63998\d{4}$/.test(digitsOf(value));
}

/**
 * Whether a number reaches nobody: one of the range kept for fiction, or one
 * no country gives, which a Sync and a Frozen dataset write
 * (`numbersOfNoOne.ts`).
 */
export function reachesNobody(value: string): boolean {
  return isFictionalNumber(value) || isNumberOfNoOne(value);
}

/**
 * Whether a phone field's value is written as it is
 * ({@link ContactPointNeutralizer.phone}): it holds no digit of any script,
 * so no number, or it is already a number that reaches nobody
 * ({@link reachesNobody}). A run that anonymized the field kept such a value
 * of its source, and the verification of its values reads it so
 * (`forgeMaskingVerify`): not a value left. A number of another range kept for fiction is replaced
 * all the same, and counts as left when a copy still holds it.
 */
export function keepsItsNumber(value: string): boolean {
  return digitsOf(value) === '' || reachesNobody(value);
}

/**
 * Whether a run in the mode `everything` writes a phone field's value as it
 * is ({@link ContactPointNeutralizer.numberAlone}): it is empty, or a number
 * that reaches nobody with no word beside it. A run that makes the
 * contact points unreachable and nothing more keeps words, which reach
 * nobody ({@link keepsItsNumber}); one that anonymizes copies none, as
 * "voir Mme Martin" names someone.
 */
export function keepsNoWord(value: string): boolean {
  return value.trim() === '' || (reachesNobody(value) && !/\p{L}/u.test(value));
}

/** A number of the source as the run keeps the fictional one it drew for it by: its digits, and its plus. */
const sourceKey = (value: string): string => value.replace(/[^\p{Nd}+]/gu, '');

/** A number of the range in the one form the run keeps them taken by: `+3363998` and its last four digits. */
function fictionalKey(value: string): string {
  return `+3363998${value.replace(/\D/g, '').slice(-4)}`;
}

/**
 * The addresses, or the numbers, a text holds, as a run finds them in a text
 * field its API name gives to either and makes each unreachable, one a tag
 * cuts among them (`contactPointsOverTags.ts`): what the verification of a
 * run reads, to count those of its records someone can still be reached at
 * (`SyncRunVerifier`).
 */
export function contactPointsInText(kind: ForgeContactPointKind, text: string): string[] {
  return readOverTags(text, kind === 'email' ? ADDRESS_IN_TEXT : PHONE_IN_TEXT);
}

/** Whether a value a run left as it is holds an address, or a number, and so one that reaches no one. */
function reachesNoOne(point: ContactPointField, value: string): boolean {
  if (!point.typed) return contactPointsInText(point.kind, value).length > 0;
  return point.kind === 'email' ? ENDS_INVALID.test(value.trim()) : reachesNobody(value);
}

/** A value made of a number alone: digits, a `+`, and the separators a number is written with. */
const NUMBER_ONLY = /^[\d\s.()/+-]+$/;

/**
 * The fictional number `drawn` (`+3363998XXXX`) written in the layout of
 * `value`, the number it replaces: every digit of `value` replaced in turn,
 * every other character left where it is. The digits are those of a form of
 * the fiction as long as `value`'s — national (`0` and nine digits), with the
 * country code (`33`), with `(0)` after it (`330`), or after `00` — of the
 * forms a number starting with `+` can be when it does. The country code goes
 * without a `+` or a `00` only over a number that has it so: "0171/3920012"
 * became "3363/9981234", which reads as no number kept for fiction. Null when
 * no form is that long, or when `value` holds more than a number.
 */
export function inLayoutOf(value: string, drawn: string): string | null {
  if (!NUMBER_ONLY.test(value)) return null;
  const subscriber = drawn.slice(3);
  const digits = value.replace(/\D/g, '');
  const forms = /^[\s(]*\+/.test(value)
    ? [`33${subscriber}`, `330${subscriber}`]
    : [
        `0${subscriber}`,
        ...(digits.startsWith('33') ? [`33${subscriber}`, `330${subscriber}`] : []),
        `0033${subscriber}`,
        `00330${subscriber}`,
      ];
  const form = forms.find((candidate) => candidate.length === digits.length);
  if (form === undefined) return null;
  let next = 0;
  return value.replace(/\d/g, () => form[next++]);
}

/** One field of an object that holds a contact point, as the run's rows hold it. */
export interface ContactPointField {
  /** The name the row holds it by: a field map's name for it, when it renames it. */
  readonly name: string;
  /** What it holds. */
  readonly kind: ForgeContactPointKind;
  /**
   * An email or a phone field, whose whole value is one address or one
   * number; otherwise a text that may hold some among other words.
   */
  readonly typed: boolean;
  /** The most characters it takes; absent, as many as a value needs. */
  readonly maxLength?: number;
  /**
   * An external id, which an upsert may match the target's records by: its
   * short address is drawn the same from one run to the next.
   */
  readonly key?: boolean;
  /** The org written to refuses a second record holding the same value of it. */
  readonly unique?: boolean;
}

/** What {@link contactPointFieldInfos} reads of a field as an org describes it. */
export interface DescribedContactPoint {
  readonly name: string;
  readonly type?: string;
  readonly length?: number;
  readonly createable?: boolean;
  readonly externalId?: boolean;
  readonly unique?: boolean;
  readonly nillable?: boolean;
  readonly defaultedOnCreate?: boolean;
  readonly calculated?: boolean;
}

/**
 * The fields of a describe as the neutralizer reads them: name, type, length,
 * whether an upsert may match on it, whether a new record may go without it,
 * whether it is a formula, which a rule that refuses a record is read by, and whether the org holds it unique, which also leaves a text of one line an
 * Autopilot run anonymizes as read.
 */
export function contactPointFieldInfos(fields: readonly DescribedContactPoint[]): FieldInfo[] {
  return fields.map((field) => ({
    name: field.name,
    queryable: true,
    createable: field.createable === true,
    isReference: field.type === 'reference',
    ...(field.type !== undefined ? { type: field.type } : {}),
    ...(typeof field.length === 'number' && field.length > 0 ? { length: field.length } : {}),
    ...(field.externalId === true ? { externalId: true } : {}),
    ...(field.unique === true ? { unique: true as const } : {}),
    ...(field.nillable !== undefined ? { nillable: field.nillable } : {}),
    ...(field.defaultedOnCreate !== undefined
      ? { defaultedOnCreate: field.defaultedOnCreate }
      : {}),
    ...(field.calculated === true ? { calculated: true as const } : {}),
  }));
}

/**
 * The fields of an object that hold a contact point, from its describe: the
 * email and phone fields, and the texts their API name gives to either.
 *
 * @param fields - The object's fields, with their type and length.
 * @param rename - Source to target field names, from the run's field map.
 * @param targetFields - The target's fields, when `fields` are not: the
 *   target refuses the second record of a value, so whether a field is held
 *   unique is read from it, by the name a row holds the field under. A field
 *   it does not name is read as `fields` has it.
 */
export function contactPointFieldsOf(
  fields: readonly FieldInfo[],
  rename: Readonly<Record<string, string>> = {},
  targetFields: readonly Pick<FieldInfo, 'name' | 'unique'>[] = [],
): ContactPointField[] {
  const found: ContactPointField[] = [];
  const inTarget = new Map(targetFields.map((field) => [field.name.toLowerCase(), field]));
  for (const field of fields) {
    const type = (field.type ?? '').toLowerCase();
    const kind = contactPointOf(field.name, type);
    if (!kind) continue;
    const typed = type === 'email' || type === 'phone';
    const fallback =
      type === 'email' ? EMAIL_FIELD_LENGTH : type === 'phone' ? PHONE_FIELD_LENGTH : 0;
    const length = field.length !== undefined && field.length > 0 ? field.length : fallback;
    const name = rename[field.name] ?? field.name;
    const written = inTarget.get(name.toLowerCase()) ?? field;
    found.push({
      name,
      kind,
      typed,
      ...(length > 0 ? { maxLength: length } : {}),
      ...(field.externalId === true ? { key: true } : {}),
      ...(written.unique === true ? { unique: true } : {}),
    });
  }
  return found;
}

/**
 * The contact point fields of an object a run makes unreachable, by the name
 * a row holds each by — whatever its case — with what it holds and its
 * length: what tells a writer which fields a validation rule refused take
 * another form before they go without (`contactPointForms.nextForms`).
 *
 * @param fields - The object's fields, with their type and length.
 * @param rename - Source to target field names, from the run's field map.
 * @param created - The fields are the target's, and each row one it creates:
 *   a field it requires is marked so, for no row to go without it. A record
 *   the target holds keeps its own value of a field it is not sent.
 */
export function unreachableFieldsOf(
  fields: readonly FieldInfo[],
  rename: Readonly<Record<string, string>> = {},
  created = false,
): (field: string) => UnreachableField | undefined {
  const byName = new Map(
    contactPointFieldsOf(fields, rename).map((point) => [point.name.toLowerCase(), point]),
  );
  const required = requiredFieldsOf(created ? fields : []);
  return (field) => {
    const point = byName.get(field.toLowerCase());
    if (!point) return undefined;
    return {
      kind: point.kind,
      ...(point.maxLength !== undefined ? { maxLength: point.maxLength } : {}),
      ...(required.has(field.toLowerCase()) ? { required: true as const } : {}),
    };
  };
}

/** What one row's neutralization does to an object's rows, field by field. */
export type RowNeutralizer = (row: Record<string, unknown>) => void;

/** One value of a row made unreachable, not counted until the target takes the row. */
interface MadeUnreachable {
  readonly field: string;
  readonly kind: ForgeContactPointKind;
  /** No form of it fitted the field, or no fictional number was left: the row goes without it. */
  readonly leftOut: boolean;
  /** Its numbers that found no fictional one left. */
  readonly exhausted: number;
}

/** What the target took of a row made unreachable: see {@link ContactPointNeutralizer.wrote}. */
export interface RowWritten {
  /**
   * The row as it was last sent, when it is not the row neutralized itself: a
   * field a write left out of it — one the target lets nobody set, or sets
   * only as a record is created — was not written.
   */
  readonly sent?: Readonly<Record<string, unknown>>;
  /** What it went in with of the fields a validation rule refused (`formsOutcome`). */
  readonly refused?: readonly FormOutcome[];
  /** The fields the write may set; absent, all those the row holds. */
  readonly writable?: ReadonlySet<string>;
}

/** How a run neutralizes, beside the key it draws with. */
export interface ContactPointOptions {
  /**
   * The run upserts by external id (`ExecuteOptions.upsertMode`): an address
   * of an external id too long for `.invalid` after it gets a short address
   * drawn from the address alone, unsalted, so that the next run gives the
   * copy it wrote the same one and the upsert matches it. Salted per run, it
   * matched nothing the run before had written. Every other short address,
   * and every fictional number, is drawn with the run's key.
   */
  upsertKeys?: boolean;
}

/**
 * Neutralizes the contact points of the rows a run writes, and counts them per
 * object and field once the target took their row ({@link wrote}): counted as
 * they were neutralized, a run that wrote 7 records of 1,201 said 2,158 values
 * neutralized, and one that read the phone of a case's contact, which nobody
 * may write, counted it among those it wrote. One per run: its numbers are drawn with a key of its own,
 * so one run's fictional numbers say nothing of the next one's.
 */
export class ContactPointNeutralizer {
  private readonly pseudonymizer: DeterministicPseudonymizer;

  /** See {@link ContactPointOptions.upsertKeys}. */
  private readonly upsertKeys: boolean;

  /** Per source number, as its digits — as written, one given apart —, the fictional one the run gave it. */
  private readonly drawnFor = new Map<string, string>();

  /** The fictional numbers taken in this run, drawn or met in the source, by {@link fictionalKey}. */
  private readonly taken = new Set<string>();

  /** Per field of an object held unique, the value each text the run gave it stands for: see {@link apart}. */
  private readonly givenIn = new Map<string, Map<string, string>>();

  /** The numbers met that found no fictional number the run had not given yet. */
  private exhausted = 0;

  /** Of them, those of the rows the target took. */
  private exhaustedWritten = 0;

  /** Per row neutralized, what was changed of it, until the target takes it: see {@link wrote}. */
  private readonly made = new WeakMap<Record<string, unknown>, MadeUnreachable[]>();

  /** Per row, the fields whose value reached no one already, until the target takes it: see {@link wrote}. */
  private readonly unreachableAsRead = new WeakMap<Record<string, unknown>, string[]>();

  /** Of the rows the target took, the values that reached no one already. */
  private alreadyUnreachable = 0;

  /** Per object, in the order the run wrote them, the fields neutralized and how many values. */
  private readonly counted = new Map<
    string,
    Map<string, { kind: ForgeContactPointKind; values: number }>
  >();

  /**
   * Per object and field, in the order the target first refused one, the rows
   * written under another form and those written without the field: see
   * {@link countForms}.
   */
  private readonly refusedForms = new Map<string, ForgeContactPointRefusal>();

  /**
   * @param salt - The key the fictional numbers and the short addresses are
   *   drawn with. Omitted, a random one: the same number gives the same one
   *   throughout the run, and another one in the next run.
   * @param options - Whether the run upserts by external id.
   */
  constructor(salt: string = randomBytes(32).toString('hex'), options: ContactPointOptions = {}) {
    this.pseudonymizer = new DeterministicPseudonymizer(salt);
    this.upsertKeys = options.upsertKeys === true;
  }

  /**
   * What neutralizes the rows of an object, changing each in place; nothing
   * when no field of the object holds a contact point. What it changed of a
   * row is counted once the target took the row: see {@link wrote}.
   *
   * @param fields - The object's source fields, with their type and length.
   * @param rename - Source to target field names: the rows hold a renamed
   *   field under its target's name.
   * @param targetFields - The target's fields, which say those it holds
   *   unique: see {@link contactPointFieldsOf}.
   */
  forObject(
    objectApiName: string,
    fields: readonly FieldInfo[],
    rename: Readonly<Record<string, string>> = {},
    targetFields?: readonly Pick<FieldInfo, 'name' | 'unique'>[],
  ): RowNeutralizer | undefined {
    const points = contactPointFieldsOf(fields, rename, targetFields);
    if (points.length === 0) return undefined;
    return (row) => {
      for (const point of points) {
        const value = row[point.name];
        if (typeof value !== 'string') continue;
        const exhausted = this.exhausted;
        const neutralized = this.apart(objectApiName, point, value);
        if (neutralized === value) {
          if (!reachesNoOne(point, value)) continue;
          const asRead = this.unreachableAsRead.get(row) ?? [];
          // A row may come twice: counted already, or made so the first time.
          const made = this.made.get(row) ?? [];
          if (asRead.includes(point.name) || made.some((m) => m.field === point.name)) continue;
          asRead.push(point.name);
          this.unreachableAsRead.set(row, asRead);
          continue;
        }
        // Left out, the field goes in empty: what it held could not be written
        // unreachable within the field's length.
        if (neutralized === null) delete row[point.name];
        else row[point.name] = neutralized;
        const made = this.made.get(row) ?? [];
        made.push({
          field: point.name,
          kind: point.kind,
          leftOut: neutralized === null,
          exhausted: this.exhausted - exhausted,
        });
        this.made.set(row, made);
      }
    };
  }

  /**
   * Count a row the target took: each value made unreachable that went in with
   * it, and what became of those a validation rule refused. A value the run
   * left out of the row itself, or after a rule refused every form of it, is
   * counted too, and said apart (`numbersExhausted`, `refusedForms`). One the
   * write had no right to set is not: it was never written. Nothing is counted
   * of a row refused, or linked to a record the target held; a simulation
   * counts those a run would write. Told twice of a row, it counts it once.
   *
   * @param row - The row as it was given to {@link forObject}'s neutralizer.
   */
  wrote(
    objectApiName: string,
    row: Record<string, unknown>,
    { sent = row, refused = [], writable }: RowWritten = {},
  ): void {
    this.countForms(objectApiName, refused);
    const without = new Set(
      refused.flatMap(({ field, how }) => (how === 'withoutField' ? [field] : [])),
    );
    for (const point of this.made.get(row) ?? []) {
      const { field } = point;
      if (writable && !writable.has(field)) continue;
      const inTheRow = sent[field] !== undefined && sent[field] !== null;
      if (!inTheRow && !point.leftOut && !without.has(field)) continue;
      this.count(objectApiName, point);
      this.exhaustedWritten += point.exhausted;
    }
    this.made.delete(row);
    for (const field of this.unreachableAsRead.get(row) ?? []) {
      if (writable && !writable.has(field)) continue;
      const inTheRow = sent[field] !== undefined && sent[field] !== null;
      if (inTheRow || without.has(field)) this.alreadyUnreachable += 1;
    }
    this.unreachableAsRead.delete(row);
  }

  /**
   * An email field's address, made undeliverable: `.invalid` after it, or —
   * the field too short for that — a short address of its own under
   * `example.invalid`. An address already under `.invalid` or `.test`, and an
   * empty value, come back as they are.
   *
   * @param maxLength - The most characters the field takes.
   * @param key - The field is an external id an upsert matches by: see
   *   {@link ContactPointOptions.upsertKeys}.
   * @returns The address to write, or null when none fits the field.
   */
  email(value: string, maxLength: number = EMAIL_FIELD_LENGTH, key = false): string | null {
    const address = value.trim();
    if (address === '' || ENDS_INVALID.test(address)) return value;
    const suffixed = `${address}${INVALID_TLD}`;
    if (suffixed.length <= maxLength) return suffixed;
    const short = this.shortAddress(address, key);
    return short.length <= maxLength ? short : null;
  }

  /**
   * A phone number, replaced by a fictional one drawn from it: in the layout
   * of the number it replaces where the fiction takes as many digits
   * (`+33 6 39 98 XX XX` for `+33 1 23 45 67 89`); otherwise with its country
   * code (`+3363998XXXX`), or in the national form (`063998XXXX`) where the
   * field is too short for that. A number that reaches nobody already
   * ({@link reachesNobody}), and a value with no digit, come back as they are.
   *
   * @param maxLength - The most characters the field takes; absent, no bound.
   * @returns The number to write, or null when none fits the field.
   */
  phone(value: string, maxLength?: number): string | null {
    return this.numberOf(value, maxLength, false);
  }

  /**
   * Give a number of the source the fictional one a copy holds in its place,
   * written by an earlier part of the run: whatever this part would have
   * drawn, and to no other number while the range lasts. A number met already
   * keeps the one it has.
   */
  giveAgain(value: string, made: string): void {
    const digits = sourceKey(value);
    if (!/\p{Nd}/u.test(digits) || keepsItsNumber(value) || !isFictionalNumber(made)) return;
    if (this.drawnFor.has(digits)) return;
    this.drawnFor.set(digits, fictionalKey(made));
    this.taken.add(fictionalKey(made));
  }

  /**
   * What a phone field takes in the mode `everything`: a number, never a word
   * beside it nor in its place. A value with no digit takes a fictional number
   * drawn from its words, the same for the same ones; the number the run wrote
   * already beside some stays without them.
   *
   * @param maxLength - The most characters the field takes; absent, no bound.
   * @param unique - No two records may hold one value of the field: two that
   *   differ by their words alone take two numbers.
   * @returns The number to write, or null when none fits the field.
   */
  numberAlone(value: string, maxLength?: number, unique = false): string | null {
    if (keepsNoWord(value)) return this.phone(value, maxLength);
    const [number, another] = numbersOf(value);
    if (!unique && number !== undefined && another === undefined && reachesNobody(number)) {
      return this.phone(number, maxLength);
    }
    const wordsAlone = digitsOf(value) === '';
    return this.fictional(value, maxLength, wordsAlone || (unique && /\p{L}/u.test(value)));
  }

  /** {@link phone}, drawn from the number as written with `asWritten`: see {@link apart}. */
  private numberOf(
    value: string,
    maxLength: number | undefined,
    asWritten: boolean,
  ): string | null {
    if (!keepsItsNumber(value)) return this.fictional(value, maxLength, asWritten);
    // Kept as it is; a number of the range is given to no other number of the run.
    if (isFictionalNumber(value)) this.taken.add(fictionalKey(value));
    return value;
  }

  /**
   * Count, for one row the target took, what it went in with of the fields
   * the run made unreachable that a validation rule of the target refused:
   * each under another form, or without it (`contactPointForms.formsOutcome`).
   * What the run's summary says field by field (`refusedForms`).
   */
  countForms(objectApiName: string, outcome: readonly FormOutcome[]): void {
    for (const { field, kind, how } of outcome) {
      const key = `${objectApiName}\u0000${field}`;
      const known = this.refusedForms.get(key) ?? {
        objectApiName,
        field,
        kind,
        otherForm: 0,
        withoutField: 0,
      };
      known[how] += 1;
      this.refusedForms.set(key, known);
    }
  }

  /** What the run neutralized of the rows the target took, for its summary. */
  report(): ForgeContactPointsReport {
    const fields: ForgeContactPointField[] = [];
    let values = 0;
    for (const [objectApiName, byField] of this.counted) {
      for (const [field, { kind, values: count }] of byField) {
        fields.push({ objectApiName, field, kind, values: count });
        values += count;
      }
    }
    return {
      neutralized: true,
      fields,
      values,
      ...(values === 0 || this.alreadyUnreachable > 0
        ? { alreadyUnreachable: this.alreadyUnreachable }
        : {}),
      ...(this.exhaustedWritten > 0 ? { numbersExhausted: this.exhaustedWritten } : {}),
      ...(this.refusedForms.size > 0
        ? { refusedForms: [...this.refusedForms.values()].map((entry) => ({ ...entry })) }
        : {}),
    };
  }

  /**
   * One value of a contact point field, neutralized, and unlike any other the
   * run gave a field held unique. One person has one fictional number however
   * it is typed, which two records of such a field do not take: "0171/3920012"
   * and "01713920012" both became the same number, and the target refused the
   * second record as a duplicate. The second gets a number of its own there,
   * and every other field the person's.
   */
  private apart(objectApiName: string, point: ContactPointField, value: string): string | null {
    const neutralized = this.neutralize(point, value);
    if (point.unique !== true || point.kind !== 'phone' || neutralized === value) {
      return neutralized;
    }
    const field = `${objectApiName}\u0000${point.name}`;
    const given = this.givenIn.get(field) ?? new Map<string, string>();
    this.givenIn.set(field, given);
    const standsFor = neutralized === null ? undefined : given.get(neutralized);
    const own =
      standsFor === undefined || standsFor === value
        ? neutralized
        : this.neutralize(point, value, true);
    if (own !== null) given.set(own, value);
    return own;
  }

  /**
   * One value of a contact point field, neutralized; the same value when there was nothing to.
   *
   * @param asWritten - Its numbers are drawn as written: see {@link apart}.
   */
  private neutralize(point: ContactPointField, value: string, asWritten = false): string | null {
    const key = this.upsertKeys && point.key === true;
    if (point.typed) {
      return point.kind === 'email'
        ? this.email(value, point.maxLength, key)
        : this.numberOf(value, point.maxLength, asWritten);
    }
    return point.kind === 'email'
      ? this.addressesIn(value, point.maxLength, key)
      : this.numbersIn(value, point.maxLength, asWritten);
  }

  /**
   * A text with every address in it under `.invalid`; with short addresses of
   * their own when the field cannot hold the suffixes. A text with no address
   * comes back as it is.
   *
   * @param maxLength - The most characters the field takes; absent, no bound.
   * @param key - The field is an external id an upsert matches by: see
   *   {@link ContactPointOptions.upsertKeys}.
   * @returns The text to write, or null when no form of it fits the field.
   */
  addressesIn(text: string, maxLength?: number, key = false): string | null {
    const fits = (candidate: string): boolean =>
      maxLength === undefined || candidate.length <= maxLength;
    const suffixed = writtenOverTags(text, ADDRESS_IN_TEXT, (address) =>
      ENDS_INVALID.test(address) ? address : `${address}${INVALID_TLD}`,
    );
    if (suffixed === text || fits(suffixed)) return suffixed;
    const shortened = writtenOverTags(text, ADDRESS_IN_TEXT, (address) =>
      ENDS_INVALID.test(address) ? address : this.shortAddress(address, key),
    );
    return fits(shortened) ? shortened : null;
  }

  /**
   * A text with every number in it replaced by a fictional one, each in the
   * layout of the number it replaces where it can be; otherwise in the
   * national form when the field cannot hold them with their country code.
   * Left out whole when one of its numbers finds no fictional one left.
   */
  private numbersIn(
    text: string,
    maxLength: number | undefined,
    asWritten: boolean,
  ): string | null {
    const fits = (candidate: string): boolean =>
      maxLength === undefined || candidate.length <= maxLength;
    let exhausted = false;
    const replaced = (national: boolean): string =>
      writtenOverTags(text, PHONE_IN_TEXT, (run) => {
        if (isFictionalNumber(run)) {
          this.taken.add(fictionalKey(run));
          return run;
        }
        if (isNumberOfNoOne(run)) return run;
        const drawn = this.drawnNumber(run, asWritten);
        if (drawn === null) {
          exhausted = true;
          return run;
        }
        return inLayoutOf(run, drawn) ?? (national ? `0${drawn.slice(3)}` : drawn);
      });
    const international = replaced(false);
    if (exhausted) return null;
    if (international === text || fits(international)) return international;
    const national = replaced(true);
    return fits(national) ? national : null;
  }

  /** The fictional number drawn from `value`, in the first form the field holds. */
  private fictional(
    value: string,
    maxLength: number | undefined,
    asWritten: boolean,
  ): string | null {
    const drawn = this.drawnNumber(value, asWritten);
    if (drawn === null) return null;
    // As long as the number it replaces.
    const laidOut = inLayoutOf(value, drawn);
    if (laidOut !== null && (maxLength === undefined || laidOut.length <= maxLength)) {
      return laidOut;
    }
    if (maxLength === undefined || drawn.length <= maxLength) return drawn;
    const national = `0${drawn.slice(3)}`;
    return national.length <= maxLength ? national : null;
  }

  /**
   * `+3363998XXXX`, the same for the same digits throughout the run and never
   * the same for two of them: a draw another number of the run already has is
   * drawn again, from the digits and a counter, and after {@link REDRAWS}
   * draws the next free number in order is taken. Null once every number of
   * the range is taken, counted in the report.
   *
   * @param asWritten - The same for the same writing alone: see {@link apart}.
   */
  private drawnNumber(value: string, asWritten: boolean): string | null {
    const digits = asWritten ? `${value} as written` : sourceKey(value);
    const known = this.drawnFor.get(digits);
    if (known !== undefined) return known;
    if (this.taken.size >= FICTIONAL_NUMBERS) {
      this.exhausted += 1;
      return null;
    }
    const draw = (input: string): string => this.pseudonymizer.oneOf('phoneE164', input);
    let drawn = draw(digits);
    for (let attempt = 1; this.taken.has(drawn) && attempt <= REDRAWS; attempt += 1) {
      drawn = draw(`${digits}#${attempt}`);
    }
    for (let next = Number(drawn.slice(-4)); this.taken.has(drawn);) {
      next = (next + 1) % FICTIONAL_NUMBERS;
      drawn = `+3363998${String(next).padStart(4, '0')}`;
    }
    this.drawnFor.set(digits, drawn);
    this.taken.add(drawn);
    return drawn;
  }

  /**
   * `user-XXXXXXXX@example.invalid`, the same for the same address throughout
   * the run. For an external id an upsert matches by, the same in every run:
   * see `keyShortAddressOf`.
   */
  private shortAddress(address: string, key = false): string {
    if (key) return keyShortAddressOf(address);
    return this.pseudonymizer.oneOf('email', address);
  }

  private count(objectApiName: string, point: MadeUnreachable): void {
    const byField =
      this.counted.get(objectApiName) ??
      new Map<string, { kind: ForgeContactPointKind; values: number }>();
    const known = byField.get(point.field) ?? { kind: point.kind, values: 0 };
    known.values += 1;
    byField.set(point.field, known);
    this.counted.set(objectApiName, byField);
  }
}
