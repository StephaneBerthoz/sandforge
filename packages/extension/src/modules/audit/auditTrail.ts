import { createHash } from 'node:crypto';

import type {
  AuditAction,
  AuditBeforeRun,
  AuditFacets,
  AuditFit,
  AuditOrgReaction,
  AuditMutedAutomation,
  AuditLogEntry,
  AuditObjectCounts,
  AuditOutcome,
  AuditRunContext,
  AuditSurface,
  ForgeVerificationVerdict,
  GuardDecision,
  LineageOrigin,
  SalesforceOrg,
} from '@sandforge/shared';
import { AUDIT_TRAIL_LIMIT, orgDisplayName } from '@sandforge/shared';

import { asOneChange, type ConfigStore } from '../../core/storage/ConfigStore.js';
import type { Services } from '../../services.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { buildLineageGraph, LineageStore } from './lineage.js';
import { isOfOrg } from './auditOrgKeys.js';
import { appendDiskAuditEntry, auditTrailFolderOf, sharedSurfaceOf } from './diskAuditTrail.js';
import {
  noteStorageBegun,
  noteStorageEnded,
  noteStorageWritten,
  writtenOfCounts,
  type RunAim,
} from '../forge/storageWritten.js';
import { LOADS_OF_A_SAS } from '../frozendataset/otherSasLoads.js';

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
  /** The entries of that org, an Organization Id in either form (`auditOrgKeys.ts`). */
  orgId?: string;
  /**
   * The entries of any of these ids, in place of `orgId`: the keys of a
   * registered org (`auditOrgKeysOf`), which a refreshed sandbox's runs are
   * filed under apart.
   */
  orgIds?: readonly string[];
  /** The entries from then on, an ISO date: what Home counts over its last seven days. */
  since?: string;
  /**
   * Only the runs that wrote to their org ({@link wroteToOrg}): what Home and
   * the launcher count and name under "Runs that wrote to". Of an org asked
   * for, those told to be its own: one filed under an alias, and only thought
   * to be of that org (`likelyOrgId`), is not said to have written to it.
   */
  writesOnly?: boolean;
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
 * An entry is added once, when its run ends, and never edited. One kind is
 * added twice, under the same id: a run its org goes on with whatever becomes
 * of SandForge, first as left running (`recordRunUnderWay`), then as it ended,
 * which takes the first one's place.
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
    private readonly configStore: Pick<ConfigStore, 'get' | 'set'> &
      Partial<Pick<ConfigStore, 'exclusively'>>,
    private readonly limit: number = AUDIT_TRAIL_LIMIT,
  ) {}

  /** Add one entry after the others, in place of the one of the same id, if there is one. */
  append(entry: AuditLogEntry): void {
    asOneChange(this.configStore, () => {
      const entries = this.read().filter(({ id }) => id !== entry.id);
      entries.push(entry);
      this.configStore.set(AUDIT_TRAIL_KEY, entries.slice(-this.limit), AUDIT_TRAIL_CATEGORY);
    });
  }

  /**
   * Part of the trail, newest first.
   *
   * @param query - Module and org to keep (both optional), and the page.
   * @returns The page, the number of entries the filter matches, and the
   *   modules and orgs of the whole trail — which a page cannot tell.
   */
  list(query: AuditQuery = {}): AuditPage {
    return pageOf(this.read().reverse(), query);
  }

  /** What is stored, oldest first, with anything unreadable left out. */
  read(): AuditLogEntry[] {
    const raw = this.configStore.get<unknown>(AUDIT_TRAIL_KEY);
    return Array.isArray(raw) ? raw.filter(isAuditEntry) : [];
  }
}

/**
 * Part of a trail, newest first: the entries of a module, an org and a time
 * on, when asked, and the page asked of them.
 *
 * @param newestFirst - The whole trail, newest first.
 * @returns The page, the number of entries the filter matches, and the
 *   modules and orgs of the whole trail — which a page cannot tell.
 */
export function pageOf(newestFirst: readonly AuditLogEntry[], query: AuditQuery = {}): AuditPage {
  const since = query.since !== undefined ? Date.parse(query.since) : undefined;
  const orgKeys = query.orgIds ?? (query.orgId !== undefined ? [query.orgId] : undefined);
  const matching = newestFirst.filter(
    (entry) =>
      (query.module === undefined || entry.module === query.module) &&
      (orgKeys === undefined ||
        isOfOrg(entry.orgId, orgKeys) ||
        (query.writesOnly !== true && isOfOrg(entry.likelyOrgId, orgKeys))) &&
      (since === undefined || Number.isNaN(since) || Date.parse(entry.timestamp) >= since) &&
      (query.writesOnly !== true || wroteToOrg(entry)),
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

/**
 * Modules and orgs of the trail, an org under the alias it was last recorded
 * with. A run only thought to be of an org is offered with that org's: its
 * alias is no org apart.
 */
function facetsOf(newestFirst: readonly AuditLogEntry[]): AuditFacets {
  const modules = new Set<string>();
  const orgs = new Map<string, string | undefined>();
  for (const entry of newestFirst) {
    modules.add(entry.module);
    const orgId = entry.likelyOrgId ?? entry.orgId;
    if (orgId === undefined) continue;
    // A run asked for by a username names no alias: an older one that does names the org.
    orgs.set(orgId, orgs.get(orgId) ?? entry.orgAlias);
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
  | { origin: 'org'; orgId: string }
  | { origin: Exclude<LineageOrigin, 'org'>; label?: string };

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
  /** The org the run wrote to, by its id: an alias is no id (`runOrgIdOf`). */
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
   * What a run that ended well brought its org to, for one toward the same
   * that was killed before to be told as finished. Not in the entry.
   */
  reached?: RunAim;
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
  /** What the target's automation did because of the run, read as it ended: counts only. */
  orgReaction?: AuditOrgReaction;
  /** The entry that had it as left running ({@link recordRunUnderWay}), which this one replaces. */
  replaces?: string;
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
 * The runs noted where the extension and the command lines both read them, as
 * they begin and as they end ({@link noteRunBegun}): those that create or
 * delete records, and a masking, which weighs nothing in a storage check and
 * writes in its org all the same. Named by the trail alone, once it ended, a
 * masking still running or killed was no run of the window to a removal's
 * sweep, which took what was tied to nothing.
 */
const NOTED_WRITES: ReadonlySet<AuditAction> = new Set<AuditAction>([
  ...RECORD_WRITES,
  'anonymize_execute',
]);

/**
 * The actions of a run that writes to its org: those that create or delete
 * records ({@link RECORD_WRITES}), and a masking, a metadata deployment and a
 * setup of the users of a sandbox, which change what is there. A
 * verification, a rehearsal, which rolls back what it writes, a take, an
 * export or an import of a checkpoint, a backup, a comparison and a pipeline,
 * whose steps record their own runs, write nothing to it.
 */
const WRITING_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  ...RECORD_WRITES,
  'anonymize_execute',
  'metadata_deploy',
  'users_apply',
]);

/**
 * The writes the audit trail alone keeps of: what no run file names, for the
 * sweep of another module's run, which counts the run all the same. Each entry
 * says when its run began ({@link noteRunBegun}), so one that wrote in the
 * window is seen however long after it ended. An entry of a version before
 * 1.96.0 dates the end alone, but for a load. A run that has not ended, or
 * was killed, has no entry: it is read where it was noted as it began
 * (`notedRunsOn`).
 *
 * An Autopilot run keeps a file, which its own removal reads, and is one of
 * them all the same: a file that takes nothing stops no such run, so what it
 * does not name may be the run's.
 */
export const WRITES_WITH_NO_RUN_FILE: ReadonlySet<AuditAction> = new Set<AuditAction>([
  'autopilot_execute',
  'anonymize_execute',
  'subject_erase',
  'backup_restore',
  'checkpoint_rewind',
  'checkpoint_undo',
  // A load, a replay of a checkpoint among them, keeps its mapping in its sas
  // folder, which another module's sweep does not know.
  ...LOADS_OF_A_SAS,
]);

/**
 * The runs that keep a file of the records they create, each where the side
 * that ran it does: in the editor's storage for the extension's, in the
 * journal folder for a command line's. The sweep of a run's removal reads the
 * files of its own side, and is told of the others' by the note each made as it
 * began (`notedRunsOn`).
 */
export const WRITES_WITH_A_RUN_FILE: ReadonlySet<AuditAction> = new Set<AuditAction>([
  'forge_execute',
  'sync_execute',
  'seed_execute',
  'seed_csv_import',
  'seed_clone',
  // A Real-Time session keeps a Sync run's.
  'realtime_sync',
]);

/**
 * Whether an entry is of a run that wrote to its org: an action that writes
 * ({@link WRITING_ACTIONS}), not stopped before its first write. A failed run
 * is one: it tried, and the org may hold part of it. What Home counts under
 * "Runs that wrote to" and the launcher's Activity line names: they counted
 * verifications, takes and runs Production Guard refused.
 */
export function wroteToOrg(entry: Pick<AuditLogEntry, 'action' | 'outcome'>): boolean {
  return WRITING_ACTIONS.has(entry.action) && entry.outcome !== 'stopped';
}

/**
 * Whether the counts of a run name every object records were written of
 * because of it: it ended well, and the read of its org after it found none
 * the target's automation made, or the run itself in a call no answer came
 * for. A seed of accounts whose automation opened tasks was said to have
 * written accounts alone, and one of its tasks could be taken for another
 * run's.
 */
function countsAllWritten({
  outcome,
  orgReaction,
}: Partial<Pick<WriteRun, 'outcome' | 'orgReaction'>>): boolean {
  const { made = [], late = [], untied = [], ofCalls = [] } = orgReaction ?? {};
  return outcome === 'success' && made.length + late.length + untied.length + ofCalls.length === 0;
}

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
  run: Pick<WriteRun, 'action' | 'orgId' | 'objects' | 'reached' | 'orgReaction'> &
    Partial<Pick<WriteRun, 'operationId' | 'outcome'>>,
  now: Date = new Date(),
): void {
  const begun = begunAs(run);
  if (begun) begun.ended = true;
  if (!NOTED_WRITES.has(run.action)) return;
  const wrote = writtenOfCounts(run.objects ?? []);
  const over = (run.objects ?? []).flatMap(({ objectApiName, created, updated, upserted = 0 }) =>
    created + updated + upserted > 0 && !wrote[objectApiName] ? [objectApiName] : [],
  );
  noteStorageWritten(run.orgId, wrote, {
    now,
    over: [...new Set(over)],
    whole: countsAllWritten(run),
    ...(run.operationId !== undefined ? { run: run.operationId } : {}),
    ...(run.reached !== undefined ? { reached: run.reached } : {}),
  });
}

/** A run this process noted as begun: what it does, the org it writes to, since when. */
interface RunBegun {
  action: AuditAction;
  orgId: string;
  at: string;
  /** Its end is noted ({@link noteRunWritten}). */
  ended?: true;
}

/**
 * The runs this process noted as begun ({@link noteRunBegun}), by operation:
 * those that ended stay, as a command line notes what a run wrote before it
 * makes its entry, which says when the run began.
 */
const begunHere = new Map<string, RunBegun>();

/**
 * What a run was noted as begun with, or undefined: a checkpoint taken for a
 * run, recorded under its operation, is not that run.
 */
function begunAs(run: Pick<WriteRun, 'action'> & { operationId?: string }): RunBegun | undefined {
  const begun = run.operationId !== undefined ? begunHere.get(run.operationId) : undefined;
  return begun?.action === run.action ? begun : undefined;
}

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
  const begun = begunHere.get(operationId);
  if (begun === undefined || begun.ended) return;
  begun.ended = true;
  noteStorageEnded(begun.orgId, operationId, { now });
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
 *
 * Its entry says when it began ({@link auditEntryOf}), a run no gate weighed
 * included, as a restore or a masking, given 0: the sweep of a run it wrote
 * beside tells by it that it did (`auditedRunsOf`). While no entry and no file
 * that sweep reads names it, it is told of it by this note (`notedRunsOn`):
 * with the sas it writes to, for a load (`sasMarkOf`), which tells its own
 * from another's, and with the id its journal or its file has, `keptAs`, for
 * a run whose removal knows it by another than its operation's; and with what
 * it brings its org to, `aim`, for one a later run finishes once it is killed.
 * Never throws.
 */
export function noteRunBegun(
  run: Pick<WriteRun, 'action' | 'orgId' | 'operationId'> & {
    sas?: string;
    keptAs?: string;
    aim?: RunAim;
  },
  estimate: number | RunEstimate,
  now: Date = new Date(),
): void {
  const begun = begunAs(run);
  // Noted again as it goes on, it began at the first.
  if (begun === undefined || begun.ended) {
    begunHere.set(run.operationId, {
      action: run.action,
      orgId: run.orgId,
      at: now.toISOString(),
    });
  }
  if (!NOTED_WRITES.has(run.action)) return;
  const { mb, rowBytes } = typeof estimate === 'number' ? { mb: estimate } : estimate;
  noteStorageBegun(run.orgId, run.operationId, mb, {
    now,
    ...(rowBytes !== undefined ? { rowBytes } : {}),
    ...(WRITES_WITH_NO_RUN_FILE.has(run.action) || WRITES_WITH_A_RUN_FILE.has(run.action)
      ? { action: run.action }
      : {}),
    ...(run.sas !== undefined ? { sas: run.sas } : {}),
    ...(run.keptAs !== undefined ? { keptAs: run.keptAs } : {}),
    ...(run.aim !== undefined ? { aim: run.aim } : {}),
  });
}

/**
 * The entry a run is recorded with ({@link recordWriteRun}), or nothing for
 * a run Production Guard stopped while `safety.auditLogging` is off.
 *
 * Nothing of the data goes in: object names and counts, the org, the
 * outcome, the guard's decision, the user as a hash of the username
 * ({@link auditUserKey}), when a run that wrote began, where this process
 * noted it ({@link noteRunBegun}) and the run does not say it itself, and, for
 * a path that says it, how the run was set up.
 * Error messages stay out too, because a Salesforce error can quote the value
 * it refused.
 *
 * @param deps - The org lookup, and the settings `safety.auditLogging` is read from.
 * @param run - What the run did.
 * @param now - When it ended (injected by tests).
 */
export function auditEntryOf(
  deps: Pick<AuditDeps, 'orgManager' | 'services'>,
  run: WriteRun,
  now: Date = new Date(),
): AuditLogEntry | undefined {
  // `safety.auditLogging` is the switch a user turns off to have Production
  // Guard's decisions recorded nowhere. Off, a run is recorded without the
  // decision, and a run the guard stopped — nothing but its decision — is
  // not recorded at all. A run a check of the path's own stopped is no
  // decision of the guard's, and is recorded all the same.
  const decisionsKept =
    deps.services?.getSandforgeSetting?.<boolean>('safety.auditLogging', true) !== false;
  if (!decisionsKept && run.outcome === 'stopped' && run.code === undefined) return undefined;

  const target = deps.orgManager.getOrg(run.orgId);
  const orgAlias = target ? orgDisplayName(target) : undefined;
  const userId = auditUserKey(target?.username);
  const sourceOrgId = run.source?.origin === 'org' ? run.source.orgId : undefined;
  const sourceOrg = sourceOrgId !== undefined ? deps.orgManager.getOrg(sourceOrgId) : undefined;
  const sourceOrgAlias = sourceOrg ? orgDisplayName(sourceOrg) : undefined;
  const startedAt = run.outcome === 'stopped' ? undefined : begunAs(run)?.at;
  return {
    id: run.replaces ?? crypto.randomUUID(),
    action: run.action,
    module: run.module,
    orgId: run.orgId,
    ...(orgAlias ? { orgAlias } : {}),
    ...(sourceOrgId !== undefined ? { sourceOrgId } : {}),
    ...(sourceOrgAlias ? { sourceOrgAlias } : {}),
    operationId: run.operationId,
    outcome: run.outcome,
    ...(decisionsKept && run.guard ? { guard: run.guard } : {}),
    objects: [...(run.objects ?? [])],
    ...(run.leftBy ? { leftBy: run.leftBy } : {}),
    ...(userId ? { userId } : {}),
    ...(run.context ? { context: run.context } : {}),
    ...(run.verdict ? { verdict: run.verdict } : {}),
    ...(run.muted ? { muted: run.muted } : {}),
    ...(run.checkpointId ? { checkpointId: run.checkpointId } : {}),
    ...(run.beforeRun ? { beforeRun: { ...run.beforeRun } } : {}),
    ...(run.fit ? { fit: { ...run.fit } } : {}),
    ...(run.orgReaction ? { orgReaction: run.orgReaction } : {}),
    details: {
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...run.details,
      ...(run.code ? { code: run.code } : {}),
    },
    timestamp: now.toISOString(),
  };
}

/** Told each entry this process records, once it is kept. */
type RunRecordedListener = (entry: AuditLogEntry) => void;

const recordedListeners = new Set<RunRecordedListener>();

/**
 * Be told each run this process records ({@link recordWriteRun}), once its
 * entry is kept: what the editor ticks the walkthrough's Fill step on.
 *
 * @returns What stops the telling.
 */
export function onRunRecorded(listener: RunRecordedListener): () => void {
  recordedListeners.add(listener);
  return () => {
    recordedListeners.delete(listener);
  };
}

/**
 * Record one write run: its entry in the audit trail, and its lineage.
 *
 * The one call every path that writes to an org makes, once per run, when
 * the run ends — or, for one the org goes on with, after
 * {@link recordRunUnderWay} — or when it is stopped before it starts: by Production
 * Guard, or by a check of the path's own, which names itself by `code`. What
 * the entry holds is {@link auditEntryOf}'s.
 *
 * A command line's store (`fileConfigStore`) has the entry added to this
 * machine's trail on disk too, marked by where the run was started
 * (`diskAuditTrail.ts`): Reports lists it beside the panel's own entries.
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
    const entry = auditEntryOf(deps, run, now);
    // Its end is noted all the same: what its gate noted as it let it
    // through is closed, recorded or not. Returned before it, a run the
    // guard stopped stayed "still writing" to the gates of its org.
    noteRunWritten(run, now);
    if (!entry) return;

    keepEntry(deps, entry);
    for (const listener of recordedListeners) {
      try {
        listener(entry);
      } catch {
        // A listener's failure is its own: the run is recorded.
      }
    }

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
              label: entry.sourceOrgAlias ?? run.source.orgId,
            }
          : { origin: run.source.origin, label: run.source.label ?? '' },
      target: { label: entry.orgAlias ?? run.orgId, orgId: run.orgId },
      objects: carriedCounts(entry.objects ?? [], run.carried),
      generatedAt: entry.timestamp,
    });
    if (graph) new LineageStore(deps.configStore).save(graph);
  } catch (err: unknown) {
    notRecorded(deps, run, err);
  }
}

/**
 * Record a run its org goes on with whatever becomes of SandForge — a
 * metadata deployment — as left running there, as soon as the org took it:
 * a window closed, reloaded or killed in its middle left no entry of it at
 * all. Its end replaces the entry ({@link WriteRun.replaces}); until then no
 * one listening is told and no lineage is kept, as the run has not ended.
 *
 * Never throws, as {@link recordWriteRun} never does.
 *
 * @returns The entry's id, or undefined when it could not be kept: the end is
 *   then recorded on its own.
 */
export function recordRunUnderWay(
  deps: AuditDeps,
  run: Omit<WriteRun, 'outcome' | 'replaces'>,
  now: Date = new Date(),
): string | undefined {
  try {
    const entry = auditEntryOf(deps, { ...run, outcome: 'unsettled' }, now);
    if (!entry) return undefined;
    keepEntry(deps, entry);
    return entry.id;
  } catch (err: unknown) {
    notRecorded(deps, run, err);
    return undefined;
  }
}

/** Keep an entry in the store, and in this machine's trail on disk for a command line's store. */
function keepEntry(deps: Pick<AuditDeps, 'configStore' | 'log'>, entry: AuditLogEntry): void {
  new AuditTrailStore(deps.configStore).append(entry);
  const surface = sharedSurfaceOf(deps.configStore);
  if (surface !== undefined) shareOnDisk(deps, entry, surface);
}

/** Say in the log a run that could not be recorded, and why. */
function notRecorded(
  deps: Pick<AuditDeps, 'log'>,
  run: Pick<WriteRun, 'operationId'>,
  err: unknown,
): void {
  deps.log(
    `[WARN] audit trail: run ${run.operationId} was not recorded — ${extractErrorMessage(err)}`,
  );
}

/**
 * Add an entry a command line's store kept to this machine's trail on disk.
 * A trail that cannot be written is said apart: the entry is kept in the
 * store all the same.
 */
function shareOnDisk(
  deps: Pick<AuditDeps, 'log'>,
  entry: AuditLogEntry,
  surface: Exclude<AuditSurface, 'panel'>,
): void {
  const folder = auditTrailFolderOf();
  try {
    appendDiskAuditEntry(folder, entry, surface);
  } catch (err: unknown) {
    deps.log(
      `[WARN] audit trail: run ${entry.operationId ?? entry.id} was not added to this ` +
        `machine's trail in ${folder} — ${extractErrorMessage(err)}`,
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
