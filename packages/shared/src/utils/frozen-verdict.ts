import type { FrozenPostLoadCheck } from '../types/frozen.types.js';

/**
 * The checks a verification of a load did not make, by name: neither passed
 * nor failed, whatever their `passed` says. A verdict that is `passed` with
 * one of them is of the others alone, and no surface calls it passed.
 */
export function checksNotMade(
  checks: ReadonlyArray<Pick<FrozenPostLoadCheck, 'name' | 'notChecked'>>,
): Array<FrozenPostLoadCheck['name']> {
  return checks.filter((check) => check.notChecked === true).map((check) => check.name);
}
