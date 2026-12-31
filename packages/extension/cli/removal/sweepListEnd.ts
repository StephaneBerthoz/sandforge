/**
 * How the list of a Seed or a Sync run's sweep ends: as the sweep it lists
 * would, the calls of the run no answer came for counted with the records. A
 * list ended on 0 for a call it named, and the sweep of the same line, which
 * left it named too, on 3: a job that read the list's code took it that the
 * sweep would settle everything.
 */
import type { ForgeSweepListing } from '@sandforge/shared';
import type { RemovalOrg } from '../../src/modules/forge/ForgeRunRemoval.js';
import type { SweepParts } from '../../src/modules/forge/ForgeRunSweep.js';
import { takenByRemoval } from '../../src/modules/forge/previewedRemoval.js';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { runCallsNow } from '../../src/modules/sync/unansweredCalls.js';
import { callAfterSweep, type InFlightCall } from '../inFlightCall.js';
import { lessWhatIsInBin } from './deletesInBin.js';
import { callsLeft } from './previewRemoval.js';
import { sweepListLeaves, sweepListStaysLine } from './previewStays.js';

/** What a list of a sweep is judged by, once it is said. */
export interface SweepListed {
  /** The store of the run's file; absent for a run taken back from its summary, which names no call. */
  store: Parameters<typeof callAfterSweep>[0]['store'];
  run: SyncRunKept;
  /** The REST call the run stopped during. */
  call: InFlightCall | undefined;
  listing: ForgeSweepListing;
  /** The sweep the listing was read by, which says what it would leave of the call's object. */
  parts: Pick<SweepParts, 'listing' | 'foreseen'> | undefined;
  clock: Parameters<typeof callAfterSweep>[0]['clock'];
  /** The Bulk API jobs of the run no line of its file answers, once read back. */
  jobs: number;
  /** Reads what the calls of the run that delete or write over did by now. */
  org: Pick<RemovalOrg, 'queryDeleted' | 'serverTime'> & Parameters<typeof runCallsNow>[1];
  /** Whether the org takes no delete, where the sweep would be refused. */
  noDelete: boolean;
  say: (line: string) => void;
}

/** How the list ends, and the call as it leaves it. */
export interface SweepListEnd {
  call: InFlightCall | undefined;
  /** Whether the sweep would leave something, or be refused: the list ends on 3. */
  leaves: boolean;
  /** Its last line, when the sweep would leave something and no other line said why. */
  line?: string;
}

/**
 * Settle the call by what the list found, as a listing does, and tell how the
 * list ends. A call it cannot settle, for it lists what the sweep would take
 * of it, is judged again by what that sweep would leave, the run's records
 * gone with it, and nothing is written for it (`foreseen`).
 */
export async function sweepListEnd(input: SweepListed): Promise<SweepListEnd> {
  const { listing, parts, jobs, noDelete, say, run, org } = input;
  const reading = { store: input.store, run, clock: input.clock, noDelete };
  let markRefused = false;
  const call = await callAfterSweep({
    ...reading,
    call: input.call,
    listing,
    by: 'sweep-list',
    say: (line, why) => {
      markRefused ||= why?.code === 'fileRefused';
      say(line);
    },
  });
  const settledByItsSweep = async (): Promise<boolean> => {
    // The sweep would write the same mark to the same file; where none may run, nothing would.
    if (!parts || markRefused || noDelete) return false;
    const judged = await callAfterSweep({
      ...reading,
      call,
      listing: parts.listing,
      sweep: parts.foreseen(takenByRemoval(run.created, {})),
      foreseen: true,
      by: 'sweep',
      say: () => undefined,
    });
    return judged?.settled === true;
  };
  const named = call !== undefined && call.settled !== true && !(await settledByItsSweep());
  const { deleting, overwriting } = callsLeft(
    run,
    await runCallsNow(run, org, { leaveOpen: true }),
  );
  const running = overwriting.length + (await lessWhatIsInBin(org, deleting)).length > 0;
  const also = [
    ...(named ? ['a call of the run no answer came for would stay named'] : []),
    ...(jobs > 0 ? [`${jobs} Bulk API job(s) of the run no answer came for would stay named`] : []),
    ...(running ? ['the org may still run a call of the run, or have run it'] : []),
  ];
  const line = sweepListStaysLine(listing, also, noDelete);
  return {
    call,
    leaves: sweepListLeaves(listing, also),
    ...(line !== undefined ? { line } : {}),
  };
}
