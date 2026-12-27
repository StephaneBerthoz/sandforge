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
 * run and on every one after it. Such a row stays refused, and says why, as
 * one the rule matched to several records does. The rules are a clone's
 * (`ruleMatchedFields.ts`).
 *
 * A row a field the target holds unique refused is judged so too: see
 * {@link uniqueRowLink}.
 */

import type { FieldMapping } from '@sandforge/shared';
import {
  anonymizedOfTheRow,
  fieldsMatchedOn,
  holdsNoneOf,
  matchedOnTheRunsOwn,
} from '../../core/common/ruleMatchedFields.js';
import {
  NamesHeld,
  fictionalNumberNote,
  fictionalNumbersNamed,
  type RowOfANumber,
} from '../forge/fictionalNumberLink.js';
import { namedFields } from '../forge/refusalWaysOut.js';
import { contactPointsDrawn, refusedOnAValueWritten } from '../forge/uniquePersonalFields.js';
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
  /** The lookups among them, lowercased: one the row went without is blank in the target. */
  lookups?: ReadonlySet<string>;
  /** How the run is told to write the emails and phone numbers as read; absent, as a Sync is. */
  keepThem?: string;
}

/** Two values of a field alike, an empty field being empty however it is told. */
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || ((a ?? '') === '' && (b ?? '') === '');
}

/** The emails and phones of the row the run drew itself (`contactPointsDrawn`). */
function drawnOf({ sent, made, contactPoint }: RuledSyncRow): ReadonlySet<string> {
  const contacts = (of: SyncRow): SyncRow =>
    Object.fromEntries(Object.entries(of).filter(([field]) => contactPoint(field)));
  return contactPointsDrawn(contacts(made), contacts(sent));
}

/** The fields a rule matched a row on that keep it from being linked. */
interface NotAsRead {
  fields: string[];
  /** Whether the answer said the rule compared them. */
  checked: boolean;
  /** Whether each is an email or a phone the run drew, and nothing else. */
  drawn: boolean;
  /** Whether the row holds a value in none, and the source neither. */
  empty: boolean;
}

/** The row as read, and which of its fields the run wrote itself. */
function readOf(row: RuledSyncRow): {
  read: Record<string, unknown>;
  written: Set<string>;
  drawn: ReadonlySet<string>;
} {
  const { sent, made, source, mappings } = row;
  const drawn = drawnOf(row);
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
  return { read, written, drawn };
}

/**
 * The fictional numbers, held by the source, that are all a duplicate rule or
 * a unique field refused the row on, and the record the answer names. Another
 * person may hold the same number, so that record is the row's own only when
 * it carries its name (`fictionalNumberLink.ts`). Undefined for any other
 * answer.
 */
export function onAFictionalNumber(
  row: RuledSyncRow,
  answer: OperationOutcome,
): { id: string; fields: string[]; row: RowOfANumber } | undefined {
  if (answer.success || !answer.existingId) return undefined;
  const matchedOn = answer.duplicateMatch && fieldsMatchedOn(answer.duplicateMatch);
  if (answer.duplicateMatch && !matchedOn) return undefined;
  const { read, written, drawn } = readOf(row);
  const own = new Set([...written, ...drawn]);
  const held: RowOfANumber = { payload: row.sent, read, source: { ...row.source, ...row.made } };
  const fields = fictionalNumbersNamed(
    { errors: answer.errors, ...(matchedOn ? { matchedOn } : {}), own },
    held,
  );
  return fields && { id: answer.existingId, fields, row: held };
}

/**
 * The fields a duplicate rule matched the row on that the run did not write
 * as read, or that hold no value where the rule matched it on nothing else,
 * and whether the answer said which those are; undefined when the row may be
 * linked.
 */
function notAsRead(row: RuledSyncRow, answer: OperationOutcome): NotAsRead | undefined {
  const { sent, made, source, described, lookups } = row;
  const { read, written, drawn } = readOf(row);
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
      ...(lookups ? { lookups } : {}),
    });
  const fields = own ?? anonymizedOfTheRow(written, sent, read);
  if (fields.length === 0) return undefined;
  return {
    fields,
    checked: own !== undefined,
    drawn: fields.every((field) => drawn.has(field)),
    empty: holdsNoneOf(fields, { payload: sent, read }),
  };
}

/** What writes the row whatever the rule matches: nothing is left to match it. */
const RULE_OFF = "turn the target's duplicate rule off while the run writes.";

/**
 * What each way out does of a row the rule matched on numbers the run drew:
 * as read, it is the source's own values the rule compares.
 */
function numbersAsRead(keepThem: string): string {
  return (
    `With the emails and phone numbers written as read (${keepThem}), it is linked to the ` +
    'record the rule then matches, or written as a new record when it matches none. To have it ' +
    `written as a new record either way, ${RULE_OFF}`
  );
}

/** Where a Sync is told so. */
const SYNC_KEEPS_THEM =
  'untick Neutralize emails and phone numbers in the panel, or --keep-contact-points';

/** What has a row whose number another person shares written. */
const ITS_OWN_NUMBER =
  'To have it written as a new record, give it another number in the source, or ' + RULE_OFF;

/**
 * The answer of a row sent on its own, as the insert takes it: linked to the
 * record the rule named (`existingId`), or refused, saying the fields that
 * keep it from being, when the rule matched it on a value the run wrote of its
 * own — or may have, the answer not saying which fields it compared. Matched
 * to several records, it is linked to none, and says how many. Matched on a
 * fictional number its source held alone, it is linked to the record that
 * carries its name. Each says what the ways out it names do of the row.
 *
 * @param names - The name of the record the answer names, read when
 *   {@link onAFictionalNumber} asks for it.
 */
export function ruledRowLink(
  row: RuledSyncRow,
  answer: OperationOutcome,
  names: NamesHeld = new NamesHeld(),
): OperationOutcome {
  const several = answer.matchedSeveral;
  if (answer.success || !answer.duplicateMatch || (!answer.existingId && !several)) return answer;
  const own = notAsRead(row, answer);
  const number = own || several ? undefined : onAFictionalNumber(row, answer);
  const verdict = number ? names.verdict(number.id, number.row) : 'same';
  if (!own && !several && verdict === 'same') return answer;
  const [first = '', ...rest] = answer.errors;
  const note = own
    ? notItsOwnNote(own, several, row.keepThem)
    : number && verdict !== 'same'
      ? `${fictionalNumberNote(number.fields, verdict)} ${ITS_OWN_NUMBER}`
      : severalNote(several ?? 0);
  return { ...answer, existingId: undefined, errors: [`${first} ${note}`, ...rest] };
}

/**
 * The fields of a row whose value is the run's own: a pseudonym, whatever it
 * fell on, a constant, a value an add-on writes over, or one given where the
 * source holds none, the same on every row that lacks it. A value read from
 * the source, transformed or not, or worked out by a formula is not.
 *
 * @param made - The fields of the object the run makes on every row
 *   (`SyncWriteRun.ownFields`).
 */
export function ownFieldsOfRow(
  { sent, source, mappings }: Pick<RuledSyncRow, 'sent' | 'source' | 'mappings'>,
  made: ReadonlySet<string>,
): ReadonlySet<string> {
  const computed = new Set(
    mappings.filter((m) => m.type === 'formula').map((m) => m.targetField.toLowerCase()),
  );
  return new Set(
    Object.keys(sent).filter(
      (field) =>
        made.has(field) ||
        (!computed.has(field.toLowerCase()) &&
          (valueReadFor(source, mappings, field) ?? '') === ''),
    ),
  );
}

/**
 * The answer of a row the target refused for a value it holds unique, as the
 * write takes it: linked to the record that holds the value (`existingId`)
 * when the value is the source's own, and refused with the field when it is
 * the run's ({@link ownFieldsOfRow}) or a fictional number it drew. The record
 * that holds such a value holds it by chance, or got it from another row of
 * the run: linked, a contact's cases hung from another person's record.
 */
export function uniqueRowLink(
  row: RuledSyncRow,
  answer: OperationOutcome,
  made: ReadonlySet<string> = new Set(),
): OperationOutcome {
  if (answer.success || !answer.existingId || answer.duplicateMatch) return answer;
  const { sent } = row;
  const drawn = drawnOf(row);
  const own = ownFieldsOfRow(row, made);
  const refusedOn = refusedOnAValueWritten(answer.errors, sent, sent, new Set([...own, ...drawn]));
  if (refusedOn === undefined) return answer;
  const [first = '', ...rest] = answer.errors;
  const note =
    `Not linked to the record the target names, which may be another one: ${refusedOn} was not ` +
    'written as the source holds it. ' +
    (own.has(refusedOn) ? WITHOUT_THE_FIELD : KEPT_CONTACT_POINTS);
  return { ...answer, existingId: undefined, errors: [`${first} ${note}`, ...rest] };
}

/** What writes a row refused on a value the run anonymized, or the configuration set. */
const WITHOUT_THE_FIELD =
  'To have it written, exclude the field from the object. If the record named is its own copy, ' +
  'made by an earlier run, write the object by upsert, matched on a field written as read.';

/** What becomes of a row refused on an email or a phone the run drew, once it draws none. */
const KEPT_CONTACT_POINTS =
  'With the emails and phone numbers written as read (untick Neutralize emails and phone ' +
  'numbers in the panel, or --keep-contact-points), it is linked to the record that holds its ' +
  'own, or written when none does.';

/** Why a row the rule matched on `own`'s fields is not linked, and what to do. */
function notItsOwnNote(
  own: NotAsRead,
  several: number | undefined,
  keepThem = SYNC_KEEPS_THEM,
): string {
  const names = namedFields(own.fields);
  return (
    (several
      ? `Not linked to one of the ${several} records the rule names, which may be others: `
      : 'Not linked to the record the rule names, which may be another one: ') +
    (own.empty
      ? `the rule matched this one on ${names}, which it holds no value in. `
      : own.checked
        ? `the rule matched this one on ${names}, not written as the source holds it. `
        : `the target did not say which fields the rule matched, and ${names} was not written as ` +
          'the source holds it. ') +
    (own.drawn ? numbersAsRead(keepThem) : `To have it written as a new record, ${RULE_OFF}`)
  );
}

/** Why a row the rule matched to `records` records, on what the source holds, is linked to none. */
function severalNote(records: number): string {
  return (
    `Not linked: the rule matched ${records} records of the target, and nothing says which of ` +
    'them it is. To have it linked, leave one of them in the target, the others merged into it ' +
    `or deleted. To have it written as a new record, ${RULE_OFF}`
  );
}
