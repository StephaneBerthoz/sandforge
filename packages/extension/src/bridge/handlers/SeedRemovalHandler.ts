import type {
  ForgeRemovalSteps,
  ForgeTargetAutomation,
  GuardDecision,
  SeedRemovalResult,
  SeedRunDropped,
  SeedRunRemovalInfo,
} from '@sandforge/shared';
import {
  auditMutedOf,
  guardTierOf,
  removalStepsWithSweep,
  removalStepsWrites,
  type MutedAutomation,
  orgDisplayName,
} from '@sandforge/shared';
import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import {
  isMuteRefusedError,
  muteForRun,
  muteOrgOf,
  type HeldMute,
  type MuteLeaseOptions,
  type RunMute,
} from '../../modules/forge/AutomationMuteLease.js';
import {
  ABORTED_BEFORE_START,
  GUARD_REFUSAL,
  PRODUCTION_GUARD_MISSING,
  buildResponse,
  sendHandlerError,
  sendOperationCompleted,
  sendOperationProgress,
  sendOperationStarted,
  undeletableAsker,
} from './HandlerTypes.js';
import {
  validatePayload,
  seedOpenRecordPayloadSchema,
  seedRemovalInfoPayloadSchema,
  seedRemoveAutomationPayloadSchema,
  seedRemovePayloadSchema,
  seedRemoveSweepPayloadSchema,
} from '../validatePayload.js';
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
import { removalOrg, setBackToDraftOf } from '../../modules/forge/ForgeRunRemoval.js';
import { datesIn, type MovedDates } from '../../modules/forge/movedDates.js';
import {
  removalAuditObjects,
  removalAuditOutcome,
  removalStatusWithSweep,
} from '../../modules/forge/removalOutcome.js';
import { automationNames } from '../../modules/forge/changedWhileWriting.js';
import {
  createdCount,
  syncRemovalPlan,
  type SyncRunKept,
} from '../../modules/sync/SyncRunCreations.js';
import { removeSyncRun } from '../../modules/sync/SyncRunRemoval.js';
import { answerJobsInFlight, jobAnsweredLines } from '../../modules/sync/inFlightJob.js';
import {
  callAfterSweep,
  callsAcceptedSaid,
  callWrites,
  orgClock,
  restCallsOpen,
  restCallUnderWay,
  sweepInputOfRun,
} from '../../modules/sync/inFlightCall.js';
import {
  jobsNotReadWords,
  refusedWhileItsJobRuns,
  statusLeavingRunOpen,
} from '../../modules/sync/removalLeftOpen.js';
import { userUntold, wordGoesAlone } from '../../modules/sync/wordAlone.js';
import { brokeOf, callNamedWords, callOfRemoval, uncheckedOf } from './removalCall.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import { THIS_HOST, writtenElsewhere, type RunWriterHost } from '../../modules/sync/runWriter.js';
import type { SeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
import { droppedRunWords, panelCleanupLine } from '../../modules/seed/seedRunsDropped.js';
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
import { recordPageUrl } from '../../modules/forge/recordPageUrl.js';
import { ExternalBrowserAdapter } from '../../adapters/browser/ExternalBrowserAdapter.js';

/** Message types handled by SeedRemovalHandler. */
const SEED_REMOVAL_TYPES = new Set([
  'seed:removal:info',
  'seed:removal:list',
  'seed:remove',
  'seed:remove:sweep',
  'seed:remove:automation',
  'seed:open-record',
]);

/** How long the read of what the target's flows create may take, for a sweep: as Forge's. */
const SWEEP_AUTOMATION_TIMEOUT_MS = 60_000;

/** How long listing what a sweep would take may take: the automation read, then one read per object. */
const SWEEP_LIST_TIMEOUT_MS = 120_000;

/** How long reading back the job a run left under way may take: two reads of the job. */
const JOB_READ_TIMEOUT_MS = 60_000;

/** Why a run still writing cannot be removed, until it ends. */
const SEED_STILL_WRITING = 'The seed is still writing: delete what it created once it has ended.';

/** Why a run another window writes cannot be removed, until it ends. */
const SEED_WRITING_ELSEWHERE =
  'The seed is still writing in another window: delete what it created once it has ended there.';

/**
 * The removal of what a Seed run created, from the run's results or the list
 * of earlier seeds, and what the page reads before it asks for one. The
 * command line has had it since a run's summary could be taken back
 * (`sandforge seed --remove`); the panel offered none, and a seed written into
 * an org from it stayed there.
 *
 * - `seed:removal:info` — what the run kept, what a removal would take, and
 *   why none can run when none can: read from what the extension kept,
 *   nothing asked of the org but the Bulk API job a run whose window closed
 *   left under way, read back by its id (`withJobAnswered`).
 * - `seed:removal:list` — the same for every run kept, newest first: the runs
 *   of earlier windows, which a reload left removable. The panel's CSV
 *   imports and clones are among them, named by their way.
 * - `seed:remove:sweep` — what a sweep asked with the removal would take,
 *   read only, for the confirmation to list (`listSweep`).
 * - `seed:remove` — the removal itself, its sweep first when asked: the one
 *   the command line runs
 *   (`removeSyncRun`, Forge's), judged by Production Guard as the delete it
 *   is, at the tier Forge's, Frozen's and Sync's removals take the target for
 *   — a production org is refused, a Developer Edition is not — run on the
 *   registry and in Live Operations under the id of the request, where Cancel
 *   stops it between two calls to the org, and recorded in the audit trail
 *   whatever its outcome.
 * - `seed:open-record` — the page of a record the run created, opened in the
 *   browser in the org it wrote to: the results' way to the data they seeded.
 */
export class SeedRemovalHandler implements DomainHandler {
  private creations?: SeedRunCreations;
  /** The runs of the other modules on an org, for a sweep to be told of them; none until set. */
  private otherModuleRuns: OtherModuleRuns = () => Promise.resolve([]);
  private registry?: BackgroundOperationRegistry;
  private liveTracker?: LiveOperationTracker;
  /**
   * Reads what the target's flows create, for a sweep: a reader of the
   * handler's own, over its connections, loaded on its first read. It was
   * Forge's, handed over once Forge's composition had loaded: a sweep listed
   * before then said the target's automation was not read.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };
  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;
  /** The runs being removed now: one removal at a time each. */
  private readonly removing = new Set<string>();

  /** Opens a record's page in the browser, through VS Code. */
  private readonly externalBrowser: ExternalBrowserAdapter;

  /**
   * @param deps - Injected handler dependencies.
   * @param externalBrowser - Injected for tests; defaults to VS Code's `openExternal`.
   * @param isRunning - Whether a run is still writing, in this window.
   * @param self - This window's process, as a run's file names the process
   *   writing it: a run another one alive writes is still writing too.
   */
  constructor(
    private readonly deps: HandlerDeps,
    externalBrowser?: ExternalBrowserAdapter,
    private readonly isRunning: (runId: string) => boolean = () => false,
    private readonly self: RunWriterHost = THIS_HOST,
  ) {
    this.externalBrowser = externalBrowser ?? new ExternalBrowserAdapter();
  }

  /**
   * Whether another window writes the run now (`writtenElsewhere`): listed as
   * a seed that stopped, its open Bulk API job was aborted mid-upload by the
   * listing, and its removal let through.
   */
  private elsewhere(run: SyncRunKept): boolean {
    return !this.isRunning(run.runId) && writtenElsewhere(run, this.self);
  }

  /** Where the Seed runs keep what they created. */
  setRunCreations(store: SeedRunCreations): void {
    this.creations = store;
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

  /** The registry a removal runs on, where Live Operations' Cancel reaches it. */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /** The Monitor's live operations, which list a removal while it runs. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SEED_REMOVAL_TYPES.has(msg.type)) return false;
    if (msg.type === 'seed:removal:info') await this.handleInfo(msg);
    else if (msg.type === 'seed:removal:list') await this.handleList(msg);
    else if (msg.type === 'seed:remove:sweep') await this.handleSweepList(msg);
    else if (msg.type === 'seed:remove:automation') await this.handleRemovalAutomation(msg);
    else if (msg.type === 'seed:open-record') await this.handleOpenRecord(msg);
    else await this.handleRemove(msg);
    return true;
  }

  /** The tier a removal takes the target for: a Forge removal's (`guardTierOf`). */
  private tierOf(targetOrgId: string): SafetyTier {
    const org = this.deps.orgManager.getOrg(targetOrgId);
    return guardTierOf(org);
  }

  /**
   * What a run kept, as the page reads it, and why no removal can run when
   * none can; with `jobStates`, what the org said of each Bulk API job of it
   * no line answers. `byFile` is read once for the runs of a list.
   */
  private infoOf(
    run: SyncRunKept,
    jobStates?: JobStates,
    byFile = stoppedByFile(this.deps.configStore),
  ): SeedRunRemovalInfo {
    const plan = syncRemovalPlan(run);
    const writing = !run.end && (this.isRunning(run.runId) || this.elsewhere(run));
    const [broken] = run.brokenCalls ?? [];
    /** The call the page names: under way as the run stopped, or the first that broke once out. */
    const call = writing ? undefined : ((run.end ? undefined : run.inFlight) ?? broken);
    /** The REST call the removal's sweep settles: a Bulk API job is read back by its id. */
    const callOpen = writing ? undefined : restCallUnderWay(run);
    const jobs = writing ? [] : (run.jobs ?? []);
    const info: SeedRunRemovalInfo = {
      runId: run.runId,
      targetOrgId: run.targetOrgId,
      startedAt: run.startedAt,
      endedAt: run.end?.at ?? run.lastWrittenAt ?? run.startedAt,
      // A CSV import and a clone are kept and listed with the seeds, named.
      ...(run.origin ? { origin: run.origin } : {}),
      ...(run.origin === 'clone' ? { sourceOrgId: run.sourceOrgId } : {}),
      // A pipeline's seed is listed with the page's, by the pipeline that ran it.
      ...(run.pipeline ? { pipeline: run.pipeline } : {}),
      // A run is kept as it writes: one whose window closed under it has no
      // end, and so has one still writing in this window, which is not it.
      ...(run.end
        ? {}
        : this.isRunning(run.runId)
          ? { running: true as const }
          : this.elsewhere(run)
            ? { runningElsewhere: true as const }
            : { unfinished: true as const }),
      // Why, when its own file stopped it: said by the audit trail alone, the
      // file taking no more lines.
      ...(!writing && byFile.run(run.runId) ? { stoppedByFile: true as const } : {}),
      // The call it had under way: a stop with a call in flight listed two
      // records created when the org held three. Or one that broke once out,
      // which a run that went on and ended names too (`brokenCalls`).
      ...(call
        ? {
            inFlight: {
              objectApiName: call.objectApiName,
              rows: call.rows,
              ...(call === broken ? { broke: true as const } : {}),
              ...(call.job !== undefined ? { job: true as const } : { at: call.at }),
            },
          }
        : {}),
      // No list can look for its user: where no removal goes, the card names
      // the word instead, where the command line takes it alone.
      ...(callOpen && userUntold(run) && wordGoesAlone(run) ? { userUntold: true as const } : {}),
      // A job is no sweep's to settle: read back by its id as the run is
      // listed, or accepted from the command line once the org can no longer
      // be asked about it. A removal that leaves one ends partial, and the
      // card says why.
      ...(jobs.length > 0
        ? {
            jobs: jobs.map((job) => {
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
      // What the command line's removal is handed, of a job or a call.
      ...((jobs.length > 0 || callOpen) && this.creations
        ? { runFile: this.creations.pathOf(run.runId) }
        : {}),
      created: createdCount(run),
      // What a rewind's mark on the line tells inside its checkpoint from outside it.
      objects: [
        ...new Set([
          ...run.created.map(({ objectApiName }) => objectApiName),
          ...(run.overwritten ?? []).map(({ objectApiName }) => objectApiName),
        ]),
      ],
      left: plan.map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length })),
      ...(run.removal?.undo ? { removed: run.removal.undo } : {}),
      // What the list offers a rewind to the moment before the run from.
      ...(run.checkpoint ? { checkpoint: run.checkpoint } : {}),
    };
    // Once a removal marked it: what one taking every record again would
    // take, should an undo of a rewind have brought back what it found gone.
    const every = run.removal?.undo ? syncRemovalPlan(run, true) : [];
    const listed: SeedRunRemovalInfo =
      every.length > 0
        ? {
            ...info,
            createdByObject: every.map(({ objectApiName, ids }) => ({
              objectApiName,
              count: ids.length,
            })),
          }
        : info;
    const offered = plan.length > 0 ? plan : every;
    if (offered.length === 0) {
      // A run that names its call alone: its removal's one write is the
      // sweep's delete on the call's object, judged as that delete.
      if (!callOpen) return listed;
      const calls = restCallsOpen(run);
      const refusal = this.refusalOf(run, [], {
        objectName: [...new Set(calls.map((one) => one.objectApiName))].join(', '),
        recordCount: { atMost: calls.reduce((sum, one) => sum + one.rows, 0) },
      });
      return refusal ? { ...listed, refusal } : listed;
    }
    const refusal = this.refusalOf(run, offered);
    return refusal ? { ...listed, refusal } : listed;
  }

  /**
   * A run's line with the scenario it was seeded from, when it kept a
   * companion file: the run's card then offers its agent's test file, and
   * says once the run is removed that the file names cases gone. A file that
   * does not read is left out of the line; writing the test file says why.
   */
  private async withScenario(info: SeedRunRemovalInfo): Promise<SeedRunRemovalInfo> {
    const store = this.creations;
    if (!store || info.origin) return info;
    try {
      const { nodeScenarioSidecarFiles, readScenarioRunSidecar } =
        await import('../../modules/seed/scenario/scenarioRunSidecar.js');
      const read = await readScenarioRunSidecar(
        nodeScenarioSidecarFiles(),
        store.storagePath,
        info.runId,
      );
      if (read.kind !== 'read') return info;
      const { packId, agent } = read.sidecar;
      return { ...info, scenario: { packId, ...(agent ? { agent: agent.agent } : {}) } };
    } catch {
      return info;
    }
  }

  /**
   * Why a removal of the run cannot run now, before anything is asked of the
   * org; of a run that names its call alone, `asked` is the sweep's delete.
   */
  private refusalOf(
    run: SyncRunKept,
    plan: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
    asked?: Pick<Parameters<ProductionGuard['check']>[0], 'objectName' | 'recordCount'>,
  ): SeedRunRemovalInfo['refusal'] {
    if (this.isRunning(run.runId)) {
      return { code: 'RUNNING', message: SEED_STILL_WRITING };
    }
    if (this.elsewhere(run)) return { code: 'RUNNING', message: SEED_WRITING_ELSEWHERE };
    if (!this.deps.orgManager.getOrg(run.targetOrgId)) {
      return {
        code: 'ORG_GONE',
        message:
          'The org the run wrote to is no longer connected: connect it again to delete its records.',
      };
    }
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) return { code: 'NO_GUARD', message: PRODUCTION_GUARD_MISSING.message };
    const check = guard.check({
      orgId: run.targetOrgId,
      orgTier: this.tierOf(run.targetOrgId),
      operation: 'delete',
      objectName: plan.map((o) => o.objectApiName).join(', '),
      recordCount: plan.reduce((sum, o) => sum + o.ids.length, 0),
      ...asked,
      module: 'seed',
    });
    return check.allowed
      ? undefined
      : { code: 'GUARD_BLOCKED', message: check.blockedReason ?? check.impactSummary };
  }

  /**
   * A run as it reads once the Bulk API jobs no line of its file answers are
   * answered: a run no window writes any more, ended or not, with a job the
   * org opened. The job ran on to its end on the org's side, and its records
   * were in the org with no line of them; read back from each job by its id
   * (`answerJobsInFlight`), they go into the run's file, and the run is
   * listed and removed with them. A job still running, or one the org cannot
   * be asked about, leaves the run as it is, said in the log, and is asked
   * again next time. Nothing is asked of an org for any other run.
   */
  private async withJobAnswered(run: SyncRunKept): Promise<SyncRunKept> {
    return (await this.jobsReadBack(run)).run;
  }

  /**
   * {@link withJobAnswered}, with what the org said of each job it left
   * unanswered: still running, or not to be asked about. The card says to
   * wait for the first, and gives the command line's removal for the second.
   */
  private async jobsReadBack(run: SyncRunKept): Promise<{ run: SyncRunKept; states: JobStates }> {
    const store = this.creations;
    const none: JobStates = new Map();
    if (!store || (run.jobs ?? []).length === 0) return { run, states: none };
    if (this.isRunning(run.runId) || this.elsewhere(run)) return { run, states: none };
    if (!this.deps.orgManager.getOrg(run.targetOrgId)) return { run, states: none };
    const context = `seed:removal of ${run.runId}`;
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

  /**
   * The `sandforge cleanup` line that lists, without deleting, what was
   * created in the org a dropped run wrote to since its day, as
   * {@link panelCleanupLine} names that org.
   */
  private cleanupLineOf(dropped: SeedRunDropped): string {
    return panelCleanupLine(dropped, this.deps.orgManager.getOrg(dropped.targetOrgId));
  }

  /**
   * What `NOT_KEPT` says of a run nothing of which is kept: of one the bound
   * on the runs' files dropped, its records still in its org, when it was
   * dropped, what it left, and the cleanup line that lists them, before the
   * rewind and the emptying; it said only that the run had created nothing
   * or been dropped.
   */
  private notKeptWords(dropped: SeedRunDropped | undefined): string {
    const otherWays =
      'rewind the org to a checkpoint taken before it, or empty its objects (DataOps, Cleanup, ' +
      'Empty objects), which deletes every record of them.';
    if (!dropped) {
      return (
        'Nothing this run created is kept: it created nothing, or was dropped to make room ' +
        `for newer seeds. To delete its records, ${otherWays}`
      );
    }
    return `${droppedRunWords(dropped, this.cleanupLineOf(dropped))} Or ${otherWays}`;
  }

  private async handleInfo(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      seedRemovalInfoPayloadSchema,
      msg,
      'seed:remove:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const kept = await this.creations?.get(parsed.runId);
      const read = kept ? await this.jobsReadBack(kept) : undefined;
      const run = read?.run;
      // Nothing of it kept: what the index of dropped runs says of it, if anything.
      const dropped = run ? undefined : await this.creations?.dropped(parsed.runId);
      const response = buildResponse(this.deps, msg, 'seed:removal:info:response', {
        info: run ? await this.withScenario(this.infoOf(run, read?.states)) : null,
        ...(dropped
          ? {
              dropped,
              cleanupLine: this.cleanupLineOf(dropped),
            }
          : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:removal:info', 'seed:remove:error', msg, err);
    }
  }

  /**
   * Open in the browser the page of a record a run created, in the org the
   * run wrote to: what the results offer once a seed has written, so the
   * records it made are one click away rather than a search through the org.
   *
   * The page names the run and the record, and nothing else: the schema
   * refuses any other key, so no address comes from the page. What the run
   * kept says what it created, of which object, and where; a record it does
   * not name as created is refused, and the address is built from the org's
   * stored instance URL behind the HTTPS gate, as Forge's results open theirs.
   * Refusals leave on `seed:open-record:error`; the response carries what the
   * browser did.
   */
  private async handleOpenRecord(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      seedOpenRecordPayloadSchema,
      msg,
      'seed:open-record:error',
      this.deps,
    );
    if (!parsed) return;
    const refuse = (message: string, code: string): void => {
      sendHandlerError(
        this.deps,
        'seed:open-record',
        'seed:open-record:error',
        msg,
        new Error(message),
        { code },
      );
    };
    try {
      const run = await this.creations?.get(parsed.runId);
      if (!run) {
        refuse('Nothing of this run is kept any more.', 'NOT_KEPT');
        return;
      }
      // The same record whichever length its id is written in.
      const wanted = parsed.recordId.slice(0, 15);
      let created: { objectApiName: string; id: string } | undefined;
      for (const { objectApiName, ids } of run.created) {
        const id = ids.find((candidate) => candidate.slice(0, 15) === wanted);
        if (id) {
          created = { objectApiName, id };
          break;
        }
      }
      if (!created) {
        refuse('This record is not one this run created.', 'NOT_CREATED');
        return;
      }
      const org = this.deps.orgManager.getOrg(run.targetOrgId);
      if (!org) {
        refuse('The org this run wrote to is no longer connected.', 'ORG_NOT_FOUND');
        return;
      }
      const target = recordPageUrl(org.instanceUrl, created.objectApiName, created.id);
      if (!target.ok) {
        const why =
          target.reason === 'not-https'
            ? `its instance URL must use HTTPS, got "${target.protocol}"`
            : target.reason === 'invalid'
              ? 'its instance URL is not a valid URL'
              : 'the record is not one an address can be built for';
        refuse(
          `Cannot open the record in "${orgDisplayName(org)}": ${why}.`,
          target.reason === 'not-a-record' ? 'NOT_CREATED' : 'INVALID_INSTANCE_URL',
        );
        return;
      }
      const outcome = await this.externalBrowser.open(target.url);
      const response = buildResponse(this.deps, msg, 'seed:open-record:response', outcome);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} status=${outcome.status}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:open-record', 'seed:open-record:error', msg, err);
    }
  }

  /**
   * `seed:removal:list`: every run kept, newest first, as `seed:removal:info`
   * reads one — the history of the seeds a reload left removable, and of those
   * removed already.
   */
  private async handleList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    try {
      const runs: Array<{ run: SyncRunKept; states: JobStates }> = [];
      for (const run of (await this.creations?.list()) ?? []) {
        runs.push(await this.jobsReadBack(run));
      }
      const infos: SeedRunRemovalInfo[] = [];
      const byFile = stoppedByFile(this.deps.configStore);
      for (const { run, states } of runs) {
        infos.push(await this.withScenario(this.infoOf(run, states, byFile)));
      }
      const response = buildResponse(this.deps, msg, 'seed:removal:list:response', {
        runs: infos,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} runs=${runs.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:removal:list', 'seed:remove:error', msg, err);
    }
  }

  /**
   * What a sweep of a run is told: the run's records read back from the org
   * for its window, and what the target's flows create, read now.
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
    let automation: ForgeTargetAutomation | { error: string };
    try {
      automation = await new TimeoutManager(SWEEP_AUTOMATION_TIMEOUT_MS).withTimeout(
        `${context} automation`,
        () =>
          reader.read(
            run.targetOrgId,
            run.created.map((object) => object.objectApiName),
          ),
      );
    } catch (err: unknown) {
      automation = { error: extractErrorMessage(err) };
    }
    // The window the other runs are judged by is the one read back from the
    // run's records, so what ties a record to the run comes after them.
    const org = over?.org ?? datesIn(run.targetOrgId, run.runId).reading(removalOrg(conn, context));
    // A run that stopped part way is dated by the writes its file names too,
    // the call it stopped during among them, as the command line dates it.
    const writes = callWrites(run, serverTime ?? (() => org.serverTime()));
    const input = await seedSweepInput(
      org,
      run.created,
      automation,
      signal,
      writes,
      [],
      { ...(run.runUserId ? { runUserId: run.runUserId } : {}), ties: {} },
      over?.datingStatements,
    );
    return withoutPlatformCopies(
      {
        ...input,
        ties: {
          ...input.ties,
          ...(await keptRunTies(
            run,
            input.writtenBetween,
            (await this.creations?.list().catch(() => [])) ?? [],
            this.otherModuleRuns,
          )),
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
    if (this.isRunning(run.runId) || this.elsewhere(run)) return REACTION_RUNNING;
    return keptReactionRun(run, (conn, read) =>
      this.sweepInputOf(conn, run, 'run:reaction', read.signal, undefined, read),
    );
  }

  /** The runs kept here that wrote to an org, for the sweep of another module's run. */
  async localRunsOn(targetOrgId: string): Promise<LocalRun[]> {
    return keptRunsOn((await this.creations?.list().catch(() => [])) ?? [], targetOrgId);
  }

  /** Where the runs of the other modules on an org are read from, for a sweep to be told of them. */
  setOtherModuleRuns(runs: OtherModuleRuns): void {
    this.otherModuleRuns = runs;
  }

  /**
   * `seed:remove:sweep`: what a sweep asked with the removal of a run would
   * take, for the removal's confirmation to list before the user types the
   * org's name — per object, what the run's user created during the run that
   * the run did not write, a few of each by name, what could not be looked
   * at, and why a sweep would be refused. Read only.
   */
  private async handleSweepList(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      seedRemoveSweepPayloadSchema,
      msg,
      'seed:remove:sweep:error',
      this.deps,
    );
    if (!parsed) return;
    const refuse = (message: string, code: string): void =>
      sendHandlerError(
        this.deps,
        'seed:remove:sweep',
        'seed:remove:sweep:error',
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
          'The org the run wrote to is no longer connected: connect it again to delete its records.',
          'ORG_GONE',
        );
        return;
      }
      const clock = orgClock();
      // Stops what the list reads once its time is up, or one of its reads
      // failed. The dating of the run's records the call is settled by is
      // read after, by `callAfterSweep`, once the list is in.
      const stop = new AbortController();
      const listing = await new TimeoutManager(SWEEP_LIST_TIMEOUT_MS)
        .withTimeout('seed:remove:sweep', async () => {
          const conn = await getJsforceConnection(
            run.targetOrgId,
            this.deps.orgRegistry,
            this.deps.orgManager,
          );
          // Told as the removal's sweep is told (`sweepInputOfRun`): the
          // object of a call the run stopped during looked at too.
          const input = await sweepInputOfRun(
            run,
            clock,
            removalOrg(conn, 'seed:remove:sweep'),
            (serverTime) =>
              this.sweepInputOf(conn, run, 'seed:remove:sweep', stop.signal, serverTime),
            stop.signal,
          );
          return listSweep(
            datesIn(run.targetOrgId, run.runId).reading(sweepOrgOf(conn, 'seed:remove:sweep')),
            input,
            run.removal?.removalSpans ?? [],
          );
        })
        .catch((err: unknown) => {
          stop.abort();
          throw err;
        });
      // Settled by the list that found nothing of it in its window, as
      // `--sweep-list` settles it.
      const call = await callAfterSweep({
        store: this.creations,
        run,
        call: restCallUnderWay(run),
        listing,
        clock,
        by: 'sweep-list',
        say: (line) => this.deps.log(`[INFO] seed:remove:sweep ${run.runId}: ${line.trim()}`),
      });
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'seed:remove:sweep:response', {
          runId: run.runId,
          listing,
          ...(call
            ? {
                call: {
                  objectApiName: call.objectApiName,
                  rows: call.rows,
                  settled: call.settled === true,
                  ...brokeOf(call),
                  ...uncheckedOf(call, this.creations?.pathOf(run.runId)),
                  ...(call.retryAt !== undefined ? { retryAt: call.retryAt } : {}),
                },
              }
            : {}),
        }),
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:remove:sweep', 'seed:remove:sweep:error', msg, err, {
        code: err instanceof TimeoutError ? 'TIMEOUT' : 'SWEEP_ERROR',
        retryable: true,
      });
    }
  }

  /**
   * The objects each step of a removal of the run writes, as the removal
   * takes them: the activated orders it sets back to Draft, then what it
   * deletes — every record it created (`again`) or what is left, the
   * duplicate record sets it takes with the records of a run that kept the
   * user it wrote as, and those its deletes leave empty, whoever the run wrote
   * as (`sets`) —, and what a sweep asked with it deletes (`swept`).
   */
  private removalStepsOf(
    run: SyncRunKept,
    again: boolean,
    sets: Pick<DuplicateSetsOfRemoval, 'objects'>,
    swept: readonly string[],
  ): ForgeRemovalSteps {
    const removed = [
      ...new Set(syncRemovalPlan(run, again).map(({ objectApiName }) => objectApiName)),
    ];
    return removalStepsWithSweep(
      {
        setToDraft: setBackToDraftOf(removed),
        delete: objectsRemovedWithSets(removed, sets, { userKept: run.runUserId !== undefined }),
      },
      swept,
    );
  }

  /**
   * The duplicate record sets a removal of the run leaves empty, read for its
   * confirmation as the removal reads them before its first delete, by the
   * items that name the run's records. None asked of a run that kept its
   * user, whose removal takes its sets itself and names them already. Of an
   * org that cannot be reached for them now, or that refuses the read of
   * their items, the sets' object is read as one the removal deletes: it
   * reads them again before its deletes and may find some.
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
        removalOrg(conn, 'seed:remove:automation'),
        run.created,
      );
      return sets.unread !== undefined ? unread : sets;
    } catch {
      return unread;
    }
  }

  /**
   * `seed:remove:automation`: what the target runs as a removal of the run
   * takes it back, for the confirmation to list before the user types the
   * org's name, as a Sync run's confirmation lists it — read on the objects
   * each step of the removal writes ({@link removalStepsOf}). The
   * confirmation read nothing of it: a trigger on what the removal deleted
   * ran unannounced, and the mute was offered without saying what it would
   * silence. Read only.
   */
  private async handleRemovalAutomation(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      seedRemoveAutomationPayloadSchema,
      msg,
      'seed:remove:automation:error',
      this.deps,
    );
    if (!parsed) return;
    const refuse = (message: string, code: string): void =>
      sendHandlerError(
        this.deps,
        'seed:remove:automation',
        'seed:remove:automation:error',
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
          'The org the run wrote to is no longer connected: connect it again to delete its records.',
          'ORG_GONE',
        );
        return;
      }
      const steps = this.removalStepsOf(
        run,
        parsed.again === true,
        await this.setsOfConfirmation(run),
        parsed.sweptObjects ?? [],
      );
      const objects = [...new Set(Object.values(steps).flat())];
      const reader = this.targetAutomation;
      const automation = await new TimeoutManager(SWEEP_AUTOMATION_TIMEOUT_MS).withTimeout(
        'seed:remove:automation',
        () => reader.read(run.targetOrgId, objects),
      );
      const response = buildResponse(this.deps, msg, 'seed:remove:automation:response', {
        runId: run.runId,
        automation,
        steps,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(
        this.deps,
        'seed:remove:automation',
        'seed:remove:automation:error',
        msg,
        err,
        { code: err instanceof TimeoutError ? 'TIMEOUT' : 'AUTOMATION_ERROR', retryable: true },
      );
    }
  }

  /**
   * The sweep of a run's removal, in its parts around the run's records
   * (`removalSweepOf`): what the target's automation made for the run, as
   * its user, tied to what the run created — what came late or is tied to
   * nothing only when asked too — judged by Production Guard as a delete
   * before its first one, recorded in the audit trail beside the removal as
   * a `cleanup_delete` with a `sweep` detail, whatever it ended on. Its first
   * part runs before the run's records go, as a Frozen load's does: a task
   * the target's automation hung under one of them would otherwise keep that
   * record.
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
      org: dates.watching(sweepOrgOf(conn, 'seed:remove sweep', context.signal)),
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
        module: 'seed',
      },
      onGuardDecision: (result, guard) => {
        const details = sweepAuditDetails(result, '');
        delete details.forgeId;
        recordWriteRun(this.deps, {
          action: 'cleanup_delete',
          module: 'seed',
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
              `[WARN] seed:remove ${context.operationId}: what the sweep found made for the run ` +
                `could not be kept: ${extractErrorMessage(err)}`,
            );
          });
      },
    });
  }

  /** Answer a `seed:remove` that removes nothing, on its error channel. */
  private refuse(msg: InboundRequest, message: string, code: string, retryable = false): void {
    sendHandlerError(this.deps, 'seed:remove', 'seed:remove:error', msg, new Error(message), {
      code,
      ...(retryable ? { retryable } : {}),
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
      module: 'seed',
      operationId: msg.id,
      orgId: run.targetOrgId,
      outcome,
      ...extra,
      details: { runId: run.runId },
    });
  }

  /**
   * `seed:remove`: refused before anything is read from the org when nothing
   * of the run is kept, it left nothing to remove, it is being removed now,
   * or its org is gone; then Production Guard judges the delete, and the
   * removal runs.
   */
  /** Where and how a removal that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /** Where and how the mute leases are kept, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  private async handleRemove(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedRemovePayloadSchema, msg, 'seed:remove:error', this.deps);
    if (!parsed) return;
    const store = this.creations;
    const inFile = await store?.get(parsed.runId);
    if (!store || !inFile) {
      this.refuse(msg, this.notKeptWords(await store?.dropped(parsed.runId)), 'NOT_KEPT');
      return;
    }
    const { run, states } = await this.jobsReadBack(inFile);
    const again = parsed.again === true;
    // Still writing in this window: its accounts would go while its contacts
    // are inserted under them. Sync refuses its runs the same way.
    if (this.isRunning(run.runId)) {
      this.refuse(msg, SEED_STILL_WRITING, 'RUNNING');
      return;
    }
    if (this.elsewhere(run)) {
      this.refuse(msg, SEED_WRITING_ELSEWHERE, 'RUNNING');
      return;
    }
    // A sweep asked goes whatever is left of the run's records, as the
    // command line's does: it settles the call the run stopped during, and
    // takes what the confirmation listed. Refused here, a run whose records a
    // first removal took had no way out of its call, and one whose call that
    // very list had settled kept what the list showed.
    const callUnderWay = restCallUnderWay(run);
    if (parsed.sweep !== true && syncRemovalPlan(run, again).length === 0) {
      const jobs = run.jobs ?? [];
      const jobRuns = refusedWhileItsJobRuns(jobs, states);
      if (jobRuns) {
        this.refuse(msg, jobRuns.message, jobRuns.code);
        return;
      }
      // Said removed and no more, the call it stopped during read as taken too.
      const callStays =
        (callUnderWay
          ? ` ${callNamedWords(callUnderWay, 'The')} stays named: run the removal again with ` +
            'the sweep ticked, which settles the call once it finds nothing of it left.'
          : '') + jobsNotReadWords(jobs, states);
      if (run.removal?.undo) {
        this.refuse(
          msg,
          `What this run created was deleted already, on ${run.removal.undo.removedAt}.${callStays}`,
          'ALREADY_REMOVED',
        );
      } else {
        // A call settled at the person's word may have written: said, as the
        // command line's removal says it (`nothingToRemoveLines`).
        const accepted = callsAcceptedSaid(run);
        this.refuse(
          msg,
          `${accepted || jobs.length > 0 ? "This run's file names nothing it created to delete." : 'This run created nothing to delete.'}${accepted}${callStays}`,
          'NOTHING_TO_REMOVE',
        );
      }
      return;
    }
    if (!this.deps.orgManager.getOrg(run.targetOrgId)) {
      this.refuse(
        msg,
        'The org the run wrote to is no longer connected: connect it again to delete its records.',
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
        },
        pending,
      );
    } finally {
      this.removing.delete(run.runId);
      pending?.release();
    }
  }

  /**
   * The removal once the request names a run whose records can be removed:
   * what its removals left, or, `again`, every record it created.
   */
  private async removeRun(
    msg: InboundRequest,
    store: SeedRunCreations,
    run: SyncRunKept,
    asked: {
      includeChanged: boolean;
      sweep: boolean;
      sweepLate?: boolean;
      sweepUntied?: boolean;
      again: boolean;
      muteAutomation?: boolean;
    },
    pending: PendingStart | undefined,
  ): Promise<void> {
    const { includeChanged, again } = asked;
    const plan = syncRemovalPlan(run, again);
    const total = plan.reduce((sum, object) => sum + object.ids.length, 0);
    const orgId = run.targetOrgId;

    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      this.recordNotRemoved(msg, run, 'stopped', { code: PRODUCTION_GUARD_MISSING.code });
      this.refuse(msg, PRODUCTION_GUARD_MISSING.message, PRODUCTION_GUARD_MISSING.code);
      return;
    }
    const { check, decision } = await consultProductionGuard(guard, {
      orgId,
      orgTier: this.tierOf(orgId),
      operation: 'delete',
      objectName: plan.map((o) => o.objectApiName).join(', '),
      recordCount: total,
      module: 'seed',
    });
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
          true,
        );
      }
      return;
    }
    // The card's Cancel came while the guard asked: the removal does not start.
    if (pending?.signal.aborted) {
      this.recordNotRemoved(msg, run, 'stopped', { guard: decision, code: ABORTED_BEFORE_START });
      const result: SeedRemovalResult = {
        runId: run.runId,
        status: 'cancelled',
        includeChanged,
        objects: [],
        finishedAt: new Date().toISOString(),
      };
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'seed:remove:response', {
          result,
          operationId: msg.id,
        }),
      );
      return;
    }

    const operationId = msg.id;
    const description = `Deleting ${total} record(s) a Seed run created`;
    const abortController = new AbortController();
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this only prevents an unhandled
    // rejection when no registry has been injected.
    tracked.catch(() => {});
    sendOperationStarted(this.deps, operationId, 'seed', description);
    this.registry?.register(operationId, 'seed', description, tracked, abortController);
    this.liveTracker?.register(operationId, 'seed', description, total);
    /** What the removal failed on, so the registry lists it as failed. */
    let runError: unknown;
    /** The sweep asked with the removal, in its parts around the run's records. */
    let sweeping: RemovalSweep | undefined;
    /**
     * The REST call the run stopped during, and the org's clock as the sweep
     * reads it: settled once the sweep looked at its object through its
     * window and left nothing of it there (`callAfterSweep`).
     */
    const call = restCallUnderWay(run);
    const clock = orgClock();

    try {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      const dates = datesIn(orgId, run.runId);
      // What the sweep is told, read before the removal deletes anything:
      // the call's object looked at too, and the run's records dated for the
      // call to be settled by.
      const sweepInput = asked.sweep
        ? await sweepInputOfRun(
            run,
            clock,
            removalOrg(conn, 'seed:remove sweep'),
            (serverTime) =>
              this.sweepInputOf(conn, run, 'seed:remove sweep', abortController.signal, serverTime),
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
      // the lease: a person answering holds no permission set assigned. It
      // deletes at its turn, once the removal has read the run's records.
      await sweepParts?.ask();
      const org = dates.watching(removalOrg(conn, 'seed:remove'));
      // Read before the first delete: the items that name them go with the records.
      const duplicateSets = await duplicateSetsOfRemoval(org, run.created);
      // Asked to mute, the removal reads what its deletes fire, what the sweep
      // deletes among them, plans the mute from it, and takes the lease before
      // its first delete; it is given back as the removal ends, whatever it
      // ended on. Refused, nothing goes. Read again here, whatever the
      // confirmation listed: what a mute silences is what the org runs as the
      // removal starts (`seed:remove:automation`). Among its deletes, the
      // duplicate record sets it takes with the records of a run that kept
      // the user it wrote as, and those its deletes leave empty, whoever the
      // run wrote as: read on the run's objects alone, a trigger on the sets
      // fired under the mute asked for.
      let removalMute: RunMute | undefined;
      if (asked.muteAutomation === true) {
        const steps = this.removalStepsOf(run, again, duplicateSets, sweepParts?.takes ?? []);
        const objects = steps.delete ?? [];
        const reader = this.targetAutomation;
        const read = await new TimeoutManager(SWEEP_AUTOMATION_TIMEOUT_MS)
          .withTimeout('seed:remove automation', () => reader.read(run.targetOrgId, objects))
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
      const {
        result: removed,
        notes,
        emptied,
      } = await removeSyncRun({
        run,
        org,
        includeChanged,
        ...(again ? { again } : {}),
        store,
        ...(sweepParts
          ? {
              // The removal's sizes and smaller calls, which the sweep spends with it.
              sweep: (splitting) => sweepParts.first(splitting),
              afterRemoval: (splitting) => sweepParts.afterRemoval(splitting),
              automationMade: sweepParts.automationMade,
            }
          : {}),
        ...(run.runUserId ? { runUserId: run.runUserId } : {}),
        onUndeletable: undeletableAsker(this.deps, orgId, 'seed:remove'),
        beforeFirstWrite: takeLease,
        signal: abortController.signal,
        onProgress: (settled, of, objectApiName) => {
          const percent = Math.min(100, Math.round((settled / Math.max(of, 1)) * 100));
          sendOperationProgress(this.deps, operationId, percent, settled, of, objectApiName);
          if (!abortController.signal.aborted) this.registry?.updateProgress(operationId, percent);
          this.liveTracker?.updateProgress(operationId, percent, settled, of, objectApiName);
        },
      })
        // The sets its deletes left empty go while the mute it asked for
        // holds: taken once the lease was given back, a trigger on the sets
        // ran on each, unmuted. Stopped, it makes no call to the org it can
        // do without.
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
        runFile: store.pathOf(run.runId),
        log: (line) => this.deps.log(`[INFO] seed:remove ${operationId}: ${line}`),
      });
      for (const note of [...notes, ...(emptied.note ? [emptied.note] : [])]) {
        this.deps.log(`[WARN] seed:remove ${operationId}: ${note}`);
      }
      /** The run's Bulk API jobs no line answers, read back as the removal began. */
      const jobsLeft = (run.jobs ?? []).length;
      const result: SeedRemovalResult = {
        runId: removed.runId,
        // A call left named, or a job no line answers, leaves it partial, as
        // the command line's and the Sync page's: their rows may be in the org.
        status: statusLeavingRunOpen(
          removalStatusWithSweep(statusWithSetsTaken(removed.status, emptied), swept),
          callSaid,
          jobsLeft,
        ),
        includeChanged: removed.includeChanged,
        objects: emptied.object ? [...removed.objects, emptied.object] : removed.objects,
        finishedAt: removed.finishedAt,
        ...(removed.leftBy ? { leftBy: removed.leftBy } : {}),
        ...(swept ? { sweep: swept } : {}),
        ...(await automationNames(org, swept?.objects ?? [], removed.userNames)),
        ...(callSaid ? { inFlightCall: callSaid } : {}),
        ...(mutedAutomation ? { mutedAutomation } : {}),
      };

      // The sweep has its own entry: this one says what became of the run's records.
      recordWriteRun(this.deps, {
        action: 'cleanup_delete',
        module: 'seed',
        operationId,
        orgId,
        // A set the org refused to delete counts as a record of the run it
        // refused; a call left named, or a job no line answers, leaves it partial.
        outcome: removalAuditOutcome({
          status: statusLeavingRunOpen(
            statusWithSetsTaken(removed.status, emptied),
            callSaid,
            jobsLeft,
          ),
        }),
        guard: decision,
        objects: removalAuditObjects(result.objects),
        ...(result.leftBy ? { leftBy: result.leftBy } : {}),
        ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
        details: { runId: run.runId },
      });

      const response = buildResponse(this.deps, msg, 'seed:remove:response', {
        result,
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
      // A mute refused stopped the removal before its first delete.
      const muteRefused = isMuteRefusedError(error) ? error : undefined;
      this.recordNotRemoved(msg, run, muteRefused ? 'stopped' : 'failure', {
        guard: decision,
        ...(muteRefused ? { code: muteRefused.code } : {}),
      });
      sendHandlerError(this.deps, 'seed:remove', 'seed:remove:error', msg, error, {
        code: muteRefused?.code ?? 'REMOVE_ERROR',
        retryable: true,
      });
      sendOperationCompleted(this.deps, operationId, { status: 'failure' });
      this.liveTracker?.fail(operationId, extractErrorMessage(error));
    } finally {
      settle(runError);
    }
  }
}

/**
 * What the org said of each Bulk API job a run's file leaves unanswered, by
 * its id, as it was read back now: still running, or not to be asked about.
 */
type JobStates = ReadonlyMap<string, 'running' | 'unread'>;
