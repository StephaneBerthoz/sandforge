/**
 * The rows a slice's backup gives back, held to those it kept.
 *
 * A slice is masked from the file of its backup. One lost, or cut short, since
 * the run stopped gave back fewer rows, or none: the resume called the slice
 * masked, its set done and the run a success, and the rows missing kept their
 * values. A row the org refused is written from the org, by Id: its backup lost,
 * nothing could give its value back.
 */

import type { MaskingProgress } from '../MaskingCheckpointStore.js';
import { SnapshotDamaged, whatComesBack } from '../snapshotRows.js';
import type { BackupSet, BackupSlice } from './backupSet.js';

type Rows = Array<Record<string, unknown>>;

/** The rows of the slices of one object. */
export class SliceRows {
  /**
   * @param objectApiName - The object the slices are of.
   * @param batches - The rows the file of a snapshot gives back, a batch at a time: none when there is no file.
   * @param abandon - How whoever reads the refusal gives the set up.
   */
  constructor(
    private readonly objectApiName: string,
    private readonly batches: (snapshotId: string) => Promise<AsyncIterable<Rows>>,
    private readonly abandon: string,
  ) {}

  /**
   * The rows of a slice, batch by batch, each held by its backup.
   *
   * @throws {@link SnapshotDamaged} Once they end, when some it kept did not come.
   */
  async *of(slice: Pick<BackupSlice, 'index' | 'rows' | 'snapshotId'>): AsyncGenerator<Rows> {
    let why: string | undefined;
    const batches = await this.batches(slice.snapshotId);
    yield* whatComesBack(batches, this.objectApiName, slice.rows, (_missing, said) => {
      why = said;
    });
    if (why === undefined) return;
    throw new SnapshotDamaged(
      slice.snapshotId,
      `slice ${slice.index} of ${this.objectApiName}`,
      why,
      'the run stopped before it wrote more of that slice, and a resume would stop there too. ' +
        `Give the set up (${this.abandon}), which masks nothing more and keeps its slices to ` +
        'restore, then run it again: a new run goes over every record, each slice backed up first.',
    );
  }

  /**
   * Before a resume writes any row of the object: that the slices it still
   * writes rows of give back all they kept. Those are the one it stopped in,
   * and each with rows the org refused; the others are masked, and not
   * written again.
   *
   * @throws {@link SnapshotDamaged} Of the first that does not.
   */
  async stillWhole(
    slices: readonly BackupSlice[],
    { refused, unconfirmed }: Pick<MaskingProgress, 'refused' | 'unconfirmed'>,
  ): Promise<void> {
    // Rows the checkpoint holds are of the slice the run stopped in: the last when none is open.
    const ofLast = refused.length > 0 || (unconfirmed ?? []).length > 0;
    for (const slice of slices) {
      const written = slice.state === 'masking' || slice.refused > 0;
      if (!written && !(ofLast && slice === slices.at(-1))) continue;
      const rows = this.of(slice);
      while (!(await rows.next()).done);
    }
  }
}

/**
 * Why no resume carries a set on, or nothing: a slice it would write rows of
 * no longer gives back what its backup kept. Offered all the same, the resume
 * stopped before that slice, and the way out was said only then.
 *
 * @param kept - Where the run stopped in each object, as its checkpoint holds it.
 * @param rowsOf - The slices of an object, as their backups give them back.
 */
export async function slicesLost(
  set: Pick<BackupSet, 'objects'>,
  kept: readonly MaskingProgress[],
  rowsOf: (objectApiName: string) => SliceRows,
): Promise<string | undefined> {
  for (const { objectApiName, slices } of set.objects) {
    const progress = kept.find((o) => o.objectApiName === objectApiName) ?? { refused: [] };
    try {
      await rowsOf(objectApiName).stillWhole(slices, progress);
    } catch (err: unknown) {
      if (err instanceof SnapshotDamaged) return err.message;
      throw err;
    }
  }
  return undefined;
}
