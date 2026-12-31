/**
 * What each Autopilot run created in its target, kept on this machine as the
 * run writes it, in a Sync run's file under a folder of its own: each call
 * named before it goes, then the ids it answered with, and who the run writes
 * as. Ids and dates alone, never a value of a record: of the rows of a call
 * that is out, prints beside the file (`core/common/callPrints.ts`), which
 * know the records of a call no answer came for.
 *
 * A run kept only how many records it created: started again between the same
 * orgs, it made a second copy of each, and neither its dry run nor its result
 * had a word on the first. The file says so to the run after it, and
 * `sandforge sync --remove` deletes the run's records from it.
 */

import path from 'node:path';
import type {
  EarlierCopies,
  EarlierRunsUnread,
  ForgeLastModified,
  RunCheckpointTaken,
} from '@sandforge/shared';
import {
  earlierCopiesFound,
  type CountInTarget,
  type EarlierRun,
} from '../../core/common/earlierCopies.js';
import type { SaveOutcome } from '../../core/common/existingRecordMatch.js';
import type { PrintedRow } from '../../core/common/rowPrints.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { sameAuditOrg } from '../audit/auditOrgKeys.js';
import { sentWhileKept } from '../forge/updatesSent.js';
import { unansweredRowsOf } from '../sync/inFlightCall.js';
import { leftOfRun, unansweredOfRun } from '../sync/syncEarlierCopies.js';
import {
  AUTOPILOT_RUN,
  nodeSyncRunCreations,
  type SyncRunCreations,
  type SyncRunCreationsDeps,
  type SyncRunKept,
} from '../sync/SyncRunCreations.js';
import { updateInRunFile } from '../sync/updateCalls.js';
import {
  autopilotRunDropped,
  autopilotRunsDropped,
  type AutopilotRunDropped,
} from './autopilotRunsDropped.js';

/** The directory, under the extension's storage or the command line's, that the runs' files go in. */
export const AUTOPILOT_RUNS_DIR = 'autopilot-runs';

/**
 * The runs kept under `storagePath`. One the bound on their files drops is
 * named in the index of the dropped runs, with what it left.
 *
 * @param onDropped - Told of a run dropped while the org still holds records of it.
 * @param bounds - The bounds of the files, unless they are a Sync store's.
 */
export function autopilotRuns(
  storagePath: string,
  onDropped?: (dropped: AutopilotRunDropped) => void,
  bounds: Pick<SyncRunCreationsDeps, 'maxBytes' | 'hardMaxBytes'> = {},
): SyncRunCreations {
  const index = autopilotRunsDropped(storagePath);
  return nodeSyncRunCreations(
    storagePath,
    AUTOPILOT_RUNS_DIR,
    (run) => {
      void index.note(run);
      const dropped = autopilotRunDropped(run);
      if (dropped) onDropped?.(dropped);
    },
    undefined,
    { ...bounds, onSettled: (run) => index.note(run) },
  );
}

/** An Autopilot run as it begins. */
export interface AutopilotRunStart {
  runId: string;
  /** The source, by its Organization id where it is known: what the next run between the two finds it by. */
  sourceOrgId: string;
  /** The target, by the name its host knows it by. */
  targetOrgId: string;
  /** The alias the command line was given for the target. */
  targetAlias?: string;
  /** The target's own Organization id: the run's records are deleted from no other org. */
  targetOrganizationId?: string;
}

/** Wait for a line to be on disk; a file that refused it says so when the run ends. */
async function taken(line: unknown): Promise<void> {
  await Promise.resolve(line).catch(() => undefined);
}

/** Keeps what a run creates, told of each of its calls: see the module's comment. */
export class AutopilotRunKeeper {
  private readonly recorder: ReturnType<SyncRunCreations['recorder']>;
  /** The records the run created, by the id the org gave them. */
  private readonly created = new Set<string>();
  /** The run's file, once it created something: what a removal is given. */
  readonly file: string;

  /** @param runs - The store of the host. @param start - The run, as it begins. */
  constructor(runs: SyncRunCreations, start: AutopilotRunStart) {
    this.recorder = runs.recorder({
      configId: AUTOPILOT_RUN,
      configName: AUTOPILOT_RUN,
      ...start,
    });
    this.file = runs.pathOf(start.runId);
  }

  /** The checkpoint the run took before its first write: named in its file. */
  checkpoint(checkpoint: RunCheckpointTaken): void {
    this.recorder.checkpoint?.(checkpoint);
  }

  /**
   * Who the run writes as, whenever the target says it (`keepRunUser`): a run
   * killed during its first call left no record to say whose its records are,
   * and its removal could look for none of them.
   */
  runUser(userId: string): void {
    this.recorder.runUser?.(userId);
  }

  /**
   * One insert call, named in the file before it goes, with the prints of its
   * rows. A file that cannot take the line stops no run: {@link end} says it.
   *
   * @param sent - The rows of the call, as it sends them.
   */
  async insert(
    objectApiName: string,
    sent: readonly PrintedRow[],
    send: () => Promise<SaveOutcome[]>,
  ): Promise<SaveOutcome[]> {
    const rows = sent.length;
    await taken(this.recorder.sending?.(objectApiName, rows, { sent }));
    let outcomes: SaveOutcome[];
    try {
      outcomes = await send();
    } catch (err: unknown) {
      if (whatTheWriteLeft(err) === 'may-have-written') this.recorder.broken?.(objectApiName, rows);
      else this.recorder.answered?.(objectApiName, []);
      throw err;
    }
    const ids = outcomes.flatMap(({ success, id }) => (success && id ? [id] : []));
    for (const id of ids) this.created.add(id);
    this.recorder.answered?.(objectApiName, ids);
    return outcomes;
  }

  /**
   * One update call: the dates it leaves on the run's records are the run's
   * own. Those of `records` the run created are kept, by a digest of what they
   * are sent, until it answers: killed during it, a removal knows them by it.
   */
  async update(
    objectApiName: string,
    records: ReadonlyArray<Readonly<Record<string, unknown>>>,
    send: () => Promise<SaveOutcome[]>,
  ): Promise<SaveOutcome[]> {
    const mine = records.filter(({ Id: id }) => typeof id === 'string' && this.created.has(id));
    if (mine.length > 0) {
      const kept = updateInRunFile(this.recorder, objectApiName, mine);
      await kept.line;
      return sentWhileKept(kept, send);
    }
    await taken(this.recorder.writing?.(objectApiName, records.length));
    const outcomes = await send();
    void taken(this.recorder.writing?.(objectApiName, records.length, true));
    return outcomes;
  }

  /** Of its records it is about to write to again, those someone changed meanwhile: its removal keeps them. */
  changedBefore(found: ForgeLastModified): void {
    this.recorder.changedBefore?.(found);
  }

  /**
   * How the run ended.
   *
   * @returns Why what it created could not all be kept, when it could not:
   *   the next run would not be told of it.
   */
  async end(ending: {
    status: 'success' | 'partial' | 'failure';
    cancelled?: boolean;
  }): Promise<string | undefined> {
    await this.recorder.end(ending).catch(() => undefined);
    return this.recorder.flush();
  }
}

/** Whether a run names an org by one of the ids it goes by. */
function isOne(named: string, ...ids: ReadonlyArray<string | undefined>): boolean {
  return ids.some((id) => id !== undefined && sameAuditOrg(named, id));
}

/** The runs of `runs` between two orgs, each with the line that deletes its records. */
function runsBetween(
  runs: readonly SyncRunKept[],
  pair: AutopilotPair,
): Array<EarlierRun & { run: SyncRunKept }> {
  return runs
    .filter(
      (run) =>
        isOne(run.sourceOrgId, pair.source, pair.registered?.source) &&
        isOne(run.targetOrganizationId ?? run.targetOrgId, pair.target, pair.registered?.target),
    )
    .map((run) => {
      const takeBack = pair.takeBack(run.runId, unansweredRowsOf(run).length > 0);
      return { run, startedAt: run.startedAt, ...(takeBack !== undefined ? { takeBack } : {}) };
    });
}

/** The two orgs a run goes between, by their Organization ids where they are known. */
export interface AutopilotPair {
  source: string;
  target: string;
  /**
   * The ids the panel registered the two orgs with, where it knows them: what
   * its runs were kept under before 1.96.0, in a sandbox refreshed since too.
   * A run of the org before its refresh is found by it as well, and nothing is
   * said of it: the target holds none of its records.
   */
  registered?: { source?: string; target?: string };
  /**
   * The line that deletes what a run of the store created, none where the
   * command refuses to. With `sweeps`, for a run that sent records no answer
   * came for, the one that lists them too: its removal alone names none.
   */
  takeBack: (runId: string, sweeps: boolean) => string | undefined;
}

/** What a run about to write is told of those before it; empty when there is nothing to say. */
export interface EarlierRunsTold {
  earlierCopies?: EarlierCopies;
  /** What could not be read of them: whether one made copies is not known then. */
  earlierRunsUnread?: EarlierRunsUnread;
}

/** Files left unread, as one: the file and why, or the folder of several and how many. */
function unreadOf(files: ReadonlyArray<EarlierRunsUnread>): EarlierRunsUnread | undefined {
  const [first] = files;
  if (!first || files.length === 1) return first;
  return {
    path: path.dirname(first.path),
    reason: `${files.length} files, ${path.basename(first.path)} the first: ${first.reason}`,
  };
}

/**
 * What the last run between these orgs created of the objects a plan writes
 * that the target still holds: this one makes each of them again. An
 * Autopilot run copies whole tables, so the same objects are the same records.
 * A run whose file could not be read may be that one, and is said.
 *
 * @param objects - The objects the plan writes, in its order.
 * @param selected - Those the run was asked to copy: the others are their parents.
 */
export async function earlierAutopilotCopies(
  runs: Pick<SyncRunCreations, 'list'>,
  pair: AutopilotPair,
  objects: readonly string[],
  selected: readonly string[],
  countInTarget: CountInTarget,
): Promise<EarlierRunsTold> {
  if (objects.length === 0) return {};
  const written = new Set(objects);
  const asked = new Set(selected);
  const unread: EarlierRunsUnread[] = [];
  const kept = await runs.list((file, reason) => unread.push({ path: file, reason }));
  const earlierCopies = await earlierCopiesFound(
    runsBetween(kept, pair),
    ({ run }) => leftOfRun(run, written),
    (objectApiName) => asked.has(objectApiName),
    countInTarget,
    ({ run }) => unansweredOfRun(run, written),
  );
  const earlierRunsUnread = unreadOf(unread);
  return {
    ...(earlierCopies ? { earlierCopies } : {}),
    ...(earlierRunsUnread ? { earlierRunsUnread } : {}),
  };
}
