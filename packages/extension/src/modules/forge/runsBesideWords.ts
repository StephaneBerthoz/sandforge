/**
 * The other runs that may have written the rows of a call too, in the words
 * of a command line: which runs, and what to do, since nothing in the org
 * tells whose the records are.
 */

import type { ForgeRunBeside, ForgeSweepListing } from '@sandforge/shared';
import { minuteOf, runWords } from './sweepRefusals.js';

/** What the runs that may have written rows of a call are, each with when: `a CSV import, from … to …`. */
export function runsBesideNamed(runs: readonly ForgeRunBeside[]): string {
  return runs
    .map(({ action, from, to, unanswered, notRead }) => {
      if (notRead !== undefined) return `a run kept in ${notRead}, which cannot be read`;
      const run = runWords(action);
      if (unanswered) {
        return `${run}, one of whose own calls${from ? `, sent ${minuteOf(from)},` : ''} got no answer`;
      }
      if (from !== undefined && to !== undefined) {
        return `${run}, from ${minuteOf(from)} to ${minuteOf(to)}`;
      }
      return to === undefined ? run : `${run}, until ${minuteOf(to)}`;
    })
    .join('; ');
}

/** What a list says of the records of each object another run may have written (`callsBeside`). */
export function runsBesideWords(listing: Pick<ForgeSweepListing, 'callsBeside'>): string[] {
  return (listing.callsBeside ?? []).map(
    ({ objectApiName, count, runs }) =>
      `  ${objectApiName}: ${count} record(s) hold the values of rows the call sent, and another ` +
      `run of this machine may have written them: ${runsBesideNamed(runs)}. None is deleted, as ` +
      'nothing in the org tells whose they are: look at them by the Ids listed here, delete in the org ' +
      'those this run wrote, then ask for the list again',
  );
}
