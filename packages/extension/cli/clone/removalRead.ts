/**
 * The removal of a clone's run, or of one part of it, read and never begun:
 * what its preview counts, and what the list of its sweep is told of what the
 * removal takes with the part it is given.
 *
 * A removal of one part of a run cut and taken up takes what an earlier
 * removal of another part left, most often because records of this one held
 * it. Its preview named those records twice, once as going with it and once as
 * still held by the other part, and ended on 3 for them; `--sweep-list` ended
 * on 3 for them too. The removal that followed took them, and ended a success.
 */
import {
  removeRunRecords,
  type RemovalOrg,
  type RunPartAlongside,
  type RunPartTaken,
  type RunRemovalOutcome,
} from '../../src/modules/forge/ForgeRunRemoval.js';
import type { SweepParts } from '../../src/modules/forge/ForgeRunSweep.js';
import type { EarlierRemovals } from '../../src/modules/forge/cloneRunRemovals.js';
import { takenByRemoval, type LeftOneByOne } from '../../src/modules/forge/previewedRemoval.js';
import { countedByPartsOf } from '../cloneRunParts.js';
import type { RunInParts } from '../removal/sweepCli.js';
import { relationsFilledOption } from './relationsToEmpty.js';

/** What a removal takes of the run, part by part: `partsTaken`'s. */
export interface PartsTaken {
  first: RunPartTaken;
  withParts: ReadonlyArray<{ taken: RunPartTaken }>;
  alongside: readonly RunPartAlongside[];
}

/** What the removal read is given, as the removal itself is. */
export interface RemovalAsked {
  taken: PartsTaken;
  /** The run in its parts, when it was cut and taken up. */
  inParts?: Pick<RunInParts, 'parts'> | undefined;
  /** What the earlier removals of the run left on its records. */
  earlier?: Pick<EarlierRemovals, 'removalStamps' | 'removalSpans'> | undefined;
  /** The user the run wrote as, when it kept it. */
  runUserId?: string | undefined;
  /** What the sweep asked with it takes, once read: it holds no record of the run back. */
  wouldTake?: SweepParts['wouldTake'] | undefined;
  /** The relations it empties again of what the run filled (`relationsFilledOption`). */
  relations?: ReturnType<typeof relationsFilledOption>;
  includeChanged: boolean;
  signal?: AbortSignal;
}

/** Read what the removal would do, before its first write, and do nothing. */
export function readRemoval(org: RemovalOrg, asked: RemovalAsked): Promise<RunRemovalOutcome> {
  const { taken, inParts, earlier, runUserId, wouldTake, signal } = asked;
  const { first, withParts, alongside } = taken;
  return removeRunRecords(org, first.plan, {
    ...first.span,
    ...(earlier
      ? { removalStamps: earlier.removalStamps, removalSpans: earlier.removalSpans }
      : {}),
    ...(first.laterParts ? { laterParts: first.laterParts } : {}),
    ...(first.ofPart ? { ofPart: first.ofPart } : {}),
    ...(withParts.length > 0 ? { withParts: withParts.map((part) => part.taken) } : {}),
    ...countedByPartsOf(inParts),
    // The run's other parts, as the removal hands them over: the
    // opportunity whose quote a part synced may be another's, and the
    // lines the platform copied onto that quote are counted then, as the
    // removal takes them. Live, the resume's preview had none, and its
    // removal deleted them.
    ...(alongside.length > 0 ? { otherParts: [...alongside] } : {}),
    // The user the run wrote as, as the removal is given it: what it
    // takes beside the run's records — the sets the target's duplicate
    // rules made of them — is said as the removal would take it.
    ...(runUserId ? { runUserId } : {}),
    ...(wouldTake ? { automationMade: wouldTake } : {}),
    ...asked.relations,
    includeChanged: asked.includeChanged,
    previewOnly: true,
    previewHeld: true,
    sayTakenUnderKept: true,
    readWhoChanged: true,
    ...(signal ? { signal } : {}),
  });
}

/**
 * Whether the removal read takes the record of the run of a key, the first
 * fifteen characters of its id: those of the part it is given, those it takes
 * up of the parts an earlier removal left some of, and those of another part
 * that go along with one of its own; not one it would keep, nor one it found
 * nowhere or could not read.
 *
 * @param created - Every record the part it is given created: those an earlier
 *   removal took are gone.
 */
export function goesByRemovalRead(
  { withParts }: Pick<PartsTaken, 'withParts'>,
  created: PartsTaken['first']['plan'],
  outcome: Pick<RunRemovalOutcome, 'undeletable' | 'otherPartsTook'> & LeftOneByOne,
): (key: string) => boolean {
  const plans = [...created, ...withParts.flatMap(({ taken }) => taken.plan)];
  const takes = takenByRemoval(plans, outcome);
  const along = new Set((outcome.otherPartsTook ?? []).flat());
  return (key) => takes(key) || along.has(key);
}
