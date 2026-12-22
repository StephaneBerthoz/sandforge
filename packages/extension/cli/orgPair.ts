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
 * @throws The source's failure first, as when they were loaded in turn,
 *   without waiting for the target; then the target's.
 */
export async function loadOrgPair(source: string, target: string): Promise<[SfOrg, SfOrg]> {
  if (source === target) return [await loadOrg(source), await loadOrg(target)];
  const loading = [loadOrg(source), loadOrg(target)] as const;
  // Read below only once the source is loaded: until then its failure waits.
  loading[1].catch(() => undefined);
  return [await loading[0], await loading[1]];
}
