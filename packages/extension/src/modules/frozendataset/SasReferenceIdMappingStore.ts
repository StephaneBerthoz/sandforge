/**
 * Sas-persisted referenceId→Id mapping store — implements the engine
 * extension point {@link ReferenceIdMappingStore} (types.ts).
 *
 * Target-org automations may rewrite business identifiers at insert: the
 * ONLY reliable address of a loaded record is the real ID captured in the
 * DML outcome. This store persists that mapping
 * as JSON inside the sas (outside the repo, enforced by SasPathGuard) so
 * reloads and the PostLoadVerifier can resolve referenceIds to real IDs.
 *
 * It also keeps what the removal of a load needs and nothing else holds: which
 * of the mapped records the load created rather than linked — and which of
 * those it linked go with a record it created, as a person account's contact
 * goes with its account, a contact's direct relation with the contact, an
 * email's task with the email — when it ran —
 * by this machine's clock, and by the target's — as which user, and what
 * earlier removals of it did and their sweeps found made for it; and the same
 * of the loads before it that no reload purged, whose records are still in the
 * org. Record ids stay in the sas with the rest.
 *
 * One file per target org: a load into one org leaves the loads into another
 * named, for their removal, their reload and their verification.
 *
 * While a load writes, what each batch creates is kept beside the file, in a
 * journal of the load (`journal`), until the load's mapping is written: a load
 * whose process was killed is read back from its journal as a load that
 * stopped part way (`readWithJournals`), and removed or purged as one. Each
 * call is written down there before it goes: the call a killed load had under
 * way is read back too (`stoppedCalls`), for its removal to name it. How far
 * the target's clock stood ahead is written before the first, and what tells
 * the rows of a call that never answers beside the journal (`loadCallPrints`):
 * a load killed as its first call went, which names no record, is taken back by
 * them ({@link SasReferenceIdMappingStore.loadsToTakeBack}).
 * Each update of what it wrote is written down as well, a digest of its values
 * and never one of them: the records of the update it was killed during are
 * told from those someone changed since (`updatesSent`).
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as z from 'zod';
import type {
  ForgeLastModified,
  ForgeRemovalSpan,
  ForgeUndoMark,
  ForgeUpdateSent,
  ForgeWrittenBetween,
} from '@sandforge/shared';
import { LoadLineRefusedError } from '../../core/engine/callLines.js';
import {
  setFileAside,
  sayUnknownLine,
  sayUnread,
  unreadWords,
} from '../../core/storage/unreadKept.js';
import { ChangedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { lastModifiedSchema, removalCountSchema } from '../forge/changedWhileWriting.js';
import { SWEEP_MADE_PER_OBJECT } from '../forge/ForgeRemovalPlanStore.js';
import { UpdatesKept, UpdatesSentRead, unansweredShape } from '../forge/updatesSent.js';
import { CallsOut } from '../sync/callsOut.js';
import { CallPrintsOfRun, type WithCallPrints } from '../../core/common/callPrints.js';
import { readClock, type ClockReading } from '../sync/clockReadings.js';
import type { JobCreatedRead } from '../sync/inFlightJob.js';
import { THIS_HOST, writtenElsewhere, type RunWriterChecks } from '../sync/runWriter.js';
import {
  dropLoadPrints,
  holdsPrintedCalls,
  journalOfPrints,
  keepLoadPrints,
  loadPrintsPath,
  withLoadPrints,
} from './loadCallPrints.js';
import {
  LoadCallsTold,
  callDatingOf,
  callsOpenOf,
  callsUnansweredOf,
  isCall,
  withCallSettled,
  type CallDating,
  type CallsUnanswered,
  type JournalCall,
  type LoadCallSettledBy,
} from './loadOpenCalls.js';
import { SasPathGuard, orgFileKey } from './SasPathGuard.js';
import { SAS_FILE_WRITE, makeSasFolder } from './sasFolder.js';
import type {
  LoadCreatedRecords,
  LoadJournal,
  PersistedLoad,
  DeactivatedByReloads,
  PreviousLoad,
  ReferenceIdMappingStore,
} from './types.js';

/**
 * File name of the one mapping a sas kept, whichever org its load went to,
 * before mappings were kept per target org — and of the mapping of a store
 * bound to no org. A load into another org replaced it: the loads before it
 * were no longer named, and could not be removed or purged. Read for the org
 * it names while that org has no file of its own, then rewritten as that
 * org's file.
 */
export const REFERENCEID_MAPPING_FILENAME = 'referenceid-mapping.json';

/** The per-org file names, and the org each is of. */
export const PER_ORG_MAPPING = /^referenceid-mapping\.([A-Za-z0-9_-]{1,128})\.json$/;

/** The journal of a load into one registered org, and the org it is of: see {@link LoadJournal}. */
export const PER_ORG_JOURNAL =
  /^referenceid-mapping\.([A-Za-z0-9_-]{1,128})\.load-\d{1,16}\.ndjson$/;

/** A Salesforce id, as every id a journal holds is: they end up in deletes. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * The journals this process is writing now, by path: a load still under way,
 * whose records its own mapping will name once it ends. Never read as a load
 * that stopped.
 */
const JOURNALS_WRITING = new Set<string>();

/** The name of an object, as a journal line gives it. */
const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** One line of a journal: a batch's records, by key, with their ids. */
const journalBatchSchema = z.object({
  at: z.string().min(1).max(40),
  object: z.string().regex(OBJECT_NAME),
  created: z.array(z.tuple([z.string().min(1).max(400), z.string().regex(RECORD_ID)])).max(10_000),
  /**
   * Of records read back from a Bulk API job since: the job, when the org
   * dated its end, and `more` on every line of them but the last — cut short
   * between two, the job is read back again.
   */
  job: z.string().regex(RECORD_ID).optional(),
  jobEndedAt: z.string().min(1).max(40).optional(),
  more: z.literal(true).optional(),
});

/**
 * One line of a journal: a call about to go, of so many rows of an object;
 * with `job`, that call said again as the Bulk API job the org opened for it,
 * before the job is closed.
 */
const journalSendingSchema = z.object({
  at: z.string().min(1).max(40),
  object: z.string().regex(OBJECT_NAME),
  sending: z.number().int().positive().max(100_000_000),
  job: z.string().regex(RECORD_ID).optional(),
});

/** One line of a journal: the REST call of `at` broke once it was out, its answer never back. */
const journalBrokenSchema = z.object({
  at: z.string().min(1).max(40),
  object: z.string().regex(OBJECT_NAME),
  broken: z.number().int().positive().max(100_000_000),
});

/** What settled a call, as the lines of a journal and the file name it. */
const settledBySchema = z.enum(['sweep', 'sweep-list', 'accepted', 'job']);

/**
 * A line a removal adds to the journal of a load that stopped during a call,
 * once that call is settled ({@link LoadCallSettledBy}): the call stays in
 * the journal, which dates the load by it, and no step names it again.
 */
const journalCallSettledSchema = z.object({
  callSettled: z.object({
    object: z.string().regex(OBJECT_NAME),
    /** The date of the call it settles, as the call's own line gives it. */
    at: z.string().min(1).max(40),
    by: settledBySchema,
    /** When, on this machine's clock. */
    settledAt: z.string().min(1).max(40),
  }),
});

/** How far the target's clock stood ahead of this machine's, read before the load's first call goes. */
const clockReadingSchema = z.object({
  at: z.string().min(1).max(40),
  ahead: z.number().finite(),
});
const journalClockSchema = z.object({ clock: clockReadingSchema });

/** One line of a journal: records someone changed while a call of the load waited to go again. */
const journalChangedSchema = z.object({ changedAsItWrote: z.array(z.string().regex(RECORD_ID)) });

/** Records of the load someone else had changed before it wrote to them again: see {@link LoadJournal.changedBefore}. */
const journalChangedBeforeSchema = z.object({ changedBefore: lastModifiedSchema.element });

/** The last line a load writes in a journal it leaves behind: the load is over, though its process may go on. */
const journalEndedSchema = z.object({ loadEnded: z.string().min(1).max(40) });

/** The first line of a journal: the load and the process writing it. */
const journalHeadSchema = z.object({
  journal: z.object({
    startedAt: z.string().min(1).max(40),
    pid: z.number().int().positive(),
    runUserId: z.string().regex(RECORD_ID).optional(),
    /** The Organization Id the target answered with; absent from journals written before it was kept. */
    organizationId: z.string().regex(RECORD_ID).optional(),
    /**
     * Set by a journal that names each Bulk API job by its id before the job
     * is closed: a call with no job after it is a REST call, or a job the org
     * never processed.
     */
    jobsNamed: z.literal(true).optional(),
  }),
});

/** A journal read back: its load, and the calls it names with no answer. */
interface JournalRead extends CallsUnanswered {
  startedAt: string;
  pid: number;
  /**
   * When the load last wrote a line, by the dates its lines give: a call that
   * went, a batch that answered. Absent for a load that said no call.
   */
  lastWriteAt?: string;
  /** When the load ended, of one that said so: no process writes it any more, the one it names included. */
  endedAt?: string;
  /** The org the load wrote to, when its journal says it. */
  organizationId?: string;
  /** The user the load wrote as, when its journal says it. */
  runUserId?: string;
  /** When its first call went, of a journal that said it. */
  firstSentAt?: string;
  /** How far the target's clock stood ahead as the load began to write, when its journal says it. */
  clock?: ClockReading[];
  /** Absent for a journal that names no record the load created. */
  load?: LoadPayload;
  /** Whether it holds a whole line this version does not know. */
  unknownLine?: true;
}

/**
 * When a load's first call went and its last that created records answered,
 * on this machine's clock, as its journal dates them: what a sweep sets the
 * org's clock against before it settles the call the load stopped during
 * (`settleCoveredCall`). Its span alone — from when it began, to when that
 * call went — let a clock moved since by about the time between the call's
 * last answer and the call pass the check.
 */
export interface LoadCallsSpan {
  first: string;
  last: string;
}

/** The later of two dates, either missing. */
function laterOf(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * A journal read back: its records by key, what it created per object in the
 * order it wrote them, the call under way when it stopped — the last one said
 * with no answer after it —, and every other call no answer came for
 * (`LoadCallsTold`). Undefined for a journal that names no load.
 */
function readJournal(text: string): JournalRead | undefined {
  let head: z.infer<typeof journalHeadSchema>['journal'] | undefined;
  const mapping: Record<string, string> = {};
  const byObject = new Map<string, string[]>();
  let last: string | undefined;
  /** When the first call went, of a journal that said its first call before it went. */
  let firstSent: string | undefined;
  /** Whether a batch answered before any call was said: a journal written before calls were. */
  let answeredUnsaid = false;
  let calls = new LoadCallsTold(false);
  let jobEndedAt: string | undefined;
  let lastWriteAt: string | undefined;
  let loadEnded: string | undefined;
  let unknownLine = false;
  const clock: ClockReading[] = [];
  const theirs = new ChangedAsItWrote();
  const changedBefore: ForgeLastModified[] = [];
  const updates = new UpdatesSentRead();
  for (const line of text.split('\n')) {
    if (line.trim() === '' || (head && updates.take(line))) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      // A line a killed process cut short.
      continue;
    }
    if (!head) {
      const parsed = journalHeadSchema.safeParse(value);
      if (parsed.success) {
        head = parsed.data.journal;
        calls = new LoadCallsTold(head.jobsNamed === true);
      }
      continue;
    }
    const sending = journalSendingSchema.safeParse(value);
    if (sending.success) {
      const { object, sending: rows, at, job } = sending.data;
      calls.sending(object, rows, at, job);
      lastWriteAt = laterOf(lastWriteAt, at);
      if (!answeredUnsaid) firstSent ??= at;
      continue;
    }
    const broken = journalBrokenSchema.safeParse(value);
    if (broken.success) {
      calls.broke(broken.data.object, broken.data.broken, broken.data.at);
      continue;
    }
    // Settled since: the call stays, and dates the load, but is no longer
    // under way. The mark is no write of the load: a removal's, a sweep's.
    const settled = journalCallSettledSchema.safeParse(value);
    if (settled.success) {
      const { object, at, by, settledAt } = settled.data.callSettled;
      calls.settled(object, at, { by, settledAt });
      continue;
    }
    const reading = journalClockSchema.safeParse(value);
    if (reading.success) {
      clock.push(reading.data.clock);
      continue;
    }
    const changed = journalChangedSchema.safeParse(value);
    if (changed.success) {
      theirs.tell('', changed.data.changedAsItWrote);
      continue;
    }
    const found = journalChangedBeforeSchema.safeParse(value);
    if (found.success) {
      changedBefore.push(found.data.changedBefore);
      continue;
    }
    const over = journalEndedSchema.safeParse(value);
    if (over.success) {
      loadEnded = over.data.loadEnded;
      continue;
    }
    const batch = journalBatchSchema.safeParse(value);
    if (!batch.success) {
      unknownLine = true;
      sayUnknownLine(`the journal of the load begun ${head.startedAt}`, value);
      continue;
    }
    lastWriteAt = laterOf(lastWriteAt, batch.data.at);
    if (firstSent === undefined) answeredUnsaid = true;
    // Answered: the call said before it is no longer under way. Read back
    // from its job since, that job is, whatever was said after it.
    if (batch.data.job === undefined) calls.answered();
    else if (!batch.data.more) calls.jobAnswered(batch.data.job);
    if (batch.data.created.length === 0) continue;
    jobEndedAt = laterOf(jobEndedAt, batch.data.jobEndedAt);
    const keys = byObject.get(batch.data.object) ?? [];
    for (const [key, id] of batch.data.created) {
      if (!Object.prototype.hasOwnProperty.call(mapping, key)) keys.push(key);
      mapping[key] = id;
    }
    byObject.set(batch.data.object, keys);
    // The records of a job read back since are dated when it went: the load
    // is named by its last write, which reading a job back does not move.
    last = laterOf(last, batch.data.at);
  }
  if (!head) return undefined;
  // The load was writing until the last of its updates answered: ended with
  // its last insert, what it filled in after that read as changed since.
  const { answeredAt } = updates;
  lastWriteAt = laterOf(lastWriteAt, answeredAt);
  const unanswered = calls.ofAStoppedLoad();
  const read: JournalRead = {
    startedAt: head.startedAt,
    pid: head.pid,
    ...(lastWriteAt !== undefined ? { lastWriteAt } : {}),
    ...(loadEnded !== undefined ? { endedAt: loadEnded } : {}),
    ...(head.organizationId ? { organizationId: head.organizationId } : {}),
    ...(unknownLine ? { unknownLine } : {}),
    ...(head.runUserId ? { runUserId: head.runUserId } : {}),
    ...(firstSent !== undefined ? { firstSentAt: firstSent } : {}),
    ...(clock.length > 0 ? { clock } : {}),
    ...unanswered,
  };
  if (last === undefined || Object.keys(mapping).length === 0) return read;
  // Its last write is the last call no answer came for, when one is: what
  // the target took of it, it took after the call went.
  const endedAt = callsUnansweredOf(unanswered).reduce(
    (latest, call) => laterOf(latest, call.at) ?? latest,
    laterOf(last, answeredAt) ?? last,
  );
  return {
    ...read,
    load: {
      updatedAt: endedAt,
      mapping,
      created: [...byObject]
        .filter(([, keys]) => keys.length > 0)
        .map(([objectApiName, referenceIds]) => ({ objectApiName, referenceIds })),
      load: { startedAt: head.startedAt, endedAt },
      // Its first write no later than its first call's line, or, of a journal
      // that did not say it, than the load's start; its last no earlier than
      // the answer of its last call that created records.
      calls: { first: firstSent ?? head.startedAt, last },
      ...(clock.length > 0 ? { clock } : {}),
      ...(changedBefore.length > 0 ? { changedBefore } : {}),
      ...(head.runUserId ? { runUserId: head.runUserId } : {}),
      ...theirs.kept,
      // Kept with the load once a mapping holds it: its journal then goes,
      // and the call with it, which a removal or a reload never named again.
      ...unanswered,
      ...(jobEndedAt !== undefined ? { jobEndedAt } : {}),
      ...updates.unanswered,
    },
  };
}

/**
 * A journal read back as the load it was writing: its records by key, what it
 * created per object in the order it wrote them, from when it began to its
 * last batch — or, killed during a call, to when that call went, the call
 * named under `inFlight`. Undefined for a journal that names no load, or no
 * record: a load killed during its first call is no load to purge or to
 * verify, and its journal names the call alone (`stoppedCalls`), which its
 * removal takes back once the target's clock dates it ({@link callsAloneOf}).
 */
export function loadOfJournal(
  text: string,
): { load: LoadPayload; startedAt: string; pid: number; inFlight?: JournalCall } | undefined {
  const read = readJournal(text);
  if (!read?.load) return undefined;
  const { load, startedAt, pid, inFlight } = read;
  return { load, startedAt, pid, ...(inFlight ? { inFlight } : {}) };
}

/**
 * A load whose journal names a call no answer came for and no record, as its
 * removal takes it back: with none of its own to delete, for what its sweep
 * finds of the call, whose window the target's clock dates as it stood before
 * the call went, and whose rows are told by their prints. Written before the
 * clock was kept, the journal dates nothing, and the person's word alone settles
 * its call. Named by its last call. Undefined for a journal that names records,
 * or holds no call open.
 */
function callsAloneOf(read: JournalRead, orgId: string): RecordedLoad | undefined {
  const calls = callsUnansweredOf(read);
  if (read.load || callsOpenOf(read).length === 0) return undefined;
  const first = read.firstSentAt ?? calls[0].at;
  return {
    orgId,
    mapping: new Map(),
    created: [],
    startedAt: read.startedAt,
    endedAt: calls.reduce((latest, call) => laterOf(latest, call.at) ?? latest, calls[0].at),
    ...(read.inFlight ? { inFlight: read.inFlight } : {}),
    ...(read.unanswered ? { unanswered: read.unanswered } : {}),
    calls: { first, last: first },
    ...(read.clock ? { clock: read.clock } : {}),
    ...(read.runUserId ? { runUserId: read.runUserId } : {}),
    removalStamps: {},
    removalSpans: [],
    callsAlone: true,
  };
}

/**
 * A load whose process stopped during a call, the call as its journal names
 * it: see {@link SasReferenceIdMappingStore.stoppedCalls}.
 */
export interface StoppedCall {
  call: JournalCall;
  /** When the load began, on this machine's clock. */
  startedAt: string;
  /**
   * The journal that names the call, in the sas; absent once the mapping
   * holds the load, and the call with it.
   */
  journal?: string;
  /**
   * The load its journal is read as, named as {@link RecordedLoad.endedAt}
   * names it. Absent for a load stopped before it named a record it created,
   * which no reload reads.
   */
  loadedAt?: string;
  /**
   * Of a load stopped before it named a record it created, what its removal
   * names it by ({@link RecordedLoad.endedAt}): see {@link RecordedLoad.callsAlone}.
   */
  asLoad?: string;
  /** When a removal of the load last ran, once one did: what it took of the call is recorded nowhere. */
  removedAt?: string;
  /** Of a Bulk API job just asked about that stays open: what the org said of it (`readLoadJobs`). */
  jobRead?: JobCreatedRead;
  /**
   * When the load's first call went and its last that created records
   * answered ({@link LoadCallsSpan}); absent for a load that named no record,
   * and for one kept in the file before loads kept it.
   */
  calls?: LoadCallsSpan;
  /**
   * Set while the load's mapping still names records it created: read in the
   * org or its recycle bin, they date the call's window, which a sweep then
   * looks through. Absent once a removal took them all back, and of a load
   * stopped before it named one: `datedBy` alone then dates that window.
   */
  namesRecords?: true;
  /** What dates it whatever became of those records ({@link CallDating}); absent when nothing does. */
  datedBy?: CallDating;
}

/** A load that stopped before its end: see {@link SasReferenceIdMappingStore.loadsAndCutShort}. */
export interface LoadCutShort {
  /** When the load began, on this machine's clock. */
  startedAt: string;
  /** The load as {@link RecordedLoad.endedAt} names it. */
  loadedAt?: string;
  /** The call it was killed during, that nothing settled. */
  call?: JournalCall;
}

/**
 * The journal of a load another process writes now: a load under way in
 * another window, or a load killed whose process id another process has
 * taken since, which reads the same.
 */
export interface LoadElsewhere {
  journal: string;
  pid: number;
  /** When the load began, on that machine's clock. */
  startedAt: string;
}

/** What a load reads of the loads of its sas into its org before it writes: see `openCalls`. */
export interface OpenCalls {
  stopped: StoppedCall[];
  elsewhere: LoadElsewhere[];
}

/** File name of the mapping of the loads into one registered org, inside the sas directory. */
export function referenceIdMappingFileName(orgId: string): string {
  return `referenceid-mapping.${orgFileKey(orgId)}.json`;
}

/**
 * The files of sas read, for their loads, without what of them does not read:
 * each is put aside, rather than written over or deleted, once a mapping holds
 * the loads it was read for.
 */
const READ_WITHOUT = new Set<string>();

/** Delete `file`, or put it aside when something of it was left out as it was read. */
async function letGo(file: string): Promise<void> {
  if (READ_WITHOUT.delete(file)) await setFileAside(file);
  else await fs.rm(file, { force: true });
}

/** The file as written, or `undefined` when there is none. */
async function readMappingFile(filePath: string): Promise<MappingFilePayload | undefined> {
  let content: string;
  try {
    content = await fs.readFile(filePath, 'utf8');
  } catch (err: unknown) {
    // Only an absent file is a first load. A file that exists but cannot
    // be read still raises: a mapping read as empty would re-insert
    // records that are already in the target org.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw err;
  }
  let payload: MappingFilePayload;
  try {
    payload = JSON.parse(content) as MappingFilePayload;
  } catch (err: unknown) {
    // Read as a parse error, the file said nothing of where it is, nor of
    // what to do: a load, a reload, a removal and a sweep all stopped on it.
    // Read again as a load or a removal ends, it cannot say nothing was written.
    throw new Error(
      `The mapping of the loads of this sas, ${filePath}, does not read as JSON: a write of it ` +
        'was cut short. Put back a copy of it from a backup of the sas; without one, move it ' +
        'out of the sas: the loads it recorded are then no longer known, and the records they ' +
        'created stay in the org until you delete them or refresh the sandbox.',
      { cause: err },
    );
  }
  // Left out in silence, the part was gone with the next write of the file:
  // of what a load created, no removal and no reload took it any more.
  const { needed, apart } = partsUnread(payload);
  for (const why of apart) sayUnread(`A part of the mapping of the loads of ${filePath}`, why);
  if (apart.length > 0) READ_WITHOUT.add(filePath);
  const [unread] = needed;
  if (unread !== undefined) {
    throw new Error(
      `The mapping of the loads of this sas, ${filePath}, holds what does not read: ${unread}. ` +
        'The next write of it would lose that. Put back a copy of it from a backup of the sas; ' +
        'without one, move it out of the sas: the loads it recorded are then no longer known, ' +
        'and the records they created stay in the org until you delete them or refresh the ' +
        'sandbox.',
    );
  }
  return payload;
}

/**
 * The registered orgs a sas holds a mapping of, each once, sorted: one per
 * file kept per org, and the org the one file of before names while it has no
 * file of its own. None when the sas does not exist yet.
 */
export async function mappedOrgIds(sasDir: string, guard: SasPathGuard): Promise<string[]> {
  const dir = guard.assertOutsideRepo(sasDir);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  // An org whose only load stopped part way has its journal and no mapping.
  const orgs = new Set(
    names.flatMap(
      (name) => PER_ORG_MAPPING.exec(name)?.[1] ?? PER_ORG_JOURNAL.exec(name)?.[1] ?? [],
    ),
  );
  if (names.includes(REFERENCEID_MAPPING_FILENAME)) {
    const single = await readMappingFile(
      guard.assertOutsideRepo(path.join(dir, REFERENCEID_MAPPING_FILENAME)),
    );
    const orgId = single?.orgId;
    if (typeof orgId === 'string' && namesAFile(orgId)) orgs.add(orgId);
  }
  return [...orgs].sort();
}

/** Whether a file of the sas can be named after an org id: see {@link orgFileKey}. */
function namesAFile(orgId: string): boolean {
  try {
    orgFileKey(orgId);
    return true;
  } catch {
    return false;
  }
}

/** What the file keeps of one load: the last one, or one before it. */
interface LoadPayload {
  /** When the load's mapping was last written. */
  updatedAt: string;
  /** referenceId → real target ID. */
  mapping: Record<string, string>;
  /**
   * Per object, the keys of the mapping whose records the load created —
   * inserted, or a technical placeholder — in the order it wrote them; for a
   * reload, first the records an earlier load created that it found again.
   * Every other key names a record it linked or reused. Absent from files
   * written before it was recorded.
   */
  created?: LoadCreatedRecords[];
  /**
   * When the load that wrote the mapping began, and when it wrote its last
   * record, on this machine's clock. Absent from files written before it was
   * recorded.
   */
  load?: { startedAt: string; endedAt: string };
  /**
   * When the target dated the records the load created, read back as it
   * ended. Absent when it created none, when not every date could be read,
   * and from files written before it was recorded.
   */
  writtenBetween?: ForgeWrittenBetween;
  /**
   * Of a load the target did not date as it ended — killed part way —, the
   * window the sweep of a removal, or of a reload, dated it by as it began:
   * from the records it created as the org dated them, to the call it was
   * killed during on the org's clock. Kept as it was dated, the first time,
   * and read as it is by every sweep after it: once the records that dated it
   * went, nothing else dates it. Absent from files written before it was kept.
   */
  sweepWindow?: ForgeWrittenBetween;
  /**
   * Once a removal of the records the load created deleted some, or found
   * some gone, cancelled or not: when the last one ended, and how many went
   * each way.
   */
  removal?: ForgeUndoMark;
  /**
   * What earlier removals of the load left on records they did not delete —
   * and the purges of reloads that set them to Draft for a delete that did
   * not come — by record id: the `LastModifiedDate` the org left on each.
   */
  removalStamps?: Record<string, string>;
  /** When earlier removals of the load that wrote to the org ran, and as which user. */
  removalSpans?: ForgeRemovalSpan[];
  /**
   * When the last load that took records of this one began: its reload purged
   * them, or kept them as its own. Absent while none did, and from files
   * written before it was recorded.
   */
  takenOverAt?: string;
  /**
   * The person accounts' contacts the load linked to the one the platform
   * wrote with each account, by their key, each with the key of its account:
   * the platform deletes each with its account, and no removal sends its
   * delete. Absent when the load linked none, and from files written before
   * it was recorded.
   */
  personContacts?: Record<string, string>;
  /**
   * The other records the load linked to one the platform wrote with a record
   * of its own — a contact's direct relation to its account — by their key,
   * each with the key of that record: the platform deletes each with it, and
   * no removal sends its delete. An email's task is here too, and in `created`
   * for a removal to delete it. Absent when the load linked none, and from
   * files written before it was recorded.
   */
  withTheirRecord?: Record<string, string>;
  /** The user the load wrote as. Absent from files written before it was recorded. */
  runUserId?: string;
  /**
   * Its records someone changed while a call of the load, or of one after it,
   * waited to go again (`changedAsItWrote.ts`), by record id: changed since
   * the load for its removal, though the target dates them within it and
   * names the user it wrote as. Absent when no call told one.
   */
  changedAsItWrote?: string[];
  /**
   * What sweeps of the load's removals found the target's automation made for
   * it, by record id: tied to it once, those stay its own for the next sweep,
   * after the lookup that told it may be gone.
   */
  madeEarlier?: string[];
  /**
   * What those sweeps found made late for it and left, by record id: tied to
   * it once, those stay its own, late still, for the next sweep asked to take
   * what came late.
   */
  lateEarlier?: string[];
  /** Who had last modified what the first of those sweeps found, as it counted it. */
  countedEarlier?: ForgeLastModified[];
  /**
   * The call the load had under way when its process stopped, read from its
   * journal and kept once the mapping holds the load (`readJournal`), with
   * what settled it once something did. Absent for a load that ended, or
   * stopped between two calls.
   */
  inFlight?: JournalCall;
  /**
   * Every other call of the load no answer came for, the load ended or not:
   * one that broke once it was out, or a Bulk API job whose state could not
   * be read, each with what settled it once something did.
   */
  unanswered?: JournalCall[];
  /**
   * When its calls went and answered ({@link LoadCallsSpan}): of a load read
   * from its journal, or that ended with a call no answer came for.
   */
  calls?: LoadCallsSpan;
  /**
   * How far the target's clock stood ahead of this machine's as the load began
   * to write: of a load read from its journal, or that ended with a call no
   * answer came for, whose window it dates. Absent from files written before
   * it was kept.
   */
  clock?: ClockReading[];
  /**
   * The records of the load someone else had changed before it wrote to them
   * again, a lookup or a status: the target says the load changed them last.
   * Absent when it found none, and from files written before it was kept.
   */
  changedBefore?: ForgeLastModified[];
  /**
   * Once a Bulk API job of the load was read back by its id: when the org
   * dated its end. The load wrote until then, whatever stopped it before.
   */
  jobEndedAt?: string;
  /**
   * The updates of what it wrote the load had no answer of — the one it was
   * killed during, one that broke —, each record with a digest of what it was
   * sent (`updatesSent`): what one of them left is no change made since.
   */
  updatesSent?: ForgeUpdateSent[];
}

/** On-disk shape of the persisted mapping: the last load, and the ones it kept. */
interface MappingFilePayload extends LoadPayload {
  version: 1;
  /** Target org the mapping belongs to (informational guard rail). */
  orgId: string;
  /**
   * The id the target org answered with when the mapping was written. A
   * refreshed sandbox keeps its registered id and answers with a new one, so
   * this is what tells the records of the org it was from those of the org it
   * is. Absent from files written before it was recorded.
   */
  organizationId?: string;
  /**
   * The loads before the last one, newest first, whose created records no
   * reload purged or took over: the last load was not a reload, a pilot's
   * reload purges nothing, a reload stopped part way left the rest, and a
   * purge the target refused leaves what it refused. Each keeps what it
   * created and still has in the org, and its dates — or, for a load that
   * does not say what it created, its whole mapping, for the next reload to
   * judge. Absent when there is none.
   */
  earlier?: LoadPayload[];
  /**
   * What the reloads into this org deactivated in place, by the first fifteen
   * characters of each Id, and whether they are all there: see
   * {@link DeactivatedByReloads}. Absent from files written before it was
   * recorded.
   */
  deactivated?: { ids: string[]; whole: boolean };
}

/** The parts of a file the removal reads, each checked: the file comes back from disk. */
const createdSchema = z.array(
  z.object({ objectApiName: z.string(), referenceIds: z.array(z.string()) }),
);
const loadSpanSchema = z.object({ startedAt: z.string(), endedAt: z.string() });
const writtenBetweenSchema = z.object({ first: z.string(), last: z.string() });
const removalMarkSchema = z.object({
  removedAt: z.string(),
  deleted: z.number(),
  alreadyGone: z.number(),
  kept: z.number(),
  refused: z.number(),
  // Dropped on the read, what a cancel left unreached would read as taken,
  // and the load as removed whole.
  notReached: z.number().optional(),
});
const removalStampsSchema = z.record(z.string(), z.string());
const removalSpansSchema = z.array(
  z.object({
    first: z.string(),
    last: z.string(),
    userId: z.string(),
    // Read as anything else, it is left out alone: the next removal keeps more.
    counted: removalCountSchema.optional().catch(undefined),
    changedAsItWrote: z.array(z.string().regex(RECORD_ID)).optional().catch(undefined),
  }),
);
/** Keys of the mapping, each with the key of the record it goes with. */
const keyLinksSchema = z.record(z.string(), z.string());
const recordIdSchema = z.string().regex(RECORD_ID);
const journalCallSchema = z.object({
  objectApiName: z.string().regex(OBJECT_NAME),
  rows: z.number().int().positive(),
  at: z.string().min(1).max(40),
  job: z.string().regex(RECORD_ID).optional(),
  broke: z.literal(true).optional(),
  jobsNamed: z.literal(true).optional(),
  settlement: z
    .object({
      by: settledBySchema,
      settledAt: z.string().min(1).max(40),
    })
    .optional(),
});
const deactivatedSchema = z.object({ ids: z.array(z.string()), whole: z.boolean() });
const callsSpanSchema = z.object({
  first: z.string().min(1).max(40),
  last: z.string().min(1).max(40),
});

/** What a load keeps that its removal cannot do without: what it wrote, and what removals took. */
const NEEDED_PARTS: Readonly<Record<string, z.ZodType>> = {
  created: createdSchema,
  load: loadSpanSchema,
  writtenBetween: writtenBetweenSchema,
  removal: removalMarkSchema,
  removalStamps: removalStampsSchema,
  removalSpans: removalSpansSchema,
  personContacts: keyLinksSchema,
  withTheirRecord: keyLinksSchema,
  inFlight: journalCallSchema,
  unanswered: z.array(journalCallSchema).nonempty(),
  calls: callsSpanSchema,
};

/** What a sweep reads again of the org, or goes without. */
const PARTS_APART: Readonly<Record<string, z.ZodType>> = {
  sweepWindow: writtenBetweenSchema,
  runUserId: recordIdSchema,
  madeEarlier: z.array(recordIdSchema),
  lateEarlier: z.array(recordIdSchema),
  countedEarlier: lastModifiedSchema,
  clock: z.array(clockReadingSchema).nonempty(),
  changedBefore: lastModifiedSchema,
};

/** The parts of the loads of a file their schemas do not read, each by where it is and why. */
function partsUnread(payload: MappingFilePayload | null): { needed: string[]; apart: string[] } {
  if (typeof payload !== 'object' || payload === null) {
    return { needed: ['it is no mapping'], apart: [] };
  }
  const earlier: unknown[] = Array.isArray(payload.earlier) ? payload.earlier : [];
  const unreadOf = (parts: Readonly<Record<string, z.ZodType>>): string[] =>
    [payload, ...earlier].flatMap((load: unknown, at) =>
      Object.entries(parts).flatMap(([part, schema]) => {
        const value = (load as Record<string, unknown> | null)?.[part];
        const read = value === undefined ? undefined : schema.safeParse(value);
        if (!read || read.success) return [];
        return [unreadWords(read.error, at === 0 ? part : `earlier.${at - 1}.${part}`)];
      }),
    );
  return { needed: unreadOf(NEEDED_PARTS), apart: unreadOf(PARTS_APART) };
}

/** The value a schema reads in `value`, or undefined when it reads none. */
function readAs<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * One load as the file keeps it, each part read as its schema reads it: a
 * part that does not read is left out, a mapping entry that is no string too.
 */
function loadPartsOf(value: unknown): LoadPayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const mapping =
    typeof raw.mapping === 'object' && raw.mapping !== null
      ? Object.fromEntries(
          Object.entries(raw.mapping).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string',
          ),
        )
      : {};
  const created = readAs(createdSchema, raw.created);
  const load = readAs(loadSpanSchema, raw.load);
  const writtenBetween = readAs(writtenBetweenSchema, raw.writtenBetween);
  const sweepWindow = readAs(writtenBetweenSchema, raw.sweepWindow);
  const removal = readAs(removalMarkSchema, raw.removal);
  const removalStamps = readAs(removalStampsSchema, raw.removalStamps);
  const removalSpans = readAs(removalSpansSchema, raw.removalSpans);
  const personContacts = readAs(keyLinksSchema, raw.personContacts);
  const withTheirRecord = readAs(keyLinksSchema, raw.withTheirRecord);
  const runUserId = readAs(recordIdSchema, raw.runUserId);
  const changedAsItWrote = readAs(z.array(recordIdSchema), raw.changedAsItWrote);
  const madeEarlier = readAs(z.array(recordIdSchema), raw.madeEarlier);
  const lateEarlier = readAs(z.array(recordIdSchema), raw.lateEarlier);
  const countedEarlier = readAs(lastModifiedSchema, raw.countedEarlier);
  const inFlight = readAs(journalCallSchema, raw.inFlight);
  const unanswered = readAs(z.array(journalCallSchema).nonempty(), raw.unanswered);
  const calls = readAs(callsSpanSchema, raw.calls);
  const clock = readAs(z.array(clockReadingSchema).nonempty(), raw.clock);
  const changedBefore = readAs(lastModifiedSchema, raw.changedBefore);
  const jobEndedAt = readAs(z.string().min(1).max(40), raw.jobEndedAt);
  const takenOverAt = readAs(z.string().min(1).max(40), raw.takenOverAt);
  const updatesSent = readAs(unansweredShape.updatesSent, raw.updatesSent);
  return {
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    mapping,
    ...(created ? { created } : {}),
    ...(load ? { load } : {}),
    ...(writtenBetween ? { writtenBetween } : {}),
    ...(sweepWindow ? { sweepWindow } : {}),
    ...(removal ? { removal } : {}),
    ...(removalStamps ? { removalStamps } : {}),
    ...(removalSpans ? { removalSpans } : {}),
    ...(takenOverAt !== undefined ? { takenOverAt } : {}),
    ...(personContacts ? { personContacts } : {}),
    ...(withTheirRecord ? { withTheirRecord } : {}),
    ...(runUserId ? { runUserId } : {}),
    ...(changedAsItWrote ? { changedAsItWrote } : {}),
    ...(madeEarlier ? { madeEarlier } : {}),
    ...(lateEarlier ? { lateEarlier } : {}),
    ...(countedEarlier ? { countedEarlier } : {}),
    ...(inFlight ? { inFlight } : {}),
    ...(unanswered ? { unanswered } : {}),
    ...(calls ? { calls } : {}),
    ...(clock ? { clock } : {}),
    ...(changedBefore ? { changedBefore } : {}),
    ...(jobEndedAt !== undefined ? { jobEndedAt } : {}),
    ...(updatesSent ? { updatesSent } : {}),
  };
}

/** What a file says beside its loads, as a write that changes one of them carries it on. */
function headOf(
  payload: MappingFilePayload,
): Pick<MappingFilePayload, 'version' | 'orgId' | 'organizationId' | 'deactivated'> {
  const deactivated = readAs(deactivatedSchema, payload.deactivated);
  return {
    version: 1,
    orgId: typeof payload.orgId === 'string' ? payload.orgId : '',
    ...(payload.organizationId !== undefined ? { organizationId: payload.organizationId } : {}),
    ...(deactivated ? { deactivated } : {}),
  };
}

/** The loads the file keeps before the last one, each that reads. */
function earlierOf(payload: MappingFilePayload): LoadPayload[] {
  return Array.isArray(payload.earlier)
    ? payload.earlier.flatMap((entry) => loadPartsOf(entry) ?? [])
    : [];
}

/**
 * Whether a mapping about to be written holds something of the loads of
 * `payload`: one of them kept, or a record one created that this load found
 * again. Nothing of them left, nothing a reload of theirs deactivated hangs
 * from what the sas still names.
 */
function holdsSomeOf(
  payload: MappingFilePayload | undefined,
  kept: readonly LoadPayload[],
  mapping: ReadonlyMap<string, string>,
  load: PersistedLoad | undefined,
): boolean {
  if (kept.length > 0 || !load) return true;
  if (payload === undefined) return false;
  const before = new Set(
    [loadPartsOf(payload), ...earlierOf(payload)].flatMap((one) =>
      Object.values(one?.mapping ?? {}).map(recordKey),
    ),
  );
  return load.created.some(({ referenceIds }) =>
    referenceIds.some((key) => before.has(recordKey(mapping.get(key) ?? ''))),
  );
}

/** Which load a payload holds: when it wrote its last record, or when its mapping was written. */
function endedAtOf(load: LoadPayload): string {
  return load.load?.endedAt ?? load.updatedAt;
}

/** The loads a file holds, the last one first. */
function loadsIn(payload: MappingFilePayload): LoadPayload[] {
  const last = loadPartsOf(payload);
  return [...(last ? [last] : []), ...earlierOf(payload)];
}

/** When the last load a file holds wrote its last record. */
function lastWrittenOf(payload: MappingFilePayload): string {
  const [last] = loadsIn(payload);
  return last ? endedAtOf(last) : '';
}

/**
 * `own`, the file of the loads kept under `orgId`, with those of `others`
 * among them, by when each wrote its last record: what one file would hold
 * had they all been written to it.
 *
 * A sas used before 1.96.0 by the page and by the command line, on a sandbox
 * refreshed since it was registered, holds a file of each. Read apart, a
 * removal or a reload of one left the loads of the other in the org, and
 * named none of them. The newest load says which org they are of now, as with
 * the journals (`readWithJournals`): what a file says of another, one a
 * refresh replaced, is none of it. A load two of them hold, a write having
 * been cut short before the other file went, is `own`'s.
 */
function foldedIn(
  orgId: string,
  own: MappingFilePayload | undefined,
  others: ReadonlyArray<{ file: string; payload: MappingFilePayload }>,
): { payload: MappingFilePayload | undefined; folded: string[] } {
  const payloads = [...(own ? [own] : []), ...others.map(({ payload }) => payload)];
  const [newest] = payloads
    .filter(({ organizationId }) => organizationId !== undefined)
    .sort((a, b) => Date.parse(lastWrittenOf(b)) - Date.parse(lastWrittenOf(a)));
  const ofIt = ({ organizationId: org }: MappingFilePayload): boolean =>
    org === undefined || sameOrg(org, newest.organizationId ?? org);
  const same = others.filter(({ payload }) => ofIt(payload));
  if (same.length === 0) return { payload: own, folded: [] };
  const held = payloads.filter(ofIt);
  const loads = new Map<string, LoadPayload>();
  for (const load of held.flatMap(loadsIn)) {
    const key = `${load.load?.startedAt ?? ''} ${endedAtOf(load)}`;
    if (!loads.has(key)) loads.set(key, load);
  }
  const [last, ...earlier] = [...loads.values()].sort(
    (a, b) => Date.parse(endedAtOf(b)) - Date.parse(endedAtOf(a)),
  );
  const deactivated = held.map((read) => headOf(read).deactivated ?? { ids: [], whole: false });
  return {
    payload: {
      version: 1,
      orgId,
      ...(newest ? { organizationId: newest.organizationId } : {}),
      ...last,
      ...(earlier.length > 0 ? { earlier } : {}),
      deactivated: {
        ids: [...new Set(deactivated.flatMap(({ ids }) => ids))],
        whole: deactivated.every(({ whole }) => whole),
      },
    },
    folded: same.map(({ file }) => file),
  };
}

/**
 * The load a mapping file records, as its removal and the module status read
 * it, with the prints of the rows of its calls no answer came for.
 */
export interface RecordedLoad extends WithCallPrints {
  /** The registered org the load wrote to. */
  orgId: string;
  /** referenceId → real target ID. */
  mapping: ReadonlyMap<string, string>;
  /**
   * Per object, the keys whose records the load created, in the order it
   * wrote them. Undefined for a file written before loads kept it: its
   * created records cannot be told from the ones it linked.
   */
  created?: LoadCreatedRecords[];
  /** When the load began, on this machine's clock; undefined when the file does not say. */
  startedAt?: string;
  /**
   * When the load wrote its last record, on this machine's clock — or, for a
   * file that does not say, when the mapping was written. Names the load.
   */
  endedAt: string;
  /**
   * When the target dated the records the load created: what its removal
   * reads the load's span by. Undefined when the file does not say.
   */
  writtenBetween?: ForgeWrittenBetween;
  /** The window a sweep dated a load the target did not date by, kept: see {@link recordWindow}. */
  sweepWindow?: ForgeWrittenBetween;
  /**
   * The call the load was killed during, as its journal named it, settled or
   * not: the window of its sweep reaches it, and the sweep looks at its
   * object. Absent for a load that ended, or stopped between two calls.
   */
  inFlight?: JournalCall;
  /** Every other call of the load no answer came for, settled or not: see `LoadPayload.unanswered`. */
  unanswered?: JournalCall[];
  /** When its calls went and answered, as its journal dated them ({@link LoadCallsSpan}). */
  calls?: LoadCallsSpan;
  /** How far the target's clock stood ahead as the load began to write: see `LoadPayload.clock`. */
  clock?: readonly ClockReading[];
  /** Those someone else had changed before the load wrote to them again: see `LoadPayload.changedBefore`. */
  changedBefore?: readonly ForgeLastModified[];
  /** When the org dated the end of a Bulk API job of the load read back since: it wrote until then. */
  jobEndedAt?: string;
  /** The updates the load had no answer of: see `LoadPayload.updatesSent`. */
  updatesSent?: ForgeUpdateSent[];
  /**
   * Set once a removal of the records the load created deleted some, or found
   * some gone, cancelled or not. The load is still to remove while its
   * mapping names records the last removal left.
   */
  removal?: ForgeUndoMark;
  /**
   * What earlier removals of the load left on the records they did not delete,
   * and reloads on the records they set to Draft and did not delete.
   */
  removalStamps: Record<string, string>;
  /** When earlier removals of the load that wrote to the org ran, and as which user. */
  removalSpans: ForgeRemovalSpan[];
  /** When the last load that took records of this one began: see `LoadPayload.takenOverAt`. */
  takenOverAt?: string;
  /**
   * The person accounts' contacts the load linked, by their key, each with
   * the key of its account: they go with their account. Undefined when the
   * load linked none, or the file does not say.
   */
  personContacts?: Readonly<Record<string, string>>;
  /**
   * The other records the load linked that the platform wrote with one of
   * its records — a contact's direct relation, the tasks of an email — by
   * their key, each with the key of that record: they go with it, save the
   * tasks, which a removal deletes each by its own id (`created`). Undefined
   * when the load linked none, or the file does not say.
   */
  withTheirRecord?: Readonly<Record<string, string>>;
  /** The user the load wrote as. Undefined when the file does not say. */
  runUserId?: string;
  /** Its records someone changed as it wrote, by record id: see `LoadPayload.changedAsItWrote`. */
  changedAsItWrote?: readonly string[];
  /** What sweeps of its removals found made for the load, by record id: see `recordMade`. */
  madeEarlier?: readonly string[];
  /** What they found made late for it and left, by record id: see `recordMade`. */
  lateEarlier?: readonly string[];
  /** Who had last modified what the first of them found: see `recordMade`. */
  countedEarlier?: readonly ForgeLastModified[];
  /** Set for a load before the last one, which the last load kept. */
  earlier?: true;
  /**
   * Set for a load stopped before it named a record it created: its removal
   * has the records of its calls alone to take, by its sweep
   * ({@link SasReferenceIdMappingStore.loadsToTakeBack}).
   */
  callsAlone?: true;
}

/** What a removal of the load did, for the mapping to keep. */
export interface RecordedRemoval {
  /** The load's records that went, deleted or found gone: the mapping forgets them. */
  gone: readonly string[];
  /** What the removal left on records it did not delete, by id. */
  stamps: Readonly<Record<string, string>>;
  /** When it ran, when it wrote to the org. */
  span?: ForgeRemovalSpan;
  /**
   * Set when records went, cancelled or not: the removal is not offered again
   * once it left none, and is offered for what it left otherwise.
   */
  mark?: ForgeUndoMark;
}

/** Options of {@link SasReferenceIdMappingStore}. */
export interface SasReferenceIdMappingStoreOptions {
  /** Sas path guard — injected in tests, auto-detected otherwise. */
  guard?: SasPathGuard;
  /**
   * The registered target org: recorded in the file, and naming it — each
   * org's loads have a file of their own. Absent, the store is bound to no
   * org, and reads and writes the one file of the sas.
   */
  orgId?: string;
  /**
   * The other ids whose files of the sas hold loads into the same org
   * (`sasFilesOf`): read with the store's own as one history, and let go once
   * a file of its own is written that holds them.
   */
  alsoIn?: readonly string[];
  /**
   * The id the reader knows the org by, which the loads read are told by, when
   * its files are named after another (`sasFilesOf`).
   */
  toldAs?: string;
  /**
   * The id the target org answers with now (`Organization.Id`), or how to ask
   * it. Recorded on persist, and compared with the one recorded in the file
   * on load. Asked once, at the first read or write: a load reads nothing
   * from its target before the entry guards have passed.
   */
  organizationId?: string | (() => Promise<string | undefined>);
  /**
   * Asks the target its time, as SOAP `getServerTimestamp` says it: read once,
   * before a load's first call goes, and kept in its journal. Absent, the
   * journal says none.
   */
  serverTime?: () => Promise<string>;
  /** Clock injection for deterministic tests. */
  now?: () => Date;
  /** What is read of the machine to tell a load another process writes (`writtenElsewhere`). */
  writerChecks?: RunWriterChecks;
}

/** Whether two org ids name the same org: their first 15 characters, case included. */
function sameOrg(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * Of `links` — keys of the mapping, each with the key of the record it goes
 * with — the ones whose record the mapping still names, each dropped from
 * `mapping` with its record: the platform deleted it with that record.
 */
function linksLeft(
  links: Readonly<Record<string, string>> | undefined,
  mapping: Record<string, string>,
): Record<string, string> {
  const left: Record<string, string> = {};
  for (const [key, record] of Object.entries(links ?? {})) {
    if (!Object.prototype.hasOwnProperty.call(mapping, record)) delete mapping[key];
    else if (Object.prototype.hasOwnProperty.call(mapping, key)) left[key] = record;
  }
  return left;
}

/**
 * A load without the records `keys` names: forgotten by its mapping, by what
 * it created and by what removals left on them. What a removal took, what a
 * reload purged or took over as its own, is no longer this load's — nor is
 * what the platform deleted, or now holds, with one of them: the contact of a
 * person account with its account, a contact's direct relation with the
 * contact, an email's task with the email. No removal or purge names those,
 * and kept, each read as a record the load linked and a removal leaves in the
 * org.
 */
function withoutRecords(load: LoadPayload, keys: ReadonlySet<string>): LoadPayload {
  if (keys.size === 0) return load;
  const mapping = Object.fromEntries(
    Object.entries(load.mapping).filter(([, id]) => !keys.has(recordKey(id))),
  );
  // Person contacts first: a contact's direct relation goes with the contact,
  // which goes with its person account.
  const personContacts = linksLeft(load.personContacts, mapping);
  const withTheirRecord = linksLeft(load.withTheirRecord, mapping);
  const created = load.created
    ?.map(({ objectApiName, referenceIds }) => ({
      objectApiName,
      referenceIds: referenceIds.filter((key) =>
        Object.prototype.hasOwnProperty.call(mapping, key),
      ),
    }))
    .filter((object) => object.referenceIds.length > 0);
  const stamps = Object.fromEntries(
    Object.entries(load.removalStamps ?? {}).filter(([id]) => !keys.has(recordKey(id))),
  );
  const changed = load.changedAsItWrote?.filter((id) => !keys.has(recordKey(id))) ?? [];
  const changedBefore = load.changedBefore?.flatMap((found) => {
    const before = found.before?.filter(({ id }) => !keys.has(recordKey(id))) ?? [];
    return before.length > 0 ? [{ ...found, before }] : [];
  });
  // Copied, then the parts set afresh: a stamp of a record that went, spread
  // from the file as it was, would outlive the record.
  const next: LoadPayload = { ...load, mapping };
  delete next.changedBefore;
  delete next.removalStamps;
  delete next.changedAsItWrote;
  delete next.personContacts;
  delete next.withTheirRecord;
  return {
    ...next,
    ...(created ? { created } : {}),
    ...(changedBefore?.length ? { changedBefore } : {}),
    ...(Object.keys(stamps).length > 0 ? { removalStamps: stamps } : {}),
    ...(changed.length > 0 ? { changedAsItWrote: changed } : {}),
    ...(Object.keys(personContacts).length > 0 ? { personContacts } : {}),
    ...(Object.keys(withTheirRecord).length > 0 ? { withTheirRecord } : {}),
  };
}

/** `load`, with those of `changed` it names among its records someone changed as a load wrote. */
function withChanged<Load extends Pick<LoadPayload, 'mapping' | 'changedAsItWrote'>>(
  load: Load,
  changed: readonly string[],
): Load {
  if (changed.length === 0) return load;
  const named = new Set(Object.values(load.mapping).map(recordKey));
  const theirs = new ChangedAsItWrote();
  theirs.tell('', load.changedAsItWrote ?? []);
  theirs.tell(
    '',
    changed.filter((id) => named.has(recordKey(id))),
  );
  return { ...load, ...theirs.kept };
}

/**
 * Whether a load still has something a reload or a removal would look for:
 * a record it created — or, for one that does not say what it created, any
 * record at all, which the next reload judges.
 */
function stillNamesSome(load: LoadPayload): boolean {
  return load.created
    ? load.created.some((object) => object.referenceIds.length > 0)
    : Object.keys(load.mapping).length > 0;
}

/**
 * Whether a load holds a call no answer came for that nothing settled: kept
 * with it, whatever is left of its records, until its job, a sweep or the
 * person settles it. Let go with a load whose records all went, the call left
 * the sas unsettled, and no load was refused for it any more.
 */
function holdsACallOpen(load: LoadPayload): boolean {
  return callsOpenOf(load).length > 0;
}

/**
 * Reads and writes the referenceId→real-ID mapping in the sas.
 * `load()` tolerates a missing file (first load → empty mapping).
 */
export class SasReferenceIdMappingStore implements ReferenceIdMappingStore {
  private readonly guard: SasPathGuard;
  private readonly orgId: string;
  private readonly alsoIn: readonly string[];
  private readonly toldAs: string | undefined;
  private readonly askOrganizationId: () => Promise<string | undefined>;
  private organizationId: Promise<string | undefined> | undefined;
  private readonly serverTime: (() => Promise<string>) | undefined;
  private readonly now: () => Date;
  private readonly writerChecks: RunWriterChecks;

  constructor(
    private readonly sasDir: string,
    options?: SasReferenceIdMappingStoreOptions,
  ) {
    this.guard = options?.guard ?? new SasPathGuard();
    this.orgId = options?.orgId ?? '';
    this.alsoIn = options?.alsoIn ?? [];
    this.toldAs = options?.toldAs;
    const organizationId = options?.organizationId;
    this.askOrganizationId =
      typeof organizationId === 'function' ? organizationId : async () => organizationId;
    this.serverTime = options?.serverTime;
    this.now = options?.now ?? (() => new Date());
    this.writerChecks = { now: () => this.now().getTime(), ...options?.writerChecks };
  }

  /**
   * Absolute path of the mapping file (validated outside the repo): the file
   * of the loads into the store's org, or, for a store bound to no org, the
   * one file of the sas.
   */
  get filePath(): string {
    return this.guard.assertOutsideRepo(
      path.join(
        this.sasDir,
        this.orgId === '' ? REFERENCEID_MAPPING_FILENAME : referenceIdMappingFileName(this.orgId),
      ),
    );
  }

  /**
   * The one file the sas kept before mappings were kept per org, for a store
   * bound to an org: read for that org while it has no file of its own.
   */
  private get singleFilePath(): string | undefined {
    return this.orgId === ''
      ? undefined
      : this.guard.assertOutsideRepo(path.join(this.sasDir, REFERENCEID_MAPPING_FILENAME));
  }

  /** The name of the store's mapping file without its extension: what its journals are named after. */
  private get journalStem(): string {
    return this.orgId === ''
      ? 'referenceid-mapping'
      : `referenceid-mapping.${orgFileKey(this.orgId)}`;
  }

  /** The stems of the journals of the store's loads: its own, then those of the other ids of its org. */
  private get stems(): string[] {
    return [
      this.journalStem,
      ...this.alsoIn.map((orgId) => referenceIdMappingFileName(orgId).replace(/\.json$/, '')),
    ];
  }

  /** The journal of the load that began at `startedAt`, in the sas. */
  private journalPath(startedAt: Date | string, stem = this.journalStem): string {
    const at = typeof startedAt === 'string' ? Date.parse(startedAt) : startedAt.getTime();
    return this.guard.assertOutsideRepo(
      path.join(this.sasDir, `${stem}.load-${Math.max(0, Math.trunc(at))}.ndjson`),
    );
  }

  /** The journals the load that began at `startedAt` may have had: which id of the org named it, its load does not say. */
  private journalPathsOf(startedAt: string): string[] {
    return this.stems.map((stem) => this.journalPath(startedAt, stem));
  }

  /** The journals being retired once their load's mapping was written, by path. */
  private readonly retiring = new Map<string, () => Promise<void>>();

  /** What each journal being written says that its load's mapping is to keep, by path: its calls unanswered, what it found changed. */
  private readonly leftByJournal = new Map<
    string,
    () => CallsUnanswered & Pick<LoadPayload, 'calls' | 'clock' | 'changedBefore' | 'updatesSent'>
  >();

  /** The records someone changed as the load of each journal being written wrote, by path. */
  private readonly changedAsTheyWrote = new Map<string, ChangedAsItWrote>();

  /**
   * The journal of the load that begins at `startedAt`: see {@link LoadJournal}.
   * Its file is begun with the load's first call, and goes once the load's
   * mapping is written ({@link persist}), or once the load ends having created
   * nothing.
   */
  journal(startedAt: Date): LoadJournal {
    const file = this.journalPath(startedAt);
    let begun = false;
    let retired = false;
    let createdSome = false;
    /** Its calls as they go and answer: one waiting has its answer written, even with nothing. */
    const calls = new LoadCallsTold(true);
    /** The prints of the rows of those that went by REST, in a file beside the journal. */
    const prints = new CallPrintsOfRun();
    const printsFile = loadPrintsPath(file);
    let clock: ClockReading | undefined;
    let lastCreatedAt: string | undefined;
    let runUserId: string | undefined;
    /** Its calls while they are out, which a rewind of the org waits for. */
    let callsOut: CallsOut | undefined;
    let writes: Promise<void> = Promise.resolve();
    let failure: string | undefined;
    JOURNALS_WRITING.add(file);
    /**
     * Put `line` in the queue; resolves once it is in the file, or to why it
     * is not: an earlier write failed, this one did, or the journal went.
     *
     * @param printed - Of the line of a call, what the file of prints holds
     *   before it goes: on the disk with the line, so that a load killed as
     *   the call went has both.
     */
    const appendLine = (line: string, printed?: string): Promise<string | undefined> => {
      const kept = writes.then(async (): Promise<string | undefined> => {
        if (failure !== undefined) return failure;
        if (retired) return "the load's mapping was written, and its journal let go";
        try {
          if (!begun) {
            begun = true;
            await makeSasFolder(path.dirname(file));
            const organizationId = await this.organizationIdForAJournal();
            const org = { orgId: organizationId ?? this.orgId, runId: path.basename(file) };
            callsOut = new CallsOut({ ...org, by: 'load' });
            const head = {
              journal: {
                startedAt: startedAt.toISOString(),
                pid: process.pid,
                ...(runUserId ? { runUserId } : {}),
                ...(organizationId ? { organizationId } : {}),
                jobsNamed: true,
              },
            };
            await fs.appendFile(file, `${JSON.stringify(head)}\n`, SAS_FILE_WRITE);
            clock =
              this.serverTime &&
              (await readClock(this.serverTime, 'frozen load', () => this.now().getTime()));
            if (clock) {
              await fs.appendFile(file, `${JSON.stringify({ clock })}\n`, SAS_FILE_WRITE);
            }
          }
          if (printed !== undefined) await keepLoadPrints(printsFile, printed);
          await fs.appendFile(file, `${line}\n`, SAS_FILE_WRITE);
          return undefined;
        } catch (err: unknown) {
          failure = err instanceof Error ? err.message : String(err);
          return failure;
        }
      });
      writes = kept.then(() => undefined);
      return kept;
    };
    const append = (line: unknown, printed?: string): Promise<string | undefined> =>
      appendLine(JSON.stringify(line), printed);
    /** Between two calls, their file goes: kept while the journal still says one is out. */
    const letPrintsGo = (): void => {
      writes = writes.then(async () => {
        if (failure === undefined && prints.letGo()) await dropLoadPrints(printsFile);
      });
    };
    /** Its updates while they are out, a status given back told as any other value. */
    const updates = new UpdatesKept((line) => void appendLine(line), {
      statusesToo: true,
      now: this.now,
    });
    let updatesGone = 0;
    const retire = async (): Promise<void> => {
      await writes;
      retired = true;
      await fs.rm(file, { force: true });
    };
    this.retiring.set(file, retire);
    const theirs = ChangedAsItWrote.heard((_, ids) => void append({ changedAsItWrote: ids }));
    this.changedAsTheyWrote.set(file, theirs);
    const changedBefore: ForgeLastModified[] = [];
    this.leftByJournal.set(file, () => {
      const left = calls.ofAnEndedLoad();
      const { updatesSent } = updates.unanswered;
      const first = calls.firstSentAt ?? startedAt.toISOString();
      return {
        ...(left.unanswered
          ? {
              ...left,
              calls: { first, last: lastCreatedAt ?? first },
              ...(clock ? { clock: [clock] } : {}),
            }
          : {}),
        ...(changedBefore.length > 0 ? { changedBefore } : {}),
        ...(updatesSent ? { updatesSent } : {}),
      };
    });
    return {
      writtenAs: (userId) => {
        if (RECORD_ID.test(userId)) runUserId = userId;
      },
      changedBefore: (found) => {
        // Before it created one, it writes to records of the loads before it.
        if (!createdSome) return;
        changedBefore.push(found);
        void append({ changedBefore: found });
      },
      sending: (objectApiName, rows, jobId, sent) => {
        if (!OBJECT_NAME.test(objectApiName) || !Number.isInteger(rows) || rows <= 0) {
          return Promise.resolve();
        }
        const at = this.now().toISOString();
        const job = jobId !== undefined && RECORD_ID.test(jobId) ? jobId : undefined;
        calls.sending(objectApiName, rows, at, job);
        const line = append(
          {
            at,
            object: objectApiName,
            sending: rows,
            ...(job !== undefined ? { job } : {}),
          },
          prints.sending(objectApiName, at, job === undefined ? sent : undefined),
        ).then((notKept) => {
          if (notKept !== undefined) {
            calls.notSent();
            throw new LoadLineRefusedError(objectApiName, rows, notKept);
          }
          if (job !== undefined) callsOut?.opened(objectApiName, job);
          else callsOut?.goes({ doing: 'insert', objectApiName, rows });
        });
        // Waited on by the writer before the call goes; one that does not wait
        // yet leaves it, and a rejection nobody waits on raises nothing.
        line.catch(() => undefined);
        return line;
      },
      broken: (objectApiName, rows) => {
        if (!OBJECT_NAME.test(objectApiName) || !Number.isInteger(rows) || rows <= 0) return;
        const at = calls.last?.at ?? this.now().toISOString();
        calls.broke(objectApiName, rows, at);
        callsOut?.broke(objectApiName);
        prints.broke(objectApiName);
        void append({ at, object: objectApiName, broken: rows });
      },
      created: (objectApiName, records) => {
        const valid = records.filter(([key, id]) => key !== '' && RECORD_ID.test(id));
        const answering = calls.awaiting;
        calls.answered();
        callsOut?.answered(objectApiName);
        prints.answered(objectApiName);
        if (valid.length === 0) {
          // The call said before it answered, with nothing created: without
          // its line, it would be read as the call a killed load had under way.
          if (answering && OBJECT_NAME.test(objectApiName)) {
            void append({ at: this.now().toISOString(), object: objectApiName, created: [] });
            letPrintsGo();
          }
          return;
        }
        createdSome = true;
        lastCreatedAt = this.now().toISOString();
        for (let from = 0; from < valid.length; from += 10_000) {
          void append({
            at: lastCreatedAt,
            object: objectApiName,
            created: valid.slice(from, from + 10_000),
          });
        }
        letPrintsGo();
      },
      updating: (objectApiName, records) => {
        // Before its first insert, a load writes to the records of loads before it alone.
        if (calls.firstSentAt === undefined) return undefined;
        const kept = updates.goes(`${++updatesGone}`, objectApiName, records);
        const written = (): Promise<void> => writes;
        return {
          ...kept,
          line: written(),
          opened: (job) => {
            kept.opened(job);
            return written();
          },
        };
      },
      unanswered: () => calls.ofAnEndedLoad().unanswered ?? [],
      flush: async () => {
        await writes;
        return failure;
      },
      close: async () => {
        theirs.stop();
        await writes;
        this.retiring.delete(file);
        this.leftByJournal.delete(file);
        // The records of every call that answered are named by their ids: those
        // of the calls that broke alone are left to know by their prints.
        const printed = prints.ended();
        if (printed === 'none') await dropLoadPrints(printsFile);
        else if (printed !== undefined) await keepLoadPrints(printsFile, printed);
        this.changedAsTheyWrote.delete(file);
        // Kept when it names records, or a call no answer came for, that no
        // mapping holds: a load that stopped.
        const named = createdSome || calls.ofAnEndedLoad().unanswered !== undefined;
        if (retired || !named) await fs.rm(file, { force: true });
        else {
          // Its process may go on for days, a window's: without this line,
          // another one read the load as under way there, and refused the word
          // that settles its call. On a line of its own, after one a full disk
          // cut short; not written, the journal is judged by its process.
          const over = `\n${JSON.stringify({ loadEnded: this.now().toISOString() })}\n`;
          await fs.appendFile(file, over, SAS_FILE_WRITE).catch(() => undefined);
        }
        retired = true;
        JOURNALS_WRITING.delete(file);
      },
    };
  }

  /**
   * The calls the loads of the store had under way when their process
   * stopped, the newest first: each written down before it went, with no
   * answer after it. Of a load that names records, the call is its own
   * (`loadedAt`), read from its journal or, once a mapping holds the load —
   * a removal of it, a load after it —, from the file. Of a load stopped
   * during the call that would have named its first record, the call is all
   * its journal says: no reload purges such a load, and its removal, which
   * names it by its call (`asLoad`), has what the call wrote alone to take.
   * A call settled is none of them, nor one of an org the target no longer
   * is, as the file or the journal names it (`writtenToAnotherOrg`: asked of
   * the target only by a store told how to ask it). A journal that cannot be read fails the read:
   * it may name a call.
   */
  async stoppedCalls(): Promise<StoppedCall[]> {
    return (await this.openCallsRead()).stopped;
  }

  /**
   * What a load of the store reads before it writes ({@link stoppedCalls}),
   * from one read of the sas: the calls the loads stopped during that
   * nothing settled, and the loads another process writes now — under way
   * elsewhere, or a load killed whose process id another process has taken
   * since, which reads the same. A journal read once, and that read failing,
   * fails the whole read: read twice, a journal that could not be read the
   * first time was no load and no call, and the load went on.
   */
  async openCalls(): Promise<OpenCalls> {
    return this.openCallsRead();
  }

  private async openCallsRead(): Promise<OpenCalls> {
    const unread: string[] = [];
    const elsewhere: LoadElsewhere[] = [];
    const { payload, scanned } = await this.readWithJournals({ unread, elsewhere });
    if (unread.length > 0) {
      throw new Error(`The journal ${unread.join(', ')} of a load could not be read`);
    }
    const loads = payload ? [loadPartsOf(payload), ...earlierOf(payload)] : [];
    const recorded = loads.filter((load): load is LoadPayload => load !== undefined);
    // The journals read as loads, for the call of each to name its journal.
    const journalOf = new Map(
      scanned.flatMap(({ file, read }) =>
        read.load
          ? [[endedAtOf(read.load), { file, saysItsOrg: read.organizationId !== undefined }]]
          : [],
      ),
    );
    // A call the file holds of an org a refresh replaced left nothing in the
    // org the target is now: no call of it is open there. So did one a
    // journal holds that says its org; one that says none stays open. The
    // target is asked which org it is only for a call whose org is told: a
    // load reads its calls before its entry guards, and a production org they
    // refuse is read for nothing before.
    const saysItsOrg = (load: LoadPayload): boolean =>
      journalOf.get(endedAtOf(load))?.saysItsOrg ?? true;
    const ofAnotherOrg =
      payload !== undefined &&
      recorded.some((load) => holdsACallOpen(load) && saysItsOrg(load)) &&
      (await this.writtenToAnotherOrg(payload));
    const held = recorded.flatMap((load): StoppedCall[] => {
      const open = callsOpenOf(load);
      if (open.length === 0) return [];
      const loadedAt = endedAtOf(load);
      const journal = journalOf.get(loadedAt)?.file;
      if (ofAnotherOrg && saysItsOrg(load)) return [];
      return open.map((call) => ({
        call,
        startedAt: load.load?.startedAt ?? loadedAt,
        ...(journal !== undefined ? { journal } : {}),
        loadedAt,
        ...(load.removal ? { removedAt: load.removal.removedAt } : {}),
        ...(load.calls ? { calls: load.calls } : {}),
        ...(load.created?.some((object) => object.referenceIds.length > 0)
          ? { namesRecords: true as const }
          : {}),
        ...datedByOf(load),
      }));
    });
    const unnamed: StoppedCall[] = [];
    for (const { file, read } of scanned) {
      const open = read.load ? [] : callsOpenOf(read);
      if (open.length === 0 || (await this.writtenToAnotherOrg(read))) continue;
      const alone = callsAloneOf(read, this.toldAs ?? this.orgId);
      unnamed.push(
        ...open.map((call) => ({
          call,
          startedAt: read.startedAt,
          journal: file,
          ...(alone ? { asLoad: alone.endedAt, ...datedByOf(alone) } : {}),
        })),
      );
    }
    return {
      stopped: [...held, ...unnamed].sort((a, b) => Date.parse(b.call.at) - Date.parse(a.call.at)),
      elsewhere,
    };
  }

  /**
   * Settle the call a load of the store stopped during, once a sweep, or its
   * listing, looked through the call's window on its object and found nothing
   * of it there — or at the person's word, when nothing of the load is left in
   * the org to date that window: a line added to the journal that names it
   * (`journalCallSettledSchema`), or, once the file holds the load, a mark
   * kept with its call. The call stays with its load, which it dates; no step
   * names it again, and no load is refused for it (`earlierLoadOpen`).
   *
   * Written only for a call the store names open now ({@link stoppedCalls}):
   * never for one a load in another window has under way, nor one settled
   * already, nor one no load of the store stopped during. A call its load
   * holds settled already the same way is said settled, and nothing is
   * written again: the removal's sweep settles it in the handler, and the
   * command line that asked for that removal settles it after.
   *
   * @param loadedAt - The load the call is of, as {@link stoppedCalls} names
   *   it; undefined for a load stopped before it named a record.
   * @param settledAt - When, on this machine's clock.
   * @returns Whether the call was open, and its mark written; or settled
   *   already the same way.
   */
  async settleCall(
    call: Pick<JournalCall, 'objectApiName' | 'at'>,
    loadedAt: string | undefined,
    by: LoadCallSettledBy,
    settledAt: string,
  ): Promise<boolean> {
    const line = journalCallSettledSchema.safeParse({
      callSettled: { object: call.objectApiName, at: call.at, by, settledAt },
    });
    if (!line.success) return false;
    const open = (await this.stoppedCalls()).find(
      (stopped) =>
        isCall(stopped.call, call.objectApiName, call.at) && stopped.loadedAt === loadedAt,
    );
    if (!open) {
      const { payload, scanned } = await this.readWithJournals();
      const load = this.loadsOf(payload).find((one) => one.endedAt === loadedAt);
      const held =
        loadedAt === undefined
          ? scanned.flatMap(({ read }) => (read.load ? [] : callsUnansweredOf(read)))
          : callsUnansweredOf(load ?? {});
      return held.some(
        (one) => isCall(one, call.objectApiName, call.at) && one.settlement?.by === by,
      );
    }
    const kept = await this.markSettled(open, call, { by, settledAt }, line.data);
    if (kept) await this.dropPrintsOnceSettled(open.startedAt);
    return kept;
  }

  /** Write the mark of a call settled to the journal that names it, or to the file that holds its load. */
  private async markSettled(
    open: StoppedCall,
    call: Pick<JournalCall, 'objectApiName' | 'at'>,
    settlement: NonNullable<JournalCall['settlement']>,
    line: z.infer<typeof journalCallSettledSchema>,
  ): Promise<boolean> {
    if (open.journal !== undefined) {
      // On a line of its own: the process killed may have cut its last one short.
      await fs.appendFile(
        this.guard.assertOutsideRepo(open.journal),
        `\n${JSON.stringify(line)}\n`,
        SAS_FILE_WRITE,
      );
      return true;
    }
    const { payload, folded } = await this.readFile();
    if (payload === undefined) return false;
    const mark = (entry: unknown): boolean => {
      const load = loadPartsOf(entry);
      if (!load || endedAtOf(load) !== open.loadedAt) return false;
      const settled = withCallSettled(load, call, settlement);
      if (!settled) return false;
      const { inFlight, unanswered } = settled;
      Object.assign(entry as CallsUnanswered, {
        ...(inFlight ? { inFlight } : {}),
        ...(unanswered ? { unanswered } : {}),
      });
      return true;
    };
    const earlier: unknown[] = Array.isArray(payload.earlier) ? payload.earlier : [];
    if (!mark(payload) && !earlier.some(mark)) return false;
    await this.write(payload);
    await this.letGo(folded);
    return true;
  }

  /** Once no REST call of the load begun at `startedAt` is open, its key and its prints tell nothing more. */
  private async dropPrintsOnceSettled(startedAt: string): Promise<void> {
    const open = await this.stoppedCalls().catch(() => undefined);
    const holds = open?.some((one) => one.startedAt === startedAt && one.call.job === undefined);
    if (holds !== false) return;
    for (const journal of this.journalPathsOf(startedAt)) {
      await dropLoadPrints(loadPrintsPath(journal));
    }
  }

  /** The files of prints of the store's loads among `names`, each with the journal it is beside. */
  private printsIn(names: readonly string[]): Array<{ name: string; journal: string }> {
    return names.flatMap((name) => {
      const journal = journalOfPrints(name);
      const ours = journal && this.stems.some((stem) => name.startsWith(`${stem}.load-`));
      return ours ? [{ name, journal }] : [];
    });
  }

  /**
   * Take away the files of prints of no load left to settle: one whose journal
   * is there, and one whose load `kept` holds with a REST call open, stay. A
   * load that ended keeps none; one killed between its mapping and its end left
   * its own.
   */
  private async dropPrintsLeft(kept: readonly LoadPayload[]): Promise<void> {
    const dir = this.guard.assertOutsideRepo(this.sasDir);
    const names = await fs.readdir(dir).catch((): string[] => []);
    const held = new Set(
      kept.flatMap((load) =>
        load.load && holdsPrintedCalls(load) ? this.journalPathsOf(load.load.startedAt) : [],
      ),
    );
    for (const { name, journal } of this.printsIn(names)) {
      if (names.includes(journal)) continue;
      const file = this.guard.assertOutsideRepo(path.join(dir, journal));
      // One a load of this process still writes goes, or stays, as that load ends.
      if (held.has(file) || JOURNALS_WRITING.has(file)) continue;
      await dropLoadPrints(path.join(dir, name));
    }
  }

  /**
   * Keep what a Bulk API job of a load of the store answered, read back by
   * its id (`readLoadJobs`): the records it created named with the load that
   * sent it, as its answer would have named them, and the call open no more.
   * In the journal that names the job, or, once the file holds the load, in
   * the file. The rows a job's results give back name no record of the
   * dataset, so each record is keyed by the job and its place in them: a
   * removal, a sweep and a reload's purge take it all the same. The load
   * keeps the date it is named by; when the org dated the job's end is kept
   * beside it, for its removal not to read what the job wrote as changed
   * since.
   *
   * @param stopped - The call, as {@link stoppedCalls} names it.
   * @param answer - The ids of the records it created, none for one that
   *   wrote nothing, and when the org dated its end.
   * @returns Whether the call was open, and its answer written.
   */
  async answerJob(
    stopped: Pick<StoppedCall, 'call' | 'loadedAt'>,
    answer: { ids: readonly string[]; endedAt?: string | undefined },
  ): Promise<boolean> {
    const { job, objectApiName, at } = stopped.call;
    const ids = answer.ids.filter((id) => RECORD_ID.test(id));
    if (job === undefined) return false;
    if (ids.length === 0) {
      return this.settleCall(stopped.call, stopped.loadedAt, 'job', this.now().toISOString());
    }
    const open = (await this.stoppedCalls()).find(
      ({ call, loadedAt }) => call.job === job && loadedAt === stopped.loadedAt,
    );
    if (!open) return false;
    const pairs = ids.map((id, index): [string, string] => [`job:${job}:${index + 1}`, id]);
    if (open.journal !== undefined) {
      const lines: string[] = [];
      for (let from = 0; from < pairs.length; from += 10_000) {
        lines.push(
          JSON.stringify({
            at,
            object: objectApiName,
            created: pairs.slice(from, from + 10_000),
            job,
            ...(answer.endedAt !== undefined ? { jobEndedAt: answer.endedAt } : {}),
            ...(from + 10_000 < pairs.length ? { more: true } : {}),
          }),
        );
      }
      // On lines of their own: the process killed may have cut its last one short.
      await fs.appendFile(
        this.guard.assertOutsideRepo(open.journal),
        `\n${lines.join('\n')}\n`,
        SAS_FILE_WRITE,
      );
      return true;
    }
    const { payload, folded } = await this.readFile();
    if (payload === undefined) return false;
    const settlement = { by: 'job' as const, settledAt: this.now().toISOString() };
    const keep = (entry: unknown): boolean => {
      const load = loadPartsOf(entry);
      if (!load || endedAtOf(load) !== open.loadedAt) return false;
      const settled = withCallSettled(load, open.call, settlement);
      if (!settled) return false;
      const jobEndedAt = laterOf(load.jobEndedAt, answer.endedAt);
      Object.assign(entry as LoadPayload, {
        mapping: { ...load.mapping, ...Object.fromEntries(pairs) },
        created: [
          ...(load.created ?? []),
          { objectApiName, referenceIds: pairs.map(([key]) => key) },
        ],
        ...(settled.inFlight ? { inFlight: settled.inFlight } : {}),
        ...(settled.unanswered ? { unanswered: settled.unanswered } : {}),
        ...(jobEndedAt !== undefined ? { jobEndedAt } : {}),
        // Taken back while the job ran, the load reads as having none left:
        // what the job wrote since, that removal never reached.
        ...(load.removal
          ? {
              removal: {
                ...load.removal,
                notReached: (load.removal.notReached ?? 0) + pairs.length,
              },
            }
          : {}),
      });
      return true;
    };
    const earlier: unknown[] = Array.isArray(payload.earlier) ? payload.earlier : [];
    if (!keep(payload) && !earlier.some(keep)) return false;
    await this.write(payload);
    await this.letGo(folded);
    return true;
  }

  /**
   * The journals of the store's loads that no process writes any more, each
   * read back as the load it was writing (`readJournal`). A journal this
   * process writes is left out, and so is one whose load the file records
   * already; one of a process still running — another window's load under
   * way, or a process that took a killed load's id — is told apart
   * (`elsewhere`), and one that could not be read too (`unread`). A process
   * that took the id is not the load's for long: a load begun before the
   * machine started, or whose journal has had no new line for a day, is read
   * as one that stopped, as a Seed or a Sync run is (`writtenElsewhere`). So
   * is one whose journal says it ended, at once, whatever its process does.
   */
  private async stoppedJournals(
    recorded: readonly LoadPayload[],
    told: {
      /** Told each journal that could not be read, with why. */
      unread?: string[];
      /** Told each journal of a load another process writes now. */
      elsewhere?: LoadElsewhere[];
    } = {},
  ): Promise<Array<{ file: string; read: JournalRead }>> {
    let names: string[];
    try {
      names = await fs.readdir(this.guard.assertOutsideRepo(this.sasDir));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const { stems } = this;
    const known = new Set(recorded.flatMap((load) => (load.load ? [load.load.startedAt] : [])));
    const stopped: Array<{ file: string; read: JournalRead }> = [];
    for (const name of names) {
      const stem = name.replace(/\.load-\d{1,16}\.ndjson$/, '');
      if (stem === name || !stems.includes(stem)) continue;
      const file = this.guard.assertOutsideRepo(path.join(this.sasDir, name));
      if (JOURNALS_WRITING.has(file)) continue;
      let text: string;
      try {
        text = await fs.readFile(file, 'utf8');
      } catch (err: unknown) {
        told.unread?.push(`${file} (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      const read = readJournal(text);
      if (!read || known.has(read.startedAt)) continue;
      if (read.unknownLine) READ_WITHOUT.add(file);
      const { startedAt, lastWriteAt, endedAt: end } = read;
      const writer = { pid: read.pid, hostStartedAt: startedAt };
      if (writtenElsewhere({ end, writer, startedAt, lastWriteAt }, THIS_HOST, this.writerChecks)) {
        told.elsewhere?.push({ journal: file, pid: read.pid, startedAt: read.startedAt });
        continue;
      }
      stopped.push({ file, read });
    }
    return stopped;
  }

  /**
   * Read the persisted mapping of the last load; empty when the file does not
   * exist yet, and empty when it was written to an org the target no longer
   * is.
   *
   * A sandbox refresh replaces every record a load wrote. Handed to a reload,
   * their ids would be purged one by one from an org that never held them,
   * each a failure in the load report.
   */
  async load(): Promise<Map<string, string>> {
    const payload = await this.read();
    if (payload === undefined || (await this.writtenToAnotherOrg(payload))) return new Map();
    return new Map(Object.entries(payload.mapping ?? {}));
  }

  /**
   * The loads the file records, as a reload purges them: the last one, then
   * the ones it kept, newest first — none when there is no file, or when it
   * was written to an org the target no longer is.
   */
  async previousLoads(): Promise<PreviousLoad[]> {
    const payload = await this.read();
    if (payload === undefined || (await this.writtenToAnotherOrg(payload))) return [];
    const last = loadPartsOf(payload);
    return [...(last ? [last] : []), ...earlierOf(payload)].map((load) => ({
      mapping: new Map(Object.entries(load.mapping)),
      ...(load.created ? { created: load.created } : {}),
      ...(load.writtenBetween ? { writtenBetween: load.writtenBetween } : {}),
      endedAt: endedAtOf(load),
      ...(load.updatesSent ? { updatesSent: load.updatesSent } : {}),
      ...(load.runUserId ? { runUserId: load.runUserId } : {}),
      ...(load.removalStamps ? { removalStamps: load.removalStamps } : {}),
      ...(load.personContacts ? { personContacts: load.personContacts } : {}),
      ...(load.withTheirRecord ? { withTheirRecord: load.withTheirRecord } : {}),
    }));
  }

  /** What the reloads the file records deactivated in place: see {@link DeactivatedByReloads}. */
  async deactivatedByReloads(): Promise<DeactivatedByReloads> {
    const { ids, whole } = await this.deactivatedIn(await this.read());
    return { keys: new Set(ids.map(recordKey)), whole };
  }

  /** {@link deactivatedByReloads}, of a file read: none, and all there, of another org's or of no file. */
  private async deactivatedIn(
    payload: MappingFilePayload | undefined,
  ): Promise<{ ids: string[]; whole: boolean }> {
    if (payload === undefined || payload.orgId !== this.orgId) return { ids: [], whole: true };
    if (await this.writtenToAnotherOrg(payload)) return { ids: [], whole: true };
    return headOf(payload).deactivated ?? { ids: [], whole: false };
  }

  /**
   * The load the file records, read as it was written — without asking the
   * target which org it is, so the page can say what a removal would take
   * without reaching the org. The removal asks, through {@link isStale},
   * once Production Guard has let it go.
   *
   * @returns Undefined when no load wrote a mapping yet.
   */
  async recorded(): Promise<RecordedLoad | undefined> {
    return (await this.recordedLoads())[0];
  }

  /**
   * Every load the file records, read as {@link recorded} reads the last one:
   * the last load first, then the ones before it that it kept, newest first.
   *
   * @returns Empty when no load wrote a mapping yet.
   */
  async recordedLoads(): Promise<RecordedLoad[]> {
    return this.printed(this.loadsOf(await this.read()));
  }

  /**
   * The loads a removal may be asked of: those {@link recordedLoads} reads, and
   * each stopped before it named a record it created that holds a call open
   * ({@link RecordedLoad.callsAlone}), newest first. A removal of one
   * of these has nothing of its own to delete, and its sweep finds what its
   * calls wrote: nothing else took it, and every load of the sas into the org
   * stayed refused for it.
   */
  async loadsToTakeBack(): Promise<RecordedLoad[]> {
    const { payload, scanned } = await this.readWithJournals();
    return this.printed(withCallsAlone(this.loadsOf(payload), this.callsAlone(payload, scanned)));
  }

  /** The loads the journals `scanned` name by their calls alone, none of an org a refresh replaced. */
  private callsAlone(
    payload: MappingFilePayload | undefined,
    scanned: ReadonlyArray<{ read: JournalRead }>,
  ): RecordedLoad[] {
    const org = payload?.organizationId;
    return scanned.flatMap(({ read }) =>
      org && read.organizationId && !sameOrg(org, read.organizationId)
        ? []
        : (callsAloneOf(read, this.toldAs ?? this.orgId) ?? []),
    );
  }

  /** `loads`, each with the prints of its open calls, when its file of them holds some. */
  private async printed(loads: readonly RecordedLoad[]): Promise<RecordedLoad[]> {
    return Promise.all(
      loads.map((load) =>
        load.startedAt === undefined
          ? load
          : withLoadPrints(load, this.journalPathsOf(load.startedAt).map(loadPrintsPath)),
      ),
    );
  }

  /**
   * The loads {@link recordedLoads} reads and, from the same read, those that
   * stopped before their end, the newest first: what a journal still tells,
   * and what the file holds with the call it was killed during open. A load
   * stopped before it named a record is told by its call alone, and so is
   * none of the first list: `toTakeBack` holds it among them, as a removal
   * reads them ({@link loadsToTakeBack}). Nothing is asked of the target.
   */
  async loadsAndCutShort(): Promise<{
    loads: RecordedLoad[];
    cutShort: LoadCutShort[];
    toTakeBack: RecordedLoad[];
  }> {
    const { payload, scanned } = await this.readWithJournals();
    const loads = this.loadsOf(payload);
    const told = new Set(scanned.flatMap(({ read }) => (read.load ? [endedAtOf(read.load)] : [])));
    const cutShort = loads.flatMap((load): LoadCutShort[] => {
      const call = load.inFlight?.settlement === undefined ? load.inFlight : undefined;
      if (!told.has(load.endedAt) && call === undefined) return [];
      return [
        {
          startedAt: load.startedAt ?? load.endedAt,
          loadedAt: load.endedAt,
          ...(call ? { call } : {}),
        },
      ];
    });
    const org = payload?.organizationId;
    for (const { read } of scanned) {
      const [call] = read.load ? [] : callsOpenOf(read);
      const { organizationId, startedAt } = read;
      // One of the org a refresh replaced left nothing in the org there is now.
      if (!call || (org && organizationId && !sameOrg(org, organizationId))) continue;
      const alone = callsAloneOf(read, this.toldAs ?? this.orgId);
      cutShort.push({ startedAt, call, ...(alone ? { loadedAt: alone.endedAt } : {}) });
    }
    return {
      loads,
      toTakeBack: withCallsAlone(loads, this.callsAlone(payload, scanned)),
      cutShort: cutShort.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)),
    };
  }

  private loadsOf(payload: MappingFilePayload | undefined): RecordedLoad[] {
    if (payload === undefined) return [];
    const orgId = this.toldAs ?? (typeof payload.orgId === 'string' ? payload.orgId : '');
    const last = loadPartsOf(payload);
    return [
      ...(last ? [this.recordedOf(last, orgId)] : []),
      ...earlierOf(payload).map((load) => ({
        ...this.recordedOf(load, orgId),
        earlier: true as const,
      })),
    ];
  }

  private recordedOf(load: LoadPayload, orgId: string): RecordedLoad {
    return {
      orgId,
      mapping: new Map(Object.entries(load.mapping)),
      ...(load.created ? { created: load.created } : {}),
      ...(load.load ? { startedAt: load.load.startedAt } : {}),
      endedAt: endedAtOf(load),
      ...(load.writtenBetween ? { writtenBetween: load.writtenBetween } : {}),
      ...(load.sweepWindow ? { sweepWindow: load.sweepWindow } : {}),
      ...(load.inFlight ? { inFlight: load.inFlight } : {}),
      ...(load.unanswered ? { unanswered: load.unanswered } : {}),
      ...(load.calls ? { calls: load.calls } : {}),
      ...(load.clock ? { clock: load.clock } : {}),
      ...(load.changedBefore ? { changedBefore: load.changedBefore } : {}),
      ...(load.jobEndedAt !== undefined ? { jobEndedAt: load.jobEndedAt } : {}),
      ...(load.updatesSent ? { updatesSent: load.updatesSent } : {}),
      ...(load.removal ? { removal: load.removal } : {}),
      removalStamps: load.removalStamps ?? {},
      removalSpans: load.removalSpans ?? [],
      ...(load.takenOverAt !== undefined ? { takenOverAt: load.takenOverAt } : {}),
      ...(load.personContacts ? { personContacts: load.personContacts } : {}),
      ...(load.withTheirRecord ? { withTheirRecord: load.withTheirRecord } : {}),
      ...(load.runUserId ? { runUserId: load.runUserId } : {}),
      ...(load.changedAsItWrote ? { changedAsItWrote: load.changedAsItWrote } : {}),
      ...(load.madeEarlier ? { madeEarlier: load.madeEarlier } : {}),
      ...(load.lateEarlier ? { lateEarlier: load.lateEarlier } : {}),
      ...(load.countedEarlier ? { countedEarlier: load.countedEarlier } : {}),
    };
  }

  /**
   * Whether the mapping on disk names records of an org the target no longer
   * is: both ids are known, and they differ. A file written before the id was
   * recorded is never called stale. With no mapping, so for the newest load
   * its journal names by its calls alone.
   */
  async isStale(): Promise<boolean> {
    const { payload, scanned } = await this.readWithJournals();
    const newest = scanned
      .map(({ read }) => read)
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
    const written = payload ?? newest;
    return written !== undefined && (await this.writtenToAnotherOrg(written));
  }

  private async writtenToAnotherOrg(
    payload: Pick<MappingFilePayload, 'organizationId'>,
  ): Promise<boolean> {
    const written = payload.organizationId;
    if (written === undefined) return false;
    const current = await this.currentOrganizationId();
    return current !== undefined && !sameOrg(written, current);
  }

  /** The id the target answers with now, asked on first use and kept. */
  private currentOrganizationId(): Promise<string | undefined> {
    this.organizationId ??= this.askOrganizationId();
    return this.organizationId;
  }

  /**
   * The id the target answers with as a load begins to write, for its
   * journal: asked again at the load's end when it did not answer, for the
   * mapping to name it.
   */
  private async organizationIdForAJournal(): Promise<string | undefined> {
    const id = await this.currentOrganizationId().catch(() => undefined);
    if (id === undefined) this.organizationId = undefined;
    return id !== undefined && RECORD_ID.test(id) ? id : undefined;
  }

  /**
   * The file as written, or `undefined` when there is none yet: the store's
   * own — or, while its org has none, the one file of before when that file
   * names its org. A file of before written to another org is that org's,
   * and none of this one's.
   */
  private async read(): Promise<MappingFilePayload | undefined> {
    return (await this.readWithJournals()).payload;
  }

  /**
   * The file as written, without the loads that stopped part way: see
   * {@link read}. With it, the loads the files of the other ids of the org
   * hold (`alsoIn`), as one file that had kept them all would (`foldedIn`):
   * each is `folded`, to let go once that file is written.
   */
  private async readFile(): Promise<{
    payload: MappingFilePayload | undefined;
    folded: string[];
  }> {
    const own = (await this.readFileOf(this.orgId))?.payload;
    const others: Array<{ file: string; payload: MappingFilePayload }> = [];
    for (const orgId of this.alsoIn) {
      const other = await this.readFileOf(orgId);
      if (other) others.push(other);
    }
    return foldedIn(this.orgId, own, others);
  }

  /** The mapping file of the loads kept under `orgId`: its own, or the one file of before when that names it. */
  private async readFileOf(
    orgId: string,
  ): Promise<{ file: string; payload: MappingFilePayload } | undefined> {
    const inSas = (name: string): string =>
      this.guard.assertOutsideRepo(path.join(this.sasDir, name));
    const file = orgId === this.orgId ? this.filePath : inSas(referenceIdMappingFileName(orgId));
    const own = await readMappingFile(file);
    if (own !== undefined) return { file, payload: own };
    const single = this.singleFilePath;
    if (single === undefined) return undefined;
    const payload = await readMappingFile(single);
    return payload?.orgId === orgId ? { file: single, payload } : undefined;
  }

  /**
   * The file as written, with the loads that stopped part way before their
   * mapping was written, read from their journals (`stoppedJournals`): each
   * among the loads it records by when it wrote its last record, the newest
   * the last. Removed, purged and verified as a load that stopped part way,
   * as one cancelled is. `takenIn` names the journals read in, and the files
   * of the other ids of the org: once a mapping that holds them is written,
   * they go.
   *
   * A refresh gives the sandbox another Organization Id, and erases what every
   * load before it wrote. The newest load says which org the sas is of now —
   * its journal, or the file —, and a load of another is left out. Read as of
   * the org the file names, a load killed after the refresh was one the
   * refresh erased: no removal took it, and the next load wrote its records a
   * second time.
   */
  private async readWithJournals(
    told: Parameters<SasReferenceIdMappingStore['stoppedJournals']>[1] = {},
  ): Promise<{
    payload: MappingFilePayload | undefined;
    takenIn: string[];
    /** Every journal no process writes any more, read once: loads, and calls of loads that named no record. */
    scanned: Array<{ file: string; read: JournalRead }>;
  }> {
    const { payload, folded } = await this.readFile();
    const recorded = payload ? [loadPartsOf(payload), ...earlierOf(payload)] : [];
    // Read back as the load each was writing (`loadOfJournal`): loads that
    // stopped part way, their process killed before their mapping was
    // written. One that names no record is no load (`readJournal`).
    const scanned = await this.stoppedJournals(
      recorded.filter((load): load is LoadPayload => load !== undefined),
      told,
    );
    const ofFile = payload?.organizationId;
    const stopped = scanned.flatMap(({ file, read }) =>
      read.load ? [{ file, load: read.load, org: read.organizationId ?? ofFile }] : [],
    );
    if (stopped.length === 0) return { payload, takenIn: folded, scanned };
    const loads = [
      ...recorded.flatMap((load) => (load ? [{ load, org: ofFile }] : [])),
      ...stopped,
    ].sort((a, b) => Date.parse(endedAtOf(b.load)) - Date.parse(endedAtOf(a.load)));
    const organizationId = loads[0].org;
    const [last, ...earlier] = loads
      .filter(
        ({ org }) =>
          org === undefined || organizationId === undefined || sameOrg(org, organizationId),
      )
      .map(({ load }) => load);
    return {
      payload: {
        version: 1,
        orgId: typeof payload?.orgId === 'string' ? payload.orgId : this.orgId,
        ...(organizationId !== undefined ? { organizationId } : {}),
        ...last,
        ...(earlier.length > 0 ? { earlier } : {}),
        // With no file, or one of the org a refresh replaced, the loads the
        // journals name are all there is: no reload before them.
        ...(payload && (!ofFile || !organizationId || sameOrg(ofFile, organizationId))
          ? { deactivated: headOf(payload).deactivated }
          : { deactivated: { ids: [], whole: true } }),
      },
      takenIn: [...stopped.map(({ file }) => file), ...folded],
      scanned,
    };
  }

  /**
   * Let the journals and the files whose loads a written mapping now holds go.
   * The prints of a call of one of them come under the store's own name first:
   * once no file of the other id is left, nothing says to look for them there.
   */
  private async letGo(takenIn: readonly string[]): Promise<void> {
    if (this.alsoIn.length > 0 && takenIn.length > 0) await this.takeInPrints(takenIn);
    for (const file of takenIn) await letGo(file).catch(() => undefined);
  }

  /** Rename as the store's own the prints of the other ids' loads whose journal goes, or went. */
  private async takeInPrints(takenIn: readonly string[]): Promise<void> {
    const dir = this.guard.assertOutsideRepo(this.sasDir);
    const names = await fs.readdir(dir).catch((): string[] => []);
    for (const { name, journal } of this.printsIn(names)) {
      const own = `${this.journalStem}${name.slice(name.lastIndexOf('.load-'))}`;
      const beside = this.guard.assertOutsideRepo(path.join(dir, journal));
      if (names.includes(own) || (names.includes(journal) && !takenIn.includes(beside))) continue;
      await fs.rename(path.join(dir, name), path.join(dir, own)).catch(() => undefined);
    }
  }

  /**
   * Write the file whole, as the store's own: the one file of before, when
   * it names the store's org, is then rewritten as that org's, and goes.
   */
  private async write(payload: MappingFilePayload): Promise<void> {
    const filePath = this.filePath;
    await makeSasFolder(path.dirname(filePath));
    // Written beside it, then put in its place: a write cut short leaves the
    // mapping as it was. Written over in place, half a file made every later
    // read of the sas fail, and lost what the loads before had created.
    const pending = `${filePath}.${process.pid}.writing`;
    try {
      await fs.writeFile(pending, `${JSON.stringify(payload, null, 2)}\n`, SAS_FILE_WRITE);
      if (READ_WITHOUT.delete(filePath)) await setFileAside(filePath);
      await fs.rename(pending, filePath);
    } catch (err: unknown) {
      await fs.rm(pending, { force: true }).catch(() => undefined);
      throw err;
    }
    const single = this.singleFilePath;
    if (single === undefined) return;
    try {
      if ((await readMappingFile(single))?.orgId === this.orgId) await letGo(single);
    } catch {
      // Left in place, it is read for its org no more: the org's own file
      // comes first.
    }
  }

  /**
   * The loads the file records that a load keeping them carries on, newest
   * first, each without what the load settled: none when the file was written
   * to another org, a registered one or the one a refresh left, and none of a
   * load left with nothing a reload or a removal would look for — but for
   * those `stillToSweep` names, whose sweep left what it was to take: kept
   * with none of their records, as a removal keeps the load it took back, so
   * that the next sweep of them still finds what it left. Dropped, a reload's
   * sweep refused by Production Guard, or that left tasks made late, named
   * an option that took them, and nothing tied them to a load any more. So is
   * a load that holds a call it stopped during that nothing settled
   * (`holdsACallOpen`): dropped, the call went with it. One the load took
   * records of says when that load began, `startedAt` (`takenOverAt`).
   */
  private async keptLoads(
    payload: MappingFilePayload | undefined,
    startedAt: Date,
    settled: readonly string[],
    stillToSweep: readonly string[] = [],
  ): Promise<LoadPayload[]> {
    if (payload === undefined || payload.orgId !== this.orgId) return [];
    if (await this.writtenToAnotherOrg(payload)) return [];
    const keys = new Set(settled.map(recordKey));
    const owed = new Set(stillToSweep);
    const last = loadPartsOf(payload);
    return [...(last ? [last] : []), ...earlierOf(payload)]
      .map((load) => {
        const left = withoutRecords(load, keys);
        const took = Object.keys(left.mapping).length < Object.keys(load.mapping).length;
        return took ? { ...left, takenOverAt: startedAt.toISOString() } : left;
      })
      .filter((load) => stillNamesSome(load) || owed.has(endedAtOf(load)) || holdsACallOpen(load));
  }

  /**
   * Persist the mapping captured at insert time. REPLACES the mapping of the
   * last load: the loader passes the full post-load mapping (reused +
   * inserted), with what it created and when it ran — and what an earlier
   * removal left there belonged to the load before.
   *
   * The loads that stopped part way, read from their journals, are kept with
   * the others before it, and their journals go; the load's own journal goes
   * too, the mapping holding what it named.
   *
   * @param load - Which keys the load created, when it began, when the
   *   target dated its writes, and whether the loads before it are kept.
   *   Absent, the file says none of it, and the load's records cannot be
   *   removed from it.
   */
  async persist(mapping: ReadonlyMap<string, string>, load?: PersistedLoad): Promise<void> {
    const { payload, takenIn, scanned } = await this.readWithJournals();
    const kept = load?.earlier
      ? await this.keptLoads(
          payload,
          load.startedAt,
          load.earlier.settled,
          load.earlier.stillToSweep,
        )
      : [];
    const organizationId = await this.currentOrganizationId();
    const endedAt = this.now().toISOString();
    const named = (links: Readonly<Record<string, string>> | undefined): Record<string, string> =>
      Object.fromEntries(
        Object.entries(links ?? {}).filter(
          ([key, record]) => mapping.has(key) && mapping.has(record),
        ),
      );
    const personContacts = named(load?.personContacts);
    const withTheirRecord = named(load?.withTheirRecord);
    const before = await this.deactivatedIn(payload);
    // Whichever load names one: what a reload keeps as its own was told of by
    // the load before it, and what it leaves that one by a call of its own.
    const changed = load
      ? (this.changedAsTheyWrote.get(this.journalPath(load.startedAt))?.ids ?? [])
      : [];
    const changedBefore = [loadPartsOf(payload), ...(payload ? earlierOf(payload) : [])].flatMap(
      (one) => one?.changedAsItWrote ?? [],
    );
    const mapped = withChanged(
      {
        mapping: Object.fromEntries([...mapping.entries()].sort(([a], [b]) => a.localeCompare(b))),
      },
      load ? [...changedBefore, ...changed] : [],
    );
    await this.write({
      version: 1,
      orgId: this.orgId,
      ...(organizationId !== undefined ? { organizationId } : {}),
      updatedAt: endedAt,
      ...mapped,
      ...(load
        ? {
            created: load.created
              .map(({ objectApiName, referenceIds }) => ({
                objectApiName,
                referenceIds: referenceIds.filter((key) => mapping.has(key)),
              }))
              .filter((object) => object.referenceIds.length > 0),
            load: { startedAt: load.startedAt.toISOString(), endedAt },
            ...(load.writtenBetween ? { writtenBetween: { ...load.writtenBetween } } : {}),
            ...(Object.keys(personContacts).length > 0 ? { personContacts } : {}),
            ...(Object.keys(withTheirRecord).length > 0 ? { withTheirRecord } : {}),
            ...(load.runUserId ? { runUserId: load.runUserId } : {}),
            // The calls no answer came for go on with the load: let go with
            // its journal, what the org took of them was named nowhere, and
            // the next load wrote it a second time. So do the records it
            // found changed, which its last write to them hides.
            ...this.leftByJournal.get(this.journalPath(load.startedAt))?.(),
          }
        : {}),
      ...(kept.length > 0 ? { earlier: kept.map((one) => withChanged(one, changed)) } : {}),
      deactivated: {
        ids: [...new Set([...before.ids, ...(load?.earlier?.deactivated ?? []).map(recordKey)])],
        whole: before.whole || !holdsSomeOf(payload, kept, mapping, load),
      },
    });
    // Kept with the loads before it, the stopped loads' journals go; kept
    // alone, the file holds none of them, and their journals stay.
    // Those of loads that named no record go too once their calls are settled:
    // nothing reads them any more.
    if (load?.earlier) {
      const settled = scanned.filter(({ read }) => !read.load && callsOpenOf(read).length === 0);
      await this.letGo([...takenIn, ...settled.map(({ file }) => file)]);
    }
    if (load) {
      const own = this.journalPath(load.startedAt);
      const retire = this.retiring.get(own);
      if (retire) await retire();
      else {
        await fs.rm(own, { force: true }).catch(() => undefined);
        await dropLoadPrints(loadPrintsPath(own));
      }
    }
    if (load?.earlier) await this.dropPrintsLeft(kept);
  }

  /**
   * Keep what a removal of a load did: forget the records that went, from its
   * mapping and from what it created — and from every other load the file
   * records, none of which has them any more — keep what the removal left on
   * the others and when it ran, for the next one, and mark the load once its
   * records went.
   *
   * Written only while the file still records the load removed, as the last
   * load or one before it: a load that replaced it meanwhile wrote a mapping
   * of its own, and nothing of this removal belongs in it.
   *
   * @param endedAt - When the load removed wrote its last record, as
   *   {@link recorded} named it.
   * @returns Whether the file still recorded that load, and was written.
   */
  async recordRemoval(endedAt: string, removal: RecordedRemoval): Promise<boolean> {
    const { payload, takenIn } = await this.readWithJournals();
    const last = loadPartsOf(payload);
    if (payload === undefined || last === undefined) return false;
    const loads = [last, ...earlierOf(payload)];
    const removed = loads.findIndex((load) => endedAtOf(load) === endedAt);
    if (removed < 0) return false;

    const gone = new Set(removal.gone.map(recordKey));
    const [nextLast, ...nextEarlier] = loads.map((load, index) =>
      withoutRecords(index === removed ? withRemoval(load, removal) : load, gone),
    );
    // Written from its parts: a part a record that went took with it — a
    // stamp of that record — does not survive from the file as it was.
    await this.write({
      ...headOf(payload),
      ...nextLast,
      updatedAt: this.now().toISOString(),
      ...(nextEarlier.length > 0 ? { earlier: nextEarlier } : {}),
    });
    // The loads that stopped part way are in the file now, with what went.
    await this.letGo(takenIn);
    return true;
  }

  /**
   * Keep what the sweep of a load's removal found the target's automation
   * made for it, for the next sweep (`SweepTies.madeEarlier`): once a removal
   * deleted the record one was tied to, the org may have cleared the lookup
   * that told it, and the next sweep listed it as tied to nothing. Each record
   * once, up to {@link SWEEP_MADE_PER_OBJECT} of an object, as Forge keeps
   * them.
   *
   * What it found made late for the load is kept the same way, apart: late
   * still for the next sweep, which takes it only when asked to take what
   * came late.
   *
   * What the sweep said gone — deleted, or no longer in the org once the
   * load's records went — leaves both, kept before or found now: run for
   * real on the trap org, the mapping kept as made late 25 duplicate record
   * items the same removal said no longer in the org.
   *
   * Who had last modified what the first sweep found (`counted`) stays as
   * that one counted it: it alone read all there was.
   *
   * @param endedAt - When the load wrote its last record, as {@link recorded}
   *   named it.
   * @param gone - What the sweep said gone (`SweepParts.gone`).
   * @returns Whether the file still recorded that load, and was written.
   */
  async recordMade(
    endedAt: string,
    made: Iterable<string>,
    late: Iterable<string> = [],
    gone: Iterable<string> = [],
    counted?: readonly ForgeLastModified[],
  ): Promise<boolean> {
    const { payload, takenIn } = await this.readWithJournals();
    const last = loadPartsOf(payload);
    if (payload === undefined || last === undefined) return false;
    const loads = [last, ...earlierOf(payload)];
    const swept = loads.findIndex((load) => endedAtOf(load) === endedAt);
    if (swept < 0) return false;
    const said = [...gone];
    const withMade = (load: LoadPayload): LoadPayload => {
      const madeEarlier = madeKept(load.madeEarlier, made, said);
      const lateEarlier = madeKept(load.lateEarlier, late, said);
      const rest = { ...load };
      delete rest.madeEarlier;
      delete rest.lateEarlier;
      const countedEarlier = load.countedEarlier ?? counted;
      return {
        ...rest,
        ...(madeEarlier.length > 0 ? { madeEarlier } : {}),
        ...(lateEarlier.length > 0 ? { lateEarlier } : {}),
        ...(countedEarlier ? { countedEarlier: [...countedEarlier] } : {}),
      };
    };
    const [nextLast, ...nextEarlier] = loads.map((load, index) =>
      index === swept ? withMade(load) : load,
    );
    await this.write({
      ...headOf(payload),
      ...nextLast,
      ...(nextEarlier.length > 0 ? { earlier: nextEarlier } : {}),
    });
    await this.letGo(takenIn);
    return true;
  }

  /**
   * Keep the window a sweep dated a load by (`sweepWindow`), for a load the
   * target did not date as it ended: dated from its records, which a removal
   * or a reload's purge then takes, the window was read by no sweep after it,
   * each refused ("The target did not date this run's writes"), and each
   * removal asked to sweep ended partial.
   *
   * Written once: a load the target dated, or whose window is kept already,
   * keeps it as it is, and a window kept is never widened by a later one.
   *
   * @param endedAt - When the load wrote its last record, as {@link recorded}
   *   named it.
   * @returns Whether the file still recorded that load undated, and was written.
   */
  async recordWindow(endedAt: string, window: ForgeWrittenBetween): Promise<boolean> {
    const dated = readAs(writtenBetweenSchema, window);
    if (!dated) return false;
    const { payload, takenIn } = await this.readWithJournals();
    const last = loadPartsOf(payload);
    if (payload === undefined || last === undefined) return false;
    const loads = [last, ...earlierOf(payload)];
    const at = loads.findIndex((load) => endedAtOf(load) === endedAt);
    const load = loads[at];
    if (!load || load.writtenBetween || load.sweepWindow) return false;
    loads[at] = { ...load, sweepWindow: { first: dated.first, last: dated.last } };
    const [nextLast, ...nextEarlier] = loads;
    await this.write({
      ...headOf(payload),
      ...nextLast,
      ...(nextEarlier.length > 0 ? { earlier: nextEarlier } : {}),
    });
    await this.letGo(takenIn);
    return true;
  }

  /**
   * Let go the loads before the last one that a removal's sweep took all it
   * found of, once they name none of their records — as a reload lets go,
   * among the loads it keeps, those whose sweep took all (`keptLoads`): kept
   * with none of their records for what their sweep left, they are swept
   * again by every removal asked to sweep until then. A load that still names
   * records, the last load, one no sweep took all of, and one that holds a
   * call it stopped during that nothing settled, stay.
   *
   * @param swept - When each load whose sweep took all wrote its last record,
   *   as {@link recorded} named it.
   * @returns Whether a load was let go, and the file written.
   */
  async letSweptGo(swept: readonly string[]): Promise<boolean> {
    if (swept.length === 0) return false;
    const { payload, takenIn } = await this.readWithJournals();
    const last = loadPartsOf(payload);
    if (payload === undefined || last === undefined) return false;
    const took = new Set(swept);
    const earlier = earlierOf(payload);
    const kept = earlier.filter(
      (load) => stillNamesSome(load) || !took.has(endedAtOf(load)) || holdsACallOpen(load),
    );
    if (kept.length === earlier.length) return false;
    await this.write({
      ...headOf(payload),
      ...last,
      ...(kept.length > 0 ? { earlier: kept } : {}),
    });
    await this.letGo(takenIn);
    return true;
  }

  /**
   * Keep what a reload's purge left on records of the loads the file records
   * that it did not delete, by record id: the `LastModifiedDate` the org left
   * on each. Each load that names the record keeps it with what its removals
   * left, so that its removal reads the date as the purge's doing and not as
   * a change made since the load.
   *
   * A reload stopped between setting an activated order to Draft for its
   * delete and the delete left the load that created the order named with an
   * order modified after it: its removal kept the order as changed since,
   * unless told to take those too, for a status the reload had changed and
   * given back.
   *
   * Nothing else of the file changes — not when its mapping was written, which
   * names a load recorded before loads kept their span.
   *
   * @returns Whether a load the file records names one of the records, and the
   *   file was written.
   */
  async recordStamps(stamps: Readonly<Record<string, string>>): Promise<boolean> {
    const { payload, takenIn } = await this.readWithJournals();
    const last = loadPartsOf(payload);
    if (payload === undefined || last === undefined) return false;
    const loads = [last, ...earlierOf(payload)];
    const stamped = loads.map((load) => withStamps(load, stamps));
    if (stamped.every((load, index) => load === loads[index])) return false;
    const [nextLast, ...nextEarlier] = stamped;
    await this.write({
      ...headOf(payload),
      ...nextLast,
      ...(nextEarlier.length > 0 ? { earlier: nextEarlier } : {}),
    });
    await this.letGo(takenIn);
    return true;
  }
}

/** What dates the calls of `load` whatever became of its records, as {@link StoppedCall.datedBy} holds it. */
function datedByOf(load: Parameters<typeof callDatingOf>[0]): { datedBy?: CallDating } {
  const datedBy = callDatingOf(load);
  return datedBy ? { datedBy } : {};
}

/** `loads`, newest first, with each of `alone` before the first load that ended before it. */
function withCallsAlone(
  loads: readonly RecordedLoad[],
  alone: readonly RecordedLoad[],
): RecordedLoad[] {
  const all = [...loads];
  for (const load of alone) {
    const at = all.findIndex((one) => Date.parse(one.endedAt) < Date.parse(load.endedAt));
    all.splice(at < 0 ? all.length : at, 0, load);
  }
  return all;
}

/**
 * What a load keeps of what sweeps found made for it, what they said gone
 * left out: see {@link SasReferenceIdMappingStore.recordMade}.
 */
function madeKept(
  before: readonly string[] | undefined,
  made: Iterable<string>,
  gone: readonly string[] = [],
): string[] {
  const perObject = new Map<string, number>();
  const seen = new Set<string>(gone.map(recordKey));
  const kept: string[] = [];
  for (const id of [...(before ?? []), ...made]) {
    const key = recordKey(id);
    const object = key.slice(0, 3);
    const count = perObject.get(object) ?? 0;
    if (!RECORD_ID.test(id) || seen.has(key) || count >= SWEEP_MADE_PER_OBJECT) continue;
    seen.add(key);
    perObject.set(object, count + 1);
    kept.push(id);
  }
  return kept;
}

/**
 * A load with `stamps` added to what removals left on its records, for the
 * records its mapping names: the same load when it names none of them. A
 * stamp replaces an older one of the same record, whichever length its id is
 * written in.
 */
function withStamps(load: LoadPayload, stamps: Readonly<Record<string, string>>): LoadPayload {
  const named = new Set(Object.values(load.mapping).map(recordKey));
  const added = Object.entries(stamps).filter(([id]) => named.has(recordKey(id)));
  if (added.length === 0) return load;
  const replaced = new Set(added.map(([id]) => recordKey(id)));
  return {
    ...load,
    removalStamps: {
      ...Object.fromEntries(
        Object.entries(load.removalStamps ?? {}).filter(([id]) => !replaced.has(recordKey(id))),
      ),
      ...Object.fromEntries(added),
    },
  };
}

/** A load as a removal of it leaves it: what it left on records, when it ran, and its mark. */
function withRemoval(load: LoadPayload, removal: RecordedRemoval): LoadPayload {
  const stamps = { ...load.removalStamps, ...removal.stamps };
  const spans = [...(load.removalSpans ?? []), ...(removal.span ? [removal.span] : [])];
  const mark = removal.mark ?? load.removal;
  return {
    ...load,
    ...(mark ? { removal: mark } : {}),
    ...(Object.keys(stamps).length > 0 ? { removalStamps: stamps } : {}),
    ...(spans.length > 0 ? { removalSpans: spans } : {}),
  };
}
