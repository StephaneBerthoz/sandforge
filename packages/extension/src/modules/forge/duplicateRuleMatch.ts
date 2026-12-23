/**
 * Whether a row a duplicate rule of the target refused is linked to the one
 * record the rule names: only when every field the rule matched it on holds
 * the value read.
 *
 * The writer linked such a row whatever it was sent with. A rule that
 * matched a contact on its anonymized last name named the copy of another
 * person, and the row's children went under it, the run counting it linked.
 * Told the fields the rule compared — the answer lists them when the write
 * asks (`includeRecordDetails=true`, `forgeWriteHeaders`), and the items of
 * the matching rule it names say them otherwise (`MatchingRuleItems`) —, the
 * writer links a row matched on values as read, and refuses one matched on a
 * value of the run's own: anonymized, cut, emptied, or drawn by the contact
 * point stage, which draws a number for every phone by default.
 */

import { isDuplicateRuleError } from '@sandforge/shared';
import type { DuplicateMatch } from '../../core/common/existingRecordMatch.js';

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
 * says the record it matched holds in it: `same`, the row's value; `other`,
 * another value or none (`fieldDiffs`' `Different`, `Null`); `unsaid` when
 * the items of the rule named it, which say nothing of values, nor whether
 * the rule needs every item or one of them (its `BooleanFilter`).
 */
export interface MatchedField {
  name: string;
  compared: 'same' | 'other' | 'unsaid';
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
  let fields = match.fields.map((name): MatchedField => ({
    name,
    compared: differing.has(name) ? 'other' : 'same',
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
 * Undefined when a field the rule named is one the run cannot tell the value
 * of (`comparable`): the match is then unknown, and the row goes the prudent
 * way of a rule that said nothing.
 */
export function matchedOnTheRunsOwn(
  matchedOn: readonly MatchedField[],
  row: RowWritten,
): string[] | undefined {
  if (!matchedOn.every(({ name }) => comparable(name, row))) return undefined;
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
  for (const { name, compared } of matchedOn) {
    const field = byLowerCase.get(name.toLowerCase()) ?? name;
    const value = payload[field];
    const asRead = read[field];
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
  if (!matchedAsRead) for (const field of drawnUnsaid) own.add(field);
  return [...own];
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

/** The most fields a note names; the rest are counted. */
const NAMED_FIELDS = 5;

/** The fields a note names, the rest counted. */
function namedFields(fields: readonly string[]): string {
  const more = fields.length - NAMED_FIELDS;
  return `${fields.slice(0, NAMED_FIELDS).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/**
 * The ways out that work: leave the fields out of the object when the target
 * lets a row go without each — optional, or given a default —, or keep the
 * contact points as read when the run drew them all, and the row is linked;
 * or turn the target's rule off while the run writes, and it is written as a
 * new record. A field the target requires is never offered: left out, the
 * row is refused for want of it, and a rule matches a contact on its last
 * name, an account on its name, a lead on its company most of all.
 *
 * @param mayBeLeftOut - Whether the target lets a row go without a field;
 *   absent when its describe could not be read, and none is offered.
 */
function waysOut(
  objectApiName: string,
  fields: readonly string[],
  drawn: ReadonlySet<string>,
  mayBeLeftOut: ((field: string) => boolean) | undefined,
): string {
  const ruleOff = "turn the target's duplicate rule off while the run writes";
  const excluded =
    fields.length > NAMED_FIELDS
      ? `--exclude ${objectApiName}.<Field> for each`
      : fields.map((field) => `--exclude ${objectApiName}.${field}`).join(' ');
  const ways = [
    ...(mayBeLeftOut !== undefined && fields.every(mayBeLeftOut)
      ? [
          `leave ${fields.length === 1 ? fields[0] : 'each of them'} out of ` +
            `${objectApiName}'s fields (${excluded})`,
        ]
      : []),
    ...(fields.every((field) => drawn.has(field))
      ? ['keep its contact points as read (--keep-contact-points)']
      : []),
  ];
  if (ways.length > 0) {
    return `To have it linked, ${ways.join(', ')}; or ${ruleOff}, and it is written as a new record.`;
  }
  const required = mayBeLeftOut ? fields.filter((field) => !mayBeLeftOut(field)) : [];
  return (
    (required.length > 0
      ? `The target requires ${namedFields(required)}, which a row cannot go without. `
      : '') + `To have it written as a new record, ${ruleOff}.`
  );
}

/**
 * What a row a duplicate rule matched on a value of the run's own says of
 * it, and the way to have it written.
 *
 * @param drawn - The fields the contact point stage drew on the row.
 * @param mayBeLeftOut - Whether the target lets a row go without a field: see `waysOut`.
 */
export function matchedOnTheRunsOwnNote(
  objectApiName: string,
  fields: readonly string[],
  drawn: ReadonlySet<string> = new Set(),
  mayBeLeftOut?: (field: string) => boolean,
): string {
  return (
    "Not linked to the record the target names: the target's duplicate rule matched the row " +
    `on ${namedFields(fields)}, which the run wrote itself, a value of its own or none, so ` +
    "that record may be another person's; a row is linked only by fields written as read. " +
    waysOut(objectApiName, fields, drawn, mayBeLeftOut)
  );
}

/**
 * What a row a duplicate rule refused without saying the fields it matched
 * says of it, when the run anonymized or cut some of the row's fields.
 *
 * @param mayBeLeftOut - Whether the target lets a row go without a field: see `waysOut`.
 */
export function uncheckedRuleMatchNote(
  objectApiName: string,
  fields: readonly string[],
  mayBeLeftOut?: (field: string) => boolean,
): string {
  return (
    "Not linked to the record the target names: the target's duplicate rule did not say which " +
    `fields it matched the row on, and the run anonymized or cut ${namedFields(fields)}, ` +
    'which that record may hold by chance; a row is linked only by fields written as read. ' +
    waysOut(objectApiName, fields, new Set(), mayBeLeftOut)
  );
}

/**
 * Whether the target lets a row go without a field, from its describe of the
 * object: optional, or given a default. Undefined without a describe.
 */
export function mayBeLeftOutOf(
  targetFields:
    readonly { name: string; nillable?: boolean; defaultedOnCreate?: boolean }[] | undefined,
): ((field: string) => boolean) | undefined {
  if (!targetFields) return undefined;
  const optional = new Set(
    targetFields
      .filter((field) => field.nillable === true || field.defaultedOnCreate === true)
      .map((field) => field.name.toLowerCase()),
  );
  return (field) => optional.has(field.toLowerCase());
}
