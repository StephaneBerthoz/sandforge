/**
 * The call a Frozen load had under way when its process stopped, as
 * `sandforge-frozen remove --preview` and `--sweep-list` say it.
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
 * A load killed during the call that would have named its first record is no
 * load a removal or a reload reads: its journal names the call alone, which
 * is said apart, with where to look and how to stop it being named.
 */

import { resolve } from 'node:path';
import type { ForgeSweepListing } from '@sandforge/shared';
import {
  FROZEN_EARLIER_LOAD_OPEN,
  earlierLoadOpenRefusal,
  earlierLoadsOpen,
  type EarlierLoadCalls,
} from '../src/modules/frozendataset/earlierLoadOpen.js';
import { SasPathGuard } from '../src/modules/frozendataset/SasPathGuard.js';
import {
  SasReferenceIdMappingStore,
  type StoppedCall,
} from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import type { RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { SWEEP_TRAIL_MS } from '../src/modules/forge/ForgeRunSweep.js';
import { jobWords, mayBeAJob } from '../src/modules/frozendataset/loadCallSettle.js';
import { createdRead } from '../src/modules/seed/seedRunSweep.js';
import {
  ACCEPT_UNREAD_CALL,
  callWord,
  inFlightCallJson,
  inFlightCallLine,
  minuteOf,
  type InFlightCall,
} from './inFlightCall.js';
import { commandOf, typedWord } from './invocation.js';
import { sweepOptionWords } from './removal/sweepCli.js';
import type { RunRefusal } from './runRefused.js';

/** The call the load a step reads stopped during, and when a removal of that load last ran. */
export type OwnCall = InFlightCall & {
  /** Set once a removal of the load ran (`ForgeUndoMark.removedAt`). */
  removedAt?: string;
};

/** The calls a removal of a load names, read from the sas. */
export interface LoadCalls {
  /** The call the load the step reads stopped during. */
  own?: OwnCall;
  /** That call, as the store named it open: what its sweep settles it by (`settleLoadCall`). */
  ownStopped?: StoppedCall;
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
 * The calls the loads into the target had under way when they stopped: the
 * one of the load `loadedAt` names, and those of loads that named no record.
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
    return { unnamed: [], unread: err instanceof Error ? err.message : String(err) };
  }
  const own = calls.find((stopped) => loadedAt !== undefined && stopped.loadedAt === loadedAt);
  const others = calls.filter((stopped) => stopped.loadedAt !== undefined && stopped !== own);
  return {
    ...(own
      ? {
          own: {
            objectApiName: own.call.objectApiName,
            rows: own.call.rows,
            at: own.call.at,
            ...(own.removedAt !== undefined ? { removedAt: own.removedAt } : {}),
          },
          ownStopped: own,
        }
      : {}),
    unnamed: calls.filter((stopped) => stopped.loadedAt === undefined),
    ...(others.length > 0 ? { others } : {}),
  };
}

/** The listing of `--sweep-list`, and how far the org's clock stood ahead of this machine's then. */
export interface CallListing {
  listing: ForgeSweepListing;
  /** Undefined when the org's clock could not be read. */
  ahead: number | undefined;
}

/** Whether a sweep's listing looked at `object`, spelled either way. */
function looksAt(listing: ForgeSweepListing, object: string): boolean {
  const named = (names: readonly string[] | undefined): boolean =>
    (names ?? []).some((name) => name.toLowerCase() === object.toLowerCase());
  return (
    named(listing.looked) &&
    !named(listing.unread.map((entry) => entry.objectApiName)) &&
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
    `  the ${run} stopped during a call of ${call.rows} ${call.objectApiName} row(s), whose ` +
    `records no file names; a removal of it ran on ${removedAt}, and what it took of them is ` +
    `not recorded: ${sweepOptionWords('--sweep-list')} shows what is left of what the ` +
    `${run}'s user created in its window` +
    // Taken back whole, nothing of it dates that window: no listing reads it.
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
  if (!looksAt(listing, object)) {
    return [
      `  this listing does not cover the call of ${call.rows} ${object} row(s): the sweep did ` +
        `not look at ${object}: what the call left there is to check by hand`,
    ];
  }
  const to = listing.window?.to;
  if (to === undefined) return [];
  const went = ahead !== undefined ? Date.parse(call.at) + ahead : Number.NaN;
  if (Number.isFinite(went) && went > Date.parse(to)) {
    return [
      `  the call went after this listing's window ended (${to}, the org's clock): nothing ` +
        `the ${run}'s call created is in it, and what it left in ${object} is to check by hand`,
    ];
  }
  // Its last second, as the window is said: a second's leeway, as when the call is settled.
  // Only of a window the load's records date, which reaches the call: a
  // window kept once they went is not moved to it, and nothing sets the call
  // in it, whatever the org's clock says now.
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
 * where to look.
 *
 * @param run - What the command calls a load: `load`, or a replay's word.
 */
export function loadCallLines(
  calls: LoadCalls,
  target: string,
  run: string,
  listed?: CallListing,
): string[] {
  const lines: string[] = [];
  const own = calls.own;
  // Settled by this step: the line that settled it said it.
  if (own && !own.settled) {
    lines.push(
      own.removedAt === undefined
        ? inFlightCallLine(own, target, sweepOptionWords('--sweep-list'))
        : removedLoadCallLine(
            own,
            own.removedAt,
            run,
            calls.ownStopped !== undefined && calls.ownStopped.namesRecords !== true,
          ),
    );
    if (listed && listed.listing.refusal === undefined) {
      lines.push(...coverLines(listed, own, run, calls.ownStopped?.namesRecords === true));
    }
  }
  for (const { call, loadedAt, namesRecords } of calls.others ?? []) {
    lines.push(
      `  the load of ${loadedAt ?? ''} stopped during a call of ${call.rows} ` +
        `${call.objectApiName} row(s), sent at ${call.at}: those ${target} took are in no file, ` +
        'and stay; ' +
        (mayBeAJob(call)
          ? jobWords(call, 'its removal')
          : namesRecords === true
            ? `a removal of that load names it, and its ${sweepOptionWords('--sweep-list')} or ` +
              `${sweepOptionWords('--sweep')} settles it once nothing of it is left in its window`
            : `nothing of that load is left to set the call in its window by: ` +
              `${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, deleting nothing`),
    );
  }
  for (const { call, journal } of calls.unnamed) {
    lines.push(
      `  a ${run} stopped during a call of ${call.rows} ${call.objectApiName} row(s), sent at ` +
        `${call.at}, before it named a record it created: those ${target} took are named ` +
        'nowhere, and stay; no removal or sweep reads them',
      `    look for them in ${target} among the ${call.objectApiName} records the ${run}'s user ` +
        'created from then' +
        (journal !== undefined
          ? `; once dealt with, delete ${typedWord(journal)}, and no removal names the call again`
          : ''),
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

/**
 * The calls, for the step's `--json`: under `inFlightCall`, the load's own —
 * of a step that reads no load, the newest call of a load that named no
 * record —; and under `unrecordedCalls`, every call of a load that named no
 * record, which no removal reads, beside the load a step reads too.
 */
export function loadCallJson(
  calls: LoadCalls,
  readsALoad: boolean,
): {
  inFlightCall?: InFlightCall;
  unrecordedCalls?: InFlightCall[];
  otherLoadCalls?: Array<InFlightCall & { loadedAt: string }>;
} {
  const others = (calls.others ?? []).flatMap(({ call, loadedAt }) =>
    loadedAt !== undefined
      ? [{ objectApiName: call.objectApiName, rows: call.rows, at: call.at, loadedAt }]
      : [],
  );
  return {
    ...(others.length > 0 ? { otherLoadCalls: others } : {}),
    ...inFlightCallJson(calls.own ?? (readsALoad ? undefined : calls.unnamed[0]?.call)),
    ...(calls.unnamed.length > 0
      ? {
          unrecordedCalls: calls.unnamed.map(({ call }) => ({
            objectApiName: call.objectApiName,
            rows: call.rows,
            at: call.at,
          })),
        }
      : {}),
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
    "a window the org's clock could not be read for, or kept once the load's records went, " +
    "stops a minute past the load's last record, and the call went later: take the load back " +
    `whole — ${removal} --yes, with --include-changed if it keeps records changed since —, ` +
    `then ${removal} ${ACCEPT_UNREAD_CALL} ${callWord(call)} settles it at your word, deleting ` +
    'nothing'
  );
}

/**
 * The way out of the calls earlier loads stopped during, as the command line
 * words it, call by call: of a load whose mapping still names records it
 * created, which date the call's window, the removal of that load, listing
 * what the load's user created in that window, then taking it, which settles
 * the call once nothing of it is left there — or, for a call past what a
 * sweep looks through, the load taken back whole and the word; of a load
 * taken back whole, or stopped before it named a record, which nothing is
 * left to set the call in its window by, the word that settles the call,
 * deleting nothing.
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
    const jobs = open.filter((stopped) => mayBeAJob(stopped.call));
    const dated = open.filter(
      (stopped) => stopped.namesRecords === true && !mayBeAJob(stopped.call),
    );
    const undated = open.filter(
      (stopped) => stopped.namesRecords !== true && !mayBeAJob(stopped.call),
    );
    return [
      ...jobs.map(({ call }) => jobWords(call, removal)),
      ...(dated.length > 0
        ? [
            `run ${removal} --sweep-list: it lists what the load's user created in its window; ` +
              'then with --sweep it takes it, and the call is settled once nothing of it is left ' +
              `in the call's window; ${dated
                .map(({ call }) => pastTheWindowWords(call, removal))
                .join('; ')}`,
          ]
        : []),
      ...undated.map(
        ({ call }) =>
          `nothing of the load that stopped during the call of ${callWord(call)} is left in ` +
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
 */
export async function earlierLoadOpenOf(
  storeOf: () => EarlierLoadCalls,
  target: string,
  wayOut: (open: readonly StoppedCall[]) => string,
): Promise<RunRefusal | undefined> {
  let store: EarlierLoadCalls;
  try {
    store = storeOf();
  } catch (err: unknown) {
    const unread = err instanceof Error ? err.message : String(err);
    const message = earlierLoadOpenRefusal({ unread }, target) ?? unread;
    return { code: FROZEN_EARLIER_LOAD_OPEN, message };
  }
  const message = earlierLoadOpenRefusal(await earlierLoadsOpen(store), target, wayOut);
  return message === undefined ? undefined : { code: FROZEN_EARLIER_LOAD_OPEN, message };
}

/**
 * The guard of a sas the command reads itself: the repository's above the
 * folder it runs from, or, with no repository there, one that finds no path
 * inside one — there is none for the sas to be in, as the command's own
 * refusal of a sas in the repository reads it (`sasInRepositoryRefusal`).
 * Made with the repository's alone, a sas read outside a checkout was said
 * unread, and the call a load stopped during named nowhere.
 */
export function sasGuardOf(): SasPathGuard {
  try {
    return new SasPathGuard();
  } catch {
    return {
      repoRoot: '',
      isInsideRepo: () => false,
      assertOutsideRepo: (candidate: string) => resolve(candidate),
    };
  }
}

/**
 * The store of the loads of the sas into an org, as the command reads it
 * itself ({@link sasGuardOf}). The command registers the org by the id its
 * Organization record answers with now: what tells a mapping written before
 * a refresh, whose calls left nothing in the org it is now.
 */
export function sasStoreOf(sasDir: string, orgId: string): SasReferenceIdMappingStore {
  return new SasReferenceIdMappingStore(sasDir, {
    orgId,
    guard: sasGuardOf(),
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
export {
  settleLoadCall,
  type LoadCallToSettle,
} from '../src/modules/frozendataset/loadCallSettle.js';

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

/**
 * Settle, at the person's word (`--accept-unread-call <Object>@<date>`), the
 * calls of the loads of the sas into the target whose window no sweep can
 * check: of a load that names no record it created that is still in the org
 * or its recycle bin — taken back whole, its window was no longer dated, and
 * every sweep of it was refused —, or of a load stopped before it named a
 * record, which no removal and no sweep reads. Each marked `by: "accepted"`,
 * nothing deleted. Refused, nothing written (`UNREAD_CALL_READABLE`), while a
 * record the load created is still there to date the window, which
 * `--sweep-list` then looks through; or when that could not be read.
 *
 * @param open - The calls the store names open (`stoppedCalls`).
 * @param createdOf - The records the load of a call created, by object, as its mapping names them.
 * @param badLine - Ends the command on a word that names no call open (exit 2).
 */
export async function acceptLoadCalls(input: {
  accepted: readonly string[];
  open: readonly StoppedCall[];
  /** Undefined for a load the sas no longer records, which settles nothing. */
  createdOf: (
    stopped: StoppedCall,
  ) => ReadonlyArray<{ objectApiName: string; ids: readonly string[] }> | undefined;
  store: Pick<SasReferenceIdMappingStore, 'settleCall'>;
  removal: Pick<RemovalOrg, 'queryDeleted'>;
  target: string;
  /** The removal, as its line names it (`removalLineOf`). */
  removalLine?: string;
  badLine: (why: string) => never;
  now?: () => Date;
}): Promise<AcceptedLoadCalls> {
  const { accepted, open, target } = input;
  const named = accepted.map((word) => ({
    word,
    stopped: open.find((stopped) => namesCall(word, stopped.call)),
  }));
  const unknown = named.filter(({ stopped }) => stopped === undefined).map(({ word }) => word);
  if (unknown.length > 0) {
    input.badLine(
      `${ACCEPT_UNREAD_CALL} ${unknown.join(', ')}: no load of this sas into ${target} stopped ` +
        `during a call so that nothing settled (it names ` +
        `${open.length > 0 ? open.map(({ call }) => callWord(call)).join(', ') : 'none'}).`,
    );
  }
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
    if (!created.some(({ ids }) => ids.length > 0)) continue;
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
              : `${sweepOptionWords('--sweep-list')} looks through it, and it or --sweep ` +
                'settles the call once nothing of it is left there; ' +
                pastTheWindowWords(stopped.call, input.removalLine ?? 'remove')) +
            '. Nothing was deleted.',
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
    const kept = await input.store
      .settleCall(stopped.call, stopped.loadedAt, 'accepted', settledAt)
      .catch(() => false);
    if (kept) settled.push({ objectApiName, rows, at, settled: true, by: 'accepted' });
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
