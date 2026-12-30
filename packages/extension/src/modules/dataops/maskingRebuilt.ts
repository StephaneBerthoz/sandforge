/**
 * Where a masking run of whole objects stopped, made again from what the
 * machine still holds, when its own journal or note does not say it.
 *
 * A journal with a line that does not read, a note that does not, or a run
 * killed with no journal had every resume refused, and the one way on was a
 * new run: it takes a snapshot of what the org holds by then, masked values
 * among them, and no resume could finish under the first one.
 *
 * A run only masks. So any place it is known to have reached is one a resume
 * may start from: the records past it are read again, and one it had masked
 * is masked a second time, which costs a write and leaves nothing readable.
 * What must never be is a place past where it got, or past a record put back
 * since. The places are tried from the best known to the least:
 *
 * - the lines of its journal that read, up to the first that does not;
 * - what the store keeps of where a run stopped, when the last run to write
 *   was carrying that one on;
 * - the first record of each object, of the last run to write: what it is,
 *   its note or its snapshot keeps ({@link MaskingRunKept});
 * - what the store keeps, whatever run it is of.
 *
 * Of a journal, only one whose every restore since is known to have been
 * told is taken at its word (`restoresTold`): of an earlier version's, a
 * restore put records back and left the journal as it was, so its run
 * starts from the first record again.
 */

import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import {
  MAX_CHECKPOINT_REFUSED,
  checkpointSchema,
  maskingRunSchema,
  refusedCount,
  type MaskingCheckpoint,
  type MaskingRunKept,
  type MaskingWritingMark,
} from './MaskingCheckpointStore.js';

/** The key a backup's metadata is kept under, its id after it. */
const BACKUP_PREFIX = 'backup:';

/** The end of the id of the snapshot a masking run takes, after its own. */
const SNAPSHOT_SUFFIX = '-snapshot';

/** The snapshot a masking run took, as its metadata says the run. */
export interface SnapshotOfRun {
  runId: string;
  /** When it was taken. */
  takenAt: string;
  /** What the run is; absent from a snapshot taken before it was kept. */
  run?: MaskingRunKept;
  /** Whether its run did not end, or did not say all it left (`MaskingOfSnapshot.leftUnsaid`). */
  leftUnsaid: boolean;
}

/** What is left on the machine of the runs of a template on an org, none of them writing. */
export interface LeftOfRuns {
  orgId: string;
  templateId: string;
  /** Of its journal, where the run stood at the last line that reads (`checkpointOfJournal`). */
  journal?: {
    runId: string;
    /** Absent when nothing was left to mask by then. */
    checkpoint?: MaskingCheckpoint;
    /** Whether every restore since was told of the run: see the module's comment. */
    restoresTold: boolean;
  };
  /** What the store keeps of where a run of whole objects stopped. */
  kept?: MaskingCheckpoint;
  /** The notes of the runs that began writing and stopped. */
  marks: readonly MaskingWritingMark[];
  /** The runs of the notes that do not read. */
  unreadRuns: readonly string[];
  snapshots: SnapshotsOfRuns;
}

/** The snapshots kept of the runs of a template on an org. */
export interface SnapshotsOfRuns {
  /** Those that say what their run is of, whole. */
  taken: readonly SnapshotOfRun[];
  /** Whether the snapshot of a run is kept, whatever it says. */
  has: (runId: string) => boolean;
}

/**
 * The snapshots kept of the masking runs of a template on an org.
 *
 * @param store - Where the backups' metadata is kept.
 */
export function snapshotsOfRuns(
  store: Pick<ConfigStore, 'get' | 'getKeysByPrefix'>,
  orgId: string,
  templateId: string,
): SnapshotsOfRuns {
  const taken = store.getKeysByPrefix(BACKUP_PREFIX).flatMap((key): SnapshotOfRun[] => {
    if (!key.endsWith(SNAPSHOT_SUFFIX)) return [];
    const meta = store.get<{
      orgId?: unknown;
      partial?: unknown;
      timestamp?: unknown;
      masking?: { runId?: unknown; templateId?: unknown; leftUnsaid?: unknown; run?: unknown };
    }>(key);
    const { masking } = meta ?? {};
    if (meta?.orgId !== orgId || masking?.templateId !== templateId) return [];
    if (meta.partial === true || typeof masking.runId !== 'string') return [];
    // Found by its run's id, as a resume finds it: under any other key, it is not its snapshot.
    if (key !== `${BACKUP_PREFIX}${masking.runId}${SNAPSHOT_SUFFIX}`) return [];
    const run = maskingRunSchema.safeParse(masking.run);
    return [
      {
        runId: masking.runId,
        takenAt: typeof meta.timestamp === 'string' ? meta.timestamp : '',
        ...(run.success ? { run: run.data } : {}),
        leftUnsaid: masking.leftUnsaid === true,
      },
    ];
  });
  const has = (runId: string): boolean =>
    store.get(`${BACKUP_PREFIX}${runId}${SNAPSHOT_SUFFIX}`) !== undefined;
  return { taken, has };
}

/** A place, with each of its objects to be read from its first record. */
function fromFirstRecord(checkpoint: MaskingCheckpoint): MaskingCheckpoint {
  return {
    ...checkpoint,
    objects: checkpoint.objects.map(({ objectApiName }) => ({
      objectApiName,
      done: false,
      refused: [],
    })),
  };
}

/** The first record of each object of a run, of which only what it is is known. */
function startOf(
  left: LeftOfRuns,
  id: string,
  savedAt: string,
  run: MaskingRunKept,
): MaskingCheckpoint {
  return {
    id,
    snapshot: run.snapshot,
    orgId: left.orgId,
    templateId: left.templateId,
    fingerprint: run.fingerprint,
    ...(run.asked ? { asked: run.asked } : {}),
    savedAt,
    objects: run.objects.map((objectApiName) => ({ objectApiName, done: false, refused: [] })),
    ...(run.rules ? { rules: run.rules } : {}),
    ...(run.purge
      ? {
          history: {
            ...{ purge: true as const, pending: [] },
            ...(run.commentedPosts ? { commentedPosts: true as const } : {}),
          },
        }
      : {}),
  };
}

/** A run that wrote and stopped, as what is left of it names it. */
interface StoppedRun {
  /** When it wrote, as far as it is known: the last of them is the run to resume. */
  at: string;
  /** Its id, and the one it carries on. */
  ids: string[];
  /** The first record of its objects, when what it is was kept. */
  start?: MaskingCheckpoint;
}

/** The runs that wrote and stopped, the last first. */
function stoppedRuns(left: LeftOfRuns): StoppedRun[] {
  const snapshotOf = (runId: string): SnapshotOfRun | undefined =>
    left.snapshots.taken.find((snapshot) => snapshot.runId === runId);
  const read = left.marks.map((mark): StoppedRun => {
    const id = mark.carriesOn ?? mark.runId;
    const run = mark.run ?? snapshotOf(id)?.run;
    return {
      at: mark.startedAt,
      ids: [mark.runId, id],
      ...(run ? { start: startOf(left, id, mark.lastWriteAt ?? mark.startedAt, run) } : {}),
    };
  });
  const unread = left.unreadRuns.map((id): StoppedRun => {
    const snapshot = snapshotOf(id);
    return {
      at: snapshot?.takenAt ?? '',
      ids: [id],
      ...(snapshot?.run ? { start: startOf(left, id, snapshot.takenAt, snapshot.run) } : {}),
    };
  });
  return [...read, ...unread].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** The places a resume may start from, the best known first. */
function placesOf(left: LeftOfRuns): MaskingCheckpoint[] {
  const { journal, kept } = left;
  const places: Array<MaskingCheckpoint | undefined> = [];
  if (journal?.checkpoint) {
    places.push(journal.restoresTold ? journal.checkpoint : fromFirstRecord(journal.checkpoint));
  }
  const stopped = stoppedRuns(left);
  for (const { ids, start } of stopped) {
    places.push(kept !== undefined && ids.includes(kept.id) ? kept : undefined, start);
  }
  if (stopped.length === 0 && kept === undefined) {
    // No note left at all: the last snapshot whose run did not say how it ended.
    const last = left.snapshots.taken
      .filter((snapshot) => snapshot.leftUnsaid && snapshot.run)
      .sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1))[0];
    if (last?.run) places.push(startOf(left, last.runId, last.takenAt, last.run));
  }
  places.push(kept);
  return places.flatMap((place) => (place ? [place] : []));
}

/** Where a run stopped, made again: the run, and its place when it had records left. */
export interface PlaceRebuilt {
  runId: string;
  checkpoint?: MaskingCheckpoint;
}

/**
 * Where the last run of a template on an org stopped, as far as what is left
 * of it proves.
 *
 * @returns The place a resume carries on from, marked as made again, with no
 *   checkpoint when its journal had said every record masked by its last line
 *   that reads; nothing when no place is known, or none a checkpoint could keep.
 */
export function rebuiltCheckpoint(left: LeftOfRuns): PlaceRebuilt | undefined {
  const { journal } = left;
  if (journal?.restoresTold && !journal.checkpoint) {
    // Its run is done; another that wrote and stopped is not.
    const others = left.marks.filter((mark) => mark.runId !== journal.runId);
    const unreadRuns = left.unreadRuns.filter((id) => id !== journal.runId);
    const done = { runId: journal.runId };
    if (others.length === 0 && unreadRuns.length === 0) return done;
    return rebuiltCheckpoint({ ...left, journal: undefined, marks: others, unreadRuns }) ?? done;
  }
  for (const place of placesOf(left)) {
    const made: MaskingCheckpoint = { ...place, rebuilt: true };
    // With the snapshot it held to gone, a resume would be refused: the next place may hold one.
    if (made.snapshot !== false && !left.snapshots.has(made.id)) continue;
    if (refusedCount(made.objects) > MAX_CHECKPOINT_REFUSED) continue;
    if (checkpointSchema.safeParse(made).success) return { runId: made.id, checkpoint: made };
  }
  return undefined;
}
