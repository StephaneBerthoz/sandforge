/**
 * The rows of a Sync the target refused for a phone number it holds unique,
 * when that number is of the range kept for fiction and the source held it.
 *
 * A sandbox a run before filled holds such numbers, which a Sync from it
 * writes as read; the range holds 10 000 of them, so the record of the target
 * that holds one may be another person's. The row was linked to it, and its
 * children went under a stranger's record. It is linked when that record
 * carries its name (`fictionalNumberLink.ts`), as a duplicate rule's match on
 * the number alone is (`ruledRowLink`), and refused otherwise.
 */

import { NamesHeld, fictionalNumberNote } from '../forge/fictionalNumberLink.js';
import type { WriterCalls } from './BulkDataWriter.js';
import type { OperationOutcome } from './DataSync.js';
import { onAFictionalNumber, ruledRowLink, type RuledSyncRow } from './ruledRowLink.js';

/** What has a row whose number another person shares written. */
const ITS_OWN_NUMBER =
  'To have it written, give it another number in the source, or exclude the field from the object.';

/** What {@link linkedByTheirNumber} reads beside the outcomes. */
export interface NumbersRefused {
  objectApiName: string;
  /** The row of an outcome, by its place among them: asked of a refused one alone. */
  rowOf: (index: number) => RuledSyncRow;
  /** Asks the target. */
  query: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  /** What has a row whose number another person shares written; absent, what a Sync offers. */
  wayOut?: string;
}

/**
 * The outcomes of a call as the write takes them: each row refused on such a
 * number alone linked still, or no longer, its refusal saying why and what to
 * do. A request for the rows of a call, none when none is refused so. Never
 * throws: a name the target does not give links no row.
 */
export async function linkedByTheirNumber(
  outcomes: readonly OperationOutcome[],
  { objectApiName, rowOf, query, wayOut = ITS_OWN_NUMBER }: NumbersRefused,
): Promise<OperationOutcome[]> {
  const refused = outcomes.map((outcome, index) =>
    outcome.success || !outcome.existingId || outcome.duplicateMatch
      ? undefined
      : onAFictionalNumber(rowOf(index), outcome),
  );
  const numbers = refused.flatMap((number) => number ?? []);
  if (numbers.length === 0) return [...outcomes];
  const names = new NamesHeld(query);
  await names.read(objectApiName, numbers);
  return outcomes.map((outcome, index) => {
    const number = refused[index];
    const verdict = number ? names.verdict(number.id, number.row) : 'same';
    if (!number || verdict === 'same') return outcome;
    const [first = '', ...rest] = outcome.errors;
    const note = `${fictionalNumberNote(number.fields, verdict)} ${wayOut}`;
    return { ...outcome, existingId: undefined, errors: [`${first} ${note}`, ...rest] };
  });
}

/**
 * What links the refused rows of one write to the records the target names,
 * the name of a record named on such a number read before the link is made.
 *
 * @param rowAt - The row at a place among the write's records.
 * @param wayOut - As {@link NumbersRefused}'s.
 */
export function rowLinksOf(
  objectApiName: string,
  rowAt: (at: number) => RuledSyncRow,
  wayOut?: string,
): Required<Pick<WriterCalls, 'linksTaken' | 'readNamed' | 'ruledAlone'>> {
  /** The names read for a row a rule refused on its own, by its place. */
  const names = new Map<number, NamesHeld>();
  return {
    linksTaken: (at, outcomes, query) =>
      linkedByTheirNumber(outcomes, {
        objectApiName,
        rowOf: (index) => rowAt(at[index]),
        query,
        ...(wayOut !== undefined ? { wayOut } : {}),
      }),
    readNamed: async (at, answer, query) => {
      const number = onAFictionalNumber(rowAt(at), answer);
      if (!number) return;
      const held = new NamesHeld(query);
      await held.read(objectApiName, [number]);
      names.set(at, held);
    },
    ruledAlone: (at, answer) => ruledRowLink(rowAt(at), answer, names.get(at)),
  };
}
