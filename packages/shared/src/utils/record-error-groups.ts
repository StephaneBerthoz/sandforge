/**
 * The refusals of a run's records, grouped by what refused them: the status
 * code and the fields it named, with how many records each refused and the
 * first one's words as its example.
 *
 * A results page showed one line per refused record, up to a thousand per
 * object, in the platform's words as they came: fifty identical
 * STANDARD_PRICE_NOT_DEFINED lines read as fifty problems, and the one line
 * that differed was lost among them. Grouped, a run refused for one reason
 * reads as one line with its count.
 *
 * Reads the forms SandForge's writers hand on: `STATUS_CODE: message [Field,
 * Other]` (`formatSaveError`, the REST path, several errors of one record
 * joined by "; "), a Bulk API job's `STATUS_CODE:message:Field Other --`, and
 * a text with no code at all, such as a batch lost after its retries, which is
 * grouped by its words.
 */

import { hintVariantOf } from './error-hints.js';

/** One reason a run's records were refused. */
export interface RecordErrorGroup {
  /** The status code the refusals carry, or null for a text that names none. */
  code: string | null;
  /** The fields the refusals named, as the first of them named them. */
  fields: string[];
  /** How many of the refusals listed fall in the group. */
  count: number;
  /** The first refusal of the group, as the org worded it. */
  example: string;
}

/** The rows of one object the org refused of a run: how many, and why. */
export interface RefusedRows {
  objectApiName: string;
  /** All of them, those of a reason `groups` leaves out included. */
  records: number;
  groups: RecordErrorGroup[];
}

/** What one refusal says: its code, its message and the fields it named. */
export interface ParsedRecordError {
  code: string | null;
  message: string;
  fields: string[];
}

/** A Bulk API job's `sf__Error`: code, message, then the fields before the closing dashes. */
const BULK_ERROR = /^([A-Z][A-Z0-9_]*):([\s\S]*):([A-Za-z0-9_]+(?: [A-Za-z0-9_]+)*)? ?--$/;

/** `STATUS_CODE: message`, the fields after it in brackets when it named any. */
const CODED_ERROR = /^([A-Z][A-Z0-9_]*):\s*([\s\S]*)$/;

/**
 * The fields listed at the end of a message, as `[Name, StageName]`. The space
 * before the bracket is trimmed off the message after the match: a leading
 * `\s*` is tried again from every space of a run, and a message holding
 * 20,000 spaces took 205 ms to read, a hundred thousand nearly seven seconds.
 */
const TRAILING_FIELDS = /\[([A-Za-z0-9_]+(?:,\s*[A-Za-z0-9_]+)*)\]\s*$/;

/** Where one error of a record ends and the next begins, in the REST path's text. */
const NEXT_ERROR = /; (?=[A-Z][A-Z0-9_]*: )/;

/**
 * What one refusal says. A record refused for several reasons is read by its
 * first: that is the reason the org gave first, and the one the group is of.
 */
export function parseRecordError(text: string): ParsedRecordError {
  const trimmed = text.trim();
  const bulk = BULK_ERROR.exec(trimmed);
  if (bulk) {
    return {
      code: bulk[1],
      message: bulk[2],
      fields: bulk[3] === undefined ? [] : bulk[3].split(' '),
    };
  }
  const first = trimmed.split(NEXT_ERROR)[0];
  const coded = CODED_ERROR.exec(first);
  if (!coded) return { code: null, message: trimmed, fields: [] };
  const message = coded[2];
  const listed = TRAILING_FIELDS.exec(message);
  return {
    code: coded[1],
    message: listed ? message.slice(0, listed.index).trimEnd() : message,
    fields: listed ? listed[1].split(',').map((field) => field.trim()) : [],
  };
}

/** The group a refusal is of, by what tells it from the others, with the code and the fields it says. */
function groupOf(error: string): { key: string } & Pick<RecordErrorGroup, 'code' | 'fields'> {
  const { code, fields, message } = parseRecordError(error);
  return {
    key:
      code === null
        ? `text:${message}`
        : `code:${code}:${[...fields].sort().join(',')}:${hintVariantOf(code, error.trim()) ?? ''}`,
    code,
    fields,
  };
}

/**
 * The refusals of a run grouped by code and fields, the group of the most
 * refusals first; two of as many in the order their first refusal came. A
 * code the error catalogue explains apart by its message is grouped apart by
 * it too: a trigger's refusal for a lock its update met, and one for the
 * trigger failing, came as one group, under the hint of whichever came first.
 */
export function groupRecordErrors(errors: readonly string[]): RecordErrorGroup[] {
  const tally = new RecordErrorTally(Number.POSITIVE_INFINITY);
  for (const error of errors) tally.add(error);
  return tally.groups();
}

/**
 * The same groups, counted as the refusals come: a run of 200,000 rows keeps
 * one example of each reason, and no other. Past `most` reasons a refusal of
 * a new one is counted by the run alone, not here.
 */
export class RecordErrorTally {
  private readonly byKey = new Map<string, RecordErrorGroup>();

  constructor(private readonly most: number) {}

  add(error: string): void {
    const { key, code, fields } = groupOf(error);
    const group = this.byKey.get(key);
    if (group) group.count++;
    else if (this.byKey.size < this.most) {
      this.byKey.set(key, { code, fields, count: 1, example: error });
    }
  }

  groups(): RecordErrorGroup[] {
    // Array.prototype.sort is stable: groups of equal counts keep their order.
    return [...this.byKey.values()].sort((a, b) => b.count - a.count);
  }
}
