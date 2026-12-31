/**
 * Whether a record a rewind is about to give its checkpoint values still holds
 * what the read the rewind acts on found in it.
 *
 * The org signs a parent with the rewind's user as it brings back or deletes a
 * record under it. What others changed is read right before each of those
 * writes (`rewindOthers.ts`), but an edit saved in the moment the org takes to
 * answer is signed over with it, and no date tells of it. Its value does: one
 * the read did not find there, on an org nothing of whose automation runs as
 * the rewind writes, was typed by someone.
 *
 * What the read found is held as sixteen bits a value, never the value: one
 * change in some 65,000 passes for none. They are drawn from the value under
 * the key of the machine, which the plan's folder does not hold: without it,
 * trying values told what a record held.
 */

import { createHmac } from 'node:crypto';
import * as z from 'zod';
import { keyPrintedUnder } from '../forge/machinePrintKey.js';
import type { OrgRow } from './compositeQueries.js';
import { spooledRows } from './orgStreams.js';
import { RecordKeySet } from './spooledRunRecords.js';

/** The bits a flag of a {@link RecordKeySet} holds, less none: a print is never 0. */
const PRINTS = 0xffff;

/** What a value is printed from: an absent one as an empty one, as the org gives both. */
const textOf = (value: unknown): string =>
  value === undefined || value === null || value === '' ? '' : JSON.stringify(value);

/** A value in sixteen bits, drawn under `key`. */
export function printOf(value: unknown, key: string): number {
  const drawn = createHmac('sha256', Buffer.from(key, 'base64url')).update(textOf(value)).digest();
  return (drawn.readUInt32BE(0) % PRINTS) + 1;
}

/** A value in sixteen bits, as the plans of the versions before 1.96.0 hold it: under no key. */
export function printBefore1960(value: unknown): number {
  const text = textOf(value);
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
  }
  return ((hash >>> 0) % PRINTS) + 1;
}

/**
 * What a write to another record changes on its own, no automation in it: the
 * lookups the platform clears and puts back, and the sums of an opportunity's
 * products.
 */
const SUMMED: Readonly<Record<string, readonly string[]>> = {
  Opportunity: ['amount', 'totalopportunityquantity', 'expectedrevenue'],
};

const fieldsSchema = z.looseObject({
  fields: z.array(z.looseObject({ name: z.string(), type: z.string().optional() })).nullish(),
});

/** The fields of an object the platform changes as a rewind writes to others, in lower case. */
export function changedByThePlatform(
  objectApiName: string,
  described: unknown,
): ReadonlySet<string> {
  const read = fieldsSchema.safeParse(described);
  const lookups = (read.success ? (read.data.fields ?? []) : []).flatMap(({ name, type }) =>
    type === 'reference' ? [name.toLowerCase()] : [],
  );
  return new Set([...lookups, ...(SUMMED[objectApiName] ?? [])]);
}

/** The rows of a class file, or none when it holds none: a class nobody fell into has no file. */
async function* rowsOf(file: string): AsyncGenerator<OrgRow> {
  try {
    for await (const row of spooledRows(file)) yield row;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** What a read found in the records of an object it says to give back, by its class file. */
export class ValuesAsRead {
  /** The records whose line says what it found. */
  private readonly said = new RecordKeySet();
  /** Per field, the records it was found differing in; flags: the value's print. */
  private readonly prints = new Map<string, RecordKeySet>();

  /** The records a version before 1.96.0 printed, under no key. */
  private readonly unkeyed = new RecordKeySet();

  /** @param key - What the lines are printed under; without it, those of this version say nothing. */
  private constructor(private readonly key: string | undefined) {}

  /**
   * @param file - The `giveBack` file of the object, each line's `prints`
   *   beside its `fields`; `seen` for those of a version before 1.96.0.
   */
  static async read(file: string): Promise<ValuesAsRead> {
    const values = new ValuesAsRead(keyPrintedUnder());
    for await (const { Id: id, fields, prints, seen } of rowsOf(file)) {
      const found = prints ?? seen;
      if (typeof id !== 'string' || !Array.isArray(fields) || !Array.isArray(found)) continue;
      if (prints === undefined) values.unkeyed.add(id);
      else if (values.key === undefined) continue;
      values.said.add(id);
      for (const [place, field] of fields.entries()) {
        const print: unknown = found[place];
        if (typeof field !== 'string' || typeof print !== 'number') continue;
        let held = values.prints.get(field);
        if (!held) values.prints.set(field, (held = new RecordKeySet()));
        held.add(id, print);
      }
    }
    return values;
  }

  /**
   * Whether one of `fields`, which `now` holds other values of than the
   * checkpoint, holds another than that read found: one it did not find
   * differing held the checkpoint's. False of a record its lines do not say.
   */
  changed(id: string, fields: readonly string[], now: Readonly<Record<string, unknown>>): boolean {
    if (!this.said.has(id)) return false;
    const { key } = this;
    const print = (value: unknown): number =>
      key === undefined || this.unkeyed.has(id) ? printBefore1960(value) : printOf(value, key);
    return fields.some((field) => (this.prints.get(field)?.flagsOf(id) ?? 0) !== print(now[field]));
  }
}
