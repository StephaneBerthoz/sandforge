/**
 * The other forms of an email address or a phone number a run made
 * unreachable, tried when a validation rule of the target refuses the first.
 *
 * A run writes every address under `.invalid` and every phone number as a
 * fictional one (`ContactPointNeutralizer`); a seed draws them on reserved
 * domains and in the ranges kept for fiction (`LocaleData`). A target's format
 * rules refuse some of those forms: run into a client sandbox, its rule that an
 * address end in `\.[A-Z]{2,4}$` — the commonest of Salesforce orgs, which
 * refuses `.invalid`'s seven letters — and its rule that a phone number start
 * with `+` and hold `(` and `)` refused a contact, which Sync then wrote
 * without its email and phone, though its simulation had said nothing, and a
 * seed's three contacts went without their phone.
 *
 * Refused so on a field the run made unreachable, a row goes again with the
 * field's next form, as unreachable as the first:
 * - an address once, under `.test` (RFC 2606: never in the public DNS) in
 *   place of `.invalid` or `.example`, or after a reserved domain that has
 *   neither — `jane@acme.com.invalid` becomes `jane@acme.com.test`, which a
 *   rule of `\.[A-Z]{2,4}$` takes;
 * - a phone number three times at most, the same number of the same range in
 *   other layouts: with the trunk prefix in brackets after the country code,
 *   spaced (`+33 (0)6 39 98 12 34`) and not (`+33(0)639981234`), then
 *   `+33639981234`; one no country gives, which a Sync or a Frozen dataset
 *   drew (`numbersOfNoOne`), as the one of the French range that stands for it.
 *
 * Every form refused, the row goes without the field, as it did before any
 * form was tried. A rule that puts its error on no field is read by its words
 * (`refusingRules.goesAgainWith`): the fields its formula reads are tried so.
 */

import { createHash } from 'node:crypto';
import type {
  ForgeContactPointKind,
  ForgeContactPointRead,
  ForgeContactPointsReport,
} from '@sandforge/shared';
import { inTheRangeOfFiction, isNumberOfNoOne } from '../../../core/common/numbersOfNoOne.js';
import type { FieldToLeaveOut } from '../../../core/common/refusedFields.js';
import { LOCALE_DATA, isReservedEmailDomain } from '../../seed/LocaleData.js';

/** The most characters an email field takes: 80, whatever the object. */
const EMAIL_LENGTH = 80;

/**
 * The top-level domain an address goes under first, after the whole of it, so
 * the same in every run: no address under it is ever delivered to.
 */
export const INVALID_TLD = '.invalid';

/** The top-level domain an address goes under once the target refused the first form. */
export const TEST_TLD = '.test';

/**
 * An address that already ends under a top-level domain SandForge writes
 * unreachable ones under: `.invalid`, or `.test` once the target refused
 * `.invalid`. Neither is ever delegated (RFC 2606): an address under one
 * reaches nobody, and a run leaves it as it is.
 */
export const NEUTRALIZED_ADDRESS = /\.(?:invalid|test)$/i;

/**
 * The short address of an External ID an upsert matches by, too long for
 * `.invalid` after it: `user-` and sixteen hex characters of the address's
 * own hash, unsalted, the same in every run. The stage writes it and a
 * refusal is read by it (`contactPointsDrawn`): derived in two places, one
 * changed alone would have a second clone refuse the parent its first copied.
 */
export function keyShortAddressOf(address: string): string {
  const hash = createHash('sha256').update(address.trim().toLowerCase()).digest('hex');
  return `user-${hash.slice(0, 16)}@example.invalid`;
}

/** The reserved top-level domains the second form puts `.test` in place of. */
const REPLACED_TLD = /\.(?:invalid|example)$/i;

/** An address within a text: see `ContactPointNeutralizer`. */
const ADDRESS_IN_TEXT = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** A phone number within a text: see `ContactPointNeutralizer`. */
const PHONE_IN_TEXT = /\+?(?<!\d)\d(?:[\s.()/-]{0,2}\d){6,}/g;

/** A value made of a number alone. */
const NUMBER_ONLY = /^[\d\s.()/+-]+$/;

/** The forms of a phone number tried after the first: three at most. */
export const PHONE_FORMS = 3;

/**
 * The address under `.test`: in place of `.invalid` or `.example`, or after a
 * reserved domain that ends in neither. Nothing for an address already under
 * `.test`, one on a domain somebody may hold — never made reachable, never
 * touched — and one too long for the field.
 */
function testFormOf(address: string, maxLength: number): string | undefined {
  if (/\.test$/i.test(address)) return undefined;
  const domain = address.slice(address.lastIndexOf('@') + 1);
  if (!address.includes('@') || !isReservedEmailDomain(domain)) return undefined;
  const form = REPLACED_TLD.test(address)
    ? address.replace(REPLACED_TLD, TEST_TLD)
    : `${address}${TEST_TLD}`;
  return form.length <= maxLength ? form : undefined;
}

/** A number of a range kept for fiction, as its parts. */
interface ReservedNumber {
  readonly countryCode: string;
  readonly trunkPrefix: string;
  /** The national significant number: no country code, no trunk prefix. */
  readonly national: string;
}

/**
 * The number a value writes, when it is one of a range kept for fiction or
 * left unassigned (`LocaleData`'s ranges, the fictional numbers of a run
 * among them), however it is written. Nothing for any other number: a number
 * somebody may hold is never written in another form.
 */
function reservedNumberOf(value: string): ReservedNumber | undefined {
  if (!NUMBER_ONLY.test(value)) return undefined;
  const written = value.trim();
  const digits = written.replace(/\D/g, '');
  const international = written.startsWith('+')
    ? digits
    : digits.startsWith('00')
      ? digits.slice(2)
      : undefined;
  for (const { phoneRange } of Object.values(LOCALE_DATA)) {
    const { countryCode, trunkPrefix, nationalNumber } = phoneRange;
    let national = digits;
    if (international !== undefined) {
      if (!international.startsWith(countryCode)) continue;
      national = international.slice(countryCode.length);
    }
    const withoutTrunk =
      trunkPrefix !== '' && national.startsWith(trunkPrefix)
        ? national.slice(trunkPrefix.length)
        : national;
    if (nationalNumber.test(withoutTrunk))
      return { countryCode, trunkPrefix, national: withoutTrunk };
    if (nationalNumber.test(national)) return { countryCode, trunkPrefix, national };
  }
  return undefined;
}

/** Whether a number is one of a range kept for fiction or left unassigned, or one no country gives. */
function isNobodys(value: string): boolean {
  return isNumberOfNoOne(value) || reservedNumberOf(value) !== undefined;
}

/** Digits in pairs, the first alone when they are odd: `6 39 98 12 34`. */
function inPairs(digits: string): string {
  const head = digits.length % 2 === 1 ? [digits[0]] : [];
  const rest = digits.slice(head.length).match(/\d{2}/g) ?? [];
  return [...head, ...rest].join(' ');
}

/**
 * The other layouts of a reserved number, in the order they are tried, each
 * the same number of the same range: the trunk prefix in brackets after the
 * country code — or, where the country dials none, the first three digits —
 * spaced, then not, then the number with its country code alone. The layout
 * the value already has is left out. A number no country gives, which a format
 * rule refuses, goes as the one kept for fiction that stands for it, then in
 * the layouts of that one.
 */
function phoneFormsOf(value: string): string[] {
  if (isNumberOfNoOne(value)) {
    const fictional = inTheRangeOfFiction(value);
    return [fictional, ...phoneFormsOf(fictional)].slice(0, PHONE_FORMS);
  }
  const number = reservedNumberOf(value);
  if (!number) return [];
  const { countryCode, trunkPrefix, national } = number;
  const zero = trunkPrefix === '0';
  const head = zero ? '(0)' : `(${national.slice(0, 3)})`;
  const tail = zero ? national : national.slice(3);
  const forms = [
    zero ? `+${countryCode} (0)${inPairs(national)}` : `+${countryCode} ${head} ${tail}`,
    `+${countryCode}${head}${tail}`,
    `+${countryCode}${national}`,
  ];
  return [...new Set(forms)].filter((form) => form !== value.trim()).slice(0, PHONE_FORMS);
}

/**
 * The forms a value of a field the run made unreachable goes again with, in
 * order, once a validation rule refused it: each address of it under `.test`;
 * each reserved number of it in its other layouts, one form a try. A text
 * keeps its other words. Empty when the value holds nothing the run made
 * unreachable, or no form of it fits the field.
 *
 * @param maxLength - The most characters the field takes; absent, an email
 *   field's 80 for an address, no bound otherwise.
 */
export function otherFormsOf(
  kind: ForgeContactPointKind,
  value: string,
  maxLength?: number,
): string[] {
  const fits = (form: string): boolean => maxLength === undefined || form.length <= maxLength;
  if (kind === 'email') {
    const bound = maxLength ?? EMAIL_LENGTH;
    let changed = false;
    let fitted = true;
    const form = value.replace(ADDRESS_IN_TEXT, (address) => {
      const test = testFormOf(address, bound);
      if (test === undefined) {
        if (!/\.test$/i.test(address) && isReservedAddress(address)) fitted = false;
        return address;
      }
      changed = true;
      return test;
    });
    return changed && fitted && form.length <= bound ? [form] : [];
  }
  if (NUMBER_ONLY.test(value)) return phoneFormsOf(value).filter(fits);
  const forms: string[] = [];
  for (let rung = 0; rung < PHONE_FORMS; rung++) {
    let changed = false;
    const form = value.replace(PHONE_IN_TEXT, (run) => {
      const other = phoneFormsOf(run)[rung];
      if (other === undefined) return run;
      changed = true;
      return other;
    });
    if (!changed) break;
    if (fits(form) && !forms.includes(form)) forms.push(form);
  }
  return forms;
}

/** Whether an address is on a domain nobody holds. */
function isReservedAddress(address: string): boolean {
  return isReservedEmailDomain(address.slice(address.lastIndexOf('@') + 1));
}

/**
 * Whether a value of a contact point field holds an address or a number nobody
 * can be reached at: what a run made unreachable, and what it left as the
 * source already had it.
 */
export function holdsAnUnreachable(kind: ForgeContactPointKind, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (kind === 'email') return (value.match(ADDRESS_IN_TEXT) ?? []).some(isReservedAddress);
  if (NUMBER_ONLY.test(value)) return isNobodys(value);
  return (value.match(PHONE_IN_TEXT) ?? []).some(isNobodys);
}

/**
 * Whether a value holds an address or a number nobody can be reached at,
 * whichever of the two its field is for.
 */
export function holdsSomethingUnreachable(value: unknown): boolean {
  return holdsAnUnreachable('email', value) || holdsAnUnreachable('phone', value);
}

/**
 * What a value holds when it is a contact point nobody can be reached at, as
 * a seed draws them: an address on a reserved domain, a number of a range
 * kept for fiction. Nothing for any other value — a template's own address or
 * number may be somebody's, and is never written in another form.
 */
export function drawnContactPointOf(value: unknown): UnreachableField | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  if (/^[^\s@]+@[^\s@]+$/.test(value.trim())) {
    return isReservedAddress(value.trim()) ? { kind: 'email' } : undefined;
  }
  return isNobodys(value) ? { kind: 'phone' } : undefined;
}

/**
 * Per field of a refused row, by the payload's name for it, the value the run
 * first sent and how many of its other forms went since: what the next form
 * is read from, and what the row's result counts. One map per row.
 */
export type FormsTried = Map<string, { readonly first: string; tried: number }>;

/** A contact point field of an object the run made unreachable, by the payload's name for it. */
export interface UnreachableField {
  readonly kind: ForgeContactPointKind;
  /** The most characters it takes; absent, as many as a value needs. */
  readonly maxLength?: number;
  /** Set when the target takes no new row without it: a row never goes without the field. */
  readonly required?: true;
}

/**
 * The fields a target's describe says it requires of a record it creates, in
 * lower case: neither optional nor given a default. One the describe says
 * nothing of is not among them.
 */
export function requiredFieldsOf(
  fields: ReadonlyArray<{
    readonly name: string;
    readonly nillable?: boolean;
    readonly defaultedOnCreate?: boolean;
  }>,
): ReadonlySet<string> {
  return new Set(
    fields
      .filter((field) => field.nillable === false && field.defaultedOnCreate !== true)
      .map((field) => field.name.toLowerCase()),
  );
}

/** What a row refused on its fields goes again with: see {@link nextForms}. */
export interface FormsStep {
  /** The fields given their next form, with it. */
  readonly forms: Readonly<Record<string, string>>;
  /** The fields it goes again without: every other field the refusal named. */
  readonly leftOut: FieldToLeaveOut[];
}

/**
 * The next form of a field the run made unreachable, with the value first
 * sent; nothing when none is left, or the field holds nothing it made so.
 */
export function nextFormOf(
  field: string,
  payload: Readonly<Record<string, unknown>>,
  fieldOf: (field: string) => UnreachableField | undefined,
  tried: ReadonlyMap<string, { readonly first: string; readonly tried: number }>,
): { readonly first: string; readonly form: string } | undefined {
  const point = fieldOf(field);
  const known = tried.get(field);
  const value = payload[field];
  const first = known?.first ?? (typeof value === 'string' ? value : undefined);
  if (!point || first === undefined) return undefined;
  const form = otherFormsOf(point.kind, first, point.maxLength)[known?.tried ?? 0];
  return form === undefined ? undefined : { first, form };
}

/**
 * Of the fields a row the target refused is to go again without
 * (`refusedFields`), those a validation rule named that hold a contact point
 * the run made unreachable, given their next form instead: the row goes again
 * with it. A field none of whose forms is left, or that holds nothing the run
 * made unreachable, or that something other than a validation rule refused,
 * stays among those the row goes without.
 *
 * @param fieldOf - The contact point field the run made unreachable by the
 *   payload's name for it; nothing for any other field.
 * @param tried - The row's forms tried so far: changed in place.
 */
export function nextForms(
  leftOut: readonly FieldToLeaveOut[],
  payload: Readonly<Record<string, unknown>>,
  fieldOf: (field: string) => UnreachableField | undefined,
  tried: FormsTried,
): FormsStep {
  const forms: Record<string, string> = {};
  const still: FieldToLeaveOut[] = [];
  for (const refused of leftOut) {
    const next =
      refused.refusedBy === 'validation-rule'
        ? nextFormOf(refused.field, payload, fieldOf, tried)
        : undefined;
    if (!next) {
      still.push(refused);
      continue;
    }
    forms[refused.field] = next.form;
    tried.set(refused.field, {
      first: next.first,
      tried: (tried.get(refused.field)?.tried ?? 0) + 1,
    });
  }
  return { forms, leftOut: still };
}

/** What became of a contact point field of a row the target took: see {@link formsOutcome}. */
export interface FormOutcome {
  readonly field: string;
  readonly kind: ForgeContactPointKind;
  /** Written under another form, or without the field. */
  readonly how: 'otherForm' | 'withoutField';
}

/**
 * What a row the target took went in with, of the contact point fields the
 * run made unreachable and the target refused: each field given another form
 * and still sent, under it; each the row went without, without it.
 *
 * @param tried - The row's forms tried.
 * @param leftOut - The fields the row went without, by the payload's names.
 * @param fieldOf - See {@link nextForms}.
 */
export function formsOutcome(
  tried: FormsTried,
  leftOut: ReadonlyArray<{ readonly field: string }>,
  fieldOf: (field: string) => UnreachableField | undefined,
): FormOutcome[] {
  const without = new Set(leftOut.map(({ field }) => field));
  const outcome: FormOutcome[] = [];
  for (const field of tried.keys()) {
    const point = fieldOf(field);
    if (!point || without.has(field)) continue;
    outcome.push({ field, kind: point.kind, how: 'otherForm' });
  }
  for (const field of without) {
    const point = fieldOf(field);
    if (point) outcome.push({ field, kind: point.kind, how: 'withoutField' });
  }
  return outcome;
}

/** What the other form of a field is, as a line says it. */
function otherFormWords(kind: ForgeContactPointKind): string {
  return kind === 'email' ? 'under .test' : 'as a number kept for fiction, in another layout';
}

/**
 * The lines a command prints, under what it neutralized, of the rows the
 * target refused under the first form: field by field, how many went in under another form that reaches no one, and how many
 * without the field. Nothing when the target refused none.
 */
export function refusedFormsLines(
  report: Pick<ForgeContactPointsReport, 'refusedForms'> | undefined,
): string[] {
  const refused = report?.refusedForms ?? [];
  if (refused.length === 0) return [];
  return [
    'refused by the target under the first form, written under another that reaches no one, or ' +
      'without the field once every form was refused:',
    ...refused.map(
      ({ objectApiName, field, kind, otherForm, withoutField }) =>
        `  ${objectApiName}.${field}  ${otherForm} ${otherFormWords(kind)}, ` +
        `${withoutField} without it`,
    ),
  ];
}

/**
 * The fields a validation rule's formula reads that the run makes
 * unreachable, by the target's names for them, in the formula's order: what a
 * plan names beside the rule, for it may refuse the form the run writes.
 * Nothing for a rule whose formula was not read.
 *
 * @param reads - The fields the formula reads (`fieldsReadBy`).
 * @param fields - The object's contact point fields the run makes
 *   unreachable, by their names in the target.
 */
export function contactPointsReadBy(
  reads: readonly string[] | undefined,
  fields: ReadonlyArray<{ readonly name: string; readonly kind: ForgeContactPointKind }>,
): ForgeContactPointRead[] {
  if (!reads) return [];
  const byName = new Map(fields.map((field) => [field.name.toLowerCase(), field]));
  const read: ForgeContactPointRead[] = [];
  for (const name of reads) {
    const field = byName.get(name.toLowerCase());
    if (field && !read.some((r) => r.field === field.name)) {
      read.push({ field: field.name, kind: field.kind });
    }
  }
  return read;
}

/**
 * The fields of rows a seed drew that hold an address or a number nobody can
 * be reached at (`drawnContactPointOf`), each once, in the order met: those a
 * format rule of the target may refuse in the form drawn.
 */
export function drawnFieldsOf(
  records: ReadonlyArray<Readonly<Record<string, unknown>>>,
): Array<{ name: string; kind: ForgeContactPointKind }> {
  const found = new Map<string, { name: string; kind: ForgeContactPointKind }>();
  for (const record of records) {
    for (const [name, value] of Object.entries(record)) {
      if (found.has(name)) continue;
      const point = drawnContactPointOf(value);
      if (point) found.set(name, { name, kind: point.kind });
    }
  }
  return [...found.values()];
}

/**
 * A line per rule whose formula reads one of `fields`, the addresses and
 * numbers a run writes unreachable: its name, what it reads, and what the run
 * does if it refuses them. Read off the formulas, never evaluated.
 */
export function unreachableRuleLines(
  rules: ReadonlyArray<{ readonly name: string; readonly reads?: readonly string[] }>,
  fields: ReadonlyArray<{ readonly name: string; readonly kind: ForgeContactPointKind }>,
): string[] {
  return rules.flatMap((rule) => {
    const read = contactPointsReadBy(rule.reads, fields);
    return read.length > 0 ? [`validation rule ${rule.name} ${contactPointRuleWords(read)}`] : [];
  });
}

/**
 * What a line says of a rule that reads fields the run makes unreachable, and
 * what the run does if the rule refuses them: tried again under other forms,
 * as unreachable, then written without the field unless the target requires
 * it, whatever field the rule shows its error on. That field, `shownOn`, when
 * it is another than those the rule reads, is the first a row goes without
 * once each form is refused. Empty when the rule reads none. A field of no
 * kind named is said with the forms of both.
 */
export function contactPointRuleWords(
  read: ReadonlyArray<Pick<ForgeContactPointRead, 'field'> & { kind?: ForgeContactPointKind }>,
  shownOn?: string,
): string {
  if (read.length === 0) return '';
  const fields = read.map((r) => r.field);
  const kinds = new Set(read.map((r) => r.kind));
  const unknown = kinds.has(undefined);
  const forms = [
    ...(kinds.has('email') || unknown ? ['an address once under .test'] : []),
    ...(kinds.has('phone') || unknown
      ? [`a phone number in up to ${PHONE_FORMS} other layouts of the same fictional number`]
      : []),
  ].join(', ');
  const left =
    shownOn === undefined || fields.includes(shownOn)
      ? 'then without the field, unless the target requires it'
      : `then without ${shownOn}, then without ${fields.join(', ')}, ` +
        (fields.length > 1 ? 'except one the target requires' : 'unless the target requires it');
  return (
    `reads ${fields.join(', ')}, which the run writes unreachable: ` +
    `refused, a row goes again with another unreachable form — ${forms} — ${left}`
  );
}
