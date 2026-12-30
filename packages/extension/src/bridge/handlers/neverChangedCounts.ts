/**
 * The records a masking is asked for that Salesforce lets no one change
 * (`neverChanged.ts`), counted apart from those it masks: for its preview, for
 * its run before the first write, and for a pipeline's simulation of it.
 */

import { neverChangedOfObject, type RuledBy } from '../../modules/dataops/maskedRows.js';
import type { MaskingTally } from '../../modules/dataops/maskingTally.js';
import {
  neverChangedRefusal,
  RECORDS_NEVER_CHANGED,
  type SaidWhere,
} from '../../modules/dataops/neverChangedWords.js';

/** What a masking is asked for, as its payload names it. */
interface Asked {
  objects?: readonly string[];
  where?: string;
}

/** An object as it was counted: null where the org would not say. */
interface Counted {
  objectApiName: string;
  count: number | null;
  neverChanged?: number;
}

/** An object of a run as its tally counts it. */
export function countedOf({ tally }: { tally: MaskingTally }): Counted {
  const { objectApiName, total, neverChanged = 0 } = tally;
  return { objectApiName, count: total, neverChanged };
}

/** Where a masking says what can be done, and the alias the lines of a command name the org by. */
export function saidWhereOf(
  voice: string | undefined,
  onCommandLine: boolean,
  orgId: string,
): SaidWhere {
  return { onPage: voice === 'page', ...(onCommandLine ? { alias: orgId } : {}) };
}

/**
 * How many records of an object under the filter no one may change; nothing
 * where the object has none, or none known apart.
 *
 * @param count - Counts the records of the object under a condition.
 */
export async function countNeverChanged(
  asked: Asked,
  template: RuledBy,
  objectName: string,
  count: (where: string) => Promise<number>,
): Promise<{ neverChanged?: number }> {
  const where = neverChangedOfObject(asked, template, objectName);
  const records = where === undefined ? 0 : await count(where);
  return records > 0 ? { neverChanged: records } : {};
}

/** How many counts of the kind a run of these objects sends before it writes. */
export function neverChangedCounts(
  asked: Asked,
  template: RuledBy,
  objects: readonly string[],
): number {
  return objects.filter((name) => neverChangedOfObject(asked, template, name) !== undefined).length;
}

/**
 * Why a run is refused before it writes, when every record it was asked for is
 * one no one may change; undefined while it has any other, an object the org
 * would not count among them.
 */
export function nothingToChange(
  counted: readonly Counted[],
  where: SaidWhere,
): { code: string; message: string } | undefined {
  const never = counted.map(({ objectApiName, neverChanged = 0 }) => ({
    objectApiName,
    records: neverChanged,
  }));
  if (counted.some(({ count }) => count !== 0) || never.every(({ records }) => records === 0)) {
    return undefined;
  }
  return { code: RECORDS_NEVER_CHANGED, message: neverChangedRefusal(never, where) };
}
