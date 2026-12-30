/**
 * What the snapshot of a masking gives back of an object, held to what it kept.
 *
 * Its records are in files on this machine, and its metadata says how many of
 * each object they hold. A file lost, or cut short, gave back fewer: a masking
 * took the records missing for ones created after the snapshot was read, and
 * said so; a verification of it called the masking clean without them. Read
 * here, an object that comes back short is said to, with why.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { idKey } from '../forge/sample/sampleRank.js';
import type { MaskingProgress } from './MaskingCheckpointStore.js';

/** The code a masking stops on when its snapshot no longer gives back the records it kept of an object. */
export const SNAPSHOT_DAMAGED = 'SNAPSHOT_DAMAGED';

type Rows = ReadonlyArray<Record<string, unknown>>;

/** What a snapshot kept, by object. */
export interface SnapshotRows {
  /** The records its metadata says it kept of an object: undefined when it says nothing of it. */
  kept(objectApiName: string): number | undefined;
  /** The records its file gives back now, a batch at a time: none when there is no file. */
  batches(objectApiName: string): Promise<AsyncIterable<Rows>>;
}

/** A masking stopped before it wrote an object, as its snapshot does not give back what it kept of it. */
export class SnapshotDamaged extends Error {
  readonly code = SNAPSHOT_DAMAGED;

  /**
   * @param of - What it kept: an object, or a slice of one.
   * @param stopped - What the run did not write, and what masks it.
   */
  constructor(
    snapshotId: string,
    of: string,
    why: string,
    stopped = 'the run stopped before it wrote that object. Run it again to mask it: a new run ' +
      'goes over every record, with a snapshot of its own taken first.',
  ) {
    super(
      `Snapshot ${snapshotId} no longer gives back what it kept of ${of} (${why}), and nothing ` +
        `could give those values back once written over: ${stopped}`,
    );
    this.name = 'SnapshotDamaged';
  }
}

/**
 * The batches of an object, as its file gives them back; once they end, or the
 * file does not read on, `short` is told how many of the `kept` records did
 * not come, and why.
 */
export async function* whatComesBack<T extends Rows>(
  batches: AsyncIterable<T>,
  objectApiName: string,
  kept: number | undefined,
  short: (missing: number, why: string) => void,
): AsyncGenerator<T> {
  let came = 0;
  let why: string | undefined;
  const reading = batches[Symbol.asyncIterator]();
  try {
    for (;;) {
      // The file's own failure alone is taken: one of what is done with a batch goes on.
      const next = await reading.next().catch((err: unknown) => {
        why = extractErrorMessage(err).replace(/\.$/, '');
        return undefined;
      });
      if (next === undefined || next.done) break;
      came += next.value.length;
      yield next.value;
    }
  } finally {
    await reading.return?.();
  }
  const missing = Math.max(0, (kept ?? came) - came);
  if (why === undefined && missing > 0) {
    why =
      `its file holds ${came === 0 ? 'none' : came} of the ${kept} ${objectApiName} record(s) ` +
      'it kept';
  }
  if (why !== undefined) short(missing, why);
}

/** Why a snapshot does not give back what it kept of an object, or the Ids it gives back, each batch told to `read`. */
async function idsOrWhy(
  rows: SnapshotRows,
  objectApiName: string,
  read?: (rows: Rows) => void,
): Promise<{ ids: Set<string>; why?: string }> {
  const ids = new Set<string>();
  let why: string | undefined;
  const batches = await rows.batches(objectApiName);
  for await (const batch of whatComesBack(
    batches,
    objectApiName,
    rows.kept(objectApiName),
    (_missing, said) => {
      why = said;
    },
  )) {
    for (const row of batch) ids.add(idKey(String(row.Id)));
    read?.(batch);
  }
  return { ids, ...(why !== undefined ? { why } : {}) };
}

/**
 * The Ids of the records a snapshot holds of an object, by {@link idKey}.
 *
 * @param read - Told of its rows as they are read.
 * @throws {@link SnapshotDamaged} When it does not give back every record it kept of it.
 */
export async function idsHeld(
  snapshotId: string,
  rows: SnapshotRows,
  objectApiName: string,
  read?: (rows: Rows) => void,
): Promise<Set<string>> {
  const { ids, why } = await idsOrWhy(rows, objectApiName, read);
  if (why !== undefined) throw new SnapshotDamaged(snapshotId, objectApiName, why);
  return ids;
}

/**
 * Of a run that stopped, why its snapshot no longer gives back what it kept of
 * an object the run left records of: a resume would hold to it. One the run
 * finished is not read: nothing more of it is written.
 */
export async function damageOfLeft(
  rows: SnapshotRows,
  objects: readonly MaskingProgress[],
): Promise<string | undefined> {
  for (const { objectApiName, done, refused, unconfirmed } of objects) {
    if (done && refused.length === 0 && !unconfirmed?.length) continue;
    const { why } = await idsOrWhy(rows, objectApiName);
    if (why !== undefined) return why;
  }
  return undefined;
}
