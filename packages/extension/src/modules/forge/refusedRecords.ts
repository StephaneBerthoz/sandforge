/**
 * Which records a sweep names and will not be asked to take: what came late,
 * or is tied to nothing of the run, once its box or its option is refused.
 * The refusal asks a person to delete by hand what of them is the run's, and
 * a count per object with three names, or none, gave nothing to look them up
 * by: a clone's eight late tasks had no way out of the card.
 */

import type { ForgeSweepListing, ForgeSweepRefusedRecords } from '@sandforge/shared';

/** What this reads of a record a sweep found: `ForgeRunSweep.ts` holds more of it. */
interface FoundRow {
  id: string;
  name?: string;
  class: string;
  /** Set of one that holds the values of a row of a call no answer came for. */
  alike?: true;
}

/** The records of one class per object, an object with none of it left out. */
function ofClass(
  rows: ReadonlyMap<string, readonly FoundRow[]>,
  name: 'late' | 'untied',
): ForgeSweepRefusedRecords[] {
  return [...rows].flatMap(([objectApiName, found]) => {
    const records = found
      .filter((row) => row.class === name)
      .map(({ id, name: called, alike }) => ({
        id,
        ...(called !== undefined ? { name: called } : {}),
        ...(alike ? { alike } : {}),
      }));
    return records.length > 0 ? [{ objectApiName, records }] : [];
  });
}

/**
 * The records a list keeps with no way to ask for them, by Id and name:
 * nothing for a class the sweep can be asked to take, which it deletes itself.
 */
export function refusedRecordsOf(
  listing: Pick<ForgeSweepListing, 'lateRefusal' | 'untied'>,
  rows: ReadonlyMap<string, readonly FoundRow[]>,
): Pick<ForgeSweepListing, 'refusedRecords'> {
  const late = listing.lateRefusal === undefined ? [] : ofClass(rows, 'late');
  const untied = listing.untied?.refusal === undefined ? [] : ofClass(rows, 'untied');
  if (late.length + untied.length === 0) return {};
  return {
    refusedRecords: {
      ...(late.length > 0 ? { late } : {}),
      ...(untied.length > 0 ? { untied } : {}),
    },
  };
}
