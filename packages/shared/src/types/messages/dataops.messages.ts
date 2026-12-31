import type { BaseMessage } from './base.messages.js';
import type { SaveRefused } from './file.messages.js';
import type { ReadAs } from '../common.types.js';
import type { MaskingStopped } from '../maskingStopped.types.js';
import type { MaskingWaiting, MaskingUnanswered } from '../maskingWaiting.types.js';
import type { AutomaticMaskingPlan } from '../automaticMasking.types.js';
import type { RestoreShortObject, RunNotice } from '../restoreEnded.types.js';
import type { MaskingTiedObject } from '../tiedRecords.types.js';
import type { RunAnonymizationMode } from '../../utils/anonymization-mode.js';
import type { RefusedRows } from '../../utils/record-error-groups.js';
import type {
  AnonymizationTemplateRuleConfig,
  BackupObjectNotes,
  BackupStatus,
  ChangeNotAllowed,
  CleanupRecommendation,
  CleanupScanResult,
  DataQualityScanTarget,
  MaskedInPart,
  MaskedValueAhead,
  MaskedValueInstead,
  OrgFieldClassification,
  PiiInventoryResult,
  BackupSetSummary,
  RemovalOutcome,
  RemovalPlanObject,
  SubjectEraseMode,
  SubjectTexts,
  SubjectIdentifiers,
  SubjectRequestLogEntry,
  SubjectSearchResult,
  SliceSetOpen,
  SliceSetResult,
  RunAndVerification,
  SlicePlan,
  SlicePlanObject,
} from '../dataops.types.js';
import type {
  SavedTemplateMethod,
  SavedTemplateRuleConfig,
} from '../../constants/saved-anonymization-templates.js';
import type { MaskingTemplateGaps } from '../maskingTemplates.types.js';
import type { CheckpointEmails, RewindErasedSince } from '../checkpoint.types.js';
import type { ValueRefused } from '../sync.types.js';
import type {
  DataOpsEmptyDeleteMode,
  DataOpsEmptyLeftOut,
  DataOpsEmptyMode,
  DataOpsEmptyPreviewKept,
  DataOpsEmptyRefusal,
  DataOpsEmptyRunResult,
  DataOpsEmptyScopeRequest,
  DataOpsEmptyTier,
  DataOpsEmptyUndoPreview,
  DataOpsEmptyUndoResult,
} from '../dataOpsEmpty.types.js';
import type { ForgeTargetAutomation, RunDeliverability } from '../forge.types.js';
import type { ForgeRemovalSteps } from '../../utils/forge-target-automation.js';
import type { MutedAutomation, MutePlan } from '../../utils/automation-mute.js';
import type { MaskingHistoryObject, MaskingHistoryRun } from '../maskingHistory.types.js';

/** Backup messages */
export interface BackupExecuteRequest extends BaseMessage {
  type: 'backup:execute';
  payload: { configId: string };
}

/** Request the persisted backup history for one org. */
export interface BackupListRequest extends BaseMessage {
  type: 'backup:list';
  payload: { orgId: string };
}

/**
 * The objects a backup taken before masking reads, in one org (validated by
 * dataOpsBackupObjectsPayloadSchema): those a masking run of the template
 * plans there, or of every template listed when none is named — Account among
 * them for a template that masks contacts, in an org with person accounts.
 * Read-only: at most a describe of Account.
 */
export interface BackupObjectsRequest extends BaseMessage {
  type: 'backup:objects';
  payload: { orgId: string; templateId?: string };
}

/** What `backup:objects` answers: the objects, in the order the templates' rules first name them. */
export interface BackupObjectsResponse extends BaseMessage {
  type: 'backup:objects:response';
  payload: { objects: string[] };
}

/**
 * Result of `backup:list`. The channel is `:result`, not `:response`, because
 * that is what the DataOps page has always listened on — the request side was
 * simply never declared, so the broker rejected it before any handler saw it
 * and the backup list was permanently empty.
 */
export interface BackupListResult extends BaseMessage {
  type: 'backup:list:result';
  payload: {
    backups: BackupSummary[];
    /**
     * The sets of slices of the org, one entry each whatever its slices: a
     * slice is restored and deleted with its set, and is not listed in
     * `backups`. Absent when there are none.
     */
    sets?: BackupSetSummary[];
  };
}

/**
 * Why a backup holds fewer rows of an object than the object had: `cap`, the
 * backup reached the cap of rows per object the user sets
 * (`sandforge.backup.maxRecordsPerObject`); `failure`, the read failed past
 * the rows it holds; `not_reached`, the backup failed before it read the
 * object at all, which it holds none of.
 */
export type BackupStopReason = 'cap' | 'failure' | 'not_reached';

/** One object of a backup, as the backup's metadata records it. */
export interface BackupObjectHeld extends BackupObjectNotes {
  /** Rows the backup holds of it. */
  recordCount: number;
  /** Whether the object held more rows than the backup read, or the backup never read it. */
  truncated?: boolean;
  /**
   * Rows the object held when the backup read it, as the org counted them;
   * absent from backups taken before it was recorded.
   */
  orgCount?: number;
  /**
   * Why it holds fewer rows than the object: absent when it holds them all,
   * and from a backup taken before it was recorded, which stopped at the
   * tier's bound (2,000 rows on a sandbox, 500 on production).
   */
  stoppedAt?: BackupStopReason;
  /**
   * The filter the backup held the object's rows to: it holds the rows under
   * it, not the object, and a masking's coverage says so beside their count.
   * Absent for a backup of every row.
   */
  where?: string;
}

/** One entry of the backup history, as persisted by dataops:backup. */
export interface BackupSummary {
  operationId: string;
  orgId: string;
  timestamp: string;
  totalRecords: number;
  totalSize: number;
  /** `failed` for a backup whose read failed part-way: it keeps the rows read before. */
  status: BackupStatus;
  /** Each object read, with the rows taken, and why the read stopped short when it did. */
  objectResults: BackupObjectHeld[];
  /** Some object holds more rows than the backup read: a restore brings back only those it holds. */
  partial?: boolean;
  /**
   * Set on the backup a Sync run kept of the records it wrote over: their
   * values from before it, which removing that run gives back. Absent from a
   * DataOps backup.
   */
  origin?: 'sync';
  /**
   * Set on the snapshot a masking run took of what it masked (Keep the
   * values first): the template it masked with, unless the snapshot was
   * taken before it was kept. What Verify the masking compares the org with.
   * Absent from any other backup.
   */
  masking?: { templateId?: string; templateName?: string };
  /**
   * Of that snapshot too, how many of the records it masked someone changed
   * while the masking waited for the connection to come back: a restore
   * leaves those as they are, unless it is asked to include them
   * (`includeChanged`). Absent when there was none.
   */
  changedAsItWrote?: number;
  /**
   * The objects whose records are not on this host, by API name: VS Code
   * lists a backup in the windows of every host, and its records are on the
   * one where it was taken. Absent when every one is here, and when the
   * folder could not be read.
   */
  recordsNotHere?: string[];
  /** Set when none of its records is on this host: nothing can be restored or exported from it. */
  nothingHere?: true;
  /**
   * What DataOps on this machine erased of a person since the backup was
   * kept, on an object a restore of it writes: a restore would bring them
   * back, and is refused unless its question's box accepts it
   * (`acceptErased`). Absent when nothing was.
   */
  erasedSince?: RewindErasedSince;
  /**
   * Whether the user the backup read the org as held View All Data, as its
   * metadata keeps it: without it, the backup holds what that user saw.
   * Absent from a backup taken before it was kept.
   */
  readAs?: ReadAs;
  /**
   * The masking that did not end and reads the backup to go on: its deletion
   * is refused unless it accepts that (`acceptWaitingMasking`), and the
   * retention leaves it. Absent when none does.
   */
  awaitedBy?: MaskingWaiting;
}

/** Export one backup, records included, so it can leave the machine. */
export interface BackupExportRequest extends BaseMessage {
  type: 'backup:export';
  payload: { orgId: string; operationId: string };
}

/** One object of a backup export, and the records the file holds of it. */
export interface BackupExportObject {
  objectApiName: string;
  records: number;
}

/**
 * Result of `backup:export`: the host wrote the backup to a file the user
 * picked, and says where and how many records of each object it holds; or
 * the dialog was dismissed, and nothing was written. A failure goes out on
 * `dataops:error`.
 */
export interface BackupExportResult extends BaseMessage {
  type: 'backup:export:result';
  payload:
    | { operationId: string; status: 'saved'; path: string; objects: BackupExportObject[] }
    | { operationId: string; status: 'cancelled' };
}

/**
 * Delete backups of an org from this machine: those named, or every one of
 * the org's when none is. A backup holds the records' values in clear; nothing
 * else in the panel deletes one.
 */
export interface BackupDeleteRequest extends BaseMessage {
  type: 'backup:delete';
  payload: {
    orgId: string;
    operationIds?: string[];
    /** Delete them although a masking that stopped reads one of them to go on. */
    acceptWaitingMasking?: boolean;
  };
}

/**
 * Result of `backup:delete`: the backups deleted. A refusal goes out on
 * `dataops:error`: `BACKUP_BUSY` while a backup or a restore of the org runs,
 * `BACKUP_AWAITED` when a masking that stopped reads one of them to go on,
 * with those maskings (`awaitedBy`).
 */
export interface BackupDeleteResult extends BaseMessage {
  type: 'backup:delete:result';
  payload: { orgId: string; deleted: string[] };
}

/** Anonymization templates */
export interface AnonymizationTemplatesRequest extends BaseMessage {
  type: 'dataops:anonymization-templates';
  /** The org shown: the answer then names the template of a masking that stopped short on it. */
  payload?: { orgId?: string };
}

/** One rule of a masking template as the host lists it: the `Object.Field` it masks, and how. */
export interface AnonymizationTemplateRule {
  fieldPattern: string;
  ruleType: string;
  description: string;
  /**
   * What the method needs that the template itself decides: a constant's
   * value, a truncation's length. Absent on a rule whose method needs nothing.
   */
  config?: AnonymizationTemplateRuleConfig;
}

/** A masking template as the host lists it: one that ships, or one the user saved. */
export interface ListedAnonymizationTemplate {
  id: string;
  name: string;
  description: string;
  complianceFramework: string;
  rules: readonly AnonymizationTemplateRule[];
  /** True for a template the user saved, which can be deleted; absent for one that ships. */
  saved?: boolean;
  /**
   * True for the template whose rules a run draws from the org
   * (`tpl-auto-personal`): listed with none, planned at Preview and Apply.
   */
  automatic?: true;
}

/** Response containing available anonymization templates with their rules */
export interface AnonymizationTemplatesResponse extends BaseMessage {
  type: 'dataops:anonymization-templates:response';
  payload: {
    templates: ListedAnonymizationTemplate[];
    /**
     * Of the org asked about, the template whose masking stopped before its
     * end last, one of those listed, and when: a page opened since says so and
     * offers Resume. Absent when none did.
     */
    stoppedShort?: { orgId: string; templateId: string; at: string };
  };
}

/**
 * Save rules as a named template of the user's, kept in extension storage
 * (validated by anonymizationTemplateSavePayloadSchema).
 */
export interface AnonymizationTemplateSaveRequest extends BaseMessage {
  type: 'dataops:anonymization-template:save';
  payload: {
    name: string;
    /** Each rule's field and method, and the settings a Constant or a Truncate needs. */
    rules: Array<{
      fieldPattern: string;
      ruleType: SavedTemplateMethod;
      config?: SavedTemplateRuleConfig;
    }>;
  };
}

/** The template saved, as the host will list it. */
export interface AnonymizationTemplateSaveResponse extends BaseMessage {
  type: 'dataops:anonymization-template:save:response';
  payload: { template: ListedAnonymizationTemplate };
}

/** Delete a template the user saved; one that ships is refused. */
export interface AnonymizationTemplateDeleteRequest extends BaseMessage {
  type: 'dataops:anonymization-template:delete';
  payload: { templateId: string };
}

/** Whether the template was there to delete. */
export interface AnonymizationTemplateDeleteResponse extends BaseMessage {
  type: 'dataops:anonymization-template:delete:response';
  payload: { templateId: string; deleted: boolean };
}

/**
 * Import a masking template file the page read from disk, saved as a
 * template of the user's (validated by
 * anonymizationTemplateImportPayloadSchema, then the file by the save's own
 * schema). A refusal names each rule the file holds wrong, on `dataops:error`,
 * code `TEMPLATE_FILE_INVALID`, with the file's name and its problems
 * (`TemplateFileProblem`).
 */
export interface AnonymizationTemplateImportRequest extends BaseMessage {
  type: 'dataops:anonymization-template:import';
  payload: { fileName: string; content: string };
}

/**
 * The template imported, as the host will list it; `renamedFrom`, the name
 * the file gave it when another template already goes by that name.
 */
export interface AnonymizationTemplateImportResponse extends BaseMessage {
  type: 'dataops:anonymization-template:import:response';
  payload: { template: ListedAnonymizationTemplate; renamedFrom?: string };
}

/**
 * Of the objects a template masks in an org, the personal fields it leaves
 * (validated by dataOpsAnonymizeGapsPayloadSchema). Reads only: the personal
 * data inventory over those objects.
 */
export interface DataOpsAnonymizeGapsRequest extends BaseMessage {
  type: 'dataops:anonymize:gaps';
  payload: { orgId: string; templateId: string; objects?: string[] };
}

/** Result of `dataops:anonymize:gaps`: field names and counts, never a value. */
export interface DataOpsAnonymizeGapsResponse extends BaseMessage {
  type: 'dataops:anonymize:gaps:response';
  payload: MaskingTemplateGaps;
}

/**
 * Before an Anonymize: how many rows of each object a template masks the org
 * holds, and how many of them its latest backup holds (validated by
 * dataOpsAnonymizeCoveragePayloadSchema). Read-only: a count per object.
 */
export interface DataOpsAnonymizeCoverageRequest extends BaseMessage {
  type: 'dataops:anonymize:coverage';
  payload: {
    orgId: string;
    templateId: string;
    /** The objects a run would be asked for ({@link DataOpsAnonymizeRequest}); absent, the template's. */
    objects?: string[];
    /** The filter a run would be given ({@link DataOpsAnonymizeRequest}): rows are counted under it. */
    where?: string;
    /**
     * Plan the run in slices ({@link DataOpsAnonymizeRequest.slices}): what
     * it would cost is read and said, the org's requests left today among
     * it. Absent, it is planned only when an object holds more rows than a
     * snapshot does.
     */
    slices?: boolean;
    /**
     * Count what a resume of the last run would mask rather than what a run
     * would: of the automatic template, with the rules that run started with.
     */
    resume?: boolean;
  };
}

/** One object a template masks: its rows in the org, and those the latest backup holds. */
export interface AnonymizeCoverageObject {
  objectApiName: string;
  /** Rows the object holds in the org now; null when the org did not say. */
  count: number | null;
  /**
   * Of a task or an event, how many of `count` the org archived, which a
   * plain query leaves out and a run masks: null when the org did not say.
   * Absent for any other object.
   */
  archived?: number | null;
  /**
   * Rows the run is asked for that Salesforce lets no one change, whatever its
   * describe says, the emails sent or received: not among `count`, and not
   * sent. Absent when there are none.
   */
  neverChanged?: number;
  /**
   * Of an event, how many of `count` are copies in the calendars of the users
   * it invites, which a run reads and does not write: Salesforce writes them
   * with the event. Null when the org did not say; absent for any other object.
   */
  copies?: number | null;
  /**
   * Set when there may be some and a filter holds the masking: one whose event
   * the filter leaves out keeps what it holds.
   */
  copiesUnderFilter?: true;
  /** Rows of it the latest backup holds: 0 when it holds none, or there is no backup. */
  backedUp: number;
  /** Whether the backup stopped at its cap of rows per object while the object held more. */
  truncated: boolean;
  /** Why the backup holds fewer rows than the object had, when it says: see {@link BackupObjectHeld}. */
  stoppedAt?: BackupStopReason;
  /**
   * The fields the backup keeps and a restore of it leaves as the org holds
   * them: see {@link BackupObjectNotes.notWritable}. Absent when none.
   */
  notWritable?: string[];
  /**
   * Set when the latest backup held the object to a filter the run is not
   * held to: `backedUp` counts the rows under it.
   */
  filtered?: true;
  /** That filter; with `filtered` alone. */
  underFilter?: {
    /** The filter without the values it compares with (`filterInWords`). */
    condition: string;
    /**
     * Set when the run is held to a filter of its own: which of the rows it
     * masks are among those the backup holds is not known.
     */
    otherRows?: true;
  };
  /**
   * Set when the latest backup is the snapshot of a masking by another
   * template: it keeps the fields that one masks, and no others.
   */
  otherFields?: true;
  /**
   * Set when the latest backup, of every row, stopped before the object's end
   * and the run is held to a filter: which of the rows it masks are among
   * those the backup holds is not known.
   */
  rowsCut?: true;
  /**
   * The backup, or the set of slices, that holds more of the rows the run
   * masks than the latest is known to: of those, the one that holds the most.
   * Of a latest that may hold none of them, fewer than its `backedUp` is more.
   * Absent when the latest holds them all, or no other holds more.
   */
  elsewhere?: { timestamp: string; backedUp: number };
  /** How a run in slices cuts it; present when it was planned in slices. */
  slicePlan?: SlicePlanObject;
  /**
   * The fields whose rule the org does not take on every record, a fixed
   * value in a field it holds unique among them: a run writes a made-up value
   * there instead. Absent when there is none.
   */
  otherValues?: MaskedValueAhead[];
}

/**
 * What a resume of a masking run that stopped short does to one object: the
 * rows of the call it stopped during, read back by Id before anything else,
 * those of them that hold what the call sent left as they are; the rows the
 * org refused, tried again; then the rows past where it stopped, read and
 * masked.
 */
export interface MaskingResumeObject {
  objectApiName: string;
  /** Whether the run read the object to its last row. */
  done: boolean;
  /** Rows of the call it stopped during, whose answer never came. */
  toReadBack: number;
  /**
   * Of those, the rows the org holds as the call sent them, read back by Id
   * as the resume reads them: not written again. Null when the org would not
   * read them; absent when there are none to read back.
   */
  alreadyMasked?: number | null;
  /** Rows the org refused, which hold their values. */
  toRetry: number;
  /**
   * Of those, the ones it refused for what they hold or for what the run
   * writes: it refuses them again until one of the two changes. Absent when none.
   */
  refusedToStay?: number;
  /**
   * Rows the run masked but for a field the org takes no other value in: the
   * resume does not write them again, and says them. Absent when none.
   */
  keepAValue?: number;
  /**
   * The copies of events in invitees' calendars the run read and could not
   * tell masked: Salesforce writes them, and the resume says them. Absent
   * when none.
   */
  copiesLeft?: number;
  /** Of a run in slices, the rows put back since a slice masked them, masked again. Absent when none. */
  putBack?: number;
  /**
   * Of a run asked to delete the field history of what it masks, the records
   * it masked whose history and posts it had still to delete: the resume
   * deletes them, and does not mask those records again. Absent when none.
   */
  historyOf?: number;
  /**
   * Rows past where it stopped, as the org counts them now; null when the
   * org would not count them. Absent for an object read to its end, and of
   * a run in slices, whose set says what is left.
   */
  toRead?: number | null;
}

/** What a restore of the latest backup can bring back of what a template masks. */
export interface DataOpsAnonymizeCoverageResponse extends BaseMessage {
  type: 'dataops:anonymize:coverage:response';
  payload: {
    templateId: string;
    /** The org's latest backup on this machine, when it has one. */
    backup?: { operationId: string; timestamp: string };
    objects: AnonymizeCoverageObject[];
    /**
     * The last run of this template on this org, when it stopped short and
     * can be resumed: its id, which a resume names as its `resumeFrom`, and
     * when it stopped.
     */
    checkpoint?: {
      id: string;
      savedAt: string;
      /**
       * Set when what the run kept of where it stopped did not say it, and
       * the place was made again from the rest of what the machine holds:
       * records the run masked past there are masked again.
       */
      rebuilt?: true;
      /**
       * Set when it stopped as it deleted the field history of what it had
       * masked: it did not reach its end, though it may have read every record.
       */
      historyStopped?: true;
      /** What a resume of it does, object by object. */
      objects?: MaskingResumeObject[];
      /** Of the automatic template, the rules a resume masks with: those the run started with. */
      automatic?: AutomaticMaskingPlan;
      /**
       * Of the automatic template, the fields a run would mask today that the
       * run which stopped did not, each `Object.Field`: a resume leaves them as
       * they are. Absent when there are none.
       */
      recognizedSince?: string[];
      /** Why those fields could not be told: the org would not read one of its objects. */
      recognizedSinceUnread?: string;
    };
    /**
     * Why no resume carries the last run on, said as a resume's refusal is:
     * its journal does not read, a process alive still writes it, a run began
     * writing and said nothing of where it got, a snapshot it holds to is lost,
     * or the org hides a field it masks. Present, no `checkpoint` is offered.
     */
    resumeRefused?: string;
    /** The code a resume is refused with for {@link resumeRefused}. */
    resumeRefusedCode?: string;
    /**
     * Of a resume its run would be refused for, what it could not mask, for the
     * page to word: the fields the org hides, the objects left with no field,
     * and what the user may not edit, `Object.Field` or the object.
     */
    resumeRefusedGaps?: {
      fieldsNotFound: Array<{ objectApiName: string; fieldApiName: string }>;
      objectsNotCovered: string[];
      notWritable?: string[];
    };
    /**
     * Set when no resume ever will: the snapshot the run held to left the
     * list. A resume refused for it leaves nothing of the run in the store.
     */
    resumeGone?: true;
    /** The run {@link resumeRefused} is of, which giving it up names (`abandonRun`). */
    resumeRefusedRun?: string;
    /**
     * The last run of this template on this org that stopped short, when it was
     * given other objects, another filter or other rules than this request: no
     * resume of the request carries it on. `rebuilt` when what it kept did not
     * say whole where it stopped: it stopped after `savedAt`, not at it.
     */
    stoppedRun?: { id: string; savedAt: string; rebuilt?: true };
    /**
     * Every masking of the org that stopped before its end, this request's
     * among them, the last to stop first. Absent when none did.
     */
    waiting?: MaskingWaiting[];
    /** What the run in slices would cost; present when it was planned in slices. */
    plan?: SlicePlan;
    /**
     * What a run of whole objects sends, what a command reads before its
     * question among it. A command's alone, and not of a resume, nor where the
     * org did not count an object: the run is refused.
     */
    wholeRun?: RunAndVerification;
    /**
     * The set of slices of this template left open on the org: a new run is
     * refused while it is, and the run resumed or the set given up.
     */
    sliceSet?: SliceSetOpen;
    /**
     * Of each object the run writes whose history keeps a field it writes:
     * those fields, the lines that already hold their values, and whether
     * the user may delete them; and of each whose feed holds a value of one,
     * the posts that do (`feed`). Absent when no object keeps any.
     */
    history?: MaskingHistoryObject[];
    /**
     * The encrypted fields a run that keeps the values first is refused over,
     * the user SandForge connects as reading them masked, and that refusal's
     * words. `unread` says why the org would not say whether it does.
     */
    encryptedNotKept?: { fields: string[]; message: string; unread?: string };
    /**
     * Why a run is refused before it writes when every record it is asked for
     * is one no one may change (`neverChanged`), and what can be done.
     */
    nothingToChange?: { code: string; message: string };
    /** Of the automatic template, the rules the run would mask with, drawn from the org. */
    automatic?: AutomaticMaskingPlan;
    /**
     * The records of objects the run does not mask that are tied to those it
     * does, the tasks, the cases and the emails of a contact: they keep what
     * they hold. Absent when none is.
     */
    tied?: MaskingTiedObject[];
  };
}

/**
 * Before an Anonymize: the first rows of each object a template masks, each
 * masked field as the org holds it and as Apply would write it (validated by
 * dataOpsAnonymizePreviewPayloadSchema). Read-only: nothing is written.
 */
export interface DataOpsAnonymizePreviewRequest extends BaseMessage {
  type: 'dataops:anonymize:preview';
  payload: {
    orgId: string;
    templateId: string;
    /** The objects a run would be asked for ({@link DataOpsAnonymizeRequest}); absent, the template's. */
    objects?: string[];
    /** The filter a run would be given ({@link DataOpsAnonymizeRequest}): the first rows under it. */
    where?: string;
  };
}

/** A masked field's value, as the org holds it or as Apply writes it. */
export type AnonymizePreviewValue = string | number | boolean | null;

/** One object of a preview: the fields its rules mask, and its first rows before and after. */
export interface AnonymizePreviewObject {
  objectApiName: string;
  /** The fields the template masks that the object has, as the org names them. */
  fields: string[];
  /**
   * Present when the object holds rows and its rules mask no field of it,
   * every one hidden or absent: Apply is refused for it, and masks nothing.
   */
  notCovered?: true;
  /**
   * Present when the object holds rows and the connected user may not edit
   * what Apply writes there: the fields it names, or the object itself when
   * `deniedFields` is empty. Apply is refused for it (`CRUD_FLS_DENIED`), and
   * masks nothing.
   */
  writeDenied?: { deniedFields: string[] };
  /**
   * How each of them is masked, by field: the template's method, or, on the
   * fields of a person account the template does not name, the method a
   * contact's rule or an erasure gives it.
   */
  methods?: Record<string, string>;
  /**
   * Its first rows in Id order — those a run masks first — each masked field
   * as it is and as Apply writes it. An empty field stays empty: Apply writes
   * nothing into it.
   */
  rows: Array<{
    id: string;
    before: Record<string, AnonymizePreviewValue>;
    after: Record<string, AnonymizePreviewValue>;
  }>;
  /** What the org said when it would not describe or read the object. */
  error?: string;
}

/** What a template would write over the first rows of each object it masks. */
export interface DataOpsAnonymizePreviewResponse extends BaseMessage {
  type: 'dataops:anonymize:preview:response';
  payload: {
    templateId: string;
    objects: AnonymizePreviewObject[];
    /**
     * The fields the template's rules name that their object's describe does
     * not list — the org has none, or field-level security hides them from
     * the connected user — on the objects that hold a row: Apply is refused
     * for them, as it is for an object marked `notCovered`, and masks nothing.
     */
    fieldsNotFound: Array<{ objectApiName: string; fieldApiName: string }>;
    /** Of the automatic template, the rules drawn from the org that the preview applied. */
    automatic?: AutomaticMaskingPlan;
  };
}

/** PII detection pre-check */
export interface PIIScanRequest extends BaseMessage {
  type: 'precheck:pii-scan';
  payload: { orgId: string; objectNames: string[] };
}

/** Response from PII detection scan with detected fields per object */
export interface PIIScanResponse extends BaseMessage {
  type: 'precheck:pii-scan:response';
  payload: {
    success: boolean;
    results?: Array<{
      objectName: string;
      piiFields: Array<{
        fieldName: string;
        piiType: string;
        confidence: number;
        /** How the org classifies it in Setup, when that designates it as personal. */
        classification?: OrgFieldClassification;
      }>;
      /** The org did not say how it classifies the object's fields: those it alone classifies are not listed. */
      classificationUnread?: true;
    }>;
    error?: string;
  };
}

// ─── DataOps operation messages ──────────────────────────────────────────────

/**
 * A DataOps act that writes records the org already holds, as the org's
 * automation is read for it: a masking updates them, a restore of a backup
 * brings back from the recycle bin what was deleted since and writes the
 * backup's values back, a cleanup deletes them. Each fires what the org runs
 * on that write, as a Forge run's inserts fire what it runs on insert. These
 * three are those a page asks the read of (`dataops:automation`).
 */
export type DataOpsPageAct = 'masking' | 'restore' | 'cleanup';

/**
 * Every DataOps act whose automation is read: the page's three, and an
 * emptying (`empty`), which deletes as a cleanup does, and its undo
 * (`emptyUndo`), which brings records back from the recycle bin and gives the
 * orders the emptying set back to Draft their status back. Each is named by its own words in what it says and refuses: an
 * emptying was told what "this cleanup" fires, an act nobody asked for.
 */
export type DataOpsAct = DataOpsPageAct | 'empty' | 'emptyUndo';

/**
 * What a DataOps write carries of the question put before it, as the panel
 * and the command line answer it: the automation that fires accepted
 * (`--accept-automation`, the panel's confirmation once it listed it), the
 * emails the org delivers accepted (`--accept-emails`, the panel's box), and
 * the mute asked for (`--mute-automation`, the panel's box). Absent, none of
 * them: a write that fires something, or whose emails the org delivers, is
 * refused before anything is written. Of a masking, whether it goes on beside
 * another one of the org under way in another window or on a command line
 * (`--accept-other-masking`, the panel's box).
 */
export interface DataOpsWriteAccord {
  acceptAutomation?: boolean;
  acceptEmails?: boolean;
  muteAutomation?: boolean;
  acceptOtherMasking?: boolean;
}

/** A masking of the same org under way in another window or on a command line of this machine. */
export interface DataOpsOtherMasking {
  /** The run, by the id its snapshot and its entry of the audit trail are named after. */
  runId: string;
  startedAt: string;
  /** The process that writes it. */
  pid: number;
  /** Which of the two runs it: a VS Code window, or a command line. */
  side?: 'extension' | 'terminal';
}

/**
 * Where a DataOps write was asked from: the DataOps page marks its masking,
 * restore and cleanup, and the read of what fires it lists before them
 * (`fromPage`, as a rewind's page marks its own). The command line sends the
 * same requests, and their refusals named its flags: told to add
 * `--mute-automation` and `--accept-emails`, the page had neither. Marked,
 * they name the page's confirmation and its boxes.
 */
export interface DataOpsAskedFrom {
  fromPage?: true;
}

/** The records of one object a DataOps act writes. */
export interface DataOpsAutomationObject {
  objectApiName: string;
  records: number;
  /** Of a delete, whether these are written over instead: records whose texts name the person erased. */
  writesOver?: boolean;
}

/**
 * What the org runs as a DataOps act writes the records of these objects,
 * read before the act's question (validated by dataOpsAutomationPayloadSchema):
 * read only, its mute planned when asked, nothing assigned. The act reads it
 * again before its first write.
 */
export interface DataOpsAutomationRequest extends BaseMessage {
  type: 'dataops:automation';
  payload: {
    orgId: string;
    act: DataOpsPageAct;
    objects: DataOpsAutomationObject[];
    /** A subject erasure's, which writes as a masking or a cleanup and is named so. */
    erasure?: boolean;
  } & DataOpsWriteAccord &
    DataOpsAskedFrom;
}

/** Why a DataOps act would be refused before it writes, with its code. */
export interface DataOpsAutomationRefusal {
  code: string;
  message: string;
}

/**
 * What a DataOps act would run into: what fires as it writes, step by step,
 * the emails that sends against what the org has left today, whether the org
 * delivers them, what a mute asked for would assign, and why the act would
 * be refused as it was asked.
 */
export interface DataOpsAutomationAnswer {
  act: DataOpsAct;
  /** The objects it writes records of, those with none left out. */
  objects: DataOpsAutomationObject[];
  /** What each step of the act writes, as what fires is read on it. */
  steps: ForgeRemovalSteps;
  /** What the org runs on them; absent when it could not be read, and `automationUnread` says why. */
  automation?: ForgeTargetAutomation;
  automationUnread?: string;
  /** What the command line says of it, as a dry run prints it. */
  lines: string[];
  /** The emails the act makes the org send, per daily limit, against what it has left today. */
  emails: CheckpointEmails[];
  /** Why some emails were not counted: what sends them was not read. */
  emailsUncounted?: string;
  /** What may send, and whether the org delivers it; absent when nothing that still runs sends. */
  deliverability?: RunDeliverability;
  /** Whether the act needs its emails accepted: the org delivers them, or would not say. */
  emailsAsk: boolean;
  /** Of a masking, those of the org under way in other windows and command lines, the first begun first. */
  otherMaskings?: DataOpsOtherMasking[];
  /** Why the act would be refused as asked, the first one stopping it; empty when it may go. */
  refusals: DataOpsAutomationRefusal[];
  /** Asked to mute: what a real act's mute would assign, silence and leave running. */
  mutedAutomation?: MutedAutomation;
  mutePlan?: MutePlan;
}

/** What `dataops:automation` answers. */
export interface DataOpsAutomationResponse extends BaseMessage {
  type: 'dataops:automation:response';
  payload: DataOpsAutomationAnswer;
}

/** Request to roll back a previous data operation (validated by dataOpsRollbackPayloadSchema). */
export interface DataOpsRollbackRequest extends BaseMessage {
  type: 'dataops:rollback';
  payload: {
    orgId: string;
    operationId: string;
    /**
     * Write every row of the backup back. Absent, a restore reads the org's
     * values first and writes only the rows where one differs.
     */
    rewriteAll?: boolean;
    /**
     * Of a Sync run's backup, restore the records changed or deleted since
     * the run too. Absent, they are left as they are, as removing the run in
     * Sync leaves them. Of a masking's, those someone changed while it was
     * writing, which are left as they are too.
     */
    includeChanged?: boolean;
    /**
     * Of a set of slices `operationId` names, the slices to restore, by
     * index. Absent, every slice not restored yet, or every slice with
     * `rewriteAll`.
     */
    slices?: number[];
    /**
     * Restore a copy kept before a subject erasure of DataOps all the same,
     * bringing the person back. Absent, such a restore is refused
     * (`RESTORE_PREDATES_ERASURE`) before anything is written.
     */
    acceptErased?: boolean;
    /**
     * The Bulk API jobs a refusal named (`DataOpsErrorResponse.unreadJobs`) that the
     * person says have ended. Kept on this machine, where every act that
     * waits for them then takes it. One the org answers for is read all the
     * same, and none is taken for ended before it is priced to have.
     */
    acceptUnreadJobs?: string[];
    /**
     * With {@link acceptErased}, when the last erasure of the list accepted
     * ended (`BackupSummary.erasedSince.at`): the restore is refused, under
     * the same code, once one ended after it. Absent, every erasure ended by
     * the time it starts is accepted, as a command line's flag says.
     */
    erasedShownAt?: string;
  } & DataOpsWriteAccord &
    DataOpsAskedFrom;
}

/** Request to anonymize data with a masking template (validated by dataOpsAnonymizePayloadSchema). */
export interface DataOpsAnonymizeRequest extends BaseMessage {
  type: 'dataops:anonymize';
  payload: {
    orgId: string;
    templateId: string;
    objects?: string[];
    /**
     * The checkpoint to resume from, as the coverage answer names it
     * ({@link DataOpsAnonymizeCoverageResponse}): the run masks only what that
     * run left. Absent, the run masks every row.
     */
    resumeFrom?: string;
    /**
     * A SOQL condition, without its `WHERE`, the rows of the one object in
     * `objects` are held to: the run counts, reads and masks those alone.
     * Absent, every row of each object.
     */
    where?: string;
    /**
     * Take a snapshot of the rows the run masks, their masked fields as they
     * are, once the guard let the run go and before its first write: a restore
     * of it puts their values back. The run writes nothing unless the snapshot
     * holds every row it counted. Not given with `resumeFrom`: the run resumed
     * already wrote over some of those rows.
     */
    snapshot?: boolean;
    /**
     * Mask in slices of as many rows as a snapshot holds, each backed up just
     * before it is masked: an object past what one snapshot holds is masked
     * with a way back. A resume of a set carries on its slices.
     */
    slices?: boolean;
    /** The most requests the run sends: it stops between two slices before it would send more. */
    maxRequests?: number;
    /**
     * Give up the set of slices of this template left open on the org, or the
     * run of whole objects that stopped short: nothing more is masked, no
     * resume carries it on, and its snapshots stay, as a restore reads them,
     * until they expire. With `objects` and `where`, the run given them; the
     * one that stopped, when none is named and no other did.
     */
    abandon?: boolean;
    /** With `abandon`, the masking given up, as {@link MaskingWaiting.id} or its set names it. */
    abandonRun?: string;
    /**
     * Delete, as the run goes, the lines of field history of the fields it
     * masks for the records it masks, and the posts of their feed that hold a
     * value of them: for good. Refused before anything is written
     * (`HISTORY_NOT_DELETABLE`) where the user may not delete them.
     */
    purgeHistory?: boolean;
    /**
     * With `purgeHistory`, delete the posts people commented on too, their
     * comments with them. Without it those are kept, and counted.
     */
    purgeCommentedPosts?: boolean;
    /**
     * The objects masked although the org does not say how it classifies their
     * fields, by API name: a field its admin alone classified keeps its value
     * there. Without them a masking of what is recognized as personal is
     * refused (`CLASSIFICATION_UNREAD`), or asked of the user in the window.
     */
    acceptUnreadClassification?: string[];
  } & DataOpsWriteAccord &
    DataOpsAskedFrom;
}

/** Response after a successful backup of the selected objects. */
export interface DataOpsBackupResponse extends BaseMessage {
  type: 'dataops:backup:response';
  payload: {
    operationId: string;
    status: string;
    objects: BackupObjectHeld[];
    totalRecords: number;
    /** Some object holds more rows than the backup read: see {@link BackupSummary.partial}. */
    partial?: boolean;
    timestamp: string;
    /** The set the backup took in slices, when it was asked to. */
    slices?: SliceSetResult;
    /** Whether the user the backup read the org as held View All Data: see {@link BackupSummary.readAs}. */
    readAs?: ReadAs;
  };
}

/** Response after a successful rollback of a previous data operation. */
export interface DataOpsRollbackResponse extends BaseMessage {
  type: 'dataops:rollback:response';
  payload: {
    operationId: string;
    status: string;
    message: string;
    /** Rows written back that the org held once read again. */
    totalRestored: number;
    /**
     * Records deleted since the backup that the restore brought back from the
     * recycle bin. One that came back as the backup holds it was not written,
     * and is in `totalUnchanged` too; one written over is in `totalRestored`
     * too. One that came back along with its parent counts when the backup
     * holds it, in a slice the restore left out too: `slices` does not name
     * that one.
     */
    totalBroughtBack?: number;
    /**
     * `totalBroughtBack` is the least there were: the restore was stopped, or
     * a read refused, before it could look for them all. Absent otherwise.
     */
    broughtBackAtLeast?: true;
    /** Rows the org refused. */
    totalFailed?: number;
    /**
     * Rows the org already held with the backup's values, which the restore
     * read and did not write. Zero when it was asked to write every row back.
     */
    totalUnchanged?: number;
    /** The restore was asked to write every row back, without comparing. */
    rewriteAll?: boolean;
    /** Why the org refused rows, per object, a few of them, each by its record's Id. */
    errors: Array<{ objectApiName: string; message: string; id?: string }>;
    /**
     * Values of the backup the org no longer takes — an email address of its
     * own sample data, a picklist value deactivated since —: `total` records
     * keep what they hold in that field, their other fields put back and
     * counted in `totalRestored`, but for the `nothingElse` of them that had
     * no other to put back, counted nowhere else. Per field and reason, with
     * the records' Ids. The restore is partial. Absent when it took them all.
     *
     * Those the restore did not send are among them, `leftOut` saying why: a
     * field its user may not write, or the org no longer has, that holds
     * another value than the backup's once all the rest is back. Their records
     * are counted in `totalRestored`, or in `totalUnchanged`.
     */
    valuesRefused?: { total: number; nothingElse?: number; fields: ValueRefused[] };
    /** Every row it refused, by object and by reason. Absent when it refused none. */
    refusals?: RefusedRows[];
    /**
     * Of the rows counted in `totalFailed`, those the org refused nothing of:
     * someone changed them while the call that puts them back waited to go
     * again, and they were left as they are. Absent when there was none.
     */
    changedMeanwhile?: number;
    /** The first Ids of those. */
    changedMeanwhileIds?: string[];
    /** The restore was asked to include the records changed since the run, or as the masking wrote. */
    includeChanged?: boolean;
    /** What the restore's mute assigned, kept quiet and left running, when it was asked to mute. */
    mutedAutomation?: MutedAutomation;
    /**
     * Of a Sync run's backup, the records changed or deleted since the run —
     * modified after its last write, by a person while it was still writing,
     * or in the recycle bin — which the
     * restore left as they are, as removing the run in Sync does, per object.
     * `runNotKept` when the run is no longer kept on this machine: when it
     * last wrote is unknown, and every record read as changed since.
     * Absent when none was left.
     */
    keptChanged?: {
      total: number;
      objects: Array<{ objectApiName: string; count: number }>;
      runNotKept?: true;
      /**
       * Of a masking's snapshot or set, whose restore writes over any other
       * change: those someone changed while the masking waited for the
       * connection to come back, which it had said it left as they were.
       */
      whileMasking?: true;
      /** The ids of those, up to 2,000 of them. */
      recordIds?: string[];
    };
    /**
     * Rows the restore wrote and the org said it saved that it holds
     * otherwise once read again by Id — a before-save Flow, an Apex trigger or
     * a workflow field update set them again —, per object, with the fields
     * that differ: names and counts, never a value. Not counted in
     * `totalRestored`; the restore is partial. Absent when it held every row.
     */
    notHeld?: {
      total: number;
      objects: Array<{ objectApiName: string; count: number; fields: string[] }>;
    };
    /**
     * Rows it wrote a value back in an encrypted field of, which its user
     * reads masked, without View Encrypted Data: written, counted in
     * `totalRestored`, and never read back, per object with those fields.
     * `encryptedUnread` when the org would not say whether the user reads
     * them in clear. Absent when none, which is not an error either way.
     */
    notReadBack?: {
      total: number;
      objects: Array<{ objectApiName: string; count: number; fields: string[] }>;
      encryptedUnread?: string;
    };
    /**
     * The backup held only part of some object — it stopped at the cap, its
     * read failed, or its file is no longer all there — and the restore left
     * the rest of that object as it is; `shortfall` and `message` name each one.
     */
    partial?: boolean;
    /** Of a partial backup, each object it held only part of, how much of it, and why. */
    shortfall?: RestoreShortObject[];
    /** A cancel stopped the restore between two batches: what it restored before is counted. */
    cancelled?: boolean;
    /** What the duplicate rules wrote during it; absent when it put back no record of an object that has one. */
    duplicates?: MaskingDuplicatesWritten;
    /**
     * Of a set of slices, each slice the restore reached: what it wrote
     * back, what the org refused, what it held already, and how many of
     * these it had first to bring back from the recycle bin, absent when none;
     * `skipped` for one restored before, which it did not write again.
     */
    slices?: Array<{
      index: number;
      objectApiName: string;
      restored: number;
      failed: number;
      unchanged: number;
      broughtBack?: number;
      /** Records left short of a value the org no longer takes; absent when none. */
      valuesRefused?: number;
      skipped?: true;
    }>;
    /**
     * Of a masking, once all of its backup is back, slice by slice included:
     * whether every record holds its first values again, or those it held last
     * before it was masked (`changedSince`), each read back, and
     * no rewind, undo or replay asks about it any more. False when one holds
     * another value since, or could not be read or written: `maskingCounts`
     * and `message` say which. Absent while a part is still to be put back, or
     * when nothing is kept of such a masking on this machine.
     */
    maskingLifted?: boolean;
    /**
     * Of a masking's snapshot, the records that had changed since it was read
     * when the masking came to them: `latest` hold the values they held then,
     * the last ones anyone typed, and `unsure` their first ones, as nothing
     * tells whether someone typed the others or the org wrote them; an export
     * of the backup shows those. One that did not get these values back, refused
     * or set again by the org, is in neither. Absent when there are none.
     */
    changedSince?: { latest: number; unsure?: number };
    /** Of a masking not lifted, what still counts as masked, and why when it is known. */
    maskingCounts?: {
      /** The fields, `Object.Field`. */
      fields: string[];
      /**
       * Of them, those the restore left out, as the org lets no one write
       * them now: restoring again changes nothing of them.
       */
      leftOut?: string[];
      /**
       * Of them, those the org refused a value of, in this restore
       * (`valuesRefused`) or as the slices put back before were (`message`):
       * the records named there hold a masked one, the others their first.
       */
      refused?: string[];
      /**
       * Set when records of the slices put back before hold other values now,
       * or could not all be read again: the set written back whole mends it.
       */
      slicesBefore?: true;
      /**
       * Set when what this restore wrote could not all be read back: written
       * back whole once it can be read, it is proven.
       */
      unproven?: true;
      /**
       * The encrypted fields, `Object.Field`, that nothing proves back, as the
       * user reads them masked: it takes View Encrypted Data first.
       */
      readMasked?: string[];
    };
  };
}

/**
 * What the duplicate rules of the org wrote while a masking ran — or a
 * restore, or an erasure in place —, for the records it wrote: read once its
 * last write was in, and kept. A masking writes the same address over every
 * record, and a rule that reports writes a duplicate record set of the
 * records alike.
 */
export interface MaskingDuplicatesWritten {
  /** The objects it masked whose duplicate rules are active, and the rules' names. */
  rules: Array<{ objectApiName: string; rules: string[] }>;
  /** Duplicate record sets created during the run that hold an item naming a record it masked. */
  sets: number;
  /** Items created during the run in such a set: the masked records', and those they match. */
  items: number;
  /** More items were created during the run than one read takes: the counts are at least these. */
  atLeast?: true;
  /** Why it could not be read; the counts are then 0. */
  unread?: string;
  /** The requests it took: the org's clock before the first write, the items, then their sets. */
  requests?: number;
  /** How long it waited after the last write for the rules' reports to land, in milliseconds. */
  waitedMs?: number;
}

/**
 * Response when an anonymization run ends, whatever it masked; a run that
 * fails on an error ends on `dataops:error` instead, with the same counts.
 */
export interface DataOpsAnonymizeResponse extends BaseMessage {
  type: 'dataops:anonymize:response';
  payload: {
    templateId: string;
    /**
     * What the run anonymized by default: `everything` for the automatic
     * template, the fields of its objects SandForge recognizes as personal;
     * `standard` for a template's own rules. Absent from a run before the setting.
     */
    anonymizationMode?: RunAnonymizationMode;
    /** Of the automatic template, the rules the run masked with. */
    automatic?: AutomaticMaskingPlan;
    /**
     * The records of objects it did not mask that are tied to those it did,
     * counted before it wrote: they keep what they hold. Absent when none is.
     */
    tied?: MaskingTiedObject[];
    /**
     * Of a resume of the automatic template, the fields personal in the org
     * since the run it carries on began, each `Object.Field`: it left them as
     * they were. Absent when there are none.
     */
    recognizedSince?: string[];
    /** Why those fields could not be told: the org would not read one of its objects. */
    recognizedSinceUnread?: string;
    status: string;
    recordsProcessed: number;
    /**
     * Records not updated though sent: those the org refused, which still hold
     * their original values, and those of {@link recordsChangedMeanwhile}.
     */
    recordsFailed: number;
    /**
     * Of those, the records left as someone changed them while their update
     * waited to go again: the org refused none of them, and a resume masks
     * what was typed. Absent when there are none.
     */
    recordsChangedMeanwhile?: number;
    /**
     * Records still holding their original values: the ones the org refused,
     * the ones a cancel or the API limit kept the run from reaching, and those
     * left for want of a copy. Those masked in part are among them, as they
     * hold some: {@link maskedInPart} says how many, and which.
     */
    recordsNotMasked: number;
    /**
     * Of those, by object, the records masked in part, with the fields that
     * keep what they held: the org took no other value there. No resume masks
     * them again. Absent when there are none.
     */
    maskedInPart?: MaskedInPart[];
    /**
     * Of those, the records left as they are because the snapshot of the run
     * holds no copy of them, most often created since it was read: no restore
     * could give their values back. A new run masks them. Absent when none.
     */
    recordsNotInSnapshot?: number;
    /**
     * Of `recordsProcessed`, the records that held nothing to mask: read, and
     * not written. Absent when none did, those `alreadyMasked` counts apart,
     * and the copies of events, which Salesforce writes (`objects[].copies`).
     */
    recordsNothingToMask?: number;
    /**
     * Set when the store took no more as the run ended: what it left as it was
     * could not be kept with its snapshot, whose verification says incomplete.
     * The run ends partial for it, even with every record masked.
     */
    leftNotKept?: true;
    /**
     * The objects in which the run could not check whether records were created
     * while it was under way: the org refused that read, or dates no record of
     * them. Any that were keep their values, and the run ends partial for it. A
     * run in slices says them in `slices`.
     */
    lateNotCounted?: string[];
    /**
     * The objects in which the run could not tell whom its texts are about:
     * the org refused to give the contact of a case, or, of a run carried on
     * once its accounts were masked, the names those had were not kept. Names
     * may stay in those texts, and the run ends partial for it, even with
     * every record masked.
     */
    namesNotRead?: string[];
    /**
     * The objects whose names the run masked: a record that pointed at one of
     * theirs and points at another since keeps both names, in its field
     * history and its feed, which neither the run nor its verification reads.
     * Absent when it masked no name.
     */
    namesElsewhere?: string[];
    /**
     * The activities the run masked, Task or Event: where Setup tracks their
     * history, `ActivityFieldHistory` keeps the values from before, which
     * neither the run nor its verification reads. Absent when it masked none.
     */
    activitiesElsewhere?: string[];
    /**
     * The objects it masked that the org does not follow in the feed now: the
     * posts made of their changes while it did, if any, were not read, and
     * still say the values from before. With the feed tracking of the object
     * turned on, a verification counts them. Absent when it follows each.
     */
    feedsNotFollowed?: string[];
    /**
     * Of a resume that read back by Id the rows of the call the run it carries
     * on stopped during, those that already held what the call had sent:
     * counted done, and not written again. Absent when it read none back.
     */
    alreadyMasked?: number;
    /**
     * Per object, the records it held when the run counted them, those done
     * with (masked, or holding nothing to mask), those refused, and those still
     * holding their original values; of a resume that read rows back, those
     * that already held what the call had sent; of a run that keeps the values
     * first, those left because its snapshot holds no copy of them, with the
     * Ids of the first 2,000; of a run that keeps none, those created while it
     * was under way, too late for it to mask them, named the same way; and, of
     * those left so, how many the user the run writes as created, absent when
     * the org did not say.
     */
    objects: Array<{
      objectApiName: string;
      total: number;
      processed: number;
      failed: number;
      notMasked: number;
      /** Of those done with, how many held nothing to mask, or are copies of events. Absent when none. */
      nothingToMask?: number;
      /** Of an event, those of them that are copies in invitees' calendars, which Salesforce writes with the event. */
      copies?: number;
      /**
       * Of those not masked, the copies that hold, or may hold, what they
       * held: Salesforce did not write them, their event left out by the
       * filter or refused. Of a resume, those the runs before it could not
       * tell masked are among them.
       */
      copiesLeft?: number;
      /** Their Ids, the first 2,000. */
      copiesLeftIds?: string[];
      /** Of them, those the run could not read again once the events were written. */
      copiesNotRead?: number;
      alreadyMasked?: number;
      notInSnapshot?: number;
      notInSnapshotIds?: string[];
      /**
       * Those the snapshot of the run holds that had left the org, or its
       * filter, when it read what to mask: not masked, and in none of the
       * counts above but `total`. Absent when there are none.
       */
      leftSince?: number;
      /**
       * Those masked that held something else than the snapshot when the run
       * came to them: someone had changed them since it was read. The values
       * they held last are kept with the snapshot, and a restore gives those
       * back. Those the runs it resumes found are not among them. Absent when
       * there are none.
       */
      changedSince?: number;
      /** Their Ids, the first 2,000. */
      changedSinceIds?: string[];
      /**
       * Those that held something else in some fields, and nothing tells
       * whether someone typed it or a masking put it there, itself or through
       * what the org runs: kept with the snapshot too, whose restore gives
       * those fields their first values back. A record can be among those
       * above for its other fields. Absent when there are none.
       */
      changedUnsure?: number;
      createdDuring?: number;
      createdDuringIds?: string[];
      createdByRunUser?: number;
      /**
       * Per field, the records masked whose text was cut to the length the field
       * takes, its end left out: a made-up address or number can be longer than
       * the one it replaces. Absent when none was.
       */
      textsCut?: Record<string, number>;
      /**
       * The phone and email fields the org refused as the template writes
       * them, and, of the records masked all the same, how many hold a number
       * or an address kept for fiction there instead, and how many nothing.
       * Absent when it refused none.
       */
      contactPoints?: Array<{
        field: string;
        kind: 'email' | 'phone';
        otherForm: number;
        emptied: number;
      }>;
      /** The Ids of those records, the first 2,000 of each. */
      contactPointIds?: { otherForm: string[]; emptied: string[] };
      /**
       * The fields that do not hold what their rule writes, the org not taking
       * it, and what the records hold there instead. Absent when there is none.
       */
      values?: MaskedValueInstead[];
      /**
       * Of `notMasked`, the records masked but for a field of `values` that
       * keeps what it held, and the Ids of the first 2,000. No resume masks
       * them again. Absent when there are none.
       */
      keepAValue?: number;
      keepAValueIds?: string[];
      /** The Ids of the records refused, the first 2,000. */
      failedIds?: string[];
      /** Of those refused, the ones a resume would have refused again, for what they were refused for. */
      failedToStay?: number;
      /**
       * Of `notMasked`, those Salesforce lets no one change: the emails sent or
       * received, which were not sent, and those refused for it, which are among
       * `failed`. No resume masks them. Absent when there are none.
       */
      neverChanged?: number;
      /**
       * Of `failed`, the records of another object the org refused any change
       * of, whatever the values: no resume tries them again. It says nothing of
       * the others of their object. Absent when there are none.
       */
      notAllowed?: ChangeNotAllowed;
      /**
       * Of `notMasked`, the records a text of which the run redacted, in a call
       * of its own, before the org refused their other values or gave no
       * answer: they hold that text masked, the rest as it was. The Ids are
       * those of the first 2,000. Absent when there are none.
       */
      textsAlone?: { records: number; ids: string[] };
      /**
       * Of those refused, the ones that may be masked all the same, and the
       * Ids of the first 2,000: the answer to their update was lost, and they
       * were changed in the org before it could go again. Absent when none.
       */
      mayBeMasked?: number;
      mayBeMaskedIds?: string[];
      /**
       * Of `failed`, the ones the org did not refuse: someone changed them
       * while their update waited to go again, and they were left so. The Ids
       * are those of the first 2,000. Absent when there are none.
       */
      changedMeanwhile?: number;
      changedMeanwhileIds?: string[];
    }>;
    message: string;
    /** Why the org refused them, per object: the first ten, as it worded them. */
    errors: Array<{ objectApiName: string; message: string }>;
    /** Every record it refused, by object and by reason. Absent when it refused none. */
    refusals?: RefusedRows[];
    /**
     * Set when the run left the org as it was, the runs it carries on
     * included: there is no value to restore and nothing to verify.
     */
    wroteNothing?: true;
    /** Present when a cancel stopped the run before every record was masked. */
    cancelled?: true;
    /**
     * Present when the run stopped, before every record was masked or before it
     * looked for those created meanwhile, because the org had used nearly all of
     * its daily API requests.
     */
    stoppedAtApiLimit?: true;
    /**
     * The snapshot the run took before it wrote, when it was asked to: the
     * backup a restore names, and the rows it holds.
     */
    snapshot?: { operationId: string; totalRecords: number };
    /**
     * What a verification of the run reads: its snapshot, its set of slices,
     * or, of a resume, the snapshot of the run it carries on; null when no
     * value was kept, and nothing can verify it. Absent of an answer that gave
     * a run up.
     */
    valuesKeptIn?: string | null;
    /** What the run's mute assigned, kept quiet and left running, when it was asked to mute. */
    mutedAutomation?: MutedAutomation;
    /** What the duplicate rules wrote during it; absent when no object it masked has one. */
    duplicates?: MaskingDuplicatesWritten;
    /** Of a run in slices, its set: each slice, the rows created late, the requests sent. */
    slices?: SliceSetResult;
    /** Present when the request gave up the set of slices it names, and masked nothing. */
    abandoned?: true;
    /** Of a masking given up, the records of the call it stopped during, which got no answer. */
    unanswered?: MaskingUnanswered;
    /**
     * The other maskings of the org that stopped before their end and still
     * wait, the last to stop first. Absent when none does.
     */
    waiting?: MaskingWaiting[];
    /**
     * The maskings that had stopped before their end and that this run gave up,
     * having masked every record they left, with the same rules.
     */
    covered?: MaskingWaiting[];
    /**
     * What it did with the field history and the feed of what it masked; or,
     * not asked to delete them, the posts of the feed that still hold a value
     * of it. Absent when there is nothing to say.
     */
    history?: MaskingHistoryRun;
  };
}

/**
 * Which fields of a few objects hold personal data: the pre-flight PII
 * detector, confirmed on a bounded sample (validated by
 * dataOpsPiiInventoryPayloadSchema). Reads only.
 */
export interface DataOpsPiiInventoryRequest extends BaseMessage {
  type: 'dataops:pii-inventory';
  payload: { orgId: string; objects: string[] };
}

/** Result of `dataops:pii-inventory`: counts per field, never a value. */
export interface DataOpsPiiInventoryResponse extends BaseMessage {
  type: 'dataops:pii-inventory:response';
  payload: PiiInventoryResult;
}

/**
 * Find the records of a few objects that hold one person's address, name or
 * number (validated by dataOpsSubjectSearchPayloadSchema). Counted first, then
 * listed up to a bound. A search opens a request in the local log, or adds to
 * the one it names.
 */
export interface DataOpsSubjectSearchRequest extends BaseMessage {
  type: 'dataops:dsr:search';
  payload: SubjectIdentifiers & { orgId: string; objects: string[]; requestId?: string };
}

/** Result of `dataops:dsr:search`. */
export interface DataOpsSubjectSearchResponse extends BaseMessage {
  type: 'dataops:dsr:search:response';
  payload: SubjectSearchResult;
}

/**
 * Save every field of the records a request found to a JSON file the user
 * picks. The host reads, asks where, and writes: the records never cross the
 * bridge.
 */
export interface DataOpsSubjectExportRequest extends BaseMessage {
  type: 'dataops:dsr:export';
  payload: { orgId: string; requestId: string };
}

/** Result of `dataops:dsr:export`: how many records, and whether the file was written. */
export interface DataOpsSubjectExportResponse extends BaseMessage {
  type: 'dataops:dsr:export:response';
  payload: {
    requestId: string;
    records: number;
    saved: { status: 'saved'; path: string } | { status: 'cancelled' } | SaveRefused;
  };
}

/**
 * Erase records a request found: overwrite their personal data with the
 * DataOps anonymizer, or delete them — both through Production Guard, once
 * what the org runs as they are written was read and accepted, as for a
 * masking or a cleanup. A dry run answers what it would do and writes nothing.
 */
export interface DataOpsSubjectEraseRequest extends BaseMessage {
  type: 'dataops:dsr:erase';
  payload: {
    orgId: string;
    requestId: string;
    mode: SubjectEraseMode;
    /** The records to erase, each one the request found. */
    records: Array<{ objectApiName: string; ids: string[] }>;
    dryRun: boolean;
    /**
     * Once it wrote, delete for good what keeps the person: in place, the
     * lines of field history of the fields it overwrites, for the records it
     * overwrites, and the posts of their feed that hold a value of them; and,
     * deleted or in place, the lines and the posts of the records that point,
     * or pointed, at the person, which name them.
     */
    purgeHistory?: boolean;
    /** With `purgeHistory`, delete the posts people commented on too, their comments with them. */
    purgeCommentedPosts?: boolean;
    /**
     * Of a delete, take the person out of the texts of the records that stay,
     * before theirs go: an erasure in place always does.
     */
    replaceTexts?: boolean;
  } & DataOpsWriteAccord;
}

/** Result of `dataops:dsr:erase`: the plan of a dry run, or what the run did. */
export interface DataOpsSubjectEraseResponse extends BaseMessage {
  type: 'dataops:dsr:erase:response';
  payload: {
    requestId: string;
    mode: SubjectEraseMode;
    dryRun: boolean;
    plan: RemovalPlanObject[];
    /**
     * A dry run's: the records the erasure writes itself, per object, not
     * those the org deletes along with them (`plan[].related`), whose
     * automation the platform does not run — what its confirmation reads
     * what fires on, as the erasure reads it before its first write.
     */
    written?: DataOpsAutomationObject[];
    /**
     * What the texts of the person's records, and of those that hang from
     * them, say of the person: what a dry run would take out and what it
     * would leave; of a run, what it did. Absent when none names them.
     */
    texts?: SubjectTexts;
    /** Absent on a dry run. Of the person's own records: those written for their texts alone are `texts.wrote`. */
    outcome?: RemovalOutcome;
    /** What the erasure's mute assigned, kept quiet and left running, when it was asked to mute. */
    mutedAutomation?: MutedAutomation;
    /**
     * An erasure in place's: what the duplicate rules wrote during it; absent
     * when it overwrote no record of an object that has one.
     */
    duplicates?: MaskingDuplicatesWritten;
    /**
     * A dry run's: what field history, and the feed, keep of the fields an
     * erasure in place overwrites, for the person's records; and what those of
     * other records say of the person (`elsewhere`). Absent when none keeps any.
     */
    history?: MaskingHistoryObject[];
    /** What it did with them once it wrote, or what it left of the posts, and on other records. */
    historyRun?: MaskingHistoryRun;
  };
}

/** The local log of subject requests, newest first. */
export interface DataOpsSubjectLogRequest extends BaseMessage {
  type: 'dataops:dsr:log';
}

/** Result of `dataops:dsr:log`. */
export interface DataOpsSubjectLogResponse extends BaseMessage {
  type: 'dataops:dsr:log:response';
  payload: { entries: SubjectRequestLogEntry[] };
}

/**
 * Count, for a few objects, the records a cleanup would look at: not modified
 * for `staleDays`, orphans of a lookup the business relies on, repeated values
 * of a key, and how filled each field is (validated by
 * dataOpsCleanupScanPayloadSchema). Reads only.
 */
export interface DataOpsCleanupScanRequest extends BaseMessage {
  type: 'dataops:cleanup:scan';
  payload: { orgId: string; objects: DataQualityScanTarget[]; staleDays: number };
}

/** Result of `dataops:cleanup:scan`. */
export interface DataOpsCleanupScanResponse extends BaseMessage {
  type: 'dataops:cleanup:scan:response';
  payload: CleanupScanResult;
}

/** Save the records a recommendation names to a JSON file the user picks. */
export interface DataOpsCleanupExportRequest extends BaseMessage {
  type: 'dataops:cleanup:export';
  payload: {
    orgId: string;
    objectApiName: string;
    recommendation: CleanupRecommendation;
    /** The `next` of the export before this one, to save the records past it. */
    after?: { skip: number; id?: string; modified?: string };
  };
}

/** Result of `dataops:cleanup:export`. */
export interface DataOpsCleanupExportResponse extends BaseMessage {
  type: 'dataops:cleanup:export:response';
  payload: {
    objectApiName: string;
    records: number;
    /** More records are recommended than one export reads. */
    truncated: boolean;
    /** The records the exports of this recommendation took so far, this one's included. */
    exported: number;
    /** The records the recommendation names, all told. */
    recommended: number;
    /** Where the next export carries on, when there are more: the page sends it back as `after`. */
    next?: { skip: number; id?: string; modified?: string };
    saved: { status: 'saved'; path: string } | { status: 'cancelled' } | SaveRefused;
  };
}

/**
 * Delete the records a recommendation names, through Production Guard. A dry
 * run answers how many it would delete and what the org would delete along
 * with them, and deletes nothing.
 */
export interface DataOpsCleanupDeleteRequest extends BaseMessage {
  type: 'dataops:cleanup:delete';
  payload: {
    orgId: string;
    objectApiName: string;
    recommendation: CleanupRecommendation;
    dryRun: boolean;
  } & DataOpsWriteAccord &
    DataOpsAskedFrom;
}

/** Result of `dataops:cleanup:delete`. */
export interface DataOpsCleanupDeleteResponse extends BaseMessage {
  type: 'dataops:cleanup:delete:response';
  payload: {
    objectApiName: string;
    dryRun: boolean;
    plan: RemovalPlanObject;
    /** More records are recommended than one delete reads. */
    truncated: boolean;
    /**
     * A dry run's: the records the delete takes itself, per object, not those
     * the org deletes along with them (`plan.related`), whose automation the
     * platform does not run — what its confirmation reads what fires on, as
     * the delete reads it before its first write.
     */
    written?: DataOpsAutomationObject[];
    /** Absent on a dry run. */
    outcome?: RemovalOutcome;
    /** What the delete's mute assigned, kept quiet and left running, when it was asked to mute. */
    mutedAutomation?: MutedAutomation;
  };
}

/**
 * The objects an emptying would delete the records of, and those it leaves
 * out with why, from the org's global describe alone: nothing is counted.
 */
export interface DataOpsEmptyScopeMessage extends BaseMessage {
  type: 'dataops:empty:scope';
  payload: { orgId: string } & DataOpsEmptyScopeRequest;
}

/** Result of `dataops:empty:scope`. */
export interface DataOpsEmptyScopeResponse extends BaseMessage {
  type: 'dataops:empty:scope:response';
  payload: {
    mode: DataOpsEmptyMode;
    /** The objects emptied, by the names the org gives them. */
    objects: string[];
    leftOut: DataOpsEmptyLeftOut[];
    /** Every object people work in that the user may delete: what a pick is made among. */
    candidates: string[];
    /** The org's tier, as the guard read it: a production org is refused before this answer. */
    tier: DataOpsEmptyTier;
    /** Whether the user may delete for good, as `UserPermissionAccess` says, read live. */
    hardDelete: { permitted: boolean; unread?: string };
  };
}

/**
 * The dry run of an emptying: what it deletes and leaves, what fires, what
 * it costs, what the user does not see, and what the run would be refused
 * for now. Kept under its id for the run to act on; nothing is written.
 */
export interface DataOpsEmptyPreviewRequest extends BaseMessage {
  type: 'dataops:empty:preview';
  payload: {
    orgId: string;
    request: DataOpsEmptyScopeRequest;
    deleteMode: DataOpsEmptyDeleteMode;
    /** What a checkpoint before the run would hold and cost, asked for. */
    checkpointFirst?: boolean;
    /** Delete records no undo would bring back. */
    acceptNoUndo?: boolean;
    /** Empty although people other than the user changed records of these objects in the last hour. */
    acceptPeopleActive?: boolean;
  } & DataOpsWriteAccord &
    DataOpsAskedFrom;
}

/** Result of `dataops:empty:preview`. */
export interface DataOpsEmptyPreviewResponse extends BaseMessage {
  type: 'dataops:empty:preview:response';
  payload: DataOpsEmptyPreviewKept & {
    automation: DataOpsAutomationAnswer;
    /** What the run would meet now, as asked: the first stops it, the others beside it. */
    refusals: DataOpsEmptyRefusal[];
    /** The requests the dry run sent the org, counted as sent: `--json` of the command says them. */
    requestsSent?: number;
  };
}

/**
 * Empty the org as a preview said, or take up the org's last emptying where
 * it stopped (`resumeRunId`). Production Guard is asked; the org's lock is
 * held for the whole run, which is listed in Live Operations.
 */
export interface DataOpsEmptyRunRequest extends BaseMessage {
  type: 'dataops:empty:run';
  payload: {
    orgId: string;
    /** The preview confirmed: the run reads the org again and refuses past what it showed. */
    previewId?: string;
    /** The run to take up, stopped part way. */
    resumeRunId?: string;
    acceptNoUndo?: boolean;
    /**
     * Empty although people other than the user changed records of these
     * objects in the last hour: those the preview named, or, taking up a run,
     * whoever did.
     */
    acceptPeopleActive?: boolean;
    /** Take a checkpoint of what the run deletes before its first delete. */
    checkpointFirst?: boolean;
  } & DataOpsWriteAccord &
    DataOpsAskedFrom;
}

/** Result of `dataops:empty:run`. */
export interface DataOpsEmptyRunResponse extends BaseMessage {
  type: 'dataops:empty:run:response';
  payload: {
    operationId: string;
    result: DataOpsEmptyRunResult;
    /** Its notes for the page to word; the mute's aside, which `mutedAutomation` says. */
    notices: RunNotice[];
  };
}

/** Stop an emptying, a dry run or an undo under way, before its next call or job. */
export interface DataOpsEmptyCancelRequest extends BaseMessage {
  type: 'dataops:empty:cancel';
  payload: { operationId: string };
}

/** Result of `dataops:empty:cancel`: whether something under that id was stopped. */
export interface DataOpsEmptyCancelResponse extends BaseMessage {
  type: 'dataops:empty:cancel:response';
  payload: { operationId: string; cancelled: boolean };
}

/** Bring back from the recycle bin what the org's last emptying deleted. */
export interface DataOpsEmptyUndoRequest extends BaseMessage {
  type: 'dataops:empty:undo';
  payload: {
    orgId: string;
    runId: string;
    /** The jobs a refused undo named (`unreadJobs`), which a person says have ended. */
    acceptUnreadJobs?: string[];
  } & DataOpsWriteAccord &
    DataOpsAskedFrom;
}

/** Result of `dataops:empty:undo`. */
export interface DataOpsEmptyUndoResponse extends BaseMessage {
  type: 'dataops:empty:undo:response';
  payload: {
    operationId: string;
    result: DataOpsEmptyUndoResult;
    /** Its notes for the page to word; the mute's aside, which `mutedAutomation` says. */
    notices: RunNotice[];
  };
}

/** What `dataops:empty:undo` would bring back, and do to the maskings left stopped on the org. Read only. */
export interface DataOpsEmptyUndoPreviewRequest extends BaseMessage {
  type: 'dataops:empty:undo:preview';
  payload: { orgId: string; runId: string };
}

/** Result of `dataops:empty:undo:preview`. */
export interface DataOpsEmptyUndoPreviewResponse extends BaseMessage {
  type: 'dataops:empty:undo:preview:response';
  payload: DataOpsEmptyUndoPreview;
}

/**
 * Error response for dataops backup/rollback/anonymize failures
 * (emitted via sendHandlerError). Dual-channel note: `operation:failed` carries the
 * lifecycle, `dataops:error` settles the in-flight webview mutation — the
 * webview surfaces the error from this channel only (see DataOpsHandler).
 */
export interface DataOpsErrorResponse extends BaseMessage {
  type: 'dataops:error';
  payload: {
    message: string;
    code: string;
    retryable: boolean;
    /** Of a refusal that waiting ends, when the same act may go (`DataOpsEmptyRefusal.retryAt`). */
    retryAt?: string;
    /** Of a restore that waits for Bulk API jobs the org cannot be asked about, those. */
    unreadJobs?: string[];
    /** An erasure refused for several reasons: every one after the first, each under its code. */
    alsoRefused?: DataOpsAutomationRefusal[];
    /** A write that muted and stopped: what its mute assigned, kept quiet and took back. */
    mutedAutomation?: MutedAutomation;
    /** A masking that failed part way, for the page to say in its own language. */
    maskingStopped?: MaskingStopped;
    /** Of `RESTORE_PREDATES_ERASURE`: what DataOps erased since the backup was kept, for the same. */
    erasedSince?: RewindErasedSince;
    /** The restore's list was accepted, and that erasure ended after it was read. */
    afterList?: true;
  };
}
