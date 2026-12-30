/**
 * The prints of the rows of a run's calls no answer came for (`rowPrints`),
 * kept in a file beside the run's own: written before each REST call that
 * creates records goes, gone once the run ends with every call answered, or
 * once what its calls left is settled.
 *
 * Kept in a file of their own rather than on the call's line of the run's
 * file: that file keeps every line it was given, and is bounded with those of
 * the other runs, so that a run of 200,000 rows would have left three
 * megabytes of prints of rows whose records it names by id already, and
 * pushed older runs out for them. This file holds the prints of the call
 * under way and of those that broke once out, a few kilobytes whatever the
 * size of the run, and is written over at each call.
 *
 * What it holds is said nowhere: not in a result, not on a page, not in a
 * log. A run holds them under a symbol ({@link CALL_PRINTS}), which neither
 * JSON nor a message to a page carries.
 */

import * as z from 'zod';

import { newPrintKey, printsOf, type PrintedRow, type RowPrints } from './rowPrints.js';

/** The end of the name of the file the prints of a run's calls are kept in, beside the run's own. */
export const CALL_PRINTS_SUFFIX = '.prints.json';

/** The prints of one call of a run no answer came for: which it is, by its object and when it went. */
export interface CallPrints extends RowPrints {
  objectApiName: string;
  /** When it went, on the machine's clock, as the run's file dates it. */
  at: string;
}

/**
 * Where a run read back holds the prints of its open calls: a symbol, so that
 * no `--json`, no log and no message to a page carries a key or a print.
 */
export const CALL_PRINTS: unique symbol = Symbol('callPrints');

/** A run read back, with the prints of its open calls when they are kept. */
export interface WithCallPrints {
  [CALL_PRINTS]?: readonly CallPrints[];
}

/**
 * The most calls that broke once out whose prints are kept: a run whose
 * network goes at each call writes the file over at each, with those before.
 * What a later one wrote is told as it was before prints were kept.
 */
export const MOST_BROKEN_CALLS_PRINTED = 100;

/** The most fields the prints of a call are made over: past what an object has. */
const MOST_FIELDS = 1_000;

const name = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/);
const print = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const fileSchema = z.object({
  version: z.literal(1),
  key: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  calls: z.array(
    z.object({
      object: name,
      at: z.string().min(1).max(40),
      fields: z.array(name).min(1).max(MOST_FIELDS),
      shapes: z
        .array(
          z.object({
            of: z.array(z.number().int().nonnegative()).min(1).max(MOST_FIELDS),
            prints: z.array(print).min(1),
          }),
        )
        .min(1),
    }),
  ),
});

/** The text of a file of prints: those of `calls`, all made under one key. */
function textOf(key: string, calls: readonly CallPrints[]): string {
  return JSON.stringify({
    version: 1,
    key,
    calls: calls.map(({ objectApiName, at, fields, shapes }) => ({
      object: objectApiName,
      at,
      fields,
      shapes,
    })),
  });
}

/** The prints a file of them holds; none for one that does not read as one. */
export function readCallPrints(text: string): CallPrints[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const read = fileSchema.safeParse(raw);
  if (!read.success) return [];
  const { key, calls } = read.data;
  return calls
    .filter(({ fields, shapes }) =>
      shapes.every(({ of }) => of.every((place) => place < fields.length)),
    )
    .map(({ object, at, fields, shapes }) => ({ objectApiName: object, at, key, fields, shapes }));
}

/** The prints of one call among `kept`, by its object and its date. */
export function printsOfCall(
  kept: readonly CallPrints[] | undefined,
  call: { objectApiName: string; at: string },
): RowPrints | undefined {
  const found = (kept ?? []).find(
    (one) =>
      one.at === call.at && one.objectApiName.toLowerCase() === call.objectApiName.toLowerCase(),
  );
  return found && { key: found.key, fields: found.fields, shapes: found.shapes };
}

/**
 * The prints of a run's calls as it writes: what its file of them holds
 * before each goes, and once the run ends.
 */
export class CallPrintsOfRun {
  private readonly key = newPrintKey();
  /** The call under way of each object: a run has one of an object at a time. */
  private readonly underWay = new Map<string, CallPrints>();
  /** Those that broke once out, whose answer never came back. */
  private readonly broken: CallPrints[] = [];
  /** Whether a file was asked for since the last went: none is left to take away otherwise. */
  private asked = false;

  /**
   * A call of `rows` of `objectApiName` is about to go, dated `at` in the
   * run's file.
   *
   * @param rows - What it sends; absent, a Bulk API job, read back by its id.
   * @returns What the file must hold before it goes, or undefined to leave it
   *   as it is: what it holds of a call that answered tells nothing, the
   *   calls being found in it by their object and date.
   */
  sending(objectApiName: string, at: string, rows?: readonly PrintedRow[]): string | undefined {
    const object = objectApiName.toLowerCase();
    const made = rows && printsOf(this.key, objectApiName, rows);
    if (!made) {
      this.underWay.delete(object);
      return undefined;
    }
    this.underWay.set(object, { ...made, objectApiName, at });
    this.asked = true;
    return textOf(this.key, [...this.broken, ...this.underWay.values()]);
  }

  /** The call under way of `objectApiName` broke once it was out. */
  broke(objectApiName: string): void {
    const object = objectApiName.toLowerCase();
    const call = this.underWay.get(object);
    this.underWay.delete(object);
    if (call && this.broken.length < MOST_BROKEN_CALLS_PRINTED) this.broken.push(call);
  }

  /** The call under way of `objectApiName` answered: its records are named by their ids. */
  answered(objectApiName: string): void {
    this.underWay.delete(objectApiName.toLowerCase());
  }

  /**
   * Whether the file may go between two calls: none is out, and none broke.
   * Asked once the line of an answer is on the disk, and true once for each
   * file: a run killed there leaves neither its key nor its prints.
   */
  letGo(): boolean {
    if (!this.asked || this.underWay.size > 0 || this.broken.length > 0) return false;
    this.asked = false;
    return true;
  }

  /**
   * The run ended: what its file holds from then on, the calls that broke
   * alone; `'none'` when it is to go; undefined when there is none.
   */
  ended(): string | 'none' | undefined {
    if (!this.asked) return undefined;
    return this.broken.length > 0 ? textOf(this.key, this.broken) : 'none';
  }
}
