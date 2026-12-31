import { appendFile, chmod, mkdir, readdir, rename, rm } from 'node:fs/promises';
import * as path from 'node:path';
import * as z from 'zod';
import {
  forgeAnonymizationRulesSchema,
  forgeConfigSchema,
  forgeFileCopyOptionSchema,
  forgeGraphEdgeSchema,
  forgeGraphNodeSchema,
  forgeGraphSchema,
  forgeRunCreatedRecords,
  runCheckpointNoteCodeFields,
  soqlWhereFragmentSchema,
  withUnattributed,
  type ForgeLastModified,
  type ForgeRelationFilled,
  type ForgeRelationWrites,
  type ForgeStampedAtResume,
  type ForgeRemovalPlan,
  type ForgeRowsLeft,
  type ForgeWrittenBetween,
  type IdMapRow,
  type RunCheckpointTaken,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { fileLines } from '../../core/common/fileLines.js';
import { readKept, sayUnknownLine, sayUnread, unreadWords } from '../../core/storage/unreadKept.js';
import { logger } from '../../logger.js';
import {
  FOUND_AFTER_STOP,
  FOUND_OWING_KEPT,
  ForgeRunStore,
  jobEndedTimesOf,
  journalLines,
  nodeRunFile,
  publicationOf,
  rowsOwedOf,
  RUN_FILE_MODE,
  LEFT_AS_SET,
  STATUS_KEPT,
  storedRootsOf,
  BY_THE_PLATFORM_TAG,
  WITH_THEIR_RECORD_TAG,
  type RunFile,
  type StoredRoots,
} from './ForgeRunStore.js';
import { StampsRead, WroteToRead } from './changedAtResume.js';
import { lastModifiedOf } from './changedWhileWriting.js';
import {
  datedByTarget,
  OBJECTS_DATED,
  type JournalCreated,
  type JournalDatesTarget,
  type JournalRecord,
  type JournalWriteBounds,
} from './journalDates.js';
import type { RunRecords } from './ForgeRunRemoval.js';
import { changedAsItWroteOf } from './journalChanges.js';
import { clockOf } from './journalClock.js';
import { StatusesSentRead } from './statusSent.js';
import { UpdatesSentRead } from './updatesSent.js';
import type { ClockReading } from '../sync/clockReadings.js';
import {
  callsInFlight,
  objectsInFlight,
  openCallsOf,
  rowsUnansweredIn,
  type OpenInsertCall,
  reconcileInFlight,
  rowsSentIn,
  sourceIdsNamedIn,
  type HeardAnswers,
  type InFlightReconciliation,
  type InFlightTarget,
} from './ForgeInFlight.js';
import {
  HashedKeys,
  JournalPart,
  RelationsFilledRead,
  relationsGivenShortOf,
  unattributedOf,
} from './journalRecords.js';
import { runPlanDirOf } from './sample/samplePlanStore.js';
import { relationWritesSum } from '../../core/common/directRelations.js';
import { addedInMemory } from './addedInMemory.js';
import { keyPathOf } from './journalKey.js';
import { JournalUnwrittenError } from './forgeAborted.js';
import { RunDraws } from './runMaskingKey.js';

/** Publications whose answer never came a run is dated by, the last of them: a read each. */
const PUBLICATIONS_READ = 5;

/** File-system operations the journal needs, injected so it stays testable. */
export interface ForgeRunJournalDeps {
  /** Directory the extension owns for persistent data (globalStorageUri). */
  storagePath: string;
  /** Add to the end of a file, creating it when it is not there. */
  appendFile: (filePath: string, content: string) => Promise<void>;
  /** A file's lines, one at a time, without holding the file whole. */
  readLines: (filePath: string) => AsyncIterable<string>;
  mkdir: (dirPath: string) => Promise<void>;
  rm: (filePath: string) => Promise<void>;
  /** The names of the files directly in a directory; none when it is not there. */
  listFiles: (dirPath: string) => Promise<string[]>;
  /** A journal's file, for the store of the run under way to write and read as it goes. */
  openRunFile: (filePath: string) => RunFile;
  /**
   * Put a file in the place of another, whole: a file written beside the
   * journal — what removals left, what they stamped — is written next to it
   * and then put in its place, never left half written. Without it, the file
   * is written in place.
   */
  rename?: (from: string, to: string) => Promise<void>;
  /**
   * Remove a folder and all it holds, when it is there: the plan of the
   * sample of the whole org a run wrote, kept beside its journal
   * (`runPlanDirOf`), which goes with it. Without it, no plan is removed.
   */
  rmDir?: (dirPath: string) => Promise<void>;
}

/**
 * What the folder of the journals is made with, and set back to as a run
 * begins: its owner alone opens it.
 */
const RUNS_DIR_MODE = 0o700;

/**
 * The journal of runs over Node's file system, under the extension's storage
 * directory, in `forge-runs/`: the folder and each file in it their owner's
 * alone (`RUN_FILE_MODE`), where the platform keeps POSIX modes. `readOnly`
 * opens each file as it is, for a listing that writes nothing.
 */
export function nodeRunJournal(
  storagePath: string,
  options: { readOnly?: true } = {},
): ForgeRunJournal {
  const draws = options.readOnly ? {} : { draws: new RunDraws(storagePath) };
  return new ForgeRunJournal({
    storagePath,
    appendFile: (filePath, content) =>
      appendFile(filePath, content, { encoding: 'utf8', mode: RUN_FILE_MODE }),
    readLines: (filePath) => linesOf(filePath),
    mkdir: async (dirPath) => {
      await mkdir(dirPath, { recursive: true, mode: RUNS_DIR_MODE });
      if (process.platform === 'win32') return;
      // Up to 1.84 the folder and its journals were made as the umask left
      // them, readable by every user of the machine: shut, the folder keeps
      // the journals it already holds from them too. One another user owns
      // keeps its mode, the files made in it their owner's all the same.
      await chmod(dirPath, RUNS_DIR_MODE).catch((err: unknown) => {
        if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err;
      });
    },
    rm: (filePath) => rm(filePath, { force: true }),
    rename: (from, to) => rename(from, to),
    listFiles: (dirPath) =>
      readdir(dirPath).catch((err: unknown) => {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }),
    openRunFile: (filePath) => nodeRunFile(filePath, { ...options, ...draws }),
    rmDir: (dirPath) => rm(dirPath, { recursive: true, force: true }),
  });
}

/** A journal's lines, read a chunk at a time; none when the file is not there. */
async function* linesOf(filePath: string): AsyncGenerator<string> {
  try {
    yield* fileLines(filePath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/**
 * Records mapped past which a run's summary keeps its counts and none of its
 * ids, which stay in the journal: 50 000 ids are a couple of MB of JSON, and a
 * run of whole tables can map a million. The command line's bound, whose
 * summary is a file of its own.
 */
export const SUMMARY_IDS_BOUND = 50_000;

/**
 * The same bound for a run of the extension, whose summary becomes an entry of
 * the run history and a removal plan: past it, both keep the counts and the
 * journal's name, never the ids. The history lives in VS Code's global state,
 * which is rewritten whole at every change and is not made for megabytes: at
 * the command line's bound, an entry held some 3 MB of ids, and the history
 * keeps twenty. Two thousand ids are about 130 KB of JSON, which a clone from
 * a record seldom reaches.
 */
export const HISTORY_IDS_BOUND = 2_000;

/** The last records a run wrote to since it created them that date its end: see `writeBoundsAt`. */
const LAST_UPDATED_KEPT = 3;

/** A Salesforce id, as every id a journal holds is: they end up in deletes. */
const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);
const objectSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/);

/**
 * What a journal keeps of the run it was begun for, beside its head, so that
 * the run can be taken up where it stopped: the orgs, the record it cloned
 * from, and the fingerprint of its setup (`forgeRunFingerprint`).
 */
const resumeSchema = z.object({
  sourceOrgId: z.string().min(1).max(128),
  /**
   * The source's own id, as Salesforce gives it, when the run knew it: what
   * the next clone between the two orgs finds this one by, whatever name of
   * the source it is given, and what a line that takes the run up is held to.
   */
  sourceSalesforceOrgId: idSchema.optional(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  /**
   * Each option the command line was given, by a digest of its value and
   * never the value, since 1.96.0: what a refused `--resume` names the one
   * that differs by.
   */
  options: z.record(z.string().max(60), z.string().max(64)).optional(),
  /** The target's own id, as Salesforce gives it, when the run knew it. */
  targetSalesforceOrgId: idSchema.optional(),
  /** The record a clone of one record started from. */
  recordId: idSchema.optional(),
  /**
   * The run was asked to mute the target's automation: a part that takes it
   * up mutes it again, whatever page or command takes it up. Not kept, a
   * muted run resumed from the history or from Monitor ran unmuted.
   */
  muteAutomation: z.literal(true).optional(),
  /**
   * The files the run was asked to copy, as Review or `--files` set them: a
   * part that takes it up copies them as the run began to, whatever page or
   * command takes it up. Not kept, a run resumed from the history, from
   * Monitor or by `--resume` without `--files` lost its copy of files: the
   * records the resumed part wrote went without theirs.
   */
  files: forgeFileCopyOptionSchema.optional(),
});

/**
 * The graph of a run as its journal keeps it: SandForge's own, so held to none
 * of the bounds a payload of the page is. The command line's keeps each lookup
 * the org gives no name, a feed's or a comment's, under an empty one, and its
 * fingerprint is taken with it: read as a graph the page sends, a hundred of
 * them left unread what any clone of a real org had begun with.
 */
const journalGraphSchema = forgeGraphSchema.extend({
  nodes: z.array(forgeGraphNodeSchema),
  edges: z.array(forgeGraphEdgeSchema.extend({ relationshipName: z.string() })),
});

/**
 * The config of a run as its journal keeps it, held to no number of choices:
 * those bounds are a payload's of the page. A clone of a few tables, from the
 * command line, leaves out every other object its discovery reached, under a
 * high --max-nodes more than the page may name; and its line and its file may
 * give more exclusions, owners, filters or renamed fields than it. Read as the
 * page's, the head would say nothing of how the run was begun.
 */
const journalConfigSchema = forgeConfigSchema.extend({
  excludedObjects: z.array(z.string()).optional(),
  fieldExclusions: z.record(objectSchema, z.array(objectSchema)).optional(),
  fieldMappings: z.record(objectSchema, z.record(objectSchema, objectSchema)).optional(),
  ownerMappings: z.record(idSchema, idSchema).optional(),
  objectSoqlFilters: z.record(objectSchema, soqlWhereFragmentSchema).optional(),
  maxRecordsPerObject: z.number().int().positive().optional(),
});

/**
 * What the run was started with, which the extension runs again to take it
 * up, and the command holds what it discovers again to.
 */
const startedWithSchema = z.object({
  graph: journalGraphSchema,
  config: journalConfigSchema,
  anonymizationRules: forgeAnonymizationRulesSchema.optional(),
});

/** See `resumeSchema` and `startedWithSchema`. */
export type ForgeRunResumeHead = z.infer<typeof resumeSchema> & {
  startedWith?: z.infer<typeof startedWithSchema>;
};

/**
 * The setup a head says its run was begun with, and what of it does not read:
 * none of either for a run whose head says none.
 */
function resumeOf(value: unknown): { setup?: ForgeRunResumeHead; unread?: string } {
  if (value === undefined) return {};
  const setup = resumeSchema.safeParse(value);
  if (!setup.success) return { unread: unreadWords(setup.error, 'run.resume') };
  const { startedWith: begun } = value as { startedWith?: unknown };
  if (begun === undefined) return { setup: setup.data };
  const startedWith = startedWithSchema.safeParse(begun);
  return startedWith.success
    ? { setup: { ...setup.data, startedWith: startedWith.data } }
    : { setup: setup.data, unread: unreadWords(startedWith.error, 'run.resume.startedWith') };
}

/** The first line of a journal: the run, and the org it writes to. */
const headSchema = z.object({
  run: z.object({
    journalId: z.string().min(1).max(200),
    targetOrgId: z.string().min(1).max(128),
    startedAt: z.string().min(1).max(40),
    // Read apart: a setup that no longer parses leaves the run removable,
    // and not resumable.
    resume: z.unknown().optional(),
    /**
     * The user the run writes as, by Salesforce id, when the run could read
     * it before its first write: what the sweep of its removal holds the
     * records the target's automation made to (`SweepInput.runUserId`). Read
     * apart too: a head that names no such id is the run's all the same.
     */
    runUserId: z.unknown().optional(),
    /** The run it retries, by its `forgeId`, when it retries one. Read apart too. */
    retryOf: z.unknown().optional(),
  }),
});

/**
 * The checkpoint the run took before its first write, once taken: the head is
 * written before the take. A run a closed window stopped is kept in the
 * history from its journal alone, and named no checkpoint: the rewind its
 * page offers, and the resume that takes the run up, had none to go back to.
 */
const checkpointNoteSchema = z.object({
  objectApiName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/),
  reason: z.string().max(2_000),
  // The code a page says it by: read without it, the history's note was English.
  ...runCheckpointNoteCodeFields,
});
const checkpointSchema = z.object({
  checkpoint: z.object({
    state: z.literal('taken'),
    checkpointId: z.string().min(1).max(200),
    name: z.string().max(500),
    takenAt: z.string().min(1).max(40),
    expiresAt: z.string().min(1).max(40).nullable(),
    objects: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/)),
    records: z.number().nonnegative(),
    bytes: z.number().nonnegative(),
    requests: z.number().nonnegative(),
    added: z.array(checkpointNoteSchema),
    notHeld: z.array(checkpointNoteSchema),
  }),
});

/** A part's start: see `ForgeRunStore.beginPart`. */
const partSchema = z.object({
  part: z.object({ n: z.number().int().nonnegative(), startedAt: z.string().max(40).optional() }),
});

/** How a part ended, once its run is kept in the history. */
const endSchema = z.object({
  end: z.object({
    status: z.enum(['success', 'cancelled', 'failure', 'interrupted']),
    forgeId: z.string().min(1).max(200),
    /** When it ended, on the machine's clock. */
    at: z.string().max(40).optional(),
  }),
});

/** A line of a page written, as a journal of 1.50 kept it: the records it created. */
const pageSchema = z.object({
  object: objectSchema,
  created: z.array(z.tuple([idSchema, idSchema])),
});

/** The head of a journal: the run, its org, what it was started with. */
export type ForgeRunJournalHead = Pick<
  ForgeRunJournalRead,
  'journalId' | 'targetOrgId' | 'startedAt' | 'resume' | 'setupUnread' | 'runUserId'
>;

/** The user a head names, when it names a Salesforce id: it goes into a sweep's queries. */
function runUserOf(value: unknown): string | undefined {
  return idSchema.safeParse(value).success ? (value as string) : undefined;
}

/** Beside a journal, how its last part ended: read at once, where the journal is read whole. */
function endPathOf(filePath: string): string {
  return filePath.replace(/\.ndjson$/, '') + '.end.json';
}

/**
 * Beside a journal, the checkpoint its run took before its first write. Beside
 * it, not in it: the take comes while the run's store has the journal open,
 * and the store dates what it reads back by the offsets it counted itself, a
 * line it did not write shifting every one after it.
 */
function checkpointPathOf(filePath: string): string {
  return filePath.replace(/\.ndjson$/, '') + '.checkpoint.json';
}

/** Beside a journal, the ids of what the removals of one of its parts left: one per line. */
function leftPathOf(filePath: string, part: number): string {
  return `${filePath.replace(/\.ndjson$/, '')}.part${part}.left`;
}

/**
 * Beside a journal, what the removals of one of its parts left on records
 * they did not delete: the `LastModifiedDate` the org left on each, one
 * `id date` per line (`RunRemovalOutcome.stamps`).
 */
function stampsPathOf(filePath: string, part: number): string {
  return `${filePath.replace(/\.ndjson$/, '')}.part${part}.stamps`;
}

/** A date as the org writes one: what a stamp holds. */
const stampDateSchema = z
  .string()
  .max(40)
  .refine((value) => Number.isFinite(Date.parse(value)), 'not a date');

/** The record a line of a file of records left names. */
const idOn = (line: string): string | undefined =>
  idSchema.safeParse(line).success ? line : undefined;

/** The record a line of a file of stamps names, and its date. */
function stampOn(line: string): [id: string, date: string] | undefined {
  const [id, date] = line.split(' ');
  return idSchema.safeParse(id).success && stampDateSchema.safeParse(date).success
    ? [id, date]
    : undefined;
}

/** Ids written to a file of what removals left at a time. */
const LEFT_IDS_PER_WRITE = 10_000;

/** The ids of a part of a run whose summary keeps them in its journal, as its readers take them. */
export interface ForgeRunJournalIds {
  /** Source id to target id: every part's, the latest word on each. */
  table: Record<string, string>;
  /** What the part created, per object, in the order it created them. */
  createdByObject: Array<{ objectApiName: string; sourceIds: string[] }>;
  /** The source ids the part did not create: linked to, written over, or an earlier part's. */
  existing: string[];
  /**
   * The records the platform wrote with one the run created, as the part
   * marked them (`ForgeRunJournalRead.remap.withTheirRecord`).
   * Absent when none was.
   */
  withTheirRecord?: string[];
  /**
   * The records a Bulk API job of the part wrote that no row was matched to,
   * by target id (`ForgeRunJournalRead.unattributed`), but those a row of any
   * part was matched to since. Absent when there were none.
   */
  unattributed?: ForgeRemovalPlan['objects'];
  /** The rows the run was to write and did not (`ForgeRunJournalRead.rowsLeft`). Absent when none is known. */
  rowsLeft?: ForgeRowsLeft[];
  /** Whether a line that says what the run did does not read: the records it names are in none of these. */
  linesUnread?: true;
}

/** How a part of a run ended; `interrupted` for one a closed window stopped, recorded once found. */
export type ForgeRunPartEnd = z.infer<typeof endSchema>['end']['status'];

/** What a journal says of its run, read from its lines. */
export interface ForgeRunJournalRead {
  journalId: string;
  targetOrgId: string;
  startedAt: string;
  /** What the run was started with; absent from a journal kept before runs could be resumed. */
  resume?: ForgeRunResumeHead;
  /**
   * What the journal says of that and does not read, by where it is and why:
   * `resume` is then without it, or absent.
   */
  setupUnread?: string;
  /** Whether a line that says what the run did does not read. */
  linesUnread?: true;
  /**
   * The user the run writes as, by Salesforce id; absent from a journal kept
   * before runs named it, or of a run that could not read it.
   */
  runUserId?: string;
  /**
   * The checkpoint the run took before its first write, as kept beside the
   * journal; absent when it took none, and from a journal kept before runs
   * named it.
   */
  checkpoint?: RunCheckpointTaken;
  /**
   * Of a clone from the records a query chose, its roots as the journal
   * names them, the last named (`ForgeRunStore.nameRoots`): what a part that
   * takes the run up writes, and what its history says the run cloned —
   * "37 Account (query)". The head is written before they are read, so they
   * are a line of their own. Absent from any other run.
   */
  roots?: StoredRoots;
  /** Parts the run has had. */
  parts: number;
  /** How the last part ended, and when; absent while it has not, or since a window closed under it. */
  lastEnd?: { status: ForgeRunPartEnd; forgeId: string; at?: string };
  /** When the last part began, as its line says; the run's start for a journal of 1.50. */
  partStartedAt: string;
  /** How the part before the last ended, when there is one. */
  endBefore?: { status: ForgeRunPartEnd; forgeId: string };
  /** The run it retries, by its `forgeId`; absent from one that retries none, and from journals kept before. */
  retryOf?: string;
  /** What the last part created, in the order a removal takes it, by target id. */
  created: ForgeRemovalPlan['objects'];
  /**
   * What the last part created and linked to, by source id, as a run's
   * history entry keeps it: the records it created per object, in the order
   * it created them, and those it linked to.
   */
  remap: {
    table: Record<string, string>;
    createdByObject: Array<{ objectApiName: string; sourceIds: string[] }>;
    linked: string[];
    /**
     * Of `linked`, those an upsert matched by their external id and wrote
     * over, per object. Absent when none was.
     */
    updatedByObject?: Array<{ objectApiName: string; sourceIds: string[] }>;
    /**
     * The records the platform wrote with one the run created, as the parts
     * read marked them (`ForgeRunStore.withTheirRecord`): a person account's
     * contact, of `linked`, which goes with its account; an email's task, of
     * `createdByObject`. What a run's summary lists under
     * `withTheirRecordSourceIds`. Absent when none was.
     */
    withTheirRecord?: string[];
  };
  /**
   * The records a Bulk API job of the parts read wrote that no row was
   * matched to (`createdUnattributed`), by target id, per object: the run's
   * all the same, though no source id maps to them, which a removal read from
   * `remap` takes with the rest of their object. A record a mapping of the
   * parts names is left out. Absent when there is none.
   */
  unattributed?: ForgeRemovalPlan['objects'];
  /**
   * Per object, the rows the run was to write once a gate of it was passed
   * (`ForgeRunStore.owesRows`) and that no part wrote or linked, by source id.
   * Absent when there is none, and from a journal kept before 1.96.0.
   */
  rowsLeft?: ForgeRowsLeft[];
  /**
   * The relations of contacts the target held whose empty fields the parts
   * read filled (`ForgeRunStore.filled`): what a removal empties again.
   * Absent when there is none.
   */
  relationsFilled?: ForgeRelationFilled[];
  /** When the last update that filled one went, on the clock of the machine that ran it. */
  relationsFilledAt?: string;
  /**
   * When the target dated the updates of the relations the part took without
   * a field it refused (`ForgeRunStore.givenShort`). Absent when there was none.
   */
  relationsGivenShort?: ForgeRelationWrites;
  /**
   * Per object, the rows the parts read linked to what the platform wrote
   * itself with a record the run created, as each counted them
   * (`ForgeRunStore.writtenByThePlatform`): what a run's summary says under
   * `writtenByThePlatform`. Absent when none was counted.
   */
  writtenByThePlatform?: Array<{ objectApiName: string; rows: number }>;
}

/** A journal id as it goes into a file name: letters, digits, `_` and `-`. */
function fileSegment(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * What a run that writes has written, read and still owes, kept on disk as
 * it goes (see `ForgeRunStore`): a head line that names the run, the org it
 * writes to and what it was started with, then each part of the run — the
 * run, and every resumption of it — with what it created and linked to,
 * where each object's read stood, the lookups and statuses it owed, and
 * those it filled in.
 *
 * A run that ends in success records what it created in the run history, and
 * its journal goes — unless it mapped more records than the history keeps
 * the ids of (`HISTORY_IDS_BOUND`): its journal stays, ended, and holds them
 * for as long as the history or a removal plan names it. So does the journal
 * of a sample's run that did not write every record of its plan, for the
 * plan kept beside it, which a retry of the run writes again. One stopped by a
 * cancel or a failure is kept in the
 * history with its journal, which says where to resume it from, and how its
 * last part ended. One whose window closed under it — the extension host
 * stopped, the machine slept for good — leaves a journal whose last part has
 * no end: it is found the next time the runs are listed (`leftOver`), its
 * records offered for removal and the run for resumption.
 *
 * Ids alone, and the run's setup, never a value of a record — but for the
 * status a draft is owed; of each insert call, before it goes, its rows'
 * source ids and a fingerprint of what each writes, which holds none of it
 * (`ForgeRunStore.sent`). One file per run under the extension's storage
 * (`forge-runs/`).
 */
export class ForgeRunJournal {
  private readonly dir: string;
  private readonly draws: RunDraws;

  constructor(private readonly deps: ForgeRunJournalDeps) {
    this.dir = path.join(deps.storagePath, 'forge-runs');
    this.draws = new RunDraws(deps.storagePath);
  }

  /** The folder the journals and what goes with them are kept under: the extension's storage. */
  get storagePath(): string {
    return this.deps.storagePath;
  }

  /** The file of the journal `journalId`. */
  pathOf(journalId: string): string {
    return path.join(this.dir, `${fileSegment(journalId)}.ndjson`);
  }

  private filePath(journalId: string): string {
    return this.pathOf(journalId);
  }

  /**
   * Start the journal of a run about to write to `targetOrgId`, with what it
   * was started with when it can be resumed, and the run it retries: kept in
   * the history from its journal alone, a retry a closed window stopped named
   * none, and the removal of either read nothing of the other.
   */
  async begin(
    journalId: string,
    targetOrgId: string,
    startedAt: Date,
    resume?: ForgeRunResumeHead,
    runUserId?: string,
    retryOf?: string,
  ): Promise<void> {
    await this.deps.mkdir(this.dir);
    const user = runUserOf(runUserId);
    const head = {
      run: {
        journalId,
        targetOrgId,
        startedAt: startedAt.toISOString(),
        ...(resume ? { resume } : {}),
        ...(user ? { runUserId: user } : {}),
        ...(retryOf !== undefined ? { retryOf } : {}),
      },
    };
    await this.deps.appendFile(this.filePath(journalId), `${JSON.stringify(head)}\n`);
  }

  /**
   * Keep, beside the journal of a run, the checkpoint it took before its first
   * write, read back with the journal (`read`): a run kept from its journal
   * alone names it as the run's history entry does.
   */
  async keepCheckpoint(journalId: string, checkpoint: RunCheckpointTaken): Promise<void> {
    const line = checkpointSchema.safeParse({ checkpoint });
    if (!line.success) throw new Error(unreadWords(line.error, 'its checkpoint'));
    const filePath = checkpointPathOf(this.filePath(journalId));
    await this.deps.rm(filePath);
    await this.deps.appendFile(filePath, `${JSON.stringify(line.data)}\n`);
  }

  /** The checkpoint kept beside the journal at `filePath`, or undefined when none reads. */
  private async checkpointAt(filePath: string): Promise<RunCheckpointTaken | undefined> {
    return (await this.noteAt(checkpointPathOf(filePath), checkpointSchema))?.checkpoint;
  }

  /** The line a file beside a journal holds; undefined for no file, and for one that does not read, which is said. */
  private async noteAt<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
    for await (const line of this.deps.readLines(file)) {
      if (line.trim() === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        sayUnread(file, 'it is not JSON');
        return undefined;
      }
      return readKept(schema, value, file);
    }
    return undefined;
  }

  /** The lines of the journal at `filePath`, one at a time; none when it is not there. */
  linesAt(filePath: string): AsyncIterable<string> {
    return this.deps.readLines(filePath);
  }

  /**
   * These journals, but that what is added to the one at `filePath` — what a
   * reconciliation finds — is held in memory, and read by what is returned as
   * though the file held it: for a preview, which writes nothing.
   */
  addingInMemory(filePath: string): ForgeRunJournal {
    return new ForgeRunJournal(addedInMemory(this.deps, filePath));
  }

  /** The store the run under way writes its journal through: see `ForgeRunStore`. */
  open(journalId: string): ForgeRunStore {
    return this.openAt(this.filePath(journalId));
  }

  /** {@link open}, of the journal at `filePath`. */
  openAt(filePath: string): ForgeRunStore {
    return ForgeRunStore.open(this.deps.openRunFile(filePath));
  }

  /**
   * Look in the target for the rows of the insert calls the journal
   * `journalId` names no answer of — a process killed while one was under
   * way — and keep in the journal what was found (`reconcileInFlight`):
   * before a part takes the run up, or its records are removed.
   *
   * @param heard - What the run's summary or history entry names, for the
   *   calls whose answer the run heard and its journal could not take.
   */
  reconcile(
    journalId: string,
    target: InFlightTarget,
    heard?: HeardAnswers,
  ): Promise<InFlightReconciliation> {
    return this.reconcileAt(this.filePath(journalId), target, heard);
  }

  /**
   * {@link reconcile}, of the journal at `filePath`. Throws a
   * `JournalUnwrittenError` when the disk refuses what was found.
   */
  async reconcileAt(
    filePath: string,
    target: InFlightTarget,
    heard?: HeardAnswers,
  ): Promise<InFlightReconciliation> {
    const file = this.deps.openRunFile(filePath);
    const adding: RunFile = {
      size: () => file.size(),
      append: (text) => {
        try {
          file.append(text);
        } catch (err: unknown) {
          throw new JournalUnwrittenError(err);
        }
      },
      read: (offset, length) => file.read(offset, length),
      close: () => file.close(),
      key: file.key,
    };
    try {
      return await reconcileInFlight(adding, target, undefined, heard);
    } finally {
      file.close();
    }
  }

  /**
   * The records the first and the last writes of the journal at `filePath`
   * name, of every part, or of its part `part` alone when asked of one: the
   * first record it created, the last it created, and the last it wrote to
   * since — a lookup the second pass filled in, a status given back — with
   * the journal's last time on this machine's clock, and the articles it sent
   * to be published since that no answer came of. What a run taken back from
   * its journal alone is dated by, its summary saying no window
   * (`writtenBetween`), read from the target. None for a journal that names
   * no record it created.
   */
  writeBoundsAt(filePath: string, part?: number): JournalWriteBounds {
    const file = this.deps.openRunFile(filePath);
    try {
      let first: JournalCreated | undefined;
      let lastCreated: JournalCreated | undefined;
      const foundOf = new Set<string>();
      const firstOf = new Map<string, JournalCreated>();
      const lastOf = new Map<string, JournalCreated>();
      /** The part the lines read belong to: the first, before a line begins one. */
      let current = 0;
      let begun = false;
      /** When it began, or the run before the first says. */
      let since: string | undefined;
      /** When the part after the one asked of began. */
      let nextAt: string | undefined;
      let runUserId: string | undefined;
      /** The last records written to since they were created, the last first; one the second pass filled a lookup of is told by its id alone. */
      let updated: Array<{ objectApiName?: string; id: string }> = [];
      const wroteTo = (id: string, objectApiName?: string): void => {
        updated = [
          { id, ...(objectApiName ? { objectApiName } : {}) },
          ...updated.filter((record) => record.id !== id),
        ].slice(0, LAST_UPDATED_KEPT);
      };
      /** The articles sent to be published since the last write kept, no line saying what came of it. */
      const publishing = new Map<string, JournalRecord>();
      let lastAt = Number.NEGATIVE_INFINITY;
      let stoppedAt = Number.NEGATIVE_INFINITY;
      let jobEnded = Number.NEGATIVE_INFINITY;
      let calls: { at: number; lastAt: number } | undefined;
      // Of every part: one whose machine kept none is told by the nearest.
      const clock: ClockReading[] = [];
      const lastModified: ForgeLastModified[] = [];
      const changedAsItWrote: string[] = [];
      const statuses = new StatusesSentRead();
      const updates = new UpdatesSentRead();
      /** Each object the journal created records of, by the key prefix of their ids. */
      const objectOfPrefix = new Map<string, string>();
      for (const line of journalLines(file)) {
        const read = clockOf(line.text);
        if (read) {
          clock.push(read);
          continue;
        }
        const at = /"(?:startedAt|at)":"([^"]{10,40})"/.exec(line.text)?.[1];
        if (line.text.startsWith('{"run":')) {
          since = at;
          runUserId = runUserOf(/"runUserId":"([^"]*)"/.exec(line.text)?.[1]);
        } else if (line.text.startsWith('{"part":')) {
          if (begun) current++;
          begun = true;
          since = at ?? since;
          if (part !== undefined && current === part + 1) nextAt = at;
        }
        const asked = part === undefined || current === part;
        if (asked && statuses.take(line.text)) continue;
        if (asked && updates.take(line.text)) {
          // Some of what the run updates has no line of its own: a task, a relation.
          const { lastWritten } = updates;
          if (lastWritten) wroteTo(lastWritten.id, lastWritten.objectApiName);
          continue;
        }
        const publication = publicationOf(line.text);
        const sentAt = line.text.startsWith('["x"')
          ? /^\["x","[^"]*","[^"]*","([^"]+)"/.exec(line.text)?.[1]
          : publication?.at;
        // A job that ended after its sender stopped: by the org, and on this machine's clock.
        const ended = jobEndedTimesOf(line.text);
        for (const time of asked ? [at, sentAt, ended?.at] : []) {
          const epoch = time === undefined ? Number.NaN : Date.parse(time);
          if (!Number.isFinite(epoch)) continue;
          lastAt = Math.max(lastAt, epoch);
          if (
            time === sentAt ||
            (time === at && /^\{"end":(?!.*"status":"interrupted")/.test(line.text))
          ) {
            stoppedAt = Math.max(stoppedAt, epoch);
          }
          // A line that begins a part says no write of it.
          if (calls && !line.text.startsWith('{"part":')) {
            calls.lastAt = Math.max(calls.lastAt, epoch);
          } else if (!calls && time === sentAt) calls = { at: epoch, lastAt: epoch };
        }
        if (ended) {
          const epoch = Date.parse(ended.orgAt);
          if (asked && Number.isFinite(epoch)) jobEnded = Math.max(jobEnded, epoch);
          continue;
        }
        if (publication) {
          if (!asked) continue;
          const { objectApiName, id, at: sent } = publication;
          publishing.delete(id);
          if (
            sent !== undefined &&
            idSchema.safeParse(id).success &&
            objectSchema.safeParse(objectApiName).success
          ) {
            publishing.set(id, { objectApiName, id });
          }
          continue;
        }
        if (asked) lastModified.push(...(lastModifiedOf(line.text) ?? []));
        if (asked) changedAsItWrote.push(...(changedAsItWroteOf(line.text) ?? []));
        // What an earlier part created tells the object of a record this one filled a lookup of.
        if (!line.text.startsWith('["c"') && !(asked && /^\["[pg]"/.test(line.text))) continue;
        let value: unknown;
        try {
          value = JSON.parse(line.text);
        } catch {
          continue;
        }
        if (!Array.isArray(value)) continue;
        const [tag, a, b, c, how] = value as unknown[];
        if (tag === 'c') {
          if (!idSchema.safeParse(b).success || !objectSchema.safeParse(c).success) continue;
          objectOfPrefix.set(String(b).slice(0, 3), String(c));
          if (!asked) continue;
          const found = how === FOUND_AFTER_STOP || how === FOUND_OWING_KEPT;
          if (found) foundOf.add(String(c));
          const created: JournalCreated = {
            objectApiName: String(c),
            id: String(b),
            ...(since ? { since } : {}),
            ...(found ? { found } : {}),
          };
          first ??= created;
          lastCreated = created;
          if (!firstOf.has(created.objectApiName)) firstOf.set(created.objectApiName, created);
          lastOf.delete(created.objectApiName);
          lastOf.set(created.objectApiName, created);
        } else if (tag === 'g') {
          if (!idSchema.safeParse(b).success || !objectSchema.safeParse(a).success) continue;
          // Refused the draft, the record kept its status: nothing was written to it.
          if (c === STATUS_KEPT) continue;
          wroteTo(String(b), String(a));
          publishing.clear();
        } else if (idSchema.safeParse(a).success && c !== LEFT_AS_SET) {
          // A lookup someone had set was left as it was: nothing was written to its record.
          wroteTo(String(a));
        }
      }
      // Filled in for longer than the leeway a last line is given, the lookups
      // of its records dated no write of the run.
      if (updates.answeredAt) lastAt = Math.max(lastAt, Date.parse(updates.answeredAt));
      const lastUpdated = updated.flatMap(({ id, objectApiName }) => {
        const object = objectApiName ?? objectOfPrefix.get(id.slice(0, 3));
        return object ? [{ objectApiName: object, id }] : [];
      });
      return {
        ...(first ? { first } : {}),
        ...(lastCreated ? { lastCreated } : {}),
        ...(foundOf.size > 0 ? { foundOf: [...foundOf] } : {}),
        ...(first
          ? {
              ofEach: {
                first: [...firstOf.values()].slice(0, OBJECTS_DATED),
                last: [...lastOf.values()].reverse().slice(0, OBJECTS_DATED),
              },
            }
          : {}),
        ...(lastUpdated.length > 0 ? { lastUpdated } : {}),
        ...(publishing.size > 0
          ? { publishing: [...publishing.values()].slice(-PUBLICATIONS_READ) }
          : {}),
        ...(runUserId ? { runUserId } : {}),
        ...(Number.isFinite(lastAt) ? { lastAt: new Date(lastAt).toISOString() } : {}),
        ...(nextAt ? { nextAt } : {}),
        ...(Number.isFinite(stoppedAt) ? { stoppedAt: new Date(stoppedAt).toISOString() } : {}),
        ...(Number.isFinite(jobEnded) ? { jobEnded: new Date(jobEnded).toISOString() } : {}),
        ...(calls
          ? {
              calls: {
                at: new Date(calls.at).toISOString(),
                lastAt: new Date(calls.lastAt).toISOString(),
              },
            }
          : {}),
        ...(clock.length > 0 ? { clock } : {}),
        ...(lastModified.length > 0 ? { lastModified } : {}),
        ...(changedAsItWrote.length > 0 ? { changedAsItWrote } : {}),
        ...(statuses.unanswered ? { statusesSent: statuses.unanswered } : {}),
        ...updates.unanswered,
      };
    } finally {
      file.close();
    }
  }

  /**
   * When the target dated the writes of the run of the journal `journalId`,
   * every part of it (`writeBoundsAt`): from when the first record it created
   * was created to its last write — the last record it created, or, later, the
   * last it wrote to since, or an article it sent to be published whose answer
   * never came, as that record was last modified, no later than
   * `JOURNAL_LAST_WRITE_SLACK_MS` past the journal's last line allows.
   * None for a journal that names no record the target still holds.
   *
   * What a run taken back from its journal alone is dated by: a run a closed
   * window stopped, or a summary built from its journal. Dated by when its
   * part began, with no length, a run killed a minute in had every record
   * written past its tenth second kept by its removal as changed since.
   *
   * Asked for a part (`part`), it is that part's own: from the first record it
   * created to its last write, never past when the next part began. What a
   * removal of the part reads a change since against: the lookups a part
   * taking the run up filled in for it are told by what that part's lines
   * say of them (`laterPartsReader`). Read until the last write of the whole
   * run, what the run's user changed by hand between two parts went with the
   * first. A verification counts the records the run's user created in the
   * span against what the part wrote: it asks for the span of what the part
   * created alone (`scope` of `'part'`).
   *
   * A Bulk API job the run had closed when it stopped, read back since, ends
   * it no earlier than the job, as the org dated the job's end.
   *
   * With it goes when the run, or the part, stopped writing (`stoppedAt`),
   * for its removal to tell what someone changed before the last call landed,
   * and who had last modified its records as it ended (`lastModified`).
   */
  writtenBetween(
    journalId: string,
    target: JournalDatesTarget,
    part?: number,
    scope: 'run' | 'part' = 'run',
  ): Promise<ForgeWrittenBetween | undefined> {
    return this.writtenBetweenAt(this.filePath(journalId), target, part, scope);
  }

  /** {@link writtenBetween}, of the journal at `filePath`. */
  async writtenBetweenAt(
    filePath: string,
    target: JournalDatesTarget,
    part?: number,
    scope: 'run' | 'part' = 'run',
  ): Promise<ForgeWrittenBetween | undefined> {
    return datedByTarget(this.writeBoundsAt(filePath, part), target, scope);
  }

  /** The insert calls the journal `journalId` names no answer of: see {@link reconcile}. */
  callsInFlight(journalId: string): number {
    return this.callsInFlightAt(this.filePath(journalId));
  }

  /** The insert calls the journal at `filePath` names no answer of: see {@link reconcile}. */
  callsInFlightAt(filePath: string): number {
    const file = this.deps.openRunFile(filePath);
    try {
      return callsInFlight(file);
    } finally {
      file.close();
    }
  }

  /** Every source id the journal at `filePath` names a record of, under an object or none. */
  sourceIdsAt(filePath: string): Set<string> {
    const file = this.deps.openRunFile(filePath);
    try {
      return sourceIdsNamedIn(file);
    } finally {
      file.close();
    }
  }

  /** The objects of those calls, each once, in the order they went. */
  calledObjectsAt(filePath: string): string[] {
    const file = this.deps.openRunFile(filePath);
    try {
      return objectsInFlight(file);
    } finally {
      file.close();
    }
  }

  /** {@link openCallsAt}, of the journal `journalId`. */
  openCalls(journalId: string): OpenInsertCall[] {
    return this.openCallsAt(this.filePath(journalId));
  }

  /** Those calls, each with the rows of it no record is named of: see {@link openCallsOf}. */
  openCallsAt(filePath: string, named?: ReadonlySet<string>): OpenInsertCall[] {
    const file = this.deps.openRunFile(filePath);
    try {
      return openCallsOf(file, named);
    } finally {
      file.close();
    }
  }

  /** The rows of those calls no record is named of, by source id: see {@link rowsUnansweredIn}. */
  rowsUnansweredAt(
    filePath: string,
    since?: string,
  ): Array<{ objectApiName: string; sourceIds: string[] }> {
    const file = this.deps.openRunFile(filePath);
    try {
      return rowsUnansweredIn(file, since);
    } finally {
      file.close();
    }
  }

  /** When the rows `sourceIds` names of the journal at `filePath` were sent: see {@link rowsSentIn}. */
  rowsSentAt(
    filePath: string,
    sourceIds: ReadonlySet<string>,
  ): Map<string, { from: number; to: number }> {
    const file = this.deps.openRunFile(filePath);
    try {
      return rowsSentIn(file, sourceIds);
    } finally {
      file.close();
    }
  }

  /** Say how the last part of the run ended, once the run is in the history as `forgeId`. */
  stop(journalId: string, status: ForgeRunPartEnd, forgeId: string): Promise<void> {
    return this.stopAt(this.filePath(journalId), status, forgeId);
  }

  /**
   * {@link stop}, of the journal at `filePath`. A run that ended whole is taken
   * up no more: the key it made names up with goes there and then.
   */
  async stopAt(filePath: string, status: ForgeRunPartEnd, forgeId: string): Promise<void> {
    const line = `${JSON.stringify({ end: { status, forgeId, at: new Date().toISOString() } })}\n`;
    await this.deps.appendFile(filePath, line);
    await this.deps.rm(endPathOf(filePath));
    await this.deps.appendFile(endPathOf(filePath), line);
    if (status === 'success') await this.dropDraws(filePath);
  }

  /** A part resuming the run begins: its last part's end no longer stands. */
  resuming(journalId: string): Promise<void> {
    return this.resumingAt(this.filePath(journalId));
  }

  /** {@link resuming}, of the journal at `filePath`. */
  resumingAt(filePath: string): Promise<void> {
    return this.deps.rm(endPathOf(filePath));
  }

  /** How the last part of the run ended, or undefined while it has not, or the journal is gone. */
  lastEnd(journalId: string): Promise<ForgeRunJournalRead['lastEnd']> {
    return this.lastEndAt(this.filePath(journalId));
  }

  /** {@link lastEnd}, of the journal at `filePath`. */
  async lastEndAt(filePath: string): Promise<ForgeRunJournalRead['lastEnd']> {
    return (await this.noteAt(endPathOf(filePath), endSchema))?.end;
  }

  /**
   * The runs the parts of the journal `journalId` were kept in the history
   * as, by `forgeId`, as the end of each part names it: the parts of one run,
   * which are removed apart, and which a removal of one finds here when the
   * history has dropped the entries that tied them (`retryOf`). None when
   * the journal is gone, or is not that run's.
   *
   * Only a part's end is parsed: `stopAt` writes it as `{"end":…}`, and the
   * lines of records — most of a journal of a run past the bound — are
   * passed over unread.
   */
  async partsOf(journalId: string): Promise<string[]> {
    const named = new Set<string>();
    let head: z.infer<typeof headSchema>['run'] | undefined;
    for await (const line of this.deps.readLines(this.filePath(journalId))) {
      if (line.trim() === '') continue;
      if (!head) {
        try {
          const parsed = headSchema.safeParse(JSON.parse(line));
          if (!parsed.success || parsed.data.run.journalId !== journalId) return [];
          head = parsed.data.run;
        } catch {
          return [];
        }
        continue;
      }
      if (!line.startsWith('{"end":')) continue;
      try {
        const end = endSchema.safeParse(JSON.parse(line));
        if (end.success) named.add(end.data.end.forgeId);
      } catch {
        // The last line of a window that closed mid-write: the others stand.
      }
    }
    return [...named];
  }

  /**
   * What the part `part` of the journal `journalId` says of the records of
   * the parts before it. Those it wrote to beyond those it created, by target
   * id, each once (`WroteToRead`). How its writes found and left those they went to or under
   * (`StampsRead`). A part taking a run up fills in what the parts before it
   * owed: the history keeps it all on the part's entry
   * (`ForgeExecutionResult.wroteToEarlierParts`, `stampedAtResume`), for the
   * removals of those parts to read as the run's doing once the journal is
   * dropped. Nothing when the journal is gone, or is not that run's.
   */
  async saidOfEarlierParts(
    journalId: string,
    part: number,
  ): Promise<{ wrote: string[]; stamped?: ForgeStampedAtResume[] }> {
    const wrote = new WroteToRead();
    const stamps = new StampsRead();
    const nothing = { wrote: [] };
    let head = false;
    /** The part the lines read belong to: -1 before the first begins. */
    let current = -1;
    for await (const line of this.deps.readLines(this.filePath(journalId))) {
      if (line.trim() === '') continue;
      if (!head) {
        try {
          const parsed = headSchema.safeParse(JSON.parse(line));
          if (!parsed.success || parsed.data.run.journalId !== journalId) return nothing;
        } catch {
          return nothing;
        }
        head = true;
        continue;
      }
      if (line.startsWith('{"part":')) {
        current++;
        if (current > part) break;
        continue;
      }
      if (current === part && !stamps.take(line)) wrote.take(line);
    }
    const stamped = stamps.stamps;
    return { wrote: wrote.ids, ...(stamped ? { stamped } : {}) };
  }

  /** What a run leaves its key and its addresses under for the one that runs its failures again. */
  private leftToRetryOf(forgeId: string): string {
    return this.draws.leftToRetryOf(fileSegment(forgeId));
  }

  /**
   * Let go of what the run of the journal at `journalPath` made things up
   * with. A file the disk will not delete, held open by another program say,
   * is logged: it changes nothing of what the run did, nor of what it says.
   */
  private async dropDraws(journalPath: string): Promise<void> {
    for (const file of this.draws.pathsOf(journalPath)) await this.dropDrawn(file);
  }

  private async dropDrawn(file: string): Promise<void> {
    try {
      await this.deps.rm(file);
    } catch (err: unknown) {
      logger.warn(
        `Forge: ${file}, which a run made names up with, was not deleted (${extractErrorMessage(err)}). Delete it by hand.`,
      );
    }
  }

  /**
   * Leave the key of a run that did not write everything, and the addresses it gave, to the one that runs
   * its failures again, its own journal dropped or not; a retry that wrote all
   * that was left has no use for the one it was left.
   */
  async leaveKeyToRetry(
    journalId: string,
    { forgeId, status, retryOf }: { forgeId: string; status: string; retryOf?: string },
  ): Promise<void> {
    if (status !== 'success') {
      this.draws.carry(this.filePath(journalId), this.leftToRetryOf(forgeId));
    } else if (retryOf !== undefined) await this.dropDraws(this.leftToRetryOf(retryOf));
  }

  /**
   * Have the run `journalId`, which writes again what `retried` could not, make
   * names, addresses and numbers up as that one did.
   */
  drawAs(retried: { forgeId: string; journalId?: string }, journalId: string): void {
    const own = this.filePath(journalId);
    if (this.draws.carry(this.leftToRetryOf(retried.forgeId), own)) return;
    // Of a run stopped before its end, whose journal is kept with it.
    if (retried.journalId !== undefined) {
      this.draws.carry(this.filePath(retried.journalId), own);
    }
  }

  /** Drop the keys left to retry the runs that `named`, the history, names no longer. */
  async dropKeysToRetry(named: readonly string[]): Promise<void> {
    const kept = new Set(
      named.flatMap((forgeId) =>
        this.draws.pathsOf(this.leftToRetryOf(forgeId)).map((file) => path.basename(file)),
      ),
    );
    for (const name of await this.deps.listFiles(this.draws.dir)) {
      if (this.draws.isLeftToRetry(name) && !kept.has(name)) {
        await this.dropDrawn(path.join(this.draws.dir, name));
      }
    }
  }

  /** Drop the journal of a run that ended: the run history holds what it created. */
  async end(journalId: string): Promise<void> {
    const filePath = this.filePath(journalId);
    await this.deps.rm(filePath);
    await this.deps.rm(endPathOf(filePath));
    await this.deps.rm(checkpointPathOf(filePath));
    await this.dropDraws(filePath);
    await this.deps.rm(keyPathOf(filePath));
    // What the removals of its parts left, and stamped, goes with it.
    const prefix = `${path.basename(filePath).replace(/\.ndjson$/, '')}.part`;
    for (const name of await this.deps.listFiles(this.dir)) {
      if (name.startsWith(prefix) && (name.endsWith('.left') || name.endsWith('.stamps'))) {
        await this.deps.rm(path.join(this.dir, name));
      }
    }
    // So does the plan of the sample it wrote: the ids of a production's
    // records, kept no longer than the run they were drawn for.
    await this.deps.rmDir?.(runPlanDirOf(this.deps.storagePath, journalId));
  }

  /** The name of the file of the journal `journalId`, as {@link endedFiles} lists it. */
  fileNameOf(journalId: string): string {
    return `${fileSegment(journalId)}.ndjson`;
  }

  /** Of the journals `journalIds`, those that are there. */
  async present(journalIds: readonly string[]): Promise<Set<string>> {
    const names = new Set(await this.deps.listFiles(this.dir));
    return new Set(journalIds.filter((journalId) => names.has(this.fileNameOf(journalId))));
  }

  /**
   * The journals whose last part ended, by the name of their file: those a
   * run kept for its history entry, which says why — taken up where it
   * stopped, or its ids read from there.
   */
  async endedFiles(): Promise<string[]> {
    const names = await this.deps.listFiles(this.dir);
    const ended = new Set(names.filter((name) => name.endsWith('.end.json')));
    return names.filter(
      (name) => name.endsWith('.ndjson') && ended.has(name.replace(/\.ndjson$/, '.end.json')),
    );
  }

  /** Forget the journal whose file is `fileName`, as {@link forget} does. */
  async forgetFile(fileName: string): Promise<void> {
    const filePath = path.join(this.dir, fileName);
    const head = await this.headAt(filePath);
    if (head) await this.end(head.journalId);
    else {
      await this.deps.rm(filePath);
      await this.deps.rm(endPathOf(filePath));
      await this.deps.rm(checkpointPathOf(filePath));
      await this.dropDraws(filePath);
      await this.deps.rm(keyPathOf(filePath));
    }
  }

  /**
   * The ids of the part `part` of the journal `journalId`, for a reader of a
   * run whose summary keeps them there: every part's table, what this part
   * created, and the rest as records it did not create — what its summary
   * would have held. Undefined when the journal is gone, or is not that run's.
   */
  async idsOf(journalId: string, part: number): Promise<ForgeRunJournalIds | undefined> {
    const filePath = this.filePath(journalId);
    const all = await this.readAt(filePath, 'all');
    if (all?.journalId !== journalId) return undefined;
    const mine = await this.readAt(filePath, part);
    if (!mine) return undefined;
    const created = new Set(mine.remap.createdByObject.flatMap(({ sourceIds }) => sourceIds));
    const ofNoRow = new Set((all.unattributed ?? []).flatMap(({ ids }) => ids));
    const unattributed = (mine.unattributed ?? [])
      .map((object) => ({ ...object, ids: object.ids.filter((id) => ofNoRow.has(id)) }))
      .filter(({ ids }) => ids.length > 0);
    return {
      table: all.remap.table,
      createdByObject: mine.remap.createdByObject,
      existing: Object.keys(all.remap.table).filter((sourceId) => !created.has(sourceId)),
      ...(mine.remap.withTheirRecord ? { withTheirRecord: mine.remap.withTheirRecord } : {}),
      ...(unattributed.length > 0 ? { unattributed } : {}),
      ...(all.rowsLeft ? { rowsLeft: all.rowsLeft } : {}),
      ...(all.linesUnread ? { linesUnread: true } : {}),
    };
  }

  /**
   * Keep, beside the journal, the target ids of the records the removals of
   * its part `part` left: what the next removal sets out to take, which the
   * history entry counts and does not hold.
   */
  async keepLeft(journalId: string, part: number, ids: readonly string[]): Promise<void> {
    const filePath = leftPathOf(this.filePath(journalId), part);
    const unread = await this.unreadBeside(filePath, idOn);
    await this.deps.rm(filePath);
    for (let at = 0; at < ids.length; at += LEFT_IDS_PER_WRITE) {
      await this.deps.appendFile(
        filePath,
        `${ids.slice(at, at + LEFT_IDS_PER_WRITE).join('\n')}\n`,
      );
    }
    // A removal that left none leaves a file that says so.
    if (ids.length === 0 || unread.length > 0) {
      await this.deps.appendFile(filePath, unread.map((line) => `${line}\n`).join(''));
    }
  }

  /**
   * What each line of a file beside a journal holds, as `read` reads it; one
   * it does not read is said, and given to `unread`.
   */
  private async *linesBeside<T>(
    filePath: string,
    read: (line: string) => T | undefined,
    unread: string[] = [],
  ): AsyncGenerator<T> {
    for await (const text of this.deps.readLines(filePath)) {
      const line = text.trim();
      if (line === '') continue;
      const held = read(line);
      if (held === undefined) {
        unread.push(line);
        sayUnread(`A line of ${filePath}`, 'it names no record');
      } else yield held;
    }
  }

  /** The lines of a file beside a journal that `read` does not read: what is written in its place keeps them. */
  private async unreadBeside(filePath: string, read: (line: string) => unknown): Promise<string[]> {
    const unread: string[] = [];
    if (!(await this.deps.listFiles(this.dir)).includes(path.basename(filePath))) return unread;
    const lines = this.linesBeside(filePath, read, unread);
    while (!(await lines.next()).done);
    return unread;
  }

  /**
   * The records the part `part` of the journal `journalId` created that its
   * removals have not taken (`keepLeft`), as a removal takes them, read from
   * the journal a page at a time (`JournalPart`): what {@link idsOf} and
   * {@link leftOf} give whole, holding no id. With `all`, every record the
   * part created, whatever its removals took: once an undo of a checkpoint's
   * rewind brought back what a removal had found gone. Undefined when the
   * journal is gone or is not that run's, and for a journal of 1.50, read
   * whole. `close` lets the journal's file go, once the removal is through.
   */
  async recordsOf(
    journalId: string,
    part: number,
    all = false,
  ): Promise<{ records: RunRecords; close: () => void } | undefined> {
    if (!(await this.head(journalId))) return undefined;
    const left = all ? undefined : await this.leftKeysOf(journalId, part);
    const file = this.deps.openRunFile(this.filePath(journalId));
    const read = JournalPart.read(file, part);
    if (!read) {
      file.close();
      return undefined;
    }
    return { records: read.runRecords(left), close: () => file.close() };
  }

  /**
   * The relations the part `part` of the journal `journalId` filled fields of
   * (`ForgeRunJournalRead.relationsFilled`), its records left unread.
   * Undefined when the journal is gone or is not that run's.
   */
  async relationsFilledOf(
    journalId: string,
    part: number,
  ): Promise<ForgeRelationFilled[] | undefined> {
    if (!(await this.head(journalId))) return undefined;
    const filled = new RelationsFilledRead();
    let current = -1;
    for await (const line of this.deps.readLines(this.filePath(journalId))) {
      if (line.startsWith('{"part"')) current++;
      if (current === part) filled.take(line);
    }
    return filled.relations;
  }

  /**
   * The rows of the Id map of the part `part` of the journal `journalId`,
   * read from the journal as they are written (`JournalPart.idMapRows`): the
   * rows {@link idsOf} gives whole. Undefined as for {@link recordsOf}.
   */
  async idMapRowsOf(
    journalId: string,
    part: number,
  ): Promise<{ rows: Iterable<IdMapRow>; close: () => void } | undefined> {
    if (!(await this.head(journalId))) return undefined;
    const file = this.deps.openRunFile(this.filePath(journalId));
    const read = JournalPart.read(file, part);
    if (!read) {
      file.close();
      return undefined;
    }
    return { rows: read.idMapRows(), close: () => file.close() };
  }

  /**
   * The keys of the records the removals of the part `part` left, as
   * {@link keepLeft} kept them, a few bytes each and no id; undefined when no
   * removal left any record of it, or the file is gone.
   */
  async leftKeysOf(journalId: string, part: number): Promise<HashedKeys | undefined> {
    const filePath = leftPathOf(this.filePath(journalId), part);
    const names = await this.deps.listFiles(this.dir);
    if (!names.includes(path.basename(filePath))) return undefined;
    const keys = new HashedKeys();
    for await (const id of this.linesBeside(filePath, idOn)) keys.add(id.slice(0, 15));
    return keys;
  }

  /**
   * Keep, beside the journal, the records a removal of its part `part` left,
   * as a removal hands them over a page at a time (`RunRemovalOutcome.left`):
   * written beside the file it replaces, then put in its place. Says how many
   * it left of each object.
   */
  async keepLeftPages(
    journalId: string,
    part: number,
    pages: AsyncIterable<{ objectApiName: string; ids: readonly string[] }>,
  ): Promise<Array<{ objectApiName: string; count: number }>> {
    const filePath = leftPathOf(this.filePath(journalId), part);
    const rename = this.deps.rename;
    const written = rename ? `${filePath}.next` : filePath;
    const unread = await this.unreadBeside(filePath, idOn);
    await this.deps.rm(written);
    // A removal that left none leaves a file that says so.
    await this.deps.appendFile(written, unread.map((line) => `${line}\n`).join(''));
    const counts = new Map<string, number>();
    for await (const { objectApiName, ids } of pages) {
      if (ids.length === 0) continue;
      counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + ids.length);
      for (let at = 0; at < ids.length; at += LEFT_IDS_PER_WRITE) {
        await this.deps.appendFile(
          written,
          `${ids.slice(at, at + LEFT_IDS_PER_WRITE).join('\n')}\n`,
        );
      }
    }
    if (rename) await rename(written, filePath);
    return [...counts].map(([objectApiName, count]) => ({ objectApiName, count }));
  }

  /**
   * What the removals of the part `part` left on records they did not delete
   * (`RunRemovalOutcome.stamps`), kept beside the journal by
   * {@link keepStamps}: none when there is no file. A line that is not an id
   * and a date is left out, and said.
   */
  async stampsOf(journalId: string, part: number): Promise<Record<string, string>> {
    const filePath = stampsPathOf(this.filePath(journalId), part);
    const names = await this.deps.listFiles(this.dir);
    if (!names.includes(path.basename(filePath))) return {};
    const stamps: Record<string, string> = {};
    for await (const [id, date] of this.linesBeside(filePath, stampOn)) stamps[id] = date;
    return stamps;
  }

  /**
   * Keep, beside the journal, what a removal of its part `part` left on the
   * records it did not delete, over what earlier removals left: a run past
   * the bound keeps none of it in its history entry, which would hold an id
   * for each record a removal left stamped.
   */
  async keepStamps(
    journalId: string,
    part: number,
    stamps: Readonly<Record<string, string>>,
  ): Promise<void> {
    if (Object.keys(stamps).length === 0) return;
    const filePath = stampsPathOf(this.filePath(journalId), part);
    const all = Object.entries({ ...(await this.stampsOf(journalId, part)), ...stamps });
    const rename = this.deps.rename;
    const written = rename ? `${filePath}.next` : filePath;
    const unread = await this.unreadBeside(filePath, stampOn);
    await this.deps.rm(written);
    if (unread.length > 0) await this.deps.appendFile(written, `${unread.join('\n')}\n`);
    for (let at = 0; at < all.length; at += LEFT_IDS_PER_WRITE) {
      const lines = all.slice(at, at + LEFT_IDS_PER_WRITE).map(([id, date]) => `${id} ${date}`);
      await this.deps.appendFile(written, `${lines.join('\n')}\n`);
    }
    if (rename) await rename(written, filePath);
  }

  /**
   * The target ids the removals of the part `part` left, as {@link keepLeft}
   * kept them; undefined when no removal left any record of it, or the file
   * is gone. A line that is not an id is left out, and said.
   */
  async leftOf(journalId: string, part: number): Promise<string[] | undefined> {
    const filePath = leftPathOf(this.filePath(journalId), part);
    const names = await this.deps.listFiles(this.dir);
    if (!names.includes(path.basename(filePath))) return undefined;
    const ids: string[] = [];
    for await (const id of this.linesBeside(filePath, idOn)) ids.push(id);
    return ids;
  }

  /**
   * The head of the journal `journalId`: the run, its org, what it was started
   * with — read from its first line alone. Undefined when there is none.
   */
  async head(journalId: string): Promise<ForgeRunJournalHead | undefined> {
    const head = await this.headAt(this.filePath(journalId));
    return head?.journalId === journalId ? head : undefined;
  }

  /** {@link head}, of the journal at `filePath`. */
  async headAt(filePath: string): Promise<ForgeRunJournalHead | undefined> {
    for await (const line of this.deps.readLines(filePath)) {
      if (line.trim() === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return undefined;
      }
      const parsed = headSchema.safeParse(value);
      if (!parsed.success) return undefined;
      const { resume, runUserId, ...run } = parsed.data.run;
      const { setup, unread } = resumeOf(resume);
      const user = runUserOf(runUserId);
      return {
        ...run,
        ...(setup ? { resume: setup } : {}),
        ...(unread !== undefined ? { setupUnread: unread } : {}),
        ...(user ? { runUserId: user } : {}),
      };
    }
    return undefined;
  }

  /**
   * What of the first line of the file at `filePath` does not read as the
   * head of a run's journal, of one {@link headAt} reads none in; undefined
   * when there is no file there, or nothing in it.
   */
  async headUnread(filePath: string): Promise<string | undefined> {
    for await (const line of this.deps.readLines(filePath)) {
      if (line.trim() === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return 'its first line is not JSON';
      }
      const parsed = headSchema.safeParse(value);
      return parsed.success ? undefined : unreadWords(parsed.error);
    }
    return undefined;
  }

  /** What the journal `journalId` says of its run; undefined when there is none, or it is not one. */
  async read(journalId: string): Promise<ForgeRunJournalRead | undefined> {
    const names = await this.deps.listFiles(this.dir);
    const name = `${fileSegment(journalId)}.ndjson`;
    if (!names.includes(name)) return undefined;
    const read = await this.readAt(path.join(this.dir, name));
    return read?.journalId === journalId ? read : undefined;
  }

  /**
   * What the journal at `filePath` says of its run, and what its last part —
   * or every part, or the part of that index — created and linked to.
   */
  readAt(
    filePath: string,
    parts: 'last' | 'all' | number = 'last',
  ): Promise<ForgeRunJournalRead | undefined> {
    return this.readFile(filePath, parts);
  }

  /**
   * The journals whose last part never ended — a window closed under the
   * run — with what that part created: each, as a run stopped part way, to
   * remove, and, when its head says what the run was started with, to
   * resume. A line that is not what the journal writes is left out — the
   * last one of a window that closed mid-write among them — and the others
   * stand; a journal whose first line does not read as a run's is left out
   * whole, and said.
   *
   * @param running - The journals of runs under way, which are not left over.
   * @param onUnread - Told the file of each such journal, and what of it does not read.
   */
  async leftOver(
    running: ReadonlySet<string> = new Set(),
    onUnread = (file: string, why: string): void => sayUnread(`The journal ${file}`, why),
  ): Promise<ForgeRunJournalRead[]> {
    const found: ForgeRunJournalRead[] = [];
    const names = await this.deps.listFiles(this.dir);
    const ended = new Set(names.filter((name) => name.endsWith('.end.json')));
    for (const name of names) {
      if (!name.endsWith('.ndjson')) continue;
      // Ended, as the file beside it says: not read again at each listing.
      if (ended.has(name.replace(/\.ndjson$/, '.end.json'))) continue;
      const file = path.join(this.dir, name);
      const read = await this.readFile(file, 'last');
      if (!read) {
        const why = await this.headUnread(file);
        if (why !== undefined) onUnread(file, why);
        continue;
      }
      if (running.has(read.journalId) || read.lastEnd) continue;
      found.push(read);
    }
    return found;
  }

  /**
   * The removal plan of what the last part of a journal's run created, as
   * a run stopped part way: see `leftOver`. The records a Bulk API job of
   * it wrote that no row was matched to go with the rest of their object
   * (`withUnattributed`), as the command line removes them. Undefined when
   * it created nothing.
   */
  static planOf(
    read: ForgeRunJournalRead,
    forgeId: string = read.journalId,
  ): ForgeRemovalPlan | undefined {
    const objects = withUnattributed(read.created, read.unattributed);
    if (objects.length === 0) return undefined;
    return {
      forgeId,
      targetOrgId: read.targetOrgId,
      timestamp: read.startedAt,
      duration: 0,
      status: 'partial',
      objects,
      linked: 0,
    };
  }

  /** Forget the journal `journalId`, once what it held is kept elsewhere. */
  forget(journalId: string): Promise<void> {
    return this.end(journalId);
  }

  private async readFile(
    filePath: string,
    which: 'last' | 'all' | number,
  ): Promise<ForgeRunJournalRead | undefined> {
    let head: z.infer<typeof headSchema>['run'] | undefined;
    let parts = 0;
    let lastEnd: ForgeRunJournalRead['lastEnd'];
    let endBefore: ForgeRunJournalRead['lastEnd'];
    let partStartedAt: string | undefined;
    /** The last part's records, by source id: the latest word on each. */
    let table = new Map<
      string,
      { targetId: string; object: string; created: boolean; updated?: boolean }
    >();
    /** The records a job wrote that no row was matched to, by object, of the parts read. */
    let unattributed = new Map<string, Set<string>>();
    /** The source ids the parts read marked written with a record of the run. */
    let withTheirRecord = new Set<string>();
    /** Per object, the rows the parts read counted written by the platform with a record of the run. */
    let byThePlatform = new Map<string, number>();
    /** The relations the parts read filled fields of. */
    let filled = new RelationsFilledRead();
    let givenShort: ForgeRelationWrites | undefined;
    /** The roots of a clone from records, the last line that names them. */
    let roots: StoredRoots | undefined;
    /** The rows every part was to write, by source id, but those one wrote or linked. */
    const due = new Map<string, string>();
    let linesUnread = false;
    const newPart = (): void => {
      parts++;
      endBefore = lastEnd;
      lastEnd = undefined;
      if (which === 'last') {
        table = new Map();
        unattributed = new Map();
        withTheirRecord = new Set();
        byThePlatform = new Map();
        filled = new RelationsFilledRead();
        givenShort = undefined;
      }
    };
    /** Whether the part under way is one whose records are read. */
    const reading = (): boolean => typeof which !== 'number' || parts - 1 === which;
    for await (const line of this.deps.readLines(filePath)) {
      if (line.trim() === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue;
      }
      if (!head) {
        const parsed = headSchema.safeParse(value);
        if (!parsed.success) return undefined;
        head = parsed.data.run;
        continue;
      }
      if (Array.isArray(value)) {
        const unmatched = unattributedOf(line);
        if (unmatched) {
          if (!reading()) continue;
          const ids = unattributed.get(unmatched.object) ?? new Set<string>();
          for (const id of unmatched.ids) ids.add(id);
          unattributed.set(unmatched.object, ids);
          continue;
        }
        if (reading() && filled.take(line)) continue;
        const short = relationsGivenShortOf(line);
        if (short) {
          if (reading()) givenShort = givenShort ? relationWritesSum(givenShort, short) : short;
          continue;
        }
        const [tag, sourceId, targetId, object] = value as unknown[];
        // Read as linked to, a person account's contact the platform wrote
        // with the run's account was said to stay: a removal of the journal
        // said "10 record(s) the target already held … stay" of contacts that
        // went with their accounts.
        if (tag === WITH_THEIR_RECORD_TAG) {
          if (reading() && idSchema.safeParse(sourceId).success) {
            withTheirRecord.add(String(sourceId));
          }
          continue;
        }
        // `["b", object, rows]`: what the platform wrote with the run's records.
        if (tag === BY_THE_PLATFORM_TAG) {
          const [, objectApiName, rows] = value as unknown[];
          if (
            reading() &&
            typeof objectApiName === 'string' &&
            objectSchema.safeParse(objectApiName).success &&
            typeof rows === 'number' &&
            Number.isSafeInteger(rows) &&
            rows > 0
          ) {
            byThePlatform.set(objectApiName, (byThePlatform.get(objectApiName) ?? 0) + rows);
          }
          continue;
        }
        if (tag !== 'c' && tag !== 'e' && tag !== 'u') continue;
        due.delete(String(sourceId));
        if (!reading()) continue;
        if (!idSchema.safeParse(sourceId).success || !idSchema.safeParse(targetId).success) {
          linesUnread = true;
          sayUnread(`A record of the run in ${filePath}`, 'it is named by what is no record Id');
          continue;
        }
        table.set(String(sourceId), {
          targetId: String(targetId),
          object:
            typeof object === 'string' && objectSchema.safeParse(object).success ? object : '',
          created: tag === 'c',
          updated: tag === 'u',
        });
        continue;
      }
      if (typeof value === 'object' && value !== null && 'roots' in value) {
        roots = storedRootsOf((value as { roots: unknown }).roots) ?? roots;
        continue;
      }
      if (typeof value === 'object' && value !== null && 'due' in value) {
        const owed = rowsOwedOf(value);
        if (owed) for (const id of owed.sourceIds) due.set(id, owed.objectApiName);
        continue;
      }
      const part = partSchema.safeParse(value);
      if (part.success) {
        newPart();
        partStartedAt = part.data.part.startedAt;
        continue;
      }
      const end = endSchema.safeParse(value);
      if (end.success) {
        lastEnd = end.data.end;
        continue;
      }
      // A journal of 1.50: one part, its pages' records.
      const page = pageSchema.safeParse(value);
      if (page.success) {
        if (parts === 0) newPart();
        if (!reading()) continue;
        for (const [sourceId, targetId] of page.data.created) {
          table.set(sourceId, { targetId, object: page.data.object, created: true });
        }
        continue;
      }
      // The lines of other readers, passed over here, name none of these.
      if (typeof value === 'object' && value !== null) {
        const ours = ['part', 'end', 'created'].some((key) => key in value);
        if (ours) {
          linesUnread = true;
          sayUnknownLine(filePath, value);
        }
      }
    }
    if (!head) return undefined;
    const { setup: resume, unread: setupUnread } = resumeOf(head.resume);
    const runUserId = runUserOf(head.runUserId);
    const checkpoint = await this.checkpointAt(filePath);
    const idRemapTable: Record<string, string> = {};
    const byObject = new Map<string, string[]>();
    const updatedOf = new Map<string, string[]>();
    const linked: string[] = [];
    for (const [sourceId, { targetId, object, created, updated }] of table) {
      if (!object) continue;
      idRemapTable[sourceId] = targetId;
      if (!created) linked.push(sourceId);
      const kept = created ? byObject : updated ? updatedOf : undefined;
      if (!kept) continue;
      const ids = kept.get(object) ?? [];
      ids.push(sourceId);
      kept.set(object, ids);
    }
    const listed = (kept: ReadonlyMap<string, string[]>) =>
      [...kept].map(([objectApiName, sourceIds]) => ({ objectApiName, sourceIds }));
    const createdByObject = listed(byObject);
    const dueOf = new Map<string, string[]>();
    for (const [id, object] of due) {
      const ids = dueOf.get(object) ?? [];
      ids.push(id);
      dueOf.set(object, ids);
    }
    const ofThePlatform = Object.keys(idRemapTable).filter((id) => withTheirRecord.has(id));
    // A record a reconciliation matched to its row afterwards is among the
    // records created already: never taken twice. One a row was linked to
    // since — refused as its copy — is the job's all the same, so the run's.
    const mapped = new Set(
      [...table.values()]
        .filter(({ created }) => created)
        .map(({ targetId }) => targetId.slice(0, 15)),
    );
    const unmatched = [...unattributed]
      .map(([objectApiName, ids]) => ({
        objectApiName,
        ids: [...ids].filter((id) => !mapped.has(id.slice(0, 15))),
      }))
      .filter(({ ids }) => ids.length > 0);
    return {
      journalId: head.journalId,
      targetOrgId: head.targetOrgId,
      startedAt: head.startedAt,
      ...(resume ? { resume } : {}),
      ...(setupUnread !== undefined ? { setupUnread } : {}),
      ...(linesUnread ? { linesUnread } : {}),
      ...(runUserId ? { runUserId } : {}),
      ...(checkpoint ? { checkpoint } : {}),
      ...(roots ? { roots } : {}),
      parts,
      partStartedAt: partStartedAt ?? head.startedAt,
      ...(lastEnd ? { lastEnd } : {}),
      ...(endBefore ? { endBefore } : {}),
      ...(typeof head.retryOf === 'string' && head.retryOf ? { retryOf: head.retryOf } : {}),
      created: forgeRunCreatedRecords({
        idRemapTable,
        idRemapExisting: linked,
        idRemapCreated: createdByObject,
      }),
      remap: {
        table: idRemapTable,
        createdByObject,
        linked,
        ...(updatedOf.size > 0 ? { updatedByObject: listed(updatedOf) } : {}),
        ...(ofThePlatform.length > 0 ? { withTheirRecord: ofThePlatform } : {}),
      },
      ...(unmatched.length > 0 ? { unattributed: unmatched } : {}),
      ...(dueOf.size > 0 ? { rowsLeft: listed(dueOf) } : {}),
      ...(filled.relations.length > 0 ? { relationsFilled: filled.relations } : {}),
      ...(filled.filledAt !== undefined ? { relationsFilledAt: filled.filledAt } : {}),
      ...(givenShort ? { relationsGivenShort: givenShort } : {}),
      ...(byThePlatform.size > 0
        ? {
            writtenByThePlatform: [...byThePlatform].map(([objectApiName, rows]) => ({
              objectApiName,
              rows,
            })),
          }
        : {}),
    };
  }
}
