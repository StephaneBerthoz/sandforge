import type { BaseMessage } from './base.messages.js';
import type { SaveRefused } from './file.messages.js';
import type { RunPauseAnswer, RunPauseAsked } from './run.messages.js';
import type {
  ForgeAnonymizationCategory,
  ForgeCallsAwaited,
  ForgeCallUnderway,
  ForgeClassificationResult,
  ForgeTextsLikeNames,
  ForgeConfig,
  ForgeExecutionResult,
  ForgeFileCopyOption,
  ForgeGraph,
  ForgeMetadataDiffEntry,
  ForgePlan,
  ForgeRehearsal,
  ForgeRehearsalProgress,
  ForgeRemovalPlan,
  ForgeRunChoices,
  ForgeRunVerification,
  ForgeSampleBudget,
  ForgeSamplingProgress,
  ForgeSweepListing,
  ForgeTargetAutomation,
  ForgeTargetGaps,
  ForgeTemplate,
  ForgeTraversalDepth,
  ForgeUndoResult,
  ForgeWholeOrgDryRun,
  WholeOrgSampleBudget,
} from '../forge.types.js';
import type { AnonymizationMethod, ReadAs } from '../common.types.js';
import type { RunCheckpointRequest } from '../checkpoint.types.js';
import type { ComplianceReport } from '../compliance.types.js';
import type { MaskingVerification } from '../maskingVerification.types.js';
import type { ForgeRemovalSteps } from '../../utils/forge-target-automation.js';
import type { RunRemovalRefusalFacts } from '../sync.types.js';
import type { ForgeRunGateStop } from '../../utils/forge-run-gate.js';

/** `forge:preview`. WebView -> Extension. Preview records for a single source record. */
export interface ForgePreviewRequest extends BaseMessage {
  type: 'forge:preview';
  payload: { recordId: string; orgId: string };
}

/** `forge:discover`. WebView -> Extension. Build the dependency graph for a forge config. */
export interface ForgeDiscoverRequest extends BaseMessage {
  type: 'forge:discover';
  payload: { config: ForgeConfig };
}

/** `forge:execute`. WebView -> Extension. Execute a forge run over a discovered graph. */
export interface ForgeExecuteRequest extends BaseMessage {
  type: 'forge:execute';
  payload: {
    graph: ForgeGraph;
    config: ForgeConfig;
    /**
     * The method Review holds for each PII category, applied when
     * `config.anonymizePII` is on to the fields selected on each node
     * (`ForgeGraphNode.anonymizeFields`). A category left out takes its
     * default method.
     */
    anonymizationRules?: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>;
    /**
     * Copy the files attached to the records the run clones, as Review set it.
     * Absent, the run copies no file. Refused with a sample of the whole org
     * (`config.sample`, `wholeOrgSampleFilesIssue`).
     */
    files?: ForgeFileCopyOption;
    /**
     * The run this one retries, by its `forgeId` in the extension's history:
     * the same clone, run again against what that run wrote. Absent for a
     * run started from Review.
     */
    retryOf?: string;
    /**
     * Started with no stop on the discovery and Review screens (Clone
     * directly), which the run's entry in the audit trail says. Absent for a
     * run started from Review.
     */
    reviewSkipped?: boolean;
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
 * `forge:pause`. WebView -> Extension. Hold the clone under way before its
 * next write, one clone being under way at a time. Named, another is not held
 * in its place: a page whose run waits on Production Guard held the run of
 * another panel.
 */
export interface ForgePauseRequest extends BaseMessage {
  type: 'forge:pause';
  payload?: RunPauseAsked;
}

/** `forge:resume`. WebView -> Extension. Let a paused clone go on, named as `forge:pause` names it. */
export interface ForgeResumeRequest extends BaseMessage {
  type: 'forge:resume';
  payload?: RunPauseAsked;
}

/** `forge:pause:response`. Extension -> WebView. What a `forge:pause` came to. */
export interface ForgePauseResponse extends BaseMessage {
  type: 'forge:pause:response';
  payload: RunPauseAnswer;
}

/** `forge:resume:response`. Extension -> WebView. What a `forge:resume` came to. */
export interface ForgeResumeResponse extends BaseMessage {
  type: 'forge:resume:response';
  payload: RunPauseAnswer;
}

/**
 * `forge:abort`. WebView -> Extension. Stop one Forge operation: a discovery,
 * or a run — one waiting on Production Guard's question included.
 *
 * One handler serves every panel, and a run and a discovery can be under way
 * at once: a stop that named nothing stopped all of them, the run of another
 * panel with the discovery of this one. A stop names what it stops, by the id
 * of the request that started it.
 */
export interface ForgeAbortRequest extends BaseMessage {
  type: 'forge:abort';
  payload?: {
    /**
     * The `forge:discover`, `forge:execute` or `forge:resume-run` request of
     * the operation to stop. Absent, the stop takes the one operation under
     * way, and is refused (`forge:abort:error`) when several are.
     */
    requestId?: string;
  };
}

/** `forge:templates:list`. WebView -> Extension. List saved forge templates (no payload). */
export interface ForgeTemplatesListRequest extends BaseMessage {
  type: 'forge:templates:list';
}

/** `forge:templates:save`. WebView -> Extension. Persist a forge template to ConfigStore. */
export interface ForgeTemplatesSaveRequest extends BaseMessage {
  type: 'forge:templates:save';
  payload: { template: ForgeTemplate };
}

/** `forge:templates:delete`. WebView -> Extension. Delete a forge template by ID. */
export interface ForgeTemplatesDeleteRequest extends BaseMessage {
  type: 'forge:templates:delete';
  payload: { templateId: string };
}

/** `forge:history:list`. WebView -> Extension. List forge execution history (no payload). */
export interface ForgeHistoryListRequest extends BaseMessage {
  type: 'forge:history:list';
}

/**
 * `forge:undo`. WebView -> Extension. Remove from its target org the records a
 * past run created, the run named by its history entry.
 *
 * The request names the entry, never records: the extension removes only
 * what its own history says the run created.
 */
export interface ForgeUndoRequest extends BaseMessage {
  type: 'forge:undo';
  payload: {
    /** `forgeId` of the history entry. */
    forgeId: string;
    /**
     * Remove the records modified since the run too, and what was added to
     * them since; they are kept otherwise.
     */
    includeChanged?: boolean;
    /**
     * The jobs a refused removal named (`ForgeUndoErrorMessage`,
     * `unreadJobs`) that the person says have ended. Kept on this machine,
     * where every act that waits for them then takes it: none is taken for
     * ended before it is priced to have.
     */
    acceptUnreadJobs?: string[];
    /**
     * Sweep too, before the run's records go: delete what the target's
     * automation created during the run, as the run's user, that the run's
     * id map does not hold (`ForgeSweepListing`). Never done unasked. Asked
     * of a run whose records were all removed already, the sweep alone runs.
     */
    sweep?: boolean;
    /**
     * Take every record the run created, not what its removals left: an undo
     * of a checkpoint's rewind brought back records its removal had found
     * gone (`backAfterRemoval`). Each is read before it is deleted, as ever;
     * the undo dated them anew, so they read as changed since the run.
     */
    again?: boolean;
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
     * With `sweep`, take too what the sweep lists as made late — tied to the
     * run, created a minute to fifteen minutes after its record, or by the
     * org's Automated Process user (`ForgeSweepListing.late`): kept otherwise.
     */
    sweepLate?: boolean;
    /**
     * With `sweep`, take too what it lists as tied to nothing of the run
     * (`ForgeSweepListing.untied`), unless that is refused: kept otherwise.
     */
    sweepUntied?: boolean;
  };
}

/**
 * `forge:resume-run`. WebView -> Extension. Take up a run that stopped part
 * way — a cancel, a failure, a window closed under it — where it stopped:
 * the same clone, from its journal, each object read after where that run
 * left it, none of what it wrote written again. Answered as `forge:execute`
 * is, its progress and its result under the request's id.
 *
 * The request names the run; what it was started with is the extension's,
 * in the run's journal. A page that shows the run sends the graph and the
 * configuration it holds too: a run set up otherwise since is refused.
 */
export interface ForgeResumeRunRequest extends BaseMessage {
  type: 'forge:resume-run';
  payload: {
    /** `forgeId` of the run's entry in the history. */
    forgeId: string;
    graph?: ForgeGraph;
    config?: ForgeConfig;
    /**
     * Mute the target's automation for the run: assign the user it writes as,
     * for its duration, the permission sets holding the bypasses the target's
     * flows, processes and workflow rules test to stay quiet, and take them
     * back as it ends. Refused on a production org, and for a user who cannot
     * assign permission sets; what no bypass keeps quiet still runs, and is
     * asked about as ever.
     */
    muteAutomation?: boolean;
  };
}

/**
 * `forge:open-record`. WebView -> Extension. Open in the browser the page of a
 * record a past run created, in the org it wrote to.
 *
 * The request names the run and the record, never an address: the extension
 * takes the object and the org from the run's entry in its history, and opens
 * only a record that entry says the run created.
 */
export interface ForgeOpenRecordRequest extends BaseMessage {
  type: 'forge:open-record';
  payload: {
    /** `forgeId` of the history entry. */
    forgeId: string;
    /** The record's id in the target org. */
    recordId: string;
  };
}

/**
 * `forge:verify:request`. WebView -> Extension. Verify what a past run
 * created, once the target has settled: every record read back, a sample of
 * its lookups checked, the records changed since the run listed.
 *
 * The request names the run, never records: the extension reads what its own
 * history says the run created, from the org that entry names.
 */
export interface ForgeVerifyRequest extends BaseMessage {
  type: 'forge:verify:request';
  payload: {
    /** `forgeId` of the history entry. */
    forgeId: string;
  };
}

/**
 * `forge:verify-masking:request`. WebView -> Extension. Verify the values of
 * what a past run that anonymized created: each copy read in the target and
 * set against its source record, read again in the source by Id — a value of
 * the source left in a masked field, found in another text field, and a
 * contact point that still reaches someone. Reads only.
 *
 * The request names the run, never records, as `forge:verify:request` does.
 */
export interface ForgeVerifyMaskingRequest extends BaseMessage {
  type: 'forge:verify-masking:request';
  payload: {
    /** `forgeId` of the history entry. */
    forgeId: string;
  };
}

/**
 * `forge:export-ids:request`. WebView -> Extension. Save the Id map of a past
 * run whose ids are in its journal (`ForgeExecutionResult.remapInJournal`):
 * the extension reads them there and writes the file where the user picks, a
 * piece at a time. The request names the run, never records.
 */
export interface ForgeExportIdsRequest extends BaseMessage {
  type: 'forge:export-ids:request';
  payload: {
    /** `forgeId` of the history entry. */
    forgeId: string;
  };
}

/**
 * `forge:record-as-apex:request`. WebView -> Extension. Write the Apex test
 * class of a clone of one record, from the org that holds it and to none:
 * every personal field anonymized, the file saved where the user picks. No
 * target: nothing is written to an org.
 */
export interface ForgeRecordAsApexRequest extends BaseMessage {
  type: 'forge:record-as-apex:request';
  payload: {
    /** The org that holds the record: the only one read. */
    sourceOrgId: string;
    recordId: string;
    depth: ForgeTraversalDepth;
    customDepth?: number;
    maxRecordsPerObject?: number;
  };
}

/** `forge:plan:request`. WebView -> Extension. Generate a wave-based execution plan. */
export interface ForgePlanRequest extends BaseMessage {
  type: 'forge:plan:request';
  payload: {
    graph: ForgeGraph;
    config: ForgeConfig;
    /**
     * Whether the run copies the files of its records, which the config does
     * not say: one of whole tables that does reads every row first, and
     * writes in another order. Absent, it copies none.
     */
    files?: boolean;
  };
}

/**
 * `forge:classification:request`. WebView -> Extension. How the source org
 * classifies the fields of the objects of a run that anonymizes (Compliance
 * Categorization, Data Sensitivity Level): one Tooling request for up to ten objects.
 */
export interface ForgeClassificationRequest extends BaseMessage {
  type: 'forge:classification:request';
  payload: { sourceOrgId: string; objects: string[] };
}

/**
 * `forge:texts-like-names:request`. WebView -> Extension. Which texts of the
 * objects of a run that anonymizes hold values that read as the first and last
 * name of a person, counted over the last records of each: a query an object.
 */
export interface ForgeTextsLikeNamesRequest extends BaseMessage {
  type: 'forge:texts-like-names:request';
  payload: { sourceOrgId: string; objects: string[] };
}

/**
 * `forge:compliance:request`. WebView -> Extension. Produce a PII compliance
 * report on what the run would write: the config's anonymize toggle, the
 * fields selected on the graph's nodes, and the method per category Review
 * holds, as `forge:execute` sends them.
 */
export interface ForgeComplianceRequest extends BaseMessage {
  type: 'forge:compliance:request';
  payload: {
    framework: string;
    graph: ForgeGraph;
    config: ForgeConfig;
    anonymizationRules?: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>;
  };
}

/** `forge:metadata-diff:request`. WebView -> Extension. Diff object metadata between two orgs (max 100 objects). */
export interface ForgeMetadataDiffRequest extends BaseMessage {
  type: 'forge:metadata-diff:request';
  payload: { sourceOrgId: string; targetOrgId: string; objectApiNames: string[] };
}

/**
 * `forge:rehearse:request`. WebView -> Extension. Rehearse the run of the
 * graph: read and prepare its rows as the run would, then create a sample of
 * them in the target inside transactions every one of which is rolled back,
 * for the platform's own verdict on each. Sent as `forge:execute` sends a run.
 */
export interface ForgeRehearseRequest extends BaseMessage {
  type: 'forge:rehearse:request';
  payload: {
    graph: ForgeGraph;
    config: ForgeConfig;
    anonymizationRules?: Partial<Record<ForgeAnonymizationCategory, AnonymizationMethod>>;
  };
}

/**
 * `forge:automation:request`. WebView -> Extension. Read what the target org
 * runs on the objects a run of the graph writes: its active record-triggered
 * flows and Apex triggers, and the custom permissions a flow's start
 * condition names. The extension tells the objects from the graph.
 */
export interface ForgeAutomationRequest extends BaseMessage {
  type: 'forge:automation:request';
  payload: { targetOrgId: string; graph: ForgeGraph };
}

/**
 * `forge:undo-beside:request`. WebView -> Extension. Count what the removal of
 * a part of a run takes from under the records of its other parts someone
 * changed since, for the removal's confirmation: the run is named, and the
 * extension reads its parts from its history. `again`: of every record the
 * run created, as `forge:undo` takes them. `includeChanged`: of those changed
 * since the run too, which a removal keeps unless told to take them.
 */
export interface ForgeUndoBesideRequest extends BaseMessage {
  type: 'forge:undo-beside:request';
  payload: { forgeId: string; again?: boolean; includeChanged?: boolean };
}

/**
 * `forge:undo-automation:request`. WebView -> Extension. Read what the target
 * org runs on the objects whose records a past run's removal deletes, for the
 * removal's confirmation. The run is named, never its objects: the extension
 * reads them from its own history, as the removal does.
 */
export interface ForgeUndoAutomationRequest extends BaseMessage {
  type: 'forge:undo-automation:request';
  /**
   * `again`: on the objects of every record the run created, as `forge:undo`
   * takes them `again`. `sweptObjects`: on those a sweep asked with the
   * removal deletes records of too, as its list reads (`sweepTakenObjects`).
   */
  payload: { forgeId: string; again?: boolean; sweptObjects?: string[] };
}

/**
 * `forge:undo-sweep:request`. WebView -> Extension. Read what a sweep asked
 * with a past run's removal would take, for the removal's confirmation: read
 * only. The run is named, never records: the extension reads its window, its
 * objects and its id map from its own history, as the sweep does.
 */
export interface ForgeUndoSweepRequest extends BaseMessage {
  type: 'forge:undo-sweep:request';
  payload: { forgeId: string };
}

/**
 * `forge:gaps:request`. WebView -> Extension. Read from the target org's
 * metadata what will refuse or surprise a run of the graph under the config,
 * before any row is read: its validation and duplicate rules, the fields only
 * it requires, its lookup filters, its daily API budget. The config gives
 * both orgs and the fields the run leaves out or renames.
 */
export interface ForgeGapsRequest extends BaseMessage {
  type: 'forge:gaps:request';
  payload: { graph: ForgeGraph; config: ForgeConfig };
}

/**
 * `forge:users:request`. WebView -> Extension. List an org's active users, by
 * name, for Review to map the owner of the rows to one of the target's.
 */
export interface ForgeUsersRequest extends BaseMessage {
  type: 'forge:users:request';
  payload: { orgId: string };
}

/**
 * `forge:target-records:request`. WebView -> Extension. What the target org
 * already holds of the objects a clone of the whole org copies, for Review
 * to say before the run adds to it.
 */
export interface ForgeTargetRecordsRequest extends BaseMessage {
  type: 'forge:target-records:request';
  payload: { targetOrgId: string; objectApiNames: string[] };
}

/**
 * `forge:sample-budget:request`. WebView -> Extension. Before a sample of the
 * whole org is simulated, what Review says of it (`ForgeSampleBudget`): what
 * every record would take of the target against what it has left, what a
 * sample may take with the options of `config.sample` — their defaults when
 * the config copies every record —, the objects it copies whole of itself,
 * and about what drawing it reads of the source. Reads the target's
 * `/limits` and the source's; nothing is drawn, nothing written.
 *
 * `muteAutomation` as Review holds it: what the mute keeps quiet creates no
 * record the budget keeps room for.
 */
export interface ForgeSampleBudgetRequest extends BaseMessage {
  type: 'forge:sample-budget:request';
  payload: { graph: ForgeGraph; config: ForgeConfig; muteAutomation?: boolean };
}

/**
 * `forge:previewRoots`. WebView -> Extension. Before Discover, the records
 * the query of the SOQL tab chooses as the roots of a clone from records
 * (`ForgeConfig.queryScope: 'records'`), read as the run reads them: by its
 * own statement, `SELECT Id FROM <object> WHERE (…) ORDER BY <order | Id>
 * LIMIT <n>`, `n` the query's LIMIT when the run takes that many and one past
 * the most it takes otherwise. One request of the source, two past 2 000
 * rows. Nothing is written.
 *
 * `maxRoots` as the page holds it; absent, `sandforge.forge.maxRoots`.
 */
export interface ForgePreviewRootsRequest extends BaseMessage {
  type: 'forge:previewRoots';
  payload: { sourceOrgId: string; soqlQuery: string; maxRoots?: number };
}

/**
 * What the query of the SOQL tab chooses, as `forge:previewRoots` read it:
 * the source and the query it was asked of — a page whose query changed
 * meanwhile drops it —, the object after FROM, the most the run takes
 * (`cap`), the records it chooses up to that most (`chosen`), whether it
 * chooses more and nothing holds it to the most (`more`: the run would be
 * refused, `ROOTS_EXCEEDED`), its own LIMIT and ORDER BY, and the requests
 * the read sent.
 */
export interface ForgeRootsPreview {
  sourceOrgId: string;
  soqlQuery: string;
  objectApiName: string;
  cap: number;
  chosen: number;
  more: boolean;
  limit?: number;
  orderBy?: string;
  requests: number;
}

// ─── Forge responses & events (Extension -> WebView) ────────────────────────

/** `forge:previewRoots:response`. Extension -> WebView. See {@link ForgeRootsPreview}. */
export interface ForgePreviewRootsResponse extends BaseMessage {
  type: 'forge:previewRoots:response';
  payload: ForgeRootsPreview;
}

/**
 * `forge:previewRoots:error`. Extension -> WebView. A query that cannot
 * choose the records a clone takes (`ROOTS_QUERY_REFUSED`, nothing read), or
 * a read the source refused, with its words.
 */
export interface ForgePreviewRootsErrorMessage extends BaseMessage {
  type: 'forge:previewRoots:error';
  payload: { message: string; code: string; retryable: boolean; soqlQuery?: string };
}

/**
 * A field SandForge recognizes as personal on the object of a preview: one a
 * clone that anonymizes replaces, or, `everythingOnly`, one the mode
 * `everything` alone does.
 */
export interface ForgePreviewPersonalField {
  name: string;
  everythingOnly?: true;
}

/** `forge:preview:response`. Extension -> WebView. Record preview for the wizard. */
export interface ForgePreviewResponse extends BaseMessage {
  type: 'forge:preview:response';
  payload: {
    objectApiName: string;
    objectLabel: string;
    recordId: string;
    fields: Array<{ name: string; value: string }>;
    /** The personal fields of the object, whether the record shows them or not. */
    personalFields: ForgePreviewPersonalField[];
    totalFieldCount: number;
  };
}

/**
 * `forge:preview:error`. Extension -> WebView.
 *
 * Dual emission path (see ForgeHandler.handleForgePreview): domain failures
 * are posted via buildResponse with their code (`UNKNOWN_KEY_PREFIX`, no
 * object of the org has ids so prefixed; `RECORD_NOT_FOUND`, the org holds
 * no record of the id the user connected there can see; `ROOT_NEVER_CLONED`,
 * the record is of an object no clone writes, named with its kind, the
 * record left unread) and the name of the org the record was looked for in;
 * unexpected failures go through sendHandlerError which sets `code` /
 * `retryable`.
 */
export interface ForgePreviewErrorMessage extends BaseMessage {
  type: 'forge:preview:error';
  payload: {
    message: string;
    code?: string;
    retryable?: boolean;
    orgName?: string;
    /** `ROOT_NEVER_CLONED`: the object the record is of. */
    objectApiName?: string;
    /** `ROOT_NEVER_CLONED`: users and their access, a file, or anything else no copy writes. */
    rootKind?: 'access' | 'file' | 'other';
  };
}

/** `forge:discover:response`. Extension -> WebView. The discovered dependency graph. */
export interface ForgeDiscoverResponse extends BaseMessage {
  type: 'forge:discover:response';
  payload: { graph: ForgeGraph };
}

/**
 * `forge:discover:progress`. Extension -> WebView.
 *
 * Throttled (~10/s) progress event pushed during graph discovery. The payload
 * is the raw orchestrator progress event — its shape is not frozen (cast to
 * `Record<string, unknown>` at the emission site). ForgeDiscovery listens on
 * this channel and reads only `discoveredCount` and `queueRemaining`.
 */
export interface ForgeDiscoverProgressMessage extends BaseMessage {
  type: 'forge:discover:progress';
  payload: Record<string, unknown>;
}

/**
 * `forge:discover:error`. Extension -> WebView (emitted via sendHandlerError).
 *
 * A discovery that was stopped answers here too, so that its page leaves the
 * waiting state: `DISCOVERY_STOPPED` for one a stop named (the page, Live
 * Operations), `DISCOVERY_SUPERSEDED` for one stopped to make way for a newer
 * discovery past the number walked at once. `RECORD_NOT_FOUND` for a record
 * to clone the source does not hold, which names its object, and whether a
 * filter on that object may be what leaves it out.
 */
export interface ForgeDiscoverErrorMessage extends BaseMessage {
  type: 'forge:discover:error';
  payload: {
    message: string;
    code: string;
    retryable: boolean;
    objectApiName?: string;
    filtered?: boolean;
  };
}

/**
 * `forge:abort:error`. Extension -> WebView (emitted via sendHandlerError).
 * A stop that was refused, and why: one that named nothing while several
 * Forge operations were under way (`FORGE_STOP_AMBIGUOUS`), or whose payload
 * was not one (`INVALID_PAYLOAD`). Nothing was stopped.
 */
export interface ForgeAbortErrorMessage extends BaseMessage {
  type: 'forge:abort:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * What a run taken up from its journal was begun with, beside its config: a
 * page that resumed it from the history never held it, and its Retry goes by it.
 */
export type ForgeResumedChoices = ForgeRunChoices;

/**
 * `forge:execute:response`. Extension -> WebView. Final execution result; of
 * the dry run of a clone of the whole org, what it says at the gate it
 * stopped at besides (`wholeOrgDryRun`), and of a sample, what it drew and
 * where it keeps the plan (`wholeOrgDryRun.sample`). The run Execute starts
 * next takes that plan up of itself while it is set up the same and less
 * than a day old, and its result says whether it did
 * (`WholeOrgSample.plan`, `result.sample`).
 */
export interface ForgeExecuteResponse extends BaseMessage {
  type: 'forge:execute:response';
  payload: {
    result: ForgeExecutionResult;
    operationId: string;
    /** Of a run taken up from its journal, what it was begun with. Absent of any other. */
    choices?: ForgeResumedChoices;
    wholeOrgDryRun?: ForgeWholeOrgDryRun;
    /**
     * Of the dry run of a clone of every record of the whole org whose
     * records take more data storage than the target has left, what a sample
     * of it with the default options may take: Review's offer to copy a
     * sample that fits instead. Absent otherwise.
     */
    sampleOffer?: WholeOrgSampleBudget;
  };
}

/**
 * `forge:progress`. Extension -> WebView.
 *
 * Throttled (~10/s) per-node progress event pushed during execution
 * (terminal `done` / `error` / `skipped` / `stopped` states are flushed
 * immediately). The payload is the orchestrator event — observed keys are
 * `objectName`, `status`, `progress`, `message` — with what the run has found
 * its object to hold so far, once a write of it has said: `recordCount` adds
 * up every write of the object, `fieldCount` and `createableFieldCount` are
 * the last named.
 * `apiCalls` is the requests the run has sent to Salesforce so far, counted
 * as `ForgeExecutionResult.apiCalls` counts them once the run ends; absent
 * when the run counts none. The shape is not frozen (cast to
 * `Record<string, unknown>` at the emission site).
 */
export interface ForgeProgressMessage extends BaseMessage {
  type: 'forge:progress';
  payload: Record<string, unknown>;
}

/** `forge:execute:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeExecuteErrorMessage extends BaseMessage {
  type: 'forge:execute:error';
  payload: {
    message: string;
    code: string;
    retryable: boolean;
    /**
     * The run as the history keeps it, when it had created records before it
     * stopped: what it wrote, and where. Absent when it created none, or when
     * it stopped before it started writing.
     */
    result?: ForgeExecutionResult;
    /** Beside the `result` of a run taken up from its journal, what it was begun with. */
    choices?: ForgeResumedChoices;
    /**
     * Why the run stopped at its gate, before it wrote anything: refused, or
     * cancelled at a confirmation. Its code is the error's `code` too.
     */
    gate?: ForgeRunGateStop;
    /**
     * Of a clone of every record of the whole org refused for its data
     * storage (`STORAGE_EXCEEDED`), what a sample of it with the default
     * options may take of the same storage: the offer to copy a sample that
     * fits instead, as a seed refused for its storage is offered its fit.
     * Absent otherwise.
     */
    sampleOffer?: WholeOrgSampleBudget;
    /**
     * The run at work a retry, a resume or the part taking a run up waits for,
     * when that is why it was refused.
     */
    writing?: ForgeRunWriting;
    /** The calls of the run a retry waits for: its target may still be running them. */
    callsRunning?: ForgeCallUnderway[];
  };
}

/** `forge:templates:list:response`. Extension -> WebView. */
export interface ForgeTemplatesListResponse extends BaseMessage {
  type: 'forge:templates:list:response';
  payload: {
    templates: ForgeTemplate[];
    /**
     * Why the templates a profile import left for this workspace were not
     * written into its file this time: the write failed. They are not in
     * `templates`, stay waiting, and the next list tries again.
     */
    importNotMerged?: string;
  };
}

/** `forge:templates:save:response`. Extension -> WebView. */
export interface ForgeTemplatesSaveResponse extends BaseMessage {
  type: 'forge:templates:save:response';
  payload: { success: boolean };
}

/** `forge:templates:save:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeTemplatesSaveErrorMessage extends BaseMessage {
  type: 'forge:templates:save:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** `forge:templates:delete:response`. Extension -> WebView. */
export interface ForgeTemplatesDeleteResponse extends BaseMessage {
  type: 'forge:templates:delete:response';
  payload: { success: boolean };
}

/** `forge:templates:delete:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeTemplatesDeleteErrorMessage extends BaseMessage {
  type: 'forge:templates:delete:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** `forge:history:list:response`. Extension -> WebView. Past execution results, newest first. */
export interface ForgeHistoryListResponse extends BaseMessage {
  type: 'forge:history:list:response';
  payload: {
    history: ForgeExecutionResult[];
    /**
     * The runs the history no longer lists whose records a removal could
     * still take, by their kept removal plans, newest first.
     */
    olderRuns?: ForgeRemovalPlan[];
  };
}

/**
 * `forge:undo:response`. Extension -> WebView. What removing a run's records
 * did, object by object — also when the removal was cancelled part way.
 */
export interface ForgeUndoResponse extends BaseMessage {
  type: 'forge:undo:response';
  payload: { result: ForgeUndoResult; operationId: string };
}

/**
 * `forge:undo:error`. Extension -> WebView (emitted via sendHandlerError).
 * `writing` names the run at work, under `RUN_WRITING`; the facts say what
 * another refusal names.
 */
export interface ForgeUndoErrorMessage extends BaseMessage {
  type: 'forge:undo:error';
  payload: {
    message: string;
    code: string;
    retryable: boolean;
    writing?: ForgeRunWriting;
    /** Of a removal that waits for Bulk API jobs the org would not let be read back (`JOB_UNDERWAY`), those. */
    unreadJobs?: string[];
  } & RunRemovalRefusalFacts;
}

/**
 * `forge:open-record:response`. Extension -> WebView. What the browser did:
 * VS Code may decline to open the page.
 */
export interface ForgeOpenRecordResponse extends BaseMessage {
  type: 'forge:open-record:response';
  payload: { status: 'opened' } | { status: 'error'; message: string };
}

/** `forge:open-record:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeOpenRecordErrorMessage extends BaseMessage {
  type: 'forge:open-record:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:verify:response`. Extension -> WebView. What the verification of a
 * run found; the run's history entry keeps it too.
 */
export interface ForgeVerifyResponse extends BaseMessage {
  type: 'forge:verify:response';
  payload: { verification: ForgeRunVerification };
}

/** `forge:verify:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeVerifyErrorMessage extends BaseMessage {
  type: 'forge:verify:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:verify-masking:response`. Extension -> WebView. What the
 * verification of a run's values found; the run's history entry keeps it,
 * and the window holds it for its attestation, which
 * `dataops:anonymize:verify:export` saves and `dataops:anonymize:verify:open`
 * opens the records of.
 */
export interface ForgeVerifyMaskingResponse extends BaseMessage {
  type: 'forge:verify-masking:response';
  payload: { verification: MaskingVerification };
}

/** `forge:verify-masking:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeVerifyMaskingErrorMessage extends BaseMessage {
  type: 'forge:verify-masking:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:export-ids:response`. Extension -> WebView. Where the Id map was
 * saved and how many rows it holds, that the user dismissed the dialog, or
 * why it could not be written.
 */
export interface ForgeExportIdsResponse extends BaseMessage {
  type: 'forge:export-ids:response';
  payload: { status: 'saved'; path: string; rows: number } | { status: 'cancelled' } | SaveRefused;
}

/** `forge:export-ids:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeExportIdsErrorMessage extends BaseMessage {
  type: 'forge:export-ids:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:record-as-apex:response`. Extension -> WebView. Where the class was
 * saved and what it holds, or that the user dismissed the dialog or cancelled.
 * Names and counts only: no value of a record crosses the bridge.
 */
export interface ForgeRecordAsApexResponse extends BaseMessage {
  type: 'forge:record-as-apex:response';
  payload:
    | {
        status: 'saved';
        className: string;
        path: string;
        /** The records its set-up creates, and of how many objects. */
        records: number;
        objects: number;
        /** The fields left out, each named with why at the top of the class. */
        leftOut: number;
        /** The objects of the clone the class creates none or not all of, each with why at its top. */
        notCreated: string[];
        /**
         * The objects whose records are left aside, apart from `notCreated`: each
         * must name one of the org's setup, `names`, which no class creates.
         */
        setupRecords?: Array<{ objectApiName: string; names: string }>;
        /** Set when the clone stopped with related objects still to look at, none of them named. */
        moreObjects?: true;
        /**
         * The objects created whose classification by the org was not read: their
         * personal fields were told by name alone, and every value is to be read.
         */
        judgedByName: string[];
        /** The fields whose one-line text is as the org holds it, to read before a commit. */
        textsAsRead: string[];
        /**
         * The fields whose picklist, number, date, time or checkbox is as the
         * org holds it, to read before a commit.
         */
        valuesAsRead: string[];
        /** The line that checks the class in the org, nothing saved. */
        check: string;
      }
    | { status: 'cancelled' };
}

/** `forge:record-as-apex:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeRecordAsApexErrorMessage extends BaseMessage {
  type: 'forge:record-as-apex:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** `forge:plan:response`. Extension -> WebView. Wave-based execution plan. */
export interface ForgePlanResponse extends BaseMessage {
  type: 'forge:plan:response';
  payload: {
    plan: ForgePlan;
    /**
     * The graph with the personal fields of the nodes that named none read
     * from the source org — a starter template's, built without discovery,
     * or the last run's, taken again. Absent when there was nothing to read
     * or nothing was found.
     */
    graph?: ForgeGraph;
    /**
     * The objects whose personal fields were to be read and were not: the
     * source org refused, or did not answer in time. Absent when all were.
     */
    personalFieldsNotRead?: string[];
  };
}

/** `forge:classification:response`. Extension -> WebView. How the source org classifies the run's fields. */
export interface ForgeClassificationResponse extends BaseMessage {
  type: 'forge:classification:response';
  payload: ForgeClassificationResult;
}

/** `forge:classification:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeClassificationErrorMessage extends BaseMessage {
  type: 'forge:classification:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** `forge:texts-like-names:response`. Extension -> WebView. The texts that read as names, counted. */
export interface ForgeTextsLikeNamesResponse extends BaseMessage {
  type: 'forge:texts-like-names:response';
  payload: ForgeTextsLikeNames;
}

/** `forge:texts-like-names:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeTextsLikeNamesErrorMessage extends BaseMessage {
  type: 'forge:texts-like-names:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** `forge:plan:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgePlanErrorMessage extends BaseMessage {
  type: 'forge:plan:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:compliance:response`. Extension -> WebView. PII compliance report;
 * `report` is `null` when the requested framework is `'none'`.
 */
export interface ForgeComplianceResponse extends BaseMessage {
  type: 'forge:compliance:response';
  payload: { report: ComplianceReport | null };
}

/** `forge:compliance:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeComplianceErrorMessage extends BaseMessage {
  type: 'forge:compliance:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:metadata-diff:response`. Extension -> WebView. Per-object metadata
 * diff entries, each by its code and what the page says it with; and how the
 * source is read, whether the user SandForge reads it as holds View All Data,
 * read with them: Review says a bounded read beside what discovery counted.
 * `requests`: what the comparison sent each org beside the describes, the
 * target's `FieldDefinition` and `EntityDefinition` and the source's View All
 * Data, said on the Metadata row as Gaps and Automation say theirs.
 */
export interface ForgeMetadataDiffResponse extends BaseMessage {
  type: 'forge:metadata-diff:response';
  payload: {
    diffs: ForgeMetadataDiffEntry[];
    readAs?: ReadAs;
    requests?: { source: number; target: number };
  };
}

/**
 * `forge:metadata-diff:error`. Extension -> WebView (emitted via
 * sendHandlerError), with how the source is read: a comparison that fails
 * still tells Review the read is bounded. And `requests`, what it had sent
 * each org beside the describes by then, as the response says it.
 */
export interface ForgeMetadataDiffErrorMessage extends BaseMessage {
  type: 'forge:metadata-diff:error';
  payload: {
    message: string;
    code: string;
    retryable: boolean;
    readAs?: ReadAs;
    requests?: { source: number; target: number };
  };
}

/** `forge:rehearse:progress`. Extension -> WebView. How far the rehearsal has got. */
export interface ForgeRehearseProgressMessage extends BaseMessage {
  type: 'forge:rehearse:progress';
  payload: ForgeRehearsalProgress;
}

/**
 * `forge:rehearse:response`. Extension -> WebView. The verdicts of a
 * rehearsal: the refusals as gaps, and what was judged, passed and not judged.
 */
export interface ForgeRehearseResponse extends BaseMessage {
  type: 'forge:rehearse:response';
  payload: { rehearsal: ForgeRehearsal };
}

/** `forge:rehearse:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeRehearseErrorMessage extends BaseMessage {
  type: 'forge:rehearse:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:automation:response`. Extension -> WebView. What the target runs on
 * the objects the run writes; a part the read could not read is named in
 * `automation.unread`.
 */
export interface ForgeAutomationResponse extends BaseMessage {
  type: 'forge:automation:response';
  payload: { automation: ForgeTargetAutomation };
}

/**
 * `forge:undo-automation:response`. Extension -> WebView. What the target runs
 * on the objects the removal deletes records of, and those whose records past
 * Draft it sets back to Draft before deleting them, whose updates fire too.
 * Of a run that filled relations of contacts the target held, `steps` names
 * each write: the removal updates those, and deletes none of them.
 */
export interface ForgeUndoAutomationResponse extends BaseMessage {
  type: 'forge:undo-automation:response';
  payload: {
    forgeId: string;
    automation: ForgeTargetAutomation;
    drafted: string[];
    steps?: ForgeRemovalSteps;
  };
}

/**
 * `forge:undo-beside:response`. Extension -> WebView. What a removal of a part
 * of a run takes from under the records of its other parts changed since
 * them: by object of the rows that go, how many, and the objects of what they
 * hang from; `unread` names those whose changes could not be read. What stays
 * for a record that hangs from it is counted with the rest: that is not read.
 * Both empty for a run of one part, answered without a read of the org.
 */
export interface ForgeUndoBesideResponse extends BaseMessage {
  type: 'forge:undo-beside:response';
  payload: {
    forgeId: string;
    under: Array<{ objectApiName: string; count: number; objects: string[] }>;
    unread: string[];
  };
}

/** `forge:undo-beside:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeUndoBesideErrorMessage extends BaseMessage {
  type: 'forge:undo-beside:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:undo-automation:error`. Extension -> WebView (emitted via
 * sendHandlerError). `writing` names the run at work, under `RUN_WRITING`.
 */
export interface ForgeUndoAutomationErrorMessage extends BaseMessage {
  type: 'forge:undo-automation:error';
  payload: { message: string; code: string; retryable: boolean; writing?: ForgeRunWriting };
}

/**
 * `forge:undo-sweep:response`. Extension -> WebView. What a sweep would take,
 * per object, read before anything is deleted; or why it would not run.
 */
export interface ForgeUndoSweepResponse extends BaseMessage {
  type: 'forge:undo-sweep:response';
  payload: { forgeId: string; listing: ForgeSweepListing };
}

/**
 * Which run still writes the journal of a run, as a refusal names it: one of
 * this window that takes it up, one started from a terminal or a window — or
 * the removal of what it wrote (`removes`) —, or none that can be told, the
 * lock that would say it not read (`said`).
 */
export type ForgeRunWriting =
  | { by: 'thisWindow' }
  | {
      by: 'commandLine' | 'editor';
      removes?: true;
      /** When it took the journal, an ISO date. */
      since: string;
      pid: number;
      host: string;
      /** The lock's file: deleted when no SandForge run is under way on `host`. */
      lockFile?: string;
    }
  | { by: 'unread'; folder: string; said: string };

/**
 * `forge:undo-sweep:error`. Extension -> WebView (emitted via
 * sendHandlerError). `writing` names the run at work, under `RUN_WRITING`.
 */
export interface ForgeUndoSweepErrorMessage extends BaseMessage {
  type: 'forge:undo-sweep:error';
  payload: { message: string; code: string; retryable: boolean; writing?: ForgeRunWriting };
}

/** `forge:automation:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeAutomationErrorMessage extends BaseMessage {
  type: 'forge:automation:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:gaps:response`. Extension -> WebView. The gaps read from the
 * target's metadata (`source: 'metadata'`); a part the read could not read is
 * named in `gaps.unread`.
 */
export interface ForgeGapsResponse extends BaseMessage {
  type: 'forge:gaps:response';
  payload: { gaps: ForgeTargetGaps };
}

/** `forge:gaps:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeGapsErrorMessage extends BaseMessage {
  type: 'forge:gaps:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** One active user of an org, as Review lists it to map an owner to. */
export interface ForgeOrgUser {
  id: string;
  name: string;
  /** What tells two users of the same name apart. */
  username: string;
}

/**
 * `forge:users:response`. Extension -> WebView. The org's active users, by
 * name; `truncated` when the org holds more than the list carries.
 */
export interface ForgeUsersResponse extends BaseMessage {
  type: 'forge:users:response';
  payload: { orgId: string; users: ForgeOrgUser[]; truncated: boolean };
}

/** `forge:users:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeUsersErrorMessage extends BaseMessage {
  type: 'forge:users:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:target-records:response`. Extension -> WebView. Of the objects
 * asked, those the target holds records of, with about how many: the figures
 * of the org's record counts (`/limits/recordCount`), which the org updates
 * on its own schedule. An object the org gives no figure for is left out.
 */
export interface ForgeTargetRecordsResponse extends BaseMessage {
  type: 'forge:target-records:response';
  payload: { targetOrgId: string; objects: Array<{ objectApiName: string; records: number }> };
}

/** `forge:target-records:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeTargetRecordsErrorMessage extends BaseMessage {
  type: 'forge:target-records:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:sample-budget:response`. Extension -> WebView. What Review says of a
 * sample before it is simulated, for the target the request named: a page
 * whose target changed meanwhile drops it.
 */
export interface ForgeSampleBudgetResponse extends BaseMessage {
  type: 'forge:sample-budget:response';
  payload: { targetOrgId: string; budget: ForgeSampleBudget };
}

/** `forge:sample-budget:error`. Extension -> WebView (emitted via sendHandlerError). */
export interface ForgeSampleBudgetErrorMessage extends BaseMessage {
  type: 'forge:sample-budget:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `forge:sampling:progress`. Extension -> WebView. Of a run or a simulation
 * of a sample of the whole org, where the drawing of its plan stands, before
 * its gate (`ForgeSamplingProgress`): the plan reads the source for minutes,
 * and no object is written meanwhile. Throttled as `forge:progress` is; its
 * correlation id is the `forge:execute` request's. Done once the run's first
 * `forge:progress` or its answer comes.
 */
export interface ForgeSamplingProgressMessage extends BaseMessage {
  type: 'forge:sampling:progress';
  payload: ForgeSamplingProgress;
}

/**
 * `forge:calls-awaited`. Extension -> WebView. Of a run taken up, the calls
 * the part before it left under way that its target may still be running,
 * waited for before anything is written (`ForgeCallsAwaited`): said before
 * each wait, then with no object once the wait is over. Its correlation id is
 * the request's that started the run, and its Abort ends the wait.
 */
export interface ForgeCallsAwaitedMessage extends BaseMessage {
  type: 'forge:calls-awaited';
  payload: ForgeCallsAwaited;
}
