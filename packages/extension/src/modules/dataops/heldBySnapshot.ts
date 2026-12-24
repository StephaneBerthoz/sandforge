/**
 * The records a masking may write over when their values are kept first: those
 * its snapshot holds, and no other.
 *
 * The snapshot is read whole before the first write, and the rows to mask
 * after it, page by page. A record created in between was masked with no copy
 * of its values: the run said it had succeeded, and no restore could give them
 * back. A row read is masked only when the snapshot holds it; the others keep
 * their values, are counted and named, and are kept with the snapshot, whose
 * verification says them. A resume holds to the snapshot of the run it carries
 * on. A run in slices masks from the files of its snapshots, and does not come
 * here.
 *
 * The other way round, a record the snapshot holds that has left the run's
 * filter since, or the org, is neither read nor masked: it is counted, and
 * said.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { idKey } from '../forge/sample/sampleRank.js';
import type { MaskingTally } from './maskingTally.js';
import type { MaskingOfSnapshot, NotInSnapshot } from './maskingVerification.js';

/**
 * The most Ids named per object of the records a snapshot holds no copy of:
 * past it, they are counted. They are kept in the window's state, written
 * whole at each save.
 */
export const MAX_NOT_IN_SNAPSHOT_NAMED = 2_000;

/** What is read of a snapshot, and where what it does not hold is kept. */
export interface SnapshotRead {
  /** Whether the run resumes the one that took it: its rows were counted after it. */
  resumed: boolean;
  /** The records it holds of an object, a batch at a time. */
  batches(objectApiName: string): Promise<AsyncIterable<ReadonlyArray<Record<string, unknown>>>>;
  /** Keep with it the records left for want of a copy. */
  keep(left: NotInSnapshot): void;
}

/** See the module's comment. */
export class HeldBySnapshot {
  /** The records it holds of the object being masked: of one object at a time. */
  private held = new Set<string>();
  /** How many of them the run read. */
  private met = 0;

  constructor(
    readonly snapshotId: string,
    private readonly snapshot: SnapshotRead,
  ) {}

  /** Read which records it holds of the object of `tally`, before any of it is written. */
  async of(tally: MaskingTally): Promise<void> {
    this.held = new Set();
    this.met = 0;
    for await (const batch of await this.snapshot.batches(tally.objectApiName)) {
      for (const row of batch) this.held.add(idKey(String(row.Id)));
    }
    if (this.snapshot.resumed) tally.countedSince = true;
  }

  /** Of rows read of that object, those it holds; the others are counted in `tally`, and kept. */
  only(tally: MaskingTally, rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
    const ids: string[] = [];
    const kept = rows.filter((row) => {
      const id = String(row.Id);
      const holds = this.held.has(idKey(id));
      if (!holds) ids.push(id);
      return holds;
    });
    this.met += kept.length;
    if (ids.length === 0) return rows;
    tally.notInSnapshot = (tally.notInSnapshot ?? 0) + ids.length;
    tally.notInSnapshotIds = firstNamed([...(tally.notInSnapshotIds ?? []), ...ids]);
    this.snapshot.keep({ objectApiName: tally.objectApiName, records: ids.length, ids });
    return kept;
  }

  /**
   * Once the run read that object to its end, count the records the snapshot
   * holds that it did not read. Not of a resume, which reads on from where the
   * run before it stopped.
   */
  toItsEnd(tally: MaskingTally): void {
    const gone = this.held.size - this.met;
    if (!this.snapshot.resumed && gone > 0) tally.leftSince = gone;
  }
}

/** The Ids a result and a snapshot name. */
function firstNamed(ids: string[]): string[] {
  return ids.slice(0, MAX_NOT_IN_SNAPSHOT_NAMED);
}

/**
 * What a snapshot keeps of its masking, with the records of `left` among those
 * it holds no copy of. One a run left and its resume read again is counted
 * once, as long as it is named.
 */
export function withNotInSnapshot(
  masking: MaskingOfSnapshot,
  left: NotInSnapshot,
): MaskingOfSnapshot {
  const others = (masking.notInSnapshot ?? []).filter(
    (o) => o.objectApiName !== left.objectApiName,
  );
  const before = masking.notInSnapshot?.find((o) => o.objectApiName === left.objectApiName);
  const known = new Set((before?.ids ?? []).map(idKey));
  const added = left.ids.filter((id) => !known.has(idKey(id)));
  return {
    ...masking,
    notInSnapshot: [
      ...others,
      {
        objectApiName: left.objectApiName,
        records: (before?.records ?? 0) + added.length,
        ids: firstNamed([...(before?.ids ?? []), ...added]),
      },
    ],
  };
}

/**
 * Keep with snapshot `snapshotId`, in its metadata, the records a masking left
 * because it holds no copy of them. A store that cannot keep them costs the
 * verification that count, never the run.
 */
export function keepNotInSnapshot(
  store: Pick<ConfigStore, 'get' | 'set'>,
  snapshotId: string,
  left: NotInSnapshot,
  log: (line: string) => void,
): void {
  try {
    const key = `backup:${snapshotId}`;
    const meta = store.get<{ masking?: MaskingOfSnapshot }>(key);
    if (!meta?.masking) return;
    store.set(key, { ...meta, masking: withNotInSnapshot(meta.masking, left) }, 'backups');
  } catch (err: unknown) {
    log(
      `[WARN] dataops:anonymize: the ${left.records} ${left.objectApiName} record(s) snapshot ` +
        `${snapshotId} holds no copy of were not kept with it: ${extractErrorMessage(err)}`,
    );
  }
}

/** Per object, a count of `tallies`: `Contact 1, Lead 2`. */
function perObject(
  tallies: readonly MaskingTally[],
  count: (tally: MaskingTally) => number | undefined,
): { records: number; named: string } {
  const some = tallies.flatMap((t) => {
    const records = count(t) ?? 0;
    return records > 0 ? [{ name: t.objectApiName, records }] : [];
  });
  return {
    records: some.reduce((sum, o) => sum + o.records, 0),
    named: some.map((o) => `${o.name} ${o.records}`).join(', '),
  };
}

/**
 * What a masking's end says of its snapshot: the records it left because the
 * snapshot holds no copy of them, and how they are masked; then those the
 * snapshot holds that the run no longer found. Empty when there are none, and
 * begun with a space.
 */
export function snapshotSentence(tallies: readonly MaskingTally[], snapshotId: string): string {
  const left = perObject(tallies, (t) => t.notInSnapshot);
  const gone = perObject(tallies, (t) => t.leftSince);
  return (
    (left.records > 0
      ? ` ${left.records} record(s) keep their values (${left.named}): snapshot ${snapshotId} ` +
        'holds no copy of them, most often because they were created after it was read, and no ' +
        'restore could have given them back. Run it again to mask them: a new run takes a ' +
        'snapshot of its own first.'
      : '') +
    (gone.records > 0
      ? ` ${gone.records} record(s) of its snapshot (${gone.named}) had left the org, or the ` +
        'filter of the run, when it read what to mask: it did not mask them.'
      : '')
  );
}
