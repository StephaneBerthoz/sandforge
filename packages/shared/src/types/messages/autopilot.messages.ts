import type { StatusesGivenShort } from '../../constants/status-children.js';
import type { MutedAutomation } from '../../utils/automation-mute.js';
import type { BaseMessage } from './base.messages.js';
import type { RunPauseAnswer, RunPauseAsked } from './run.messages.js';
import type {
  AutopilotGraph,
  AutopilotObjectListing,
  ExecutionPlan,
  AnonymizationOverride,
  AutopilotFitMode,
  AutopilotFitReport,
  AutopilotOneLineTexts,
  AutopilotPlanDuplicateRules,
  AutopilotPlanPicklists,
  AutopilotPlanRequiredFields,
  AutopilotPlanValidationRules,
  AutopilotPlanWriteGate,
  AutopilotRefusal,
  AutopilotRunStatus,
} from '../autopilot.types.js';
import type {
  ComplianceFrameworkType,
  CurrencyReplaced,
  PriceCurrencySettled,
  RecordTypeGiven,
  SentAgainForALock,
} from '../common.types.js';
import type { RunCheckpointInfo, RunCheckpointRequest } from '../checkpoint.types.js';
import type { EarlierCopies, EarlierRunsUnread } from '../earlierCopies.types.js';
import type { ComplianceReport } from '../compliance.types.js';
import type {
  ForgeContactPointsReport,
  ForgeLookupsOwed,
  ForgePicklistValuesChanged,
  ForgeFieldsAnonymized,
  ForgeFieldsLeftOut,
  HeldInKeys,
  TextsCut,
  NamesInTexts,
} from '../forge.types.js';
import type { FrozenSmallerCalls } from '../frozen.types.js';
import type { LinkedWithoutField } from '../clone.types.js';
import type { SyncObjectResult, SyncWrittenWithoutFields } from '../sync.types.js';

/**
 * Request to list the objects a run may copy: the object picker's list, read
 * from the two orgs' global describes and nothing else.
 */
export interface AutopilotListObjectsRequest extends BaseMessage {
  type: 'autopilot:list-objects';
  payload: {
    sourceOrgId: string;
    targetOrgId: string;
    includeStandardObjects: boolean;
  };
}

/** The objects a run may copy, without a describe or a count of any. */
export interface AutopilotObjectsListed extends BaseMessage {
  type: 'autopilot:objects-listed';
  payload: {
    objects: AutopilotObjectListing[];
  };
}

/** Request to count the records of a few listed objects: the ones the user picked. */
export interface AutopilotCountObjectsRequest extends BaseMessage {
  type: 'autopilot:count-objects';
  payload: {
    sourceOrgId: string;
    objectApiNames: string[];
  };
}

/** Records per object counted; an object the org would not count is left out. */
export interface AutopilotObjectsCounted extends BaseMessage {
  type: 'autopilot:objects-counted';
  payload: {
    counts: Record<string, number>;
  };
}

/** Request to scan source/target org schemas and build dependency graph */
export interface AutopilotScanSchemaRequest extends BaseMessage {
  type: 'autopilot:scan-schema';
  payload: {
    sourceOrgId: string;
    targetOrgId: string;
    selectedObjects: string[];
    includeStandardObjects: boolean;
    /** Lookups followed from a selected object, at most: Forge's full depth (5) unless said. */
    maxDepth?: number;
    /** Objects the plan holds, the selected ones included: Forge's object cap (50) unless said. */
    maxObjects?: number;
  };
}

/** Schema scan result with full dependency graph */
export interface AutopilotSchemaResult extends BaseMessage {
  type: 'autopilot:schema-result';
  payload: {
    graph: AutopilotGraph;
  };
}

/**
 * Request to generate an execution plan from the graph. The records each
 * object copies are bounded by the scan, from `sandforge.forge.maxRecordsPerObject`.
 */
export interface AutopilotGeneratePlanRequest extends BaseMessage {
  type: 'autopilot:generate-plan';
  payload: {
    complianceFramework: ComplianceFrameworkType;
    objectFilters: Record<string, string>;
    overrides: AnonymizationOverride[];
  };
}

/** Execution plan ready for review */
export interface AutopilotPlanReady extends BaseMessage {
  type: 'autopilot:plan-ready';
  payload: {
    plan: ExecutionPlan;
    graph: AutopilotGraph;
    /**
     * What the plan comes to against the target's data storage, read once
     * with `/limits` as it is made: said before Run, with what fitting it
     * would take. Absent when it was not read.
     */
    writeGate?: AutopilotPlanWriteGate;
    /**
     * The target's active validation rules on the objects the plan writes,
     * read from its metadata as the plan is made: those that may refuse its
     * inserts, each with whether the user the run writes as holds what lifts
     * it. Never evaluated. Absent when they were not read.
     */
    validationRules?: AutopilotPlanValidationRules;
    /**
     * The target's active duplicate rules on the objects the plan writes,
     * read as the plan is made, one query. Absent when they were not read.
     */
    duplicateRules?: AutopilotPlanDuplicateRules;
    /**
     * What the last run between the two orgs created of these records that is
     * still in the target, which the run makes again: said on Review, and
     * asked before the first write. Absent when none is.
     */
    earlierCopies?: EarlierCopies;
    /** Which of the runs kept could not be read: one may have copied these records already. Absent when all were. */
    earlierRunsUnread?: EarlierRunsUnread;
    /**
     * The fields the target requires that records of the run go without, and the
     * records that stay out for them, those under a refused one included.
     * Absent when they were not read.
     */
    requiredInTarget?: AutopilotPlanRequiredFields;
    /**
     * The picklist values of the plan's records the target does not take,
     * which the run leaves out or replaces. Absent when it takes them all.
     */
    picklistValues?: AutopilotPlanPicklists;
    /**
     * The relations of emails the run leaves out for want of an address: the
     * emails go in without the list theirs is of, hidden from the user of the
     * source, closed to that of the target, or emptied by the anonymization.
     * Counted in none of the records of `plan`, `graph` or `writeGate`. Absent
     * when there are none, or when they could not be counted.
     */
    emailRelationsWithoutAddress?: number;
    /**
     * The relations of emails the run leaves to the platform, tied to nobody:
     * neither the plan nor the target holds the contact, the lead or the user
     * each names. Counted in none of the records either. Absent when there are
     * none.
     */
    emailRelationsUntied?: number;
    /**
     * Of the relations of emails among the records to write, how many may be
     * tied to nobody too, at most: they are more than are read ahead, the
     * source refused the read, or a person account may bring the contact.
     * Absent when none may.
     */
    emailRelationsMayBeUntied?: number;
    /**
     * Per object, the rows the run reads and leaves to the platform: those it
     * writes itself, what hangs from one of them, a series whose occurrences
     * are rows of their own, and those that name a user, whom no run copies.
     * Counted in none of the records of `plan`, `graph` or `writeGate`. Absent
     * when there are none, or when they could not be counted.
     */
    leftToThePlatform?: Array<{ objectApiName: string; rows: number }>;
    /**
     * Of a plan that anonymizes every personal field, the texts of one line
     * its run reads for the personal data they hold, whose names it reads
     * first, and the requests to the source that takes, counted in
     * `writeGate.source`. Absent under any other framework.
     */
    oneLineTexts?: AutopilotOneLineTexts;
    /**
     * What an `autopilot:fit-plan` came to when it fitted nothing: the plan
     * fits as it stands (`heldBy: 'whole'`), or `cannotFit` says why nothing
     * is proposed. The plan answered is then the one under review.
     */
    fitNotApplied?: AutopilotFitReport;
  };
}

/**
 * `autopilot:fit-plan`. WebView -> Extension. Fit the plan under review to
 * the target's storage, as a person asked (`AutopilotFitMode`): answered by
 * an `autopilot:plan-ready` of the fitted plan, its report in
 * `plan.scope.fitted`, the plan it was fitted from kept to go back to.
 * Nothing is written; the gate is met again by the fitted plan at Run.
 *
 * What the run is set to do counts in what fits, as the review stands: what
 * its mute keeps quiet creates no record to keep room for, and the checkpoint
 * it takes first spends some of the day's API requests.
 */
export interface AutopilotFitPlanRequest extends BaseMessage {
  type: 'autopilot:fit-plan';
  payload: {
    mode: AutopilotFitMode;
    muteAutomation?: boolean;
    checkpointFirst?: RunCheckpointRequest;
  };
}

/**
 * `autopilot:fit-undo`. WebView -> Extension. Back to the plan a fit started
 * from: answered by an `autopilot:plan-ready` of that plan.
 */
export interface AutopilotFitUndoRequest extends BaseMessage {
  type: 'autopilot:fit-undo';
}

/** Request to start autopilot execution */
export interface AutopilotExecuteRequest extends BaseMessage {
  type: 'autopilot:execute';
  payload: {
    grappeThreshold: number;
    /**
     * The two orgs the page names over its button. The run goes to those its
     * plan was scanned from, and is refused, nothing written, when they are
     * not these.
     */
    sourceOrgId?: string;
    targetOrgId?: string;
    /**
     * Mute the target's automation for the run: assign the user it writes as,
     * for its duration, the permission sets holding the bypasses the target's
     * flows, processes and workflow rules test to stay quiet, and take them
     * back as it ends. Refused on a production org, and for a user who cannot
     * assign permission sets; what no bypass keeps quiet still runs, and is
     * asked about as ever.
     */
    muteAutomation?: boolean;
    /**
     * Take a checkpoint of the objects the run writes before its first write
     * (`RunCheckpointRequest`: how many days it is kept, and what it leaves
     * out), to rewind the run to: refused on a target the registry does not
     * call a development org, and a take refused or failed refuses the run,
     * nothing written. Absent, no checkpoint is taken.
     */
    checkpointFirst?: RunCheckpointRequest;
  };
}

/**
 * What the host says of a node as it runs: `processing` for every node of the
 * plan once it starts, then the status each settles on, as a node reaches it
 * and once more when the run ends. `skipped` is Skip Node's, `stopped` a stop's.
 */
export type AutopilotNodeRunStatus = 'processing' | 'completed' | 'failed' | 'skipped' | 'stopped';

/** Progress update for a node during execution */
export interface AutopilotNodeProgress extends BaseMessage {
  type: 'autopilot:node-progress';
  payload: {
    nodeId: string;
    objectName: string;
    status: AutopilotNodeRunStatus;
    /** The node's wave, 0-based. */
    wave: number;
    /** Set once the run was asked to stop: the call under way ends, and no wave begins after it. */
    stopAsked?: true;
    /** Records written. */
    recordCount?: number;
    /** Records refused. */
    failureCount?: number;
    /** Records the target already held, linked to instead of written. */
    linkedCount?: number;
    /** Set when an insert call lost its answer: the target may hold records no count here holds. */
    mayHaveWritten?: true;
    /** Why records were refused, by status code and fields. */
    refusals?: AutopilotRefusal[];
    /** Records born a draft given back their status after their children. */
    statusesApplied?: number;
    /** Why a status could not be given back. */
    statusRefusals?: AutopilotRefusal[];
    /** Records given, once what they point at was in, the lookups they went in without. */
    lookupsFilled?: number;
    /** Why a lookup stayed empty, by status code and the lookups it left. */
    lookupRefusals?: AutopilotRefusal[];
    /** Records read and never sent: the platform writes them, or what they hang from, itself. */
    leftToThePlatform?: number;
    /** Of those, the relations of emails whose contact, lead or user the target does not hold. */
    emailRelationsUntied?: number;
    /** Beside those, the relations of emails not written: the email in the target does not hold their address. */
    emailRelationsWithoutAddress?: number;
    /** Beside those, the records not written for the user each names, whom Autopilot does not copy. */
    namingUsers?: number;
    /**
     * Records a stopped run never sent, those of an object skipped, or those an
     * object that failed on what its read or a call of it threw kept from the target.
     */
    notSent?: number;
    /** Records written in another currency than they were read in, and their amounts. */
    currenciesReplaced?: CurrencyReplaced[];
    /** Prices read in a currency the target lacks, and how each went. */
    pricesSettled?: PriceCurrencySettled[];
    /** Order products written without the list price read: see `AutopilotNode.listPricesLeftOut`. */
    listPricesLeftOut?: number;
    /** Prices written at the target's standard price: see `AutopilotNode.pricesAtStandard`. */
    pricesAtStandard?: number;
    /** Picklist values the target does not take, and what the records went in with instead. */
    picklistValuesChanged?: ForgePicklistValuesChanged[];
    /** The record type the target gave the records created without one, read back once written. */
    recordTypeGiven?: RecordTypeGiven;
    /** Records read that came to name one the fit cut, held back with it. */
    cutSinceFit?: number;
    /** Records refused for a lock and sent again, and what became of them. */
    sentAgainForALock?: SentAgainForALock;
    /** Records written without an address the target takes for none: see `AutopilotNode.writtenWithoutFields`. */
    writtenWithoutFields?: SyncWrittenWithoutFields;
    /** What the node failed on: the target's first refusal, or why its write threw. */
    error?: string;
    /** API calls this node cost, so the page can total them as the run goes. */
    apiCallsUsed?: number;
    /** How long the node took, in milliseconds, said as it settles; absent when not known. */
    elapsedMs?: number;
  };
}

/**
 * Request to hold an Autopilot run before its next write: the one named,
 * listed in Live Operations under its request; the last one started when none
 * is.
 */
export interface AutopilotPauseRequest extends BaseMessage {
  type: 'autopilot:pause';
  payload?: RunPauseAsked;
}

/** Request to let a paused Autopilot run go on, named as `autopilot:pause` names it. */
export interface AutopilotResumeRequest extends BaseMessage {
  type: 'autopilot:resume';
  payload?: RunPauseAsked;
}

/** What a pause of an Autopilot run came to. */
export interface AutopilotPauseResponse extends BaseMessage {
  type: 'autopilot:pause:response';
  payload: RunPauseAnswer;
}

/** What a resume of an Autopilot run came to. */
export interface AutopilotResumeResponse extends BaseMessage {
  type: 'autopilot:resume:response';
  payload: RunPauseAnswer;
}

/** Request to skip a node during execution */
export interface AutopilotSkipNodeRequest extends BaseMessage {
  type: 'autopilot:skip-node';
  payload: {
    objectApiName: string;
  };
}

/**
 * What a stopped run left undone in the records it wrote to one object: the
 * updates that follow the waves are writes, and a stop sends none of them.
 */
export interface AutopilotStopLeftover {
  objectApiName: string;
  /** Records written without a lookup the second pass would have filled: they keep it empty. */
  lookupsLeftEmpty?: number;
  /** Those lookups by field, each with how many of the records lack it: one record may lack several. */
  lookups?: Array<{ field: string; records: number }>;
  /** Records written at a draft status never given back the one they had in the source. */
  statusesNotGivenBack?: number;
}

/**
 * An object a read or a call of which threw, the run going on without the
 * rest of its records: none was refused one by one.
 */
export interface AutopilotObjectCutShort {
  objectApiName: string;
  /** What it was cut short on, in the org's words. */
  reason: string;
  /** Records of the plan it kept from the target. Absent when there are none. */
  notSent?: number;
  /** Of its records counted as failed, those of a call no answer came for. Absent when there are none. */
  unanswered?: number;
}

/**
 * What the run left empty in the records it wrote to one object: the lookups a
 * second pass could not fill, its update refused, or the record they name
 * never written.
 */
export interface AutopilotLookupsNotFilled {
  objectApiName: string;
  /** Records that keep a lookup empty, each counted once. */
  records: number;
  /** Why, by status code and the lookups it left. */
  refusals: AutopilotRefusal[];
}

/** Autopilot execution completed, or stopped */
export interface AutopilotCompleted extends BaseMessage {
  type: 'autopilot:completed';
  payload: {
    /** How the run ended, as the audit trail and the command line say it. */
    status: AutopilotRunStatus;
    /**
     * What cut the run once it had written, in the org's words: a failure,
     * whose counts say what is in the target. Absent of a run that went to
     * its end, or was stopped.
     */
    diedWith?: string;
    /**
     * The command line that deletes the records the run created, for a
     * terminal. Absent when it created none, when they could not be kept, and
     * in a production org, where the command refuses to delete.
     */
    takeBack?: string;
    /** Set when the run wrote and no line deletes it: it is deleted in the org itself. */
    deleteInOrg?: true;
    /** The records the run went through; of one stopped, or cut short whole or on an object, those of its plan. */
    totalRecords: number;
    totalSuccessCount: number;
    totalFailureCount: number;
    totalElapsedMs: number;
    totalApiCalls: number;
    /**
     * Set when the run was stopped (`execution:abort`, with the id of the
     * `autopilot:execute` request): the batch in flight was answered and
     * counted, and nothing was written after it.
     */
    stopped?: boolean;
    /** The objects a run stopped, or cut by {@link diedWith}, did not write whole, in plan order. */
    notWritten?: string[];
    /**
     * In plan order, the objects cut short by what their read or a call of
     * theirs threw, in a run that ended however it did. Absent when none was.
     */
    cutShort?: AutopilotObjectCutShort[];
    /**
     * Per object of such a run, in plan order, the records it wrote and
     * left unfinished: what the user has to fix. Absent when there are none.
     */
    leftByStop?: AutopilotStopLeftover[];
    /**
     * Of a stopped run, the emails on a case it read and held back until
     * the task each names was in, and never sent: the stop came first.
     * Counted among the email node's records not sent. Absent when none.
     */
    emailsHeldForTheirTask?: number;
    /**
     * What the run muted of the target's automation, when it was asked to
     * (`muteAutomation`): the permission sets assigned to the user it wrote as
     * for its duration, what they silenced, what still ran, and whether they
     * were taken back. Absent when it was not asked.
     */
    mutedAutomation?: MutedAutomation;
    /**
     * The checkpoint of what the run writes, when it was asked to take one
     * before its first write (`checkpointFirst`): taken, or deleted as the
     * run wrote nothing. The page has no removal of an Autopilot run: it is
     * the way back there. Absent when it was not asked.
     */
    checkpoint?: RunCheckpointInfo;
    /**
     * Of a plan fitted to the target's storage, the records read that had
     * come to name a record the fit cut, since it chose them: held back with
     * that record. Absent when there were none.
     */
    cutSinceFit?: number;
    /**
     * Of a run that anonymized every personal field, the texts of one line it
     * read for the personal data they hold, by object and field, as a clone
     * says them. Absent when it read none.
     */
    shortTexts?: ForgeFieldsAnonymized[];
    /** And the keys it wrote as read that hold personal data. Absent when none did. */
    heldInKeys?: HeldInKeys;
    /**
     * Of the texts it read, those cut to the length their field takes, their
     * end left out, with how many records of each. Absent when it cut none.
     */
    textsCut?: TextsCut;
    /**
     * The encrypted fields the source showed its user masked, left out of
     * every record rather than copied as masks. Absent when it left none.
     */
    encryptedFieldsLeftOut?: ForgeFieldsLeftOut[];
    /**
     * And the names of its other records it read them for: how many, and the
     * objects whose names it could not read, which makes it partial. Absent
     * when it held no name and missed none.
     */
    namesInTexts?: NamesInTexts;
    /**
     * Per object and kind of write, what a Salesforce limit of the target's
     * automation cost the run in smaller calls, in the order it first refused
     * one. Absent when no limit refused a call.
     */
    smallerCalls?: FrozenSmallerCalls[];
    /**
     * What the run did with the emails and phone numbers of what it wrote, as
     * a Forge run reports it: neutralized, field by field, or kept as the
     * source holds them, as it was asked. Absent when it wrote no record and
     * kept them.
     */
    contactPoints?: ForgeContactPointsReport;
    /**
     * The fields someone set in the records of the run once they were in,
     * where it was to give a lookup, a status or a field of the source's: it
     * left them. Absent when nobody did.
     */
    valuesSetSince?: ForgeLookupsOwed[];
    /**
     * The target's active duplicate rules on the objects the run wrote
     * records of, whose duplicate record sets stay once those records are
     * deleted. Absent when none watches them, and when it wrote nothing.
     */
    duplicateRules?: AutopilotPlanDuplicateRules;
    /**
     * Per object, in plan order, the records written that keep a lookup empty
     * for good: the node of each says the same. Absent when there are none.
     */
    lookupsNotFilled?: AutopilotLookupsNotFilled[];
    /**
     * Per object, in plan order, the records written that stay drafts for
     * good: the node of each says the same. Absent when there are none.
     */
    statusesNotApplied?: AutopilotStatusesNotApplied[];
    /**
     * The relations of contacts with their own accounts linked to the ones the
     * platform makes, given the source's fields they lacked, as a Sync says
     * them ({@link SyncObjectResult.directRelations}). The run is partial with
     * a `refusal` or a `without`. Absent when it linked none.
     */
    directRelations?: SyncObjectResult['directRelations'];
    /**
     * The relations of events linked to the ones the platform wrote with them,
     * and left without a field the source's carry, by their object. The run is
     * partial with any. Absent when there are none.
     */
    linkedWithout?: Array<LinkedWithoutField & { objectApiName: string }>;
    /**
     * Per object, in plan order, the orders given back the status they had in
     * the source without all of the products they hold there, which did not go
     * in. Absent when there are none.
     */
    statusesGivenShort?: Array<StatusesGivenShort & { objectApiName: string }>;
  };
}

/**
 * What the run left a draft in the records it wrote to one object: the status
 * they had in the source, given back after their children, was refused.
 */
export interface AutopilotStatusesNotApplied {
  objectApiName: string;
  /** Records that stay at the status they were born with. */
  records: number;
  /** Why, by status code. */
  refusals: AutopilotRefusal[];
}

/** Compliance report ready after execution */
export interface AutopilotComplianceReportReady extends BaseMessage {
  type: 'autopilot:compliance-report';
  payload: {
    report: ComplianceReport;
  };
}

/** Error response for autopilot operations (emitted via sendHandlerError). */
export interface AutopilotErrorResponse extends BaseMessage {
  type: 'autopilot:error';
  payload: { message: string; code: string; retryable: boolean };
}
