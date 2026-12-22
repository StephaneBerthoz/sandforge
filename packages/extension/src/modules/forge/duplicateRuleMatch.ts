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
): readonly string[] | undefined {
  if (!match) return undefined;
  let fields: readonly string[] = match.fields;
  if (fields.length === 0) {
    if (match.rules.length === 0) return undefined;
    const items = new Set<string>();
    for (const rule of match.rules) {
      const named = itemsOf(rule);
      if (!named || named.length === 0) return undefined;
      for (const field of named) items.add(field);
    }
    fields = [...items];
  }
  return fields.some((field) => field.includes('.')) ? undefined : fields;
}

/**
 * Of the fields a rule matched a row on, those the run did not write as read:
 * a field of `written` — anonymized, cut, drawn — whatever it holds, a value
 * not the one read, or a field left empty where a value was read. A rule that
 * matches blank fields finds the record of whoever holds none.
 *
 * @param payload - The row as sent.
 * @param read - The row as read and cleaned, before the run wrote its values.
 * @param written - The fields the run writes itself, under the names the row
 *   goes under.
 */
export function matchedOnTheRunsOwn(
  matchedOn: readonly string[],
  payload: Readonly<Record<string, unknown>>,
  read: Readonly<Record<string, unknown>>,
  written: ReadonlySet<string>,
): string[] {
  // A rule names a field as the describe does; matched whatever its case.
  const byLowerCase = new Map(
    [...Object.keys(read), ...Object.keys(payload), ...written].map((name) => [
      name.toLowerCase(),
      name,
    ]),
  );
  const own = new Set<string>();
  for (const named of matchedOn) {
    const field = byLowerCase.get(named.toLowerCase()) ?? named;
    const value = payload[field];
    const asRead = read[field];
    if (isEmpty(value)) {
      if (!isEmpty(asRead)) own.add(field);
    } else if (written.has(field) || value !== asRead) {
      own.add(field);
    }
  }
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
 * The ways out: leave the fields out of the object, or keep the contact
 * points as read when the run drew them all, and the row is linked; or turn
 * the target's rule off while the run writes, and it is written as a new
 * record.
 */
function waysOut(
  objectApiName: string,
  fields: readonly string[],
  drawn: ReadonlySet<string>,
): string {
  const excluded =
    fields.length > NAMED_FIELDS
      ? `--exclude ${objectApiName}.<Field> for each`
      : fields.map((field) => `--exclude ${objectApiName}.${field}`).join(' ');
  const keep = fields.every((field) => drawn.has(field))
    ? ', keep its contact points as read (--keep-contact-points)'
    : '';
  return (
    `To have it linked, leave ${fields.length === 1 ? fields[0] : 'each of them'} out of ` +
    `${objectApiName}'s fields (${excluded})${keep}; or turn the target's duplicate rule off ` +
    'while the run writes, and it is written as a new record.'
  );
}

/**
 * What a row a duplicate rule matched on a value of the run's own says of
 * it, and the way to have it written.
 *
 * @param drawn - The fields the contact point stage drew on the row.
 */
export function matchedOnTheRunsOwnNote(
  objectApiName: string,
  fields: readonly string[],
  drawn: ReadonlySet<string> = new Set(),
): string {
  return (
    "Not linked to the record the target names: the target's duplicate rule matched the row " +
    `on ${namedFields(fields)}, which the run wrote itself, a value of its own or none, so ` +
    "that record may be another person's; a row is linked only by fields written as read. " +
    waysOut(objectApiName, fields, drawn)
  );
}

/**
 * What a row a duplicate rule refused without saying the fields it matched
 * says of it, when the run anonymized or cut some of the row's fields.
 */
export function uncheckedRuleMatchNote(objectApiName: string, fields: readonly string[]): string {
  return (
    "Not linked to the record the target names: the target's duplicate rule did not say which " +
    `fields it matched the row on, and the run anonymized or cut ${namedFields(fields)}, ` +
    'which that record may hold by chance; a row is linked only by fields written as read. ' +
    waysOut(objectApiName, fields, new Set())
  );
}
