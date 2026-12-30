/**
 * The saves of a call no answer came for, among the records of its time.
 *
 * A call is one save, its records dated together. One that comes to several
 * sends makes one save each time it goes: an upsert asking for no post, which
 * goes on with the rows refused over a field they empty, then through REST
 * with those XML does not carry. Read as one send, the groups of records
 * stood against each other, and what the run had made was left as anyone's.
 */

import { SAME_SAVE_MS, TIE_LEAD_MS } from './sweepTies.js';

/** Records in the groups they were created in: each within {@link SAME_SAVE_MS} of the first of its group. */
export function savesOf<T extends { created: number }>(records: readonly T[]): T[][] {
  const saves: T[][] = [];
  for (const record of [...records].sort((a, b) => a.created - b.created)) {
    const save = saves.at(-1);
    if (save && record.created - save[0].created <= SAME_SAVE_MS) save.push(record);
    else saves.push([record]);
  }
  return saves;
}

/** Whether the `nth` of `sends` is the last that went before `save`. */
export function ofSend(
  save: ReadonlyArray<{ created: number }>,
  sends: readonly number[],
  nth: number,
): boolean {
  const since = (sent: number | undefined): boolean =>
    sent !== undefined && save[0].created >= sent - TIE_LEAD_MS;
  return since(sends[nth]) && !since(sends[nth + 1]);
}

/**
 * Of `saves`, those of several records that a call made, `sends` being when
 * each of its sends went, by the org's clock: one at most for each, begun once
 * it went and before the next, which goes when it is answered. Undefined when
 * there are more: one is not the call's then, and nothing says which.
 */
export function savesTogether<T extends { created: number }>(
  saves: ReadonlyArray<T[]>,
  sends: readonly number[] = [],
): T[][] | undefined {
  const together = saves.filter((save) => save.length > 1);
  if (together.length <= 1) return together;
  // Each to the first send left that may have made it: one that created
  // nothing is passed over.
  let nth = 0;
  for (const [{ created }] of together) {
    const mayBeOf = (sent: number, at: number): boolean =>
      created >= sent - TIE_LEAD_MS && !(created > sends[at + 1] + TIE_LEAD_MS);
    while (nth < sends.length && !mayBeOf(sends[nth], nth)) nth++;
    if (nth === sends.length) return undefined;
    nth++;
  }
  return together;
}
