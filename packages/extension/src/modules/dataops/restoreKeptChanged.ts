/**
 * The records a restore leaves as they are because someone changed them: of a
 * Sync run's backup, those changed or deleted since the run; of a masking's,
 * those changed while it was writing (`changedAsMasked.ts`).
 *
 * They are told as an object is read, before anything of it is brought back
 * from the recycle bin or written, then counted by the restore's message and
 * by its answer.
 */
import type { DataOpsRollbackResponse } from '@sandforge/shared';
import type { ChangesSince } from '../sync/syncRunOfBackup.js';
import type { BackupRecord } from './BackupRecordStore.js';
import type { LeftAsChanged } from './changedAsMasked.js';
import { changedSinceRun, withoutRecords } from './restoreDiff.js';
import { addKept } from './restoreWrites.js';

/** Those a restore leaves, whatever tells them. */
export class KeptAsChanged {
  /** Of each object, how many: a record changed as the restore writes is added to them. */
  readonly objects: Array<{ objectApiName: string; count: number }> = [];

  /**
   * @param org - The org the backup is restored to.
   * @param since - What tells those changed since the Sync run the backup is of.
   * @param theirs - Those someone changed as the masking it is of wrote.
   */
  constructor(
    private readonly org: Parameters<typeof changedSinceRun>[0],
    private readonly since: Pick<ChangesSince, 'runEnd' | 'runNotKept' | 'of'> | undefined,
    private readonly theirs: LeftAsChanged | undefined,
  ) {}

  /** The rows of an object a restore goes on with, and how many it leaves. */
  async leftOutOf(
    objectApiName: string,
    batches: AsyncIterable<BackupRecord[]>,
  ): Promise<{ batches: AsyncIterable<BackupRecord[]>; left: number }> {
    const { org, since, theirs } = this;
    if (!since && !theirs) return { batches, left: 0 };
    const ids: string[] = [];
    for await (const batch of batches) {
      for (const row of batch) if (typeof row.Id === 'string') ids.push(row.Id);
    }
    const changed = since
      ? await changedSinceRun(org, objectApiName, ids, since.runEnd, since.of)
      : await theirs?.among(ids);
    if (!changed || changed.size === 0) return { batches, left: 0 };
    addKept(this.objects, objectApiName, changed.size);
    return { batches: withoutRecords(batches, changed), left: changed.size };
  }

  /** How many, of every object. */
  get total(): number {
    return this.objects.reduce((sum, { count }) => sum + count, 0);
  }

  /** What the restore's message says of them, after what it put back. */
  sentence(onCommandLine: boolean): string {
    if (this.theirs) return this.theirs.sentence(onCommandLine);
    if (this.total === 0) return '';
    const noRun = this.since?.runNotKept
      ? '(the run is no longer kept here, so every record reads as changed since it) '
      : '';
    return (
      `; ${this.total} changed or deleted since the Sync run were left as they are ` +
      `${noRun}unless the restore includes them`
    );
  }

  /** What its answer says of them: nothing when it left none. */
  get answer(): Pick<DataOpsRollbackResponse['payload'], 'keptChanged'> {
    const { objects, total } = this;
    if (total === 0) return {};
    const noRun = this.since?.runNotKept ? { runNotKept: true as const } : {};
    return { keptChanged: { total, objects, ...noRun, ...this.theirs?.answer } };
  }
}
