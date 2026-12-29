/**
 * The journal a masking run of whole objects writes ahead of each call, so
 * that a run killed outright is resumed where it stood.
 *
 * Where a run stopped was kept only as it ended (`settleCheckpoint`), on its
 * own or on a cancel. A gate's run killed on its second page of 600 contacts
 * left 400 of them masked in the org and no checkpoint: `--resume` answered
 * that there was nothing to resume, and a second run from the first row would
 * have masked the 400 again, another way, its snapshot keeping their masked
 * values as the ones to put back.
 *
 * One file per org and template, in `masking-journal/` beside the backups'
 * folder, made its owner's alone. It holds:
 *
 * - a head, written as the run begins and again, whole, before each page it
 *   sends: the run and the one it carries on, the org, the template and the
 *   fingerprint, the process writing it, the rules of the automatic
 *   template, where each object stands, the names the run drew and the field
 *   history it has still to delete, and whether the run has sent a call yet.
 *   Written again in place of the file, the head keeps the journal to one
 *   page of calls: the calls before it are said by where the objects stand,
 *   and by its mark that the run sent some — a page with nothing to mask
 *   writes a head and sends nothing after it, and a run killed while it read
 *   the next page was taken for one that wrote nothing;
 * - before each update, written before the call goes: the rows it sends, as
 *   a checkpoint keeps the rows of an update whose answer never came — the
 *   id, the fields sent, a digest of the masked values;
 * - after each answer: where its object stands once the answer is taken, the
 *   whole state rather than what changed.
 *
 * Ids, field names and digests: no value read from the org or written to it.
 *
 * Past the refused records a checkpoint keeps ({@link MAX_CHECKPOINT_REFUSED}),
 * the run is resumed no more, as its own end would say: the journal is then
 * a head that says so, and holds no Id. Each answer wrote the whole list of
 * the refused again, and an org that refused every row of a hundred thousand
 * made the run write some 590 MB of it for nothing. Only the refusals the run
 * cannot take back count: the rows a resume tries again — those the run it
 * resumes left refused, and those of its call in flight still holding their
 * values — count once a call of this run tried them and the org refused them
 * again. Counted as they waited, a resume of 2,000 refused rows and 200 read
 * back was said past the bound before its first call, its journal went
 * quiet as its retries were masked, and once killed it forgot where the run
 * it resumed had stopped.
 *
 * The checkpoint an adoption makes holds every refused row of where the run
 * stood, those still to try again included, and keeps 2,000 at most. A
 * resume tries the rows it read back first (`DataOpsHandler`): once that
 * call is answered, it holds the rows the run it resumes left refused and
 * those read back that the org refused again, and a kill then is resumed
 * while they number 2,000 at most. Tried last, the rows read back sat beside
 * the 2,000 left refused through the whole retry: a kill then forgot where
 * the run stopped. A row read back and emptied since is not sent, and
 * counts one more until the next call.
 *
 * A journal no process writes any more is adopted ({@link MaskingJournals}):
 * its head and its lines give the checkpoint the run would have kept had it
 * ended, the rows of a call no answer followed held as unconfirmed, which a
 * resume reads back by Id before anything else. Then the file goes, and so
 * does the mark the run left as it began writing (`MaskingCheckpointStore`).
 *
 * A resume reads the journal, and that mark, before it carries a run on
 * ({@link MaskingJournals.reading}): a journal that does not read, one a
 * process alive still writes, one whose checkpoint could not be kept, and a
 * mark no journal took back say that what the store keeps is not where the
 * org stands: a journal given up on an error, or a host that keeps no
 * backups, left the checkpoint of the run before, which a resume took up and
 * masked again over what the killed run had masked. Once no process writes
 * that run any more, where it stopped is made again from the rest the
 * machine holds of it (`maskingRebuilt.ts`), and the resume goes on from
 * there. It is refused, the refusal naming what does not say it, while a
 * process writes the run, when the disk refuses the reading or the keeping,
 * and when nothing is left to make the place from.
 *
 * What it holds through is a process killed: each line is handed to the
 * system before the call it names goes, and the system keeps it when the
 * process dies. It is not flushed to the disk, so a machine that loses its
 * power may lose its last lines; a last line cut short is read as never
 * written.
 *
 * A run in slices writes none: its set and its checkpoint, saved as each
 * slice is taken, after each of its writes is answered and as it ends, are
 * its journal. Killed, it sends again the write it was killed during, masked
 * from the slice's snapshot with the set's key: saved only as a slice was
 * taken, a run killed in a slice sent again every row of it before the kill.
 */

import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import * as path from 'node:path';

import * as z from 'zod';
import type { AnonymizationTemplateRule } from '@sandforge/shared';

import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../../core/storage/ownerOnlyFiles.js';
import {
  THIS_HOST,
  writtenElsewhere,
  type RunWriterChecks,
  type RunWriterHost,
} from '../sync/runWriter.js';
import {
  MAX_CHECKPOINT_REFUSED,
  checkpointSchema,
  progressSchema,
  refusedCount,
  unconfirmedRowOf,
  type MaskingCheckpoint,
  type MaskingCheckpointStore,
  type MaskingProgress,
  type MaskingRunKept,
  type MaskingWritingMark,
} from './MaskingCheckpointStore.js';
import { MaskingCalls } from './maskingCallsUnderway.js';
import { rebuiltCheckpoint, type LeftOfRuns, type SnapshotsOfRuns } from './maskingRebuilt.js';
import { FirstWrite, resumeRefusals, type MaskedRun } from './maskingResume.js';

/** The folder, beside the backups' own, the journals go in. */
const JOURNAL_FOLDER = 'masking-journal';

/** A record id, as a page's last row passes into `afterId`. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * Where an object stands, as a journal holds it: a checkpoint's, but for the
 * bounds of the lists a checkpoint keeps. A run holds as many refused rows as
 * the org refuses, and the journal says it; past what a checkpoint keeps, the
 * adoption says the run is not resumed, as the run's own end says it.
 */
const journalProgressSchema = progressSchema.extend({
  refused: z.array(progressSchema.shape.refused.element),
  unconfirmed: z.array(progressSchema.shape.unconfirmed.unwrap().element).optional(),
});

const headSchema = z.object({
  kind: z.literal('head'),
  /** The run writing the journal: its operation id. */
  runId: z.string().min(1).max(200),
  /** Of a resume of whole objects, the first run it carries on: the id its checkpoint keeps. */
  carriesOn: z.string().min(1).max(200).optional(),
  snapshot: checkpointSchema.shape.snapshot,
  orgId: checkpointSchema.shape.orgId,
  templateId: checkpointSchema.shape.templateId,
  fingerprint: checkpointSchema.shape.fingerprint,
  writer: z.object({ pid: z.number().int(), hostStartedAt: z.string() }),
  startedAt: z.string(),
  /**
   * The last run of the template on the org that had said where it got as
   * this journal began (`MaskingCheckpointStore.lastSettled`): a run that
   * speaks since, while this one writes, does not take its place.
   */
  since: z.string().min(1).max(200).optional(),
  /** Set once the run has sent a call: what the head stands for includes what calls changed. */
  sent: z.literal(true).optional(),
  /**
   * Set by the versions whose restores tell a run what they put back even
   * when its journal does not read. Of one without it, a restore may have put
   * back records its lines say masked (`maskingRebuilt.ts`).
   */
  restoresTold: z.literal(true).optional(),
  /** The records the org refused, past what a checkpoint keeps: the run is not resumed. */
  beyond: z.number().int().positive().optional(),
  objects: z.array(journalProgressSchema),
  namesGiven: checkpointSchema.shape.namesGiven,
  rules: checkpointSchema.shape.rules,
  history: checkpointSchema.shape.history,
});

const sentSchema = z.object({
  kind: z.literal('sent'),
  object: z.string().min(1).max(255),
  rows: z.array(progressSchema.shape.unconfirmed.unwrap().element),
  /** Of a batch of a page, its last row: where the run reads on once the call is past. */
  afterId: progressSchema.shape.afterId,
});

const stateSchema = z.object({ kind: z.literal('state'), progress: journalProgressSchema });

/** A line after the head. */
const callLineSchema = z.discriminatedUnion('kind', [sentSchema, stateSchema]);

type JournalHead = z.infer<typeof headSchema>;
type CallLine = z.infer<typeof callLineSchema>;

/** The run a journal is of, as its head names it. */
export interface MaskingJournalRun {
  runId: string;
  carriesOn?: string;
  /** Whether the first of its runs kept the values first: what its checkpoint says. */
  snapshot: boolean;
  orgId: string;
  templateId: string;
  fingerprint: string;
  /** Of the automatic template, the rules drawn from the org: no store holds them. */
  rules?: AnonymizationTemplateRule[];
}

/** Where a run's objects stand, and the field history it has still to delete. */
export interface MaskingStanding {
  objects: readonly MaskingProgress[];
  history?: MaskingCheckpoint['history'];
}

/** What tells the names a run drew, compressed: its engine (`AnonymizationEngine.namesGiven`). */
export interface NamesDrawn {
  namesGiven(): string;
}

/** What the journals of a handler read and write through. */
export interface MaskingJournalsDeps {
  /** The backups' folder, when the host keeps backups on its disk: the journals go beside it. */
  backups: () => string | undefined;
  checkpoints: () => MaskingCheckpointStore;
  log: (line: string) => void;
  /** This process, as a head names it. */
  self?: RunWriterHost;
  /** What tells a process alive, injected so it can be tested. */
  checks?: RunWriterChecks;
  /**
   * How a refusal of a resume names a run that masks every record again, in
   * the words of whoever reads it, a sentence's middle: Apply, by default.
   */
  apply?: () => string;
  /**
   * Whether the store is a dry run's: a journal is read for where its run
   * stopped, and stays on the disk, where the resume finds it.
   */
  readOnly?: () => boolean;
  /** What the machine holds of the snapshots of its runs, to make again where one stopped. */
  snapshots?: (orgId: string, templateId: string) => SnapshotsOfRuns;
  /** Whether a set of slices of the template is open on the org: its checkpoint is the one kept. */
  setOpen?: (orgId: string, templateId: string) => boolean;
  /** The maskings of the org another process of this machine writes, by what each noted there. */
  writtenByOthers?: (orgId: string) => Array<{ runId: string; startedAt: string; pid: number }>;
}

/**
 * What a resume reads before it carries a run of whole objects on: the
 * checkpoints, once the journal is adopted, and why none of them is where the
 * org stands, when one is not.
 */
export interface MaskingReading {
  checkpoints: MaskingCheckpointStore;
  /** Why no resume of whole objects carries a run on: said as the resume's refusal. */
  refusal?: string;
  /**
   * Of a journal left on the disk that a later reading may take at its word,
   * why it was not adopted, and what to do about it: a record put back
   * meanwhile is told to no run, whose resume would leave it unmasked.
   */
  left?: string;
}

/** The last run of a template on an org that did not end, when one is kept: see {@link MaskingJournals.stopped}. */
export interface MaskingStopped {
  /**
   * The run that stopped, as far as what was kept of it reads, and when: `at`
   * the last write of its journal, or `after` the last time it is known to
   * have run, when nothing it kept says when it stopped.
   */
  stopped?: { runId?: string; at?: string; after?: string };
  /** The run that goes on, which has not stopped. */
  goesOn?: string;
}

/** The file of the journal of `templateId` on `orgId`, in `folder`: named by a digest of both. */
export function maskingJournalFile(folder: string, orgId: string, templateId: string): string {
  const name = createHash('sha256').update(`${orgId}\n${templateId}`).digest('hex').slice(0, 32);
  return path.join(folder, `${name}.ndjson`);
}

/** When `file` was last written, open to this process or not; undefined when it is no file. */
function lastWrittenAt(file: string | undefined): string | undefined {
  const stat = file === undefined ? undefined : statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? stat.mtime.toISOString() : undefined;
}

/** A journal's head, and its lines after it. */
interface JournalLines {
  head: JournalHead;
  lines: CallLine[];
}

/**
 * A journal as it reads; why it does not, with its lines before the first
 * that does not; or why the system would not open it, which says nothing of
 * what it holds.
 */
type JournalRead =
  | JournalLines
  | { none: true }
  | { unread: string; before?: JournalLines }
  | { unopened: string };

/**
 * Read a journal: its head, then its lines. A last line with no end is one
 * the process was killed writing, and is passed over; any other that does
 * not read makes the journal one that does not read.
 */
function readJournal(file: string): JournalRead {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { none: true };
    return { unopened: err instanceof Error ? err.message : String(err) };
  }
  const pieces = text.split('\n');
  // What follows the last end of line was cut short, or is nothing.
  pieces.pop();
  if (pieces.length === 0) return { none: true };
  let head: JournalHead | undefined;
  const lines: CallLine[] = [];
  const unread = (why: string): JournalRead => ({
    unread: why,
    ...(head ? { before: { head, lines } } : {}),
  });
  for (const [at, piece] of pieces.entries()) {
    let value: unknown;
    try {
      value = JSON.parse(piece);
    } catch {
      return unread(`line ${at + 1} is not JSON`);
    }
    if (at === 0) {
      const parsed = headSchema.safeParse(value);
      if (!parsed.success) return { unread: 'its first line is no head' };
      head = parsed.data;
      continue;
    }
    const parsed = callLineSchema.safeParse(value);
    if (!parsed.success) return unread(`line ${at + 1} is no call of a masking run`);
    lines.push(parsed.data);
  }
  return head ? { head, lines } : { none: true };
}

/**
 * Remove a journal, or leave it when the system will not: what writes or
 * ends a journal never stops the run it is of.
 */
function removeQuietly(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // The system that refused the write refuses the removal too: nothing more can be done.
  }
}

/** A copy of an object's state, its lists its own. */
function copyOf(progress: MaskingProgress): MaskingProgress {
  return {
    ...progress,
    refused: [...progress.refused],
    ...(progress.unconfirmed ? { unconfirmed: [...progress.unconfirmed] } : {}),
    ...(progress.slice ? { slice: { ...progress.slice } } : {}),
    ...(progress.notInSnapshot ? { notInSnapshot: { ...progress.notInSnapshot } } : {}),
    ...(progress.meanwhile ? { meanwhile: { ...progress.meanwhile } } : {}),
  };
}

/**
 * What a journal says of where its run stopped: the checkpoint it would have
 * kept had it ended, or none when nothing is left to mask nor to delete.
 *
 * Each object stands where its last state put it, or the head when no answer
 * came after it. A call with no answer after it may have masked any of its
 * rows: they become unconfirmed, a digest of what was sent beside each, out
 * of the rows refused when the call tried them again, and the run reads on
 * past the call when it was a page's. Of a run that deletes field history,
 * the rows an answer said masked join what the head had still to delete.
 *
 * @param savedAt - When the journal was last written: when the run stopped.
 * @returns Whether the run sent a call, before its head or after, and the checkpoint.
 */
export function checkpointOfJournal(
  head: JournalHead,
  lines: readonly CallLine[],
  savedAt: string,
): { sent: boolean; checkpoint?: MaskingCheckpoint } {
  const objects = head.objects.map(copyOf);
  const indexOf = (name: string): number => objects.findIndex((o) => o.objectApiName === name);
  const unanswered = new Map<string, Array<z.infer<typeof sentSchema>>>();
  const history = head.history
    ? new Map(head.history.pending.map((p) => [p.objectApiName, new Set(p.ids)]))
    : undefined;
  let sent = head.sent === true;
  for (const line of lines) {
    if (line.kind === 'sent') {
      sent = true;
      unanswered.set(line.object, [...(unanswered.get(line.object) ?? []), line]);
      continue;
    }
    const name = line.progress.objectApiName;
    const at = indexOf(name);
    if (at < 0) continue;
    if (history) {
      const held = new Set([
        ...line.progress.refused,
        ...(line.progress.unconfirmed ?? []).map((row) => row.id),
      ]);
      const masked = (unanswered.get(name) ?? []).flatMap((call) =>
        call.rows.map((row) => row.id).filter((id) => !held.has(id)),
      );
      if (masked.length > 0) {
        history.set(name, new Set([...(history.get(name) ?? []), ...masked]));
      }
    }
    unanswered.delete(name);
    objects[at] = copyOf(line.progress);
  }
  for (const [name, calls] of unanswered) {
    const at = indexOf(name);
    if (at < 0) continue;
    const progress = objects[at];
    for (const call of calls) {
      const ids = new Set(call.rows.map((row) => row.id));
      progress.refused = progress.refused.filter((id) => !ids.has(id));
      progress.unconfirmed = [
        ...(progress.unconfirmed ?? []).filter((row) => !ids.has(row.id)),
        ...call.rows,
      ];
      if (call.afterId !== undefined) progress.afterId = call.afterId;
    }
  }
  for (const progress of objects) {
    if (progress.unconfirmed?.length === 0) delete progress.unconfirmed;
  }
  const pending = history
    ? [...history].map(([objectApiName, ids]) => ({ objectApiName, ids: [...ids] }))
    : undefined;
  const left =
    objects.some((o) => !o.done || o.refused.length > 0 || (o.unconfirmed?.length ?? 0) > 0) ||
    (pending ?? []).some((p) => p.ids.length > 0);
  if (!left) return { sent };
  return {
    sent,
    checkpoint: {
      id: head.carriesOn ?? head.runId,
      ...(head.snapshot !== undefined ? { snapshot: head.snapshot } : {}),
      orgId: head.orgId,
      templateId: head.templateId,
      fingerprint: head.fingerprint,
      savedAt,
      objects,
      ...(head.namesGiven !== undefined ? { namesGiven: head.namesGiven } : {}),
      ...(head.rules ? { rules: head.rules } : {}),
      ...(pending ? { history: { purge: true as const, pending } } : {}),
    },
  };
}

/** The notes that do not say where a run stopped, which may be made again from the rest. */
interface NotesToRemake {
  /** The journal's file, which goes once where its run stopped is kept. */
  file?: string;
  /** What of it reads. */
  journal?: JournalLines;
}

/** Why a resume is refused, and, when that may be mended, the notes to make again. */
interface Refused {
  refusal: string;
  remake?: NotesToRemake;
}

/** What an adoption did, and why a resume is refused when it is: see {@link MaskingJournals.reading}. */
type Adopted = { state: JournalAdoption; left?: string } & Partial<Refused>;

/** What an adoption did: see {@link MaskingJournals.adopted}. */
export type JournalAdoption =
  /** No journal of that run. */
  | 'none'
  /** Written by a run going on, in this handler or in a process alive. */
  | 'writing'
  /** A file that does not read as a journal, or that the system would not open, left as it is. */
  | 'unread'
  /** No call was sent: what the store kept still holds, and the journal went. */
  | 'unchanged'
  /** Its checkpoint kept, and the journal gone. */
  | 'adopted'
  /** Nothing left to resume, or more than a checkpoint keeps: forgotten, and the journal gone. */
  | 'cleared'
  /** Its checkpoint could not be kept: the journal stays for the next reading. */
  | 'kept';

/**
 * The journals of one handler: those its runs write, and those it adopts,
 * left by a run killed. A journal this handler writes is its own to say
 * running; one of another handler of this process is read as one a killed
 * process left — there is one handler per window and per command line, and
 * the handler a checkpoint's take makes masks nothing.
 */
export class MaskingJournals {
  /** The files this handler's runs are writing. */
  private readonly writing = new Set<string>();

  /**
   * The runs of this handler that noted they write and have not ended: alive
   * whatever their process id says, which is this process's own.
   */
  private readonly runsHere = new Set<string>();

  /** The files a dry run took for where their run stopped, and left on the disk. */
  private readonly leftThere = new Set<string>();

  /** The updates its runs send, each noted while it is out: what a restore waits for. */
  readonly calls: MaskingCalls;

  constructor(private readonly deps: MaskingJournalsDeps) {
    this.calls = new MaskingCalls({ ...deps, journals: this });
  }

  /** The folder the journals go in; none when the host keeps no backups on its disk. */
  private folder(): string | undefined {
    const backups = this.deps.backups();
    return backups === undefined ? undefined : path.join(path.dirname(backups), JOURNAL_FOLDER);
  }

  /** Whether a journal is written by a process alive other than this one. */
  private writtenElsewhere(file: string, head: JournalHead): boolean {
    const lastWriteAt = statSync(file, { throwIfNoEntry: false })?.mtime.toISOString();
    return writtenElsewhere(
      {
        writer: head.writer,
        startedAt: head.startedAt,
        ...(lastWriteAt !== undefined ? { lastWriteAt } : {}),
      },
      this.deps.self ?? THIS_HOST,
      this.deps.checks,
    );
  }

  /**
   * The checkpoints of the handler, once the journal of a run of `templateId`
   * on `orgId` that no process writes any more is adopted: read before every
   * reading of where a run stopped. Never throws: a journal that cannot be
   * read or adopted is said in the log and left.
   *
   * @param whenLeft - Told why the journal was left for a later reading, by an
   *   act about to put records back ({@link MaskingReading.left}).
   */
  adopted(
    orgId: string,
    templateId: string,
    whenLeft?: (why: string) => void,
  ): MaskingCheckpointStore {
    const { checkpoints, left } = this.reading(orgId, templateId);
    if (left !== undefined) whenLeft?.(left);
    return checkpoints;
  }

  /**
   * The checkpoints once the journal is adopted, as {@link adopted} gives
   * them, and why a resume of whole objects carries none of them on, when it
   * does not: the journal of the last run does not read, or was not read; a
   * process alive writes it; where it stopped could not be kept; or a run
   * began writing and said nothing of where it got — its mark is still
   * there. Each of those is not where the org stands, and a read that failed
   * is not taken for none. What no process writes any more is first made
   * again from what the machine holds ({@link remade}), and refuses no resume
   * then — but for a journal the system would not open: it may be sound, so
   * nothing of the run goes, and the next resume reads it. Never throws.
   */
  reading(orgId: string, templateId: string): MaskingReading {
    const checkpoints = this.deps.checkpoints();
    const run: MaskedRun = { orgId, templateId, apply: this.deps.apply?.() ?? 'Apply' };
    let refused: Partial<Refused> = {};
    let left: string | undefined;
    try {
      ({ left, ...refused } = this.adopt(orgId, templateId, checkpoints, run));
    } catch (err: unknown) {
      const why = err instanceof Error ? err.message : String(err);
      this.deps.log(
        `[WARN] dataops:anonymize: the journal of ${templateId} on ${orgId} was not read: ${why}`,
      );
      refused = { refusal: resumeRefusals.journalNotRead(run, why) };
      left = `Its journal was not read (${why})`;
    }
    try {
      if (refused.refusal === undefined) refused = this.markRefusal(checkpoints, run) ?? {};
      if (refused.refusal !== undefined && refused.remake) {
        refused = { refusal: this.remade(checkpoints, run, refused.refusal, refused.remake) };
      }
    } catch (err: unknown) {
      const why = err instanceof Error ? err.message : String(err);
      refused = { refusal: refused.refusal ?? resumeRefusals.markUnread(run, why) };
    }
    const { refusal } = refused;
    return {
      checkpoints,
      ...(refusal !== undefined ? { refusal } : {}),
      ...(left !== undefined ? { left } : {}),
    };
  }

  /**
   * The last run of whole objects of a template on an org that did not end:
   * the one that stopped short, or the one that goes on; neither when nothing
   * is kept of any.
   */
  stopped(orgId: string, templateId: string): MaskingStopped {
    // A journal that reads becomes the checkpoint its run would have kept.
    const { checkpoints } = this.reading(orgId, templateId);
    const folder = this.folder();
    const file = folder === undefined ? undefined : maskingJournalFile(folder, orgId, templateId);
    const { marks, unread } = checkpoints.writingMarks(orgId, templateId);
    const read = file === undefined ? undefined : readJournal(file);
    // One that holds no line is of a run killed before it wrote.
    const journal = read !== undefined && 'none' in read ? undefined : read;
    const writer =
      this.notedGoingOn(checkpoints, orgId, templateId)?.runId ??
      (journal !== undefined &&
      'head' in journal &&
      (this.writing.has(file as string) || this.writtenElsewhere(file as string, journal.head))
        ? journal.head.runId
        : undefined);
    if (writer !== undefined) return { goesOn: writer };
    // A note still there once the journal was read is of the last run, whose place nothing
    // says: what the store holds is of the run before it.
    const mark = marks.at(-1);
    if (mark) {
      // Its journal, though the system would not open it, says when it was last written.
      const at = lastWrittenAt(file);
      const after = mark.lastWriteAt ?? mark.startedAt;
      return {
        stopped: {
          runId: mark.carriesOn ?? mark.runId,
          ...(at !== undefined && at >= after ? { at } : { after }),
        },
      };
    }
    const stopped = checkpoints.stopped(orgId, templateId);
    if (stopped) {
      // A place made again may be dated by the note of its run: when it began.
      const when = stopped.rebuilt ? { after: stopped.savedAt } : { at: stopped.savedAt };
      return { stopped: { runId: stopped.id, ...when } };
    }
    return unread || journal !== undefined ? { stopped: {} } : {};
  }

  /**
   * Give up where the last run of whole objects of a template stopped on an
   * org: its checkpoint, the journal and the notes of runs that write no more
   * go, whatever in them does not read. No resume carries a run on then, and
   * the next run is like the first.
   *
   * @returns The run given up, as {@link stopped} reads it; while one goes on,
   *   that one, and nothing is removed.
   * @throws When the system keeps its journal, which would bring the run
   *   back: nothing else is removed then.
   */
  giveUp(orgId: string, templateId: string): MaskingStopped {
    const kept = this.stopped(orgId, templateId);
    if (!kept.stopped) return kept;
    const folder = this.folder();
    if (folder !== undefined) {
      const file = maskingJournalFile(folder, orgId, templateId);
      try {
        rmSync(file, { force: true });
      } catch (err: unknown) {
        const why = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Nothing was given up: the journal of the run, ${file}, could not be removed (${why}). ` +
            'Close what holds it, or give yourself the right to write in its folder, and give ' +
            'the run up again.',
          { cause: err },
        );
      }
    }
    const checkpoints = this.deps.checkpoints();
    checkpoints.clear(orgId, templateId);
    checkpoints.forgetMarks(orgId, templateId, (mark) => !this.died(mark));
    return kept;
  }

  /** {@link giveUp}, of a run no resume will ever carry on: what keeps it from going is said in the log. */
  forget(orgId: string, templateId: string): void {
    try {
      this.giveUp(orgId, templateId);
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] dataops:anonymize: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Make where the last run stopped again from what the machine holds, in
   * place of the notes that do not say it (`maskingRebuilt.ts`): what of its
   * journal reads, what the store keeps, its note, its snapshot. Kept as the
   * run's checkpoint, the notes go.
   *
   * @returns Why no resume goes on all the same: a run one of the notes is of
   *   still writes, or nothing left says a place a resume could start from.
   */
  private remade(
    checkpoints: MaskingCheckpointStore,
    run: MaskedRun,
    refusal: string,
    { file, journal }: NotesToRemake,
  ): string | undefined {
    const { orgId, templateId } = run;
    const goingOn = this.goingOn(checkpoints, run);
    if (goingOn !== undefined) return goingOn;
    // A set of slices left open keeps its place in the same entry, and is what a resume carries on.
    if (this.deps.setOpen?.(orgId, templateId)) return refusal;
    const { marks, unreadRuns } = checkpoints.writingMarks(orgId, templateId);
    const kept = checkpoints.stopped(orgId, templateId);
    // Past the bound of refused records, a journal holds no place.
    const reads = journal !== undefined && journal.head.beyond === undefined ? journal : undefined;
    const made = rebuiltCheckpoint({
      orgId,
      templateId,
      ...(reads ? { journal: this.placeOf(checkpoints, reads, file) } : {}),
      ...(kept !== undefined && kept.setId === undefined ? { kept } : {}),
      marks,
      unreadRuns,
      snapshots: this.deps.snapshots?.(orgId, templateId) ?? { taken: [], has: () => false },
    });
    if (made === undefined) return refusal;
    const isAlive = (mark: MaskingWritingMark): boolean => !this.died(mark);
    checkpoints.remake({ orgId, templateId, runId: made.runId }, made.checkpoint, isAlive);
    if (file !== undefined) this.take(file);
    this.deps.log(
      `[WARN] dataops:anonymize: what the last masking run of ${templateId} on ${orgId} kept ` +
        'does not say whole where it stopped. ' +
        (made.checkpoint
          ? `It is made again from what this machine holds of run ${made.runId}, which a resume ` +
            'carries on: the records it may have masked past there are masked again.'
          : 'By the last line of its journal that reads, nothing was left to mask.'),
    );
    return undefined;
  }

  /** Where the run of a journal stood at its last line that reads. */
  private placeOf(
    checkpoints: MaskingCheckpointStore,
    { head, lines }: JournalLines,
    file: string | undefined,
  ): NonNullable<LeftOfRuns['journal']> {
    const writtenAt = file && statSync(file, { throwIfNoEntry: false })?.mtime.toISOString();
    const { checkpoint } = checkpointOfJournal(head, lines, writtenAt || head.startedAt);
    return {
      runId: head.runId,
      ...(checkpoint ? { checkpoint } : {}),
      // A restore finds the runs to tell by their notes.
      restoresTold:
        head.restoresTold === true &&
        checkpoints.markOf(head.orgId, head.templateId, head.runId) !== undefined,
    };
  }

  /** Why a resume is refused while a run whose note is kept writes: here, or in a process alive. */
  private goingOn(checkpoints: MaskingCheckpointStore, run: MaskedRun): string | undefined {
    const on = this.notedGoingOn(checkpoints, run.orgId, run.templateId);
    if (!on) return undefined;
    return on.in ? resumeRefusals.markAlive(run, on.in) : resumeRefusals.writtenHere(run);
  }

  /** The run whose note is kept that still writes, and the process it does in when it is not this one. */
  private notedGoingOn(
    checkpoints: MaskingCheckpointStore,
    orgId: string,
    templateId: string,
  ): { runId: string; in?: Parameters<typeof resumeRefusals.markAlive>[1] } | undefined {
    const { marks, unreadRuns } = checkpoints.writingMarks(orgId, templateId);
    const here = [...marks.map((mark) => mark.runId), ...unreadRuns].find((id) =>
      this.runsHere.has(id),
    );
    if (here !== undefined) return { runId: here };
    const alive = marks.find((mark) => !this.died(mark));
    if (alive) return { runId: alive.runId, in: { ...alive, pid: alive.writer.pid } };
    // A note that does not read names its run by its key alone: what that run noted elsewhere says it.
    const other =
      unreadRuns.length > 0
        ? this.deps.writtenByOthers?.(orgId).find((w) => unreadRuns.includes(w.runId))
        : undefined;
    return other ? { runId: other.runId, in: other } : undefined;
  }

  /** Whether the run a mark is of writes no more: neither in this handler nor in a process alive. */
  private died(mark: MaskingWritingMark): boolean {
    return (
      !this.runsHere.has(mark.runId) &&
      !writtenElsewhere(
        { writer: mark.writer, startedAt: mark.startedAt, lastWriteAt: mark.lastWriteAt },
        this.deps.self ?? THIS_HOST,
        this.deps.checks,
      )
    );
  }

  /** Why a resume is refused for the marks of runs that began writing and said nothing since. */
  private markRefusal(checkpoints: MaskingCheckpointStore, run: MaskedRun): Refused | undefined {
    const goingOn = this.goingOn(checkpoints, run);
    if (goingOn !== undefined) return { refusal: goingOn };
    const { marks, unread } = checkpoints.writingMarks(run.orgId, run.templateId);
    if (unread) return { refusal: resumeRefusals.markUnread(run), remake: {} };
    const stopped = marks.at(-1);
    return stopped ? { refusal: resumeRefusals.markStopped(run, stopped), remake: {} } : undefined;
  }

  /**
   * The note a run of whole objects leaves before its first write, that it
   * writes the org (`FirstWrite`): its `before()` goes before each write.
   *
   * @param journal - The journal the run writes, if it began one.
   */
  firstWrite(
    run: {
      runId: string;
      carriesOn?: string;
      orgId: string;
      templateId: string;
      kept?: MaskingRunKept;
    },
    journal: MaskingWriteAhead | undefined,
  ): FirstWrite {
    const checkpoints = this.deps.checkpoints();
    // A run of every record takes, at its first write, the place of the runs already dead.
    const replaced =
      run.carriesOn === undefined
        ? (): string[] =>
            checkpoints
              .writingMarks(run.orgId, run.templateId)
              .marks.filter((mark) => mark.runId !== run.runId && this.died(mark))
              .map((mark) => mark.runId)
        : undefined;
    return new FirstWrite(
      checkpoints,
      run,
      this.deps.self ?? THIS_HOST,
      journal,
      () => this.runsHere.add(run.runId),
      replaced,
    );
  }

  /**
   * The store a run of this handler says where it got through, as it ends:
   * the run writes no more here. Of a whole run (`whole`), what it says takes
   * the place of the runs that died writing (`MaskingCheckpointStore`).
   */
  settling(runId: string, whole: boolean): MaskingCheckpointStore {
    this.runsHere.delete(runId);
    return this.deps
      .checkpoints()
      .of(runId, whole ? (marks) => marks.filter((mark) => this.died(mark)) : undefined);
  }

  /**
   * Take a journal away once what it says is kept. A dry run keeps it in
   * memory alone: its file stays, and is not read again here.
   */
  private take(file: string, quietly = false): void {
    if (this.deps.readOnly?.()) this.leftThere.add(file);
    else if (quietly) removeQuietly(file);
    else rmSync(file, { force: true });
  }

  /** A journal a process alive writes: said, and no resume carries its run on. */
  private writtenByOther(run: MaskedRun, head: JournalHead): Adopted {
    this.deps.log(
      `[INFO] dataops:anonymize: masking run ${head.runId} of ${run.templateId} on ${run.orgId} ` +
        `is still written by process ${head.writer.pid}, alive: where it stopped is read from ` +
        'its journal once that process is gone, or after a day without a write.',
    );
    return {
      state: 'writing',
      refusal: resumeRefusals.writtenElsewhere(run, head.runId, head.writer.pid),
    };
  }

  private adopt(
    orgId: string,
    templateId: string,
    checkpoints: MaskingCheckpointStore,
    run: MaskedRun,
  ): Adopted {
    const folder = this.folder();
    if (folder === undefined) return { state: 'none' };
    const file = maskingJournalFile(folder, orgId, templateId);
    if (this.writing.has(file)) {
      return { state: 'writing', refusal: resumeRefusals.writtenHere(run) };
    }
    if (this.leftThere.has(file)) return { state: 'none' };
    const read = readJournal(file);
    if ('none' in read) {
      this.take(file);
      return { state: 'none' };
    }
    if ('unopened' in read) {
      const goingOn = this.goingOn(checkpoints, run);
      if (goingOn !== undefined) return { state: 'writing', refusal: goingOn };
      this.deps.log(
        `[WARN] dataops:anonymize: ${file}, the journal of a masking run of ${templateId} on ` +
          `${orgId}, could not be opened (${read.unopened}): it is left as it is.`,
      );
      return {
        state: 'unread',
        refusal: resumeRefusals.journalUnopened(run, file, read.unopened),
        left:
          `Its journal, ${file}, could not be opened (${read.unopened}): close what holds it, ` +
          'or give yourself the right to read it',
      };
    }
    if ('unread' in read) {
      this.deps.log(
        `[WARN] dataops:anonymize: ${file} does not read as the journal of a masking run ` +
          `(${read.unread}).`,
      );
      const { before } = read;
      if (before && this.writtenElsewhere(file, before.head)) {
        return this.writtenByOther(run, before.head);
      }
      const ours = before?.head.orgId === orgId && before.head.templateId === templateId;
      return {
        state: 'unread',
        refusal: resumeRefusals.journalUnread(run, file, read.unread),
        remake: { file, ...(ours ? { journal: before } : {}) },
      };
    }
    const { head, lines } = read;
    if (head.orgId !== orgId || head.templateId !== templateId) {
      return {
        state: 'unread',
        refusal: resumeRefusals.journalUnread(
          run,
          file,
          'it is the journal of another org or template',
        ),
        remake: { file },
      };
    }
    if (this.writtenElsewhere(file, head)) return this.writtenByOther(run, head);
    /** The journal reads, and does not say by itself where the org stands. */
    const remake: NotesToRemake = { file, journal: read };
    // Of a last run that said where it got that cannot be read, no journal is
    // told for where the org stands, nor removed: a read that failed is no answer.
    const settled = checkpoints.lastSettled(orgId, templateId);
    if (settled === 'unread') {
      return { state: 'unread', refusal: resumeRefusals.settledUnread(run, file), remake };
    }
    // The note of the run of the journal, which does not read: no answer
    // either way, and neither the journal nor the note is touched.
    const mark = checkpoints.markOf(orgId, templateId, head.runId);
    if (mark === 'unread') {
      this.deps.log(
        `[WARN] dataops:anonymize: the note of masking run ${head.runId} does not read.`,
      );
      return { state: 'unread', refusal: resumeRefusals.markUnread(run), remake };
    }
    /**
     * The run of the journal said where it got through it: its note goes, and
     * those of the runs that had died writing as it wrote first (`replaces`).
     */
    const takeNotes = (): void => {
      checkpoints.unmark(orgId, templateId, head.runId);
      for (const id of mark?.replaces ?? []) checkpoints.unmark(orgId, templateId, id);
    };
    // Given up as the run went, and left on the disk: it stops short of where the run got.
    if (mark?.journal === 'none') {
      this.deps.log(
        `[WARN] dataops:anonymize: ${file} was given up by masking run ${head.runId} as it ` +
          'went, and stops short of where it got.',
      );
      return { state: 'unread', refusal: resumeRefusals.journalCut(run, file, head.runId), remake };
    }
    const savedAt =
      statSync(file, { throwIfNoEntry: false })?.mtime.toISOString() ?? new Date().toISOString();
    const made = checkpointOfJournal(head, lines, savedAt);
    const said = `[INFO] dataops:anonymize: masking run ${head.runId} of ${templateId} on ${orgId}`;
    // Begun before the last run that said where it got had spoken, decided by
    // name, never by date: of that run, or of one it took the place of, the
    // journal says no more where the org stands, and goes; of any other run,
    // one that wrote while that run spoke, a journal that sent calls is no
    // answer either way, and stays, named.
    if (settled !== undefined && head.since !== settled.runId) {
      if (head.runId === settled.runId || settled.superseded.includes(head.runId)) {
        this.take(file, true);
        const whose =
          head.runId === settled.runId
            ? 'a run that said where it got as it ended'
            : `a run whose place run ${settled.runId} took as it said where it got`;
        this.deps.log(
          `[WARN] dataops:anonymize: ${file}, the journal of masking run ${head.runId}, is of ` +
            `${whose}: it is not taken for where the org stands, and is ` +
            `${existsSync(file) ? 'left as it is' : 'removed'}.`,
        );
        return { state: 'none' };
      }
      if (made.sent) {
        this.deps.log(
          `[WARN] dataops:anonymize: ${file}, the journal of masking run ${head.runId}, was ` +
            `begun before run ${settled.runId} said where it got, which did not take its place.`,
        );
        return {
          state: 'unread',
          refusal: resumeRefusals.journalOverlapped(run, file, head.runId, settled.runId),
          remake,
        };
      }
    }
    // Said past the bound before any call: nothing the store kept was overtaken.
    if (head.beyond !== undefined && made.sent) {
      checkpoints.clear(orgId, templateId);
      takeNotes();
      this.take(file);
      this.deps.log(
        `[WARN] dataops:anonymize: masking run ${head.runId} stopped without ending, the org ` +
          `having refused more than ${MAX_CHECKPOINT_REFUSED} of its records, more than a ` +
          'resume carries on: only a full run masks them, and where an earlier run stopped is ' +
          'forgotten.',
      );
      return { state: 'cleared' };
    }
    // No call went: the mark it may have left as its first call was about to go is taken
    // back; the notes of the runs it would have taken the place of stay.
    if (!made.sent) {
      checkpoints.unmark(orgId, templateId, head.runId);
      this.take(file);
      return { state: 'unchanged' };
    }
    if (!made.checkpoint) {
      checkpoints.clear(orgId, templateId);
      takeNotes();
      this.take(file);
      this.deps.log(`${said} stopped without ending, its last call answered: nothing is left.`);
      return { state: 'cleared' };
    }
    const refused = refusedCount(made.checkpoint.objects);
    if (refused > MAX_CHECKPOINT_REFUSED || !checkpointSchema.safeParse(made.checkpoint).success) {
      checkpoints.clear(orgId, templateId);
      takeNotes();
      this.take(file);
      this.deps.log(
        `[WARN] dataops:anonymize: masking run ${head.runId} stopped without ending, leaving ` +
          `${refused} record(s) the org refused and the rows of the call it stopped during, ` +
          `more than a resume carries on (${MAX_CHECKPOINT_REFUSED}): only a full run masks them.`,
      );
      return { state: 'cleared' };
    }
    try {
      checkpoints.save(made.checkpoint);
    } catch (err: unknown) {
      const why = err instanceof Error ? err.message : String(err);
      this.deps.log(
        `[WARN] dataops:anonymize: where masking run ${head.runId} stopped was not kept: ` +
          `${why}; its journal stays.`,
      );
      return {
        state: 'kept',
        refusal: resumeRefusals.notKept(run, head.runId, why),
        left: `Where it stopped could not be kept (${why}): free room on the disk`,
      };
    }
    takeNotes();
    this.take(file);
    this.deps.log(
      `${said} stopped without ending: where it got is kept from its journal, and a resume ` +
        'carries it on.',
    );
    return { state: 'adopted' };
  }

  /**
   * Begin the journal of a run, in place of the one before it, which the
   * run's start adopted. None when the host keeps no backups on its disk,
   * when another process alive writes the journal of the same template on
   * the same org, or when its folder cannot be made: said in the log, and
   * the run goes on as before, keeping where it stopped only as it ends.
   *
   * @param standing - Where the run stands, read each time its head is written.
   * @param names - The names it drew, read then too.
   */
  begin(
    run: MaskingJournalRun,
    standing: () => MaskingStanding,
    names: NamesDrawn,
  ): MaskingWriteAhead | undefined {
    const folder = this.folder();
    if (folder === undefined) return undefined;
    const file = maskingJournalFile(folder, run.orgId, run.templateId);
    try {
      const before = readJournal(file);
      if ('head' in before && this.writtenElsewhere(file, before.head)) {
        this.deps.log(
          `[WARN] dataops:anonymize ${run.runId}: another process is masking ${run.orgId} with ` +
            `${run.templateId}, and writes its journal: this run keeps none, and where it stops ` +
            'is kept only as it ends.',
        );
        return undefined;
      }
      makeOwnerOnlyDirSync(folder);
    } catch (err: unknown) {
      this.deps.log(
        `[WARN] dataops:anonymize ${run.runId}: its journal was not begun (` +
          `${err instanceof Error ? err.message : String(err)}): where it stops is kept only as ` +
          'it ends.',
      );
      return undefined;
    }
    const self = this.deps.self ?? THIS_HOST;
    // The last run that had spoken as this one begins, by name: see `since`.
    const settled = this.deps.checkpoints().lastSettled(run.orgId, run.templateId);
    const journal = new MaskingWriteAhead(
      file,
      {
        kind: 'head',
        runId: run.runId,
        ...(run.carriesOn !== undefined ? { carriesOn: run.carriesOn } : {}),
        snapshot: run.snapshot,
        orgId: run.orgId,
        templateId: run.templateId,
        fingerprint: run.fingerprint,
        writer: { pid: self.pid, hostStartedAt: self.startedAt },
        startedAt: new Date().toISOString(),
        restoresTold: true,
        ...(typeof settled === 'object' ? { since: settled.runId } : {}),
        ...(run.rules ? { rules: run.rules } : {}),
      },
      () => ({ ...standing(), namesGiven: names.namesGiven() }),
      {
        log: this.deps.log,
        ended: () => this.writing.delete(file),
      },
    );
    this.writing.add(file);
    journal.page();
    return journal.broken ? undefined : journal;
  }
}

/** The head of a journal, but where the run stands, which is read as it is written. */
type HeadOfRun = Omit<JournalHead, 'objects' | 'namesGiven' | 'history'>;

/** The journal of one run as it writes it: see the module's comment. */
export class MaskingWriteAhead {
  /** Whether a write failed: the journal is gone, and the run writes no more of it. */
  broken = false;

  /** Whether the run has sent a call: every head written after it says so. */
  private sentAny = false;

  /**
   * The records each object holds refused that the run cannot take back, as
   * the journal last said it: those it has still to try again left out.
   */
  private readonly refusedOf = new Map<string, number>();

  /**
   * The rows the run is to try again, as its first head found them: refused
   * by the run it resumes, or of that run's call in flight. Each leaves the
   * set once a call of this run sent it.
   */
  private toRetry: Set<string> | undefined;

  /** Of a run past what a checkpoint keeps of refused records, how many: the journal says no more. */
  private beyond: number | undefined;

  /** Told once the journal is given up on an error: the run's note says it writes none (`FirstWrite`). */
  private givenUp: (() => void) | undefined;

  constructor(
    private readonly file: string,
    private readonly head: HeadOfRun,
    private readonly standing: () => MaskingStanding & { namesGiven?: string },
    private readonly host: { log: (line: string) => void; ended: () => void },
  ) {}

  /**
   * Write the head again, where the run stands now, in place of the file: as
   * the run begins, and before each page it sends. Written beside it, then
   * put in its place, the journal is one or the other, never half of one.
   */
  page(): void {
    if (this.beyond !== undefined) return;
    const now = this.standing();
    this.toRetry ??= new Set(
      now.objects.flatMap((o) => [...o.refused, ...(o.unconfirmed ?? []).map((row) => row.id)]),
    );
    this.refusedOf.clear();
    for (const o of now.objects) this.refusedOf.set(o.objectApiName, this.settled(o.refused));
    if (this.past()) return;
    this.writeHead({
      ...this.head,
      ...(this.sentAny ? { sent: true as const } : {}),
      objects: now.objects.map(copyOf),
      ...(now.namesGiven !== undefined ? { namesGiven: now.namesGiven } : {}),
      ...(now.history ? { history: now.history } : {}),
    });
  }

  /**
   * Whether the run holds more refused records than a checkpoint keeps: the
   * journal is then written once more, a head that counts them and holds no
   * Id, and says nothing after it.
   */
  private past(): boolean {
    const refused = [...this.refusedOf.values()].reduce((sum, n) => sum + n, 0);
    if (refused <= MAX_CHECKPOINT_REFUSED) return false;
    this.beyond = refused;
    this.writeHead({
      ...this.head,
      ...(this.sentAny ? { sent: true as const } : {}),
      beyond: refused,
      objects: [],
    });
    return true;
  }

  /** Of an object's refused records, those the run cannot take back: see {@link toRetry}. */
  private settled(refused: readonly string[]): number {
    const toRetry = this.toRetry;
    return toRetry === undefined || toRetry.size === 0
      ? refused.length
      : refused.filter((id) => !toRetry.has(id)).length;
  }

  /** Put `head` in place of the file: written beside it, then renamed, never half written. */
  private writeHead(head: JournalHead): void {
    this.write(() => {
      const next = `${this.file}.next`;
      writeFileSync(next, `${JSON.stringify(head)}\n`, { mode: OWNER_ONLY_FILE_MODE });
      renameSync(next, this.file);
    });
  }

  /**
   * Before an update goes: the rows it sends. A batch whose rows the object
   * holds as refused, or unconfirmed, tries them again, behind where the run
   * reads on; any other is a page's, and the run reads on past its last row
   * once the call is past.
   *
   * @param progress - Where the object stands as the call goes.
   * @param batch - What the call sends: each row's Id and the masked values.
   */
  sent(progress: MaskingProgress, batch: ReadonlyArray<Record<string, unknown>>): void {
    this.sentAny = true;
    if (this.beyond !== undefined) return;
    const held = new Set([
      ...progress.refused,
      ...(progress.unconfirmed ?? []).map((row) => row.id),
    ]);
    const last = batch.at(-1)?.Id;
    const ofPage =
      !batch.some((row) => held.has(String(row.Id))) &&
      typeof last === 'string' &&
      RECORD_ID.test(last);
    this.append({
      kind: 'sent',
      object: progress.objectApiName,
      rows: batch.flatMap(unconfirmedRowOf),
      ...(ofPage ? { afterId: last } : {}),
    });
  }

  /**
   * Once the org answered an update: where its object stands, the rows the
   * org took out of those it had refused and of those unconfirmed — the run
   * takes them out of its own lists once the page is written.
   *
   * @param progress - Where the object stands as the answer is taken.
   * @param batch - What the call sent.
   * @param refused - The ids the org refused of it.
   */
  answered(
    progress: MaskingProgress,
    batch: ReadonlyArray<Record<string, unknown>>,
    refused: readonly string[],
  ): void {
    if (this.beyond !== undefined) return;
    const again = new Set(refused);
    const sent = new Set(batch.map((row) => String(row.Id)));
    const state = copyOf(progress);
    state.refused = state.refused.filter((id) => !sent.has(id) || again.has(id));
    const unconfirmed = (state.unconfirmed ?? []).filter((row) => !sent.has(row.id));
    if (unconfirmed.length > 0) state.unconfirmed = unconfirmed;
    else delete state.unconfirmed;
    // Tried by this run: refused now, a row is refused for good.
    for (const id of sent) this.toRetry?.delete(id);
    this.refusedOf.set(state.objectApiName, this.settled(state.refused));
    if (this.past()) return;
    this.append({ kind: 'state', progress: state });
  }

  /**
   * The run ended, and what it left is kept, or forgotten: its journal goes,
   * unless another run's has taken its place since.
   */
  end(): void {
    this.host.ended();
    const read = readJournal(this.file);
    if (!('head' in read) || read.head.runId === this.head.runId) removeQuietly(this.file);
  }

  /** The run ended, and what it left was not kept: its journal stays for the next reading. */
  release(): void {
    this.host.ended();
  }

  /** Tell `listener` once the journal is given up on an error. */
  whenGivenUp(listener: () => void): void {
    this.givenUp = listener;
  }

  private append(line: CallLine): void {
    this.write(() => {
      appendFileSync(this.file, `${JSON.stringify(line)}\n`, { mode: OWNER_ONLY_FILE_MODE });
    });
  }

  /**
   * Write, or say why the journal is given up: what is left of it goes, so
   * that no reading takes a journal that stopped short for where the run is.
   */
  private write(writing: () => void): void {
    if (this.broken) return;
    try {
      writing();
    } catch (err: unknown) {
      this.broken = true;
      // Said first: a journal that could not be removed stops short of where the run gets.
      this.givenUp?.();
      removeQuietly(this.file);
      this.host.ended();
      this.host.log(
        `[WARN] dataops:anonymize ${this.head.runId}: its journal could not be written (` +
          `${err instanceof Error ? err.message : String(err)}), and was given up: where the ` +
          'run stops is kept only as it ends.',
      );
    }
  }
}
