import type { CompareContentCoverage } from '@sandforge/shared';

/*
 * How much one comparison reads by content, kept apart from the comparison
 * itself: the bridge's payload check and the command line read the bound too,
 * and neither needs the comparator to do it.
 */

/** How much one comparison reads by content. */
export type ReadBudget = CompareContentCoverage['budget'];

/**
 * Five hundred components from each org, and no read started after ninety
 * seconds.
 *
 * Reading everything is out of reach: "select all" between two sandboxes
 * listed 25,484 components, 24,442 of them custom fields, and readMetadata
 * takes ten a call. Between those two sandboxes, 374 components had listings
 * that differ, and 352 of those go through readMetadata: this budget reads
 * all of them. Measured there, ten profiles took 23 s to read, ten objects
 * 4.7 s, most batches about a second; listing everything took 87 s, and the
 * page stops waiting at five minutes. Ninety seconds of reads leaves room.
 */
export const DEFAULT_READ_BUDGET: ReadBudget = { components: 500, seconds: 90 };

/**
 * The most components a run that asks for more reads from each org: the
 * largest listing measured, 25,484 components between two sandboxes, with
 * room to spare. At ten a call it is 3,000 readMetadata calls in each org.
 * A bound of 500 compared 498 of the 13,425 components two sandboxes both
 * held, and left 12,925 not compared with no way to read more of them.
 */
export const MAX_READ_COMPONENTS = 30_000;

/** Components one readMetadata call takes: the dearest way a component is read. */
const READ_CALL_COMPONENTS = 10;

/**
 * The bound of a run that reads `components` from each org: the time grows
 * with it, ninety seconds per five hundred, never below the default's. With
 * no number, the default bound.
 *
 * @param components - Asked for, from 1 to {@link MAX_READ_COMPONENTS}.
 */
export function readBudgetOf(components?: number): ReadBudget {
  if (components === undefined) return DEFAULT_READ_BUDGET;
  const { components: perDefault, seconds } = DEFAULT_READ_BUDGET;
  return {
    components,
    seconds: Math.max(seconds, Math.ceil((components * seconds) / perDefault)),
  };
}

/**
 * The readMetadata calls a run that reads `components` makes at most in each
 * org: one per ten. Apex is read by query, fifty a query, and costs less.
 */
export function readCallsOf(components: number): number {
  return Math.ceil(components / READ_CALL_COMPONENTS);
}
