import { createHash } from 'node:crypto';

import type {
  AuditAction,
  AuditBeforeRun,
  AuditFacets,
  AuditFit,
  AuditMutedAutomation,
  AuditLogEntry,
  AuditObjectCounts,
  AuditOutcome,
  AuditRunContext,
  ForgeVerificationVerdict,
  GuardDecision,
  LineageOrigin,
  SalesforceOrg,
} from '@sandforge/shared';
import { AUDIT_TRAIL_LIMIT, orgDisplayName } from '@sandforge/shared';

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { Services } from '../../services.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { buildLineageGraph, LineageStore } from './lineage.js';
import {
  noteStorageBegun,
  noteStorageEnded,
  noteStorageWritten,
  writtenOfCounts,
} from '../forge/storageWritten.js';

/** Entries kept; the oldest are dropped past it. */
export { AUDIT_TRAIL_LIMIT };

/** Entries a page holds when the request does not say. */
const DEFAULT_PAGE_SIZE = 100;

/**
 * Where the trail lives: one array, oldest first, in ConfigStore — where every
 * history of this product is kept, so it survives a restart like the rest.
 */
const AUDIT_TRAIL_KEY = 'audit:trail';
const AUDIT_TRAIL_CATEGORY = 'audit';

/** A request for part of the trail. */
export interface AuditQuery {
  module?: string;
  orgId?: string;
  offset?: number;
  limit?: number;
}

/** One page of the trail, newest first. */
export interface AuditPage {
  entries: AuditLogEntry[];
  /** Entries the filter matches, before paging. */
  total: number;
  offset: number;
  facets: AuditFacets;
}

/**
 * The runs that wrote to an org, one entry each, kept across restarts.
 *
 * Append-only: an entry is added once, when its run ends, and never edited.
 * Bounded at {@link AUDIT_TRAIL_LIMIT}, the oldest dropped first, because
 * ConfigStore is one blob that VS Code serializes whole on every write — an
 * unbounded trail would grow the cost of every unrelated setting saved. An
 * entry holds counts, so two thousand of them stay small.
 */
export class AuditTrailStore {
  /**
   * @param configStore - The window's store.
   * @param limit - Entries kept; the oldest are dropped past it.
   */
  constructor(
    private readonly configStore: Pick<ConfigStore, 'get' | 'set'>,
    private readonly limit: number = AUDIT_TRAIL_LIMIT,
  ) {}

  /** Add one entry after the others. */
  append(entry: AuditLogEntry): void {
    const entries = this.read();
    entries.push(entry);
    this.configStore.set(AUDIT_TRAIL_KEY, entries.slice(-this.limit), AUDIT_TRAIL_CATEGORY);
  }

  /**
   * Part of the trail, newest first.
   *
   * @param query - Module and org to keep (both optional), and the page.
   * @returns The page, the number of entries the filter matches, and the
   *   modules and orgs of the whole trail — which a page cannot tell.
   */
  list(query: AuditQuery = {}): AuditPage {
    const newestFirst = this.read().reverse();
    const matching = newestFirst.filter(
      (entry) =>
        (query.module === undefined || entry.module === query.module) &&
        (query.orgId === undefined || entry.orgId === query.orgId),
    );
    const offset = query.offset ?? 0;
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    return {
      entries: matching.slice(offset, offset + limit),
      total: matching.length,
      offset,
      facets: facetsOf(newestFirst),
    };
  }

  /** What is stored, oldest first, with anything unreadable left out. */
  private read(): AuditLogEntry[] {
    const raw = this.configStore.get<unknown>(AUDIT_TRAIL_KEY);
    return Array.isArray(raw) ? raw.filter(isAuditEntry) : [];
  }
}

/** Modules and orgs of the trail, an org under the alias it was last recorded with. */
function facetsOf(newestFirst: readonly AuditLogEntry[]): AuditFacets {
  const modules = new Set<string>();
  const orgs = new Map<string, string | undefined>();
  for (const entry of newestFirst) {
    modules.add(entry.module);
    if (entry.orgId !== undefined && !orgs.has(entry.orgId)) orgs.set(entry.orgId, entry.orgAlias);
  }
  return {
    modules: [...modules].sort(),
    orgs: [...orgs].map(([orgId, orgAlias]) => (orgAlias ? { orgId, orgAlias } : { orgId })),
  };
}

/**
 * Whether a stored value has the shape the page reads. An entry written by
 * an older build, or edited by hand, is skipped rather than handed to a view
 * that would fail on it.
 */
function isAuditEntry(value: unknown): value is AuditLogEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<AuditLogEntry>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.action === 'string' &&
    typeof entry.module === 'string' &&
    typeof entry.timestamp === 'string'
  );
}

/** Where the records of a run came from. */
export type RunSource =
  { origin: 'org'; orgId: string } | { origin: Exclude<LineageOrigin, 'org'>; label?: string };

/**
 * The code of a run the user cancelled before it started — while Production
 * Guard's question was still open, or before its executor had it — as the
 * audit trail records it and the page is told: nothing was written. See
 * `BackgroundOperationRegistry.holdUntilStart`. Kept here, beside the trail,
 * for the command line, which records a Ctrl-C that came as early the same.
 */
export const ABORTED_BEFORE_START = 'ABORTED_BEFORE_START';

/** One run that wrote to an org, as its write path reports it when it ends. */
export interface WriteRun {
  action: AuditAction;
  module: string;
  /** The id the run's `operation:*` messages carried. */
  operationId: string;
  /** The org the run wrote to. */
  orgId: string;
  outcome: AuditOutcome;
  /** Production Guard's decision, when the path consulted it. */
  guard?: GuardDecision;
  /** Per object, what the run did. */
  objects?: readonly AuditObjectCounts[];
  /** Where the records came from; no lineage is kept for a run without one. */
  source?: RunSource;
  /**
   * Per object, the records the run carried to the org, counted from the
   * run's own source→target id map where it keeps one. Left out, the lineage
   * counts what the run wrote: created, updated and upserted.
   */
  carried?: Readonly<Record<string, number>>;
  /**
   * Why a run that was stopped before it wrote was stopped, when it was not
   * Production Guard's decision: a SandForge code such as
   * `PRODUCTION_GUARD_MISSING`, never a message.
   */
  code?: string;
  /**
   * For a removal that took up what an earlier removal of the same run or load
   * left in the org: when that one ended.
   */
  leftBy?: string;
  /**
   * What the entry says of the run beside its counts, by name: a Forge run's
   * choice about the email addresses and phone numbers it wrote, and how many
   * it neutralized. Words and counts only, never a value of a record.
   */
  details?: Readonly<Record<string, string | number | boolean>>;
  /**
   * How the run was set up and let through, for a path that says it: a Forge
   * run's anonymization, review, simulation or rehearsal before it, what fired
   * as it inserted, and what the user confirmed and decided.
   */
  context?: AuditRunContext;
  /** For the verification of a run's records: what it concluded. */
  verdict?: ForgeVerificationVerdict;
  /** What the run muted of the target's automation, when it was asked to. */
  muted?: AuditMutedAutomation;
  /**
   * The checkpoint the run took of what it writes before its first write,
   * by id: what to rewind to. Absent when it took none, or deleted it.
   */
  checkpointId?: string;
  /** Of a take made before a run (`checkpoint_take`), that run: its module and operation id. */
  beforeRun?: AuditBeforeRun;
  /** Of a run whose plan was fitted to the target's storage, what the fit kept. */
  fit?: AuditFit;
}

/**
 * The user a run wrote as, as its entry names them: a short hash of the
 * username, which Salesforce matches without regard to case. A username often
 * carries a person's name, and the trail keeps none; whoever knows it can
 * tell it from the entry.
 *
 * @param username - The username the org registry holds for the org.
 * @returns `sha256:` and twelve hex characters, or undefined for no username.
 */
export function auditUserKey(username: string | undefined): string | undefined {
  const name = username?.trim().toLowerCase();
  if (!name) return undefined;
  return `sha256:${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;
}

/** What {@link recordWriteRun} needs from the window. */
export interface AuditDeps {
  configStore: Pick<ConfigStore, 'get' | 'set'>;
  /**
   * The orgs by id, as the registry holds them: the entry names an org by its
   * alias — else its own name, else its Organization Id, never the username
   * the registry keeps as the alias of an org that has none — and its user by
   * a hash of the username. The window's `OrgManager`; the command-line
   * clone's own map of the orgs it reached.
   */
  orgManager: {
    getOrg(
      orgId: string,
    ):
      | (Pick<SalesforceOrg, 'alias' | 'username'> &
          Partial<Pick<SalesforceOrg, 'orgId' | 'organizationName'>>)
      | undefined;
  };
  log: (msg: string) => void;
  /**
   * The window's settings, for `sandforge.safety.auditLogging`. Absent, the
   * setting reads as its default: on.
   */
  services?: Pick<Services, 'getSandforgeSetting'>;
}

/**
 * The runs that create or delete records in the org they write to, whose
 * counts the next storage gate of that org takes off what its `/limits` say
 * until Salesforce has counted them (`noteStorageWritten`). A pipeline's
 * steps record their own runs; a deploy, a take or an export writes none, and
 * a rehearsal rolls back what it creates.
 */
const RECORD_WRITES: ReadonlySet<AuditAction> = new Set<AuditAction>([
  'seed_execute',
  'sync_execute',
  'backup_restore',
  'delete_execute',
  'forge_execute',
  'seed_csv_import',
  'seed_clone',
  'autopilot_execute',
  'frozen_load',
  'realtime_sync',
  'subject_erase',
  'cleanup_delete',
  'empty_undo',
  'checkpoint_rewind',
  'checkpoint_undo',
  'checkpoint_replay',
]);

/**
 * Note what a run created and deleted in its org, for the next storage gate
 * of that org to take off what `/limits` says until Salesforce has counted
 * it: what {@link recordWriteRun} does of every run, and a command line of a
 * run it keeps no audit entry of. Never throws.
 *
 * Noted under the run's operation, its end closes what its gate noted as it
 * let it through (`noteRunBegun`): written, stopped or failed, the gates of
 * the org no longer take it off as still writing.
 *
 * @param now - When it ended (injected by tests).
 */
export function noteRunWritten(
  run: Pick<WriteRun, 'action' | 'orgId' | 'objects'> & Partial<Pick<WriteRun, 'operationId'>>,
  now: Date = new Date(),
): void {
  if (!RECORD_WRITES.has(run.action)) return;
  noteStorageWritten(run.orgId, writtenOfCounts(run.objects ?? []), {
    now,
    ...(run.operationId !== undefined ? { run: run.operationId } : {}),
  });
  if (run.operationId !== undefined) begunHere.delete(run.operationId);
}

/**
 * The runs this process noted as begun ({@link noteRunBegun}) and not yet as
 * ended ({@link noteRunWritten}), by operation: the org each writes to.
 */
const begunHere = new Map<string, string>();

/**
 * End a run this process noted as begun, once its operation is over, when
 * nothing noted its end: taken for having written what its gate let it
 * through to write (`noteStorageEnded`), the storage gates of its org no
 * longer take it off as still writing. A run of the panel whose path never
 * recorded it stayed so for a day: its process, the window's, ran on.
 * Nothing for a run whose end was noted. Never throws.
 *
 * @param now - When its operation ended (injected by tests).
 */
export function endRunBegun(operationId: string, now: Date = new Date()): void {
  const orgId = begunHere.get(operationId);
  if (orgId === undefined) return;
  begunHere.delete(operationId);
  noteStorageEnded(orgId, operationId, { now });
}

/**
 * What a gate let a run through to write: in MB, and what it weighed a record
 * of each object at, in bytes (`rowBytesOf`), which its end is weighed by.
 */
export interface RunEstimate {
  mb: number;
  rowBytes?: Readonly<Record<string, number>>;
}

/**
 * Note, as a gate lets a run through and before its first write, what the
 * run is about to write to its org, in MB, under its operation: until its end
 * is noted ({@link noteRunWritten}), its operation is over
 * ({@link endRunBegun}) or its process is gone, the storage gates of that org
 * take it off what `/limits` says. Two runs into one org at once
 * did not see each other: the second read room the first was about to take.
 * Given what the gate weighed a record of each object at, what the run wrote
 * is weighed so once it ends: a person account at 4 KB, not as any account.
 * Never throws.
 */
export function noteRunBegun(
  run: Pick<WriteRun, 'action' | 'orgId' | 'operationId'>,
  estimate: number | RunEstimate,
  now: Date = new Date(),
): void {
  if (!RECORD_WRITES.has(run.action)) return;
  const { mb, rowBytes } = typeof estimate === 'number' ? { mb: estimate } : estimate;
  noteStorageBegun(run.orgId, run.operationId, mb, {
    now,
    ...(rowBytes !== undefined ? { rowBytes } : {}),
  });
  begunHere.set(run.operationId, run.orgId);
}

/**
 * Record one write run: its entry in the audit trail, and its lineage.
 *
 * The one call every path that writes to an org makes, once per run, when
 * the run ends — or when it is stopped before it starts: by Production
 * Guard, or by a check of the path's own, which names itself by `code`. Nothing
 * of the data goes in: object names and counts, the org, the outcome, the
 * guard's decision, the user as a hash of the username ({@link auditUserKey})
 * and, for a path that says it, how the run was set up. Error messages stay
 * out too, because a Salesforce error can quote the value it refused.
 *
 * Never throws. A run is over by the time it is recorded, and a failure to
 * record it is logged rather than turned into a failure of the run.
 *
 * @param deps - Store, org lookup and log.
 * @param run - What the run did.
 * @param now - When it ended (injected by tests).
 */
export function recordWriteRun(deps: AuditDeps, run: WriteRun, now: Date = new Date()): void {
  try {
    // `safety.auditLogging` is the switch a user turns off to have Production
    // Guard's decisions recorded nowhere. Off, a run is recorded without the
    // decision, and a run the guard stopped — nothing but its decision — is
    // not recorded at all. A run a check of the path's own stopped is no
    // decision of the guard's, and is recorded all the same.
    const decisionsKept =
      deps.services?.getSandforgeSetting?.<boolean>('safety.auditLogging', true) !== false;
    // Its end is noted all the same: what its gate noted as it let it
    // through is closed, recorded or not. Returned before it, a run the
    // guard stopped stayed "still writing" to the gates of its org.
    if (!decisionsKept && run.outcome === 'stopped' && run.code === undefined) {
      noteRunWritten(run, now);
      return;
    }

    const timestamp = now.toISOString();
    const target = deps.orgManager.getOrg(run.orgId);
    const orgAlias = target ? orgDisplayName(target) : undefined;
    const userId = auditUserKey(target?.username);
    const sourceOrgId = run.source?.origin === 'org' ? run.source.orgId : undefined;
    const sourceOrg = sourceOrgId !== undefined ? deps.orgManager.getOrg(sourceOrgId) : undefined;
    const sourceOrgAlias = sourceOrg ? orgDisplayName(sourceOrg) : undefined;
    const objects = run.objects ?? [];
    noteRunWritten(run, now);

    new AuditTrailStore(deps.configStore).append({
      id: crypto.randomUUID(),
      action: run.action,
      module: run.module,
      orgId: run.orgId,
      ...(orgAlias ? { orgAlias } : {}),
      ...(sourceOrgId !== undefined ? { sourceOrgId } : {}),
      ...(sourceOrgAlias ? { sourceOrgAlias } : {}),
      operationId: run.operationId,
      outcome: run.outcome,
      ...(decisionsKept && run.guard ? { guard: run.guard } : {}),
      objects: [...objects],
      ...(run.leftBy ? { leftBy: run.leftBy } : {}),
      ...(userId ? { userId } : {}),
      ...(run.context ? { context: run.context } : {}),
      ...(run.verdict ? { verdict: run.verdict } : {}),
      ...(run.muted ? { muted: run.muted } : {}),
      ...(run.checkpointId ? { checkpointId: run.checkpointId } : {}),
      ...(run.beforeRun ? { beforeRun: { ...run.beforeRun } } : {}),
      ...(run.fit ? { fit: { ...run.fit } } : {}),
      details: { ...run.details, ...(run.code ? { code: run.code } : {}) },
      timestamp,
    });

    if (!run.source) return;
    const graph = buildLineageGraph({
      operationId: run.operationId,
      module: run.module,
      action: run.action,
      source:
        run.source.origin === 'org'
          ? {
              origin: 'org',
              orgId: run.source.orgId,
              label: sourceOrgAlias ?? run.source.orgId,
            }
          : { origin: run.source.origin, label: run.source.label ?? '' },
      target: { label: orgAlias ?? run.orgId, orgId: run.orgId },
      objects: carriedCounts(objects, run.carried),
      generatedAt: timestamp,
    });
    if (graph) new LineageStore(deps.configStore).save(graph);
  } catch (err: unknown) {
    deps.log(
      `[WARN] audit trail: run ${run.operationId} was not recorded — ${extractErrorMessage(err)}`,
    );
  }
}

/**
 * Per object, what the lineage counts: the run's id map when it has one,
 * otherwise what it wrote.
 */
function carriedCounts(
  objects: readonly AuditObjectCounts[],
  carried: Readonly<Record<string, number>> | undefined,
): Array<{ objectApiName: string; records: number }> {
  if (carried) {
    return Object.entries(carried).map(([objectApiName, records]) => ({ objectApiName, records }));
  }
  return objects.map((o) => ({
    objectApiName: o.objectApiName,
    records: o.created + o.updated + (o.upserted ?? 0),
  }));
}

/** An object's counts with nothing in them yet, to fill in. */
export function emptyCounts(objectApiName: string): AuditObjectCounts {
  return { objectApiName, created: 0, updated: 0, deleted: 0, failed: 0 };
}
