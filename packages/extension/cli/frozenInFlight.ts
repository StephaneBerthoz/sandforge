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
import { ACCEPT_UNREAD_CALL } from '../src/modules/sync/inFlightCall.js';
import { inFlightCallJson, inFlightCallLine, type InFlightCall } from './inFlightCall.js';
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
  /** Of loads stopped during a call before they named a record they created, the newest first. */
  unnamed: StoppedCall[];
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
  return {
    ...(own
      ? {
          own: {
            ...own.call,
            ...(own.removedAt !== undefined ? { removedAt: own.removedAt } : {}),
          },
        }
      : {}),
    unnamed: calls.filter((stopped) => stopped.loadedAt === undefined),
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
function removedLoadCallLine(call: InFlightCall, removedAt: string, run: string): string {
  return (
    `  the ${run} stopped during a call of ${call.rows} ${call.objectApiName} row(s), whose ` +
    `records no file names; a removal of it ran on ${removedAt}, and what it took of them is ` +
    `not recorded: ${sweepOptionWords('--sweep-list')} shows what is left of what the ` +
    `${run}'s user created in its window`
  );
}

/**
 * What a sweep's listing covers of the call, said as it is. The window of a
 * Frozen load is dated by the records its journal names, and ends a minute
 * past the last of them; the call does not move it. Held to reach a minute
 * past the call, as Seed's and Sync's windows do, a listing that showed the
 * call's 150 contacts said it did not cover the call.
 */
function coverLines(listed: CallListing, call: OwnCall, run: string): string[] {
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
  if (own) {
    lines.push(
      own.removedAt === undefined
        ? inFlightCallLine(own, target, sweepOptionWords('--sweep-list'))
        : removedLoadCallLine(own, own.removedAt, run),
    );
    if (listed && listed.listing.refusal === undefined) {
      lines.push(...coverLines(listed, own, run));
    }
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
): { inFlightCall?: InFlightCall; unrecordedCalls?: InFlightCall[] } {
  return {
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
 * The way out of the calls earlier loads stopped during, as the command line
 * words it: the removal of the load, by its line, listing what the load's user
 * created in its window, then taking it, which settles the call once nothing
 * of it is left there; or, when nothing of the load is left in the org to date
 * that window, the word that settles it.
 *
 * @param line - The command's own removal; undefined for a replay, which
 *   names its removal by its option (`remove`).
 */
export function earlierLoadWayOut(line: RemovalLine | undefined, remove: string): string {
  const removal =
    line !== undefined
      ? `${commandOf('frozen')} remove --config ${typedWord(line.configPath)}` +
        (line.sasDir !== undefined ? ` --sas-dir ${typedWord(line.sasDir)}` : '') +
        ` --target ${typedWord(line.target)}`
      : `the removal (${remove})`;
  return (
    `run ${removal} --sweep-list: it lists what that load's user created in its window; then ` +
    "with --sweep it takes it, and the call is settled once nothing of it is left in the call's " +
    `window. When nothing of that load is left in ${line?.target ?? 'the target'} to date the ` +
    `window, the line of its call names the ${ACCEPT_UNREAD_CALL} that settles it at your word`
  );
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
  wayOut: string,
): Promise<RunRefusal | undefined> {
  let store: EarlierLoadCalls;
  try {
    store = storeOf();
  } catch (err: unknown) {
    const unread = err instanceof Error ? err.message : String(err);
    const message = earlierLoadOpenRefusal({ unread }, target) ?? unread;
    return { code: FROZEN_EARLIER_LOAD_OPEN, message };
  }
  const message = earlierLoadOpenRefusal(await earlierLoadsOpen(store), target, () => wayOut);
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

/** The store of the loads of the sas into an org, as the command reads it itself ({@link sasGuardOf}). */
export function sasStoreOf(sasDir: string, orgId: string): SasReferenceIdMappingStore {
  return new SasReferenceIdMappingStore(sasDir, { orgId, guard: sasGuardOf() });
}
