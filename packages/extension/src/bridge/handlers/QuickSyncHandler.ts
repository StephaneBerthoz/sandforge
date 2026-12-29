import { QuickSyncConfigSchema } from '@sandforge/shared';
import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError, sendNotification } from './HandlerTypes.js';
import {
  validatePayload,
  quickSyncSuggestObjectsPayloadSchema,
  quickSyncDetectRelationshipsPayloadSchema,
  quickSyncPreviewPayloadSchema,
  quickSyncExecutePayloadSchema,
} from '../validatePayload.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { SmartObjectSuggester } from '../../modules/sync/SmartObjectSuggester.js';
import { RelationshipDetector } from '../../modules/sync/RelationshipDetector.js';
import type { DescribeFieldInfo } from '../../modules/sync/RelationshipDetector.js';
import { QuickSyncPreviewEstimator } from '../../modules/sync/QuickSyncPreviewEstimator.js';
import type { RecordCountResult } from '../../modules/sync/QuickSyncPreviewEstimator.js';
import { AutoFieldMapper } from '../../modules/sync/AutoFieldMapper.js';
import {
  quickSyncFieldsOf,
  type QuickSyncField,
  type QuickSyncFieldMap,
} from '../../modules/sync/quickSyncFields.js';
import { describeCached } from '../../core/connection/describeCache.js';
import { inPool } from '../../modules/dataops/RecordRemoval.js';
import { articleSource } from '../../modules/sync/articleSource.js';
import { syncReadCapOf } from '../../modules/sync/syncReadCap.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { PERSON_ACCOUNT_FLAG, PERSON_CONTACT_FIELD } from '../../core/common/platformRecords.js';

/** Message types handled by QuickSyncHandler. */
const QUICKSYNC_TYPES = new Set([
  'quicksync:suggest-objects',
  'quicksync:detect-relationships',
  'quicksync:preview',
  'quicksync:execute',
]);

/**
 * The objects read at once, their count and their fields: the page waits
 * thirty seconds for all of them, and one after the other, twenty-five
 * objects of a slow org took them.
 */
const OBJECTS_READ_AT_ONCE = 5;

/** Smart defaults for Quick Sync execution. */
const QUICK_SYNC_DEFAULTS = {
  direction: 'source_to_target' as const,
  mode: 'full' as const,
  conflictStrategy: 'source_wins' as const,
  /*
   * Insert, not upsert: Quick Sync asks for no External ID field, so the
   * writer fell back to matching on `Id` — a source-org id the target has
   * never issued, on a payload that does not carry `Id` at all. Every Quick
   * Sync was an upsert that could not match. Running it twice now inserts the
   * records twice, which is the honest behaviour for a flow whose job is to
   * populate an empty sandbox; an upsert needs a key, and the wizard is where
   * you name one.
   */
  operation: 'insert' as const,
  batchSize: 200,
};

/**
 * Domain handler for Quick Sync webview-to-extension messages.
 *
 * Orchestrates the 3-click flow: object suggestions, relationship detection,
 * preview estimation, and execution with smart defaults.
 */
export class QuickSyncHandler implements DomainHandler {
  private readonly suggester = new SmartObjectSuggester();
  private readonly relationshipDetector = new RelationshipDetector();
  private readonly previewEstimator = new QuickSyncPreviewEstimator();
  /*
   * Same names alone (0.9: the case, the underscores and `__c` aside). No
   * Quick Sync screen shows a mapping, and a guess by label or by part of a
   * name wrote `Hire_Date__c` into `Fire_Date__c`, unsaid. A field the target
   * lacks is left out, as on the Sync tab with no mapping.
   */
  private readonly autoFieldMapper = new AutoFieldMapper(0.9);

  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {}

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!QUICKSYNC_TYPES.has(msg.type)) return false;

    switch (msg.type) {
      case 'quicksync:suggest-objects':
        await this.handleSuggestObjects(msg);
        return true;
      case 'quicksync:detect-relationships':
        await this.handleDetectRelationships(msg);
        return true;
      case 'quicksync:preview':
        await this.handlePreview(msg);
        return true;
      case 'quicksync:execute':
        await this.handleExecute(msg);
        return true;
      default:
        return false;
    }
  }

  /**
   * Suggest top 5 common objects filtered by org availability.
   * Payload: { orgId, alreadySelected }
   */
  private async handleSuggestObjects(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      quickSyncSuggestObjectsPayloadSchema,
      msg,
      'quicksync:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;

    try {
      const conn = await getJsforceConnection(
        payload.orgId ?? '',
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const result = await conn.describeGlobal();

      const availableObjects = (
        result.sobjects as Array<{ name: string; createable: boolean; queryable: boolean }>
      )
        .filter((s) => s.createable && s.queryable)
        .map((s) => s.name);

      const suggestions = this.suggester.suggest(availableObjects, payload.alreadySelected ?? []);

      // The whole list, which the search finds in: it was computed and
      // thrown away, and the search looked among the five suggestions.
      const response = buildResponse(this.deps, msg, 'quicksync:suggest-objects:response', {
        suggestions,
        availableObjects: [...availableObjects].sort((a, b) => a.localeCompare(b)),
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'quicksync:suggest-objects', 'quicksync:error', msg, err);
    }
  }

  /**
   * Detect parent object dependencies for a given object.
   * Payload: { orgId, objectApiName, alreadySelected, availableObjects? }
   *
   * `availableObjects` is optional: the QuickSync webview wizard does not know
   * the org's full object catalogue, so when it is omitted the list is derived
   * from `describeGlobal` (same createable+queryable filter as suggestions).
   */
  private async handleDetectRelationships(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      quickSyncDetectRelationshipsPayloadSchema,
      msg,
      'quicksync:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;

    try {
      const conn = await getJsforceConnection(
        payload.orgId ?? '',
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const describeResult = await conn.describe(payload.objectApiName ?? '');

      const fields: DescribeFieldInfo[] = (
        describeResult.fields as Array<{
          name: string;
          type: string;
          referenceTo?: string[];
          relationshipName?: string | null;
        }>
      ).map((f) => ({
        name: f.name,
        type: f.type,
        referenceTo: f.referenceTo ?? [],
        relationshipName: f.relationshipName ?? null,
      }));

      // Fall back to the live org catalogue when the caller cannot provide it.
      const availableObjects =
        payload.availableObjects ??
        (
          (await conn.describeGlobal()).sobjects as Array<{
            name: string;
            createable: boolean;
            queryable: boolean;
          }>
        )
          .filter((s) => s.createable && s.queryable)
          .map((s) => s.name);

      const suggestions = this.relationshipDetector.detect(
        payload.objectApiName ?? '',
        fields,
        payload.alreadySelected ?? [],
        availableObjects,
      );

      const response = buildResponse(this.deps, msg, 'quicksync:detect-relationships:response', {
        suggestions,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'quicksync:detect-relationships', 'quicksync:error', msg, err);
    }
  }

  /**
   * Compute preview (record counts, API call estimates) for selected objects.
   * Payload: { sourceOrgId, selectedObjects, parentObjects }
   */
  private async handlePreview(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      quickSyncPreviewPayloadSchema,
      msg,
      'quicksync:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;

    try {
      const conn = await getJsforceConnection(
        payload.sourceOrgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );

      // `addParentObject` pushes a parent into BOTH lists, so concatenating them
      // described, previewed, synced and counted the same object twice.
      const allObjects = [
        ...new Set([...payload.selectedObjects, ...(payload.parentObjects ?? [])]),
      ];
      // The run reads each object to the setting's bound, as the Sync tab's
      // run does: counted past it, the preview said every record and its
      // calls, and the run copied the bound's worth.
      const readCap = syncReadCapOf(
        this.deps.services?.getSandforgeSetting?.<unknown>('sync.maxRecordsPerObject', undefined),
      );

      const count = articleSource(async (soql: string) => conn.query<{ expr0: number }>(soql));
      const counted = async (objectApiName: string): Promise<RecordCountResult> => {
        const [result, fields, persons] = await Promise.all([
          count(`SELECT COUNT() FROM ${objectApiName}`),
          // Beside the count, not after it: the page waits 30 seconds for all.
          payload.targetOrgId
            ? this.fieldsSaid(payload.sourceOrgId, payload.targetOrgId, objectApiName)
            : {},
          payload.targetOrgId && objectApiName === 'Contact'
            ? this.personContacts(payload.sourceOrgId, payload.targetOrgId, count)
            : 0,
        ]);
        const held = result.totalSize ?? 0;
        if (held > readCap) {
          return { objectApiName, count: readCap, heldInSource: held, ...fields };
        }
        return {
          objectApiName,
          count: Math.max(0, held - persons),
          ...(persons > 0 ? { personContactsLinked: persons } : {}),
          ...fields,
        };
      };
      // In the order asked, whichever answers first.
      const recordCounts = await inPool(
        allObjects.map((objectApiName) => () => counted(objectApiName)),
        OBJECTS_READ_AT_ONCE,
      );

      const parentSet = new Set(payload.parentObjects ?? []);
      const preview = { ...this.previewEstimator.estimate(recordCounts, parentSet), readCap };

      const response = buildResponse(this.deps, msg, 'quicksync:preview:response', { preview });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'quicksync:preview', 'quicksync:error', msg, err);
    }
  }

  /**
   * The fields a run copies of an object and those it leaves out. Described
   * once per org for a few minutes: the estimate, the configuration and the
   * run ask the same of the same orgs.
   */
  private async fieldsOf(
    sourceOrgId: string,
    targetOrgId: string,
    objectApiName: string,
  ): Promise<QuickSyncFieldMap> {
    const [source, target] = await Promise.all([
      this.described(sourceOrgId, objectApiName),
      this.described(targetOrgId, objectApiName),
    ]);
    return quickSyncFieldsOf(this.autoFieldMapper, source, target);
  }

  /** The fields an org's describe gives an object, kept for a few minutes. */
  private async described(orgId: string, objectApiName: string): Promise<QuickSyncField[]> {
    const { fields } = await describeCached(orgId, objectApiName, async () =>
      (await getJsforceConnection(orgId, this.deps.orgRegistry, this.deps.orgManager)).describe(
        objectApiName,
      ),
    );
    return fields as QuickSyncField[];
  }

  /**
   * How many contacts of the source are person accounts', which the run ties
   * to those the target writes with the accounts and does not send. None
   * where one of the two orgs has no person accounts, or does not say.
   */
  private async personContacts(
    sourceOrgId: string,
    targetOrgId: string,
    count: (soql: string) => Promise<{ totalSize?: number }>,
  ): Promise<number> {
    try {
      const [contact, account] = await Promise.all([
        this.described(sourceOrgId, 'Contact'),
        this.described(targetOrgId, 'Account'),
      ]);
      if (
        !contact.some((field) => field.name === PERSON_ACCOUNT_FLAG) ||
        !account.some((field) => field.name === PERSON_CONTACT_FIELD)
      ) {
        return 0;
      }
      const { totalSize } = await count(
        `SELECT COUNT() FROM Contact WHERE ${PERSON_ACCOUNT_FLAG} = true`,
      );
      return totalSize ?? 0;
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] quicksync:preview contacts of person accounts uncounted: ${extractErrorMessage(err)}`,
      );
      return 0;
    }
  }

  /**
   * What the estimate says of an object's fields: those the run leaves out, or
   * why they could not be read. An org that does not describe the object costs
   * the estimate its fields, not its counts.
   */
  private async fieldsSaid(
    sourceOrgId: string,
    targetOrgId: string,
    objectApiName: string,
  ): Promise<Pick<RecordCountResult, 'fieldsNotCopied' | 'fieldsUnread'>> {
    try {
      const { notCopied } = await this.fieldsOf(sourceOrgId, targetOrgId, objectApiName);
      return notCopied.length > 0 ? { fieldsNotCopied: notCopied } : {};
    } catch (err: unknown) {
      const reason = extractErrorMessage(err);
      this.deps.log(`[WARN] quicksync:preview fields of ${objectApiName} unread: ${reason}`);
      return { fieldsUnread: reason };
    }
  }

  /**
   * Execute Quick Sync with smart defaults.
   * Payload: { config: QuickSyncConfig }
   *
   * Validates config with Zod, auto-generates field mappings via AutoFieldMapper,
   * builds a full SyncConfig with smart defaults, and delegates to
   * the existing sync execution flow.
   */
  private async handleExecute(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const parsed = validatePayload(
      quickSyncExecutePayloadSchema,
      msg,
      'quicksync:error',
      this.deps,
    );
    if (!parsed) return;
    const payload = parsed;

    try {
      // Validate with Zod
      const validatedConfig = QuickSyncConfigSchema.parse(payload.config);

      // Build per-object configs with auto-field mapping
      // Deduplicated for the same reason as in handlePreview above.
      const allObjects = [
        ...new Set([...validatedConfig.selectedObjects, ...validatedConfig.parentObjects]),
      ];
      const fieldMaps = await inPool(
        allObjects.map(
          (objectApiName) => () =>
            this.fieldsOf(validatedConfig.sourceOrgId, validatedConfig.targetOrgId, objectApiName),
        ),
        OBJECTS_READ_AT_ONCE,
      );
      const objectConfigs: Array<{
        objectApiName: string;
        operation: string;
        fieldMappings: Array<{ sourceField: string; targetField: string; type: string }>;
        transformRules: never[];
        excludedFields: never[];
        batchSize: number;
        insertOrder: number;
      }> = [];

      for (let i = 0; i < allObjects.length; i++) {
        const objectApiName = allObjects[i];
        const isParent = validatedConfig.parentObjects.includes(objectApiName);

        const { fieldMappings } = fieldMaps[i];

        objectConfigs.push({
          objectApiName,
          operation: QUICK_SYNC_DEFAULTS.operation,
          fieldMappings,
          transformRules: [],
          excludedFields: [],
          batchSize: QUICK_SYNC_DEFAULTS.batchSize,
          // Parents get lower insert order
          insertOrder: isParent ? 0 : i + 1,
        });
      }

      // Build full sync config with smart defaults
      const syncConfig = {
        id: msg.id,
        name: `Quick Sync ${new Date().toISOString()}`,
        description: 'Auto-generated by Quick Sync',
        sourceOrgId: validatedConfig.sourceOrgId,
        targetOrgId: validatedConfig.targetOrgId,
        direction: QUICK_SYNC_DEFAULTS.direction,
        mode: QUICK_SYNC_DEFAULTS.mode,
        objects: objectConfigs,
        conflictStrategy: QUICK_SYNC_DEFAULTS.conflictStrategy,
        enableRollback: false,
      };

      sendNotification(
        this.deps,
        'info',
        'Quick Sync',
        `Starting sync of ${allObjects.length} object(s)`,
        { code: 'QUICK_SYNC_STARTING', params: { count: allObjects.length } },
      );

      // Send built sync config back to the webview.
      // The webview will then dispatch a sync:execute message with this config,
      // delegating to the existing SyncOpsHandler execution flow.
      const response = buildResponse(this.deps, msg, 'quicksync:execute:response', {
        syncConfig: syncConfig as unknown as Record<string, unknown>,
        objectCount: allObjects.length,
      });
      this.deps.broker.postToWebview(response);
      this.deps.log(`[TX] ${response.type} id=${response.id}`);
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'quicksync:execute', 'quicksync:error', msg, err);
    }
  }
}
