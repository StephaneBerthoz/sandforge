/**
 * A REST call of a seed or sync run no sweep can settle, settled by the
 * person's word: `--remove <run file> --accept-unread-call <Object>@<date>`,
 * as `--accept-unread-job` settles a job the org can no longer be asked
 * about. Its window cannot be checked — the run created records, and none of
 * them is left in the org or its recycle bin to date that window, removed and
 * purged or deleted by hand —, or it was, and holds records of the call's
 * object the call or a person made, which nothing tells apart.
 *
 * Dated by this machine's clock alone, such a window was set wrong by as
 * much as the clock moved since the run — a machine woken from sleep, a
 * removal from another machine —, and a listing that found nothing in it
 * settled a call whose records were in the org: the next run of the
 * configuration copied them a second time. Left to no gesture, the call
 * stayed named for good, and that next run refused with no way out.
 *
 * While a record of the run is still in the org or its recycle bin, its
 * window is dated by the org: the word looks through it first, as
 * `--sweep-list` does. It is refused (`UNREAD_CALL_READABLE`, exit 1, nothing
 * written) for what a sweep deletes, records tied to the run; it settles the
 * call for what the call or a person made, which the person looked at. Refused
 * there too, the listing named by the word's refusal sent back to the
 * records, someone's work, to delete by hand, and the call stayed named for
 * good. Accepted, the run's file takes the call's mark, `by: "accepted"`; the
 * command's `--json` gives the call with `settled`, `by` and `unchecked`, why
 * no sweep could settle it, and no removal names it again. Nothing is deleted.
 *
 * Refused alike as a user without View All Data, whose reads leave out what
 * sharing hides from it: a record of the run it cannot see read as gone, and
 * the word settled the call of a run whose records were in the org.
 *
 * Refused before all that (`CALL_UNDERWAY`) while the org may still be running
 * the call, with the time to give the word again (`wordBeforeCallEnds.ts`).
 */

import { unseenIn } from '../src/core/metadata/readAs.js';
import type { ForgeSweepListing } from '@sandforge/shared';
import { removalOrg, type RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { seedWrittenBetween, writerOf, writesWindow } from '../src/modules/seed/seedRunSweep.js';
import {
  ACCEPT_UNREAD_CALL,
  callWord,
  restCallUnderWay,
  restCallsOpen,
  runWrites,
  settleCoveredCall,
  type CallSettled,
  type CallUnchecked,
  type InFlightCall,
  type OrgClock,
} from './inFlightCall.js';
import {
  syncRemovalPlan,
  syncRestorePlan,
  syncUndeletePlan,
  type SyncRunCreations,
  type SyncRunKept,
} from '../src/modules/sync/SyncRunCreations.js';
import { wordGoesAlone } from '../src/modules/sync/wordAlone.js';
import { BROUGHT_BACK_NO_MORE, bringBackCounts } from './removal/bringBackLines.js';
import type { RunRefusal } from './runRefused.js';
import { ACCEPT_UNREAD_JOB } from './jobLines.js';
import { stagingArgsOf, type StagingArgs } from './stagingGate.js';
import { CALL_UNDERWAY } from '../src/core/common/callStillRunning.js';
import { wordBeforeCallEnds } from './wordBeforeCallEnds.js';
import { acceptedJobArgsOf, refuseJobsNotNamed, type AcceptedJobArgs } from './unreadJobs.js';

/** The flags of a removal that settle a job or a call at the person's word, each with its value. */
export const ACCEPT_FLAGS = [ACCEPT_UNREAD_JOB, ACCEPT_UNREAD_CALL] as const;

/** The code a call accepted while the run's records still date its window is refused under. */
export const UNREAD_CALL_READABLE = 'UNREAD_CALL_READABLE';

/** `--accept-unread-call`, as the help of `sync --remove` and of `seed --remove` says it. */
export const ACCEPT_UNREAD_CALL_HELP = `  --accept-unread-call <Object>@<date>  settle at your word a call of the run,
                         as its removal's line names it, that no sweep can:
                         nothing the run created is left in the org or its
                         recycle bin to date its window, or that window holds
                         what the call or a person made, which --sweep-list
                         names: look first, what stays is in no file. Refused
                         (UNREAD_CALL_READABLE, exit 1) for records tied to
                         the run, which --sweep deletes, or to a user without
                         View All Data; and (CALL_UNDERWAY, exit 1) within ten
                         minutes of the call, "retryAt" the time to give it
                         again. Repeated per call.
`;

/**
 * The way out the word's refusal names beside `--sweep-list`, for a run that
 * created records: its listing is refused too when two users created them,
 * whose records came with the run it cannot tell (`seedRunSweep`'s
 * `creatorOf`, the sweep's `runUserOf`). Named alone, the listing sent the
 * person back to the word, and the word to the listing, with no end. Nothing
 * of the run left in the org or its recycle bin, no record dates the window,
 * and the word settles the call, as for a run removed and purged.
 */
const TWO_CREATORS_WAY_OUT =
  " Should --sweep-list be refused, two users having created the run's records, the run's " +
  `removal without ${ACCEPT_UNREAD_CALL} deletes them, and once neither the org nor its recycle ` +
  `bin holds any of them, ${ACCEPT_UNREAD_CALL} settles the call.`;

/**
 * {@link TWO_CREATORS_WAY_OUT} where the run's removal is refused — a
 * production org, which no command removes from —: there, sent to that
 * removal, the person met its refusal, and the word the same one again.
 */
const TWO_CREATORS_WAY_OUT_NO_DELETE =
  " Should --sweep-list be refused, two users having created the run's records, delete them " +
  'in the org itself, where no removal deletes, then empty them from its recycle bin: once ' +
  `neither holds any of them, ${ACCEPT_UNREAD_CALL} settles the call.`;

/** A call as the flag takes it: an API name, `@`, an ISO date. */
const CALL_WORD = /^([A-Za-z][A-Za-z0-9_]{0,79})@(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)$/;

/** What a removal's line accepts of the run's calls. */
export interface AcceptedCallArgs {
  /** The calls the person settles, each `<Object>@<date>`; absent unless given. */
  acceptUnreadCalls?: string[];
}

/** A line of the command saying why it cannot be read, then exit 2. */
function badLine(why: string): never {
  process.stderr.write(`${why} Run with --help.\n`);
  return process.exit(2);
}

/** What a removal's line accepts at the person's word: its jobs, its calls, and a sandbox marked Staging. */
export interface AcceptedArgs extends AcceptedJobArgs, AcceptedCallArgs, StagingArgs {}

/** What a removal's line accepts (`acceptedJobArgsOf`, {@link acceptedCallArgsOf}, `stagingArgsOf`). */
export function acceptedArgsOf(args: readonly string[]): AcceptedArgs {
  return { ...acceptedJobArgsOf(args), ...acceptedCallArgsOf(args), ...stagingArgsOf(args) };
}

/**
 * The calls a removal's line accepts, each `--accept-unread-call
 * <Object>@<date>`; a value that names no call so, or the flag beside
 * `--preview` or `--sweep-list`, which settle nothing at a word, is a bad
 * line (exit 2).
 */
export function acceptedCallArgsOf(args: readonly string[]): AcceptedCallArgs {
  const calls: string[] = [];
  for (let at = 0; at < args.length; at++) {
    if (args[at] !== ACCEPT_UNREAD_CALL) continue;
    const value = args[at + 1];
    const named = value === undefined ? null : CALL_WORD.exec(value);
    if (!named || !Number.isFinite(Date.parse(named[2]))) {
      badLine(
        `${ACCEPT_UNREAD_CALL} takes a call as its removal's line names it, ` +
          `<Object>@<date>, not "${value ?? ''}".`,
      );
    }
    if (!calls.includes(value as string)) calls.push(value as string);
  }
  for (const flag of ['--preview', '--sweep-list']) {
    if (calls.length > 0 && args.includes(flag)) {
      badLine(`${flag} settles nothing at your word: give ${ACCEPT_UNREAD_CALL} to the removal.`);
    }
  }
  return calls.length > 0 ? { acceptUnreadCalls: calls } : {};
}

/** Whether `word` names `call`: its object, and the same instant. */
function names(word: string, call: Pick<InFlightCall, 'objectApiName' | 'at'>): boolean {
  const [, object, at] = CALL_WORD.exec(word) ?? [];
  return object === call.objectApiName && Date.parse(at ?? '') === Date.parse(call.at);
}

/**
 * Refuse, before any org is contacted, a call accepted that the run's file
 * does not name as open, or a removal from a summary, which settles none at
 * a word (exit 2).
 *
 * @param fromFile - Whether the run is taken back from its file.
 */
export function refuseCallsNotNamed(
  accepted: readonly string[] | undefined,
  run: Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls' | 'upsertsNamed'>,
  fromFile: boolean,
): void {
  if (!accepted?.length) return;
  if (!fromFile) {
    badLine(
      `${ACCEPT_UNREAD_CALL} settles a call of a run's file: give the run's file, or its run id.`,
    );
  }
  // An upsert whose records are yet to be looked for is open if one is gone.
  const open = [...restCallsOpen(run), ...(run.upsertsNamed ?? [])];
  const unknown = accepted.filter((word) => !open.some((call) => names(word, call)));
  if (unknown.length > 0) {
    badLine(
      `${ACCEPT_UNREAD_CALL} ${unknown.join(', ')}: the run's file names no open call so ` +
        `(it names ${open.length > 0 ? open.map(callWord).join(', ') : 'none'}).`,
    );
  }
}

/**
 * Refuse, before any org is contacted, a job or a call accepted that the
 * run's file does not name as open, or a removal from a summary
 * (`refuseJobsNotNamed`, {@link refuseCallsNotNamed}).
 *
 * @param own - Of a Sync run, its jobs that deleted records or wrote them over (`ownJobsOpen`).
 */
export function refuseUnnamed(
  args: AcceptedArgs,
  run: Pick<SyncRunKept, 'end' | 'inFlight' | 'brokenCalls' | 'upsertsNamed' | 'jobs'>,
  fromFile: boolean,
  own?: readonly string[],
): void {
  refuseJobsNotNamed(args.acceptUnreadJobs, run, fromFile, own);
  refuseCallsNotNamed(args.acceptUnreadCalls, run, fromFile);
}

/** The listing of a run's window, and the org's clock it was read by. */
export interface WindowRead {
  listing: ForgeSweepListing;
  clock: Pick<OrgClock, 'ahead' | 'recordsDated' | 'unseen'>;
}

/** What {@link acceptUnreadCalls} made of the word. */
export interface CallsAccepted {
  /** The run as its file reads now. */
  run: SyncRunKept;
  settled: InFlightCall[];
  /** Whether records the run created were found in the org or its recycle bin. */
  createdLeft: boolean;
}

/** What a word leaves of a call it settles, by why no sweep could settle it. */
const SETTLED_THOUGH: Record<CallUnchecked, string> = {
  runGone:
    'its window could not be checked, nothing the run created being left in the org or its ' +
    'recycle bin; what it may have written stays in the org',
  userUnknown:
    'its window could not be checked, the run created nothing, and the user it wrote as ' +
    'cannot be told; what it may have written stays in the org',
  handWork:
    'its window holds records the call or a person made, which nothing tells apart; those ' +
    'still there stay in the org',
  unplaced: 'no sweep could look through its window; what it may have written stays in the org',
};

/** Whether `objects` name a record. */
function namesRecords(objects: ReadonlyArray<{ ids: readonly string[] }>): boolean {
  return objects.some(({ ids }) => ids.length > 0);
}

/** What {@link acceptUnreadCalls} is given. */
interface AcceptInput {
  accepted: readonly string[] | undefined;
  run: SyncRunKept;
  runs: Pick<SyncRunCreations, 'settleInFlight' | 'get'>;
  removal: Pick<RemovalOrg, 'queryDeleted' | 'query' | 'serverTime'>;
  say: (line: string) => void;
  refuse: (refused: RunRefusal) => never;
  now?: () => Date;
  /** Set where the run's removal is refused: what its refusal names as the way out says so. */
  noDelete?: boolean;
  /**
   * Reads what a sweep of the run would delete, as `--sweep-list` does. Absent,
   * the word is refused while a record of the run dates the call's window.
   */
  look?: () => Promise<WindowRead>;
}

/** What the org says of a word, before it is taken. */
interface WordRead {
  /** Why it is given too early: the org may be writing the calls' rows now. */
  tooEarly?: RunRefusal;
  /** Why a sweep can check the calls' window; absent when it cannot. */
  checkable?: string;
  /** What ends the refusal when the listing it names is refused too. */
  wayOut: string;
  /** Why no sweep can check it, said with the call settled. */
  why: CallUnchecked;
  /** Why what was read does not tell all there is. */
  unseen?: string;
  /** What the look through each call's window found of it, in the calls' order. */
  looked?: CallSettled[];
  /** Whether records the run created were found in the org or its recycle bin. */
  createdLeft: boolean;
}

/** What the org says of the calls a word names, read before the word is taken or refused. */
async function readForTheWord(
  { run, removal, noDelete, look, now }: AcceptInput,
  settling: readonly InFlightCall[],
): Promise<WordRead> {
  const read: WordRead = { wayOut: '', why: 'userUnknown', createdLeft: false };
  // First of all: until a call has ended, nothing else read says anything of it.
  const tooEarly = await wordBeforeCallEnds({
    calls: settling,
    serverTime: () => removal.serverTime(),
    clock: run.clock,
    now,
  });
  if (tooEarly !== undefined) return { ...read, tooEarly };
  if (namesRecords(run.created)) {
    read.why = 'runGone';
    // Read whole: a record of the run anywhere in it dates the window.
    if ((await seedWrittenBetween(removal, run.created)) !== undefined) {
      read.createdLeft = true;
      read.checkable = 'records the run created are still in the org or its recycle bin, and date';
      read.wayOut = noDelete ? TWO_CREATORS_WAY_OUT_NO_DELETE : TWO_CREATORS_WAY_OUT;
    }
  } else if ((await userOfRun(run, removal)) !== undefined) {
    // A run that created nothing is dated by its writes: its sweep looks
    // for what its user created then, the user kept, or told by the
    // records it wrote over. Without either, no sweep looks.
    read.checkable = 'the run created nothing, and its writes, with the user it wrote as, date';
  }
  if (read.checkable === undefined) {
    // Read of the org, and nothing found: what the user it is read as cannot
    // see is no record gone. A run that names no record had none looked for.
    const unseen = [run.created, run.overwritten ?? []].some(namesRecords)
      ? await unseenIn(removal, 'the org')
      : undefined;
    return { ...read, ...(unseen !== undefined ? { unseen } : {}) };
  }
  if (!look) return read;
  const { listing, clock } = await look();
  const looked: CallSettled[] = [];
  for (const call of settling) {
    looked.push(
      await settleCoveredCall({
        // Judged alone: nothing is written before every call is.
        store: { settleInFlight: async () => true },
        run,
        call,
        listing,
        clock,
        by: 'sweep-list',
        ...(noDelete ? { noDelete } : {}),
        ...(now ? { now } : {}),
      }),
    );
  }
  // What the call left was counted, by a user who may see some of it alone.
  const unseen = looked.some((one) => one.unchecked !== undefined)
    ? await clock.unseen()
    : undefined;
  return { ...read, looked, ...(unseen !== undefined ? { unseen } : {}) };
}

/** Why the word is refused, by what the org says of it; undefined when it is taken. */
function wordRefusal({
  tooEarly,
  checkable,
  wayOut,
  unseen,
  looked,
}: WordRead): RunRefusal | undefined {
  if (tooEarly !== undefined) return tooEarly;
  const refused = (why: string): RunRefusal => ({
    code: UNREAD_CALL_READABLE,
    message: `${ACCEPT_UNREAD_CALL}: ${why} Nothing was deleted.`,
  });
  const stays = looked?.find((one) => !one.settled && one.unchecked === undefined);
  if (stays?.retryAt !== undefined) {
    return { ...refused(`${stays.line.trim()}.`), code: CALL_UNDERWAY, retryAt: stays.retryAt };
  }
  if (checkable !== undefined && (looked === undefined || stays?.why?.code === 'refused')) {
    return refused(
      `${checkable} the call's window: --sweep-list looks through it, and settles the call once ` +
        `nothing of it is left there.${wayOut}`,
    );
  }
  if (stays !== undefined) return refused(`${stays.line.trim()}.`);
  return unseen === undefined
    ? undefined
    : refused(
        looked === undefined
          ? `${unseen}: a record of the run it cannot see may still be in the org or its recycle ` +
              "bin, and date the call's window. Run the same command as a user who has View All Data."
          : `${unseen}: a record of the call it cannot see may still be in the org. Run the same ` +
              'command as a user who has View All Data.',
      );
}

/**
 * Settle the calls the person accepted, before anything is deleted: each
 * marked in the run's file, `by: "accepted"`, once the org was read and
 * holds nothing the run created, in it or its recycle bin, or once their
 * window was looked through (`look`) and holds nothing a sweep deletes. One
 * whose window holds nothing at all is settled by that look, as
 * `--sweep-list` settles it. The removal is refused whole (`refuse`), nothing
 * written, while the org may still be running one of them (`CALL_UNDERWAY`),
 * while a sweep has something of one to delete or its window could not be
 * looked through, or when the org is read as a user who may not see every
 * record (`unseenIn`; `UNREAD_CALL_READABLE`).
 */
export async function acceptUnreadCalls(input: AcceptInput): Promise<CallsAccepted> {
  const { accepted, run, say, refuse } = input;
  if (!accepted?.length) return { run, settled: [], createdLeft: false };
  const settling = restCallsOpen(run).filter((call) => accepted.some((word) => names(word, call)));
  // An upsert looked for since the word was given, each of its records there.
  for (const word of accepted.filter((one) => !settling.some((call) => names(one, call)))) {
    say(
      `  the call ${word} needs no word: every record it wrote over is in the org, and it made none`,
    );
  }
  const read = await readForTheWord(input, settling).catch((err: unknown) =>
    refuse({
      code: UNREAD_CALL_READABLE,
      message:
        `${ACCEPT_UNREAD_CALL}: whether a sweep can check the call's window could not be ` +
        `read (${err instanceof Error ? err.message : String(err)}). Nothing was deleted.`,
    }),
  );
  const refusal = wordRefusal(read);
  if (refusal !== undefined) refuse(refusal);
  const settledAt = (input.now?.() ?? new Date()).toISOString();
  const settled: InFlightCall[] = [];
  for (const [at, call] of settling.entries()) {
    const looked = read.looked?.[at];
    const by = looked?.settled ? 'sweep-list' : 'accepted';
    const named = `  the call of ${call.rows} ${call.objectApiName} row(s) ${callWord(call)}`;
    if (!(await input.runs.settleInFlight(run.runId, call, by, settledAt))) {
      say(`${named}: you accepted it, but the run's file could not take the mark`);
      continue;
    }
    if (looked?.settled) {
      say(looked.line);
      settled.push({ ...call, settled: true, by });
      continue;
    }
    const why = looked?.unchecked ?? read.why;
    say(
      `${named} is settled as you accepted (${ACCEPT_UNREAD_CALL}): ${SETTLED_THOUGH[why]}, in ` +
        'no file, and no removal names it again',
    );
    settled.push({ ...call, settled: true, by, unchecked: why });
  }
  return {
    run: (await input.runs.get(run.runId)) ?? run,
    settled,
    createdLeft: read.createdLeft,
  };
}

/**
 * The user a run that created nothing wrote as, as its sweep reads it: the
 * one its file keeps, or the one the records it wrote over were last
 * modified by in its window (`writerOf`); undefined when neither tells it.
 */
async function userOfRun(
  run: SyncRunKept,
  org: Pick<RemovalOrg, 'query' | 'serverTime'>,
): Promise<string | undefined> {
  if (run.runUserId !== undefined) return run.runUserId;
  const over = (run.overwritten ?? []).filter(({ ids }) => ids.length > 0);
  if (over.length === 0) return undefined;
  // Strict: the org's clock, or a record written over, that could not be
  // read throws, and the word is refused. Taken for no user told, a reset
  // connection settled a call whose records were in the org.
  const window = await writesWindow(
    runWrites(run, () => org.serverTime()),
    true,
  );
  return window ? writerOf(org, over, window, undefined, true) : undefined;
}

/**
 * {@link acceptUnreadCalls} as a removal runs it once its org is reached:
 * the run as its file reads after, and the call it names, settled when the
 * person accepted the only one open. Nothing of a run taken back from its
 * summary, or of a line that accepts none.
 *
 * @param command - The command, as the org is asked in its name: `sandforge sync --remove`.
 * @param noDelete - Whether the removal is refused where it stands, the word
 *   going alone ({@link settlesAtAWordAlone}).
 * @param look - Reads what a sweep of the run would delete ({@link AcceptInput.look}).
 */
export async function acceptCalls(
  subject: { runs?: Pick<SyncRunCreations, 'settleInFlight' | 'get'> },
  run: SyncRunKept,
  call: InFlightCall | undefined,
  conn: Parameters<typeof removalOrg>[0],
  args: AcceptedCallArgs,
  say: (line: string) => void,
  refuse: (refused: RunRefusal) => never,
  command = 'sandforge sync --remove',
  noDelete = false,
  look?: () => Promise<WindowRead>,
): Promise<{ run: SyncRunKept; call: InFlightCall | undefined; createdLeft?: boolean }> {
  const { runs } = subject;
  if (!runs || !args.acceptUnreadCalls?.length) return { run, call };
  // A job still open once read back may write records that date the call's
  // window: the word waits for it, and the line's end names both.
  if (noDelete && !wordGoesAlone(run)) {
    say(
      `  ${ACCEPT_UNREAD_CALL} waits: what a Bulk API job of the run not settled yet creates may ` +
        "date the call's window",
    );
    return { run, call };
  }
  const accepted = await acceptUnreadCalls({
    accepted: args.acceptUnreadCalls,
    run,
    runs,
    removal: removalOrg(conn, command),
    say,
    refuse,
    ...(noDelete ? { noDelete } : {}),
    ...(look ? { look } : {}),
  });
  return {
    run: accepted.run,
    call: restCallUnderWay(accepted.run) ?? accepted.settled[0] ?? call,
    createdLeft: accepted.createdLeft,
  };
}

/** {@link acceptCalls}, of `sandforge seed --remove`. */
export function acceptSeedCalls(
  ...args: Parameters<typeof acceptCalls>
): ReturnType<typeof acceptCalls> {
  const [subject, run, call, conn, accepted, say, refuse, , noDelete, look] = args;
  const command = 'sandforge seed --remove';
  return acceptCalls(subject, run, call, conn, accepted, say, refuse, command, noDelete, look);
}

/**
 * Whether a removal's line refused where it stands — a production org, where
 * `removalRefusal` turns down every removal — only settles calls or Bulk API
 * jobs at the person's word, and so goes on there: `--accept-unread-call` or
 * `--accept-unread-job` given, no sweep, no mute, and no job of the run to
 * read back but those the line settles (`wordGoesAlone`). The word writes a
 * mark in the run's file alone, behind its own guard (`UNREAD_CALL_READABLE`:
 * no record the run created left in the org or its recycle bin, and of a run
 * that created none, no user its writes tell, or the call's window looked
 * through; `UNREAD_JOB_NOT_ENDED`: a job
 * the org cannot read, past the time it is priced to end), and the removal it
 * rides on is not made there
 * ({@link wordAloneEnd}): what the run wrote over keeps its values, and
 * what it deleted stays in the recycle bin, said so. Refused with the rest, a
 * call no sweep could check in a production org had no way out: its listing
 * named the word, and the word met the same refusal. So had a job the org can
 * no longer read, and the call beside it. A job that deleted records, or wrote
 * them over, is no such word: it holds what a removal gives back, and none is
 * made there.
 */
export function settlesAtAWordAlone(
  args: AcceptedArgs & { sweep: boolean; muteAutomation: boolean },
  run: Pick<SyncRunKept, 'jobs'>,
): boolean {
  const created = new Set((run.jobs ?? []).map(({ job }) => job));
  const jobs = (args.acceptUnreadJobs ?? []).filter((job) => created.has(job));
  return (
    (args.acceptUnreadCalls?.length ?? 0) + jobs.length > 0 &&
    !args.sweep &&
    !args.muteAutomation &&
    wordGoesAlone(run, args.acceptUnreadJobs)
  );
}

/**
 * How a removal's line that settled calls or jobs at a word alone ends
 * ({@link settlesAtAWordAlone}): the removal is not made where it stands,
 * and nothing of the run is taken back there. What the run wrote over and
 * what it deleted, which that removal would have given back and brought
 * back, are counted, theirs to give back or bring back by hand, and so are
 * the records it created, unless the call's word found none of them left;
 * the status is partial while any is left, or while a call or a job of the
 * run stays named.
 *
 * @param target - The org, as the line names it.
 * @param run - The run as its file reads once the word was heard.
 * @param args - What the line accepts: a call's word reads whether the org
 *   still holds what the run created, a job's does not.
 * @param createdLeft - Whether that word found records the run created there.
 */
export function wordAloneEnd(
  target: string,
  run: Pick<
    SyncRunKept,
    | 'end'
    | 'inFlight'
    | 'brokenCalls'
    | 'jobs'
    | 'created'
    | 'overwritten'
    | 'deleted'
    | 'notComingBack'
    | 'removal'
  >,
  args: AcceptedArgs = {},
  createdLeft = false,
): { lines: string[]; status: 'success' | 'partial' } {
  const open = restCallsOpen(run);
  const jobs = run.jobs ?? [];
  const count = (objects: ReadonlyArray<{ ids: readonly string[] }>): number =>
    objects.reduce((sum, object) => sum + object.ids.length, 0);
  const back = count(syncRestorePlan(run));
  const deleted = bringBackCounts(syncUndeletePlan(run));
  const bringBack = deleted.reduce((sum, { upTo }) => sum + upTo, 0);
  // What a removal would have made again among them: none is made there.
  const lost = deleted.reduce(
    (sum, { notComingBack = 0, madeAgain = 0 }) => sum + notComingBack + madeAgain,
    0,
  );
  const goneByCallWord =
    (args.acceptUnreadCalls?.length ?? 0) > 0 && jobs.length === 0 && !createdLeft;
  const created = goneByCallWord ? 0 : count(syncRemovalPlan(run));
  const named = [
    ...(open.length > 0
      ? [`${open.length} call(s) of the run stay named: ${open.map(callWord).join(', ')}`]
      : []),
    ...(jobs.length > 0
      ? [
          `${jobs.length} Bulk API job(s) of the run stay named: ` +
            jobs.map((job) => job.job ?? job.objectApiName).join(', '),
        ]
      : []),
  ].map((words) => `, and ${words}`);
  const left = [
    ...(created > 0
      ? [
          `  ${created} record(s) the run created are in its file: no command deletes them from ` +
            `${target}, they are yours to delete by hand where they are still there`,
        ]
      : []),
    ...(back > 0
      ? [
          `  ${back} record(s) the run wrote over keep its values: no command gives them back in ` +
            `${target}, they are yours to give back by hand`,
        ]
      : []),
    ...(bringBack > 0
      ? [
          `  ${bringBack} record(s) the run deleted stay in the recycle bin of ${target}: no ` +
            'command brings them back there, they are yours to bring back by hand',
        ]
      : []),
  ];
  return {
    lines: [
      `${target} takes no delete: the removal is not made there, and nothing of the run is ` +
        `deleted; ${ACCEPT_UNREAD_CALL} settles at your word the call(s) it names, and ` +
        `${ACCEPT_UNREAD_JOB} the job(s)${named.join('')}`,
      ...left,
      // Said, and no reason to end partial: nothing brings them back, by hand either.
      ...(lost > 0 ? [`  ${lost} record(s) ${BROUGHT_BACK_NO_MORE}`] : []),
    ],
    status: open.length + jobs.length + left.length > 0 ? 'partial' : 'success',
  };
}
