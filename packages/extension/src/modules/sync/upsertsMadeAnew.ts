/**
 * The upserts of a run that no line of its file answers, each row of which
 * went to a record the file names (`UpsertsSent`), looked for in the org
 * before the run is taken back.
 *
 * An upsert finds its record by a key, not by the Id the file names: that
 * record deleted between the run's read and its call, the org made another
 * under the same key, whose Id came with the answer that was lost. Taken for
 * one that created nothing, the call left that record in the org, in no file,
 * and the removal ended in success. So each record named is looked for: all of
 * them there, the call created nothing, and the run's file takes the mark that
 * settles it; one gone, the call is named as any other no answer came for,
 * until a sweep, its listing or the person's word settles it.
 */

import { callLeftMs } from '../../core/common/callStillRunning.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { readRecordsById } from '../dataops/RecordRemoval.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { aheadAt } from './clockReadings.js';
import type {
  SyncRunCall,
  SyncRunCreations,
  SyncRunKept,
  UpsertNamed,
} from './SyncRunCreations.js';

/** What the check of a run's upserts is given. */
export interface UpsertsLookedFor {
  run: SyncRunKept;
  /** The org the run wrote to. */
  org: Pick<RemovalOrg, 'query' | 'serverTime'>;
  /** The store that marks the run's file; absent for a preview, which writes nothing. */
  store?: Pick<SyncRunCreations, 'keepUpsertLookedFor'>;
  /** Told why a call is named, when the org could not be asked about its records. */
  say?: (line: string) => void;
  now?: () => Date;
}

/** The run, `call` named again among those no answer came for. */
function withCallOpen(run: SyncRunKept, call: UpsertNamed, gone?: number): SyncRunKept {
  const { objectApiName, rows, at, upsert } = call;
  const open: SyncRunCall = {
    objectApiName,
    rows,
    at,
    ...(upsert ? { upsert } : {}),
    ...(gone !== undefined ? { gone } : {}),
  };
  return call.broke
    ? { ...run, brokenCalls: [...(run.brokenCalls ?? []), open] }
    : { ...run, inFlight: open };
}

/**
 * {@link withUpsertsLookedFor} where the org could not be reached at all:
 * every one of those upserts is named, none of its records having been looked
 * for.
 */
export function withUpsertsNamed(run: SyncRunKept): SyncRunKept {
  const { upsertsNamed = [], ...rest } = run;
  return upsertsNamed.reduce<SyncRunKept>((kept, call) => withCallOpen(kept, call), rest);
}

/**
 * The run as its upserts leave it once their records are looked for: each one
 * a record of which is gone among the calls no answer came for, with how many
 * are ({@link SyncRunKept.brokenCalls}, {@link SyncRunKept.inFlight}); so is
 * one whose records could not be read, or that the org may still be running,
 * for this time alone. The others are named no more. The run itself when it
 * has none: nothing is asked of the org.
 */
export async function withUpsertsLookedFor(input: UpsertsLookedFor): Promise<SyncRunKept> {
  const { org, store, say } = input;
  const { upsertsNamed = [], ...rest } = input.run;
  let run: SyncRunKept = rest;
  for (const call of upsertsNamed) {
    const { objectApiName, at, ids } = call;
    let gone: number;
    try {
      // By the org's own clock: this machine's, a few minutes ahead of it,
      // looked for the records of a call the org had yet to run.
      const orgNow = Date.parse(await org.serverTime());
      if (callLeftMs(Date.parse(at) + (aheadAt(run.clock, at) ?? 0), orgNow) > 0) {
        run = withCallOpen(run, call);
        continue;
      }
      const there = new Set(
        (await readRecordsById(org, objectApiName, [], ids)).map(({ Id }) =>
          String(Id).slice(0, 15),
        ),
      );
      gone = ids.filter((id) => !there.has(id.slice(0, 15))).length;
    } catch (err: unknown) {
      say?.(
        `  whether the ${ids.length} ${objectApiName} record(s) a call of the run wrote over ` +
          `are still in the org could not be read (${extractErrorMessage(err)}): the call is ` +
          'named until it can, run the same command again',
      );
      run = withCallOpen(run, call);
      continue;
    }
    if (gone > 0) run = withCallOpen(run, call, gone);
    // Unkept, it is looked for again by the next removal.
    const readAt = (input.now?.() ?? new Date()).toISOString();
    await store?.keepUpsertLookedFor(run.runId, call, gone, readAt).catch(() => false);
  }
  return run;
}
