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

/** The calls a removal of a load names, read from the sas. */
export interface LoadCalls {
  /** The call the load the step reads stopped during. */
  own?: InFlightCall;
  /** Of loads stopped during a call before they named a record they created, the newest first. */
  unnamed: StoppedCall[];
  /** Why the journals of the sas could not be read, when they could not. */
  unread?: string;
}

/**
 * The calls the loads into the target had under way when they stopped: the
 * one of the load `loadedAt` names, and those of loads that named no record.
 *
 * @param loadedAt - The load the step reads (`FrozenLoadRecordsInfo.loadedAt`);
 *   undefined when none is recorded.
 */
export async function loadCallsOf(
  store: { stoppedCalls(): Promise<StoppedCall[]> },
  loadedAt: string | undefined,
): Promise<LoadCalls> {
  let calls: StoppedCall[];
  try {
    calls = await store.stoppedCalls();
  } catch (err: unknown) {
    return { unnamed: [], unread: err instanceof Error ? err.message : String(err) };
  }
  const own = calls.find((stopped) => loadedAt !== undefined && stopped.loadedAt === loadedAt);
  return {
    ...(own ? { own: { ...own.call } } : {}),
    unnamed: calls.filter((stopped) => stopped.loadedAt === undefined),
  };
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
 * The lines that name the calls: the load's own as Seed and Sync name theirs;
 * with the listing of `--sweep-list`, whether it looked at the call's object;
 * each call of a load that named no record, with where to look.
 *
 * @param run - What the command calls a load: `load`, or a replay's word.
 */
export function loadCallLines(
  calls: LoadCalls,
  target: string,
  run: string,
  listing?: ForgeSweepListing,
): string[] {
  const lines: string[] = [];
  const own = calls.own;
  if (own) {
    lines.push(inFlightCallLine(own, target, sweepOptionWords('--sweep-list')));
    if (listing && listing.refusal === undefined && !looksAt(listing, own.objectApiName)) {
      lines.push(
        `  the sweep does not look at ${own.objectApiName}: what the call left there is to ` +
          `look for by hand, among the ${own.objectApiName} records the ${run}'s user created ` +
          `from ${own.at}`,
      );
    }
  }
  for (const { call, journal } of calls.unnamed) {
    lines.push(
      `  a ${run} stopped during a call of ${call.rows} ${call.objectApiName} row(s), sent at ` +
        `${call.at}, before it named a record it created: those ${target} took are named ` +
        'nowhere, and stay; no removal or sweep reads them',
      `    look for them in ${target} among the ${call.objectApiName} records the ${run}'s user ` +
        `created from then; once dealt with, delete ${typedWord(journal)}, and no removal names ` +
        'the call again',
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
 * The call under `inFlightCall`, for the step's `--json`: the load's own; of
 * a step that reads no load, the newest call of a load that named no record.
 */
export function loadCallJson(
  calls: LoadCalls,
  readsALoad: boolean,
): { inFlightCall?: InFlightCall } {
  return inFlightCallJson(calls.own ?? (readsALoad ? undefined : calls.unnamed[0]?.call));
}
