import {
  AUTOPILOT_COUNTS_PER_REQUEST,
  CHECKPOINT_BEFORE_RUN_KEEP_DAYS,
  CSV_IMPORT_MAX_COLUMNS,
  CSV_IMPORT_MAX_ROWS,
  MAX_SLICES_PER_SET,
  REPLAY_MAX_OBJECTS,
  SEED_MAX_RECORDS_PER_OBJECT,
  SYNC_CONFLICT_STRATEGIES,
  isFileBodiedObject,
  syncConfigSchema,
  syncMatchedObjectSchema,
  syncObjectConfigSchema,
  seedConfigSchema,
  seedObjectConfigSchema,
  seedRelationSchema,
  checkSeedKeyedRows,
  complianceFrameworkTypeSchema,
  anonymizationMethodSchema,
  QuickSyncConfigSchema,
  COMPLIANCE_MAX_OBJECTS,
  isSubjectEmail,
  isSubjectName,
  isSubjectPhone,
  QUALITY_SCAN_MAX_OBJECTS,
  QUALITY_SCAN_MAX_STALE_DAYS,
  DEPLOYABLE_COMPONENT_TYPES,
  DEPLOY_MAX_COMPONENTS,
  DEPLOY_MAX_TESTS,
  DEPLOY_TEST_LEVELS,
  DEPLOY_TEST_NAME_PATTERN,
  SUBJECT_SEARCH_LIMIT,
  TEMPLATE_MAX_RULES,
  TEMPLATE_NAME_MAX_LENGTH,
  MASKING_TEMPLATE_FILE_MAX_CHARS,
  savedTemplateRuleSchema,
  isPipelineStepType,
  isRetiredPipelineStepType,
  checkpointIdSchema,
  checkpointIgnoredFieldsSchema,
  checkpointNameSchema,
  checkpointScopeModeSchema,
  previewIdSchema,
  rewindIdSchema,
  SCENARIO_DRAFT_LIMITS,
  ScenarioPackDraftSchema,
  scenarioPackSchema,
  scenarioCompileOptionsSchema,
  agentTestChoiceSchema,
  TRANSFORM_RULE_BAD_PATTERN,
  unreadablePatternRefusal,
  unreadablePatternRules,
  SEED_TEMPLATE_FILE_MAX_CHARS,
  SYNC_MATCH_KEY_MAX_FIELDS,
  syncMatchKeyOf,
  syncMatchKeyRefusal,
} from '@sandforge/shared';
import type {
  SchemaIssue,
  CheckpointScopeMode,
  PipelineStepType,
  RetiredPipelineStepType,
} from '@sandforge/shared';
import { isAbsolute } from 'node:path';
import * as z from 'zod';
import {
  isSafeSoqlOrderBy,
  isSafeSoqlWhere,
  SOQL_WHERE_RULE,
} from '../core/common/soqlValidator.js';
import { BULK_JOB_ID } from '../core/engine/ingestJobRead.js';
import type { HandlerDeps, InboundRequest } from './handlers/HandlerTypes.js';
import { AUDIT_TRAIL_LIMIT } from '../modules/audit/auditTrail.js';
import { sendHandlerError } from './handlers/HandlerTypes.js';
import { isNeverCopiedWhenPicked } from '../modules/forge/excludedObjects.js';
import { MAX_READ_COMPONENTS } from '../modules/compare/readBudget.js';
import { deletionKeyOf } from '../modules/sync/SyncDelta.js';

/**
 * Generic webview-payload validation (defense-in-depth against a compromised
 * or buggy webview).
 *
 * The MessageBroker validates the message *envelope*; handlers historically
 * cast `msg.payload` with `as` and trusted every field. This module provides
 * a single Zod-based choke point: `validatePayload` returns the parsed,
 * typed payload on success; on failure it posts a handler error
 * (`INVALID_PAYLOAD`) through the existing `sendHandlerError` channel and
 * returns null so the caller can early-return.
 *
 * Payload schemas below mirror what the webview actually sends (verified
 * against `packages/webview/src/pages/*`). Org ids are Salesforce 18-char
 * org IDs (not UUIDs), so the shared `syncConfigSchema` is extended with a
 * permissive org-id field rather than reused blindly. `.loose()` keeps
 * extra keys the webview legitimately sends (config `id`, `createdAt`, …);
 * the sync schemas declare those keys instead and strip the rest, because what
 * they accept is persisted as-is.
 */

/** Permissive org-id schema (accepts SF 18-char org IDs as well as UUIDs). */
export const orgIdSchema = z.string().min(1).max(128);

/** Salesforce object/field API name: letter first, then alphanumerics/underscore. */
export const sfApiNameSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Invalid Salesforce API name')
  .max(80);

/**
 * The objects a confirmation's sweep deletes records of, as its list reads
 * them, for the read of what they fire: a sweep looks at 300 objects at most.
 */
export const sweptObjectsSchema = z.array(sfApiNameSchema).max(300);
/** The objects whose classification in Setup no org gave, accepted by name. */
export const acceptUnreadClassificationSchema = z
  .array(sfApiNameSchema)
  .min(1)
  .max(REPLAY_MAX_OBJECTS);

/** Bounded opaque identifier (operation ids, template ids, alert ids, config ids). */
export const opaqueIdSchema = z.string().min(1).max(200);

/**
 * Free-text SOQL WHERE fragment: a filter and nothing else. A clause that goes
 * on past the filter — `LIMIT 1`, `FOR UPDATE`, a comment, a subquery — would
 * still run, so it is refused here (literals are set aside first, so
 * `Status = 'Delete pending'` stays legal). The same rule is re-applied where
 * the fragment becomes query text (`SyncOpsHandler`, `CloneRecordFetcher`).
 */
export const whereClauseSchema = z
  .string()
  .max(2000)
  .refine(isSafeSoqlWhere, { message: SOQL_WHERE_RULE });

/**
 * SOQL ORDER BY fragment. Only field paths, `ASC`/`DESC` and `NULLS
 * FIRST`/`LAST` — the clause ends the statement, so a trailing `LIMIT 1`,
 * `OFFSET` or `FOR UPDATE` would ride along with it. Configs converted from a
 * third-party file (`SfdmuImporter`) carry this field verbatim, so it is
 * checked here exactly as `where` is, and re-checked when the read query is
 * built (defense-in-depth, both layers stay).
 */
export const orderByClauseSchema = z.string().refine(isSafeSoqlOrderBy, {
  message:
    'ORDER BY clause must list only field names with optional ASC/DESC and NULLS FIRST/LAST ' +
    '(no LIMIT, OFFSET, FOR UPDATE or subquery).',
});

/** Max objects accepted per data operation (bounds API-call fan-out per request). */
const MAX_OBJECTS_PER_REQUEST = 100;

/** Max batch size accepted from the webview (matches manifest caps). */
const MAX_BATCH_SIZE = 10_000;

/**
 * `checkpointFirst`, beside `muteAutomation` on every run's request: take a
 * checkpoint of what the run writes before its first write
 * (`RunCheckpointRequest`). The days it is kept are those the setting
 * `sandforge.checkpoint.beforeRunKeepDays` allows; the objects left out are
 * named as a take names those it picks, each once.
 */
export const checkpointFirstPayloadSchema = z
  .object({
    keepDays: z
      .number()
      .int()
      .min(CHECKPOINT_BEFORE_RUN_KEEP_DAYS.min)
      .max(CHECKPOINT_BEFORE_RUN_KEEP_DAYS.max)
      .optional(),
    excluded: z
      .array(sfApiNameSchema)
      .max(MAX_OBJECTS_PER_REQUEST)
      .refine((names) => new Set(names).size === names.length, 'An object is left out twice')
      .optional(),
  })
  .strict();

/**
 * `sweepLate` and `sweepUntied`, beside `sweep` on every removal's request:
 * take too what the sweep lists as made late, or as tied to nothing of the
 * run. Never assumed: absent, those are listed and kept.
 */
const sweepClassesShape = {
  sweepLate: z.boolean().optional(),
  sweepUntied: z.boolean().optional(),
};

// ── sync:* payload schemas ────────────────────────────────────────────────

/**
 * Whether Sync refuses to copy `objectApiName`: one of the objects no copy
 * writes, the list Forge and Autopilot read, save the managed-package
 * namespaces only their discovery leaves out (`isNeverCopiedWhenPicked`).
 *
 * Sync used to read a narrower one of its own — users, metadata and files —
 * and so offered, and ran, objects Forge never touches: a login history, an
 * Apex job, a record's history or its sharing rows, a business process. The
 * sync boundary and the object picker both call this, so what the picker
 * leaves out is what the boundary refuses.
 */
export function syncCannotCopy(objectApiName: string): boolean {
  return isNeverCopiedWhenPicked(objectApiName);
}

/**
 * Why the sync boundary refuses `objectApiName`, in the words a person reads.
 *
 * @param filesOption - How the surface the words are read on copies the files
 *   of the records: the panel's box, or the command line's `--files`, which
 *   was told of a box it does not have.
 */
export function cannotCopyMessage(
  objectApiName: string,
  filesOption = 'turn on "Copy the files of these records"',
): string {
  // Files travel with the records they hang on, never as an object of their
  // own: copied as rows, their content is the address the API reads it from,
  // and Bulk API 2.0 refuses base64 past 200 rows.
  if (isFileBodiedObject(objectApiName)) {
    return (
      `Sync copies files with the records they hang on, not as an object of their own: ` +
      `"${objectApiName}" keeps its content in a file body. Remove it from this ` +
      `configuration and ${filesOption} instead; the sync was not started.`
    );
  }
  return (
    `Sync does not copy "${objectApiName}": no copy writes it — users and their access, ` +
    `metadata, a record's history, feed or sharing rows, and the records the platform keeps ` +
    `for itself are not data a copy carries. Remove it from this configuration; the sync was ` +
    `not started.`
  );
}

/**
 * The strategies a run acts on, with the reason a configuration asking for
 * `manual` is refused: no run shows a conflict to anyone before it writes,
 * and the strategy of that name was answered with the source values.
 */
const syncConflictStrategyPayloadSchema = z.enum(SYNC_CONFLICT_STRATEGIES, {
  error: (issue) =>
    issue.input === 'manual'
      ? `Manual conflict review is not available for a sync run: no run shows its conflicts ` +
        `to anyone before it writes. Pick source wins, target wins, newest wins or merge — ` +
        `target wins keeps every value the target holds where the two orgs differ. ` +
        `The sync was not started.`
      : `Conflict strategy "${String(issue.input)}" is not one a sync run acts on: pick ` +
        `source wins, target wins, newest wins or merge. The sync was not started.`,
});

/**
 * Per-object sync config as sent by the webview. `batchSize` is made optional
 * so the handler can fall back to the `sandforge.sync.defaultBatchSize`
 * setting (the shared schema hard-codes 200 otherwise). `externalIdField` is
 * the upsert key and the match key of a bidirectional run, so it is a field
 * name like every other key the bridge accepts.
 */
export const syncObjectPayloadSchema = syncObjectConfigSchema
  .extend({
    objectApiName: sfApiNameSchema.refine((name) => !syncCannotCopy(name), {
      error: (issue) => cannotCopyMessage(String(issue.input)),
    }),
    // The External ID box is shown for every operation and sends what it holds:
    // a box left empty is no key, not a malformed one.
    externalIdField: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      sfApiNameSchema.optional(),
    ),
    where: whereClauseSchema.optional(),
    orderBy: orderByClauseSchema.optional(),
    batchSize: z.number().int().positive().max(MAX_BATCH_SIZE).optional(),
  })
  .strip()
  /*
   * An upsert needs a key the target org can match on, and `Id` is not one.
   *
   * The writer fell back to `Id` whenever no External ID field was named, so
   * every Quick Sync and most built-in templates ran as "upsert on Id" — a
   * source-org record id the target has never issued, on a payload that does
   * not even carry it (`Id` is not createable, so the auto-mapper never maps
   * it). The run reached Salesforce and failed there, or wrote nothing, and
   * the reason never surfaced. Refused here instead, with the two ways out.
   */
  .refine(
    (object) =>
      object.operation !== 'upsert' ||
      (object.matchKey ?? []).some((field) => field.trim() !== '') ||
      (object.externalIdField ?? 'Id').toLowerCase() !== 'id',
    {
      path: ['externalIdField'],
      error: (issue) =>
        `An upsert of "${String((issue.input as { objectApiName?: unknown }).objectApiName)}" ` +
        `needs an External ID field: matching on Id cannot work, because the id belongs to ` +
        `the source org and the target has never issued it. Name an External ID field both ` +
        `orgs share, set the operation to insert, or match on fields. The sync was not started.`,
    },
  )
  /*
   * The fields an upsert or an update finds its records by, when the orgs
   * share no ids and the target has no External ID: refused here, naming the
   * object, when they could not find one record each (`syncMatchKeyRefusal`).
   * The run's direction is the configuration's, checked with it.
   */
  .superRefine((object, ctx) => {
    const refusal = syncMatchKeyRefusal(object);
    if (refusal === undefined) return;
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['matchKey'], message: refusal });
  })
  /*
   * A Regex replace rule whose pattern is no regular expression, the object's
   * or a field mapping's. Run, it threw JavaScript's own SyntaxError at the
   * first record, which stopped the run at that object and named neither the
   * rule nor the object. Refused here, at every start of a run, a save and
   * `sandforge sync --config-file`, naming both.
   */
  .superRefine((object, ctx) => {
    const unreadable = unreadablePatternRules([object]);
    if (unreadable.length === 0) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${unreadablePatternRefusal(unreadable)} The sync was not started.`,
      params: { unreadablePatterns: unreadable },
    });
  });

/**
 * An Apex hook a sync config used to carry. A sync moves data and never runs
 * code in an org, so the field is declared only to be refused rather than
 * dropped: a configuration saved when it still ran must say so out loud
 * instead of quietly syncing without the script its author expected. An
 * explicit `undefined` (a stored config round-tripping through JSON) passes.
 */
function removedScriptField(field: string): z.ZodOptional<z.ZodUndefined> {
  // Optional: zod 4 no longer treats a key whose schema accepts undefined as
  // one the object may lack, and every config without the hook was refused.
  return z
    .undefined({
      error: () =>
        `Sync does not run Apex: remove "${field}" from this configuration. ` +
        `The sync was not started so the script cannot be skipped without you knowing.`,
    })
    .optional();
}

/** A field of a matched object's key: one of its own, or a parent's one lookup away. */
const MATCHED_KEY_FIELD = /^[A-Za-z][A-Za-z0-9_]{0,79}(?:\.[A-Za-z][A-Za-z0-9_]{0,79})?$/;

/**
 * An object a run matches in the target and never writes. It is only read, so
 * an object no copy writes, a user or a queue, is one of these all the same.
 */
export const syncMatchedPayloadSchema = syncMatchedObjectSchema
  .extend({
    objectApiName: sfApiNameSchema,
    matchKey: z
      .array(z.string().regex(MATCHED_KEY_FIELD, 'Not a field to match on'))
      .min(1)
      .max(SYNC_MATCH_KEY_MAX_FIELDS),
    where: whereClauseSchema.optional(),
  })
  .strip();

/**
 * Sync config accepted by `sync:execute` / `sync:config:save`.
 *
 * Unknown keys are stripped: the config store saves the parsed config and
 * history snapshots it, so anything accepted here is persisted and replayed.
 * The keys SandForge itself writes on a config are declared so they survive.
 */
export const syncConfigPayloadSchema = syncConfigSchema
  .extend({
    id: opaqueIdSchema.optional(),
    sourceOrgId: orgIdSchema,
    targetOrgId: orgIdSchema,
    objects: z.array(syncObjectPayloadSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
    matched: z.array(syncMatchedPayloadSchema).max(MAX_OBJECTS_PER_REQUEST).optional(),
    conflictStrategy: syncConflictStrategyPayloadSchema,
    createdAt: z.string().max(40).optional(),
    updatedAt: z.string().max(40).optional(),
    preScript: removedScriptField('preScript'),
    postScript: removedScriptField('postScript'),
    // A configuration never carries a simulation: one is asked apart
    // (`sync:simulate`), so a saved, scheduled or replayed configuration can
    // never be believed to only report while it writes. `false` stays legal —
    // every config SandForge wrote carries it with that value, and history
    // reruns replay those snapshots.
    dryRun: z
      .literal(false, {
        error: () =>
          `A sync configuration cannot ask for a dry run: remove "dryRun" from it. ` +
          `A run of it writes to the target org; to see what it would write, ` +
          `simulate it from the Sync page. The run was not started, so it ` +
          `cannot write while you believed it was only reporting.`,
      })
      .optional(),
  })
  .strip()
  .superRefine((config, ctx) => {
    // The orchestrator branches on `bidirectional` alone; every other value
    // writes source to target, so this one would write into the org the user
    // meant to read from.
    if (config.direction === 'target_to_source') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['direction'],
        message:
          `Sync writes source to target only: direction "target_to_source" is not supported. ` +
          `Swap the source and target orgs to copy the other way. The sync was not started, ` +
          `so it cannot write into the org you meant to read from.`,
      });
    }

    // A run tells its objects apart by name, and wrote the last entry of an
    // object listed twice: the records of the other were never read, and it
    // said success.
    const listed = new Set<string>();
    config.objects.forEach((object, index) => {
      const name = object.objectApiName.toLowerCase();
      if (!listed.has(name)) {
        listed.add(name);
        return;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['objects', index, 'objectApiName'],
        message:
          `A configuration holds an object once, and this one lists ${object.objectApiName} ` +
          `again: a run would write one of the entries and leave the other out. Join their ` +
          `filters by OR in one entry, or keep one entry in each of two configurations. The ` +
          `sync was not started.`,
      });
    });

    // One it writes is linked by its writes: matched as well, its lookups
    // would name whichever of the two came last.
    (config.matched ?? []).forEach((object, index) => {
      const name = object.objectApiName.toLowerCase();
      if (!listed.has(name)) {
        listed.add(name);
        return;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['matched', index, 'objectApiName'],
        message:
          `A configuration writes an object or only matches it, once, and this one lists ` +
          `${object.objectApiName} again: keep one of its entries. The sync was not started.`,
      });
    });

    // A run that writes both ways reads the target by an External ID or the
    // id: an object matched on fields is refused there, by its name.
    if (config.direction === 'bidirectional') {
      config.objects.forEach((object, index) => {
        const refusal = syncMatchKeyRefusal(object, config.direction);
        if (refusal === undefined || syncMatchKeyRefusal(object) !== undefined) return;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['objects', index, 'matchKey'],
          message: refusal,
        });
      });
    }

    // A full sync and a delta sync exist: any other mode would replay the
    // whole object set while the configuration said otherwise.
    if (config.mode !== 'full' && config.mode !== 'delta') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mode'],
        message:
          `Sync runs a full or a delta sync only: mode "${config.mode}" is not implemented. ` +
          `Set mode to "full" or "delta". The sync was not started, so it cannot replay the ` +
          `whole object set while you believed it was reading changes only.`,
      });
    }

    // A delta read reads again what changed in its last five minutes, and an
    // object read whole after a change of scope reads everything again: only
    // a write that finds its record writes those twice without a second copy.
    if (config.mode === 'delta') {
      config.objects.forEach((object, index) => {
        if (object.operation === 'upsert' || object.operation === 'update') return;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['objects', index, 'operation'],
          message:
            `A delta sync writes ${object.objectApiName} again for every record it reads ` +
            `twice, and ${object.operation} would ` +
            `${object.operation === 'insert' ? 'create a second copy' : 'delete a record already gone'}. ` +
            `Write it by upsert on an External ID, or by update, or run the configuration in ` +
            `full. The sync was not started.`,
        });
      });
    }

    if (config.propagateDeletes === true) {
      if (config.mode !== 'delta') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['propagateDeletes'],
          message:
            `Deletions are carried by a delta sync only, which knows since when to look for ` +
            `them: set mode to "delta", or turn deletions off. The sync was not started.`,
        });
      } else {
        // Each deleted source record has to be tied to one target record by
        // the key the write matches on: see `deletionKeyOf`.
        config.objects.forEach((object, index) => {
          if (object.operation !== 'upsert' && object.operation !== 'update') return;
          const key = deletionKeyOf(object);
          if (!('refused' in key)) return;
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['objects', index],
            message:
              `${key.refused} Turn deletions off, or ` +
              // No field carried ties what is deleted to an object matched on fields.
              (syncMatchKeyOf(object) === undefined
                ? 'carry a source field onto the key'
                : 'write it by upsert on an External ID') +
              `. The sync was not started.`,
          });
        });
      }
    }
  });

/**
 * `file:save` — an export the user asked for.
 *
 * `content` is bounded because it crosses the bridge as a string: a runaway
 * export should be refused at the boundary rather than serialised twice and
 * handed to a dialog. 32 MB is far above any CSV this product produces and far
 * below anything that would trouble the host.
 */
export const fileSavePayloadSchema = z.object({
  suggestedName: z
    .string()
    .min(1)
    .max(255)
    // The dialog pre-fills this; a path separator in it would silently move
    // where the dialog opens.
    .refine((n) => !n.includes('/') && !n.includes('\\'), 'suggestedName must not contain a path'),
  // The file just saved the dialog opens beside, by the path its save answered.
  beside: z.string().min(1).max(4096).refine(isAbsolute, 'beside must be a whole path').optional(),
  content: z.string().max(32 * 1024 * 1024),
  extensions: z
    .array(z.string().regex(/^[A-Za-z0-9]+$/))
    .max(8)
    .optional(),
});

export const syncExecutePayloadSchema = z.object({
  config: syncConfigPayloadSchema,
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  // Take a checkpoint of what the run writes before its first write.
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
});
/**
 * `sync:simulate` — the configuration a run would be given, checked as one
 * is, the checkpoint it would take first, which a simulation says the hold,
 * the cost and the refusal of, and takes nothing, and the mute it would take,
 * planned with nothing assigned.
 */
export const syncSimulatePayloadSchema = z.object({
  config: syncConfigPayloadSchema,
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
  muteAutomation: z.boolean().optional(),
});
/** `sync:pause` / `sync:resume` — the run, by the id of the request that started it. */
export const syncRunControlPayloadSchema = z.object({ operationId: opaqueIdSchema });
/**
 * A configuration to save, and the file it was read from when it is an
 * import's: the handler refuses the keys of the file no run reads
 * (`syncConfigKeyIssues`), which the configuration's schema drops.
 */
export const syncConfigSavePayloadSchema = z.object({
  config: syncConfigPayloadSchema,
  file: z.record(z.string(), z.unknown()).optional(),
});
export const syncConfigIdPayloadSchema = z.object({ id: opaqueIdSchema });
export const syncDescribeGlobalPayloadSchema = z.object({
  orgId: orgIdSchema,
  /** The org the run writes to: what its user may create there is read from it. */
  targetOrgId: orgIdSchema.optional(),
});
export const syncDescribeFieldsPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  objectApiName: sfApiNameSchema,
});

// ── realtime:* payload schemas ──────────────────────────────────────────────
// Mirror what `useCDCLiveStore`, `useConflictStore` and `RealTimeSyncPanel` post.

const conflictStrategyPayloadSchema = z.enum([
  'source_wins',
  'target_wins',
  'newest_wins',
  'manual',
  'merge',
]);

/** How the target record of a change is found: shared ids, an external id, or a saved mapping. */
const realtimeMatchPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('id') }),
  z.object({ kind: z.literal('externalId'), field: sfApiNameSchema }),
  z.object({ kind: z.literal('syncConfig'), configId: opaqueIdSchema }),
]);

/**
 * A session start. Only a watched object can be applied — a change is applied
 * because it was received — and a batch never exceeds what one sObject
 * Collections write takes.
 */
export const realtimeStartPayloadSchema = z
  .object({
    sourceOrgId: orgIdSchema,
    targetOrgId: orgIdSchema,
    watchedObjects: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
    apply: z
      .array(
        z.object({
          objectApiName: sfApiNameSchema,
          match: realtimeMatchPayloadSchema,
          applyDeletes: z.boolean(),
          // Each object's own: absent, the session's below.
          conflictStrategy: conflictStrategyPayloadSchema.optional(),
        }),
      )
      .max(MAX_OBJECTS_PER_REQUEST),
    conflictStrategy: conflictStrategyPayloadSchema,
    flushIntervalMs: z.number().int().min(50).max(60_000),
    maxBatchSize: z.number().int().min(1).max(200),
    // Write the emails and phone numbers of the objects found by Id or an
    // external id as the source holds them; absent, they are neutralized.
    keepContactPoints: z.boolean().optional(),
  })
  .refine((p) => p.apply.every((a) => p.watchedObjects.includes(a.objectApiName)), {
    message: 'Every applied object must be watched.',
    path: ['apply'],
  });
export const realtimeStopPayloadSchema = z.object({ sessionId: z.string().max(200) });
export const realtimeObjectsPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
});
/** One decision on several held changes: at most the 500 the Conflicts tab holds. */
export const realtimeResolveConflictsPayloadSchema = z.object({
  conflictIds: z.array(z.string().min(1).max(300)).min(1).max(500),
  resolution: conflictStrategyPayloadSchema,
});
export const realtimeResolveConflictPayloadSchema = z.object({
  conflictId: z.string().min(1).max(500),
  eventReplayId: z.number().optional(),
  resolution: conflictStrategyPayloadSchema,
  fieldResolutions: z
    .record(
      z.string(),
      z.object({ value: z.unknown(), source: z.enum(['source', 'target', 'manual']) }),
    )
    .optional(),
});

// ── sync:history:* payload schemas ──────────────────────────────────────────
// Mirror what `useSyncHistoryStore` posts (fetchDetail/rerun/exportHistory).

export const syncHistoryEntryIdPayloadSchema = z.object({ entryId: opaqueIdSchema });

// ── sync:removal:* / sync:remove payload schemas ────────────────────────────
// The run is named, never its records: what is removed is what the run kept.
export const syncRemovalInfoPayloadSchema = z.object({ runId: opaqueIdSchema });
// What a run wrote, read back: the run is named, as its removal names it.
export const syncVerifyPayloadSchema = z.object({ runId: opaqueIdSchema });
// The runs that never ended, or with `realtime` the sessions of the Real-Time tab.
export const syncRemovalListPayloadSchema = z
  .object({ realtime: z.literal(true).optional() })
  .optional();
// What the last run between two orgs left of these objects, before a run inserts them again.
export const syncEarlierCopiesPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  objects: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST),
  configId: opaqueIdSchema.optional(),
});
/** Bulk API jobs the org cannot be asked about, which a person says have ended. */
export const acceptUnreadJobsSchema = z.array(z.string().regex(BULK_JOB_ID)).min(1).max(100);
export const syncRemovePayloadSchema = z.object({
  runId: opaqueIdSchema,
  includeChanged: z.boolean().optional(),
  // Sweep too what the target's automation created during the run, as its user.
  sweep: z.boolean().optional(),
  // Take every record the run created: an undo brought back what a removal found gone.
  again: z.boolean().optional(),
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  acceptUnreadJobs: acceptUnreadJobsSchema.optional(),
  ...sweepClassesShape,
});
// What a sweep asked with a Sync run's removal would take: the run, named as for its removal.
export const syncRemoveSweepPayloadSchema = z.object({ runId: opaqueIdSchema });
// What the target runs as a run's removal takes it back: the run is named, never its objects.
export const syncRemoveAutomationPayloadSchema = z.object({
  runId: opaqueIdSchema,
  again: z.boolean().optional(),
  // As the sweep's list reads them: its objects, for this read alone.
  sweptObjects: sweptObjectsSchema.optional(),
});
// What a run's removal would do to the maskings left stopped on the target: the run is named, never its records.
export const syncRemoveMaskingsPayloadSchema = z.object({
  runId: opaqueIdSchema,
  includeChanged: z.boolean().optional(),
});
// ── seed:removal:info / seed:remove payload schemas ─────────────────────────
// The run is named, never its records: what is removed is what the run kept.
export const seedRemovalInfoPayloadSchema = z.object({ runId: opaqueIdSchema });
// What a run wrote, read back: the run is named, as its removal names it.
export const seedVerifyPayloadSchema = z.object({ runId: opaqueIdSchema });
// What the target did because of a run: the run is named by its module and its id, never its records.
export const runReactionPayloadSchema = z.object({
  module: z.enum(['sync', 'seed', 'forge']),
  runId: opaqueIdSchema,
});
export const seedRemovePayloadSchema = z.object({
  runId: opaqueIdSchema,
  includeChanged: z.boolean().optional(),
  // Sweep too what the target's automation created during the run, as its user.
  sweep: z.boolean().optional(),
  // Take every record the run created: an undo brought back what a removal found gone.
  again: z.boolean().optional(),
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  ...sweepClassesShape,
});
// What a sweep asked with a run's removal would take: the run, named as for its removal.
export const seedRemoveSweepPayloadSchema = z.object({ runId: opaqueIdSchema });
// What the target runs as a Seed run's removal takes it back: the run is named, never its objects.
export const seedRemoveAutomationPayloadSchema = z.object({
  runId: opaqueIdSchema,
  again: z.boolean().optional(),
  // As the sweep's list reads them: its objects, for this read alone.
  sweptObjects: sweptObjectsSchema.optional(),
});
export const syncHistoryExportPayloadSchema = z.object({
  format: z.enum(['csv', 'json']),
  entryIds: z.array(opaqueIdSchema).max(500).optional(),
});

// ── sync:schedule:* payload schemas ─────────────────────────────────────────
// Mirror what `useSyncScheduleStore` / `SyncSchedulePanel` actually post.
// Runtime fields (nextRunAt/lastRunAt/lastResult) are computed extension-side
// by SyncScheduleExecutor, so the upsert payload must NOT carry them.

/**
 * Schedule entry as sent by the webview (Omit<SyncScheduleEntry, runtime fields>).
 * Unknown keys are stripped: `SyncScheduleExecutor.upsert` spreads the entry
 * into storage.
 */
export const syncScheduleEntryPayloadSchema = z
  .object({
    id: opaqueIdSchema,
    name: z.string().min(1).max(200),
    configId: opaqueIdSchema,
    // 5-field cron expression. Whether it reads, and falls due within the
    // coming year, is checked by SyncScheduleHandler before the upsert, which
    // refuses the schedule with the reason (see `nextCronRun`).
    cron: z.string().min(1).max(100),
    // IANA timezone string (e.g. "Europe/Paris").
    timezone: z.string().min(1).max(100),
    enabled: z.boolean(),
    maxRetries: z.number().int().min(0).max(10),
    notifyOnComplete: z.boolean(),
    notifyOnFailure: z.boolean(),
    createdAt: z.string().max(40),
    updatedAt: z.string().max(40),
    version: z.number().int().positive(),
  })
  .strip();

export const syncScheduleUpsertPayloadSchema = z.object({
  schedule: syncScheduleEntryPayloadSchema,
});
export const syncScheduleTogglePayloadSchema = z.object({
  scheduleId: opaqueIdSchema,
  enabled: z.boolean(),
});
export const syncScheduleIdPayloadSchema = z.object({ scheduleId: opaqueIdSchema });

// ── seed:* payload schemas ────────────────────────────────────────────────

/** Per-object seed config as sent by the webview (see sync note on batchSize). */
export const seedObjectPayloadSchema = seedObjectConfigSchema
  .extend({
    objectApiName: sfApiNameSchema,
    recordCount: z.number().int().positive().max(SEED_MAX_RECORDS_PER_OBJECT),
    batchSize: z.number().int().positive().max(MAX_BATCH_SIZE).optional(),
  })
  .loose();

/**
 * A relation as sent by the webview. Its names become query text when the
 * parents are read from the org, and so does its filter: both are held to the
 * rules the sync read applies here, and again where the query is built.
 */
export const seedRelationPayloadSchema = seedRelationSchema
  .extend({
    childObject: sfApiNameSchema,
    lookupField: sfApiNameSchema,
    parentObject: sfApiNameSchema,
  })
  .superRefine((relation, ctx) => {
    if (
      relation.parents.kind === 'existing' &&
      relation.parents.where !== undefined &&
      !isSafeSoqlWhere(relation.parents.where)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['parents', 'where'],
        message: SOQL_WHERE_RULE,
      });
    }
  });

/**
 * Seed template accepted by `seed:execute`, and by the command line's
 * `--template-file`: its rows agree with its relations (`checkSeedKeyedRows`).
 */
export const seedTemplatePayloadSchema = seedConfigSchema
  .extend({
    objects: z.array(seedObjectPayloadSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
    relations: z.array(seedRelationPayloadSchema).max(MAX_OBJECTS_PER_REQUEST).optional(),
  })
  .loose()
  .superRefine(checkSeedKeyedRows);

export const seedExecutePayloadSchema = z.object({
  orgId: orgIdSchema,
  template: seedTemplatePayloadSchema,
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  // Take a checkpoint of what the run writes before its first write.
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
  /**
   * The fit to the org's storage the counts were taken from, as a person
   * applied it (`SeedFitApplied`): the share, the bound asked, and the
   * records the template held before it. Said in the audit trail, never
   * acted on: the counts the seed writes are its template's.
   */
  fit: z
    .object({
      share: z.number().gt(0).max(1),
      withinMB: z.number().positive().max(1_000_000).optional(),
      before: z
        .number()
        .int()
        .positive()
        .max(SEED_MAX_RECORDS_PER_OBJECT * MAX_OBJECTS_PER_REQUEST),
    })
    .strict()
    .optional(),

  /**
   * The locale the people, addresses and phone numbers are drawn in, as
   * Salesforce writes one (`fr_FR`). Absent, the org's default locale.
   */
  locale: z
    .string()
    .regex(/^[a-z]{2,3}(?:_[A-Za-z0-9]{2,4}){0,2}$/)
    .optional(),
  /**
   * Accepted only so the request can be refused with DRY_RUN_UNSUPPORTED.
   *
   * Seed has no way to generate records without writing them, so a dry run
   * that was quietly downgraded to a real one wrote to the org. Dropping the
   * field from the schema would make such a payload INVALID_PAYLOAD, which
   * says nothing about why; keeping it lets the handler answer with the
   * reason. The response type carries no dry-run shape either.
   */
  dryRun: z.boolean().optional(),
});
export const seedDescribeGlobalPayloadSchema = z.object({ orgId: orgIdSchema });
/**
 * `seed:automation`: the org and the objects a seed creates records of. The
 * names go into no query as they are — the read matches them against what
 * the org answers — and are held to API names all the same.
 */
export const seedAutomationPayloadSchema = z
  .object({
    orgId: orgIdSchema,
    objects: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
    /** The run publishes its articles once written, a scenario's: its mute is planned for it. */
    publishes: z.boolean().optional(),
  })
  .strict();
export const seedDescribeObjectPayloadSchema = z.object({
  orgId: orgIdSchema,
  objectApiName: sfApiNameSchema,
});
export const seedTemplateIdPayloadSchema = z.object({ id: opaqueIdSchema });
export const seedTemplateSavePayloadSchema = z.object({
  template: z.record(z.string(), z.unknown()),
});
/**
 * `seed:template:import` — a template's file as the gallery's Import read it:
 * its name, and its text, bounded as a template's file is. The template it
 * holds is checked by the handler, with `seedTemplatePayloadSchema`, and its
 * refusal answered for the page to word.
 */
export const seedTemplateImportPayloadSchema = z.object({
  fileName: z.string().max(500),
  content: z.string().max(SEED_TEMPLATE_FILE_MAX_CHARS),
});
export const seedCreatePersonaPayloadSchema = z.object({
  // Empty descriptions stay legal here: the handler answers with a graceful
  // `success: false` response (existing webview flow) instead of INVALID_PAYLOAD.
  description: z.string().max(10_000),
});

// ── seed:scenario:* payload schemas ─────────────────────────────────────────
// A pack is checked whole, as a file of the workspace is: every bound of it
// held by its own schema, which names the field a pack breaks.

/** `seed:scenario:packs`: nothing asked but the list. */
export const seedScenarioPacksPayloadSchema = z.object({}).strict();

/** `seed:scenario:prepare`: a pack, the org it is compiled for, and the run's own choices. */
export const seedScenarioPreparePayloadSchema = z
  .object({
    orgId: orgIdSchema,
    pack: scenarioPackSchema,
    seed: scenarioCompileOptionsSchema.shape.seed,
    articleBodyField: sfApiNameSchema.optional(),
  })
  .strict();

/** `seed:scenario:execute`: a pack and the options its preparation answered. */
export const seedScenarioExecutePayloadSchema = z
  .object({
    orgId: orgIdSchema,
    pack: scenarioPackSchema,
    options: scenarioCompileOptionsSchema,
    locale: z
      .string()
      .regex(/^[a-z]{2,3}(?:_[A-Za-z0-9]{2,4}){0,2}$/)
      .optional(),
    // Mute the org's automation for the run, as a template's seed does.
    muteAutomation: z.boolean().optional(),
    // Take a checkpoint of what the run writes before its first write.
    checkpointFirst: checkpointFirstPayloadSchema.optional(),
  })
  .strict();

/** `seed:scenario:agents`: the org whose agents are read. */
export const seedScenarioAgentsPayloadSchema = z.object({ orgId: orgIdSchema }).strict();

/** `seed:scenario:save`: the pack to save in the workspace. */
export const seedScenarioSavePayloadSchema = z
  .object({ pack: scenarioPackSchema, overwrite: z.boolean().optional() })
  .strict();

/** `seed:scenario:test-file`: the run, and what the user matched its scenario to. */
export const seedScenarioTestFilePayloadSchema = z
  .object({
    runId: opaqueIdSchema,
    choice: agentTestChoiceSchema,
    overwrite: z.boolean().optional(),
  })
  .strict();

// ── seed:clone:* payload schemas ────────────────────────────────────────────
// Mirror what `useClone` posts (describe-source / preview / execute).

/** Max cell/field value length accepted in clone/csv payloads. */
const MAX_FIELD_VALUE_LENGTH = 131_072; // SF long-text-area cap

export const seedCloneObjectPayloadSchema = z
  .object({
    objectApiName: sfApiNameSchema,
    whereClause: whereClauseSchema.optional(),
  })
  .loose();

/** The source to list, and the target chosen, whose user creates the records: none chosen yet, none. */
export const seedCloneDescribeSourcePayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema.optional(),
});

/**
 * Clone config as sent by the webview: a clone inserts every record. A run
 * names the preview it follows by that request's id (`previewId`), and goes
 * only to the orgs that preview was made for. Optional here, as the preview is read by
 * this schema too: the handler refuses a run that names none, under a code of
 * its own, which a refusal of the payload would not give it.
 */
export const seedCloneExecutePayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  objects: z.array(seedCloneObjectPayloadSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
  previewId: opaqueIdSchema.optional(),
  keepContactPoints: z.boolean().optional(),
  // Take a checkpoint of what the clone writes before its first write.
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
});

// ── seed:csv:* payload schemas ──────────────────────────────────────────────
// Mirror what `useCsvImport` posts (records pre-parsed by PapaParse webview-side).

export const csvColumnMappingPayloadSchema = z
  .object({
    csvHeader: z.string().min(1).max(500),
    // Empty string = column intentionally left unmapped (skipped on import).
    sfFieldApiName: z.string().max(80),
    sfFieldType: z.string().max(40),
    // 0 is the length a describe gives a number, a date or a checkbox.
    sfFieldLength: z.number().int().nonnegative().nullable(),
  })
  .loose();

export const seedCsvPayloadSchema = z.object({
  orgId: orgIdSchema,
  objectApiName: sfApiNameSchema,
  records: z
    .array(z.record(z.string(), z.string().max(MAX_FIELD_VALUE_LENGTH)))
    .min(1)
    // Rows held in memory and written through the REST API: the page refuses
    // a larger file as it reads it, by the same numbers.
    .max(CSV_IMPORT_MAX_ROWS),
  columnMappings: z.array(csvColumnMappingPayloadSchema).min(1).max(CSV_IMPORT_MAX_COLUMNS),
  externalIdField: sfApiNameSchema.optional(),
  // Take a checkpoint of what the import writes before its first write.
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
  // Write the emails and phone numbers as the file holds them.
  keepContactPoints: z.boolean().optional(),
});

// ── dataops:* / backup payload schemas ────────────────────────────────────

/**
 * A backup: its objects, the rows of each its filter holds it to — every
 * row of an object it names none for —, and whether it is taken in slices,
 * each a snapshot of as many rows as one holds. A filter names an object the
 * backup reads.
 */
export const dataOpsBackupPayloadSchema = z
  .object({
    orgId: orgIdSchema,
    objects: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
    wheres: z.record(sfApiNameSchema, whereClauseSchema).optional(),
    slices: z.boolean().optional(),
  })
  .refine(
    (payload) =>
      Object.keys(payload.wheres ?? {}).every((name) =>
        payload.objects.some((o) => o.toLowerCase() === name.toLowerCase()),
      ),
    { message: 'A filter names an object the backup reads: give it in objects', path: ['wheres'] },
  );
export const dataOpsBackupListPayloadSchema = z.object({
  orgId: orgIdSchema,
});
/** `backup:objects`: the objects a backup before masking reads, for one template or every one. */
export const dataOpsBackupObjectsPayloadSchema = z.object({
  orgId: orgIdSchema,
  templateId: z.string().min(1).max(200).optional(),
});
/** `dataops:anonymization-templates`: the org whose stopped masking the answer names, when one is shown. */
export const anonymizationTemplatesPayloadSchema = z
  .object({ orgId: orgIdSchema.optional() })
  .optional();
export const dataOpsBackupExportPayloadSchema = z.object({
  orgId: orgIdSchema,
  operationId: z.string().min(1).max(200),
});
/** A Salesforce record Id, 15 or 18 characters. */
const recordIdSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/, 'Not a record Id');

/** The objects a question on the copies names at most: a masking of the whole org names every one of its own. */
const COPIES_MAX_OBJECTS = 2_000;
/**
 * `dataops:copies`: what this machine keeps in clear of an org's records,
 * only the copies taken up to `before` when it is given, and only those that
 * hold what `holding` names: an erasure's records, or a masking's objects.
 */
export const dataOpsCopiesPayloadSchema = z.object({
  orgId: orgIdSchema,
  before: z.iso.datetime({ offset: true }).optional(),
  holding: z
    .object({
      objects: z.array(sfApiNameSchema).min(1).max(COPIES_MAX_OBJECTS),
      ids: z
        .array(recordIdSchema)
        .min(1)
        .max(COMPLIANCE_MAX_OBJECTS * SUBJECT_SEARCH_LIMIT)
        .optional(),
      along: z.array(sfApiNameSchema).max(COPIES_MAX_OBJECTS).optional(),
      email: z.string().trim().refine(isSubjectEmail, 'Not an email address').optional(),
      name: z.string().refine(isSubjectName, 'Not a name').optional(),
      phone: z.string().refine(isSubjectPhone, 'Not a phone number').optional(),
    })
    .optional(),
});
/** `backup:delete`: the backups of an org to delete, or every one of them when none is named. */
export const dataOpsBackupDeletePayloadSchema = z.object({
  orgId: orgIdSchema,
  operationIds: z.array(z.string().min(1).max(200)).min(1).max(1000).optional(),
  // Although a masking that stopped reads one of them to go on.
  acceptWaitingMasking: z.boolean().optional(),
});
/**
 * What a DataOps write carries of the question put before it: the automation
 * that fires accepted, the emails the org delivers accepted, the mute asked
 * for. Absent, none of them: the write is refused on what it would fire.
 */
const dataOpsWriteAccordShape = {
  acceptAutomation: z.boolean().optional(),
  acceptEmails: z.boolean().optional(),
  muteAutomation: z.boolean().optional(),
  // Of a masking: it goes on beside another of the org under way in another program.
  acceptOtherMasking: z.boolean().optional(),
};
/** Asked from the DataOps page, whose refusals name its confirmation and boxes, not flags. */
const dataOpsAskedFromShape = { fromPage: z.literal(true).optional() };
export const dataOpsRollbackPayloadSchema = z.object({
  orgId: orgIdSchema,
  operationId: opaqueIdSchema,
  /** Write every row of the backup back, the ones the org holds as the backup does included. */
  rewriteAll: z.boolean().optional(),
  /** Of a Sync run's backup, restore the records changed or deleted since the run too. */
  includeChanged: z.boolean().optional(),
  /** Of a set of slices, the slices to restore, by their number. */
  slices: z
    .array(z.number().int().positive())
    .min(1)
    .max(MAX_SLICES_PER_SET * MAX_OBJECTS_PER_REQUEST)
    .optional(),
  /** Restore a copy kept before a subject erasure all the same: the person comes back. */
  acceptErased: z.boolean().optional(),
  /** When the last erasure of the list accepted ended; one that ended later refuses the restore. */
  erasedShownAt: z.iso.datetime({ offset: true }).optional(),
  acceptUnreadJobs: acceptUnreadJobsSchema.optional(),
  ...dataOpsWriteAccordShape,
  ...dataOpsAskedFromShape,
});
/**
 * What the org runs as a DataOps act writes the records of these objects:
 * the act, and each object with the records it writes. Read only. A subject
 * erasure writes over its records as a masking does, or deletes them as a
 * cleanup does, and is named so (`erasure`).
 */
export const dataOpsAutomationPayloadSchema = z.object({
  orgId: orgIdSchema,
  act: z.enum(['masking', 'restore', 'cleanup']),
  objects: z
    .array(
      z.object({
        objectApiName: sfApiNameSchema,
        records: z.number().int().min(0),
        // Of a delete, the records whose texts are written over instead.
        writesOver: z.boolean().optional(),
      }),
    )
    .max(MAX_OBJECTS_PER_REQUEST),
  erasure: z.boolean().optional(),
  ...dataOpsWriteAccordShape,
  ...dataOpsAskedFromShape,
});
/**
 * The objects and the filter of a masking run, as its preview and its
 * coverage take them too: a filter is a condition on one object's rows, so it
 * comes with that object alone. A filter beside two objects would hold both
 * to fields only one of them may have; beside none, to every object a
 * template names.
 */
const maskingScopeShape = {
  objects: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST).optional(),
  where: whereClauseSchema.optional(),
};
/** Whether a filter, if given, comes with exactly one object. */
const filterOnOneObject = (scope: { objects?: string[]; where?: string }): boolean =>
  scope.where === undefined || scope.where.trim() === '' || scope.objects?.length === 1;
const FILTER_ON_ONE_OBJECT = {
  message: 'A WHERE clause filters the rows of one object: name exactly one in objects',
  path: ['where'],
};

export const dataOpsAnonymizePayloadSchema = z
  .object({
    orgId: orgIdSchema,
    templateId: opaqueIdSchema,
    ...maskingScopeShape,
    // The checkpoint a resume names: matched against the one kept, never read as anything else.
    resumeFrom: opaqueIdSchema.optional(),
    snapshot: z.boolean().optional(),
    // Mask in slices, each backed up just before it is masked.
    slices: z.boolean().optional(),
    // The most requests the run sends, counted call by call.
    maxRequests: z.number().int().positive().max(1_000_000_000).optional(),
    // Give up the set of slices of the template left open on the org, or the run that stopped.
    abandon: z.boolean().optional(),
    // Which one: matched against those kept, never read as anything else.
    abandonRun: opaqueIdSchema.optional(),
    // Delete, as the run goes, the field history and the feed posts of what it masks.
    purgeHistory: z.boolean().optional(),
    // With it, the feed posts people commented on too, their comments with them.
    purgeCommentedPosts: z.boolean().optional(),
    // The objects masked without the org saying how it classifies their fields, by name.
    acceptUnreadClassification: acceptUnreadClassificationSchema.optional(),
    ...dataOpsWriteAccordShape,
    ...dataOpsAskedFromShape,
  })
  .refine(filterOnOneObject, FILTER_ON_ONE_OBJECT)
  // A resume carries on over rows the run it resumes already masked: a
  // snapshot of them now would keep their masked values, and a restore of it
  // would put those back. A run in slices takes each slice's snapshot before
  // that slice is masked, the slices a resume carries on among them.
  .refine(
    (payload) =>
      !(payload.snapshot === true && payload.resumeFrom !== undefined && payload.slices !== true),
    {
      message: 'A resume takes no snapshot: the run it resumes has written over some of its rows',
      path: ['snapshot'],
    },
  )
  // A slice is a snapshot: a run in slices that keeps no values is one that asks two things.
  .refine((payload) => !(payload.slices === true && payload.snapshot === false), {
    message: 'A run in slices backs each slice up before it masks it: it cannot keep no snapshot',
    path: ['slices'],
  })
  .refine((payload) => payload.maxRequests === undefined || payload.slices === true, {
    message: 'A bound on requests stops a run in slices between two of them: give slices too',
    path: ['maxRequests'],
  })
  .refine((payload) => payload.purgeCommentedPosts !== true || payload.purgeHistory === true, {
    message: 'The posts people commented on are deleted with the field history: give purgeHistory',
    path: ['purgeCommentedPosts'],
  })
  // Giving a set up masks nothing: it goes alone.
  .refine(
    (payload) =>
      payload.abandon !== true ||
      (payload.resumeFrom === undefined &&
        payload.snapshot !== true &&
        payload.maxRequests === undefined &&
        payload.purgeHistory !== true &&
        payload.purgeCommentedPosts !== true),
    {
      message: 'Giving up a masking run masks nothing: it takes no resume, snapshot or bound',
      path: ['abandon'],
    },
  )
  .refine((payload) => payload.abandonRun === undefined || payload.abandon === true, {
    message: 'A masking is named to be given up: give abandon too',
    path: ['abandonRun'],
  });
/** `dataops:maskings-waiting`: the org, none for every one, and whether to count in it. */
export const dataOpsMaskingsWaitingPayloadSchema = z.object({
  orgId: orgIdSchema.optional(),
  count: z.boolean().optional(),
});
export const dataOpsAnonymizeCoveragePayloadSchema = z
  .object({
    orgId: orgIdSchema,
    templateId: opaqueIdSchema,
    ...maskingScopeShape,
    // Plan the run in slices, its cost read and said.
    slices: z.boolean().optional(),
    // Count what a resume of the last run would mask, with its rules.
    resume: z.boolean().optional(),
  })
  .refine(filterOnOneObject, FILTER_ON_ONE_OBJECT);
export const dataOpsAnonymizePreviewPayloadSchema = z
  .object({
    orgId: orgIdSchema,
    templateId: opaqueIdSchema,
    ...maskingScopeShape,
  })
  .refine(filterOnOneObject, FILTER_ON_ONE_OBJECT);
/**
 * Why a template is refused a key beside its name and its rules. A salt is
 * said for what it is: a file carrying one was saved, its salt dropped without
 * a word, while the one in a rule was refused.
 */
function templateKeyRefusal(keys: readonly string[]): string {
  const salts = keys.filter((key) => /salt/i.test(key));
  if (salts.length > 0) {
    return (
      'A template carries no salt: the run draws its key as it starts. Take ' +
      `${salts.join(', ')} out of the file`
    );
  }
  const named = keys.map((key) => `"${key}"`).join(', ');
  return `${named} ${keys.length === 1 ? 'is not a key' : 'are not keys'} of a template, which takes name and rules`;
}

/**
 * Rules the user saves as a template of their own: each an `Object.Field`, a
 * method a DataOps run applies, and the setting a Constant or a Truncate needs
 * (savedTemplateRuleSchema), no field twice. Nothing beside the name and the
 * rules: the panel's save, its import and `sandforge dataops --rules` read a
 * template through it, and a key they would not keep is refused, not dropped.
 */
export const anonymizationTemplateSavePayloadSchema = z.strictObject(
  {
    name: z.string().trim().min(1).max(TEMPLATE_NAME_MAX_LENGTH),
    rules: z
      .array(savedTemplateRuleSchema)
      .min(1)
      .max(TEMPLATE_MAX_RULES)
      .refine(
        (rules) => new Set(rules.map((r) => r.fieldPattern.toLowerCase())).size === rules.length,
        'A field has two rules',
      ),
  },
  {
    error: (issue) =>
      issue.code === 'unrecognized_keys' ? templateKeyRefusal(issue.keys) : undefined,
  },
);
export const anonymizationTemplateDeletePayloadSchema = z.object({ templateId: opaqueIdSchema });
/**
 * A masking template file the page read from disk: its name, which names a
 * file of rules alone, and its text, held to what a template file holds. The
 * text is read as a template afterwards (`readTemplateFile`), each rule it
 * holds wrong named.
 */
export const anonymizationTemplateImportPayloadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  content: z.string().max(MASKING_TEMPLATE_FILE_MAX_CHARS),
});
/**
 * `dataops:anonymize:gaps`: a template, and the objects of a run of one
 * object when the read is held to them, each named once.
 */
export const dataOpsAnonymizeGapsPayloadSchema = z.object({
  orgId: orgIdSchema,
  templateId: opaqueIdSchema,
  objects: z.array(sfApiNameSchema).min(1).max(COMPLIANCE_MAX_OBJECTS).optional(),
});
export const piiScanPayloadSchema = z.object({
  orgId: orgIdSchema,
  objectNames: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
});
/**
 * `dataops:cleanup:scan`: a few objects, each at most once, a duplicate key
 * each may name, and the staleness threshold in whole days. Both names reach
 * SOQL text, so both are held to the API-name shape here.
 */
export const dataOpsCleanupScanPayloadSchema = z.object({
  orgId: orgIdSchema,
  objects: z
    .array(
      z.object({
        objectApiName: sfApiNameSchema,
        duplicateKey: sfApiNameSchema.optional(),
      }),
    )
    .min(1)
    .max(QUALITY_SCAN_MAX_OBJECTS)
    .refine(
      (objects) =>
        new Set(objects.map((o) => o.objectApiName.toLowerCase())).size === objects.length,
      { message: 'Each object may be named once per scan' },
    ),
  staleDays: z.number().int().min(1).max(QUALITY_SCAN_MAX_STALE_DAYS),
});

/** A few objects, each named once: what an inventory or a subject search reads. */
const complianceObjectsSchema = z
  .array(sfApiNameSchema)
  .min(1)
  .max(COMPLIANCE_MAX_OBJECTS)
  .refine((objects) => new Set(objects.map((o) => o.toLowerCase())).size === objects.length, {
    message: 'Each object may be named once per request',
  });

/** `dataops:pii-inventory`: the objects whose personal data to list. */
export const dataOpsPiiInventoryPayloadSchema = z.object({
  orgId: orgIdSchema,
  objects: complianceObjectsSchema,
});

/**
 * `dataops:dsr:search`: at least one identifier, each held to the rule the
 * page offers it under. All three reach SOQL text — escaped there — so their
 * shape is checked here too.
 */
export const dataOpsSubjectSearchPayloadSchema = z
  .object({
    orgId: orgIdSchema,
    objects: complianceObjectsSchema,
    requestId: z.uuid().optional(),
    email: z.string().trim().refine(isSubjectEmail, 'Not an email address').optional(),
    name: z.string().refine(isSubjectName, 'Not a name').optional(),
    phone: z.string().refine(isSubjectPhone, 'Not a phone number').optional(),
  })
  .refine((p) => p.email !== undefined || p.name !== undefined || p.phone !== undefined, {
    message: 'A search needs an email address, a name or a phone number',
  });

/** A request the local log holds, on one org. */
export const dataOpsSubjectRequestPayloadSchema = z.object({
  orgId: orgIdSchema,
  requestId: z.uuid(),
});

// ── seed:open-record payload schema ─────────────────────────────────────────
// The run and the record, never an address: the page opened is built from the
// org the run kept, for a record it says the run created. Any other key is
// refused, so no address or object can come from the page.
export const seedOpenRecordPayloadSchema = z
  .object({ runId: opaqueIdSchema, recordId: recordIdSchema })
  .strict();

/** `dataops:dsr:erase`: records of the request, per object, and how to erase them. */
export const dataOpsSubjectErasePayloadSchema = dataOpsSubjectRequestPayloadSchema
  .extend({
    mode: z.enum(['anonymize', 'delete']),
    records: z
      .array(
        z.object({
          objectApiName: sfApiNameSchema,
          ids: z.array(recordIdSchema).min(1).max(SUBJECT_SEARCH_LIMIT),
        }),
      )
      .min(1)
      .max(COMPLIANCE_MAX_OBJECTS)
      .refine(
        (records) =>
          new Set(records.map((r) => r.objectApiName.toLowerCase())).size === records.length,
        { message: 'Each object may be named once per request' },
      ),
    dryRun: z.boolean(),
    // Delete the field history, and the feed posts, of what it overwrites, and
    // what those of other records say of the person.
    purgeHistory: z.boolean().optional(),
    // With it, the feed posts people commented on too, their comments with them.
    purgeCommentedPosts: z.boolean().optional(),
    // Of a delete, take the person out of the texts of the records that stay.
    replaceTexts: z.boolean().optional(),
    ...dataOpsWriteAccordShape,
  })
  .refine((payload) => payload.purgeCommentedPosts !== true || payload.purgeHistory === true, {
    message: 'The posts people commented on are deleted with the field history: give purgeHistory',
    path: ['purgeCommentedPosts'],
  });

/** A cleanup recommendation, as the page names one. */
const cleanupRecommendationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('stale'),
    days: z.number().int().min(1).max(QUALITY_SCAN_MAX_STALE_DAYS),
  }),
  z.object({ kind: z.literal('orphans'), fieldApiName: sfApiNameSchema }),
  z.object({ kind: z.literal('duplicates'), keyField: sfApiNameSchema }),
]);

/** The records one cleanup recommendation names. */
const dataOpsCleanupRequestSchema = z.object({
  orgId: orgIdSchema,
  objectApiName: sfApiNameSchema,
  recommendation: cleanupRecommendationSchema,
});

/**
 * `dataops:cleanup:export`: the records one recommendation names, past those
 * the exports before it took (`after`, the cursor the last one answered with).
 */
export const dataOpsCleanupExportPayloadSchema = dataOpsCleanupRequestSchema.extend({
  after: z
    .object({
      skip: z.number().int().nonnegative().max(100_000_000),
      id: recordIdSchema.optional(),
      modified: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/)
        .optional(),
    })
    .strict()
    .optional(),
});

/** `dataops:cleanup:delete`: the same, and whether to delete or only say what would go. */
export const dataOpsCleanupDeletePayloadSchema = dataOpsCleanupRequestSchema.extend({
  dryRun: z.boolean(),
  ...dataOpsWriteAccordShape,
  ...dataOpsAskedFromShape,
});

// ── dataops:empty:* payload schemas ───────────────────────────────────────

/** Objects one emptying names at most, picked or left out: an org's global describe holds fewer. */
const EMPTY_MAX_OBJECTS = 2_000;

/** What a person asks an emptying to delete: the objects picked, or the whole org less some. */
const dataOpsEmptyScopeRequestShape = {
  mode: z.enum(['objects', 'org']),
  objects: z.array(sfApiNameSchema).min(1).max(EMPTY_MAX_OBJECTS).optional(),
  excluded: z.array(sfApiNameSchema).max(EMPTY_MAX_OBJECTS).optional(),
  customSettings: z.boolean().optional(),
  files: z.boolean().optional(),
  managedPackages: z.boolean().optional(),
  unrestorable: z.boolean().optional(),
};

/** The objects picked are named in `objects` mode, and only there. */
const dataOpsEmptyScopeRequestSchema = z
  .object(dataOpsEmptyScopeRequestShape)
  .strict()
  .refine((request) => (request.mode === 'objects') === (request.objects !== undefined), {
    message: 'The objects picked are named in objects mode, and only there',
  });

/** `dataops:empty:scope`: the org, and what is asked. */
export const dataOpsEmptyScopePayloadSchema = z
  .object({
    orgId: orgIdSchema,
    ...dataOpsEmptyScopeRequestShape,
    // None picked yet: a sandbox marked Staging refuses the whole-org scope, and
    // its page asks the objects one with nothing in it, for what to pick among.
    objects: z.array(sfApiNameSchema).max(EMPTY_MAX_OBJECTS).optional(),
  })
  .strict()
  .refine((request) => (request.mode === 'objects') === (request.objects !== undefined), {
    message: 'The objects picked are named in objects mode, and only there',
  });

/** `dataops:empty:preview`: what is asked, to the recycle bin or for good, and what the run accepts. */
export const dataOpsEmptyPreviewPayloadSchema = z.object({
  orgId: orgIdSchema,
  request: dataOpsEmptyScopeRequestSchema,
  deleteMode: z.enum(['recycle', 'hard']),
  checkpointFirst: z.boolean().optional(),
  acceptNoUndo: z.boolean().optional(),
  acceptPeopleActive: z.boolean().optional(),
  ...dataOpsWriteAccordShape,
  ...dataOpsAskedFromShape,
});

/** `dataops:empty:run`: the preview confirmed, or the run to take up — one of them. */
export const dataOpsEmptyRunPayloadSchema = z
  .object({
    orgId: orgIdSchema,
    previewId: opaqueIdSchema.optional(),
    resumeRunId: z
      .string()
      .regex(/^em-\d{8}-\d{6}-[a-z0-9]{4}$/)
      .optional(),
    acceptNoUndo: z.boolean().optional(),
    acceptPeopleActive: z.boolean().optional(),
    checkpointFirst: z.boolean().optional(),
    ...dataOpsWriteAccordShape,
    ...dataOpsAskedFromShape,
  })
  .refine((request) => (request.previewId === undefined) !== (request.resumeRunId === undefined), {
    message: 'An emptying acts on a simulation, or takes up a run: one of them',
  });

/** `dataops:empty:cancel`: the act to stop, by its operation id. */
export const dataOpsEmptyCancelPayloadSchema = z.object({ operationId: opaqueIdSchema });

/** `dataops:empty:undo`: the org's last emptying, by its id. */
export const dataOpsEmptyUndoPayloadSchema = z.object({
  orgId: orgIdSchema,
  runId: z.string().regex(/^em-\d{8}-\d{6}-[a-z0-9]{4}$/),
  acceptUnreadJobs: acceptUnreadJobsSchema.optional(),
  ...dataOpsWriteAccordShape,
  ...dataOpsAskedFromShape,
});

/** `dataops:empty:undo:preview`: what the undo of the org's last emptying would bring back. */
export const dataOpsEmptyUndoPreviewPayloadSchema = dataOpsEmptyUndoPayloadSchema.pick({
  orgId: true,
  runId: true,
});

// ── monitor:* payload schemas ─────────────────────────────────────────────

export const monitorOrgPayloadSchema = z.object({ orgId: orgIdSchema });
/**
 * `monitor:open-apex-jobs`: an org id and nothing else. Strict, because the
 * address opened is built from the org's stored instance URL; a `url` or
 * `path` sent by a page is refused, never read.
 */
export const monitorOpenApexJobsPayloadSchema = z.object({ orgId: orgIdSchema }).strict();
export const monitorAlertIdPayloadSchema = z.object({ alertId: opaqueIdSchema });

// ── compare:* payload schemas ─────────────────────────────────────────────

export const compareOrgsPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
});
export const compareExecutePayloadSchema = compareOrgsPayloadSchema.extend({
  types: z.array(z.string().min(1).max(80)).min(1).max(50),
  /** False leaves out what a managed package installed; absent compares it. */
  includeManaged: z.boolean().optional(),
  /** The components read by content from each org; absent, the default bound. */
  readBudget: z.number().int().min(1).max(MAX_READ_COMPONENTS).optional(),
});

/**
 * A component a deployment is asked to carry. Only a type a deployment
 * carries passes (a profile, a permission set or a name that is no Metadata
 * API type is refused); its name as listMetadata gave it, with no control
 * character — it goes into the package manifest the source is asked for.
 */
const deploymentComponentSchema = z.object({
  componentType: z.enum(DEPLOYABLE_COMPONENT_TYPES),
  fullName: z
    .string()
    .min(1)
    .max(400)
    // eslint-disable-next-line no-control-regex -- the control characters are what is refused.
    .regex(/^[^\u0000-\u001f\u007f]+$/, 'A component name holds no control character'),
});

/** `compare:validate-deployment`: what to retrieve from the source, and the tests to run in the target. */
export const compareValidateDeploymentPayloadSchema = compareOrgsPayloadSchema
  .extend({
    components: z
      .array(deploymentComponentSchema)
      .min(1)
      .max(DEPLOY_MAX_COMPONENTS)
      .refine(
        (components) =>
          new Set(components.map((c) => `${c.componentType}:${c.fullName}`)).size ===
          components.length,
        { message: 'Each component may be named once per deployment' },
      ),
    testLevel: z.enum(DEPLOY_TEST_LEVELS),
    runTests: z
      .array(z.string().max(255).regex(DEPLOY_TEST_NAME_PATTERN, 'Not an Apex class name'))
      .max(DEPLOY_MAX_TESTS)
      .optional(),
  })
  .refine((p) => p.sourceOrgId !== p.targetOrgId, {
    message: 'The source and the target are the same org',
    path: ['targetOrgId'],
  })
  .refine((p) => p.testLevel !== 'RunSpecifiedTests' || (p.runTests?.length ?? 0) > 0, {
    message: 'RunSpecifiedTests names at least one test class',
    path: ['runTests'],
  });

/**
 * `compare:deploy`: the validation to deploy and the org it was run in.
 * Strict: what is deployed is the package the extension kept from that
 * validation, so a page that sends components or options is refused.
 */
export const compareDeployPayloadSchema = z
  .object({
    validationId: z
      .string()
      .regex(/^0Af[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/, 'Not a deployment id'),
    targetOrgId: orgIdSchema,
  })
  .strict();

// ── frozen:* payload schemas ──────────────────────────────────────────────
// Mirror the FrozenProjectConfig DTO (shared/types/frozen.types.ts). Every
// list is bounded; SOQL fragments reuse the where-clause keyword guard.

/** Semver string (dataset / rules versions). */
const semverSchema = z.string().regex(/^\d+\.\d+\.\d+$/, 'Invalid semver');

/** `Object.field` key used by placeholder/default/picklist rule maps. */
const objectFieldKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/, 'Expected an Object.field key')
  .max(170);

export const frozenCoverageAxisPayloadSchema = z.object({
  name: z.string().min(1).max(80),
  label: z.string().min(1).max(200),
  filterField: sfApiNameSchema,
  // Aggregate SOQL enumerating axis values (SELECT ... AS axisValue). Bounded;
  // DML keywords are rejected by the extractor's read-only query path.
  valuesSoql: z.string().min(1).max(4000),
});

export const frozenEdgeCasePayloadSchema = z.object({
  name: z.string().min(1).max(80),
  label: z.string().min(1).max(200),
  whereFragment: whereClauseSchema,
});

export const frozenPicklistRulePayloadSchema = z.union([
  z.object({ action: z.literal('clear') }),
  z.object({ action: z.literal('replace'), value: z.string().max(255) }),
]);

export const frozenProjectConfigPayloadSchema = z.object({
  rootObject: sfApiNameSchema,
  axes: z.array(frozenCoverageAxisPayloadSchema).max(20),
  edgeCases: z.array(frozenEdgeCasePayloadSchema).max(50),
  budgetMaxRecords: z.number().int().positive().max(100_000).optional(),
  candidatesPerCombination: z.number().int().positive().max(20).optional(),
  expectedObjects: z.array(sfApiNameSchema).max(100).optional(),
  // Same bounds as Forge's cap: the two drive the same discovery.
  maxNodes: z.number().int().min(10).max(500).optional(),
  excludedObjects: z.array(sfApiNameSchema).max(200).optional(),
  excludedFields: z.record(sfApiNameSchema, z.array(sfApiNameSchema).max(500)).optional(),
  archivedActivities: z.boolean().optional(),
  sasDir: z.string().min(1).max(500).optional(),
  datasetDir: z.string().min(1).max(500).optional(),
  rulesFilePath: z.string().min(1).max(500).optional(),
  datasetVersion: semverSchema.optional(),
  protectedOrgIds: z.array(orgIdSchema).max(50).optional(),
  identityKeys: z.record(sfApiNameSchema, z.array(sfApiNameSchema).min(1).max(10)).optional(),
  undeletableObjects: z.record(sfApiNameSchema, sfApiNameSchema).optional(),
  requiredLookupPlaceholders: z
    .record(
      objectFieldKeySchema,
      z.object({
        name: z.string().min(1).max(200),
        // A package's record type is named `ns__DeveloperName`: 15 characters
        // of namespace, `__`, and 80 of DeveloperName.
        recordTypeDeveloperName: z.string().min(1).max(97).optional(),
        targetObjectApiName: sfApiNameSchema.optional(),
      }),
    )
    .optional(),
  requiredFieldDefaults: z.record(objectFieldKeySchema, z.unknown()).optional(),
  picklistRules: z.record(objectFieldKeySchema, frozenPicklistRulePayloadSchema).optional(),
  defaultPicklistRule: frozenPicklistRulePayloadSchema.optional(),
  duplicateErrorPatterns: z.array(z.string().min(1).max(200)).max(50).optional(),
  mockDetection: z
    .object({
      metadataTypeApiName: sfApiNameSchema,
      isMockedFieldApiName: sfApiNameSchema,
    })
    .optional(),
  mandatoryLookups: z.record(sfApiNameSchema, z.array(sfApiNameSchema).min(1).max(50)).optional(),
  presenceKeys: z.record(sfApiNameSchema, sfApiNameSchema).optional(),
});

export const frozenConfigSavePayloadSchema = z.object({
  config: frozenProjectConfigPayloadSchema,
});
/**
 * A configuration's file to import: an object, which the handler holds whole
 * to the schema above, strict, to name where the file is wrong.
 */
export const frozenConfigImportPayloadSchema = z.object({
  config: z.record(z.string(), z.unknown()),
});
/** The org the line copied loads into; none, the resource alone. */
export const frozenAsCodePayloadSchema = z.object({ targetOrgId: orgIdSchema.optional() });
export const frozenSelectPayloadSchema = z.object({ sourceOrgId: orgIdSchema });
/**
 * The fields an extraction kept in clear text without a rule, to be given a
 * `clear` rule: `Object.Field` keys, as the rules file names them.
 */
export const frozenRulesClearPayloadSchema = z.object({
  fields: z.array(objectFieldKeySchema).min(1).max(2000),
});
/** A draft of the rules, from the source org the selection was read from. */
export const frozenRulesDraftPayloadSchema = z.object({ sourceOrgId: orgIdSchema });
/**
 * The fields whose proposed keep to approve, `Object.Field`; none named,
 * every one proposed. The source org reads them again first.
 */
export const frozenRulesApprovePayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  fields: z.array(objectFieldKeySchema).min(1).max(5000).optional(),
  approvedBy: z.string().trim().min(1).max(120).optional(),
});
export const frozenExtractPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  author: z.string().min(1).max(120).optional(),
});
// When the last masking or erasure ended of the list a person read and accepted.
const shownAtSchema = z.iso.datetime({ offset: true });
// A replay names its checkpoint, and is asked, in the words of the checkpoint's own schemas.
import { checkpointOrganizationIdSchema, checkpointReplayChoicesSchema } from '@sandforge/shared';

/**
 * A checkpoint replayed in place of the project's dataset: the Organization
 * Id of the org it was taken of and its id, each of the one shape that names
 * a folder of this machine and nothing else.
 */
const frozenReplayRefSchema = z
  .object({ organizationId: checkpointOrganizationIdSchema, checkpointId: checkpointIdSchema })
  .strict();

/** The load's part of the project's configuration a replay may be given, for its load alone. */
const frozenReplayLoadConfigSchema = frozenProjectConfigPayloadSchema
  .pick({
    requiredFieldDefaults: true,
    requiredLookupPlaceholders: true,
    picklistRules: true,
    defaultPicklistRule: true,
    identityKeys: true,
    undeletableObjects: true,
    duplicateErrorPatterns: true,
    mockDetection: true,
    protectedOrgIds: true,
  })
  .strict();

/** A replay loaded or previewed: its checkpoint, what it is asked, and its load's configuration. */
const frozenReplayLoadSchema = frozenReplayRefSchema
  .extend({
    choices: checkpointReplayChoicesSchema,
    config: frozenReplayLoadConfigSchema.optional(),
    // The other org's name, typed to confirm a replay into a sandbox marked Staging.
    confirmStaging: z.string().min(1).max(255).optional(),
    // What DataOps masked, and whom it erased, since the checkpoint: accepted each on its own.
    acceptUnmask: z.boolean().optional(),
    maskedShownAt: shownAtSchema.optional(),
    acceptErased: z.boolean().optional(),
    erasedShownAt: shownAtSchema.optional(),
    // The objects whose classification no org gave, accepted by name.
    acceptUnreadClassification: acceptUnreadClassificationSchema.optional(),
  })
  .strict();

/** A replay verified: the choices of its last replay into the org, unless given. */
const frozenReplayVerifySchema = frozenReplayLoadSchema
  .extend({ choices: checkpointReplayChoicesSchema.optional() })
  .strict();

export const frozenLoadPayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  // A checkpoint replayed in place of the project's dataset.
  replay: frozenReplayLoadSchema.optional(),
  pilot: z.boolean().optional(),
  reload: z.boolean().optional(),
  writeEncrypted: z.boolean().optional(),
  // The most records the load may insert: the count its preview gave, none for
  // a reload that only links.
  maxRecords: z.number().int().nonnegative().max(1_000_000).optional(),
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  // Take a checkpoint of what the load writes before its first write.
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
  // With a reload: sweep too, around its purge, what the target's automation
  // made for each load it replaces, as a removal of that load sweeps it.
  sweep: z.boolean().optional(),
  ...sweepClassesShape,
  // With the sweep: take too what it finds changed since the load it sweeps.
  includeChanged: z.boolean().optional(),
  // Write although the target delivers the emails of what still runs, or would not say.
  acceptEmails: z.boolean().optional(),
  // Write although the target runs automation as the load inserts and updates, or would not say.
  acceptAutomation: z.boolean().optional(),
  // With a reload's preview: the records taken back before the reload runs,
  // which hold none of the loads' records then.
  goneFirst: z.array(recordIdSchema).max(1_000_000).optional(),
});
export const frozenVerifyPayloadSchema = z.object({ targetOrgId: orgIdSchema });
/** A verification, of the last load into the org or of the last replay of a checkpoint into it. */
export const frozenVerifyReplayPayloadSchema = frozenVerifyPayloadSchema.extend({
  replay: frozenReplayVerifySchema.optional(),
});
// The load is named — its org, when it wrote its last record — never its
// records: what is removed is what the sas mapping says the load created.
export const frozenRemovePayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  loadedAt: z.string().min(1).max(64),
  includeChanged: z.boolean().optional(),
  // Sweep too what the target's automation created during the load, as its user.
  sweep: z.boolean().optional(),
  ...sweepClassesShape,
  // Mute what the removal fires, what its sweep deletes included, through the target's own bypass.
  muteAutomation: z.boolean().optional(),
  // A replay's load, named by its checkpoint: what it wrote is in the mapping of its replays.
  replay: frozenReplayRefSchema.optional(),
});
// What a sweep asked with a load's removal would take: the load, named as for its removal.
export const frozenRemoveSweepPayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  loadedAt: z.string().min(1).max(64),
  // Listed for a reload's purge: the sweep of each load it replaces.
  reload: z.boolean().optional(),
  // What it would be asked to take, for the list to say how it would end.
  take: z
    .object({
      includeChanged: z.boolean().optional(),
      sweepLate: z.boolean().optional(),
      sweepUntied: z.boolean().optional(),
    })
    .optional(),
  replay: frozenReplayRefSchema.optional(),
});
// The person's word on a call of a load no sweep settles: the call, named by its load.
export const frozenRemoveAcceptCallPayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  loadedAt: z.string().min(1).max(64),
  objectApiName: sfApiNameSchema,
  at: z.string().min(1).max(64),
  replay: frozenReplayRefSchema.optional(),
});
// What the target runs as a load's removal takes it back: the load, named as for its removal.
export const frozenRemoveAutomationPayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  loadedAt: z.string().min(1).max(64),
  // As the sweep's list reads them: its objects, for this read alone.
  sweptObjects: sweptObjectsSchema.optional(),
  // Read for a reload's purge, not for a removal of this load.
  reload: z.boolean().optional(),
  replay: frozenReplayRefSchema.optional(),
});
// What a removal of a load would do, read and nothing written: the load, named as for its removal.
export const frozenRemovePreviewPayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  loadedAt: z.string().min(1).max(64),
  includeChanged: z.boolean().optional(),
  // Of a removal asked with its sweep: what that takes holds no record of the load.
  sweep: z.boolean().optional(),
  ...sweepClassesShape,
  replay: frozenReplayRefSchema.optional(),
});

// ── checkpoint:* payload schemas ────────────────────────────────────────────
// Mirror the shared request contracts (shared/types/messages/checkpoint.messages.ts).
// A checkpoint, a preview and a rewind are named by their id, which names a
// folder on this machine: each id has the one shape the shared schemas give
// it, so nothing a page sends reaches a path it does not name.

/** Most objects a take may be asked to hold by name, in "Only the objects I pick". */
const MAX_CHECKPOINT_OBJECTS = 1000;

/** Longest a checkpoint may be kept, in days, short of "until I delete it" (0). */
const MAX_CHECKPOINT_KEEP_DAYS = 3650;

/** Most checkpoints one delete names. */
const MAX_CHECKPOINTS_PER_DELETE = 200;

const checkpointObjectsSchema = z
  .array(sfApiNameSchema)
  .min(1)
  .max(MAX_CHECKPOINT_OBJECTS)
  .refine((objects) => new Set(objects).size === objects.length, 'An object is named twice');

/**
 * Picked objects come with "Only the objects I pick", and only with it: a
 * take of everything people work in that named objects would read as one of
 * them alone, or the other way round.
 */
function objectsMatchMode(payload: { mode: CheckpointScopeMode; objects?: string[] }): boolean {
  return payload.mode === 'picked' ? payload.objects !== undefined : payload.objects === undefined;
}

/**
 * The custom settings a take is asked to hold: `all` of the org's, or each
 * by its API name, which ends in `__c` as every custom object's does — an
 * `Account` named so would be left out as no custom setting, beside the
 * `Account` the take holds.
 */
const checkpointCustomSettingsSchema = z.union([
  z.literal('all'),
  z
    .array(
      sfApiNameSchema.refine(
        (name) => name.toLowerCase().endsWith('__c'),
        "A custom setting's API name ends in __c",
      ),
    )
    .min(1)
    .max(MAX_CHECKPOINT_OBJECTS)
    .refine(
      (names) => new Set(names.map((name) => name.toLowerCase())).size === names.length,
      'A custom setting is named twice',
    ),
]);

const OBJECTS_MATCH_MODE = {
  path: ['objects'],
  message: 'Name the objects with "picked", and none with "everything"',
};

export const checkpointListPayloadSchema = z.object({ orgId: orgIdSchema.optional() }).optional();
/**
 * The most a take's limit may be: a million records, the most any checkpoint
 * holds of one object (`OBJECT_ROWS_MAX`), as the page's Records at most, the
 * MCP server's `maxTotal` and `checkpoint.maxTotal` of sandforge.yaml hold it.
 * The command line took more, and ran past it.
 */
const CHECKPOINT_MAX_TOTAL_MOST = 1_000_000;

/**
 * The records a take holds at most, all objects together, when the request
 * names a limit: the command line's `--max-total`, or the page's Records at
 * most.
 */
const checkpointMaxTotalSchema = z.number().int().min(1).max(CHECKPOINT_MAX_TOTAL_MOST);

export const checkpointScopePayloadSchema = z
  .object({
    orgId: orgIdSchema,
    mode: checkpointScopeModeSchema,
    objects: checkpointObjectsSchema.optional(),
    excluded: checkpointObjectsSchema.optional(),
    customSettings: checkpointCustomSettingsSchema.optional(),
    maxTotal: checkpointMaxTotalSchema.optional(),
  })
  .refine(objectsMatchMode, OBJECTS_MATCH_MODE);
export const checkpointTakePayloadSchema = z
  .object({
    orgId: orgIdSchema,
    name: checkpointNameSchema,
    mode: checkpointScopeModeSchema,
    objects: checkpointObjectsSchema.optional(),
    excluded: checkpointObjectsSchema.optional(),
    customSettings: checkpointCustomSettingsSchema.optional(),
    maxTotal: checkpointMaxTotalSchema.optional(),
    keepDays: z.number().int().min(0).max(MAX_CHECKPOINT_KEEP_DAYS),
    ignoredFields: checkpointIgnoredFieldsSchema.optional(),
  })
  .refine(objectsMatchMode, OBJECTS_MATCH_MODE);
// The objects a rewind is limited to are named as a take names those it
// picks: by API name, each once, at least one. Absent, every object.
export const checkpointPreviewPayloadSchema = z.object({
  checkpointId: checkpointIdSchema,
  objects: checkpointObjectsSchema.optional(),
  // Asked to mute: what it says of the emails is of what still runs.
  muteAutomation: z.boolean().optional(),
  // Said: what it says of the emails is of what the rewind then writes.
  acceptOutside: z.boolean().optional(),
  // Said: the fields masked since are compared too, as the rewind then gives them back.
  acceptUnmask: z.boolean().optional(),
  // The date of the list that was said to: a masking ended later sets them aside again.
  maskedShownAt: shownAtSchema.optional(),
  // Said: an erasure since the checkpoint is no refusal the rewind would meet.
  acceptErased: z.boolean().optional(),
  // Said: those jobs, which the org cannot be asked about, have ended.
  acceptUnreadJobs: acceptUnreadJobsSchema.optional(),
});
// Each acceptance is said, never assumed: a rewind that deletes what Undo
// couldn't bring back, makes records again with new Ids, fires the org's
// automation, or deletes records whose delete takes along what its user is
// not proven to see writes nothing unless the request says yes to it.
export const checkpointRewindPayloadSchema = z.object({
  checkpointId: checkpointIdSchema,
  previewId: previewIdSchema,
  objects: checkpointObjectsSchema.optional(),
  acceptAutomation: z.boolean(),
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  // The emails the org delivers as the rewind writes: never lifted by acceptAutomation.
  acceptEmails: z.boolean().optional(),
  acceptNoUndo: z.boolean(),
  acceptRecreate: z.boolean(),
  acceptOutside: z.boolean(),
  acceptUnseen: z.boolean(),
  // What a masking or an erasure of DataOps changed since: set aside, or refused, unless said.
  acceptUnmask: z.boolean().optional(),
  maskedShownAt: shownAtSchema.optional(),
  acceptErased: z.boolean().optional(),
  erasedShownAt: shownAtSchema.optional(),
  acceptUnreadJobs: acceptUnreadJobsSchema.optional(),
  // Sent by the page alone: the command line replays this request and names its flags.
  fromPage: z.literal(true).optional(),
});
// The plan of a selection is read from the preview's folder on this
// machine, named by its id as a rewind names it.
export const checkpointPlanSelectionPayloadSchema = z.object({
  checkpointId: checkpointIdSchema,
  previewId: previewIdSchema,
  objects: checkpointObjectsSchema,
  acceptOutside: z.boolean(),
});
export const checkpointExportPayloadSchema = z.object({ checkpointId: checkpointIdSchema });

/**
 * The longest key an import is given: the 52 letters of one, with the dashes
 * between its groups or spaces, and room for a pasted line. What is not a
 * key at all is the import's to refuse, as one that is not the file's, in the
 * reader's words rather than as a malformed request.
 */
const MAX_ARCHIVE_KEY_LENGTH = 200;

// The page names the file by the token its read was answered, never by a
// path: where the file is stays with the extension.
export const checkpointImportPayloadSchema = z.object({
  token: opaqueIdSchema,
  orgId: orgIdSchema,
  key: z.string().min(1).max(MAX_ARCHIVE_KEY_LENGTH),
  keepDays: z.number().int().min(0).max(MAX_CHECKPOINT_KEEP_DAYS),
});
export const checkpointUndoPayloadSchema = z.object({
  checkpointId: checkpointIdSchema,
  rewindId: rewindIdSchema,
  acceptAutomation: z.boolean(),
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  // The emails the org delivers as the undo writes: never lifted by acceptAutomation.
  acceptEmails: z.boolean().optional(),
  // What a masking or an erasure of DataOps took away since the rewind: refused unless said.
  acceptUnmask: z.boolean().optional(),
  maskedShownAt: shownAtSchema.optional(),
  acceptErased: z.boolean().optional(),
  erasedShownAt: shownAtSchema.optional(),
  acceptUnreadJobs: acceptUnreadJobsSchema.optional(),
  // Sent by the page alone: the command line replays this request and names its flags.
  fromPage: z.literal(true).optional(),
});
export const checkpointDeletePayloadSchema = z.object({
  checkpointIds: z
    .array(checkpointIdSchema)
    .min(1)
    .max(MAX_CHECKPOINTS_PER_DELETE)
    .refine((ids) => new Set(ids).size === ids.length, 'A checkpoint is named twice'),
});
export const checkpointKeepPayloadSchema = z.object({
  checkpointId: checkpointIdSchema,
  keep: z.boolean(),
});
export const checkpointRenamePayloadSchema = z.object({
  checkpointId: checkpointIdSchema,
  name: checkpointNameSchema,
});
export const checkpointIgnoreFieldsPayloadSchema = z.object({
  checkpointId: checkpointIdSchema,
  fields: checkpointIgnoredFieldsSchema,
});

/** Most registered orgs one read of the rewinds names: every org a panel lists, and more. */
const MAX_REWINDS_ORGS = 500;

// The registered orgs whose rewinds the histories mark their runs by; every
// registered org when none is named.
export const checkpointRewindsPayloadSchema = z
  .object({
    orgIds: z
      .array(orgIdSchema)
      .min(1)
      .max(MAX_REWINDS_ORGS)
      .refine((ids) => new Set(ids).size === ids.length, 'An org is named twice')
      .optional(),
  })
  .strict()
  .optional();

// ── autopilot:* payload schemas ─────────────────────────────────────────────
// Mirror the shared request contracts (shared/types/messages/autopilot.messages.ts).
// Fields the handler never reads stay optional so a partial payload that used
// to work keeps working; every field the handler consumes is validated.

/** The object picker's list: both orgs, and whether standard objects are offered. */
export const autopilotListObjectsPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  includeStandardObjects: z.boolean(),
});

/** The objects picked, counted in the source: a page of them at a time. */
export const autopilotCountObjectsPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  objectApiNames: z.array(sfApiNameSchema).min(1).max(AUTOPILOT_COUNTS_PER_REQUEST),
});

/** Scan request: both orgs and the objects chosen; the scanner refuses none. */
export const autopilotScanSchemaPayloadSchema = z.object({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  selectedObjects: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST),
  includeStandardObjects: z.boolean(),
  // The walk to the parents: Forge's bounds unless said, within Forge's own
  // limits (a custom depth of ten at most, five hundred objects).
  maxDepth: z.number().int().min(1).max(10).optional(),
  maxObjects: z.number().int().min(1).max(500).optional(),
});

/**
 * Plan request: the framework is the only field the handler consumes. The
 * records per object are the scan's, from the setting: none is asked here.
 */
export const autopilotGeneratePlanPayloadSchema = z.object({
  complianceFramework: complianceFrameworkTypeSchema,
  objectFilters: z.record(z.string(), whereClauseSchema).optional(),
  overrides: z
    .array(
      z.object({
        objectApiName: sfApiNameSchema,
        fieldApiName: sfApiNameSchema,
        method: z.union([anonymizationMethodSchema, z.literal('skip')]),
      }),
    )
    .max(500)
    .optional(),
});

/** Execute request: 0 disables the grappe threshold (handler acts on truthy values only). */
export const autopilotExecutePayloadSchema = z.object({
  grappeThreshold: z.number().int().nonnegative(),
  /** The two orgs the page names: refused when they are not the plan's. */
  sourceOrgId: z.string().min(1).optional(),
  targetOrgId: z.string().min(1).optional(),
  /** Write emails and phone numbers as read; absent, the run neutralizes them. */
  keepContactPoints: z.boolean().optional(),
  // Mute the target's automation for the run, through its own bypass.
  muteAutomation: z.boolean().optional(),
  // Take a checkpoint of what the run writes before its first write.
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
});

/**
 * `autopilot:fit-plan`: how to fit the plan under review to the target's
 * storage (`AutopilotFitMode`), as a person asked: by share, by caps per
 * object or for every one, within so many MB. A fit asks for one of share
 * and caps at least: a bound alone fits nothing. With it, what the run is set
 * to do, which counts in what fits.
 */
export const autopilotFitPlanPayloadSchema = z.object({
  mode: z
    .object({
      share: z.literal(true).optional(),
      caps: z
        .record(sfApiNameSchema, z.number().int().min(1).max(SEED_MAX_RECORDS_PER_OBJECT))
        .refine((caps) => Object.keys(caps).length <= MAX_OBJECTS_PER_REQUEST, 'Too many caps')
        .optional(),
      all: z.number().int().min(1).max(SEED_MAX_RECORDS_PER_OBJECT).optional(),
      withinMB: z.number().positive().max(1_000_000).optional(),
    })
    .strict()
    .refine(
      (mode) => mode.share === true || mode.caps !== undefined || mode.all !== undefined,
      'Fit by share, by caps, or both',
    ),
  muteAutomation: z.boolean().optional(),
  checkpointFirst: checkpointFirstPayloadSchema.optional(),
});

export const autopilotSkipNodePayloadSchema = z.object({
  objectApiName: sfApiNameSchema,
});

// ── quicksync:* payload schemas ─────────────────────────────────────────────
// Mirror what the QuickSync webview flow posts (useQuickSyncFlow,
// QuickSyncObjectStep). The canonical shapes are the ones the handler consumes
// (`orgId` / `objectApiName` / `{ config }`); the earlier flat spellings
// (`sourceOrgId`, top-level execute fields) stay accepted so no previously
// working payload breaks — the schema bounds types and sizes without picking
// a side.

export const quickSyncSuggestObjectsPayloadSchema = z
  .object({
    orgId: orgIdSchema.optional(),
    sourceOrgId: orgIdSchema.optional(),
    alreadySelected: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST).optional(),
  })
  .loose();

export const quickSyncDetectRelationshipsPayloadSchema = z
  .object({
    orgId: orgIdSchema.optional(),
    sourceOrgId: orgIdSchema.optional(),
    objectApiName: sfApiNameSchema.optional(),
    alreadySelected: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST).optional(),
    selectedObjects: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST).optional(),
    availableObjects: z.array(sfApiNameSchema).max(500).optional(),
  })
  .loose();

export const quickSyncPreviewPayloadSchema = z
  .object({
    sourceOrgId: orgIdSchema,
    // The estimate names the source's fields this org does not take.
    targetOrgId: orgIdSchema.optional(),
    selectedObjects: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
    parentObjects: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST).optional(),
  })
  .loose();

/** Quick Sync config as sent inside `quicksync:execute` (`{ config }`). */
export const quickSyncConfigPayloadSchema = QuickSyncConfigSchema.extend({
  sourceOrgId: orgIdSchema,
  targetOrgId: orgIdSchema,
  selectedObjects: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST),
  parentObjects: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST).default([]),
}).loose();

export const quickSyncExecutePayloadSchema = z
  .object({
    config: quickSyncConfigPayloadSchema.optional(),
    // Legacy flat shape previously posted by the webview flow
    // (useQuickSyncFlow). The handler only reads `config`; the flat fields
    // stay accepted (and ignored) so old payloads are not rejected outright.
    sourceOrgId: orgIdSchema.optional(),
    targetOrgId: orgIdSchema.optional(),
    selectedObjects: z.array(sfApiNameSchema).min(1).max(MAX_OBJECTS_PER_REQUEST).optional(),
    parentObjects: z.array(sfApiNameSchema).max(MAX_OBJECTS_PER_REQUEST).optional(),
  })
  .loose();

// ── ai:* payload schemas ──────────────────────────────────────────────────
// Mirror what AIPage / useAIFeatures / BridgeProvider / Forge's AI tab post.

/** Bounded free-text prompt sent to the AI provider. */
const aiPromptSchema = z.string().min(1).max(50_000);

export const aiChatPayloadSchema = z.object({
  conversationId: opaqueIdSchema,
  // Empty messages stay legal (the webview input guards them) — bound only.
  message: z.string().max(50_000),
});
export const aiConversationCreatePayloadSchema = z.object({
  title: z.string().min(1).max(300),
});
export const aiConversationIdPayloadSchema = z.object({ conversationId: opaqueIdSchema });
export const aiSaveKeyPayloadSchema = z.object({
  apiKey: z.string().min(1).max(500),
  errorResolution: z.boolean().optional(),
});
export const aiSettingsPayloadSchema = z.object({
  enabled: z.boolean().optional(),
  errorResolution: z.boolean().optional(),
});

export const aiAnomalyScanPayloadSchema = z.object({
  orgId: orgIdSchema,
  objectName: sfApiNameSchema,
  sampleSize: z.number().int().positive().max(10_000).optional(),
});

/**
 * Forge's AI tab: a description to draft from, or a query the user edited to
 * check again — one or the other. The query bound is the one Forge's own
 * config puts on `soqlQuery`.
 */
export const aiForgePlanPayloadSchema = z
  .object({
    orgId: orgIdSchema,
    prompt: z.string().trim().min(1).max(2_000).optional(),
    soql: z.string().trim().min(1).max(20_000).optional(),
  })
  .refine((p) => (p.prompt === undefined) !== (p.soql === undefined), {
    message: 'Send a prompt to draft from or a query to check, not both and not neither',
  });
export const aiGeneratePipelinePayloadSchema = z.object({
  description: aiPromptSchema,
  orgIds: z.array(orgIdSchema).max(50).optional(),
});
/** `ai:tool:cancel` — the Forge plan, pipeline or scenario draft request to stop, by its id. */
export const aiToolCancelPayloadSchema = z.object({ requestId: opaqueIdSchema });

/** The active values of one Case picklist, in the org's order. */
const casePicklistValuesSchema = z
  .array(z.string().min(1).max(SCENARIO_DRAFT_LIMITS.picklistValue))
  .max(SCENARIO_DRAFT_LIMITS.picklistValues);

/** A topic's or an action's label and description, as the agent catalog reads them. */
const agentLabelled = {
  label: z.string().max(SCENARIO_DRAFT_LIMITS.agentLabel).optional(),
  description: z.string().max(SCENARIO_DRAFT_LIMITS.agentDescription).optional(),
};

/**
 * `ai:scenario-draft` — a scenario to draft a pack from, or a draft to go on
 * with. The agent is read as plain objects, not strict ones: the page may
 * hand over the catalog's agent as it is, and its ids and variables are
 * dropped here, so they cannot reach a prompt.
 */
export const aiScenarioDraftPayloadSchema = z.object({
  text: z.string().trim().min(1).max(SCENARIO_DRAFT_LIMITS.text),
  language: scenarioPackSchema.shape.language,
  casePicklists: z
    .object({
      Status: casePicklistValuesSchema.optional(),
      Origin: casePicklistValuesSchema.optional(),
      Priority: casePicklistValuesSchema.optional(),
      Type: casePicklistValuesSchema.optional(),
    })
    .optional(),
  agent: z
    .object({
      topics: z
        .array(
          z.object({
            name: z.string().min(1).max(SCENARIO_DRAFT_LIMITS.agentName),
            ...agentLabelled,
            actions: z
              .array(
                z.object({
                  name: z.string().min(1).max(SCENARIO_DRAFT_LIMITS.agentName),
                  ...agentLabelled,
                }),
              )
              .max(SCENARIO_DRAFT_LIMITS.agentActions),
          }),
        )
        .max(SCENARIO_DRAFT_LIMITS.agentTopics),
    })
    .optional(),
  draft: ScenarioPackDraftSchema.optional(),
  maskOnly: z.boolean().optional(),
});

// ── migration:* payload schemas ───────────────────────────────────────────
// Mirror the shared request contracts. The handler re-validates the path
// against traversal after parsing. `migration:pick-file` carries no payload.

export const migrationImportSfdmuPayloadSchema = z.object({
  filePath: z.string().min(1).max(2_000),
});
/**
 * `migration:save-sync-config` — the migration on screen and the name to save
 * it under. The configuration is only bounded here: the handler checks it
 * with `syncConfigPayloadSchema` and answers what it refuses by a code the
 * page words, where a refusal here would reach the page as a dropped request.
 */
export const migrationSaveSyncConfigPayloadSchema = z.object({
  name: z.string().max(200),
  config: z.record(z.string(), z.unknown()),
});

// ── execution:* payload schemas ───────────────────────────────────────────
// `execution:abort` is posted with `{ operationId }` by the Seed page, and was
// also posted as `{ executionId, objectName }` by the retry surface the
// webview no longer carries — both shapes stay accepted.

export const executionAbortPayloadSchema = z
  .object({
    operationId: opaqueIdSchema.optional(),
    executionId: opaqueIdSchema.optional(),
    objectName: z.string().min(1).max(200).optional(),
  })
  .loose();

// ── reports:* payload schemas ─────────────────────────────────────────────
// Mirror what ReportsContainer posts. Both payloads are optional: a request
// with none asks for the newest page, or for the latest lineage.

export const reportsAuditPayloadSchema = z
  .object({
    module: z.string().min(1).max(50).optional(),
    orgId: orgIdSchema.optional(),
    // The runs from then on: what Home counts over its last seven days.
    since: z.iso.datetime({ offset: true }).optional(),
    // The runs that wrote alone: what Home counts and lists under "Runs that wrote to".
    writesOnly: z.boolean().optional(),
    // Nothing past what the trail keeps is worth asking for.
    offset: z.number().int().min(0).max(AUDIT_TRAIL_LIMIT).optional(),
    limit: z.number().int().min(1).max(AUDIT_TRAIL_LIMIT).optional(),
  })
  .optional();
export const reportsLineagePayloadSchema = z
  .object({ operationId: opaqueIdSchema.optional() })
  .optional();
/** What SandForge left in the org, by its registry id; a recount's budget, as the command line's. */
export const reportsInventoryPayloadSchema = z.object({
  orgId: orgIdSchema,
  maxRequests: z.number().int().min(1).max(1_000).optional(),
});

// ── config:* payload schemas ──────────────────────────────────────────────
// Mirror what ConfigProfilePanel posts.

/** Config profile categories (mirrors ConfigCategory in ConfigProfileManager). */
export const configCategorySchema = z.enum([
  'syncMappings',
  'forgePlans',
  'pipelines',
  'anonymizationTemplates',
  'seedTemplates',
]);

export const configExportPayloadSchema = z.object({
  categories: z.array(configCategorySchema).min(1).max(50),
});
export const configImportPayloadSchema = z.object({
  json: z.string().min(1).max(5_000_000),
  overwrite: z.boolean(),
});
export const configValidatePayloadSchema = z.object({
  json: z.string().min(1).max(5_000_000),
});

// ── org:* payload schemas ─────────────────────────────────────────────────
// Mirror what OrgManagerPage posts. `authMethod` stays a bounded string (not
// an enum): the handler has an explicit default branch that warns on
// not-yet-supported methods — rejecting them here would lose that UX.

export const orgConnectPayloadSchema = z
  .object({
    // The webview sends '' for fresh connections (no org id yet).
    orgId: z.string().max(128),
    authMethod: z.string().min(1).max(50),
    alias: z.string().max(100).optional(),
    loginUrl: z.string().max(500).optional(),
    username: z.string().max(300).optional(),
    password: z.string().max(500).optional(),
    securityToken: z.string().max(100).optional(),
    clientId: z.string().max(256).optional(),
    jwtKeyFile: z.string().max(4096).optional(),
  })
  .loose();

/**
 * An alias the CLI is given: letters, digits, dots, dashes and underscores, as
 * `SfdxBridge.loginWeb` already requires. Empty means none.
 */
const cliAliasSchema = z
  .string()
  .trim()
  .max(100)
  .regex(/^[\w.-]*$/, 'an alias is letters, digits, dots, dashes and underscores')
  .optional();

/**
 * A Salesforce username, in the character set `refreshTokenViaCli` accepts:
 * an org signed in under any other could never have its session refreshed.
 */
const sfUsernameSchema = z
  .string()
  .trim()
  .min(1, 'the username is required')
  .max(80)
  .regex(/^[\w.@+-]+$/, 'a username is written like an email address');

/**
 * A consumer key (client id), in the character set the CLI accepts for one in
 * an SFDX authorization URL.
 */
const consumerKeySchema = z
  .string()
  .trim()
  .min(1, 'the consumer key is required')
  .max(256)
  .regex(
    /^[A-Za-z0-9._-]+={0,2}$/,
    'a consumer key is letters, digits, dots, dashes and underscores',
  );

/**
 * The private key's location, as a path: absolute, since the CLI would resolve
 * a relative one against the extension host's working directory, which the
 * user never chose.
 */
const keyFilePathSchema = z
  .string()
  .trim()
  .min(1, 'the private key file is required')
  .max(4096)
  // eslint-disable-next-line no-control-regex -- control characters are what this refuses
  .regex(/^[^\u0000-\u001f\u007f]+$/, 'the private key file path holds a control character')
  .refine((keyFile) => isAbsolute(keyFile), 'give the private key file as an absolute path');

/**
 * What a JWT bearer sign-in reads from `org:connect`. The key file is a path
 * for `sf org login jwt`; SandForge never opens it.
 */
export const orgJwtConnectPayloadSchema = z
  .object({
    alias: cliAliasSchema,
    loginUrl: z.string().max(500).optional(),
    username: sfUsernameSchema,
    clientId: consumerKeySchema,
    jwtKeyFile: keyFilePathSchema,
  })
  .loose();

/** What a device-flow sign-in reads from `org:connect`: the app and the login host. */
export const orgDeviceConnectPayloadSchema = z
  .object({
    alias: cliAliasSchema,
    loginUrl: z.string().max(500).optional(),
    clientId: consumerKeySchema,
  })
  .loose();

/** Stop the sign-in the `org:connect` request `requestId` is waiting on. */
export const orgConnectCancelPayloadSchema = z.object({ requestId: opaqueIdSchema });
export const orgDisconnectPayloadSchema = z.object({ orgId: orgIdSchema });
export const orgSelectPayloadSchema = z.object({ orgId: orgIdSchema });
/**
 * `org:open-in-browser`: an org id and nothing else. Strict, because the
 * address opened is the org's stored instance URL; a `url` sent by a page is
 * refused, never read.
 */
export const orgOpenInBrowserPayloadSchema = z.object({ orgId: orgIdSchema }).strict();
/** `org:assign-right`: the org whose user is asked whether it may assign permission sets. */
export const orgAssignRightPayloadSchema = z.object({ orgId: orgIdSchema }).strict();
/**
 * What the org edit dialog saves. The colour is one of the dialog's hex
 * swatches and each tag a trimmed word; the bounds keep a crafted payload from
 * bloating the registry every activation loads. `staging` marks a sandbox
 * Staging, which Production Guard reads; absent, the mark stays as stored.
 * Any other key — a safety tier included — is dropped, not stored.
 */
export const orgUpdatePayloadSchema = z.object({
  orgId: orgIdSchema,
  alias: z.string().trim().min(1).max(100),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  tags: z.array(z.string().trim().min(1).max(50)).max(20),
  staging: z.boolean().optional(),
});

// ── settings:* / onboarding / plugins / telemetry payload schemas ──────────
// Mirror what useSettingsPageData posts; plugins/telemetry/hint follow the
// shared request contracts (no current webview emitter).

export const settingsUpdatePayloadSchema = z.object({
  key: z.string().min(1).max(200),
  value: z.unknown(),
});
export const telemetryTogglePayloadSchema = z.object({ enabled: z.boolean() });

// ── i18n:* payload schemas ────────────────────────────────────────────────

/**
 * Locale bundle request (lazy i18n loading). The enum is the strict locale
 * whitelist — the handler joins `<lng>.json` onto the packaged locales
 * directory, so arbitrary/path-traversal codes must never parse.
 */
export const i18nLocalePayloadSchema = z.object({
  lng: z.enum(['en', 'fr', 'de', 'es', 'ja', 'pt-BR']),
});

// ── smart-action:* payload schemas ──────────────────────────────────────────
// Mirror what useSmartAction posts.

export const smartActionAnalyzePayloadSchema = z.object({
  targetOrgId: orgIdSchema,
  sourceOrgId: orgIdSchema.optional(),
});

/** What a panel's page says it shows (`panel:route`): its module, its route, an overlay open. */
export const panelRoutePayloadSchema = z.object({
  moduleId: z.string().min(1).max(64),
  route: z.string().min(1).max(64),
  overlay: z.boolean(),
});

/** Which panel's page asks for its shell again (`panel:reload`): its module. */
export const panelReloadPayloadSchema = z.object({
  moduleId: z.string().min(1).max(64),
});

// ── automation:* (pipeline / operation / marketplace) payload schemas ──────
// Mirror what useAutomationPageData / MonitorPage post.

/**
 * The longest step type a stored pipeline is read with: far past any type a
 * release has, short enough that a name made up is no burden in a log line.
 */
const MAX_STEP_TYPE_LENGTH = 80;

/**
 * A step's type as a pipeline holds it: one SandForge has, one it no longer
 * has — Script, Loop, Parallel — which a pipeline saved by an earlier release
 * can hold, or one this release does not have, which a later release or a
 * hand can write. Each reads, so the pipeline loads and the page shows the
 * step marked; the run refuses it before its first step, naming the step
 * (StepExecutor), and History records the refusal. A type nobody ever had was
 * refused at the door as an invalid payload, with nothing in History, and a
 * saved pipeline holding one was left out of its triggers in silence. A type
 * that is no text does not read.
 */
const storedStepTypeSchema = z.custom<PipelineStepType | RetiredPipelineStepType>(
  (value) =>
    isPipelineStepType(value) ||
    isRetiredPipelineStepType(value) ||
    (typeof value === 'string' && value.trim() !== '' && value.length <= MAX_STEP_TYPE_LENGTH),
  { message: 'Not a pipeline step type' },
);

export const pipelineRunPayloadSchema = z.object({
  pipeline: z
    .object({
      name: z.string().min(1).max(200),
      // A step saved without a config has none to read; it is read as empty.
      steps: z
        .array(
          z
            .object({
              type: storedStepTypeSchema,
              config: z.record(z.string(), z.unknown()).default({}),
            })
            .loose(),
        )
        .max(200),
      // A definition that carries no variables or no triggers — one written
      // by hand, drafted elsewhere, or saved before they existed — declares
      // none. Both were iterated as they came, so their absence failed the
      // run on `pipeline:error` with "pipeline.variables is not iterable".
      variables: z.array(z.record(z.string(), z.unknown())).max(200).default([]),
      triggers: z.array(z.record(z.string(), z.unknown())).max(50).default([]),
    })
    .loose(),
  variables: z.record(z.string(), z.string().max(2_000)).optional(),
  // A dry run: the steps that write say what they would do, and neither the
  // history nor the audit trail keeps the run.
  dryRun: z.boolean().optional(),
  // The steps that write over or delete a person agreed to, by id.
  confirmed: z.array(z.string().max(200)).max(200).optional(),
});
/**
 * Who starts a pipeline whose schedule was handed over at an export: cron,
 * Task Scheduler or GitHub Actions, since when, from which file — its name
 * alone, a path would carry the account's home folder — and the digest of
 * the file then exported.
 */
export const pipelineRunsOutsideSchema = z.strictObject({
  since: z.iso.datetime({ offset: true }),
  runner: z.enum(['cron', 'taskScheduler', 'githubActions']),
  file: z
    .string()
    .min(1)
    .max(255)
    .refine((name) => !/[\\/]/.test(name), "The file's name, without its folder"),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/, 'Not a digest: sha256: and 64 hex digits'),
});
/**
 * A pipeline `pipeline:save` stored, read back to be started by a trigger: the
 * definition a run from the page is read as, and the id it was saved under.
 * The save keeps whatever the page sent, so what comes back is read again.
 */
export const savedPipelineSchema = pipelineRunPayloadSchema.shape.pipeline.extend({
  id: z.string().min(1).max(200),
  runsOutside: pipelineRunsOutsideSchema.optional(),
});
/** `pipeline:export` — the saved pipeline to export, by the id it was saved under. */
export const pipelineExportPayloadSchema = z.object({
  pipelineId: opaqueIdSchema,
  savedAs: z
    .string()
    .min(1)
    .max(255)
    .refine((name) => !/[/\\\p{Cc}\u2028\u2029]/u.test(name), 'savedAs must be a file name')
    .optional(),
});
export const pipelineSavePayloadSchema = z.object({
  // Empty id stays legal: the handler falls back to crypto.randomUUID().
  id: z.string().max(200),
  config: z.record(z.string(), z.unknown()),
});
/** `pipeline:delete` — the id a saved pipeline was saved under. */
export const pipelineDeletePayloadSchema = z.object({ id: opaqueIdSchema });
/** `pipeline:approval` — the page's answer to an Approval step of the run it started. */
export const pipelineApprovalPayloadSchema = z.object({
  operationId: opaqueIdSchema,
  stepId: opaqueIdSchema,
  decision: z.enum(['approved', 'rejected']),
});

/**
 * The longest an org's alias or username may be typed to confirm a Rewind
 * step: past a username's 80 characters, with room for an alias.
 */
const MAX_TYPED_CONFIRMATION_LENGTH = 255;

/**
 * A Rewind step of a saved pipeline, by the ids it was saved with: a
 * confirmation is kept for a step that was saved, so neither id is empty, as
 * a pipeline not saved yet would have it.
 */
const savedRewindStepShape = { pipelineId: opaqueIdSchema, stepId: opaqueIdSchema };

/** `pipeline:rewind-steps` — the Rewind steps of a saved pipeline. */
export const pipelineRewindStepsPayloadSchema = z.object({ pipelineId: opaqueIdSchema });
/**
 * `pipeline:rewind-grant` — what the person typed to confirm a Rewind step,
 * as typed: compared with the org's alias character for character, so it is
 * neither trimmed nor folded to one case here.
 */
export const pipelineRewindGrantPayloadSchema = z.object({
  ...savedRewindStepShape,
  typed: z.string().min(1).max(MAX_TYPED_CONFIRMATION_LENGTH),
});
/** `pipeline:rewind-revoke` — the Rewind step whose confirmation is taken back. */
export const pipelineRewindRevokePayloadSchema = z.object(savedRewindStepShape);
export const marketplaceListPayloadSchema = z
  .object({
    category: z.string().max(100).optional(),
    query: z.string().max(500).optional(),
  })
  .loose()
  .optional();
export const marketplaceInstallPayloadSchema = z.object({ templateId: opaqueIdSchema });

/** The first issues a payload failed on, each with where it is: the page words them. */
export function payloadIssueList(error: z.ZodError): SchemaIssue[] {
  return error.issues
    .slice(0, 3)
    .map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }));
}

/** The same on one line, for the log: `steps.0.type: Not a pipeline step type`. */
export function payloadIssues(error: z.ZodError): string {
  return payloadIssueList(error)
    .map(({ path, message }) => `${path || '(root)'}: ${message}`)
    .join('; ');
}

/**
 * The rules of a payload refused for their patterns and nothing else, which
 * the page says in its language from them: the refusal came in English, under
 * the code of a payload no page should send. Undefined for any other refusal.
 */
function unreadablePatternsOf(error: z.ZodError): unknown[] | undefined {
  const rules = error.issues.map((issue) =>
    issue.code === 'custom' ? (issue.params?.['unreadablePatterns'] as unknown[]) : undefined,
  );
  return rules.every((found) => found !== undefined) ? rules.flat() : undefined;
}

/**
 * Validate a webview message payload against a zod schema. Returns parsed
 * data on success; on failure, posts a handler error and returns null so
 * the caller can early-return. Defense-in-depth against compromised webview.
 *
 * @param schema - Zod schema describing the expected payload.
 * @param msg - The request whose payload is validated (its origin, if it fails).
 * @param responseType - Error message type to post back on failure.
 * @param deps - Handler dependencies (log, broker, nextId).
 * @param refusedAs - How the message says the refusal, when the first issues do
 *   not say it as it should be. The page words the issues, sent beside it.
 */
export function validatePayload<T>(
  schema: z.ZodType<T>,
  msg: InboundRequest & { readonly payload?: unknown },
  responseType: string,
  deps: Pick<HandlerDeps, 'log' | 'broker' | 'nextId'>,
  refusedAs?: (error: z.ZodError) => string,
): T | null {
  const result = schema.safeParse(msg.payload);
  if (!result.success) {
    const summary = (refusedAs ?? payloadIssues)(result.error);
    const rules = unreadablePatternsOf(result.error);
    sendHandlerError(
      deps,
      msg.type,
      responseType,
      msg,
      new Error(`Invalid payload — ${summary}`),
      rules
        ? { code: TRANSFORM_RULE_BAD_PATTERN, extraPayload: { rules } }
        : { code: 'INVALID_PAYLOAD', extraPayload: { issues: payloadIssueList(result.error) } },
    );
    return null;
  }
  return result.data;
}
