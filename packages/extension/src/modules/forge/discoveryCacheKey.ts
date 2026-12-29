/**
 * What tells one discovery's graph from another's in the session's cache
 * (`ForgeOrchestrator.discover`).
 *
 * The key named the options it held one by one, and an option added to a run
 * without a word there was served the graph of another: the mode of the
 * anonymization, whose graph names other personal fields; the number of
 * objects discovery may reach, which discovered again for more of them
 * answered with the graph cut short; the filter of an object, whose count it
 * changes; an object left out of a clone of the whole org, which once put back
 * was still missing from its graph. Every option of the config is now in the
 * key but those named here as read by no discovery: one left unsaid costs a
 * discovery, never the graph of another run.
 */
import type { ForgeConfig } from '@sandforge/shared';

import { canonicalJson } from './runFingerprint.js';

/**
 * The options of a run no discovery reads: what the run does with the rows
 * once it reads them. Changed on Review, they leave the graph as it is, and
 * discover nothing again.
 *
 * `sample` is one: a sample of the whole org is drawn from the graph of every
 * record, and set on Review once the org is discovered. `maxNodes` is the
 * discovery's own option, handed beside the config.
 */
export const NOT_READ_BY_A_DISCOVERY = [
  'maxNodes',
  'batchSize',
  'keepContactPoints',
  'applyAssignmentRules',
  'fieldExclusions',
  'ownerMappings',
  'owners',
  'fieldMappings',
  'dryRun',
  'picklistValueMappings',
  'recordTypeMappings',
  'defaultValues',
  'truncateFields',
  'ignoredGaps',
  'skippedRows',
  'sample',
] as const satisfies ReadonlyArray<keyof ForgeConfig>;

/**
 * The keys a discovery of `config` may be answered under, its own first.
 *
 * A clone of the whole org counts none of the objects it leaves out: its graph
 * holds no node of them, so they are in its key. The graph of the org with
 * none left out holds them all, and the page and the run leave them out of it:
 * it answers too, rather than have the org counted again for an object
 * unticked on Review. A walk from a record or a query reads no exclusion.
 *
 * @param maxNodes - The most objects the discovery may reach (`DiscoveryOptions.maxNodes`).
 */
export function discoveryCacheKeys(config: ForgeConfig, maxNodes?: number): string[] {
  const read: Partial<ForgeConfig> = { ...config };
  for (const option of NOT_READ_BY_A_DISCOVERY) delete read[option];
  delete read.excludedObjects;
  // Left out, an option is what it is by default.
  if (read.anonymizationMode === 'standard') delete read.anonymizationMode;
  for (const [option, value] of Object.entries(read)) {
    if (value === false) delete read[option as keyof ForgeConfig];
  }
  const keyOf = (excluded: readonly string[]): string =>
    canonicalJson({
      ...read,
      maxNodes,
      excludedObjects: excluded.length > 0 ? excluded : undefined,
    });
  const excluded =
    config.inputMode === 'org' ? [...new Set(config.excludedObjects ?? [])].sort() : [];
  return excluded.length > 0 ? [keyOf(excluded), keyOf([])] : [keyOf([])];
}
