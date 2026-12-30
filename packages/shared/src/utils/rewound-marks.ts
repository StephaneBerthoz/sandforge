import type {
  CheckpointRewindEnded,
  CheckpointRewindListed,
  CheckpointRewindUndone,
} from '../types/checkpoint.types.js';

/**
 * Whether a run of Seed, Sync, Forge, Autopilot or Frozen Dataset was taken
 * back by a rewind, told by dates alone: the run's, on this machine's clock, against those the rewind
 * ledger keeps of each rewind (`CheckpointRewindRecord`). No record id is
 * compared — a rewind of the command line never sees the runs the panel
 * keeps, and the other way round —, so the mark is the same whichever tool
 * rewound, and the exact count of a run's records a rewind took stays the
 * run's removal preview to give.
 *
 * A rewind to a checkpoint deletes what was created after the take began
 * (T0) and gives back what was changed after it, as the org stood when the
 * rewind began its reads (Tr). A run that wrote between the end of the take
 * (T1) and Tr was taken back whole; one that wrote while the checkpoint was
 * taken, or while the rewind ran, in part — what the take read of it, the
 * checkpoint holds and the rewind keeps; what it wrote after Tr, the rewind
 * may not have read; and one that had ended before T0 not at all: the
 * checkpoint holds its records, which is why it is never marked.
 *
 * A run that took a checkpoint of what it writes before its first write
 * (Checkpoint first) wrote nothing before that take had ended: its reads of
 * the source began before T0, and its dates alone read it as rewound in part
 * by a rewind to that checkpoint, which took back every record it wrote
 * unless it still wrote as the rewind began reading. Its own checkpoint, by
 * id, says so.
 */

/**
 * The margin around every bound, both ways: the run is dated by one machine,
 * the rewind by the org, through a reading of the org's clock by possibly
 * another machine, and clocks kept by NTP drift apart by seconds. A run this
 * close to a bound reads as rewound in part, never as rewound whole or not
 * at all.
 */
export const REWOUND_MARGIN_MS = 2 * 60_000;

/** A run of Seed, Sync, Forge, Autopilot or Frozen Dataset, as its history dates it, on this machine's clock. */
export interface RewoundRun {
  /** The org it wrote to, by its id in this machine's registry. */
  orgId: string;
  startedAt: string;
  /** Absent while it writes: it is then dated to now. */
  endedAt?: string;
  /**
   * The objects it wrote, as its history names them. Absent, or empty, when
   * the history does not say: the run is then read as within the checkpoint.
   */
  objects?: readonly string[];
  /**
   * The checkpoint the run took of what it writes before its first write,
   * by its id, when it took one: its writes began after that take ended.
   */
  checkpointId?: string;
}

/**
 * How a rewind took a run back: whole, in part — the run wrote while the
 * checkpoint was taken or while the rewind ran —, or by a rewind stopped
 * part way, which took back what it reached.
 */
export type RewoundMarkKind = 'rewound' | 'partly' | 'stopped';

/** What a run's line says of the rewind that took it back. */
export interface RewoundMark {
  kind: RewoundMarkKind;
  rewindId: string;
  checkpointId: string;
  checkpointName: string;
  /** When the rewind ended, on this machine's clock. */
  at: string;
  /**
   * The rewind left records that still differ: partial, ended before it was
   * through, or unstable — but for one whose line says nothing differed at
   * its end (`CheckpointRewindEnded.stillDiffers`).
   */
  leftSome: boolean;
  /** When an undo took the rewind back, on this machine's clock: the run's records came back. */
  undoneAt?: string;
  /**
   * The run had ended as the take of every rewind that covers it began, by
   * the clocks as they read, within the margin: the checkpoint most likely
   * holds all it wrote, and the rewind kept it. So reads a run whose
   * checkpoint was taken from its results, seconds after it ended.
   */
  endedBeforeTheTake?: true;
  /** The objects the run wrote that the checkpoint did not hold, as the run names them: not rewound. */
  outside: string[];
  /**
   * Of a rewind limited to some objects, those the checkpoint held that it
   * left out and the run wrote — every one left out when the run's history
   * does not say what it wrote —: not rewound either. Absent when none.
   */
  notPicked?: string[];
}

/** A rewind's bounds on this machine's clock, in milliseconds. */
interface Bounds {
  t0: number;
  t1: number;
  tr: number;
  end: number;
}

function boundsOf(rewind: CheckpointRewindEnded): Bounds | undefined {
  const ahead = rewind.orgAheadMs ?? 0;
  const bounds = {
    t0: Date.parse(rewind.readFrom) - ahead,
    t1: Date.parse(rewind.takenAt) - ahead,
    tr: Date.parse(rewind.startedAt) - ahead,
    end: Date.parse(rewind.endedAt) - ahead,
  };
  return Object.values(bounds).every(Number.isFinite) ? bounds : undefined;
}

/** A rewind that covers the run, and how. */
interface Covering {
  rewind: CheckpointRewindEnded;
  bounds: Bounds;
  kind: RewoundMarkKind;
  outside: string[];
  notPicked: string[];
  undo?: CheckpointRewindUndone;
}

/**
 * How `rewind` took back a run of `start` to `end`, what of its objects the
 * checkpoint did not hold, and what of them a rewind limited to some objects
 * left out; undefined when it took back nothing of it: the run ended before
 * the take began, began after the rewind ended, or wrote only objects the
 * rewind did not take back.
 */
function coveringOf(
  rewind: CheckpointRewindEnded,
  start: number,
  end: number,
  objects: readonly string[],
  ownCheckpointId: string | undefined,
): Omit<Covering, 'undo'> | undefined {
  const bounds = boundsOf(rewind);
  if (bounds === undefined) return undefined;
  const m = REWOUND_MARGIN_MS;
  if (end < bounds.t0 - m || start > bounds.end + m) return undefined;
  const held = new Set(rewind.objects.map((name) => name.toLowerCase()));
  const outside = objects.filter((name) => !held.has(name.toLowerCase()));
  // A line written before a rewind could be limited took back every object.
  const limited =
    rewind.limitedTo === undefined
      ? undefined
      : new Set(rewind.limitedTo.map((name) => name.toLowerCase()));
  const leftOut = (name: string): boolean =>
    limited !== undefined && held.has(name.toLowerCase()) && !limited.has(name.toLowerCase());
  // A run whose history does not say what it wrote may have written any object
  // the rewind left out.
  const notPicked = objects.length > 0 ? objects.filter(leftOut) : rewind.objects.filter(leftOut);
  if (objects.length > 0 && outside.length + notPicked.length === objects.length) return undefined;
  // A rewind to the checkpoint the run took first: its writes began once the
  // take had ended, whenever its reads began.
  const wroteAfterTheTake =
    ownCheckpointId !== undefined && ownCheckpointId === rewind.checkpointId;
  const kind: RewoundMarkKind =
    rewind.status === 'cancelled'
      ? 'stopped'
      : (wroteAfterTheTake || start > bounds.t1 + m) && end < bounds.tr - m
        ? 'rewound'
        : 'partly';
  return { rewind, bounds, kind, outside, notPicked };
}

/** The run's objects, each named once, whatever its case. */
function namesOf(objects: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const name of objects ?? []) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/**
 * The mark a run's line carries, or undefined when no rewind of its org took
 * any of it back.
 *
 * Of several rewinds that cover the run, the one that took its writes back
 * is the oldest that went through and was not undone: a later one found
 * them gone. Failing that, the latest stopped part way that was not undone;
 * failing that, the latest undone, whose undo brought the run's records back.
 * A rewind stopped and taken up again ends under the same id: its last line
 * stands.
 *
 * @param run - The run, on this machine's clock.
 * @param records - The ledger's lines, as `checkpoint:rewinds` answers them,
 *   in the order they were written.
 * @param now - This machine's clock: the end of a run that has none yet.
 */
export function rewoundMarkOf(
  run: RewoundRun,
  records: readonly CheckpointRewindListed[],
  now: number,
): RewoundMark | undefined {
  const start = Date.parse(run.startedAt);
  const end = run.endedAt === undefined ? now : Date.parse(run.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  const objects = namesOf(run.objects);

  const rewinds = new Map<string, CheckpointRewindEnded>();
  const undos = new Map<string, CheckpointRewindUndone>();
  for (const record of records) {
    if (!record.orgIds.includes(run.orgId)) continue;
    if (record.kind === 'rewind') {
      // Taken up after a stop, a rewind ends under its id: the later line stands.
      rewinds.delete(record.rewindId);
      rewinds.set(record.rewindId, record);
    } else {
      undos.set(record.rewindId, record);
    }
  }

  const covering: Covering[] = [];
  for (const rewind of rewinds.values()) {
    const found = coveringOf(rewind, start, end, objects, run.checkpointId);
    if (found === undefined) continue;
    const undo = undos.get(rewind.rewindId);
    covering.push(undo ? { ...found, undo } : found);
  }
  if (covering.length === 0) return undefined;
  covering.sort((a, b) => a.bounds.tr - b.bounds.tr || a.bounds.end - b.bounds.end);

  const kept = covering.filter((each) => each.undo === undefined);
  const chosen =
    kept.find((each) => each.kind !== 'stopped') ??
    kept[kept.length - 1] ??
    covering[covering.length - 1];
  if (chosen === undefined) return undefined;
  const { rewind, bounds, kind, outside, notPicked, undo } = chosen;
  const endedBeforeTheTake =
    kept.length > 0 &&
    kept.every((each) => end < each.bounds.t0 && each.rewind.checkpointId !== run.checkpointId);
  return {
    kind,
    rewindId: rewind.rewindId,
    checkpointId: rewind.checkpointId,
    checkpointName: rewind.checkpointName,
    at: new Date(bounds.end).toISOString(),
    leftSome:
      rewind.status === 'partial' ||
      rewind.status === 'failure' ||
      (rewind.status === 'unstable' && rewind.stillDiffers !== false),
    ...(undo ? { undoneAt: undo.undoneAt } : {}),
    ...(endedBeforeTheTake ? { endedBeforeTheTake: true as const } : {}),
    outside,
    ...(notPicked.length > 0 ? { notPicked } : {}),
  };
}

/** What the rewinds that stand did of a run: took back all it wrote, or part of it. */
export interface RewoundNow {
  /** Nothing it wrote is left in the org. */
  whole: boolean;
  /** When the rewind ended, on this machine's clock. */
  at: string;
}

/**
 * What the rewinds of its org did of a run, for what would go on from it: a
 * retry of it, or of the run it went on from. Nothing of one no rewind took
 * back, of one whose rewind was undone, and of one that had ended as the
 * checkpoint began, whose records the rewind kept. In part whenever some of
 * its records may be left: written again beside them, they are there twice.
 *
 * @param mark - The run's mark ({@link rewoundMarkOf}).
 */
export function rewoundNow(mark: RewoundMark | undefined): RewoundNow | undefined {
  if (mark === undefined || mark.undoneAt !== undefined || mark.endedBeforeTheTake) {
    return undefined;
  }
  const whole =
    mark.kind === 'rewound' &&
    !mark.leftSome &&
    mark.outside.length === 0 &&
    mark.notPicked === undefined;
  return { whole, at: mark.at };
}

/**
 * Whether the records a run's removal found gone came back since, with the
 * undo of the rewind that had deleted them: the run's line said nothing was
 * left to remove while its records were back in the org, and no removal would
 * take them, refused as done already. Its history then offers a removal of
 * every record the run created (`again`), which reads each as any removal
 * does: the undo dated them anew, by its user, so they read as changed since
 * the run and stay unless included.
 *
 * True when the rewind the mark names was undone after the run's last
 * removal ended, and had ended before that removal, two minutes either side
 * (`REWOUND_MARGIN_MS`): a removal made before the rewind deleted the run's
 * records itself, and the undo of a rewind that found them gone brings none
 * back.
 *
 * @param mark - The run's mark (`rewoundMarkOf`), on this machine's clock.
 * @param removedAt - When the run's last removal ended, on this machine's
 *   clock (`ForgeUndoMark.removedAt`); absent before any removal marked it.
 */
export function backAfterRemoval(
  mark: Pick<RewoundMark, 'at' | 'undoneAt'> | undefined,
  removedAt: string | undefined,
): boolean {
  if (mark?.undoneAt === undefined || removedAt === undefined) return false;
  const removed = Date.parse(removedAt);
  const undone = Date.parse(mark.undoneAt);
  const rewound = Date.parse(mark.at);
  if (![removed, undone, rewound].every(Number.isFinite)) return false;
  return undone > removed && rewound - REWOUND_MARGIN_MS <= removed;
}
