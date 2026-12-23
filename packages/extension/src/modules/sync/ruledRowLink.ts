/**
 * Whether a row of an insert that a duplicate rule of the target refused is
 * linked to the record the rule names: only when every field the rule matched
 * it on holds the value the source holds.
 *
 * A Sync anonymizes the personal fields of its rows when asked, draws a
 * fictional number for every phone unless told to keep them, and writes the
 * constants, the formulas and the transforms of its configuration. A rule that
 * matched a row on one of those names whoever holds the same value by chance:
 * linked, the row's children would hang from another person's record, on this
 * run and on every one after it. Such a row stays refused, and says why. The
 * rules are a clone's (`ruleMatchedFields.ts`).
 */

import type { FieldMapping } from '@sandforge/shared';
import {
  anonymizedOfTheRow,
  fieldsMatchedOn,
  matchedOnTheRunsOwn,
} from '../../core/common/ruleMatchedFields.js';
import { namedFields } from '../forge/refusalWaysOut.js';
import { contactPointsDrawn } from '../forge/uniquePersonalFields.js';
import type { OperationOutcome } from './DataSync.js';
import { valueReadFor } from './FieldMapping.js';

type SyncRow = Readonly<Record<string, unknown>>;

/** A refused row, from the record the source holds to what the target was sent. */
export interface RuledSyncRow {
  /** The row as the target was sent it. */
  sent: SyncRow;
  /**
   * The row as the run made it, under the target's names: mapped, anonymized
   * and transformed, before its lookups named copies and its contact points
   * were drawn.
   */
  made: SyncRow;
  /** The record as the source holds it, under the source's names. */
  source: SyncRow;
  mappings: readonly FieldMapping[];
  /** Whether a field is an email or a phone the run makes unreachable. */
  contactPoint: (field: string) => boolean;
  /** The target's fields of the object, lowercased; absent, any name passes for one. */
  described?: ReadonlySet<string>;
}

/** Two values of a field alike, an empty field being empty however it is told. */
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || ((a ?? '') === '' && (b ?? '') === '');
}

/**
 * The fields a duplicate rule matched the row on that the run did not write
 * as read, and whether the answer said which those are; undefined when the
 * row may be linked.
 */
function notAsRead(
  row: RuledSyncRow,
  answer: OperationOutcome,
): { fields: string[]; checked: boolean; drawn: boolean } | undefined {
  const { sent, made, source, mappings, contactPoint, described } = row;
  const contacts = (of: SyncRow): SyncRow =>
    Object.fromEntries(Object.entries(of).filter(([field]) => contactPoint(field)));
  const drawn = contactPointsDrawn(contacts(made), contacts(sent));
  // As read, or in the target's own terms: a lookup at the copy of the
  // record the source names, a record type mapped by name.
  const read: Record<string, unknown> = { ...sent };
  const written = new Set<string>();
  for (const [field, value] of Object.entries(made)) {
    const held = valueReadFor(source, mappings, field);
    if (!sameValue(value, held)) {
      written.add(field);
      read[field] = held;
    } else if (drawn.has(field)) {
      read[field] = held;
    }
  }
  const matchedOn = fieldsMatchedOn(answer.duplicateMatch);
  const own =
    matchedOn &&
    matchedOnTheRunsOwn(matchedOn, {
      payload: sent,
      read,
      written,
      drawn,
      source: { ...source, ...made },
      ...(described ? { described } : {}),
    });
  const fields = own ?? anonymizedOfTheRow(written, sent, read);
  if (fields.length === 0) return undefined;
  return {
    fields,
    checked: own !== undefined,
    drawn: fields.every((field) => drawn.has(field)),
  };
}

/**
 * The answer of a row sent on its own, as the insert takes it: linked to the
 * record the rule named (`existingId`), or refused, saying the fields that
 * keep it from being, when the rule matched it on a value the run wrote of its
 * own — or may have, the answer not saying which fields it compared.
 */
export function ruledRowLink(row: RuledSyncRow, answer: OperationOutcome): OperationOutcome {
  if (answer.success || !answer.duplicateMatch || !answer.existingId) return answer;
  const own = notAsRead(row, answer);
  if (!own) return answer;
  const [first = '', ...rest] = answer.errors;
  const names = namedFields(own.fields);
  const note =
    'Not linked to the record the rule names, which may be another one: ' +
    (own.checked
      ? `the rule matched this one on ${names}, not written as the source holds it. `
      : `the target did not say which fields the rule matched, and ${names} was not written as ` +
        'the source holds it. ') +
    (own.drawn
      ? 'Keep the emails and phone numbers as read (--keep-contact-points), or turn'
      : 'Turn') +
    " the target's duplicate rule off while the run writes, and it is written as a new record.";
  return { ...answer, existingId: undefined, errors: [`${first} ${note}`, ...rest] };
}
