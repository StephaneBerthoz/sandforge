/**
 * Which records a sweep found are those of a call the run never had the
 * answer of, told by the values the call sent.
 *
 * What the run's user created in the window of such a call is the call's or
 * a person's, and nothing tied it to the run: an account, a lead, a contact
 * of a first call hangs from no record of it. A run that keeps the prints of
 * the rows it sends (`core/common/rowPrints.ts`) says more: a record that
 * holds the values of one of them, all of them.
 *
 * Holding them is not enough to delete it. Told that its import of one row
 * had failed, a person types that row in by hand, in the same ten minutes, as
 * the same user: the record holds the row's values, and is that person's. So
 * a record is the call's only when all of this holds, and stays with what the
 * call or a person made otherwise:
 *
 * - the org can no longer be running the call, by its own clock;
 * - the run's user created it, between when the call went and the longest a
 *   call runs, and nobody changed it since its own save;
 * - its values give the print of one row of the call, over at least one text
 *   a person writes: a record type, a status and a tick are the values of
 *   many records;
 * - that print is of one row of the run's open calls, and of no other record
 *   found: two rows alike, or a row there twice, prove neither;
 * - it was created with another such record of the same call, within
 *   {@link SAME_SAVE_MS}. A call is one save, all its records dated together;
 *   records typed by hand come one at a time, seconds apart at the least;
 * - no other group of records so created holds other rows of the call: a
 *   file loaded again by another tool goes in the batches of that tool. A call
 *   that went several times makes one each time (`callSaves.ts`);
 * - and no other run of this machine whose records are not all named may have
 *   written that object as the org made the record (`runsBesideCalls.ts`): the
 *   same page imported again, from another window or a terminal, leaves the
 *   same values, in one save too. Those of a run that names its records are
 *   left out by their Ids before this reads any.
 *
 * What is left holding a row's values without that proof is said apart
 * ({@link CallRows.alike}): the person who looks at it has that to go by.
 *
 * What this cannot tell apart: the rows of the call, written again in one
 * save by another tool, another machine or a CI, as the same user, in the
 * same ten minutes, while the call itself wrote nothing. What a sweep would
 * delete is counted and named before it does.
 */

import type { ForgeRunBeside } from '@sandforge/shared';
import { readRecordsById } from '../dataops/RecordRemoval.js';
import type { DescribedObject } from '../dataops/DataQualityScanner.js';
import type { RemovalOrg } from './ForgeRunRemoval.js';
import {
  fieldsOfShape,
  printOfRecord,
  type PrintedShape,
  type RowPrints,
} from '../../core/common/rowPrints.js';
import { savesOf, savesTogether } from './callSaves.js';
import { madeSpan, runsThatMayHaveWritten, type OtherRun } from './runsBesideCalls.js';
import { SAME_SAVE_MS, TIE_LEAD_MS } from './sweepTies.js';

/** A call no answer came for, with the prints of its rows, on the org's clock. */
export interface PrintedCall {
  objectApiName: string;
  prints: RowPrints;
  /** When it went, the first time of several, and when the org can no longer be running it, in epoch milliseconds. */
  went: number;
  ended: number;
  /** When each of its sends went, of a call that went several times. */
  sends?: readonly number[];
  /** How far the org's clock stood ahead of this machine's as it went, which dates some of `beside`. */
  ahead?: number;
  /**
   * The other runs of this machine that may have written its object
   * meanwhile, whose records nothing names (`runsBesideCalls.ts`): a record
   * one of them may have made is not told to be the call's.
   */
  beside?: readonly OtherRun[];
}

/** A record found, as far as its being a call's is told. */
export interface CallCandidate {
  id: string;
  created: number;
  modified: number;
}

/** A field of an object, as its describe says it. */
export interface PrintableField {
  name: string;
  type: string;
  calculated?: boolean;
  autoNumber?: boolean;
}

/** What the calls of one object explain of the records found of it, by id. */
export interface CallRows {
  /** The records of the calls: they go with the run. */
  ofCall: Set<string>;
  /** Those that hold the values of a row a call sent, with nothing to say who wrote them. */
  alike: Set<string>;
  /** Of those, the ones another run may have made, of those beside the call they match, with these runs. */
  beside: Map<string, readonly ForgeRunBeside[]>;
}

/** Nothing told of any record. */
const noneTold = (): CallRows => ({ ofCall: new Set(), alike: new Set(), beside: new Map() });

/** The types of the fields that hold a text a person writes. */
const WRITTEN_TEXT: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'combobox',
]);

/**
 * The fields to read of the records found for their prints to be compared
 * with those of `calls`: those of the shapes that can be, by the names the
 * describe gives them. Empty when none can.
 */
export function fieldsToCompare(
  calls: readonly PrintedCall[],
  fields: readonly PrintableField[],
): string[] {
  const read = new Set<string>();
  for (const call of calls) {
    for (const { names } of comparableShapes(call.prints, fields)) {
      for (const { described } of names) read.add(described);
    }
  }
  return [...read].sort();
}

/** A shape whose print a record read back can give: each field as the call named it, and as the org does. */
interface ComparableShape {
  shape: PrintedShape;
  names: Array<{ sent: string; described: string }>;
}

/**
 * The shapes of a call whose fields the org lets be read back as they were
 * sent, and one at least of which holds a text a person writes: the fields
 * the most first, which say the most of a record. An encrypted field is read
 * masked, and what a formula or a counter fills is not what was sent.
 */
function comparableShapes(prints: RowPrints, fields: readonly PrintableField[]): ComparableShape[] {
  const byName = new Map(fields.map((field) => [field.name.toLowerCase(), field]));
  return prints.shapes
    .flatMap((shape): ComparableShape[] => {
      let text = false;
      const names: ComparableShape['names'] = [];
      for (const sent of fieldsOfShape(prints, shape)) {
        const field = byName.get(sent.toLowerCase());
        if (!field || field.calculated || field.autoNumber || field.type === 'encryptedstring') {
          return [];
        }
        if (WRITTEN_TEXT.has(field.type)) text = true;
        names.push({ sent, described: field.name });
      }
      return text ? [{ shape, names }] : [];
    })
    .sort((a, b) => b.names.length - a.names.length);
}

/** The runs beside `call` that may have made a record of its time: none that began since. */
function runsThatMayHaveMade(
  { objectApiName, went, ended, ahead = 0, beside = [] }: PrintedCall,
  { created }: CallCandidate,
): ForgeRunBeside[] {
  const during = { from: went, to: ended };
  return runsThatMayHaveWritten(beside, objectApiName, madeSpan(created, ahead, during));
}

/** A record found that holds the values of a row of a call. */
interface Match {
  candidate: CallCandidate;
  call: number;
  print: string;
}

/**
 * Which of `candidates`, records of one object the run's user created, are
 * those of `calls` of that object: see the module's comment.
 *
 * @param values - The values read back of a record, by the first fifteen
 *   characters of its id: those of {@link fieldsToCompare}. A record it holds none for is left as it is.
 * @param readAt - When the org was read, on its own clock, in epoch
 *   milliseconds: nothing is told of a call it may still have been running.
 */
export function callRowsAmong(
  calls: readonly PrintedCall[],
  candidates: readonly CallCandidate[],
  values: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  fields: readonly PrintableField[],
  readAt: number,
): CallRows {
  const found = noneTold();
  const over = calls.filter((call) => readAt >= call.ended);
  if (over.length === 0) return found;

  // How many rows of the open calls, those still running included, give each print.
  const rows = new Map<string, number>();
  for (const { prints } of calls) {
    for (const shape of prints.shapes) {
      for (const print of shape.prints) rows.set(print, (rows.get(print) ?? 0) + 1);
    }
  }

  const matches: Match[] = [];
  const records = new Map<string, number>();
  const shapesOf = over.map((call) => ({
    call,
    shapes: comparableShapes(call.prints, fields).map((one) => ({
      ...one,
      prints: new Set(one.shape.prints),
    })),
  }));
  for (const candidate of candidates) {
    const read = values.get(candidate.id.slice(0, 15));
    if (!read) continue;
    const match = shapesOf
      .map(({ call, shapes }, at) => {
        if (candidate.created < call.went - TIE_LEAD_MS || candidate.created > call.ended) {
          return undefined;
        }
        for (const { names, prints } of shapes) {
          const print = printOfRecord(
            call.prints.key,
            call.objectApiName,
            Object.fromEntries(names.map(({ sent, described }) => [sent, read[described]])),
            names.map(({ sent }) => sent),
          );
          if (print !== undefined && prints.has(print)) return { candidate, call: at, print };
        }
        return undefined;
      })
      .find((one) => one !== undefined);
    if (!match) continue;
    found.alike.add(candidate.id);
    const runs = runsThatMayHaveMade(over[match.call], candidate);
    if (runs.length > 0) found.beside.set(candidate.id, runs);
    records.set(match.print, (records.get(match.print) ?? 0) + 1);
    matches.push(match);
  }

  for (const [call, { sends }] of over.entries()) {
    // One row, one record: a row sent twice, or there twice, proves neither.
    const proven = matches.filter(
      (match) =>
        match.call === call &&
        rows.get(match.print) === 1 &&
        records.get(match.print) === 1 &&
        match.candidate.modified <= match.candidate.created + SAME_SAVE_MS,
    );
    const together = savesTogether(savesOf(proven.map(({ candidate }) => candidate)), sends) ?? [];
    for (const { id } of together.flat()) {
      if (found.beside.has(id)) continue;
      found.ofCall.add(id);
      found.alike.delete(id);
    }
  }
  return found;
}

/** The most records one object's prints are compared with: a call holds 200 rows at most. */
const MOST_COMPARED = 5_000;

/**
 * {@link callRowsAmong} of the records of one object a sweep found, their
 * values read by id once the org can no longer be running the call. Nothing
 * is told when they cannot be read, or are more than {@link MOST_COMPARED}:
 * they are then listed as what the call or a person made.
 *
 * @param calls - The calls of the run no answer came for, of any object.
 * @param candidates - The records of `described` the run's user created.
 */
export async function rowsOfCalls(
  org: Pick<RemovalOrg, 'query'>,
  calls: readonly PrintedCall[],
  described: DescribedObject,
  candidates: readonly CallCandidate[],
  readAt: number,
): Promise<CallRows> {
  const none = noneTold();
  const ofObject = calls.filter(
    (call) => call.objectApiName.toLowerCase() === described.name.toLowerCase(),
  );
  const over = ofObject.filter((call) => readAt >= call.ended);
  const within = candidates.filter(({ created }) =>
    over.some((call) => created >= call.went - TIE_LEAD_MS && created <= call.ended),
  );
  if (within.length === 0 || within.length > MOST_COMPARED) return none;
  const fields = described.fields as readonly PrintableField[];
  const compared = fieldsToCompare(over, fields);
  if (compared.length === 0) return none;
  let read: Array<Record<string, unknown>>;
  try {
    read = await readRecordsById(
      org,
      described.name,
      compared,
      within.map(({ id }) => id),
    );
  } catch {
    return none;
  }
  const values = new Map(
    read.flatMap((row): Array<[string, Record<string, unknown>]> =>
      typeof row.Id === 'string' ? [[row.Id.slice(0, 15), row]] : [],
    ),
  );
  return callRowsAmong(ofObject, within, values, fields, readAt);
}
