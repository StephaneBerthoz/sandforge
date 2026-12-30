/**
 * The call that is all a Frozen load leaves, as `sandforge audit --left` and
 * the `runs_left` tool of `sandforge mcp` say it: of a load killed during the
 * call that would have named its first record, listed by that call alone, with
 * no end; or of a load whose every record named was taken back since, its call
 * still open (`orgInventory.ts`).
 *
 * When the load kept what dates the call's window, its removal reaches it once
 * the line names the load by its date (`--loaded-at`): its sweep lists what
 * the call wrote and takes it. Said in the words of any other run's call, a
 * line pointed at a `--sweep-list` that read another load. When nothing dates
 * that window — a load an older version wrote —, no sweep can check it: the
 * person looks, then settles the call at their word with the removal's
 * `--accept-unread-call`, which deletes nothing.
 *
 * The replay of a checkpoint is such a load. Its line named the file that
 * names its call, to delete once the person had looked: deleted while the org
 * was still running the call, it took with it what refuses the next replay,
 * which wrote the call's records a second time.
 */

import { LONGEST_CALL_WORDS } from '../src/core/common/callStillRunning.js';
import { ACCEPT_UNREAD_CALL, callWord } from '../src/modules/sync/inFlightCall.js';
import { ofLoad } from './frozenLoadAsked.js';

/**
 * Whether a row of the inventory is such a load: a Frozen row that leaves no
 * record it named, with the call it stopped during. A load that names some
 * dates its call's window, which its removal's sweep looks through.
 */
export function isLoadCallAlone(row: {
  module: string;
  objects: readonly unknown[];
  inFlightCall?: unknown;
}): boolean {
  return (
    (row.module === 'frozen' || row.module === 'checkpoint') &&
    row.objects.length === 0 &&
    row.inFlightCall !== undefined
  );
}

/**
 * How long after it went a call may still write: looked for at once, its rows
 * are not there yet (`callStillRunning.ts`).
 */
const FOR_TEN_MINUTES = ` and in the ten minutes after, ${LONGEST_CALL_WORDS}`;

/** A date to the minute, by this machine's clock, as the audit prints one. */
function minute(at: string): string {
  return at.slice(0, 16).replace('T', ' ');
}

/** What the same line does with `--sweep` in place of `--sweep-list`. */
const THEN_SWEEP =
  "--sweep in its place deletes what is the call's and settles the call once nothing of it is " +
  'left there';

/**
 * What is said of the call of such a load, after the row's own line: what
 * the org took of it, then the sweep that takes it, or where to look and the
 * word that settles it.
 *
 * @param named - Whether the load named records before they were all taken
 *   back (a row with an end), or none (killed during its first call).
 * @param settle - Of a replay, the line of its removal that settles the call, or lists what it wrote.
 */
export function loadCallAloneWords(
  call: {
    rows: number;
    objectApiName: string;
    at: string;
    broke?: true | undefined;
    loadedAt?: string | undefined;
  },
  named: boolean,
  settle?: string,
): string {
  const rows = `${call.rows} ${call.objectApiName} row(s)`;
  const what = call.broke
    ? `sent a call of ${rows} that broke once it was out, ${minute(call.at)}`
    : `stopped during a call of ${rows}, ${minute(call.at)}`;
  const created = (whose: string): string =>
    `the ${call.objectApiName} records ${whose} user created from then${FOR_TEN_MINUTES}`;
  if (settle !== undefined) {
    const left = `${what}, and no record it named is left in the org: what the org took of that call is `;
    return call.loadedAt !== undefined
      ? `${left}in no file; ${settle} lists what the replay's user created in its window, and ` +
          `the same line with ${THEN_SWEEP}`
      : `${left}named nowhere; look for it among ${created("the replay's")}, and once that is ` +
          `done, ${settle} settles it at your word, deleting nothing`;
  }
  const left =
    `${what}, ` +
    (named
      ? 'and no record the load named is left in the org since'
      : 'before it named a record it created');
  if (call.loadedAt !== undefined) {
    return (
      `${left}: what the org took of it is in no file; its removal with ${ofLoad(call.loadedAt)} ` +
      `--sweep-list lists what the load's user created in the call's window, and with ${THEN_SWEEP}`
    );
  }
  return (
    `${left}: what the org took of it is named nowhere, and nothing of the load dates the ` +
    `call's window, which no sweep can check; look for it among ${created("the load's")}, and ` +
    'once that is done, ' +
    `its removal with ${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, ` +
    'deleting nothing'
  );
}
