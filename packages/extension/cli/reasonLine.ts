/**
 * The line a command said why it stopped on, read from what it said on
 * stderr.
 *
 * An environment reads it of the scripts it runs, and every script reads it
 * of itself as it exits with `--json` (`jsonFailure.ts`): kept apart from
 * the environment's modules, and from any import, so that a script's start
 * loads nothing more for it.
 */

/**
 * A line a script ends on once it has said why, and that says nothing of why
 * itself: the closing words of a question declined, of a step refused.
 */
const CLOSING_WORDS = /^Nothing(?: was)? (?:written|deleted)\.?$/i;

/** Whether a line of stderr says something of why: not blank, and not the closing words alone. */
export function saysWhy(line: string): boolean {
  const said = line.trim();
  return said !== '' && !CLOSING_WORDS.test(said);
}

/**
 * The last line a script said on stderr that says why it stopped: what a
 * script refused before its first write says there alone, printing nothing
 * on stdout — the clone's gate, a seed's storage, a line it does not read.
 * Undefined when it said nothing there.
 */
export function reasonLineOf(stderr: string): string | undefined {
  return stderr
    .split('\n')
    .map((line) => line.trim())
    .filter(saysWhy)
    .at(-1);
}
