/**
 * The records of a clone someone changed while a call of it waited to go
 * again (`core/engine/changedAsItWrote.ts`), in its journal: a line for each
 * time the connection told some, written at once. A run killed since is taken
 * back from its journal alone, and the target says of these nothing but dates
 * within the run and, as often as not, the run's own user.
 */
import * as z from 'zod';

/** The tag of the line that names them. */
const CHANGED_TAG = 'changed';

const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);

/** Such records as a summary, a kept plan or the journal hold them: input from a file. */
export const changedAsItWroteSchema = z.array(idSchema);

const lineSchema = z.tuple([z.literal(CHANGED_TAG), changedAsItWroteSchema]);

/** The line that keeps `ids`. */
export function changedAsItWroteLine(ids: readonly string[]): string {
  return JSON.stringify([CHANGED_TAG, ids]);
}

/** What a line of a journal names of them; nothing for any other line, or one cut as it was written. */
export function changedAsItWroteOf(line: string): string[] | undefined {
  if (!line.startsWith(`["${CHANGED_TAG}"`)) return undefined;
  try {
    const read = lineSchema.safeParse(JSON.parse(line));
    return read.success ? read.data[1] : undefined;
  } catch {
    return undefined;
  }
}
