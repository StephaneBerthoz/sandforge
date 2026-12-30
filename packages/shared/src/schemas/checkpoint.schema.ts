import * as z from 'zod';
import { orgFieldClassificationSchema } from './forge.schema.js';

/**
 * Zod schemas of a checkpoint's file and of the ids and names the
 * `checkpoint:*` messages carry.
 *
 * `checkpoint.json` is parsed with {@link orgCheckpointSchema} on every read,
 * and a file it refuses is listed as damaged, never used: the rewind plans its
 * deletions from what the file says the snapshot holds. Its inferred type is
 * `OrgCheckpoint` (`types/checkpoint.types.ts`), pinned by the types' test.
 *
 * The three ids name folders on this machine — `<checkpointId>/`,
 * `previews/<previewId>/`, `rewinds/<rewindId>/` — so each is one fixed shape
 * of lowercase letters, digits and dashes: a separator, a dot or a drive
 * letter in an id from a message or a file never reaches a path.
 */

/** `<prefix>-YYYYMMDD-HHMMSS-xxxx`: the shape of every id a checkpoint's folders are named by. */
function folderIdSchema(prefix: 'ck' | 'pv' | 'rw') {
  return z
    .string()
    .regex(
      new RegExp(`^${prefix}-\\d{8}-\\d{6}-[a-z0-9]{4}$`),
      `Expected an id shaped ${prefix}-YYYYMMDD-HHMMSS-xxxx`,
    );
}

/** A checkpoint's id: `ck-20261022-140512-a1b2`. */
export const checkpointIdSchema = folderIdSchema('ck');

/** A preview's id: `pv-20261022-141030-c3d4`. */
export const previewIdSchema = folderIdSchema('pv');

/** A rewind's id, which its journal's folder is named by: `rw-20261022-141102-e5f6`. */
export const rewindIdSchema = folderIdSchema('rw');

/** An Organization Id, 15 or 18 characters: the folder an org's checkpoints are filed in. */
export const checkpointOrganizationIdSchema = z
  .string()
  .regex(/^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/, 'Not an Organization Id');

/** A User Id, 15 or 18 characters. */
const userIdSchema = z.string().regex(/^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/, 'Not a User Id');

/** An object's or a field's API name, namespaced ones included. */
const apiNameSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Not a Salesforce API name')
  .max(80);

/**
 * A field named with its object, `Case.Last_Touched__c`: how the fields a
 * checkpoint does not compare are named, by its file and by the messages that
 * change them.
 */
export const checkpointFieldKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/, 'Expected an Object.Field name')
  .max(161);

/**
 * The fields a checkpoint does not compare, each named once: the list its file
 * holds, and the one a message replaces it with.
 */
export const checkpointIgnoredFieldsSchema = z
  .array(checkpointFieldKeySchema)
  .max(1000)
  .refine((fields) => new Set(fields).size === fields.length, 'A field is listed twice');

/**
 * What a checkpoint is called. A line of text: a control character — a line
 * break among them — would split the line the command line lists it on.
 */
export const checkpointNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((name) => !/\p{Cc}/u.test(name), 'A checkpoint name is one line of text');

/** An instant, ISO 8601 with its zone: what `getServerTimestamp` answers, and `toISOString()`. */
const instantSchema = z.iso.datetime({ offset: true });

const countSchema = z.number().int().nonnegative();

/** A sha256, hex. */
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, 'Expected a sha256, hex');

/** A SandForge version as its package names it: `1.70.0`, a pre-release tag allowed. */
const sandforgeVersionSchema = z
  .string()
  .regex(/^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/, 'Not a SandForge version');

export const checkpointOrgTierSchema = z.enum(['sandbox', 'scratch', 'developer']);
export const checkpointScopeModeSchema = z.enum(['everything', 'picked']);
export const checkpointReadModeSchema = z.enum(['query', 'scanAllLive']);
export const checkpointLeftOutFieldReasonSchema = z.enum([
  'fls',
  'encrypted',
  'base64',
  'compound',
]);
export const checkpointLeftOutCodeSchema = z.enum([
  'excludedByUser',
  'notFound',
  'chatter',
  'history',
  'sharing',
  'changeEvent',
  'unsupportedKind',
  'customSetting',
  'notCustomSetting',
  'files',
  'heldWithFiles',
  'setup',
  'platformCreated',
  'metadata',
  'notWritable',
  'notDescribed',
  'noSystemModstamp',
  'noRecycleBin',
  'unreadable',
  'pastTheLimit',
  'noViewAll',
  'noModifyAll',
  'activities',
  'catalog',
  'filesNotProven',
  'settingNotProven',
  'parentNotSeen',
]);
/**
 * What a run's file keeps of a note of the checkpoint taken before it, beside
 * its object and its reason (`RunCheckpointObjectNote`): the code a page says
 * it by, and what the code names. Each optional: a file written before notes
 * had codes has none.
 */
export const runCheckpointNoteCodeFields = {
  code: z
    .enum([
      'createdByAutomation',
      'files',
      'attachments',
      'heldUnasked',
      ...checkpointLeftOutCodeSchema.options,
    ])
    .optional(),
  detail: z.string().max(500).optional(),
  records: z.number().int().nonnegative().optional(),
  limit: z.number().int().nonnegative().optional(),
  creators: z
    .array(
      z.object({
        kind: z.enum(['flow', 'process', 'workflowRule', 'trigger']),
        name: z.string().max(500),
        objectApiName: z.string().max(255),
        write: z.enum(['insert', 'update', 'delete', 'undelete']),
      }),
    )
    .max(10)
    .optional(),
  moreCreators: z.number().int().nonnegative().optional(),
};
export const checkpointStatusSchema = z.enum(['taking', 'ready', 'failed']);
export const checkpointCustomSettingKindSchema = z.enum(['hierarchy', 'list']);
export const checkpointObjectAccessSchema = z.enum(['org', 'object', 'parent']);

const checkpointObjectSchema = z.object({
  objectApiName: apiNameSchema,
  records: countSchema,
  inBin: countSchema,
  readOrder: countSchema,
  readMode: checkpointReadModeSchema,
  undeletable: z.boolean(),
  cascadeParents: z.array(apiNameSchema).max(1000),
  // Absent from a checkpoint taken before they were kept.
  restrictParents: z.array(apiNameSchema).max(1000).optional(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/, 'Expected a sha256, hex'),
  fields: z.array(apiNameSchema).max(5000),
  leftOutFields: z
    .array(
      z.object({
        field: apiNameSchema,
        reason: checkpointLeftOutFieldReasonSchema,
        // Of an encrypted field, when the org would not say whether the user views it.
        unread: z.string().optional(),
      }),
    )
    .max(5000),
  // Absent for any object but a custom setting held by name, and from a
  // checkpoint taken before custom settings could be held.
  customSetting: checkpointCustomSettingKindSchema.optional(),
  // Absent from a checkpoint taken before 1.70, whose user had View All Data
  // and Modify All Data.
  access: checkpointObjectAccessSchema.optional(),
});

/**
 * What a checkpoint holds of the org's files beside its objects, in its
 * folder's `files/`: how many files and links, and the objects whose links
 * were read by lists of ids. A file held is one a link ties to a record of
 * the checkpoint, or one its snapshot holds: never more anchored than held.
 */
const checkpointFilesSchema = z
  .object({
    documents: countSchema,
    links: countSchema,
    anchored: countSchema,
    readByIds: z.array(apiNameSchema).min(1).max(10_000).optional(),
  })
  .refine((files) => files.anchored <= files.documents, {
    path: ['anchored'],
    message: 'More files anchored than held',
  });

/**
 * Where a checkpoint taken before a run comes from: `CheckpointBeforeRun`
 * (`types/checkpoint.types.ts`), pinned by the types' test. What a later
 * version adds to it is dropped, never refused: the checkpoint stays usable.
 */
export const checkpointBeforeRunSchema = z.object({
  module: z.enum(['forge', 'sync', 'seed', 'autopilot', 'frozen', 'empty', 'replay']),
  operationId: z.string().min(1).max(200),
  tool: z.enum(['panel', 'cli']),
});

// ─── What a checkpoint keeps to be replayed in another org (replay.json.gz) ──

/** A Salesforce id of 15 or 18 characters that begins with `prefix`: what a file that travels may name. */
function recordIdOf(prefix: string, what: string) {
  return z
    .string()
    .regex(new RegExp(`^${prefix}[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$`), `Not ${what}`);
}

/** The parts of a replay annex: `CheckpointReplayAnnexPart`. */
export const checkpointReplayAnnexPartSchema = z.enum([
  'recordTypes',
  'users',
  'queues',
  'standardPricebook',
]);

/** A developer name, or a namespace: letters, digits and underscores, a letter first. */
const developerNameSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Not a developer name')
  .max(80);

/**
 * How the org classified the fields a checkpoint holds, read at its take:
 * `CheckpointReplayClassification`. Names and the org's own groups and level,
 * never a value.
 */
const checkpointReplayClassificationSchema = z.object({
  objects: z
    .array(
      z.object({
        objectApiName: apiNameSchema,
        fields: z
          .record(apiNameSchema, orgFieldClassificationSchema)
          .refine((fields) => Object.keys(fields).length <= 5_000, 'Too many classified fields'),
      }),
    )
    .max(10_000),
  refused: z
    .array(z.object({ objectApiName: apiNameSchema, message: z.string().min(1).max(2_000) }))
    .max(10_000),
});

/**
 * `replay.json.gz` once inflated: `CheckpointReplayAnnex`
 * (`types/checkpoint.types.ts`), pinned by the types' test. Every id is
 * checked for its kind, as a file another machine exported may name any:
 * a replay reads the other org by them.
 */
export const checkpointReplayAnnexSchema = z.object({
  version: z.literal(1),
  organizationId: checkpointOrganizationIdSchema,
  recordTypes: z
    .array(
      z.object({
        id: recordIdOf('012', 'a record type Id'),
        sobjectType: apiNameSchema,
        developerName: developerNameSchema,
        namespacePrefix: developerNameSchema.max(15).optional(),
        name: z.string().min(1).max(255),
        isActive: z.boolean(),
        isPersonType: z.boolean().optional(),
      }),
    )
    .max(100_000),
  users: z
    .array(
      z.object({
        id: userIdSchema,
        username: z.string().min(1).max(255),
        name: z.string().max(255),
        isActive: z.boolean(),
        userType: z.string().min(1).max(80),
      }),
    )
    .max(1_000_000),
  queues: z
    .array(
      z.object({
        id: recordIdOf('00G', 'a queue Id'),
        developerName: developerNameSchema,
        name: z.string().max(255),
        sobjectTypes: z.array(apiNameSchema).max(10_000),
      }),
    )
    .max(100_000),
  standardPricebookId: recordIdOf('01s', 'a price book Id').optional(),
  unread: z
    .array(z.object({ part: checkpointReplayAnnexPartSchema, reason: z.string().min(1).max(500) }))
    .max(4),
  // Absent from an annex written before 1.87, and from a take of an org that
  // holds no real data: SandForge 1.86 drops it, and reads the annex all the same.
  classification: checkpointReplayClassificationSchema.optional(),
});

/** What `checkpoint.json` counts of its replay annex: `CheckpointReplayAnnexSummary`. */
export const checkpointReplayAnnexSummarySchema = z.object({
  recordTypes: countSchema,
  users: countSchema,
  queues: countSchema,
  standardPricebook: z.boolean(),
  unread: z.array(checkpointReplayAnnexPartSchema).min(1).max(4).optional(),
});

/** `checkpoint.json`, version 1. */
export const orgCheckpointSchema = z
  .object({
    version: z.literal(1),
    checkpointId: checkpointIdSchema,
    name: checkpointNameSchema,
    org: z.object({
      organizationId: checkpointOrganizationIdSchema,
      alias: z.string().min(1).max(255).optional(),
      username: z.string().min(1).max(255),
      instanceUrl: z.url(),
      isSandbox: z.boolean(),
      organizationType: z.string().min(1).max(120),
      tier: checkpointOrgTierSchema,
      scratchExpiresAt: z.union([z.iso.date(), instantSchema]).optional(),
      // Absent from a checkpoint taken before 1.81, which SandForge 1.80
      // reads all the same, dropping both.
      dataStorageMaxMB: countSchema.optional(),
      staging: z.literal(true).optional(),
    }),
    takenBy: z.object({
      userId: userIdSchema,
      automatedProcessUserId: userIdSchema.optional(),
      viewAllData: z.boolean(),
      modifyAllData: z.boolean(),
      // Absent from a checkpoint taken before files were held.
      queryAllFiles: z.boolean().optional(),
    }),
    readFrom: instantSchema,
    takenAt: instantSchema,
    scope: z.object({
      mode: checkpointScopeModeSchema,
      leftOut: z
        .array(
          z.object({
            objectApiName: apiNameSchema,
            // Absent from a checkpoint taken before reasons had codes.
            code: checkpointLeftOutCodeSchema.optional(),
            reason: z.string().min(1).max(500),
            detail: z.string().max(500).optional(),
            records: countSchema.optional(),
            limit: countSchema.optional(),
          }),
        )
        .max(10_000),
    }),
    objects: z
      .array(checkpointObjectSchema)
      .max(10_000)
      .refine(
        (objects) => new Set(objects.map((object) => object.objectApiName)).size === objects.length,
        'An object is in the checkpoint twice',
      ),
    ignoredFields: checkpointIgnoredFieldsSchema,
    snapshotId: z.string().min(1).max(200),
    movedWhileTaken: z.object({ changed: countSchema, deleted: countSchema, created: countSchema }),
    bytes: countSchema,
    expiresAt: instantSchema.nullable(),
    status: checkpointStatusSchema,
    takenOn: z.object({ host: z.string().min(1).max(255), pid: countSchema }),
    lastRewind: z
      .object({
        rewindId: rewindIdSchema,
        endedAt: instantSchema.optional(),
        undoUntil: instantSchema.optional(),
        undoneAt: instantSchema.optional(),
      })
      .optional(),
    // Absent from a checkpoint taken before files were held, or whose scope
    // left them out: its rewind leaves files added since where they are.
    files: checkpointFilesSchema.optional(),
    // Set on a checkpoint imported from another machine's export alone.
    importedFrom: z
      .object({
        at: instantSchema,
        sandforgeVersion: sandforgeVersionSchema,
        sha256: sha256Schema,
      })
      .optional(),
    // Set on a checkpoint a run took of what it writes before its first
    // write; one taken by hand, or by an earlier version, has none.
    beforeRun: checkpointBeforeRunSchema.optional(),
    // Absent from a checkpoint taken before 1.81, and dropped by SandForge
    // 1.80, which reads the checkpoint all the same.
    replayAnnex: checkpointReplayAnnexSummarySchema.optional(),
  })
  // T1 follows every read of the take, and the rewind's deletions keep every
  // record created before it: a T1 before T0 would move that boundary back
  // past records the snapshot holds.
  .refine((checkpoint) => Date.parse(checkpoint.readFrom) <= Date.parse(checkpoint.takenAt), {
    path: ['takenAt'],
    message: 'A checkpoint ends after it begins',
  })
  // Without View All Data and Modify All Data, an object the file does not
  // say its user held whole would be read as one they did: a record they
  // could not see would then be deleted since, and brought back or made
  // again. `org` would say so of permissions the file says they lacked.
  .refine(
    ({ takenBy, objects }) =>
      (takenBy.viewAllData && takenBy.modifyAllData) ||
      objects.every((object) => object.access === 'object' || object.access === 'parent'),
    {
      path: ['objects'],
      message:
        'A checkpoint taken without View All Data and Modify All Data says, of each object, ' +
        'how its user held it whole',
    },
  );

// ─── A checkpoint as a file that leaves the machine (.sfcheckpoint) ──────────

/**
 * What a `.sfcheckpoint` file's first line says of the SandForge and the
 * formats that made it, read before the rest of the line: a file a newer
 * SandForge made is told as such, whatever else its line holds.
 */
export const checkpointArchiveVersionsSchema = z
  .object({
    format: z.literal('sandforge-checkpoint'),
    formatVersion: z.number().int().positive().max(1_000_000),
    checkpointFormat: z.number().int().positive().max(1_000_000),
    sandforgeVersion: sandforgeVersionSchema,
  })
  .loose();

/**
 * The first line of a `.sfcheckpoint` file, in the formats this SandForge
 * reads: `CheckpointArchiveHeader` (`types/checkpoint.types.ts`), pinned by
 * the types' test.
 */
export const checkpointArchiveHeaderSchema = z.object({
  format: z.literal('sandforge-checkpoint'),
  formatVersion: z.union([z.literal(1), z.literal(2)]),
  checkpointFormat: z.literal(1),
  sandforgeVersion: sandforgeVersionSchema,
  organizationId: checkpointOrganizationIdSchema,
  orgTier: checkpointOrgTierSchema,
  dataStorageMaxMB: countSchema.optional(),
  staging: z.literal(true).optional(),
  checkpointId: checkpointIdSchema,
  takenAt: instantSchema,
  records: countSchema,
  objects: countSchema,
  files: countSchema,
  bytes: countSchema,
  cipher: z.literal('aes-256-gcm'),
  kdf: z.literal('hkdf-sha256'),
  salt: z.string().regex(/^[0-9a-f]{64}$/, 'Expected 32 bytes, hex'),
  noncePrefix: z.string().regex(/^[0-9a-f]{16}$/, 'Expected 8 bytes, hex'),
  keyCheck: z.string().regex(/^[0-9a-f]{32}$/, 'Expected 16 bytes, hex'),
  chunkBytes: z
    .number()
    .int()
    .min(4096)
    .max(16 * 1024 * 1024),
});

// ─── A replay into another org ───────────────────────────────────────────────

/**
 * The most objects a replay takes, and so the most a list names of those
 * accepted without their classification (`acceptUnreadClassification`),
 * whichever way it is given: a refusal names each object the run holds, and
 * its list, given back, is taken whole.
 */
export const REPLAY_MAX_OBJECTS = 10_000;

/**
 * What a replay is asked, from a page or a command line:
 * `CheckpointReplayChoices` (`types/checkpoint.types.ts`), pinned by the
 * types' test. Strict: a choice this SandForge does not know is refused, not
 * dropped, as a replay that ignored one would do other than asked.
 */
export const checkpointReplayChoicesSchema = z.strictObject({
  owners: z.enum(['same', 'me']),
  ownerMap: z
    .record(userIdSchema, userIdSchema)
    .refine((map) => Object.keys(map).length <= 10_000, 'Too many users mapped')
    .optional(),
  customSettings: z.boolean(),
  mask: z.boolean(),
  contactPoints: z.enum(['neutralized', 'kept']),
  objects: z.array(apiNameSchema).max(REPLAY_MAX_OBJECTS),
  excluded: z.array(apiNameSchema).max(REPLAY_MAX_OBJECTS),
  link: z
    .array(
      z.strictObject({
        objectApiName: apiNameSchema,
        fields: z.array(apiNameSchema).min(1).max(10),
      }),
    )
    .max(100)
    .refine(
      (links) => new Set(links.map((link) => link.objectApiName)).size === links.length,
      'An object is linked twice',
    ),
  noRealData: z.literal(true).optional(),
  anonymizationMode: z.enum(['standard', 'everything']).optional(),
});

// ─── The rewinds of an org (<store>/<org>/rewinds.ndjson) ────────────────────

/** How a rewind or an undo ended: `RewindStatus`. */
export const rewindStatusSchema = z.enum([
  'success',
  'partial',
  'failure',
  'unstable',
  'cancelled',
]);

const rewindTotalsSchema = z.object({
  deleted: countSchema,
  restored: countSchema,
  undeleted: countSchema,
  recreated: countSchema,
});

/** A year either way: past it, one of the two clocks was not telling the time. */
const MAX_ORG_AHEAD_MS = 366 * 86_400_000;

/** A rewind that wrote, as its line says it ended: `CheckpointRewindEnded`. */
export const checkpointRewindEndedSchema = z.object({
  kind: z.literal('rewind'),
  rewindId: rewindIdSchema,
  checkpointId: checkpointIdSchema,
  checkpointName: checkpointNameSchema,
  organizationId: checkpointOrganizationIdSchema,
  mode: checkpointScopeModeSchema,
  objects: z.array(apiNameSchema).max(10_000),
  limitedTo: z.array(apiNameSchema).min(1).max(10_000).optional(),
  readFrom: instantSchema,
  takenAt: instantSchema,
  startedAt: instantSchema,
  endedAt: instantSchema,
  orgAheadMs: z.number().int().min(-MAX_ORG_AHEAD_MS).max(MAX_ORG_AHEAD_MS).optional(),
  status: rewindStatusSchema,
  stillDiffers: z.boolean().optional(),
  totals: rewindTotalsSchema,
});

/** The undo of a rewind that went through, as its line says it: `CheckpointRewindUndone`. */
export const checkpointRewindUndoneSchema = z.object({
  kind: z.literal('undo'),
  rewindId: rewindIdSchema,
  checkpointId: checkpointIdSchema,
  organizationId: checkpointOrganizationIdSchema,
  status: z.enum(['success', 'partial', 'unstable']),
  undoneAt: instantSchema,
});

/**
 * A line of an org's rewind ledger: `CheckpointRewindRecord`
 * (`types/checkpoint.types.ts`), pinned by its test. A key it does not know
 * is dropped, so a line a later SandForge wrote is read for what this one
 * knows of it; and the ledger writes what this schema parsed, so no other key
 * — a record's id, a value — ever reaches the file.
 */
export const checkpointRewindRecordSchema = z.discriminatedUnion('kind', [
  checkpointRewindEndedSchema,
  checkpointRewindUndoneSchema,
]);
