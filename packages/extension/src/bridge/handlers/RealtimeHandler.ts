import type {
  BaseMessage,
  ConflictStrategy,
  ConnectionTold,
  GuardDecision,
  PayloadOf,
  RealTimeApplyObject,
  RealTimeHeldChange,
  RealTimeSyncMetrics,
} from '@sandforge/shared';
import { guardTierOf } from '@sandforge/shared';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import {
  buildResponse,
  bulkManagerOf,
  connectionToldOf,
  PRODUCTION_GUARD_MISSING,
  productionGuardMissingError,
  robustnessConfigOf,
  sendHandlerError,
  sendNotification,
} from './HandlerTypes.js';
import { organizationIdsNowOf } from './organizationIdNow.js';
import {
  validatePayload,
  realtimeObjectsPayloadSchema,
  realtimeResolveConflictPayloadSchema,
  realtimeResolveConflictsPayloadSchema,
  realtimeStartPayloadSchema,
  realtimeStopPayloadSchema,
} from '../validatePayload.js';
import {
  connectionAnnouncing,
  getJsforceConnection,
  sessionRefusedOn,
} from '../../core/connection/ConnectionHelper.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import { noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import { describeCached } from '../../core/connection/describeCache.js';
import { extractErrorCode, extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { keyPrefixesOnce } from '../../core/common/keyPrefixes.js';
import { inEnglish, type Say } from '../../core/common/say.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { workedObjects } from '../../modules/dataops/RecordRemoval.js';
import { queryAllPages } from '../../modules/forge/queryAllPages.js';
import { BulkDataWriter, type WriterCalls } from '../../modules/sync/BulkDataWriter.js';
import type { ClockedConnection } from '../../modules/sync/clockReadings.js';
import { DataSync } from '../../modules/sync/DataSync.js';
import { askedOfTheUnchecked } from '../../modules/sync/lookupsNotHeld.js';
import { ContactPointNeutralizer } from '../../modules/forge/stages/ContactPointNeutralizer.js';
import { refusalReadsOf } from '../../modules/forge/stages/refusalReads.js';
import { SyncConfigStore } from '../../modules/sync/SyncConfigStore.js';
import { targetWriteFieldsOf } from '../../modules/sync/targetWriteFields.js';
import { applyPlanFor } from '../../modules/realtime/applyPlan.js';
import { REALTIME_CLIENT_ID, changeEventChannel } from '../../modules/realtime/changeEvent.js';
import {
  fayeTransport,
  type CometdTransport,
  type FayeClientLike,
} from '../../modules/realtime/cometdTransport.js';
import { readApiBudget } from '../../modules/forge/ForgeRunGate.js';
import { removalOrg } from '../../modules/forge/ForgeRunRemoval.js';
import { datesIn } from '../../modules/forge/movedDates.js';
import {
  CHANNEL_MEMBERS_QUERY,
  channelMembersOf,
  publishingObjects,
} from '../../modules/realtime/publishingObjects.js';
import {
  OwnWriteLedger,
  RealtimeApplier,
  type ApplierDeps,
  type OrgReader,
  type Resolution,
  type TargetWrite,
} from '../../modules/realtime/RealtimeApplier.js';
import {
  RealtimeSession,
  type FeedEvent,
  type SessionSnapshot,
  type SettledEvent,
} from '../../modules/realtime/RealtimeSession.js';
import { RUN_FILE_UNWRITTEN } from '../../core/engine/callLines.js';
import { ReplayStore } from '../../modules/realtime/ReplayStore.js';
import { openSessionRun, sessionStatusOf } from '../../modules/realtime/sessionRun.js';
import { SessionDeletions } from '../../modules/realtime/sessionDeletions.js';
import { sessionSplitting } from '../../modules/realtime/sessionSplitting.js';
import { SESSION_TEXTS } from '../../modules/realtime/sessionTexts.js';
import { panelWayOut } from '../../modules/sync/earlierRunOpen.js';
import { CopiesLost } from '../../modules/sync/copiesLost.js';
import type { SyncRunCreations } from '../../modules/sync/SyncRunCreations.js';
import type { BackupRecordFiles } from '../../modules/sync/syncOverwrites.js';
import type { HeldChange } from '../../modules/realtime/RealtimeApplier.js';
import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import { listLive } from './liveRun.js';
import type { LiveRun } from './liveRun.js';
import {
  encryptedUnreadOf,
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
} from '../../modules/sync/encryptedFields.js';

/** Message types handled by RealtimeHandler. */
const REALTIME_TYPES = new Set([
  'realtime:start',
  'realtime:stop',
  'realtime:status',
  'realtime:metrics',
  'realtime:objects',
  'realtime:resolve-conflict',
  'realtime:resolve-conflicts',
]);

/**
 * How long a session writes before it is noted again: a run noted with no end
 * is taken for having written for a day at most (`runsNotedIn`).
 */
const NOTED_AGAIN_MS = 60 * 60_000;

/** What a session needs of the orgs. Replaced in tests. */
export interface RealtimeOrgAccess {
  /** A CometD connection to an org, with credentials fresh enough to use. */
  openTransport(orgId: string): Promise<CometdTransport>;
  /** Reads an org. */
  reader(orgId: string): OrgReader;
  /** Who the session is on an org, as its identity service says it. */
  identity?(orgId: string): Promise<{ user_id?: unknown }>;
  /** An org as its time is read, for the session's file to say how far its clock stands. */
  clocked?(orgId: string): Promise<ClockedConnection>;
  /**
   * Sync's write path into an org, each write announced as SandForge's
   * real-time client. A write is never stopped halfway: a session that stops
   * finishes the batch it is writing and stores its resume point past it (see
   * `RealtimeSession.stop`), so a write cut short between two of its batches
   * would leave changes that are never written and never replayed.
   *
   * @param calls - Told of each call the write sends, as a Sync run's writer
   *   tells its run (`BulkDataWriterDeps.calls`): what the session keeps of
   *   what it writes.
   * @param onLimits - Told, after a write, what the limits of the target's
   *   automation have cost the session, once one refused a call.
   * @param say - The language `onLimits` is told them in; English when absent.
   */
  writer(
    orgId: string,
    calls?: WriterCalls,
    onLimits?: (notes: readonly string[]) => void,
    say?: Say,
  ): TargetWrite;
  /** A Tooling API query on an org, every record of it. */
  tooling(orgId: string, soql: string): Promise<Record<string, unknown>[]>;
}

/** What the Streaming API closes a stream with when the session it runs on ended: "401::Authentication invalid". */
const SESSION_REFUSED = /^401\b|INVALID_SESSION_ID/;

/** The orgs as the extension reaches them: through the pooled, validated connections. */
export function liveOrgAccess(deps: HandlerDeps): RealtimeOrgAccess {
  const connect = (orgId: string) => getJsforceConnection(orgId, deps.orgRegistry, deps.orgManager);
  const robustness = robustnessConfigOf(deps);
  return {
    async openTransport(orgId) {
      const connection = await connect(orgId);
      const { streaming } = connection;
      const transport = fayeTransport({
        createClient(extensions) {
          const client = streaming.createClient(extensions);
          // Faye's client listens and disconnects; the typing jsforce ships
          // for it leaves these methods out.
          const faye = client as unknown as FayeClientLike;
          return {
            subscribe: (channel, onMessage) => client.subscribe(channel, onMessage),
            on: (event, listener) => faye.on(event, listener),
            removeListener: (event, listener) => faye.removeListener(event, listener),
            disconnect: () => faye.disconnect(),
          };
        },
      });
      // The stream has a client of its own, which the connection does not hear:
      // told here, a session the org ended is renewed as the stream reopens.
      transport.onDown((reason) => {
        if (SESSION_REFUSED.test(reason)) sessionRefusedOn(connection);
      });
      return transport;
    },
    async identity(orgId) {
      return (await connect(orgId)).identity();
    },
    clocked: connect,
    reader(orgId) {
      return {
        async query(soql, options) {
          const conn = await connect(orgId);
          const scanAll = options?.includeDeleted === true;
          const { records } = await queryAllPages<Record<string, unknown>>(
            {
              query: async (q) => conn.query<Record<string, unknown>>(q, { scanAll }),
              queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
            },
            soql,
          );
          return records;
        },
        async describe(objectApiName) {
          const conn = await connect(orgId);
          const described = await describeCached(orgId, objectApiName, () =>
            conn.describe(objectApiName),
          );
          return { fields: described.fields, childRelationships: described.childRelationships };
        },
        async workedObjects() {
          const conn = await connect(orgId);
          return workedObjects({ describeGlobal: async () => conn.describeGlobal() });
        },
      };
    },
    writer(orgId, calls, onLimits, say = inEnglish) {
      // One for the session, its writer being made again for each write: the
      // size a limit called for is learned once (`sessionSplitting`).
      const splittingNow = sessionSplitting({
        requestsLeft: async () => (await readApiBudget(await connect(orgId))).remaining,
        log: (message) => deps.log(message),
      });
      // One too: what the session's writes date anew of the records of other
      // runs, kept for their removals.
      const dates = datesIn(orgId);
      const keyPrefixes = keyPrefixesOnce(async () => (await connect(orgId)).describeGlobal());
      return async (config, records, contactPoints, leaves, deleting) => {
        const pooled = await connect(orgId);
        // The same session, announcing itself: the org writes the client id
        // into every change event these writes cause (`changeOrigin`), which is
        // how a session knows its own writes when they come back.
        const connection = await connectionAnnouncing(pooled, REALTIME_CLIENT_ID);
        const sending = new BulkDataWriter({
          connection,
          bulkExecutor: new BulkApiExecutor(robustness.bulk.threshold),
          bulkManager: bulkManagerOf(deps),
          retryConfig: robustness.retry,
          // No `signal`: the writer stops a REST write between two batches,
          // and aborts a Bulk API job, on the cancel it is given, and a
          // session's batch has to be finished even when the session is
          // stopped. The session's cancel stops it between batches.
          onProgress: () => {},
          log: (message) => deps.log(message),
          // Each call as it goes and as it answers, kept by the session's
          // record: the writer is made again for each write, the record lives
          // as long as the session.
          ...(calls ? { calls } : {}),
          // A burst whose call passes a limit of the target's automation goes
          // again smaller, as a Sync run's records do.
          splitOnLimits: true,
          splitting: await splittingNow(),
          // What someone edits meanwhile is left by calls held to a date, or
          // that ask it first: a job of the same rows does neither.
          ...(leaves || deleting ? { byRest: true as const } : {}),
        });
        const writer = dates.writing(removalOrg(pooled, 'realtime'), sending, {
          bringsBack: true,
        });
        const dataSync = new DataSync({
          upsert: (...sent) => writer.upsert(...sent),
          insert: (...sent) => writer.insert(...sent),
          update: (...sent) => writer.update(...sent),
          delete: (objectName, ids, batchSize) =>
            writer.delete(objectName, ids, batchSize, deleting ? { over: deleting } : {}),
          describeTargetFields: async (objectApiName) =>
            targetWriteFieldsOf(
              await describeCached(orgId, objectApiName, () => pooled.describe(objectApiName)),
              keyPrefixes,
            ),
          refusalReads: refusalReadsOf(pooled),
          runningUser: async () => (await pooled.identity()).user_id,
          lookupsNotHeld: askedOfTheUnchecked(
            async (soql, options) =>
              (await pooled.query<Record<string, unknown>>(soql, options)).records,
          ),
          ...(contactPoints ? { contactPoints } : {}),
        });
        try {
          return await dataSync.write(config, records, undefined, leaves);
        } finally {
          const notes = writer
            .limitReports(say)
            .flatMap(({ objectApiName: object, notes: said }) =>
              said.map((note) => say(SESSION_TEXTS.objectNote, { object, note })),
            );
          if (notes.length > 0) onLimits?.(notes);
        }
      };
    },
    async tooling(orgId, soql) {
      const conn = await connect(orgId);
      const { records } = await queryAllPages<Record<string, unknown>>(
        {
          query: async (q) => conn.tooling.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.tooling.queryMore<Record<string, unknown>>(url),
        },
        soql,
      );
      return records;
    },
  };
}

/** What a session was asked for: the orgs it runs between, and what it writes. */
interface SessionAsked {
  sourceOrgId: string;
  targetOrgId: string;
  /** The objects it writes, and how, each with what a collision comes to. */
  apply: RealTimeApplyObject[];
  keepContactPoints: boolean;
}

/**
 * What a session was asked for, as its status says it: a page opened again
 * since the session started knows it from there alone. No target for a session
 * started with none.
 */
function askedNamed({
  sourceOrgId,
  targetOrgId,
  apply,
  keepContactPoints,
}: SessionAsked): Pick<
  PayloadOf<'realtime:status:response'>,
  'sourceOrgId' | 'targetOrgId' | 'apply' | 'keepContactPoints'
> {
  return {
    sourceOrgId,
    ...(targetOrgId !== '' ? { targetOrgId } : {}),
    apply,
    ...(keepContactPoints ? { keepContactPoints: true } : {}),
  };
}

/** Most decisions applied in part a notification names; the others are counted. */
const DECISIONS_NAMED_MAX = 3;

/** Most held changes a status carries, the latest: as many as the Conflicts list keeps. */
const HELD_SHOWN_MAX = 500;

/** The notes of a session that stopped, as the page is told them: nothing when it has none. */
const notesOf = (notes: readonly string[]): { notes?: string[] } =>
  notes.length > 0 ? { notes: [...notes] } : {};

/** A held change as the Conflicts list shows it, the key it is written on left out. */
function heldAsShown(change: HeldChange): RealTimeHeldChange {
  return {
    replayId: change.replayId,
    objectApiName: change.objectApiName,
    recordIds: [change.recordId],
    ...(change.recordName === undefined ? {} : { recordName: change.recordName }),
    changeType: change.changeType,
    sourceValues: Object.fromEntries(
      Object.entries(change.record).filter(([field]) => field in change.targetValues),
    ),
    targetValues: change.targetValues,
    targetLastModified: change.targetLastModified,
    ...(change.goesAlong ? { goesAlong: change.goesAlong } : {}),
    ...(change.goesAlongUnread === undefined ? {} : { goesAlongUnread: change.goesAlongUnread }),
  };
}

/**
 * A change held for a decision, as a sentence names it: its object, what the
 * target calls the record, and its Id beside. The id the page knows the
 * change by also holds its replay id, which nobody reads.
 */
function changeNamed(conflictId: string, names: ReadonlyMap<string, string> | undefined): string {
  const [objectApiName = '', recordId = ''] = conflictId.split(':');
  const name = names?.get(conflictId);
  return name === undefined
    ? `${objectApiName} ${recordId}`.trim()
    : `${objectApiName} ${name} (${recordId})`;
}

/** The session of the window, with what cancels it and what reports its end. */
interface RunningSession extends SessionAsked {
  session: RealtimeSession;
  abort: AbortController;
  /** The request that started it, whose id the audit trail records it under. */
  operationId: string;
  /** The guard's decision on its writes; absent for a session that only watches. */
  guard?: GuardDecision;
  /** Settles the operation the registry lists: with an error when the session failed. */
  finish: (error?: string) => void;
  /** Stops listening for a cancel, once the session has ended another way. */
  detach: () => void;
  /** Per object it writes, the encrypted fields its changes go without, read masked. */
  encryptedLeftOut?: Array<{ objectApiName: string; fields: string[]; encryptedUnread?: string }>;
  /**
   * Writes how a session that writes ended into what it kept (`sessionRun`),
   * once; nothing for one that only watches, or in a window that keeps no
   * run. Answers why some of it could not be kept, if it could not.
   */
  endRun: () => Promise<string | undefined>;
}

/**
 * Domain handler for real-time replication (`realtime:*`).
 *
 * One session at a time, living in the extension host: it outlives the panel,
 * and a panel that opens again learns it from `realtime:status`. What the
 * session receives, writes, holds or refuses is pushed as it happens.
 */
export class RealtimeHandler implements DomainHandler {
  private current: RunningSession | undefined;
  /** A start under way, which holds the one session's place while Production Guard asks. */
  private starting: symbol | undefined;
  private lastMetrics: RealTimeSyncMetrics | null = null;
  private registry: BackgroundOperationRegistry | undefined;
  /** The Monitor's Live Operations, which list a session while it runs, with its Cancel. */
  private liveTracker: LiveOperationTracker | undefined;
  private readonly syncConfigs: SyncConfigStore;
  private readonly access: RealtimeOrgAccess;
  /** The language the session's own texts are said in (`HandlerDeps.say`). */
  private readonly say: Say;
  /** Where every Sync run keeps what it wrote: a session that writes keeps it there too. */
  private runCreations: SyncRunCreations | undefined;
  /** The DataOps backup store, where a session keeps first the values it writes over. */
  private backupRecords: BackupRecordFiles | undefined;
  /**
   * The sessions whose file has no end yet: one stopped is still writing its
   * last batch, and its end, after the next can start.
   */
  private readonly openRuns = new Set<string>();
  /**
   * What the sessions of this window wrote, by source and target: the next one
   * goes on from where the last stopped, and a change made before a write of
   * that one met it as someone's edit.
   */
  private readonly ownWrites = new Map<string, OwnWriteLedger>();

  /**
   * @param deps - Handler dependencies.
   * @param access - How the orgs are reached; the live connections by default.
   */
  constructor(
    private readonly deps: HandlerDeps,
    access?: RealtimeOrgAccess,
  ) {
    this.syncConfigs = new SyncConfigStore(deps.configStore);
    this.access = access ?? liveOrgAccess(deps);
    this.say = deps.say ?? inEnglish;
  }

  /**
   * Whether the session of this window writes to the registered org now: one
   * that applies what it receives, while it runs. A session that only watches
   * writes to none. A checkpoint of the org it writes to would hold the
   * session's writes half made.
   */
  isWritingTo(orgId: string): boolean {
    const current = this.current;
    return (
      current !== undefined &&
      current.guard !== undefined &&
      current.session.running &&
      current.targetOrgId === orgId
    );
  }

  /**
   * Whether a session's file is still being written: the session runs, or it
   * stopped and finishes its last batch and its end. Its removal waits for
   * it, as a Sync run's waits for the run (`SyncRemovalHandler`): offered
   * while the session wrote, it would leave what the session went on to
   * create, and a removal of the last batch's records would race its write.
   *
   * @param runId - The session's id, as its file names it.
   */
  isRunning(runId: string): boolean {
    return this.openRuns.has(runId);
  }

  /**
   * Where every Sync run keeps what it created and wrote over: a session
   * that writes keeps it there too, and its removal is the Sync page's.
   */
  setRunCreations(store: SyncRunCreations): void {
    this.runCreations = store;
  }

  /** The DataOps backup store: a session keeps there the values it writes over first. */
  setBackupRecordStore(store: BackupRecordFiles): void {
    this.backupRecords = store;
  }

  /** @inheritdoc */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!REALTIME_TYPES.has(msg.type)) return false;
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    switch (msg.type) {
      case 'realtime:objects':
        await this.handleObjects(msg);
        return true;
      case 'realtime:start':
        await this.handleStart(msg);
        return true;
      case 'realtime:stop':
        await this.handleStop(msg);
        return true;
      case 'realtime:status':
        this.post(buildResponse(this.deps, msg, 'realtime:status:response', this.statusPayload()));
        return true;
      case 'realtime:metrics':
        this.post(
          buildResponse(this.deps, msg, 'realtime:metrics:response', {
            metrics: this.current?.session.metrics() ?? this.lastMetrics,
          }),
        );
        return true;
      case 'realtime:resolve-conflict':
        await this.handleResolve(msg);
        return true;
      case 'realtime:resolve-conflicts':
        await this.handleResolveMany(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * List running sessions with the other background operations, so Live
   * Operations shows one and its Cancel stops it.
   *
   * @param registry - The shared BackgroundOperationRegistry instance.
   */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /**
   * Inject the tracker the Monitor's Live Operations lists runs from: the
   * registry alone is not what the list reads, and a session was never shown.
   */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /** Stop the running session, as the extension deactivates. */
  async dispose(): Promise<void> {
    await this.stopCurrent();
  }

  /**
   * Forget where the channels of an org were read to: after a sandbox refresh
   * it is another org, and its replay ids count from somewhere else.
   *
   * @param orgId - The registered org.
   */
  forgetOrg(orgId: string): void {
    new ReplayStore(this.deps.configStore, orgId).forget();
  }

  private post(message: BaseMessage): void {
    this.deps.broker.postToWebview(message);
    this.deps.log(`[TX] ${message.type} id=${message.id}`);
  }

  /** The changes a flush processed, pushed as they are: no request asks for them. */
  private pushEvents(events: FeedEvent[]): void {
    const message: BaseMessage & { payload: { events: FeedEvent[] } } = {
      id: this.deps.nextId(),
      type: 'realtime:events-batch',
      timestamp: Date.now(),
      payload: { events },
    };
    this.deps.broker.postToWebview(message);
  }

  /** What changes pushed before came to since: their held records decided, or dropped. */
  private pushSettled(outcomes: SettledEvent[]): void {
    const message: BaseMessage & { payload: PayloadOf<'realtime:outcomes'> } = {
      id: this.deps.nextId(),
      type: 'realtime:outcomes',
      timestamp: Date.now(),
      payload: { outcomes },
    };
    this.deps.broker.postToWebview(message);
  }

  /** A change held for a decision, for the Conflicts tab. */
  private pushConflict(change: HeldChange): void {
    const message: BaseMessage & { payload: RealTimeHeldChange } = {
      id: this.deps.nextId(),
      type: 'realtime:conflict',
      timestamp: Date.now(),
      payload: heldAsShown(change),
    };
    this.deps.broker.postToWebview(message);
  }

  /**
   * A session that changed state on its own — its connection lost, back, or
   * given up on — tells the page on the channel the page reads status from,
   * with its orgs and what it writes, as an answer to `realtime:status` names
   * them. Nothing asked, so nothing is correlated.
   */
  private pushStatus(snapshot: SessionSnapshot, asked: SessionAsked, lostTo?: unknown): void {
    const message: BaseMessage & { payload: PayloadOf<'realtime:status:response'> } = {
      id: this.deps.nextId(),
      type: 'realtime:status:response',
      timestamp: Date.now(),
      payload: { ...snapshot, ...askedNamed(asked), ...connectionToldOf(lostTo) },
    };
    this.deps.broker.postToWebview(message);
  }

  /** A session that stopped because its operation was cancelled, which no request asked. */
  private pushStopped(sessionId: string, reason: string, notes: readonly string[]): void {
    const message: BaseMessage & { payload: PayloadOf<'realtime:stopped'> } = {
      id: this.deps.nextId(),
      type: 'realtime:stopped',
      timestamp: Date.now(),
      payload: { sessionId, reason, success: true, ...notesOf(notes) },
    };
    this.deps.broker.postToWebview(message);
  }

  private statusPayload(): PayloadOf<'realtime:status:response'> {
    if (!this.current) return { status: 'disconnected', watchedObjects: [] };
    // A panel opened again learns what the session's changes go without too,
    // the orgs it runs between and what it writes: its page shows the session
    // whatever orgs are picked, and its decisions on held changes name its target.
    const masked = this.current.encryptedLeftOut ?? [];
    // Pushed once as each was held: without them here, a panel opened again
    // left them undecided, and the session's stop dropped them.
    const held = this.current.session.heldChanges().slice(-HELD_SHOWN_MAX);
    return {
      ...this.current.session.snapshot(),
      ...connectionToldOf(this.current.session.lostTo()),
      ...askedNamed(this.current),
      ...(masked.length > 0 ? { encryptedLeftOut: masked } : {}),
      ...(held.length > 0 ? { held: held.map(heldAsShown) } : {}),
    };
  }

  /**
   * Stop the current session, if one runs: finish its batch, close its
   * subscription, and settle the operation the registry lists.
   *
   * @returns The stopped session's id and its notes, its last batch's among
   *   them, or `undefined` when none ran.
   */
  private async stopCurrent(): Promise<{ sessionId: string; notes: string[] } | undefined> {
    const current = this.current;
    if (!current) return undefined;
    this.current = undefined;
    current.detach();
    const dropped = await current.session.stop();
    this.lastMetrics = current.session.metrics();
    current.finish();
    // Its last batch written, what it wrote ends: removable from its tab.
    const unkept = await current.endRun();
    if (current.guard && current.session.snapshot().watchedObjects.length > 0) {
      // A session that wrote is one run of the trail, recorded when it ends;
      // one that received nothing, its source having refused it, wrote nothing.
      recordWriteRun(this.deps, {
        action: 'realtime_sync',
        module: 'sync',
        operationId: current.operationId,
        orgId: current.targetOrgId,
        outcome: sessionStatusOf(this.lastMetrics),
        guard: current.guard,
        objects: current.session.objectCounts(),
        details: {
          // Received, and not in the target: neither is a failure of the session.
          ...(this.lastMetrics.recordsKept > 0
            ? { keptInTarget: this.lastMetrics.recordsKept }
            : {}),
          ...(this.lastMetrics.recordsHeld > 0
            ? { heldUndecided: this.lastMetrics.recordsHeld }
            : {}),
          // Said here, under the id of its file, which took no line of its end.
          ...(unkept !== undefined ? { keptAs: current.session.sessionId } : {}),
        },
        ...(unkept !== undefined ? { code: RUN_FILE_UNWRITTEN } : {}),
        source: { origin: 'org', orgId: current.sourceOrgId },
      });
    }
    if (dropped > 0) {
      sendNotification(
        this.deps,
        'warning',
        this.say(SESSION_TEXTS.title),
        this.say(dropped === 1 ? SESSION_TEXTS.heldDroppedOne : SESSION_TEXTS.heldDropped, {
          count: dropped,
        }),
      );
    }
    return { sessionId: current.session.sessionId, notes: current.session.snapshot().notes };
  }

  private async handleObjects(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(realtimeObjectsPayloadSchema, msg, 'realtime:error', this.deps);
    if (!parsed) return;
    try {
      const rows = await this.access.tooling(parsed.sourceOrgId, CHANNEL_MEMBERS_QUERY);
      const target = this.access.reader(parsed.targetOrgId);
      const objects = await publishingObjects(
        channelMembersOf(rows),
        target,
        this.syncConfigs.list(),
        parsed,
        (message) => this.deps.log(message),
      );
      this.post(buildResponse(this.deps, msg, 'realtime:objects:response', { objects }));
    } catch (err: unknown) {
      // Under the org's own code, which the page words: the Tooling query a
      // user without Setup access is refused was shown with no hint at all.
      const code = extractErrorCode(extractErrorMessage(err));
      sendHandlerError(
        this.deps,
        'realtime:objects',
        'realtime:error',
        msg,
        err,
        code ? { code } : undefined,
      );
    }
  }

  /**
   * Which of the records a session would create in the target a run of Sync
   * copied there, its key anonymized (`ApplierDeps.copiesLost`): told from the
   * runs this window keeps, those made while the session goes on with them
   * (`CopiesLost`). Nothing in a window that keeps none.
   *
   * @param sessionId - The session's own run, whose file is not looked at.
   */
  private copiesLostTo(
    { sourceOrgId, targetOrgId }: { sourceOrgId: string; targetOrgId: string },
    target: OrgReader,
    sessionId: string,
  ): ApplierDeps['copiesLost'] {
    const runs = this.runCreations;
    if (!runs) return undefined;
    const orgs = { sourceOrgId, targetOrgId };
    const { sourceOrganizationId, ...named } = organizationIdsNowOf(this.deps, orgs);
    const copies = new CopiesLost(
      { id: '', sourceOrgId },
      {
        runs: {
          list: () => runs.list(),
          pathOf: (runId) => runs.pathOf(runId),
          target: { targetOrgId, ...named },
          ...(sourceOrganizationId !== undefined ? { sourceOrganizationId } : {}),
          wayOut: panelWayOut,
        },
        query: (soql) => target.query(soql),
      },
      () => runs.stamp(sessionId),
    );
    return (object, records) =>
      copies.among(object, records, async () =>
        targetWriteFieldsOf(await target.describe(object.objectApiName)),
      );
  }

  private async handleStart(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(realtimeStartPayloadSchema, msg, 'realtime:error', this.deps);
    if (!parsed) return;
    const refuse = (error: string, told: ConnectionTold = {}): void => {
      this.post(
        buildResponse(this.deps, msg, 'realtime:started', {
          success: false,
          watchedObjects: [],
          refused: [],
          notes: [],
          error,
          ...told,
        }),
      );
    };

    if (this.current?.session.running) {
      refuse(this.say(SESSION_TEXTS.alreadyRunning, { id: this.current.session.sessionId }));
      return;
    }
    // Two starts asked while the guard was consulted each opened a session:
    // the host kept the second, and Stop left the first one writing.
    if (this.starting) {
      refuse(this.say(SESSION_TEXTS.alreadyStarting));
      return;
    }

    const start = Symbol('start');
    this.starting = start;
    try {
      const plans = parsed.apply.map((apply) =>
        applyPlanFor(
          apply,
          (configId) => this.syncConfigs.load(configId),
          parsed,
          { keepContactPoints: parsed.keepContactPoints === true },
          this.say,
        ),
      );

      const decision =
        plans.length > 0
          ? await this.passesProductionGuard(msg, parsed.targetOrgId, plans)
          : undefined;
      if (plans.length > 0 && !decision) {
        refuse(this.say(SESSION_TEXTS.guardRefused));
        return;
      }

      const asked: SessionAsked = {
        sourceOrgId: parsed.sourceOrgId,
        targetOrgId: parsed.targetOrgId,
        apply: parsed.apply.map((apply) => ({
          ...apply,
          conflictStrategy: apply.conflictStrategy ?? parsed.conflictStrategy,
        })),
        keepContactPoints: parsed.keepContactPoints === true,
      };
      const abort = new AbortController();
      const pair = `${parsed.sourceOrgId}>${parsed.targetOrgId}`;
      const ownWrites = this.ownWrites.get(pair) ?? new OwnWriteLedger();
      this.ownWrites.set(pair, ownWrites);
      const source = this.access.reader(parsed.sourceOrgId);
      const target = this.access.reader(parsed.targetOrgId);
      const sessionId = crypto.randomUUID();
      // What a session that writes creates, writes over and deletes, kept as
      // a Sync run keeps it, under the session's id: its removal is offered
      // on its tab once it has stopped.
      const run =
        decision && this.runCreations
          ? openSessionRun({
              sessionId,
              sourceOrgId: parsed.sourceOrgId,
              targetOrgId: parsed.targetOrgId,
              ...organizationIdsNowOf(this.deps, parsed),
              plans,
              store: this.runCreations,
              ...(this.backupRecords ? { backups: this.backupRecords } : {}),
              meta: this.deps.configStore,
              target,
              identity: async () => (await this.access.identity?.(parsed.targetOrgId)) ?? {},
              ...(this.access.clocked
                ? { clocked: this.access.clocked.bind(this.access, parsed.targetOrgId) }
                : {}),
              log: (message) => this.deps.log(message),
            })
          : undefined;
      const inner = this.access.writer(
        parsed.targetOrgId,
        run?.calls,
        (notes) => session.sayLimits(notes),
        this.say,
      );
      // Noted as it first writes, and as it goes on, until its entry ends it:
      // its file is in the editor's storage, which no removal from a terminal
      // reads.
      let notedAt = -Infinity;
      const noting: TargetWrite = async (...sent) => {
        if (Date.now() - notedAt >= NOTED_AGAIN_MS) {
          notedAt = Date.now();
          noteRunBegun(
            {
              action: 'realtime_sync',
              orgId: parsed.targetOrgId,
              operationId: msg.id,
              keptAs: sessionId,
            },
            0,
          );
        }
        const answer = await inner(...sent);
        session.noteListPrices(answer.listPricesLeftOut);
        session.notePricesAtStandard(answer.pricesAtStandard);
        return answer;
      };
      const write = run ? run.write(noting) : noting;
      const deletions = new SessionDeletions({
        target,
        objects: plans.filter((plan) => plan.applyDeletes).map((plan) => plan.objectApiName),
        ...(run ? { ...run.deletions(noting), user: () => run.user() } : { write: noting }),
        ownWrites,
        note: (notes) => session.sayDeletions(notes),
        say: this.say,
      });
      // The emails and phone numbers of every change written neutralized, as
      // a Sync run's are, unless the session keeps them for the objects found
      // by Id or an external id, or the saved configuration an object is
      // written by keeps them: one neutralizer for the session, so a number
      // gives the same fictional one throughout it.
      const contactPoints = new ContactPointNeutralizer();
      // The encrypted fields the source's user reads masked go without being
      // written, and the page names them: each object described once, View
      // Encrypted Data asked of a source holding one.
      const maskedSourceFields = maskedEncryptedFields(
        viewsEncryptedDataOnce((soql) => source.query(soql)),
        (objectApiName) => source.describe(objectApiName),
      );
      // Each object settles a collision by the strategy picked for it: one
      // value for the session put two objects that disagreed in manual.
      const accounts = plans.find((plan) => plan.objectApiName === 'Account');
      const copiesLost = this.copiesLostTo(parsed, target, sessionId);
      const appliers = new Map(
        plans.map((plan, at) => [
          plan.objectApiName,
          new RealtimeApplier(plan, {
            source,
            target,
            write,
            deletions,
            conflictStrategy: (parsed.apply[at]?.conflictStrategy ??
              parsed.conflictStrategy) as ConflictStrategy,
            ownWrites,
            ...(run ? { user: () => run.user() } : {}),
            contactPoints,
            maskedSourceFields,
            ...(copiesLost ? { copiesLost } : {}),
            ...(run ? { copied: run.copied } : {}),
            ...(accounts ? { accountKey: accounts } : {}),
            say: this.say,
          }),
        ]),
      );

      /** Its entry in Live Operations, once it subscribed to something. */
      let live: LiveRun | undefined;
      let finish: (error?: string) => void = () => {};
      const ended = new Promise<void>((resolve, reject) => {
        finish = (error) => {
          // Stopped from Live Operations, the session is listed cancelled;
          // stopped from its page, or by a reload, as ended.
          if (error) live?.fail(error);
          else if (abort.signal.aborted) live?.cancel();
          else live?.complete();
          if (error) reject(new Error(error));
          else resolve();
        };
      });
      // Settled for the operation registry, the only one waiting on it; a
      // session that fails before being listed there must not leave a
      // rejection nobody handles.
      ended.catch(() => undefined);
      /** How the session ended, written into what it kept, once; then its removal is offered. */
      let ending: Promise<string | undefined> | undefined;
      const endRun = (): Promise<string | undefined> => (ending ??= writeEnd());
      const writeEnd = async (): Promise<string | undefined> => {
        if (!run) return undefined;
        const unkept = await run
          .end({
            status: sessionStatusOf(session.metrics()),
            cancelled: abort.signal.aborted,
          })
          .catch((err: unknown) => extractErrorMessage(err));
        this.openRuns.delete(run.runId);
        if (unkept !== undefined) {
          sendNotification(
            this.deps,
            'warning',
            this.say(SESSION_TEXTS.title),
            this.say(SESSION_TEXTS.notAllKept, { reason: unkept }),
          );
        }
        return unkept;
      };
      const written = new Set(plans.map((plan) => changeEventChannel(plan.objectApiName)));
      const session: RealtimeSession = new RealtimeSession(
        {
          sessionId,
          watchedObjects: parsed.watchedObjects,
          appliers,
          flushIntervalMs: parsed.flushIntervalMs,
          maxBatchSize: parsed.maxBatchSize,
        },
        {
          openTransport: () => this.access.openTransport(parsed.sourceOrgId),
          say: this.say,
          // Each object written resumes where the last session writing it to
          // the same org stopped; an object only watched reads on its own
          // points, so watching it uses up none of the target's changes.
          replayStore: new ReplayStore(this.deps.configStore, parsed.sourceOrgId, (channel) =>
            written.has(channel) ? parsed.targetOrgId : 'watch',
          ),
          sink: {
            events: (batch) => this.pushEvents(batch),
            settled: (changes) => this.pushSettled(changes),
            conflict: (change) => this.pushConflict(change),
            status: (snapshot) => {
              // Only the session the host holds speaks to the page: one stopped
              // while its reconnection opened answered once the next ran, and
              // the page took its target for the next session's.
              const held = (): boolean => this.current?.session === session;
              if (snapshot.status !== 'error') {
                if (held()) this.pushStatus(snapshot, asked);
                return;
              }
              // A session that gave up reconnecting ends its operation
              // failed, and what it wrote, before the page hears of it: the
              // tab lists it for removal as it hears.
              finish(snapshot.error);
              void endRun().then(() => {
                if (held()) this.pushStatus(snapshot, asked, session.lostTo());
              });
            },
          },
          log: (message) => this.deps.log(message),
        },
      );
      const current: RunningSession = {
        session,
        abort,
        operationId: msg.id,
        ...asked,
        guard: decision,
        finish: (error) => finish(error),
        detach: () => {},
        endRun,
      };
      // One that gave up reconnecting is held until then, its changes still
      // to decide: over now, it is recorded as one stopped is. Not waited
      // for: its end may still be on its way to the disk.
      void this.stopCurrent();
      this.current = current;
      this.lastMetrics = null;
      // Held open from here to its end: what it writes is not offered for
      // removal meanwhile.
      if (run) this.openRuns.add(run.runId);
      // Stopped before its start is answered, from the page opened again since:
      // what runs is ended, its run closed, and it is not said to run.
      const stoppedMeanwhile = (): boolean => {
        if (this.current === current) return false;
        this.post(
          buildResponse(this.deps, msg, 'realtime:started', {
            success: false,
            stopped: true,
            sessionId: session.sessionId,
            watchedObjects: [],
            refused: [],
            notes: [],
          }),
        );
        return true;
      };
      let outcome: Awaited<ReturnType<RealtimeSession['start']>>;
      try {
        outcome = await session.start();
      } catch (err: unknown) {
        await endRun();
        throw err;
      }
      if (stoppedMeanwhile()) return;
      const snapshot = session.snapshot();
      if (outcome.subscribed.length > 0) {
        // Its session holds the place from here: stopped before the answer
        // goes, it leaves it to the next start.
        this.starting = undefined;
        const count = outcome.subscribed.length;
        const description = this.say(count === 1 ? SESSION_TEXTS.namedOne : SESSION_TEXTS.named, {
          count,
        });
        this.registry?.register(session.sessionId, 'sync', description, ended, abort);
        live = listLive(this.liveTracker, session.sessionId, 'realtime', description);
        const onCancel = (): void => {
          if (this.current?.session !== session) return;
          void this.stopCurrent().then((stopped) => {
            if (stopped) this.pushStopped(stopped.sessionId, 'cancelled', stopped.notes);
          });
        };
        abort.signal.addEventListener('abort', onCancel, { once: true });
        current.detach = () => abort.signal.removeEventListener('abort', onCancel);
      } else {
        finish();
        // Nothing subscribed, nothing written: no file was begun, none held open.
        await endRun();
      }
      const subscribed = new Set(outcome.subscribed);
      const encryptedLeftOut = (
        await Promise.all(
          plans
            .filter((plan) => subscribed.has(plan.objectApiName))
            .map(async (plan) => ({
              objectApiName: plan.objectApiName,
              fields: [...(await maskedSourceFields(plan.objectApiName))].sort(),
              ...encryptedUnreadOf(maskedSourceFields),
            })),
        )
      ).filter((object) => object.fields.length > 0);
      if (stoppedMeanwhile()) return;
      if (encryptedLeftOut.length > 0) current.encryptedLeftOut = encryptedLeftOut;
      this.post(
        buildResponse(this.deps, msg, 'realtime:started', {
          success: outcome.subscribed.length > 0,
          sessionId: session.sessionId,
          watchedObjects: outcome.subscribed,
          refused: outcome.refused,
          // Read as the answer goes: a first batch may have been written since.
          notes: session.snapshot().notes,
          ...(encryptedLeftOut.length > 0 ? { encryptedLeftOut } : {}),
          ...(snapshot.error ? { error: snapshot.error } : {}),
        }),
      );
      // Cut while its answer was made ready: the answer took its place on the page.
      const now = session.snapshot();
      if (now.status === 'connecting') this.pushStatus(now, asked);
    } catch (err: unknown) {
      refuse(extractErrorMessage(err), connectionToldOf(err));
    } finally {
      if (this.starting === start) this.starting = undefined;
    }
  }

  /**
   * The Production Guard's word on a session that writes: deletes make it
   * destructive, and the volume is unknown until changes arrive. Consulted as
   * every write path consults it; a session it stopped is recorded in the
   * audit trail with the decision that stopped it.
   *
   * @returns The decision when the session may write, or `undefined` when it
   *   may not.
   * @throws When no guard is wired: a write path never runs without one.
   */
  private async passesProductionGuard(
    msg: InboundRequest,
    targetOrgId: string,
    plans: ReadonlyArray<{ objectApiName: string; applyDeletes: boolean }>,
  ): Promise<GuardDecision | undefined> {
    const guard = this.deps.infraServices?.productionGuard;
    if (!guard) {
      recordWriteRun(this.deps, {
        action: 'realtime_sync',
        module: 'sync',
        operationId: msg.id,
        orgId: targetOrgId,
        outcome: 'stopped',
        code: PRODUCTION_GUARD_MISSING.code,
      });
      throw productionGuardMissingError();
    }
    const request = {
      orgId: targetOrgId,
      orgTier: guardTierOf(this.deps.orgManager.getOrg(targetOrgId)),
      operation: plans.some((p) => p.applyDeletes) ? ('delete' as const) : ('upsert' as const),
      objectName: plans.map((p) => p.objectApiName).join(', '),
      recordCount: 'unknown' as const,
      module: 'sync',
    };
    const { decision } = await consultProductionGuard(guard, request);
    if (decision === 'refused' || decision === 'declined') {
      recordWriteRun(this.deps, {
        action: 'realtime_sync',
        module: 'sync',
        operationId: msg.id,
        orgId: targetOrgId,
        outcome: 'stopped',
        guard: decision,
      });
      return undefined;
    }
    return decision;
  }

  private async handleStop(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(realtimeStopPayloadSchema, msg, 'realtime:error', this.deps);
    if (!parsed) return;
    const current = this.current;
    if (!current || (parsed.sessionId !== '' && parsed.sessionId !== current.session.sessionId)) {
      // Nothing of that name runs: say what does.
      this.post(buildResponse(this.deps, msg, 'realtime:status:response', this.statusPayload()));
      return;
    }
    const stopped = await this.stopCurrent();
    this.post(
      buildResponse(this.deps, msg, 'realtime:stopped', {
        sessionId: stopped?.sessionId ?? current.session.sessionId,
        reason: 'stopped',
        success: true,
        ...notesOf(stopped?.notes ?? []),
      }),
    );
  }

  /**
   * One decision on several held changes, taken on each in turn, each answered
   * as a decision on one is. Sent one message each, the decisions past the
   * first hundred were dropped by the broker and shown decided.
   */
  private async handleResolveMany(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      realtimeResolveConflictsPayloadSchema,
      msg,
      'realtime:error',
      this.deps,
    );
    if (!parsed) return;
    const failed: string[] = [];
    const inPart: Array<{ conflictId: string; overtaken: readonly string[] }> = [];
    // Handed over together, each written in its turn: a page opened again
    // before the last is not offered those still waiting for theirs.
    const session = this.current?.session;
    const names = session?.heldNames();
    const decisions = parsed.conflictIds.map((conflictId) => ({
      conflictId,
      result: session?.resolveConflict(conflictId, parsed.resolution),
    }));
    for (const { conflictId, result: taken } of decisions) {
      const result: Resolution = (await taken) ?? {
        success: false,
        resolvedValues: {},
        error: this.say(SESSION_TEXTS.noSession),
      };
      if (!result.success) failed.push(result.error ?? this.say(SESSION_TEXTS.refused));
      else if (result.overtaken) inPart.push({ conflictId, overtaken: result.overtaken });
      this.post(
        buildResponse(this.deps, msg, 'realtime:conflict-resolved', {
          conflictId,
          resolution: parsed.resolution,
          success: result.success,
          resolvedValues: result.resolvedValues,
          ...(result.overtaken ? { overtaken: result.overtaken } : {}),
          ...(result.error ? { error: result.error } : {}),
        }),
      );
    }
    if (failed.length > 0) {
      sendNotification(
        this.deps,
        'warning',
        this.say(SESSION_TEXTS.title),
        this.say(failed.length === 1 ? SESSION_TEXTS.oneNotApplied : SESSION_TEXTS.someNotApplied, {
          count: failed.length,
          reason: failed[0] ?? '',
        }),
      );
    }
    this.sayDecidedInPart(inPart, names);
  }

  private async handleResolve(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      realtimeResolveConflictPayloadSchema,
      msg,
      'realtime:error',
      this.deps,
    );
    if (!parsed) return;
    // Read first: a change decided is held no more, and its name goes with it.
    const names = this.current?.session.heldNames();
    const result: Resolution = this.current
      ? await this.current.session.resolveConflict(
          parsed.conflictId,
          parsed.resolution,
          parsed.fieldResolutions &&
            Object.fromEntries(
              Object.entries(parsed.fieldResolutions).map(([field, choice]) => [
                field,
                { value: choice.value, source: choice.source },
              ]),
            ),
        )
      : {
          success: false,
          resolvedValues: {},
          error: this.say(SESSION_TEXTS.noSession),
        };
    if (!result.success) {
      // The Conflicts tab marks a decision taken as soon as it is sent; this is
      // where the user learns it did not reach the target.
      sendNotification(
        this.deps,
        'warning',
        this.say(SESSION_TEXTS.title),
        this.say(SESSION_TEXTS.decisionNotApplied, {
          change: changeNamed(parsed.conflictId, names),
          reason: result.error ?? this.say(SESSION_TEXTS.refused),
        }),
      );
    } else if (result.overtaken) {
      this.sayDecidedInPart(
        [{ conflictId: parsed.conflictId, overtaken: result.overtaken }],
        names,
      );
    }
    this.post(
      buildResponse(this.deps, msg, 'realtime:conflict-resolved', {
        conflictId: parsed.conflictId,
        resolution: parsed.resolution,
        success: result.success,
        resolvedValues: result.resolvedValues,
        ...(result.overtaken ? { overtaken: result.overtaken } : {}),
        ...(result.error ? { error: result.error } : {}),
      }),
    );
  }

  /** Name the fields decisions went without: the Conflicts list shows each as taken whole. */
  private sayDecidedInPart(
    inPart: ReadonlyArray<{ conflictId: string; overtaken: readonly string[] }>,
    names: ReadonlyMap<string, string> | undefined,
  ): void {
    if (inPart.length === 0) return;
    const named = inPart
      .slice(0, DECISIONS_NAMED_MAX)
      .map(({ conflictId, overtaken }) =>
        this.say(SESSION_TEXTS.changeWithout, {
          change: changeNamed(conflictId, names),
          fields: overtaken.join(', '),
        }),
      )
      .join('; ');
    const others = inPart.length - Math.min(inPart.length, DECISIONS_NAMED_MAX);
    const changes =
      others > 0 ? this.say(SESSION_TEXTS.andMore, { changes: named, count: others }) : named;
    sendNotification(
      this.deps,
      'warning',
      this.say(SESSION_TEXTS.title),
      this.say(SESSION_TEXTS.appliedInPart, { changes }),
    );
  }
}
