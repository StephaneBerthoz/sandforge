import { isRecordScoped, readsNamesOfWholeTables } from '@sandforge/shared';

import type { ForgeState } from '../../stores/useForgeStore';

/**
 * Whether the run on Review, when it anonymizes everything, looks in its texts
 * for the names of whole tables, those of records it does not copy among them:
 * what its line says stays is not the same then. Nothing chosen yet reads none.
 */
export function namesOfWholeTables({
  config,
  graph,
  fileCopy,
}: Pick<ForgeState, 'config' | 'graph' | 'fileCopy'>): boolean {
  if (!config || !graph) return false;
  return readsNamesOfWholeTables(
    {
      fromRecords: isRecordScoped(config),
      wholeOrg: config.inputMode === 'org',
      files: fileCopy.enabled,
      objects: graph.nodes.flatMap((node) => (node.included ? [node.objectApiName] : [])),
    },
    config,
  );
}
