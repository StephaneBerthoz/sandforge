import { randomBytes, randomUUID } from 'node:crypto';

import type {
  MaskingDuplicatesWritten,
  MutedAutomation,
  RemovalPlanObject,
  SubjectIdentifierKind,
  SubjectIdentifiers,
  SubjectSearchResult,
} from '@sandforge/shared';
import { guardTierOf, SUBJECT_SEARCH_LIMIT, orgDisplayName } from '@sandforge/shared';

import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError, sendNotification } from './HandlerTypes.js';
import { runGuardedRemoval } from './guardedRemoval.js';
import { unreadClassificationStop } from './unreadClassificationStop.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import {
  DUPLICATES_SETTLE_MS,
  duplicateRulesOn,
  duplicatesLeft,
  duplicatesNotice,
  maskingDuplicatesSentence,
  watchDuplicates,
  type DuplicatesWatch,
} from '../../modules/dataops/maskingDuplicates.js';
import { brokenPartWay } from '../../modules/dataops/restoreEnded.js';
import {
  alsoRefusedPayload,
  dataOpsAutomationOrgOf,
  dataOpsStop,
  holdDataOpsMute,
  readDataOpsAct,
} from '../../modules/dataops/dataOpsAutomation.js';
import { runOrgIdOf } from '../../modules/audit/auditOrgKeys.js';
import { recordWriteRun } from '../../modules/audit/auditTrail.js';
import { muteLines, type MuteLeaseOptions } from '../../modules/forge/AutomationMuteLease.js';
import type { TargetAutomationReader } from '../../modules/forge/TargetAutomationReader.js';
import { TimeoutManager } from '../../core/engine/TimeoutManager.js';
import { payloadText, WritingOrgs } from './writingOrgs.js';
import { RUN_CANCELLED } from '../../modules/forge/forgeAudit.js';
import type { LiveOperationTracker } from '../../modules/monitor/LiveOperationTracker.js';
import {
  dataOpsPiiInventoryPayloadSchema,
  dataOpsSubjectErasePayloadSchema,
  dataOpsSubjectRequestPayloadSchema,
  dataOpsSubjectSearchPayloadSchema,
  validatePayload,
} from '../validatePayload.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { unlessChanged, whenAndWho } from '../../core/removal/unlessChanged.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import { toolingReadOf } from '../../core/precheck/readOrgClassification.js';
import { SaveDialogAdapter } from '../../adapters/fs/SaveDialogAdapter.js';
import { AnonymizationEngine } from '../../modules/dataops/AnonymizationEngine.js';
import { byIdReads } from '../../modules/dataops/archivedActivities.js';
import { describedObjectSchema } from '../../modules/dataops/DataQualityScanner.js';
import { inventoryPersonalData } from '../../modules/dataops/PersonalDataInventory.js';
import type { OrgSession } from '../../modules/dataops/RecordRemoval.js';
import { orgSession, readRecordsById } from '../../modules/dataops/RecordRemoval.js';
import { ErasedTexts, textsOfTheRequest } from '../../modules/dataops/erasedTexts.js';
import { EMAIL_NEVER_CHANGED } from '../../modules/dataops/neverChanged.js';
import {
  erasureWrittenOf,
  peopleErased,
  prepareErasure,
  runErasure,
  writtenWithTexts,
} from '../../modules/dataops/SubjectErasure.js';
import { SubjectRequestLog } from '../../modules/dataops/SubjectRequestLog.js';
import {
  dataChangeOrgOfRegistry,
  erasedObjectsOfRun,
  keepDataChange,
  tellingWhatItSends,
} from '../../modules/dataops/dataChangesKept.js';
import type { DataChange } from '../../modules/checkpoint/dataChangeMarks.js';
import { forgetCallsDone } from '../../modules/sync/callsDone.js';
import { writesNoted } from '../../modules/sync/sessionCallsOut.js';
import { searchSubject } from '../../modules/dataops/SubjectSearch.js';
import {
  HISTORY_NOT_DELETABLE,
  historyNotDeletableMessage,
  historyOrgOf,
  notDeletable,
  readMaskingHistory,
  saidOfHistory,
  type HistoryOfObject,
  type HistoryTarget,
} from '../../modules/dataops/maskingHistory.js';
import {
  describedOnce,
  erasureDefinitions,
  erasureHistoryTargets,
  historyWrittenSession,
  outOfFeedSession,
  savedRow,
} from '../../modules/dataops/erasureHistory.js';
import { historyPurgeOf } from '../../modules/dataops/historyPurge.js';
import { updatesOutOfFeed } from '../../modules/dataops/maskingFeed.js';
import { PersonNamedElsewhere } from '../../modules/dataops/personNamedElsewhere.js';

/** How long the read of what the org runs may take before an erasure: Seed's and Forge's bound. */
const AUTOMATION_TIMEOUT_MS = 60_000;

/** Message types handled by DataOpsComplianceHandler. */
const COMPLIANCE_TYPES = new Set([
  'dataops:pii-inventory',
  'dataops:dsr:search',
  'dataops:dsr:export',
  'dataops:dsr:erase',
  'dataops:dsr:log',
]);

/**
 * Requests whose found records are held for their export and erasure. Held
 * in memory, for the life of the window: the log keeps no record Id, and a
 * request found in an earlier session is searched again.
 */
const HELD_REQUESTS = 20;

/** The records one request found, per object. */
interface FoundRecords {
  orgId: string;
  objects: Map<string, Set<string>>;
  /**
   * The records its reviews named as keeping some of those in the org, which
   * an erasure may delete first. Not found by the search: no export holds them.
   */
  blockers: Map<string, Set<string>>;
}

/** Add to what a request may erase the records a review said hold some of its own back. */
function holdBlockers(held: FoundRecords, plan: readonly RemovalPlanObject[]): void {
  for (const { objectApiName, ids } of plan.flatMap((object) => object.blocking ?? [])) {
    const known = held.blockers.get(objectApiName) ?? new Set<string>();
    ids?.forEach((id) => known.add(id));
    held.blockers.set(objectApiName, known);
  }
}

/** Whether an erasure's request asks for a simulation, which writes nothing. */
function simulated(msg: object): boolean {
  const payload = 'payload' in msg ? msg.payload : undefined;
  return typeof payload === 'object' && payload !== null && 'dryRun' in payload
    ? payload.dryRun === true
    : false;
}

/**
 * The session an erasure in place writes through, its updates told to the
 * watch of its duplicate rules: the org's clock before the first of an object
 * a rule covers, then the records the org saved — or may have saved, when
 * the answer never came.
 */
function watchedSession(session: OrgSession, watch: DuplicatesWatch): OrgSession {
  return {
    ...session,
    update: async (objectApiName, records, condition) => {
      watch.beforeWrite(objectApiName);
      try {
        const answer = await session.update(objectApiName, records, condition);
        const rows: unknown[] = Array.isArray(answer) ? answer : [answer];
        watch.wrote(
          objectApiName,
          rows.flatMap((row, at) => (savedRow(row) ? [records[at]?.Id] : [])),
        );
        return answer;
      } catch (err: unknown) {
        if (whatTheWriteLeft(err) === 'may-have-written') {
          watch.wrote(
            objectApiName,
            records.map((record) => record.Id),
          );
        }
        throw err;
      }
    },
  };
}

/** The kinds of identifier a search was given, never the identifiers. */
function kindsOf(identifiers: SubjectIdentifiers): SubjectIdentifierKind[] {
  return (['email', 'name', 'phone'] as const).filter((kind) => identifiers[kind] !== undefined);
}

/**
 * The Compliance tab of DataOps: the personal-data inventory, and the data
 * subject requests — find one person's records, export them, erase them —
 * with the local log of what was done for each request.
 *
 * Nothing searched for is logged or kept past the request that carried it:
 * the extension log names objects and counts, the subject request log the
 * same, and the records found are held in memory by Id, for the window's
 * life, so an export or an erasure can only ever act on what a search found.
 */
export class DataOpsComplianceHandler implements DomainHandler {
  /** What each recent request found, the oldest first. */
  private readonly found = new Map<string, FoundRecords>();

  /**
   * The key the anonymizer draws made-up values with: one per window, never
   * stored, so an erased record's replacement cannot be traced back to it by
   * anyone who reads the workspace.
   */
  private readonly maskingKey = randomBytes(32).toString('hex');

  private readonly saveDialog: SaveDialogAdapter;
  /**
   * The orgs an erasure writes to now, from its request until it ends: a
   * checkpoint of one is refused meanwhile.
   */
  private readonly writing = new WritingOrgs();
  /** The Monitor's Live Operations, which list an erasure while it runs, with its Cancel. */
  private liveTracker?: LiveOperationTracker;

  /**
   * @param deps - Injected handler dependencies.
   * @param saveDialog - Injected for tests; defaults to the real VS Code dialog.
   */
  constructor(
    private readonly deps: HandlerDeps,
    saveDialog?: SaveDialogAdapter,
  ) {
    this.saveDialog = saveDialog ?? new SaveDialogAdapter(null, 'home');
  }

  /** Inject the tracker the Monitor's Live Operations lists runs from. */
  setLiveOperationTracker(tracker: LiveOperationTracker): void {
    this.liveTracker = tracker;
  }

  /**
   * Reads what the org runs as an erasure writes over or deletes the records
   * it found: a reader of the handler's own over its connections, as Forge
   * reads it, loaded on its first read.
   */
  private targetAutomation: Pick<TargetAutomationReader, 'read'> = {
    read: async (orgId, objectApiNames) => (await this.ownReader()).read(orgId, objectApiNames),
  };

  /** The reader {@link targetAutomation} reads through, once loaded. */
  private reader?: Promise<TargetAutomationReader>;

  /** Where and how an erasure that mutes keeps its lease, when not the home directory's. */
  private muteLeases: MuteLeaseOptions = {};

  /** Another reader of what the org runs than the handler's own. */
  setTargetAutomation(reader: Pick<TargetAutomationReader, 'read'>): void {
    this.targetAutomation = reader;
  }

  /** Where and how an erasure that mutes keeps its lease, in place of the home directory's. */
  setMuteLeases(options: MuteLeaseOptions): void {
    this.muteLeases = options;
  }

  /** How long after an erasure's last write what its duplicate rules wrote is read. */
  private duplicatesSettleMs = DUPLICATES_SETTLE_MS;

  /** Another wait than the org's few seconds before an erasure's duplicate rules are read. */
  setDuplicatesSettle(ms: number): void {
    this.duplicatesSettleMs = ms;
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
   * Whether an erasure of this window writes to the registered org now: a
   * checkpoint of it would hold the person's records half erased.
   */
  isWritingTo(orgId: string): boolean {
    return this.writing.has(orgId);
  }

  /** The local log of subject requests. */
  private get requestLog(): SubjectRequestLog {
    return new SubjectRequestLog(this.deps.configStore);
  }

  /** The detector the Seed and Sync pre-flight runs. */
  private get detector(): PIIDetector {
    return this.deps.infraServices?.piiDetector ?? new PIIDetector();
  }

  private async session(orgId: string, context: string): Promise<OrgSession> {
    return (await this.reads(orgId, context)).session;
  }

  /**
   * The session over the org's connection, and its Tooling reads: how the org
   * classifies its fields is read there (`FieldDefinition`).
   */
  private async reads(
    orgId: string,
    context: string,
  ): Promise<{ session: OrgSession; tooling: ToolingRead }> {
    const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
    return { session: orgSession(conn, context), tooling: toolingReadOf(conn) };
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!COMPLIANCE_TYPES.has(msg.type)) return false;
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    switch (msg.type) {
      case 'dataops:pii-inventory':
        await this.handleInventory(msg);
        return true;
      case 'dataops:dsr:search':
        await this.handleSearch(msg);
        return true;
      case 'dataops:dsr:export':
        await this.handleExport(msg);
        return true;
      case 'dataops:dsr:erase':
        // A simulation of an erasure writes nothing.
        await this.writing.during(simulated(msg) ? undefined : payloadText(msg, 'orgId'), () =>
          this.handleErase(msg),
        );
        return true;
      default:
        this.handleLog(msg);
        return true;
    }
  }

  /**
   * Answer `dataops:pii-inventory`: the fields of each object the detector
   * names, confirmed on a sample. Reads only, so it takes no guard.
   */
  private async handleInventory(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      dataOpsPiiInventoryPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const { session, tooling } = await this.reads(parsed.orgId, 'dataops:pii-inventory');
      const result = await inventoryPersonalData(
        session,
        this.detector,
        parsed,
        undefined,
        tooling,
      );
      const response = buildResponse(this.deps, msg, 'dataops:pii-inventory:response', {
        ...result,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} id=${response.id} objects=${result.objects.length} ` +
          `classification requests=${result.classificationRequests ?? 0}`,
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:pii-inventory', 'dataops:error', msg, err);
    }
  }

  /**
   * Answer `dataops:dsr:search`. A search opens a request in the log, or adds
   * to the one it names, and holds what it found for the export and the
   * erasure. The log line names the objects, never what was searched for.
   */
  private async handleSearch(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      dataOpsSubjectSearchPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    const { orgId, objects } = parsed;
    const identifiers: SubjectIdentifiers = {
      ...(parsed.email !== undefined ? { email: parsed.email } : {}),
      ...(parsed.name !== undefined ? { name: parsed.name } : {}),
      ...(parsed.phone !== undefined ? { phone: parsed.phone } : {}),
    };
    try {
      const session = await this.session(orgId, 'dataops:dsr:search');
      const searched = await searchSubject(session, {
        objects,
        identifiers,
        limit: SUBJECT_SEARCH_LIMIT,
      });
      const log = this.requestLog;
      const requestId =
        parsed.requestId !== undefined && log.has(parsed.requestId, orgId)
          ? parsed.requestId
          : crypto.randomUUID();
      const searchedAt = new Date().toISOString();

      const held: FoundRecords = { orgId, objects: new Map(), blockers: new Map() };
      for (const object of searched) {
        if (object.status !== 'searched') continue;
        held.objects.set(object.objectApiName, new Set(object.records.map((r) => r.id)));
      }
      this.hold(requestId, held);
      log.record(requestId, orgId, {
        kind: 'searched',
        at: searchedAt,
        searchedBy: kindsOf(identifiers),
        objects: searched.flatMap((o) =>
          o.status === 'searched'
            ? [{ objectApiName: o.objectApiName, found: o.records.length, truncated: o.truncated }]
            : [],
        ),
      });

      const result: SubjectSearchResult = {
        requestId,
        orgId,
        searchedAt,
        limit: SUBJECT_SEARCH_LIMIT,
        objects: searched,
      };
      const response = buildResponse(this.deps, msg, 'dataops:dsr:search:response', { ...result });
      this.deps.broker.postToWebview(response);
      const total = [...held.objects.values()].reduce((sum, ids) => sum + ids.size, 0);
      this.deps.log(`[TX] ${response.type} id=${response.id} records=${total}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:dsr:search', 'dataops:error', msg, err);
    }
  }

  /** Keep what a request found, dropping the oldest request past the bound. */
  private hold(requestId: string, found: FoundRecords): void {
    this.found.delete(requestId);
    this.found.set(requestId, found);
    while (this.found.size > HELD_REQUESTS) {
      const oldest = this.found.keys().next().value;
      if (oldest === undefined) break;
      this.found.delete(oldest);
    }
  }

  /** What a request found on an org, or why there is nothing to act on. */
  private heldFor(requestId: string, orgId: string): FoundRecords {
    const held = this.found.get(requestId);
    if (!held || held.orgId !== orgId) {
      throw new Error(
        'This request has found nothing in this window. Search again: an export or an ' +
          'erasure only acts on the records a search found.',
      );
    }
    return held;
  }

  /**
   * Answer `dataops:dsr:export`: every field of the records the request found,
   * written to a JSON file the user picks. The records are read and written
   * here and never cross the bridge; the log records the export only once the
   * file is written.
   */
  private async handleExport(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      dataOpsSubjectRequestPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    try {
      const held = this.heldFor(parsed.requestId, parsed.orgId);
      const session = await this.session(parsed.orgId, 'dataops:dsr:export');
      const objects: Record<string, Array<Record<string, unknown>>> = {};
      let records = 0;
      for (const [objectApiName, ids] of held.objects) {
        if (ids.size === 0) continue;
        const described = describedObjectSchema.parse(await session.describe(objectApiName));
        const read = await readRecordsById(
          byIdReads((soql, options) => session.query(soql, options), described.name),
          described.name,
          described.fields.map((f) => f.name),
          [...ids],
        );
        objects[objectApiName] = read;
        records += read.length;
      }
      const exportedAt = new Date().toISOString();
      const document = {
        sandforgeSubjectRequestVersion: 1,
        requestId: parsed.requestId,
        orgId: parsed.orgId,
        exportedAt,
        objects,
      };
      const saved = await this.saveDialog.save(
        `sandforge-subject-request-${parsed.requestId.slice(0, 8)}.json`,
        JSON.stringify(document, null, 2),
        ['json'],
      );
      if (saved.status === 'saved') {
        this.requestLog.record(parsed.requestId, parsed.orgId, {
          kind: 'exported',
          at: exportedAt,
          records,
        });
      }
      const response = buildResponse(this.deps, msg, 'dataops:dsr:export:response', {
        requestId: parsed.requestId,
        records,
        saved,
      });
      this.deps.broker.postToWebview(response);
      // Neither the path nor a value: where a person keeps an export is theirs.
      this.deps.log(`[TX] ${response.type} id=${response.id} ${saved.status} records=${records}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:dsr:export', 'dataops:error', msg, err);
    }
  }

  /**
   * Answer `dataops:dsr:erase`: plan the erasure, and — unless it is a dry run
   * — read what the org runs as it writes, refused on what the page's
   * question did not accept, then carry it out through Production Guard,
   * recording it in the audit trail and in the request's log entry.
   */
  private async handleErase(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      dataOpsSubjectErasePayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    const { orgId, requestId, mode, dryRun } = parsed;
    try {
      const held = this.heldFor(requestId, orgId);
      const strangers = parsed.records.reduce((sum, target) => {
        const found = held.objects.get(target.objectApiName);
        const blockers = held.blockers.get(target.objectApiName);
        return sum + target.ids.filter((id) => !found?.has(id) && !blockers?.has(id)).length;
      }, 0);
      if (strangers > 0) {
        throw new Error(
          `${strangers} of the records to erase were not found by this request. Search again, ` +
            'and erase from what the search lists.',
        );
      }

      const { session: org, tooling } = await this.reads(orgId, 'dataops:dsr:erase');
      const session = { ...org, describe: describedOnce(org) };
      const readFrom = Date.now();
      // An erasure killed during a call the org ran: a rewind waits for it no more.
      await forgetCallsDone(session, {
        orgId: runOrgIdOf(orgId, this.deps.orgManager),
        by: 'erasure',
      });
      const prepared = await prepareErasure(session, this.detector, mode, parsed.records, tooling);
      const plan = prepared.map((p) => p.plan);
      // What the texts of these records, and of those that hang from them, say
      // of the person: taken out in place, and where a delete is asked to.
      const texts = await ErasedTexts.read(
        session,
        prepared,
        peopleErased(prepared, this.maskingKey),
        { replaces: mode === 'anonymize' || parsed.replaceTexts === true },
      );
      // What the erasure writes itself — not what the org deletes along with
      // it, whose automation the platform does not run: what fires is read
      // on it, here and by the confirmation.
      const written = writtenWithTexts(erasureWrittenOf(plan), texts.written, mode);
      // What field history and the feed keep of the fields an erasure in place
      // overwrites for the person: said in its review, read again before a
      // delete of it; without one, the feeds whose posts are counted after.
      const purges = parsed.purgeHistory === true;
      const history = await this.erasureHistory(
        orgId,
        texts.withTheirHistory(erasureHistoryTargets(prepared), prepared),
        erasureDefinitions(prepared),
        { count: dryRun, feedsOnly: !dryRun && !purges },
      );
      // And what the records that point, or pointed, at the person say of them,
      // which nothing of theirs leads to once erased: found while the org
      // still knows their name.
      const elsewhere = await this.namedElsewhere(orgId, prepared);
      if (dryRun) {
        holdBlockers(held, plan);
        const said = texts.planned();
        const response = buildResponse(this.deps, msg, 'dataops:dsr:erase:response', {
          requestId,
          mode,
          dryRun,
          plan,
          written,
          ...(said ? { texts: said } : {}),
          ...(history.length + elsewhere.said.length > 0
            ? { history: [...history.map(saidOfHistory), ...elsewhere.said] }
            : {}),
        });
        this.deps.broker.postToWebview(response);
        this.deps.log(`[TX] ${response.type} id=${response.id} plan objects=${plan.length}`);
        return;
      }

      const acting = plan.filter((p) => !p.refused && p.records > 0);
      const recordCount = written.reduce((sum, { records }) => sum + records, 0);
      if (recordCount === 0) {
        const reasons = plan.flatMap((p) =>
          p.refused ? [p.refused] : p.neverChanged ? [EMAIL_NEVER_CHANGED] : [],
        );
        throw new Error(
          reasons.length > 0
            ? `Nothing can be erased. ${reasons.join(' ')}`
            : 'Nothing is left to erase: the records found are no longer in the org.',
        );
      }

      /**
       * Stop the erasure before its first write: recorded as every erasure
       * that stops is, in the audit trail and the request's log, its code
       * saying why.
       */
      const stopErasure = (
        code: string,
        message: string,
        said: Record<string, unknown> = {},
      ): void => {
        const operationId = crypto.randomUUID();
        recordWriteRun(this.deps, {
          action: 'subject_erase',
          module: 'dataops',
          operationId,
          orgId,
          outcome: 'stopped',
          code,
        });
        this.requestLog.record(requestId, orgId, {
          kind: 'erased',
          at: new Date().toISOString(),
          mode,
          outcome: 'stopped',
          code,
          operationId,
          objects: [],
        });
        sendHandlerError(this.deps, 'dataops:dsr:erase', 'dataops:error', msg, new Error(message), {
          code,
          ...said,
        });
      };
      // Asked to delete the field history of what it overwrites, an erasure
      // where the user may not writes nothing, and says the two gestures.
      const blocked = purges ? notDeletable([...history, ...elsewhere.said]) : [];
      if (blocked.length > 0) {
        stopErasure(HISTORY_NOT_DELETABLE, historyNotDeletableMessage(blocked));
        return;
      }
      const target = orgDisplayName(this.deps.orgManager.getOrg(orgId), orgId);
      // The org did not say how it classifies the fields of an object it
      // overwrites: what its admin alone classified would stay, unnamed. Asked
      // of the user, and only of an erasure in place: a delete leaves no field.
      const unread = acting.flatMap(({ objectApiName, classificationError: message }) =>
        message === undefined ? [] : [{ objectApiName, message }],
      );
      const unsaid = await unreadClassificationStop(
        { act: 'erasure', org: target, unread },
        undefined,
        this.deps.infraServices,
      );
      if (unsaid) {
        stopErasure(unsaid.code, unsaid.message);
        return;
      }

      // What the org runs as the person's records are written over — as a
      // masking writes — or deleted — as a cleanup deletes —, the emails it
      // sends, and the mute asked for, read before the guard is asked and
      // before anything is written, and refused unless the page's question
      // answered it: an erasure fired the org's flows on them unasked.
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      const reader = this.targetAutomation;
      const gated = await readDataOpsAct({
        act: mode === 'delete' ? 'cleanup' : 'masking',
        target,
        objects: written,
        org: dataOpsAutomationOrgOf(
          conn,
          (names) =>
            new TimeoutManager(AUTOMATION_TIMEOUT_MS).withTimeout('dataops automation', () =>
              reader.read(orgId, names),
            ),
          guardTierOf(this.deps.orgManager.getOrg(orgId)) === 'production',
        ),
        accord: parsed,
        mayMute: true,
        muteLeases: this.muteLeases,
        voice: 'erasure',
      });
      // The mute's lease, held from before the guard's question to the end of
      // the erasure, given back however it ends. Refused as a masking and a
      // cleanup are: the first refusal under its code, each other under its
      // own, and the sentence that nothing was written said once.
      const stop = dataOpsStop(gated.answer);
      const holding = stop
        ? { refused: stop }
        : await holdDataOpsMute(gated, msg.id, parsed.acceptEmails === true, 'erasure');
      if ('refused' in holding) {
        const { code, message } = holding.refused;
        stopErasure(code, message, stop ? { ...alsoRefusedPayload(stop) } : {});
        return;
      }
      const leased = holding.held;
      /** What the mute took back, once its lease was given back: the answer says it. */
      const given: { back?: MutedAutomation } = {};
      /**
       * Give the lease back, once: before the erasure is said ended in Live
       * Operations (`operation:completed`), or when the guard stopped it. It
       * was said ended there while the set it had assigned was still
       * assigned, as a masking and a cleanup were.
       */
      const giveBack = async (): Promise<void> => {
        if (!leased || given.back) return;
        given.back = await leased.release();
        for (const line of muteLines(given.back, target)) this.deps.log(`[INFO] ${line}`);
      };
      // What the duplicate rules of what it writes over write during it, for
      // the records it overwrites, as a masking's are watched: an erasure in
      // place writes made-up names and addresses, its confirmation named the
      // rules, and nothing read what they wrote. A delete runs none.
      const writtenOver = written.filter((w) => mode === 'anonymize' || w.writesOver === true);
      const watch =
        writtenOver.length > 0
          ? watchDuplicates(
              {
                query: async (soql) => conn.query<Record<string, unknown>>(soql),
                serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
              },
              duplicateRulesOn(
                gated.answer.automation,
                writtenOver.map((w) => w.objectApiName),
              ),
              { settleMs: this.duplicatesSettleMs },
            )
          : undefined;
      /** What they wrote, read once the writes are over, however they ended. */
      const ruled: { read?: boolean; duplicates?: MaskingDuplicatesWritten } = {};
      /**
       * Once the writes are over and before the erasure is said ended: the
       * lease given back, then what the duplicate rules wrote, read once.
       */
      const endWrites = async (): Promise<void> => {
        await giveBack();
        if (ruled.read) return;
        ruled.read = true;
        ruled.duplicates = await watch?.read();
      };
      /** What the erasure's answer says of its duplicate rules: nothing when they cover nothing it wrote. */
      const duplicatesSaid = (): string =>
        maskingDuplicatesSentence(ruled.duplicates, target, 'erasure');
      /**
       * What the mute did, said with however the erasure ends — answered,
       * declined at the guard, or stopped half way — as the masking says it:
       * a cancel said what had been written, and nothing of the set assigned
       * to the user it wrote as, nor whether it had been taken back.
       */
      const muteSaid = (): { mutedAutomation?: MutedAutomation } =>
        leased ? { mutedAutomation: given.back ?? leased.outcome } : {};

      const engine = new AnonymizationEngine(undefined, this.maskingKey);
      // A number the person gave on two records is one made-up number on both.
      engine.keepsLayouts = true;
      // The field history and the feed posts of what it overwrites, deleted
      // once it has written; or the posts left, counted.
      const describe = describedOnce(conn);
      const updates = updatesOutOfFeed(conn, describe, this.deps.log);
      const purge =
        history.length > 0
          ? historyPurgeOf(historyOrgOf(conn, undefined, describe), history, {
              deletes: purges,
              commentedPosts: parsed.purgeCommentedPosts,
              made: updates.made,
            })
          : undefined;
      const quiet = outOfFeedSession(session, updates);
      // A rewind of the org waits for a call of it no answer came of.
      const writing = writesNoted(watch ? watchedSession(quiet, watch) : quiet, {
        by: 'erasure',
        runId: requestId,
        orgId: async () => runOrgIdOf(orgId, this.deps.orgManager),
      });
      // What it erases from is kept for the org's checkpoints, before its
      // first write for one killed on its way, then as it ends: a rewind to
      // one taken before would bring the person back, and is refused unless
      // asked.
      const erasure = randomUUID();
      const keptOfErasure = (change: DataChange): Promise<void> =>
        keepDataChange(
          dataChangeOrgOfRegistry(this.deps, orgId),
          change,
          this.deps.log,
          `dataops:dsr:erase of request ${requestId}`,
        );
      const actingObjects = [...new Set(written.map((w) => w.objectApiName))];
      /** The objects it sent records of: none of one cancelled before its first call. */
      const sent = new Set<string>();
      const result = await runGuardedRemoval(
        this.deps,
        {
          orgId,
          operation: mode === 'delete' ? 'delete' : 'update',
          objectNames: actingObjects,
          recordCount,
          action: 'subject_erase',
          description: `Erase ${recordCount} record(s) of a subject request`,
          origin: 'dataops:dsr:erase',
          run: async (onObject, signal) => {
            await keptOfErasure({ kind: 'erasing', objects: actingObjects, run: erasure });
            const told = tellingWhatItSends(
              historyWrittenSession(writing, purge ? [purge, elsewhere] : [elsewhere]),
              sent,
            );
            const toGo = new Map(
              prepared.map(({ objectApiName, ids }) => [objectApiName, ids?.length ?? 0]),
            );
            const done = await runErasure(
              // Read, then asked about, then deleted: what someone changed
              // meanwhile stays, and what it hangs from.
              unlessChanged(
                { ...told, ...whenAndWho(conn) },
                { from: readFrom, toGo: () => toGo, describe },
              ),
              engine,
              prepared,
              (objectApiName, counts) => {
                if (!counts.writesOver) toGo.delete(objectApiName);
                onObject(objectApiName, counts);
              },
              signal,
              this.maskingKey,
              tooling,
              texts,
            );
            const stop = (): boolean => signal?.aborted === true;
            await purge?.flushAll(stop);
            if (purges) {
              await elsewhere.delete({ commented: parsed.purgeCommentedPosts, stop });
            }
            return done;
          },
          beforeEnd: endWrites,
        },
        this.liveTracker,
      ).finally(giveBack);

      const at = new Date().toISOString();
      if (!result.ran) {
        this.requestLog.record(requestId, orgId, {
          kind: 'erased',
          at,
          mode,
          outcome: 'stopped',
          operationId: result.operationId,
          objects: [],
        });
        sendHandlerError(
          this.deps,
          'dataops:dsr:erase',
          'dataops:error',
          msg,
          new Error(result.message),
          { ...(result.code ? { code: result.code } : {}), extraPayload: muteSaid() },
        );
        return;
      }
      const erasedFrom = erasedObjectsOfRun(result.outcome, sent, result.error !== undefined);
      await keptOfErasure(
        erasedFrom.length > 0
          ? { kind: 'erased', objects: erasedFrom, run: erasure }
          : { kind: 'unmasked', run: erasure },
      );
      // The fields the org classifies that the user it ran as could not see
      // were left as they are: counted with the request, as evidence of what
      // the erasure did not reach.
      const classifiedHidden = plan.reduce(
        (sum, object) => sum + (object.hiddenClassified?.length ?? 0),
        0,
      );
      const said = texts.outcome(result.error !== undefined);
      // Those written for their texts alone are said by the texts.
      const outcome = texts.ofThePerson(result.outcome);
      this.requestLog.record(requestId, orgId, {
        kind: 'erased',
        at,
        mode,
        // Every record it had come to was erased: said "done", a request
        // stopped half way read as one its person was wholly gone after.
        ...(result.cancelled
          ? { outcome: 'partial', cancelled: true }
          : { outcome: result.outcome.status }),
        operationId: result.operationId,
        objects: outcome.objects,
        ...(classifiedHidden > 0 ? { classifiedHidden } : {}),
        ...(said ? { texts: textsOfTheRequest(said) } : {}),
      });
      const { duplicates } = ruled;
      if (result.error !== undefined) {
        // Stopped half way: logged with what it had written, and said as the
        // failure, or the cancel, it is, with what its duplicate rules wrote
        // for what it had overwritten.
        const { error, restoreBroken } = brokenPartWay(
          result.error,
          [duplicatesSaid()],
          [duplicatesNotice(duplicates)],
        );
        sendHandlerError(this.deps, 'dataops:dsr:erase', 'dataops:error', msg, error, {
          ...(result.cancelled ? { code: RUN_CANCELLED } : {}),
          extraPayload: {
            ...muteSaid(),
            ...(duplicates ? { duplicates } : {}),
            ...(restoreBroken ? { restoreBroken } : {}),
          },
        });
        return;
      }
      const historyObjects = [...(purge?.result() ?? []), ...elsewhere.result()];
      const historyRun =
        purges || historyObjects.length > 0
          ? { purge: purges, objects: historyObjects }
          : undefined;
      const response = buildResponse(this.deps, msg, 'dataops:dsr:erase:response', {
        requestId,
        mode,
        dryRun,
        plan,
        outcome,
        ...(said ? { texts: said } : {}),
        ...muteSaid(),
        ...(duplicates ? { duplicates } : {}),
        ...(historyRun ? { historyRun } : {}),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} id=${response.id} ${result.outcome.status} ` +
          `done=${result.outcome.done} failed=${result.outcome.failed}`,
      );
      // The page shows an erasure's counts: the sets a duplicate rule wrote
      // for what it overwrote, kept, or that they could not be read, are said
      // as a masking's are, in a notification.
      if (duplicatesLeft(duplicates)) {
        const words = duplicatesNotice(duplicates);
        sendNotification(this.deps, 'warning', 'Erase', duplicatesSaid(), words);
      }
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:dsr:erase', 'dataops:error', msg, err);
    }
  }

  /**
   * What field history keeps of the fields an erasure in place overwrites,
   * for the person's records (`readMaskingHistory`), and of the texts it
   * takes the person out of. A read the org refuses is logged, and said as
   * none.
   *
   * @param read - Whether to count the lines and the posts, as its review
   *   does, and whether the feeds are all it needs to know.
   */
  private async erasureHistory(
    orgId: string,
    targets: readonly HistoryTarget[],
    definitions: ReturnType<typeof erasureDefinitions>,
    read: { count: boolean; feedsOnly: boolean },
  ): Promise<HistoryOfObject[]> {
    if (targets.length === 0) return [];
    try {
      const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
      // Read with the classification already: FieldDefinition is asked once per object.
      return await readMaskingHistory(historyOrgOf(conn), targets, {
        ...read,
        definitions,
      });
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] dataops:dsr:erase: the field history of what it overwrites was not read: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return [];
    }
  }

  /**
   * What the history and the feeds of other records say of the people an
   * erasure does away with ({@link PersonNamedElsewhere}). An org that does
   * not say which objects point at them is said, and stops nothing.
   */
  private async namedElsewhere(
    orgId: string,
    prepared: Parameters<typeof PersonNamedElsewhere.read>[1],
  ): Promise<PersonNamedElsewhere> {
    const conn = await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager);
    const org = historyOrgOf(conn, undefined, describedOnce(conn));
    return PersonNamedElsewhere.read(
      { ...org, describeGlobal: () => conn.describeGlobal() },
      prepared,
    );
  }

  /** Answer `dataops:dsr:log`: every request, the newest first. */
  private handleLog(msg: InboundRequest): void {
    try {
      const entries = this.requestLog.list();
      const response = buildResponse(this.deps, msg, 'dataops:dsr:log:response', { entries });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id} entries=${entries.length}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:dsr:log', 'dataops:error', msg, err);
    }
  }
}
