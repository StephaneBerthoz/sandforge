/**
 * The two orgs of a run that reads one and writes the other, loaded at once.
 *
 * Each load starts `sf` twice, some ten seconds a start where the machine
 * checks each program it runs, and a clone, a sync or an autopilot loaded its
 * source, then its target. The two have nothing to wait of each other.
 */

import { loadOrg, type SfOrg } from './sfSession.js';

/**
 * Load the orgs `source` and `target` name, both at once. An alias given for
 * both is loaded one time after the other: two `sf` that renew one session
 * together write the same file.
 *
 * @throws Once both are over, for the run ends on it, and an `sf` still
 *   reading the other org may be renewing its session or writing its token:
 *   the source's failure, as when they were loaded in turn; else the target's.
 */
export async function loadOrgPair(source: string, target: string): Promise<[SfOrg, SfOrg]> {
  if (source === target) return [await loadOrg(source), await loadOrg(target)];
  const [read, written] = await Promise.allSettled([loadOrg(source), loadOrg(target)]);
  if (read.status === 'rejected') throw read.reason;
  if (written.status === 'rejected') throw written.reason;
  return [read.value, written.value];
}
