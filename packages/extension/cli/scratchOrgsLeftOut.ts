/**
 * The scratch orgs `sf` holds a session of and leaves out of `sf org list`.
 *
 * `sf org list` asks the Dev Hub of each scratch org whether it is active,
 * even with `--skip-connection-status`, and drops, with no warning, each one
 * whose Dev Hub does not answer: with no network, a machine that holds six
 * was said to hold none. `sf org list auth` reads the same orgs from sf's
 * files alone, and answers whatever the network does.
 */

import { z } from 'zod';
import { documentOf } from './mcpOrientation.js';
import { sfDocumentOf } from '../src/core/connection/sfDocument.js';

/** The words after `sf` that list the sessions it holds: it calls nothing. */
export const SF_AUTH_LIST_ARGS: readonly string[] = ['org', 'list', 'auth', '--json'];

/** What `sf org list auth --json` says of each session, as far as it is read here. */
const heldSchema = z.array(
  z
    .object({
      username: z.string().nullish(),
      isScratchOrg: z.unknown(),
      /** `true` past its date, `unknown` where sf's files do not say. */
      isExpired: z.unknown(),
    })
    .partial()
    .loose(),
);

/** The usernames of every org `sf org list` printed, whichever its list. */
function listedIn(stdout: string): Set<string> {
  const entries = Object.values(documentOf(stdout)?.result ?? {}).flat();
  return new Set(
    entries.flatMap((entry) => {
      const username = (entry as { username?: unknown } | null)?.username;
      return typeof username === 'string' ? [username] : [];
    }),
  );
}

/**
 * How many scratch orgs of `held` are not in `listed`, those past their date
 * left out: none where `held` does not read, as with a CLI that has no such
 * command.
 *
 * @param held - What `sf org list auth --json` printed.
 * @param listed - What `sf org list --json` printed.
 */
export function scratchOrgsLeftOut(held: string, listed: string): number {
  const read = heldSchema.safeParse(sfDocumentOf(held)?.result);
  if (!read.success) return 0;
  const names = listedIn(listed);
  const leftOut = read.data.flatMap(({ username, isScratchOrg, isExpired }) =>
    typeof username === 'string' &&
    isScratchOrg === true &&
    isExpired !== true &&
    !names.has(username)
      ? [username]
      : [],
  );
  return new Set(leftOut).size;
}
