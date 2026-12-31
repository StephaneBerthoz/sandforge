/**
 * What runs from this machine wrote to an org that its `/limits` has not
 * counted yet, for a storage gate to take off what the org says it has left.
 *
 * Salesforce counts a load in `DataStorageMB` minutes after it: a Developer
 * Edition of 5 MB still said 5 left a hundred seconds after a load of
 * 1.95 MB, and 2 only 384 seconds after it; a scratch org said 500 of 500
 * sixteen seconds after 1,500 contacts. A run started in between read room
 * the first had already taken, and its gate let through what no longer fit.
 *
 * Each gate that reads `/limits` of an org notes what it said, and each run
 * notes what it wrote when it ends: per object, the records it created less
 * those it deleted. What a gate takes off is what the runs that ended in the
 * last {@link UNCOUNTED_WINDOW_MINUTES} minutes wrote, sized as the gate that
 * let each through weighed its records, else by the gate's own sizes, less
 * the drop `/limits` shows since the last thing it said before
 * the first of them: nothing once it has counted them, never more room than
 * it says. The folder is the journals' own, one file per org under its
 * 15-character id, so the panel and the command lines of the same user see
 * each other's runs.
 *
 * A run its gate lets through notes, before its first write, what it was let
 * through to write ({@link noteStorageBegun}), and its end closes it. Two runs
 * into the same org at once did not see each other: the second's gate read
 * room the first was about to take, the first noting nothing until it ended.
 * A run still writing is taken off by what it was let through to write less
 * what the org has counted since it began, for as long as its process runs,
 * or until whatever ran it is over ({@link noteStorageEnded}).
 *
 * The sweep of a run's removal reads there too which runs wrote beside it
 * ({@link runsNotedIn}). One that keeps no file of its own is named in the
 * audit trail alone, as it ends and never when it was killed; and what the
 * extension keeps of its runs, their files and their trail, is in the
 * editor's storage, which no command line reads, nor it what theirs keep.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname, uptime } from 'node:os';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import { BYTES_PER_MB, type ForgeUnendedRun, type UncountedWrites } from '@sandforge/shared';
import { FILE_HELD, putInPlace, withFileHeld } from '../../core/storage/fileLock.js';
import { makeOwnerOnlyDirSync } from '../../core/storage/ownerOnlyFiles.js';
import { sayUnknownLine } from '../../core/storage/unreadKept.js';
import { isOrganizationId } from '../audit/auditOrgKeys.js';

/**
 * Minutes after its end a run's writes are taken off what `/limits` says, at
 * most: past the slowest count measured, 384 seconds.
 */
export const UNCOUNTED_WINDOW_MINUTES = 10;

/** How long what is noted is kept: what a gate said before a long run began is its baseline. */
const KEPT_MS = 24 * 60 * 60_000;

/** How long at least a run {@link runsNotedIn} tells of is kept, for the removal of a run beside it. */
const RUNS_KEPT_MS = 90 * KEPT_MS;

/**
 * Lines past which the file is rewritten with what is still kept, those of
 * the runs {@link runsNotedIn} tells of not counted: kept longer, they would
 * have it rewritten at each note.
 */
const LINES_BEFORE_PRUNE = 200;

/**
 * What the files are made with, in a folder made likewise
 * (`ownerOnlyFiles`): their owner's alone, as the checkpoints, locks and run
 * histories beside them are. They say which orgs this user wrote to, when
 * and how much. The folder, made before 1.84 as the umask left it, stayed
 * every local user's to open: it is shut as a note is added.
 */
const FILE_MODE = 0o600;

const MINUTE_MS = 60_000;

/**
 * How long the org may go on with the last call of a run whose process is
 * gone, as long as its longest call runs: a REST call was seen to write forty
 * seconds after its run was killed.
 */
const LAST_CALL_MS = 10 * MINUTE_MS;

/**
 * How long before a run is seen gone it is counted up to, when nothing says it
 * still ran then: past the minute a sweep gives this machine's clock and the
 * org's (`OTHER_RUN_LEEWAY_MS`), so the run that saw it gone as it began
 * shares no window with it.
 */
const SEEN_GONE_LEAD_MS = 2 * MINUTE_MS;

/** Where the notes are kept, and when now is: tests give both. */
export interface StorageWrittenOptions {
  /** The folder: {@link storageWrittenDirOf} when not told. */
  dir?: string;
  now?: Date;
  /**
   * Whether the process that noted a run as begun still runs: told by its
   * id on this machine ({@link processRuns}) unless a test says.
   */
  alive?: (pid: number, host: string) => boolean;
}

/**
 * Whether a process of this machine runs, by its id: signal 0 tests it and
 * sends nothing, refused for one of another user's that runs. A run noted on
 * another machine sharing the folder cannot be told: taken for running.
 */
function processRuns(pid: number, host: string): boolean {
  if (host !== hostname()) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The bytes `rows` records of an object take, by the sizes of the gate that asks. */
export type RecordBytesOf = (objectApiName: string, rows: number) => number;

/**
 * The folder the notes are kept in: `storage-written/` in the folder
 * `SANDFORGE_JOURNAL_DIR` names, or in `.sandforge` in the home directory —
 * where the runs' journals and checkpoints are kept.
 */
export function storageWrittenDirOf(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['SANDFORGE_JOURNAL_DIR'];
  const home =
    dir !== undefined && dir.trim() !== '' ? resolve(dir) : join(homedir(), '.sandforge');
  return storageWrittenDirIn(home);
}

/** The folder of the notes in the folder the runs' journals are kept in. */
export function storageWrittenDirIn(journalDir: string): string {
  return join(journalDir, 'storage-written');
}

/** Where a name that is no org's id is said: on stderr, or where {@link noteRunsAs} was told. */
type SayLine = (line: string) => void;

const onStderr: SayLine = (line) => void process.stderr.write(`${line}\n`);

let say: SayLine = onStderr;

/** The names already said to be no org's id, each once for as long as the process runs. */
const saidNoId = new Set<string>();

/** The Organization Id an org answers with now, for the id it is registered under: {@link noteOrgsUnder}. */
let idNow: (orgId: string) => string | undefined = () => undefined;

/**
 * Have the runs of each org noted under the Organization Id it answers with
 * now, whatever id names it: the extension's, whose registry keeps a sandbox
 * under the id it had before a refresh. A command line notes under the id it
 * reads as it runs: under two, a removal from either side saw none of the
 * other's runs on a refreshed sandbox.
 *
 * @param now - The id an org answered with last; undefined for one it does not know.
 */
export function noteOrgsUnder(now: (orgId: string) => string | undefined): void {
  idNow = now;
}

/** The id what is noted of `orgId` goes under: the one it answers with now, where it is known ({@link noteOrgsUnder}). */
export function orgIdNow(orgId: string): string {
  return idNow(orgId) ?? orgId;
}

/**
 * What the files kept of an org on this machine are named by: the first
 * fifteen characters of the Organization Id it answers with now
 * ({@link noteOrgsUnder}), or nothing for what is not one.
 */
export function orgFileKey(orgId: string): string | undefined {
  const id = orgIdNow(orgId);
  return isOrganizationId(id) ? id.slice(0, 15) : undefined;
}

/**
 * The file of an org, or nothing for what is not an Organization Id, which is
 * said. Passed over in silence, a restore that named its org by an alias was
 * noted nowhere: a removal deleted what was made while it wrote, and a storage
 * check read room it had taken. Once it has ended, the audit trail names it by
 * that alias, which a removal reads too.
 */
export function notesFileOf(
  orgId: string,
  options: StorageWrittenOptions = {},
): string | undefined {
  const key = orgFileKey(orgId);
  if (key === undefined) {
    if (!saidNoId.has(orgId)) {
      saidNoId.add(orgId);
      // A username is a person's login: never in a log, nor on a terminal.
      const named = orgId.includes('@') ? 'A username' : JSON.stringify(orgId);
      say(
        `${named} is not an Organization Id: what runs write to that org is not noted ` +
          'on this machine. A storage check of the org does not count them, and the removal of a ' +
          'run that wrote to it at the same time counts them only once they have ended: beside ' +
          'one still running, or killed, check by hand what was made meanwhile before you delete ' +
          'what came late.',
      );
    }
    return undefined;
  }
  return join(options.dir ?? storageWrittenDirOf(), `${key}.ndjson`);
}

/** A run as its notes name it: the id of its operation, or of its run on the command line. */
const runKeySchema = z.string().min(1).max(200);

/** What a run brings its org to: see {@link RunAim}. */
const aimSchema = z.object({
  id: runKeySchema,
  objects: z.array(z.string().min(1).max(80)).optional(),
});

/**
 * What a run brings its org to, which a later one can finish once it was
 * killed: the checkpoint of a rewind, the rewind an undo reverses.
 */
export interface RunAim {
  /** The id of the checkpoint, or of the rewind. */
  id: string;
  /** The objects it is limited to; absent, all of them. */
  objects?: readonly string[];
}

/** Whether a run that reached `reached` did all a run toward `aim` was to do. */
function reaches(reached: RunAim, aim: RunAim): boolean {
  if (reached.id !== aim.id) return false;
  if (reached.objects === undefined) return true;
  const taken = new Set(reached.objects);
  return aim.objects !== undefined && aim.objects.every((object) => taken.has(object));
}

/**
 * One line of the file: what `/limits` said was left, what a run wrote, per
 * object, as it ended, or what a run its gate let through was to write, in
 * MB, as it began, with the process that writes it; or, of a run that never
 * said it ended, up to when it may have written, once its process was seen
 * gone ({@link goneIn}).
 */
const noteSchema = z.union([
  z.object({ at: z.string(), saidMB: z.number() }),
  z.object({
    at: z.string(),
    wrote: z.record(z.string(), z.number()),
    over: z.array(z.string()).optional(),
    run: runKeySchema.optional(),
    mb: z.number().positive().optional(),
    whole: z.literal(true).optional(),
    reached: aimSchema.optional().catch(undefined),
  }),
  z.object({
    at: z.string(),
    begunMB: z.number().nonnegative(),
    run: runKeySchema,
    pid: z.number().int().positive(),
    host: z.string(),
    rowBytes: z.record(z.string(), z.number().nonnegative()).optional(),
    action: z.string().min(1).max(60).optional(),
    side: z.enum(['extension', 'terminal']).optional(),
    sas: z.string().min(1).max(100).optional(),
    keptAs: runKeySchema.optional(),
    aim: aimSchema.optional().catch(undefined),
  }),
  z.object({ at: z.string(), run: runKeySchema, goneBy: z.string() }),
]);
interface Said {
  at: number;
  saidMB: number;
}
interface Wrote {
  at: number;
  wrote: Readonly<Record<string, number>>;
  /** The objects it wrote records of that `wrote` does not name ({@link othersNotedIn}). */
  over?: readonly string[];
  run?: string;
  /**
   * What it is taken for having written, in MB, where its objects are not
   * known: of a run whose end was noted for it ({@link noteStorageEnded}),
   * what its gate let it through to write.
   */
  mb?: number;
  /** Set of a run that ended well: each of its calls was answered, and `wrote` and `over` name all it wrote to. */
  whole?: true;
  /** What it brought its org to, of a run that ended well there. */
  reached?: RunAim;
}
interface Begun {
  at: number;
  begunMB: number;
  run: string;
  pid: number;
  host: string;
  /**
   * What its gate weighed a record of each object at, in bytes: what its end
   * is weighed by ({@link noteStorageBegun}).
   */
  rowBytes?: Readonly<Record<string, number>>;
  /** What it does, of a run {@link runsNotedIn} tells of. */
  action?: string;
  /** Which side ran it ({@link noteRunsAs}). */
  side?: RunSide;
  /** The mark of the sas it writes to, of a load (`sasMarkOf`). */
  sas?: string;
  /** The id its journal or its file has, when it is not `run`. */
  keptAs?: string;
  /** What it brings its org to, of a run a later one can finish. */
  aim?: RunAim;
}
interface Gone {
  /** When its process was first seen gone. */
  at: number;
  run: string;
  /** Up to when it may have written. */
  goneBy: number;
}
type Note = Said | Wrote | Begun | Gone;

/**
 * The notes of a file in the order they were added, a line that does not hold
 * passed over: a whole one is said, and given to `unread` as it stands.
 */
function notesAdded(file: string, unread: string[] = []): Note[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const notes: Note[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let said: unknown;
    try {
      said = JSON.parse(line);
    } catch {
      continue;
    }
    const read = noteSchema.safeParse(said);
    const time = read.success ? Date.parse(read.data.at) : Number.NaN;
    const goneBy = read.success && 'goneBy' in read.data ? Date.parse(read.data.goneBy) : 0;
    if (!read.success || Number.isNaN(time) || Number.isNaN(goneBy)) {
      unread.push(line);
      sayUnknownLine(file, said);
      continue;
    }
    const { data } = read;
    if ('goneBy' in data) {
      notes.push({ at: time, run: data.run, goneBy });
      continue;
    }
    notes.push(
      'saidMB' in data
        ? { at: time, saidMB: data.saidMB }
        : 'wrote' in data
          ? {
              at: time,
              wrote: data.wrote,
              ...(data.over !== undefined ? { over: data.over } : {}),
              ...(data.run !== undefined ? { run: data.run } : {}),
              ...(data.mb !== undefined ? { mb: data.mb } : {}),
              ...(data.whole ? { whole: data.whole } : {}),
              ...(data.reached !== undefined ? { reached: data.reached } : {}),
            }
          : {
              at: time,
              begunMB: data.begunMB,
              run: data.run,
              pid: data.pid,
              host: data.host,
              ...(data.rowBytes !== undefined ? { rowBytes: data.rowBytes } : {}),
              ...(data.action !== undefined ? { action: data.action } : {}),
              ...(data.side !== undefined ? { side: data.side } : {}),
              ...(data.sas !== undefined ? { sas: data.sas } : {}),
              ...(data.keptAs !== undefined ? { keptAs: data.keptAs } : {}),
              ...(data.aim !== undefined ? { aim: data.aim } : {}),
            },
    );
  }
  return notes;
}

/** The notes of a file in the order they happened: two processes may add theirs out of it. */
function notesOf(file: string, unread?: string[]): Note[] {
  return notesAdded(file, unread).sort((a, b) => a.at - b.at);
}

/**
 * The runs of `notes` told with what they do ({@link noteStorageBegun}) that
 * never said they ended and whose process is seen gone now, with none noted so
 * since they last began, each as it is to be noted: what a killed run wrote
 * went on no later than now. Not told when it stopped, it is counted up to
 * a little before now, and no less than the longest call past the last note
 * made while it was still there, as each note looks. A run of another machine,
 * which cannot be looked at, is none of them; nor is one whose number this
 * machine gave another process once it started again: told by the time since,
 * which a virtual machine held by its host does not count whole, a run still
 * writing would read as gone.
 */
function goneIn(
  notes: readonly Note[],
  now: number,
  alive: (pid: number, host: string) => boolean,
): Gone[] {
  const settled = endedIn(notes);
  const seen = new Set<string>();
  const gone: Gone[] = [];
  for (let index = notes.length - 1; index >= 0; index--) {
    const note = notes[index];
    if (note === undefined || 'saidMB' in note || note.run === undefined) continue;
    if (settled.has(note.run) || seen.has(note.run)) continue;
    seen.add(note.run);
    // Its last word: noted gone, and not begun again since, it is told already.
    if (!('begunMB' in note) || note.action === undefined || alive(note.pid, note.host)) continue;
    const lastSeen = Math.max(note.at, notes.at(-1)?.at ?? note.at);
    gone.push({
      at: now,
      run: note.run,
      goneBy: Math.max(lastSeen + LAST_CALL_MS, now - SEEN_GONE_LEAD_MS),
    });
  }
  return gone;
}

/** A note of a run seen gone, as its line holds it. */
function goneLine({ at, run, goneBy }: Gone): string {
  const line = { at: new Date(at).toISOString(), run, goneBy: new Date(goneBy).toISOString() };
  return `${JSON.stringify(line)}\n`;
}

/**
 * Note in an org's file, held as it is, the runs seen gone now, before
 * whatever is noted next: when they were first seen so is all that says up to
 * when they wrote.
 */
function noteTheGone(file: string, now: number, options: StorageWrittenOptions): void {
  const gone = goneIn(notesOf(file), now, options.alive ?? processRuns);
  if (gone.length === 0) return;
  appendFileSync(file, gone.map(goneLine).join(''), { encoding: 'utf8', mode: FILE_MODE });
}

/**
 * Add a note to an org's file, with the runs seen gone as it is made, and
 * rewrite it with what is still kept once it grows. Never throws: a note that
 * cannot be kept leaves a later gate where it was before notes were kept.
 */
function append(orgId: string, note: object, options: StorageWrittenOptions): void {
  const file = notesFileOf(orgId, options);
  if (!file) return;
  const now = (options.now ?? new Date()).getTime();
  const line = (): void =>
    appendFileSync(file, `${JSON.stringify(note)}\n`, { encoding: 'utf8', mode: FILE_MODE });
  try {
    makeOwnerOnlyDirSync(options.dir ?? storageWrittenDirOf());
    // Held as it is rewritten: a note another run added meanwhile went with the old file.
    const change = (): void => {
      noteTheGone(file, now, options);
      line();
      keepWhatCounts(file, now);
    };
    withFileHeld(file, change, { staleMs: 2_000, waitMs: 3_000 });
  } catch (err: unknown) {
    // Its turn never came: noted all the same, and rewritten by a later note.
    if ((err as NodeJS.ErrnoException).code !== FILE_HELD) return;
    try {
      line();
    } catch {
      // Nothing to do: the gate reads what it can.
    }
  }
}

/** Rewrite an org's file with what still counts, and what does not read, once it holds more lines than it should. */
function keepWhatCounts(file: string, now: number): void {
  const unread: string[] = [];
  const notes = notesOf(file, unread);
  const told = new Set(
    notes.flatMap((note) => ('begunMB' in note && note.action !== undefined ? [note.run] : [])),
  );
  const ofRunsTold = new Set(
    notes.filter(
      (note) =>
        !('saidMB' in note) &&
        note.run !== undefined &&
        (told.has(note.run) || ('wrote' in note && note.reached !== undefined)) &&
        now - note.at <= RUNS_KEPT_MS,
    ),
  );
  if (notes.length - ofRunsTold.size <= LINES_BEFORE_PRUNE) return;
  const day = notes.filter((kept) => !ofRunsTold.has(kept) && now - kept.at <= KEPT_MS);
  const ended = endedIn(day);
  // A run still writing keeps what it began with, however many lines came since.
  const writing = day
    .slice(0, -LINES_BEFORE_PRUNE / 2)
    .filter((kept) => 'begunMB' in kept && !ended.has(kept.run));
  const keep = new Set([...ofRunsTold, ...writing, ...day.slice(-LINES_BEFORE_PRUNE / 2)]);
  const kept = notes
    .filter((note) => keep.has(note))
    .map((note) =>
      'goneBy' in note
        ? goneLine(note).trimEnd()
        : JSON.stringify({ ...note, at: new Date(note.at).toISOString() }),
    );
  const lines = [...unread, ...kept];
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, lines.length > 0 ? `${lines.join('\n')}\n` : '', {
    encoding: 'utf8',
    mode: FILE_MODE,
  });
  putInPlace(next, file);
}

/** Which side of SandForge runs a run: each keeps its runs where the other does not read them. */
export type RunSide = 'extension' | 'terminal';

let thisSide: RunSide = 'terminal';

/**
 * Have the runs this process notes said to be of `side`: the extension's, told as it starts.
 *
 * @param sayLine - Where a run that cannot be noted is said: the extension's
 *   log, as nobody reads its stderr. On stderr when not told.
 */
export function noteRunsAs(side: RunSide, sayLine: SayLine = onStderr): void {
  thisSide = side;
  say = sayLine;
}

/** Whether a run was run by the other side than this process's. */
export function isOfTheOtherSide(run: Pick<RunNoted, 'side'>): boolean {
  return run.side !== undefined && run.side !== thisSide;
}

/** Note what `/limits` of an org said it had left, in MB, as a gate read it. */
export function noteStorageSaid(
  orgId: string,
  remainingMB: number,
  options: StorageWrittenOptions = {},
): void {
  const at = (options.now ?? new Date()).toISOString();
  append(orgId, { at, saidMB: remainingMB }, options);
}

/**
 * Note, before a run's first write, what its gate let it through to write
 * to an org, in MB, by the run's key — the id of its operation, or of its run
 * on the command line — and the process that writes it: until its end is
 * noted under the same key ({@link noteStorageWritten}), or its process is
 * gone, the gates of that org take it off what `/limits` says. Nothing for
 * nothing to write, unless `action` says what the run does: a restore, which
 * no gate weighs, is noted for the sweep of a run beside it alone
 * ({@link runsNotedIn}), and taken off by no gate.
 *
 * `rowBytes`, what the gate weighed a record of each object at, weighs what
 * the run wrote once it ends, as the gate weighed it: run for real, a sync
 * let through for 117 accounts, 70 of them person accounts at 4 KB, was
 * taken off once ended as 117 accounts at 2 KB, 0.137 MB less than it took.
 */
export function noteStorageBegun(
  orgId: string,
  run: string,
  mb: number,
  options: StorageWrittenOptions & {
    rowBytes?: Readonly<Record<string, number>>;
    action?: string;
    sas?: string;
    keptAs?: string;
    aim?: RunAim;
  } = {},
): void {
  if (!Number.isFinite(mb) || mb < 0 || !runKeySchema.safeParse(run).success) return;
  if (mb === 0 && options.action === undefined) return;
  const at = (options.now ?? new Date()).toISOString();
  const rowBytes = Object.fromEntries(
    Object.entries(options.rowBytes ?? {}).filter(
      ([, bytes]) => Number.isFinite(bytes) && bytes >= 0,
    ),
  );
  append(
    orgId,
    {
      at,
      begunMB: mb,
      run,
      pid: process.pid,
      host: hostname(),
      ...(Object.keys(rowBytes).length > 0 ? { rowBytes } : {}),
      ...(options.action !== undefined ? { action: options.action, side: thisSide } : {}),
      ...(options.sas !== undefined ? { sas: options.sas } : {}),
      ...(options.keptAs !== undefined ? { keptAs: options.keptAs } : {}),
      ...(options.aim !== undefined ? { aim: options.aim } : {}),
    },
    options,
  );
}

/** A run noted with what it does, and when it wrote ({@link runsNotedIn}). */
export interface RunNoted {
  /**
   * The id it keeps what it writes under, which its removal knows it by: its
   * journal's or its file's, else its operation's.
   */
  id: string;
  action: string;
  /** The mark of the sas it writes to, of a load. */
  sas?: string;
  /** When it began, in epoch milliseconds. */
  from: number;
  /** When it ended, or up to when it may have written. */
  to: number;
  /** Its end is noted. */
  ended?: true;
  /**
   * Of one noted as having ended well, the objects it wrote records of, all of
   * them: each of its calls was answered.
   */
  objects?: readonly string[];
  /** Of one whose end is not, what a refusal names it by. */
  unended?: ForgeUnendedRun;
  side?: RunSide;
}

/**
 * The runs noted as begun in an org with what they do ({@link noteStorageBegun}),
 * from any window or terminal of this machine, in the last ninety days at
 * least. One whose end is not noted and whose process is gone was killed: it is
 * taken for having written up to when it was first seen gone ({@link goneIn}),
 * noted here when no note did before. One whose process still runs, or cannot be
 * looked at, on another machine, is still writing or was killed since and
 * nothing says when: it is taken for having written up to now, for a day at
 * most, as long as a gate takes a run for still writing. A Real-Time session
 * may write for days, and notes itself again as it goes on: a day from the
 * last of these.
 */
export function runsNotedIn(orgId: string, options: StorageWrittenOptions = {}): RunNoted[] {
  const file = notesFileOf(orgId, options);
  if (!file) return [];
  const now = (options.now ?? new Date()).getTime();
  const notes = notesOf(file);
  const gone = goneIn(notes, now, options.alive ?? processRuns);
  if (gone.length > 0) {
    notes.push(...gone);
    try {
      withFileHeld(file, () => noteTheGone(file, now, options), { staleMs: 2_000, waitMs: 3_000 });
    } catch {
      // Not kept: told all the same, and noted by whatever looks next.
    }
  }
  const endOf = new Map(
    notes.flatMap((note) =>
      'wrote' in note && note.run !== undefined ? [[note.run, note.at] as const] : [],
    ),
  );
  const wroteOf = new Map(
    notes.flatMap((note) =>
      'wrote' in note && note.run !== undefined && note.whole
        ? [[note.run, [...Object.keys(note.wrote), ...(note.over ?? [])]] as const]
        : [],
    ),
  );
  // In the order they came: the last of each run stays.
  const lastBegun = new Map(
    notes.flatMap((note) => ('begunMB' in note ? [[note.run, note.at] as const] : [])),
  );
  const goneBy = new Map<string, number>();
  for (const note of notes) {
    // Begun again since, it was not gone for good.
    if ('begunMB' in note) goneBy.delete(note.run);
    else if ('goneBy' in note) goneBy.set(note.run, note.goneBy);
  }
  /** When a later run finished the one that began with `begun`, once one did. */
  const finishedAt = ({ at, aim }: Begun): number | undefined =>
    aim &&
    notes.find(
      (note) =>
        'wrote' in note &&
        note.at >= at &&
        note.reached !== undefined &&
        reaches(note.reached, aim),
    )?.at;
  const seen = new Set<string>();
  return notes.flatMap((note) => {
    if (!('begunMB' in note) || note.action === undefined || seen.has(note.run)) return [];
    // Noted again as it goes on, it began at the first.
    seen.add(note.run);
    const ended = endOf.get(note.run);
    const stopped = goneBy.get(note.run);
    const countedTo = Math.min(stopped ?? Infinity, (lastBegun.get(note.run) ?? note.at) + KEPT_MS);
    const finished = stopped !== undefined ? finishedAt(note) : undefined;
    const objects = wroteOf.get(note.run) ?? [];
    return [
      {
        id: note.keptAs ?? note.run,
        action: note.action,
        ...(note.side !== undefined ? { side: note.side } : {}),
        ...(note.sas !== undefined ? { sas: note.sas } : {}),
        from: note.at,
        to: Math.max(note.at, ended ?? Math.min(now, countedTo)),
        ...(ended !== undefined
          ? { ended: true as const, ...(objects.length > 0 ? { objects } : {}) }
          : {
              unended: {
                action: note.action,
                begunAt: new Date(note.at).toISOString(),
                countedTo: new Date(countedTo).toISOString(),
                ...(stopped !== undefined ? { stopped: true as const } : {}),
                ...(finished !== undefined ? { finishedAt: new Date(finished).toISOString() } : {}),
              },
            }),
      },
    ];
  });
}

/** What the runs noted in an org, but one, wrote there ({@link othersNotedIn}). */
export interface OthersNoted {
  /** Whether there is one. */
  any: boolean;
  /** The objects they created, changed or deleted records of. */
  objects: ReadonlySet<string>;
  /**
   * Whether these are all they wrote to: not when one was killed or is still
   * writing, nor when a version before 1.96.0 noted it, which said no object a
   * run changed records of.
   */
  every: boolean;
}

/**
 * The runs noted in an org but the one known by the id `itself` — not told,
 * but those this process has under way —, whatever they did and whichever
 * version noted them.
 */
export function othersNotedIn(
  orgId: string,
  itself?: string,
  options: StorageWrittenOptions = {},
): OthersNoted {
  const file = notesFileOf(orgId, options);
  if (!file) return { any: false, objects: new Set(), every: true };
  const notes = notesOf(file);
  const ended = endedIn(notes);
  const own = new Set(itself === undefined ? [] : [itself]);
  for (const note of notes) {
    if (!('begunMB' in note)) continue;
    const underWay = note.pid === process.pid && note.host === hostname() && !ended.has(note.run);
    if (itself === undefined ? underWay : note.keptAs === itself) own.add(note.run);
  }
  const others = notes.filter(
    (note): note is Wrote | Begun =>
      ('wrote' in note || 'begunMB' in note) && (note.run === undefined || !own.has(note.run)),
  );
  return {
    any: others.length > 0,
    objects: new Set(
      others.flatMap((note) =>
        'wrote' in note ? [...Object.keys(note.wrote), ...(note.over ?? [])] : [],
      ),
    ),
    every: others.every((note) =>
      'wrote' in note ? note.over !== undefined : ended.has(note.run),
    ),
  };
}

/** A run that goes on in an org: its end is not noted, and its process runs ({@link runsGoingOn}). */
export interface RunGoingOn extends Omit<RunNoted, 'to' | 'ended' | 'sas'> {
  /** The process that writes it, and the machine it runs on. */
  pid: number;
  host: string;
}

/**
 * The runs noted as begun in an org with what they do that go on, from any
 * window or terminal of this machine, this one included: no end is noted of
 * them, their process runs, and a day at most went by since they were last
 * noted. A process that began before this machine last started is gone,
 * whatever runs under its number now. In the order they were noted in the
 * file, which two runs that begin together both read alike.
 */
export function runsGoingOn(orgId: string, options: StorageWrittenOptions = {}): RunGoingOn[] {
  const file = notesFileOf(orgId, options);
  if (!file) return [];
  const now = (options.now ?? new Date()).getTime();
  const notes = notesAdded(file);
  const ended = endedIn(notes);
  const going = new Map<string, { first: Begun; last: Begun }>();
  for (const note of notes) {
    if (!('begunMB' in note) || note.action === undefined || ended.has(note.run)) continue;
    going.set(note.run, { first: going.get(note.run)?.first ?? note, last: note });
  }
  const startedAt = now - uptime() * 1000;
  const alive =
    options.alive === undefined
      ? ({ at, pid, host }: Begun) =>
          (host !== hostname() || at >= startedAt) && processRuns(pid, host)
      : ({ pid, host }: Begun) => options.alive?.(pid, host) === true;
  return [...going.values()]
    .filter(({ last }) => now - last.at <= KEPT_MS && alive(last))
    .map(({ first, last }) => ({
      id: first.keptAs ?? first.run,
      action: first.action ?? '',
      ...(first.side !== undefined ? { side: first.side } : {}),
      from: first.at,
      pid: last.pid,
      host: last.host,
    }));
}

/** The runs whose end `notes` holds. */
function endedIn(notes: readonly Note[]): Set<string> {
  return new Set(
    notes.flatMap((note) => ('wrote' in note && note.run !== undefined ? [note.run] : [])),
  );
}

/**
 * Note what a run wrote to an org as it ends: per object, the records it
 * created less those it deleted. Nothing for none, unless `run` names a run
 * noted as begun ({@link noteStorageBegun}): its end is noted, written or not,
 * and the gates of the org no longer take it off as still writing. `over`
 * names the objects it wrote records of that `written` does not: those it
 * changed, which take no room, and those it created as many of as it deleted.
 * `whole` says that these are all it wrote to, and that each of its calls was
 * answered: of a run that ended well.
 *
 * `reached`, what the run brought its org to ({@link RunAim}), is noted
 * whatever it wrote: a run toward the same that was killed before is told as
 * finished ({@link runsNotedIn}). A rewind killed at 18:42 and finished by
 * another at 18:43 was still said stopped before it had ended.
 */
export function noteStorageWritten(
  orgId: string,
  written: Readonly<Record<string, number>>,
  options: StorageWrittenOptions & {
    run?: string;
    over?: readonly string[];
    whole?: boolean;
    reached?: RunAim;
  } = {},
): void {
  const wrote = Object.fromEntries(
    Object.entries(written).filter(([, rows]) => Number.isFinite(rows) && rows !== 0),
  );
  const { run, reached } = options;
  const keyed = run !== undefined && runKeySchema.safeParse(run).success ? run : undefined;
  const nothing = Object.keys(wrote).length === 0 && reached === undefined;
  if (nothing && !begunUnder(orgId, keyed, options)) return;
  const at = (options.now ?? new Date()).toISOString();
  const { over, whole } = options;
  const ended = {
    ...(over !== undefined ? { over } : {}),
    ...(whole ? { whole: true as const } : {}),
    ...(keyed !== undefined ? { run: keyed } : {}),
    ...(reached !== undefined ? { reached } : {}),
  };
  append(orgId, { at, wrote, ...ended }, options);
}

/**
 * Note the end of a run noted as begun ({@link noteStorageBegun}) whose own
 * end was never noted, once whatever ran it is over: taken for having written
 * what its gate let it through to write, the gates of the org take it off as
 * a run that ended, less what the org counted since, and no longer as still
 * writing. A run of the panel whose path never noted its end stayed "still
 * writing" for a day: its process, the window's, ran on. Nothing for a run
 * not begun under `run`, or whose end is noted; a run that notes its own end
 * after this one is read by its own ({@link uncountedWritesOf}).
 */
export function noteStorageEnded(
  orgId: string,
  run: string,
  options: StorageWrittenOptions = {},
): void {
  const file = notesFileOf(orgId, options);
  if (!file) return;
  const notes = notesOf(file);
  if (notes.some((note) => 'wrote' in note && note.run === run)) return;
  const begun = notes.find((note): note is Begun => 'begunMB' in note && note.run === run);
  if (!begun) return;
  const at = (options.now ?? new Date()).toISOString();
  append(
    orgId,
    { at, wrote: {}, run, ...(begun.begunMB > 0 ? { mb: begun.begunMB } : {}) },
    options,
  );
}

/**
 * `notes` less what no gate weighs: a run noted as begun with nothing to
 * write, or not noted as begun, and its end when it wrote nothing.
 */
function weighed(notes: readonly Note[]): Note[] {
  const begun = new Set(
    notes.flatMap((note) => ('begunMB' in note && note.begunMB > 0 ? [note.run] : [])),
  );
  const unweighed = new Set(
    notes.flatMap((note) => {
      if ('begunMB' in note) return note.begunMB === 0 ? [note.run] : [];
      const reached = 'wrote' in note && note.reached !== undefined ? note.run : undefined;
      return reached !== undefined && !begun.has(reached) ? [reached] : [];
    }),
  );
  return notes.filter(
    (note) =>
      'saidMB' in note ||
      note.run === undefined ||
      !unweighed.has(note.run) ||
      ('wrote' in note && Object.keys(note.wrote).length > 0),
  );
}

/**
 * `notes` less the ends noted for a run ({@link noteStorageEnded}) that the
 * run noted its own end beside: what it wrote, by object, is what it wrote.
 */
function ownEndsFirst(notes: readonly Note[]): Note[] {
  const own = new Set(
    notes.flatMap((note) =>
      'wrote' in note && note.run !== undefined && note.mb === undefined ? [note.run] : [],
    ),
  );
  return notes.filter(
    (note) =>
      !('wrote' in note && note.mb !== undefined && note.run !== undefined && own.has(note.run)),
  );
}

/** Whether an org's file holds what `run` began with, its end not noted yet. */
function begunUnder(
  orgId: string,
  run: string | undefined,
  options: StorageWrittenOptions,
): boolean {
  if (run === undefined) return false;
  const file = notesFileOf(orgId, options);
  if (!file) return false;
  const notes = notesOf(file);
  return (
    notes.some((note) => 'begunMB' in note && note.run === run) &&
    !notes.some((note) => 'wrote' in note && note.run === run)
  );
}

/**
 * What a run wrote, per object, from its counts as its audit entry keeps
 * them: the records it created — those an upsert wrote without saying which
 * among them, as a gate counts what may take room — less those it deleted.
 */
export function writtenOfCounts(
  objects: ReadonlyArray<{
    objectApiName: string;
    created: number;
    deleted: number;
    upserted?: number;
  }>,
): Record<string, number> {
  const written: Record<string, number> = {};
  for (const { objectApiName, created, deleted, upserted = 0 } of objects) {
    written[objectApiName] = (written[objectApiName] ?? 0) + created + upserted - deleted;
  }
  return written;
}

/**
 * What runs from this machine wrote to an org in the last
 * {@link UNCOUNTED_WINDOW_MINUTES} minutes, and are still writing, that
 * `/limits`, saying `remainingMB` now, has not counted yet, sized as the gate
 * that let each through weighed its records (`rowBytes` of
 * {@link noteStorageBegun}), else by `bytesOf`: the runs that came after the
 * ones the change in what it says
 * accounts for. Nothing when it has counted them all, when what is left to
 * count frees more than it takes, or nothing was written.
 *
 * Salesforce counts the runs in the order they ended, each a while after it:
 * the change since the last thing it said before the first of them is what
 * the first few of them came to, signed — a removal it counted raises what
 * it says. The few are those whose sum is closest to that change, which
 * `/limits` says to the MB: a drop of 1 for 1.05 MB written counts the run
 * whole. Read so, a removal counted before a run of the same records ran
 * again no longer cancels that run, and a run counted leaves no remnant
 * under the MB said not counted yet. Nothing said before them, none is
 * counted. Run for real on a scratch org of 500 MB: an insert was counted
 * 15 to 22 s after it ended, a removal 24 to 28 s after.
 *
 * A run still writing ({@link noteStorageBegun}) is read from when it began,
 * the runs that ended since among the few, those past the window counted
 * whatever the change: what the change comes to past them is what the org
 * has counted of it, no more than the drop since it began less what ended
 * since, and the rest of what it was let through to write is taken off.
 */
export function uncountedWritesOf(
  orgId: string,
  remainingMB: number,
  bytesOf: RecordBytesOf,
  options: StorageWrittenOptions = {},
): UncountedWrites | undefined {
  const file = notesFileOf(orgId, options);
  if (!file) return undefined;
  const now = (options.now ?? new Date()).getTime();
  const notes = weighed(ownEndsFirst(notesOf(file)));
  const window = UNCOUNTED_WINDOW_MINUTES * MINUTE_MS;
  const open = stillWriting(notes, now, options.alive ?? processRuns);
  // Back to the first run still writing: what ended since it began explains
  // part of the change, and is counted past the window, as any run ended so
  // long ago is.
  const since = Math.min(now - window, open[0]?.at ?? Infinity);
  const isWrite = (note: Note): note is Wrote =>
    'wrote' in note && note.at <= now && note.at >= since;
  // A run's end weighed as its gate weighed each record of it, where its
  // gate said: by the sizes of the gate that asks, a person account was
  // weighed as any account, an email message at nothing.
  const weighedByItsGate = new Map(
    notes.flatMap((note) =>
      'begunMB' in note && note.rowBytes !== undefined ? [[note.run, note.rowBytes] as const] : [],
    ),
  );
  const sized = (note: Wrote): number => {
    const rowBytes = note.run !== undefined ? weighedByItsGate.get(note.run) : undefined;
    return Object.entries(note.wrote).reduce(
      (sum, [objectApiName, rows]) => {
        const perRow = rowBytes?.[objectApiName];
        return (
          sum +
          (perRow !== undefined
            ? rows * perRow
            : Math.sign(rows) * bytesOf(objectApiName, Math.abs(rows)))
        );
      },
      (note.mb ?? 0) * BYTES_PER_MB,
    );
  };
  const writes = notes.filter(isWrite).map((note) => ({ at: note.at, bytes: sized(note) }));
  if (writes.length === 0 && open.length === 0) return undefined;
  // What it said last before the first of them, in the order noted: a gate's
  // read and the end of the run it let through can fall in one millisecond.
  const first = notes.findIndex((note) => isWrite(note) || open.includes(note as Begun));
  const before = notes
    .slice(0, first)
    .filter((note): note is Said => 'saidMB' in note)
    .at(-1);
  const past = writes.filter((write) => now - write.at > window).length;
  const taken = before ? (before.saidMB - remainingMB) * BYTES_PER_MB : 0;
  const counted = before ? countedRunsOf(writes, taken, past) : past;
  const left = writes.slice(counted);
  // What the change comes to past the runs it counted is what the org has
  // counted of those still writing, the first begun first — each no more
  // than what the org says it dropped since that run began, less what the
  // runs that ended since wrote ({@link countedSinceBegun}).
  let ofTheOpen = before ? taken - sumOf(writes.slice(0, counted)) : 0;
  const writing = open
    .map((run) => {
      const begun = run.begunMB * BYTES_PER_MB;
      const countedOfIt = Math.min(
        begun,
        Math.max(0, ofTheOpen),
        countedSinceBegun(notes, run, remainingMB, now, sized),
      );
      ofTheOpen -= countedOfIt;
      return { at: run.at, bytes: begun - countedOfIt };
    })
    .filter((run) => run.bytes > 0);
  const bytes = sumOf(left) + sumOf(writing);
  if (bytes <= 0) return undefined;
  const from = Math.min(left[0]?.at ?? now, writing[0]?.at ?? now);
  return {
    mb: bytes / BYTES_PER_MB,
    runs: left.filter((write) => write.bytes > 0).length + writing.length,
    minutes: Math.max(1, Math.ceil((now - from) / MINUTE_MS)),
    ...(writing.length > 0 ? { writing: writing.length } : {}),
  };
}

/**
 * The runs of `notes` let through by their gate that are still writing: no
 * end noted under their key, begun no more than a day ago, their process
 * running. In the order they began.
 */
function stillWriting(
  notes: readonly Note[],
  now: number,
  alive: (pid: number, host: string) => boolean,
): Begun[] {
  const ended = endedIn(notes);
  const seen = new Set<string>();
  return notes.filter((note): note is Begun => {
    if (!('begunMB' in note) || note.at > now || now - note.at > KEPT_MS) return false;
    if (ended.has(note.run) || seen.has(note.run)) return false;
    seen.add(note.run);
    return alive(note.pid, note.host);
  });
}

/**
 * The most the org may have counted of `run`, a run still writing, in bytes:
 * what `/limits`, saying `remainingMB` now, dropped since the last thing it
 * said before the run began, less what the runs that ended since wrote —
 * counted whole, a removal counting nothing, so it is never credited with
 * more. Nothing said before it, nothing. Read from the window instead, a run
 * begun after the org counted the remnant under the MB of earlier runs was
 * credited with it: run for real, a seed begun at 499 and still writing, the
 * org at 499, was said to take 0.08 MB of the 0.39 MB it was let through to
 * write.
 */
function countedSinceBegun(
  notes: readonly Note[],
  run: Begun,
  remainingMB: number,
  now: number,
  sized: (note: Wrote) => number,
): number {
  const at = notes.indexOf(run);
  let baseline = -1;
  for (let index = at - 1; index >= 0; index--) {
    if ('saidMB' in (notes[index] as Note)) {
      baseline = index;
      break;
    }
  }
  const said = notes[baseline];
  if (said === undefined || !('saidMB' in said)) return 0;
  const endedSince = notes
    .slice(baseline + 1)
    .filter((note): note is Wrote => 'wrote' in note && note.at <= now)
    .reduce((sum, note) => sum + Math.max(0, sized(note)), 0);
  return Math.max(0, (said.saidMB - remainingMB) * BYTES_PER_MB - endedSince);
}

/** The bytes of `writes` together. */
function sumOf(writes: ReadonlyArray<{ bytes: number }>): number {
  return writes.reduce((sum, write) => sum + write.bytes, 0);
}

/**
 * How many of `writes`, in the order they ended, the change `taken` in what
 * `/limits` says came to, in bytes, signed: the first few whose sum is the
 * closest to it, `past` of them at least. Of two as close, the fewer: a run
 * is not taken for counted on a figure that cannot tell which. Of two that
 * come to the same, the more, which leaves as much to take off: run for
 * real, a run, its removal and the same run again, nothing said between
 * them, were all said not counted — "what 2 runs … in the last 3 minute(s)" —
 * where the first two came to nothing.
 */
function countedRunsOf(writes: ReadonlyArray<{ bytes: number }>, taken: number, past = 0): number {
  let sum = sumOf(writes.slice(0, past));
  let counted = past;
  let countedSum = sum;
  let closest = Math.abs(taken - sum);
  for (let index = past; index < writes.length; index++) {
    sum += writes[index]?.bytes ?? 0;
    const off = Math.abs(taken - sum);
    // Sizes are whole bytes: less than one apart, the same sum.
    if (off < closest || Math.abs(sum - countedSum) < 1) {
      closest = Math.min(off, closest);
      counted = index + 1;
      countedSum = sum;
    }
  }
  return counted;
}
