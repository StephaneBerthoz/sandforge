import type {
  CallStaysWhy,
  ForgeRemovalSteps,
  ForgeTargetAutomation,
  GuardDecision,
  RunRemovalRefusalFacts,
  SyncRemovalResult,
  SyncRunRemovalInfo,
} from '@sandforge/shared';
import {
  actNote,
  auditMutedOf,
  guardTierOf,
  removalStepsWithSweep,
  removalStepsWrites,
  type MutedAutomation,
} from '@sandforge/shared';
import {
  isMuteRefusedError,
  muteForRun,
  muteOrgOf,
  type HeldMute,
  type MuteLeaseOptions,
  type RunMute,
} from '../../modules/forge/AutomationMuteLease.js';
import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import {
  ABORTED_BEFORE_START,
  GUARD_REFUSAL,
  PRODUCTION_GUARD_MISSING,
  buildResponse,
  sendHandlerError,
  sendNotification,
  sendOperationCompleted,
  sendOperationProgress,
  sendOperationStarted,
  undeletableAsker,
} from './HandlerTypes.js';
import {
  validatePayload,
  syncEarlierCopiesPayloadSchema,
  syncRemovalInfoPayloadSchema,
  syncRemovalListPayloadSchema,
  syncRemoveAutomationPayloadSchema,
  syncRemoveMaskingsPayloadSchema,
  syncRemovePayloadSchema,
  syncRemoveSweepPayloadSchema,
} from '../validatePayload.js';
import { countInTargetOver } from '../../core/common/earlierCopies.js';
import { alongCounts } from '../../modules/sync/broughtAlong.js';
import { earlierCopiesOf } from '../../modules/sync/syncEarlierCopies.js';
import { maskingsAheadOfRemoval } from '../../modules/sync/removalMaskingsAhead.js';
import type {
  BackgroundOperationRegistry,
  PendingStart,
} from '../../core/engine/BackgroundOperationRegistry.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import type { ProductionGuard, SafetyTier } from '../../core/precheck/ProductionGuard.js';
import { TimeoutError, TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { recordWriteRun } from '../../modules/audit/auditTrail.js';
import { stoppedByFile } from '../../modules/audit/stoppedByFile.js';
import { type MaskingsTold, maskingsNotified } from '../../modules/dataops/maskingsTold.js';
import { removalOrg, setBackToDraftOf } from '../../modules/forge/ForgeRunRemoval.js';
import { datesIn, type MovedDates } from '../../modules/forge/movedDates.js';
import { keptRunsRead } from '../../modules/forge/runsNotRead.js';
import {
  removalAuditObjects,
  removalAuditOutcome,
  removalStatusWithSweep,
} from '../../modules/forge/removalOutcome.js';
import { automationNames } from '../../modules/forge/changedWhileWriting.js';
import { earlierRunsOfTarget, type RunsOfAModule } from '../../modules/sync/earlierRunsOfTarget.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import type { SyncHistoryStore } from '../../modules/sync/SyncHistoryStore.js';
import {
  createdCount,
  deletedCount,
  overwrittenCount,
  SYNC_FILE_OBJECTS,
  syncRemovalPlan,
  syncRestorePlan,
  madeAgainCount,
  notComingBackCount,
  syncUndeletePlan,
  writtenAgainBy,
  type SyncRunCreations,
  type SyncRunKept,
  type SyncRunOverwritten,
} from '../../modules/sync/SyncRunCreations.js';
import { settleUnreadJobs } from '../../modules/sync/settledJobs.js';
import {
  earlierRunHolds,
  heldBeforeTheRun,
  removeSyncRun,
} from '../../modules/sync/SyncRunRemoval.js';
import {
  bringBackSteps,
  createCallOver,
  withRelationsStillKept,
} from '../../modules/sync/relationsMadeAgain.js';
import { syncRemovalWords } from '../../modules/sync/syncRunWords.js';
import { dataChangeOrgOfRegistry, keepDataChange } from '../../modules/dataops/dataChangesKept.js';
import {
  backupMaxAgeDays,
  putBackKept,
  type BackupTaken,
  type PutBackKept,
} from '../../modules/dataops/backupRetention.js';
import { withRestoreAudit, type BackupReader } from '../../modules/sync/SyncRunRestore.js';
import { answerJobsInFlight, jobAnsweredLines } from '../../modules/sync/inFlightJob.js';
import {
  callAfterSweep,
  orgClock,
  restCallUnderWay,
  restCallsOpen,
  sweepInputOfRun,
} from '../../modules/sync/inFlightCall.js';
import { statusLeavingRunOpen } from '../../modules/sync/removalLeftOpen.js';
import {
  brokeOf,
  callOfRemoval,
  goneOf,
  idsGivenBy,
  listedCallOf,
  nothingLeftRefusal,
} from './removalCall.js';
import { withUpsertsLookedFor, withUpsertsNamed } from '../../modules/sync/upsertsMadeAnew.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import { userUntold, wordGoesAlone } from '../../modules/sync/wordAlone.js';
import { THIS_HOST, writtenElsewhere, type RunWriterHost } from '../../modules/sync/runWriter.js';
import {
  duplicateSetsOfRemoval,
  objectsRemovedWithSets,
  seedSweepInput,
  statusWithSetsTaken,
  type DuplicateSetsOfRemoval,
} from '../../modules/seed/seedRunSweep.js';
import { DUPLICATE_SET_OBJECT } from '../../modules/forge/duplicateRecordSets.js';
import {
  listSweep,
  sweepAuditDetails,
  sweepAuditObjects,
  type SweepInput,
} from '../../modules/forge/ForgeRunSweep.js';
import {
  keptRunsOn,
  keptRunTies,
  removalSweepOf,
  sweepOrgOf,
  sweepRefusalCode,
  withoutPlatformCopies,
  withSweepFinds,
  type LocalRun,
  type OtherModuleRuns,
  type RemovalSweep,
} from './removalSweep.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import type { ReactionRead, ReactionRunOf } from './RunReactionHandler.js';
import { REACTION_NOT_KEPT, REACTION_RUNNING, keptReactionRun } from './keptReactionRun.js';

/** Message types handled by SyncRemovalHandler. */
const SYNC_REMOVAL_TYPES = new Set([
  'sync:removal:info',
  'sync:removal:list',
  'sync:remove',
  'sync:remove:sweep',
  'sync:remove:automation',
  'sync:remove:maskings',
  'sync:earlier-copies',
]);

/** How long the read of what the target's flows create may take, for a sweep: as Forge's. */
const SWEEP_AUTOMATION_TIMEOUT_MS = 60_000;

/** How long listing what a sweep would take may take: the automation read, then one read per object. */
const SWEEP_LIST_TIMEOUT_MS = 120_000;

/** How long the read of what a removal fires may take: as Forge's removal's. */
const REMOVAL_AUTOMATION_TIMEOUT_MS = 60_000;

/** How long reading back the job a run left under way may take: two reads of the job. */
const JOB_READ_TIMEOUT_MS = 60_000;

/** Why a run another window writes cannot be removed, until it ends. */
const RUNNING_ELSEWHERE =
  'The run is still writing in another window: undo what it wrote once it has ended there.';

/**
 * The removal of what a Sync run created, and what the page reads before it
 * asks for one.
 *
 * - `sync:removal:info` — what a run kept, what a removal would take, and why
 *   none can run when none can: read from what the run kept, nothing asked of
 *   the org but the Bulk API job a run whose window closed left under way,
 *   read back by its id (`withJobAnswered`).
 * - `sync:removal:list` — the runs whose creations are kept that no history
 *   entry holds: a run a closed window stopped before it ended, or one the
 *   history no longer lists. Removable all the same. With `realtime`, the
 *   sessions of the Real-Time tab instead, kept as runs are and named by no
 *   history entry either.
 * - `sync:remove:sweep` — what a sweep asked with the removal would take,
 *   read only, for the confirmation to list (`listSweep`).
 * - `sync:remove:automation` — what the target runs as the removal takes
 *   the run back, read only, for the confirmation to list
 *   (`firedOnRemovalStepsOf`).
 * - `sync:remove:maskings` — what the removal would do to the DataOps
 *   maskings left stopped on the target, read only, for the confirmation
 *   (`maskingsAheadOfRemoval`).
 * - `sync:remove` — the removal itself, its sweep first when asked: Forge's,
 *   on what the run kept (see `SyncRunRemoval`), judged by Production Guard
 *   as the delete it is, at the tier Forge's and Frozen's removals take the
 *   target for — a production org is refused, a Developer Edition is not —
 *   run on the registry and in Live Operations under the id of the request,
 *   where Cancel stops it between two calls to the org, and recorded in the
 *   audit trail whatever its outcome.
 *
 * The sweep is Forge's (`sweepParts`, through `removalSweepOf`), which Seed's
 * and Frozen's removals make too: what the target's automation made for the
 * run, as its user, tied to what it created or wrote over, and that it did
 * not write. A Sync of contacts into an
 * org whose flow opens a task on each new contact left those tasks behind
 * once the run was removed. The window is read back from the records the run
 * kept as created, as a Seed run's is: a run keeps its own clock's dates,
 * which a sweep never compares with the org's.
 */
export class SyncRemovalHandler implements DomainHandler {
  private creations?: SyncRunCreations;
  /** The Seed page's runs on an org, whose records a Sync may write over; none until set. */
  private seedRuns?: RunsOfAModule;
  /** The runs of the other modules on an org, for a sweep to be told of them; none until set. */
  private otherModuleRuns: OtherModuleRuns = () => Promise.resolve([]);
  /** The DataOps maskings left stopped on an org, which a removal tells; none until set. */
  private maskingRuns?: (orgId: string) => MaskingsTold | undefined;
  /** The DataOps backup store, where a run kept the values it wrote over. */
  private backups?: BackupReader;
  private registry?: BackgroundOperationRegistry;
  private liveTracker?: LiveOperationTracker;
  /** The runs being removed now: one removal at a time each. */
  private readonly removing = new Set<string>();
  private readonly configs: SyncConfigStore;
  /**
   * Reads what the target's flows create, for a sweep: a reader of the
   * handler's own, over its connections, loaded on its first read, as Seed's
   * removal reads it.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames, options) =>
      (await this.ownReader()).read(orgId, objectApiNames, options),
  };
  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /**
   * @param deps - Injected handler dependencies.
   * @param history - The sync history: which runs it still lists.
   * @param isRunning - Whether a run is still writing, in this window.
   * @param self - This window's process, as a run's file names the process
   *   writing it: a run another one alive writes is still writing too.
   */
  constructor(
    private readonly deps: HandlerDeps,
    private readonly history: Pick<SyncHistoryStore, 'list'>,
    private readonly isRunning: (runId: string) => boolean,
    private readonly self: RunWriterHost = THIS_HOST,
  ) {
    this.configs = new SyncConfigStore(deps.configStore);
  }

  /**
   * Whether another window writes the run now (`writtenElsewhere`): read as
   * one a closed window left, its open Bulk API job was aborted mid-upload
   * and its removal let through, which then never offered what it went on
   * to create.
   */
  private elsewhere(run: SyncRunKept): boolean {
    return !this.isRunning(run.runId) && writtenElsewhere(run, this.self);
  }

  /** Whether the run is still writing, in this window or in another. */
  private stillWriting(run: SyncRunKept): boolean {
    return this.isRunning(run.runId) || writtenElsewhere(run, this.self);
  }

  /** Where every run keeps what it created. */
  setRunCreations(store: SyncRunCreations): void {
    this.creations = store;
  }

  /** Where the seeds, CSV imports and copies keep theirs, noted what a removal gives back to them. */
  setSeedRuns(store: RunsOfAModule): void {
    this.seedRuns = store;
  }

  /** The DataOps backup store: a run's removal gives back from it what the run wrote over. */
  setBackupRecordStore(store: BackupReader): void {
    this.backups = store;
  }

  /** The registry a removal runs on, where Live Operations' Cancel reaches it. */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /** The Monitor's live operations, which list a removal while it runs. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /**
   * Another reader of the target's automation than the handler's own: the
   * objects the target's flows create as a run's records are written, which
   * the sweep of a run's removal looks at.
   */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** The handler's own reader of the target's automation, as Forge reads it, off the activation path. */
  private ownReader(): Promise<TargetAutomationReader> {
    this.reader ??= import('../../modules/forge/TargetAutomationReader.js').then(
      ({ TargetAutomationReader, targetAutomationQueries }) =>
        new TargetAutomationReader(
          targetAutomationQueries((orgId) =>
            getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager),
          ),
        ),
    );
    return this.reader;
  }

  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SYNC_REMOVAL_TYPES.has(msg.type)) return false;
    switch (msg.type) {
      case 'sync:removal:info':
        await this.handleInfo(msg);
        return true;
      case 'sync:removal:list':
        await this.handleList(msg);
        return true;
      case 'sync:remove':
        await this.handleRemove(msg);
        return true;
      case 'sync:remove:sweep':
        await this.handleSweepList(msg);
        return true;
      case 'sync:remove:automation':
        await this.handleRemovalAutomation(msg);
        return true;
      case 'sync:remove:maskings':
        await this.handleRemovalMaskings(msg);
        return true;
      case 'sync:earlier-copies':
        await this.handleEarlierCopies(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * The tier a removal takes the target for: the one the run's writes, a
   * Forge removal and a Frozen removal take it for (`guardTierOf`). A
   * Developer Edition says IsSandbox false while it holds nobody's business;
   * Sync writes to one as to a sandbox, and refused its removal, the run's own
   * records would be left there with no way to take them back. A production
   * org of any other edition, or of an edition not known, stays production,
   * and the removal is refused with the guard's reason.
   */
  private tierOf(targetOrgId: string): SafetyTier {
    const org = this.deps.orgManager.getOrg(targetOrgId);
    return guardTierOf(org);
  }

  /**
   * What a run kept, as the page reads it, and why no removal can run when
   * none can; with `runs`, every run kept, the later runs of its target that
   * wrote its records again.
   */
  private infoOf(
    run: SyncRunKept,
    runs: readonly SyncRunKept[] = [],
    jobStates?: JobStates,
    byFile = stoppedByFile(this.deps.configStore),
  ): SyncRunRemovalInfo {
    const plan = syncRemovalPlan(run);
    const callOpen = restCallUnderWay(run);
    const again = writtenAgainBy(run, runs);
    const left = plan.map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length }));
    const back = syncRestorePlan(run);
    const kept = this.keptBack(back);
    const overwritten = overwrittenCount(run);
    const deleted = deletedCount(run);
    const asKept = withRelationsStillKept(run, this.backupMeta);
    const lost = notComingBackCount(asKept);
    const remade = madeAgainCount(asKept);
    const bringBack = syncUndeletePlan(asKept);
    const info: SyncRunRemovalInfo = {
      runId: run.runId,
      configId: run.configId,
      configName: run.configName,
      sourceOrgId: run.sourceOrgId,
      targetOrgId: run.targetOrgId,
      startedAt: run.startedAt,
      ...(run.end ? { endedAt: run.end.at } : {}),
      // Why, when its own file stopped it: said by the audit trail alone, the
      // file taking no more lines.
      ...(byFile.run(run.runId) ? { stoppedByFile: true as const } : {}),
      // The REST call alone, under way or broken once out: its sweep settles
      // it. A Bulk API job is read back by its id, or accepted from the
      // command line (`jobs`).
      ...(callOpen
        ? {
            inFlight: {
              objectApiName: callOpen.objectApiName,
              rows: callOpen.rows,
              at: callOpen.at,
              ...brokeOf(callOpen),
              ...goneOf(callOpen),
            },
            // No list can look for its user: the card names the word, where
            // the command line takes it alone (`wordGoesAlone`). Told so of a
            // run with a job unanswered, the card named a word refused there.
            ...(userUntold(run) && wordGoesAlone(run) ? { userUntold: true as const } : {}),
          }
        : {}),
      ...((run.jobs ?? []).length > 0
        ? {
            jobs: (run.jobs ?? []).map((job) => {
              const state = job.job !== undefined ? jobStates?.get(job.job) : undefined;
              return {
                objectApiName: job.objectApiName,
                rows: job.rows,
                job: job.job ?? '',
                ...(state ? { state } : {}),
              };
            }),
          }
        : {}),
      // What the command line's removal is handed: of a job, to accept it;
      // of a call, to list its window where the page's sweep is refused.
      ...(((run.jobs ?? []).length > 0 || callOpen) && this.creations
        ? { runFile: this.creations.pathOf(run.runId) }
        : {}),
      ...(this.elsewhere(run) ? { runningElsewhere: true as const } : {}),
      ...(run.realtime ? { realtime: true as const } : {}),
      created: createdCount(run),
      left,
      ...(overwritten > 0 ? { overwritten } : {}),
      ...(kept.kept.length > 0
        ? {
            putBack: kept.kept.map(({ objectApiName, ids }) => ({
              objectApiName,
              count: ids.length,
            })),
            ...(kept.keptUntil !== undefined ? { putBackKeptUntil: kept.keptUntil } : {}),
          }
        : {}),
      ...(kept.notKept > 0 ? { putBackNotKept: kept.notKept } : {}),
      ...(deleted > 0 ? { deleted } : {}),
      ...(lost > 0 ? { deletedNotComingBack: lost } : {}),
      ...(remade > 0 ? { deletedMadeAgain: remade } : {}),
      ...(run.unkept
        ? {
            notKeptEncrypted: run.unkept.flatMap(({ objectApiName, fields }) =>
              fields.map((field) => `${objectApiName}.${field}`),
            ),
            ...(run.encryptedUnread !== undefined ? { encryptedUnread: run.encryptedUnread } : {}),
          }
        : {}),
      ...(bringBack.length > 0
        ? {
            bringBack: bringBack.map(
              ({ objectApiName, ids, notComingBack = 0, madeAgain = 0, along }) => ({
                objectApiName,
                count: ids.length - notComingBack - madeAgain,
                ...(notComingBack > 0 ? { notComingBack } : {}),
                ...(madeAgain > 0 ? { madeAgain } : {}),
                ...(along ? { along: alongCounts(along) } : {}),
              }),
            ),
          }
        : {}),
      ...(run.removal?.undo ? { removed: run.removal.undo } : {}),
      ...(again.length > 0 ? { writtenAgain: again } : {}),
    };
    // Once a removal marked it: what one taking every record again would
    // take, should an undo of a rewind have brought back what it found gone.
    const every = run.removal?.undo ? syncRemovalPlan(run, true) : [];
    const listed: SyncRunRemovalInfo =
      every.length > 0
        ? {
            ...info,
            createdByObject: every.map(({ objectApiName, ids }) => ({
              objectApiName,
              count: ids.length,
            })),
          }
        : info;
    const offered = plan.length > 0 || back.length > 0 || bringBack.length > 0 ? plan : every;
    if (offered.length === 0 && back.length === 0 && bringBack.length === 0) {
      // A run that names its call alone: its removal's one write is the
      // sweep's delete on the call's object, judged as that delete. Offered
      // without it, the button of a run into a production org led to a sweep
      // Production Guard refused, and the card to deleting by hand there.
      if (!callOpen) return listed;
      const refusal = this.refusalOf(run, [], [], this.sweepGuardRequestOf(run));
      return refusal ? { ...listed, refusal } : listed;
    }
    const refusal = this.refusalOf(run, offered, [...back, ...bringBack]);
    if (refusal) return { ...listed, refusal, ...idsGivenBy(refusal, run, this.creations) };
    // A removal that only gives values back goes in a production org, where
    // the sweep of its call is a delete: offered ticked, the sweep was refused
    // there, and the call stayed named with no way out said.
    const sweepRefused =
      callOpen !== undefined &&
      this.refusalOf(run, [], [], this.sweepGuardRequestOf(run))?.code === 'GUARD_BLOCKED';
    return sweepRefused ? { ...listed, sweepRefused } : listed;
  }

  /**
   * What Production Guard judges the sweep of a run that names its calls
   * alone as: a delete, on their objects, of at most their rows, as the
   * sweep asks it before its first delete (`removalSweepOf`).
   */
  private sweepGuardRequestOf(run: SyncRunKept): Parameters<ProductionGuard['check']>[0] {
    const calls = restCallsOpen(run);
    return {
      orgId: run.targetOrgId,
      orgTier: this.tierOf(run.targetOrgId),
      operation: 'delete',
      objectName: [...new Set(calls.map((call) => call.objectApiName))].join(', '),
      recordCount: { atMost: calls.reduce((sum, call) => sum + call.rows, 0) },
      module: 'sync',
    };
  }

  /**
   * What a removal gives back of what the run wrote over: what the backup
   * store still keeps of it. The retention takes a run's backup at its age,
   * whatever the run's file says.
   */
  private keptBack(back: readonly SyncRunOverwritten[]): PutBackKept {
    return putBackKept(back, this.backupMeta, backupMaxAgeDays(this.deps.services));
  }

  /** A backup's metadata, while the store keeps it. */
  private readonly backupMeta = (backup: string): BackupTaken | undefined =>
    this.deps.configStore.get<BackupTaken>(`backup:${backup}`);

  /**
   * The objects each step of a removal of the run writes, as the removal
   * takes them: what it brings back from the recycle bin, what it gives back
   * of what the backup store keeps, the activated orders it sets back to
   * Draft and what it deletes — files and records alike, every one it
   * created, `again`, the copies the platform made of its lines on an
   * object it never wrote, the duplicate record sets it takes with the
   * records of a run that kept the user it wrote as, and those its deletes
   * leave empty, whoever the run wrote as (`sets`).
   */
  private removalStepsOf(
    run: SyncRunKept,
    again: boolean,
    sets: Pick<DuplicateSetsOfRemoval, 'objects'>,
  ): ForgeRemovalSteps {
    const names = (objects: ReadonlyArray<{ objectApiName: string }>): string[] => [
      ...new Set(objects.map(({ objectApiName }) => objectApiName)),
    ];
    const deleted = names(syncRemovalPlan(run, again));
    return {
      ...bringBackSteps(syncUndeletePlan(withRelationsStillKept(run, this.backupMeta))),
      giveBack: names(this.keptBack(syncRestorePlan(run)).kept),
      setToDraft: setBackToDraftOf(deleted),
      delete: objectsRemovedWithSets(deleted, sets, { userKept: run.runUserId !== undefined }),
    };
  }

  /**
   * The duplicate record sets a removal of the run leaves empty, read for
   * its confirmation by the items that name the run's records, as the
   * removal reads them before its first delete: of a run that kept no user,
   * read on the run's objects alone, a trigger on the sets the removal then
   * deleted went unlisted. None asked of a run that kept its user, whose
   * removal takes its sets itself and names them already. Of an org that
   * cannot be reached for them now, or that refuses the read of their items,
   * the sets' object is read as one the removal deletes: it reads them again
   * before its deletes and may find some, and taken for none here, what
   * fires on them was never listed.
   */
  private async setsOfConfirmation(
    run: SyncRunKept,
  ): Promise<Pick<DuplicateSetsOfRemoval, 'objects'>> {
    if (run.runUserId !== undefined || run.created.every(({ ids }) => ids.length === 0)) {
      return { objects: [] };
    }
    const unread = { objects: [DUPLICATE_SET_OBJECT] };
    try {
      const conn = await getJsforceConnection(
        run.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const sets = await duplicateSetsOfRemoval(
        removalOrg(conn, 'sync:remove:automation'),
        run.created,
      );
      return sets.unread !== undefined ? unread : sets;
    } catch {
      return unread;
    }
  }

  /**
   * What Production Guard judges a removal of the run as: the delete it is,
   * of what it takes and what it gives back, when it deletes; an update, of
   * what it gives back, when it only gives back what the run wrote over.
   */
  private guardRequestOf(
    run: SyncRunKept,
    plan: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
    back: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
  ): Parameters<ProductionGuard['check']>[0] {
    const count = (objects: typeof plan): number =>
      objects.reduce((sum, o) => sum + o.ids.length, 0);
    return {
      orgId: run.targetOrgId,
      orgTier: this.tierOf(run.targetOrgId),
      operation: plan.length > 0 ? 'delete' : 'update',
      objectName: [...new Set([...plan, ...back].map((o) => o.objectApiName))].join(', '),
      recordCount: count(plan) + count(back),
      module: 'sync',
    };
  }

  /**
   * Why a removal of the run cannot run now, before anything is asked of the
   * org: offered, it would only be refused.
   *
   * @param request - What Production Guard judges, when not the removal of
   *   `plan` and `back` ({@link guardRequestOf}).
   */
  private refusalOf(
    run: SyncRunKept,
    plan: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
    back: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
    request: Parameters<ProductionGuard['check']>[0] = this.guardRequestOf(run, plan, back),
  ): SyncRunRemovalInfo['refusal'] {
    if (this.isRunning(run.runId)) {
      return {
        code: 'RUNNING',
        message: 'The run is still writing: undo what it wrote once it has ended.',
      };
    }
    if (this.elsewhere(run)) return { code: 'RUNNING', message: RUNNING_ELSEWHERE };
    if (!this.deps.orgManager.getOrg(run.targetOrgId)) {
      return {
        code: 'ORG_GONE',
        message:
          'The org the run wrote to is no longer connected: connect it again to undo the run.',
      };
    }
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) return { code: 'NO_GUARD', message: PRODUCTION_GUARD_MISSING.message };
    const check = guard.check(request);
    return check.allowed
      ? undefined
      : { code: 'GUARD_BLOCKED', message: check.blockedReason ?? check.impactSummary };
  }

  /**
   * A run as it reads once the Bulk API jobs no line of its file answers are
   * answered: a run no window writes any more, ended or not, with a job the
   * org opened. The job ran on to its end on the org's side, and its records
   * were in the target with no line of them — a Sync of a few hundred
   * contacts whose window closed during its job listed none of them, and its
   * removal left them all; so did a run whose job failed while it was
   * polled, which ended in failure. Read back from each job by its id
   * (`answerJobsInFlight`), they go into the run's file, and the run is
   * listed and removed with them, as a Seed run is. A job still running, or
   * one the org cannot be asked about, leaves the run as it is, said in the
   * log, and is asked again next time. Nothing is asked of an org for any
   * other run.
   */
  private async withJobAnswered(run: SyncRunKept): Promise<SyncRunKept> {
    return (await this.jobsReadBack(run)).run;
  }

  /**
   * {@link withJobAnswered}, with what the org said of each job it left
   * unanswered: still running, or not to be asked about. The card says to
   * wait for the first, and gives the command line's removal for the second;
   * given for a job still running, the command was refused.
   * Its upserts are looked at too ({@link upsertsLookedFor}).
   */
  private async jobsReadBack(run: SyncRunKept): Promise<{ run: SyncRunKept; states: JobStates }> {
    const read = await this.jobsAnswered(run);
    return { ...read, run: await this.upsertsLookedFor(read.run) };
  }

  /**
   * `run`, with the records its upserts name looked for in the org
   * (`withUpsertsLookedFor`): an upsert no line answers created nothing if
   * they are all there still, and is named with how many are gone otherwise.
   * Named too when the org could not be asked. Nothing is asked for a run
   * with no such call.
   */
  private async upsertsLookedFor(run: SyncRunKept): Promise<SyncRunKept> {
    const store = this.creations;
    if (!store || !run.upsertsNamed?.length || this.stillWriting(run)) return run;
    if (!this.deps.orgManager.getOrg(run.targetOrgId)) return withUpsertsNamed(run);
    const context = `sync:removal of ${run.runId}`;
    try {
      return await new TimeoutManager(JOB_READ_TIMEOUT_MS).withTimeout(context, async () => {
        const conn = await getJsforceConnection(
          run.targetOrgId,
          this.deps.orgRegistry,
          this.deps.orgManager,
        );
        return withUpsertsLookedFor({
          run,
          org: removalOrg(conn, context),
          store,
          say: (line) => this.deps.log(`[WARN] ${context}: ${line.trim()}`),
        });
      });
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] ${context}: the records it wrote over could not be looked for: ${extractErrorMessage(err)}`,
      );
      return withUpsertsNamed(run);
    }
  }

  /** The first half of {@link jobsReadBack}: the run's Bulk API jobs alone. */
  private async jobsAnswered(run: SyncRunKept): Promise<{ run: SyncRunKept; states: JobStates }> {
    const store = this.creations;
    const none: JobStates = new Map();
    if (!store || (run.jobs ?? []).length === 0 || this.stillWriting(run)) {
      return { run, states: none };
    }
    if (!this.deps.orgManager.getOrg(run.targetOrgId)) return { run, states: none };
    const context = `sync:removal of ${run.runId}`;
    try {
      const answered = await new TimeoutManager(JOB_READ_TIMEOUT_MS).withTimeout(
        context,
        async () => {
          const conn = await getJsforceConnection(
            run.targetOrgId,
            this.deps.orgRegistry,
            this.deps.orgManager,
          );
          const org = removalOrg(conn, context);
          return answerJobsInFlight(store, run, jsforceBulk(conn), () => org.serverTime());
        },
      );
      for (const line of jobAnsweredLines(context, answered)) this.deps.log(line);
      const states = new Map(
        answered.flatMap((job): Array<[string, 'running' | 'unread']> =>
          !job.answered && (job.read.state === 'running' || job.read.state === 'unread')
            ? [[job.job, job.read.state]]
            : [],
        ),
      );
      const now = answered.some((job) => job.answered) ? await store.get(run.runId) : undefined;
      return { run: now ?? run, states };
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] ${context}: the job could not be read back: ${extractErrorMessage(err)}`,
      );
      return { run, states: none };
    }
  }

  /** The run kept under `runId`, its job under way answered first: see {@link withJobAnswered}. */
  private async runOf(runId: string): Promise<SyncRunKept | undefined> {
    const run = await this.creations?.get(runId);
    return run ? this.withJobAnswered(run) : undefined;
  }

  private async handleInfo(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncRemovalInfoPayloadSchema,
      msg,
      'sync:remove:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const kept = await this.creations?.get(parsed.runId);
      const read = kept ? await this.jobsReadBack(kept) : undefined;
      const run = read?.run;
      // The other runs read only for a run with something left to take back:
      // what the later ones wrote of it again (`writtenAgainBy`).
      const leftToTake =
        run !== undefined && (syncRemovalPlan(run).length > 0 || syncRestorePlan(run).length > 0);
      const runs = leftToTake ? ((await this.creations?.list()) ?? []) : [];
      const response = buildResponse(this.deps, msg, 'sync:removal:info:response', {
        info: run ? this.infoOf(run, runs, read?.states) : null,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:removal:info', 'sync:remove:error', msg, err);
    }
  }

  private async handleList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncRemovalListPayloadSchema,
      msg,
      'sync:remove:error',
      this.deps,
    );
    if (parsed === null) return;
    // The sessions of the Real-Time tab, which its tab lists; or the runs,
    // which the History tab does. A session listed among the runs that never
    // ended was said to be one a closed window had stopped.
    const sessions = parsed?.realtime === true;
    try {
      const listed = new Set(
        this.history
          .list()
          .flatMap((entry) => (entry.result.created?.runId ? [entry.result.created.runId] : [])),
      );
      const runs: SyncRunKept[] = [];
      const states = new Map<string, JobStates>();
      for (const run of (await this.creations?.list()) ?? []) {
        // A run the history lists is not listed here, nor one of the other
        // list: a job of it that no line answers is read back when its
        // removal is asked about (`runOf`).
        const other = listed.has(run.runId) || (run.realtime === true) !== sessions;
        if (other) {
          runs.push(run);
          continue;
        }
        const read = await this.jobsReadBack(run);
        runs.push(read.run);
        states.set(run.runId, read.states);
      }
      // A run is kept from its first call that can create: one that created
      // nothing and ended has nothing to take back, and is not listed. One a
      // closed window stopped during a call is, even with nothing kept: the
      // rows of that call may be in the target. So is one that ended without
      // reading a Bulk API job back: the next run of its configuration is
      // refused for that job, and sent here.
      const unlisted = runs.filter(
        (run) =>
          (run.realtime === true) === sessions &&
          !listed.has(run.runId) &&
          !this.isRunning(run.runId) &&
          (createdCount(run) > 0 ||
            overwrittenCount(run) > 0 ||
            deletedCount(run) > 0 ||
            (!run.end && run.inFlight !== undefined) ||
            (run.jobs ?? []).length > 0 ||
            restCallUnderWay(run) !== undefined),
      );
      const byFile = stoppedByFile(this.deps.configStore);
      const response = buildResponse(this.deps, msg, 'sync:removal:list:response', {
        runs: unlisted.map((run) => this.infoOf(run, runs, states.get(run.runId), byFile)),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} count=${unlisted.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:removal:list', 'sync:remove:error', msg, err);
    }
  }

  /**
   * `sync:earlier-copies`: what the last run kept between two orgs created
   * of these objects that is still in the target (`syncEarlierCopies`), or
   * that a run of the saved configuration named leaves as it is. The target
   * is asked by the ids the run kept, nothing written.
   */
  private async handleEarlierCopies(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncEarlierCopiesPayloadSchema,
      msg,
      'sync:remove:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const creations = this.creations;
      const copies = await earlierCopiesOf(parsed, {
        runs: async () => (await creations?.list()) ?? [],
        isSaved: (configId) => this.configs.isSaved(configId),
        countInTarget: countInTargetOver(() =>
          getJsforceConnection(parsed.targetOrgId, this.deps.orgRegistry, this.deps.orgManager),
        ),
      });
      const response = buildResponse(this.deps, msg, 'sync:earlier-copies:response', {
        copies,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:earlier-copies', 'sync:remove:error', msg, err);
    }
  }

  /**
   * What a sweep of a run is told: its window, read back from the records it
   * kept as created, in the org or its recycle bin (`seedSweepInput`, a Seed
   * run being kept as a Sync run is), from the run's first write to its last
   * — an update before its first creation or after its last is the run's
   * too, and what the target's automation did on it was left out; and what
   * the target's flows create on the objects whose records it created or
   * wrote over, read now. A run that created nothing is dated by its writes
   * alone, and its user read from the records it wrote over: read before a
   * removal puts their values back, which dates them anew.
   */
  private async sweepInputOf(
    conn: Parameters<typeof removalOrg>[0],
    run: SyncRunKept,
    context: string,
    signal?: AbortSignal,
    serverTime?: () => Promise<string>,
    over?: ReactionRead,
  ): Promise<SweepInput> {
    const reader = over?.automation ?? this.targetAutomation;
    // The objects whose records it wrote over too: an update flow fires on them.
    const objects = [
      ...new Set(
        [...run.created, ...(run.overwritten ?? [])]
          .map((object) => object.objectApiName)
          .filter((name) => !SYNC_FILE_OBJECTS.includes(name)),
      ),
    ];
    let automation: ForgeTargetAutomation | { error: string };
    try {
      automation = await new TimeoutManager(SWEEP_AUTOMATION_TIMEOUT_MS).withTimeout(
        `${context} automation`,
        () => reader.read(run.targetOrgId, objects),
      );
    } catch (err: unknown) {
      automation = { error: extractErrorMessage(err) };
    }
    const org = over?.org ?? datesIn(run.targetOrgId, run.runId).reading(removalOrg(conn, context));
    // The window the other runs are judged by is the one read back from the
    // run's records, so what ties a record to the run comes after them.
    const input = await seedSweepInput(
      org,
      run.created,
      automation,
      signal,
      run.firstWrittenAt !== undefined
        ? {
            at: run.firstWrittenAt,
            ...(run.lastWriteAt !== undefined ? { lastAt: run.lastWriteAt } : {}),
            serverTime: serverTime ?? (() => org.serverTime()),
            ...(run.clock ? { clock: run.clock } : {}),
          }
        : undefined,
      run.overwritten ?? [],
      { ...(run.runUserId ? { runUserId: run.runUserId } : {}), ties: {} },
      over?.datingStatements,
    );
    const { kept, notRead } = await keptRunsRead(this.creations);
    return withoutPlatformCopies(
      {
        ...input,
        ties: {
          ...input.ties,
          ...(await keptRunTies(run, input.writtenBetween, kept, this.otherModuleRuns, notRead)),
        },
      },
      org,
    );
  }

  /** A run as the read of what its target did because of it is told of it (`run:reaction`). */
  async reactionRunOf(runId: string): ReturnType<ReactionRunOf> {
    // As its file has it: a job of it is not read back, a request nobody asked for.
    const run = await this.creations?.get(runId);
    if (!run) return REACTION_NOT_KEPT;
    if (this.stillWriting(run)) return REACTION_RUNNING;
    return keptReactionRun(run, (conn, read) =>
      this.sweepInputOf(conn, run, 'run:reaction', read.signal, undefined, read),
    );
  }

  /** The runs kept here that wrote to an org, for the sweep of another module's run. */
  async localRunsOn(targetOrgId: string): Promise<LocalRun[]> {
    const { kept, notRead } = await keptRunsRead(this.creations);
    return [...keptRunsOn(kept, targetOrgId), ...notRead];
  }

  /** Where the DataOps maskings left stopped on an org are read from, which a removal tells. */
  setMaskingRuns(maskingRuns: (orgId: string) => MaskingsTold | undefined): void {
    this.maskingRuns = maskingRuns;
  }

  /** Where the runs of the other modules on an org are read from, for a sweep to be told of them. */
  setOtherModuleRuns(runs: OtherModuleRuns): void {
    this.otherModuleRuns = runs;
  }

  /**
   * `sync:remove:sweep`: what a sweep asked with the removal of a run would
   * take, for the removal's confirmation to list before the user types the
   * org's name — per object, what the run's user created during the run that
   * the run did not write, a few of each by name, what could not be looked
   * at, and why a sweep would be refused. Deletes nothing; a call the run
   * names that it finds nothing of in its window is settled, its mark
   * written to the run's file, as `--sweep-list` settles it.
   */
  private async handleSweepList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncRemoveSweepPayloadSchema,
      msg,
      'sync:remove:sweep:error',
      this.deps,
    );
    if (!parsed) return;
    const refuse = (message: string, code: string): void =>
      sendHandlerError(
        this.deps,
        'sync:remove:sweep',
        'sync:remove:sweep:error',
        msg,
        new Error(message),
        { code },
      );
    try {
      const run = await this.runOf(parsed.runId);
      if (!run) {
        refuse('Nothing this run created is kept: there is nothing to sweep after.', 'NOT_KEPT');
        return;
      }
      if (!this.deps.orgManager.getOrg(run.targetOrgId)) {
        refuse(
          'The org the run wrote to is no longer connected: connect it again to undo the run.',
          'ORG_GONE',
        );
        return;
      }
      const clock = orgClock();
      // Stops what the list reads once its time is up, or one of its reads
      // failed: what the sweep is told, and what it lists. The dating of the
      // run's records the call is settled by is read after, by
      // `callAfterSweep`, once the list is in: no time bounds it, and this
      // signal, raised only before then, stops none of it.
      const stop = new AbortController();
      const listing = await new TimeoutManager(SWEEP_LIST_TIMEOUT_MS)
        .withTimeout('sync:remove:sweep', async () => {
          const conn = await getJsforceConnection(
            run.targetOrgId,
            this.deps.orgRegistry,
            this.deps.orgManager,
          );
          // Told as the removal's sweep is told (`sweepInputOfRun`): the
          // object of a call the run stopped during, or of a job no line
          // answers, looked at too. Told otherwise, the list said one record
          // and the sweep it ticked deleted three, two of them never listed.
          const input = await sweepInputOfRun(
            run,
            clock,
            removalOrg(conn, 'sync:remove:sweep'),
            (serverTime) =>
              this.sweepInputOf(conn, run, 'sync:remove:sweep', stop.signal, serverTime),
            stop.signal,
          );
          return listSweep(
            datesIn(run.targetOrgId, run.runId).reading(sweepOrgOf(conn, 'sync:remove:sweep')),
            input,
            run.removal?.removalSpans ?? [],
          );
        })
        .catch((err: unknown) => {
          // Timed out, or failed: what it still reads goes no further.
          stop.abort();
          throw err;
        });
      // Settled by the list that found nothing of it in its window, as
      // `--sweep-list` settles it: read only, the list was no way out on the
      // page, and a run that ended with a call that broke kept the next run
      // of its configuration refused until all it created was removed.
      let stays: CallStaysWhy | undefined;
      const call = await callAfterSweep({
        store: this.creations,
        run,
        call: restCallUnderWay(run),
        listing,
        clock,
        by: 'sweep-list',
        // Of a run with more than one call, why the first one left named stays.
        say: (line, why) => {
          stays ??= why;
          this.deps.log(`[INFO] sync:remove:sweep ${run.runId}: ${line.trim()}`);
        },
      });
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'sync:remove:sweep:response', {
          runId: run.runId,
          listing,
          ...(call ? { call: listedCallOf(call, stays, this.creations?.pathOf(run.runId)) } : {}),
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:remove:sweep', 'sync:remove:sweep:error', msg, err, {
        code: err instanceof TimeoutError ? 'TIMEOUT' : 'SWEEP_ERROR',
        retryable: true,
      });
    }
  }

  /**
   * `sync:remove:automation`: what the target runs as a removal of the run
   * takes it back, for the confirmation to list before the user types the
   * org's name — read on the objects each step of the removal writes
   * ({@link removalStepsOf}), the triggers that run after an undelete among
   * it: the removal brings back from the recycle bin what the run deleted,
   * and what those triggers would run was never said. Read only.
   */
  private async handleRemovalAutomation(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncRemoveAutomationPayloadSchema,
      msg,
      'sync:remove:automation:error',
      this.deps,
    );
    if (!parsed) return;
    const refuse = (message: string, code: string): void =>
      sendHandlerError(
        this.deps,
        'sync:remove:automation',
        'sync:remove:automation:error',
        msg,
        new Error(message),
        { code },
      );
    try {
      const run = await this.runOf(parsed.runId);
      if (!run) {
        refuse('Nothing this run created is kept: there is nothing to delete.', 'NOT_KEPT');
        return;
      }
      if (!this.deps.orgManager.getOrg(run.targetOrgId)) {
        refuse(
          'The org the run wrote to is no longer connected: connect it again to undo the run.',
          'ORG_GONE',
        );
        return;
      }
      // What a sweep ticked in the confirmation deletes too: the page names
      // its objects, as the list it shows reads them.
      const steps = removalStepsWithSweep(
        this.removalStepsOf(run, parsed.again === true, await this.setsOfConfirmation(run)),
        parsed.sweptObjects ?? [],
      );
      const objects = [...new Set(Object.values(steps).flat())];
      const reader = this.targetAutomation;
      const automation = await new TimeoutManager(REMOVAL_AUTOMATION_TIMEOUT_MS).withTimeout(
        'sync:remove:automation',
        () => reader.read(run.targetOrgId, objects, { undeletes: true }),
      );
      const response = buildResponse(this.deps, msg, 'sync:remove:automation:response', {
        runId: run.runId,
        automation,
        steps,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      const isTimeout = err instanceof TimeoutError;
      sendHandlerError(
        this.deps,
        'sync:remove:automation',
        'sync:remove:automation:error',
        msg,
        err,
        { code: isTimeout ? 'TIMEOUT' : 'AUTOMATION_ERROR', retryable: true },
      );
    }
  }

  /**
   * `sync:remove:maskings`: what a removal of the run would do to the DataOps
   * maskings left stopped on the target, and how many records come back in
   * clear behind them. The org is asked nothing where none is. Read only.
   */
  private async handleRemovalMaskings(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      syncRemoveMaskingsPayloadSchema,
      msg,
      'sync:remove:maskings:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const run = await this.runOf(parsed.runId);
      const maskings =
        run && this.deps.orgManager.getOrg(run.targetOrgId)
          ? await maskingsAheadOfRemoval(this.maskingRuns?.(run.targetOrgId), {
              run,
              // Read as the removal reads them: what another's dated anew is no change.
              org: datesIn(run.targetOrgId, run.runId).reading(
                removalOrg(
                  await getJsforceConnection(
                    run.targetOrgId,
                    this.deps.orgRegistry,
                    this.deps.orgManager,
                  ),
                  'sync:remove:maskings',
                ),
              ),
              includeChanged: parsed.includeChanged === true,
              givesBack: this.keptBack(syncRestorePlan(run)).kept,
              ...(this.backups ? { backups: this.backups } : {}),
            })
          : undefined;
      const response = buildResponse(this.deps, msg, 'sync:remove:maskings:response', {
        runId: parsed.runId,
        ...(maskings ? { maskings } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:remove:maskings', 'sync:remove:maskings:error', msg, err, {
        code: 'MASKINGS_ERROR',
        retryable: true,
      });
    }
  }

  /**
   * The sweep of a run's removal, in its parts around the run's records
   * (`removalSweepOf`): what the target's automation made for the run, as
   * its user, tied to what the run created or wrote over — what came late or
   * is tied to nothing only when asked too — judged by Production Guard as a
   * delete before its first one, recorded in the audit trail beside the
   * removal as a `cleanup_delete` with a `sweep` detail, whatever it ended
   * on. Its first part runs before the run's records go, as a Seed run's
   * does: a task the target's automation hung under one of them would
   * otherwise keep that record.
   */
  private sweepOfRemoval(context: {
    conn: Parameters<typeof removalOrg>[0];
    run: SyncRunKept;
    /** What the sweep is told (`sweepInputOf`), read as the removal began, or why it could not be. */
    input: SweepInput | Error;
    includeChanged: boolean;
    sweepLate: boolean;
    sweepUntied: boolean;
    signal: AbortSignal;
    guard: ProductionGuard;
    operationId: string;
    /** The dates the removal moves on records of other runs, the sweep's kept with its own. */
    dates: MovedDates;
  }): Promise<RemovalSweep> {
    const { conn, run, input, dates } = context;
    return removalSweepOf({
      input: async () => {
        if (input instanceof Error) throw input;
        return input;
      },
      org: dates.watching(sweepOrgOf(conn, 'sync:remove sweep', context.signal)),
      options: {
        includeChanged: context.includeChanged,
        removalSpans: run.removal?.removalSpans ?? [],
        sweepLate: context.sweepLate,
        sweepUntied: context.sweepUntied,
      },
      guard: context.guard,
      guardOf: {
        orgId: run.targetOrgId,
        orgTier: this.tierOf(run.targetOrgId),
        operation: 'delete',
        module: 'sync',
      },
      onGuardDecision: (result, guard) => {
        const details = sweepAuditDetails(result, '');
        delete details.forgeId;
        recordWriteRun(this.deps, {
          action: 'cleanup_delete',
          module: 'sync',
          operationId: `${context.operationId}-sweep`,
          orgId: run.targetOrgId,
          outcome: result.status === 'refused' ? 'stopped' : result.status,
          ...(guard ? { guard } : {}),
          ...(result.status === 'refused' ? { code: sweepRefusalCode(guard) } : {}),
          objects: sweepAuditObjects(result),
          details: { ...details, runId: run.runId },
        });
      },
      keepMade: async (...found) => {
        await this.creations
          ?.updateRemoval(run.runId, (state) => withSweepFinds(state, ...found))
          .catch((err: unknown) => {
            this.deps.log(
              `[WARN] sync:remove ${context.operationId}: what the sweep found made for the run ` +
                `could not be kept: ${extractErrorMessage(err)}`,
            );
          });
      },
    });
  }

  /** Answer a `sync:remove` that removes nothing, on its error channel. */
  private refuse(
    msg: InboundRequest,
    message: string,
    code: string,
    { retryable, facts }: { retryable?: true; facts?: RunRemovalRefusalFacts } = {},
  ): void {
    sendHandlerError(this.deps, 'sync:remove', 'sync:remove:error', msg, new Error(message), {
      code,
      ...(retryable ? { retryable } : {}),
      ...(facts ? { extraPayload: { ...facts } } : {}),
    });
  }

  /** Record a removal that did not start, or failed, under the id of the request. */
  private recordNotRemoved(
    msg: InboundRequest,
    run: SyncRunKept,
    outcome: 'stopped' | 'failure',
    extra: { guard?: GuardDecision; code?: string } = {},
  ): void {
    recordWriteRun(this.deps, {
      action: 'cleanup_delete',
      module: 'sync',
      operationId: msg.id,
      orgId: run.targetOrgId,
      outcome,
      ...extra,
      details: { runId: run.runId },
    });
  }

  /**
   * `sync:remove`: refused before anything is read from the org when nothing
   * of the run is kept, the run is still writing, it left nothing to remove,
   * it is being removed now, or its org is gone; then Production Guard judges
   * the delete, and the removal runs.
   */
  /** Where and how a removal that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /** Where and how the mute leases are kept, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  private async handleRemove(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(syncRemovePayloadSchema, msg, 'sync:remove:error', this.deps);
    if (!parsed) return;
    const store = this.creations;
    if (!store) {
      this.refuse(
        msg,
        'What Sync runs created is not kept in this window yet.',
        'NOT_INITIALIZED',
        { retryable: true },
      );
      return;
    }
    let inFile: SyncRunKept | undefined;
    try {
      inFile = await store.get(parsed.runId);
    } catch (err: unknown) {
      this.refuse(msg, extractErrorMessage(err), 'RUN_UNREAD');
      return;
    }
    let run: SyncRunKept | undefined;
    /** What the org said of the Bulk API jobs of the run it left unanswered. */
    let states: JobStates = new Map();
    try {
      if (inFile) ({ run, states } = await this.jobsReadBack(inFile));
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'sync:remove', 'sync:remove:error', msg, err, {
        code: 'REMOVE_ERROR',
        retryable: true,
      });
      return;
    }
    if (!run) {
      this.refuse(
        msg,
        'Nothing this run created is kept: it created nothing, or ran before runs kept what they created, or the record of it was dropped to make room.',
        'NOT_KEPT',
      );
      return;
    }
    if (this.isRunning(run.runId)) {
      this.refuse(
        msg,
        'The run is still writing: undo what it wrote once it has ended.',
        'RUNNING',
      );
      return;
    }
    if (this.elsewhere(run)) {
      this.refuse(msg, RUNNING_ELSEWHERE, 'RUNNING');
      return;
    }
    const again = parsed.again === true;
    // A sweep asked goes whatever is left of the run's records, as the
    // command line's does: it settles the call the run stopped during, which
    // keeps the next run of its configuration refused (`earlierRunOpen`), and
    // takes what the confirmation listed. Refused here, a run whose call that
    // very list had settled kept what the list showed.
    if (
      parsed.sweep !== true &&
      syncRemovalPlan(run, again).length === 0 &&
      syncRestorePlan(run).length === 0 &&
      syncUndeletePlan(run).length === 0
    ) {
      const { message, code, facts } = nothingLeftRefusal(run, states);
      this.refuse(msg, message, code, { facts });
      return;
    }
    if (!this.deps.orgManager.getOrg(run.targetOrgId)) {
      this.refuse(
        msg,
        'The org the run wrote to is no longer connected: connect it again to undo the run.',
        'ORG_GONE',
      );
      return;
    }
    if (this.removing.has(run.runId)) {
      this.refuse(msg, 'What this run created is being deleted already.', 'DUPLICATE');
      return;
    }
    // Claimed before Production Guard is consulted: its confirmation waits on
    // a person, and a second click meanwhile would ask, and remove, twice.
    this.removing.add(run.runId);
    // Held as long, under the id the removal runs under: the card offers
    // Cancel as soon as it asks.
    const pending = this.registry?.holdUntilStart(msg.id);
    try {
      await this.removeRun(
        msg,
        store,
        run,
        {
          includeChanged: parsed.includeChanged === true,
          sweep: parsed.sweep === true,
          sweepLate: parsed.sweep === true && parsed.sweepLate === true,
          sweepUntied: parsed.sweep === true && parsed.sweepUntied === true,
          again,
          muteAutomation: parsed.muteAutomation === true,
          ...(parsed.acceptUnreadJobs ? { acceptUnreadJobs: parsed.acceptUnreadJobs } : {}),
        },
        pending,
      );
    } finally {
      this.removing.delete(run.runId);
      pending?.release();
    }
  }

  /**
   * The removal once the request names a run whose creations can be removed:
   * what its removals left, or, `again`, every record and file it created.
   */
  private async removeRun(
    msg: InboundRequest,
    store: SyncRunCreations,
    run: SyncRunKept,
    asked: {
      includeChanged: boolean;
      sweep: boolean;
      sweepLate?: boolean;
      sweepUntied?: boolean;
      again: boolean;
      muteAutomation?: boolean;
      /** Jobs of the run the org cannot be asked about, which the person says have ended. */
      acceptUnreadJobs?: readonly string[];
    },
    pending: PendingStart | undefined,
  ): Promise<void> {
    const { includeChanged, again } = asked;
    const plan = syncRemovalPlan(run, again);
    // What it gives back, and what it brings back from the recycle bin: both
    // write to records the run did not create, judged as one.
    const back = [...syncRestorePlan(run), ...syncUndeletePlan(run)];
    const total = plan.reduce((sum, object) => sum + object.ids.length, 0);
    const totalBack = back.reduce((sum, object) => sum + object.ids.length, 0);
    const orgId = run.targetOrgId;

    // Production Guard judges the delete before anything is read, as on every
    // write path; without it nothing is deleted.
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      this.recordNotRemoved(msg, run, 'stopped', { code: PRODUCTION_GUARD_MISSING.code });
      this.refuse(msg, PRODUCTION_GUARD_MISSING.message, PRODUCTION_GUARD_MISSING.code);
      return;
    }
    const { check, decision } = await consultProductionGuard(
      guard,
      this.guardRequestOf(run, plan, back),
    );
    if (decision === 'refused' || decision === 'declined') {
      this.recordNotRemoved(msg, run, 'stopped', { guard: decision });
      if (decision === 'refused') {
        this.refuse(
          msg,
          `Operation blocked by Production Guard: ${check.blockedReason ?? check.impactSummary}`,
          GUARD_REFUSAL.blocked,
        );
      } else {
        this.refuse(
          msg,
          'Operation cancelled by user (confirmation declined).',
          GUARD_REFUSAL.declined,
          { retryable: true },
        );
      }
      return;
    }
    // The card's Cancel came while the guard asked: the removal does not start.
    if (pending?.signal.aborted) {
      this.recordNotRemoved(msg, run, 'stopped', { guard: decision, code: ABORTED_BEFORE_START });
      const result: SyncRemovalResult = {
        runId: run.runId,
        status: 'cancelled',
        includeChanged,
        objects: [],
        finishedAt: new Date().toISOString(),
      };
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'sync:remove:response', {
          result,
          operationId: msg.id,
        }),
      );
      return;
    }

    const operationId = msg.id;
    const description = syncRemovalWords(total, totalBack);
    const abortController = new AbortController();
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this only prevents an unhandled
    // rejection when no registry has been injected.
    tracked.catch(() => {});
    sendOperationStarted(this.deps, operationId, 'sync', description, {
      action: 'cleanup_delete',
      orgId: run.targetOrgId,
    });
    this.registry?.register(operationId, 'sync', description, tracked, abortController);
    this.liveTracker?.register(operationId, 'sync', description, total + totalBack);
    /** What the removal failed on, so the registry lists it as failed. */
    let runError: unknown;
    /** The sweep asked with the removal, in its parts around the run's records. */
    let sweeping: RemovalSweep | undefined;
    /**
     * The REST call the run stopped during, and the org's clock as the sweep
     * reads it: settled once the sweep looked at its object through its
     * window and left nothing of it there (`callAfterSweep`), as the command
     * line's sweep settles it.
     */
    const call = restCallUnderWay(run);
    const clock = orgClock();
    /** The maskings left stopped on the target, told of what the removal puts back. */
    const maskings = this.maskingRuns?.(orgId);
    /** The records that came back with others and that none of them could be told of. */
    const notTold: ReturnType<typeof maskingsNotified> = [];

    try {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      await settleUnreadJobs(asked.acceptUnreadJobs, jsforceBulk(conn));
      const dates = datesIn(orgId, run.runId);
      // What the sweep is told is read before the removal writes anything:
      // the records a run that created nothing wrote over tell the user it
      // wrote as, and once their values are put back they no longer do.
      const sweepInput = asked.sweep
        ? await sweepInputOfRun(
            run,
            clock,
            removalOrg(conn, 'sync:remove sweep'),
            (serverTime) =>
              this.sweepInputOf(conn, run, 'sync:remove sweep', abortController.signal, serverTime),
            abortController.signal,
          ).catch((err: unknown) => new Error(extractErrorMessage(err)))
        : undefined;
      // Made by the removal in its parts: the first once it has read the
      // run's records — a child the sweep deletes under one of them restamps
      // that record when a roll-up counts it, which read afterwards was a
      // change since the run —, what goes with them holding none of them
      // back, and the last once they are gone.
      sweeping = sweepInput
        ? await this.sweepOfRemoval({
            conn,
            run,
            input: sweepInput,
            includeChanged,
            sweepLate: asked.sweepLate === true,
            sweepUntied: asked.sweepUntied === true,
            signal: abortController.signal,
            guard,
            operationId,
            dates,
          })
        : undefined;
      const sweepParts = sweeping;
      // The sweep reads what it takes and asks Production Guard here, before
      // the lease and before the removal writes: a person answering holds no
      // permission set assigned, and what an undelete or a value given back
      // makes the target do is not read as the run's. It deletes at its turn.
      await sweepParts?.ask();
      const org = dates.watching(removalOrg(conn, 'sync:remove'));
      // Read before the first delete, as Seed's removal reads them: the items
      // that name them go with the records.
      const duplicateSets = await duplicateSetsOfRemoval(org, run.created, { toDelete: true });
      // Asked to mute, the removal reads what its writes fire, what the sweep
      // deletes among them, plans the mute from it, and takes the lease before
      // its first write; it is given back as the removal ends, whatever it
      // ended on. Refused, nothing is written. The sets its deletes leave
      // empty are among its deletes, whoever the run wrote as.
      let removalMute: RunMute | undefined;
      if (asked.muteAutomation === true) {
        const steps = removalStepsWithSweep(
          this.removalStepsOf(run, again, duplicateSets),
          sweepParts?.takes ?? [],
        );
        const objects = [...new Set(Object.values(steps).flat())];
        const reader = this.targetAutomation;
        const read = await new TimeoutManager(REMOVAL_AUTOMATION_TIMEOUT_MS)
          .withTimeout('sync:remove:automation', () =>
            reader.read(run.targetOrgId, objects, { undeletes: true }),
          )
          .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
        removalMute = await muteForRun(async () => muteOrgOf(conn), read, {
          ...this.muteLeases,
          writes: removalStepsWrites(steps),
        });
      }
      // The lease, taken right before the first write, once every question
      // is answered: the removal asks what to do of the records its user may
      // not delete once it has read them, and a lease taken before it kept the
      // sets assigned while the question stayed open, for nothing once it was
      // answered no. A stop before then assigns nothing.
      let held: HeldMute | undefined;
      let mutedAutomation: MutedAutomation | undefined = removalMute?.muted;
      const takeLease = async (): Promise<void> => {
        const prepared = removalMute?.prepared;
        if (!prepared || abortController.signal.aborted) return;
        held = await prepared.acquire(operationId);
        mutedAutomation = held.outcome;
      };
      // What it gives back may be masked: kept for the target's checkpoints.
      const beforeFirstWrite = async (): Promise<void> => {
        await takeLease();
        if (abortController.signal.aborted) return;
        const target = dataChangeOrgOfRegistry(this.deps, orgId);
        const what = `sync:remove ${operationId}`;
        await keepDataChange(target, heldBeforeTheRun(run), this.deps.log, what);
      };
      const { earlierRuns, updateRemoval } = await earlierRunsOfTarget(
        run,
        {
          list: () => store.list().catch(() => []),
          updateRemoval: (id, change) => store.updateRemoval(id, change),
        },
        this.seedRuns ? [this.seedRuns] : [],
      );
      const {
        result: removed,
        notes,
        earlierStamped,
        emptied,
      } = await removeSyncRun({
        run,
        org,
        includeChanged,
        ...(again ? { again } : {}),
        store: { updateRemoval },
        configs: this.configs,
        // What it took leaves the configuration's pairs, kept beside the runs.
        links: store.idMap(),
        // What the run wrote over gets back the values it kept of them.
        ...(this.backups ? { backups: this.backups } : {}),
        // What it gives back of the records an earlier run wrote too is that run's again.
        earlierRuns,
        // What it deleted, as the source had deleted them, comes back from the recycle bin.
        undelete: (ids) => conn.soap.undelete(ids),
        create: createCallOver(conn),
        ...(maskings ? { maskings, onMaskingNotTold: (said) => notTold.push(said) } : {}),
        ...(sweepParts
          ? {
              // The removal's sizes and smaller calls, which the sweep spends with it.
              sweep: (splitting) => sweepParts.first(splitting),
              afterRemoval: (splitting) => sweepParts.afterRemoval(splitting),
              automationMade: sweepParts.automationMade,
            }
          : {}),
        ...(run.runUserId ? { runUserId: run.runUserId } : {}),
        onUndeletable: undeletableAsker(this.deps, orgId, 'sync:remove'),
        beforeFirstWrite,
        signal: abortController.signal,
        onProgress: (settled, of, objectApiName) => {
          const percent = Math.min(100, Math.round((settled / Math.max(of, 1)) * 100));
          sendOperationProgress(this.deps, operationId, percent, settled, of, objectApiName);
          // A removal cancelled from Live Operations finishes its call to the
          // org; the registry has recorded the stop and hears no more of it.
          if (!abortController.signal.aborted) this.registry?.updateProgress(operationId, percent);
          this.liveTracker?.updateProgress(operationId, percent, settled, of, objectApiName);
        },
      })
        // The sets its deletes left empty go while the mute it asked for
        // holds, as Seed's removal takes them. Stopped, it makes no call to
        // the org it can do without.
        .then(async (outcome) => ({
          ...outcome,
          emptied:
            outcome.result.status === 'cancelled'
              ? {}
              : await duplicateSets.take(outcome.duplicateSets),
        }))
        .finally(async () => {
          if (held) mutedAutomation = await held.release();
        });
      // What the sweep did, in all its parts, recorded beside the removal.
      const swept = await sweeping?.settle();
      /** What the sweep made of the call: settled, or still named and why. */
      const callSaid = await callOfRemoval({
        store,
        run,
        call,
        sweeping,
        swept,
        clock,
        runFile: this.creations?.pathOf(run.runId),
        log: (line) => this.deps.log(`[INFO] sync:remove ${operationId}: ${line}`),
      });
      const said = [
        ...notes,
        ...(emptied.note ? [emptied.note] : []),
        ...(earlierStamped ?? []).map(earlierRunHolds),
      ];
      for (const note of said) this.deps.log(`[WARN] sync:remove ${operationId}: ${note}`);
      // What a masking could not be told has a notification of its own, below.
      const notified = new Set(notTold.map(({ message }) => message));
      const notices = said.filter((note) => !notified.has(note)).map(actNote);
      /** The run's Bulk API jobs no line answers, read back as the removal began. */
      const jobsLeft = (run.jobs ?? []).length;
      const result: SyncRemovalResult = {
        ...removed,
        objects: emptied.object ? [...removed.objects, emptied.object] : removed.objects,
        status: statusLeavingRunOpen(
          removalStatusWithSweep(statusWithSetsTaken(removed.status, emptied), swept),
          callSaid,
          jobsLeft,
        ),
        ...(swept ? { sweep: swept } : {}),
        ...(await automationNames(org, swept?.objects ?? [], removed.userNames)),
        ...(callSaid ? { inFlightCall: callSaid } : {}),
        ...(mutedAutomation ? { mutedAutomation } : {}),
      };

      // The sweep has its own entry: this one says what became of the run's records.
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: 'sync',
        operationId,
        orgId,
        // A set the org refused to delete counts as a record of the run it
        // refused; a call left named, or a job no line answers, leaves it
        // partial, as the command line's.
        outcome: removalAuditOutcome({
          status: statusLeavingRunOpen(
            statusWithSetsTaken(removed.status, emptied),
            callSaid,
            jobsLeft,
          ),
        }),
        guard: decision,
        objects: withRestoreAudit(
          removalAuditObjects(result.objects),
          result.restored ?? [],
          result.undeleted ?? [],
        ),
        ...(result.leftBy ? { leftBy: result.leftBy } : {}),
        ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
        details: { runId: run.runId },
      });

      const response = buildResponse(this.deps, msg, 'sync:remove:response', {
        // The log is not read: its page says what the command line prints.
        result: { ...result, ...(notices.length > 0 ? { notices } : {}) },
        operationId,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} status=${result.status}`);
      if (result.status === 'cancelled' || result.sweep?.status === 'cancelled') {
        sendOperationCompleted(this.deps, operationId, { aborted: true });
        this.liveTracker?.cancel(operationId);
      } else {
        sendOperationCompleted(this.deps, operationId, { status: result.status });
        if (result.status === 'failure') {
          runError = new Error('Nothing this run created could be deleted.');
          this.liveTracker?.fail(operationId, 'Nothing this run created could be deleted.');
        } else if (result.status === 'partial') {
          this.liveTracker?.partial(operationId);
        } else {
          this.liveTracker?.complete(operationId);
        }
      }
    } catch (error: unknown) {
      runError = error;
      // What the sweep deleted before the removal threw is recorded all the same.
      await sweeping?.settle().catch(() => undefined);
      // A mute refused stopped the removal before its first write.
      const muteRefused = isMuteRefusedError(error) ? error : undefined;
      this.recordNotRemoved(msg, run, muteRefused ? 'stopped' : 'failure', {
        guard: decision,
        ...(muteRefused ? { code: muteRefused.code } : {}),
      });
      sendHandlerError(this.deps, 'sync:remove', 'sync:remove:error', msg, error, {
        code: muteRefused?.code ?? 'REMOVE_ERROR',
        retryable: true,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
      this.liveTracker?.fail(operationId, extractErrorMessage(error));
    } finally {
      settle(runError);
      // Said of a removal stopped part way too: what it gave back is in clear.
      for (const { message, ...words } of [...maskingsNotified(maskings, 'page'), ...notTold]) {
        const options = { autoDismissMs: null, ...words };
        sendNotification(this.deps, 'warning', 'Deletion of a run’s records', message, options);
      }
    }
  }
}

/**
 * What the org said of each Bulk API job a run's file leaves unanswered, by
 * its id, as it was read back now: still running, or not to be asked about.
 */
type JobStates = ReadonlyMap<string, 'running' | 'unread'>;
