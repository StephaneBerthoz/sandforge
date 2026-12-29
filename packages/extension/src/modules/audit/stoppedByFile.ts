/**
 * The runs and the loads their own file stopped, as the audit trail says it.
 * A run keeps on the disk what it writes; one the disk refused a line of
 * stops, and its file, full or closed to the user, cannot say why it has no
 * end: the histories read it as one its window had closed under. The trail,
 * kept in the editor's own store, holds the reason, under the code of it.
 */

import { RUN_FILE_UNWRITTEN } from '../../core/engine/callLines.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from './auditTrail.js';

/** What tells whether its own file stopped a run, or a load. */
export interface StoppedByFile {
  /** Whether it stopped the run kept under `runId`, its operation's id or a session's. */
  run(runId: string): boolean;
  /**
   * Whether it stopped the load into `orgId` whose journal says it began at
   * `startedAt`: a journal names no operation, and its load is the one whose
   * entry spans that moment.
   */
  load(orgId: string, startedAt: string): boolean;
}

/**
 * Read from the trail the runs and loads their own file stopped.
 *
 * @param configStore - The window's store, which keeps the trail.
 */
export function stoppedByFile(configStore: Pick<ConfigStore, 'get' | 'set'>): StoppedByFile {
  const entries = new AuditTrailStore(configStore)
    .read()
    .filter(({ details }) => details?.code === RUN_FILE_UNWRITTEN);
  // A real-time session keeps its file under an id of its own, which its entry says.
  const runs = new Set(
    entries.flatMap(({ operationId, details }) =>
      details?.keptAs === undefined ? [operationId] : [operationId, String(details.keptAs)],
    ),
  );
  return {
    run: (runId) => runs.has(runId),
    load: (orgId, startedAt) => {
      const began = Date.parse(startedAt);
      return entries.some(({ action, details, timestamp, ...entry }) => {
        if (action !== 'frozen_load' && action !== 'checkpoint_replay') return false;
        const from = Date.parse(String(details?.startedAt));
        return entry.orgId === orgId && from <= began && began <= Date.parse(timestamp);
      });
    },
  };
}
