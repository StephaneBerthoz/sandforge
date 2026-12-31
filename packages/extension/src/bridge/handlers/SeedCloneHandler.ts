import type {
  AuditOutcome,
  AutopilotEdge,
  CloneExecutionResult,
  CloneLookup,
  CloneObjectResult,
  ClonePreviewResult,
  CloneSecondPass,
  ForgeContactPointsReport,
  ForgeTargetAutomation,
  LinkedWithoutField,
  RunCheckpointTaken,
  RunDeliverability,
  UncountedWrites,
} from '@sandforge/shared';
import { BYTES_PER_MB, recordWriteHeaders, guardTierOf, orgDisplayName } from '@sandforge/shared';
import type {
  HandlerDeps,
  DomainHandler,
  InboundRequest,
  OperationFailureContext,
} from './HandlerTypes.js';
import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import {
  buildResponse,
  connectionToldOf,
  sendHandlerError,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  objectsFailureContext,
  robustnessConfigOf,
  bulkManagerOf,
  PRODUCTION_GUARD_MISSING,
} from './HandlerTypes.js';
import {
  validatePayload,
  seedCloneDescribeSourcePayloadSchema,
  seedCloneExecutePayloadSchema,
} from '../validatePayload.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { formatSaveError } from '../../core/common/existingRecordMatch.js';
import { asThePlatformLeft } from '../../core/common/fillWhereLeft.js';
import { OrgClock } from '../../core/common/orgClock.js';
import {
  OwnRecords,
  takenOf,
  type OwnRecordUpdated,
  type SendUpdate,
} from '../../core/common/ownRecords.js';
import { conditionHeaders, type WriteCondition } from '../../core/common/updateUnlessChanged.js';
import {
  limitSplitting,
  splitAllowanceAnswerOf,
  type LimitSplitting,
} from '../../core/common/governorLimit.js';
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import { ChangedBefore } from '../../modules/forge/changedBefore.js';
import { CloneRecordFetcher } from '../../modules/seed/CloneRecordFetcher.js';
import {
  CloneCurrencies,
  currencyReadsOf,
  holdsACurrency,
} from '../../modules/seed/cloneCurrencies.js';
import { currenciesPreviewed } from '../../modules/seed/cloneCurrencyPreview.js';
import { leftEmptyByField } from '../../modules/seed/cloneLeftAtTheStop.js';
import {
  ClonePicklists,
  clonePicklistsLine,
  picklistsPreviewed,
} from '../../modules/seed/clonePicklists.js';
import { ClonePrices, linkPricesLeftOut, meetsAPricebook } from '../../modules/seed/clonePrices.js';
import {
  fieldsReadForTheClone,
  holdsAValueSet,
  objectsToOffer,
  type CloneListedObject,
} from '../../modules/seed/cloneFields.js';
import { keepOrgClock } from '../../modules/sync/clockReadings.js';
import { keepRunUser } from '../../modules/sync/runUser.js';
import { CloneReferenceLinker } from '../../modules/seed/CloneReferenceLinker.js';
import type { DescribeSObjectResultLike } from '../../modules/seed/CloneReferenceLinker.js';
import { CloneDraftStatuses, startsAsDraft } from '../../modules/seed/cloneDraftStatuses.js';
import {
  directRelationsOfTheClone,
  type ClonedDirectRelations,
} from '../../modules/seed/cloneDirectRelations.js';
import {
  addWrittenWithoutFields,
  type WrittenWithoutFields,
} from '../../core/common/refusedFields.js';
import { emailListsLeftOut, relationsOfLists } from '../../modules/seed/cloneEmailRelations.js';
import { insertCopies } from '../../modules/seed/cloneInsert.js';
import { lookupsPreviewed } from '../../modules/seed/cloneLookupsPreview.js';
import {
  CloneParents,
  objectsNamingOthers,
  type CloneRowHeld,
} from '../../modules/seed/cloneParents.js';
import {
  mapCloneRecordTypes,
  mayHoldRowsBack,
  recordTypesRead,
  recordTypesWritten,
  rowsHeldBackByRecordType,
  typesHeldBack,
} from '../../modules/seed/cloneRecordTypes.js';
import {
  holdsPersonAccounts,
  leaveOutForAccountKind,
  personContactsOfTheClone,
} from '../../modules/seed/clonePersonAccounts.js';
import { RefusingRules } from '../../modules/forge/stages/refusingRules.js';
import { RequiredLists } from '../../modules/forge/stages/requiredLists.js';
import { refusalReadsOf } from '../../modules/forge/stages/refusalReads.js';
import { BulkDataWriter } from '../../modules/sync/BulkDataWriter.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { mayHaveWrittenOf } from '../../core/engine/brokenCall.js';
import { writeStops } from '../../core/engine/callLines.js';
import { organizationIdsNowOf } from './organizationIdNow.js';
import { endedByItsFile, endStoppedRun } from './stoppedRunEnd.js';
import type { PendingFkUpdate } from '../../modules/forge/stages/BatchWriter.js';
import { idsTheTargetLacks } from '../../modules/forge/stages/TargetHolds.js';
import { isNeverCopiedWhenPicked } from '../../modules/forge/excludedObjects.js';
import { withArchivedActivities } from '../../modules/dataops/archivedActivities.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import {
  PRICEBOOK_OBJECT,
  exclusiveFieldsToDrop,
  isRequiredLookup,
  isUncopyableObject,
} from '@sandforge/shared';
import {
  EMAIL_RELATION,
  TIED_TO,
  untiedRelations,
  type SettledRelations,
} from '../../core/common/emailRelations.js';
import { EMAIL_TASK_FIELD, isTiedTo, relationsOfEmails } from '../../core/common/emailTasks.js';
import { EmailTaskLinks, type EmailTasksLinked } from '../../core/common/emailTaskLinks.js';
import { FeedPostsOfTheRun, tellOfIn } from '../../core/common/feedPostsOfTheRun.js';
import {
  ACTIVITY_OF_RELATION,
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  CONTACT_FIELD,
  EMAIL_MESSAGE,
  FEED_ITEM,
  OPPORTUNITY_CONTACT_ROLE,
  RowsLeftToThePlatform,
  TASK,
  existingActivityRelations,
  linkedWithoutNote,
  relationsLeftWithoutFields,
  lookupsThePlatformFills,
  rolesMadeAlikeWords,
  rolesThePlatformWrote,
  rowsACopySends,
  waitsForItsTask,
  type PlatformRolesFound,
  type RequiredLookup,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import { relationsOfNoSeries } from '../../core/common/calendarRows.js';
import { directRelationsFell } from '../../core/common/directRelations.js';
import { queryAll, ReadCutShortError } from '../../core/common/soqlQueryHelper.js';
import {
  carriesRecordType,
  findUnavailableRecordTypes,
  parseRecordTypeInfos,
  recordTypeBlockedMessageWithoutMapping,
  type RecordTypeAvailability,
} from '../../core/metadata/recordTypeAvailability.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import { emptyCounts, noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import type { WriteRun } from '../../modules/audit/auditTrail.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import type { SeedRunCreations, SeedRunRecorder } from '../../modules/seed/SeedRunCreations.js';
import { seedWriterCalls, updateKept } from '../../modules/seed/seedRunCalls.js';
import { RUN_CANCELLED, contactPointsAudit } from '../../modules/forge/forgeAudit.js';
import {
  apiBudgetCheckOf,
  apiBudgetRefusal,
  automationReadRequests,
  checkpointPartOf,
  checkpointScopeStop,
  confirmationApiOf,
  confirmationStorageOf,
  countedStorageBytes,
  deliverabilityPartOf,
  emailsOfLimit,
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  readEmailLimits,
  storageCheckOf,
  storageCountedOf,
  storageCountedWords,
  type ApiBudget,
  type DataStorage,
} from '../../modules/forge/ForgeRunGate.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { cloneRequestsEstimate, cloneRuledRequests } from '../../modules/seed/seedStorage.js';
import { duplicateRulesOf } from '../../modules/seed/seedDuplicateRules.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
  runEmailsOf,
} from '../../modules/forge/targetDeliverability.js';
import {
  BEFORE_RUN_DELETED_WORDS,
  type BeforeRunCheckpoints,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import { PIPELINE_SEED_REFUSAL } from './seedPipeline.js';
import {
  SEED_WRITE_DECLINED,
  SeedCheckpointStopped,
  emailsAuditDetails,
  scopeSeedCheckpoint,
  seedImportRunning,
  seedImportWrites,
  settleSeedCheckpoint,
  takeSeedCheckpoint,
  type SeedCheckpointPlanned,
} from './SeedOpsHandler.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import type { FieldInfo } from '../../modules/forge/ForgeExecutor.js';
import { removalOrg } from '../../modules/forge/ForgeRunRemoval.js';
import { datesIn } from '../../modules/forge/movedDates.js';
import { contactPointsOfRun, neutralizeSyncRows } from '../../modules/sync/syncContactPoints.js';
import {
  encryptedUnreadOf,
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
} from '../../modules/sync/encryptedFields.js';
import { targetWriteFieldsOf } from '../../modules/sync/targetWriteFields.js';
import {
  readSeedAutomation,
  seedEmailGate,
  type SeedEmailGate,
  type SeedEmailRefusalFigures,
} from '../../modules/seed/seedAutomation.js';
import { TimeoutManager } from '../../core/engine/TimeoutManager.js';

/** Message types handled by SeedCloneHandler. */
const SEED_CLONE_TYPES = new Set([
  'seed:clone:describe-source',
  'seed:clone:preview',
  'seed:clone:execute',
]);

/** Sample size fetched per object for the clone preview. */
const PREVIEW_SAMPLE_SIZE = 5;

/** Max fields kept per sample record in the preview payload (bounds postMessage size). */
const PREVIEW_SAMPLE_MAX_FIELDS = 10;

/**
 * Sentinel used for `recordCount` in describe-source responses: counting every
 * object on the source org would cost one COUNT() round-trip per SObject
 * (hundreds of API calls), and the current webview does not display the value.
 */
const RECORD_COUNT_NOT_COMPUTED = -1;

/**
 * Message the production guard refusal is thrown with. Matched in the `catch`
 * to tell that refusal apart from a failure the org returned: both arrive
 * there, and only the code tells the webview which sentence to show.
 */
const GUARD_BLOCKED_PREFIX = 'Operation blocked by Production Guard: ';

/**
 * Failure codes `operation:failed` carries for a clone run.
 *
 * The English `error` text stays what it was — the logs and the fix-suggestion
 * table read it — and the code is what the webview translates.
 */
const CLONE_FAILURE_CODES = {
  confirmationDeclined: 'PRODUCTION_CONFIRMATION_DECLINED',
  guardBlocked: 'PRODUCTION_GUARD_BLOCKED',
  failed: 'CLONE_FAILED',
  emailsExceeded: 'CLONE_EMAILS_EXCEEDED',
  // Every module's code for a run past the target's daily API requests.
  apiBudgetExceeded: 'API_BUDGET_EXCEEDED',
  storageExceeded: 'CLONE_STORAGE_EXCEEDED',
} as const;

/** The objects a storage refusal of the clone names, the heaviest first. */
const HEAVIEST_NAMED = 3;

/**
 * What a clone refused for its data storage says, beside its code: what its
 * records take, what the target has left of what, and the heaviest objects,
 * each with its records and the MB they take.
 */
interface CloneStorageRefusal {
  estimateMB: number;
  remainingMB: number;
  maxMB: number;
  /** What the gate counted off what the target says it has left (`storageCountedOf`). */
  uncountedWrites?: UncountedWrites;
  roundingMB?: number;
  heaviest: Array<{ objectApiName: string; rows: number; mb: number }>;
}

/**
 * The refusal of a clone whose records take more data storage than the
 * target has left, by the documented sizes its question uses; nothing when
 * they fit or the target would not say.
 *
 * @param counted - The records the clone sends, per object, as its preview counted them.
 */
function cloneStorageRefusal(
  counted: ReadonlyArray<{ objectApiName: string; recordCount: number }>,
  limits: DataStorage | { unread: string },
): CloneStorageRefusal | undefined {
  const objects = counted
    .filter((o) => o.recordCount > 0)
    .map((o) => ({
      objectApiName: o.objectApiName,
      rows: o.recordCount,
      bytes: countedStorageBytes(o.objectApiName, { rows: o.recordCount }),
    }))
    .sort((a, b) => b.bytes - a.bytes);
  const check = storageCheckOf(
    { storageBytes: objects.reduce((sum, o) => sum + o.bytes, 0) },
    limits,
  );
  if (check.verdict !== 'exceeds') return undefined;
  return {
    estimateMB: check.estimateMB,
    remainingMB: check.remainingMB,
    maxMB: check.maxMB,
    ...storageCountedOf(check),
    heaviest: objects.slice(0, HEAVIEST_NAMED).map(({ objectApiName, rows, bytes }) => ({
      objectApiName,
      rows,
      mb: bytes / (1024 * 1024),
    })),
  };
}

/** MB as the refusal says them: rounded up, two decimals under 10. */
function megabytesWords(mb: number): string {
  const factor = mb < 10 ? 100 : 10;
  return String(mb <= 0 ? 0 : Math.ceil(mb * factor - 1e-9) / factor);
}

/**
 * What the clone's records take of the data storage against what the target
 * has left, and the ways out its wizard has: a narrower filter on the
 * heaviest objects, leaving them out, and the sample of the whole source that
 * Forge draws to fit the target. A LIMIT would not do: the records it leaves
 * out would be named by those it keeps, and refused.
 */
function cloneStorageWords(refusal: CloneStorageRefusal, target: string): string {
  const heaviest = refusal.heaviest
    .map((o) => `${o.objectApiName} (${o.rows} records, ${megabytesWords(o.mb)} MB)`)
    .join(', ');
  return (
    `its records take about ${megabytesWords(refusal.estimateMB)} MB of data storage, and ` +
    `${target} has ${refusal.remainingMB} MB left of ${refusal.maxMB} MB` +
    `${storageCountedWords(refusal, target)}. The heaviest: ` +
    `${heaviest}. Narrow their filter or leave them out, then preview again; or copy a sample ` +
    'of the source that fits with Forge (Depth ALL, Records per object: A sample that fits the ' +
    'target).'
  );
}

/** The clone's storage refusal in the words of the log and of the page's fallback. */
function cloneStorageMessage(refusal: CloneStorageRefusal, target: string): string {
  return (
    `The clone was refused before it wrote anything: ${cloneStorageWords(refusal, target)} ` +
    'Nothing was written.'
  );
}

/** How long the read of what the target runs as the records are created may take. */
const AUTOMATION_TIMEOUT_MS = 60_000;

/**
 * What a clone that keeps the email addresses and phone numbers as read
 * reports of them: nothing neutralized, nothing counted.
 */
const CONTACT_POINTS_KEPT: ForgeContactPointsReport = { neutralized: false, fields: [], values: 0 };

/**
 * The code `seed:clone:error` carries for a run refused because it is not for
 * the orgs its preview was made for, before either org is read.
 */
const PREVIEWED_FOR_OTHER_ORGS = 'PREVIEWED_FOR_OTHER_ORGS';

/**
 * The code `seed:clone:error` carries for a run refused because it names no
 * preview, before either org is read.
 */
const NOT_PREVIEWED = 'NOT_PREVIEWED';

/**
 * The code `seed:clone:error` carries for a run refused because the preview it
 * names is not one the handler holds: never answered, pushed out by
 * {@link PREVIEWS_KEPT} newer ones, or answered before the extension restarted.
 * Told it was for other orgs, the user looked for an org change that never was.
 */
const PREVIEW_NOT_HELD = 'PREVIEW_NOT_HELD';

/**
 * How many answered previews the handler keeps the orgs of, the latest: a run
 * names the one it follows, which its page asked for just before.
 */
const PREVIEWS_KEPT = 50;

/** The orgs a preview was made for. */
interface PreviewedOrgs {
  sourceOrgId: string;
  targetOrgId: string;
}

/** An answered preview: its orgs, and the records it counted per object. */
interface HeldPreview extends PreviewedOrgs {
  /**
   * The records the clone may send, per object, as the preview counted them:
   * those it says are held back for their record type among them.
   */
  recordCounts: ReadonlyMap<string, number>;
  /**
   * The objects written without a lookup the order writes after them, which
   * the second pass fills in, as the preview ordered them: what its
   * updates are counted on.
   */
  secondPass: ReadonlySet<string>;
  /** Whether both orgs hold person accounts: the run looks up the contacts written with them. */
  personAccounts: boolean;
  /** Whether both orgs give an object of the clone a currency: the run reads both orgs' currencies. */
  currencies: boolean;
  /** Whether an object of the clone is, or names, a price book: the run reads the standard ones. */
  pricebooks: boolean;
  /** The objects whose records may name one outside the clone: the run asks the target for each. */
  namesOthers: ReadonlySet<string>;
}

/**
 * Domain handler for the record-clone wizard (`seed:clone:*`).
 *
 * Wires the Clone pipeline modules (CloneRecordFetcher, CloneReferenceLinker,
 * BulkDataWriter) to the exact channels consumed by `useClone`:
 *   seed:clone:describe-source -> seed:clone:describe-source:response { objects }
 *   seed:clone:preview         -> seed:clone:preview:response         (ClonePreviewResult)
 *   seed:clone:execute         -> seed:clone:execute:response         (CloneExecutionResult)
 * The execute flow inserts parents before children (topological order) and
 * remaps in-set reference fields to the newly created target IDs; a lookup of
 * a cycle that points forward, and one at a record of the same object, goes in
 * empty and is filled by a second pass once every object is written. Query
 * failures are reported on `seed:clone:error`; execute failures on
 * `operation:failed` (same convention as seed:execute / sync:execute).
 *
 * What a clone creates in the target is kept as a seed's is
 * (`SeedRunCreations`), as each call goes and answers, under the request's id:
 * the result names it (`CloneExecutionResult.runId`), and the clone is taken
 * back from its results or from Seed's History by the removal a seed takes
 * (`seed:remove`). A record it linked to was the target's, and is not kept,
 * save the task Salesforce wrote for a contact of an email it copied.
 */
export class SeedCloneHandler implements DomainHandler {
  private registry?: BackgroundOperationRegistry;
  /** What the Monitor's Live Operations panel lists, with a Cancel for each run. */
  private liveTracker?: LiveOperationTracker;
  /**
   * The orgs each preview answered was made for, by the preview's request id:
   * a run that names the preview it follows goes only to those orgs.
   */
  private readonly previewedOrgs = new Map<string, HeldPreview>();

  /**
   * Reads what the target runs as the records are created: a reader of the
   * handler's own, over its connections, loaded on its first read, as Seed's.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };

  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {}

  /** Another reader of what the target runs as the records are created than the handler's own. */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** The handler's own reader of the org's automation, as Forge reads it. */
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

  /**
   * The daily email limits the records of a clone hold the target to, as a
   * seed's: what the target runs as they are created, read with what it has
   * left today. Nothing is read for a clone that writes no record. Never
   * throws: a read that fails is said, and holds nothing back.
   *
   * @param written - The records the clone sends, per object, as its preview counted them.
   * @param org - The target, as the panel names it.
   * @param given - What was read of the target's automation already, or why
   *   it could not be: a clone reads it once, for its scope and its emails alike.
   * @param deliverability - What the clone's gate read of the emails, said as it is.
   */
  private async emailGate(
    targetOrgId: string,
    transport: Parameters<typeof readEmailLimits>[0],
    written: ReadonlyArray<{ objectApiName: string; recordCount: number }>,
    org: string,
    given?: ForgeTargetAutomation | { unread: string },
    deliverability?: RunDeliverability,
  ): Promise<SeedEmailGate | undefined> {
    const sent = written.filter((object) => object.recordCount > 0);
    if (sent.length === 0) return undefined;
    const read = await readSeedAutomation({
      org,
      objects: sent.map((object) => object.objectApiName),
      readAutomation: (names) =>
        given === undefined
          ? this.readTargetAutomation(targetOrgId, names)
          : typeof given.unread === 'string'
            ? Promise.reject(new Error(given.unread))
            : Promise.resolve(given as ForgeTargetAutomation),
      readLimits: () => readEmailLimits(transport),
      ...(deliverability ? { deliverability } : {}),
    });
    return seedEmailGate(read, sent, org);
  }

  /** What the target runs on `objects`, read within its time. */
  private readTargetAutomation(
    targetOrgId: string,
    objects: readonly string[],
  ): Promise<ForgeTargetAutomation> {
    const reader = this.targetAutomation;
    return new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('clone automation', () =>
      reader.read(targetOrgId, objects),
    );
  }

  /**
   * The checkpoints of this window, which a clone asked to take one of what
   * it writes before its first write (Checkpoint first) takes it through, as
   * a seed does. Unset, such a clone is refused, nothing written.
   */
  setBeforeRunCheckpoints(checkpoints: BeforeRunCheckpoints): void {
    this.beforeRunCheckpoints = checkpoints;
  }

  /** See {@link setBeforeRunCheckpoints}. */
  private beforeRunCheckpoints?: BeforeRunCheckpoints;

  /**
   * Inject the shared registry so this module's runs are cancellable.
   * Called from ExtensionHandlers, same as SeedOpsHandler.
   */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /** Inject the tracker the Monitor's Live Operations panel lists. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /** Where what each clone creates is kept, as a seed's is: see `SeedRunCreations`. */
  private runCreations?: SeedRunCreations;

  /** The clones this window is writing now, by the id what they create is kept under. */
  private readonly runningRuns = new Set<string>();

  /**
   * Where each clone keeps what it creates in the target, as it writes it,
   * for its removal from the results or Seed's History: what a clone wrote
   * could not be taken back from SandForge.
   */
  setRunCreations(store: SeedRunCreations): void {
    this.runCreations = store;
  }

  /** Whether the clone kept under `runId` is still writing, in this window. */
  isRunning(runId: string): boolean {
    return this.runningRuns.has(runId);
  }

  /**
   * Note how a clone ended, and let it be removed: its calls kept what each
   * created as it answered, and a record it linked to — one the target held —
   * is none of them. A store that cannot keep it all is said, and the clone
   * ends as it did.
   *
   * @returns Whether all of it was kept.
   */
  private async endKept(
    kept: SeedRunRecorder | undefined,
    operationId: string,
    ending: { status: 'success' | 'partial' | 'failure'; cancelled: boolean },
  ): Promise<boolean> {
    if (!kept) return false;
    try {
      await kept.end({
        finishedAt: new Date().toISOString(),
        status: ending.status,
        ...(ending.cancelled ? { cancelled: true } : {}),
        objectResults: [],
      });
      return true;
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] seed:clone:execute ${operationId}: what the clone created could not all be kept, ` +
          `so deleting it may leave some of it in the org: ${extractErrorMessage(err)}`,
      );
      return false;
    } finally {
      this.runningRuns.delete(operationId);
    }
  }

  /**
   * A clone stopped for its checkpoint once it was announced, before its
   * first record: recorded as stopped under its code, the take's own beside
   * it, and said on `operation:failed`, which the page words; its Stop while
   * the take read ends it as a clone cancelled before it wrote ends.
   */
  private stoppedForCheckpoint(
    msg: InboundRequest,
    run: WriteRun,
    err: SeedCheckpointStopped,
    failure: OperationFailureContext,
    durationMs: number,
  ): void {
    const { operationId } = run;
    if (err.code === RUN_CANCELLED) {
      recordWriteRun(this.deps, {
        ...run,
        outcome: 'stopped',
        source: undefined,
        code: RUN_CANCELLED,
      });
      this.registry?.abort(operationId);
      sendOperationCompleted(this.deps, operationId, {
        aborted: true,
        totalInserted: 0,
        totalFailed: 0,
      });
      this.liveTracker?.cancel(operationId, { records: 0 });
      const result: CloneExecutionResult = {
        status: 'partial',
        objectResults: [],
        totalSourceRecords: 0,
        totalInserted: 0,
        totalFailed: 0,
        durationMs,
        cancelled: true,
      };
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'seed:clone:execute:response', result),
      );
      return;
    }
    const takeRefusal = err.refusal?.code;
    const beside: Record<string, string> =
      takeRefusal !== undefined ? { checkpointRefusal: takeRefusal } : {};
    recordWriteRun(this.deps, {
      ...run,
      outcome: 'stopped',
      source: undefined,
      code: err.code,
      ...(takeRefusal !== undefined ? { details: beside } : {}),
    });
    sendOperationFailed(this.deps, operationId, err.message, false, {
      context: failure,
      authored: true,
      extraPayload: { code: err.code, ...beside },
    });
    this.liveTracker?.fail(operationId, err.message);
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SEED_CLONE_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'seed:clone:describe-source':
        await this.handleDescribeSource(msg);
        return true;
      case 'seed:clone:preview':
        await this.handlePreview(msg);
        return true;
      case 'seed:clone:execute':
        await this.handleExecute(msg);
        return true;
      default:
        return false;
    }
  }

  /** List cloneable objects on the source org. */
  private async handleDescribeSource(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      seedCloneDescribeSourcePayloadSchema,
      msg,
      'seed:clone:error',
      this.deps,
    );
    if (!parsed) return;

    try {
      const conn = await getJsforceConnection(
        parsed.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const result = await conn.describeGlobal();
      checkApiLimits(conn.limitInfo, 'seed:clone:describe-source');

      const objects = (await this.offeredBy(result.sobjects, parsed.targetOrgId))
        // `createable` says the API accepts an insert, not that a copy can make
        // one: a user costs a licence and a unique username, a record type is
        // metadata. Offering one sends the user into a run that cannot finish.
        .filter((s) => !isUncopyableObject(s.name))
        .map((s) => ({
          apiName: s.name,
          label: s.label,
          recordCount: RECORD_COUNT_NOT_COMPUTED,
        }));

      const response = buildResponse(this.deps, msg, 'seed:clone:describe-source:response', {
        objects,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} count=${objects.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:clone:describe-source', 'seed:clone:error', msg, err);
    }
  }

  /**
   * Of the objects the source lists, those the clone can offer into the
   * target: see {@link objectsToOffer}. A target that will not list its own
   * leaves the source's word alone, unless it offers nothing: the source's
   * user may then only read, and the target's failure is why the list is
   * empty.
   */
  private async offeredBy<T extends CloneListedObject>(
    listed: readonly T[],
    targetOrgId: string | undefined,
  ): Promise<T[]> {
    if (targetOrgId === undefined) return objectsToOffer(listed);
    try {
      const target = await getJsforceConnection(
        targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const there = await target.describeGlobal();
      checkApiLimits(target.limitInfo, 'seed:clone:describe-source target');
      return objectsToOffer(listed, there.sobjects);
    } catch (err: unknown) {
      const fromTheSource = objectsToOffer(listed);
      if (fromTheSource.length === 0) throw err;
      this.deps.log(
        `[WARN] seed:clone:describe-source the target did not list its objects: ` +
          `${extractErrorMessage(err)}; listed as the source's user may create them`,
      );
      return fromTheSource;
    }
  }

  /**
   * Preview a clone: per-object counts, bounded samples, relationships, insert order.
   *
   * The order, the dependencies and the lookups left to the second pass are
   * read as the run reads them: from the target's describe, by the lookups
   * the source's has too (`lookupsBothHave`); what the clone sends, from the
   * target's, by the required lookups the source's has too
   * (`requiredLookupsOf`). Read from the source's alone, a lookup one org has
   * and the other lacks made the preview show an order and a second pass the
   * run does not make.
   * The rows are counted and sampled in the source, where the run reads them.
   * A request without a target is refused with its payload — the schema asks
   * for one, as it does of the run — and never falls back on the source's
   * describe, which would show an order no run follows.
   */
  private async handlePreview(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      seedCloneExecutePayloadSchema,
      msg,
      'seed:clone:error',
      this.deps,
    );
    if (!parsed) return;

    try {
      const conn = await getJsforceConnection(
        parsed.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const targetConn = await getJsforceConnection(
        parsed.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const linker = new CloneReferenceLinker();
      const objectNames = parsed.objects.map((o) => o.objectApiName);
      /** Every object of the clone, with the filter it is read by. */
      const copied = new Map(parsed.objects.map((o) => [o.objectApiName, o.whereClause]));

      /** The target's describes, which the run orders and writes by. */
      const describeMap = new Map<string, DescribeSObjectResultLike>();
      const fetcher = new CloneRecordFetcher({
        log: this.deps.log,
        writtenIn: (name) => describeMap.get(name)?.fields,
      });
      /** The source's, which the rows are read by: the fetcher's own, asked once. */
      const sourceDescribes = new Map<string, DescribeSObjectResultLike>();
      /** Per object, the conditions that keep only what the clone sends. */
      const sendsOf = new Map<string, string[]>();
      /** Each object counted and sampled; its dependencies come with the order, below. */
      const counted: Array<Omit<ClonePreviewResult['objects'][number], 'relationships'>> = [];

      // Every object described in both orgs before any is counted, and those
      // the target does not show named together: stopped at the first, the
      // preview was refused again for the next once that one was unticked or
      // deployed, and the target's admin was handed them one by one.
      const notInTarget: ObjectNotInTargetError[] = [];
      for (const objectConfig of parsed.objects) {
        // The run stops on either failing too, before writing anything.
        let described: [unknown, unknown];
        try {
          described = await Promise.all([
            describedIn('target', objectConfig.objectApiName, () =>
              targetConn.describe(objectConfig.objectApiName),
            ),
            describedIn('source', objectConfig.objectApiName, () =>
              fetcher.describe(conn, objectConfig.objectApiName),
            ),
          ]);
        } catch (err: unknown) {
          if (!(err instanceof ObjectNotInTargetError)) throw err;
          notInTarget.push(err);
          continue;
        }
        const [describe, sourceDescribe] = described;
        checkApiLimits(
          targetConn.limitInfo,
          `seed:clone:preview describe ${objectConfig.objectApiName} in the target`,
        );
        checkApiLimits(conn.limitInfo, `seed:clone:preview describe ${objectConfig.objectApiName}`);
        describeMap.set(objectConfig.objectApiName, describe as DescribeSObjectResultLike);
        sourceDescribes.set(
          objectConfig.objectApiName,
          sourceDescribe as DescribeSObjectResultLike,
        );
      }
      if (notInTarget.length > 0) {
        throw new ObjectNotInTargetError(
          notInTarget.flatMap((absent) => absent.objectApiNames),
          notInTarget[0].why,
        );
      }

      for (const objectConfig of parsed.objects) {
        // What the clone will send: it leaves to the platform the rows the
        // platform writes itself and what cannot go in without one of them
        // (see the execute below). Counted and sampled with the rest, the
        // feed items of a sandbox whose forty-four held forty tracked changes
        // were all forty-four records to clone.
        const listed = sourceDescribes.get(objectConfig.objectApiName)?.fields ?? [];
        const sends = rowsACopySends(
          objectConfig.objectApiName,
          requiredLookupsOf(
            objectConfig.objectApiName,
            describeMap.get(objectConfig.objectApiName),
            sourceDescribes.get(objectConfig.objectApiName),
          ),
          copied,
          (field) => listed.some(({ name }) => name === field),
        );
        const ofNoSeries = relationsOfNoSeries(objectConfig.objectApiName);
        if (ofNoSeries !== undefined) {
          const taken = await fetcher
            .countRecords(conn, objectConfig.objectApiName, objectConfig.whereClause, [ofNoSeries])
            .then(
              () => true,
              () => false,
            );
          if (taken) sends.push(ofNoSeries);
        }
        // The relations of an address the clone's emails go in without: the
        // target takes none of them, and the run sends none.
        const lists =
          objectConfig.objectApiName === EMAIL_RELATION && copied.has(EMAIL_MESSAGE)
            ? emailListsLeftOut(
                sourceDescribes.get(EMAIL_MESSAGE)?.fields ?? [],
                describeMap.get(EMAIL_MESSAGE)?.fields ?? [],
              )
            : [];
        const emailRelationsWithoutAddress =
          lists.length === 0
            ? 0
            : await fetcher
                .countRecords(conn, objectConfig.objectApiName, objectConfig.whereClause, [
                  ...sends,
                  relationsOfLists(lists),
                ])
                .catch(() => 0);
        if (emailRelationsWithoutAddress > 0) sends.push(relationsOfLists(lists, true));
        sendsOf.set(objectConfig.objectApiName, sends);
        // The records the run holds back for their record type: counted among
        // those to clone, they were announced here and failed by the run.
        const sourceTypes = recordTypesRead(sourceDescribes.get(objectConfig.objectApiName));
        const targetTypes = recordTypesWritten(describeMap.get(objectConfig.objectApiName));
        const countsTypes = mayHoldRowsBack(objectConfig.objectApiName, sourceTypes, targetTypes);
        const [sendable, sampleRecords, matched, byType] = await Promise.all([
          fetcher.countRecords(conn, objectConfig.objectApiName, objectConfig.whereClause, sends),
          fetcher.fetchSample(
            conn,
            objectConfig.objectApiName,
            PREVIEW_SAMPLE_SIZE,
            objectConfig.whereClause,
            sends,
          ),
          // Every row the filter matches, for how many the clone leaves out;
          // asked only of an object it leaves any of.
          sends.length > 0
            ? fetcher.countRecords(conn, objectConfig.objectApiName, objectConfig.whereClause)
            : undefined,
          countsTypes
            ? fetcher
                .countByRecordType(
                  conn,
                  objectConfig.objectApiName,
                  objectConfig.whereClause,
                  sends,
                )
                .catch((err: unknown) => extractErrorMessage(err))
            : new Map<string, number>(),
        ]);
        const leftToThePlatform =
          matched === undefined ? 0 : matched - sendable - emailRelationsWithoutAddress;
        const heldBack =
          typeof byType === 'string'
            ? undefined
            : rowsHeldBackByRecordType(
                objectConfig.objectApiName,
                byType,
                sendable,
                sourceTypes,
                targetTypes,
              );
        const recordCount = sendable - (heldBack?.records ?? 0);
        if (typeof byType === 'string') {
          this.deps.log(
            `[WARN] seed:clone:preview ${objectConfig.objectApiName}: its records could not be ` +
              `counted per record type: ${byType}`,
          );
        }

        counted.push({
          objectApiName: objectConfig.objectApiName,
          recordCount,
          ...(leftToThePlatform > 0 ? { leftToThePlatform } : {}),
          ...(emailRelationsWithoutAddress > 0 ? { emailRelationsWithoutAddress } : {}),
          ...(heldBack ? { heldBack } : {}),
          ...(typeof byType === 'string' ? { recordTypesUnread: byType } : {}),
          sampleRecords: sampleRecords.map((r) => trimSampleRecord(r, PREVIEW_SAMPLE_MAX_FIELDS)),
        });
      }

      const edges = linker.buildEdgesFromDescribe(
        objectNames,
        lookupsBothHave(describeMap, sourceDescribes),
      );
      const insertOrder = linker.resolveInsertOrder(objectNames, edges);
      // The lookups the clone links, as its insert order reads them: read
      // from the describe apart from the order, the list named an email's
      // task, which the platform fills and the order leaves out, and a
      // polymorphic lookup at one of the objects it can name.
      // Those in a currency the target does not hold active go in another,
      // as a Sync writes them: said before Execute, their amounts with them.
      const inOrder = insertOrder.flatMap((name) =>
        counted.filter((o) => o.objectApiName === name),
      );
      const describes = { source: sourceDescribes, target: describeMap };
      const inAnotherCurrency = await currenciesPreviewed({
        orgs: { source: currencyReadsOf(conn), target: currencyReadsOf(targetConn) },
        objects: inOrder,
        describes,
        countByCurrency: (name, heldBack) =>
          fetcher.countByCurrency(conn, name, copied.get(name), sendsOf.get(name), heldBack),
        columnsOf: (name, columns) =>
          fetcher.fetchColumns(conn, name, columns, copied.get(name), sendsOf.get(name)),
        log: (line) => this.deps.log(`[WARN] seed:clone:preview ${line}`),
      });
      // And those of a picklist value the target's list lacks, which the run
      // leaves out: sent, it had the whole record refused.
      const sentUnder = (name: string, condition: string | undefined): string[] => [
        ...(sendsOf.get(name) ?? []),
        ...(condition === undefined ? [] : [condition]),
      ];
      const inAnotherValue = await picklistsPreviewed({
        objects: inOrder,
        describes,
        rowsOf: (name, columns, condition) =>
          fetcher.fetchColumns(conn, name, columns, copied.get(name), sentUnder(name, condition)),
        statementOf: (name, columns, condition) =>
          fetcher.columnsStatement(columns, name, copied.get(name), sentUnder(name, condition)),
        lists: new RequiredLists(refusalReadsOf(targetConn)),
        log: (line) => this.deps.log(`[WARN] seed:clone:preview ${line}`),
      });
      // And those that name a record the target will not hold: written
      // without it, or not at all where they belong to it.
      const objectSet = new Set(objectNames);
      const toFillAfter = linker.lookupsFilledAfter(insertOrder, edges);
      const heldInTarget: SoqlQuery = (soql) => queryAll(withArchivedActivities(targetConn), soql);
      const books = new ClonePrices(
        currencyReadsOf(conn).query,
        currencyReadsOf(targetConn).query,
        async () => undefined,
      );
      const lookupsSaid = await lookupsPreviewed({
        objects: inOrder,
        describes,
        // With what tells the rows' kind, a person account's from a company's.
        rowsOf: (name, columns) =>
          fetcher.fetchColumns(
            conn,
            name,
            [
              ...new Set([
                ...columns,
                ...fieldsReadForTheClone(name, sourceDescribes.get(name) ?? { fields: [] }),
              ]),
            ],
            copied.get(name),
            sendsOf.get(name),
          ),
        typeHeldBack: (name) =>
          counted.some(({ objectApiName, heldBack }) => objectApiName === name && heldBack)
            ? typesHeldBack(name, sourceDescribes.get(name), describeMap.get(name))
            : undefined,
        asSent: async (name, rows) => {
          const none = new Map<string, string>();
          const sent = rows.map((row) =>
            prepareRecordForWrite(name, row, describeMap.get(name), objectSet, none),
          );
          await books.matchStandardBook(name, sent, rows);
          leaveForTheSecondPass(name, rows, sent, toFillAfter, none);
          return sent;
        },
        ask: {
          holds: new Map(),
          query: heldInTarget,
          describeTarget: async (name) =>
            (await targetConn.describe(name)) as DescribeSObjectResultLike,
          sourceObjects: async () => (await conn.describeGlobal()).sobjects,
        },
        log: (line) => this.deps.log(`[WARN] seed:clone:preview ${line}`),
      });
      const previewObjects: ClonePreviewResult['objects'] = counted.map((object) => {
        const { relationsNotSent, ...lookups } = lookupsSaid.get(object.objectApiName) ?? {};
        // The relations of emails tied to nobody are never sent: off the
        // records to write, and off those the run is asked about.
        if (relationsNotSent) {
          const { rows, untied } = relationsNotSent;
          object.recordCount = Math.max(0, object.recordCount - rows);
          object.leftToThePlatform = (object.leftToThePlatform ?? 0) + rows;
          if (untied > 0) object.emailRelationsUntied = untied;
        }
        const held = lookups.heldForLookups ?? [];
        return {
          ...object,
          recordCount: held.reduce((left, { records }) => left - records, object.recordCount),
          ...inAnotherCurrency.get(object.objectApiName),
          ...inAnotherValue.get(object.objectApiName),
          ...lookups,
          relationships: linker.lookupsOf(object.objectApiName, edges),
        };
      });
      // What the clone writes empty and fills in once the record it names is
      // in, in the order the objects are written: the preview names the
      // lookups that break a cycle before anything is written.
      const filledAfterInsert = cloneLookups(toFillAfter, insertOrder);
      // Read from the source and left out of every record by the run: named
      // before anything is written, as the order no longer goes by them.
      const sourceOnlyLookups = lookupsOnlyTheSourceHas(insertOrder, sourceDescribes, describeMap);
      const namesOthers = objectsNamingOthers(
        insertOrder,
        lookupsBothHave(describeMap, sourceDescribes),
      );
      // Required by the target and read from no field of the source: the
      // target refuses every record of their object, and the preview says so.
      const targetOnlyRequiredLookups = requiredLookupsOnlyTheTargetHas(
        insertOrder,
        describeMap,
        sourceDescribes,
      );

      // Shown by the target and closed to creation there: it refuses every
      // record of the object, which only the run said, one by one.
      const notCreateableInTarget = insertOrder.filter(
        (name) => describeMap.get(name)?.createable === false,
      );

      // Written as drafts and given their status at the end: an update the
      // target's automation runs on too, named before anything is written.
      const draftsFirst = insertOrder.filter(
        (name) =>
          startsAsDraft(name) && counted.some((o) => o.objectApiName === name && o.recordCount > 0),
      );

      const payload: ClonePreviewResult = {
        objects: previewObjects,
        insertOrder,
        ...(filledAfterInsert.length > 0 ? { filledAfterInsert } : {}),
        ...(draftsFirst.length > 0 ? { draftsFirst } : {}),
        ...(namesOthers.length > 0 ? { namesOthers } : {}),
        ...(sourceOnlyLookups.length > 0 ? { sourceOnlyLookups } : {}),
        ...(targetOnlyRequiredLookups.length > 0 ? { targetOnlyRequiredLookups } : {}),
        ...(notCreateableInTarget.length > 0 ? { notCreateableInTarget } : {}),
      };
      const response = buildResponse(this.deps, msg, 'seed:clone:preview:response', payload);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
      this.rememberPreview(
        msg.id,
        parsed,
        // Held back or not: the run reads the record types again, and sends
        // those the target takes by then. Left out, records whose type was
        // opened after the preview went in unasked, and out of the checkpoint.
        new Map(
          counted.map(({ objectApiName, recordCount, heldBack }) => [
            objectApiName,
            recordCount + (heldBack?.records ?? 0),
          ]),
        ),
        new Set(toFillAfter.map((edge) => edge.to)),
        {
          personAccounts: [describeMap, sourceDescribes].every((org) =>
            holdsPersonAccounts(org.get(CONTACT)),
          ),
          currencies: objectNames.some((name) =>
            [describeMap, sourceDescribes].every((org) => holdsACurrency(org.get(name))),
          ),
          pricebooks: objectNames.some((name) => meetsAPricebook(name, describeMap.get(name))),
          namesOthers: new Set(namesOthers),
        },
      );
    } catch (err: unknown) {
      // An object the target does not show is named, with the org, under its
      // own code: the page says to untick it, or to deploy it first. Said
      // with the platform's NOT_FOUND alone, the preview of every object
      // failed with no way on.
      const absent = err instanceof ObjectNotInTargetError ? err : undefined;
      sendHandlerError(this.deps, 'seed:clone:preview', 'seed:clone:error', msg, err, {
        ...(absent
          ? {
              code: OBJECT_NOT_IN_TARGET,
              retryable: false,
              extraPayload: {
                objectApiName: absent.objectApiName,
                objectApiNames: absent.objectApiNames,
                org: orgDisplayName(
                  this.deps.orgManager.getOrg(parsed.targetOrgId),
                  parsed.targetOrgId,
                ),
              },
            }
          : {}),
      });
    }
  }

  /**
   * Keep the orgs an answered preview was made for, the records it counted,
   * those it says are held back among them, the objects its order leaves to
   * the second pass and what the run reads of the target for them, forgetting
   * the oldest past {@link PREVIEWS_KEPT}.
   */
  private rememberPreview(
    previewId: string,
    orgs: PreviewedOrgs,
    recordCounts: ReadonlyMap<string, number>,
    secondPass: ReadonlySet<string>,
    reads: Pick<HeldPreview, 'personAccounts' | 'currencies' | 'pricebooks' | 'namesOthers'>,
  ): void {
    this.previewedOrgs.set(previewId, {
      sourceOrgId: orgs.sourceOrgId,
      targetOrgId: orgs.targetOrgId,
      recordCounts,
      secondPass,
      ...reads,
    });
    for (const oldest of this.previewedOrgs.keys()) {
      if (this.previewedOrgs.size <= PREVIEWS_KEPT) break;
      this.previewedOrgs.delete(oldest);
    }
  }

  /**
   * Why a run may not go ahead, and the code that says it, or `undefined`
   * when it may: it names the preview it follows, and goes only to the orgs
   * that preview was made for. The page read the target from the org
   * selected when Execute was pressed, and one selected after the preview
   * took a run previewed for another; a run that named no preview went to
   * whichever orgs it said.
   */
  private refusedAgainstItsPreview(
    run: PreviewedOrgs & { previewId?: string },
  ): { code: string; reason: string } | undefined {
    if (run.previewId === undefined) {
      return {
        code: NOT_PREVIEWED,
        reason: 'Clone refused: it names no preview. Preview it, then run the preview shown.',
      };
    }
    const previewed = this.previewedOrgs.get(run.previewId);
    if (!previewed) {
      return {
        code: PREVIEW_NOT_HELD,
        reason:
          'Clone refused: the preview it names is not one SandForge answered, or no longer holds. Preview it again.',
      };
    }
    if (previewed.sourceOrgId !== run.sourceOrgId || previewed.targetOrgId !== run.targetOrgId) {
      return {
        code: PREVIEWED_FOR_OTHER_ORGS,
        reason:
          'Clone refused: its preview was made for another source or target org. Preview it again.',
      };
    }
    return undefined;
  }

  /**
   * Execute the clone: fetch source records in topological order, remap in-set
   * references to the new target IDs, and insert via BulkDataWriter. A run
   * that names no preview, or is not for the orgs of the one it names, is
   * refused on `seed:clone:error`, before either org is read.
   */
  private async handleExecute(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      seedCloneExecutePayloadSchema,
      msg,
      'seed:clone:error',
      this.deps,
    );
    if (!parsed) return;
    const refused = this.refusedAgainstItsPreview(parsed);
    if (refused !== undefined) {
      sendHandlerError(this.deps, msg.type, 'seed:clone:error', msg, new Error(refused.reason), {
        code: refused.code,
      });
      return;
    }
    const operationId = msg.id;
    const startedAt = Date.now();
    const failure: OperationFailureContext = {
      module: 'seed',
      operation: msg.type,
      ...objectsFailureContext(parsed.objects.map((o) => ({ objectApiName: o.objectApiName }))),
    };

    // The signal handed to BulkDataWriter used to come from a throwaway
    // `new AbortController()` that nothing kept a reference to, so it could
    // never fire and this operation was never registered — `execution:abort`
    // reported "Operation not found" and the run carried on to completion.
    const abortController = new AbortController();
    // Why a write stopped with no cancel: said, and recorded under its code (`writeStops`).
    const stops = writeStops(abortController.signal);
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this one only stops an
    // unhandled rejection when no registry has been injected.
    tracked.catch(() => {});
    this.registry?.register(
      operationId,
      'clone',
      `Clone ${parsed.objects.length} object(s)`,
      tracked,
      abortController,
    );

    /** The run as the audit trail records it, once it ends. */
    const run: WriteRun = {
      action: 'seed_clone',
      module: 'seed',
      operationId,
      orgId: parsed.targetOrgId,
      outcome: 'failure',
      source: { origin: 'org', orgId: parsed.sourceOrgId },
    };
    /**
     * True from the moment the clone is announced until its end is recorded:
     * a failure before it wrote nothing, and a run is recorded once.
     */
    let unrecorded = false;
    /** What keeps what the clone creates in the target, from its first write until it ended. */
    let kept: SeedRunRecorder | undefined;
    /** Records the clone created, as its calls answered: none it linked to. */
    let created = 0;
    /** The checkpoint the clone took first, until it is settled. */
    let taken: RunCheckpointTaken | undefined;
    /** Whether the clone sent a record to the target: its checkpoint is kept once it did. */
    let wrote = false;
    /** Per object, what the clone did — kept outside the run, so a failure can say it. */
    const objectResults: CloneObjectResult[] = [];
    /**
     * What makes the email addresses and phone numbers of the rows unreachable
     * before they go, as Forge, Sync and Autopilot make them: none when the run
     * keeps them as read. The clone copied them as the source held them, and a
     * clone from production into a sandbox gave the sandbox's flows and email
     * alerts the addresses of real customers.
     */
    const contactPoints = contactPointsOfRun(
      parsed.keepContactPoints === true ? { keepContactPoints: true } : {},
    );
    /** What the run says of them, in its result and its audit entry. */
    const contactPointsReport = (): ForgeContactPointsReport =>
      contactPoints?.report() ?? CONTACT_POINTS_KEPT;

    try {
      // Production guard check on target org (mirror SyncOpsHandler), and no
      // clone without it.
      const guard = this.deps.infraServices?.productionGuard;
      if (!guard) {
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: PRODUCTION_GUARD_MISSING.code,
        });
        sendOperationFailed(this.deps, operationId, PRODUCTION_GUARD_MISSING.message, false, {
          context: failure,
          extraPayload: { code: PRODUCTION_GUARD_MISSING.code },
        });
        // Registered already, like a declined run: settled, or it stays listed.
        settle(new Error(PRODUCTION_GUARD_MISSING.message));
        return;
      }
      const targetOrg = this.deps.orgManager.getOrg(parsed.targetOrgId);
      const guardRequest = {
        orgId: parsed.targetOrgId,
        orgTier: guardTierOf(targetOrg),
        operation: 'insert' as const,
        // Every object the run will write, not just the first one: a
        // production confirmation naming one object hid the rest of them.
        objectName: parsed.objects.map((o) => o.objectApiName).join(', ') || 'CloneData',
        // The source records are queried further down, so nothing here can
        // count them yet.
        recordCount: 'unknown' as const,
        module: 'clone',
      };
      const { check, decision } = await consultProductionGuard(guard, guardRequest);
      run.guard = decision;
      if (decision === 'refused' || decision === 'declined') {
        recordWriteRun(this.deps, { ...run, outcome: 'stopped', source: undefined });
      }
      if (decision === 'refused') {
        throw new Error(`${GUARD_BLOCKED_PREFIX}${check.blockedReason ?? check.impactSummary}`);
      }
      if (decision === 'declined') {
        const declined = 'Operation cancelled by user (confirmation declined).';
        sendOperationFailed(this.deps, operationId, declined, false, {
          context: failure,
          extraPayload: { code: CLONE_FAILURE_CODES.confirmationDeclined },
        });
        // Registered before the question was asked: left unsettled, the
        // clone stayed listed as running for the rest of the session.
        settle(new Error(declined));
        return;
      }

      const sourceConn = await getJsforceConnection(
        parsed.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const targetConn = await getJsforceConnection(
        parsed.targetOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const refusalReads = refusalReadsOf(targetConn);
      const refusingRules = new RefusingRules(refusalReads);
      /** What a record goes in with in a list the target requires, its own value not among it. */
      const requiredLists = new RequiredLists(refusalReads);

      // The emails the records make the target send, against what it has left
      // today, read with what it runs as they are created, before anything is
      // written: Seed's gate, which a clone of a production org's contacts
      // into a Developer Edition went past. The records are those the preview
      // counted. A read that fails is said, and holds nothing back.
      const targetName = orgDisplayName(targetOrg, parsed.targetOrgId);
      const previewed = this.previewedOrgs.get(parsed.previewId ?? '');
      const recordCounts = previewed?.recordCounts;
      /** The records the clone may send, per object, as its preview counted them. */
      const counted = parsed.objects.map((o) => ({
        objectApiName: o.objectApiName,
        recordCount: recordCounts?.get(o.objectApiName) ?? 0,
      }));
      const sentNames = counted.filter((o) => o.recordCount > 0).map((o) => o.objectApiName);
      /** Refuse the clone before it is announced, nothing written, under its code. */
      const refuse = (code: string, message: string, checkpointRefusal?: string): void => {
        const beside: Record<string, string> =
          checkpointRefusal !== undefined ? { checkpointRefusal } : {};
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code,
          ...(checkpointRefusal !== undefined ? { details: beside } : {}),
        });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: failure,
          authored: true,
          extraPayload: { code, ...beside },
        });
        settle(new Error(message));
      };

      // The checkpoint asked first, scoped from the objects the clone writes
      // and what the target's automation creates as their records go in and
      // as its second pass writes them again, read once for the scope and the
      // emails alike: no record read, nothing kept. Refused, or unread, the
      // clone is refused before anything is asked or written.
      let checkpoint: SeedCheckpointPlanned | undefined;
      const automationRead: ForgeTargetAutomation | { unread: string } =
        sentNames.length > 0
          ? await this.readTargetAutomation(parsed.targetOrgId, sentNames).catch(
              (err: unknown) => ({ unread: extractErrorMessage(err) }),
            )
          : { unread: 'the clone sends no record' };
      // Whether the target delivers the emails of what runs as the records go
      // in and as the second pass writes them again, read only when something
      // may send one, and asked with the clone's one question. No Apex runs
      // in a production org, which this path writes to once a person answered
      // the guard above. A clone that sends no record sends no email.
      const emailsOfRun =
        sentNames.length > 0
          ? await runEmailsOf({
              read: automationRead,
              writes: seedImportWrites(sentNames, true),
              readDeliverability: () =>
                guardTierOf(targetOrg) === 'production'
                  ? Promise.resolve(NO_APEX_IN_PRODUCTION)
                  : readEmailDeliverability(targetConn),
              accepted: false,
              target: targetName,
              run: 'clone',
              keepsAddresses: parsed.keepContactPoints === true,
            })
          : undefined;
      const emailsAsked = emailsOfRun?.gate.verdict === 'asks';
      if (parsed.checkpointFirst !== undefined) {
        try {
          checkpoint = await scopeSeedCheckpoint(this.beforeRunCheckpoints, {
            module: 'seed',
            orgId: parsed.targetOrgId,
            operationId,
            written: sentNames,
            running: seedImportRunning(automationRead, seedImportWrites(sentNames, true)),
            request: parsed.checkpointFirst,
          });
        } catch (err: unknown) {
          if (!(err instanceof SeedCheckpointStopped)) throw err;
          refuse(err.code, err.message);
          return;
        }
        const stop = checkpointScopeStop(checkpoint.planned);
        if (stop) {
          refuse(stop.code, stop.message, stop.refusal.code);
          return;
        }
      }

      const emails = await this.emailGate(
        parsed.targetOrgId,
        targetConn,
        counted,
        targetName,
        automationRead,
        emailsOfRun?.gate.deliverability,
      );
      for (const line of emails?.unknown ?? []) {
        this.deps.log(`[WARN] seed:clone:execute ${operationId}: ${line}`);
      }
      // The records the preview counted against the data storage and the
      // daily API requests the target has left, both read from one answer,
      // before anything is written. An org that would not say is said in the
      // log, and holds nothing back. With a checkpoint asked, its requests
      // among them, and the storage for its question to say. Read before the
      // refusal for the emails, which says the storage's too: refused for
      // its emails alone, a clone met the refusal for its storage only once
      // the emails were dealt with.
      const limits: DataStorage | { unread: string } = await readDataStorage(
        limitsOfOrg(targetConn, parsed.targetOrgId),
      ).catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
      // Past the storage the target has left, the clone is refused before
      // the first write. Copied from a production org into a Developer
      // Edition or a Developer sandbox under a wide filter, a clone wrote
      // until the target answered STORAGE_LIMIT_EXCEEDED, its children
      // refused under parents that went in: the storage was read for the
      // question alone, and no question is put to a clone that asks nothing
      // else.
      const overStorage = cloneStorageRefusal(counted, limits);
      if (emails?.refusal && emails.figures) {
        const refusal = cloneEmailsRefusal(
          emails.figures,
          overStorage
            ? `It would be refused for its data storage too: ${cloneStorageWords(overStorage, targetName)}`
            : undefined,
        );
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: CLONE_FAILURE_CODES.emailsExceeded,
        });
        sendOperationFailed(this.deps, operationId, refusal, false, {
          context: failure,
          authored: true,
          extraPayload: {
            code: CLONE_FAILURE_CODES.emailsExceeded,
            ...emails.figures,
            // The page says it from its figures, in its language.
            ...(overStorage
              ? {
                  alsoRefused: [
                    { code: CLONE_FAILURE_CODES.storageExceeded, org: targetName, ...overStorage },
                  ],
                }
              : {}),
          },
        });
        settle(new Error(refusal));
        return;
      }
      const budget: ApiBudget | { unread: string } | undefined = !('unread' in limits)
        ? limits.dailyApiRequests
        : await readApiBudget(targetConn).catch((err: unknown) => ({
            unread: extractErrorMessage(err),
          }));
      if (overStorage) {
        const message = cloneStorageMessage(overStorage, targetName);
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: CLONE_FAILURE_CODES.storageExceeded,
        });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: failure,
          authored: true,
          extraPayload: {
            code: CLONE_FAILURE_CODES.storageExceeded,
            org: targetName,
            ...overStorage,
          },
        });
        settle(new Error(message));
        return;
      }
      // The records priced as the writer sends them, as an import's: past
      // the Bulk API threshold one job an object, and what a duplicate rule
      // refused in it again by REST, as the automation read above found the
      // rules, up to two hundred of an object once more, each on its own, for
      // the record the rule matched; then the roles of contacts the platform
      // wrote, given their fields, the second pass the preview's order
      // leaves, and that read itself, as it says what it sent: none when the
      // clone sends nothing.
      const rowsCounted = counted.map((o) => ({
        objectApiName: o.objectApiName,
        rows: o.recordCount,
      }));
      const duplicateRules = duplicateRulesOf(automationRead);
      const duplicates = cloneRuledRequests(rowsCounted, duplicateRules);
      const api = apiBudgetCheckOf(
        {
          run:
            cloneRequestsEstimate(rowsCounted, {
              threshold: robustnessConfigOf(this.deps).bulk.threshold,
              perCall: this.deps.services?.getSandforgeSetting?.('seed.defaultBatchSize', 200),
              duplicateRules,
              ...previewed,
              automationRead: sentNames.length > 0 ? automationReadRequests(automationRead) : 0,
            }) + datesIn(parsed.targetOrgId).readsAtMost(rowsCounted),
          ...(duplicates > 0 ? { duplicates } : {}),
          ...checkpointPartOf(checkpoint?.planned),
          ...deliverabilityPartOf(emailsOfRun?.ofRun),
        },
        budget,
      );
      if (api.verdict === 'unread') {
        this.deps.log(
          `[WARN] seed:clone:execute ${operationId}: the daily API requests the target has left ` +
            `could not be read (${api.unread})`,
        );
      }
      // The writer sends again the rows the target refuses for a lock, which
      // no estimate made before the write counts: said, as Sync's gate says it.
      const overBudget = apiBudgetRefusal(api, targetName, LOCK_RESENDS_NOT_COUNTED);
      if (overBudget) {
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: CLONE_FAILURE_CODES.apiBudgetExceeded,
        });
        sendOperationFailed(this.deps, operationId, overBudget, false, {
          context: failure,
          authored: true,
          extraPayload: { code: CLONE_FAILURE_CODES.apiBudgetExceeded },
        });
        settle(new Error(overBudget));
        return;
      }

      // A checkpoint asked first is asked about before anything is taken or
      // written, its cost that of the target's whole tables: declined, or
      // with nobody to answer for it, the clone writes nothing. So are the
      // emails of a target that delivers them all or would not say: going on
      // is the accord to send them.
      let emailsAccepted = false;
      if (checkpoint || emailsAsked) {
        const objects = counted
          .filter((o) => o.recordCount > 0)
          .map((o) => ({ objectApiName: o.objectApiName, rows: o.recordCount }))
          .sort((a, b) => b.rows - a.rows);
        const answer = await guard.confirmRun({
          stage: 'write',
          module: 'seed',
          org: targetName,
          orgTier: guardTierOf(targetOrg),
          objects,
          total: objects.reduce((sum, o) => sum + o.rows, 0),
          storage: confirmationStorageOf(
            storageCheckOf(
              {
                storageBytes: objects.reduce(
                  (sum, o) => sum + countedStorageBytes(o.objectApiName, { rows: o.rows }),
                  0,
                ),
              },
              limits,
            ),
          ),
          counted: true,
          ...confirmationApiOf(api),
          ...(checkpoint ? { checkpoint: checkpoint.planned } : {}),
          ...emailsOfRun?.gate.confirmation,
        });
        if (answer !== 'confirmed') {
          const stop = emailsOfRun?.gate.stop;
          if (answer !== 'declined' && !checkpoint && stop) refuse(stop.code, stop.message);
          else {
            refuse(
              answer === 'declined' ? SEED_WRITE_DECLINED : PIPELINE_SEED_REFUSAL.unanswered,
              answer === 'declined'
                ? 'The clone was cancelled before it wrote anything. Nothing was written.'
                : `The clone needed an answer before it wrote — the checkpoint it takes first ` +
                    `reads whole tables of ${targetName} — and there was no one to ask. Nothing ` +
                    'was written.',
            );
          }
          return;
        }
        emailsAccepted = emailsAsked;
      }
      run.details = emailsAuditDetails(
        emailsOfRun ? { read: emailsOfRun, accepted: emailsAccepted } : undefined,
      ).details;

      sendOperationStarted(
        this.deps,
        operationId,
        'clone',
        `Clone ${parsed.objects.length} object(s)`,
        run,
      );
      // Listed in Live Operations while it runs, where Cancel reaches the
      // registry's controller above, as a Sync or a Seed run is.
      this.liveTracker?.register(operationId, 'clone', `Clone ${parsed.objects.length} object(s)`);
      // What it is about to write, for a gate of the same target to take off
      // until its entry ends it: two runs into one org at once did not see
      // each other.
      noteRunBegun(
        run,
        counted.reduce(
          (sum, o) => sum + countedStorageBytes(o.objectApiName, { rows: o.recordCount }),
          0,
        ) / BYTES_PER_MB,
      );

      // The checkpoint, taken once the question was answered, as close to the
      // first record as it can be, under the clone's Cancel: refused, failed
      // or stopped, the clone writes nothing.
      if (checkpoint) {
        try {
          taken = await takeSeedCheckpoint(
            this.beforeRunCheckpoints,
            checkpoint,
            operationId,
            abortController.signal,
            (percent, processed, total, label) => {
              sendOperationProgress(this.deps, operationId, percent, processed, total, label);
              this.liveTracker?.updateProgress(operationId, percent, processed, total, label);
            },
          );
        } catch (err: unknown) {
          if (!(err instanceof SeedCheckpointStopped)) throw err;
          this.stoppedForCheckpoint(msg, run, err, failure, Date.now() - startedAt);
          settle(err.code === RUN_CANCELLED ? undefined : err);
          return;
        }
      }
      unrecorded = true;

      const robustnessConfig = robustnessConfigOf(this.deps);
      const defaultBatchSize =
        this.deps.services?.getSandforgeSetting?.('seed.defaultBatchSize', 200) ?? 200;
      failure.batchSize = defaultBatchSize;
      /**
       * What the target describe says about each object beyond its fields:
       * the key prefix a duplicate's id must carry before the clone links to
       * it, and the record types the running user may use. Filled by the
       * describe below, which the run makes anyway.
       */
      const targetObjects = new Map<
        string,
        { keyPrefix: string | null; recordTypes: RecordTypeAvailability[] }
      >();
      /**
       * How far the clone is, for Live Operations: the objects and the source
       * records written before the object now written, out of how many objects.
       */
      const written = { objects: 0, records: 0, of: 1 };
      // What the clone creates in the target, kept as each call goes and
      // answers, under the request's id, as a seed's is: it is listed in
      // Seed's History and taken back from there or from its results, also
      // after a reload or a window closed under it. The clone said, before it
      // wrote, that what it wrote could not be removed.
      kept = this.runCreations?.recorder({
        runId: operationId,
        targetOrgId: parsed.targetOrgId,
        sourceOrgId: parsed.sourceOrgId,
        ...organizationIdsNowOf(this.deps, { targetOrgId: parsed.targetOrgId }),
        startedAt: new Date(startedAt).toISOString(),
        origin: 'clone',
        // Told to keep the emails and phone numbers as read: its
        // verification expects some someone can be reached at.
        ...(parsed.keepContactPoints === true ? { keepContactPoints: true as const } : {}),
      });
      // The checkpoint it took is named in its file, with its first line, and
      // the user it writes as is asked of the target, waited for by nothing.
      if (taken) kept?.checkpoint?.(taken);
      keepRunUser(kept, () => targetConn.identity(), `seed:clone:execute ${operationId}`);
      keepOrgClock(kept, () => targetConn, `seed:clone:execute ${operationId}`);
      if (kept) this.runningRuns.add(operationId);
      // The sizes a limit of the target's automation called for and the
      // smaller calls the clone may send, its records' and its second pass's
      // alike: half of what its gate read the org has left past its own
      // requests. The result of an object says what a limit cost it.
      const splitting = limitSplitting(splitAllowanceAnswerOf(api).splitAllowance);
      const sending = new BulkDataWriter({
        ...(kept
          ? {
              calls: seedWriterCalls(kept, (count) => {
                created += count;
              }),
            }
          : {}),
        keyPrefixOf: (objectName) => targetObjects.get(objectName)?.keyPrefix,
        connection: targetConn,
        bulkExecutor: new BulkApiExecutor(robustnessConfig.bulk.threshold),
        bulkManager: bulkManagerOf(this.deps),
        retryConfig: robustnessConfig.retry,
        signal: abortController.signal,
        onProgress: (processed, total, label) => {
          sendOperationProgress(
            this.deps,
            operationId,
            total > 0 ? Math.round((processed / total) * 100) : 0,
            processed,
            total,
            label,
          );
          // Across the clone: the objects already written count in, so the
          // bar does not drop back to zero with each object. How many records
          // the objects still to read hold is not known: no total is given.
          this.liveTracker?.updateProgress(
            operationId,
            Math.round(((written.objects + processed / Math.max(total, 1)) / written.of) * 100),
            written.records + processed,
            0,
            label,
          );
        },
        log: (message) => this.deps.log(message),
        splitOnLimits: true,
        splitting,
      });
      // What it dates anew of the records of other runs, kept for their removals.
      const dates = datesIn(parsed.targetOrgId, operationId);
      const writer = dates.writing(removalOrg(targetConn, 'seed:clone:execute'), sending);
      // What the gate counted for the records a duplicate rule refuses is kept
      // for them; past it, each comes out of the smaller calls it allowed.
      writer.limitSmallerCallsBy(api);

      const linker = new CloneReferenceLinker();
      const objectNames = parsed.objects.map((o) => o.objectApiName);
      const objectSet = new Set(objectNames);

      // Describe every object once in each org: the target's drives how each
      // record is written, and with the source's — which the fetcher reads
      // the rows by — the insert order. A failure names the object and the
      // org, as the preview does: the org's answer names neither.
      const describeMap = new Map<string, DescribeSObjectResultLike>();
      const fetcher = new CloneRecordFetcher({
        log: this.deps.log,
        writtenIn: (name) => describeMap.get(name)?.fields,
      });
      const sourceDescribes = new Map<string, DescribeSObjectResultLike>();
      /** The source's record types, by object: the target's are matched to them by API name. */
      const sourceRecordTypes = new Map<string, RecordTypeAvailability[]>();
      /** The target's fields, by object, as the contact points are found in them. */
      const targetFields = new Map<string, readonly FieldInfo[]>();
      for (const name of objectNames) {
        const [describe, sourceDescribe] = await Promise.all([
          describedIn('target', name, () => targetConn.describe(name)),
          describedIn('source', name, () => fetcher.describe(sourceConn, name)),
        ]);
        checkApiLimits(targetConn.limitInfo, `seed:clone:execute describe ${name}`);
        checkApiLimits(sourceConn.limitInfo, `seed:clone:execute describe ${name} in the source`);
        describeMap.set(name, describe as DescribeSObjectResultLike);
        sourceDescribes.set(name, sourceDescribe as DescribeSObjectResultLike);
        sourceRecordTypes.set(name, parseRecordTypeInfos(sourceDescribe.recordTypeInfos));
        targetFields.set(
          name,
          targetWriteFieldsOf(describe as unknown as Parameters<typeof targetWriteFieldsOf>[0])
            .fields ?? [],
        );
        targetObjects.set(name, {
          keyPrefix: describe.keyPrefix ?? null,
          recordTypes: parseRecordTypeInfos(describe.recordTypeInfos),
        });
      }
      const edges = linker.buildEdgesFromDescribe(
        objectNames,
        lookupsBothHave(describeMap, sourceDescribes),
      );
      const insertOrder = linker.resolveInsertOrder(objectNames, edges);
      /** The lookups the insert leaves empty for the second pass: see `leaveForTheSecondPass`. */
      const filledAfter = linker.lookupsFilledAfter(insertOrder, edges);
      written.of = Math.max(insertOrder.length, 1);
      const configsByName = new Map(parsed.objects.map((o) => [o.objectApiName, o]));

      /** sourceId -> targetId across all objects inserted so far. */
      const globalIdMap = new Map<string, string>();
      /**
       * The contact each opportunity the clone created went in with, by the
       * opportunity's id in the target, both the target's: the platform wrote
       * a role of that contact with it (`rolesWrittenWithTheirOpportunity`).
       */
      const contactSentWith = new Map<string, string>();
      /** The contacts the clone created, by their id in the target: see `directRelationsOfTheClone`. */
      const contactsCreated = new Set<string>();
      /** The record of each role linked to the platform's, as read, by the role's source id. */
      const platformRoles = new Map<string, Readonly<Record<string, unknown>>>();
      /** The lookups written records went in without, for the second pass to fill. */
      const owedLookups: PendingFkUpdate[] = [];
      /** The records read that did not go in, by source id, and why: said of the lookups at them. */
      const notWritten = new Map<string, RecordNotWritten>();
      /** The records read and left to the platform, across objects: what hangs from them goes too. */
      const leftToThePlatform = new RowsLeftToThePlatform();
      let objectLevelFailures = 0;
      /**
       * Whether the cancel stopped the clone before one of its objects, or
       * during its write. Only
       * an upload of more than ten thousand records looked at it: every other
       * object went on being read and written after the run was cancelled.
       */
      let cancelled = false;
      /** The clone's emails and their tasks, which the platform writes itself: see `emailTaskLinks.ts`. */
      const emailTasks = new EmailTaskLinks();
      /** The posts of the feed the platform adds itself as the clone writes: see `FeedPostsOfTheRun`. */
      const feedPosts = new FeedPostsOfTheRun();
      /** Whether the clone ties its emails to the people their relations name. */
      const tiesEmails = objectSet.has(EMAIL_RELATION);
      /** The accounts read from the source, by their id there; undefined until they are. */
      let accountsRead: ReadonlySet<string> | undefined;
      /**
       * The emails on a case read and held back until the tasks are written:
       * each names its task, which has no id in the target before. See
       * `waitsForItsTask`.
       */
      const emailsAfterTheirTask: Record<string, unknown>[] = [];
      /** Whether the tasks' turn is still to come. */
      let tasksToCome = objectSet.has(TASK);

      /**
       * A read of the target, every page of it. Asked of two hundred events at
       * a time, the target answers with every relation they hold, and one
       * page stops at two thousand rows: an event's invitees fill pages, and
       * a relation past the first was sent again beside the one it held.
       */
      const readTarget: SoqlQuery = (soql) => queryAll(targetConn, soql);
      /** The same, the tasks and events the target archived included: it holds them. */
      const heldInTarget: SoqlQuery = (soql) => queryAll(withArchivedActivities(targetConn), soql);
      const drafts = new CloneDraftStatuses(readTarget, (id) => globalIdMap.get(id));
      const targetClock = new OrgClock({
        serverTime: async () => (await targetConn.soap.getServerTimestamp()).timestamp,
      });
      /** What the clone writes to its records once they are in, but where someone has written since. */
      const own = new OwnRecords(
        heldInTarget,
        targetClock,
        undefined,
        new ChangedBefore(new Date(), (found) => kept?.changedBefore?.(found), 0),
      );
      /** The currency each record goes in, and its amounts, when the target lacks the one read. */
      const currencies = new CloneCurrencies(
        currencyReadsOf(sourceConn),
        currencyReadsOf(targetConn),
      );
      /** The picklist values the records go in without, the target's lists not holding them. */
      const picklists = new ClonePicklists(requiredLists);
      const prices = new ClonePrices(
        currencyReadsOf(sourceConn).query,
        currencyReadsOf(targetConn).query,
        () => currencies.both(),
        async () => (await targetConn.identity()).user_id,
      );

      /** Per id a row names that the clone does not write, whether the target holds it: asked once a run. */
      const targetHolds = new Map<string, boolean>();
      /** The records the clone reads, and what becomes of a lookup at one that did not go in. */
      const parents = new CloneParents({
        describes: describeMap,
        writtenAs: (sourceId) => globalIdMap.get(sourceId),
        holds: targetHolds,
        query: heldInTarget,
        describeTarget: async (name) =>
          (await targetConn.describe(name)) as DescribeSObjectResultLike,
        sourceObjects: async () => (await sourceConn.describeGlobal()).sobjects,
      });
      /** Per object and lookup, the records written without it, the target holding no record of the id. */
      const lookupsNotCarried = new Map<string, Map<string, number>>();
      /**
       * The classic encrypted fields of an object the source's user reads
       * masked, lacking View Encrypted Data, from the source's describe the
       * clone made: the permission asked once, of a source holding one.
       */
      const maskedOf = maskedEncryptedFields(
        viewsEncryptedDataOnce((soql) => queryAll(sourceConn, soql)),
        async (objectApiName) =>
          sourceDescribes.get(objectApiName) ?? (await fetcher.describe(sourceConn, objectApiName)),
      );
      /** Per object, the encrypted fields its records went without, read masked. */
      const encryptedLeftOut = new Map<string, Set<string>>();

      /**
       * Take out of the rows the encrypted fields the source's user reads
       * masked, and name those a row held: read so, the value is the mask,
       * which the clone wrote into the target as if it were the value.
       */
      const withoutMaskedFields = async (
        objectApiName: string,
        writeRecords: Record<string, unknown>[],
      ): Promise<void> => {
        if (writeRecords.length === 0) return;
        const masked = await maskedOf(objectApiName);
        for (const field of masked) {
          let held = false;
          for (const record of writeRecords) {
            if (!(field in record)) continue;
            held ||= record[field] !== null && record[field] !== undefined;
            delete record[field];
          }
          if (held) {
            encryptedLeftOut.set(
              objectApiName,
              (encryptedLeftOut.get(objectApiName) ?? new Set<string>()).add(field),
            );
          }
        }
      };

      /**
       * Take out of the rows the users and queues they name that the target
       * holds no record of, and count them on the object: the platform fills
       * the lookup, the owner with the user the clone writes as. The clone
       * copied the owner as read, and between two orgs that do not share
       * their users — a Developer Edition and a sandbox — the target refused
       * every record, INVALID_CROSS_REFERENCE_KEY. Forge's runs of whole
       * tables ask so (`idsTheTargetLacks`).
       */
      const withoutUsersTheTargetLacks = async (
        objectApiName: string,
        writeRecords: Record<string, unknown>[],
      ): Promise<void> => {
        const lookups = (describeMap.get(objectApiName)?.fields ?? []).filter(
          (field) => field.type === 'reference',
        );
        const lacking = await idsTheTargetLacks({
          lookups,
          rows: writeRecords,
          known: targetHolds,
          query: readTarget,
          // A lookup at an object a person can pick is settled by its record.
          neverCopied: isNeverCopiedWhenPicked,
        });
        if (lacking.size === 0) return;
        const counted = lookupsNotCarried.get(objectApiName) ?? new Map<string, number>();
        for (const record of writeRecords) {
          for (const { name } of lookups) {
            const value = record[name];
            if (typeof value !== 'string' || !lacking.has(value)) continue;
            delete record[name];
            counted.set(name, (counted.get(name) ?? 0) + 1);
          }
        }
        if (counted.size === 0) return;
        lookupsNotCarried.set(objectApiName, counted);
        this.deps.log(
          `[INFO] seed:clone ${objectApiName}: written without a user or a queue the target does ` +
            `not hold, which the platform fills (the owner with the user the clone writes as): ` +
            [...counted].map(([field, records]) => `${field} on ${records}`).join(', '),
        );
      };

      /**
       * Make every email address and phone number of the rows unreachable: the
       * fields are the target's, whose automation reads them. The clone's
       * result says what was neutralized, field by field. A row done already
       * is left as it is.
       */
      const makeUnreachable = (
        objectApiName: string,
        writeRecords: Record<string, unknown>[],
      ): void => {
        if (!contactPoints) return;
        const fields = targetFields.get(objectApiName) ?? [];
        neutralizeSyncRows(contactPoints, objectApiName, fields, writeRecords);
      };

      /**
       * What every row goes through before the target is sent any of it, an
       * insert's or the fields given to a role the platform wrote: without
       * the encrypted fields read masked, the users the target lacks and the
       * picklist values its lists do not hold, its email addresses and phone
       * numbers made unreachable. A value left out so is said of every row, one
       * linked to a record the platform wrote too: the update that gives it
       * the others does not give that one.
       */
      const makeReadyToGo = async (
        objectApiName: string,
        rows: Record<string, unknown>[],
      ): Promise<void> => {
        await withoutMaskedFields(objectApiName, rows);
        await withoutUsersTheTargetLacks(objectApiName, rows);
        await picklists.settle(objectApiName, describeMap.get(objectApiName), rows);
        makeUnreachable(objectApiName, rows);
      };

      /**
       * Rows of an object as the target is sent them, inserted or given to a
       * record it holds: made ready, and in a currency it holds active.
       *
       * @param sourceRecords - The records as read, index-aligned with the rows.
       * @param counted - Whether the result says those put in another currency:
       *   not the rows linked to a record the platform wrote.
       */
      const asTheyGo = async (
        objectApiName: string,
        writeRecords: Record<string, unknown>[],
        sourceRecords: readonly Record<string, unknown>[],
        counted = true,
      ): Promise<void> => {
        await makeReadyToGo(objectApiName, writeRecords);
        await currencies.convert(
          objectApiName,
          describeMap.get(objectApiName),
          writeRecords,
          sourceRecords,
          counted,
        );
      };

      /**
       * Per object, its records written without a value a restricted picklist
       * refused, or without an address the target takes for none.
       */
      const withoutFields = new Map<string, WrittenWithoutFields>();

      /**
       * Write rows of an object: its outcomes, one per row, and whether a
       * cancel stopped the write. An aborted upload wrote none of them, a REST
       * write stopped between two batches wrote the records before, which
       * stay in the org and are counted. Any other error is the clone's
       * failure. A record refused on an email or a phone number the clone
       * made unreachable goes again in another form, and one the target holds
       * already is linked to it, or says why it is not (`insertCopies`).
       *
       * @param sourceRecords - The records as read, index-aligned with the rows.
       */
      const write = async (
        objectApiName: string,
        writeRecords: Record<string, unknown>[],
        sourceRecords: readonly Record<string, unknown>[],
      ): Promise<{ outcomes: Awaited<ReturnType<BulkDataWriter['insert']>>; stopped: boolean }> => {
        await asTheyGo(objectApiName, writeRecords, sourceRecords);
        if (writeRecords.length > 0) wrote = true;
        const { outcomes, stoppedBy, writtenWithoutFields } = await prices.wroteWith(
          objectApiName,
          writeRecords,
          new Set((targetFields.get(objectApiName) ?? []).map(({ name }) => name)),
          () =>
            insertCopies({
              objectApiName,
              rows: writeRecords,
              read: sourceRecords,
              fields: targetFields.get(objectApiName) ?? [],
              neutralizer: contactPoints,
              rules: refusingRules,
              lists: requiredLists,
              insert: (rows, calls) => writer.insert(objectApiName, rows, defaultBatchSize, calls),
              stopped: () => abortController.signal.aborted,
              log: this.deps.log,
            }),
        );
        if (stoppedBy) stops.note(stoppedBy, objectApiName);
        if (writtenWithoutFields) {
          withoutFields.set(
            objectApiName,
            addWrittenWithoutFields(withoutFields.get(objectApiName), writtenWithoutFields),
          );
        }
        return { outcomes, stopped: stoppedBy !== undefined };
      };

      /** Leave to the second pass the lookups `newId`, a record of the clone's, went in without. */
      const owe = (
        objectApiName: string,
        newId: string,
        sourceId: string,
        owed: readonly OwedLookup[],
      ): void => {
        for (const { fieldName, sourceRefId } of owed) {
          owedLookups.push({
            objectApiName,
            newId,
            sourceId: sourceId || undefined,
            fieldName,
            sourceRefId,
          });
        }
      };

      /**
       * Count what the target answered for `sourceRecords` into `objectResult`,
       * and map each record written or linked for the objects after it. What
       * a record the clone wrote went in without (`owed`, index-aligned with
       * `sourceRecords`) is left to the second pass; a record the target
       * already held owes nothing: the clone never writes to it.
       */
      const count = (
        outcomes: Awaited<ReturnType<BulkDataWriter['insert']>>,
        sourceRecords: readonly Record<string, unknown>[],
        objectResult: CloneObjectResult,
        owed: ReadonlyArray<readonly OwedLookup[]>,
      ): void => {
        outcomes.forEach((outcome, i) => {
          const sourceId =
            typeof sourceRecords[i]?.['Id'] === 'string' ? sourceRecords[i]['Id'] : '';
          if (outcome.success) {
            objectResult.insertedCount++;
            parents.wrote(objectResult.objectApiName, sourceId);
            if (sourceId && outcome.id) {
              globalIdMap.set(sourceId, outcome.id);
              objectResult.idMappings.push({ sourceId, targetId: outcome.id });
              if (objectResult.objectApiName === EMAIL_MESSAGE) {
                emailTasks.wrote(sourceId, outcome.id);
              }
            }
            if (outcome.id) {
              feedPosts.wrote(objectResult.objectApiName, outcome.id);
              owe(objectResult.objectApiName, outcome.id, sourceId, owed[i] ?? []);
            }
          } else if (outcome.existingId) {
            // Refused because the target holds it, and named: the children
            // link to that record, which the clone never writes to.
            objectResult.linkedCount = (objectResult.linkedCount ?? 0) + 1;
            if (sourceId) {
              globalIdMap.set(sourceId, outcome.existingId);
              objectResult.idMappings.push({ sourceId, targetId: outcome.existingId });
            }
          } else {
            const why = outcome.errors[0] ?? 'Unknown insert error';
            objectResult.failedCount++;
            objectResult.errors.push({ sourceId, message: why });
            notWritten.set(sourceId, { objectApiName: objectResult.objectApiName, why });
          }
        });
      };

      /** Count the rows held back into `objectResult`: failed, each with why. */
      const countHeldBack = (
        held: ReadonlyMap<string, CloneRowHeld>,
        objectResult: CloneObjectResult,
      ): void => {
        for (const [sourceId, why] of held) {
          objectResult.failedCount++;
          objectResult.errors.push({ sourceId, ...why });
          notWritten.set(sourceId, { objectApiName: objectResult.objectApiName, why: why.message });
        }
      };

      /**
       * The emails read a relation of the clone is to tie to a contact, a lead
       * or a user, by their source ids: they go in without the task each
       * names, which the platform deletes as it ties them, and wait for none.
       */
      const emailsToBeTied = async (
        emails: readonly Record<string, unknown>[],
      ): Promise<ReadonlySet<string>> => {
        emailTasks.read(emails);
        if (!tiesEmails || !tasksToCome) return new Set();
        return emailTasks.tiedAmong(
          emails,
          (ids) =>
            relationsOfEmails(
              (soql) => queryAll(sourceConn, soql),
              ids,
              configsByName.get(EMAIL_RELATION)?.whereClause,
            ),
          (id) => globalIdMap.get(id),
          readTarget,
          (id) => isTiedTo(id) && !parents.unwritten(id),
        );
      };

      /**
       * Of the tasks about to be written, those the platform wrote itself,
       * with an email of the clone or as a relation tied one: linked, by the
       * task's source id, and given by an update what the source's holds. A
       * task the platform made none for is not listed; the email on a case
       * that names it, which went in without it, is owed it.
       */
      const tasksOfTheEmails = async (
        sourceRecords: readonly Record<string, unknown>[],
        writeRecords: Record<string, unknown>[],
      ): Promise<EmailTasksLinked> => {
        const fixedIn = (objectApiName: string, field: string): boolean =>
          describeMap.get(objectApiName)?.fields.find((f) => f.name === field)?.updateable ===
          false;
        const said = await emailTasks.link(
          sourceRecords.map((source, i) => ({
            id: String(source['Id']),
            source,
            payload: writeRecords[i],
          })),
          {
            ties: tiesEmails,
            query: readTarget,
            updatable: (field) => !fixedIn(TASK, field),
            makeReady: async (places) => {
              const read = places.map((i) => sourceRecords[i]);
              const rows = places.map((i) => writeRecords[i]);
              // Linked, they are out of the rows settled before the insert: the
              // platform's task was given a contact by its id in the source.
              await parents.settle({ objectApiName: TASK, read, rows, linked: true });
              await asTheyGo(TASK, rows, read, false);
            },
            update: (records, asLeft) => own.update(TASK, records, linkedTo(TASK), { asLeft }),
            gave: (i, sent) => contactPoints?.wrote(TASK, writeRecords[i], { sent }),
            stopped: () => cancelled || abortController.signal.aborted,
          },
        );
        if (said.unread !== undefined) {
          // Not looked up, the tasks go as read, and one may stand beside the
          // platform's.
          this.deps.log(
            `[seed:clone] tasks written with the clone's emails not looked up, written as read: ${said.unread}`,
          );
        }
        // Made for the clone, though not by it: its removal deletes each by its
        // own id, before the email it came with.
        if (said.linked.size > 0) kept?.note(TASK, [...said.linked.values()]);
        for (const [task, email] of said.withoutTheirs) {
          owedLookups.push({
            objectApiName: EMAIL_MESSAGE,
            newId: email.id,
            sourceId: email.source,
            fieldName: EMAIL_TASK_FIELD,
            sourceRefId: task,
            ...(fixedIn(EMAIL_MESSAGE, EMAIL_TASK_FIELD) ? { insertOnly: true } : {}),
          });
        }
        return said;
      };

      /**
       * Of the task or event relations about to be written, those the target
       * already holds for the activity and the record each names — the
       * relation the platform wrote for the activity's who as it took the
       * activity — by the relation's source id. See
       * `existingActivityRelations`. None for another object, or when the
       * target could not be asked.
       *
       * @param withoutAddress - Given the source ids of the relations of emails
       *   the target could not take, their email not holding their address.
       */
      const relationsTheTargetHolds = async (
        objectApiName: string,
        sourceRecords: readonly Record<string, unknown>[],
        writeRecords: Record<string, unknown>[],
        withoutAddress: Set<string>,
      ): Promise<Map<string, string>> => {
        if (ACTIVITY_OF_RELATION[objectApiName] === undefined) return new Map();
        // The target's email holds its addresses made unreachable: as read,
        // the address of its relation was found there no more, and the
        // relation went without it, beside the one the platform wrote.
        makeUnreachable(objectApiName, writeRecords);
        let settled: SettledRelations;
        try {
          settled = await existingActivityRelations(readTarget, objectApiName, writeRecords);
        } catch (err: unknown) {
          // More relations than a read takes: the clone stops, naming the
          // object. Taken for a lookup that failed, every relation of the
          // call went as read, the platform's among them.
          if (err instanceof ReadCutShortError) throw err;
          // Not looked up, the relations go as read, the platform's among
          // them.
          this.deps.log(
            `[seed:clone] ${objectApiName}: the relations the target holds not looked up, written as read: ${extractErrorMessage(err)}`,
          );
          return new Map();
        }
        for (const index of settled.untied.keys()) {
          withoutAddress.add(String(sourceRecords[index]?.['Id']));
        }
        return bySourceId(settled.held, sourceRecords);
      };

      /**
       * Of the relations between contacts and accounts about to be written,
       * those the target holds of a contact with its own account, made as it
       * took the contact. Not looked up, they go as read, and the target
       * refuses each: "This contact already has a relationship with this
       * account".
       */
      const directRelationsTheTargetHolds = async (
        writeRecords: Record<string, unknown>[],
      ): Promise<ClonedDirectRelations | undefined> => {
        const described = describeMap.get(ACCOUNT_CONTACT_RELATION)?.fields ?? [];
        try {
          return await directRelationsOfTheClone({
            rows: writeRecords,
            created: (contactId) => contactsCreated.has(contactId),
            query: readTarget,
            clock: targetClock,
            fixed: new Set(described.filter((f) => f.updateable === false).map(({ name }) => name)),
          });
        } catch (err: unknown) {
          this.deps.log(
            `[seed:clone] ${ACCOUNT_CONTACT_RELATION}: the relations the target made with the ` +
              `contacts not looked up, written as read: ${extractErrorMessage(err)}`,
          );
          return undefined;
        }
      };

      /**
       * Update records the clone linked to; the answers of those sent before
       * a cancel, which then sends nothing more.
       */
      const updateLinked = async (
        objectApiName: string,
        records: Record<string, unknown>[],
        condition?: WriteCondition,
      ): ReturnType<BulkDataWriter['update']> => {
        try {
          return condition
            ? await writer.update(objectApiName, records, defaultBatchSize, { condition })
            : await writer.update(objectApiName, records, defaultBatchSize);
        } catch (updateErr: unknown) {
          if (!(updateErr instanceof WriteCancelledError)) throw updateErr;
          stops.note(updateErr, objectApiName);
          cancelled = true;
          return updateErr.written;
        }
      };
      const linkedTo =
        (objectApiName: string): SendUpdate<OwnRecordUpdated> =>
        (records, condition) =>
          updateLinked(objectApiName, records, condition);

      /**
       * Of the contact roles about to be written, each the platform wrote
       * itself as it took one of the clone's opportunities, for the contact
       * the opportunity went in with (`rolesThePlatformWrote`), by the role's
       * source id: its record is the source's role, linked, given the
       * source's fields it lacks (`giveTheRolesTheirFields`), never sent.
       * Sent, the source's role stood beside the platform's: two primary
       * roles of one contact where the source held one. The record read is
       * kept for the fields it holds (`platformRoles`). Never a role made
       * after the opportunity. None when the target could not be asked, or
       * for an opportunity holding several of its contact made with it: the
       * roles go as read, and the log says why.
       */
      const rolesWrittenWithTheirOpportunity = async (
        sourceRecords: readonly Record<string, unknown>[],
        writeRecords: readonly Record<string, unknown>[],
      ): Promise<Map<string, string>> => {
        if (contactSentWith.size === 0) return new Map();
        const describe = describeMap.get(OPPORTUNITY_CONTACT_ROLE);
        const fields = [...new Set(writeRecords.flatMap((record) => Object.keys(record)))].filter(
          (field) => givenToARole(describe, field),
        );
        let pairedWith: PlatformRolesFound;
        try {
          pairedWith = await rolesThePlatformWrote(
            readTarget,
            writeRecords.map((record, i) => ({
              OpportunityId: record['OpportunityId'],
              [CONTACT_FIELD]: record[CONTACT_FIELD],
              IsPrimary: sourceRecords[i]?.['IsPrimary'],
            })),
            (opportunity) => contactSentWith.get(opportunity),
            fields,
          );
        } catch (err: unknown) {
          this.deps.log(
            `[seed:clone] ${OPPORTUNITY_CONTACT_ROLE}: the roles the platform wrote with the ` +
              `clone's opportunities not looked up, written as read — an opportunity may hold ` +
              `the role of its contact twice: ${extractErrorMessage(err)}`,
          );
          return new Map();
        }
        const { found, alike } = pairedWith;
        if (alike.length > 0) {
          this.deps.log(
            `[seed:clone] ${OPPORTUNITY_CONTACT_ROLE}: ${rolesMadeAlikeWords(alike.length)}`,
          );
          for (const index of alike) {
            contactSentWith.delete(String(writeRecords[index]?.['OpportunityId']));
          }
        }
        const linked = new Map<string, string>();
        for (const [index, record] of found) {
          const sourceId = sourceRecords[index]?.['Id'];
          if (typeof sourceId !== 'string') continue;
          linked.set(sourceId, String(record['Id']));
          platformRoles.set(sourceId, record);
          // One role an opportunity.
          contactSentWith.delete(String(writeRecords[index]?.['OpportunityId']));
        }
        return linked;
      };

      /**
       * Give each role linked to the one the platform wrote the fields of the
       * source's it holds otherwise — its role, which the platform leaves
       * empty — where the target lets them be updated, and return what it
       * refused: a role it refused stays as the platform wrote it, linked all
       * the same. A cancel sends nothing more.
       */
      const giveTheRolesTheirFields = async (
        linkedRows: ReadonlyArray<readonly [Record<string, unknown>, string]>,
        linkedWrites: Record<string, unknown>[],
      ): Promise<CloneObjectResult['rolesRefused']> => {
        const describe = describeMap.get(OPPORTUNITY_CONTACT_ROLE);
        // Linked, they left the rows `write` makes ready: given as read, an
        // address of the source went into the target on the platform's role.
        await makeReadyToGo(OPPORTUNITY_CONTACT_ROLE, linkedWrites);
        const updates: Array<Record<string, unknown> & { Id: string }> = [];
        /** The row each update gives the fields of, counted once the target takes it. */
        const rowOf: Record<string, unknown>[] = [];
        linkedRows.forEach(([row, id], i) => {
          const held = platformRoles.get(String(row['Id'])) ?? {};
          const lacks = Object.entries(linkedWrites[i] ?? {}).filter(
            ([field, value]) =>
              givenToARole(describe, field) &&
              value !== null &&
              value !== undefined &&
              String(held[field] ?? '') !== String(value),
          );
          if (lacks.length === 0) return;
          updates.push({ Id: id, ...Object.fromEntries(lacks) });
          rowOf.push(linkedWrites[i]);
        });
        if (updates.length === 0 || cancelled || abortController.signal.aborted) return undefined;
        const answers = await own.update(
          OPPORTUNITY_CONTACT_ROLE,
          updates,
          linkedTo(OPPORTUNITY_CONTACT_ROLE),
          { asLeft: asThePlatformLeft },
        );
        updates.forEach((update, i) => {
          const sent = takenOf(update, answers[i]);
          if (sent) contactPoints?.wrote(OPPORTUNITY_CONTACT_ROLE, rowOf[i], { sent });
        });
        const refused = updates.flatMap((update, i) =>
          answers[i]?.success ? [] : [`${update.Id}: ${answers[i]?.errors[0] ?? 'not updated'}`],
        );
        if (refused.length > 0) {
          this.deps.log(
            `[seed:clone] ${OPPORTUNITY_CONTACT_ROLE}: linked, and left as the platform wrote ` +
              `them, without the fields of the source's roles: ${refused.slice(0, 3).join(' | ')}`,
          );
        }
        // What a cancel kept from the target is said by the clone's own end.
        const said = answers.filter((answer) => answer && !answer.success);
        if (said.length === 0) return undefined;
        return { records: said.length, refusal: said[0].errors[0] ?? 'not updated' };
      };

      /**
       * The tasks have had their turn, whatever they wrote: the emails that
       * waited for the task each names go in, with the id that task has in the
       * target in place of the source's. Counted with the other emails.
       */
      const writeEmailsAfterTheirTask = async (): Promise<void> => {
        tasksToCome = false;
        let emails = emailsAfterTheirTask.splice(0, emailsAfterTheirTask.length);
        const emailResult = objectResults.find((r) => r.objectApiName === EMAIL_MESSAGE);
        if (emails.length === 0 || !emailResult || cancelled) return;
        if (abortController.signal.aborted) {
          cancelled = true;
          return;
        }
        let writeRecords = emails.map((record) =>
          prepareRecordForWrite(
            EMAIL_MESSAGE,
            record,
            describeMap.get(EMAIL_MESSAGE),
            objectSet,
            globalIdMap,
          ),
        );
        let owed = leaveForTheSecondPass(
          EMAIL_MESSAGE,
          emails,
          writeRecords,
          filledAfter,
          globalIdMap,
        );
        const held = await parents.settle({
          objectApiName: EMAIL_MESSAGE,
          read: emails,
          rows: writeRecords,
        });
        if (held.size > 0) {
          const goes = emails.map((email) => !held.has(String(email['Id'])));
          emails = emails.filter((_, i) => goes[i]);
          writeRecords = writeRecords.filter((_, i) => goes[i]);
          owed = owed.filter((_, i) => goes[i]);
          countHeldBack(held, emailResult);
        }
        const { outcomes, stopped } = await write(EMAIL_MESSAGE, writeRecords, emails);
        count(outcomes, emails, emailResult, owed);
        written.records += emails.length;
        if (stopped) cancelled = true;
      };

      for (let index = 0; index < insertOrder.length; index++) {
        if (abortController.signal.aborted) {
          cancelled = true;
          break;
        }
        const objectApiName = insertOrder[index];
        const objectConfig = configsByName.get(objectApiName)!;
        sendOperationProgress(
          this.deps,
          operationId,
          Math.round((index / insertOrder.length) * 100),
          index,
          insertOrder.length,
          `Cloning ${objectApiName}`,
        );
        written.objects = index;
        this.liveTracker?.updateProgress(
          operationId,
          Math.round((index / insertOrder.length) * 100),
          written.records,
          0,
          `Cloning ${objectApiName}`,
        );

        let read: Record<string, unknown>[];
        try {
          read = await fetcher.fetchRecords(sourceConn, objectApiName, objectConfig.whereClause);
        } catch (fetchErr: unknown) {
          objectLevelFailures++;
          parents.couldNotRead(objectApiName);
          objectResults.push({
            objectApiName,
            sourceCount: 0,
            insertedCount: 0,
            failedCount: 0,
            idMappings: [],
            errors: [{ sourceId: '', message: extractErrorMessage(fetchErr) }],
          });
          continue;
        }

        drafts.read(objectApiName, read);
        parents.read(objectApiName, read);
        if (objectApiName === ACCOUNT) {
          accountsRead = new Set(read.map((account) => String(account['Id'])));
        }
        // What the platform writes itself is never sent — see
        // `writtenByThePlatform` — and neither is what cannot go in without
        // it. Sent, a tracked change is refused, "Cannot directly insert
        // FeedItem with type TrackedChange", and a comment on it goes without
        // the feed item it answers, which it may not leave empty.
        let sourceRecords = leftToThePlatform.keep(
          objectApiName,
          read,
          requiredLookupsOf(
            objectApiName,
            describeMap.get(objectApiName),
            sourceDescribes.get(objectApiName),
          ).map(({ name }) => name),
        );
        parents.notSent(
          read.filter((record) => leftToThePlatform.has(String(record['Id']))),
          'leftToThePlatform',
        );
        let leftOut = read.length - sourceRecords.length;
        const tiedEmails =
          objectApiName === EMAIL_MESSAGE ? await emailsToBeTied(sourceRecords) : new Set<string>();

        let writeRecords = sourceRecords.map((record) =>
          prepareRecordForWrite(
            objectApiName,
            record,
            describeMap.get(objectApiName),
            objectSet,
            globalIdMap,
            tiedEmails.has(String(record['Id'])),
          ),
        );
        // An email's relation goes tied to a record the target holds, or is
        // left to the platform and said so: see `untiedRelations`.
        let emailRelationsUntied = 0;
        /** The relations of emails of an address their email does not hold, by source id: not sent. */
        const withoutAddress = new Set<string>();
        if (objectApiName === EMAIL_RELATION) {
          for (const { Id: id } of sourceRecords) {
            if (emailTasks.unlisted.has(String(id))) withoutAddress.add(String(id));
          }
          writeRecords = writeRecords.filter(
            (_, i) => !withoutAddress.has(String(sourceRecords[i]['Id'])),
          );
          sourceRecords = sourceRecords.filter(({ Id: id }) => !withoutAddress.has(String(id)));
          const tied = writeRecords.every((row) => TIED_TO in row);
          const untied = await untiedRelations(
            sourceRecords.map((row, i) => {
              if (!parents.unwritten(row[TIED_TO])) {
                return { sent: writeRecords[i], read: row[TIED_TO] };
              }
              // A contact the clone read and did not write: tied to nobody,
              // never to the target's own of the same id.
              delete writeRecords[i][TIED_TO];
              return { sent: writeRecords[i], read: undefined };
            }),
            readTarget,
            tied,
          );
          parents.notSent(
            sourceRecords.filter((_, i) => untied.has(i)),
            'leftToThePlatform',
          );
          emailRelationsUntied = [...untied.values()].filter((why) => why.untied).length;
          leftOut += untied.size;
          sourceRecords = sourceRecords.filter((_, i) => !untied.has(i));
          writeRecords = writeRecords.filter((_, i) => !untied.has(i));
        }
        // Left out of every record, and named: see `prepareRecordForWrite`.
        const fieldsNotInTarget = fieldsTheTargetLacks(
          sourceRecords,
          describeMap.get(objectApiName),
          fieldsReadForTheClone(
            objectApiName,
            sourceDescribes.get(objectApiName) ?? { fields: [] },
          ),
        );
        if (fieldsNotInTarget.length > 0) {
          this.deps.log(
            `[INFO] seed:clone ${objectApiName}: ${fieldsNotInTarget.length} field(s) the ` +
              `target does not have left out — ${fieldsNotInTarget.join(', ')}`,
          );
        }
        await prices.matchStandardBook(objectApiName, writeRecords, sourceRecords);
        /**
         * Per record, the lookups it goes in without, filled by the second
         * pass. Taken of every record read, an email held back for its task
         * included: a lookup at one is at a record the clone writes.
         */
        let owed = leaveForTheSecondPass(
          objectApiName,
          sourceRecords,
          writeRecords,
          filledAfter,
          globalIdMap,
        );

        /** The rows not sent, by their source id, with why: counted failed. */
        const notSent = new Map<string, CloneRowHeld>();
        mapCloneRecordTypes(
          objectApiName,
          writeRecords,
          sourceRecordTypes.get(objectApiName) ?? [],
          targetObjects.get(objectApiName)?.recordTypes ?? [],
        ).forEach((why, i) => {
          if (why !== undefined) notSent.set(String(sourceRecords[i]?.['Id']), { message: why });
        });

        // A type closed to the running user in the target refuses every
        // record carrying it with an INVALID_CROSS_REFERENCE_KEY that names
        // the id and not the reason. A clone has no other type to fall back
        // on: the object is held back whole, before any of it is written, with
        // what to change in the target.
        const heldBack = findUnavailableRecordTypes(
          objectApiName,
          writeRecords,
          targetObjects.get(objectApiName)?.recordTypes ?? [],
        );
        if (heldBack.length > 0) {
          objectLevelFailures++;
          objectResults.push({
            objectApiName,
            sourceCount: read.length,
            insertedCount: 0,
            failedCount: sourceRecords.length,
            ...(leftOut > 0 ? { leftToThePlatform: leftOut } : {}),
            ...(emailRelationsUntied > 0 ? { emailRelationsUntied } : {}),
            idMappings: [],
            // Keyed on the first record of each type: the error table needs a
            // distinct row key, and the message counts the rest.
            errors: heldBack.map((use) => {
              const first = sourceRecords.find((_, i) => carriesRecordType(writeRecords[i], [use]));
              return {
                sourceId: typeof first?.['Id'] === 'string' ? first['Id'] : use.recordTypeId,
                message: recordTypeBlockedMessageWithoutMapping(use),
              };
            }),
          });
          // One of a type that is open waits for the closed one with the rest.
          sourceRecords.forEach((record, i) => {
            const use = heldBack.find((one) => carriesRecordType(writeRecords[i], [one]));
            const why = recordTypeBlockedMessageWithoutMapping(use ?? heldBack[0]);
            if (typeof record['Id'] === 'string')
              notWritten.set(record['Id'], { objectApiName, why });
          });
          continue;
        }

        // An email on a case names its task, which the tasks still to write
        // would leave without an id in the target: it waits for them. The
        // others go now, and the platform writes their tasks as it takes them.
        if (objectApiName === EMAIL_MESSAGE && tasksToCome) {
          const waits = sourceRecords.map(
            (record) => !tiedEmails.has(String(record['Id'])) && waitsForItsTask(record),
          );
          emailsAfterTheirTask.push(...sourceRecords.filter((_, i) => waits[i]));
          parents.notSent(emailsAfterTheirTask, 'waiting');
          sourceRecords = sourceRecords.filter((_, i) => !waits[i]);
          writeRecords = writeRecords.filter((_, i) => !waits[i]);
          owed = owed.filter((_, i) => !waits[i]);
        }
        /** Take the rows held back out of those that go. */
        const leaveOutNotSent = (): void => {
          if (notSent.size === 0) return;
          const goes = sourceRecords.map((record) => !notSent.has(String(record['Id'])));
          sourceRecords = sourceRecords.filter((_, i) => goes[i]);
          writeRecords = writeRecords.filter((_, i) => goes[i]);
          owed = owed.filter((_, i) => goes[i]);
        };
        /** Settle the lookups at a record the clone did not write: see `CloneParents`. */
        const settleParents = async (): Promise<void> => {
          const held = await parents.settle({
            objectApiName,
            read: sourceRecords,
            rows: writeRecords,
          });
          for (const [id, why] of held) notSent.set(id, why);
          leaveOutNotSent();
        };

        // The task the platform wrote with one of the clone's emails is the
        // one read from the source: linked, never sent a second time. So is
        // the relation it wrote for a task's or an event's who.
        // And the contact role the platform wrote with one of the clone's
        // opportunities, for the contact it went in with. And the contact it
        // wrote with a person account.
        const personContacts = await personContactsOfTheClone({
          objectApiName,
          rows: sourceRecords,
          target: describeMap.get(objectApiName),
          copied: objectSet,
          ...(accountsRead ? { accountsRead } : {}),
          writtenAs: (sourceId) => globalIdMap.get(sourceId),
          query: readTarget,
        });
        for (const [id, why] of personContacts.heldBack) notSent.set(id, { message: why });
        leaveOutNotSent();
        // Before the target is asked for the relations it holds: asked by the
        // source's ids, one made from the source answers with its own.
        const isRelation =
          objectApiName === ACCOUNT_CONTACT_RELATION ||
          ACTIVITY_OF_RELATION[objectApiName] !== undefined;
        if (isRelation) await settleParents();
        const directRelations =
          objectApiName === ACCOUNT_CONTACT_RELATION
            ? await directRelationsTheTargetHolds(writeRecords)
            : undefined;
        const tasksLinked =
          objectApiName === TASK ? await tasksOfTheEmails(sourceRecords, writeRecords) : undefined;
        /** The relations linked whose contact the clone created, as they would have gone. */
        const relationsOfTheClone: Record<string, unknown>[] = [];
        /** The same relations as read, side by side. */
        const relationsRead: Record<string, unknown>[] = [];
        const linked = directRelations
          ? new Map(
              [...directRelations.linked].map(([i, id]) => [String(sourceRecords[i]?.['Id']), id]),
            )
          : tasksLinked
            ? tasksLinked.linked
            : objectApiName === OPPORTUNITY_CONTACT_ROLE
              ? await rolesWrittenWithTheirOpportunity(sourceRecords, writeRecords)
              : objectApiName === CONTACT
                ? personContacts.linked
                : objectApiName === PRICEBOOK_OBJECT
                  ? await prices.standardBookAmong(sourceRecords)
                  : objectApiName === FEED_ITEM
                    ? bySourceId(
                        await feedPosts.held(readTarget, objectApiName, writeRecords, {
                          rows: sourceRecords,
                          copyOf: (sourceId) => globalIdMap.get(sourceId),
                          ...tellOfIn((soql) => queryAll(sourceConn, soql)),
                        }),
                        sourceRecords,
                      )
                    : await relationsTheTargetHolds(
                        objectApiName,
                        sourceRecords,
                        writeRecords,
                        withoutAddress,
                      );
        // Not among those the platform writes: it writes none of these.
        if (withoutAddress.size > 0) {
          const sent = sourceRecords.map((record) => !withoutAddress.has(String(record['Id'])));
          sourceRecords = sourceRecords.filter((_, i) => sent[i]);
          writeRecords = writeRecords.filter((_, i) => sent[i]);
          owed = owed.filter((_, i) => sent[i]);
        }
        /** Each row linked to, with the id of the record linked in its place. */
        const linkedRows: Array<readonly [Record<string, unknown>, string]> = [];
        /** The rows linked to, as they would have gone: what a role linked is given. */
        const linkedWrites: Record<string, unknown>[] = [];
        if (linked.size > 0) {
          const sent = sourceRecords.map((record) => !linked.has(String(record['Id'])));
          sourceRecords.forEach((record, i) => {
            if (sent[i]) return;
            const id = linked.get(String(record['Id'])) ?? '';
            linkedRows.push([record, id]);
            linkedWrites.push(writeRecords[i]);
            if (directRelations?.isOfTheClone(i)) {
              relationsOfTheClone.push(writeRecords[i]);
              relationsRead.push(record);
            }
            if (directRelations?.isOfTheClone(i) || tasksLinked) {
              owe(objectApiName, id, String(record['Id']), owed[i] ?? []);
              parents.wrote(objectApiName, String(record['Id']));
            }
          });
          sourceRecords = sourceRecords.filter((_, i) => sent[i]);
          writeRecords = writeRecords.filter((_, i) => sent[i]);
          owed = owed.filter((_, i) => sent[i]);
        }
        if (!isRelation) await settleParents();
        // A role the platform wrote is given no lookup of the source's either.
        if (objectApiName === OPPORTUNITY_CONTACT_ROLE && linkedRows.length > 0) {
          const roles = linkedRows.map(([row]) => row);
          await parents.settle({ objectApiName, read: roles, rows: linkedWrites, linked: true });
          for (const { Id: id } of roles) parents.wrote(objectApiName, String(id));
        }

        // Reading an object takes a while: a cancel that came meanwhile is
        // honoured before any of it is written.
        if (abortController.signal.aborted) {
          cancelled = true;
          break;
        }
        const statuses = await drafts.startAsDrafts(objectApiName, writeRecords);
        // The standard prices go in calls of their own, before the others:
        // a product takes a price of its own only once it has a standard one.
        const priced = await prices.settle(objectApiName, writeRecords, sourceRecords);
        if (priced) {
          const [rows, records, lookups] = [writeRecords, sourceRecords, owed];
          writeRecords = priced.order.map((i) => rows[i]);
          sourceRecords = priced.order.map((i) => records[i]);
          owed = priced.order.map((i) => lookups[i]);
        }
        const first = priced?.standardFirst || writeRecords.length;
        let { outcomes, stopped } = await write(
          objectApiName,
          writeRecords.slice(0, first),
          sourceRecords.slice(0, first),
        );
        if (first < writeRecords.length && !stopped) {
          const others = await write(
            objectApiName,
            writeRecords.slice(first),
            sourceRecords.slice(first),
          );
          outcomes = outcomes.concat(others.outcomes);
          stopped = others.stopped;
        }
        outcomes.forEach((outcome, i) => {
          const status = statuses[i];
          if (status && outcome.success && outcome.id)
            drafts.owe(objectApiName, outcome.id, status);
        });
        if (stopped) {
          cancelled = true;
          if (outcomes.length === 0) break;
        }
        // The platform writes a role of the contact an opportunity goes in
        // with, as it creates it: noted for the roles' turn.
        if (objectApiName === OPPORTUNITY) {
          outcomes.forEach((outcome, i) => {
            const contact = writeRecords[i]?.[CONTACT_FIELD];
            if (outcome.success && outcome.id && outcome.created !== false) {
              if (typeof contact === 'string' && contact !== '') {
                contactSentWith.set(outcome.id, contact);
              }
            }
          });
        }
        if (objectApiName === CONTACT) {
          for (const { success, id } of outcomes) if (success && id) contactsCreated.add(id);
        }
        /** What the relations of contacts with their own accounts were given, and what each kept. */
        let relationsSaid: CloneObjectResult['directRelations'];
        if (directRelations && linkedRows.length > 0) {
          await asTheyGo(objectApiName, relationsOfTheClone, relationsRead, false);
          relationsSaid = await directRelations.give(
            (records, condition) =>
              cancelled || abortController.signal.aborted
                ? Promise.resolve([])
                : updateLinked(objectApiName, records, condition),
            (row, sent) => contactPoints?.wrote(objectApiName, row, { sent }),
          );
        }
        let rolesRefused: CloneObjectResult['rolesRefused'];
        if (objectApiName === OPPORTUNITY_CONTACT_ROLE && linkedRows.length > 0) {
          await currencies.convert(
            objectApiName,
            describeMap.get(objectApiName),
            linkedWrites,
            linkedRows.map(([row]) => row),
            false,
          );
          rolesRefused = await giveTheRolesTheirFields(linkedRows, linkedWrites);
        }
        // The relation the platform wrote for an event's who is no invitee,
        // and holds no answer: one the event also invited gets the flag back,
        // and its answer — status, response, when it responded — where the
        // target lets them be updated, until the cancel. What the cancel kept
        // from a relation is said with the rest: the note was dropped when it
        // came, and the relations stayed linked without their flag unsaid.
        // See `giveLinkedRelationsTheirFlags`.
        let linkedWithout: LinkedWithoutField[] = tasksLinked?.without ?? [];
        if (linkedRows.length > 0 && !tasksLinked) {
          const describe = describeMap.get(objectApiName);
          linkedWithout = await relationsLeftWithoutFields(
            objectApiName,
            linkedRows,
            (field) => describe?.fields.find((f) => f.name === field)?.updateable !== false,
            (records) =>
              own.update(objectApiName, records, linkedTo(objectApiName), {
                asLeft: asThePlatformLeft,
              }),
            () => cancelled || abortController.signal.aborted,
          );
        }
        const withoutNote = linkedWithoutNote(linkedWithout);
        if (withoutNote) this.deps.log(`[seed:clone] ${objectApiName}: ${withoutNote}`);

        const objectResult: CloneObjectResult = {
          objectApiName,
          sourceCount: read.length,
          insertedCount: 0,
          failedCount: 0,
          linkedCount: linked.size,
          ...([OPPORTUNITY_CONTACT_ROLE, CONTACT, TASK, FEED_ITEM].includes(objectApiName) &&
          linked.size > 0
            ? { writtenByThePlatform: linked.size }
            : {}),
          ...(rolesRefused ? { rolesRefused } : {}),
          ...(objectApiName === FEED_ITEM && feedPosts.notLookedUp
            ? { postsNotLookedUp: feedPosts.notLookedUp }
            : {}),
          ...(objectApiName === FEED_ITEM && feedPosts.notTied > 0
            ? { postsNotTied: feedPosts.notTied }
            : {}),
          ...(linkedWithout.length > 0 ? { linkedWithout } : {}),
          ...(relationsSaid ? { directRelations: relationsSaid } : {}),
          ...(leftOut > 0 ? { leftToThePlatform: leftOut } : {}),
          ...(emailRelationsUntied > 0 ? { emailRelationsUntied } : {}),
          ...(withoutAddress.size > 0 ? { emailRelationsWithoutAddress: withoutAddress.size } : {}),
          ...(fieldsNotInTarget.length > 0 ? { fieldsNotInTarget } : {}),
          idMappings: [],
          errors: [],
        };
        for (const [sourceId, targetId] of linked) {
          globalIdMap.set(sourceId, targetId);
          objectResult.idMappings.push({ sourceId, targetId });
        }
        count(outcomes, sourceRecords, objectResult, owed);
        if (priced) linkPricesLeftOut(objectResult, priced, globalIdMap);
        countHeldBack(notSent, objectResult);
        objectResults.push(objectResult);
        written.records += sourceRecords.length;
        if (cancelled) break;
        if (objectApiName === TASK) await writeEmailsAfterTheirTask();
      }
      // Emails still waiting for the task each names — the tasks' turn ended
      // before they were written — go in with what the clone could give them.
      await writeEmailsAfterTheirTask();

      // Once every object is written, the lookups the insert left empty are
      // filled in: the records they name are in the target now. A clone the
      // cancel stopped — during its last write too — writes nothing more, and
      // says how many it left empty, and why; one cancelled during the pass
      // stops between two calls, and says what it had filled and what it left.
      let secondPass: CloneSecondPass | undefined;
      if (owedLookups.length > 0) {
        if (abortController.signal.aborted) cancelled = true;
        secondPass = cancelled
          ? secondPassCancelledBefore(owedLookups)
          : await fillOwedLookups({
              owed: owedLookups,
              idMap: globalIdMap,
              notWritten,
              targetConn,
              targetOrgId: parsed.targetOrgId,
              own,
              // Their dates are the clone's own now, and a removal reads them
              // so, not as changes since the clone.
              filled: (objectApiName, id) => kept?.wroteAgain(objectApiName, [id]),
              splitting,
              kept,
              stopped: () => abortController.signal.aborted,
              report: (step) => {
                sendOperationProgress(
                  this.deps,
                  operationId,
                  100,
                  written.records,
                  written.records,
                  step,
                );
                this.liveTracker?.updateProgress(operationId, 100, written.records, 0, step);
              },
            });
        // Cancelled during the pass: the clone ends as a cancelled one does.
        if (abortController.signal.aborted) cancelled = true;
      }

      // The orders and contracts written as drafts get their status back, once
      // the products an order takes only as a draft are in. The records are
      // the clone's own, and a removal reads the update so.
      const statuses = await drafts.giveBack(
        (objectApiName, records, stillDraft) =>
          own.update(objectApiName, records, linkedTo(objectApiName), { asLeft: stillDraft }),
        () => cancelled || abortController.signal.aborted,
      );
      for (const [objectApiName, ids] of statuses.givenBack) kept?.wroteAgain(objectApiName, ids);
      if (abortController.signal.aborted) cancelled = true;

      // Said on the object's line: the records went in, owned by someone else.
      for (const objectResult of objectResults) {
        const leftDraft = statuses.leftDraft.get(objectResult.objectApiName);
        if (leftDraft) objectResult.statusesLeftDraft = leftDraft;
        const givenShort = statuses.givenShort.get(objectResult.objectApiName);
        if (givenShort) objectResult.statusesGivenShort = givenShort;
        const counted = lookupsNotCarried.get(objectResult.objectApiName);
        if (counted) {
          objectResult.lookupsNotCarried = [...counted].map(([field, records]) => ({
            field,
            records,
          }));
        }
        // And without the values its restricted picklists refused.
        const without = withoutFields.get(objectResult.objectApiName);
        if (without) objectResult.writtenWithoutFields = without;
        // And without a record the clone did not write, or under the one the
        // target holds with the same id.
        Object.assign(objectResult, parents.saidOf(objectResult.objectApiName));
        // And in another currency, the target not holding theirs active.
        const replaced = currencies.replacedOf(objectResult.objectApiName);
        if (replaced.length > 0) objectResult.currenciesReplaced = replaced;
        // And the order products and prices that take an amount of the target's.
        Object.assign(objectResult, prices.saidOf(objectResult.objectApiName));
        // And without the picklist values the target's lists do not hold.
        const changed = picklists.changedOf(objectResult.objectApiName);
        if (changed.length > 0) {
          objectResult.picklistValuesChanged = changed;
          this.deps.log(
            `[INFO] seed:clone ${objectResult.objectApiName}: picklist values not written as ` +
              `read, the target's lists not holding them: ${clonePicklistsLine(changed)}`,
          );
        }
        // And without the encrypted fields read masked.
        const masked = encryptedLeftOut.get(objectResult.objectApiName);
        if (masked) {
          objectResult.encryptedLeftOut = [...masked].sort();
          Object.assign(objectResult, encryptedUnreadOf(maskedOf));
        }
        // And what a limit of the target's automation cost its records, then
        // their updates: the second pass went by the writer's sizes.
        const limitCost = writer.limitCost(objectResult.objectApiName, 'insert');
        if (limitCost) objectResult.limitCost = limitCost;
        const ofUpdates = writer.limitCost(objectResult.objectApiName, 'update');
        if (ofUpdates) objectResult.limitCostOfUpdates = ofUpdates;
      }
      const totalSourceRecords = objectResults.reduce((sum, r) => sum + r.sourceCount, 0);
      const totalInserted = objectResults.reduce((sum, r) => sum + r.insertedCount, 0);
      const totalLinked = objectResults.reduce((sum, r) => sum + (r.linkedCount ?? 0), 0);
      const totalLeftToThePlatform = objectResults.reduce(
        (sum, r) => sum + (r.leftToThePlatform ?? 0),
        0,
      );
      const totalFailed = objectResults.reduce((sum, r) => sum + r.failedCount, 0);
      const reached: CloneExecutionResult['status'] =
        totalFailed === 0 && objectLevelFailures === 0
          ? 'success'
          : totalInserted + totalLinked > 0
            ? 'partial'
            : 'failure';
      // Every record in but a lookup the second pass left empty, or an order
      // left a draft: the target holds the records without the links between
      // them, which a 'success' in the history and Live Ops hid behind the
      // panel's warning alone.
      const lookupsLeftEmpty = secondPass !== undefined && secondPass.filled < secondPass.owed;
      /** What the clone did with the email addresses and phone numbers it wrote. */
      const said = contactPointsReport();
      // A clone the cancel stopped did not write every object it was for.
      const incomplete =
        cancelled ||
        lookupsLeftEmpty ||
        statuses.leftDraft.size > 0 ||
        // Linked, and without what the source holds of it: what the target
        // refused of a contact's own relation, of a role, of an invitation.
        objectResults.some(
          (r) =>
            directRelationsFell(r.directRelations) ||
            r.rolesRefused !== undefined ||
            r.linkedWithout !== undefined,
        );
      /** Why its own file stopped the clone, no cancel asked for; undefined otherwise. */
      const stoppedByFile = cancelled ? stops.said()[0] : undefined;
      const status =
        stoppedByFile !== undefined
          ? endedByItsFile(totalInserted > 0, kept?.callBroke?.())
          : incomplete && reached === 'success'
            ? 'partial'
            : reached;
      // Kept whole before the page is answered, a stopped clone's too: what
      // it wrote can be taken back from its results, or from Seed's History.
      const keptAll = await this.endKept(kept, operationId, { status, cancelled });
      kept = undefined;
      // The checkpoint taken first, kept once a record went, deleted when none did.
      const checkpointInfo = await settleSeedCheckpoint(
        this.beforeRunCheckpoints,
        taken,
        wrote,
        this.deps.log,
        `seed:clone:execute ${operationId}`,
      );
      taken = undefined;
      stops.tell(objectResults);
      const cameTo = new Set(objectResults.map((r) => r.objectApiName));
      const notReached = insertOrder.filter((name) => cancelled && !cameTo.has(name));
      const result: CloneExecutionResult = {
        status,
        objectResults,
        totalSourceRecords,
        totalInserted,
        totalLinked,
        ...(totalLeftToThePlatform > 0 ? { totalLeftToThePlatform } : {}),
        totalFailed,
        ...mayHaveWrittenOf(
          objectResults.map(({ errors }) => errors.map(({ message }) => message)),
        ),
        ...(secondPass ? { secondPass } : {}),
        ...own.said(),
        durationMs: Date.now() - startedAt,
        ...(cancelled ? { cancelled: true } : {}),
        ...(notReached.length > 0 ? { notReached } : {}),
        ...(stoppedByFile !== undefined ? { stoppedByFile } : {}),
        contactPoints: said,
        ...(keptAll && created > 0 ? { runId: operationId } : {}),
      };
      unrecorded = false;
      // Stopped by the user: cancelled once it wrote a row or had one refused,
      // stopped under the code of a run cancelled before it wrote otherwise,
      // as a Sync run is recorded. It was recorded partial, as a clone the org
      // refused part of is. Stopped by its file, nobody asked for it: as it
      // ended, under the code that names why, as a CSV import is.
      const touched = totalInserted + totalFailed > 0;
      const audited: AuditOutcome = !cancelled
        ? result.status
        : !touched
          ? 'stopped'
          : stoppedByFile === undefined
            ? 'cancelled'
            : result.status;
      recordWriteRun(this.deps, {
        ...cloneRun(run, audited, objectResults, said, cancelled),
        ...(audited === 'stopped' || stoppedByFile !== undefined
          ? { code: stops.code(RUN_CANCELLED) }
          : {}),
        ...(checkpointInfo?.state === 'taken' ? { checkpointId: checkpointInfo.checkpointId } : {}),
      });
      /** Why the clone ended failed — it wrote nothing — or nothing when it did not. */
      const cloneFailed =
        !cancelled && result.status === 'failure' ? 'No record could be cloned.' : undefined;

      /** What it went through, for Live Operations: how many the source held is not known. */
      const wentThrough = { records: totalInserted + totalLinked + totalFailed };
      /** How a clone stopped before its end was listed; undefined for one that reached it. */
      let stoppedAs: ReturnType<typeof endStoppedRun> | undefined;
      if (cancelled) {
        stoppedAs = endStoppedRun(
          this.deps,
          { registry: this.registry, liveTracker: this.liveTracker },
          operationId,
          {
            why: stoppedByFile,
            wrote: status !== 'failure',
            counts: { totalInserted, totalFailed },
            wentThrough,
          },
        );
      } else {
        sendOperationCompleted(this.deps, operationId, {
          status: result.status,
          totalInserted,
          totalFailed,
        });
        if (cloneFailed !== undefined) {
          this.liveTracker?.fail(operationId, cloneFailed, wentThrough);
        } else if (result.status === 'partial') {
          this.liveTracker?.partial(operationId, undefined, wentThrough);
        } else {
          this.liveTracker?.complete(operationId, wentThrough);
        }
      }
      // With the checkpoint taken first, or its deletion, beside the result.
      const answered = { ...result, ...(checkpointInfo ? { checkpoint: checkpointInfo } : {}) };
      const response = buildResponse(this.deps, msg, 'seed:clone:execute:response', answered);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} status=${result.status}`);
      // In the registry as everywhere else: resolved, a clone that wrote
      // nothing was listed completed and announced as such.
      const failedFor = stoppedAs === 'failure' ? stoppedByFile : cloneFailed;
      settle(failedFor === undefined ? undefined : new Error(failedFor));
    } catch (err: unknown) {
      // The checkpoint taken first, kept once a record went, deleted when none did.
      const settled = await settleSeedCheckpoint(
        this.beforeRunCheckpoints,
        taken,
        wrote,
        this.deps.log,
        `seed:clone:execute ${operationId}`,
      );
      if (unrecorded) {
        recordWriteRun(this.deps, {
          ...cloneRun(run, 'failure', objectResults, contactPointsReport(), false),
          ...(settled?.state === 'taken' ? { checkpointId: settled.checkpointId } : {}),
        });
      }
      // What it created before it failed stays removable, the clone ended failed.
      const keptAll = await this.endKept(kept, operationId, {
        status: 'failure',
        cancelled: false,
      });
      // Single failure emission: `operation:failed` only (same convention as
      // seed:execute / sync:execute — the webview consumes that channel).
      const message =
        settled?.state === 'deleted'
          ? `${extractErrorMessage(err)} ${BEFORE_RUN_DELETED_WORDS}`
          : extractErrorMessage(err);
      this.deps.log(`[ERR] seed:clone:execute: ${message}`);
      // The page says what became of the checkpoint itself, in its language.
      sendOperationFailed(this.deps, operationId, extractErrorMessage(err), true, {
        context: failure,
        extraPayload: {
          code: message.startsWith(GUARD_BLOCKED_PREFIX)
            ? CLONE_FAILURE_CODES.guardBlocked
            : CLONE_FAILURE_CODES.failed,
          ...connectionToldOf(err),
          ...(settled ? { checkpoint: settled } : {}),
          // What it had written by then, and its deletion, under the error.
          ...(keptAll && created > 0 ? { runId: operationId } : {}),
        },
      });
      // Nothing when the clone was stopped before it was listed.
      this.liveTracker?.fail(operationId, message);
      settle(err);
    }
  }
}

/**
 * Why a clone was refused before it wrote anything, for the logs: the emails
 * its records would make the target send past what it has left today, and the
 * ways out. The page says it from the figures, in its language.
 *
 * @param also - What else refuses the clone, said before "Nothing was written."
 */
function cloneEmailsRefusal(figures: SeedEmailRefusalFigures, also?: string): string {
  const ways = [
    `narrow the filters of ${figures.objects.join(', ')} or leave them out`,
    `turn off ${figures.senders.map((name) => `"${name}"`).join(', ')}`,
    ...figures.bypasses.map(
      (way) =>
        'give the user the clone writes as ' +
        (way.permissionSet
          ? `the permission set ${way.permissionSet}, whose ${way.permission}`
          : `a permission set holding ${way.permission}, which`) +
        ' keeps them quiet',
    ),
  ];
  return (
    `The clone was refused before it wrote anything: its records would make ${figures.org} ` +
    `send about ${emailsOfLimit(figures.emails, figures.limit)}, ${figures.remaining} of ${figures.max} left today. ` +
    'Past what is left, a flow that sends in the save refuses its record ' +
    "(CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails stop for the rest of the day. " +
    `To clone them, ${ways.join('; or ')}. ${also ? `${also} ` : ''}Nothing was written.`
  );
}

/** The records of the target found for rows, by the index of each, by the id each row was read under. */
function bySourceId(
  held: ReadonlyMap<number, string>,
  sourceRecords: readonly Record<string, unknown>[],
): Map<string, string> {
  return new Map(
    [...held].flatMap(([index, id]): Array<[string, string]> => {
      const sourceId = sourceRecords[index]?.['Id'];
      return typeof sourceId === 'string' ? [[sourceId, id]] : [];
    }),
  );
}

/** The records of an object a stopped clone had read and never sent; nothing when it sent them all. */
function notSentOf(result: CloneObjectResult): { notSent?: number } {
  const { sourceCount, insertedCount, failedCount, linkedCount = 0 } = result;
  const notSent =
    sourceCount - insertedCount - failedCount - linkedCount - (result.leftToThePlatform ?? 0);
  return notSent > 0 ? { notSent } : {};
}

/**
 * A clone as the audit trail records it: per object, what it wrote and what the
 * org refused, and — from its own source→target mappings, linked records
 * included — how many records it gave a counterpart in the target.
 *
 * @param contactPoints - What it did with the email addresses and phone numbers.
 * @param cancelled - Whether a stop cut it: the records it had read and never sent are counted.
 */
function cloneRun(
  run: WriteRun,
  outcome: AuditOutcome,
  objectResults: readonly CloneObjectResult[],
  contactPoints: ForgeContactPointsReport,
  cancelled: boolean,
): WriteRun {
  return {
    ...run,
    // Beside what the run's gate said of its emails.
    details: { ...run.details, ...contactPointsAudit(contactPoints).details },
    outcome,
    objects: objectResults.map((result) => ({
      ...emptyCounts(result.objectApiName),
      created: result.insertedCount,
      failed: result.failedCount,
      ...(cancelled ? notSentOf(result) : {}),
      ...(result.writtenWithoutFields
        ? { writtenWithoutFields: result.writtenWithoutFields.rows }
        : {}),
    })),
    carried: Object.fromEntries(
      objectResults.map((result) => [result.objectApiName, result.idMappings.length]),
    ),
  };
}

/**
 * The lookups the rows of an object may not leave empty, as the target's
 * describe gives them, of those the source's describe has: what ties a row to
 * one it cannot go in without. One reading for the preview and the clone, so
 * the preview counts what the clone sends.
 *
 * The rows are read by the fields the source describes, and the preview asks
 * the source for them by these lookups. One only the target has holds no value
 * in any row read: named in the preview's query, it put a field the source
 * lacks there, which the source refuses, "No such column".
 *
 * @param describe - The target's describe of the object.
 * @param sourceDescribe - The source's, which the rows are read by.
 */
function requiredLookupsOf(
  objectApiName: string,
  describe: DescribeSObjectResultLike | undefined,
  sourceDescribe: DescribeSObjectResultLike | undefined,
): RequiredLookup[] {
  const read = new Set((sourceDescribe?.fields ?? []).map((field) => field.name));
  return (describe?.fields ?? [])
    .filter(
      (field) =>
        field.type === 'reference' &&
        read.has(field.name) &&
        isRequiredLookup(objectApiName, field.name, field.nillable),
    )
    .map((field) => ({ name: field.name, referenceTo: field.referenceTo ?? [] }));
}

/**
 * An object's describe in one org of the clone, or an error that names the
 * object and the org: the org's answer — "NOT_FOUND: The requested resource
 * does not exist" — names neither.
 */
async function describedIn<T>(
  org: 'source' | 'target',
  objectApiName: string,
  describe: () => Promise<T>,
): Promise<T> {
  try {
    return await describe();
  } catch (err: unknown) {
    const why = extractErrorMessage(err);
    if (org === 'target' && isNotFound(err, why))
      throw new ObjectNotInTargetError(objectApiName, why);
    throw new Error(`${objectApiName} could not be described in the ${org} org: ${why}`);
  }
}

/**
 * The code `seed:clone:error` carries for a preview of an object the target
 * does not show: it has no such object, or the user SandForge connects as
 * there may not see it.
 */
const OBJECT_NOT_IN_TARGET = 'OBJECT_NOT_IN_TARGET';

/** A preview's objects the target's describe answered NOT_FOUND for, the first's answer as `why`. */
class ObjectNotInTargetError extends Error {
  /** Every object it names, in the order the preview was asked them. */
  readonly objectApiNames: readonly string[];

  constructor(
    objectApiNames: string | readonly string[],
    readonly why: string,
  ) {
    const names = typeof objectApiNames === 'string' ? [objectApiNames] : objectApiNames;
    const one = names.length === 1;
    const named = one
      ? names[0]
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const them = one ? 'it' : 'them';
    super(
      `${named} ${one ? 'is' : 'are'} not in the target org, or the user SandForge connects as ` +
        `there may not see ${them} (${why}): untick ${them} to clone the others, or deploy ` +
        `${them} to the target first (Compare, Deploy from Diff) and give that user access to ` +
        `${them}.`,
    );
    this.objectApiNames = names;
    this.name = 'ObjectNotInTargetError';
  }

  /** The first object it names: what a refusal named before it named them all. */
  get objectApiName(): string {
    return this.objectApiNames[0] ?? '';
  }
}

/**
 * Whether a describe failed because the org shows no such object: the REST
 * API's NOT_FOUND, "The requested resource does not exist", for an object the
 * org lacks and for one the user may not see alike.
 */
function isNotFound(err: unknown, message: string): boolean {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return (
    code === 'NOT_FOUND' ||
    /\bNOT_FOUND\b|requested resource does not exist|INVALID_TYPE/.test(message)
  );
}

/**
 * The target's describe of each object with only the lookups a value is read
 * for: those the source's describe has too, each at the objects both orgs let
 * it name. What the order goes by.
 *
 * The clone reads the fields the source describes and writes those the target
 * does (`prepareRecordForWrite`). A lookup only the target has is never read,
 * and every record goes in without it: ordered by it, the clone wrote its
 * objects in an order no value asked for, and its preview promised a second
 * pass the run never made. One only the source has is read and left out of
 * every record, and named apart (`lookupsOnlyTheSourceHas`). A polymorphic
 * lookup the source lets name fewer objects holds no id of the others.
 * Whether a record may leave a lookup empty, and whether an update can set
 * it, is the target's to say: it takes the records.
 */
function lookupsBothHave(
  targetDescribes: ReadonlyMap<string, DescribeSObjectResultLike>,
  sourceDescribes: ReadonlyMap<string, DescribeSObjectResultLike>,
): Map<string, DescribeSObjectResultLike> {
  return new Map(
    [...targetDescribes].map(([objectApiName, target]) => {
      const read = new Map(
        (sourceDescribes.get(objectApiName)?.fields ?? []).map((field) => [
          field.name,
          field.referenceTo ?? [],
        ]),
      );
      const fields = target.fields.flatMap((field) => {
        if (field.type !== 'reference') return [field];
        const named = read.get(field.name) ?? [];
        const referenceTo = (field.referenceTo ?? []).filter((name) => named.includes(name));
        return referenceTo.length > 0 ? [{ ...field, referenceTo }] : [];
      });
      return [objectApiName, { fields }];
    }),
  );
}

/** The lookups of `edges` as the preview lists them, in the order their objects are written. */
function cloneLookups(edges: readonly AutopilotEdge[], order: readonly string[]): CloneLookup[] {
  const position = new Map(order.map((name, index) => [name, index]));
  return edges
    .map((edge) => ({ objectApiName: edge.to, field: edge.fieldApiName, referenceTo: edge.from }))
    .sort((a, b) => (position.get(a.objectApiName) ?? 0) - (position.get(b.objectApiName) ?? 0));
}

/**
 * The lookups between the clone's objects that the source's describe has and
 * the target's does not, in the order their objects are written.
 *
 * The run writes only the fields the target describes (`prepareRecordForWrite`),
 * so the values of such a lookup are not written, and neither its order nor
 * its second pass goes by it. A target describe that lists no field says
 * nothing of what the target lacks, to the run either. A lookup no record is
 * created with is written in neither org, and is not named.
 *
 * @param order - The objects of the clone, as the run writes them.
 */
function lookupsOnlyTheSourceHas(
  order: readonly string[],
  sourceDescribes: ReadonlyMap<string, DescribeSObjectResultLike>,
  targetDescribes: ReadonlyMap<string, DescribeSObjectResultLike>,
): CloneLookup[] {
  const objectSet = new Set(order);
  return order.flatMap((objectApiName) => {
    const inTarget = describedFields(targetDescribes.get(objectApiName));
    if (!inTarget) return [];
    return (sourceDescribes.get(objectApiName)?.fields ?? [])
      .filter(
        (field) => field.type === 'reference' && holdsAValueSet(field) && !inTarget.has(field.name),
      )
      .flatMap((field) =>
        (field.referenceTo ?? [])
          .filter((referenceTo) => objectSet.has(referenceTo))
          .map((referenceTo) => ({ objectApiName, field: field.name, referenceTo })),
      );
  });
}

/**
 * The lookups the target's describe of an object requires that the source's
 * describe does not have, wherever they point, in the order their objects are
 * written.
 *
 * The fetcher reads the fields the source describes, so no record read holds
 * a value for such a lookup — a master-detail, or a custom lookup made
 * required, deployed to the target alone — and the target refuses every
 * record of its object, "REQUIRED_FIELD_MISSING". One the platform sets when
 * a record is created without it, as an owner, and one no record is created
 * with, are not asked of the clone. A describe that lists no field says
 * nothing of what its org lacks.
 *
 * @param order - The objects of the clone, as the run writes them.
 */
function requiredLookupsOnlyTheTargetHas(
  order: readonly string[],
  targetDescribes: ReadonlyMap<string, DescribeSObjectResultLike>,
  sourceDescribes: ReadonlyMap<string, DescribeSObjectResultLike>,
): CloneLookup[] {
  return order.flatMap((objectApiName) => {
    const inSource = describedFields(sourceDescribes.get(objectApiName));
    if (!inSource) return [];
    return (targetDescribes.get(objectApiName)?.fields ?? [])
      .filter(
        (field) =>
          field.type === 'reference' &&
          !inSource.has(field.name) &&
          field.createable !== false &&
          field.defaultedOnCreate !== true &&
          isRequiredLookup(objectApiName, field.name, field.nillable),
      )
      .flatMap((field) =>
        (field.referenceTo ?? []).map((referenceTo) => ({
          objectApiName,
          field: field.name,
          referenceTo,
        })),
      );
  });
}

/** A record the clone read that did not go in: its object, and what the target refused it with. */
interface RecordNotWritten {
  objectApiName: string;
  why: string;
}

/** A lookup a record goes in without, and the source id it named: the second pass fills it. */
interface OwedLookup {
  fieldName: string;
  sourceRefId: string;
}

/**
 * Take out of each record the lookups the second pass fills, and say which
 * each one owes.
 *
 * A lookup the order writes before the object it points at — one of a cycle —
 * goes in empty whatever it names: the records of that object are not read
 * yet, and the second pass says which it could not fill, as Forge's does. A
 * lookup at a record of the object itself goes in empty when the clone writes
 * that record, which the insert writing both cannot name yet; one at a record
 * the clone does not write is left in place here, as any lookup at a record
 * the clone did not copy: `cloneParents.ts` settles it next, by asking the
 * target whether it holds that record, as two sandboxes of one production can.
 *
 * @param payloads - The records to write, index-aligned with `sourceRecords`;
 *   the lookups owed are removed from them.
 * @returns Per record, index-aligned, the lookups it owes and the source ids they named.
 */
function leaveForTheSecondPass(
  objectApiName: string,
  sourceRecords: readonly Record<string, unknown>[],
  payloads: Record<string, unknown>[],
  filledAfter: readonly AutopilotEdge[],
  idMap: ReadonlyMap<string, string>,
): OwedLookup[][] {
  const ofObject = filledAfter.filter((edge) => edge.to === objectApiName);
  const atLater = new Set(
    ofObject.filter((edge) => edge.from !== objectApiName).map((edge) => edge.fieldApiName),
  );
  const fields = new Set(ofObject.map((edge) => edge.fieldApiName));
  const written = new Set(
    sourceRecords.map((record) => record['Id']).filter((id) => typeof id === 'string'),
  );
  return payloads.map((payload, index) => {
    const owed: OwedLookup[] = [];
    for (const field of fields) {
      const value = sourceRecords[index]?.[field];
      if (typeof value !== 'string' || value === '' || idMap.has(value)) continue;
      if (!(field in payload)) continue;
      if (!atLater.has(field) && !written.has(value)) continue;
      delete payload[field];
      owed.push({ fieldName: field, sourceRefId: value });
    }
    return owed;
  });
}

/**
 * The second pass: fill in the lookups the records went in without, now that
 * the records they name are in the target — Forge's pass 2 (`CycleFkPatcher`),
 * one update per record however many lookups it owes, in calls of at most two
 * hundred, saying which it could not fill and why: the record named was never
 * cloned, or the target refused the update. The updates go as Forge sends its
 * own, duplicate rules waived: a copy looks like the record it was made from,
 * and a rule that also runs on edit would refuse setting a lookup on it.
 * Loaded when a clone owes one, so Forge's pipeline stays off the activation
 * path.
 *
 * @param input.notWritten - The records the clone read and the target does not
 *   hold for it, by source id: a lookup left empty at one names it, with why.
 * @param input.splitting - The clone's sizes and smaller calls, which its
 *   records went by: a call a limit of the target's automation refuses goes
 *   again smaller.
 * @param input.kept - The clone's recorder: each update is kept in its file
 *   while it is out, for the clone's removal, and noted as its inserts are,
 *   for a rewind of the org to wait for.
 * @param input.own - The clone's own records, read right before each call: a
 *   lookup someone set since stays, and is told to it.
 * @param input.filled - Told of each record the target took an update of.
 * @param input.stopped - Whether the clone was cancelled, asked before each
 *   call: the pass sends none after it, and counts what it left.
 */
async function fillOwedLookups(input: {
  owed: readonly PendingFkUpdate[];
  idMap: ReadonlyMap<string, string>;
  notWritten: ReadonlyMap<string, RecordNotWritten>;
  targetConn: Awaited<ReturnType<typeof getJsforceConnection>>;
  targetOrgId: string;
  own: OwnRecords;
  filled: (objectApiName: string, id: string) => void;
  splitting: LimitSplitting;
  kept: Pick<SeedRunRecorder, 'updating' | 'callsOut'> | undefined;
  stopped: () => boolean;
  report: (step: string) => void;
}): Promise<CloneSecondPass> {
  const { owed, targetConn } = input;
  const [{ patchCycleFkUpdates }, { RecordsNotWritten }] = await Promise.all([
    import('../../modules/forge/stages/CycleFkPatcher.js'),
    import('../../modules/forge/stages/recordsNotWritten.js'),
  ]);
  const refused = new RecordsNotWritten(true);
  for (const id of new Set(owed.map(({ sourceRefId }) => sourceRefId))) {
    const why = input.notWritten.get(id)?.why;
    if (why !== undefined) refused.noteOne(id, why);
  }
  let leftAsSet = 0;
  /** The lookups an update was sent of, or that someone set since: those a stop did not leave. */
  const settled = new Set<string>();
  const settle = (update: Readonly<Record<string, unknown>>): void => {
    for (const field of Object.keys(update)) settled.add(`${String(update['Id'])}.${field}`);
  };
  const unfilled = await patchCycleFkUpdates({
    pendingFkUpdates: owed,
    remapper: input.idMap,
    leftOut: (lookup) =>
      refused.leftEmptyAt(lookup, input.notWritten.get(lookup.sourceRefId)?.objectApiName),
    updateRecords: async (_orgId, objectApiName, records, condition) => {
      records.forEach(settle);
      const answer = await updateKept(input.kept, objectApiName, records, () =>
        targetConn.sobject(objectApiName).update(records as unknown as Array<{ Id: string }>, {
          allowRecursive: true,
          headers: { ...recordWriteHeaders(), ...conditionHeaders(condition) },
        }),
      );
      return (Array.isArray(answer) ? answer : [answer]).map((result, index) => {
        const id = records[index]?.['Id'];
        return {
          id: result.id ?? (typeof id === 'string' ? id : ''),
          success: result.success,
          errors: (result.success ? [] : result.errors).map(formatSaveError),
        };
      });
    },
    targetOrgId: input.targetOrgId,
    target: input.own.org,
    onLeftAsSet: (objectApiName, update) => {
      leftAsSet += Object.keys(update).length - 1;
      settle(update);
      input.own.keep(objectApiName, update);
    },
    onPatched: (objectApiName, update) => input.filled(objectApiName, String(update['Id'])),
    enabled: true,
    splitting: input.splitting,
    stopped: input.stopped,
    onProgress: (event) => input.report(event.message),
  });
  // One someone set since is owed no more: it is said apart.
  return {
    owed: owed.length - leftAsSet,
    filled: owed.length - leftAsSet - (unfilled?.failedCount ?? 0),
    samples: (unfilled?.samples ?? []).map(({ recordSummary, messages }) => ({
      record: recordSummary,
      messages,
    })),
    ...(input.stopped()
      ? leftEmptyByField(
          owed.filter(
            ({ newId, fieldName, sourceRefId }) =>
              !settled.has(`${newId}.${fieldName}`) && input.idMap.has(sourceRefId),
          ),
        )
      : {}),
  };
}

/**
 * The second pass of a clone a cancel stopped before it: no lookup filled,
 * and why, in the words the pass itself gives when a cancel stops it partway
 * (`patchCycleFkUpdates`). It gave none, and read as a pass whose every
 * update the target had refused.
 */
function secondPassCancelledBefore(owed: readonly PendingFkUpdate[]): CloneSecondPass {
  const objects = [...new Set(owed.map((update) => update.objectApiName))];
  return {
    owed: owed.length,
    filled: 0,
    samples: [
      {
        record: `${objects.join(', ')}: ${owed.length} lookup${owed.length === 1 ? '' : 's'} not sent`,
        messages: ['The run was cancelled before they were filled in: they stay empty.'],
      },
    ],
    cancelledBefore: true,
    ...leftEmptyByField(owed),
  };
}

/**
 * The fields the target's describe of an object lists, or `null` when it
 * lists none: a describe that could not say, not an object without fields.
 */
function describedFields(describe: DescribeSObjectResultLike | undefined): Set<string> | null {
  const names = new Set((describe?.fields ?? []).map((field) => field.name));
  return names.size > 0 ? names : null;
}

/**
 * The fields read of an object that the target's describe of it does not
 * have, sorted: left out of every record, and named in the result.
 *
 * @param readForItself - Those the clone reads to tell the rows apart, never to write.
 */
function fieldsTheTargetLacks(
  records: readonly Record<string, unknown>[],
  describe: DescribeSObjectResultLike | undefined,
  readForItself: readonly string[] = [],
): string[] {
  const described = describedFields(describe);
  if (!described) return [];
  const lacking = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (key !== 'Id' && !described.has(key) && !readForItself.includes(key)) lacking.add(key);
    }
  }
  return [...lacking].sort();
}

/** Keep only the first `maxFields` non-null fields of a sample record. */
function trimSampleRecord(
  record: Record<string, unknown>,
  maxFields: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (Object.keys(out).length >= maxFields) break;
    if (value === null || value === undefined || value === '') continue;
    out[key] = value;
  }
  return out;
}

/**
 * Build the record to write on the target org: drops the source `Id` (insert
 * path forbids it) and remaps in-set reference fields through the running
 * sourceId -> targetId map. References to source records that were not cloned
 * (out of set, or parent failed) are left untouched — Salesforce rejects them
 * with an explicit per-record error, which is surfaced in the object result.
 *
 * A field the target's describe says no record is created with is left out:
 * the platform sets it, and refuses the whole record that carries one —
 * "Unable to create/update fields: …", as Sync and Autopilot learnt on real
 * orgs. The fetcher reads every lookup, and in a real target a feed item has
 * two it cannot be created with (`InsertedById`, which every row holds, and
 * `BestCommentId`), a comment two as well (`InsertedById`, `ParentId`): sent,
 * no feed item and no comment could have gone in.
 *
 * So is a lookup the platform fills in itself, though a record can be created
 * with it: an email's task, unless the email is on a case. Sent with the id
 * read from the source, the email is refused, "you cannot modify this field".
 * See `lookupsThePlatformFills`.
 *
 * And so is a field the target's describe does not have at all. The fetcher
 * reads the fields the SOURCE describes, and the target can lack one — a
 * custom field not deployed there, a feature not turned on — which the org
 * refuses a record for, whole. Forge writes only the fields both orgs
 * describe; the clone leaves such a field out the same way and names it in
 * the result (`fieldsTheTargetLacks`).
 *
 * And so are the fields an account's kind cannot hold, business or person
 * (`leaveOutForAccountKind`), and the second of two prices the platform takes
 * one of, which it computes from the other (`exclusiveFieldsToDrop`).
 */
/** The object whose records the platform writes a contact role with. */
const OPPORTUNITY = 'Opportunity';

/**
 * Whether a role linked to the one the platform wrote is given `field` of
 * the source's: one the target's describe of the role names and lets be
 * updated, but the two that pair it with the platform's record.
 */
function givenToARole(describe: DescribeSObjectResultLike | undefined, field: string): boolean {
  if (field === 'OpportunityId' || field === CONTACT_FIELD) return false;
  const described = describe?.fields.find((f) => f.name === field);
  return described !== undefined && described.updateable !== false;
}

function prepareRecordForWrite(
  objectApiName: string,
  record: Record<string, unknown>,
  describe: DescribeSObjectResultLike | undefined,
  objectSet: Set<string>,
  idMap: Map<string, string>,
  tied = false,
): Record<string, unknown> {
  const setByThePlatform = new Set(
    (describe?.fields ?? []).filter((f) => f.createable === false).map((f) => f.name),
  );
  const described = describedFields(describe);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'Id' || setByThePlatform.has(key)) continue;
    if (described && !described.has(key)) continue;
    out[key] = value;
  }
  if (describe) {
    for (const field of describe.fields) {
      if (field.type !== 'reference') continue;
      if (!(field.referenceTo ?? []).some((r) => objectSet.has(r))) continue;
      const value = out[field.name];
      if (typeof value === 'string' && idMap.has(value)) {
        out[field.name] = idMap.get(value);
      }
    }
  }
  for (const field of lookupsThePlatformFills(objectApiName, out, tied)) delete out[field];
  leaveOutForAccountKind(objectApiName, record, out, describe);
  for (const field of exclusiveFieldsToDrop(objectApiName, out)) delete out[field];
  return out;
}
