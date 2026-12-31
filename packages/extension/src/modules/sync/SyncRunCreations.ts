/**
 * What each Sync run created in its target, kept as the run writes it, so the
 * run can be taken back: the records it inserted, or upserted where the target
 * held none, and the files it created. A record it updated was the target's
 * before, and a version added to an earlier copy of a file is the copy's: no
 * removal is theirs to take. A record it wrote over — an update, an upsert
 * that matched — is named too, with the backup its values from before went to
 * (`syncOverwrites`): its removal gives them back.
 *
 * Kept in the extension's storage directory, one file per run under
 * `sync-runs/`, never in globalState, which VS Code writes whole on every
 * change. The run's file is appended to as soon as the ids are known — a line
 * names the run, then a line per write of an object or file, then a line once
 * the run ends — so a window that closes under the run leaves what it created
 * so far removable, and a line cut short by it is left out when the file is
 * read. Ids and dates alone: never a value of a record. What tells the rows
 * of a call that never answered is kept beside it (`.prints.json`), a keyed
 * print of each, until the call is settled (`core/common/callPrints.ts`).
 *
 * What the removals of a run did, and what they left on its records for the
 * next one, is kept beside its file (`.removal.json`), written whole.
 *
 * The files are bounded on bytes: past {@link SYNC_RUNS_MAX_BYTES} the runs
 * removed with nothing left go first, oldest first; past
 * {@link SYNC_RUNS_HARD_MAX_BYTES}, the oldest runs whatever they hold. The run
 * being written is never one of them.
 */

import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import * as z from 'zod';
import type {
  ForgeLastModified,
  ForgeRemovalSpan,
  ForgeUndoMark,
  ForgeUpdateSent,
  RunCheckpointTaken,
  SyncExecutionResult,
  SyncObjectConfig,
} from '@sandforge/shared';
import {
  SEED_RELATION_LIMITS,
  checkpointIdSchema,
  forgeRemovalPlanLeft,
  runCheckpointNoteCodeFields,
  syncMatchKeyOf,
} from '@sandforge/shared';
import {
  OWNER_ONLY_DIR_MODE,
  OWNER_ONLY_FILE_MODE,
  makeOwnerOnlyDir,
  shutOwnerOnly,
} from '../../core/storage/ownerOnlyFiles.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { sayUnknownLine, sayUnread, unreadWords } from '../../core/storage/unreadKept.js';
import {
  CALL_PRINTS,
  CALL_PRINTS_SUFFIX,
  CallPrintsOfRun,
  readCallPrints,
  type WithCallPrints,
} from '../../core/common/callPrints.js';
import type { PrintedRow } from '../../core/common/rowPrints.js';
import { ChangedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { lastModifiedSchema, removalCountSchema } from '../forge/changedWhileWriting.js';
import { MADE_KEPT_PER_OBJECT } from '../forge/sweepTies.js';
import type { ClockReading, ReadClock } from './clockReadings.js';
import type { FieldsNotAsRead } from './notAsRead.js';
import { broughtBackWith, type WentAlong } from './broughtAlong.js';
import { logger } from '../../logger.js';
import { SyncIdMap, type SyncLinkPair } from './SyncIdMap.js';
import {
  idsBesideNames,
  organizationIdOfRun,
  sameOrg,
  type OrgNamed,
  type RunOrgs,
} from './runOrganization.js';
import { WritingTimes, type WritingPause } from './writingTimes.js';
import { UnansweredCalls, type UnansweredCall } from './unansweredCalls.js';
import { CallsOut, type CallingRun } from './callsOut.js';
import { UpsertsSent } from './callsWritingOver.js';
import { THIS_HOST, type RunWriterHost } from './runWriter.js';
import {
  RunFileLineError,
  runFileStoppedWords,
  type CallLine,
} from '../../core/engine/callLines.js';

/** The directory, under the extension's storage, that the runs' files go in. */
export const SYNC_RUNS_DIR = 'sync-runs';

/**
 * The most the runs' files take, in bytes, before the runs removed with
 * nothing left go: about 200 000 record ids.
 */
export const SYNC_RUNS_MAX_BYTES = 4 * 1024 * 1024;

/** The most they take before the oldest runs go, whatever they hold. */
export const SYNC_RUNS_HARD_MAX_BYTES = 64 * 1024 * 1024;

/**
 * What a run of objects named on the command line keeps as its configuration
 * in its file: no saved configuration was, and none is told of its removal.
 */
export const LINE_RUN = 'sandforge-sync';

/** What the file of an Autopilot copy, kept as a Sync run's, says ran it where that one names its configuration. */
export const AUTOPILOT_RUN = 'sandforge-autopilot';

/**
 * The saved configuration a run was of, whose next delta run its removal
 * tells of what it deleted. None for objects named on the command line, nor
 * for an Autopilot copy, which has neither configuration, store nor delta.
 */
export function savedConfigurationOf({ configId }: { configId: string }): string | undefined {
  return configId === LINE_RUN || configId === AUTOPILOT_RUN ? undefined : configId;
}

/** The objects a run's files are kept under: removed before any record they hang on. */
export const SYNC_FILE_OBJECTS: readonly string[] = ['ContentDocument', 'Attachment'];

/**
 * What a scenario's seed keeps beside its run's file, named after the run:
 * the ids of the open cases its agent's tests are about
 * (`scenarioRunSidecar`). Forgotten with the run, or it would name cases a
 * removal no longer leads back to, and outlive every bound on the folder.
 */
export const SCENARIO_COMPANION_SUFFIX = '.scenario.json';

/** A file of the runs' directory. */
export interface SyncRunFileEntry {
  name: string;
  /** Its size, in bytes. */
  size: number;
}

/** File-system operations the store needs, injected so it stays testable. */
export interface SyncRunCreationsDeps {
  /** Directory the extension owns for persistent data (globalStorageUri). */
  storagePath: string;
  /**
   * The directory under it the runs' files go in: {@link SYNC_RUNS_DIR}
   * unless another module keeps its runs the same way (`SeedRunCreations`).
   */
  runsDir?: string;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
  /** Add to the end of a file, creating it when it is not there. */
  appendFile: (filePath: string, content: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  mkdir: (dirPath: string) => Promise<void>;
  rm: (filePath: string) => Promise<void>;
  /** The files directly in a directory, with their sizes; none when it is not there. */
  listFiles: (dirPath: string) => Promise<SyncRunFileEntry[]>;
  /** The soft bound; {@link SYNC_RUNS_MAX_BYTES} unless a test sets another. */
  maxBytes?: number;
  /** The hard bound; {@link SYNC_RUNS_HARD_MAX_BYTES} unless a test sets another. */
  hardMaxBytes?: number;
  /** The process a run's file names as writing it: this one unless a test sets another. */
  host?: RunWriterHost;
  /**
   * Told of a run the hard bound dropped though its removal had not taken it
   * all back: its records are still in its org, and nothing here names them
   * any more.
   */
  onDropped?: (run: SyncRunKept) => void;
  /**
   * Told of a run the soft bound is about to drop, its removals having left
   * nothing of it, before its file goes: a run named by another history too
   * reads there, once its file is gone, as one nothing was ever kept of.
   */
  onSettled?: (run: SyncRunKept) => Promise<void> | void;
  /**
   * The folder every run recorded here keeps its saved configuration in, as
   * an absolute path, when they all keep it in one: a pipeline's runs from
   * the command line, in its store. Named in the head of each
   * (`SyncRunHead.configStore`).
   */
  configStore?: string;
  /**
   * Notes the calls of a run while they are out, for the rewind of a
   * checkpoint that would read the org too early ({@link CallsOut}). Absent,
   * they are in the run's file alone.
   */
  callsOut?: (run: CallingRun) => CallsOut;
}

/**
 * The store over Node's file system, under the extension's storage directory,
 * or the directory the command line is told.
 *
 * The runs' folders and every file in them are their owner's alone, where
 * the platform keeps such modes (`ownerOnlyFiles`): they name the records
 * each run created and the org it wrote them to. A folder an earlier version
 * left open is shut as its runs are listed or written to. The folder a run's
 * file the command line is handed sits in (`runsDir` empty) is the user's,
 * and is never shut: only the files written there are their owner's alone.
 *
 * @param onDropped - See {@link SyncRunCreationsDeps.onDropped}.
 * @param more - The bounds of the runs' files, and who is told of a run dropped with nothing left.
 * @param configStore - See {@link SyncRunCreationsDeps.configStore}.
 */
export function nodeSyncRunCreations(
  storagePath: string,
  runsDir?: string,
  onDropped?: (run: SyncRunKept) => void,
  configStore?: string,
  more: Pick<SyncRunCreationsDeps, 'maxBytes' | 'hardMaxBytes' | 'onSettled'> = {},
): SyncRunCreations {
  const ownFolder = (dirPath: string): boolean =>
    path.resolve(dirPath) !== path.resolve(storagePath);
  return new SyncRunCreations({
    storagePath,
    ...(runsDir !== undefined ? { runsDir } : {}),
    ...(onDropped ? { onDropped } : {}),
    ...(configStore !== undefined ? { configStore } : {}),
    ...more,
    callsOut: (run) => new CallsOut(run, { log: (line) => logger.warn(line) }),
    readFile: (filePath) => readFile(filePath, 'utf8'),
    writeFile: (filePath, content) =>
      writeFile(filePath, content, { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE }),
    appendFile: (filePath, content) =>
      appendFile(filePath, content, { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE }),
    rename: (from, to) => rename(from, to),
    mkdir: async (dirPath) => {
      if (ownFolder(dirPath)) await makeOwnerOnlyDir(dirPath);
      else await mkdir(dirPath, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
    },
    rm: (filePath) => rm(filePath, { force: true }),
    listFiles: async (dirPath) => {
      let names: string[];
      try {
        names = await readdir(dirPath);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
      if (ownFolder(dirPath)) await shutOwnerOnly(dirPath, OWNER_ONLY_DIR_MODE);
      const files: SyncRunFileEntry[] = [];
      for (const name of names) {
        // Removed between the listing and now, by another window's bound.
        const info = await stat(path.join(dirPath, name)).catch(() => undefined);
        if (info?.isFile()) files.push({ name, size: info.size });
      }
      return files;
    },
  });
}

/** The most ids one line of a run's file holds. */
export const IDS_PER_LINE = 50_000;

/** A Salesforce id, as every id kept is: they end up in deletes. */
const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);
const objectSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/);
const dateSchema = z.string().min(1).max(40);

/**
 * The longest name of a pipeline a run's file keeps: a recorder cuts a longer
 * one to it (`SeedRunCreations.recorder`), as the schema reads no more.
 */
export const PIPELINE_NAME_KEPT = 500;

/** The most lookups a run's first line names (`links`): a template declares a few. */
export const SEED_LINKS_KEPT = 500;

/** The most parents by id one lookup of a run's first line names: a relation's bound. */
export const SEED_LINK_IDS_KEPT = SEED_RELATION_LIMITS.maxExistingParents;

/** The first line of a run's file: the run, its configuration and its orgs. */
const headSchema = z.object({
  run: z.object({
    runId: z.string().min(1).max(200),
    configId: z.string().min(1).max(200),
    configName: z.string().max(500),
    sourceOrgId: z.string().min(1).max(200),
    /**
     * The source's own Organization id, when known: `sourceOrgId` is the alias
     * the command line was given, and an org has as many as one gives it
     * (`sameSourceOrg`). Absent from a file written before 1.96.0; one that
     * does not read is left out, never the run.
     */
    sourceOrganizationId: idSchema.optional().catch(undefined),
    /**
     * The org the run wrote to: the panel names it by the id it registers the
     * org under; the command line by its Organization id, as its summary
     * names it, the alias it was given beside it (`targetAlias`). A file of
     * the command line written before named the alias here, which its
     * `--remove` of a file that names no Organization id asks for again. Its
     * Organization id, where known, is `targetOrganizationId` too.
     */
    targetOrgId: z.string().min(1).max(200),
    /**
     * The alias the command line was given for the target (`sandforge sync`,
     * `sandforge seed`): what its saved configuration keeps its watermarks,
     * copied files and links under, between the orgs of the line
     * (`configTargetOf`). Absent from the panel's runs, and from a file
     * written before, whose `targetOrgId` is that alias.
     */
    targetAlias: z.string().min(1).max(200).optional(),
    /**
     * The folder a run of the command line kept its saved configuration in
     * (`sandforge sync --config-file … --store <dir>`, or the store of the
     * pipeline whose step ran it), as an absolute path: what its removal is given as `--store`, for the configuration to be
     * told what it took. `audit --left` named the run's removal without it,
     * and that line, run as it was, left the links of the records it deleted
     * in the store. Absent from a run of objects named on the line, from the
     * panel's runs, and from a file written before; one that does not read is
     * left out, never the line.
     */
    configStore: z.string().min(1).max(4096).optional().catch(undefined),
    startedAt: dateSchema,
    /**
     * Which of the Seed module's ways wrote the run, when not its generator:
     * a CSV import or a clone from another org (`SeedRunCreations`). A Sync
     * run names none.
     */
    origin: z.enum(['csv', 'clone']).optional(),
    /**
     * The pipeline whose step ran the run, by its name (`SeedRunCreations`):
     * a Seed step's run is kept, listed and taken back as the Seed page's
     * are. Absent for a run started from a page. Any name reads, an empty one
     * too, the recorder cutting a long one to {@link PIPELINE_NAME_KEPT}: a
     * run whose first line does not read cannot be taken back.
     */
    pipeline: z.object({ name: z.string().max(PIPELINE_NAME_KEPT) }).optional(),
    /**
     * Set for a session of the Sync page's Real-Time tab (`RealtimeHandler`),
     * kept as a run is from its first write to its stop, under no saved
     * configuration: its tab lists it and offers its removal, and the runs
     * that never ended do not. A Sync run names none.
     */
    realtime: z.literal(true).optional(),
    /**
     * The target's own Organization id: its removal by the command line is
     * refused from any other org, whatever org the alias names by then. The
     * panel's runs keep the one the org answers with beside the id it was
     * registered with; before 1.96.0, those of a pipeline alone kept one, and
     * it was the registered id.
     */
    targetOrganizationId: idSchema.optional(),
    /**
     * Set by every recorder that names, on the answer of a Bulk API job, the
     * job it answers (`createdSchema.job`). A file without it was written
     * before answers named their job: there, the answer of a call is the next
     * line of its object, whatever line that is.
     */
    answersNameJobs: z.literal(true).optional(),
    /**
     * Set by every recorder of a Sync run, which names the fields it wrote
     * otherwise than it read them (`notAsReadSchema`): an object no line names had
     * none. In a file without it, whether the run anonymized is not known.
     * Read by the verification of a Sync run alone.
     */
    namesNotAsRead: z.literal(true).optional(),
    /**
     * The process writing the run — a window's extension host, a command
     * line — and when it started (`runWriter`): a run with no end whose
     * process is alive is being written, in another window than its own too.
     * Absent from a file written before files named their process.
     */
    writer: z.object({ pid: z.number().int().positive(), hostStartedAt: dateSchema }).optional(),
    /**
     * The user the run writes as, by Salesforce id, when its recorder was
     * told it before the file began (a line of its own says it otherwise:
     * `runUserSchema`): what the sweep of its removal holds the records the
     * target's automation made to (`SweepInput.runUserId`). Read back from
     * the run's records otherwise — which a removal may have taken, and a
     * Sync run that only wrote over records no longer says once their values
     * are back. Absent from a file written before files named it.
     */
    runUserId: idSchema.optional(),
    /**
     * Per object, the field the run's writes of it matched on, when not its
     * id (`SyncObjectConfig.externalIdField`), by every Sync run from its
     * configuration as it began (`syncMatchFieldsOf`), none for an object it
     * matched by id: the field the run writes as read, its email addresses
     * and phone numbers included, which its verification does not count as
     * reachable. A run of objects named on the command line
     * (`--object Contact:Email_Key__c`) keeps no configuration that would
     * say it. Of an object matched on fields (`SyncObjectConfig.matchKey`),
     * each of them, in a list; one field stays a name, as every file written
     * before keys of fields says it. Absent from a file written before, and
     * from a Seed run's. A value that does not read is left out, never the run.
     */
    matchFields: z
      .record(objectSchema, z.union([objectSchema, z.array(objectSchema).min(1)]))
      .optional()
      .catch(undefined),
    /**
     * The lookups a Seed run fills, as its template declares them at its
     * start (`SeedRunStart.links`): what its verification checks each against,
     * with no source to read (`SeedRunVerifier`). Ids only for parents named
     * by id. A list that does not read is dropped, never the line: a run whose
     * first line does not read cannot be taken back. Absent from a Sync run,
     * and from a file written before.
     */
    links: z
      .array(
        z.object({
          objectApiName: objectSchema,
          field: objectSchema,
          parentObject: objectSchema,
          parents: z.enum(['run', 'org', 'ids']),
          ids: z.array(idSchema).max(SEED_LINK_IDS_KEPT).optional(),
          orObjects: z.array(objectSchema).optional(),
          mayBeEmpty: z.literal(true).optional(),
        }),
      )
      .max(SEED_LINKS_KEPT)
      .optional()
      .catch(undefined),
    /**
     * Set for a run told to keep the emails and phone numbers as read: a Seed
     * import or clone (`SeedRunStart.keepContactPoints`), what its verification
     * expects of them; a Sync run (`SyncConfig.keepContactPoints`), whose
     * copies an upsert may still be matched on by them (`earlierKeys`). Absent
     * otherwise, and from a Sync run's file written before 1.96.0.
     */
    keepContactPoints: z.literal(true).optional().catch(undefined),
  }),
});

/**
 * The field each object of a configuration matches its writes on, when not
 * its id: what a run's file keeps of them (`SyncRunHead.matchFields`) — its
 * External ID, or every field of its key of fields (`syncMatchKeyOf`), which
 * the run writes as read too. An object or a field whose name does not read
 * as one is left out.
 */
export function syncMatchFieldsOf(
  objects: ReadonlyArray<
    Pick<SyncObjectConfig, 'objectApiName' | 'externalIdField'> &
      Partial<Pick<SyncObjectConfig, 'operation' | 'matchKey'>>
  >,
): Record<string, string | string[]> {
  const named = (name: string | undefined): name is string =>
    name !== undefined && objectSchema.safeParse(name).success;
  return Object.fromEntries(
    objects.flatMap((object): Array<[string, string | string[]]> => {
      if (!named(object.objectApiName)) return [];
      const key =
        object.operation !== undefined
          ? syncMatchKeyOf({ operation: object.operation, matchKey: object.matchKey })
          : undefined;
      if (key) return key.every(named) ? [[object.objectApiName, key]] : [];
      return named(object.externalIdField) ? [[object.objectApiName, object.externalIdField]] : [];
    }),
  );
}

/**
 * The fields an object's writes matched on, as a run's file names them
 * (`SyncRunHead.matchFields`): one, several, or none.
 */
export function matchedFieldsOf(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return typeof value === 'string' ? [value] : [...value];
}

/**
 * A line per write: the records of one object, or the files, the run created,
 * and when, on this machine's clock — the latest is when the run last wrote,
 * which its removal reads the org's dates against.
 */
const createdSchema = z.object({
  object: objectSchema,
  created: z.array(idSchema).max(IDS_PER_LINE),
  at: dateSchema.optional(),
  /**
   * The Bulk API job the line answers, when it answers one: only that line
   * answers it. Read as the answer of the call before it, the answer of a
   * later call of the same object, sent once the job had failed while the
   * org ran it on, took the job for answered, and its records were never
   * read back.
   */
  job: idSchema.optional(),
  /**
   * Set on the answer a removal read back from the org since the run stopped
   * (`SyncRunCreations.answerInFlight`): dated by the org, not written by the
   * run, it is no write of the run's own (`SyncRunKept.lastOwnWriteAt`).
   */
  readBack: z.literal(true).optional(),
  /**
   * Set on the answer of a Bulk API job the org could not be asked about that
   * the person settled (`--accept-unread-job`): who settled it, and when.
   */
  settledBy: z.literal('accepted').optional(),
  settledAt: dateSchema.optional(),
});

/**
 * A line before each call to the target — a REST batch, a Bulk API job — that
 * writes rows of an object: the call is under way until a line of what it
 * created, empty or not, follows it. A run whose window closed while a call
 * was under way names it: the rows of that call may be in the target, written
 * by a job that ran on, with no line of them.
 */
const sendingSchema = z.object({
  sending: z.object({
    object: objectSchema,
    rows: z.number().int().positive(),
    at: dateSchema,
    /**
     * The Bulk API job the call is, once the org has opened it: a line names
     * the call again with it, before anything of the job is closed. The job
     * runs on to its end on the org's side whatever becomes of the window or
     * of the run, and until a line naming it answers it, its records are
     * read back from it by this id (`readJobCreated`).
     */
    job: idSchema.optional(),
    /** Set for a call that upserts: only the rows the org says it created are the run's. */
    upsert: z.literal(true).optional(),
  }),
});

/**
 * A line after a REST call that broke once it was out — a connection reset, a
 * timeout, the edge saying the org failed it (`whatTheWriteLeft`): its answer
 * never came back, and the org may hold its rows. The call goes on being
 * named whatever the run does next — the calls after it, its end — until a
 * sweep, or its listing, settles it (`callSettledSchema`). Without it, the
 * next call's line took its place, and the run's end hid what was left of it:
 * a removal named no call, and ended on 0 with up to 200 records of the run
 * in the org that no file named.
 */
const brokenSchema = z.object({
  broken: z.object({
    object: objectSchema,
    rows: z.number().int().positive(),
    /** When the call went, its last try: the date its `sending` line gives it. */
    at: dateSchema,
    /** When it broke, on this machine's clock: the run may have written until then. */
    brokeAt: dateSchema,
  }),
});

/**
 * A line a removal adds to the file of a run that stopped during a REST call
 * — the call under way, whose records the org never gave the ids of — once a
 * sweep, or its listing, looked through the call's window, on the call's
 * object, as the run's user: what the call left was said then, and the run
 * names the call under way no more. Only the call of its object and its date
 * is settled; a Bulk API job is read back by its id, never settled so. Without
 * it, nothing but an answer of the same object took the call off the run, and
 * every removal and listing named it again.
 */
const callSettledSchema = z.object({
  callSettled: z.object({
    object: objectSchema,
    /** The date of the call it settles, as the call's own line gives it. */
    at: dateSchema,
    /**
     * What looked through the call's window: a sweep, or its listing; or the
     * person, who accepted it (`--accept-unread-call`) when nothing of the
     * run was left in the org to date that window; or a removal that found in
     * the org every record an upsert names as written over (`found`): it
     * created none (`withUpsertsLookedFor`).
     */
    by: z.enum(['sweep', 'sweep-list', 'accepted', 'found']),
    /** When, on this machine's clock. */
    settledAt: dateSchema,
  }),
});

/**
 * A line a removal adds to the file of a run cut short in an upsert whose
 * every row went to a record the file names, once some of those records are
 * gone: the org may have made each anew, and the call is named as any other no
 * answer came for, until it is settled ({@link callSettledSchema}).
 */
const callReopenedSchema = z.object({
  callReopened: z.object({
    object: objectSchema,
    /** The date of the call it names again, as the call's own line gives it. */
    at: dateSchema,
    /** How many of the records it wrote over the org no longer held. */
    gone: z.number().int().positive(),
    /** When they were looked for, on this machine's clock. */
    readAt: dateSchema,
  }),
});

/** What settled the call a run stopped during: a sweep, its listing, or the person's word. */
export type CallSettledBy = Exclude<
  z.infer<typeof callSettledSchema>['callSettled']['by'],
  'found'
>;

/**
 * A line for a call to the target that creates none of the run's — an
 * update, a delete — as it goes and as it answers: nothing of it is the run's
 * to take back, so it names no call under way, but it is a write the
 * target's automation answers. The run's first one, before anything it
 * created, is written with the file's first line, never alone. The run's
 * first write, whichever line says it, is where the sweep of its removal
 * starts looking, and its last write, whichever line says it, where the sweep
 * stops: dated only at the first, the window closed a minute after the last
 * record the run created, and the tasks the target's flows opened on the
 * updates after it stayed once the run was removed.
 */
const writingSchema = z.object({
  writing: z.object({
    object: objectSchema,
    rows: z.number().int().positive(),
    at: dateSchema,
    /** Set on the line of a call that answered; a file kept before sets it on none. */
    answered: z.literal(true).optional(),
  }),
});

/**
 * A line after the run wrote again records of an object it created — the
 * lookups it left out of them, set once the records they name were written —
 * and when: nothing created, but the latest is when the run last wrote, which
 * its removal reads the org's dates against. Without it, a record given its
 * lookup after the run's last creation read as changed since the run.
 */
const touchedSchema = z.object({
  touched: z.object({
    object: objectSchema,
    rows: z.number().int().positive(),
    at: dateSchema,
  }),
});

/**
 * A backup's id, as the DataOps backup store names a backup's files by it:
 * letters, digits, `_` and `-`, never `__`, which ends a backup's part of a
 * file name (`BackupRecordStore.sweep`).
 */
export const backupIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,200}$/)
  .refine((id) => !id.includes('__'));

/** When the org last dated records modified, and by whom, before a call: see {@link HeldStamp}. */
const heldSchema = z
  .array(z.object({ id: idSchema, at: dateSchema, by: idSchema.optional() }))
  .max(IDS_PER_LINE)
  .optional();

/**
 * A line before a call that writes over records the target holds — an
 * update, an upsert whose key the target holds — naming them, and the backup
 * of the DataOps store the values they hold, of the fields the call writes,
 * went to before it: written, and on disk, before the call goes. A record it
 * names that the call then did not write is said by the call's answer
 * (`overwroteSchema`); one a call cut short leaves named, and its removal
 * finds it holding its values from before, and writes nothing to it. Ids
 * alone: the values are in the backup, never here.
 *
 * `held` says, of the records the run had not written yet, when the org last
 * dated each modified before the call, and by whom: what tells a change
 * someone made since an earlier run of the same target from that run's own
 * write (`SyncRunKept.heldBefore`). Absent from a line of a file kept before,
 * or when the target would not say.
 */
const overwritingSchema = z.object({
  overwriting: z.object({
    object: objectSchema,
    backup: backupIdSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
    held: heldSchema,
    at: dateSchema,
  }),
});

/**
 * A line once the org opened the Bulk API job an `overwriting` line's call is,
 * an upsert's too, before anything of the job is closed: as
 * {@link deletingJobSchema} does for a delete.
 */
const overwritingJobSchema = z.object({
  overwritingJob: z.object({ object: objectSchema, job: idSchema, at: dateSchema }),
});

/**
 * A line, after a call's `overwriting` ones and of their date, naming the
 * records it writes whose values from before are kept already, of every field
 * it writes: a Realtime session writes one record many times over; and those
 * the run created, whose removal deletes them. Nothing more is kept of them,
 * but for what a seed sends its own, by a digest of the values of `fields`, one
 * to each of `ids`; a removal is told the org may still be writing them.
 */
const overwritingAgainSchema = z.object({
  overwritingAgain: z.object({
    object: objectSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
    at: dateSchema,
    // One that does not read tells nothing of the values: the call is named all the same.
    sent: z
      .object({ fields: z.array(objectSchema).min(1), digests: z.array(z.string().max(64)) })
      .optional()
      .catch(undefined),
  }),
});

/**
 * A line once a call that writes records over broke once it was out: each it
 * names may be written, whatever the calls after it are answered.
 */
const overwriteBrokeSchema = z.object({
  overwriteBroke: z.object({ object: objectSchema, at: dateSchema }),
});

/**
 * The answer of a call an `overwriting` line named records of: the ones it
 * did not write — the target refused them — which the run did not write over,
 * none when it wrote them all; and when, as a write of the run.
 */
const overwroteSchema = z.object({
  overwrote: z.object({
    object: objectSchema,
    notWritten: z.array(idSchema).max(IDS_PER_LINE),
    at: dateSchema,
  }),
});

/**
 * A line once the connection found, before it sent a broken call again, that
 * someone had changed some of its records meanwhile (`changedAsItWrote.ts`):
 * which. The org dates them within the run, and by its own user when the hand
 * was that user's: only this line has the run's removal keep them as changed
 * since. A write of theirs, it dates none of the run's.
 */
const changedAsItWroteSchema = z.object({
  changedAsItWrote: z.object({
    object: objectSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
    at: dateSchema,
  }),
});

/**
 * A line once a call wrote, to records the target held, classic encrypted
 * fields whose values from before the run's user reads masked: not kept, so
 * its removal leaves them as the run wrote them, and says why. Field names
 * alone, each once per object.
 */
const unkeptSchema = z.object({
  unkept: z.object({
    object: objectSchema,
    fields: z.array(objectSchema).min(1).max(800),
    why: z.literal('encrypted'),
    /** Why the org would not say whether the user views them, when it would not. */
    unread: z.string().optional(),
    at: dateSchema,
  }),
});

/**
 * A line before a call that deletes records of the target — a delta run's
 * carrying of what the source deleted (`DeletionsCarried`) —
 * naming them, and when: ids alone, written, and on disk, before the call
 * goes. The records can be ones the target held before any run, tied by the
 * write's key; they go to its recycle bin, and the run's removal brings them
 * back from it while they are there. One the call did not delete is said by
 * its answer ({@link deleteAnsweredSchema}); one a call cut short names may be
 * deleted, and the removal looks for it in the bin. `held` says what that of
 * {@link overwritingSchema} does, as read before the call.
 */
const deletingSchema = z.object({
  deleting: z.object({
    object: objectSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
    held: heldSchema,
    at: dateSchema,
  }),
});

/**
 * A line once the org opened the Bulk API job a `deleting` line's call is,
 * written, and on disk, before anything of the job is closed: the job runs on
 * to its end whatever becomes of the run, and until a line answers it, a
 * removal reads it by this id before it takes a record still in the org for
 * one that came back (`readUnansweredCalls`).
 */
const deletingJobSchema = z.object({
  deletingJob: z.object({ object: objectSchema, job: idSchema, at: dateSchema }),
});

/**
 * The answer of a call a `deleting` line named records of: the ones the org
 * did not delete, none when it deleted them all; and when.
 */
const deleteAnsweredSchema = z.object({
  deleteAnswered: z.object({
    object: objectSchema,
    notDeleted: z.array(idSchema).max(IDS_PER_LINE),
    at: dateSchema,
  }),
});

/**
 * A line once records were deleted that no line named before their call:
 * every deletion of a run kept before 1.96.0, written once the object's last
 * call had answered.
 */
const deletedSchema = z.object({
  deleted: z.object({
    object: objectSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
    held: heldSchema,
    at: dateSchema,
  }),
});

/**
 * A line once the org deleted a record that some deleted earlier hang from or
 * name: those, which it brings back no more (`DeletionsCarried`).
 */
const notComingBackSchema = z.object({
  notComingBack: z.object({
    object: objectSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
    at: dateSchema,
  }),
});

/**
 * A line once the org deleted records along with some the run deletes, whoever
 * made them (`GoneAlong`): each, and the record of the run it went with, in
 * the same order. The recycle bin gives it back with that one.
 */
const wentAlongSchema = z.object({
  wentAlong: z.object({
    object: objectSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
    under: z.array(idSchema).min(1).max(IDS_PER_LINE),
  }),
});

/**
 * A line before the run deletes relations of contacts to other accounts:
 * which, and the backup of the DataOps store what each holds is kept in
 * (`relationsKeptIn`). Named before the call that takes them, never what
 * they hold.
 */
const relationsKeptSchema = z.object({
  relationsKept: z.object({
    backup: backupIdSchema,
    ids: z.array(idSchema).min(1).max(IDS_PER_LINE),
  }),
});

/**
 * A line once the run's user was read after its first write had begun the
 * file (`SyncCreationRecorder.runUser`): the read is never waited for, so a
 * target slow to say who the session is holds no write back, and what it says
 * late is kept all the same.
 */
const runUserSchema = z.object({ runUser: idSchema });

/**
 * A line written before a call that writes again to records the run wrote:
 * of those, the ones someone had changed meanwhile, which the org names the
 * run for from then on (`SyncCreationRecorder.changedBefore`).
 */
const changedBeforeSchema = z.object({ changedBefore: lastModifiedSchema.element });

/**
 * A line that says how far the target's clock stood ahead of this machine's
 * as the run wrote (`ClockReading`): one read once the file has begun, one
 * more after the line of the run's end. Never waited for by a write; none for
 * a target that did not say its time.
 */
const clockSchema = z.object({
  clock: z.object({
    at: dateSchema.refine((at) => Number.isFinite(Date.parse(at))),
    ahead: z.number(),
  }),
});

/**
 * A line once a write of an insert or an upsert answered: of the records it
 * wrote, each source record's id and its copy's in the target — what tells
 * the verification of the run which source record each of its records was
 * written from (`SyncRunVerifier`), to check its lookups and compare its
 * fields. Kept for every run, a saved configuration's or not: the pairs a
 * saved one keeps between its runs (`SyncIdMap`) say the last copy of each
 * source record, whichever run wrote it. Ids alone, never a value, and no
 * date: it answers a write its other lines date.
 */
const copiesSchema = z.object({
  copies: z.object({
    object: objectSchema,
    pairs: z.array(z.tuple([idSchema, idSchema])).max(IDS_PER_LINE),
  }),
});

/** The fields of one object a line names, as a line of the run's file holds them. */
const fieldNamesSchema = z.array(objectSchema).min(1).max(800).optional();

/**
 * A line that names the fields of an object the run wrote otherwise than it
 * read them (`FieldsNotAsRead`): those it anonymizes and the short texts it
 * reads, before its first call of the object, and those it leaves out, read
 * masked; those its rows went again without, once written. With them, those it leaves as read though they hold
 * personal data. Field names alone.
 */
const notAsReadSchema = z.object({
  notAsRead: z.object({
    object: objectSchema,
    anonymized: fieldNamesSchema,
    shortTexts: fieldNamesSchema,
    without: fieldNamesSchema,
    readMasked: fieldNamesSchema,
    asRead: fieldNamesSchema,
  }),
});

/** The most objects a checkpoint's line names in each of its lists. */
const CHECKPOINT_OBJECTS_KEPT = 1_000;

/** An object a checkpoint holds beside those the run writes, or leaves out, and why, in words. */
const checkpointNoteSchema = z.object({
  objectApiName: objectSchema,
  reason: z.string().max(4_000),
  // The code a page says it by: read without it, the history's note was English.
  ...runCheckpointNoteCodeFields,
});

/**
 * A line once the run took a checkpoint of what it writes before its first
 * write (Checkpoint first): which one, when, what it holds and what it does
 * not — what a rewind to before the run is offered from, once the run is
 * listed again after a reload, or after a window that closed under it. Written
 * with the file's first line, never alone: a run that wrote nothing leaves no
 * file, and its checkpoint is deleted. Names and counts alone, never a value.
 */
const checkpointSchema = z.object({
  checkpoint: z.object({
    state: z.literal('taken'),
    checkpointId: checkpointIdSchema,
    name: z.string().min(1).max(500),
    takenAt: dateSchema,
    expiresAt: dateSchema.nullable(),
    objects: z.array(objectSchema).max(CHECKPOINT_OBJECTS_KEPT),
    records: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    requests: z.number().int().nonnegative(),
    added: z.array(checkpointNoteSchema).max(CHECKPOINT_OBJECTS_KEPT),
    notHeld: z.array(checkpointNoteSchema).max(CHECKPOINT_OBJECTS_KEPT),
  }),
});

/** The last line: how the run ended, on this machine's clock. */
const endSchema = z.object({
  end: z.object({
    at: dateSchema,
    status: z.enum(['success', 'partial', 'failure']),
    cancelled: z.literal(true).optional(),
  }),
});

/**
 * The most objects whose finds a run's removal file reads, each at most
 * {@link MADE_KEPT_PER_OBJECT}: far more than a sweep finds records of.
 */
const MADE_OBJECTS_READ = 100;

/** What the removals of a run did, kept beside its file. */
const removalSchema = z.object({
  version: z.literal(1),
  undo: z
    .object({
      removedAt: dateSchema,
      deleted: z.number().int().nonnegative(),
      alreadyGone: z.number().int().nonnegative(),
      kept: z.number().int().nonnegative(),
      refused: z.number().int().nonnegative(),
      notReached: z.number().int().nonnegative().optional(),
      notVisible: z.number().int().nonnegative().optional(),
    })
    .optional(),
  removalStamps: z.record(idSchema, dateSchema).optional(),
  removalSpans: z
    .array(
      z.object({
        first: dateSchema,
        last: dateSchema,
        userId: idSchema,
        // Read as anything else, it is left out alone: the next removal keeps more.
        counted: removalCountSchema.optional().catch(undefined),
        changedAsItWrote: z.array(idSchema).optional().catch(undefined),
      }),
    )
    .optional(),
  removalLeft: z.array(idSchema).optional(),
  restoreLeft: z.array(idSchema).optional(),
  restoredAt: dateSchema.optional(),
  undeleteLeft: z.array(idSchema).optional(),
  undeletedAt: dateSchema.optional(),
  undeleteGone: z.array(idSchema).optional().catch(undefined),
  madeAgain: z.record(idSchema, idSchema).optional().catch(undefined),
  /**
   * A list that reads as anything else is left out on its own: the rest of
   * the file is what the next removal sets out from, and read as nothing, it
   * would set out to take records already gone.
   */
  madeEarlier: z
    .array(idSchema)
    .max(MADE_KEPT_PER_OBJECT * MADE_OBJECTS_READ)
    .optional()
    .catch(undefined),
  lateEarlier: z
    .array(idSchema)
    .max(MADE_KEPT_PER_OBJECT * MADE_OBJECTS_READ)
    .optional()
    .catch(undefined),
  countedEarlier: lastModifiedSchema.optional().catch(undefined),
});

/**
 * What the removals of a run did, read from what a file holds, or undefined
 * when it holds nothing that reads as such: external input, as every id in it
 * ends up in a delete.
 */
export function readRemovalState(raw: unknown): SyncRunRemovalState | undefined {
  const read = removalStateOf(raw);
  return 'unread' in read ? undefined : read.state;
}

/** As {@link readRemovalState}, or what of it does not read. */
export function removalStateOf(raw: unknown): { state: SyncRunRemovalState } | { unread: string } {
  const parsed = removalSchema.safeParse(raw);
  if (!parsed.success) return { unread: unreadWords(parsed.error) };
  const {
    undo,
    removalStamps,
    removalSpans,
    removalLeft,
    restoreLeft,
    restoredAt,
    undeleteLeft,
    undeletedAt,
    undeleteGone,
    madeAgain,
    madeEarlier,
    lateEarlier,
    countedEarlier,
  } = parsed.data;
  const state: SyncRunRemovalState = {
    ...(undo ? { undo } : {}),
    ...(removalStamps ? { removalStamps } : {}),
    ...(removalSpans ? { removalSpans } : {}),
    ...(removalLeft ? { removalLeft } : {}),
    ...(restoreLeft ? { restoreLeft } : {}),
    ...(restoredAt !== undefined ? { restoredAt } : {}),
    ...(undeleteLeft ? { undeleteLeft } : {}),
    ...(undeletedAt !== undefined ? { undeletedAt } : {}),
    ...(undeleteGone ? { undeleteGone } : {}),
    ...(madeAgain ? { madeAgain } : {}),
    ...(madeEarlier ? { madeEarlier } : {}),
    ...(lateEarlier ? { lateEarlier } : {}),
    ...(countedEarlier ? { countedEarlier } : {}),
  };
  return { state };
}

/** What the removals of a run did, and left on its records for the next one. */
export interface SyncRunRemovalState {
  undo?: ForgeUndoMark;
  /** What earlier removals wrote to records they left, by id: see `RunRemovalOptions.removalStamps`. */
  removalStamps?: Record<string, string>;
  /** When earlier removals that wrote ran: see `RunRemovalOptions.removalSpans`. */
  removalSpans?: ForgeRemovalSpan[];
  /** The run's records its removals left in the org; all of them before any took one. */
  removalLeft?: string[];
  /**
   * The records the run wrote over that its removals have not given their
   * values back — changed since and left, refused, not reached; every one
   * before any removal put one back.
   */
  restoreLeft?: string[];
  /** When the last removal that put a record's values back ended. */
  restoredAt?: string;
  /**
   * The records the run deleted that its removals have not brought back from
   * the recycle bin — refused, not reached; every one before any removal
   * brought one back.
   */
  undeleteLeft?: string[];
  /** When the last removal that brought records back from the recycle bin ended. */
  undeletedAt?: string;
  /**
   * The records the run deleted that its removals found neither in the
   * recycle bin nor in the org: out of `undeleteLeft` as those brought back
   * are, and still deleted (`earlierRunsOpen`). A state written before this
   * list does not tell the two apart.
   */
  undeleteGone?: string[];
  /**
   * Of the records the run wrote, those the removal of a later run made again
   * once that run had deleted them, their new id by the one the run knows
   * (`relationsMadeAgain`): what the run is read as having written since
   * ({@link asMadeAgain}).
   */
  madeAgain?: Record<string, string>;
  /**
   * What the sweeps of its removals found made for the run, by id, as they
   * read it before their first delete (`SweepParts.made`): the only word left
   * on a record whose tie a removal cleared, the org emptying the lookup that
   * told it as the run's record went (`SweepTies.madeEarlier`).
   */
  madeEarlier?: string[];
  /**
   * What the sweeps of its removals found made late for the run, by id
   * (`SweepParts.late`), kept as `madeEarlier` is: late still for the next
   * sweep, which takes it when asked to take what came late
   * (`SweepTies.lateEarlier`). Left by a sweep that did not take it, its
   * tie went with the run's record, and the next sweep found it in no class.
   */
  lateEarlier?: string[];
  /**
   * Who had last modified what the first sweep of its removals found, as it
   * counted it (`SweepTies.countedEarlier`): what a sweep left no longer
   * tells whether someone changed it or the target's automation did.
   */
  countedEarlier?: ForgeLastModified[];
}

/** The run a file names. */
export type SyncRunHead = z.infer<typeof headSchema>['run'];

/** A call to the target a run's file names: its object, its rows, and when it went. */
export interface SyncRunCall {
  objectApiName: string;
  rows: number;
  at: string;
  /**
   * Of an upsert sent several times, `at` dating the last, when each of them
   * went: with no post asked for, it goes on through REST with the rows XML
   * does not carry, the others created already.
   */
  sends?: string[];
  /** The Bulk API job it is, once the org opened it: what its records are read back by. */
  job?: string;
  /** Set for an upsert: only the rows the org created are the run's. */
  upsert?: true;
  /**
   * Of the records an upsert wrote over, each named in the run's file, how
   * many the org no longer holds: it may have made each anew, and no other row
   * of the call. Absent of a call some of whose rows no record is named for.
   */
  gone?: number;
}

/** An upsert no line answers, each row of which went to a record the run's file names, `ids`. */
export interface UpsertNamed extends SyncRunCall {
  ids: string[];
  /** Set for one that broke once it was out. */
  broke?: true;
}

/** What a run kept, read back from its file. */
export interface SyncRunKept
  extends Omit<SyncRunHead, 'answersNameJobs' | 'namesNotAsRead'>, WithCallPrints {
  /** How the run ended; absent from one a closed window stopped part way. */
  end?: z.infer<typeof endSchema>['end'];
  /** Whether its file holds a line this version reads none like: the records it may name are not here. */
  linesUnread?: true;
  /** When the run last wrote something it created, on this machine's clock. */
  lastWrittenAt?: string;
  /**
   * When the run last wrote to the target, whatever it wrote, on this
   * machine's clock: the latest line its file dates — a call as it went or
   * as it answered, an update included, a record written again. Where the
   * sweep of its removal stops looking, a minute after.
   */
  lastWriteAt?: string;
  /**
   * When the run itself last wrote to the target, when an answer a removal
   * read back from the org since is dated later (`createdSchema.readBack`):
   * where the sweep of a run cut short stops looking. Absent when the two
   * are the same date, `lastWriteAt` then telling both.
   */
  lastOwnWriteAt?: string;
  /**
   * When the run was not writing, between its first write and its last, for
   * twenty seconds or more (`WritingTimes`): of a Real-Time session, every
   * such pause; of any other run, those since it last created something. A
   * record it created that the user it writes as was the last to modify is
   * its own when the target dates that within one of its calls, and changed
   * by hand in one of these. Absent when it wrote nothing more after it
   * created its last record, and from a run that does not keep it: its
   * removal then takes for changed what is dated after that creation.
   */
  pauses?: WritingPause[];
  /**
   * When the run first wrote to the target, on this machine's clock: its
   * first call — one that creates, an update, a delete — or what it first
   * noted created. The sweep of its removal starts there: what the target's
   * automation did on an update before the first creation is the run's doing
   * too.
   */
  firstWrittenAt?: string;
  /**
   * The call the run had under way when it stopped, of a run with no end: its
   * object and its rows, some of which may be in the target and not here. None
   * for an upsert that has ended by now, each row of it on a record it wrote
   * over: they are all here ({@link upsertsNamed}).
   */
  inFlight?: SyncRunCall;
  /**
   * The REST calls that broke once they were out, whose answer never came
   * back and whose rows the org may hold, that no sweep settled yet, whether
   * the run went on and ended or not (`brokenSchema`): each named as the call
   * under way of a run cut short is (`restCallsOpen`).
   */
  brokenCalls?: SyncRunCall[];
  /**
   * Its upserts no line answers whose every row went to a record its file
   * names, in neither {@link inFlight} nor {@link brokenCalls}: they created
   * nothing, if those records are still in the org, which a removal looks at
   * (`withUpsertsLookedFor`). Absent when none.
   */
  upsertsNamed?: UpsertNamed[];
  /**
   * The REST calls the person settled at a word, no sweep able to check
   * their window (`callSettled`, `by: "accepted"`): what they may have
   * written is in the org and in no file, which a removal that finds nothing
   * to remove says (`callsAcceptedSaid`).
   */
  callsAccepted?: Array<{
    objectApiName: string;
    at: string;
    /** When the first of its sends went, `at` dating the last. */
    firstAt?: string;
    settledAt: string;
  }>;
  /**
   * The Bulk API jobs the person settled at their word (`--accept-unread-job`),
   * as each was sent: what they made is in the org and in no file. Absent when
   * none.
   */
  jobsAccepted?: SyncRunCall[];
  /**
   * Every Bulk API job the org opened for the run that no line answers,
   * whether the run ended or not: the job runs on to its end on the org's
   * side whatever becomes of the run. A run whose job failed while it was
   * polled ended in failure, its end written; the job's records were in the
   * target, and the run named none of them. Read back by their ids
   * (`answerJobsInFlight`).
   */
  jobs?: SyncRunCall[];
  /**
   * What it created, per object in the order it first wrote each, the ids in
   * the order it wrote them — files under `ContentDocument` and `Attachment`.
   */
  created: Array<{ objectApiName: string; ids: string[] }>;
  /**
   * Of {@link created}, by id, what a Bulk API job read back since the run
   * stopped or ended had made: the run never held those ids, and no pair of
   * its configuration names them. Absent when none.
   */
  createdReadBack?: string[];
  /**
   * Of the records it wrote by an insert or an upsert, created or found, the
   * copy of each source record in the target, by the source record's id, as
   * its `copies` lines name them: the last one for a source record written
   * twice. Absent from a file that names none — kept before files named
   * them, or of a run that inserted and upserted nothing.
   */
  copies?: Record<string, string>;
  /** The objects of {@link copies}, each once. Absent with them. */
  copiedOf?: string[];
  /**
   * The records of the target it wrote over, per object in the order it
   * first wrote over each, with the backup of the DataOps store their values
   * from before are kept in: what its removal gives them back. Absent when it
   * wrote over none.
   */
  overwritten?: SyncRunOverwritten[];
  /**
   * Of the calls that write over {@link overwritten}, those no line answers,
   * as {@link deletesOpen} has those that delete: what the org may still be
   * writing as the run is taken back.
   */
  overwritesOpen?: UnansweredCall[];
  /**
   * Of the calls that write again records the run created itself -- the
   * lookups a second pass sets --, those no line answers: what the org dates
   * by one of them after the run is the run's own write (`landedLate`).
   */
  updatesOpen?: UnansweredCall[];
  /**
   * Of the records it wrote over or deleted, when the org last dated each
   * modified before the run first wrote it, and by whom (`LastModifiedDate`,
   * `LastModifiedById`), by the first fifteen characters of its id. A record
   * modified after an earlier run of the same target, by someone else, was
   * changed between the two: the removal of this run gives it back that
   * change, and stamps nothing of it on the earlier run, whose removal would
   * otherwise read it as unchanged since and write over the change, or
   * delete the record. Absent
   * from a run kept before, or when the target would not say.
   */
  heldBefore?: Record<string, { at: string; by?: string }>;
  /**
   * Of the records it created or wrote over, those someone changed while a
   * call of it that broke waited to go again (`changedAsItWrote.ts`): what its
   * removal keeps as changed since the run, whoever the org says made the
   * change. Absent when none.
   */
  changedAsItWrote?: string[];
  /**
   * Of the records it wrote, those someone changed before it wrote to them
   * again — the lookups of its second pass —, per object, each with when and
   * by whom as the run found it: the org names the run as the last to have
   * modified each, and its removal took them for its own. Absent when none,
   * and from a run kept before 1.96.0, which did not look.
   */
  changedBefore?: readonly ForgeLastModified[];
  /**
   * The records of the target it deleted, per object in the order it first
   * deleted some, as the source had deleted them: what its removal brings
   * back from the recycle bin. Those of a call it never read the answer of
   * are among them: they may be deleted, and the removal looks for each in
   * the bin. Absent when it deleted none.
   */
  deleted?: Array<{ objectApiName: string; ids: string[] }>;
  /**
   * Of {@link deleted}, those gone before a record they hang from or name that
   * it deleted too, per object: Salesforce brings none of them back. Absent
   * when none, and from a run kept before 1.96.0, which did not tell.
   */
  notComingBack?: Array<{ objectApiName: string; ids: string[] }>;
  /**
   * The records the org deleted along with some of {@link deleted}, whoever
   * made them, per object: each, and the record of the run it went with
   * (`GoneAlong`). What the recycle bin gives back with that one. Absent when
   * none, and from a run kept before 1.96.0, which did not tell.
   */
  wentAlong?: WentAlong[];
  /**
   * The relations of contacts to other accounts whose values the run kept
   * before it deleted anything they hang from (`relationsTaken`), by id, and
   * the backup of the DataOps store they are in: of those the org brings back
   * no more, what its removal makes again. Absent when it kept none.
   */
  relationsKept?: { backup: string; ids: string[] };
  /**
   * Of the calls that delete {@link deleted}, those no line answers — the run
   * was killed during it, or it broke once out —, with the Bulk API job each
   * is when the org opened one: what the org may still be deleting as the run
   * is taken back (`readUnansweredCalls`). Absent when each was answered.
   */
  deletesOpen?: UnansweredCall[];
  /**
   * The encrypted fields it wrote to records the target held whose values
   * from before were not kept, read masked: per object, each field once.
   * Absent when none.
   */
  unkept?: Array<{ objectApiName: string; fields: string[] }>;
  /** Why the org would not say whether the run's user views them, when it would not. */
  encryptedUnread?: string;
  /**
   * Per object, the fields it wrote otherwise than it read them, by its own
   * doing, and those it left as read though they hold personal data
   * (`notAsRead`): none of an object it does not name. Absent from a
   * file kept before files named them, of which it is not known.
   */
  notAsRead?: Record<string, FieldsNotAsRead>;
  /**
   * How far the target's clock stood ahead of this machine's as it wrote,
   * each time it was read (`clockReadings`): what the dates of its writes are
   * moved onto the target's clock by. Absent from a file that says none —
   * kept before files did, or of a target that did not say its time.
   */
  clock?: ClockReading[];
  /**
   * The checkpoint it took of what it writes before its first write, when it
   * was asked to (Checkpoint first): where a rewind to before the run goes.
   * Absent when it took none.
   */
  checkpoint?: RunCheckpointTaken;
  /** What its removals did, once one ran. */
  removal?: SyncRunRemovalState;
}

/**
 * When the org last dated a record modified, and by whom, as read before a
 * run first wrote over it, or deleted it (`SyncRunKept.heldBefore`).
 */
export interface HeldStamp {
  id: string;
  /** Its `LastModifiedDate`, on the org's clock. */
  at: string;
  /** Its `LastModifiedById`, when the target said. */
  by?: string;
}

/** The records of one object a run wrote over, and where their values from before are kept. */
export interface SyncRunOverwritten {
  objectApiName: string;
  /** The backup of the DataOps store that holds their values from before. */
  backup: string;
  ids: string[];
  /** Set when a call that wrote some of them was cut short: no line holds its answer. */
  cut?: true;
}

/** A run id as it goes into a file name: letters, digits, `_` and `-`, the rest as `_`. */
function fileSegment(runId: string): string {
  return runId.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * The id the command line names a run by, `sandforge sync --remove <id>`:
 * the name of its file. A run a pipeline or a schedule started registers as
 * `sync:pipeline:<uuid>`, which no file is named.
 */
export function syncRunFileId(runId: string): string {
  return fileSegment(runId);
}

/** Of `held`, what a line naming records says of them: see {@link heldSchema}. Nothing invalid. */
function heldInLines(
  held: readonly HeldStamp[] = [],
): (ids: readonly string[]) => { held?: HeldStamp[] } {
  const stampOf = new Map<string, HeldStamp>();
  for (const { id, at, by } of held) {
    if (!idSchema.safeParse(id).success || !dateSchema.safeParse(at).success) continue;
    const said = by !== undefined && idSchema.safeParse(by).success ? { by } : {};
    stampOf.set(id.slice(0, 15), { id, at, ...said });
  }
  return (ids) => {
    const ofLine = ids.flatMap((id) => stampOf.get(id.slice(0, 15)) ?? []);
    return ofLine.length > 0 ? { held: ofLine } : {};
  };
}

/** A JSON line, or undefined for one that does not parse: a line a closed window cut short. */
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/**
 * What a run's file says, or undefined when it names no run. Each object's
 * ids once, in the order first written.
 *
 * @param now - Now, by this machine's clock: a call that has had the time to
 *   end and wrote over records it names alone is left open no more
 *   (`UpsertsSent`).
 */
export function readRunFile(
  text: string,
  now: number = Date.now(),
): Omit<SyncRunKept, 'removal'> | undefined {
  let head: SyncRunHead | undefined;
  let linesUnread = false;
  let end: SyncRunKept['end'];
  let checkpoint: RunCheckpointTaken | undefined;
  let runUser: string | undefined;
  let lastWrittenAt: string | undefined;
  let firstWrittenAt: string | undefined;
  let lastWriteAt: string | undefined;
  let lastOwnWriteAt: string | undefined;
  /**
   * The earliest and the latest of the dates the run's writes were given;
   * the latest only, for a line that dates no first write; and the latest of
   * the run's own, unless the line is an answer read back since.
   */
  const wrote = (at: string | undefined, first = true, own = true): void => {
    if (at === undefined || !Number.isFinite(Date.parse(at))) return;
    if (first && (firstWrittenAt === undefined || Date.parse(at) < Date.parse(firstWrittenAt))) {
      firstWrittenAt = at;
    }
    if (lastWriteAt === undefined || Date.parse(at) > Date.parse(lastWriteAt)) lastWriteAt = at;
    if (own && (lastOwnWriteAt === undefined || Date.parse(at) > Date.parse(lastOwnWriteAt))) {
      lastOwnWriteAt = at;
    }
  };
  /** The calls, as the lines date them, but for an answer read back since. */
  const times = new WritingTimes();
  /** The call last sent, until a line of what it created answers it. */
  let inFlight: SyncRunKept['inFlight'];
  /** The Bulk API jobs the org opened, by id, until a line answers each. */
  const jobs = new Map<string, SyncRunCall>();
  /**
   * The REST calls that broke once out, until a sweep settles each, by what a
   * line names them by: looked for among all of them, twenty thousand took
   * four minutes to read back.
   */
  const brokenCalls = new Map<string, SyncRunCall>();
  const callKey = (object: string, at: string): string => `${object} ${Date.parse(at)}`;
  /** Of the upserts whose every record is named, how many of those a removal found gone, by call. */
  const reopened = new Map<string, number>();
  /** The REST calls settled at the person's word. */
  const callsAccepted: NonNullable<SyncRunKept['callsAccepted']> = [];
  const jobsAccepted: SyncRunCall[] = [];
  /** Whether `call` is the call of `object` that went at `at`. */
  const isCall = (call: SyncRunCall, object: string, at: string): boolean =>
    call.job === undefined &&
    call.objectApiName === object &&
    Date.parse(call.at) === Date.parse(at);
  const byObject = new Map<string, string[]>();
  const createdReadBack: string[] = [];
  const seen = new Set<string>();
  const overwrites = new OverwritesRead();
  /** What it deleted, named before each call and answered after, as what it wrote over is. */
  const deletions = new OverwritesRead();
  /** Of those, the ones the org brings back no more, per object. */
  const notComingBack = new Map<string, string[]>();
  const wentAlong = new Map<string, WentAlong['rows']>();
  let relationsKept: SyncRunKept['relationsKept'];
  /** Of its deletes, those no line answers. */
  const openDeletes = new UnansweredCalls();
  /** Of its calls that write records over, those no line answers. */
  const openOverwrites = new UnansweredCalls();
  const upserts = new UpsertsSent();
  /** The encrypted fields not kept, per object. */
  const unkeptByObject = new Map<string, Set<string>>();
  /** The fields written otherwise than read, per object, by what the run did of them. */
  const notAsRead = new Map<string, Map<keyof FieldsNotAsRead, Set<string>>>();
  let encryptedUnread: string | undefined;
  /** When the records it wrote over or deleted were last modified before it, and by whom. */
  const heldBefore = new Map<string, { at: string; by?: string }>();
  // As each was before the run first wrote it: a later line names it after a
  // write of the run's own.
  const noteHeld = (held: readonly HeldStamp[] = []): void => {
    for (const { id, at, by } of held) {
      const key = id.slice(0, 15);
      if (!heldBefore.has(key)) heldBefore.set(key, { at, ...(by !== undefined ? { by } : {}) });
    }
  };
  /** Those someone changed as it wrote. */
  const theirs = new ChangedAsItWrote();
  /** Each source record's copy in the target, by the source record's id. */
  const copies = new Map<string, string>();
  const copiedOf = new Set<string>();
  /** How far the target's clock stood from this machine's, as it was read. */
  const clock: ClockReading[] = [];
  const changedBefore: ForgeLastModified[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const value = parseLine(line);
    if (!head) {
      const parsed = headSchema.safeParse(value);
      if (parsed.success) head = parsed.data.run;
      continue;
    }
    const overwriting = overwritingSchema.safeParse(value);
    if (overwriting.success) {
      const { object, backup, ids, at, held } = overwriting.data.overwriting;
      wrote(at);
      times.wrote(at);
      overwrites.candidates(object, backup, ids);
      openOverwrites.toWrite(object, ids, at);
      noteHeld(held);
      continue;
    }
    const overwritingAgain = overwritingAgainSchema.safeParse(value);
    if (overwritingAgain.success) {
      const { object, ids, at, sent } = overwritingAgain.data.overwritingAgain;
      wrote(at);
      times.wrote(at);
      openOverwrites.toWrite(object, ids, at, sent && sentToEach(ids, sent));
      continue;
    }
    const overwriteBroke = overwriteBrokeSchema.safeParse(value);
    if (overwriteBroke.success) {
      const { object, at } = overwriteBroke.data.overwriteBroke;
      wrote(at, false);
      times.wrote(at);
      overwrites.broke(object);
      openOverwrites.broke(object);
      continue;
    }
    const overwritingJob = overwritingJobSchema.safeParse(value);
    if (overwritingJob.success) {
      const { object, job } = overwritingJob.data.overwritingJob;
      openOverwrites.opened(object, job);
      continue;
    }
    const overwrote = overwroteSchema.safeParse(value);
    if (overwrote.success) {
      const { object, notWritten, at } = overwrote.data.overwrote;
      wrote(at, false);
      times.wrote(at);
      overwrites.answer(object, notWritten);
      openOverwrites.answered(object, at);
      continue;
    }
    const writing = writingSchema.safeParse(value);
    if (writing.success) {
      const { object, at, answered } = writing.data.writing;
      wrote(at);
      if (answered) times.answered(`update ${object}`, at);
      else {
        times.went(`update ${object}`, at);
        openOverwrites.sent(object, at);
      }
      continue;
    }
    const changed = changedAsItWroteSchema.safeParse(value);
    if (changed.success) {
      const { object, ids } = changed.data.changedAsItWrote;
      theirs.tell(object, ids);
      continue;
    }
    const unkept = unkeptSchema.safeParse(value);
    if (unkept.success) {
      const { object, fields, unread } = unkept.data.unkept;
      encryptedUnread ??= unread;
      const ofObject = unkeptByObject.get(object) ?? new Set<string>();
      for (const field of fields) ofObject.add(field);
      unkeptByObject.set(object, ofObject);
      continue;
    }
    const own = notAsReadSchema.safeParse(value);
    if (own.success) {
      const { object, ...named } = own.data.notAsRead;
      const ofObject = notAsRead.get(object) ?? new Map<keyof FieldsNotAsRead, Set<string>>();
      for (const how of ['anonymized', 'shortTexts', 'without', 'readMasked', 'asRead'] as const) {
        const fields = named[how];
        if (fields) ofObject.set(how, new Set([...(ofObject.get(how) ?? []), ...fields]));
      }
      notAsRead.set(object, ofObject);
      continue;
    }
    const deleted = deletedSchema.safeParse(value);
    if (deleted.success) {
      const { object, ids, at, held } = deleted.data.deleted;
      wrote(at);
      times.wrote(at);
      noteHeld(held);
      deletions.candidates(object, '', ids);
      deletions.answer(object, []);
      continue;
    }
    const deleting = deletingSchema.safeParse(value);
    if (deleting.success) {
      const { object, ids, at, held } = deleting.data.deleting;
      wrote(at);
      times.went(`delete ${object}`, at);
      noteHeld(held);
      deletions.candidates(object, '', ids);
      openDeletes.named(object, ids, at);
      continue;
    }
    const deletingJob = deletingJobSchema.safeParse(value);
    if (deletingJob.success) {
      const { object, job } = deletingJob.data.deletingJob;
      openDeletes.opened(object, job);
      continue;
    }
    const deleteAnswered = deleteAnsweredSchema.safeParse(value);
    if (deleteAnswered.success) {
      const { object, notDeleted, at } = deleteAnswered.data.deleteAnswered;
      wrote(at, false);
      times.answered(`delete ${object}`, at);
      deletions.answer(object, notDeleted);
      openDeletes.answered(object, at);
      continue;
    }
    const gone = notComingBackSchema.safeParse(value);
    if (gone.success) {
      const { object, ids } = gone.data.notComingBack;
      notComingBack.set(object, [...(notComingBack.get(object) ?? []), ...ids]);
      continue;
    }
    const along = wentAlongSchema.safeParse(value);
    if (along.success) {
      const { object, ids, under } = along.data.wentAlong;
      const rows = ids.flatMap((id, at) => (under[at] ? [{ id, under: under[at] }] : []));
      wentAlong.set(object, [...(wentAlong.get(object) ?? []), ...rows]);
      continue;
    }
    const kept = relationsKeptSchema.safeParse(value);
    if (kept.success) {
      const { backup, ids } = kept.data.relationsKept;
      relationsKept = { backup, ids: [...new Set([...(relationsKept?.ids ?? []), ...ids])] };
      continue;
    }
    const sending = sendingSchema.safeParse(value);
    if (sending.success) {
      const { object, rows, at, job, upsert } = sending.data.sending;
      wrote(at);
      times.went(object, at);
      // Named again with no answer in between, it is the same upsert. As a job,
      // it is named again by its id, and goes once.
      const before =
        upsert && job === undefined && inFlight?.objectApiName === object ? inFlight : undefined;
      inFlight = {
        objectApiName: object,
        rows,
        at,
        ...(before ? { sends: [...(before.sends ?? [before.at]), at] } : {}),
        ...(job !== undefined ? { job } : {}),
        ...(upsert ? { upsert } : {}),
      };
      if (job !== undefined) jobs.set(job, inFlight);
      if (upsert) {
        upserts.sent(object, at);
        openOverwrites.sent(object, at);
      }
      continue;
    }
    const broken = brokenSchema.safeParse(value);
    if (broken.success) {
      const { object, rows, at, brokeAt } = broken.data.broken;
      wrote(brokeAt, false);
      times.answered(object, brokeAt);
      const sends =
        inFlight !== undefined && isCall(inFlight, object, at) ? inFlight.sends : undefined;
      if (inFlight !== undefined && isCall(inFlight, object, at)) inFlight = undefined;
      // Two calls of one object that went in the same millisecond, and broke:
      // named as one, of the rows of both.
      const same = brokenCalls.get(callKey(object, at));
      if (same) same.rows += rows;
      else {
        const call = { objectApiName: object, rows, at, ...(sends ? { sends } : {}) };
        brokenCalls.set(callKey(object, at), call);
      }
      continue;
    }
    const callSettled = callSettledSchema.safeParse(value);
    if (callSettled.success) {
      const { object, at, by, settledAt } = callSettled.data.callSettled;
      const itself = inFlight !== undefined && isCall(inFlight, object, at);
      const { sends } = (itself ? inFlight : brokenCalls.get(callKey(object, at))) ?? {};
      if (by === 'accepted') {
        const from = sends ? { firstAt: sends[0] } : {};
        callsAccepted.push({ objectApiName: object, at, ...from, settledAt });
      }
      if (itself) inFlight = undefined;
      brokenCalls.delete(callKey(object, at));
      continue;
    }
    const again = callReopenedSchema.safeParse(value);
    if (again.success) {
      const { object, at, gone: missing } = again.data.callReopened;
      reopened.set(callKey(object, at), missing);
      continue;
    }
    const touched = touchedSchema.safeParse(value);
    if (touched.success) {
      const { at } = touched.data.touched;
      wrote(at);
      times.wrote(at);
      if (lastWrittenAt === undefined || Date.parse(at) > Date.parse(lastWrittenAt)) {
        lastWrittenAt = at;
      }
      continue;
    }
    const created = createdSchema.safeParse(value);
    if (created.success) {
      const { object, job } = created.data;
      if (job !== undefined) {
        // The answer of that job, and of no other call.
        const sent = jobs.get(job);
        if (created.data.settledBy === 'accepted' && sent) jobsAccepted.push(sent);
        jobs.delete(job);
        if (inFlight?.job === job) inFlight = undefined;
      } else if (inFlight?.objectApiName === object) {
        // In a file whose answers name no job, the answer of a call is the
        // next line of its object, a job's included.
        if (head.answersNameJobs !== true && inFlight.job !== undefined) jobs.delete(inFlight.job);
        inFlight = undefined;
      }
      const at = created.data.at;
      // A call that created nothing answers the call, and dates when the run
      // last wrote — an upsert that matched every row updated them all — but
      // no first write: the call's line dated that as it went.
      wrote(at, created.data.created.length > 0, created.data.readBack !== true);
      if (created.data.readBack !== true) times.answered(object, at);
      if (
        at !== undefined &&
        created.data.created.length > 0 &&
        (lastWrittenAt === undefined || Date.parse(at) > Date.parse(lastWrittenAt))
      ) {
        lastWrittenAt = at;
      }
      const ids = byObject.get(created.data.object) ?? [];
      for (const id of created.data.created) {
        const key = id.slice(0, 15);
        if (seen.has(key)) continue;
        seen.add(key);
        ids.push(id);
        if (created.data.readBack === true) createdReadBack.push(id);
      }
      byObject.set(created.data.object, ids);
      continue;
    }
    const taken = checkpointSchema.safeParse(value);
    if (taken.success) {
      checkpoint = taken.data.checkpoint;
      continue;
    }
    const user = runUserSchema.safeParse(value);
    if (user.success) {
      runUser = user.data.runUser;
      continue;
    }
    const found = changedBeforeSchema.safeParse(value);
    if (found.success) {
      changedBefore.push(found.data.changedBefore);
      continue;
    }
    const clocked = clockSchema.safeParse(value);
    if (clocked.success) {
      clock.push(clocked.data.clock);
      continue;
    }
    const copied = copiesSchema.safeParse(value);
    if (copied.success) {
      for (const [source, target] of copied.data.copies.pairs) {
        // Taken out and put back: a source record written twice is its last copy's.
        copies.delete(source);
        copies.set(source, target);
        copiedOf.add(copied.data.copies.object);
      }
      continue;
    }
    const ended = endSchema.safeParse(value);
    if (ended.success) {
      end = ended.data.end;
      continue;
    }
    // One cut short as it was written is no line: the call it answers stays open.
    linesUnread ||= value !== undefined;
    sayUnknownLine(`the file of the run ${head.runId}`, value);
  }
  if (!head) return undefined;
  // How the file's lines read is no part of the run.
  const run: Omit<SyncRunHead, 'answersNameJobs' | 'namesNotAsRead'> = { ...head };
  delete (run as SyncRunHead).answersNameJobs;
  delete (run as SyncRunHead).namesNotAsRead;
  const pauses = pausesKept(times, { ...run, lastWrittenAt, lastWriteAt });
  const overwritten = overwrites.read();
  const deleted = deletions.read().map(({ objectApiName, ids }) => ({ objectApiName, ids }));
  const deletesOpen = openDeletes.read();
  const { overwritesOpen, updatesOpen } = openOf(openOverwrites.read(), byObject);
  const upsertsNamed: UpsertNamed[] = [];
  /** `call`, when what it may have written is in no line; kept apart when every record of it is. */
  const out = (call: SyncRunCall | undefined, broken?: true): SyncRunCall[] => {
    if (!call) return [];
    const missing = reopened.get(callKey(call.objectApiName, call.at));
    if (missing !== undefined) return [{ ...call, gone: missing }];
    const ids = upserts.allNamed(call, openOverwrites.read(), now);
    if (!ids) return [call];
    upsertsNamed.push({ ...call, ids, ...(broken ? { broke: true } : {}) });
    return [];
  };
  const [underWay] = end ? [] : out(inFlight);
  const broke = [...brokenCalls.values()].flatMap((call) => out(call, true));
  return {
    ...run,
    ...(run.runUserId === undefined && runUser !== undefined ? { runUserId: runUser } : {}),
    ...(end ? { end } : {}),
    ...(linesUnread ? { linesUnread } : {}),
    ...(lastWrittenAt !== undefined ? { lastWrittenAt } : {}),
    ...(firstWrittenAt !== undefined ? { firstWrittenAt } : {}),
    ...(lastWriteAt !== undefined ? { lastWriteAt } : {}),
    ...(lastOwnWriteAt !== undefined && lastOwnWriteAt !== lastWriteAt ? { lastOwnWriteAt } : {}),
    ...(pauses ? { pauses } : {}),
    ...(underWay ? { inFlight: underWay } : {}),
    ...(broke.length > 0 ? { brokenCalls: broke } : {}),
    ...(upsertsNamed.length > 0 ? { upsertsNamed } : {}),
    ...(callsAccepted.length > 0 ? { callsAccepted } : {}),
    ...(jobsAccepted.length > 0 ? { jobsAccepted } : {}),
    ...(jobs.size > 0 ? { jobs: [...jobs.values()] } : {}),
    created: [...byObject].flatMap(([objectApiName, ids]) =>
      ids.length > 0 ? [{ objectApiName, ids }] : [],
    ),
    ...(createdReadBack.length > 0 ? { createdReadBack } : {}),
    ...(copies.size > 0 ? { copies: Object.fromEntries(copies), copiedOf: [...copiedOf] } : {}),
    ...(overwritten.length > 0 ? { overwritten } : {}),
    ...(overwritesOpen.length > 0 ? { overwritesOpen } : {}),
    ...(updatesOpen.length > 0 ? { updatesOpen } : {}),
    ...(heldBefore.size > 0 ? { heldBefore: Object.fromEntries(heldBefore) } : {}),
    ...theirs.kept,
    ...(changedBefore.length > 0 ? { changedBefore } : {}),
    ...(unkeptByObject.size > 0
      ? {
          unkept: [...unkeptByObject].map(([objectApiName, fields]) => ({
            objectApiName,
            fields: [...fields],
          })),
          ...(encryptedUnread !== undefined ? { encryptedUnread } : {}),
        }
      : {}),
    ...(head.namesNotAsRead
      ? {
          notAsRead: Object.fromEntries(
            [...notAsRead].map(([objectApiName, named]) => [
              objectApiName,
              Object.fromEntries([...named].map(([how, fields]) => [how, [...fields]])),
            ]),
          ),
        }
      : {}),
    ...(deleted.length > 0 ? { deleted } : {}),
    ...(notComingBack.size > 0
      ? {
          notComingBack: [...notComingBack].map(([objectApiName, ids]) => ({ objectApiName, ids })),
        }
      : {}),
    ...(wentAlong.size > 0
      ? { wentAlong: [...wentAlong].map(([objectApiName, rows]) => ({ objectApiName, rows })) }
      : {}),
    ...(relationsKept ? { relationsKept } : {}),
    ...(deletesOpen.length > 0 ? { deletesOpen } : {}),
    ...(clock.length > 0 ? { clock } : {}),
    ...(checkpoint ? { checkpoint } : {}),
  };
}

/** What a call sent each of `ids`, as its line says it: a digest a record, in their order. */
function sentToEach(
  ids: readonly string[],
  { fields, digests }: { fields: string[]; digests: readonly string[] },
): ForgeUpdateSent['rows'][number] {
  return { fields, records: ids.map((id, n) => [id, digests[n] ?? '']) };
}

/**
 * The calls no line answers that write records, told apart: of the records
 * the target held, which a removal gives their values back, and of those the
 * run created, which it deletes. A call of both is in each, with its own.
 */
function openOf(
  calls: readonly UnansweredCall[],
  created: ReadonlyMap<string, readonly string[]>,
): Required<Pick<SyncRunKept, 'overwritesOpen' | 'updatesOpen'>> {
  const open = {
    overwritesOpen: new Array<UnansweredCall>(),
    updatesOpen: new Array<UnansweredCall>(),
  };
  if (calls.length === 0) return open;
  const own = new Map(
    [...created].map(([objectApiName, ids]) => [
      objectApiName,
      new Set(ids.map((id) => id.slice(0, 15))),
    ]),
  );
  for (const call of calls) {
    const ofRun = (id: string): boolean =>
      own.get(call.objectApiName)?.has(id.slice(0, 15)) === true;
    const held = call.ids.filter((id) => !ofRun(id));
    const mine = call.ids.filter(ofRun);
    if (held.length > 0) open.overwritesOpen.push({ ...call, ids: held });
    if (mine.length > 0) open.updatesOpen.push({ ...call, ids: mine });
  }
  return open;
}

/**
 * The pauses of a run its removal reads the records it created against
 * (`SyncRunKept.pauses`): every one of a session, those since it last created
 * something of any other run. Undefined for a run that wrote nothing after.
 */
export function pausesKept(
  times: Pick<WritingTimes, 'pauses'>,
  run: Pick<SyncRunKept, 'realtime' | 'lastWrittenAt' | 'lastWriteAt'>,
): WritingPause[] | undefined {
  const { lastWrittenAt, lastWriteAt } = run;
  if (lastWriteAt === undefined) return undefined;
  if (run.realtime) return times.pauses();
  if (lastWrittenAt === undefined || lastWrittenAt === lastWriteAt) return undefined;
  return times.pauses(lastWrittenAt);
}

/**
 * The records a run wrote over, as its `overwriting` lines name them and the
 * answers of its calls take back the ones a call did not write: each record
 * once, by its first fifteen characters, under the backup its first line
 * names. A record one call wrote over stays named whatever a later call
 * writing it again — the lookups a second pass sets — came to: its values
 * from before are kept.
 *
 * A call's answer reads the records named since the object's last answer.
 * An answer can take more than one line, so the records it leaves named are
 * taken for written once the object's next call names some.
 */
export class OverwritesRead {
  private readonly byObject = new Map<string, { backup: string; ids: Map<string, string> }>();
  /** Per object, the records named since its last answer, and whether one came since. */
  private readonly pending = new Map<string, { ids: Set<string>; answered: boolean }>();
  /** The records a call answered as written, by their first fifteen characters. */
  private readonly written = new Set<string>();

  /** A call is about to write over `ids` of `object`, their values kept in `backup`. */
  candidates(object: string, backup: string, ids: readonly string[]): void {
    const entry = this.byObject.get(object) ?? { backup, ids: new Map<string, string>() };
    this.byObject.set(object, entry);
    let pending = this.pending.get(object);
    if (!pending || pending.answered) {
      for (const key of pending?.ids ?? []) this.written.add(key);
      pending = { ids: new Set<string>(), answered: false };
      this.pending.set(object, pending);
    }
    for (const id of ids) {
      const key = id.slice(0, 15);
      if (!entry.ids.has(key)) entry.ids.set(key, id);
      pending.ids.add(key);
    }
  }

  /** The call answered: `notWritten` are the records it named and did not write. */
  answer(object: string, notWritten: readonly string[]): void {
    const pending = this.pending.get(object);
    if (!pending) return;
    pending.answered = true;
    const entry = this.byObject.get(object);
    for (const id of notWritten) {
      const key = id.slice(0, 15);
      if (!pending.ids.has(key)) continue;
      pending.ids.delete(key);
      if (!this.written.has(key)) entry?.ids.delete(key);
    }
  }

  /**
   * The call broke once it was out: each record it named may be written, and
   * stays named though a later call names it and does not write it.
   */
  broke(object: string): void {
    for (const key of this.pending.get(object)?.ids ?? []) this.written.add(key);
  }

  /** The records of each object named and not taken back, in the order first named. */
  read(): SyncRunOverwritten[] {
    return [...this.byObject].flatMap(([objectApiName, { backup, ids }]) => {
      if (ids.size === 0) return [];
      const cut = this.pending.get(objectApiName)?.answered === false;
      return [{ objectApiName, backup, ids: [...ids.values()], ...(cut ? { cut } : {}) }];
    });
  }

  /** How many records are named and not taken back, in all. */
  get count(): number {
    let total = 0;
    for (const { ids } of this.byObject.values()) total += ids.size;
    return total;
  }
}

/**
 * What a removal of a run sets out to take, in the order it hands it to the
 * removal: the files first — a file the run created is deleted before the
 * record it hangs on, which would leave it to whoever owns it — then each
 * object in the reverse of the order the run wrote them, children before
 * their parents as far as the run knows, the last record written first.
 * Less what earlier removals took — unless `again`: every record and file the
 * run created, once an undo of a checkpoint's rewind brought back what a
 * removal had found gone, which no removal would otherwise take.
 */
export function syncRemovalPlan(
  run: Pick<SyncRunKept, 'created' | 'removal'>,
  again = false,
): Array<{ objectApiName: string; ids: string[] }> {
  const files = SYNC_FILE_OBJECTS.flatMap((name) =>
    run.created.filter((object) => object.objectApiName === name),
  );
  const records = run.created.filter((object) => !SYNC_FILE_OBJECTS.includes(object.objectApiName));
  const ordered = [...files, ...[...records].reverse()].map(({ objectApiName, ids }) => ({
    objectApiName,
    ids: [...ids].reverse(),
  }));
  if (again) return ordered.filter(({ ids }) => ids.length > 0);
  return forgeRemovalPlanLeft({
    objects: ordered,
    undo: run.removal?.undo,
    removalLeft: run.removal?.removalLeft,
  });
}

/**
 * What the removals of a run did, once records a Bulk API job of it wrote
 * after them are known: never reached, they are left for the next one.
 */
function leftByRemoval(state: SyncRunRemovalState, ids: readonly string[]): SyncRunRemovalState {
  if (!state.undo) return state;
  const known = new Set(state.removalLeft);
  const left = ids.filter((id) => !known.has(id));
  return {
    ...state,
    undo: { ...state.undo, notReached: (state.undo.notReached ?? 0) + left.length },
    // Without a list, every record the run created is set out to be taken.
    ...(state.removalLeft ? { removalLeft: [...state.removalLeft, ...left] } : {}),
  };
}

/** How many records and files a run created, in all. */
export function createdCount(run: Pick<SyncRunKept, 'created'>): number {
  return run.created.reduce((sum, object) => sum + object.ids.length, 0);
}

/** How many records of the target a run wrote over, in all. */
export function overwrittenCount(run: Pick<SyncRunKept, 'overwritten'>): number {
  return (run.overwritten ?? []).reduce((sum, object) => sum + object.ids.length, 0);
}

/**
 * What a removal of a run puts back, per object in the order the run first
 * wrote over each: the records it wrote over, less what earlier removals
 * gave their values back, or found gone, or no longer had the values of.
 */
export function syncRestorePlan(
  run: Pick<SyncRunKept, 'overwritten' | 'removal'>,
): SyncRunOverwritten[] {
  const left = run.removal?.restoreLeft;
  const keys = left ? new Set(left.map((id) => id.slice(0, 15))) : undefined;
  return (run.overwritten ?? []).flatMap((object) => {
    const ids = keys ? object.ids.filter((id) => keys.has(id.slice(0, 15))) : [...object.ids];
    return ids.length > 0 ? [{ ...object, ids }] : [];
  });
}

/** How many records of the target a run deleted, in all. */
export function deletedCount(run: Pick<SyncRunKept, 'deleted'>): number {
  return (run.deleted ?? []).reduce((sum, object) => sum + object.ids.length, 0);
}

/** The records a removal of a run makes again when the org brings them back no more, by key. */
function keptKeys(run: Pick<SyncRunKept, 'relationsKept'>): Set<string> {
  return new Set((run.relationsKept?.ids ?? []).map((id) => id.slice(0, 15)));
}

/**
 * Of the records a run deleted, how many are gone for good: Salesforce brings
 * them back no more ({@link SyncRunKept.notComingBack}), and the run kept
 * nothing to make them again from.
 */
export function notComingBackCount(
  run: Pick<SyncRunKept, 'notComingBack' | 'relationsKept'>,
): number {
  const kept = keptKeys(run);
  return (run.notComingBack ?? []).reduce(
    (sum, { ids }) => sum + ids.filter((id) => !kept.has(id.slice(0, 15))).length,
    0,
  );
}

/**
 * Of the records a run deleted, how many Salesforce brings back no more and
 * its removal makes again, under new ids ({@link SyncRunKept.relationsKept}).
 */
export function madeAgainCount(run: Pick<SyncRunKept, 'notComingBack' | 'relationsKept'>): number {
  const lost = (run.notComingBack ?? []).reduce((sum, { ids }) => sum + ids.length, 0);
  return lost - notComingBackCount(run);
}

/**
 * A run once the removals of later runs made again some of the records it
 * wrote ({@link SyncRunRemovalState.madeAgain}): each under the id it has now,
 * by which its own removal, its check and an earlier run's find it.
 */
export function asMadeAgain(run: SyncRunKept): SyncRunKept {
  const made = new Map(
    Object.entries(run.removal?.madeAgain ?? {}).map(([was, id]) => [was.slice(0, 15), id]),
  );
  if (made.size === 0) return run;
  const now = (id: string): string => made.get(id.slice(0, 15)) ?? id;
  const { overwritten, copies, heldBefore, changedAsItWrote, changedBefore, removal } = run;
  const { removalLeft, restoreLeft } = removal ?? {};
  return {
    ...run,
    created: run.created.map((object) => ({ ...object, ids: object.ids.map(now) })),
    ...(overwritten
      ? { overwritten: overwritten.map((object) => ({ ...object, ids: object.ids.map(now) })) }
      : {}),
    ...(copies
      ? { copies: Object.fromEntries(Object.entries(copies).map(([from, to]) => [from, now(to)])) }
      : {}),
    ...(heldBefore
      ? {
          heldBefore: Object.fromEntries(
            Object.entries(heldBefore).map(([key, held]) => [now(key).slice(0, 15), held]),
          ),
        }
      : {}),
    ...(changedAsItWrote ? { changedAsItWrote: changedAsItWrote.map(now) } : {}),
    ...(changedBefore
      ? {
          changedBefore: changedBefore.map((object) => ({
            ...object,
            before: (object.before ?? []).map((change) => ({ ...change, id: now(change.id) })),
          })),
        }
      : {}),
    removal: {
      ...removal,
      ...(removalLeft ? { removalLeft: removalLeft.map(now) } : {}),
      ...(restoreLeft ? { restoreLeft: restoreLeft.map(now) } : {}),
    },
  };
}

/** The records of one object a removal asks the org to bring back from the recycle bin. */
export interface SyncUndeleteObject {
  objectApiName: string;
  ids: string[];
  /**
   * Of {@link ids}, how many the org is expected to bring back no more
   * ({@link SyncRunKept.notComingBack}): asked for all the same, its answer
   * being the one that counts. Absent when none.
   */
  notComingBack?: number;
  /**
   * Of {@link ids}, how many the removal makes again, under new ids, once the
   * org has not brought them back ({@link SyncRunKept.relationsKept}): none
   * of {@link notComingBack}. Absent when none.
   */
  madeAgain?: number;
  /**
   * What the org deleted along with {@link ids}, whoever made it, and gives
   * back with them ({@link SyncRunKept.wentAlong}). Absent when nothing.
   */
  along?: Array<{ objectApiName: string; ids: string[] }>;
}

/**
 * What a removal of a run brings back from the recycle bin, per object in
 * the order the run first deleted some: the records it deleted, less what
 * earlier removals brought back or found gone for good.
 */
export function syncUndeletePlan(
  run: Pick<SyncRunKept, 'deleted' | 'notComingBack' | 'wentAlong' | 'relationsKept' | 'removal'>,
): SyncUndeleteObject[] {
  const left = run.removal?.undeleteLeft;
  const keys = left ? new Set(left.map((id) => id.slice(0, 15))) : undefined;
  const lost = new Set(
    (run.notComingBack ?? []).flatMap((object) => object.ids.map((id) => id.slice(0, 15))),
  );
  const kept = keptKeys(run);
  return (run.deleted ?? []).flatMap((object) => {
    const ids = keys ? object.ids.filter((id) => keys.has(id.slice(0, 15))) : [...object.ids];
    if (ids.length === 0) return [];
    const gone = ids.map((id) => id.slice(0, 15)).filter((key) => lost.has(key));
    const madeAgain = gone.filter((key) => kept.has(key)).length;
    const notComingBack = gone.length - madeAgain;
    const along = broughtBackWith(
      run,
      ids.filter((id) => !lost.has(id.slice(0, 15))),
    );
    return [
      {
        objectApiName: object.objectApiName,
        ids,
        ...(notComingBack > 0 ? { notComingBack } : {}),
        ...(madeAgain > 0 ? { madeAgain } : {}),
        ...(along.length > 0 ? { along } : {}),
      },
    ];
  });
}

/**
 * Whether a run holds a REST call no answer came for and nothing settled: the
 * one it stopped during, or one that broke once out. A Bulk API job is read
 * back by its id.
 */
export function holdsAnOpenCall(
  run: Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls'>,
): boolean {
  return (
    (run.brokenCalls ?? []).length > 0 ||
    (run.end === undefined && run.inFlight !== undefined && run.inFlight.job === undefined)
  );
}

/**
 * Whether what tells the records of a run's calls may still be of use: one is
 * open, or an upsert is still to look for, which the org may have made anew
 * ({@link SyncRunKept.upsertsNamed}).
 */
function needsPrints(
  run: Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls' | 'upsertsNamed'>,
): boolean {
  return holdsAnOpenCall(run) || (run.upsertsNamed ?? []).length > 0;
}

/**
 * A run removed with nothing left behind: nothing more of it to remove,
 * nothing more of it to put back, nothing more to bring back.
 */
export function settled(run: SyncRunKept): boolean {
  if (syncRemovalPlan(run).length > 0 || syncRestorePlan(run).length > 0) return false;
  // A call no answer came for may have left records no line names.
  if (holdsAnOpenCall(run)) return false;
  if (syncUndeletePlan(run).length > 0) return false;
  return (
    run.removal?.undo !== undefined ||
    run.removal?.restoredAt !== undefined ||
    run.removal?.undeletedAt !== undefined
  );
}

/** The records a run still has to take back or give back, by their first fifteen characters. */
function namedLeft(run: SyncRunKept): Set<string> {
  return new Set(
    [...syncRemovalPlan(run), ...syncRestorePlan(run)].flatMap(({ ids }) =>
      ids.map((id) => id.slice(0, 15)),
    ),
  );
}

/**
 * The target as the configuration a run was of names it, which its
 * watermarks, copied files and links are kept under (`SyncConfigStore`,
 * `SyncIdMap`): the alias a command line was given, its file naming the org
 * by its Organization id; the name the run gives its target otherwise — the
 * panel's registered id, or the alias a command line's file written before
 * kept there.
 */
export function configTargetOf(run: Pick<SyncRunKept, 'targetOrgId' | 'targetAlias'>): string {
  return run.targetAlias ?? run.targetOrgId;
}

/**
 * The two orgs a run was between, as its configuration keeps what its runs
 * wrote under them ({@link configTargetOf}), with the Organization Ids its
 * file gives: what a removal, or a verification, finds the configuration's
 * pairs, watermarks and copied files by, whatever alias a later run was given.
 * The target's name in a file is its id where the file has its alias too; the
 * panel's is its registry's, which a sandbox refreshed no longer answers with.
 */
export function configOrgsOf(
  run: Pick<
    SyncRunKept,
    'sourceOrgId' | 'sourceOrganizationId' | 'targetOrgId' | 'targetAlias' | 'targetOrganizationId'
  >,
): RunOrgs {
  const target =
    run.targetAlias !== undefined ? organizationIdOfRun(run) : run.targetOrganizationId;
  return {
    sourceOrgId: run.sourceOrgId,
    targetOrgId: configTargetOf(run),
    ...idsBesideNames({ source: run.sourceOrganizationId, target }),
  };
}

/**
 * The runs of the same target that `run` came before, by when each started,
 * and not settled, as `runs` holds them.
 */
function sameTarget(run: SyncRunKept, runs: readonly SyncRunKept[]): SyncRunKept[] {
  return runs.filter(
    (other) => other.runId !== run.runId && sameTargetOrg(run, other) && !settled(other),
  );
}

/**
 * Whether two runs wrote to the same org: by its Organization id when both
 * name it, as a run of the command line does beside the alias it was given;
 * by the name they give the org otherwise, the panel's registered id. Two
 * runs of the command line under two aliases of one org were taken for runs
 * of two targets. An id that repeats the name says no more than the name does:
 * a pipeline's run of the panel kept the registered id twice, in a sandbox
 * refreshed since it was registered too, and the runs after it name the id
 * that sandbox answers with. Read too of a run about to begin, by the names
 * its own file will give its target (`earlierRunOpen`).
 */
export function sameTargetOrg(
  a: Pick<SyncRunKept, 'targetOrgId' | 'targetOrganizationId'>,
  b: Pick<SyncRunKept, 'targetOrgId' | 'targetOrganizationId'>,
): boolean {
  const named = ({ targetOrgId: name, targetOrganizationId: id }: typeof a): OrgNamed => ({
    name,
    id: id?.slice(0, 15) === name.slice(0, 15) ? undefined : id,
  });
  return sameOrg(named(a), named(b));
}

/**
 * The runs of the same target before `run` that are not settled: what its
 * removal stamps of the records they name (`SyncRunRemovalInput.earlierRuns`).
 */
export function earlierRunsOf(run: SyncRunKept, runs: readonly SyncRunKept[]): SyncRunKept[] {
  const started = Date.parse(run.startedAt);
  return sameTarget(run, runs).filter((other) => Date.parse(other.startedAt) < started);
}

/** A later run that wrote records an earlier one still has to take back or give back. */
export interface SyncRunWrittenAgain {
  runId: string;
  configName: string;
  startedAt: string;
  /** How many of the earlier run's records it names. */
  records: number;
  /** Set when it is a Real-Time session, which no configuration names. */
  realtime?: true;
}

/**
 * The runs of the same target after `run`, not settled, that name records
 * `run` still has to take back or give back — created or wrote over them
 * again — newest first: until each is removed, `run`'s removal reads those
 * records as changed since it, and its own removal would give them back the
 * values `run` wrote. Removed first, each stamps them on `run`.
 */
export function writtenAgainBy(
  run: SyncRunKept,
  runs: readonly SyncRunKept[],
): SyncRunWrittenAgain[] {
  const mine = namedLeft(run);
  if (mine.size === 0) return [];
  const started = Date.parse(run.startedAt);
  return sameTarget(run, runs)
    .filter((other) => Date.parse(other.startedAt) > started)
    .flatMap((other) => {
      let records = 0;
      for (const key of namedLeft(other)) if (mine.has(key)) records++;
      return records > 0
        ? [
            {
              runId: other.runId,
              configName: other.configName,
              startedAt: other.startedAt,
              records,
              ...(other.realtime ? { realtime: true as const } : {}),
            },
          ]
        : [];
    })
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || 0);
}

/**
 * Records, as one run writes them, what it creates and what it writes over. A
 * run that does neither leaves no file.
 */
export interface SyncCreationRecorder {
  /** The id the run's creations are kept under. */
  readonly runId: string;
  /** The run's calls while they are out, noted for what else reads the org. */
  readonly callsOut?: CallsOut;
  /**
   * The records of `objectApiName` — or the files, under `ContentDocument` and
   * `Attachment` — the run has just created: written at once, in the order
   * given, dated now, or `at` for a run that writes them down once it has
   * ended. Never throws: a write that fails is said by {@link flush}.
   */
  note(objectApiName: string, ids: readonly string[], at?: string): void;
  /**
   * What the write of `objectApiName` created, told once it returned: written
   * as {@link note} writes it, but for what its calls' answers wrote
   * ({@link answered}), which a run that keeps its calls had in its file
   * twice. Absent from a recorder no call is told to: {@link note} is told.
   */
  noteUnanswered?(objectApiName: string, ids: readonly string[]): void;
  /**
   * A call of `rows` rows of `objectApiName` is about to go: written at once,
   * so a run cut short while it is under way says so (`SyncRunKept.inFlight`).
   * Said again with `call.job` once the org has opened the Bulk API job the
   * call is, and with `call.upsert` for a call that upserts.
   *
   * @returns Settled once the file has the line: the writer waits for it
   *   before the call goes, or before it closes the job. Put in a queue and
   *   left, the line came after the call, and a run killed in between left a
   *   call no line named, which the next run copied again. Refused
   *   (`RunFileLineError`) when the file could not take it, or a line before
   *   it: the call is not sent, and the run stops there.
   */
  sending?(objectApiName: string, rows: number, call?: SendingCall): CallLine;
  /**
   * The call {@link sending} announced answered: what it created, none
   * included, written at once, naming the Bulk API job the call is when the
   * org opened one.
   *
   * @param ofNoRow - Of `ids`, those no row of the call was matched to: the
   *   write's own outcomes name none of them ({@link createdOfNoRow}).
   */
  answered?(objectApiName: string, ids: readonly string[], ofNoRow?: readonly string[]): void;
  /**
   * The call of `rows` rows of `objectApiName` {@link sending} announced broke
   * once it was out (`whatTheWriteLeft`): its answer never came back, and the
   * org may hold its rows. Written at once, dated by the call's last
   * `sending` line and when it broke, so the run names it until a sweep
   * settles it, whatever the run does next (`SyncRunKept.brokenCalls`).
   */
  broken?(objectApiName: string, rows: number): void;
  /**
   * A call of `rows` rows of `objectApiName` that creates none of the run's
   * — an update, a delete — is about to go, or has just answered: dated now,
   * as a write of the run (`SyncRunKept.firstWrittenAt`,
   * `SyncRunKept.lastWriteAt`), and never a call under way. Before anything
   * the run created, only the first is kept, and written with the file's
   * first line.
   *
   * @returns Settled once the file has the line, as {@link sending}'s; at
   *   once for a line held for the file's first, which no call waits on: a
   *   file never begins on it.
   * @param answered - Set once the call answered: the run was writing since
   *   it went (`SyncRunKept.pauses`).
   */
  writing?(objectApiName: string, rows: number, answered?: true): CallLine;
  /**
   * The run has just written again `rows` records of `objectApiName` it
   * created — the lookups it left out of them, set once the records they name
   * were written: written at once, dated now, as when it last wrote.
   */
  touched?(objectApiName: string, rows: number): void;
  /**
   * The run is about to write again to records it wrote, some of which someone
   * changed meanwhile: `found`, each as the run finds it
   * (`SyncRunKept.changedBefore`). Written at once, before the line of the
   * call: a run killed in between keeps what tells them.
   */
  changedBefore?(found: ForgeLastModified): void;
  /**
   * A call is about to write over `ids` of `objectApiName`, records the
   * target holds whose values from before went to `backup` first: written at
   * once, dated now. The run's first such line begins its file, as a creation
   * does: a run that only updates keeps what it has to give back.
   *
   * @param held - Of the records the run had not written yet, when the org
   *   last dated each modified, and by whom, as read before the call
   *   (`SyncRunKept.heldBefore`).
   * @param again - The records the call writes whose values from before are
   *   kept already, of every field it writes, and those the run created: named
   *   so that a removal is told the org may still be writing them.
   */
  overwriting?(
    objectApiName: string,
    backup: string,
    ids: readonly string[],
    held?: ReadonlyArray<HeldStamp>,
    again?: readonly string[],
  ): void;
  /**
   * A call is about to write again records of `objectApiName` the run created,
   * which its removal deletes: `rows` says what each is sent, by a digest of
   * the values. Its job, its answer and its break are said as those of
   * {@link overwriting}.
   *
   * @returns Settled once the file has the lines, as {@link sending}'s.
   */
  rewriting?(objectApiName: string, rows: ForgeUpdateSent['rows']): CallLine;
  /**
   * The call {@link overwriting} named records of is the Bulk API job `job`,
   * which the org has just opened.
   *
   * @returns The promise of the line that names it, as {@link deleteOpened}'s.
   */
  overwriteOpened?(objectApiName: string, job: string): CallLine;
  /**
   * The call {@link overwriting} named records of answered: `notWritten` are
   * those it did not write, none when it wrote them all.
   */
  overwrote?(objectApiName: string, notWritten: readonly string[]): void;
  /**
   * The call {@link overwriting} named records of broke once it was out: each
   * may be written, and its removal gives each its values from before.
   */
  overwriteBroke?(objectApiName: string): void;
  /**
   * Someone changed `ids` of `objectApiName` while a call of the run waited to
   * go again: its removal keeps them as changed since. The recorder hears of
   * it by itself in the run it is made in (`ChangedAsItWrote.heard`); told here of a
   * write made in another, as a session's is on a click.
   */
  changedAsItWrote?(objectApiName: string, ids: readonly string[]): void;
  /**
   * The run is about to have its writer delete `ids` of `objectApiName`,
   * records of the target the source had deleted, which its removal brings
   * back: each call of them is then named before it goes ({@link deleting}).
   * In place of what it was last told of the object; writes nothing itself.
   *
   * @param held - When the org last dated each modified, and by whom, as read
   *   before the calls: see {@link overwriting}.
   */
  toDelete?(objectApiName: string, ids: readonly string[], held?: readonly HeldStamp[]): void;
  /**
   * A call is about to delete `ids` of `objectApiName`: those {@link toDelete}
   * was told of are named in the run's file, which the first begins, so that
   * a run that only deletes keeps what its removal brings back, killed during
   * a call included.
   *
   * @returns The promise of that line, which the call waits for: refused, it
   *   is not sent. Nothing when it names none of them.
   */
  deleting?(objectApiName: string, ids: readonly string[]): CallLine;
  /**
   * The call {@link deleting} named records of is the Bulk API job `job`,
   * which the org has just opened.
   *
   * @returns The promise of the line that names it, which the writer waits
   *   for before it closes the job.
   */
  deleteOpened?(objectApiName: string, job: string): CallLine;
  /**
   * The call {@link deleting} named records of answered: `notDeleted` are
   * those it did not delete, none when it deleted them all. Never told of a
   * call that broke once out ({@link deleteBroke}).
   */
  deleteAnswered?(objectApiName: string, notDeleted: readonly string[]): void;
  /**
   * The call of `rows` {@link deleting} named records of broke once it was
   * out: each may be deleted. A run's file needs no line for it, the records
   * staying named there until an answer takes some back.
   */
  deleteBroke?(objectApiName: string, rows: number): void;
  /**
   * The run deleted `ids` of `objectApiName`, records of the target the source
   * had deleted: written at once, dated now, for those no line named before
   * their call ({@link deleting}).
   *
   * @param held - When the org last dated each modified, and by whom, as read
   *   before the call: see {@link overwriting}.
   */
  deleted?(objectApiName: string, ids: readonly string[], held?: readonly HeldStamp[]): void;
  /**
   * Of the records the run deleted of `objectApiName`, some the org brings
   * back no more, a record they hang from or name being deleted after them.
   */
  notComingBack?(objectApiName: string, ids: readonly string[]): void;
  /**
   * The org deleted records of `objectApiName` along with some the run
   * deleted, whoever made them: each, and the record of the run it went with.
   */
  wentAlong?(objectApiName: string, rows: WentAlong['rows']): void;
  /**
   * Relations of contacts to other accounts are about to go with what the run
   * deletes, what each holds kept in `backup` first: what its removal makes
   * again of those the org brings back no more. Said before the first delete
   * of a run that wrote nothing else, it waits for the line of that call.
   */
  relationsKept?(backup: string, ids: readonly string[]): void;
  /**
   * A write of an insert or an upsert of `objectApiName` answered: of the
   * records it wrote, created or found, each source record's id and its
   * copy's in the target (`SyncRunKept.copies`). Written at once, once a line
   * of the run is: what it wrote is named by those. Never begins the file.
   */
  copies?(objectApiName: string, pairs: readonly SyncLinkPair[]): void;
  /**
   * A call is about to write `fields` of `objectApiName`, classic encrypted
   * fields the run's user reads masked, to records the target holds: their
   * values from before are not kept, written at once, as field names. `unread`
   * is why the org would not say whether that user views them.
   */
  unkept?(objectApiName: string, fields: readonly string[], unread?: string): void;
  /**
   * The run writes `fields` of `objectApiName` otherwise than it read them,
   * or leaves them as read though they hold personal data
   * (`notAsRead`). Never begins the file: named before its first line, they
   * are written with it, and a run that writes nothing leaves none.
   */
  notAsRead?(objectApiName: string, fields: FieldsNotAsRead): void;
  /**
   * The run took `taken`, a checkpoint of what it writes, before its first
   * write: written with the file's first line, right after the line naming
   * the run, and never alone — a run that writes nothing leaves no file, and
   * deletes its checkpoint. One that does not read as a checkpoint is left out.
   */
  checkpoint?(taken: RunCheckpointTaken): void;
  /**
   * The user the run writes as, by Salesforce id, once it was read
   * (`keepRunUser`), which nothing waits for: in the file's first line when
   * it has not begun, on a line of its own when it has, a short run's after
   * the line of its end. A run that writes nothing leaves no file for it.
   */
  runUser?(userId: string): void;
  /**
   * How the target's clock is read (`keepOrgClock`): read once the file has
   * begun, and once more as the run ends, each a line of its own
   * (`SyncRunKept.clock`). No write waits for it, and a run that writes
   * nothing reads none.
   *
   * @param wanted - Whether the file still takes a reading as it comes: a
   *   line after its file was forgotten would begin one with no run in it.
   */
  orgClock?(read: ReadClock, wanted?: () => boolean): void;
  /** How many records the run has written over so far, as its lines name them. */
  overwrittenCount?(): number;
  /**
   * Per object, how many records the run's calls created that no row was
   * matched to: its removal takes them, and no outcome counts them.
   */
  createdOfNoRow?(): ReadonlyMap<string, number>;
  /**
   * The objects a Bulk API job of the run no line answers writes: what a run
   * that ends now leaves for its removal, or the next run, to read back.
   */
  unreadJobs?(): readonly string[];
  /**
   * Waits for what was noted to be written, and says why some of it could
   * not be, once: undefined when all of it was.
   */
  flush(): Promise<string | undefined>;
}

/**
 * What a configuration's pairs of one write wait for: the lines the run's file
 * was handed by then — the answer that names the records the call created,
 * the copies that pair them — on the disk. The pairs went by a queue of their
 * own, and one could be on the disk before the line naming its record: a run
 * killed in between left a pair no line of its file named, its removal's
 * sweep took the record, and the next run counted its source record copied,
 * leaving the target without it. A line refused keeps the pair out too: no
 * pair names a record the run's file does not.
 *
 * @param recorder - The run's: its lines so far are waited for as this is
 *   called. None keeps no line, and nothing is waited for.
 * @returns Runs `keep` once those lines are on the disk; nothing when the
 *   file refused one.
 */
export function afterTheLines(
  recorder: Pick<SyncCreationRecorder, 'flush'> | undefined,
): (keep: () => Promise<unknown>) => Promise<void> {
  const named = recorder?.flush();
  return async (keep) => {
    if ((await named) !== undefined) return;
    await keep();
  };
}

/**
 * A Sync run's result, stopped (`stoppedResult`), as its file stopped it
 * (`RunFileLineError`): no cancel, its `error` why and the objects it never
 * reached. The writer stops such a write as a cancel stops one, and the
 * panel's run said "Cancelled before …", the disk's words in an object's
 * notes alone. As it was for a run the cancel stopped, or one whose file
 * took every line.
 *
 * @param unkept - Why the run's file could not take a line (`flush`), if it could not.
 * @param cancelled - Whether the run's cancel was asked for.
 * @param notReached - The objects the run never reached.
 */
export function fileStoppedResult(
  result: SyncExecutionResult,
  unkept: string | undefined,
  cancelled: boolean,
  notReached: readonly string[],
): SyncExecutionResult {
  if (unkept === undefined || cancelled) return result;
  const told: SyncExecutionResult = {
    ...result,
    stoppedByFile: true,
    error:
      runFileStoppedWords(unkept) +
      (notReached.length > 0
        ? ` Stopped before ${notReached.join(', ')} ${notReached.length === 1 ? 'was' : 'were'} synced.`
        : ''),
  };
  delete told.cancelled;
  return told;
}

/** What a run says when its file did not take all it wrote, and why. */
export function createdUnkeptWords(why: string): string {
  return (
    `What this run created could not all be kept (${why}): deleting it may ` +
    'leave some of it in the target.'
  );
}

/**
 * The result of a run that reached its end while its file could not take a
 * line: `partial`, its `error` why. Its records are written, and its removal
 * cannot take back what no line names; it said `success`.
 *
 * @param unkept - Why the run's file could not take a line (`flush`), if it could not.
 */
export function unkeptResult(
  result: SyncExecutionResult,
  unkept: string | undefined,
): SyncExecutionResult {
  if (unkept === undefined) return result;
  return {
    ...result,
    status: result.status === 'success' ? 'partial' : result.status,
    error: result.error ?? createdUnkeptWords(unkept),
  };
}

/** What a `sending` line says of its call beside its object and rows. */
export interface SendingCall {
  /** The Bulk API job the call is, once the org opened it. */
  job?: string;
  /** Whether it upserts. */
  upsert?: boolean;
  /**
   * The rows of a REST call, as it sends them: kept as prints, never as
   * values (`callPrints`), to know their records by if no answer comes.
   */
  sent?: readonly PrintedRow[];
}

/** What a run's recorder is told of the run when it begins. */
export type SyncRunStart = Omit<
  SyncRunHead,
  'startedAt' | 'answersNameJobs' | 'namesNotAsRead' | 'writer'
> & {
  startedAt?: string;
};

/**
 * What every Sync run created, and what the removals of each did: see the
 * module's comment.
 */
export class SyncRunCreations {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly hardMaxBytes: number;
  /** Changes to the removal files one after the other: two at once would lose one. */
  private queue: Promise<unknown> = Promise.resolve();
  /** See {@link idMap}. */
  private links?: SyncIdMap;

  /** @param deps - Injected storage path and file-system operations. */
  constructor(private readonly deps: SyncRunCreationsDeps) {
    this.dir = path.join(deps.storagePath, deps.runsDir ?? SYNC_RUNS_DIR);
    this.maxBytes = deps.maxBytes ?? SYNC_RUNS_MAX_BYTES;
    this.hardMaxBytes = Math.max(this.maxBytes, deps.hardMaxBytes ?? SYNC_RUNS_HARD_MAX_BYTES);
  }

  private runPath(runId: string): string {
    return path.join(this.dir, `${fileSegment(runId)}.ndjson`);
  }

  /** The file a run's lines go to, once it writes one: what the command line names. */
  pathOf(runId: string): string {
    return this.runPath(runId);
  }

  private removalPath(runId: string): string {
    return path.join(this.dir, `${fileSegment(runId)}.removal.json`);
  }

  /** The prints of a run's calls no answer came for: see `core/common/callPrints.ts`. */
  printsPathOf(runId: string): string {
    return path.join(this.dir, `${fileSegment(runId)}${CALL_PRINTS_SUFFIX}`);
  }

  private scenarioPath(runId: string): string {
    return path.join(this.dir, `${fileSegment(runId)}${SCENARIO_COMPANION_SUFFIX}`);
  }

  /** The directory the extension keeps its data in, which the runs' folder is under. */
  get storagePath(): string {
    return this.deps.storagePath;
  }

  /**
   * The recorder of one run. Its file is begun with the first ids noted, the
   * runs' files kept within their bounds first.
   */
  recorder(start: SyncRunStart): SyncCreationRecorder & {
    /** Note how the run ended, when it created anything. */
    end(ending: {
      status: 'success' | 'partial' | 'failure';
      cancelled?: boolean;
      /** When it ended, on this machine's clock; now, unless the run says. */
      at?: string;
    }): Promise<void>;
    /** Hear no more of what someone changes: the run writes nothing more, its file kept or not. */
    hearsNoMore(): void;
  } {
    const file = this.runPath(start.runId);
    const host = this.deps.host ?? THIS_HOST;
    const head: SyncRunHead = {
      ...(this.deps.configStore !== undefined ? { configStore: this.deps.configStore } : {}),
      ...start,
      startedAt: start.startedAt ?? new Date().toISOString(),
      answersNameJobs: true,
      // Of the runs whose verification reads it: a Seed run names no such field.
      ...((this.deps.runsDir ?? SYNC_RUNS_DIR) === SYNC_RUNS_DIR
        ? { namesNotAsRead: true as const }
        : {}),
      writer: { pid: host.pid, hostStartedAt: host.startedAt },
    };
    /** The Bulk API job each object's call under way is, once the org opened it. */
    const jobOf = new Map<string, string>();
    /** When each object's last call went, as its `sending` line dates it. */
    const sentAt = new Map<string, string>();
    /** The prints of the rows of the calls out, which their own file holds. */
    const prints = new CallPrintsOfRun();
    /** The records written over so far, as the file reads them back. */
    const overwrites = new OverwritesRead();
    /** Per object, the records about to be deleted, and what a line naming some says of them. */
    const toDelete = new Map<
      string,
      { keys: ReadonlySet<string>; heldOf: ReturnType<typeof heldInLines> }
    >();
    /** The records a line named before their delete went, by their first fifteen characters. */
    const deleteNamed = new Set<string>();
    let begun = false;
    let writes: Promise<void> = Promise.resolve();
    let failure: string | undefined;
    /** Whether a line has gone to the file, or is on its way: the run's first write is dated. */
    let queued = false;
    /**
     * The run's first write, an update before any line, or a delete of
     * records its removal does not bring back: written with the file's first
     * line, and never alone — a run that only updates records the target does
     * not hold creates nothing and writes over nothing, and leaves no file.
     */
    let held: unknown;
    /**
     * What the run says before its first write, the checkpoint it took and
     * the fields it writes otherwise than it read them, until the file begins.
     */
    let saidBefore: unknown[] = [];
    /** How the target's clock is read, once told, and the reading under way. */
    let readClock: ReadClock | undefined;
    let clockWanted = (): boolean => true;
    let clockRead: Promise<void> = Promise.resolve();
    /** Read the target's clock now, its line added once it answers. */
    const noteClock = (): Promise<void> => {
      clockRead = (readClock?.() ?? Promise.resolve(undefined)).then((reading) => {
        if (reading && clockWanted()) append({ clock: reading });
      });
      return clockRead;
    };
    /**
     * Put `line` in the file's queue, after every line before it: settled once
     * the file has it, refused (`RunFileLineError`) once it could not take it
     * or a line before it, which {@link flush} says too. A line no call waits
     * for is left to the queue: refused, it ends no process (`heldLine`).
     *
     * @param printed - Of the line of a call, what the file of prints holds
     *   before it goes: on the disk with the line, so that a run killed as
     *   the call went has both.
     */
    const append = (line: unknown, printed?: string): CallLine => {
      if (!queued) {
        queued = true;
        void noteClock();
      }
      const before = held;
      held = undefined;
      const said = saidBefore;
      saidBefore = [];
      /** Why the file did not take this line, once it did not. */
      let refused: string | undefined;
      writes = writes.then(async () => {
        if (failure !== undefined) {
          refused = failure;
          return;
        }
        try {
          if (!begun) {
            begun = true;
            await this.deps.mkdir(this.dir);
            // Room made for the run, as far as it can be: a run whose files
            // could not be listed or dropped keeps what it creates all the same.
            await this.keepWithinBounds(start.runId).catch(() => undefined);
            await this.deps.appendFile(file, `${JSON.stringify({ run: head })}\n`);
          }
          for (const each of said) await this.deps.appendFile(file, `${JSON.stringify(each)}\n`);
          if (before !== undefined) await this.deps.appendFile(file, `${JSON.stringify(before)}\n`);
          if (printed !== undefined) await this.keepPrints(start.runId, printed);
          await this.deps.appendFile(file, `${JSON.stringify(line)}\n`);
        } catch (err: unknown) {
          failure = err instanceof Error ? err.message : String(err);
          refused = failure;
        }
      });
      const written = writes.then(() => {
        if (refused !== undefined) throw new RunFileLineError(refused);
      });
      written.catch(() => undefined);
      return written;
    };
    /** The records someone changed as the run writes: never the line that begins the file. */
    const theirs = ChangedAsItWrote.heard((objectApiName, ids) => {
      const valid = ids.filter((id) => idSchema.safeParse(id).success);
      if (!objectSchema.safeParse(objectApiName).success) return;
      const at = new Date().toISOString();
      for (let from = 0; from < valid.length; from += IDS_PER_LINE) {
        const lineIds = valid.slice(from, from + IDS_PER_LINE);
        const line = { changedAsItWrote: { object: objectApiName, ids: lineIds, at } };
        if (queued) append(line);
        else saidBefore.push(line);
      }
    });
    /** The ids the calls' answers wrote, until the write they belong to returned. */
    const answeredIds = new Set<string>();
    /** Per object, how many records its calls created that no row names. */
    const createdOfNoRow = new Map<string, number>();
    /**
     * `ids` in lines of what a line holds, past `first` written by the caller:
     * read back, a longer line is no line. One Bulk API job past it left a run
     * of its records with nothing in its file, and nothing for its removal.
     */
    const inLines = (
      objectApiName: string,
      ids: readonly string[],
      at: string,
      first = 0,
    ): void => {
      for (let from = first; from < ids.length; from += IDS_PER_LINE) {
        append({ object: objectApiName, created: ids.slice(from, from + IDS_PER_LINE), at });
      }
    };
    const note = (objectApiName: string, ids: readonly string[], at?: string): void => {
      const valid = ids.filter((id) => idSchema.safeParse(id).success);
      if (valid.length === 0 || !objectSchema.safeParse(objectApiName).success) return;
      inLines(objectApiName, valid, at ?? new Date().toISOString());
    };
    const callsOut = this.deps.callsOut?.({
      orgId: start.targetOrganizationId ?? start.targetOrgId,
      runId: start.runId,
      by: start.realtime ? 'realtime' : head.namesNotAsRead ? 'sync' : 'seed',
    });
    return {
      runId: start.runId,
      ...(callsOut ? { callsOut } : {}),
      note,
      noteUnanswered: (objectApiName, ids) =>
        note(
          objectApiName,
          ids.filter((id) => !answeredIds.delete(id.slice(0, 15))),
        ),
      sending: (objectApiName, rows, call) => {
        if (rows <= 0 || !objectSchema.safeParse(objectApiName).success) return undefined;
        const job = call?.job !== undefined && idSchema.safeParse(call.job).success ? call.job : '';
        // A call goes, then is said again with its job once the org opened it.
        if (job !== '') jobOf.set(objectApiName, job);
        else jobOf.delete(objectApiName);
        const at = new Date().toISOString();
        sentAt.set(objectApiName, at);
        return append(
          {
            sending: {
              object: objectApiName,
              rows,
              at,
              ...(job !== '' ? { job } : {}),
              ...(call?.upsert ? { upsert: true } : {}),
            },
          },
          prints.sending(objectApiName, at, job === '' ? call?.sent : undefined),
        );
      },
      broken: (objectApiName, rows) => {
        if (rows <= 0 || !objectSchema.safeParse(objectApiName).success) return;
        prints.broke(objectApiName);
        const brokeAt = new Date().toISOString();
        append({
          broken: {
            object: objectApiName,
            rows,
            at: sentAt.get(objectApiName) ?? brokeAt,
            brokeAt,
          },
        });
      },
      answered: (objectApiName, ids, ofNoRow = []) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        prints.answered(objectApiName);
        const unnamed = ofNoRow.filter((id) => idSchema.safeParse(id).success).length;
        if (unnamed > 0) {
          createdOfNoRow.set(objectApiName, (createdOfNoRow.get(objectApiName) ?? 0) + unnamed);
        }
        const valid = ids.filter((id) => idSchema.safeParse(id).success);
        const job = jobOf.get(objectApiName);
        jobOf.delete(objectApiName);
        for (const id of valid) answeredIds.add(id.slice(0, 15));
        const at = new Date().toISOString();
        // A line however few it created: the call is answered once one follows it.
        append({
          object: objectApiName,
          created: valid.slice(0, IDS_PER_LINE),
          at,
          ...(job !== undefined ? { job } : {}),
        });
        inLines(objectApiName, valid, at, IDS_PER_LINE);
        // Kept while the file still says the call is out.
        writes = writes.then(async () => {
          if (failure === undefined && prints.letGo()) await this.dropPrints(start.runId);
        });
      },
      writing: (objectApiName, rows, answered) => {
        if (rows <= 0 || !objectSchema.safeParse(objectApiName).success) return undefined;
        const line = {
          writing: {
            object: objectApiName,
            rows,
            at: new Date().toISOString(),
            ...(answered ? { answered } : {}),
          },
        };
        // Written as it comes once the file is begun: the last of them is
        // when the run last wrote. Before it, only the first is held, and a
        // line that begins the file is later than any after it.
        if (queued) return append(line);
        held ??= line;
        return undefined;
      },
      touched: (objectApiName, rows) => {
        if (rows <= 0 || !objectSchema.safeParse(objectApiName).success) return;
        append({ touched: { object: objectApiName, rows, at: new Date().toISOString() } });
      },
      changedBefore: (found) => {
        const line = changedBeforeSchema.safeParse({ changedBefore: found });
        if (queued && line.success) append(line.data);
      },
      overwriting: (objectApiName, backup, ids, held, again = []) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        if (!backupIdSchema.safeParse(backup).success) return;
        const valid = ids.filter((id) => idSchema.safeParse(id).success);
        const over = again.filter((id) => idSchema.safeParse(id).success);
        if (valid.length === 0 && over.length === 0) return;
        if (valid.length > 0) overwrites.candidates(objectApiName, backup, valid);
        const at = new Date().toISOString();
        const heldOf = heldInLines(held);
        for (let from = 0; from < valid.length; from += IDS_PER_LINE) {
          const lineIds = valid.slice(from, from + IDS_PER_LINE);
          append({
            overwriting: { object: objectApiName, backup, ids: lineIds, ...heldOf(lineIds), at },
          });
        }
        for (let from = 0; from < over.length; from += IDS_PER_LINE) {
          const lineIds = over.slice(from, from + IDS_PER_LINE);
          append({ overwritingAgain: { object: objectApiName, ids: lineIds, at } });
        }
      },
      rewriting: (objectApiName, rows) => {
        const sent = rows.reduce((sum, { records }) => sum + records.length, 0);
        if (sent === 0 || !objectSchema.safeParse(objectApiName).success) return undefined;
        const at = new Date().toISOString();
        for (const { fields, records } of rows) {
          for (let from = 0; from < records.length; from += IDS_PER_LINE) {
            const line = records.slice(from, from + IDS_PER_LINE);
            append({
              overwritingAgain: {
                object: objectApiName,
                ids: line.map(([id]) => id),
                at,
                sent: { fields, digests: line.map(([, digest]) => digest) },
              },
            });
          }
        }
        return append({ writing: { object: objectApiName, rows: sent, at } });
      },
      overwriteOpened: (objectApiName, job) => {
        const line = overwritingJobSchema.safeParse({
          overwritingJob: { object: objectApiName, job, at: new Date().toISOString() },
        });
        return line.success ? append(line.data) : undefined;
      },
      overwrote: (objectApiName, notWritten) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        const valid = notWritten.filter((id) => idSchema.safeParse(id).success);
        overwrites.answer(objectApiName, valid);
        const at = new Date().toISOString();
        for (let from = 0; from === 0 || from < valid.length; from += IDS_PER_LINE) {
          append({
            overwrote: {
              object: objectApiName,
              notWritten: valid.slice(from, from + IDS_PER_LINE),
              at,
            },
          });
        }
      },
      overwriteBroke: (objectApiName) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        overwrites.broke(objectApiName);
        append({ overwriteBroke: { object: objectApiName, at: new Date().toISOString() } });
      },
      changedAsItWrote: theirs.tell,
      toDelete: (objectApiName, ids, held) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        const keys = new Set(
          ids.filter((id) => idSchema.safeParse(id).success).map((id) => id.slice(0, 15)),
        );
        toDelete.set(objectApiName, { keys, heldOf: heldInLines(held) });
      },
      deleting: (objectApiName, ids) => {
        const told = toDelete.get(objectApiName);
        const named = ids.filter((id) => told?.keys.has(id.slice(0, 15)) === true);
        if (!told || named.length === 0) return undefined;
        for (const id of named) deleteNamed.add(id.slice(0, 15));
        const at = new Date().toISOString();
        let line: CallLine = undefined;
        // Each waits for those before it: the last says whether all are written.
        for (let from = 0; from < named.length; from += IDS_PER_LINE) {
          const lineIds = named.slice(from, from + IDS_PER_LINE);
          line = append({
            deleting: { object: objectApiName, ids: lineIds, ...told.heldOf(lineIds), at },
          });
        }
        return line;
      },
      deleteOpened: (objectApiName, job) => {
        const line = deletingJobSchema.safeParse({
          deletingJob: { object: objectApiName, job, at: new Date().toISOString() },
        });
        return line.success ? append(line.data) : undefined;
      },
      deleteAnswered: (objectApiName, notDeleted) => {
        const kept = notDeleted.filter((id) => deleteNamed.has(id.slice(0, 15)));
        const at = new Date().toISOString();
        for (let from = 0; from === 0 || from < kept.length; from += IDS_PER_LINE) {
          append({
            deleteAnswered: {
              object: objectApiName,
              notDeleted: kept.slice(from, from + IDS_PER_LINE),
              at,
            },
          });
        }
      },
      deleted: (objectApiName, ids, held) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        const valid = ids.filter(
          (id) => idSchema.safeParse(id).success && !deleteNamed.has(id.slice(0, 15)),
        );
        const heldOf = heldInLines(held);
        const at = new Date().toISOString();
        for (let from = 0; from < valid.length; from += IDS_PER_LINE) {
          const lineIds = valid.slice(from, from + IDS_PER_LINE);
          append({ deleted: { object: objectApiName, ids: lineIds, ...heldOf(lineIds), at } });
        }
      },
      notComingBack: (objectApiName, ids) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        const valid = ids.filter((id) => idSchema.safeParse(id).success);
        const at = new Date().toISOString();
        for (let from = 0; from < valid.length; from += IDS_PER_LINE) {
          append({
            notComingBack: {
              object: objectApiName,
              ids: valid.slice(from, from + IDS_PER_LINE),
              at,
            },
          });
        }
      },
      wentAlong: (objectApiName, rows) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        const valid = rows.filter(
          ({ id, under }) => idSchema.safeParse(id).success && idSchema.safeParse(under).success,
        );
        for (let from = 0; from < valid.length; from += IDS_PER_LINE) {
          const line = valid.slice(from, from + IDS_PER_LINE);
          append({
            wentAlong: {
              object: objectApiName,
              ids: line.map(({ id }) => id),
              under: line.map(({ under }) => under),
            },
          });
        }
      },
      relationsKept: (backup, ids) => {
        const valid = ids.filter((id) => idSchema.safeParse(id).success);
        for (let from = 0; from < valid.length; from += IDS_PER_LINE) {
          const line = { relationsKept: { backup, ids: valid.slice(from, from + IDS_PER_LINE) } };
          if (queued) append(line);
          else saidBefore.push(line);
        }
      },
      copies: (objectApiName, pairs) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        // Of a write the file names: never the line that begins it.
        if (!queued) return;
        const valid = pairs.filter(
          ([source, target]) =>
            idSchema.safeParse(source).success && idSchema.safeParse(target).success,
        );
        for (let from = 0; from < valid.length; from += IDS_PER_LINE) {
          append({
            copies: {
              object: objectApiName,
              pairs: valid
                .slice(from, from + IDS_PER_LINE)
                .map(([source, target]) => [source, target]),
            },
          });
        }
      },
      unkept: (objectApiName, fields, unread) => {
        if (!objectSchema.safeParse(objectApiName).success) return;
        const valid = fields.filter((field) => objectSchema.safeParse(field).success);
        if (valid.length === 0) return;
        append({
          unkept: {
            object: objectApiName,
            fields: valid.slice(0, 800),
            why: 'encrypted',
            ...(unread !== undefined ? { unread } : {}),
            at: new Date().toISOString(),
          },
        });
      },
      notAsRead: (objectApiName, fields) => {
        const named = (list: readonly string[] | undefined): string[] | undefined => {
          const valid = (list ?? []).filter((field) => objectSchema.safeParse(field).success);
          return valid.length > 0 ? valid.slice(0, 800) : undefined;
        };
        const line = notAsReadSchema.safeParse({
          notAsRead: {
            object: objectApiName,
            anonymized: named(fields.anonymized),
            shortTexts: named(fields.shortTexts),
            without: named(fields.without),
            readMasked: named(fields.readMasked),
            asRead: named(fields.asRead),
          },
        });
        if (!line.success) return;
        const { anonymized, shortTexts, without, readMasked, asRead } = line.data.notAsRead;
        if (!anonymized && !shortTexts && !without && !readMasked && !asRead) return;
        if (queued) append(line.data);
        else saidBefore.push(line.data);
      },
      checkpoint: (taken) => {
        const line = checkpointSchema.safeParse({ checkpoint: taken });
        if (!line.success) return;
        // Taken before the first write, it waits for the file to begin; one
        // noted once the file has begun goes at once.
        if (queued) append(line.data);
        else saidBefore.push(line.data);
      },
      runUser: (userId) => {
        if (!idSchema.safeParse(userId).success) return;
        // Read before the first line, it is the run's as its other names are.
        if (queued) append({ runUser: userId });
        else head.runUserId = userId;
      },
      orgClock: (read, wanted) => {
        readClock = read;
        if (wanted) clockWanted = wanted;
        if (queued) void noteClock();
      },
      overwrittenCount: () => overwrites.count,
      createdOfNoRow: () => createdOfNoRow,
      unreadJobs: () => [...jobOf.keys()],
      flush: async () => {
        await writes;
        return failure;
      },
      hearsNoMore: theirs.stop,
      end: async (ending) => {
        theirs.stop();
        await writes;
        if (!begun || failure !== undefined) return;
        append({
          end: {
            at: ending.at ?? new Date().toISOString(),
            status: ending.status,
            ...(ending.cancelled ? { cancelled: true } : {}),
          },
        });
        await writes;
        // Every call that answered is named by its records: their prints go.
        const left = prints.ended();
        if (left === 'none') await this.dropPrints(start.runId);
        else if (left !== undefined) await this.keepPrints(start.runId, left);
        // The end is on the disk: a window that closes now loses a reading alone.
        await Promise.all([clockRead, noteClock()]);
        await writes;
      },
    };
  }

  /**
   * Which record of the target each source record a saved configuration's
   * runs wrote became (`SyncIdMap`), kept in the same storage directory: what
   * a run reads and adds to, and what a removal of a run forgets.
   */
  idMap(): SyncIdMap {
    this.links ??= new SyncIdMap(this.deps);
    return this.links;
  }

  /**
   * What one run kept, or undefined when nothing of it is: a file cut within
   * its first line names no run, as {@link list} takes it.
   *
   * @throws When its file is there and does not read, or what its removals did.
   */
  async get(runId: string): Promise<SyncRunKept | undefined> {
    const file = this.runPath(runId);
    let text: string;
    try {
      text = await this.deps.readFile(file);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return undefined;
      throw err;
    }
    const run = readRunFile(text);
    if (!run && text.includes('\n')) {
      throw new Error(
        `${file} is kept for the run ${runId} and does not read as the file of a run. Put that ` +
          'file back as it was, or use the version of SandForge that wrote it; without it, move ' +
          'it away, and the run is read as one no longer kept.',
      );
    }
    if (!run || run.runId !== runId) return undefined;
    await this.withPrints(run);
    const removal = await this.readRemoval(runId);
    return removal ? asMadeAgain({ ...run, removal }) : run;
  }

  /**
   * What the runs' files are now, none of them read: the same as long as no
   * run is added, goes on or is removed. A run's file is only ever added to.
   *
   * @param except - A run whose file is left out: the caller's own.
   */
  async stamp(except?: string): Promise<string> {
    const own = except === undefined ? undefined : path.basename(this.runPath(except));
    return (await this.deps.listFiles(this.dir))
      .flatMap(({ name, size }) => (name.endsWith('.ndjson') && name !== own ? [[name, size]] : []))
      .map((file) => file.join(' '))
      .sort()
      .join('\n');
  }

  /**
   * Hand a run read back the prints of its calls no answer came for, kept in
   * their own file: read for a run that has one alone.
   */
  private async withPrints(run: SyncRunKept): Promise<void> {
    if (!needsPrints(run)) return;
    const text = await this.deps.readFile(this.printsPathOf(run.runId)).catch(() => undefined);
    const kept = text === undefined ? [] : readCallPrints(text);
    if (kept.length > 0) run[CALL_PRINTS] = kept;
  }

  /**
   * Write what a run's file of prints holds, whole, through a file beside it
   * renamed over it. One that could not be written stops nothing: the call
   * goes, and what it writes, if no answer comes, is told as tied to nothing.
   */
  private async keepPrints(runId: string, text: string): Promise<void> {
    const file = this.printsPathOf(runId);
    const written = `${file}.${process.pid}.tmp`;
    try {
      await this.deps.writeFile(written, text);
      await this.deps.rename(written, file);
    } catch {
      await this.deps.rm(written).catch(() => undefined);
    }
  }

  /** Take away a run's file of prints: nothing of its calls is left to know by them. */
  private async dropPrints(runId: string): Promise<void> {
    await this.deps.rm(this.printsPathOf(runId)).catch(() => undefined);
  }

  /**
   * Every run kept, newest first. A file that names no run is left out.
   *
   * @param onUnread - Told of each file left out for want of being read, and
   *   of the folder when it is the folder, with why; without it, a folder that
   *   cannot be read throws. A file cut within its first line names no run,
   *   and no call went before that line was whole.
   */
  async list(onUnread?: (file: string, why: string) => void): Promise<SyncRunKept[]> {
    const runs: SyncRunKept[] = [];
    let files: SyncRunFileEntry[] = [];
    try {
      files = await this.deps.listFiles(this.dir);
    } catch (err: unknown) {
      if (!onUnread) throw err;
      onUnread(this.dir, extractErrorMessage(err));
    }
    for (const file of files) {
      if (!file.name.endsWith('.ndjson')) continue;
      const filePath = path.join(this.dir, file.name);
      let text: string;
      try {
        text = await this.deps.readFile(filePath);
      } catch (err: unknown) {
        // Removed between the listing and now, it is no run any more.
        const gone = (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
        if (!gone) onUnread?.(filePath, extractErrorMessage(err));
        continue;
      }
      const run = readRunFile(text);
      if (!run) {
        if (text.includes('\n')) onUnread?.(filePath, 'it does not read as the file of a run');
        continue;
      }
      await this.withPrints(run);
      let removal: SyncRunRemovalState | undefined;
      try {
        removal = await this.readRemoval(run.runId);
      } catch (err: unknown) {
        // Listed all the same: its records are named, and reading it alone says why no removal goes.
        const why = extractErrorMessage(err);
        if (onUnread) onUnread(this.removalPath(run.runId), why);
        else sayUnread(this.removalPath(run.runId), why);
      }
      runs.push(removal ? asMadeAgain({ ...run, removal }) : run);
    }
    return runs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || 0);
  }

  /**
   * Change what the removals of a run did: `change` is handed what is kept
   * and returns what to keep. Written whole, through a file beside it renamed
   * over it, so a window that stops mid-write leaves the last whole one.
   */
  updateRemoval(
    runId: string,
    change: (state: SyncRunRemovalState) => SyncRunRemovalState,
  ): Promise<void> {
    const next = this.queue.then(async () => {
      const state = change((await this.readRemoval(runId)) ?? {});
      const file = this.removalPath(runId);
      const written = `${file}.${process.pid}.tmp`;
      await this.deps.mkdir(this.dir);
      await this.deps.writeFile(written, JSON.stringify({ version: 1, ...state }));
      await this.deps.rename(written, file);
      // Of a run killed once its last call answered, before they went.
      await this.dropPrintsDone(runId);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Answer a Bulk API job of a run that no line answers (`SyncRunKept.jobs`)
   * with what it created, read back from the org since: a line added to the
   * run's file as the call's own answer would have been, naming the job,
   * dated `at`, when the org says the job last wrote. Only for a run no
   * window writes any more: one still writing adds its own lines.
   *
   * @param job - The job answered; a line naming none answers the call the
   *   run had under way, as a file written before answers named their job reads.
   * @param settled - Of a job the person settled at their word
   *   (`--accept-unread-job`): who settled it, and when. The mark went to the
   *   file by a write of its own, beside the store's, and one of them could
   *   lose the other's line.
   * A run its removal took back while the job ran reads as having none left:
   * what the job created is noted as left by that removal, for the next one.
   *
   * @returns Whether the run's file was there to add to.
   */
  async answerInFlight(
    runId: string,
    objectApiName: string,
    ids: readonly string[],
    at: string,
    job?: string,
    settled?: { by: 'accepted'; at: string },
  ): Promise<boolean> {
    if (!objectSchema.safeParse(objectApiName).success) return false;
    const valid = ids.filter((id) => idSchema.safeParse(id).success);
    const named = job !== undefined && idSchema.safeParse(job).success ? { job } : {};
    // As many lines as the ids need, at most what a line holds each.
    const lines: string[] = [];
    for (let from = 0; from === 0 || from < valid.length; from += IDS_PER_LINE) {
      lines.push(
        JSON.stringify({
          object: objectApiName,
          created: valid.slice(from, from + IDS_PER_LINE),
          at,
          ...named,
          readBack: true,
          ...(settled ? { settledBy: settled.by, settledAt: settled.at } : {}),
        }),
      );
    }
    // Before the line that answers the job: cut between the two, the job is
    // read again, where a line alone left its records out of every removal.
    if (valid.length > 0 && (await this.get(runId))?.removal?.undo) {
      await this.updateRemoval(runId, (state) => leftByRemoval(state, valid));
    }
    return this.addToRunFile(runId, lines);
  }

  /**
   * Add `lines` to the end of a run's file, each change of the store's files
   * one after the other ({@link queue}), on lines of their own: the window
   * that closed may have cut its last one short. Whether the file was there.
   */
  private addToRunFile(runId: string, lines: readonly string[]): Promise<boolean> {
    const file = this.runPath(runId);
    const next = this.queue.then(async () => {
      try {
        await this.deps.readFile(file);
      } catch {
        return false;
      }
      await this.deps.appendFile(file, `\n${lines.join('\n')}\n`);
      return true;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Settle the REST call a run stopped during (`SyncRunKept.inFlight`), or
   * one that broke once out (`SyncRunKept.brokenCalls`), once a
   * sweep, or its listing, looked through its window: a line added to the
   * run's file (`callSettledSchema`), after which the run names no call under
   * way. Only for a run no window writes any more.
   *
   * @param settledAt - When, on this machine's clock.
   * @returns Whether the run's file was there to add to.
   */
  async settleInFlight(
    runId: string,
    call: Pick<SyncRunCall, 'objectApiName' | 'at'>,
    by: CallSettledBy,
    settledAt: string,
  ): Promise<boolean> {
    const line = callSettledSchema.safeParse({
      callSettled: { object: call.objectApiName, at: call.at, by, settledAt },
    });
    if (!line.success) return false;
    // On a line of its own, as an answer read back is.
    const added = await this.addToRunFile(runId, [JSON.stringify(line.data)]);
    if (added) await this.dropPrintsDone(runId);
    return added;
  }

  /** Drop the prints of a run once none of its calls is left to settle: they tell nothing more. */
  private async dropPrintsDone(runId: string): Promise<void> {
    // Most runs have none, and a run's file may name a million records.
    const prints = await this.deps.readFile(this.printsPathOf(runId)).catch(() => undefined);
    if (prints === undefined) return;
    const run = await this.get(runId);
    if (run && !needsPrints(run)) await this.dropPrints(runId);
  }

  /**
   * Keep what became of the records of an upsert that names each of them
   * (`SyncRunKept.upsertsNamed`): all in the org, the call is settled, having
   * made none; `gone` of them no longer there, it is named again
   * (`callReopenedSchema`), the org having perhaps made each anew.
   *
   * @param readAt - When they were looked for, on this machine's clock.
   * @returns Whether the run's file was there to add to.
   */
  async keepUpsertLookedFor(
    runId: string,
    call: Pick<SyncRunCall, 'objectApiName' | 'at'>,
    gone: number,
    readAt: string,
  ): Promise<boolean> {
    const { objectApiName: object, at } = call;
    const line =
      gone > 0
        ? callReopenedSchema.safeParse({ callReopened: { object, at, gone, readAt } })
        : callSettledSchema.safeParse({
            callSettled: { object, at, by: 'found', settledAt: readAt },
          });
    if (!line.success) return false;
    const added = await this.addToRunFile(runId, [JSON.stringify(line.data)]);
    if (added) await this.dropPrintsDone(runId);
    return added;
  }

  /**
   * Forget a run: its file, what its removals did, the prints of its calls,
   * and a scenario's companion file.
   */
  async forget(runId: string): Promise<void> {
    await this.deps.rm(this.runPath(runId));
    await this.deps.rm(this.removalPath(runId));
    await this.deps.rm(this.printsPathOf(runId));
    await this.deps.rm(this.scenarioPath(runId));
  }

  /**
   * What the removals of a run did; undefined when none did anything.
   *
   * @throws When it is kept and does not read. Read as nothing, the next
   *   removal set out as though none had been made, over records people had
   *   changed since, and wrote its own in its place.
   */
  private async readRemoval(runId: string): Promise<SyncRunRemovalState | undefined> {
    const file = this.removalPath(runId);
    let text: string;
    try {
      text = await this.deps.readFile(file);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return undefined;
      throw err;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = undefined;
    }
    const read = raw === undefined ? { unread: 'it is not JSON' } : removalStateOf(raw);
    if ('state' in read) return read.state;
    throw new Error(
      `What the removals of the run ${runId} did is kept in ${file}, which does not read ` +
        `(${read.unread}). Put that file back as it was; without it, move it away, and the run is ` +
        'read as one no removal deleted anything of.',
    );
  }

  /**
   * Keep the runs' files within their bounds before a run begins its own:
   * past the soft bound, the runs removed with nothing left go, oldest first;
   * past the hard one, the oldest runs, whatever they hold. The run beginning
   * is never one of them.
   */
  private async keepWithinBounds(beginning: string): Promise<void> {
    const files = await this.deps.listFiles(this.dir);
    let total = files.reduce((sum, file) => sum + file.size, 0);
    if (total <= this.maxBytes) return;
    const sizes = new Map(files.map((file) => [file.name, file.size]));
    const runs = (await this.list()).filter((run) => run.runId !== beginning).reverse();
    const bytesOf = (run: SyncRunKept): number =>
      (sizes.get(path.basename(this.runPath(run.runId))) ?? 0) +
      (sizes.get(path.basename(this.removalPath(run.runId))) ?? 0) +
      (sizes.get(path.basename(this.printsPathOf(run.runId))) ?? 0) +
      (sizes.get(path.basename(this.scenarioPath(run.runId))) ?? 0);
    const drop = async (run: SyncRunKept): Promise<void> => {
      await this.forget(run.runId);
      total -= bytesOf(run);
    };
    for (const run of runs) {
      if (total <= this.maxBytes) return;
      if (!settled(run)) continue;
      await this.deps.onSettled?.(run);
      await drop(run);
    }
    for (const run of runs) {
      if (total <= this.hardMaxBytes) return;
      if (settled(run)) continue;
      await drop(run);
      // Its records are still in its org: dropped without a word, its run left
      // every list, and nothing led back to them.
      try {
        this.deps.onDropped?.(run);
      } catch {
        // Told or not, the run is dropped.
      }
    }
  }
}
