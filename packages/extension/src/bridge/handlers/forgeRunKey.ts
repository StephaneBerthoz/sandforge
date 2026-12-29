/**
 * What tells one Forge run from another sent just after it, so that a run
 * sent twice — a second click, a page that sent its message again — is
 * refused rather than written twice.
 *
 * The key named the two orgs, the record, the objects of the graph and how
 * many records they hold. The same record run again within the minute, once
 * anonymized because the first run was not, was the same run to it and was
 * refused; and the refusal said the key: two org ids, a record's and eighty
 * object names. The key now holds everything the run was asked with that
 * changes what it writes, and no message shows it.
 */
import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';

import { forgeRunFingerprint } from '../../modules/forge/runFingerprint.js';

/** What a run is refused with when it was sent twice. It wrote nothing. */
export const FORGE_SENT_TWICE_MESSAGE =
  'The same run was sent again while it was still under way, or within a minute of writing its ' +
  'records. It was refused so that they are not written twice: this one wrote nothing.';

/** What a run was asked with, beside its graph. */
export interface ForgeRunAsked {
  config: ForgeConfig;
  /** The method of each category, as asked; each at its default when left out. */
  anonymizationRules?: Readonly<Record<string, unknown>>;
  /** The copy of files, as asked; none copied when left out. */
  files?: unknown;
  muteAutomation?: boolean;
}

/**
 * The key of a run: the same for the same run sent twice, another for a run
 * that writes something else.
 *
 * The size of a batch and a checkpoint taken first are left out: with
 * another of either, the same rows would be written a second time.
 *
 * @param takesUp - The run it retries or resumes. Named apart, it is not
 *   taken for that run sent twice and refused for the minute after it wrote.
 */
export function forgeRunKey(
  graph: ForgeGraph,
  { config, anonymizationRules, files, muteAutomation }: ForgeRunAsked,
  takesUp?: { how: 'resume' | 'retry'; forgeId: string },
): string {
  const setup = {
    config: { ...config, batchSize: undefined },
    anonymizationRules: anonymizationRules ?? {},
    files: files ?? null,
    muteAutomation: muteAutomation === true,
  };
  return (
    `forge:${forgeRunFingerprint(graph, setup)}:${graph.totalRecords ?? 0}` +
    (takesUp ? `:${takesUp.how}:${takesUp.forgeId}` : '')
  );
}
