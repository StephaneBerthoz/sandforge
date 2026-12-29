/**
 * The call of a Frozen load that nothing of the load dates any more, as
 * `sandforge audit --left` and the `runs_left` tool of `sandforge mcp` say
 * it: of a load killed during the call that would have named its first
 * record, listed by that call alone, with no end; or of a load whose every
 * record named was taken back since, its call still open (`orgInventory.ts`).
 * No sweep can check its window: the person looks, then settles the call at
 * their word with the removal's `--accept-unread-call`, which deletes
 * nothing. Said in the words of a call a sweep settles, a line pointed at a
 * `--sweep-list` that shows nothing of it.
 *
 * The replay of a checkpoint is such a load, whose removal takes no such
 * word: its call is named until the file that names it is deleted -- its
 * journal, or the mapping that took it in once the replay was taken back.
 */

import { ACCEPT_UNREAD_CALL, callWord } from '../src/modules/sync/inFlightCall.js';

/**
 * Whether a row of the inventory is such a load: a Frozen row that leaves no
 * record it named, with the call it stopped during. A load that names some
 * dates its call's window, which its removal's sweep looks through.
 */
export function isUndatedLoadCall(row: {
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
const FOR_TEN_MINUTES = ' and in the ten minutes after, the longest a call runs';

/** A date to the minute, by this machine's clock, as the audit prints one. */
function minute(at: string): string {
  return at.slice(0, 16).replace('T', ' ');
}

/**
 * What is said of the call of such a load, after the row's own line: what
 * the org took of it, that no sweep can check it, where to look, and the
 * word that settles it.
 *
 * @param named - Whether the load named records before they were all taken
 *   back (a row with an end), or none (killed during its first call).
 * @param replay - Of a replay, the checkpoint it is of, whose folder keeps it,
 *   and the store of that checkpoint when `--store` named one.
 */
export function undatedLoadCallWords(
  call: {
    rows: number;
    objectApiName: string;
    at: string;
    broke?: true | undefined;
    journal?: string | undefined;
  },
  named: boolean,
  replay?: { checkpoint: string; store?: string | undefined },
): string {
  const rows = `${call.rows} ${call.objectApiName} row(s)`;
  const what = call.broke
    ? `sent a call of ${rows} that broke once it was out, ${minute(call.at)}`
    : `stopped during a call of ${rows}, ${minute(call.at)}`;
  if (replay !== undefined) {
    // One file, told by its own name: every replay of the checkpoint, into
    // whatever org, keeps its files in that folder.
    const file =
      call.journal !== undefined
        ? `the file whose name ends in .${call.journal}`
        : "referenceid-mapping.<Organization Id>.json, the one named after this org's " +
          'Organization Id,';
    const kept =
      replay.store !== undefined
        ? `under .replays/ of the store ${replay.store}`
        : "under replays/ of this machine's SandForge folder";
    return (
      `${what}, ` +
      'and no record it named is left in the org: what the org took of that call is named ' +
      `nowhere; look for it among the ${call.objectApiName} records the replay's user created ` +
      `from then${FOR_TEN_MINUTES}, and once that is done, delete ${file} in the folder ` +
      `${replay.checkpoint}, ` +
      `${kept}, for the call to be named no more`
    );
  }
  return (
    `${what}, ` +
    (named
      ? 'and no record the load named is left in the org since'
      : 'before it named a record it created') +
    ': what the org took of it is named nowhere, and nothing of the load dates the ' +
    "call's window, which no sweep can check; look for it among the " +
    `${call.objectApiName} records the load's user created from then${FOR_TEN_MINUTES}, and ` +
    'once that is done, ' +
    `its removal with ${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, ` +
    'deleting nothing'
  );
}
