import type { BaseMessage } from './base.messages.js';
import type { ConnectionTold } from '../connectionFacts.types.js';
import type { ConflictStrategy, RealTimeSyncMetrics, SyncGoneAlong } from '../sync.types.js';

/**
 * How a real-time session finds, in the target org, the record a change is
 * about.
 *
 * - `id`: the two orgs share record ids — sandboxes copied from the same
 *   production do, for every record that existed at the copy. A record created
 *   since has no twin to update.
 * - `externalId`: an external id field of the target object, filled from the
 *   source field of the same name. A change is upserted on it.
 * - `syncConfig`: the field mapping of a saved Sync configuration between the
 *   same two orgs — its external id, mappings, transforms and add-on fields.
 */
export type RealTimeMatch =
  | { kind: 'id' }
  | { kind: 'externalId'; field: string }
  | { kind: 'syncConfig'; configId: string };

/** A watched object whose changes are written to the target org. */
export interface RealTimeApplyObject {
  /** API name of the object. */
  objectApiName: string;
  /** How the target record of a change is found. */
  match: RealTimeMatch;
  /** Whether a record deleted in the source is deleted in the target too. */
  applyDeletes: boolean;
  /** What a collision with a newer target edit comes to for this object; absent, the session's. */
  conflictStrategy?: ConflictStrategy;
}

/** A field a change was written without. */
export interface RealTimeFieldLeftOut {
  /** API name of the field in the target. */
  field: string;
  /** Why the target refused it, in its words; absent for a lookup at a record it does not have. */
  reason?: string;
}

/**
 * What became of one record a change names.
 *
 * - `applied`: written to the target; `leftOut` names the fields it went without.
 * - `nothing-to-write`: nothing was sent: the target has none of the fields of
 *   the change to write, or no longer holds the record it deletes.
 * - `failed`: not written; `error` says why.
 * - `watched`: the object is watched without being applied.
 * - `kept-target`: the target record was edited after the change was made,
 *   and the session's conflict strategy kept that edit.
 * - `held`: same collision, held for a decision on the Conflicts tab. The
 *   decision gives the record the outcome it had (`realtime:outcomes`).
 * - `undecided`: held, and never written: the session stopped before a decision.
 * - `deletes-off`: a deletion, and deletes are not applied for the object.
 * - `own-write`: the session's own write coming back — source and target are
 *   the same org, or another session writes back — so it is not applied again.
 * - `event-copy`: the copy of an event in the calendar of a user it invites,
 *   which Salesforce makes and changes with the event.
 * - `series`: the row of a series the target does not have, not written: it
 *   would make every occurrence beside those the session writes.
 */
export type RealTimeRecordOutcome =
  | 'applied'
  | 'nothing-to-write'
  | 'failed'
  | 'watched'
  | 'kept-target'
  | 'held'
  | 'undecided'
  | 'deletes-off'
  | 'own-write'
  | 'event-copy'
  | 'series';

/**
 * What became of one change event: what became of its records, or `in-part`
 * when they did not all end the same way. One transaction of the source makes
 * one event of all the records it gave the same values.
 */
export type RealTimeEventOutcome = RealTimeRecordOutcome | 'in-part';

/** The records of one change event that ended the same way, for the same reason. */
export interface RealTimeEventPart {
  outcome: RealTimeRecordOutcome;
  recordIds: string[];
  /** Why they were not written, for a `failed` part. */
  error?: string;
  /** The fields they were written without; absent when they were written whole. */
  leftOut?: RealTimeFieldLeftOut[];
}

/** What became of one change event, and of each record it names. */
export interface RealTimeEventResult {
  /** Whether every record it names was written to the target. */
  applied: boolean;
  outcome: RealTimeEventOutcome;
  error?: string;
  /** The fields an applied change was written without; absent when it was written whole. */
  leftOut?: RealTimeFieldLeftOut[];
  /**
   * Set when the records it names did not all end the same way, or not for
   * the same reason: every one of them, once, those written first.
   */
  parts?: RealTimeEventPart[];
}

/** An object of the source org that publishes change events. */
export interface RealTimePublishingObject {
  /** API name of the object. */
  objectApiName: string;
  /** The event channel the source org lists it on (`ChangeEvents` is the standard one). */
  channel: string;
  /** Whether the target org has the object. */
  inTarget: boolean;
  /** External id fields of the object in the target org. */
  externalIdFields: string[];
  /** Saved Sync configurations between these two orgs that carry the object. */
  syncConfigs: Array<{ id: string; name: string }>;
  /**
   * The objects whose records the target deletes with one of this object,
   * whoever made them, and what hangs from those in turn. Absent when none.
   */
  goesAlong?: string[];
  /** Why the target could not tell them; absent when it did. */
  goesAlongUnread?: string;
}

/** Request to start a real-time CDC sync session. */
export interface RealTimeStartRequest extends BaseMessage {
  type: 'realtime:start';
  payload: {
    sourceOrgId: string;
    targetOrgId: string;
    watchedObjects: string[];
    /** Watched objects whose changes are written to the target; the others are only shown. */
    apply: RealTimeApplyObject[];
    /** What a collision comes to for an applied object that names no strategy of its own. */
    conflictStrategy: string;
    flushIntervalMs: number;
    maxBatchSize: number;
    /**
     * Write the emails and phone numbers of the changes of the objects found
     * by their Id or an external id as the source holds them; absent, they
     * are neutralized, as a Sync run's are. An object found by the mapping of
     * a saved Sync configuration follows that configuration's choice.
     */
    keepContactPoints?: boolean;
  };
}

/** Request to stop a real-time CDC sync session. */
export interface RealTimeStopRequest extends BaseMessage {
  type: 'realtime:stop';
  payload: { sessionId: string };
}

/** Request to get the current real-time sync status. */
export interface RealTimeStatusRequest extends BaseMessage {
  type: 'realtime:status';
}

/** Request to get real-time sync metrics. */
export interface RealTimeMetricsRequest extends BaseMessage {
  type: 'realtime:metrics';
}

/** Request for the objects of the source org that publish change events. */
export interface RealTimeObjectsRequest extends BaseMessage {
  type: 'realtime:objects';
  payload: { sourceOrgId: string; targetOrgId: string };
}

/** Request to resolve a real-time sync conflict. */
export interface RealTimeResolveConflictRequest extends BaseMessage {
  type: 'realtime:resolve-conflict';
  payload: {
    /** Unique conflict ID (primary key for resolution) */
    conflictId: string;
    /** Legacy replay ID for backward compatibility */
    eventReplayId?: number;
    /** Bulk resolution strategy */
    resolution: string;
    /** Per-field resolution choices for manual resolution */
    fieldResolutions?: Record<string, { value: unknown; source: 'source' | 'target' | 'manual' }>;
  };
}

/**
 * Request to take one decision on several held changes. One message whatever
 * their number: one message each went past what the host takes from a panel at
 * once. Each is answered by a `realtime:conflict-resolved` of its own.
 */
export interface RealTimeResolveConflictsRequest extends BaseMessage {
  type: 'realtime:resolve-conflicts';
  payload: {
    conflictIds: string[];
    /** The decision taken on each. */
    resolution: string;
  };
}

/** Response confirming a real-time sync session has started, or saying why it did not. */
export interface RealTimeStartedResponse extends BaseMessage {
  type: 'realtime:started';
  payload: {
    success: boolean;
    /**
     * Set, with no `error`, when the session `sessionId` was stopped before
     * its start was answered: nothing runs, and nothing went wrong.
     */
    stopped?: true;
    sessionId?: string;
    /** The objects the session subscribed to. */
    watchedObjects: string[];
    /** Objects the source org refused a subscription for, with its answer. */
    refused: Array<{ objectApiName: string; reason: string }>;
    /** What the session had to settle for, such as a resume point the org no longer holds. */
    notes: string[];
    /**
     * Per object it writes, the classic encrypted fields the user the source
     * is read as reads masked, lacking View Encrypted Data: left out of every
     * change written rather than copied as their masks. Absent when none is.
     */
    encryptedLeftOut?: Array<{ objectApiName: string; fields: string[]; encryptedUnread?: string }>;
    error?: string;
  } & ConnectionTold;
}

/** Response confirming a real-time sync session has stopped. */
export interface RealTimeStoppedResponse extends BaseMessage {
  type: 'realtime:stopped';
  payload: {
    sessionId: string;
    reason: string;
    success?: boolean;
    /** The session's notes, those of its last batch among them; absent when it has none. */
    notes?: string[];
  };
}

/** Push event when a CDC change is received and processed. */
export interface RealTimeCDCEventMessage extends BaseMessage {
  type: 'realtime:event';
  payload: {
    replayId: number;
    objectApiName: string;
    changeType: string;
    recordIds: string[];
    commitTimestamp: string;
    applied: boolean;
    error?: string;
  };
}

/** Batched CDC events for efficient WebView delivery. */
export interface RealTimeEventsBatchMessage extends BaseMessage {
  type: 'realtime:events-batch';
  payload: {
    events: Array<
      {
        replayId: number;
        objectApiName: string;
        changeType: string;
        recordIds: string[];
        commitTimestamp: string;
        changedFields: Record<string, unknown>;
        commitUser: string;
        transactionKey: string;
      } & RealTimeEventResult
    >;
  };
}

/**
 * What changes already sent on `realtime:events-batch` came to since: a record
 * held for a decision was decided, or its session stopped before that. Each
 * takes the place of what was said of the change, named by its object and its
 * replay id, which counts within its object.
 */
export interface RealTimeOutcomesMessage extends BaseMessage {
  type: 'realtime:outcomes';
  payload: {
    outcomes: Array<{ objectApiName: string; replayId: number } & RealTimeEventResult>;
  };
}

/**
 * A cut of a session's connection to its source org: the network between them,
 * or this machine asleep. Its dates are ISO.
 */
export interface RealTimeCut {
  /** When the source org last answered before it. */
  since: string;
  /** When the session listened again; absent while it is connecting again. */
  backAt?: string;
  /**
   * Set when changes made meanwhile may be missing: the org no longer holds
   * them all, or refused an object as the session listened again. The notes
   * and the refusals of the status say of which objects.
   */
  missed?: true;
}

/** Response containing the current real-time sync status. */
export interface RealTimeStatusResponse extends BaseMessage {
  type: 'realtime:status:response';
  payload: {
    /** Where the session is; `disconnected` too while none is held. */
    status: 'disconnected' | 'connecting' | 'syncing' | 'error';
    sessionId?: string;
    /** When the session started. Absent while no session is held, or before it has. */
    startedAt?: string;
    watchedObjects: string[];
    refused?: Array<{ objectApiName: string; reason: string }>;
    notes?: string[];
    error?: string;
    /** The last cut of its connection to the source org, over or not; absent when there was none. */
    cut?: RealTimeCut;
    /** The encrypted fields the session's changes go without, per object, as `realtime:started` says them. */
    encryptedLeftOut?: Array<{ objectApiName: string; fields: string[]; encryptedUnread?: string }>;
    /**
     * The org the session writes to, as its start named it: a panel opened
     * again since knows it from here alone. Absent while no session is held.
     */
    targetOrgId?: string;
    /** The org the session reads the changes of. Absent while no session is held. */
    sourceOrgId?: string;
    /**
     * The objects the session writes, and how: how their record is found,
     * whether deletions follow, what a collision comes to; empty for one that
     * only shows what changes. Absent while no session is held.
     */
    apply?: RealTimeApplyObject[];
    /** Set when the session writes emails and phone numbers as the source holds them. */
    keepContactPoints?: true;
    /**
     * The changes the session still holds for a decision, oldest first, the
     * latest of them when they are many, for a panel opened again since they
     * were pushed. Absent when it holds none, and from a status nothing asked.
     */
    held?: RealTimeHeldChange[];
  } & ConnectionTold;
}

/** Response containing real-time sync metrics, `null` while no session has run. */
export interface RealTimeMetricsResponse extends BaseMessage {
  type: 'realtime:metrics:response';
  payload: {
    metrics: RealTimeSyncMetrics | null;
  };
}

/** Response listing the objects of the source org that publish change events. */
export interface RealTimeObjectsResponse extends BaseMessage {
  type: 'realtime:objects:response';
  payload: {
    objects: RealTimePublishingObject[];
  };
}

/** Error answer of a `realtime:*` request the host could not serve. */
export interface RealTimeErrorResponse extends BaseMessage {
  type: 'realtime:error';
  payload: {
    message: string;
    code: string;
    retryable: boolean;
  };
}

/** A change a session holds for a decision, as the Conflicts list shows it. */
export interface RealTimeHeldChange {
  replayId: number;
  objectApiName: string;
  recordIds: string[];
  /** What the target calls the record; absent when it did not say. */
  recordName?: string;
  changeType: string;
  sourceValues: Record<string, unknown>;
  targetValues: Record<string, unknown>;
  targetLastModified: string;
  /**
   * For a deletion: how many records of each object the target would delete
   * along with this one, whoever made them, as counted when it was held.
   * Absent when none.
   */
  goesAlong?: SyncGoneAlong[];
  /** Why they could not all be counted: more may go. Absent when they were. */
  goesAlongUnread?: string;
}

/** Push event when a conflict is detected during real-time sync. */
export interface RealTimeConflictDetected extends BaseMessage {
  type: 'realtime:conflict';
  payload: RealTimeHeldChange;
}

/** Response confirming a real-time sync conflict has been resolved. */
export interface RealTimeConflictResolvedResponse extends BaseMessage {
  type: 'realtime:conflict-resolved';
  payload: {
    conflictId: string;
    resolution: string;
    success: boolean;
    /** The values written to the target; empty for a decision that wrote nothing. */
    resolvedValues?: Record<string, unknown>;
    /**
     * The fields a decision that was applied went without, as a later change
     * of the record, already written, carries them. Absent when it went whole.
     */
    overtaken?: string[];
    error?: string;
  };
}
