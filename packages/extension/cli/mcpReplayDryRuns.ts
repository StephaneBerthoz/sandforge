/**
 * The dry runs of `checkpoint_replay` a server ran in the mode everything,
 * which the replay after each is held to: called without the parameter, the
 * replay masked nothing, or in the mode standard, and wrote what its dry run
 * had said it would replace, without a word.
 *
 * Kept in memory, by server: a dry run of an earlier one is not known, and
 * nothing is then said of it.
 */

import { ANONYMIZE_EVERYTHING_FLAG } from '@sandforge/shared';

/** Of each server, the replays whose last dry run asked for everything. */
const asked = new WeakMap<object, Set<string>>();

/** What a line of `checkpoint_replay` replays, and where: its checkpoint or its file, and its target. */
function replayOf(line: readonly string[]): string {
  const valueOf = (flag: string): string | null =>
    line.includes(flag) ? (line[line.indexOf(flag) + 1] ?? null) : null;
  return JSON.stringify(['--checkpoint', '--file', '--target'].map(valueOf));
}

/** Keep whether a dry run asked for everything, in the place of the one before of the same replay. */
export function keepReplayDryRun(server: object, line: readonly string[]): void {
  const replays = asked.get(server) ?? new Set<string>();
  asked.set(server, replays);
  if (line.includes(ANONYMIZE_EVERYTHING_FLAG)) replays.add(replayOf(line));
  else replays.delete(replayOf(line));
}

/** Whether a replay asks for less than the dry run it follows, which asked for everything. */
export function lessThanItsDryRun(server: object | undefined, line: readonly string[]): boolean {
  return (
    server !== undefined &&
    !line.includes(ANONYMIZE_EVERYTHING_FLAG) &&
    asked.get(server)?.has(replayOf(line)) === true
  );
}
