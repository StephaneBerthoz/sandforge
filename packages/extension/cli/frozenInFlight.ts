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

import type { ForgeSweepListing } from '@sandforge/shared';
import type { StoppedCall } from '../src/modules/frozendataset/SasReferenceIdMappingStore.js';
import { inFlightCallJson, inFlightCallLine, type InFlightCall } from './inFlightCall.js';
import { typedWord } from './invocation.js';
import { sweepOptionWords } from './removal/sweepCli.js';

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
