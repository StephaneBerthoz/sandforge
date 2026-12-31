import { create } from 'zustand';
import type {
  ConflictStrategy,
  UIConflict,
  ConflictType,
  RealTimeApplyObject,
  RealTimeCut,
  RealTimeEventOutcome,
  RealTimeEventPart,
  RealTimeFieldLeftOut,
  RealTimeHeldChange,
  RealTimeMatch,
  RealTimeOutcomesMessage,
} from '@sandforge/shared';
import { isExtensionMessage } from '../bridge/extensionMessage';
import { sendBridgeMessage } from '../bridge/sendBridgeMessage';
import i18n from '../i18n';
import { codedErrorWords } from '../utils/runCheckpoint';
import { decisionAnswered, decisionDropped, useConflictStore } from './useConflictStore';

/** A single event in the live CDC feed, displayed in the WebView. */
export interface CDCFeedEvent {
  /** Replay ID for ordering */
  replayId: number;
  /** API name of the changed object */
  objectApiName: string;
  /** Type of change (CREATE, UPDATE, DELETE, UNDELETE) */
  changeType: string;
  /** Affected record IDs */
  recordIds: string[];
  /** ISO timestamp of the commit */
  commitTimestamp: string;
  /**
   * Changed field values.
   *
   * Optional because the feed is fed by two channels: `realtime:events-batch`
   * declares this field, the singular `realtime:event` does not
   * (realtime.messages.ts:65-96). Absent means the channel never sent it —
   * filling it with `{}` would claim the commit changed nothing.
   */
  changedFields?: Record<string, unknown>;
  /** User who committed the change — batch channel only, same reason. */
  commitUser?: string;
  /** Whether the event was applied to the target */
  applied: boolean;
  /**
   * What became of the change: written, refused, only watched, kept back for
   * a newer target edit, held for a decision, a deletion left alone, or the
   * session's own write coming back; `in-part` when its records did not all
   * end the same way. Absent on the singular channel.
   */
  outcome?: RealTimeEventOutcome;
  /** Error message if application failed */
  error?: string;
  /** The fields a change written went without, the target having refused them. */
  leftOut?: RealTimeFieldLeftOut[];
  /** What became of its records, group by group, when it was not the same of all. */
  parts?: RealTimeEventPart[];
  /** When the session it came in started: the feed keeps the lines of the ones before. */
  sessionStartedAt?: string;
}

/** What a change of the feed came to since it was shown, as the host sends it. */
export type CDCSettledEvent = RealTimeOutcomesMessage['payload']['outcomes'][number];

/** Per-object auto-sync configuration. */
export interface AutoSyncConfig {
  /** Whether auto-sync is enabled for this object */
  enabled: boolean;
  /** Conflict resolution strategy */
  conflictStrategy: ConflictStrategy;
  /** How the target record of a change is found; `null` until one is picked. */
  match: RealTimeMatch | null;
  /** Whether a deletion in the source deletes the target record too. */
  applyDeletes: boolean;
}

/** An object the source org refused a subscription for, with its answer. */
export interface RefusedObject {
  objectApiName: string;
  reason: string;
}

/** An object the session writes, with the encrypted fields its changes go without, read masked. */
interface EncryptedLeftOut {
  objectApiName: string;
  fields: string[];
  /** Why the source org would not say whether its user views them, when it would not. */
  encryptedUnread?: string;
}

/** Connection status for the CDC stream. */
export type CDCConnectionStatus = 'disconnected' | 'connecting' | 'syncing' | 'paused' | 'error';

/** Ring buffer capacity for event feed. */
const RING_BUFFER_CAPACITY = 5000;

/** State and actions for the CDC live event store. */
export interface CDCLiveState {
  /** Current connection status */
  status: CDCConnectionStatus;
  /** Currently watched object API names */
  watchedObjects: string[];
  /** Per-object auto-sync configuration */
  autoSyncObjects: Record<string, AutoSyncConfig>;
  /** Ring buffer contents in chronological order (oldest to newest) */
  events: CDCFeedEvent[];
  /** Total events received (may exceed buffer capacity) */
  eventCount: number;
  /** Source org ID */
  sourceOrgId: string | null;
  /** Target org ID */
  targetOrgId: string | null;
  /**
   * Id of the stream the host opened, as named on `realtime:started` (or on a
   * `realtime:status:response` for a session that outlived a webview reload).
   * `null` while no channel has named one; `realtime:stop` needs it to say
   * which stream to close.
   */
  sessionId: string | null;
  /**
   * When the session started, as this panel asked for it or as the host says
   * of another's: kept once it stops, for what it says last. `null` before one.
   */
  sessionStartedAt: string | null;
  /**
   * The target org the start request in flight names: what `targetOrgId` was
   * when this panel asked for the session, whatever is picked since.
   */
  pendingTargetOrgId: string | null;
  /** The source org the start request in flight names, as {@link pendingTargetOrgId}. */
  pendingSourceOrgId: string | null;
  /**
   * The org the session reads the changes of, known as
   * {@link sessionTargetOrgId} is: the page shows the session whatever orgs
   * are picked.
   */
  sessionSourceOrgId: string | null;
  /**
   * The org the session writes to: as this panel asked for it on its start,
   * or as the host names it on `realtime:status:response` for one that
   * outlived a reload, or another panel's. The pickers can change while the
   * session runs, and the target org it was given cannot. `null` after a
   * refused start, or for another session from a host that does not name it.
   */
  sessionTargetOrgId: string | null;
  /** Watched objects the source org refused, with its answer, as the host reported them. */
  refused: RefusedObject[];
  /** What the session had to settle for, as the host reported it. */
  notes: string[];
  /**
   * Per object it writes, the encrypted fields the user the source is read as
   * reads masked, which the session's changes go without, as the host
   * reported them.
   */
  encryptedLeftOut: EncryptedLeftOut[];
  /** The last cut of the session's connection to its source org, over or not, as the host reported it. */
  cut: RealTimeCut | null;
  /** Why the session could not start, or stopped working, in the host's words. */
  error: string | null;
  /** Id of the `realtime:start` awaiting its answer; an error naming it ends the wait. */
  pendingStartId: string | null;
  /**
   * Write the emails and phone numbers of the objects found by Id or an
   * external id as the source holds them; off, the session neutralizes them,
   * as a Sync run does. An object found by a saved configuration follows its
   * configuration's choice.
   */
  keepContactPoints: boolean;

  /** Update connection status. */
  setStatus: (status: CDCConnectionStatus) => void;
  /** Set the list of watched objects. */
  setWatchedObjects: (objects: string[]) => void;
  /** Toggle auto-sync for a specific object, matched by `match` until another is picked. */
  toggleAutoSync: (objectName: string, match?: RealTimeMatch | null) => void;
  /** Set conflict strategy for a specific object. */
  setConflictStrategy: (objectName: string, strategy: ConflictStrategy) => void;
  /** Set how the target record of an object's change is found. */
  setMatch: (objectName: string, match: RealTimeMatch) => void;
  /** Set whether a deletion of an object in the source deletes it in the target. */
  setApplyDeletes: (objectName: string, applyDeletes: boolean) => void;
  /** Set whether the session writes emails and phone numbers as the source holds them. */
  setKeepContactPoints: (keep: boolean) => void;
  /** Push a batch of events into the ring buffer. */
  pushEvents: (batch: CDCFeedEvent[]) => void;
  /** Give the changes of the feed that waited for a decision what they came to. */
  settleEvents: (settled: CDCSettledEvent[]) => void;
  /** Clear all events from the ring buffer. */
  clearEvents: () => void;
  /** Set the source and target org IDs. */
  setOrgs: (sourceOrgId: string, targetOrgId: string) => void;
  /** Full reset to initial state. */
  reset: () => void;
  /** Start the CDC stream (posts message to extension). */
  startStream: () => void;
  /** Stop the CDC stream (posts message to extension). */
  stopStream: () => void;
}

/** Internal ring buffer state (not exposed in Zustand state). */
let ringBuffer: Array<CDCFeedEvent | undefined> = new Array(RING_BUFFER_CAPACITY);
let writeIndex = 0;
let bufferCount = 0;

/** Read ring buffer contents in chronological order. */
function readRingBuffer(): CDCFeedEvent[] {
  if (bufferCount === 0) return [];
  const result: CDCFeedEvent[] = [];
  const start = bufferCount < RING_BUFFER_CAPACITY ? 0 : writeIndex;
  for (let i = 0; i < bufferCount; i++) {
    const idx = (start + i) % RING_BUFFER_CAPACITY;
    const event = ringBuffer[idx];
    if (event) {
      result.push(event);
    }
  }
  return result;
}

/** Whether some records of a change shown still wait for a decision. */
function waits({ outcome, parts }: CDCFeedEvent): boolean {
  return outcome === 'held' || (parts ?? []).some((part) => part.outcome === 'held');
}

/** Reset the ring buffer internals. */
function resetRingBuffer(): void {
  ringBuffer = new Array(RING_BUFFER_CAPACITY);
  writeIndex = 0;
  bufferCount = 0;
}

/**
 * The session's conflict strategy on `realtime:start`: what the host falls
 * back to for an applied object that names none of its own. Each object the
 * panel applies carries the strategy picked for it (`applyEntries`), so this
 * decides nothing for them; it is that strategy when every auto-synced watched
 * object agrees, and 'manual', which settles nothing by itself, otherwise.
 *
 * Only objects still in `watchedObjects` count: unticking an object leaves its
 * `autoSyncObjects` entry behind, and that stale choice is not part of the
 * subscription being opened.
 */
function sessionConflictStrategy(
  watchedObjects: string[],
  autoSyncObjects: Record<string, AutoSyncConfig>,
): ConflictStrategy {
  const picked = watchedObjects
    .map((objectName) => autoSyncObjects[objectName])
    .filter((config): config is AutoSyncConfig => config?.enabled === true)
    .map((config) => config.conflictStrategy);

  const first = picked[0];
  if (first === undefined) return 'manual';
  return picked.every((strategy) => strategy === first) ? first : 'manual';
}

/**
 * The watched objects whose changes are written, and how: every auto-synced
 * object with a match picked. One still waiting for its match is only watched.
 */
function applyEntries(
  watchedObjects: string[],
  autoSyncObjects: Record<string, AutoSyncConfig>,
): RealTimeApplyObject[] {
  return watchedObjects.flatMap((objectApiName) => {
    const config = autoSyncObjects[objectApiName];
    return config?.enabled && config.match
      ? [
          {
            objectApiName,
            match: config.match,
            applyDeletes: config.applyDeletes,
            conflictStrategy: config.conflictStrategy,
          },
        ]
      : [];
  });
}

/** What a session writes, as the choices its boxes show: {@link applyEntries}, read back. */
function autoSyncOf(apply: readonly RealTimeApplyObject[]): Record<string, AutoSyncConfig> {
  return Object.fromEntries(
    apply.map(({ objectApiName, match, applyDeletes, conflictStrategy }) => [
      objectApiName,
      { enabled: true, match, applyDeletes, conflictStrategy: conflictStrategy ?? 'manual' },
    ]),
  );
}

/**
 * What a session that ended leaves ticked, when it ran between other orgs than
 * those picked: nothing. Its objects and the way it wrote them were no choice
 * for the pair picked, which the next start writes to.
 */
function picksOfAnotherPair(): Partial<
  Pick<CDCLiveState, 'watchedObjects' | 'autoSyncObjects' | 'keepContactPoints'>
> {
  const { sessionSourceOrgId, sessionTargetOrgId, sourceOrgId, targetOrgId } =
    useCDCLiveStore.getState();
  if (sessionSourceOrgId === null) return {};
  const same = sessionSourceOrgId === sourceOrgId && sessionTargetOrgId === targetOrgId;
  return same ? {} : { watchedObjects: [], autoSyncObjects: {}, keepContactPoints: false };
}

const initialState = {
  status: 'disconnected' as CDCConnectionStatus,
  watchedObjects: [] as string[],
  autoSyncObjects: {} as Record<string, AutoSyncConfig>,
  events: [] as CDCFeedEvent[],
  eventCount: 0,
  sourceOrgId: null as string | null,
  targetOrgId: null as string | null,
  sessionId: null as string | null,
  sessionStartedAt: null as string | null,
  pendingTargetOrgId: null as string | null,
  pendingSourceOrgId: null as string | null,
  sessionSourceOrgId: null as string | null,
  sessionTargetOrgId: null as string | null,
  refused: [] as RefusedObject[],
  notes: [] as string[],
  encryptedLeftOut: [] as EncryptedLeftOut[],
  cut: null as RealTimeCut | null,
  error: null as string | null,
  pendingStartId: null as string | null,
  keepContactPoints: false,
};

/** Zustand store for managing CDC live event feed and subscription state. */
export const useCDCLiveStore = create<CDCLiveState>((set, get) => ({
  ...initialState,

  setStatus(status: CDCConnectionStatus): void {
    set({ status });
  },

  setWatchedObjects(objects: string[]): void {
    set({ watchedObjects: objects });
  },

  toggleAutoSync(objectName: string, match: RealTimeMatch | null = null): void {
    const current = get().autoSyncObjects;
    const existing = current[objectName];
    if (existing) {
      const updated = { ...current };
      delete updated[objectName];
      set({ autoSyncObjects: updated });
    } else {
      set({
        autoSyncObjects: {
          ...current,
          // Deletes stay off until asked for: a deletion is the one change a
          // later run cannot undo.
          [objectName]: {
            enabled: true,
            conflictStrategy: 'source_wins',
            match,
            applyDeletes: false,
          },
        },
      });
    }
  },

  setMatch(objectName: string, match: RealTimeMatch): void {
    const current = get().autoSyncObjects;
    const existing = current[objectName];
    if (existing) set({ autoSyncObjects: { ...current, [objectName]: { ...existing, match } } });
  },

  setApplyDeletes(objectName: string, applyDeletes: boolean): void {
    const current = get().autoSyncObjects;
    const existing = current[objectName];
    if (existing) {
      set({ autoSyncObjects: { ...current, [objectName]: { ...existing, applyDeletes } } });
    }
  },

  setKeepContactPoints(keep: boolean): void {
    set({ keepContactPoints: keep });
  },

  setConflictStrategy(objectName: string, strategy: ConflictStrategy): void {
    const current = get().autoSyncObjects;
    const existing = current[objectName];
    if (existing) {
      set({
        autoSyncObjects: {
          ...current,
          [objectName]: { ...existing, conflictStrategy: strategy },
        },
      });
    }
  },

  pushEvents(batch: CDCFeedEvent[]): void {
    const { sessionStartedAt } = get();
    for (const event of batch) {
      ringBuffer[writeIndex] = sessionStartedAt === null ? event : { ...event, sessionStartedAt };
      writeIndex = (writeIndex + 1) % RING_BUFFER_CAPACITY;
      bufferCount = Math.min(bufferCount + 1, RING_BUFFER_CAPACITY);
    }
    set({
      events: readRingBuffer(),
      eventCount: get().eventCount + batch.length,
    });
  },

  settleEvents(settled: CDCSettledEvent[]): void {
    const came = new Map(settled.map((one) => [`${one.objectApiName}:${one.replayId}`, one]));
    let changed = false;
    for (let i = 0; i < bufferCount; i++) {
      const event = ringBuffer[i];
      const now = event && came.get(`${event.objectApiName}:${event.replayId}`);
      // One the feed dropped, or that waits for nothing, is left as it was shown.
      if (!now || !waits(event)) continue;
      const none = { error: undefined, leftOut: undefined, parts: undefined };
      ringBuffer[i] = { ...event, ...none, ...now };
      changed = true;
    }
    if (changed) set({ events: readRingBuffer() });
  },

  clearEvents(): void {
    resetRingBuffer();
    set({ events: [], eventCount: 0 });
  },

  setOrgs(sourceOrgId: string, targetOrgId: string): void {
    set({ sourceOrgId, targetOrgId });
  },

  reset(): void {
    resetRingBuffer();
    set({ ...initialState });
  },

  startStream(): void {
    const state = get();
    set({
      status: 'connecting',
      refused: [],
      notes: [],
      encryptedLeftOut: [],
      cut: null,
      error: null,
    });
    const id = sendBridgeMessage('realtime:start', {
      sourceOrgId: state.sourceOrgId ?? '',
      targetOrgId: state.targetOrgId ?? '',
      watchedObjects: state.watchedObjects,
      apply: applyEntries(state.watchedObjects, state.autoSyncObjects),
      // Each applied object carries its own strategy; this one is the host's
      // fallback for an object that names none.
      conflictStrategy: sessionConflictStrategy(state.watchedObjects, state.autoSyncObjects),
      flushIntervalMs: 150,
      maxBatchSize: 100,
      // Neutralized unless unticked: the opt-out is the session's, for the
      // objects found by Id or an external id.
      ...(state.keepContactPoints ? { keepContactPoints: true } : {}),
    });
    set({
      pendingStartId: id,
      // One that gave up is over: its name would stop the one on its way.
      sessionId: null,
      sessionStartedAt: new Date().toISOString(),
      pendingSourceOrgId: state.sourceOrgId || null,
      pendingTargetOrgId: state.targetOrgId || null,
    });
  },

  stopStream(): void {
    // Name the stream `realtime:started` opened. Posting '' unconditionally
    // asked the host to close "whichever" — with two panels open, or a session
    // that outlived a webview reload, that identifies nothing. The empty string
    // survives only for the case where no channel ever handed an id over: the
    // contract's `sessionId` is a required string with no way to say "unknown".
    sendBridgeMessage('realtime:stop', { sessionId: get().sessionId ?? '' });
  },
}));

/**
 * What a held change is shown as, by its change type. A change the org sent
 * as a gap, without its values, is held as the change it stands for: the host
 * decides a held GAP_DELETE as a deletion.
 */
const CONFLICT_TYPES: Record<string, ConflictType> = {
  UPDATE: 'edit/edit',
  DELETE: 'delete/edit',
  CREATE: 'create/edit',
  GAP_UPDATE: 'edit/edit',
  GAP_DELETE: 'delete/edit',
  GAP_CREATE: 'create/edit',
};

/** A change held for a decision, pushed as it was held or named by a status, as a conflict. */
function conflictOf(held: Partial<RealTimeHeldChange>): UIConflict {
  const { objectApiName = '', recordIds = [], sourceValues = {}, targetValues = {} } = held;
  const recordId = recordIds[0] ?? 'unknown';
  return {
    id: `${objectApiName}:${recordId}:${held.replayId ?? Date.now()}`,
    objectApiName,
    recordId,
    ...(held.recordName === undefined ? {} : { recordName: held.recordName }),
    conflictType: CONFLICT_TYPES[held.changeType ?? 'UPDATE'] ?? 'edit/edit',
    sourceValues,
    targetValues,
    conflictFields: Object.keys(sourceValues).filter(
      (k) => JSON.stringify(sourceValues[k]) !== JSON.stringify(targetValues[k]),
    ),
    timestamp: held.targetLastModified ?? new Date().toISOString(),
    resolved: false,
    ...(held.goesAlong ? { goesAlong: held.goesAlong } : {}),
    ...(held.goesAlongUnread === undefined ? {} : { goesAlongUnread: held.goesAlongUnread }),
  };
}

/** What an answer says of an org that was not reached, in the interface language. */
const said = (payload: unknown): string | undefined =>
  codedErrorWords(payload, (key, options) => i18n.t(key, options));

/**
 * Message listener for CDC events from the extension.
 * Listens for realtime:event, realtime:events-batch, realtime:outcomes, realtime:started,
 * realtime:stopped, realtime:error, realtime:conflict,
 * realtime:conflict-resolved and realtime:status:response.
 */
function handleExtensionMessage(event: MessageEvent): void {
  // SECURITY: Validate origin — only accept messages from the VSCode webview
  // host ('vscode-webview://...') or empty origin (tests, some environments).
  if (event.origin && !event.origin.startsWith('vscode-webview://')) {
    return;
  }
  const msg: unknown = event.data;
  if (!isExtensionMessage(msg)) return;

  switch (msg.type) {
    case 'bridge:error': {
      // A decision the host dropped before it reached the session.
      if (msg.correlationId !== undefined) decisionDropped(msg.correlationId);
      break;
    }
    // The batch carries what the host's flush timer held; the single event is
    // the same at arity one. Both leave through `pushEvents`, so that neither
    // drifts on feed order, the ring buffer's cap or `eventCount`.
    case 'realtime:event': {
      if (msg.payload) useCDCLiveStore.getState().pushEvents([msg.payload]);
      break;
    }
    case 'realtime:events-batch': {
      const events = msg.payload?.events ?? [];
      if (events.length > 0) useCDCLiveStore.getState().pushEvents(events);
      break;
    }
    case 'realtime:outcomes': {
      useCDCLiveStore.getState().settleEvents(msg.payload?.outcomes ?? []);
      break;
    }
    case 'realtime:started': {
      const known = useCDCLiveStore.getState();
      const mine = known.pendingStartId !== null;
      // The answer to a start asked before this one, by this panel or by the
      // one closed since, ends no wait but its own.
      if (mine && msg.correlationId !== undefined && msg.correlationId !== known.pendingStartId) {
        break;
      }
      // A refused start answers `success: false`. Reporting 'syncing'
      // regardless flipped the badge to a success-green "Syncing" that never
      // changed and never received an event — the UI claimed a live stream
      // that does not exist.
      const started = msg.payload;
      const opened = started?.success !== false;
      const named = opened ? (started?.sessionId ?? null) : null;
      // Asked by the panel closed since, its orgs are those the host named.
      const orgsKept = !mine && named !== null && named === known.sessionId;
      useCDCLiveStore.setState({
        // One stopped before it was answered is over, and nothing went wrong.
        status: opened ? 'syncing' : started?.stopped ? 'disconnected' : 'error',
        // `realtime:stop` has to name the stream this opened. A refused start
        // opened none, so it leaves no id behind to stop.
        sessionId: named,
        // One another panel started has only now: its status says when.
        ...(mine || orgsKept || named === null
          ? {}
          : { sessionStartedAt: new Date().toISOString() }),
        // The orgs the start asked for are those the session runs between.
        ...(orgsKept
          ? {}
          : {
              sessionSourceOrgId: opened ? known.pendingSourceOrgId : null,
              sessionTargetOrgId: opened ? known.pendingTargetOrgId : null,
            }),
        pendingSourceOrgId: null,
        pendingTargetOrgId: null,
        refused: started?.refused ?? [],
        notes: started?.notes ?? [],
        encryptedLeftOut: started?.encryptedLeftOut ?? [],
        cut: null,
        error: (opened ? undefined : said(started)) ?? started?.error ?? null,
        pendingStartId: null,
      });
      // What a session this panel did not ask for watches and writes, and
      // between which orgs, the host says.
      if (opened && !mine) sendBridgeMessage('realtime:status');
      break;
    }
    case 'realtime:stopped': {
      // The stream is closed; its id no longer names anything stoppable.
      useCDCLiveStore.setState({
        status: 'disconnected',
        sessionId: null,
        error: null,
        // Those of its last batch, written as it stopped, among them.
        ...(msg.payload?.notes ? { notes: msg.payload.notes } : {}),
        ...picksOfAnotherPair(),
      });
      break;
    }
    case 'realtime:error': {
      // An error answering the start this store sent: the host refused the
      // request before any session existed.
      const pending = useCDCLiveStore.getState().pendingStartId;
      if (pending && msg.correlationId === pending) {
        useCDCLiveStore.setState({
          status: 'error',
          error: said(msg.payload) ?? msg.payload?.message ?? null,
          pendingStartId: null,
        });
      }
      break;
    }
    case 'realtime:conflict-resolved': {
      if (msg.correlationId !== undefined) decisionAnswered(msg.correlationId);
      // A decision the host could not apply leaves the change undecided, so it
      // can be decided again; the host says why in a notification.
      if (msg.payload?.success === false) {
        useConflictStore.getState().reopenConflict(msg.payload.conflictId);
      } else if (
        msg.payload?.resolvedValues &&
        Object.keys(msg.payload.resolvedValues).length === 0
      ) {
        useConflictStore.getState().settledUnwritten(msg.payload.conflictId);
      }
      break;
    }
    case 'realtime:conflict': {
      if (msg.payload) useConflictStore.getState().addConflict(conflictOf(msg.payload));
      break;
    }
    case 'realtime:status:response': {
      const response = msg.payload;
      if (!response) break;
      // This is also how a reloaded webview learns the session the host still
      // has open — the id it needs to be able to stop it, what it watches, and
      // its orgs and what it writes. A response without one says nothing about
      // the id, so it does not clear what is known.
      if (response.sessionId) {
        if (response.targetOrgId) {
          // The host's word on the session it holds, whoever started it: a
          // panel opened again since never sent its start.
          useCDCLiveStore.setState({ sessionTargetOrgId: response.targetOrgId });
        } else if (response.sessionId !== useCDCLiveStore.getState().sessionId) {
          // A session other than the one this panel started, from a host that
          // does not name its target: the one recorded names another org.
          useCDCLiveStore.setState({ sessionTargetOrgId: null });
        }
        if (response.sourceOrgId) {
          useCDCLiveStore.setState({ sessionSourceOrgId: response.sourceOrgId });
        } else if (response.sessionId !== useCDCLiveStore.getState().sessionId) {
          useCDCLiveStore.setState({ sessionSourceOrgId: null });
        }
        // What the session writes, and how, as its boxes show it: a panel
        // opened again showed each of its objects as only watched.
        if (response.apply) {
          useCDCLiveStore.setState({
            autoSyncObjects: autoSyncOf(response.apply),
            keepContactPoints: response.keepContactPoints === true,
          });
        }
        const { sessionId: known, sessionStartedAt } = useCDCLiveStore.getState();
        if (response.startedAt && (response.sessionId !== known || sessionStartedAt === null)) {
          useCDCLiveStore.setState({ sessionStartedAt: response.startedAt });
        }
        useCDCLiveStore.setState({ sessionId: response.sessionId });
        if (response.watchedObjects?.length > 0) {
          useCDCLiveStore.setState({ watchedObjects: response.watchedObjects });
        }
      }
      if (response.refused) useCDCLiveStore.setState({ refused: response.refused });
      if (response.notes) useCDCLiveStore.setState({ notes: response.notes });
      if (response.encryptedLeftOut) {
        useCDCLiveStore.setState({ encryptedLeftOut: response.encryptedLeftOut });
      }
      // Held before this panel opened, they were pushed to the one closed since.
      if (response.held) {
        useConflictStore.getState().addConflicts(response.held.map(conflictOf));
      }
      if (response.status) {
        useCDCLiveStore.setState({
          status: response.status,
          cut: response.cut ?? null,
          // The host's words on a session that went wrong, then what kept its
          // connection from being opened again, and nothing once it works.
          error: [response.error, said(response)].filter(Boolean).join(' ') || null,
          // One that gave up is over, though the changes it holds are kept.
          ...(response.status === 'error' ? picksOfAnotherPair() : {}),
        });
      }
      break;
    }
    default:
      break;
  }
}

// HMR-safe listener registration — same pattern as useCDCMetricsStore:
// without the guard, Vite's hot-module replace re-imports this module and
// stacks N copies of the listener, duplicating every CDC event N times.
let cdcLiveListenerRegistered = false;
function registerCdcLiveListener(): void {
  if (cdcLiveListenerRegistered || typeof window === 'undefined') return;
  cdcLiveListenerRegistered = true;
  window.addEventListener('message', handleExtensionMessage);
  if (typeof import.meta !== 'undefined' && import.meta.hot) {
    import.meta.hot.dispose(() => {
      window.removeEventListener('message', handleExtensionMessage);
      cdcLiveListenerRegistered = false;
    });
  }
}
registerCdcLiveListener();
