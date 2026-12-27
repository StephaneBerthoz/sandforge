/**
 * A clone whose `--source` and `--target` name one alias, refused on its
 * line, exit 2, before any org is reached, as the wizard keeps its run
 * disabled for one org picked twice and `sandforge compare` refuses one org
 * compared with itself.
 *
 * The clone keeps its connections by alias: the target's took the source's
 * place, the one sf load of the two whose requests were counted. It read the
 * records it was to copy in the org it was to write them to, and wrote them
 * there again.
 *
 * In a module of its own so that the clone only calls it.
 */

import { saidLine } from '../saidLine.js';

/** The orgs a clone's line names. */
export interface CloneOrgsGiven {
  source: string;
  target: string;
}

/** Why a clone of one alias into itself is refused, or nothing for two aliases. */
export function sameAliasRefusal({ source, target }: CloneOrgsGiven): string | undefined {
  if (source !== target) return undefined;
  return (
    `--source and --target both name ${target}: a clone reads its records in one org and ` +
    'writes copies of them in another. Give --target the alias of the org to copy into. ' +
    'Nothing was read or written.'
  );
}

/**
 * End a clone whose `--source` and `--target` name one alias: its line on
 * stderr, exit 2, a bad command line, which the answer of its exit gives
 * under `USAGE` with `--json`. Nothing for two aliases.
 */
export function refuseOneOrgBothWays(orgs: CloneOrgsGiven): void {
  const refusal = sameAliasRefusal(orgs);
  if (refusal === undefined) return;
  process.stderr.write(`${saidLine(refusal)}\n`);
  process.exit(2);
}
