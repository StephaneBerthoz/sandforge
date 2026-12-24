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
 * on, and counts and names what the runs before it left with its own: it reads
 * on from where they stopped, and does not meet it. A run in slices masks from
 * the files of its snapshots, and does not come here.
 *
 * The other way round, a record the snapshot holds that has left the run's
 * filter since, or the org, is neither read nor masked: it is counted, and
 * said.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { noLongerToMask, type LeftBeforeReads } from './leftBefore.js';
import {
  behindOf,
  MAX_NOT_IN_SNAPSHOT_NAMED,
  type MaskingProgress,
} from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import type { MaskingOfSnapshot, NotInSnapshot } from './maskingVerification.js';

/** An object of a masking run: its counts, and what a checkpoint keeps of it. */
export interface MaskedWork {
  tally: MaskingTally;
  progress: MaskingProgress;
}

/** What is read of a snapshot, and where what it does not hold is kept. */
export interface SnapshotRead {
  /** Whether the run resumes the one that took it: its rows were counted after it. */
  resumed: boolean;
  /** The records it holds of an object, a batch at a time. */
  batches(objectApiName: string): Promise<AsyncIterable<ReadonlyArray<Record<string, unknown>>>>;
  /** What it keeps of the records the runs before a resume left for want of a copy. */
  left(): readonly NotInSnapshot[];
  /** Keep with it the records of an object left for want of a copy: all of them, each time. */
  keep(left: NotInSnapshot): void;
}

/** See the module's comment. */
export class HeldBySnapshot {
  /** The records it holds of the object being masked: of one object at a time. */
  private held = new Set<string>();
  /** How many of them the run read. */
  private met = 0;
  /** Of a resume, per object, the records the runs before it left that it does not read again. */
  private readonly before = new Map<string, string[]>();

  constructor(
    readonly snapshotId: string,
    private readonly snapshot: SnapshotRead,
  ) {}

  /**
   * Of a resume, count and name in each object what the runs before it left:
   * where they stopped says it, or the snapshot. One past where they stopped
   * is met again, and counted then.
   */
  carryOn(work: readonly MaskedWork[]): void {
    if (!this.snapshot.resumed) return;
    const kept = this.snapshot.left();
    for (const { tally, progress } of work) {
      const { objectApiName } = tally;
      const said = kept.find((left) => left.objectApiName === objectApiName);
      const known = together(progress.notInSnapshot, said);
      if (known === undefined) continue;
      progress.notInSnapshot = known;
      // A run killed may have said it where it stopped alone.
      if (known.records !== said?.records) this.snapshot.keep({ objectApiName, ...known });
      const ids = known.ids.filter(behindOf(progress));
      const records = ids.length + known.records - known.ids.length;
      if (records === 0) continue;
      tally.notInSnapshot = records;
      tally.notInSnapshotIds = ids;
      this.before.set(objectApiName, ids);
    }
  }

  /** Read which records it holds of the object of `tally`, before any of it is written. */
  async of(tally: MaskingTally): Promise<void> {
    this.held = new Set();
    this.met = 0;
    for await (const batch of await this.snapshot.batches(tally.objectApiName)) {
      for (const row of batch) this.held.add(idKey(String(row.Id)));
    }
  }

  /** Of rows read of that object, those it holds; the others are counted, named, and kept. */
  only(
    { tally, progress }: MaskedWork,
    rows: Array<Record<string, unknown>>,
  ): Array<Record<string, unknown>> {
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
    if (this.snapshot.resumed) {
      tally.notInSnapshotRead = (tally.notInSnapshotRead ?? 0) + ids.length;
    }
    const known = together(progress.notInSnapshot, undefined, ids);
    progress.notInSnapshot = known;
    if (known) this.snapshot.keep({ objectApiName: tally.objectApiName, ...known });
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

  /**
   * As a run that nothing stopped ends: of what the runs before it left, count
   * no more what holds nothing to mask any more (`leftBefore.ts`), and keep
   * with the snapshot what is left of each object read to its end.
   */
  async settle<T extends MaskedWork>(
    work: readonly T[],
    readsOf: (of: T) => LeftBeforeReads,
  ): Promise<void> {
    for (const of of work) {
      const { tally, progress } = of;
      const { objectApiName } = tally;
      const before = this.before.get(objectApiName) ?? [];
      if (before.length > 0) {
        const settled = await noLongerToMask(objectApiName, before, readsOf(of));
        const gone = new Set(settled.map(idKey));
        tally.settledSince = settled.length;
        tally.notInSnapshot = (tally.notInSnapshot ?? 0) - settled.length;
        tally.notInSnapshotIds = (tally.notInSnapshotIds ?? []).filter(
          (id) => !gone.has(idKey(id)),
        );
      }
      if (!tally.done || progress.notInSnapshot === undefined) continue;
      const left = { records: tally.notInSnapshot ?? 0, ids: tally.notInSnapshotIds ?? [] };
      if (left.records === progress.notInSnapshot.records) continue;
      if (left.records > 0) progress.notInSnapshot = left;
      else delete progress.notInSnapshot;
      this.snapshot.keep({ objectApiName, ...left });
    }
  }
}

/** Records left for want of a copy, as where a run stopped keeps them. */
type LeftOfObject = NonNullable<MaskingProgress['notInSnapshot']>;

/**
 * Two counts of the records left of an object, and those `ids` add to them:
 * each once, as long as it is named. Undefined when there are none.
 */
function together(
  a: LeftOfObject | undefined,
  b: Pick<NotInSnapshot, 'records' | 'ids'> | undefined,
  ids: readonly string[] = [],
): LeftOfObject | undefined {
  const known = new Map<string, string>();
  for (const id of [...(a?.ids ?? []), ...(b?.ids ?? [])]) {
    if (!known.has(idKey(id))) known.set(idKey(id), id);
  }
  const before = Math.max(a?.records ?? 0, b?.records ?? 0, known.size);
  const added = ids.filter((id) => !known.has(idKey(id)));
  const records = before + added.length;
  return records > 0 ? { records, ids: firstNamed([...known.values(), ...added]) } : undefined;
}

/** The Ids a result and a snapshot name. */
function firstNamed(ids: string[]): string[] {
  return ids.slice(0, MAX_NOT_IN_SNAPSHOT_NAMED);
}

/**
 * What a snapshot keeps of its masking, the records of `left` in place of
 * those it kept of their object; none of an object none is left of.
 */
export function withNotInSnapshot(
  masking: MaskingOfSnapshot,
  left: NotInSnapshot,
): MaskingOfSnapshot {
  const others = (masking.notInSnapshot ?? []).filter(
    (o) => o.objectApiName !== left.objectApiName,
  );
  const now: MaskingOfSnapshot = { ...masking };
  delete now.notInSnapshot;
  if (left.records > 0) others.push(left);
  return others.length > 0 ? { ...now, notInSnapshot: others } : now;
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
 * snapshot holds no copy of them, and how they are masked; those an earlier
 * run left that hold nothing to mask any more; then those the snapshot holds
 * that the run no longer found. Empty when there are none, and begun with a
 * space.
 */
export function snapshotSentence(tallies: readonly MaskingTally[], snapshotId: string): string {
  const left = perObject(tallies, (t) => t.notInSnapshot);
  const settled = perObject(tallies, (t) => t.settledSince);
  const gone = perObject(tallies, (t) => t.leftSince);
  return (
    (left.records > 0
      ? ` ${left.records} record(s) keep their values (${left.named}): snapshot ${snapshotId} ` +
        'holds no copy of them, most often because they were created after it was read, and no ' +
        'restore could have given them back. Run it again to mask them: a new run goes over ' +
        'every record, with a snapshot of its own taken first.'
      : '') +
    (settled.records > 0
      ? ` ${settled.records} record(s) an earlier run left (${settled.named}) are counted no ` +
        'more: they were deleted since, or hold only what a masking writes.'
      : '') +
    (gone.records > 0
      ? ` ${gone.records} record(s) of its snapshot (${gone.named}) had left the org, or the ` +
        'filter of the run, when it read what to mask: it did not mask them.'
      : '')
  );
}
