/**
 * What a resume makes of the records no one may change (`neverChanged.ts`)
 * that the run it carries on had for its own: a run of an earlier version sent
 * every email, kept those the org refused to try again, and took slices of
 * them all. Sent once more, they were refused once more, and three emails were
 * said to be six: refused again, and among those the resume tells apart. None
 * is sent, and each is counted once, among those told apart.
 */

import type { AnonymizationTemplateRule } from '@sandforge/shared';

import type { MaskingProgress } from './MaskingCheckpointStore.js';
import { behindOf } from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import { isNeverChanged, toldApart } from './neverChanged.js';

type Row = Record<string, unknown>;

/** Reads the rows of a statement that names them by Id. */
type RowsById = (soql: string) => Promise<Row[]>;

/** An object, and the rules a masking applies to it. */
interface Ruled {
  objectApiName: string;
  rules: readonly AnonymizationTemplateRule[];
}

/** How many records a statement names by Id. */
const IDS_PER_READ = 200;

const named = (ids: readonly string[]): string =>
  `Id IN (${ids.map((id) => `'${id}'`).join(', ')})`;

/** The statement that reads the rows a resume tries again, by Id: not those no one may change. */
export function toTryAgain(
  { objectApiName, rules }: Ruled,
  fields: string,
  ids: readonly string[],
): string {
  const told = toldApart(objectApiName, rules);
  const some = told ? `${named(ids)} AND ${told.others}` : named(ids);
  return `SELECT ${fields} FROM ${objectApiName} WHERE ${some}`;
}

/** Whether rows kept to be masked, those of a slice's snapshot, may hold one no one may change. */
export function mayHoldSome({ objectApiName, rules }: Ruled): boolean {
  return toldApart(objectApiName, rules) !== undefined;
}

/** Of rows kept to be masked, two hundred at most, those someone may change as the org holds them now. */
export async function onesToWrite(of: Ruled, rows: Row[], read: RowsById): Promise<Row[]> {
  if (rows.length === 0 || !mayHoldSome(of)) return rows;
  const ids = rows.map((row) => String(row.Id));
  const now = new Set((await read(toTryAgain(of, 'Id', ids))).map((row) => String(row.Id)));
  return rows.filter((row) => now.has(String(row.Id)));
}

/**
 * Take off the count of those no one may change the ones the runs before left
 * for want of a copy, which a resume counts, and names, as such.
 */
export async function countedOnce(
  { rules }: Pick<Ruled, 'rules'>,
  { tally, progress }: { tally: MaskingTally; progress: MaskingProgress },
  read: RowsById,
): Promise<void> {
  const { objectApiName, neverChanged = 0 } = tally;
  const told = toldApart(objectApiName, rules);
  const left = (progress.notInSnapshot?.ids ?? []).filter(behindOf(progress));
  if (told === undefined || neverChanged === 0) return;
  let twice = 0;
  for (let i = 0; i < left.length; i += IDS_PER_READ) {
    const some = named(left.slice(i, i + IDS_PER_READ));
    twice += (await read(`SELECT Id FROM ${objectApiName} WHERE ${some} AND ${told.never}`)).length;
  }
  tally.neverChanged = Math.max(0, neverChanged - twice);
}

/** Hold the slices a resume has still to take to the rows someone may change, as those of a new set are. */
export function sliceThoseThatChange(
  set: { objects: Array<{ objectApiName: string; where?: string }> },
  whereOf: (objectApiName: string) => string | undefined,
): void {
  for (const entry of set.objects) {
    const where = isNeverChanged(entry.objectApiName) ? whereOf(entry.objectApiName) : undefined;
    if (where !== undefined) entry.where = where;
  }
}
