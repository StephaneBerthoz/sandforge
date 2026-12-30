/** How the lines and the question of a sample say which roots it draws among. */

import { filterInWords, type ForgeSampleWindow } from '@sandforge/shared';

/**
 * A sample's window, as its lines say it: what dates the roots, from and to
 * when, in UTC; of the last days, those days and the instant they started
 * at when it was drawn.
 */
export function windowWords(window: ForgeSampleWindow): string {
  const made = window.field === 'LastModifiedDate' ? 'last modified' : 'created';
  if (window.lastDays !== undefined) {
    return (
      `roots ${made} in the last ${window.lastDays} day(s)` +
      (window.from !== undefined ? `, from ${window.from}` : '')
    );
  }
  const from = window.from !== undefined ? ` from ${window.from}` : '';
  const to = window.to !== undefined ? ` to before ${window.to}` : '';
  return `roots ${made}${from}${to}`;
}

/**
 * How a sample chose its roots, as its lines and its question say it: the
 * window, the filter on each object's roots without the values it compares
 * with (`filterInWords`), and the objects stratified, each with its field and
 * the values it was counted to hold. Nothing of a draw among every root.
 */
export function rootsChosenWords(roots: {
  window?: ForgeSampleWindow;
  where?: ReadonlyArray<{ objectApiName: string; where: string }>;
  strata?: ReadonlyArray<{ objectApiName: string; field: string; values: number }>;
}): string[] {
  return [
    ...(roots.window ? [windowWords(roots.window)] : []),
    ...(roots.where ?? []).map(
      ({ objectApiName, where }) => `${objectApiName} where ${filterInWords(where)}`,
    ),
    ...(roots.strata ?? []).map(
      ({ objectApiName, field, values }) =>
        `${objectApiName} stratified by ${field} (${values} value(s))`,
    ),
  ];
}
