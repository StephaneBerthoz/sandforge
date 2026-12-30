/**
 * The REST call a Seed or a Sync run stopped during, as the page's removal
 * settles it and says it: once the removal's sweep looked through the call's
 * window and left nothing of it there (`callAfterSweep`), as the command
 * line's sweep settles it, or still named with why. Kept for both pages: the
 * Seed page's removal named nothing of the call and said `success` while its
 * records could still be in the org.
 */

import type {
  CallStaysWhy,
  CallUnchecked,
  ForgeSweepListing,
  ForgeSweepResult,
  RunRemovalCall,
  RunRemovalRefusalFacts,
  SweepSettledCall,
} from '@sandforge/shared';
import {
  callAfterSweep,
  callsAcceptedSaid,
  restCallUnderWay,
  type InFlightCall,
  type OptionWords,
  type OrgClock,
} from '../../modules/sync/inFlightCall.js';
import { jobsNotRead, refusedWhileItsJobRuns } from '../../modules/sync/removalLeftOpen.js';
import type { SyncRunCreations, SyncRunKept } from '../../modules/sync/SyncRunCreations.js';

/**
 * A call that broke once it was out, as the page is told it: the run did not
 * stop during it, and of a run that ended, "the call the run stopped during"
 * was false.
 */
export function brokeOf(call: Pick<InFlightCall, 'broke'>): { broke?: true } {
  return call.broke ? { broke: true } : {};
}

/**
 * Of an upsert whose every row went to a record the run's file names, how
 * many of those are gone (`InFlightCall.gone`): what the card names it by.
 */
export function goneOf(call: Pick<InFlightCall, 'gone'>): { gone?: number } {
  return call.gone !== undefined ? { gone: call.gone } : {};
}

/** A call as a line of the panel names it: the one the run stopped during, or one that broke. */
export function callNamedWords(
  call: Pick<InFlightCall, 'objectApiName' | 'rows' | 'broke' | 'gone'>,
  the: 'The' | 'the' = 'the',
): string {
  // "it stopped during" read with no run before it once the log line no
  // longer began with the run: the run is named.
  const how = call.broke ? 'that broke once it was out' : 'the run stopped during';
  const gone =
    call.gone !== undefined
      ? `, ${call.gone} of the records it wrote over gone since, which the org may have made anew,`
      : '';
  return `${the} call of ${call.rows} ${call.objectApiName} row(s) ${how}${gone}`;
}

/**
 * Why a run whose file names nothing a removal takes is refused one: a Bulk
 * API job of it still writes, what it created went already, or it created
 * nothing — with the call it stopped during, that a sweep settles, the jobs
 * the org did not answer for, and the calls settled at the person's word,
 * which may have written. In English for the log, and by what it names for
 * the page.
 *
 * @param states - What the org said of the Bulk API jobs of the run no line
 *   of its file answers, by their id.
 */
export function nothingLeftRefusal(
  run: SyncRunKept,
  states: ReadonlyMap<string, string>,
): { code: string; message: string; facts: RunRemovalRefusalFacts } {
  const jobs = run.jobs ?? [];
  const jobRuns = refusedWhileItsJobRuns(jobs, states);
  if (jobRuns) return jobRuns;
  const call = restCallUnderWay(run);
  const unread = jobsNotRead(jobs, states);
  // Said removed and no more, the call it stopped during read as taken too.
  const stays =
    (call
      ? ` ${callNamedWords(call, 'The')} stays named: run the removal again with ` +
        'the sweep ticked, which settles the call once it finds nothing of it left.'
      : '') + unread.words;
  const facts: RunRemovalRefusalFacts = {
    ...(call
      ? {
          call: {
            objectApiName: call.objectApiName,
            rows: call.rows,
            ...brokeOf(call),
            ...goneOf(call),
          },
        }
      : {}),
    ...unread.facts,
  };
  const { undo, restoredAt, undeletedAt } = run.removal ?? {};
  const removedAt = undo?.removedAt ?? restoredAt ?? undeletedAt;
  if (removedAt !== undefined) {
    return {
      code: 'ALREADY_REMOVED',
      message: `What this run created was deleted already, on ${removedAt}.${stays}`,
      facts: { removedAt, ...facts },
    };
  }
  // A call settled at the person's word may have written: said, as the
  // command line's removal says it (`nothingToRemoveLines`).
  const accepted = callsAcceptedSaid(run);
  return {
    code: 'NOTHING_TO_REMOVE',
    message: `${accepted || jobs.length > 0 ? "This run's file names nothing it created to delete." : 'This run created nothing to delete.'}${accepted}${stays}`,
    facts: { ...(run.callsAccepted?.length ? { accepted: run.callsAccepted } : {}), ...facts },
  };
}

/**
 * The options of a sweep, as the line the card shows of a call left named
 * names them: the sweep of the removal's confirmation and its boxes, by what
 * they do, never the command line's flags, which the page does not take, nor
 * a label of the page in English, which another language does not show.
 */
export const PANEL_OPTION_WORDS: OptionWords = (option) =>
  ({
    '--sweep': "the removal's sweep",
    '--sweep-late': "the removal's sweep with its box for what came late ticked",
    '--sweep-untied': "the removal's sweep with its box for what is tied to nothing ticked",
    '--sweep-list': "the sweep's list in the removal's confirmation",
  })[option] ?? option;

/**
 * Of a call no sweep settles (`InFlightCall.unchecked`), what the card names
 * the command that settles it by: its date, and the run's file.
 */
export function uncheckedOf(
  call: InFlightCall,
  runFile: string | undefined,
): { unchecked?: { at: string; runFile: string; why: CallUnchecked } } {
  return call.unchecked && runFile !== undefined
    ? { unchecked: { at: call.at, runFile, why: call.unchecked } }
    : {};
}

/**
 * The call as the list of a sweep left it, for the confirmation: settled, or
 * named still with what the page says of it. A list that could not read what
 * the call left says so (`why`): silent, it read as nothing left.
 *
 * @param why - Why the call stays named, as `callAfterSweep` said it.
 */
export function listedCallOf(
  call: InFlightCall,
  why: CallStaysWhy | undefined,
  runFile: string | undefined,
): SweepSettledCall {
  return {
    objectApiName: call.objectApiName,
    rows: call.rows,
    settled: call.settled === true,
    ...brokeOf(call),
    ...goneOf(call),
    ...uncheckedOf(call, runFile),
    ...(call.retryAt !== undefined ? { retryAt: call.retryAt } : {}),
    ...(!call.settled && why?.code === 'unread' ? { why } : {}),
  };
}

/**
 * The run's file, with a refusal of Production Guard: no removal deletes in
 * that org, and its lines give the Ids of what the run created, to delete it
 * in the org itself.
 */
export function idsGivenBy(
  refusal: { code: string },
  run: Pick<SyncRunKept, 'runId'>,
  store: Pick<SyncRunCreations, 'pathOf'> | undefined,
): { runFile?: string } {
  return refusal.code === 'GUARD_BLOCKED' && store ? { runFile: store.pathOf(run.runId) } : {};
}

/**
 * What the removal made of the call the run stopped during: settled by its
 * sweep, or still named with the line that says why; `unswept` when no sweep
 * looked through its window. Undefined of a run that stopped during none.
 *
 * @param sweeping - The sweep asked with the removal, once settled; absent
 *   when none was asked.
 * @param log - Where each line about the call goes, under the removal's name.
 */
export async function callOfRemoval(input: {
  store: Pick<SyncRunCreations, 'settleInFlight'> | undefined;
  run: SyncRunKept;
  call: InFlightCall | undefined;
  sweeping: { listing: ForgeSweepListing | undefined } | undefined;
  swept: ForgeSweepResult | undefined;
  clock: OrgClock;
  runFile: string | undefined;
  log: (line: string) => void;
}): Promise<RunRemovalCall | undefined> {
  const { call, sweeping, run } = input;
  if (!call) return undefined;
  if (!sweeping) {
    // No sweep looked through the call's window: it stays named. Said
    // `success` with nothing of the call, the card offered nothing more.
    input.log(
      `${callNamedWords(call)}, and no sweep looked through its window: it stays named ` +
        'until a removal with the sweep finds nothing of it left',
    );
    return {
      objectApiName: call.objectApiName,
      rows: call.rows,
      settled: false,
      said: '',
      unswept: true,
      ...brokeOf(call),
      ...goneOf(call),
    };
  }
  let said = '';
  let stays: CallStaysWhy | undefined;
  const after = await callAfterSweep({
    store: input.store,
    run,
    call,
    listing: sweeping.listing,
    sweep: input.swept,
    clock: input.clock,
    // The card shows the line: what takes what is left, as this page asks it.
    optionWords: PANEL_OPTION_WORDS,
    by: 'sweep',
    say: (line, why) => {
      // Of a run with more than one call, the line of the one left named.
      if (stays === undefined) {
        said = line.trim();
        stays = why;
      }
      input.log(line.trim());
    },
  });
  // The first call left named, or the call once all are settled.
  const named = after ?? call;
  return {
    ...uncheckedOf(named, input.runFile),
    objectApiName: named.objectApiName,
    rows: named.rows,
    settled: after?.settled === true,
    said,
    ...(stays ? { why: stays } : {}),
    ...brokeOf(named),
    ...goneOf(named),
  };
}
