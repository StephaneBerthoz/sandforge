import type { CsvValidationResult, PayloadOf, RunCheckpointTaken } from '@sandforge/shared';
import { guardTierOf, orgDisplayName } from '@sandforge/shared';
import type {
  HandlerDeps,
  DomainHandler,
  InboundRequest,
  OperationFailureContext,
} from './HandlerTypes.js';
import type { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import {
  buildResponse,
  sendHandlerError,
  sendOperationStarted,
  sendOperationProgress,
  sendOperationCompleted,
  sendOperationFailed,
  robustnessConfigOf,
  bulkManagerOf,
  PRODUCTION_GUARD_MISSING,
  GUARD_REFUSAL,
  guardBlockedError,
  guardRefusalCode,
} from './HandlerTypes.js';
import { validatePayload, seedCsvPayloadSchema } from '../validatePayload.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { keyPrefixesOnce } from '../../core/common/keyPrefixes.js';
import type { WrittenWithoutFields } from '../../core/common/refusedFields.js';
import {
  API_BUDGET_EXCEEDED,
  apiBudgetCheckOf,
  apiBudgetRefusal,
  automationReadRequests,
  checkpointPartOf,
  checkpointScopeStop,
  confirmationApiOf,
  confirmationStorageOf,
  countedStorageBytes,
  deliverabilityPartOf,
  limitsOfOrg,
  readApiBudget,
  readDataStorage,
  storageCheckOf,
  storageCountedOf,
  storageCountedWords,
  storageRoomMB,
  type ApiBudget,
  type DataStorage,
} from '../../modules/forge/ForgeRunGate.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { importRequestsEstimate, importRunReads } from '../../modules/seed/seedStorage.js';
import { refusalReadsOf } from '../../modules/forge/stages/refusalReads.js';
import { duplicateRulesOf } from '../../modules/seed/seedDuplicateRules.js';
import {
  NO_APEX_IN_PRODUCTION,
  readEmailDeliverability,
  runEmailsOf,
} from '../../modules/forge/targetDeliverability.js';
import { RUN_CANCELLED, contactPointsAudit } from '../../modules/forge/forgeAudit.js';
import { BEFORE_RUN_DELETED_WORDS } from '../../modules/checkpoint/beforeRunCheckpoint.js';
import type { BeforeRunCheckpoints } from '../../modules/checkpoint/beforeRunCheckpoint.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { removalOrg } from '../../modules/forge/ForgeRunRemoval.js';
import { datesIn } from '../../modules/forge/movedDates.js';
import { TimeoutManager } from '../../core/engine/TimeoutManager.js';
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
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import { CsvValidator } from '../../modules/seed/CsvValidator.js';
import { csvCellValue, csvRowsToSend } from '../../modules/seed/csvCells.js';
import { withoutEmailsNamingNothing } from '../../modules/seed/csvEmailRows.js';
import { withArchivedActivities } from '../../modules/dataops/archivedActivities.js';
import { queryAll } from '../../core/common/soqlQueryHelper.js';
import type { DescribeField } from '../../modules/seed/describeField.js';
import { BulkDataWriter } from '../../modules/sync/BulkDataWriter.js';
import { splitAllowanceAnswerOf } from '../../core/common/governorLimit.js';
import { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';
import { writeStops } from '../../core/engine/callLines.js';
import { organizationIdsNowOf } from './organizationIdNow.js';
import { endedByItsFile, endStoppedRun } from './stoppedRunEnd.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { consultProductionGuard } from '../../core/precheck/consultProductionGuard.js';
import { emptyCounts, noteRunBegun, recordWriteRun } from '../../modules/audit/auditTrail.js';
import type { WriteRun } from '../../modules/audit/auditTrail.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import type { SeedRunCreations, SeedRunRecorder } from '../../modules/seed/SeedRunCreations.js';
import { keepOrgClock } from '../../modules/sync/clockReadings.js';
import { keepRunUser } from '../../modules/sync/runUser.js';
import { seedWriterCalls } from '../../modules/seed/seedRunCalls.js';
import {
  CsvContactPointsUnread,
  readCsvContactPoints,
  type CsvContactPoints,
} from '../../modules/seed/csvContactPoints.js';
import { describedOnce, readCsvListedValues } from '../../modules/seed/csvListedValues.js';

/** Message types handled by SeedCsvHandler. */
const SEED_CSV_TYPES = new Set(['seed:csv:validate', 'seed:csv:execute']);

/** Max error strings returned in the execute response (bounds postMessage size). */
const MAX_RESPONSE_ERRORS = 100;

/** Why an import the cancel stopped before its first row was stopped, as the audit trail records it. */
const IMPORT_CANCELLED = 'IMPORT_CANCELLED';

/** How long the read of what the target runs on the object imported may take, as a seed's may. */
const AUTOMATION_TIMEOUT_MS = 60_000;

/** The code of an import refused for the data storage its rows take. */
const CSV_STORAGE_EXCEEDED = 'CSV_STORAGE_EXCEEDED';

/** MB as a refusal says them: rounded up, two decimals under 10. */
function megabytesWords(mb: number): string {
  const factor = mb < 10 ? 100 : 10;
  return String(mb <= 0 ? 0 : Math.ceil(mb * factor - 1e-9) / factor);
}

/**
 * How many of an import's rows the storage left holds, by the size its gate
 * gives them: what one part of a split file may hold. Counted on what the
 * gate counts as left (`storageRoomMB`): what `/limits` says less the half MB
 * its rounding may add and what runs from this machine wrote that it has not
 * counted yet, as a fit counts it: counted on the whole MB it says, a part of
 * the size the refusal named could be refused again.
 */
function rowsThatFit(
  objectApiName: string,
  rows: number,
  storage: Pick<DataStorage, 'remainingMB' | 'uncountedWrites'>,
): number {
  const perRow = rows > 0 ? countedStorageBytes(objectApiName, { rows }) / rows : 0;
  const room = storageRoomMB(storage);
  return perRow > 0 ? Math.max(0, Math.floor((room * 1024 * 1024) / perRow)) : 0;
}

/**
 * Domain handler for the CSV import wizard (`seed:csv:*`).
 *
 * The webview pre-parses the file with PapaParse and posts typed rows, so the
 * extension validates against the live describe metadata (CsvValidator) and
 * writes through BulkDataWriter (REST batches / Bulk API with retry):
 *   seed:csv:validate -> seed:csv:validate:response (CsvValidationResult)
 *   seed:csv:execute  -> seed:csv:execute:response  { insertedCount, failedCount, errors, runId?, contactPoints?, limitCost? }
 * Validation failures are reported on `seed:csv:error`; execute failures on
 * `operation:failed` (same convention as seed:execute / sync:execute).
 *
 * What an import creates is kept as a seed's is (`SeedRunCreations`), as each
 * call goes and answers, under the request's id: the response names it, and
 * the import is taken back from its results or from Seed's History by the
 * removal a seed takes (`seed:remove`).
 */
export class SeedCsvHandler implements DomainHandler {
  /** @param deps - Injected handler dependencies. */
  private registry?: BackgroundOperationRegistry;
  /** What the Monitor's Live Operations panel lists, with a Cancel for each run. */
  private liveTracker?: LiveOperationTracker;

  constructor(private readonly deps: HandlerDeps) {}

  /**
   * Inject the shared registry so CSV imports are cancellable.
   * Called from ExtensionHandlers, same as SeedOpsHandler.
   */
  setRegistry(registry: BackgroundOperationRegistry): void {
    this.registry = registry;
  }

  /** Inject the tracker the Monitor's Live Operations panel lists. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /** Where what each import creates is kept, as a seed's is: see `SeedRunCreations`. */
  private runCreations?: SeedRunCreations;

  /** The imports this window is writing now, by the id what they create is kept under. */
  private readonly runningRuns = new Set<string>();

  /**
   * Where each import keeps what it creates, as it writes it, for its removal
   * from the results or Seed's History: what an import wrote could not be
   * taken back from SandForge.
   */
  setRunCreations(store: SeedRunCreations): void {
    this.runCreations = store;
  }

  /** Whether the import kept under `runId` is still writing, in this window. */
  isRunning(runId: string): boolean {
    return this.runningRuns.has(runId);
  }

  /**
   * The checkpoints of this window, which an import asked to take one of the
   * object it writes before its first write (Checkpoint first) takes it
   * through, as a seed does. Unset, such an import is refused, nothing written.
   */
  setBeforeRunCheckpoints(checkpoints: BeforeRunCheckpoints): void {
    this.beforeRunCheckpoints = checkpoints;
  }

  /** See {@link setBeforeRunCheckpoints}. */
  private beforeRunCheckpoints?: BeforeRunCheckpoints;

  /**
   * Reads what the target runs as the import's records go in, for the scope
   * of the checkpoint it takes first: a reader of the handler's own, over its
   * connections, loaded on its first read, as the clone's.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };

  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /** Another reader of what the target runs than the handler's own. */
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
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!SEED_CSV_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'seed:csv:validate':
        await this.handleValidate(msg);
        return true;
      case 'seed:csv:execute':
        await this.handleExecute(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * Note how an import ended with what it created, and let it be removed: the
   * calls kept what each created as it answered. A store that cannot keep it
   * all is said, and the import ends as it did.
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
        `[WARN] seed:csv:execute ${operationId}: what the import created could not all be kept, ` +
          `so deleting it may leave some of it in the org: ${extractErrorMessage(err)}`,
      );
      return false;
    } finally {
      this.runningRuns.delete(operationId);
    }
  }

  /**
   * An import stopped for its checkpoint once it was announced, before its
   * first row: recorded as stopped under its code, the take's own beside it,
   * and said on both channels; its Stop while the take read ends it as an
   * import cancelled before its first row ends.
   */
  private stoppedForCheckpoint(
    msg: InboundRequest,
    run: WriteRun,
    err: SeedCheckpointStopped,
    failure: OperationFailureContext,
  ): void {
    const { operationId } = run;
    if (err.code === RUN_CANCELLED) {
      recordWriteRun(this.deps, {
        ...run,
        outcome: 'stopped',
        source: undefined,
        code: IMPORT_CANCELLED,
      });
      this.registry?.abort(operationId);
      sendOperationCompleted(this.deps, operationId, {
        aborted: true,
        insertedCount: 0,
        failedCount: 0,
      });
      this.liveTracker?.cancel(operationId, { records: 0 });
      const answered: PayloadOf<'seed:csv:execute:response'> = {
        insertedCount: 0,
        failedCount: 0,
        errors: [],
        cancelled: true,
      };
      this.deps.broker.postToWebview(
        buildResponse(this.deps, msg, 'seed:csv:execute:response', answered),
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
    sendHandlerError(this.deps, 'seed:csv:execute', 'seed:csv:error', msg, err, {
      code: err.code,
      retryable: false,
      ...(takeRefusal !== undefined ? { extraPayload: beside } : {}),
    });
    sendOperationFailed(this.deps, operationId, err.message, false, {
      context: failure,
      authored: true,
      extraPayload: { code: err.code, ...beside },
    });
    this.liveTracker?.fail(operationId, err.message);
  }

  /** Validate mapped CSV rows against the target object's live describe metadata. */
  private async handleValidate(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedCsvPayloadSchema, msg, 'seed:csv:error', this.deps);
    if (!parsed) return;

    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const describe = await conn.describe(parsed.objectApiName);
      checkApiLimits(conn.limitInfo, `seed:csv:validate describe ${parsed.objectApiName}`);

      const validator = new CsvValidator();
      const result: CsvValidationResult = validator.validate(
        parsed.records,
        parsed.columnMappings,
        describe.fields as unknown as DescribeField[],
        parsed.externalIdField,
        parsed.objectApiName,
      );

      const response = buildResponse(this.deps, msg, 'seed:csv:validate:response', result);
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} valid=${result.valid}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'seed:csv:validate', 'seed:csv:error', msg, err);
    }
  }

  /** Import mapped CSV rows into the target org via BulkDataWriter. */
  private async handleExecute(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(seedCsvPayloadSchema, msg, 'seed:csv:error', this.deps);
    if (!parsed) return;
    // A row the check found a misread cell in, sent on with Proceed Anyway, is
    // refused here on its own, and counted with those the org refuses. The
    // others alone are weighed, asked about and announced.
    let { rows: sentRows, refused: notSent } = csvRowsToSend(parsed.records, parsed.columnMappings);
    const operationId = msg.id;
    const failure: OperationFailureContext = {
      module: 'seed',
      operation: msg.type,
      objectName: parsed.objectApiName,
    };

    // A throwaway `new AbortController()` was handed to BulkDataWriter, so its
    // signal could never fire and the import was never registered —
    // execution:abort answered "Operation not found" and the load ran on.
    const abortController = new AbortController();
    // Why a write stopped with no cancel: said, and recorded under its code (`writeStops`).
    const stops = writeStops(abortController.signal);
    let settle: (err?: unknown) => void = () => {};
    const tracked = new Promise<void>((resolve, reject) => {
      settle = (err) => (err === undefined ? resolve() : reject(err));
    });
    // The registry attaches its own handlers; this only prevents an unhandled
    // rejection when no registry has been injected.
    tracked.catch(() => {});
    this.registry?.register(operationId, 'csv', 'CSV import', tracked, abortController);

    /** The run as the audit trail records it, once it ends. */
    const run: WriteRun = {
      action: 'seed_csv_import',
      module: 'seed',
      operationId,
      orgId: parsed.orgId,
      outcome: 'failure',
      source: { origin: 'csv' },
    };
    /**
     * True from the moment the import is announced until its end is recorded:
     * a failure before it wrote nothing, and a run is recorded once.
     */
    let unrecorded = false;
    /** What keeps what the import creates, from its first write until it ended. */
    let kept: SeedRunRecorder | undefined;
    /** Records the import created, as its calls answered: an upsert's rows the org created. */
    let created = 0;
    /** The checkpoint the import took first, until it is settled. */
    let taken: RunCheckpointTaken | undefined;
    /** Whether the import sent a row to the org: its checkpoint is kept once it did. */
    let wrote = false;
    /** What it does with the email addresses and phone numbers of its rows, once read. */
    let contactPoints: CsvContactPoints | undefined;

    try {
      // Production guard check on target org (mirror SyncOpsHandler), and no
      // import without it.
      const guard = this.deps.infraServices?.productionGuard;
      if (!guard) {
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: PRODUCTION_GUARD_MISSING.code,
        });
        // On seed:csv:error too, which the page's request waits on: sent
        // `operation:failed` alone, the page waited out its two minutes.
        sendHandlerError(
          this.deps,
          'seed:csv:execute',
          'seed:csv:error',
          msg,
          new Error(PRODUCTION_GUARD_MISSING.message),
          { code: PRODUCTION_GUARD_MISSING.code, retryable: false },
        );
        sendOperationFailed(this.deps, operationId, PRODUCTION_GUARD_MISSING.message, false, {
          context: failure,
          extraPayload: { code: PRODUCTION_GUARD_MISSING.code },
        });
        // Registered already, like a declined run: settled, or it stays listed.
        settle(new Error(PRODUCTION_GUARD_MISSING.message));
        return;
      }
      const targetOrg = this.deps.orgManager.getOrg(parsed.orgId);
      const guardRequest = {
        orgId: parsed.orgId,
        orgTier: guardTierOf(targetOrg),
        operation: (parsed.externalIdField ? 'upsert' : 'insert') as 'upsert' | 'insert',
        objectName: parsed.objectApiName,
        recordCount: sentRows.length,
        module: 'seed',
      };
      const { check, decision } = await consultProductionGuard(guard, guardRequest);
      run.guard = decision;
      if (decision === 'refused' || decision === 'declined') {
        recordWriteRun(this.deps, { ...run, outcome: 'stopped', source: undefined });
      }
      if (decision === 'refused') {
        throw guardBlockedError(check.blockedReason ?? check.impactSummary);
      }
      if (decision === 'declined') {
        const declined = 'Operation cancelled by user (confirmation declined).';
        // On seed:csv:error too, which the page's request waits on, with the
        // code every write path declines with.
        sendHandlerError(
          this.deps,
          'seed:csv:execute',
          'seed:csv:error',
          msg,
          new Error(declined),
          {
            code: GUARD_REFUSAL.declined,
          },
        );
        sendOperationFailed(this.deps, operationId, declined, false, { context: failure });
        // Registered before the question was asked: left unsettled, the
        // import stayed listed as running for the rest of the session.
        settle(new Error(declined));
        return;
      }

      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      // An email that names a task the org does not hold is kept back too: it
      // would go in, and nobody could delete it.
      ({ rows: sentRows, refused: notSent } = await withoutEmailsNamingNothing(
        { rows: sentRows, refused: notSent },
        {
          objectApiName: parsed.objectApiName,
          records: parsed.records,
          mappings: parsed.columnMappings,
          query: (soql) => queryAll(withArchivedActivities(conn), soql),
          keyPrefixes: keyPrefixesOnce(() => conn.describeGlobal()),
        },
      ));
      const targetName = orgDisplayName(targetOrg, parsed.orgId);
      /** Refuse the import before it is announced, nothing written, under its code. */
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
        sendHandlerError(this.deps, 'seed:csv:execute', 'seed:csv:error', msg, new Error(message), {
          code,
          retryable: false,
          ...(checkpointRefusal !== undefined ? { extraPayload: beside } : {}),
        });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: failure,
          authored: true,
          extraPayload: { code, ...beside },
        });
        settle(new Error(message));
      };

      // The target's describe of the object: its contact points and the
      // spelling of its picklists read the same one.
      const described = describedOnce(() => conn.describe(parsed.objectApiName));

      // Which fields of the object hold an email address or a phone number,
      // from the target's own describe, before anything is asked: the rows go
      // in with them unreachable unless the import keeps them as the file
      // holds them. Unread, the import is refused, nothing written.
      try {
        contactPoints = await readCsvContactPoints({
          keep: parsed.keepContactPoints === true,
          objectApiName: parsed.objectApiName,
          describe: described.read,
          ...(parsed.externalIdField ? { matchField: parsed.externalIdField } : {}),
          refusalReads: refusalReadsOf(conn),
        });
      } catch (err: unknown) {
        if (!(err instanceof CsvContactPointsUnread)) throw err;
        refuse(err.code, err.message);
        return;
      }

      // The values of its restricted picklists, written as the target spells them.
      const spellAsTarget = await readCsvListedValues({
        columnMappings: parsed.columnMappings,
        describe: described.read,
        ...(parsed.externalIdField ? { matchField: parsed.externalIdField } : {}),
        log: (message) => this.deps.log(message),
      });

      // What the target's automation does as the rows go in, read once for
      // the emails and the checkpoint alike: no record read, nothing kept.
      const reader = this.targetAutomation;
      const writes = seedImportWrites([parsed.objectApiName], Boolean(parsed.externalIdField));
      const read = await new TimeoutManager(AUTOMATION_TIMEOUT_MS)
        .withTimeout('csv automation', () => reader.read(parsed.orgId, [parsed.objectApiName]))
        .catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
      if (typeof read.unread === 'string') {
        this.deps.log(
          `[WARN] seed:csv:execute ${operationId}: what the org runs on ` +
            `${parsed.objectApiName} could not be read (${read.unread}): it is asked about its ` +
            'emails, and a checkpoint holds the object alone',
        );
      }
      // Whether the target delivers the emails of what runs as the rows go
      // in, read only when something may send one, and asked with the
      // import's one question. No Apex runs in a production org. The rows'
      // addresses go in under `.invalid`, unless the import keeps them as the
      // file holds them, which the question then says.
      const emailsOfRun = await runEmailsOf({
        read,
        writes,
        readDeliverability: () =>
          guardTierOf(targetOrg) === 'production'
            ? Promise.resolve(NO_APEX_IN_PRODUCTION)
            : readEmailDeliverability(conn),
        accepted: false,
        target: targetName,
        run: 'seed',
        keepsAddresses: parsed.keepContactPoints === true,
      });
      const emailsAsked = emailsOfRun.gate.verdict === 'asks';

      // The checkpoint asked first, scoped from the object the import writes
      // and what that automation creates. Refused, or unread, the import is
      // refused before anything is asked or written.
      let checkpoint: SeedCheckpointPlanned | undefined;
      if (parsed.checkpointFirst !== undefined) {
        try {
          checkpoint = await scopeSeedCheckpoint(this.beforeRunCheckpoints, {
            module: 'seed',
            orgId: parsed.orgId,
            operationId,
            written: [parsed.objectApiName],
            running: seedImportRunning(read, writes),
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

      // The import's Bulk API jobs against the daily API requests the org has
      // left, before anything is written: an import into an org whose
      // integrations had used the day's requests stopped part way through.
      // An org that would not say is said in the log, and holds nothing back.
      // With a checkpoint asked, its requests among them, and the storage
      // read from the same answer, for its question to say; so for the
      // question about the emails.
      const limits: DataStorage | { unread: string } = await readDataStorage(
        limitsOfOrg(conn, parsed.orgId),
      ).catch((err: unknown) => ({ unread: extractErrorMessage(err) }));
      const budget: ApiBudget | { unread: string } | undefined = !('unread' in limits)
        ? limits.dailyApiRequests
        : await readApiBudget(conn).catch((err: unknown) => ({
            unread: extractErrorMessage(err),
          }));
      // The file's rows against the data storage the org has left, before
      // anything is written: read for the question alone, the storage held
      // back no import, and a file of a few thousand rows into a Developer
      // Edition ran until the org answered STORAGE_LIMIT_EXCEEDED, part of it
      // in. An upsert may update what the org holds, which takes no room: its
      // question says the storage, and nothing refuses it.
      const storage = storageCheckOf(
        {
          storageBytes: countedStorageBytes(parsed.objectApiName, {
            rows: sentRows.length,
          }),
        },
        limits,
      );
      if (!parsed.externalIdField && storage.verdict === 'exceeds') {
        const rows = sentRows.length;
        const fitting = rowsThatFit(parsed.objectApiName, rows, storage);
        const counted = storageCountedOf(storage);
        // None fits under half a MB left, what `/limits` may round up: no
        // part of a split file would go in, and the way out is the room.
        const wayOut =
          fitting > 0
            ? `room for about ${fitting} of them: split the file and import one part at a ` +
              'time, freeing data storage in between as needed.'
            : `room for none of them: free data storage in ${targetName}, then import it again.`;
        const message =
          `The import was refused before it wrote anything: its ${rows} rows take about ` +
          `${megabytesWords(storage.estimateMB)} MB of data storage, and ${targetName} has ` +
          `${storage.remainingMB} MB left of ${storage.maxMB} MB` +
          `${storageCountedWords(counted, targetName)}, ${wayOut} Nothing was written.`;
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: CSV_STORAGE_EXCEEDED,
        });
        const figures = {
          org: targetName,
          rows,
          fitting,
          estimateMB: storage.estimateMB,
          remainingMB: storage.remainingMB,
          maxMB: storage.maxMB,
          ...counted,
        };
        sendHandlerError(this.deps, 'seed:csv:execute', 'seed:csv:error', msg, new Error(message), {
          code: CSV_STORAGE_EXCEEDED,
          retryable: false,
          extraPayload: figures,
        });
        sendOperationFailed(this.deps, operationId, message, false, {
          context: failure,
          authored: true,
          extraPayload: { code: CSV_STORAGE_EXCEEDED, ...figures },
        });
        settle(new Error(message));
        return;
      }
      // The rows priced as the writer sends them: past the Bulk API
      // threshold one job, and every row again by REST when a duplicate rule
      // watches the object, or may — the writer sends what a rule refused in
      // the job again so —, as the automation read above found the rules;
      // what the run reads of the org as it writes them; and that read
      // itself, as it says what it sent.
      const api = apiBudgetCheckOf(
        {
          run:
            importRequestsEstimate(
              [{ objectApiName: parsed.objectApiName, rows: sentRows.length }],
              {
                threshold: robustnessConfigOf(this.deps).bulk.threshold,
                perCall: this.deps.services?.getSandforgeSetting?.('seed.defaultBatchSize', 200),
                duplicateRules: duplicateRulesOf(read),
              },
            ) +
            importRunReads(described.sent(), automationReadRequests(read)) +
            datesIn(parsed.orgId).readsAtMost([{ rows: sentRows.length }]),
          ...checkpointPartOf(checkpoint?.planned),
          ...deliverabilityPartOf(emailsOfRun.ofRun),
        },
        budget,
      );
      if (api.verdict === 'unread') {
        this.deps.log(
          `[WARN] seed:csv:execute ${operationId}: the daily API requests the org has left ` +
            `could not be read (${api.unread})`,
        );
      }
      // The writer sends again the rows the org refuses for a lock, which no
      // estimate made before the write counts: said, as Sync's gate says it.
      const overBudget = apiBudgetRefusal(
        api,
        orgDisplayName(targetOrg, parsed.orgId),
        LOCK_RESENDS_NOT_COUNTED,
      );
      if (overBudget) {
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: API_BUDGET_EXCEEDED,
        });
        sendHandlerError(
          this.deps,
          'seed:csv:execute',
          'seed:csv:error',
          msg,
          new Error(overBudget),
          { code: API_BUDGET_EXCEEDED, retryable: false },
        );
        sendOperationFailed(this.deps, operationId, overBudget, false, {
          context: failure,
          authored: true,
          extraPayload: { code: API_BUDGET_EXCEEDED },
        });
        settle(new Error(overBudget));
        return;
      }

      // A checkpoint asked first is asked about before anything is taken or
      // written, its cost that of the target's whole tables: declined, or
      // with nobody to answer for it, the import writes nothing. So are the
      // emails of a target that delivers them all or would not say: going on
      // is the accord to send them.
      let emailsAccepted = false;
      if (checkpoint || emailsAsked) {
        const rows = sentRows.length;
        const answer = await guard.confirmRun({
          stage: 'write',
          module: 'seed',
          org: targetName,
          orgTier: guardTierOf(targetOrg),
          objects: [{ objectApiName: parsed.objectApiName, rows }],
          total: rows,
          storage: confirmationStorageOf(
            storageCheckOf(
              { storageBytes: countedStorageBytes(parsed.objectApiName, { rows }) },
              limits,
            ),
          ),
          ...confirmationApiOf(api),
          ...(checkpoint ? { checkpoint: checkpoint.planned } : {}),
          ...emailsOfRun.gate.confirmation,
        });
        if (answer !== 'confirmed') {
          const stop = emailsOfRun.gate.stop;
          if (answer !== 'declined' && !checkpoint && stop) refuse(stop.code, stop.message);
          else {
            refuse(
              answer === 'declined' ? SEED_WRITE_DECLINED : PIPELINE_SEED_REFUSAL.unanswered,
              answer === 'declined'
                ? 'The import was cancelled before it wrote anything. Nothing was written.'
                : `The import needed an answer before it wrote — the checkpoint it takes first ` +
                    `reads whole tables of ${targetName} — and there was no one to ask. Nothing ` +
                    'was written.',
            );
          }
          return;
        }
        emailsAccepted = emailsAsked;
      }
      run.details = emailsAuditDetails({ read: emailsOfRun, accepted: emailsAccepted }).details;

      sendOperationStarted(
        this.deps,
        operationId,
        'seed',
        `CSV import ${sentRows.length} record(s) into ${parsed.objectApiName}`,
        run,
      );
      // Listed in Live Operations while it runs, where Cancel reaches the
      // registry's controller above, as a Sync or a Seed run is.
      this.liveTracker?.register(
        operationId,
        'csv',
        `CSV import ${sentRows.length} record(s) into ${parsed.objectApiName}`,
        sentRows.length,
      );
      // What it is about to write, for a gate of the same org to take off
      // until its entry ends it: two runs into one org at once did not see
      // each other.
      noteRunBegun(run, storage.estimateMB);

      // The checkpoint, taken once the question was answered, as close to the
      // first row as it can be, under the import's Cancel: refused, failed or
      // stopped, the import writes nothing.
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
          this.stoppedForCheckpoint(msg, run, err, failure);
          settle(err.code === RUN_CANCELLED ? undefined : err);
          return;
        }
      }
      unrecorded = true;

      const robustnessConfig = robustnessConfigOf(this.deps);
      const defaultBatchSize =
        this.deps.services?.getSandforgeSetting?.('seed.defaultBatchSize', 200) ?? 200;
      failure.batchSize = defaultBatchSize;
      // What the import creates, kept as each call goes and answers, under
      // the request's id, as a seed's is: it is listed in Seed's History and
      // taken back from there or from its results, also after a reload or a
      // window closed under it. The import said, before it wrote, that what
      // it wrote could not be removed.
      kept = this.runCreations?.recorder({
        runId: operationId,
        targetOrgId: parsed.orgId,
        ...organizationIdsNowOf(this.deps, { targetOrgId: parsed.orgId }),
        startedAt: new Date().toISOString(),
        origin: 'csv',
        // Told to keep the emails and phone numbers as read: its
        // verification expects some someone can be reached at.
        ...(parsed.keepContactPoints === true ? { keepContactPoints: true as const } : {}),
      });
      // The checkpoint it took is named in its file, with its first line, and
      // the user it writes as is asked of the org, waited for by nothing.
      if (taken) kept?.checkpoint?.(taken);
      keepRunUser(kept, () => conn.identity(), `seed:csv:execute ${operationId}`);
      keepOrgClock(kept, () => conn, `seed:csv:execute ${operationId}`);
      if (kept) this.runningRuns.add(operationId);
      const sending = new BulkDataWriter({
        connection: conn,
        bulkExecutor: new BulkApiExecutor(robustnessConfig.bulk.threshold),
        bulkManager: bulkManagerOf(this.deps),
        retryConfig: robustnessConfig.retry,
        signal: abortController.signal,
        onProgress: (processed, total, label) => {
          const percent = total > 0 ? Math.round((processed / total) * 100) : 0;
          sendOperationProgress(this.deps, operationId, percent, processed, total, label);
          this.liveTracker?.updateProgress(operationId, percent, processed, total, label);
        },
        log: (message) => this.deps.log(message),
        ...(kept
          ? {
              calls: seedWriterCalls(kept, (count) => {
                created += count;
              }),
            }
          : {}),
        // A call the target's automation refuses for a Salesforce limit goes
        // again smaller, within half of what the gate above read the org has
        // left past the import's own requests; its result says what it cost.
        splitOnLimits: true,
        ...splitAllowanceAnswerOf(api),
      });
      // What it dates anew of the records of other runs, kept for their removals.
      const dates = datesIn(parsed.orgId, operationId);
      const writer = dates.writing(removalOrg(conn, 'seed:csv:execute'), sending);

      const writeRecords = sentRows.map((row) => buildSalesforceRecord(row, parsed.columnMappings));
      spellAsTarget(writeRecords);
      // Every row's email addresses and phone numbers made unreachable as it
      // goes, the field an upsert matches on left as the file holds it.
      contactPoints.neutralize(writeRecords);
      /** The import's write of `rows`: an upsert on its external id, or an insert. */
      const send = (rows: Record<string, unknown>[]) =>
        parsed.externalIdField
          ? writer.upsert(parsed.objectApiName, parsed.externalIdField, rows, defaultBatchSize)
          : writer.insert(parsed.objectApiName, rows, defaultBatchSize);

      /*
       * Whether the cancel stopped the import before all its rows were
       * written: before the write, by aborting a Bulk API upload while its job
       * was still open, or between two REST batches, after the rows those
       * wrote. Only an upload of more than ten thousand rows looked at it, and
       * reported a stopped import as one that wrote nothing and refused nothing.
       */
      let cancelled = abortController.signal.aborted;
      let writtenWithout: WrittenWithoutFields | undefined;
      let outcomes: Awaited<ReturnType<BulkDataWriter['insert']>> = [];
      if (!cancelled) {
        if (writeRecords.length > 0) wrote = true;
        try {
          outcomes = await send(writeRecords);
        } catch (writeErr: unknown) {
          // The rows written before the cancel stay in the org, and are
          // counted. Any other error is the import's failure.
          if (!(writeErr instanceof WriteCancelledError)) throw writeErr;
          stops.note(writeErr);
          cancelled = true;
          outcomes = writeErr.written;
          contactPoints.countWritten(writeRecords, outcomes);
        }
      }
      // A row a validation rule of the target refused on an address or a
      // number the import made unreachable goes again in its next form, and
      // without the field once every form was refused.
      if (!cancelled) {
        const sent = await contactPoints.sendAgain(
          send,
          writeRecords,
          outcomes,
          () => abortController.signal.aborted,
          this.deps.log,
        );
        outcomes = [...sent.outcomes, ...notSent];
        cancelled = sent.cancelled;
        writtenWithout = sent.written;
        if (sent.stoppedBy) stops.note(sent.stoppedBy);
      }

      const errors: string[] = stops.said();
      let insertedCount = 0;
      for (const outcome of outcomes) {
        if (outcome.success) {
          insertedCount++;
        } else if (errors.length < MAX_RESPONSE_ERRORS) {
          errors.push(outcome.errors[0] ?? 'Unknown insert error');
        }
      }
      const failedCount = outcomes.length - insertedCount;
      /** The rows it went through, for Live Operations: its last progress was before its last call. */
      const wentThrough = { records: outcomes.length, of: sentRows.length + notSent.length };
      /** The rows a stop kept from the org, neither written nor refused. */
      const neverSent = cancelled ? wentThrough.of - wentThrough.records : 0;
      /** The rows kept back that the errors name, for the page to say them in its language. */
      const rowsNotSent = notSent
        .map((kept) => ({ said: kept.errors[0], ...kept.notSent }))
        .filter(({ said }) => errors.includes(said));
      // What a limit of the target's automation cost the import: the smaller
      // calls it sent, and the rows it left refused for want of them.
      const limitCost = writer.limitCost(
        parsed.objectApiName,
        parsed.externalIdField ? 'upsert' : 'insert',
      );
      const reached = failedCount === 0 ? 'success' : insertedCount > 0 ? 'partial' : 'failure';
      /** Whether its file stopped it, which refused the line of a call, and no cancel. */
      const stoppedByItsFile = cancelled && stops.said().length > 0;
      /** How the import ended: one stopped short is never a success. */
      const ended = stoppedByItsFile
        ? endedByItsFile(insertedCount > 0, kept?.callBroke?.())
        : cancelled && reached === 'success'
          ? 'partial'
          : reached;
      // What it did with the rows' emails and phone numbers, in its result
      // and its audit entry: counts, never an address or a number.
      const contactPointsSaid = contactPoints.report(insertedCount > 0);
      if (contactPointsSaid) {
        run.details = { ...run.details, ...contactPointsAudit(contactPointsSaid).details };
      }
      /** Why the import ended failed — it wrote no row — or nothing when it did not. */
      const importFailed =
        !cancelled && reached === 'failure'
          ? (errors[0] ?? 'No row could be imported.')
          : undefined;
      unrecorded = false;
      // The checkpoint taken first, kept once a row went, deleted when none did.
      const checkpointInfo = await settleSeedCheckpoint(
        this.beforeRunCheckpoints,
        taken,
        wrote,
        this.deps.log,
        `seed:csv:execute ${operationId}`,
      );
      taken = undefined;
      if (cancelled && outcomes.length === 0) {
        // Stopped before its first row, which went nowhere and was refused
        // nowhere: recorded as a run a check of its own stopped before it
        // started, under the code that names why, as a Frozen load or a Forge
        // run is. Read as partial, an import that wrote nothing said it had
        // put part of its rows in the org.
        recordWriteRun(this.deps, {
          ...run,
          outcome: 'stopped',
          source: undefined,
          code: stops.code(IMPORT_CANCELLED),
        });
      } else {
        recordWriteRun(this.deps, {
          ...run,
          // Stopped by the user once it wrote or had a row refused: cancelled,
          // as a Sync run the user stopped is. It read partial, as an import
          // the org refused part of does. Stopped by its file, nobody asked
          // for it: as it ended, under the code that names why.
          outcome: cancelled && !stoppedByItsFile ? 'cancelled' : ended,
          ...(stoppedByItsFile ? { code: stops.code(IMPORT_CANCELLED) } : {}),
          objects: [
            {
              ...emptyCounts(parsed.objectApiName),
              // An upsert says it wrote the row, not whether it created it.
              ...(parsed.externalIdField
                ? { upserted: insertedCount }
                : { created: insertedCount }),
              failed: failedCount,
              ...(neverSent > 0 ? { notSent: neverSent } : {}),
              ...(writtenWithout ? { writtenWithoutFields: writtenWithout.rows } : {}),
            },
          ],
          ...(checkpointInfo?.state === 'taken'
            ? { checkpointId: checkpointInfo.checkpointId }
            : {}),
        });
      }

      // Kept whole before the page is answered, a stopped import's too: what
      // it wrote can be taken back from its results, or from Seed's History.
      const keptAll = await this.endKept(kept, operationId, {
        status: ended,
        cancelled,
      });
      kept = undefined;
      const payload: PayloadOf<'seed:csv:execute:response'> = {
        insertedCount,
        failedCount,
        errors,
        ...(rowsNotSent.length > 0 ? { rowsNotSent } : {}),
        ...(cancelled ? { cancelled: true } : {}),
        ...(neverSent > 0 ? { notSent: neverSent } : {}),
        ...(stoppedByItsFile ? { stoppedFor: stops.said() } : {}),
        ...(keptAll && created > 0 ? { runId: operationId } : {}),
        ...(checkpointInfo ? { checkpoint: checkpointInfo } : {}),
        ...(contactPointsSaid ? { contactPoints: contactPointsSaid } : {}),
        ...(writtenWithout ? { writtenWithoutFields: writtenWithout } : {}),
        ...(limitCost ? { limitCost } : {}),
      };
      const stoppedFor = stoppedByItsFile ? stops.said().join(' ') : undefined;
      /** How an import stopped before its end was listed; undefined for one that reached it. */
      let stoppedAs: ReturnType<typeof endStoppedRun> | undefined;
      if (cancelled) {
        stoppedAs = endStoppedRun(
          this.deps,
          { registry: this.registry, liveTracker: this.liveTracker },
          operationId,
          {
            why: stoppedFor,
            wrote: ended !== 'failure',
            counts: { insertedCount, failedCount },
            wentThrough,
          },
        );
      } else {
        // With its status, as every write run posts it: without one, an
        // import that wrote no row read as succeeded in the recent operations.
        sendOperationCompleted(this.deps, operationId, {
          status: reached,
          insertedCount,
          failedCount,
        });
        if (importFailed !== undefined) {
          this.liveTracker?.fail(operationId, importFailed, wentThrough);
        } else if (reached === 'partial') {
          this.liveTracker?.partial(operationId, undefined, wentThrough);
        } else {
          this.liveTracker?.complete(operationId, wentThrough);
        }
      }
      const response = buildResponse(this.deps, msg, 'seed:csv:execute:response', payload);
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} id=${response.id} inserted=${insertedCount} failed=${failedCount}`,
      );
      // In the registry as everywhere else: resolved, an import that wrote no
      // row was listed completed and announced as such.
      const failedFor = stoppedAs === 'failure' ? stoppedFor : importFailed;
      settle(failedFor === undefined ? undefined : new Error(failedFor));
    } catch (err: unknown) {
      // The checkpoint taken first, kept once a row went, deleted when none did.
      const settled = await settleSeedCheckpoint(
        this.beforeRunCheckpoints,
        taken,
        wrote,
        this.deps.log,
        `seed:csv:execute ${operationId}`,
      );
      if (unrecorded) {
        const said = wrote ? contactPoints?.report(true) : undefined;
        recordWriteRun(this.deps, {
          ...run,
          ...(said ? { details: { ...run.details, ...contactPointsAudit(said).details } } : {}),
          ...(settled?.state === 'taken' ? { checkpointId: settled.checkpointId } : {}),
        });
      }
      // What it created before it failed stays removable, the import ended failed.
      const keptAll = await this.endKept(kept, operationId, {
        status: 'failure',
        cancelled: false,
      });
      const failed =
        settled?.state === 'deleted'
          ? `${extractErrorMessage(err)} ${BEFORE_RUN_DELETED_WORDS}`
          : extractErrorMessage(err);
      // Dual channel, as seed:execute and sync:execute fail: `operation:failed`
      // carries the lifecycle, and seed:csv:error settles the page's request,
      // which waits on it — it was sent `operation:failed` alone, and the page
      // waited out its two minutes on an import Production Guard had refused.
      // The page says what became of the checkpoint itself, in its language.
      sendHandlerError(this.deps, 'seed:csv:execute', 'seed:csv:error', msg, err, {
        code: guardRefusalCode(err),
        retryable: true,
        extraPayload: {
          ...(settled ? { checkpoint: settled } : {}),
          // What it had written by then, and its deletion, under the error.
          ...(keptAll && created > 0 ? { runId: operationId } : {}),
        },
      });
      sendOperationFailed(this.deps, operationId, failed, true, {
        context: failure,
      });
      // Nothing when the import was stopped before it was listed.
      this.liveTracker?.fail(operationId, failed);
      settle(err);
    }
  }
}

/**
 * Build a Salesforce record from a CSV row using the column mappings.
 * Unmapped columns (empty `sfFieldApiName`) and empty cells are skipped so
 * Salesforce defaults/required-field validation apply. Cell values are
 * coerced by {@link csvCellValue} ('true'/'false'/'null'/numeric strings)
 * so REST writes get proper JSON primitives.
 */
function buildSalesforceRecord(
  row: Record<string, string>,
  columnMappings: Array<{ csvHeader: string; sfFieldApiName: string; sfFieldType: string }>,
): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const mapping of columnMappings) {
    if (!mapping.sfFieldApiName) continue;
    const value = row[mapping.csvHeader];
    if (value === undefined || value === '') continue;
    record[mapping.sfFieldApiName] = csvCellValue(value, mapping.sfFieldType);
  }
  return record;
}
