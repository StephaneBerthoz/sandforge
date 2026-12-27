/**
 * A row the target refused as a duplicate on a phone number of the range kept
 * for fiction, which its source already held: whether the record the refusal
 * names is the row's own.
 *
 * A sandbox a run before filled holds the fictional numbers that run drew, and
 * a run copying from it keeps them (`ContactPointNeutralizer`), so they go in
 * as read. The range holds 10 000 of them: the record the target holds under
 * one may be another person's, given the same number by another run. Linked by
 * the number alone, the row's children went under a stranger's record. The
 * number is not taken for one the run drew either, which would refuse, on a
 * second clone, every row the first had copied: the name of the record named
 * is read, and the row is linked when it is the row's own. Of two clones that
 * both replace the name, each with one of its own, nothing tells it: the row
 * is refused, and says so.
 *
 * A run that anonymizes names every phone field among those it writes itself,
 * and keeps such a number in it: read as a value of the run's own, the row was
 * refused for a field "the run anonymizes or cuts", though the number went as
 * read, and nothing said what would have it written ({@link ownValuesOf}).
 */

import type { MatchedField } from '../../core/common/ruleMatchedFields.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { REDACTED_VALUE_TOKEN } from '../dataops/textRedaction.js';
import { namedFields } from './refusalWaysOut.js';
import { isFictionalNumber } from './stages/ContactPointNeutralizer.js';
import { uniqueFieldsNamed } from './uniqueRefusal.js';

type Row = Readonly<Record<string, unknown>>;

/** A refused row, as the run sent it and as it read it. */
export interface RowOfANumber {
  /** The row as sent. */
  payload: Row;
  /** The row as read and cleaned, under the names it goes by. */
  read: Row;
  /** The record as the source holds it. */
  source?: Row;
}

/** What a refusal says of the fields it is on. */
export interface RefusalRead {
  /** The row's errors, as the writers format them. */
  errors: readonly string[];
  /** The fields a duplicate rule matched the row on, when a rule refused it and they are known. */
  matchedOn?: readonly MatchedField[];
  /** The fields whose value the run wrote itself, a number it drew included. */
  own?: ReadonlySet<string>;
}

/** Whether a value is absent, null or an empty text. */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** What a row holds in a field a rule names in a case of its own. */
function heldIn(row: Row, name: string): unknown {
  if (name in row) return row[name];
  const key = Object.keys(row).find((field) => field.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : row[key];
}

/**
 * The fields the target refused a row on, when each holds, as read, a number
 * kept for fiction: a rule that also matched a name, or a refusal that names
 * another field, says more than the number does. Undefined otherwise, and
 * when the refusal says no field the row holds.
 */
export function fictionalNumbersNamed(
  { errors, matchedOn, own = new Set() }: RefusalRead,
  { payload }: Pick<RowOfANumber, 'payload'>,
): string[] | undefined {
  const named = matchedOn
    ? matchedOn.filter(({ compared }) => compared !== 'other').map(({ name }) => name)
    : uniqueFieldsNamed(errors, Object.keys(payload));
  const read = named.filter((field) => !own.has(field) && !isEmpty(heldIn(payload, field)));
  const numbers = read.filter((field) => {
    const value = heldIn(payload, field);
    return typeof value === 'string' && isFictionalNumber(value);
  });
  return numbers.length > 0 && numbers.length === read.length ? numbers : undefined;
}

/**
 * Whether a row went with the number kept for fiction its source held in
 * `field`: not one the run drew on it (`drawn`), nor one a value of another
 * kind became.
 */
export function numberKeptAsRead(
  field: string,
  { payload, read }: Pick<RowOfANumber, 'payload' | 'read'>,
  drawn?: Iterable<string>,
): boolean {
  const value = payload[field];
  if (typeof value !== 'string' || value !== read[field] || !isFictionalNumber(value)) return false;
  return ![...(drawn ?? [])].includes(field);
}

/**
 * Of the fields the run writes itself (`written`), those whose value on a row
 * is its own, whatever the value: all but one that went with the number kept
 * for fiction the source held, which the name decides.
 */
export function ownValuesOf(
  written: ReadonlySet<string> | undefined,
  row: Pick<RowOfANumber, 'payload' | 'read'>,
  drawn?: Iterable<string>,
): ReadonlySet<string> {
  return new Set([...(written ?? [])].filter((field) => !numberKeptAsRead(field, row, drawn)));
}

/** The two fields a person's name is written in, whose `Name` no one writes. */
const PERSON_NAME = ['FirstName', 'LastName'] as const;

/** The fields a row's name is written in: a person's two, or `Name`; none for one named by a number. */
function nameFieldsOf({ payload, read }: RowOfANumber): readonly string[] {
  const holds = (field: string): boolean => !isEmpty(payload[field]) || !isEmpty(read[field]);
  if (holds('LastName')) return PERSON_NAME;
  return holds('Name') ? ['Name'] : [];
}

/** Two values of a name alike: the platform trims them, and their case tells no one apart. */
function nameKey(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** Whether a value of a name says who someone is: `[REDACTED]`, or a mask with no letter left, is anyone's. */
function namesSomeone(value: unknown): boolean {
  const key = nameKey(value);
  return key !== nameKey(REDACTED_VALUE_TOKEN) && /[\p{L}\p{N}]/u.test(key);
}

/**
 * Whether the run writes a field of the row's name with another value than
 * the one read, a pseudonym most often: drawn anew by each run, it is not
 * what an earlier one gave the same person. One cut to its field still begins
 * the name read.
 */
function replacesTheName({ payload, read }: RowOfANumber, fields: readonly string[]): boolean {
  return fields.some(
    (field) =>
      !isEmpty(payload[field]) && !nameKey(read[field]).startsWith(nameKey(payload[field])),
  );
}

/** Whether the run writes another name on a row than the one read: no copy of it can be told by its name. */
export function nameReplaced(row: RowOfANumber): boolean {
  return replacesTheName(row, nameFieldsOf(row));
}

/**
 * How a record named compares with the row: its own, or why nothing says so,
 * `replaced` when the run writes another name on the row than the one read,
 * and the record carries neither.
 */
export type NameVerdict = 'same' | 'other' | 'replaced' | 'nameless' | { unread: string };

/**
 * The names of the records refusals named, read from the target: a request
 * for the rows of a call, and none for a run no refusal of which is on a
 * fictional number.
 */
export class NamesHeld {
  /** The records read, by id, each with the name fields asked. */
  private readonly held = new Map<string, Row>();
  /** Why the last read of a record's name failed, by its id. */
  private readonly unread = new Map<string, string>();
  /** The records whose name was asked for, by id. */
  private readonly asked = new Set<string>();

  /** @param query - Asks the target; absent, no name can be read and no row is linked. */
  constructor(private readonly query?: (soql: string) => Promise<readonly Row[]>) {}

  /** Read the names of the records the refusals of `rows` name. Never throws: see {@link verdict}. */
  async read(
    objectApiName: string,
    rows: readonly { id: string; row: RowOfANumber }[],
  ): Promise<void> {
    const byFields = new Map<string, Set<string>>();
    for (const { id, row } of rows) {
      const fields = nameFieldsOf(row).join(', ');
      if (fields === '' || this.held.has(id)) continue;
      this.asked.add(id);
      byFields.set(fields, (byFields.get(fields) ?? new Set()).add(id));
    }
    for (const [fields, ids] of byFields) {
      for (const list of idLists([...ids])) {
        try {
          if (!this.query) throw new Error('nothing reads the target here');
          const object = assertSoqlIdentifier(objectApiName);
          const found = await this.query(
            `SELECT Id, ${fields} FROM ${object} WHERE Id IN (${list})`,
          );
          for (const record of found) {
            if (typeof record['Id'] === 'string') this.held.set(record['Id'], record);
          }
        } catch (err) {
          const why = extractErrorMessage(err);
          for (const id of ids) if (!this.held.has(id)) this.unread.set(id, why);
        }
      }
    }
  }

  /**
   * Whether the record `id` carries the name of the row: the one it was sent
   * with, or the one it was read with, which a run that did not anonymize
   * gave its copy. A record the read did not find is not the row's.
   */
  verdict(id: string, row: RowOfANumber): NameVerdict {
    const fields = nameFieldsOf(row);
    const versions = [row.payload, row.read, ...(row.source ? [row.source] : [])].filter(
      (version) => fields.some((field) => namesSomeone(version[field])),
    );
    if (versions.length === 0) return 'nameless';
    const record = this.held.get(id);
    if (!record && (this.unread.has(id) || !this.asked.has(id))) {
      return { unread: this.unread.get(id) ?? 'it was not asked for' };
    }
    const same =
      record !== undefined &&
      versions.some((version) =>
        fields.every((field) => nameKey(version[field]) === nameKey(record[field])),
      );
    if (same) return 'same';
    return replacesTheName(row, fields) ? 'replaced' : 'other';
  }
}

/** Why a row refused on `fields` is not linked to the record the target names. */
export function fictionalNumberNote(
  fields: readonly string[],
  verdict: Exclude<NameVerdict, 'same'>,
): string {
  const held =
    verdict === 'other'
      ? "that record does not carry this one's name"
      : verdict === 'replaced'
        ? "this run replaces this one's name, so nothing tells whether that record is its copy"
        : verdict === 'nameless'
          ? 'this one was written with no name to tell them apart by'
          : `the name of that record could not be read (${verdict.unread})`;
  return (
    `Not linked to the record the target names: ${namedFields(fields)} ` +
    `${fields.length === 1 ? 'holds a phone number' : 'hold phone numbers'} of the range kept for ` +
    `fiction, which two people may share, and ${held}.`
  );
}
