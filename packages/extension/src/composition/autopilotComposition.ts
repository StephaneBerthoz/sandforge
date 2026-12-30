import { randomUUID } from 'node:crypto';
import type { Connection } from 'jsforce';
import { sanitizeSoqlObjectName } from '@sandforge/shared';
import { sanitizeSoqlValue } from '../core/common/soqlValidator';
import { queryAll, queryWithFieldsFallback } from '../core/common/soqlQueryHelper';
import type { ExtensionHandlers } from '../bridge/ExtensionHandlers';
import type { GrappeConfig } from '@sandforge/shared';
import type { GrappeEventEnvelope } from '../bridge/handlers/HandlerTypes';
import {
  parseRecordTypeCounts,
  parseRecordTypeInfos,
  recordTypeCountSoql,
  type RecordTypeAvailability,
} from '../core/metadata/recordTypeAvailability';
import { describedLookups, type DescribedLookup } from '../core/metadata/describedLookups';
import { currencyFieldsOf } from '../core/common/recordCurrencies';
import { withArchivedActivities } from '../modules/dataops/archivedActivities';
import type { FieldInfo } from '../modules/forge/ForgeExecutor';
import { readRecordTypePicklists } from '../core/metadata/recordTypePicklists';
import type { DescribedTargetField } from '../modules/autopilot/autopilotPicklists';

/** Inputs required to wire the Autopilot orchestrator. */
export interface AutopilotCompositionDeps {
  handlers: ExtensionHandlers;
  log: (msg: string) => void;
  /**
   * Grappe settings snapshot (`sandforge.grappe.*`). Absent keeps partitioned
   * mode off — `isGrappeActive` requires an enabled config.
   */
  grappeConfig?: GrappeConfig;
  /**
   * Forwards the orchestrator's grappe lifecycle events to the webview. Built
   * by the activation root, which owns the broker; without it the three
   * `grappe:*` channels never fire and the run's Grappe panel stays blank.
   */
  onGrappeEvent?: (event: GrappeEventEnvelope) => void;
}

/**
 * Wire up the Autopilot orchestrator via dynamic imports, then inject
 * it into the handlers through the late setter (`setAutopilotOrchestrator`).
 *
 * Fire-and-forget by design: the dynamic imports stay OFF the activation hot
 * path. The injection therefore lands AFTER `handlers.registerAll(router)` —
 * see the late-injection contract in `./lateServices.ts`. Until then the
 * AutopilotHandler guard answers "Autopilot module is not initialized.".
 * Failures are logged, never thrown (the rest of the extension stays usable).
 *
 * The returned promise resolves once injection landed (or failed — errors are
 * caught and logged, never rethrown); production calls it fire-and-forget,
 * tests can await it.
 */
export function initAutopilotComposition(deps: AutopilotCompositionDeps): Promise<void> {
  const { handlers, log, grappeConfig, onGrappeEvent } = deps;

  return Promise.all([
    import('../modules/autopilot/SchemaScanner.js'),
    import('../modules/autopilot/DependencyGraphBuilder.js'),
    import('../modules/autopilot/ComplianceEngine.js'),
    import('../modules/autopilot/SmartAnonymizer.js'),
    import('../modules/autopilot/ExecutionPlanGenerator.js'),
    import('../modules/autopilot/RecordIdRemapper.js'),
    import('../modules/autopilot/AutopilotExecutor.js'),
    import('../modules/autopilot/AutopilotGrappeAdapter.js'),
    import('../modules/autopilot/AutopilotOrchestrator.js'),
    import('../modules/autopilot/autopilotWrites.js'),
    import('../modules/sync/sessionCallsOut.js'),
    import('../modules/autopilot/autopilotPicklists.js'),
  ])
    .then(
      ([
        { SchemaScanner },
        { DependencyGraphBuilder },
        { ComplianceEngine },
        { SmartAnonymizer },
        { ExecutionPlanGenerator },
        { RecordIdRemapper },
        { AutopilotExecutor, pageSoql },
        { AutopilotGrappeAdapter },
        { AutopilotOrchestrator },
        { autopilotWrites },
        { notedCalls },
        { targetFieldInfosOf },
      ]) => {
        /**
         * One describe of the target per object: the fields the run may send,
         * the record types the running user may use and the key prefix an id
         * a refusal names must carry are all read from it. Kept per target
         * connection, so a run against another org — the record types above
         * all — never reads the last org's answer.
         */
        type TargetDescribe = {
          creatable: ReadonlySet<string>;
          fixedAtInsert: ReadonlySet<string>;
          recordTypes: RecordTypeAvailability[];
          keyPrefix: string | null;
          lookups: DescribedLookup[];
          currencyFields: ReadonlyMap<string, number | undefined>;
          /**
           * Every field with its type, its length and what its list takes:
           * what a contact point is found by, and a picklist value checked by.
           */
          fields: FieldInfo[];
        };
        const describedByTarget = new WeakMap<Connection, Map<string, TargetDescribe>>();
        /**
         * Per target connection, the objects whose describe showed a record
         * type closed to the running user: read again by the next run, never
         * within the one that read it.
         */
        const readAgainNextRun = new WeakMap<Connection, Set<string>>();
        const describeTarget = async (
          target: Connection,
          objectApiName: string,
        ): Promise<TargetDescribe> => {
          let byObject = describedByTarget.get(target);
          if (!byObject) {
            byObject = new Map();
            describedByTarget.set(target, byObject);
          }
          const cached = byObject.get(objectApiName);
          if (cached) return cached;
          const described = await target.describe(objectApiName);
          const answer: TargetDescribe = {
            creatable: new Set(
              (described.fields as Array<{ name: string; createable?: boolean }>)
                .filter((f) => f.createable === true)
                .map((f) => f.name),
            ),
            fixedAtInsert: new Set(
              (described.fields as Array<{ name: string; updateable?: boolean }>)
                .filter((f) => f.updateable === false)
                .map((f) => f.name),
            ),
            recordTypes: parseRecordTypeInfos(described.recordTypeInfos),
            keyPrefix: typeof described.keyPrefix === 'string' ? described.keyPrefix : null,
            lookups: describedLookups(described.fields),
            currencyFields: currencyFieldsOf(
              described.fields as Array<{ name: string; type?: string; scale?: number }>,
            ),
            fields: targetFieldInfosOf(described.fields as DescribedTargetField[]),
          };
          byObject.set(objectApiName, answer);
          return answer;
        };
        const anonymizer = new SmartAnonymizer();

        const orchestrator = new AutopilotOrchestrator({
          schemaScanner: new SchemaScanner(),
          graphBuilder: new DependencyGraphBuilder(),
          complianceEngine: new ComplianceEngine(),
          anonymizer,
          planGenerator: new ExecutionPlanGenerator(),
          // The orchestrator's own remapper slot (unused by the orchestrator
          // itself; each execution builds a fresh one — see createExecutor).
          remapper: new RecordIdRemapper(),
          createExecutor: (connections) => {
            if (!connections) {
              throw new Error(
                'Autopilot: no scanned connections available. Run scan-schema before execute.',
              );
            }
            // AutopilotHandler resolves real jsforce Connections and casts them
            // to the scanner's narrow AutopilotConnection: casting back recovers
            // the full API (sobject().create) the executor's inserts need.
            const source = connections.source as unknown as Connection;
            const target = connections.target as unknown as Connection;
            for (const name of readAgainNextRun.get(target) ?? []) {
              describedByTarget.get(target)?.delete(name);
            }
            readAgainNextRun.delete(target);
            return new AutopilotExecutor({
              // A page of the table after the last id read, never past an
              // OFFSET the platform caps at 2 000: see `pageSoql`.
              query: async (objectApiName, afterId, limit) => {
                const safeObj = sanitizeSoqlObjectName(objectApiName);
                const soql = pageSoql(safeObj, afterId, limit);
                return queryWithFieldsFallback<Record<string, unknown>>(source, safeObj, soql);
              },
              // The parents a plan reads by id: only the records its selected
              // objects reference, never the parent's whole table.
              queryByIds: async (objectApiName, ids) => {
                const safeObj = sanitizeSoqlObjectName(objectApiName);
                const soql = `SELECT FIELDS(ALL) FROM ${safeObj} WHERE Id IN (${idList(ids)}) LIMIT ${ids.length}`;
                return queryWithFieldsFallback<Record<string, unknown>>(source, safeObj, soql);
              },
              // The records, and what is written back once they are in: a lookup
              // of a cycle, the status a record could not be born with.
              // Each call is noted while it is out, for a rewind of the org.
              ...autopilotWrites(target, {
                noted: notedCalls({
                  by: 'autopilot',
                  runId: randomUUID(),
                  orgId: async () => (await target.soap.getUserInfo()).organizationId,
                }),
              }),
              // The standard price book on each side, the relations the
              // platform made, the statuses a lifecycle starts with, and a
              // duplicate a refusal does not name. Each is a bounded read but
              // one: asked of two hundred activities at a time, the target
              // answers with every relation they hold, and an event's
              // invitees take it past a page. The target is read to its last.
              querySource: async (soql) =>
                (await source.query<Record<string, unknown>>(soql)).records,
              // With the activities it archived, an email's old task among them.
              queryTarget: async (soql) =>
                queryAll<Record<string, unknown>>(withArchivedActivities(target), soql),
              // In whose currency a price sent with none goes in.
              runningUser: async () => (await target.identity()).user_id,
              // Each org's currency settings: whether advanced currency
              // management is on, which the user's access cannot always tell.
              toolingSource: async (soql) =>
                (await source.tooling.query<Record<string, unknown>>(soql)).records,
              toolingTarget: async (soql) =>
                (await target.tooling.query<Record<string, unknown>>(soql)).records,
              describeKeyPrefix: async (objectApiName: string) =>
                (await describeTarget(target, objectApiName)).keyPrefix,
              // What each lookup may point at and when it may be set: which
              // are left to the target's default, what a cycle writes first,
              // and what the second pass may fill.
              describeLookups: async (objectApiName: string) =>
                (await describeTarget(target, objectApiName)).lookups,
              // From the same describe: the email and phone fields whose
              // values the run neutralizes before it writes them, and the
              // picklists whose values it checks.
              describeFields: async (objectApiName: string) =>
                (await describeTarget(target, objectApiName)).fields,
              // What a record type allows of an object's picklists, which a
              // describe does not say: one request, kept for the run.
              recordTypePicklists: async (objectApiName, recordTypeId) =>
                readRecordTypePicklists(target, objectApiName, recordTypeId),
              anonymizer,
              // Per-execution remapper: source→target ID mappings are scoped to
              // a single run — a shared instance would remap lookups to IDs
              // inserted by a previous execution.
              remapper: new RecordIdRemapper(),
              // What the target will take. Without it a run sends every field
              // it read and the platform refuses every record — see
              // `describeCreateableFields`. Successive runs against the same
              // connection describe once.
              describeCreateableFields: async (objectApiName: string) =>
                (await describeTarget(target, objectApiName)).creatable,
              // From the same describe: where a flag given back to a relation
              // the run linked to can be set.
              describeFieldsFixedAtInsert: async (objectApiName: string) =>
                (await describeTarget(target, objectApiName)).fixedAtInsert,
              // From the same describe: no request of its own. A record type
              // closed to the running user is what the run tells the user to
              // change in the target, so that answer is not kept past this
              // run: the next one reads the target again and sees the change.
              // Kept to its end, as the run writes the object's other records
              // and reads their fields from it.
              describeRecordTypes: async (objectApiName: string) => {
                const { recordTypes } = await describeTarget(target, objectApiName);
                if (recordTypes.some((type) => !type.available && !type.master)) {
                  const names = readAgainNextRun.get(target) ?? new Set<string>();
                  readAgainNextRun.set(target, names.add(objectApiName));
                }
                return recordTypes;
              },
              // Asked once the mute's lease assigned a permission set, which
              // may have opened a record type to the running user: read from
              // the target, past the describe the run holds. `describe` asks
              // the org each time; only jsforce's `describe$` keeps an answer.
              describeRecordTypesAgain: async (objectApiName: string) =>
                parseRecordTypeInfos((await target.describe(objectApiName)).recordTypeInfos),
              // Asked only when the target has a record type the running user
              // cannot use: which of those types the object's records carry,
              // known before its first page; the records on them are held back.
              // From the same describe: what a record's amounts are converted
              // in when its currency is one the target does not hold active.
              describeCurrencyFields: async (objectApiName: string) =>
                (await describeTarget(target, objectApiName)).currencyFields,
              countRecordTypes: async (objectApiName: string) => {
                const safeObj = sanitizeSoqlObjectName(objectApiName);
                const counted = await source.query<Record<string, unknown>>(
                  recordTypeCountSoql(safeObj),
                );
                return parseRecordTypeCounts(counted.records);
              },
            });
          },
          grappeAdapter: new AutopilotGrappeAdapter(),
          // Grappe mode is opt-in (`sandforge.grappe.enabled`): an absent config
          // is what isGrappeActive reads as "stay sequential". The callback is
          // passed through regardless — it was the missing half that left the
          // `grappe:*` channels silent even when the mode was on.
          grappeConfig,
          onGrappeEvent,
        });

        handlers.setAutopilotOrchestrator(orchestrator);
        log('Autopilot module initialized.');
      },
    )
    .catch((err) => log(`Failed to init Autopilot module: ${String(err)}`));
}

/** Ids as a SOQL list, each quoted and escaped. */
function idList(ids: readonly string[]): string {
  return ids.map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
}
