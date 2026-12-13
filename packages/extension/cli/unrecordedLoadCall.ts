/**
 * A Frozen load killed during the call that would have named its first
 * record, as `sandforge audit --left` and the `runs_left` tool of `sandforge
 * mcp` say it: a row of the inventory listed by that call alone, with no end
 * (`orgInventory.ts`). No removal or sweep reads such a load: said in the
 * words of a call a sweep settles, a line pointed at a `--sweep-list` that
 * shows nothing of it, and `runs_left` kept saying so once the command line
 * no longer did.
 */

/** Whether a row of the inventory is such a load: a Frozen row with no end, where a load that named a record ends when its last batch did. */
export function isUnrecordedLoadCall(row: { module: string; endedAt?: string }): boolean {
  return row.module === 'frozen' && row.endedAt === undefined;
}

/** A date to the minute, by this machine's clock, as the audit prints one. */
function minute(at: string): string {
  return at.slice(0, 16).replace('T', ' ');
}

/**
 * What is said of the call of such a load, after the row's own line: what
 * the org took of it, that nothing reads it, where to look, and what ends
 * its naming.
 */
export function unrecordedLoadCallWords(call: {
  rows: number;
  objectApiName: string;
  at: string;
}): string {
  return (
    `stopped during a call of ${call.rows} ${call.objectApiName} row(s), ${minute(call.at)}, ` +
    'before it named a record it created: what the org took of it is named nowhere, and no ' +
    `removal or sweep reads it; look for it among the ${call.objectApiName} records the ` +
    "load's user created from then, and once that is done, delete the journal that names " +
    'the call, which remove --preview names'
  );
}
