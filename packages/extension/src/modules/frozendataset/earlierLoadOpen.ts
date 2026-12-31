/**
 * The calls of the earlier loads of a sas into an org no answer came for —
 * the one a load was killed during, one that broke once it was out, a Bulk
 * API job whose state could not be read —, that no sweep and no word of the
 * person settled: each may have left in the org records whose ids never came
 * back, which no file names.
 *
 * A load writes each call down before it goes (`LoadJournal.sending`).
 * Killed during one, it left up to that many records in the target that its
 * journal does not name. A reload purged what the load's journal named and
 * nothing of the call, then wrote the dataset again: the records the call had
 * created were there twice. And the reload, keeping the loads before it with
 * what they still have in the org, let the killed load go once its purge had
 * taken what it named: its call went with it, and nothing named it again. A
 * load that adds to the loads before it kept the call, but its removal reads
 * its own load: the call was said by no step after.
 *
 * So no load of the sas into the org writes while such a call is open
 * ({@link refuseOnEarlierLoadOpen}, before a reload's purge and before any
 * load's first write), its refusal naming the load, the call's object and
 * rows, and the way out: the removal of that load with its sweep, which
 * settles the call once it finds nothing of it left in the call's window, or
 * at the person's word when nothing of the load, nor of what it kept of its
 * dates, sets the call in that window. A call whose journal could not be read is no call settled: the
 * load is refused all the same; so is a load while another process writes a
 * load of the sas into the org — under way elsewhere, or a load killed whose
 * process id another process took since, which reads the same.
 */

import { ACCEPT_UNREAD_CALL, callWord } from '../sync/inFlightCall.js';
import { jobReadBackWords, jobWords, mayBeAJob } from './loadCallSettle.js';
import { jobIsOver, joinedWords, recordsJoined, type LoadJobRead } from './loadJobs.js';
import type { LoadElsewhere, OpenCalls, StoppedCall } from './SasReferenceIdMappingStore.js';

/** The code a load is refused with while an earlier load of its sas into its org holds a call open. */
export const FROZEN_EARLIER_LOAD_OPEN = 'FROZEN_EARLIER_LOAD_OPEN';

/**
 * What the guard reads of the loads before a load: the calls they stopped
 * during, none settled, and the loads another process writes now.
 */
export interface EarlierLoadCalls {
  openCalls(): Promise<OpenCalls>;
}

/** The calls open, by what settles each: see {@link byWayOut}. */
export interface CallsByWayOut {
  /** Bulk API jobs the journal names by their id: read back by it. */
  jobs: StoppedCall[];
  /** Calls that may have gone as a job no id names (`mayBeAJob`): the person's word. */
  maybeJobs: StoppedCall[];
  /** REST calls of a load whose records date their window: a sweep. */
  dated: StoppedCall[];
  /**
   * REST calls that are all their load leaves — taken back whole, or stopped
   * before it named a record —, dated by what it kept: that load's sweep.
   */
  alone: StoppedCall[];
  /** REST calls of a load nothing of which dates it any more: the person's word. */
  undated: StoppedCall[];
}

/** The calls open, by what settles each. */
export function byWayOut(open: readonly StoppedCall[]): CallsByWayOut {
  const rest = open.filter(({ call }) => call.job === undefined && !mayBeAJob(call));
  return {
    jobs: open.filter(({ call }) => call.job !== undefined),
    maybeJobs: open.filter(({ call }) => mayBeAJob(call)),
    dated: rest.filter((stopped) => stopped.namesRecords === true),
    alone: rest.filter(({ namesRecords, datedBy }) => namesRecords !== true && datedBy),
    undated: rest.filter(({ namesRecords, datedBy }) => namesRecords !== true && !datedBy),
  };
}

/** The calls open and the loads under way elsewhere, or why they could not be read. */
export type EarlierLoadsRead =
  | {
      open: StoppedCall[];
      elsewhere?: LoadElsewhere[];
      /** The Bulk API jobs read back on the way, those that ended included. */
      jobs?: LoadJobRead[];
    }
  | { unread: string };

/** Reads back by their ids the Bulk API jobs among the calls open (`readLoadJobs`). */
export type JobsOfLoads = (jobs: readonly StoppedCall[]) => Promise<LoadJobRead[]>;

/**
 * The calls of the earlier loads of the store's sas into its org no answer
 * came for that nothing settled, the newest first, and the loads of it another
 * process writes now; or why they could not be read. A read that fails is no
 * read that found none.
 *
 * @param readJobs - Asks the org about the Bulk API jobs among them: one that
 *   ended holds nothing open any more, what it created named with its load.
 *   Without it, each stays open.
 */
export async function earlierLoadsOpen(
  store: EarlierLoadCalls,
  readJobs?: JobsOfLoads,
): Promise<EarlierLoadsRead> {
  try {
    let { stopped, elsewhere } = await store.openCalls();
    const named = stopped.filter(({ call }) => call.job !== undefined);
    if (!readJobs || named.length === 0) return { open: stopped, elsewhere };
    const jobs = await readJobs(named);
    // What a job answered is in the sas now: its load names records, which
    // date the window of its other calls.
    if (jobs.some((job) => job.answered)) ({ stopped, elsewhere } = await store.openCalls());
    const read = new Map(jobs.map((job) => [job.job, job]));
    const open = stopped.flatMap((call): StoppedCall[] => {
      const job = call.call.job === undefined ? undefined : read.get(call.call.job);
      if (!job) return [call];
      return jobIsOver(job) ? [] : [{ ...call, jobRead: job.read }];
    });
    return { open, elsewhere, jobs };
  } catch (err: unknown) {
    return { unread: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The way out of the calls open, as the caller words it: the command line by
 * its removal's line, the panel by what it offers.
 */
export type EarlierLoadWayOut = (open: readonly StoppedCall[]) => string;

/**
 * The way out as the command line words it when the caller says nothing of
 * it, call by call: the removal of `sandforge frozen` and its sweep, for a
 * call whose load still names records that date its window, or kept what does,
 * named then by its date; the word that settles it, deleting nothing, for one
 * nothing dates — a load of an older version, stopped before it named a
 * record —, which no sweep can set the call against (`removalWindow`), and
 * for one that may have gone as a Bulk API job, which no sweep can tell has
 * ended (`mayBeAJob`).
 */
export const COMMAND_WAY_OUT: EarlierLoadWayOut = (open) => {
  const { jobs, maybeJobs, dated, alone, undated } = byWayOut(open);
  return [
    ...jobs.map((stopped) => namedJobWords(stopped, '`sandforge frozen remove …`')),
    ...maybeJobs.map(({ call }) => jobWords(call, '`sandforge frozen remove …`')),
    ...dated.map(
      ({ call }) =>
        'list what that load left with `sandforge frozen remove … --sweep-list`, then delete it ' +
        'with `--sweep`: the call is settled once the sweep finds nothing of it left in the ' +
        "call's window, which reaches a minute past the call while the load's records date " +
        "it; a window the org's clock could not be read for stops a minute past the load's " +
        'last record: delete all the load created (`remove`, with `--include-changed` if it keeps ' +
        'records changed since), then `sandforge frozen remove … ' +
        `${ACCEPT_UNREAD_CALL} ${callWord(call)}\` settles it at your word, deleting nothing`,
    ),
    ...alone.map(
      ({ call, loadedAt, asLoad }) =>
        'delete what that call left from the page of the load, or with `sandforge frozen remove … ' +
        `--loaded-at ${loadedAt ?? asLoad ?? ''} --sweep\` (\`--sweep-list\` lists it first): the ` +
        'call is settled once the sweep finds nothing of it left in its window; or settle it at ' +
        `your word, deleting nothing, there or with \`${ACCEPT_UNREAD_CALL} ${callWord(call)}\``,
    ),
    ...undated.map(
      ({ call }) =>
        `nothing of the load that sent the call of ${callWord(call)} is left in the ` +
        'org to set the call in its window by, and no sweep settles it: `sandforge frozen remove … ' +
        `${ACCEPT_UNREAD_CALL} ${callWord(call)}\` settles it at your word, deleting nothing`,
    ),
  ].join('; ');
};

/**
 * What answers a Bulk API job of an earlier load, as the refusal words it:
 * read back by its id at the next load or removal.
 *
 * @param removal - The removal, as the command line types it.
 */
export function namedJobWords(stopped: StoppedCall, removal: string): string {
  const { call, jobRead } = stopped;
  const job = `Bulk API job ${call.job ?? ''}`;
  switch (jobRead?.state) {
    case 'running':
      return jobRead.openUntil !== undefined
        ? `${job} is open, never closed: it writes nothing unless it is closed; load again ` +
            `from ${jobRead.openUntil}, the org's clock: that load ends it and goes on`
        : `${job} is still running in the org: load again once it has ended, and what it ` +
            'created is named with its load';
    case 'unread':
      return (
        `${job} could not be read back (${jobRead.reason}): load again later; an org keeps a ` +
        'job seven days, and past them, once you are sure nothing it wrote is left, ' +
        `${removal} --accept-unread-job ${call.job ?? ''} settles it at your word, deleting nothing`
      );
    case 'ended':
    case 'never-closed':
      return `${job} has ended, but the sas could not take what it answered: load again`;
    default:
      return jobReadBackWords({ ...call, job: call.job ?? '' }, removal);
  }
}

/** One call open, as the refusal names it: the load, the object, the rows, when it went. */
function callWords(stopped: StoppedCall): string {
  const { call } = stopped;
  const load =
    stopped.loadedAt !== undefined
      ? `the load of ${stopped.loadedAt}`
      : `a load begun at ${stopped.startedAt}, before it named a record it created,`;
  const rows = `${call.rows} ${call.objectApiName} row(s), sent at ${call.at}`;
  if (call.job !== undefined) return `${load} sent Bulk API job ${call.job} of ${rows}`;
  return call.broke
    ? `${load} sent a call that broke once it was out, of ${rows}`
    : `${load} stopped during a call of ${rows}`;
}

/**
 * Why a load into `target` is refused before it writes: the earlier loads of
 * its sas into that org that hold a call open, each named, and the way out —
 * or why their calls could not be read. Undefined when none is open.
 *
 * @param target - The org, as the caller names it.
 */
export function earlierLoadOpenRefusal(
  read: EarlierLoadsRead,
  target: string,
  wayOut: EarlierLoadWayOut = COMMAND_WAY_OUT,
): string | undefined {
  if ('unread' in read) {
    return (
      `The calls the earlier loads of this sas into ${target} were under way when they ` +
      `stopped could not be read (${read.unread}): one of them may have left records in ` +
      `${target} that no file names, which this load would write a second time. Nothing was ` +
      'written.'
    );
  }
  const elsewhere = read.elsewhere ?? [];
  if (read.open.length === 0 && elsewhere.length === 0) return undefined;
  const calls = read.open.map(callWords).join('; ');
  const stopped =
    read.open.length > 0
      ? `An earlier load of this sas into ${target} ` +
        `${read.open.every(({ call }) => !call.broke && call.job === undefined) ? 'stopped during a call' : 'left a call no answer came back for'}: ` +
        `${calls}. ${target} may hold records of it whose ids never came back, in no file: this ` +
        'load would write them a second time.'
      : '';
  const underWay =
    elsewhere.length > 0
      ? `A load of this sas into ${target} is under way elsewhere, or its process ended and ` +
        `another took its id: ${elsewhere.map(elsewhereWords).join('; ')}. What it sends ` +
        'cannot be told while that process runs.'
      : '';
  const way = [
    ...(read.open.length > 0 ? [capitalized(wayOut(read.open))] : []),
    ...(elsewhere.length > 0
      ? [
          'Load again once that load has ended. If no window or command line of yours runs it, ' +
            'that process is another program that took its id: restart this machine, end that ' +
            'program, or wait: once its journal has had no new line for 24 hours, the load is ' +
            'read as one that stopped, and named, whatever runs under that id',
        ]
      : []),
  ];
  return [stopped, underWay, 'Nothing was written.', ...way.map((words) => `${words}.`)]
    .filter((part) => part !== '')
    .join(' ');
}

/**
 * When a load refused for the calls open may be asked again, as its refusal
 * says it: once the last job among them left open, never closed, can be ended.
 * Undefined when none is, which no wait of a known end settles.
 */
export function loadAgainAt(open: readonly StoppedCall[]): string | undefined {
  return open
    .flatMap(({ jobRead }) =>
      jobRead?.state === 'running' && jobRead.openUntil !== undefined ? [jobRead.openUntil] : [],
    )
    .sort((one, other) => Date.parse(one) - Date.parse(other))
    .at(-1);
}

/** A load another process writes, as the refusal names it: its process, its journal, its start. */
function elsewhereWords(load: LoadElsewhere): string {
  return `process ${load.pid}, its journal ${load.journal}, begun at ${load.startedAt}`;
}

function capitalized(words: string): string {
  return words.length > 0 ? `${words[0].toUpperCase()}${words.slice(1)}` : words;
}

/**
 * Raised before a load's first write — before a reload's purge — while an
 * earlier load of its sas into its org holds a call open, or their calls
 * could not be read: see {@link refuseOnEarlierLoadOpen}.
 */
export class FrozenEarlierLoadOpenError extends Error {
  readonly code = FROZEN_EARLIER_LOAD_OPEN;
  /** When the load may be asked again ({@link loadAgainAt}). */
  readonly retryAt?: string;

  constructor(
    message: string,
    /** The calls open; empty when they could not be read. */
    readonly open: readonly StoppedCall[],
  ) {
    super(message);
    this.name = 'FrozenEarlierLoadOpenError';
    this.retryAt = loadAgainAt(open);
  }
}

/**
 * Refuse the load while an earlier load of its sas into its org holds a call
 * no sweep and no word settled, or while their calls cannot be read: thrown,
 * nothing written. Called by the load itself, before a reload's purge and its
 * first write, whatever asked for it.
 *
 * @param target - The org, as the refusal names it.
 */
export async function refuseOnEarlierLoadOpen(
  store: EarlierLoadCalls,
  target: string,
  wayOut?: EarlierLoadWayOut,
): Promise<void> {
  const read = await earlierLoadsOpen(store);
  const refusal = earlierLoadOpenRefusal(read, target, wayOut);
  if (refusal !== undefined) {
    throw new FrozenEarlierLoadOpenError(refusal, 'open' in read ? read.open : []);
  }
}

/** A load {@link earlierLoadOpenBefore} refused, as a caller answers a refusal of its own checks. */
export interface EarlierLoadOpenRefused {
  error: FrozenEarlierLoadOpenError;
  code: typeof FROZEN_EARLIER_LOAD_OPEN;
  retryable: false;
  /** When the load may be asked again ({@link loadAgainAt}). */
  retryAt?: string;
}

/**
 * The refusal of a load asked before anything of it is read, taken or
 * written — a reload's replace, the mute's lease —: {@link
 * refuseOnEarlierLoadOpen}'s, or undefined when the load goes on. The store
 * is made inside the check: one that cannot be made — a sas inside the
 * repository, a folder no repository holds — refuses nothing here, and the
 * load's own steps meet the same error next and answer it as they did. Made
 * before the check, its error left the panel's handler, and the panel was
 * answered nothing.
 *
 * A reload deletes what the loads before it created: of a job it has just
 * read back, that is more than whoever asked for it was shown. It is refused
 * once, the job's records said, and goes on when asked again.
 *
 * @param storeOf - Makes the store of the sas into the target.
 * @param target - The org, as the refusal names it.
 * @param jobs - Asks the org about the earlier loads' Bulk API jobs, and
 *   whether the load purges those loads first.
 */
export async function earlierLoadOpenBefore(
  storeOf: () => EarlierLoadCalls,
  target: string,
  jobs?: { read: JobsOfLoads; reload: boolean },
): Promise<EarlierLoadOpenRefused | undefined> {
  const refused = (message: string, open: readonly StoppedCall[]): EarlierLoadOpenRefused => {
    const error = new FrozenEarlierLoadOpenError(message, open);
    const { retryAt } = error;
    return {
      error,
      code: FROZEN_EARLIER_LOAD_OPEN,
      retryable: false,
      ...(retryAt !== undefined ? { retryAt } : {}),
    };
  };
  let store: EarlierLoadCalls;
  try {
    store = storeOf();
  } catch {
    return undefined;
  }
  const read = await earlierLoadsOpen(store, jobs?.read);
  const refusal = earlierLoadOpenRefusal(read, target);
  if (refusal !== undefined) return refused(refusal, 'open' in read ? read.open : []);
  if (!jobs?.reload || !('open' in read) || recordsJoined(read.jobs ?? []) === 0) return undefined;
  return refused(
    `${joinedWords(read.jobs ?? [])}, which this reload deletes with the rest. Nothing was ` +
      'written: load again to go on.',
    [],
  );
}
