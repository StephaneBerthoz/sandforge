import type { BaseMessage } from './base.messages.js';
import type { ReadAs } from '../common.types.js';
import type {
  CheckpointOrgTier,
  CheckpointReplayChangedSince,
  CheckpointReplayChoices,
  CheckpointReplayRefusal,
  CheckpointReplaySummary,
  RunCheckpointRequest,
} from '../checkpoint.types.js';
import type { ForgeTargetAutomation } from '../forge.types.js';
import type { ForgeRemovalSteps } from '../../utils/forge-target-automation.js';
import type {
  FrozenAsCodeResult,
  FrozenConfigExportResult,
  FrozenConfigImportResult,
} from '../../utils/frozen-as-code.js';
import type {
  FrozenControlReport,
  FrozenDiscoveryOrigin,
  FrozenLoadCallResult,
  FrozenLoadPlanInfo,
  FrozenLoadProgress,
  FrozenSelectProgress,
  FrozenLoadReportInfo,
  FrozenLoadStorageInfo,
  FrozenManifestInfo,
  FrozenProjectConfig,
  FrozenReloadSweepListing,
  FrozenRemovalPreview,
  FrozenRemovalResult,
  FrozenRulesApproveResult,
  FrozenRulesDraftResult,
  FrozenSelectionSummary,
  FrozenStatusInfo,
  FrozenVerifyVerdict,
} from '../frozen.types.js';

/**
 * `frozen:config:get`. WebView -> Extension. Read the per-project frozen
 * dataset configuration (no payload).
 */
export interface FrozenConfigGetRequest extends BaseMessage {
  type: 'frozen:config:get';
}

/**
 * `frozen:config:save`. WebView -> Extension. Persist the per-project
 * configuration (coverage axes, budget, protected envs, identity keys,
 * undeletable objects, picklist rules, …).
 */
export interface FrozenConfigSaveRequest extends BaseMessage {
  type: 'frozen:config:save';
  payload: { config: FrozenProjectConfig };
}

/**
 * `frozen:config:export`. WebView -> Extension. The saved configuration as a
 * file to commit, which `sandforge frozen --config` and a frozen resource
 * read: the keys of its schema alone, the folders of this machine left out,
 * a rules file of the workspace named from its root (no payload).
 */
export interface FrozenConfigExportRequest extends BaseMessage {
  type: 'frozen:config:export';
}

/**
 * `frozen:config:import`. WebView -> Extension. A configuration's file, saved
 * in place of the configuration once Frozen's schema takes it whole, as the
 * environment holds it: the file wins. The folders of this machine it does
 * not give stay as they were.
 */
export interface FrozenConfigImportRequest extends BaseMessage {
  type: 'frozen:config:import';
  payload: { config: Record<string, unknown> };
}

/**
 * `frozen:asCode`. WebView -> Extension. The dataset frozen on this machine as
 * the line that loads it into `targetOrgId` as a dry run, and as the frozen
 * resource of `sandforge.yaml` that pins it by its version and its digest.
 */
export interface FrozenAsCodeRequest extends BaseMessage {
  type: 'frozen:asCode';
  payload: { targetOrgId?: string };
}

/**
 * `frozen:select`. WebView -> Extension. Run the coverage-matrix selection
 * against the source org and persist the retained roots in the sas.
 */
export interface FrozenSelectRequest extends BaseMessage {
  type: 'frozen:select';
  payload: { sourceOrgId: string };
}

/**
 * `frozen:extract`. WebView -> Extension. Run extraction + deterministic
 * pseudonymization + 4-point control, then write the frozen dataset when
 * the gate passes.
 */
export interface FrozenExtractRequest extends BaseMessage {
  type: 'frozen:extract';
  payload: { sourceOrgId: string; author?: string };
}

/**
 * `frozen:load`. WebView -> Extension. Replay the frozen dataset into a
 * target sandbox (Production Guard + entry guards). `pilot` loads a single
 * root folder; `reload` reuses reference data and purges residuals.
 */
export interface FrozenLoadRequest extends BaseMessage {
  type: 'frozen:load';
  /**
   * `writeEncrypted`: write the fields the target encrypts as the dataset
   * holds them, though its manifest does not say its extraction left out what
   * it read masked; they are left out otherwise (`FrozenFieldRemoval`,
   * `may-hold-masks`). `reload`: the load replaces the loads before it,
   * taken back whole, and is refused before anything is written when a
   * removal of them would leave records in the org. `maxRecords`: the most
   * records the load may insert, refused before anything is written past it.
   */
  payload: FrozenLoadOptionsPayload;
}

/**
 * A checkpoint replayed into another org, which a load sets up in place of
 * the Frozen project's dataset (`sandforge checkpoint replay`): named by the
 * Organization Id of the org it was taken of and its id, as this machine
 * keeps it. What its loads wrote is kept apart from the project's sas, in
 * the folder of the checkpoint's replays, and no configuration of the
 * project is read or saved.
 */
export interface FrozenReplayRef {
  /** The Organization Id of the org the checkpoint was taken of. */
  organizationId: string;
  checkpointId: string;
}

/**
 * What a replay's load is configured with, beside its choices
 * (`--replay-config`): the load's part of the Frozen project's
 * configuration, read for this replay alone.
 */
export type FrozenReplayLoadConfig = Pick<
  FrozenProjectConfig,
  | 'requiredFieldDefaults'
  | 'requiredLookupPlaceholders'
  | 'picklistRules'
  | 'defaultPicklistRule'
  | 'identityKeys'
  | 'undeletableObjects'
  | 'duplicateErrorPatterns'
  | 'mockDetection'
  | 'protectedOrgIds'
>;

/** A replay a load, its preview or its verification is asked of. */
export interface FrozenReplayRequest extends FrozenReplayRef {
  /**
   * What the replay is asked. Required of a load and of its preview; a
   * verification takes those of the last replay into the target unless given.
   */
  choices?: CheckpointReplayChoices;
  config?: FrozenReplayLoadConfig;
  /**
   * The name of the other org as the person typed it to confirm a replay
   * into a sandbox marked Staging, which may hold real data: the extension
   * compares it with the org's own name before it reads anything of it, and
   * refuses a replay into such a sandbox without it. Read of a load alone: a
   * simulation, a verification and a removal write nothing into it, or take
   * back what a replay wrote.
   */
  confirmStaging?: string;
  /**
   * Replay the values a DataOps masking of the checkpoint's org wrote over
   * since it was read (`--accept-unmask`). Without it such a replay is
   * refused, `REWIND_PREDATES_ERASURE`, nothing written. Asked of a preview,
   * it says whether a replay would be refused.
   */
  acceptUnmask?: boolean;
  /**
   * With `acceptUnmask`, the `at` of the maskings the simulation listed as the
   * person accepted them: one that ended later refuses the replay. Absent,
   * every one ended by the time it starts is accepted.
   */
  maskedShownAt?: string;
  /** As `acceptUnmask`, of a person DataOps erased since (`--accept-erased`). */
  acceptErased?: boolean;
  /** As `maskedShownAt`, of `acceptErased`: the later of the two erasures the simulation says. */
  erasedShownAt?: string;
  /**
   * Of a replay that masks, the objects written although neither the
   * checkpoint nor the other org says how their fields are classified in
   * Setup (`--accept-unread-classification`): by name. Without it such a
   * replay is refused, `CLASSIFICATION_UNREAD`, nothing written; in the
   * panel it asks. Asked of a preview, it says whether a replay would be
   * refused.
   */
  acceptUnreadClassification?: string[];
}

/**
 * What a replay says beside its load's plan or report: the checkpoint, the
 * other org, and every record that does not go across as it was, so that a
 * success hides nothing.
 */
export interface FrozenReplayInfo {
  checkpoint: {
    checkpointId: string;
    name: string;
    organizationId: string;
    alias?: string;
    takenAt: string;
    tier: CheckpointOrgTier;
    /** Whether its take kept the annex a replay reads (1.81 and later). */
    annex: boolean;
  };
  /** The other org, by the Organization Id it answered with and the name it is given. */
  target: { organizationId: string; name: string };
  choices: CheckpointReplayChoices;
  summary: CheckpointReplaySummary;
  /**
   * Each file left where it was, by its object and its title or name: a
   * checkpoint keeps no file's content. Never by its id, which names a record
   * of the checkpoint's org: no source id crosses the bridge.
   */
  filesLeft: Array<{ objectApiName: string; name?: string }>;
  /**
   * The data storage its records take against what the other org has left,
   * and the refusal a replay would meet past it. Absent when the org would
   * not say.
   */
  storage?: FrozenLoadStorageInfo;
  /** What DataOps masked or erased since that the replay sets up again; absent when nothing. */
  changedSince?: CheckpointReplayChangedSince;
  /**
   * Of a preview, the refusal a replay asked the same way meets for the
   * objects whose classification no one gave; absent once they are accepted,
   * and in the panel, where the replay asks.
   */
  classificationRefused?: CheckpointReplayRefusal;
  /** The requests its reads of the other org took, before the load's own. */
  requests: number;
}

/** What a load, or its preview, is asked with. */
export interface FrozenLoadOptionsPayload {
  targetOrgId: string;
  /**
   * A checkpoint replayed in place of the project's dataset: see
   * {@link FrozenReplayRequest}. Its choices are required, and it loads no
   * pilot.
   */
  replay?: FrozenReplayRequest;
  pilot?: boolean;
  reload?: boolean;
  writeEncrypted?: boolean;
  maxRecords?: number;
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
  /**
   * With a reload: sweep too what the target's automation made for each load
   * it replaces, as a removal of that load sweeps it — read and judged by
   * Production Guard before the mute's lease, taken in part before the purge
   * and in part after it, recorded beside the load and said in its report
   * (`FrozenLoadReportInfo.sweeps`). `sweepLate` and `sweepUntied` take too
   * what it lists as made late, or tied to nothing of the load. A pilot
   * purges nothing, and sweeps nothing. The purge alone left, one set per
   * load replaced, the tasks a flow opens on each contact a load inserts.
   */
  sweep?: boolean;
  sweepLate?: boolean;
  sweepUntied?: boolean;
  /**
   * With `sweep`: take too what the sweep of each load replaced finds changed
   * since that load, as a removal asked to include the records changed since
   * takes them. Kept otherwise, and said kept: the load stays recorded for a
   * later sweep, and the reload is not partial for them.
   */
  includeChanged?: boolean;
  /**
   * Write although the target delivers every email what still runs sends as
   * the load writes, or would not say whether it does (`--accept-emails`).
   * Without it such a load is refused, `EMAILS_NOT_ACCEPTED`, nothing
   * written. Asked of a preview, it says whether a load would be refused.
   */
  acceptEmails?: boolean;
  /**
   * Write although the target runs flows, Apex triggers, processes or
   * workflow rules as the load inserts its records and updates them — what
   * the mute keeps quiet aside —, or could not say what it runs
   * (`--accept-automation`). Without it such a load is refused,
   * `AUTOMATION_NOT_ACCEPTED`, nothing written. Asked of a preview, it says
   * whether a load would be refused.
   */
  acceptAutomation?: boolean;
}

/**
 * `frozen:load:preview`. WebView -> Extension. What a load with the same
 * options would do, read from the target and the sas with nothing written:
 * per object, what it would insert, link, drop, rewrite and purge.
 */
export interface FrozenLoadPreviewRequest extends BaseMessage {
  type: 'frozen:load:preview';
  payload: FrozenLoadOptionsPayload;
}

/**
 * `frozen:verify`. WebView -> Extension. Re-run the read-only post-load
 * verification against the last load's counting contract.
 */
export interface FrozenVerifyRequest extends BaseMessage {
  type: 'frozen:verify';
  /** `replay`: the last replay of a checkpoint into the org, verified against its own contract. */
  payload: { targetOrgId: string; replay?: FrozenReplayRequest };
}

/**
 * `frozen:remove`. WebView -> Extension. Remove from its target org the records
 * the last load created, as the sas mapping names them.
 *
 * The request names the load — the org it wrote to and when it wrote its last
 * record, as `frozen:status` said — never records: what is removed is what the
 * mapping says the load created, and nothing it linked or reused.
 */
export interface FrozenRemoveRequest extends BaseMessage {
  type: 'frozen:remove';
  payload: {
    /** The org the load wrote to. */
    targetOrgId: string;
    /** When the load wrote its last record (`FrozenLoadRecordsInfo.loadedAt`). */
    loadedAt: string;
    /**
     * Remove the records modified since the load too, and what was added to
     * them since; they are kept otherwise.
     */
    includeChanged?: boolean;
    /**
     * Sweep, before the load's records go, what the target's automation
     * created during the load as its user that the load's mapping does not
     * hold (Forge's sweep, `ForgeRunSweep`): such a record then holds none of
     * the load's records back as one that stays.
     */
    sweep?: boolean;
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
    /**
     * Mute what the removal fires through the target's own bypass, what its
     * sweep deletes included: planned from what the target runs on both, read
     * once the sweep has read what it takes, and held from before the first
     * delete to the end of the removal.
     */
    muteAutomation?: boolean;
    /** A replay's load, removed from the mapping of the checkpoint's replays: the checkpoint need not be kept. */
    replay?: FrozenReplayRef;
  };
}

/**
 * `frozen:remove:automation`. WebView -> Extension. What the target runs as a
 * removal of the load takes its records, read only, for the confirmation to
 * list before the user types the org's name. The load is named, never its
 * records; a sweep's objects are named, read from the listing the confirmation
 * shows, for this read alone: the removal's mute plans from what its own sweep
 * reads. Asked of a reload, the same read of what its purge takes: the records
 * every load into the org created and no removal took.
 */
export interface FrozenRemoveAutomationRequest extends BaseMessage {
  type: 'frozen:remove:automation';
  payload: {
    /** The org the load wrote to. */
    targetOrgId: string;
    /** When the load wrote its last record (`FrozenLoadRecordsInfo.loadedAt`). */
    loadedAt: string;
    /** The objects a sweep asked with the removal deletes records of (`sweepTakenObjects`). */
    sweptObjects?: string[];
    /** Read for a reload's purge, not for a removal of this load. */
    reload?: boolean;
    /** A replay's load, read from the mapping of the checkpoint's replays. */
    replay?: FrozenReplayRef;
  };
}

/**
 * `frozen:remove:sweep`. WebView -> Extension. What a sweep asked with the
 * removal of a load would take — per object, a few names, never ids — read
 * only, for the confirmation to list before the user types the org's name.
 */
export interface FrozenRemoveSweepRequest extends BaseMessage {
  type: 'frozen:remove:sweep';
  payload: {
    /** The org the load wrote to. */
    targetOrgId: string;
    /** When the load wrote its last record (`FrozenLoadRecordsInfo.loadedAt`). */
    loadedAt: string;
    /**
     * Listed for a reload's purge (`FrozenLoadOptionsPayload.sweep`): the
     * sweep of each load the reload replaces, answered under `loads`
     * (`FrozenReloadSweepListing`), whichever of them `loadedAt` names.
     */
    reload?: boolean;
    /**
     * What the sweep would be asked to take, for each listing to say how it
     * would end (`ForgeSweepListing.wouldEnd`), what hangs from the records it
     * takes read too. Absent, no listing says it.
     */
    take?: { includeChanged?: boolean; sweepLate?: boolean; sweepUntied?: boolean };
    /** A replay's load, read from the mapping of the checkpoint's replays. */
    replay?: FrozenReplayRef;
  };
}

/**
 * `frozen:remove:preview`. Command line -> Extension. What a removal of the
 * load would do — per object, what it would delete, keep and find gone —
 * read before its first write, nothing written and nothing asked.
 */
export interface FrozenRemovePreviewRequest extends BaseMessage {
  type: 'frozen:remove:preview';
  payload: {
    /** The org the load wrote to. */
    targetOrgId: string;
    /** When the load wrote its last record (`FrozenLoadRecordsInfo.loadedAt`). */
    loadedAt: string;
    /** Count the records modified since the load among those a removal deletes. */
    includeChanged?: boolean;
    /** Of a removal asked with its sweep: what that sweep takes holds no record of the load back. */
    sweep?: boolean;
    /** With `sweep`, what it is asked to take too: see `FrozenRemoveRequest`. */
    sweepLate?: boolean;
    sweepUntied?: boolean;
    /** A replay's load, read from the mapping of the checkpoint's replays. */
    replay?: FrozenReplayRef;
  };
}

/**
 * `frozen:remove:accept-call`. WebView -> Extension. Settle at the person's
 * word a call of a load no answer came for that no sweep settles
 * (`FrozenLoadCallInfo`), once they looked at what it left: nothing is
 * deleted. The call is named by its load, its object and when it went.
 */
export interface FrozenRemoveAcceptCallRequest extends BaseMessage {
  type: 'frozen:remove:accept-call';
  payload: {
    /** The org the load wrote to. */
    targetOrgId: string;
    /** The load the call is of (`FrozenLoadRecordsInfo.loadedAt`). */
    loadedAt: string;
    objectApiName: string;
    /** When the call went (`FrozenLoadCallInfo.at`). */
    at: string;
    /** A replay's load, read from the mapping of the checkpoint's replays. */
    replay?: FrozenReplayRef;
  };
}

/**
 * `frozen:status`. WebView -> Extension. Module status snapshot: config,
 * salt presence (fingerprint only), selection, manifest, last load/verify
 * (no payload).
 */
export interface FrozenStatusRequest extends BaseMessage {
  type: 'frozen:status';
}

/**
 * `frozen:rules:clear`. WebView -> Extension. Write a `clear` rule into the
 * pseudonymization rules file for each field named, `Object.Field`: the
 * fields an extraction kept in clear text without a rule, which its result
 * lists for review. The next extraction clears them.
 */
export interface FrozenRulesClearRequest extends BaseMessage {
  type: 'frozen:rules:clear';
  payload: { fields: string[] };
}

/**
 * `frozen:rules:clear:response`. Extension -> WebView. The rules file written
 * to, the version it carries now, the fields given a `clear` rule, and those
 * it already ruled, left as declared.
 */
export interface FrozenRulesClearResponse extends BaseMessage {
  type: 'frozen:rules:clear:response';
  payload: { rulesPath: string; rulesVersion: string; cleared: string[]; alreadyRuled: string[] };
}

/**
 * `frozen:rules:create`. WebView -> Extension. Write an empty pseudonymization
 * rules file, `{"rulesVersion":"1.0.0","rules":{}}`, where the extraction
 * reads it — never over a file already there — and open it in an editor (no
 * payload). Empty is valid and safe: every field without a rule is cleared.
 */
export interface FrozenRulesCreateRequest extends BaseMessage {
  type: 'frozen:rules:create';
}

/**
 * `frozen:rules:create:response`. Extension -> WebView. The file, whether
 * this request wrote it (false: one was there, left as it was), and whether
 * it opened in an editor.
 */
export interface FrozenRulesCreateResponse extends BaseMessage {
  type: 'frozen:rules:create:response';
  payload: { rulesPath: string; created: boolean; opened: boolean };
}

/**
 * `frozen:rules:draft`. WebView -> Extension. Draft a rule for each field of
 * the objects the selection's graph reaches, from the source org's
 * classification, the personal data detector and the fields' types, into the
 * rules file — every rule it holds kept as declared. Nothing of what the
 * records hold is read.
 */
export interface FrozenRulesDraftRequest extends BaseMessage {
  type: 'frozen:rules:draft';
  payload: { sourceOrgId: string };
}

/** `frozen:rules:draft:response`. Extension -> WebView. What the draft wrote. */
export interface FrozenRulesDraftResponse extends BaseMessage {
  type: 'frozen:rules:draft:response';
  payload: FrozenRulesDraftResult;
}

/**
 * `frozen:rules:approve`. WebView -> Extension. Approve keeping the fields
 * named whose keep a draft proposed — every one when none is named — each
 * the source org's reading, done again, still proposes keeping: never one it
 * classifies or the detector names. Written with who and when.
 */
export interface FrozenRulesApproveRequest extends BaseMessage {
  type: 'frozen:rules:approve';
  payload: { sourceOrgId: string; fields?: string[]; approvedBy?: string };
}

/** `frozen:rules:approve:response`. Extension -> WebView. What the approval wrote. */
export interface FrozenRulesApproveResponse extends BaseMessage {
  type: 'frozen:rules:approve:response';
  payload: FrozenRulesApproveResult;
}

/** `frozen:config:get:response`. Extension -> WebView. */
export interface FrozenConfigGetResponse extends BaseMessage {
  type: 'frozen:config:get:response';
  payload: { config: FrozenProjectConfig | null; sasDir: string; datasetDir: string };
}

/** `frozen:config:save:response`. Extension -> WebView. */
export interface FrozenConfigSaveResponse extends BaseMessage {
  type: 'frozen:config:save:response';
  payload: { success: boolean };
}

/** `frozen:config:export:response`. Extension -> WebView. The file to save, or no configuration saved. */
export interface FrozenConfigExportResponse extends BaseMessage {
  type: 'frozen:config:export:response';
  payload: FrozenConfigExportResult;
}

/** `frozen:config:import:response`. Extension -> WebView. The configuration saved, or where the file is refused. */
export interface FrozenConfigImportResponse extends BaseMessage {
  type: 'frozen:config:import:response';
  payload: FrozenConfigImportResult;
}

/** `frozen:asCode:response`. Extension -> WebView. The line and the resource, or what is missing. */
export interface FrozenAsCodeResponse extends BaseMessage {
  type: 'frozen:asCode:response';
  payload: FrozenAsCodeResult;
}

/**
 * `frozen:select:progress`. Extension -> WebView. Each step of a selection —
 * the discovery, each combination and candidate, the final measure — as it
 * starts: a selection of a large org runs for minutes.
 */
export interface FrozenSelectProgressMessage extends BaseMessage {
  type: 'frozen:select:progress';
  payload: FrozenSelectProgress;
}

/** `frozen:select:response`. Extension -> WebView (selection summary, IDs redacted). */
export interface FrozenSelectResponse extends BaseMessage {
  type: 'frozen:select:response';
  payload: { selection: FrozenSelectionSummary };
}

/** `frozen:extract:response`. Extension -> WebView. */
export interface FrozenExtractResponse extends BaseMessage {
  type: 'frozen:extract:response';
  payload: {
    datasetDir: string;
    files: string[];
    recordCount: number;
    manifest: FrozenManifestInfo;
    /**
     * Whether the user the extraction read the source as held View All Data:
     * without it, the dataset holds what that user saw.
     */
    readAs?: ReadAs;
    /** Where the graph it read came from: kept in the sas by the selection, or discovered again. */
    discovery?: FrozenDiscoveryOrigin;
  };
}

/**
 * `frozen:control:result`. Extension -> WebView. Detailed 4-point
 * non-reidentification gate result, emitted after every extraction run
 * (PASS or FAIL — a FAIL means nothing was written).
 */
export interface FrozenControlResultMessage extends BaseMessage {
  type: 'frozen:control:result';
  payload: { report: FrozenControlReport };
}

/** `frozen:load:response`. Extension -> WebView. */
export interface FrozenLoadResponse extends BaseMessage {
  type: 'frozen:load:response';
  /** `replay`: what a replay of a checkpoint did beside the load's report. */
  payload: { report: FrozenLoadReportInfo; replay?: FrozenReplayInfo };
}

/** `frozen:load:preview:response`. Extension -> WebView. What the load would do. */
export interface FrozenLoadPreviewResponse extends BaseMessage {
  type: 'frozen:load:preview:response';
  /** `replay`: what a replay of a checkpoint would do beside the load's plan. */
  payload: { plan: FrozenLoadPlanInfo; replay?: FrozenReplayInfo };
}

/**
 * `frozen:load:progress`. Extension -> WebView. Throttled per-phase progress
 * event pushed during load and verification.
 */
export interface FrozenLoadProgressMessage extends BaseMessage {
  type: 'frozen:load:progress';
  payload: FrozenLoadProgress;
}

/**
 * `frozen:verify:result`. Extension -> WebView. Post-load verification
 * verdict (result channel of `frozen:verify`, also chained after a load).
 */
export interface FrozenVerifyResultMessage extends BaseMessage {
  type: 'frozen:verify:result';
  payload: { verdict: FrozenVerifyVerdict };
}

/** `frozen:status:response`. Extension -> WebView. */
export interface FrozenStatusResponse extends BaseMessage {
  type: 'frozen:status:response';
  payload: { status: FrozenStatusInfo };
}

/**
 * `frozen:remove:response`. Extension -> WebView. What removing the records
 * the last load created did, object by object — also when the removal was
 * cancelled part way.
 */
export interface FrozenRemoveResponse extends BaseMessage {
  type: 'frozen:remove:response';
  payload: { result: FrozenRemovalResult; operationId: string };
}

/** `frozen:remove:preview:response`. Extension -> Command line. What a removal of the load would do. */
export interface FrozenRemovePreviewResponse extends BaseMessage {
  type: 'frozen:remove:preview:response';
  payload: { preview: FrozenRemovalPreview };
}

/** `frozen:remove:automation:response`. Extension -> WebView. What the target runs as a removal of the load writes, step by step. */
export interface FrozenRemoveAutomationResponse extends BaseMessage {
  type: 'frozen:remove:automation:response';
  payload: {
    loadedAt: string;
    automation: ForgeTargetAutomation;
    steps: ForgeRemovalSteps;
    /**
     * For a reload asked with what its sweep deletes (`sweptObjects`): what
     * its purge alone writes, which `steps` holds with the sweep's deletes.
     * What fires on each is said with what deletes it.
     */
    purge?: ForgeRemovalSteps;
  };
}

/**
 * `frozen:remove:sweep:response`. Extension -> WebView. What a sweep of the
 * load's removal would take, and what it takes for each other load it sweeps
 * with it (`FrozenRemovalResult.otherLoadSweeps`), read the same way. Asked
 * with `reload`, the sweep of each load a reload replaces, under `loads`.
 */
export interface FrozenRemoveSweepResponse extends BaseMessage {
  type: 'frozen:remove:sweep:response';
  payload:
    | (FrozenReloadSweepListing & {
        otherLoads?: FrozenReloadSweepListing[];
        /**
         * Asked with what the sweep would be asked to take (`take`): set when
         * the load's own sweep would leave a call of the load no answer came
         * for named, for the list to end as that sweep would.
         */
        leavesCallOpen?: true;
      })
    | {
        loadedAt: string;
        reload: true;
        loads: FrozenReloadSweepListing[];
      };
}

/**
 * `frozen:remove:accept-call:response`. Extension -> WebView. The call the
 * person gave their word on: settled, or why it stays named — the org may
 * still be running it, or a sweep has records of it to delete.
 */
export interface FrozenRemoveAcceptCallResponse extends BaseMessage {
  type: 'frozen:remove:accept-call:response';
  payload: { loadedAt: string; call: FrozenLoadCallResult };
}

// ─── Frozen error channels (Extension -> WebView, via sendHandlerError) ─────

/**
 * `frozen:config:save:error`. Extension -> WebView. Emitted by
 * validatePayload/sendHandlerError when the project configuration cannot be
 * persisted.
 */
export interface FrozenConfigSaveErrorMessage extends BaseMessage {
  type: 'frozen:config:save:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:config:import:error`. Extension -> WebView. A request that holds no
 * configuration object, or a save that failed.
 */
export interface FrozenConfigImportErrorMessage extends BaseMessage {
  type: 'frozen:config:import:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:asCode:error`. Extension -> WebView. A request that names no org id,
 * or a dataset whose files could not be read.
 */
export interface FrozenAsCodeErrorMessage extends BaseMessage {
  type: 'frozen:asCode:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:select:error`. Extension -> WebView. `code` is classified by
 * FrozenDatasetHandler.errorCodeFor (e.g. `CONFIG_MISSING`, `SALT_MISSING`,
 * `BUDGET_EXCEEDED`).
 */
export interface FrozenSelectErrorMessage extends BaseMessage {
  type: 'frozen:select:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:extract:error`. Extension -> WebView. `code` classified by
 * errorCodeFor (e.g. `GUARD_REFUSED`, `SAS_PATH_REFUSED`), a selection made in
 * another org or of another root object (`SELECTION_OF_ANOTHER_SOURCE`), or
 * one whose root records are all gone (`SELECTION_ROOTS_GONE`).
 */
export interface FrozenExtractErrorMessage extends BaseMessage {
  type: 'frozen:extract:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** `frozen:load:error`. Extension -> WebView. `code` classified by errorCodeFor. */
export interface FrozenLoadErrorMessage extends BaseMessage {
  type: 'frozen:load:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:load:preview:error`. Extension -> WebView. What the load would be
 * refused before its first write — an entry guard (`GUARD_REFUSED`), a
 * required field left uncovered (`LOAD_CONFIG`), a dataset whose files hold
 * fewer records than its manifest counts (`DATASET_INCOMPLETE`) — or a read
 * that failed.
 */
export interface FrozenLoadPreviewErrorMessage extends BaseMessage {
  type: 'frozen:load:preview:error';
  payload: { message: string; code: string; retryable: boolean };
}

/** `frozen:verify:error`. Extension -> WebView. `code` classified by errorCodeFor. */
export interface FrozenVerifyErrorMessage extends BaseMessage {
  type: 'frozen:verify:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:remove:error`. Extension -> WebView. A removal refused before it
 * started (`NO_LOAD`, `NOT_RECORDED`, `LOAD_CHANGED`, `ALREADY_REMOVED`,
 * `NOTHING_TO_REMOVE`, `DUPLICATE`, `TARGET_REFRESHED`, the guard's codes, a
 * mute's, and the command line's `AUTOMATION_NOT_ACCEPTED` and
 * `REMOVAL_DECLINED`), or one that failed.
 */
export interface FrozenRemoveErrorMessage extends BaseMessage {
  type: 'frozen:remove:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:remove:preview:error`. Extension -> Command line. A removal preview
 * refused before it read the org (`NO_LOAD`, `NOT_RECORDED`, `LOAD_CHANGED`,
 * `ALREADY_REMOVED`, `NOTHING_TO_REMOVE`), or one whose reads failed.
 */
export interface FrozenRemovePreviewErrorMessage extends BaseMessage {
  type: 'frozen:remove:preview:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:remove:automation:error`. Extension -> WebView. What the target runs
 * as a removal of the load writes could not be read: no load recorded, another
 * load since, nothing of it left to take, or a read that failed.
 */
export interface FrozenRemoveAutomationErrorMessage extends BaseMessage {
  type: 'frozen:remove:automation:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:remove:sweep:error`. Extension -> WebView. What a sweep would take
 * could not be read: no load recorded, another load since, or a read that failed.
 */
export interface FrozenRemoveSweepErrorMessage extends BaseMessage {
  type: 'frozen:remove:sweep:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:remove:accept-call:error`. Extension -> WebView. The word on a call
 * was not read against the org: the call is open no more (`CALL_SETTLED`), its
 * load is being removed (`REMOVAL_RUNNING`), the target was refreshed since
 * (`TARGET_REFRESHED`), or a read failed.
 */
export interface FrozenRemoveAcceptCallErrorMessage extends BaseMessage {
  type: 'frozen:remove:accept-call:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:rules:create:error`. Extension -> WebView. The rules file could not
 * be written (`RULES_CREATE_ERROR`): its folder or the file refused it.
 */
export interface FrozenRulesCreateErrorMessage extends BaseMessage {
  type: 'frozen:rules:create:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:rules:draft:error`. Extension -> WebView. No configuration saved
 * (`CONFIG_MISSING`), no selection to draft for (`SELECTION_MISSING`,
 * `SELECTION_EMPTY`) or one of another source
 * (`SELECTION_OF_ANOTHER_SOURCE`), a rules file that is no rules file (`RULES_INVALID`), or
 * a read or a write that failed (`RULES_DRAFT_ERROR`).
 */
export interface FrozenRulesDraftErrorMessage extends BaseMessage {
  type: 'frozen:rules:draft:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:rules:approve:error`. Extension -> WebView. No configuration saved
 * (`CONFIG_MISSING`), no rules file (`RULES_MISSING`), one that is no rules
 * file (`RULES_INVALID`), or a read or a write that failed
 * (`RULES_APPROVE_ERROR`).
 */
export interface FrozenRulesApproveErrorMessage extends BaseMessage {
  type: 'frozen:rules:approve:error';
  payload: { message: string; code: string; retryable: boolean };
}

/**
 * `frozen:rules:clear:error`. Extension -> WebView. No configuration saved
 * (`CONFIG_MISSING`), no rules file where the configuration points
 * (`RULES_MISSING`, its `rulesPath` beside), or a file that could not be read, parsed or written.
 */
export interface FrozenRulesClearErrorMessage extends BaseMessage {
  type: 'frozen:rules:clear:error';
  payload: { message: string; code: string; retryable: boolean };
}
