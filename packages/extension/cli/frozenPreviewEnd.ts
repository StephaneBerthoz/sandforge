import type {
  ForgeSweepListing,
  FrozenReloadSweepListing,
  FrozenRemovalPreview,
} from '@sandforge/shared';
import { previewedRemovalStatus } from '../src/modules/forge/previewedRemoval.js';
import { loadRemovalStatus } from '../src/modules/frozendataset/loadCallSettle.js';
import { DONE_EXIT, PARTIAL_EXIT } from './exitCodes.js';
import { callsStillOpen, type LoadCalls } from './frozenInFlight.js';
import { previewStaysLine, sweepListLeaves, sweepListStaysLine } from './removal/previewStays.js';

/** A message the handler posted. */
interface Posted {
  type?: unknown;
  payload?: Record<string, unknown>;
}

/** The code a step ends on, and what its last line says when it is not a success. */
export interface PreviewEnd {
  exit: number;
  line?: string;
}

const lastOf = (posted: readonly Posted[], type: string): Record<string, unknown> | undefined =>
  posted.filter((message) => message.type === type).at(-1)?.payload;

/** The lists of the sweeps asked with a removal: the load's, then each other load's it sweeps with it. */
export function listedSweeps(posted: readonly Posted[]): ForgeSweepListing[] {
  const listed = lastOf(posted, 'frozen:remove:sweep:response') as
    | { listing?: ForgeSweepListing; otherLoads?: FrozenReloadSweepListing[] }
    | undefined;
  return [
    ...(listed?.listing ? [listed.listing] : []),
    ...(listed?.otherLoads ?? []).map(({ listing }) => listing),
  ];
}

/**
 * Whether a call no answer came for stays named after the removal previewed.
 * A Bulk API job is left out: a removal reads it back by its id before it
 * plans, and takes what it created; a preview reads none.
 */
const staysNamed = ({ call }: { call: { job?: string } }): boolean => call.job === undefined;

/**
 * Whether a removal, or a sweep, that finds nothing to take would leave a call
 * of the loads into the target named, or could not read whether it does.
 * Exported so it can be tested.
 */
export function previewLeavesCalls(calls: LoadCalls | undefined): boolean {
  if (calls === undefined) return false;
  return calls.unread !== undefined || callsStillOpen(calls).some(staysNamed);
}

/**
 * How `remove --preview` ends: as the removal it reads would
 * (`loadRemovalStatus`), what it would leave of the load's records, of its
 * sweeps and of a call no answer came for counted, and what it leaves said.
 * Exported so it can be tested.
 *
 * @param of - What wrote the records: a load, a replay.
 * @param running - Whether the org may still be running a call of one of the loads into the target.
 */
export function frozenPreviewEnd(
  posted: readonly Posted[],
  { of, running = false }: { of: string; running?: boolean },
): PreviewEnd {
  const preview = lastOf(posted, 'frozen:remove:preview:response')?.preview as
    | FrozenRemovalPreview
    | undefined;
  if (!preview) return { exit: DONE_EXIT };
  const listed = listedSweeps(posted).map(({ wouldEnd }) => wouldEnd);
  // The load's own sweep, first of them, is said by its preview, which knows what the removal keeps.
  if (preview.sweepEnd) listed.splice(0, 1, preview.sweepEnd);
  const sweeps = listed.flatMap((wouldEnd) => (wouldEnd ? [wouldEnd] : []));
  // A sweep settles the call its load stopped during, or leaves it named: the
  // preview says which, and that a removal without one leaves it.
  const leaves = preview.leavesCallOpen === true;
  const read = loadRemovalStatus(previewedRemovalStatus(preview.objects), sweeps, undefined);
  const status = read === 'success' && (running || leaves) ? 'partial' : read;
  const call = leaves
    ? [`a call of the ${of} no answer came for would stay named`]
    : running
      ? [`the org may still be running a call of a ${of} into the target`]
      : [];
  const line = previewStaysLine(
    status,
    {
      objects: preview.objects,
      sweep: sweeps.find((one) => one.status !== 'success'),
      also: call,
    },
    of,
  );
  return {
    exit: status === 'success' ? DONE_EXIT : PARTIAL_EXIT,
    ...(line !== undefined ? { line } : {}),
  };
}

/**
 * How `remove --sweep-list` ends: as the sweeps it lists would, a call of the
 * load no answer came for that its own would leave named counted with what
 * they would keep. Ended on 0 for such a call, the sweep of the same line
 * ended on 3. Exported so it can be tested.
 *
 * @param of - What wrote the records: a load, a replay.
 * @param running - Whether the org may still be running a call of one of the loads into the target.
 */
export function frozenSweepListEnd(
  posted: readonly Posted[],
  { of, running = false }: { of: string; running?: boolean },
): PreviewEnd {
  const listings = listedSweeps(posted);
  const leaves = lastOf(posted, 'frozen:remove:sweep:response')?.leavesCallOpen === true;
  const call = leaves
    ? [`a call of the ${of} no answer came for would stay named`]
    : running
      ? [`the org may still be running a call of a ${of} into the target`]
      : [];
  // The load's own sweep is the first of them, and the calls are the load's.
  const line = listings
    .map((listing, at) => sweepListStaysLine(listing, at === 0 ? call : []))
    .find((said) => said !== undefined);
  return {
    exit: listings.some((listing, at) => sweepListLeaves(listing, at === 0 ? call : []))
      ? PARTIAL_EXIT
      : DONE_EXIT,
    ...(line !== undefined ? { line } : {}),
  };
}
