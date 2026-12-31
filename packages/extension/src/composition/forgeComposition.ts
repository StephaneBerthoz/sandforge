import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import type { Connection } from 'jsforce';
import { SchemaCache } from '../core/metadata/SchemaCache';
import { forgeDescribeCache } from '../modules/forge/forgeDescribeCache.js';
import { discoveryRequestSent } from '../modules/forge/discoveryRequests.js';
import { datesIn } from '../modules/forge/movedDates.js';
import { TimeoutManager } from '../core/engine/TimeoutManager';
import type { ChildRelationship, ObjectDescribe } from '../modules/forge/GraphDiscoveryService';
import type { GlobalObject } from '../modules/checkpoint/checkpointScope.js';
import type { ForgeExecutorDeps } from '../modules/forge/ForgeExecutor';
import type { ExtensionHandlers } from '../bridge/ExtensionHandlers';
import type { OrgRegistry } from '../core/connection/OrgRegistry';
import type { OrgManager } from '../core/connection/OrgManager';
import { personalFieldsByApiName, type PIIDetector } from '../core/precheck/PIIDetector';
import { readOrgClassification, toolingReadOf } from '../core/precheck/readOrgClassification';
import { forgeWriteHeaders, type ForgeWriteOptions } from '@sandforge/shared';
import {
  FORGE_QUERY_MAX_PAGES,
  FORGE_QUERY_MAX_RECORDS,
  cursorPages,
  objectOfQuery,
  queryAllPages,
} from '../modules/forge/queryAllPages.js';
import {
  formatSaveError,
  saveErrorDetail,
  toSaveOutcomes,
} from '../core/common/existingRecordMatch.js';
import { publishArticleVersion } from '../core/common/articlePublication.js';
import { insertAlone } from '../core/common/insertAlone.js';
import { withZeroKeysTaken } from '../core/common/zeroKeys.js';
import {
  parseRecordTypeInfos,
  type RecordTypeAvailability,
} from '../core/metadata/recordTypeAvailability.js';
import { readRecordTypePicklists } from '../core/metadata/recordTypePicklists.js';
import { orgCurrencyOf } from '../core/common/recordCurrencies.js';
import { conditionHeaders } from '../core/common/updateUnlessChanged.js';
import {
  destroyLookedAt,
  JUST_WRITTEN,
  lookBefore,
  whenAndWho,
} from '../core/removal/unlessChanged.js';
import {
  controllersOf,
  fieldBoundsOf,
  numberRoomOf,
  type FieldBounds,
} from '../modules/forge/describeBounds.js';

/**
 * The part of an object describe that Forge reads, kept once per org and
 * object. A raw jsforce describe carries labels, help text, URLs and every
 * picklist entry; only this projection is held in the cache.
 */
interface ForgeObjectDescribe {
  name: string;
  /** The object's label, which the graph names a record of it by in a sentence. */
  label?: string;
  /** False only when the org says so: jsforce omits the flag on some entities. */
  createable: boolean;
  /** Key prefix of the object's ids; `null` when the org gives none. */
  keyPrefix: string | null;
  /** Record types as the user the connection runs as sees them. */
  recordTypes: RecordTypeAvailability[];
  /** Whether the org follows its records in a feed; absent when the describe does not say. */
  feedEnabled?: boolean;
  fields: Array<{
    name: string;
    type: string;
    createable: boolean;
    nillable: boolean;
    referenceTo: string[];
    relationshipName: string | null;
    cascadeDelete: boolean;
    /** Active picklist values only. */
    picklistValues: string[];
    /** Whether the org refuses a value the picklist, or the record's type, does not hold. */
    restrictedPicklist: boolean;
    /** For a dependent picklist, the field whose value decides; `null` for any other field. */
    controllerName: string | null;
    /** Whether the org fills the field in at insert when a record leaves it out. */
    defaultedOnCreate: boolean;
    externalId: boolean;
    /** True unless the org says an update cannot set the field. */
    updateable: boolean;
    /**
     * The most characters the field takes; 0 when the describe gives none.
     * What an email address or a phone number is neutralized within.
     */
    length: number;
    /** The lookup filter of a reference field, `null` for a field with none. */
    lookupFilter: { optional: boolean } | null;
    /**
     * What else the describe says of the values the field takes — digits,
     * uniqueness, a formula, a lookup filter, which controlling values allow
     * each dependent value: what a simulation checks each row against.
     */
    bounds: FieldBounds;
    /**
     * Whether the org groups rows by the field, orders them by it, and
     * aggregates it: what the reads of a sample of the whole org ask before
     * a `GROUP BY` or an `ORDER BY` (a scratch org refused `COUNT(Id)` of feed
     * items). Absent when the describe does not say.
     */
    groupable?: boolean;
    sortable?: boolean;
    aggregatable?: boolean;
  }>;
  childRelationships: Array<{
    childSObject: string;
    field: string;
    relationshipName: string;
    cascadeDelete: boolean;
  }>;
}

/** Reduce a jsforce describe to {@link ForgeObjectDescribe}. */
export function toForgeObjectDescribe(
  meta: Awaited<ReturnType<Connection['describe']>>,
): ForgeObjectDescribe {
  const controllers = controllersOf(meta.fields);
  return {
    name: meta.name,
    ...(typeof meta.label === 'string' && meta.label !== '' ? { label: meta.label } : {}),
    // Default to true when jsforce omits the flag — only opt out when
    // the org explicitly says false (read-only system entities).
    createable: meta.createable !== false,
    keyPrefix: meta.keyPrefix ?? null,
    recordTypes: parseRecordTypeInfos(meta.recordTypeInfos),
    ...(typeof meta.feedEnabled === 'boolean' ? { feedEnabled: meta.feedEnabled } : {}),
    fields: meta.fields.map((f) => ({
      name: f.name,
      type: f.type,
      createable: f.createable ?? false,
      nillable: f.nillable ?? true,
      referenceTo: (f.referenceTo ?? []).filter((r): r is string => typeof r === 'string'),
      relationshipName: f.relationshipName ?? null,
      cascadeDelete: f.cascadeDelete === true,
      picklistValues: (f.picklistValues ?? [])
        .filter((p) => p?.active !== false && typeof p?.value === 'string')
        .map((p) => p.value as string),
      restrictedPicklist: f.restrictedPicklist === true,
      controllerName: f.controllerName ?? null,
      defaultedOnCreate: f.defaultedOnCreate === true,
      externalId: f.externalId === true,
      updateable: f.updateable !== false,
      length: typeof f.length === 'number' ? f.length : 0,
      // Read as `TargetGapReader.lookupFilterOf` reads it, without loading the
      // reader on the activation path.
      lookupFilter:
        typeof f.filteredLookupInfo === 'object' && f.filteredLookupInfo !== null
          ? {
              optional:
                (f.filteredLookupInfo as { optionalFilter?: unknown }).optionalFilter === true,
            }
          : null,
      bounds: fieldBoundsOf(f, controllers),
      ...(typeof f.groupable === 'boolean' ? { groupable: f.groupable } : {}),
      ...(typeof f.sortable === 'boolean' ? { sortable: f.sortable } : {}),
      ...(typeof f.aggregatable === 'boolean' ? { aggregatable: f.aggregatable } : {}),
    })),
    childRelationships: (meta.childRelationships ?? []).map((cr) => ({
      childSObject: cr.childSObject,
      field: cr.field,
      relationshipName: cr.relationshipName ?? cr.field,
      cascadeDelete: cr.cascadeDelete === true,
    })),
  };
}

/** The objects whose rows name a record of the object described, as discovery reads them. */
function childrenIn({ childRelationships }: ForgeObjectDescribe): ChildRelationship[] {
  return childRelationships.map(({ cascadeDelete, ...child }) => ({
    ...child,
    isCascadeDelete: cascadeDelete,
  }));
}

/**
 * Records one write call carries: jsforce's `MAX_DML_COUNT`, past which
 * `allowRecursive` sends an array in calls of this many. An empty one sends
 * none.
 */
const RECORDS_PER_WRITE_CALL = 200;

/**
 * The objects the target's assignment rules route: a run that applies them
 * writes these by REST, which asks for them, never as a Bulk API job, which
 * names none (`scripts/assignment-rules-off.test.mjs`).
 */
const ASSIGNED_OBJECTS: ReadonlySet<string> = new Set(['Lead', 'Case']);

/** Inputs required to wire the Forge orchestrator. */
export interface ForgeCompositionDeps {
  handlers: ExtensionHandlers;
  orgRegistry: OrgRegistry;
  orgManager: OrgManager;
  piiDetector: PIIDetector;
  log: (msg: string) => void;
  /**
   * The directory the extension owns for persistent data (globalStorageUri),
   * where the removal plans of past runs are kept. Without it a run is
   * removable while the history lists it.
   */
  storagePath?: string;
}

/**
 * Wire up the Forge orchestrator via dynamic imports, then inject it
 * into the handlers through the late setter (`setForgeOrchestrator`).
 *
 * Fire-and-forget by design: the 12 dynamic imports stay OFF the activation
 * hot path. The injection therefore lands AFTER `handlers.registerAll(router)`
 * — see the late-injection contract in `./lateServices.ts`. Failures are
 * logged, never thrown (the rest of the extension stays usable).
 *
 * @returns Settles once the module is wired or its failure logged, never
 *   rejecting: `deactivate` waits for it.
 */
export function initForgeComposition(deps: ForgeCompositionDeps): Promise<void> {
  const { handlers, orgRegistry, orgManager, piiDetector, log } = deps;

  return Promise.all([
    import('../modules/forge/GraphDiscoveryService.js'),
    import('../modules/forge/ForgeExecutor.js'),
    import('../modules/forge/ForgeOrchestrator.js'),
    import('../modules/forge/ForgePlanGenerator.js'),
    import('../modules/forge/ForgeComplianceService.js'),
    import('../modules/forge/ForgeMetadataDiff.js'),
    import('../modules/forge/ForgeBatchStrategy.js'),
    import('../modules/forge/ForgeTemplateStore.js'),
    import('../modules/forge/rehearsal/ForgeRehearser.js'),
    import('../core/connection/ConnectionHelper.js'),
    import('../modules/forge/fileTransfer.js'),
    import('../modules/forge/TargetAutomationReader.js'),
    import('../modules/forge/TargetGapReader.js'),
    import('../modules/forge/ForgeRemovalPlanStore.js'),
    import('../modules/forge/ForgeRunJournal.js'),
    import('../modules/forge/targetCreators.js'),
    import('../modules/forge/forgeBulkWrite.js'),
    import('../modules/forge/lostBulkJobs.js'),
    import('../core/engine/trackedBulkConnection.js'),
    import('../core/engine/jsforceBulk.js'),
    import('../modules/seed/seedDuplicateRules.js'),
  ])
    .then(
      ([
        { GraphDiscoveryService },
        { ForgeExecutor },
        { ForgeOrchestrator },
        { ForgePlanGenerator },
        { ForgeComplianceService },
        { ForgeMetadataDiff },
        { ForgeBatchStrategy: ForgeBatchStrategyService },
        { ForgeTemplateStore },
        { ForgeRehearser },
        { getJsforceConnection },
        fileTransfer,
        { TargetAutomationReader, targetAutomationQueries },
        { TargetGapReader, toolingValidationRules },
        { ForgeRemovalPlanStore },
        { nodeRunJournal },
        { createFactsOnce, readCreateFacts, whyNotCreatableOver },
        { forgeBulkWrite, BulkJobLostError },
        { LostBulkJobs },
        { trackedBulkConnection },
        { jsforceBulk },
        { objectsUnderDuplicateRules },
      ]) => {
        // Shared schema cache + timeout manager. Eliminates the 600+ describe
        // round-trips per forge run on a large org (350+ SObjects).
        // Per-call timeouts: describe 30s, describeGlobal 60s, queryCount 15s.
        // Without timeouts, jsforce calls hang indefinitely on rate-limited orgs.
        // What the describe cache holds, and for how long: `forgeDescribeCache`.
        const describeCache = forgeDescribeCache<ForgeObjectDescribe>();
        const describesUnderWay = new Map<string, Promise<ForgeObjectDescribe>>();
        // Each object with what the user may do with it, which a clone of the
        // whole org settles its objects by, beside the key prefix a record id
        // is resolved by.
        const describeGlobalCache = new SchemaCache<GlobalObject[]>({
          defaultTtl: 5 * 60_000,
          maxSize: 16,
          maxSizeBytes: 50 * 1024 * 1024,
        });
        const sfTimeouts = new TimeoutManager(30_000);

        /**
         * Drop what both caches hold, for every org or only the ones named.
         *
         * A re-discovery is the user saying the schema moved. Only the graph
         * used to be dropped, so the rebuild read the same describes for up to
         * five more minutes and produced the same graph — a field deployed on
         * the target stayed invisible to the drift check for that long.
         */
        const clearDescribes = (orgIds?: string[]): void => {
          if (!orgIds) {
            describeCache.clear();
            describeGlobalCache.clear();
            return;
          }
          for (const orgId of orgIds) {
            describeCache.invalidateByPrefix(`${orgId}::`);
            describeGlobalCache.invalidate(orgId);
          }
        };

        /**
         * The requests the executor's deps have sent, which a run counts its
         * calls by (`requestsSent`), and of them those each org was sent, by
         * its id (`requestsSentTo`): what a run's write gate prices of what it
         * sent its target before it, the source's reads apart. Discovery and
         * the drift check describe through the same cache and add nothing
         * here: a describe the run found held, or already under way, is not
         * one it sent.
         */
        let executorRequests = 0;
        const executorRequestsTo = new Map<string, number>();
        const countExecutorRequest = (orgId: string, requests = 1): void => {
          executorRequests += requests;
          executorRequestsTo.set(orgId, (executorRequestsTo.get(orgId) ?? 0) + requests);
        };

        /**
         * The Bulk API jobs a run closed and could not read back, the org
         * writing them perhaps still (`LostBulkJobs`): noted as
         * `bulkWriteRecords` loses them, each read again by its id through
         * the target's connection.
         */
        const lostJobs = new LostBulkJobs(async (orgId, jobId) => {
          const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
          return (await jsforceBulk(conn).bulk2.job('ingest', { id: jobId }).check()).state;
        });

        /**
         * The cached describe of `objectApiName` on `orgId`, fetched once.
         *
         * A caller that arrives while the same describe is under way waits for
         * it rather than sending a second one. `stops` are checked once the
         * connection is open, before the request goes out: jsforce cannot
         * cancel a request it has sent, so that is the last point where a
         * cancelled discovery or an expired timeout can still save the call.
         * They are the caller's own and never cancel a describe another
         * caller started.
         *
         * @param onSent - Told when this call sends the describe itself.
         */
        const describeOnce = async (
          orgId: string,
          objectApiName: string,
          stops: Array<AbortSignal | undefined> = [],
          onSent?: () => void,
        ): Promise<ForgeObjectDescribe> => {
          const key = `${orgId}::${objectApiName}`;
          const cached = describeCache.get(key);
          if (cached) return cached;
          const underWay = describesUnderWay.get(key);
          if (underWay) return underWay;

          const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
          for (const stop of stops) stop?.throwIfAborted();
          // The same describe may have started or finished while the
          // connection was opening.
          const settled = describeCache.get(key) ?? describesUnderWay.get(key);
          if (settled) return settled;

          onSent?.();
          // Sent for the discovery under way, if any: Review says what it cost.
          discoveryRequestSent(orgId);
          const request = conn
            .describe(objectApiName)
            .then((meta) => {
              const described = toForgeObjectDescribe(meta);
              describeCache.set(key, described);
              return described;
            })
            .finally(() => describesUnderWay.delete(key));
          describesUnderWay.set(key, request);
          return request;
        };

        const discoveryService = new GraphDiscoveryService({
          describeObject: (orgId, objectApiName, signal) =>
            sfTimeouts.withTimeout(
              `describe:${objectApiName}`,
              async (timeoutSignal): Promise<ObjectDescribe> => {
                const described = await describeOnce(orgId, objectApiName, [signal, timeoutSignal]);
                return {
                  name: described.name,
                  ...(described.label ? { label: described.label } : {}),
                  fields: described.fields.map((f) => ({
                    name: f.name,
                    type: f.type,
                    referenceTo: f.referenceTo,
                    relationshipName: f.relationshipName,
                    isMasterDetail: f.cascadeDelete,
                    nillable: f.nillable,
                    createable: f.createable,
                    updateable: f.updateable,
                    // What says it personal besides: a key, the part of an address, a checkbox's
                    // label, the digits a field of numbers takes.
                    ...(f.externalId ? { externalId: true } : {}),
                    ...(f.bounds.unique ? { unique: true } : {}),
                    ...(f.bounds.compoundFieldName
                      ? { compoundFieldName: f.bounds.compoundFieldName }
                      : {}),
                    ...(f.bounds.label ? { label: f.bounds.label } : {}),
                    ...numberRoomOf({ ...f.bounds, type: f.type }),
                  })),
                  childRelationships: childrenIn(described),
                };
              },
              30_000,
            ),
          // A count asked to take every row goes through the org's `queryAll`
          // (`scanAll`), which still answers for the archived activities.
          queryCount: (orgId, soql, signal, options) =>
            sfTimeouts.withTimeout(
              `queryCount`,
              async (timeoutSignal) => {
                const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
                signal?.throwIfAborted();
                timeoutSignal.throwIfAborted();
                discoveryRequestSent(orgId);
                const result = await conn.query<{ expr0: number }>(
                  soql,
                  options?.all ? { scanAll: true } : undefined,
                );
                return result.totalSize;
              },
              15_000,
            ),
          // The describe kept here carries no labels: the API name stands in
          // for one, and a text field named for an email address or a phone
          // number — `Notification_Email__c`, `SMS_Number__c` — is read from
          // the words of that name, which the detector's patterns never found.
          detectPII: (fields) => personalFieldsByApiName(piiDetector, fields),
          // How the org classifies its fields in Setup, read when Review asks
          // for the objects of a run that anonymizes (`forge:classification`):
          // a field an admin put in GDPR is anonymized whatever its name.
          readFieldClassification: async (orgId, objects) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            return readOrgClassification(toolingReadOf(conn), objects);
          },
          // The last records of the run's objects, for Review to count the
          // texts that read as someone's full name (`forge:texts-like-names`).
          queryRows: async (orgId, soql) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            return conn.query<Record<string, unknown>>(soql);
          },
          describeGlobal: async (orgId, signal) => {
            const cached = describeGlobalCache.get(orgId);
            if (cached) return cached;
            const result = await sfTimeouts.withTimeout(
              'describeGlobal',
              async (timeoutSignal) => {
                const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
                signal?.throwIfAborted();
                timeoutSignal.throwIfAborted();
                discoveryRequestSent(orgId);
                const r = await conn.describeGlobal();
                return r.sobjects.map((s): GlobalObject => ({
                  name: s.name,
                  keyPrefix: s.keyPrefix ?? null,
                  queryable: s.queryable,
                  createable: s.createable,
                  updateable: s.updateable,
                  deletable: s.deletable,
                  customSetting: s.customSetting,
                  layoutable: s.layoutable,
                }));
              },
              60_000,
            );
            describeGlobalCache.set(orgId, result);
            return result;
          },
          // What the target's Tooling API serves is metadata, which a clone of
          // the whole org leaves out as such.
          toolingObjects: (orgId, signal) =>
            sfTimeouts.withTimeout(
              'toolingDescribeGlobal',
              async (timeoutSignal) => {
                const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
                signal?.throwIfAborted();
                timeoutSignal.throwIfAborted();
                discoveryRequestSent(orgId);
                const answer = await conn.tooling.describeGlobal();
                return answer.sobjects.map((sobject) => sobject.name);
              },
              60_000,
            ),
          // The org's own figure of each object's records, refreshed by the
          // org now and then, read in one call.
          recordCounts: (orgId, signal) =>
            sfTimeouts.withTimeout(
              'recordCount',
              async (timeoutSignal) => {
                const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
                signal?.throwIfAborted();
                timeoutSignal.throwIfAborted();
                discoveryRequestSent(orgId);
                return conn.request<unknown>(`/services/data/v${conn.version}/limits/recordCount`);
              },
              60_000,
            ),
          // Who may be given Create on what in the target, read once for
          // Review's metadata comparison and its gaps (`createFacts` below).
          createFacts: (orgId) => createFacts(orgId),
        });

        const batchStrategyService = new ForgeBatchStrategyService();

        /**
         * What the writes of the run under way ask of the target's rules, as
         * the orchestrator sets it before each run (`setWriteOptions`): the
         * executor holds one run at a time.
         */
        let runWrites: ForgeWriteOptions = { applyAssignmentRules: false };
        /**
         * The most rows of one object the run under way reads, as the
         * orchestrator sets it before each run (`setReadOptions`).
         */
        let runReads = { maxRecordsPerObject: FORGE_QUERY_MAX_RECORDS };

        const executorDeps: ForgeExecutorDeps = {
          queryRecords: async (orgId, soql, onTruncated) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            // `conn.query` returns only the FIRST page (2 000 records
            // max), so a 50 000-row object silently cloned as 2 000 rows.
            // `queryAllPages` follows the cursor, bounded, and says when a
            // bound cut the read short. See queryAllPages.ts for the bounds.
            const { records, pages, truncated } = await queryAllPages<Record<string, unknown>>(
              {
                // jsforce hands back a thenable `Query`, not a Promise.
                query: async (q) => {
                  countExecutorRequest(orgId);
                  return conn.query<Record<string, unknown>>(q);
                },
                queryMore: async (url) => {
                  countExecutorRequest(orgId);
                  return conn.queryMore<Record<string, unknown>>(url);
                },
              },
              soql,
              runReads.maxRecordsPerObject,
            );
            if (truncated) {
              // The output channel says how short the read was; the callback
              // is what puts the object in the summary the wizard shows.
              onTruncated?.();
              log(
                `[forge] ${objectOfQuery(soql)}: query stopped at ${records.length} record(s) ` +
                  `after ${pages} page(s) (cap: ${runReads.maxRecordsPerObject} records, ` +
                  `sandforge.forge.maxRecordsPerObject; at least ${FORGE_QUERY_MAX_PAGES} pages) ` +
                  '— the source has more rows than were cloned. Split the run with filters that ' +
                  'each stay under the bound to clone the rest.',
              );
            }
            return records;
          },
          // A run of whole tables reads each object a page at a time, writing
          // each before it asks for the next: nothing here holds the rows. A
          // read asked to take the archived activities goes through the org's
          // `queryAll` (`scanAll`). Its next pages go by the locator that read
          // gave, which jsforce 3 hands back as `/query/<locator>` whatever
          // opened it (`Query.locatorToUrl`): the cursor is the org's, opened
          // by `queryAll`. Unproven against an org: an archived task past the
          // first page of such a read.
          queryPages: (orgId, soql, options) =>
            (async function* pages(): AsyncGenerator<Record<string, unknown>[]> {
              const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
              yield* cursorPages<Record<string, unknown>>(
                {
                  query: async (q) => {
                    countExecutorRequest(orgId);
                    return conn.query<Record<string, unknown>>(q);
                  },
                  queryAll: async (q) => {
                    countExecutorRequest(orgId);
                    return conn.query<Record<string, unknown>>(q, { scanAll: true });
                  },
                  queryMore: async (url) => {
                    countExecutorRequest(orgId);
                    return conn.queryMore<Record<string, unknown>>(url);
                  },
                },
                soql,
                options,
              );
            })(),
          countRecords: async (orgId, soql, options) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return (await conn.query(soql, options?.all ? { scanAll: true } : undefined)).totalSize;
          },
          // The org's currency settings, one row: whether advanced currency
          // management is on, which the user's access cannot always tell.
          queryTooling: async (orgId, soql) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return (await conn.tooling.query<Record<string, unknown>>(soql)).records;
          },
          // `allowRecursive` is what makes jsforce split an oversized array
          // itself: `if (records.length > MAX_DML_COUNT && options.allowRecursive)`
          // (jsforce 3.10 connection.js:800,887,938). Without it the whole array
          // goes out as one request and Salesforce rejects anything over 200.
          // The callers batch explicitly too — they need per-batch progress —
          // but this closes the class rather than the two call sites that were
          // found: any future writer through these deps is bounded by default.
          insertRecords: async (orgId, objectName, records) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId, Math.ceil(records.length / RECORDS_PER_WRITE_CALL));
            /*
             * A clone is a deliberate duplicate. The target sandbox is a copy
             * of the org the records come from, so a duplicate rule fires on
             * every one of them: run against a real pair of orgs, the root
             * Account was refused with DUPLICATES_DETECTED before a single
             * record was written, and the whole graph under it was skipped.
             * The header tells Salesforce to save anyway, and applies to
             * duplicate RULES only — a unique index still refuses, which is
             * right. What guards a production org is the production guard.
             * The run sets each record's owner: the target's assignment rules
             * apply only when it asks (`forgeWriteHeaders`).
             */
            const results = await conn.sobject(objectName).create(records, {
              allowRecursive: true,
              headers: forgeWriteHeaders(runWrites),
            });
            // Read with its status code and the records a duplicate rule
            // matched. Only the message used to be kept, so a unique index
            // refusing a row the target already held reached the executor as
            // "duplicate value found: …" with nothing naming it a duplicate.
            return toSaveOutcomes(results, objectName);
          },
          // One record a call: what a duplicate rule matched is said to no other.
          insertAlone: async (orgId, objectName, record) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return insertAlone(conn, objectName, record, runWrites);
          },
          updateRecords: async (orgId, objectName, records, condition) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId, Math.ceil(records.length / RECORDS_PER_WRITE_CALL));
            const results = await conn
              .sobject(objectName)
              .update(records as unknown as { Id: string }[], {
                allowRecursive: true,
                headers: { ...forgeWriteHeaders(runWrites), ...conditionHeaders(condition) },
              });
            const arr = Array.isArray(results) ? results : [results];
            // With each error's code and fields: what says a lookup filter
            // refused the record a lookup of the second pass named.
            return arr.map((r, i) => ({
              id: r.id ?? (records[i]['Id'] as string) ?? '',
              success: r.success,
              errors: (r.errors ?? []).map(formatSaveError),
              errorDetails: (r.errors ?? []).map(saveErrorDetail),
            }));
          },
          // The task Salesforce wrote beside an earlier run's as an email was
          // tied, a moment old: read again right before it goes, one a person
          // has written on since stays (`core/removal/unlessChanged.ts`).
          deleteRecords: async (orgId, objectName, ids) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            const look = lookBefore(
              {
                query: async (soql) => {
                  countExecutorRequest(orgId);
                  return conn.query<Record<string, unknown>>(soql);
                },
                userId: () => {
                  countExecutorRequest(orgId);
                  return whenAndWho(conn).userId();
                },
              },
              JUST_WRITTEN,
            );
            return toSaveOutcomes(
              await destroyLookedAt(look, objectName, ids, (going) => {
                countExecutorRequest(orgId, Math.ceil(going.length / RECORDS_PER_WRITE_CALL));
                return conn.sobject(objectName).destroy(going, { allowRecursive: true });
              }),
              objectName,
            );
          },
          publishArticle: async (orgId, _objectName, version) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            await publishArticleVersion(conn, version.Id);
          },
          upsertRecords: async (orgId, objectName, externalIdField, records) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId, Math.ceil(records.length / RECORDS_PER_WRITE_CALL));
            const results = await conn
              .sobject(objectName)
              .upsert(withZeroKeysTaken(records, externalIdField), externalIdField, {
                allowRecursive: true,
                headers: forgeWriteHeaders(runWrites),
              });
            return toSaveOutcomes(results, objectName);
          },
          describeFields: async (orgId, objectName) => {
            const described = await describeOnce(orgId, objectName, [], () =>
              countExecutorRequest(orgId),
            );
            return described.fields.map((f) => ({
              name: f.name,
              type: f.type,
              queryable: true,
              createable: f.createable,
              isReference: f.type === 'reference',
              referenceTo: f.referenceTo,
              nillable: f.nillable,
              picklistValues: f.picklistValues,
              restrictedPicklist: f.restrictedPicklist,
              ...(f.controllerName ? { controllerName: f.controllerName } : {}),
              defaultedOnCreate: f.defaultedOnCreate,
              externalId: f.externalId,
              updateable: f.updateable,
              ...(f.length > 0 ? { length: f.length } : {}),
              ...f.bounds,
              ...(f.groupable !== undefined ? { groupable: f.groupable } : {}),
              ...(f.sortable !== undefined ? { sortable: f.sortable } : {}),
              ...(f.aggregatable !== undefined ? { aggregatable: f.aggregatable } : {}),
            }));
          },
          isObjectCreatable: async (orgId, objectName) =>
            (await describeOnce(orgId, objectName, [], () => countExecutorRequest(orgId)))
              .createable,
          childrenOf: async (orgId, objectName) =>
            childrenIn(
              await describeOnce(orgId, objectName, [], () => countExecutorRequest(orgId)),
            ),
          // The describe the field sets were read from: a run asks it for the
          // key prefix and record types without a request of its own.
          describeObject: async (orgId, objectName) => {
            const described = await describeOnce(orgId, objectName, [], () =>
              countExecutorRequest(orgId),
            );
            // A record type closed to the running user is what the run tells
            // the user to change in the target. Kept for five minutes, the
            // answer would hold the object back again on the retry that
            // follows the change: it is not kept past the run that read it.
            if (described.recordTypes.some((type) => !type.available && !type.master)) {
              describeCache.invalidate(`${orgId}::${objectName}`);
            }
            return {
              keyPrefix: described.keyPrefix,
              recordTypes: described.recordTypes,
              ...(described.feedEnabled === undefined
                ? {}
                : { feedEnabled: described.feedEnabled }),
            };
          },
          // The same, read again from the org, never from what this window
          // holds: asked once the mute's lease assigned a permission set,
          // which may have opened record types to the user the run writes as.
          // A describe read just after the assignment says so; the one held
          // from before it says the types as they were.
          describeObjectAgain: async (orgId, objectName) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            const described = toForgeObjectDescribe(await conn.describe(objectName));
            return { keyPrefix: described.keyPrefix, recordTypes: described.recordTypes };
          },
          // What a record type allows of the object's picklists: one UI API
          // request per object and record type, which the run keeps.
          recordTypePicklists: async (orgId, objectName, recordTypeId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return readRecordTypePicklists(conn, objectName, recordTypeId);
          },
          batchStrategy: batchStrategyService,
          // What a run asked to copy files reads and writes: one file per
          // request each way, and the target's file storage before any.
          readFileBody: async (orgId, objectApiName, id) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return fileTransfer.readFileBody(conn, objectApiName, id);
          },
          insertFile: async (orgId, objectApiName, record) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return fileTransfer.insertFile(conn, objectApiName, record);
          },
          remainingFileStorageMB: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return fileTransfer.remainingFileStorageMB(conn);
          },
          requestsSent: () => executorRequests,
          // The owner of an opportunity the run sends without one, whose
          // team the platform writes with it: what a simulation links a team
          // row to, as the rehearsal and the run do.
          runningUser: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            return (await conn.identity()).user_id;
          },
          // The target's clock, kept beside this machine's as the run writes.
          orgTime: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return (await conn.soap.getServerTimestamp()).timestamp;
          },
          // The currency of an org of one currency, which its Organization
          // does not hold: the API says it of an org that holds no other.
          orgCurrency: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return orgCurrencyOf(await conn.soap.getUserInfo());
          },
          // A write sent as a Bulk API job, on the run's own job limiter; each
          // call it sends the org — opened, sent, closed, each read of its
          // state and of its results, the job read back by its id — counted
          // as it goes. No job of a lead or a case goes while the run applies
          // the target's assignment rules: a job names no assignment rule, and
          // a REST write asks for them (`forgeWriteHeaders`). Refused before
          // anything is sent, the object goes by REST.
          bulkWriteRecords: async (orgId, objectName, operation, records, options) => {
            if (runWrites.applyAssignmentRules && ASSIGNED_OBJECTS.has(objectName)) {
              return {
                answers: [],
                rows: [],
                unmatchedIds: [],
                untouched: {
                  reason: `the run applies the target's assignment rules, which a job cannot`,
                  unsupported: true,
                },
                requests: 0,
              };
            }
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            const tracked = trackedBulkConnection(jsforceBulk(conn), (requests) => {
              countExecutorRequest(orgId, requests);
            });
            try {
              return await forgeBulkWrite(
                tracked.connection,
                options.bulkManager,
                objectName,
                operation,
                records,
                {
                  ...(options.externalIdField ? { externalIdField: options.externalIdField } : {}),
                  ...(options.signal ? { signal: options.signal } : {}),
                  ...(options.onOpened ? { onOpened: options.onOpened } : {}),
                },
              );
            } catch (err: unknown) {
              // Closed and not read back: the org may be writing it still.
              if (err instanceof BulkJobLostError) {
                lostJobs.note({
                  orgId,
                  objectApiName: objectName,
                  ...(err.jobId ? { jobId: err.jobId } : {}),
                });
              }
              throw err;
            }
          },
          // The objects an active duplicate rule of the target watches: a job
          // carries no header that waives one.
          duplicateRuleObjects: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            countExecutorRequest(orgId);
            return objectsUnderDuplicateRules(conn);
          },
          // The rules a simulation judges the updates of its second pass by.
          secondPassRules: (orgId, objectApiName) =>
            targetGaps.secondPassRules(orgId, objectApiName),
          // No `anonymize`: what a run anonymizes comes with the run — the
          // fields selected on each node, the methods Review holds — and the
          // executor keys an anonymizer of its own to each run. The one wired
          // here was handed an empty field list, so every record was written
          // as the source held it whatever the page said.
        };
        const executor = new ForgeExecutor({ ...executorDeps, datesOf: datesIn });

        const planGenerator = new ForgePlanGenerator();
        const complianceService = new ForgeComplianceService();

        // Review's read of the target's queries, which the metadata diff
        // shares with the gaps: what a permission set can give Create on and
        // whether the user holds Modify All Data, read once for both while
        // the describes are kept.
        const targetQueries = targetAutomationQueries((orgId) =>
          getJsforceConnection(orgId, orgRegistry, orgManager),
        );
        const createFacts = createFactsOnce(
          async (orgId) =>
            (
              await readCreateFacts(
                {
                  describeFields: async (factsOrgId, objectApiName) => {
                    let sent = false;
                    const described = await describeOnce(factsOrgId, objectApiName, [], () => {
                      sent = true;
                    });
                    return { sent, fields: described.fields };
                  },
                  // Its describe counts itself as it is sent; its query here.
                  query: async (queryOrgId, soql) => {
                    try {
                      const answer = await targetQueries.query(queryOrgId, soql);
                      discoveryRequestSent(queryOrgId, answer.requests);
                      return answer;
                    } catch (err: unknown) {
                      discoveryRequestSent(queryOrgId);
                      throw err;
                    }
                  },
                },
                orgId,
              )
            ).facts,
          5 * 60_000,
        );

        const metadataDiff = new ForgeMetadataDiff({
          whyNotCreatable: whyNotCreatableOver(targetQueries.toolingQuery, createFacts),
          describeObject: async (orgId, objectApiName) => {
            const described = await describeOnce(orgId, objectApiName);
            return {
              createable: described.createable,
              fields: described.fields.map((f) => ({
                name: f.name,
                type: f.type,
                createable: f.createable,
              })),
            };
          },
        });

        // Review's read of the target's flows and triggers: the regular API for
        // the flows, the Tooling API for the triggers and the start conditions.
        const targetAutomation = new TargetAutomationReader(targetQueries);

        // Review's read of what the target holds against the rows: its rules
        // over both APIs, the fields from the describes the run and the
        // metadata diff share, its budget from `/limits`, its duplicate rules'
        // actions from the Metadata API.
        const targetGaps = new TargetGapReader({
          ...targetQueries,
          createFacts,
          describeFields: async (orgId, objectApiName) => {
            let sent = false;
            const described = await describeOnce(orgId, objectApiName, [], () => {
              sent = true;
            });
            return {
              sent,
              createable: described.createable,
              fields: described.fields.map((f) => ({
                name: f.name,
                type: f.type,
                createable: f.createable,
                nillable: f.nillable,
                defaultedOnCreate: f.defaultedOnCreate,
                referenceTo: f.referenceTo,
                picklistValues: f.picklistValues,
                lookupFilter: f.lookupFilter,
              })),
            };
          },
          readDuplicateRules: async (orgId, fullNames) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            const answer: unknown = await conn.metadata.read('DuplicateRule', fullNames);
            return Array.isArray(answer) ? answer : [answer];
          },
          readLimits: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            return conn.request({ method: 'GET', url: '/limits' });
          },
        });

        // No workspace folder means no `.sandforge/` to write into, so the
        // store is not constructed at all and the handler stays on its
        // ConfigStore path rather than writing to a path rooted at ''.
        const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
        const templateStore = workspacePath
          ? new ForgeTemplateStore({
              workspacePath,
              readFile: (path) => fs.readFile(path, 'utf-8'),
              writeFile: (path, content) => fs.writeFile(path, content, 'utf-8'),
              mkdir: (path) => fs.mkdir(path, { recursive: true }).then(() => undefined),
            })
          : undefined;

        // What removing each past run takes, kept in the extension's own
        // storage past the history's twenty runs, whatever folder is open.
        const removalPlans = deps.storagePath
          ? new ForgeRemovalPlanStore({
              storagePath: deps.storagePath,
              readFile: (path) => fs.readFile(path, 'utf-8'),
              writeFile: (path, content) => fs.writeFile(path, content, 'utf-8'),
              rename: (from, to) => fs.rename(from, to),
              mkdir: (path) => fs.mkdir(path, { recursive: true }).then(() => undefined),
              listFiles: (path) => fs.readdir(path),
            })
          : undefined;

        // What a run of whole tables creates, page by page, kept as it goes:
        // removable once a window closed under the run.
        const runJournal = deps.storagePath ? nodeRunJournal(deps.storagePath) : undefined;

        // A rehearsal reads through the run's own deps, and creates its sample
        // in the target in composite calls that each roll back whole. Its
        // calls are its own to count: they are none of a run's. The duplicate
        // header sent with the call reaches none of its subrequests, which
        // carry their own (`compositeBody`): an Alert rule reads only those.
        const rehearser = new ForgeRehearser({
          reads: executorDeps,
          discoveryService,
          composite: async (orgId, body, headers) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            return conn.request({
              method: 'POST',
              url: '/composite',
              body: JSON.stringify(body),
              headers: { 'Content-Type': 'application/json', ...headers },
            });
          },
          apiPath: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            return `/services/data/v${conn.version}`;
          },
          // The owner of an opportunity the run sends without one, whose
          // team the platform writes with it.
          runningUser: async (orgId) => {
            const conn = await getJsforceConnection(orgId, orgRegistry, orgManager);
            return (await conn.identity()).user_id;
          },
          // The rule a validation refusal is of, read as Review's gaps read
          // the rules: one the ticked mute lifts is said lifted in Gaps. With
          // its field by the org's own label and what its formula reads, by
          // which the run tells one that refuses an address or a number.
          validationRules: (orgId, objectApiNames) =>
            toolingValidationRules(
              async (soql) => (await targetQueries.toolingQuery(orgId, soql)).records,
              (soqls) => targetQueries.toolingQueries(orgId, soqls),
              (reads) => targetQueries.toolingRetrieves(orgId, reads),
              { reads: true },
            )(objectApiNames),
        });

        const forgeOrchestrator = new ForgeOrchestrator({
          discoveryService,
          executor,
          planGenerator,
          clearDescribes,
          setWriteOptions: (options) => {
            runWrites = options;
          },
          setReadOptions: (options) => {
            runReads = options;
          },
        });

        handlers.setForgeOrchestrator(forgeOrchestrator, {
          planGenerator,
          complianceService,
          metadataDiff,
          targetAutomation,
          targetGaps,
          templateStore,
          removalPlans,
          runJournal,
          rehearser,
          // The Apex test class of one record: read as a run reads, by the
          // same deps, whose writes it never calls.
          recordAsApex: {
            reads: executorDeps,
            discovery: discoveryService,
            apiVersion: async (orgId) =>
              (await getJsforceConnection(orgId, orgRegistry, orgManager)).version,
          },
          // The executor's own count, read as a run goes: its progress says
          // the calls made so far, which its result counts once it ends.
          requestsSent: () => executorRequests,
          // And what of it each org was sent: a run's gate prices what it
          // sent its target before it, as the command line prices all it sent.
          requestsSentTo: (orgId) => executorRequestsTo.get(orgId) ?? 0,
          lostBulkJobs: lostJobs,
        });
        // The plans of samples and the roots that simulations kept a day or
        // more ago go as the panels open: they hold a production's ids, and
        // went only as a sample or a clone from a query was simulated or run,
        // so a simulation no run followed kept them past their day.
        if (runJournal) void handlers.sweepForgePlans();
        log('Forge v2 module initialized.');
      },
    )
    .catch((err) => log(`Failed to init Forge module: ${String(err)}`));
}

/**
 * Tell the panels when `sandforge.forge.graphView` changes in the editor. Each
 * panel reads it as it opens: one already open kept the view it opened with
 * until it was closed.
 *
 * @returns the Disposable — the caller MUST push it to context.subscriptions.
 */
export function registerForgeGraphViewListener(
  handlers: Pick<ExtensionHandlers, 'postSettings'>,
): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    // So is `sandforge.anonymization.mode`: what a run anonymizes by default.
    if (
      event.affectsConfiguration('sandforge.forge.graphView') ||
      event.affectsConfiguration('sandforge.anonymization.mode')
    ) {
      handlers.postSettings();
    }
  });
}
