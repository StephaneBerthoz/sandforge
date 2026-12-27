/**
 * What a duplicate rule of the target matched a refused row on, and which of
 * those fields the run did not write as read: what says whether the record
 * the rule names is the row's own, or another's that holds the same value by
 * chance.
 *
 * A rule that matched a contact on its anonymized last name named the copy of
 * another person, and the row's children went under it, the run counting it
 * linked. Told the fields the rule compared — the answer lists them when the
 * write asks (`includeRecordDetails=true`, `forgeWriteHeaders`), and the items
 * of the matching rule it names may say them otherwise —, a writer links a row
 * matched on values as read, and refuses one matched on a value of the run's
 * own: anonymized, cut, emptied, or drawn as a fictional contact point.
 */

import { isDuplicateRuleError } from '@sandforge/shared';
import type { DuplicateMatch } from './existingRecordMatch.js';

/** Whether a row holds no value in a field: absent, null or an empty text. */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/**
 * Whether a refused row's errors hold a duplicate rule's refusal: the one
 * kind of refusal whose fields this module reads.
 */
export function refusedByADuplicateRule(errors: readonly string[]): boolean {
  return errors.some(isDuplicateRuleError);
}

/**
 * A field a duplicate rule compared a refused row on, and what the answer
 * says the record it matched holds in it: `same`, the row's value; `near`, one
 * a fuzzy method finds alike (`fieldDiffs`' `Similar`); `other`, another
 * value, or none as the row does (`Different`, `Null`); `unsaid` when
 * the items of the rule named it, which say nothing of values, nor whether
 * the rule needs every item or one of them (its `BooleanFilter`).
 */
export interface MatchedField {
  name: string;
  compared: 'same' | 'near' | 'other' | 'unsaid';
}

/**
 * The fields the target's duplicate rules matched a refused row on: those the
 * answer lists, or, where it lists none, the items of every matching rule it
 * names. Undefined when neither says: the answer named no rule, a rule's
 * items could not be read — a standard rule has none to read —, or a rule
 * compared a field of another record (`Account.Name`), which the row does not
 * hold.
 *
 * @param itemsOf - The fields a matching rule compares, by its DeveloperName;
 *   undefined when they are not known.
 */
export function fieldsMatchedOn(
  match: DuplicateMatch | undefined,
  itemsOf: (rule: string) => readonly string[] | undefined = () => undefined,
): readonly MatchedField[] | undefined {
  if (!match) return undefined;
  const differing = new Set(match.differing);
  const near = new Set(match.near);
  let fields = match.fields.map((name): MatchedField => ({
    name,
    compared: near.has(name) ? 'near' : differing.has(name) ? 'other' : 'same',
  }));
  if (fields.length === 0) {
    if (match.rules.length === 0) return undefined;
    const items = new Set<string>();
    for (const rule of match.rules) {
      const named = itemsOf(rule);
      if (!named || named.length === 0) return undefined;
      for (const field of named) items.add(field);
    }
    fields = [...items].map((name): MatchedField => ({ name, compared: 'unsaid' }));
  }
  return fields.some(({ name }) => name.includes('.')) ? undefined : fields;
}

/** A refused row as the run wrote it, and what it wrote of its own. */
export interface RowWritten {
  /** The row as sent. */
  payload: Readonly<Record<string, unknown>>;
  /** The row as read and cleaned, before the run wrote its values. */
  read: Readonly<Record<string, unknown>>;
  /** The fields the run anonymizes or cuts, under the names the row goes under. */
  written: ReadonlySet<string>;
  /** The fields whose contact point the run drew on the row. */
  drawn: ReadonlySet<string>;
  /**
   * The record as the source holds it, every field the read selected: what
   * says a field the row went without held a value there — a compound name,
   * a field its kind of account leaves out —, which the target derives from
   * the fields the run wrote.
   */
  source?: Readonly<Record<string, unknown>>;
  /** The object's fields as the run describes them, lowercased; absent, any name passes for one. */
  described?: ReadonlySet<string>;
  /** The object's lookups, lowercased: one the row went without is blank in the target, which derives none. */
  lookups?: ReadonlySet<string>;
}

/** The names of an object's lookups, lowercased: see {@link RowWritten.lookups}. */
export function lookupsAmong(
  fields: ReadonlyArray<{ name: string; isReference: boolean }>,
): ReadonlySet<string> {
  return new Set(
    fields.filter(({ isReference }) => isReference).map(({ name }) => name.toLowerCase()),
  );
}

/**
 * Whether the run can tell what a field a rule named held: a field the row
 * was sent or read with, or a field of the object that the source holds
 * empty too. Not a name the object has no field of, nor a field the row went
 * without that the source holds: a rule on an account's name matched a
 * person account the run sent by its anonymized first and last names, and
 * the field, in neither row, passed for one written as read.
 */
function comparable(name: string, row: RowWritten): boolean {
  const key = name.toLowerCase();
  const held = (record: Readonly<Record<string, unknown>>): boolean =>
    Object.keys(record).some((field) => field.toLowerCase() === key);
  if (held(row.payload) || held(row.read)) return true;
  if (row.described && !row.described.has(key)) return false;
  const source = row.source ?? {};
  return Object.keys(source).every(
    (field) => field.toLowerCase() !== key || isEmpty(source[field]),
  );
}

/**
 * Of the fields a rule matched a row on, those the run did not write as read:
 * a field it anonymizes or cuts whatever the rule found in it — a fuzzy
 * method matches a pseudonym near a name —, a value not the one read, a field
 * left empty where a value was read — a rule that matches blank fields finds
 * the record of whoever holds none —, and a contact point it drew that the
 * rule found the same. A number drawn that the rule found otherwise is not
 * what it matched the row by: counted, a rule comparing the name and the
 * phone refused every row that had a phone. Named by the items of the rule
 * alone, a number drawn counts when no other field they name holds a value
 * as read, the one thing the rule may then have matched instead.
 *
 * With none of those, the fields the row holds no value in, when no value it
 * holds is what the rule matched it by (`holdsNoneOf`): a rule that matches
 * blank fields names the record of whoever holds none, and the row's children
 * went under a stranger's record for want of an email on both.
 *
 * Undefined when a field the rule named is one the run cannot tell the value
 * of (`comparable`): the match is then unknown, and the row goes the prudent
 * way of a rule that said nothing. But for a lookup the row went without, the
 * record it names being out of the run: with no value of the row beside it
 * the rule may have matched, it is blank as the others are.
 */
export function matchedOnTheRunsOwn(
  matchedOn: readonly MatchedField[],
  row: RowWritten,
): string[] | undefined {
  const untold = matchedOn.filter(({ name }) => !comparable(name, row));
  if (!untold.every(({ name }) => row.lookups?.has(name.toLowerCase()))) return undefined;
  const { payload, read, written, drawn } = row;
  // A rule names a field as the describe does; matched whatever its case.
  const byLowerCase = new Map(
    [...Object.keys(read), ...Object.keys(payload), ...written, ...drawn].map((name) => [
      name.toLowerCase(),
      name,
    ]),
  );
  const own = new Set<string>();
  const drawnUnsaid: string[] = [];
  let matchedAsRead = false;
  /** The fields the row holds no value in, and whether the rule may have matched it on another. */
  const blank: string[] = [];
  let matchedOnAValue = false;
  for (const { name, compared } of matchedOn) {
    const field = byLowerCase.get(name.toLowerCase()) ?? name;
    const value = payload[field];
    const asRead = read[field];
    if (isEmpty(value)) blank.push(field);
    else if (compared !== 'other') matchedOnAValue = true;
    if (isEmpty(value)) {
      if (!isEmpty(asRead)) own.add(field);
    } else if (written.has(field)) {
      own.add(field);
    } else if (drawn.has(field)) {
      if (compared === 'same') own.add(field);
      else if (compared === 'unsaid') drawnUnsaid.push(field);
    } else if (value !== asRead) {
      own.add(field);
    } else {
      matchedAsRead = true;
    }
  }
  if (untold.length > 0 && matchedOnAValue) return undefined;
  if (!matchedAsRead) for (const field of drawnUnsaid) own.add(field);
  return own.size > 0 || matchedOnAValue ? [...own] : blank;
}

/**
 * Whether a refused row holds a value in none of the fields a rule matched it
 * on, and did not when it was read either: the match says nothing of whose
 * record the rule names, and leaving the fields out changes nothing.
 */
export function holdsNoneOf(
  fields: readonly string[],
  { payload, read }: Pick<RowWritten, 'payload' | 'read'>,
): boolean {
  return (
    fields.length > 0 && fields.every((field) => isEmpty(payload[field]) && isEmpty(read[field]))
  );
}

/**
 * Of the fields the run anonymizes or cuts, those a row was sent or read
 * with: what a rule whose fields the answer did not say may have matched it
 * on. Not the contact points the run drew: a second clone into a sandbox
 * with a blocking rule refused every contact that had a phone, children and
 * all, when the rule had matched on the name.
 */
export function anonymizedOfTheRow(
  written: ReadonlySet<string>,
  payload: Readonly<Record<string, unknown>>,
  read: Readonly<Record<string, unknown>>,
): string[] {
  return [...written].filter((field) => !isEmpty(payload[field]) || !isEmpty(read[field]));
}
