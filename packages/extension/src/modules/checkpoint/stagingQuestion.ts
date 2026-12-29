/**
 * What Production Guard asks before a rewind, or its undo, of a sandbox marked
 * Staging: the question it puts before every other write there — any delete,
 * and more than 10,000 records at once.
 *
 * A rewind asked none. It deletes what was created since its checkpoint, and
 * its typed alias says which org, never that this one holds real data: a full
 * copy was rewound as a scratch org is. The panel puts the guard's own
 * question; the command line, which has no such window, says it in the
 * question it asks, or refuses with `--yes` until `--accept-staging` answers
 * it. The rule is the guard's, asked here by both. The other commands that
 * delete in an org ask it the same way (`cli/stagingGate.ts`): the words, the
 * code and the flag are these.
 */

import type { CheckpointRefusal, RewindDiff } from '@sandforge/shared';
import {
  ProductionGuard,
  RECORDS_ALSO_GIVEN_BACK,
  UNCOUNTED_REWIND,
  type OperationRequest,
} from '../../core/precheck/ProductionGuard.js';
import type { RUN_CANCELLED } from '../forge/forgeAudit.js';
import { deletedOutsideOf } from './relationsOutside.js';
import { objectsWrittenBy, previewTotals } from './rewindBounds.js';
import type { UndoCounts } from './undoCounts.js';

/** How many objects a question names: a checkpoint of everything writes to dozens. */
const OBJECTS_NAMED = 8;

/** What a rewind or an undo is about to write, at most. */
export interface ActWrites {
  /** The records it sends to the recycle bin. */
  deletes: number;
  /** Those it gives back, brings back or makes again. */
  others: number;
  /** Whether some of {@link others} are not in the org yet. */
  adds: boolean;
  /** The objects it deletes records of. */
  deletedObjects: readonly string[];
  /** Every object it writes to. */
  objects: readonly string[];
}

/** What a rewind writes, as its preview counted it. */
export function rewindWrites(
  diff: Pick<RewindDiff, 'objects'> & Partial<Pick<RewindDiff, 'files' | 'undoCannot'>>,
): ActWrites {
  const { toDelete, toGiveBack, toBringBack, toRecreate } = previewTotals(diff);
  const outside = deletedOutsideOf(diff);
  return {
    deletes: outside.reduce((total, { count }) => total + count, toDelete),
    others: toGiveBack + toBringBack + toRecreate,
    adds: toBringBack + toRecreate > 0,
    deletedObjects: [
      ...outside.map(({ objectApiName }) => objectApiName),
      ...diff.objects
        .filter((object) => previewTotals({ objects: [object] }).toDelete > 0)
        .map(({ objectApiName }) => objectApiName),
    ],
    objects: objectsWrittenBy(diff),
  };
}

/** What an undo writes, as its rewind's journal counts it; none when it could not be read. */
export function undoWrites(counts: UndoCounts | undefined): ActWrites | undefined {
  if (counts === undefined) return undefined;
  return {
    deletes: counts.remove + counts.along,
    others: counts.bringBack + (counts.bringBackAlong ?? 0) + counts.giveBack,
    adds: counts.bringBack > 0,
    deletedObjects: counts.objects?.removed ?? [],
    objects: counts.objects?.written ?? [],
  };
}

/**
 * What the guard is asked of a rewind or an undo of the org `orgId`, a
 * sandbox marked Staging: a delete when it deletes anything, or when what it
 * writes was not counted, since it may.
 */
export function stagingRequest(orgId: string, writes: ActWrites | undefined): OperationRequest {
  const base = { orgId, orgTier: 'staging', module: 'checkpoint' } as const;
  if (writes === undefined) {
    return { ...base, operation: 'delete', objectName: UNCOUNTED_REWIND, recordCount: 'unknown' };
  }
  const named = (objects: readonly string[]): string =>
    objects.length > OBJECTS_NAMED
      ? `${objects.slice(0, OBJECTS_NAMED).join(', ')}, …`
      : objects.join(', ');
  if (writes.deletes === 0) {
    return {
      ...base,
      operation: writes.adds ? 'upsert' : 'update',
      objectName: named(writes.objects),
      recordCount: { atMost: writes.others },
    };
  }
  return {
    ...base,
    operation: 'delete',
    objectName: named(writes.deletedObjects),
    recordCount: { atMost: writes.deletes },
    ...(writes.others > 0 ? { alsoWrites: RECORDS_ALSO_GIVEN_BACK } : {}),
  };
}

/** Whether a rewind or an undo that writes `writes` is asked about on a sandbox marked Staging. */
export function asksOnStaging(writes: ActWrites | undefined): boolean {
  return new ProductionGuard().check(stagingRequest('', writes)).requiresConfirmation;
}

/** Whether a deployment of metadata is asked about there: the guard asks of any, whatever it holds. */
export function deploymentAsksOnStaging(): boolean {
  return new ProductionGuard().check({
    orgId: '',
    orgTier: 'staging',
    module: 'compare',
    operation: 'deploy',
    objectName: '',
    recordCount: 'unknown',
  }).requiresConfirmation;
}

/** What the command line's question says first, before a rewind or an undo it asks about. */
export function stagingWords(orgName: string): string {
  return `${orgName} is a sandbox marked Staging, which may hold real data.`;
}

/** An act the command line refuses in a sandbox marked Staging until it is answered for. */
interface AskedAct {
  /** What SandForge asks before. */
  before: string;
  /** The act, as its refusal names it. */
  refused: string;
  /** What the flag lets it do. */
  toGoOn: string;
  /** What the refusal leaves undone, when it is not the writing of records. */
  undone?: string;
}

const ASKED_ACTS = {
  rewind: {
    before: 'a rewind deletes records there, or writes more than 10,000',
    refused: 'Rewind',
    toGoOn: 'rewind',
  },
  undo: {
    before: 'the undo of a rewind deletes records there, or writes more than 10,000',
    refused: 'Undo',
    toGoOn: 'undo the rewind',
  },
  emptying: {
    before: 'an emptying deletes records there',
    refused: 'Emptying',
    toGoOn: 'empty the objects picked',
  },
  removal: {
    before: 'a removal deletes records there, or gives back more than 10,000',
    refused: 'Removal',
    toGoOn: 'remove what the run created',
  },
  cleanup: {
    before: 'a cleanup deletes records there',
    refused: 'Cleanup',
    toGoOn: 'delete the records it finds',
  },
  accesses: {
    before: 'accesses are taken back from users there, or more than 10,000 records written',
    refused: 'Run',
    toGoOn: 'go on',
  },
  replay: {
    before: 'a replay writes there',
    refused: 'Replay',
    toGoOn: 'replay it',
  },
  masking: {
    before: 'a masking writes over more than 10,000 records there',
    refused: 'Masking',
    toGoOn: 'mask them',
  },
  restore: {
    before: 'a restore writes over more than 10,000 records there',
    refused: 'Restore',
    toGoOn: 'put them back',
  },
  apply: {
    before:
      'an apply deletes records there, replays a checkpoint, takes accesses back or writes more ' +
      'than 10,000 records',
    refused: 'Apply',
    toGoOn: 'apply it',
  },
  destroy: {
    before: 'a destroy deletes records there, or takes accesses back',
    refused: 'Destroy',
    toGoOn: 'take the environment back',
  },
  sync: {
    before: 'a sync deletes records there, or writes more than 10,000',
    refused: 'Sync',
    toGoOn: 'run it',
  },
  seed: {
    before: 'a seed writes more than 10,000 records there',
    refused: 'Seed',
    toGoOn: 'run it',
  },
  clone: {
    before: 'a clone writes more than 10,000 records there',
    refused: 'Clone',
    toGoOn: 'run it',
  },
  autopilot: {
    before: 'an Autopilot run writes more than 10,000 records there',
    refused: 'Run',
    toGoOn: 'run it',
  },
  deployment: {
    before: 'metadata is deployed there',
    refused: 'Deployment',
    toGoOn: 'deploy it',
    undone: 'Nothing was deployed.',
  },
} as const satisfies Record<string, AskedAct>;

/**
 * Why the command line stops a write there: nobody answered the question, the
 * answer was no, or the command was stopped while the question waited.
 */
export type StagingStopCode = 'STAGING_UNCONFIRMED' | 'DECLINED' | typeof RUN_CANCELLED;

/** The acts {@link stagingRefusal} words. */
export type StagingAct = keyof typeof ASKED_ACTS;

/** That an org is a sandbox marked Staging, and what SandForge asks before there. */
export function stagingAsks(orgName: string, act: StagingAct): string {
  return `${stagingWords(orgName)} SandForge asks before ${ASKED_ACTS[act].before}`;
}

/**
 * The refusal of an act in a sandbox marked Staging that nobody answered the
 * guard's question of, as the command line lifts it.
 */
export function stagingRefusal(
  orgName: string,
  act: StagingAct,
): CheckpointRefusal & { code: 'STAGING_UNCONFIRMED' } {
  const { refused, toGoOn, undone = 'No record was written.' }: AskedAct = ASKED_ACTS[act];
  return {
    code: 'STAGING_UNCONFIRMED',
    message:
      `${stagingAsks(orgName, act)}. ${refused} refused; give ` +
      `--accept-staging to ${toGoOn} all the same. ${undone}`,
  };
}
