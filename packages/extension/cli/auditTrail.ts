/**
 * The runs of the command line, in this machine's audit trail on disk
 * (`src/modules/audit/diskAuditTrail.ts`), which Reports lists beside the
 * panel's runs and `sandforge audit` reads.
 *
 * A run that keeps no store of its own — a seed, a sync, an Autopilot copy, a
 * clone without `--audit`, a cleanup — adds its entry with {@link auditCliRun}
 * as it ends. A run that goes through a handler records into the command's own
 * store (`fileConfigStore`), which is made to share what it records
 * ({@link shareCommandLineRuns}): Frozen, DataOps, Checkpoints, Compare's
 * deploy, an emptying, a pipeline's steps. The file `--audit <file>` names is
 * such a store too: a copy, beside the trail.
 *
 * Each entry says where the run was started: a command line, a tool of the
 * MCP server — whose scripts are told it relays their lines —, or a step of
 * `sandforge pipeline run`.
 */

import { randomUUID } from 'node:crypto';
import type {
  AuditObjectCounts,
  AuditOrgReaction,
  AuditOutcome,
  AuditSurface,
  ForgeVerificationVerdict,
  SyncExecutionResult,
} from '@sandforge/shared';
import { auditEntryOf, type AuditDeps, type WriteRun } from '../src/modules/audit/auditTrail.js';
import {
  appendDiskAuditEntry,
  auditTrailFileOf,
  auditTrailFolderOf,
  shareRunsOnDisk,
} from '../src/modules/audit/diskAuditTrail.js';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { syncAuditObjects, syncAuditOutcome } from '../src/modules/sync/syncAudit.js';
import { RUN_CANCELLED } from '../src/modules/forge/forgeAudit.js';
import { sayCommittedWithHome } from './homeInGit.js';
import { relayedBy } from './relayWords.js';
import { saidLine } from './saidLine.js';

/** Where a run of a command line is started, as its entry says. */
export type CommandLineSurface = Exclude<AuditSurface, 'panel'>;

/** Set by a command whose runs are all of one surface: `sandforge pipeline run`. */
let surfaceOfThisProcess: CommandLineSurface | undefined;

/**
 * Have every run this process records said to be started from `surface`:
 * what `sandforge pipeline run` says of the steps it runs in its own process.
 */
export function setCommandLineSurface(surface: CommandLineSurface | undefined): void {
  surfaceOfThisProcess = surface;
}

/**
 * Where the runs of this process are started: what it was set to, else a
 * tool of the MCP server when the server relays this script's lines — the
 * tool itself, or an environment it applied —, else a command line.
 */
export function commandLineSurface(): CommandLineSurface {
  if (surfaceOfThisProcess !== undefined) return surfaceOfThisProcess;
  return /\bsandforge mcp\b/.test(relayedBy() ?? '') ? 'mcp' : 'cli';
}

/**
 * Have the runs recorded into a command's store added to this machine's
 * trail on disk too, as started from this process's surface: what every
 * store a command line keeps is made with (`fileConfigStore`).
 */
export function shareCommandLineRuns(store: object): void {
  shareRunsOnDisk(store, commandLineSurface);
}

/** An org an entry names: the alias it was reached by, and the user the command ran as. */
export interface AuditedOrg {
  alias: string;
  username: string;
}

/**
 * The orgs a run's entry names, by their own ids: the map a command keeps of
 * the orgs it reached, or the org it wrote to and the one it read from.
 */
export type AuditedOrgs =
  | ReadonlyMap<string, AuditedOrg>
  | { target?: AuditedOrg; source?: AuditedOrg };

/** An org of `orgs` by its id, its fifteen first letters enough: an org's id is given either way. */
function orgOf(orgs: AuditedOrgs, run: WriteRun, id: string): AuditedOrg | undefined {
  const same = (a: string, b: string): boolean => a.slice(0, 15) === b.slice(0, 15);
  if (orgs instanceof Map) {
    const map = orgs as ReadonlyMap<string, AuditedOrg>;
    const found = map.get(id);
    if (found !== undefined) return found;
    for (const [key, org] of map) if (same(key, id)) return org;
    return undefined;
  }
  const named = orgs as { target?: AuditedOrg; source?: AuditedOrg };
  if (same(id, run.orgId)) return named.target;
  if (run.source?.origin === 'org' && same(id, run.source.orgId)) return named.source;
  return undefined;
}

/**
 * Add the entry of one run of the command line that keeps no store of its
 * own to this machine's trail on disk: what the panel records of its own runs
 * (`recordWriteRun`), from where it was started. What the run created and
 * deleted is noted for the storage gates of its org apart, as it was
 * (`noteRunWritten`). A trail that cannot be written is said on stderr; the
 * run's outcome stands.
 *
 * Never throws.
 *
 * @param run - What the run did.
 * @param orgs - The orgs its entry names by alias, and the user it wrote as.
 * @param now - When it ended (injected by tests).
 */
export function auditCliRun(run: WriteRun, orgs: AuditedOrgs = {}, now: Date = new Date()): void {
  const folder = auditTrailFolderOf();
  try {
    const deps: Pick<AuditDeps, 'orgManager'> = {
      orgManager: { getOrg: (id) => orgOf(orgs, run, id) },
    };
    const entry = auditEntryOf(deps, run, now);
    if (entry) appendDiskAuditEntry(folder, entry, commandLineSurface());
    // Every run that keeps no store of its own ends here, its files beside the trail.
    sayCommittedWithHome(folder);
  } catch (err: unknown) {
    process.stderr.write(
      `The run's entry could not be added to this machine's audit trail in ` +
        `${auditTrailFileOf(folder)} (${saidLine(extractErrorMessage(err))}).\n`,
    );
  }
}

/**
 * Add the entry of a removal of a run's records by the command line
 * (`--remove`) to this machine's trail ({@link auditCliRun}), as the panel
 * records one: under its own operation, the run it took back named beside.
 *
 * @param module - Whose run it took back.
 * @param runId - The run it took back.
 * @param orgId - The org's own id.
 * @param status - How the removal ended.
 * @param objects - What it deleted, and brought back, per object.
 * @param target - The org as the command reached it.
 */
export function auditRemovalRun(
  module: 'seed' | 'sync',
  runId: string,
  orgId: string,
  status: AuditOutcome,
  objects: AuditObjectCounts[],
  target: AuditedOrg,
): void {
  auditCliRun(
    {
      action: 'cleanup_delete',
      module,
      operationId: `${runId}-remove-${randomUUID()}`,
      orgId,
      outcome: status,
      objects,
      details: { runId },
    },
    { target },
  );
}

/**
 * Add the entry of a verification of a run by the command line (`--verify`)
 * to this machine's trail ({@link auditCliRun}), as the panel records its own
 * (`SyncVerifyHandler`, `SeedVerifyHandler`) and `sandforge clone --verify`
 * records a clone's: its verdict and its counts, the run it read named
 * beside, never a record id nor a value. A verification reads alone: Home
 * counts no run that wrote of it (`wroteToOrg`).
 *
 * @param module - Whose run it read.
 * @param runId - The run it read.
 * @param orgId - The org's own id.
 * @param verified - Its verdict and counts (`syncVerificationTotals`,
 *   `seedVerificationTotals`), or nothing when it could not run.
 * @param target - The org as the command reached it.
 */
export function auditVerifyRun(
  module: 'seed' | 'sync',
  runId: string,
  orgId: string,
  verified: { verdict: ForgeVerificationVerdict; totals: Record<string, number> } | undefined,
  target: AuditedOrg,
): void {
  auditCliRun(
    {
      action: module === 'seed' ? 'seed_verify' : 'sync_verify',
      module,
      operationId: `${module}-verify-${randomUUID()}`,
      orgId,
      ...(verified === undefined
        ? { outcome: 'failure', details: { runId } }
        : {
            outcome: verified.verdict === 'verified' ? 'success' : 'partial',
            verdict: verified.verdict,
            details: { runId, ...verified.totals },
          }),
    },
    { target },
  );
}

/**
 * Add the entry of a Sync run of the command line ({@link auditCliRun}), with
 * what it did per object and how it ended in the words the panel records its
 * own runs with (`syncAudit.ts`).
 *
 * @param runId - The run's id, its file's.
 * @param orgId - The target's own id.
 * @param result - How the run ended, partial when a bound cut a read.
 * @param target - The target as the command reached it.
 * @param orgReaction - What the target's automation did because of the run,
 *   read as it ended (`orgReactionCli.ts`): counts only.
 */
export function auditSyncRun(
  runId: string,
  orgId: string,
  result: Pick<SyncExecutionResult, 'status' | 'cancelled' | 'objectResults'>,
  target: AuditedOrg,
  orgReaction?: AuditOrgReaction,
): void {
  const objects = syncAuditObjects(result.objectResults ?? []);
  const outcome = syncAuditOutcome(result, objects);
  auditCliRun(
    {
      action: 'sync_execute',
      module: 'sync',
      operationId: runId,
      orgId,
      outcome,
      objects,
      // Stopped before it wrote, under the code of a cancel, as the panel
      // records it: the entry named no reason.
      ...(outcome === 'stopped' ? { code: RUN_CANCELLED } : {}),
      ...(orgReaction ? { orgReaction } : {}),
    },
    { target },
  );
}

/**
 * How a run the user stopped is recorded, by whether it had written: cancelled
 * once it wrote a record or had one refused, else stopped, under the code of a
 * cancel (`AuditOutcome`'s contract), as the panel records its own. The seed
 * and Autopilot command lines recorded both cancelled, which says the run wrote.
 *
 * @param touched - Whether the run wrote a record, or had one refused.
 */
export function stoppedRunOutcome(touched: boolean): Pick<WriteRun, 'outcome' | 'code'> {
  return touched ? { outcome: 'cancelled' } : { outcome: 'stopped', code: RUN_CANCELLED };
}
