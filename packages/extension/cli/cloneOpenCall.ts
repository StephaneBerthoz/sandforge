/**
 * The call a clone stopped during, as `sandforge audit --left` and the
 * `runs_left` tool of `sandforge mcp` say it. A Seed or a Sync run's is
 * settled by a sweep; a clone's journal keeps what each row of the call was
 * sent as, and its removal finds those rows in the org itself, before it
 * plans (`reconcileInFlight`): said in the words of a Seed's, a line sent the
 * person to a listing the clone's removal does not need.
 */

/** Whether a row of the inventory is a clone that names a call it stopped during. */
export function isCloneCall(row: { module: string; inFlightCall?: unknown }): boolean {
  return row.module === 'forge' && row.inFlightCall !== undefined;
}

/** What is said of that call, after the row's own line. */
export function cloneCallWords(call: { rows: number; objectApiName: string; at: string }): string {
  return (
    `stopped during a call of ${call.rows} ${call.objectApiName} row(s), ` +
    `${call.at.slice(0, 16).replace('T', ' ')} UTC, whose answer never came back: its removal looks ` +
    'for those rows in the org first, and deletes the ones it finds with the rest'
  );
}
