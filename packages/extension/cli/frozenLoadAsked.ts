/**
 * Which load of a sas a `sandforge-frozen remove`, or the removal of a replay,
 * is of: the one a removal takes next unless the line names one by its date
 * (`--loaded-at`).
 *
 * A load killed as its very first call went names no record, and one taken back
 * whole while the org was still running its call names none any more: a call no
 * answer came for is all that is left of either. Beside a load whose records
 * are still in the org, it was reached by no line: the removal took the other
 * load, what the call had written stayed, and every load of the sas into the
 * org was refused for it. Named by its date, its sweep lists what the call
 * wrote, deletes it and settles the call, the other load's records left where
 * they are.
 */

import type { FrozenLoadRecordsInfo } from '@sandforge/shared';

import type { RunRefusal } from './runRefused.js';

/** The option that names a load of the sas by its date, as the lines of its removal give it. */
export const LOADED_AT = '--loaded-at';

/** A load's date, as the lines name it: an instant, in UTC. */
const LOAD_DATE = /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/;

/** The load the line names, or why it does not read; nothing without the option. */
export function loadedAtArgOf(
  args: readonly string[],
): { loadedAt?: string } | { refusal: string } {
  const at = args.indexOf(LOADED_AT);
  if (at < 0) return {};
  const given = args[at + 1];
  if (args.lastIndexOf(LOADED_AT) !== at) return { refusal: `${LOADED_AT} is given once.` };
  if (given === undefined || !LOAD_DATE.test(given) || !Number.isFinite(Date.parse(given))) {
    return {
      refusal: `${LOADED_AT} takes the date of a load as its removal names it, such as 2026-10-01T10:00:10.000Z.`,
    };
  }
  return { loadedAt: given };
}

/** The words that name the load a call was sent by, for the line of its removal. */
export function ofLoad(loadedAt: string): string {
  return `${LOADED_AT} ${loadedAt}`;
}

/** The load a removal is of, among those the sas offers one of; or why the one named is none of them. */
export type LoadPicked<T> = { load: T | undefined } | { refused: RunRefusal };

/**
 * The load a removal is of: the one it takes next, or the one of `loadedAt`. A
 * date that names neither that one nor one left for its call alone is refused:
 * the records of an older load go once those of the loads after it did.
 *
 * @param offered - The loads the sas offers a removal of into the org, the one taken next first (`loadsShown`).
 * @param target - The org, as the line names it.
 */
export function loadPicked<T extends Pick<FrozenLoadRecordsInfo, 'loadedAt' | 'forItsCall'>>(
  offered: readonly T[],
  loadedAt: string | undefined,
  target: string,
): LoadPicked<T> {
  if (loadedAt === undefined) return { load: offered.find((load) => !load.forItsCall) };
  const named = offered.find((load) => Date.parse(load.loadedAt) === Date.parse(loadedAt));
  if (named) return { load: named };
  return {
    refused: {
      code: 'LOAD_CHANGED',
      message:
        `no load of ${loadedAt} into ${target} is one a removal is of now: ` +
        `${offered.length > 0 ? `it is of the load of ${offered.map((load) => load.loadedAt).join(', or that of ')}` : 'none is recorded'}. ` +
        'Nothing was deleted.',
    },
  };
}

/**
 * Whether a call no answer came for is all a load ever left: killed as its
 * first call went, it created no record it names. A removal without its sweep
 * has nothing to take of it.
 */
export function leavesACallAlone(load: {
  created: readonly unknown[];
  recorded: boolean;
  removed?: object;
  inFlightCall?: object;
}): boolean {
  return (
    load.recorded &&
    load.created.length === 0 &&
    load.removed === undefined &&
    load.inFlightCall !== undefined
  );
}
