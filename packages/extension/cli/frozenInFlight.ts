/**
 * The calls of the Frozen loads no answer came for, as `sandforge-frozen
 * remove --preview` and `--sweep-list` say them: the one a load had under way
 * when its process stopped, one that broke once it was out, and a Bulk API job
 * whose state could not be read.
 *
 * A load writes each call down in its journal before it goes
 * (`LoadJournal.sending`): killed during one, it left in the target up to that
 * many records whose ids never came back. Run for real, a load killed during
 * its call of 150 contacts left them in the org, and its removal's preview
 * named its account and its cases alone. The call is said with the words of
 * Seed and Sync (`inFlightCallLine`), and under the same `--json` key,
 * `inFlightCall`. Read from the sas by the command itself, as it dates a load
 * (`SasReferenceIdMappingStore`): the panel's handler is not asked.
 *
 * A load killed during the call that would have named its first record names
 * the call alone, which is said apart: with the line of its removal that lists
 * what the call wrote and takes it, when the load kept what dates the call's
 * window; else with where to look and the word that settles it. Never with a
 * file to delete: the journal is what refuses the next load, which would write
 * the call's rows a second time.
 */

import type {
  ForgeSweepListing,
  FrozenRemovalPreview,
  FrozenRemovalResult,
} from '@sandforge/shared';
import {
  LONGEST_CALL_WORDS,
  callLeftMs,
  endsAt,
  mayStillRunWords,
} from '../src/core/common/callStillRunning.js';
import { unseenIn } from '../src/core/metadata/readAs.js';
import {
  FROZEN_EARLIER_LOAD_OPEN,
  byWayOut,
  earlierLoadOpenRefusal,
  earlierLoadsOpen,
  loadAgainAt,
  namedJobWords,
  type EarlierLoadCalls,
  type JobsOfLoads,
} from '../src/modules/frozendataset/earlierLoadOpen.js';
import {
  SasReferenceIdMappingStore,
  type StoppedCall,
} from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { sasFilesOf } from '../src/modules/frozendataset/sasOrgKey.js';
import type { RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { SWEEP_TRAIL_MS } from '../src/modules/forge/ForgeRunSweep.js';
import { removalStatus } from '../src/modules/forge/removalOutcome.js';
import {
  LOAD_REMOVAL_LINE,
  jobReadBackWords,
  jobWords,
  loadRemovalStatus,
  mayBeAJob,
  settleLoadCall,
  type LoadCallSettled,
  type LoadCallToSettle,
} from '../src/modules/frozendataset/loadCallSettle.js';
import { createdRead } from '../src/modules/seed/seedRunSweep.js';
import {
  ACCEPT_UNREAD_CALL,
  callWord,
  failedReadOf,
  inFlightCallJson,
  inFlightCallLine,
  minuteOf,
  readAgainWords,
  type InFlightCall,
} from './inFlightCall.js';
import { ofLoad } from './frozenLoadAsked.js';
import { commandOf, typedWord } from './invocation.js';
import { ACCEPT_UNREAD_JOB } from './jobLines.js';
import { sweepOptionWords } from './removal/sweepCli.js';
import type { RunRefusal } from './runRefused.js';
import { wordBeforeCallEnds } from './wordBeforeCallEnds.js';

/** A call of the load a step reads no answer came for, and what the step made of it. */
export type OwnCall = InFlightCall & {
  /** The call as the store named it open: what its sweep settles it by (`settleLoadCall`). */
  stopped: StoppedCall;
};

/** The calls a removal of a load names, read from the sas. */
export interface LoadCalls {
  /** Those of the load the step reads, the newest first. */
  own: OwnCall[];
  /** Of loads stopped during a call before they named a record they created, the newest first. */
  unnamed: StoppedCall[];
  /**
   * The calls of the other loads of the sas into the target that stopped
   * during one nothing settled, the newest first: said beside the load the
   * step reads. Read by its own load alone, the call of a load killed after
   * another one went unsaid once a removal took that load back, and the next
   * removal read the one before it.
   */
  others?: StoppedCall[];
  /** Why the journals of the sas could not be read, when they could not. */
  unread?: string;
}

/**
 * The calls of the loads into the target no answer came for: those of the
 * load `loadedAt` names, and those of loads that named no record.
 * The store is made in the read: one that cannot be made — no repository
 * above the folder the command runs from, for its guard to tell the sas
 * from — reads as journals unread, said, and the step goes on. Made before
 * it, outside a checkout, every removal ended on that error, exit 1.
 *
 * @param storeOf - The store of the sas, made when asked.
 * @param loadedAt - The load the step reads (`FrozenLoadRecordsInfo.loadedAt`);
 *   undefined when none is recorded.
 */
export async function loadCallsOf(
  storeOf: () => { stoppedCalls(): Promise<StoppedCall[]> },
  loadedAt: string | undefined,
): Promise<LoadCalls> {
  let calls: StoppedCall[];
  try {
    calls = await storeOf().stoppedCalls();
  } catch (err: unknown) {
    return { own: [], unnamed: [], unread: err instanceof Error ? err.message : String(err) };
  }
  const isOwn = ({ loadedAt: of, asLoad }: StoppedCall): boolean =>
    loadedAt !== undefined && (of ?? asLoad) === loadedAt;
  const own = calls.filter(isOwn);
  const others = calls.filter(
    (stopped) => stopped.loadedAt !== undefined && stopped.loadedAt !== loadedAt,
  );
  return {
    own: own.map((stopped) => ({
      objectApiName: stopped.call.objectApiName,
      rows: stopped.call.rows,
      at: stopped.call.at,
      ...(stopped.call.broke ? { broke: true as const } : {}),
      stopped,
    })),
    unnamed: calls.filter((stopped) => stopped.loadedAt === undefined && !isOwn(stopped)),
    ...(others.length > 0 ? { others } : {}),
  };
}

/** The calls of the loads into the target nothing settled, those this step settled left out. */
export function callsStillOpen(calls: LoadCalls): StoppedCall[] {
  const own = calls.own.filter((call) => !call.settled).map((call) => call.stopped);
  return [...own, ...calls.unnamed, ...(calls.others ?? [])];
}

/**
 * Whether a removal that found nothing to remove leaves a call open of the
 * loads into the target, or could not read whether it does: every record they
 * named went, and the next load is refused for that call all the same.
 */
export function anyCallOpen(calls: LoadCalls | undefined): boolean {
  if (calls === undefined) return false;
  return calls.unread !== undefined || callsStillOpen(calls).length > 0;
}

/**
 * How long the org may still be running a call of a load, and from when it can
 * no longer be; undefined once it cannot, and for a Bulk API job, which is
 * read back by its id. By this machine's clock alone, which dated the call: a
 * load keeps no reading of the org's.
 */
function stillRunning(
  call: StoppedCall['call'],
  now: number,
): { leftMs: number; retryAt: string } | undefined {
  if (call.job !== undefined) return undefined;
  const leftMs = callLeftMs(Date.parse(call.at), now);
  return leftMs > 0 ? { leftMs, retryAt: endsAt(leftMs, now) } : undefined;
}

/**
 * Whether the org may still be running a call of the loads into the target:
 * what a step read of what they left is not all of it yet, and it ends on 3.
 */
export function anyCallRunning(calls: LoadCalls | undefined, now: number = Date.now()): boolean {
  if (calls === undefined) return false;
  return callsStillOpen(calls).some(({ call }) => stillRunning(call, now) !== undefined);
}

/**
 * Whether a removal ended partial for the calls of its load alone: nothing
 * else it was asked to take is left, of the load's records or of its sweeps.
 */
export function partialForItsCallsAlone(
  result: Pick<FrozenRemovalResult, 'status' | 'objects' | 'sweep' | 'otherLoadSweeps'>,
): boolean {
  const sweeps = [result.sweep, ...(result.otherLoadSweeps ?? []).map((swept) => swept.result)];
  return (
    result.status === 'partial' &&
    loadRemovalStatus(removalStatus(result.objects, false), sweeps, undefined) === 'success'
  );
}

/** What a removal partial for its calls alone says of it, once each was named with its way out. */
export function callsLeftOpenLine(): string {
  return (
    'partial, exit 3: a call or a Bulk API job named above is not settled, and what the org took ' +
    'of it may still be there. The line that names it says what settles it; where it does not, ' +
    'this removal run again does'
  );
}

/** What a preview says of a removal that would end so, as the preview ends. */
export function callsLeftAheadLine(): string {
  return (
    'a removal now would end partial, exit 3: a call named above would stay open, and what the ' +
    'org took of it may still be there. The line that names it says what settles it'
  );
}

/**
 * What the sweep asked with a previewed removal would make of the calls of its
 * load, a line each.
 *
 * @param removal - The removal, as the command line types it.
 */
export function callsAheadLines(
  preview: Pick<FrozenRemovalPreview, 'inFlightCall' | 'otherCalls'>,
  removal: string,
): string[] {
  return [preview.inFlightCall, ...(preview.otherCalls ?? [])].flatMap((call) =>
    call ? [`  ${call.said.split(LOAD_REMOVAL_LINE).join(removal)}`] : [],
  );
}

/** The listing of `--sweep-list`, and how far the org's clock stood ahead of this machine's then. */
export interface CallListing {
  listing: ForgeSweepListing;
  /** Undefined when the org's clock could not be read. */
  ahead: number | undefined;
}

/** Whether something dates the window of a load's call: records it names, or what it kept of its dates. */
function isDated({ namesRecords, datedBy }: StoppedCall): boolean {
  return namesRecords === true || datedBy !== undefined;
}

/**
 * The line of a removal that takes what a call wrote, of a load that leaves
 * nothing else: its sweep, the load named by its date.
 *
 * @param removal - The removal, as its line names it.
 */
function sweepOfTheCall(removal: string, loadedAt: string): string {
  return (
    `${removal} ${ofLoad(loadedAt)} --sweep-list lists what the user of the load created in the ` +
    "call's window, and the same line with --sweep in its place deletes what is the call's and " +
    'settles the call once nothing of it is left there'
  );
}

/** Whether a sweep's listing looked at `object`, spelled either way. */
function looksAt(listing: ForgeSweepListing, object: string): boolean {
  const named = (names: readonly string[] | undefined): boolean =>
    (names ?? []).some((name) => name.toLowerCase() === object.toLowerCase());
  return (
    named(listing.looked) &&
    // One a lookup of which could not be read was looked at all the same.
    !named(
      listing.unread.flatMap(({ objectApiName, code }) =>
        code === 'tieUnread' ? [] : [objectApiName],
      ),
    ) &&
    !named(listing.notLooked)
  );
}

/**
 * The call of a load a removal has run on since: what that removal took of
 * the call's records — by its sweep, when it had one — is recorded nowhere,
 * and they are no longer said to stay.
 */
function removedLoadCallLine(
  call: InFlightCall,
  removedAt: string,
  run: string,
  undated: boolean,
): string {
  return (
    (call.broke
      ? `  a call of ${call.rows} ${call.objectApiName} row(s) of the ${run} broke once it was out, whose `
      : `  the ${run} stopped during a call of ${call.rows} ${call.objectApiName} row(s), whose `) +
    `records no file names; a removal of it ran on ${removedAt}, and what it deleted of them is ` +
    `not recorded: ${sweepOptionWords('--sweep-list')} shows what is left of what the ${run}'s ` +
    'user created in its window' +
    // Taken back whole, and nothing it kept dates that window: no listing reads it.
    (undated
      ? `; nothing of the ${run} is left to set the call in that window by now: ` +
        `${ACCEPT_UNREAD_CALL} ${callWord(call)} settles the call at your word, deleting nothing`
      : '')
  );
}

/**
 * What a sweep's listing covers of the call, said as it is. While the
 * records the load names date it, the window of a Frozen load reaches a
 * minute past the call, as Seed's and Sync's do (`removalWindow`); dated
 * without the org's clock, or by the dates kept once those records went, it
 * ends a minute past the last of them, and the call does not move it. Said
 * past the call's window then, a listing that showed the call's 150 contacts
 * said it did not cover the call.
 */
function coverLines(listed: CallListing, call: OwnCall, run: string, dated: boolean): string[] {
  const { listing, ahead } = listed;
  const object = call.objectApiName;
  // Its object first, in Seed's and Sync's words: a listing that did not look
  // at it shows nothing of the call.
  const failed = failedReadOf(listing.unread, object);
  if (failed) {
    return [
      `  this listing does not cover the call of ${call.rows} ${object} row(s): the sweep could ` +
        `not read ${object} (${failed.reason}): ${readAgainWords(object)}`,
    ];
  }
  if (!looksAt(listing, object)) {
    return [
      `  this listing does not cover the call of ${call.rows} ${object} row(s): the sweep did ` +
        `not look at ${object}, and what the call left there is not in it; the call's own ` +
        'line, below, says what settles it',
    ];
  }
  const to = listing.window?.to;
  if (to === undefined) return [];
  const went = ahead !== undefined ? Date.parse(call.at) + ahead : Number.NaN;
  if (Number.isFinite(went) && went > Date.parse(to)) {
    return [
      `  the call went after this listing's window ended (${to}, the org's clock): nothing ` +
        `the ${run}'s call created is in it; the call's own line, below, says what settles it`,
    ];
  }
  // Its last second, as the window is said: a second's leeway, as when the call is settled.
  // Only of a window something dates to the call: one kept of a load whose
  // clock no longer agrees is not moved to it, and stops short by itself.
  if (dated && Number.isFinite(went) && went + SWEEP_TRAIL_MS <= Date.parse(to) + 1_000) {
    return [
      `  this listing looked at ${object} up to ${to} (the org's clock), a minute past the call`,
    ];
  }
  return [
    `  this listing looked at ${object} up to ${to} (the org's clock), a minute past the last ` +
      `record the ${run} named: what the call created after then is not in it`,
  ];
}

/**
 * The lines that name the calls: the load's own as Seed and Sync name theirs
 * — of a load a removal ran on since, without saying its records stay —;
 * with the listing of `--sweep-list`, what it covers of the call: its object,
 * and up to when it looked; each call of a load that named no record, with
 * where to look. A Bulk API job is said by its id, unless the step read it
 * back, which said what the org answered of it. While the org may still be
 * running a call, its line gives the time to ask again from, and neither what
 * to look for nor the word: told to look at once, a person found nothing of a
 * call the org wrote 25 seconds later.
 *
 * @param run - What the command calls a load: `load`, or a replay's word.
 * @param jobsSaid - The jobs the step read back and said, by id.
 * @param how - The removal, as its line names it (`removalLineOf`), and this
 *   machine's clock, now unless given.
 */
export function loadCallLines(
  calls: LoadCalls,
  target: string,
  run: string,
  listed?: CallListing,
  jobsSaid: ReadonlySet<string> = new Set(),
  how: { removal?: string; now?: number } = {},
): string[] {
  const lines: string[] = [];
  const { removal = LOAD_REMOVAL_LINE, now = Date.now() } = how;
  /** When to ask again of a call the org may still be running, or undefined. */
  const askAgain = (call: StoppedCall['call']): string | undefined => {
    const running = stillRunning(call, now);
    return running && mayStillRunWords(running.retryAt, running.leftMs);
  };
  /** Whether the call is a job the org names: said here, unless it was already. */
  const saysAJob = ({ call }: StoppedCall): boolean => {
    if (call.job === undefined) return false;
    if (!jobsSaid.has(call.job)) {
      lines.push(`  ${jobReadBackWords({ ...call, job: call.job }, 'the removal')}`);
    }
    return true;
  };
  for (const own of calls.own) {
    // Settled by this step: the line that settled it said it.
    if (own.settled || saysAJob(own.stopped)) continue;
    const { removedAt } = own.stopped;
    const dated = isDated(own.stopped);
    const again = askAgain(own.stopped.call);
    lines.push(
      removedAt === undefined
        ? inFlightCallLine(own, target, sweepOptionWords('--sweep-list'))
        : removedLoadCallLine(own, removedAt, run, !dated && again === undefined),
    );
    // Its listing says it as it settles the call, or leaves it named.
    if (again !== undefined && !listed) lines.push(`    ${again}`);
    if (listed && listed.listing.refusal === undefined) {
      lines.push(...coverLines(listed, own, run, dated));
    }
  }
  for (const stopped of calls.others ?? []) {
    if (saysAJob(stopped)) continue;
    const { call, loadedAt = '', namesRecords, datedBy } = stopped;
    lines.push(
      `  ${callOfLoadWords(call, `the load of ${loadedAt}`)}: those ${target} took are in ` +
        'no file, and stay; ' +
        (askAgain(call) ??
          (mayBeAJob(call)
            ? jobWords(call, 'its removal')
            : namesRecords === true
              ? `a removal of that load names it, and its ${sweepOptionWords('--sweep-list')} or ` +
                `${sweepOptionWords('--sweep')} settles it once nothing of it is left in its window`
              : datedBy !== undefined
                ? sweepOfTheCall(removal, loadedAt)
                : `nothing of that load is left to set the call in its window by: ` +
                  `${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, deleting nothing`)),
    );
  }
  for (const stopped of calls.unnamed) {
    if (saysAJob(stopped)) continue;
    const { call, asLoad, datedBy } = stopped;
    const again = askAgain(call);
    const swept = asLoad !== undefined && datedBy !== undefined && !mayBeAJob(call);
    if (swept) {
      lines.push(
        `  ${callOfLoadWords(call, `a ${run}`)}, before it named a record it created: those ` +
          `${target} took are in no file, and stay`,
        `    ${again ?? sweepOfTheCall(removal, asLoad)}`,
      );
      continue;
    }
    lines.push(
      `  ${callOfLoadWords(call, `a ${run}`)}, before it named a record it created: those ` +
        `${target} took are named nowhere, and stay; no removal or sweep reads them`,
      `    ${
        again ??
        `look for them in ${target} among the ${call.objectApiName} records the ${run}'s user ` +
          `created from then and in the ten minutes after, ${LONGEST_CALL_WORDS}; ` +
          (mayBeAJob(call)
            ? jobWords(call, removal)
            : `once that is done, ${removal} ${ACCEPT_UNREAD_CALL} ${callWord(call)} settles the ` +
              'call at your word, deleting nothing')
      }`,
    );
  }
  if (calls.unread !== undefined) {
    lines.push(
      `  warning: the journals of the sas could not be read (${calls.unread}): a ${run} ` +
        'stopped during a call is not named here',
    );
  }
  return lines;
}

/** A call of a load another step reads, or that named no record: how it went, and when. */
function callOfLoadWords(call: StoppedCall['call'], load: string): string {
  const rows = `${call.rows} ${call.objectApiName} row(s), sent at ${call.at}`;
  return call.broke
    ? `${load} sent a call that broke once it was out, of ${rows}`
    : `${load} stopped during a call of ${rows}`;
}

/** A Bulk API job of the loads no answer came for, as a step that reads none back names it. */
export interface JobNotRead {
  job: string;
  objectApiName: string;
  rows: number;
  at: string;
  /** The load it is of; absent for one that named no record. */
  loadedAt?: string;
}

/**
 * The calls, for the step's `--json`: under `inFlightCall`, the load's own,
 * one no sweep settled first — of a step that reads no load, the newest call
 * of a load that named no record —, its others under `otherCalls`; and under
 * `unrecordedCalls`, every call of a load that named no record, which no
 * removal reads, beside the load a step reads too. The Bulk API jobs are
 * apart, by their ids, under `jobsUnanswered`: those the step did not read
 * back itself (`jobsSaid`), whose own state stands there. Each call the org
 * may still be running gives `retryAt`, when it can no longer be.
 */
export function loadCallJson(
  calls: LoadCalls,
  readsALoad: boolean,
  jobsSaid: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
): {
  inFlightCall?: InFlightCall;
  otherCalls?: InFlightCall[];
  unrecordedCalls?: InFlightCall[];
  otherLoadCalls?: Array<InFlightCall & { loadedAt: string }>;
  jobsUnanswered?: JobNotRead[];
} {
  const rest = ({ call }: StoppedCall): boolean => call.job === undefined;
  const until = ({ call }: StoppedCall): { retryAt?: string } => {
    const running = stillRunning(call, now);
    return running ? { retryAt: running.retryAt } : {};
  };
  const said = (stopped: StoppedCall): InFlightCall => ({
    objectApiName: stopped.call.objectApiName,
    rows: stopped.call.rows,
    at: stopped.call.at,
    ...(stopped.call.broke ? { broke: true as const } : {}),
    ...until(stopped),
  });
  const own = calls.own
    .filter((call) => rest(call.stopped))
    .map((call) => (call.settled ? call : { ...call, ...until(call.stopped) }));
  const [first, ...more] = [
    ...own.filter((call) => !call.settled),
    ...own.filter((call) => call.settled),
  ];
  const others = (calls.others ?? [])
    .filter(rest)
    .flatMap((stopped) =>
      stopped.loadedAt !== undefined ? [{ ...said(stopped), loadedAt: stopped.loadedAt }] : [],
    );
  const unnamed = calls.unnamed.filter(rest);
  const jobs = [
    ...calls.own.map((call) => call.stopped),
    ...(calls.others ?? []),
    ...calls.unnamed,
  ].flatMap(({ call, loadedAt }): JobNotRead[] =>
    call.job === undefined || jobsSaid.has(call.job)
      ? []
      : [
          {
            job: call.job,
            objectApiName: call.objectApiName,
            rows: call.rows,
            at: call.at,
            ...(loadedAt !== undefined ? { loadedAt } : {}),
          },
        ],
  );
  return {
    ...(others.length > 0 ? { otherLoadCalls: others } : {}),
    ...inFlightCallJson(
      first ?? (readsALoad || unnamed.length === 0 ? undefined : said(unnamed[0])),
    ),
    ...(more.length > 0
      ? { otherCalls: more.flatMap((call) => inFlightCallJson(call).inFlightCall ?? []) }
      : {}),
    ...(unnamed.length > 0 ? { unrecordedCalls: unnamed.map(said) } : {}),
    ...(jobs.length > 0 ? { jobsUnanswered: jobs } : {}),
  };
}

/** How the command line names the removal that settles an earlier load's call. */
export interface RemovalLine {
  /** The configuration the command was given (`--config`). */
  configPath: string;
  /** The sas the command was given (`--sas-dir`); absent when the configuration names it. */
  sasDir?: string;
  /** The target, as the command was given it. */
  target: string;
}

/**
 * The command line of the removal of the sas's loads into the target, as a
 * line the person types: the script, its configuration, its sas when the
 * line gave one, the target; of a replay, its removal by its option.
 */
export function removalLineOf(line: RemovalLine | undefined, remove: string): string {
  return line !== undefined
    ? `${commandOf('frozen')} remove --config ${typedWord(line.configPath)}` +
        (line.sasDir !== undefined ? ` --sas-dir ${typedWord(line.sasDir)}` : '') +
        ` --target ${typedWord(line.target)}`
    : `the removal (${remove})`;
}

/**
 * The way out of a call no sweep reaches: the window of a sweep dated
 * without the org's clock, or by the dates kept once the load's records went,
 * ends a minute past the load's last record, and a call that went later than
 * a second after it is past what it looks through (`removalWindow`). Run for
 * real, the call of 150 contacts went 2 to 4 seconds after the case before
 * it. The load taken back whole, nothing of it is left to set the call in the
 * window by, and the word settles the call.
 *
 * @param removal - The removal, as {@link removalLineOf} names it.
 */
export function pastTheWindowWords(
  call: Pick<InFlightCall, 'objectApiName' | 'at'>,
  removal: string,
): string {
  return (
    "a window the org's clock could not be read for, or kept once the load's records went, stops " +
    "a minute past the load's last record, and the call went later: delete all the load created " +
    `— ${removal} --yes, with --include-changed if it keeps records changed since —, then ` +
    `${removal} ${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, deleting nothing`
  );
}

/**
 * The way out of the calls earlier loads stopped during, as the command line
 * words it, call by call: of a load whose mapping still names records it
 * created, which date the call's window, the removal of that load, listing
 * what the load's user created in that window, then taking it, which settles
 * the call once nothing of it is left there — or, for a call past what a
 * sweep looks through, the load taken back whole and the word; of a load
 * taken back whole, or stopped before it named a record, the same sweep, the
 * load named by its date, while what it kept of its dates sets the call in its
 * window; else the word that settles the call, deleting nothing.
 *
 * @param line - The command's own removal; undefined for a replay, which
 *   names its removal by its option (`remove`).
 */
export function earlierLoadWayOut(
  line: RemovalLine | undefined,
  remove: string,
): (open: readonly StoppedCall[]) => string {
  const removal = removalLineOf(line, remove);
  const target = line?.target ?? 'the target';
  return (open) => {
    const { jobs, maybeJobs, dated, alone, undated } = byWayOut(open);
    return [
      ...jobs.map((stopped) => namedJobWords(stopped, removal)),
      ...maybeJobs.map(({ call }) => jobWords(call, removal)),
      ...(dated.length > 0
        ? [
            `run ${removal} --sweep-list: it lists what the load's user created in its window; ` +
              'then with --sweep it deletes it, and the call is settled once nothing of it is ' +
              "left in the call's window; " +
              `${dated.map(({ call }) => pastTheWindowWords(call, removal)).join('; ')}`,
          ]
        : []),
      ...alone.map(
        ({ call, loadedAt, asLoad }) =>
          `run ${sweepOfTheCall(removal, loadedAt ?? asLoad ?? '')}, or ${ACCEPT_UNREAD_CALL} ` +
          `${callWord(call)} in place of both settles it at your word, deleting nothing`,
      ),
      ...undated.map(
        ({ call }) =>
          `nothing of the load that sent the call of ${callWord(call)} is left in ` +
          `${target} to set the call in its window by, and no sweep settles it: run ${removal} ` +
          `${ACCEPT_UNREAD_CALL} ${callWord(call)} to settle it at your word, deleting nothing`,
      ),
    ].join('; ');
  };
}

/**
 * Why a load of the sas into the target is refused before anything is asked
 * or written, with its code: the calls the earlier loads of that sas into that
 * org stopped during that nothing settled, each named, and the way out — or
 * why those calls could not be read, which settles none. Undefined when none
 * is open. Said by the command before the handler is asked anything, as its
 * dry run lists it; the load refuses it itself all the same
 * (`refuseOnEarlierLoadOpen`).
 *
 * @param storeOf - The store of the sas, made when asked: one that cannot be
 *   made reads as calls unread.
 * @param readJobs - Asks the org about the Bulk API jobs among the calls, and says each.
 */
export async function earlierLoadOpenOf<S extends EarlierLoadCalls>(
  storeOf: () => S,
  target: string,
  wayOut: (open: readonly StoppedCall[]) => string,
  readJobs?: (store: S) => JobsOfLoads,
): Promise<RunRefusal | undefined> {
  let store: S;
  try {
    store = storeOf();
  } catch (err: unknown) {
    const unread = err instanceof Error ? err.message : String(err);
    const message = earlierLoadOpenRefusal({ unread }, target) ?? unread;
    return { code: FROZEN_EARLIER_LOAD_OPEN, message };
  }
  const read = await earlierLoadsOpen(store, readJobs?.(store));
  const message = earlierLoadOpenRefusal(read, target, wayOut);
  if (message === undefined) return undefined;
  const retryAt = 'open' in read ? loadAgainAt(read.open) : undefined;
  return {
    code: FROZEN_EARLIER_LOAD_OPEN,
    message,
    ...(retryAt !== undefined ? { retryAt } : {}),
  };
}

/**
 * The store of the loads of the sas into an org, as the command reads it
 * itself. The command registers the org by the id its Organization record
 * answers with now: what tells a mapping written before a refresh, whose
 * calls left nothing in the org it is now.
 */
export function sasStoreOf(sasDir: string, orgId: string): SasReferenceIdMappingStore {
  return new SasReferenceIdMappingStore(sasDir, {
    ...sasFilesOf(sasDir, orgId, orgId),
    toldAs: orgId,
    organizationId: orgId,
  });
}

/**
 * Settle the call a load stopped during once a sweep of its removal, or that
 * sweep's listing, left nothing of it in the call's window: the panel's
 * removal settles it by the same reads, and a load taken back whole, whose
 * records no longer set the org's clock against the call, is settled at the
 * person's word alone (`loadCallSettle`).
 */
export { settleLoadCall, type LoadCallToSettle };

/** `own` as its look left it, for the step's `--json`: settled, or why no sweep can settle it. */
export function markCall(
  own: OwnCall,
  { settled, unchecked }: Pick<LoadCallSettled, 'settled' | 'unchecked'>,
  by: 'sweep' | 'sweep-list',
): void {
  if (settled) Object.assign(own, { settled: true, by });
  else if (unchecked !== undefined) own.unchecked = unchecked;
}

/** The code a call accepted at a word is refused with while the load's records still date its window. */
export const UNREAD_CALL_READABLE = 'UNREAD_CALL_READABLE';

/** A call as {@link ACCEPT_UNREAD_CALL} names it: an API name, `@`, an ISO date. */
const CALL_WORD = /^([A-Za-z][A-Za-z0-9_]{0,79})@(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)$/;

/** Whether `word` names `call`: its object, and the same instant. */
function namesCall(word: string, call: Pick<InFlightCall, 'objectApiName' | 'at'>): boolean {
  const [, object, at] = CALL_WORD.exec(word) ?? [];
  return object === call.objectApiName && Date.parse(at ?? '') === Date.parse(call.at);
}

/** What accepting calls at the person's word did: each settled, said, or why it was refused. */
export interface AcceptedLoadCalls {
  settled: InFlightCall[];
  lines: string[];
  /** Why the removal is refused before anything is deleted; undefined when it goes on. */
  refused?: RunRefusal;
}

/** What {@link acceptLoadCalls} is given. */
interface AcceptLoadInput {
  accepted: readonly string[];
  open: readonly StoppedCall[];
  /** Undefined for a load the sas no longer records, which settles nothing. */
  createdOf: (
    stopped: StoppedCall,
  ) => ReadonlyArray<{ objectApiName: string; ids: readonly string[] }> | undefined;
  store: Pick<SasReferenceIdMappingStore, 'settleCall'>;
  removal: Pick<RemovalOrg, 'queryDeleted' | 'query' | 'serverTime'>;
  target: string;
  /** The removal, as its line names it (`removalLineOf`). */
  removalLine?: string;
  badLine: (why: string) => never;
  now?: () => Date;
  /**
   * Reads what a sweep of the load of a call would delete, as `--sweep-list`
   * does. Absent, the word is refused while a record of the load dates the
   * call's window.
   */
  look?: (stopped: StoppedCall) => Promise<ForgeSweepListing | undefined>;
}

/** What settles a call whose window a sweep can check, and what stands in the way. */
function listingSettles(otherwise: string): string {
  return (
    `${sweepOptionWords('--sweep-list')} looks through it, and it or --sweep settles the call ` +
    `once nothing of it is left there; ${otherwise}`
  );
}

/** What the window of a call holds of it, and why the word does not settle it, when it does not. */
interface WindowLooked {
  found: LoadCallSettled;
  refused?: string;
}

/**
 * What the window of a call holds of it, looked through as `--sweep-list`
 * looks, nothing written: settled when that is nothing, `unchecked` when it is
 * the call's or a person's, which the word settles. Undefined where no list
 * was read, or none tells a Bulk API job's records. Of a load that names no
 * record any more, only what a sweep would delete, or what the user may not
 * see, refuses the word: a look that did not go through leaves the word what
 * it was before that load's dates were kept.
 */
async function throughTheWindow(
  input: AcceptLoadInput,
  stopped: StoppedCall,
  created: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>,
): Promise<WindowLooked | undefined> {
  const listing = mayBeAJob(stopped.call) ? undefined : await input.look?.(stopped);
  if (!listing) return undefined;
  const removal = input.removalLine ?? 'remove';
  const found = await settleLoadCall({
    store: { settleCall: async () => true },
    stopped,
    created,
    removal: input.removal,
    listing,
    by: 'sweep-list',
    removalLine: removal,
    ...(input.now ? { now: input.now } : {}),
  });
  if (found.settled) return { found };
  if (found.why?.code === 'unread') return { found, refused: found.line.trim() };
  const names = created.some(({ ids }) => ids.length > 0);
  if (found.unchecked === undefined) {
    if (!names && found.why?.code !== 'left' && found.why?.code !== 'unseen') return { found };
    return {
      found,
      refused: !names
        ? `${found.line.trim()}; ${sweepOfTheCall(removal, stopped.loadedAt ?? stopped.asLoad ?? '')}`
        : listingSettles(
            found.why?.code === 'left'
              ? found.line.trim()
              : pastTheWindowWords(stopped.call, removal),
          ),
    };
  }
  // What the call left was counted, by a user who may see some of it alone.
  const unseen = await unseenIn(input.removal, input.target);
  return {
    found,
    ...(unseen !== undefined
      ? {
          refused:
            `${unseen}, and a record of the call it cannot see may still be there: run the same ` +
            'command as a user who has View All Data',
        }
      : {}),
  };
}

/**
 * Settle, at the person's word (`--accept-unread-call <Object>@<date>`), the
 * calls of the loads of the sas into the target whose window no sweep can
 * check: of a load that names no record it created that is still in the org
 * or its recycle bin — taken back whole, its window was no longer dated, and
 * every sweep of it was refused —, or of a load stopped before it named a
 * record, which no removal and no sweep reads. Each marked `by: "accepted"`,
 * nothing deleted. While something dates the window — a record the load
 * created still there, or what the load kept of its dates —, it is looked
 * through first (`look`): the word settles the call for
 * what the call or a person made there, and is refused, nothing written
 * (`UNREAD_CALL_READABLE`), for what a sweep deletes, records tied to the
 * load; when that could not be read; or as a user without View All Data, who
 * may not see such a record (`unseenIn`).
 * Refused too (`CALL_UNDERWAY`) while the org may still be running a call
 * named, with the time to give the word again (`wordBeforeCallEnds.ts`).
 *
 * @param open - The calls the store names open (`stoppedCalls`).
 * @param createdOf - The records the load of a call created, by object, as its mapping names them.
 * @param badLine - Ends the command on a word that names no call open (exit 2).
 */
export async function acceptLoadCalls(input: AcceptLoadInput): Promise<AcceptedLoadCalls> {
  const { accepted, target } = input;
  const open = input.open.filter(({ call }) => call.job === undefined);
  const job = input.open.find(
    ({ call }) => call.job !== undefined && accepted.some((word) => namesCall(word, call)),
  )?.call.job;
  if (job !== undefined) {
    input.badLine(
      `${ACCEPT_UNREAD_CALL}: that call is Bulk API job ${job}, which the removal reads back by ` +
        `its id; ${ACCEPT_UNREAD_JOB} ${job} settles it once the org can no longer be asked ` +
        'about it.',
    );
  }
  const named = accepted.map((word) => ({
    word,
    stopped: open.find((stopped) => namesCall(word, stopped.call)),
  }));
  const unknown = named.filter(({ stopped }) => stopped === undefined).map(({ word }) => word);
  if (unknown.length > 0) {
    input.badLine(
      `${ACCEPT_UNREAD_CALL} ${unknown.join(', ')}: no load of this sas into ${target} left ` +
        `such a call open (it names ` +
        `${open.length > 0 ? open.map(({ call }) => callWord(call)).join(', ') : 'none'}).`,
    );
  }
  // First of all: until a call has ended, nothing else read says anything of it.
  let tooEarly: RunRefusal | undefined;
  try {
    tooEarly = await wordBeforeCallEnds({
      calls: named.flatMap(({ stopped }) => (stopped ? [stopped.call] : [])),
      serverTime: () => input.removal.serverTime(),
      now: input.now,
    });
  } catch (err: unknown) {
    tooEarly = {
      code: UNREAD_CALL_READABLE,
      message:
        `${ACCEPT_UNREAD_CALL}: whether ${target} is still running a call it names could not be ` +
        `read (${err instanceof Error ? err.message : String(err)}). Nothing was deleted.`,
    };
  }
  if (tooEarly !== undefined) return { settled: [], lines: [], refused: tooEarly };
  /** What the look through the window of each call a sweep can check found of it. */
  const looked = new Map<StoppedCall, LoadCallSettled>();
  for (const { stopped } of named) {
    if (stopped === undefined) continue;
    const created = input.createdOf(stopped);
    if (created === undefined) {
      return {
        settled: [],
        lines: [],
        refused: {
          code: UNREAD_CALL_READABLE,
          message:
            `${ACCEPT_UNREAD_CALL}: the load of ${stopped.loadedAt ?? stopped.startedAt} is no ` +
            'longer recorded in the sas, and what dates the window of its call of ' +
            `${callWord(stopped.call)} could not be read. Nothing was deleted.`,
        },
      };
    }
    if (!created.some(({ ids }) => ids.length > 0)) {
      const window = stopped.datedBy ? await throughTheWindow(input, stopped, created) : undefined;
      if (window?.refused === undefined) {
        if (window) looked.set(stopped, window.found);
        continue;
      }
      return {
        settled: [],
        lines: [],
        refused: {
          code: UNREAD_CALL_READABLE,
          message: `${ACCEPT_UNREAD_CALL}: ${window.refused}. Nothing was deleted.`,
        },
      };
    }
    let dated: Awaited<ReturnType<typeof createdRead>>;
    try {
      dated = await createdRead(input.removal, created, undefined, undefined, 'ends');
    } catch (err: unknown) {
      return {
        settled: [],
        lines: [],
        refused: {
          code: UNREAD_CALL_READABLE,
          message:
            `${ACCEPT_UNREAD_CALL}: whether a sweep can check the window of the call of ` +
            `${callWord(stopped.call)} could not be read ` +
            `(${err instanceof Error ? err.message : String(err)}). Nothing was deleted.`,
        },
      };
    }
    if (dated.written !== undefined) {
      const window = await throughTheWindow(input, stopped, created);
      if (window && window.refused === undefined) {
        looked.set(stopped, window.found);
        continue;
      }
      return {
        settled: [],
        lines: [],
        refused: {
          code: UNREAD_CALL_READABLE,
          message:
            `${ACCEPT_UNREAD_CALL}: records the load of ${stopped.loadedAt ?? stopped.startedAt} ` +
            `created are still in ${target} or its recycle bin, and date the window of its call ` +
            `of ${callWord(stopped.call)}: ` +
            (mayBeAJob(stopped.call)
              ? jobWords(stopped.call, input.removalLine ?? 'remove')
              : (window?.refused ??
                listingSettles(pastTheWindowWords(stopped.call, input.removalLine ?? 'remove')))) +
            '. Nothing was deleted.',
        },
      };
    }
    const unseen = await unseenIn(input.removal, target);
    if (unseen !== undefined) {
      return {
        settled: [],
        lines: [],
        refused: {
          code: UNREAD_CALL_READABLE,
          message:
            `${ACCEPT_UNREAD_CALL}: ${unseen}: a record the load of ` +
            `${stopped.loadedAt ?? stopped.startedAt} created that it cannot see may still be ` +
            `in ${target} or its recycle bin, and date the window of its call of ` +
            `${callWord(stopped.call)}. Run the same command as a user who has View All Data. ` +
            'Nothing was deleted.',
        },
      };
    }
  }
  const settledAt = (input.now?.() ?? new Date()).toISOString();
  const settled: InFlightCall[] = [];
  const lines: string[] = [];
  for (const { stopped } of named) {
    if (stopped === undefined) continue;
    const { objectApiName, rows, at } = stopped.call;
    const found = looked.get(stopped);
    // Nothing of it in its window: settled by that look, as the listing settles it.
    const by = found?.settled ? 'sweep-list' : 'accepted';
    const kept = await input.store
      .settleCall(stopped.call, stopped.loadedAt, by, settledAt)
      .catch(() => false);
    if (kept) {
      settled.push({
        objectApiName,
        rows,
        at,
        settled: true,
        by,
        ...(found?.unchecked !== undefined ? { unchecked: found.unchecked } : {}),
      });
      if (found?.settled) {
        lines.push(found.line);
        continue;
      }
    }
    lines.push(
      kept
        ? `  the call of ${rows} ${objectApiName} row(s), sent ${minuteOf(at)}, was settled as ` +
            `you accepted: what it may have written is in ${target}, in no file; no step names ` +
            'it again'
        : `  the call of ${rows} ${objectApiName} row(s), sent ${minuteOf(at)}, could not take ` +
            'its mark in the sas: it stays named, and loads stay refused for it',
    );
  }
  return { settled, lines };
}
