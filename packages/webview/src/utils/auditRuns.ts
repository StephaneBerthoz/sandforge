import type { AuditLogEntry, AuditOutcome } from '@sandforge/shared';
import type { ModuleRoute } from '../stores/useAppStore';

/**
 * How a run ended, in the words Home's badges and the launcher's Activity
 * line give a run: those of a run in flight, and those of a run the audit
 * trail keeps — stopped before it wrote, or sent and left running in the org.
 */
export type RunStatus =
  | 'success'
  | 'partial'
  | 'running'
  | 'failed'
  | 'cancelled'
  | 'stopped'
  | 'unsettled';

/** The status a run the trail keeps is shown with, by how its entry says it ended. */
const STATUS_OF_OUTCOME: Record<AuditOutcome, RunStatus> = {
  success: 'success',
  partial: 'partial',
  failure: 'failed',
  stopped: 'stopped',
  cancelled: 'cancelled',
  unsettled: 'unsettled',
};

/**
 * The page a run of a module opens on, by the module its entry names: a
 * Seed clone and a CSV import are Seed's, an emptying is DataOps'. A module
 * no page goes by opens Reports, where its entry is.
 */
const ROUTE_OF_MODULE: ReadonlyMap<string, ModuleRoute> = new Map([
  ['seed', 'seed'],
  ['clone', 'seed'],
  ['csv', 'seed'],
  ['sync', 'sync'],
  ['forge', 'forge'],
  ['autopilot', 'autopilot'],
  ['dataops', 'dataops'],
  ['empty', 'dataops'],
  ['frozen', 'frozen'],
  ['frozendataset', 'frozen'],
  ['checkpoint', 'checkpoint'],
  ['compare', 'compare'],
  ['automation', 'automation'],
  ['recovery', 'recovery'],
  // Told by the page each is done on: a cleanup of DataOps, a replay of
  // Checkpoints, the users of Back into service, and Sync's Real-Time tab.
  ['cleanup', 'dataops'],
  ['replay', 'checkpoint'],
  ['users', 'recovery'],
  ['realtime', 'sync'],
]);

/** The page the runs of a module belong to; undefined for one no page goes by. */
export function pageOfModule(module: string): ModuleRoute | undefined {
  return ROUTE_OF_MODULE.get(module);
}

/** A run the audit trail keeps, as Home and the launcher list it. */
export interface RecordedRun {
  id: string;
  /**
   * What the run did, as its entry names it (`seed_execute`, `cleanup_delete`,
   * …); absent when the extension did not say. The module alone does not say
   * it: a removal files under the module of the run it takes back.
   */
  action?: string;
  /** The module its entry names. */
  module: string;
  /** The page a click on it opens. */
  route: ModuleRoute;
  /** The org it wrote to, by its Organization Id, and the name it was recorded with. */
  orgId?: string;
  orgAlias?: string;
  /** Absent for an entry that says nothing of how it ended. */
  status?: RunStatus;
  /** When it ended, in epoch milliseconds. */
  timestamp: number;
}

/**
 * The extension's answer for the launcher's Activity line: the org asked
 * about, and its last run, if any; `unread` when the trail could not be read,
 * which says nothing of whether a run wrote to it.
 */
export interface LastRunAnswer {
  orgId: string;
  run?: RecordedRun;
  unread?: true;
}

const OUTCOMES: ReadonlySet<unknown> = new Set(Object.keys(STATUS_OF_OUTCOME));

/**
 * The answer `sidebar:lastRun` carries, or undefined when it is not one: the
 * sidebar's lane is raw, and nothing else checks what it is handed.
 */
export function lastRunAnswerOf(payload: unknown): LastRunAnswer | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { orgId, run, unread } = payload as Record<string, unknown>;
  if (typeof orgId !== 'string') return undefined;
  if (unread === true) return { orgId, unread };
  if (run === undefined) return { orgId };
  if (typeof run !== 'object' || run === null) return undefined;
  const { id, action, module, outcome, timestamp } = run as Record<string, unknown>;
  if (typeof id !== 'string' || typeof module !== 'string' || typeof timestamp !== 'string') {
    return undefined;
  }
  if (outcome !== undefined && !OUTCOMES.has(outcome)) return undefined;
  if (action !== undefined && typeof action !== 'string') return undefined;
  return {
    orgId,
    run: recordedRunOf({
      id,
      module,
      timestamp,
      ...(action !== undefined ? { action } : {}),
      ...(outcome !== undefined ? { outcome: outcome as AuditOutcome } : {}),
    }),
  };
}

/** A run the audit trail keeps, as Home and the launcher list it. */
export function recordedRunOf(
  entry: Pick<AuditLogEntry, 'id' | 'module' | 'outcome' | 'timestamp' | 'orgId' | 'orgAlias'> & {
    action?: string;
  },
): RecordedRun {
  return {
    id: entry.id,
    ...(entry.action !== undefined ? { action: entry.action } : {}),
    module: entry.module,
    route: pageOfModule(entry.module) ?? 'reports',
    ...(entry.orgId !== undefined ? { orgId: entry.orgId } : {}),
    ...(entry.orgAlias !== undefined ? { orgAlias: entry.orgAlias } : {}),
    ...(entry.outcome !== undefined ? { status: STATUS_OF_OUTCOME[entry.outcome] } : {}),
    timestamp: Date.parse(entry.timestamp),
  };
}
