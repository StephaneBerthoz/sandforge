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
 * From before the first write to the end of the run, the snapshot says that
 * what is left is not all said (`leftUnsaid`): kept once found alone, a list
 * the store would not take was missing without a word, and a verification
 * called the masking clean. The run takes it off with the whole list, once it
 * read every object to its end; what it cannot keep, it says.
 *
 * The other way round, a record the snapshot holds that has left the run's
 * filter since, or the org, is neither read nor masked: it is counted, and
 * said.
 */

import { isDeepStrictEqual } from 'node:util';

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
import { keepRecognizedSince, type RecognizedSince } from './recognizedSince.js';
import { idsHeld, type SnapshotRows } from './snapshotRows.js';

/** An object of a masking run: its counts, and what a checkpoint keeps of it. */
export interface MaskedWork {
  tally: MaskingTally;
  progress: MaskingProgress;
}

/** What is read of a snapshot, and where what it does not hold is kept. */
export interface SnapshotRead {
  /** Whether the run resumes the one that took it: its rows were counted after it. */
  resumed: boolean;
  /** The records it kept, and those it gives back now. */
  rows: SnapshotRows;
  /** Where what the run leaves is kept. */
  said: LeftSaid;
  /** When it began to be read, by this machine's clock; undefined when it did not keep it. */
  takenAt?: string;
}

/** What a snapshot keeps, in its metadata, of the records a masking left for want of a copy. */
export interface LeftSaid {
  /** What it keeps of those the runs before a resume left. */
  left(): readonly NotInSnapshot[];
  /**
   * Before a resume writes: what is left is not all said until it ends.
   *
   * @param since - The fields the resume leaves, when its rules were drawn from the org.
   * @throws When the store cannot keep it: the resume is to write nothing.
   */
  open(since?: RecognizedSince): void;
  /** The records of an object left so far, all of them, each time: missed, they are said at the end. */
  keep(left: NotInSnapshot): void;
  /**
   * As the run ends, all it left.
   *
   * @param whole - Whether it read every object to its end: all is said then.
   * @returns Why the store did not keep it, when it did not.
   */
  close(left: readonly NotInSnapshot[], whole: boolean): string | undefined;
}

/** See the module's comment. */
export class HeldBySnapshot {
  /** The records it holds of the object being masked: of one object at a time. */
  private held = new Set<string>();
  /** How many of them the run read. */
  private met = 0;
  /** Of a resume, per object, the records the runs before it left that it does not read again. */
  private readonly before = new Map<string, string[]>();
  /** Of those, the ones the user the run writes as created. */
  private readonly own = new Set<string>();
  /** Per object, the records this run read and left past those it names. */
  private readonly unnamed = new Map<string, Set<string>>();

  constructor(
    readonly snapshotId: string,
    private readonly snapshot: SnapshotRead,
  ) {}

  /**
   * Of a resume, count and name in each object what the runs before it left:
   * where they stopped says it, or the snapshot. One past where they stopped
   * is met again, and counted then.
   *
   * @param since - Of the automatic template, the fields the resume leaves, kept with the snapshot.
   * @throws When the store cannot keep that the snapshot's run goes on.
   */
  carryOn(work: readonly MaskedWork[], since?: RecognizedSince): void {
    if (!this.snapshot.resumed) return;
    const kept = this.snapshot.said.left();
    this.snapshot.said.open(since);
    for (const { tally, progress } of work) {
      const { objectApiName } = tally;
      const said = kept.find((left) => left.objectApiName === objectApiName);
      const known = together(progress.notInSnapshot, said);
      if (known === undefined) continue;
      progress.notInSnapshot = known;
      const ids = known.ids.filter(behindOf(progress));
      const records = ids.length + known.records - known.ids.length;
      if (records === 0) continue;
      tally.notInSnapshot = records;
      tally.notInSnapshotIds = ids;
      this.before.set(objectApiName, ids);
    }
  }

  /**
   * Read which records it holds of the object of `tally`, before any of it is written.
   *
   * @param read - Told of the rows it holds as they are read.
   * @throws {@link SnapshotDamaged} When it no longer gives back all it kept of it.
   */
  async of(
    tally: MaskingTally,
    read?: (rows: ReadonlyArray<Record<string, unknown>>) => void,
  ): Promise<void> {
    this.met = 0;
    this.held = await idsHeld(this.snapshotId, this.snapshot.rows, tally.objectApiName, read);
  }

  /**
   * Of rows read of that object, those it holds; the others are counted, named, and kept.
   *
   * @param toMask - Whether a row holds a value to mask: one that holds none is not left.
   */
  only(
    { tally, progress }: MaskedWork,
    rows: Array<Record<string, unknown>>,
    toMask: (row: Record<string, unknown>) => boolean = () => true,
  ): Array<Record<string, unknown>> {
    const kept = rows.filter((row) => this.holds(String(row.Id)));
    const others = rows.filter((row) => !this.holds(String(row.Id)));
    const ids = others.filter(toMask).map((row) => String(row.Id));
    this.met += kept.length;
    // A resume counted its rows after the snapshot was taken: these are among them.
    if (this.snapshot.resumed) tally.nothingToMask += others.length - ids.length;
    if (ids.length === 0) return kept;
    tally.notInSnapshot = (tally.notInSnapshot ?? 0) + ids.length;
    tally.notInSnapshotIds = firstNamed([...(tally.notInSnapshotIds ?? []), ...ids]);
    if (this.snapshot.resumed) {
      tally.notInSnapshotRead = (tally.notInSnapshotRead ?? 0) + ids.length;
    }
    const known = together(progress.notInSnapshot, undefined, ids);
    progress.notInSnapshot = known;
    if (known) this.snapshot.said.keep({ objectApiName: tally.objectApiName, ...known });
    const named = new Set((known?.ids ?? []).map(idKey));
    const unnamed = this.unnamed.get(tally.objectApiName) ?? new Set<string>();
    this.unnamed.set(tally.objectApiName, unnamed);
    for (const id of ids) if (!named.has(idKey(id))) unnamed.add(idKey(id));
    return kept;
  }

  /** When it began to be read, by this machine's clock; undefined when it did not keep it. */
  get takenAt(): string | undefined {
    return this.snapshot.takenAt;
  }

  /** Of that object, whether a record is one it holds a copy of. */
  holds(id: string): boolean {
    return this.held.has(idKey(id));
  }

  /** Of that object, whether a record is one it holds no copy of, and that this run knows not left. */
  notYetLeft({ tally, progress }: MaskedWork): (id: string) => boolean {
    const named = new Set((progress.notInSnapshot?.ids ?? []).map(idKey));
    const unnamed = this.unnamed.get(tally.objectApiName);
    return (id) => !this.holds(id) && !named.has(idKey(id)) && unnamed?.has(idKey(id)) !== true;
  }

  /**
   * As the run ends, count, name and keep what was created while it went and
   * that it had read past.
   *
   * @param came - The records {@link notYetLeft}: how many, and the first of them.
   */
  leftMeanwhile({ tally, progress }: MaskedWork, came: LeftOfObject): void {
    const before = progress.notInSnapshot ?? { records: 0, ids: [] };
    // One a run before this one counted past those it named is among them: it
    // is not counted twice. Those of this run are known by Id.
    const unnamed = this.unnamed.get(tally.objectApiName)?.size ?? 0;
    const fresh = came.records - Math.max(before.records - before.ids.length - unnamed, 0);
    if (fresh <= 0) return;
    tally.notInSnapshot = (tally.notInSnapshot ?? 0) + fresh;
    tally.notInSnapshotIds = firstNamed([...(tally.notInSnapshotIds ?? []), ...came.ids]);
    const left = {
      records: before.records + fresh,
      ids: firstNamed([...before.ids, ...came.ids]),
    };
    progress.notInSnapshot = left;
    this.snapshot.said.keep({ objectApiName: tally.objectApiName, ...left });
  }

  /** Note, of the records left of an object, those the user the run writes as created. */
  createdByRunUser({ tally }: MaskedWork, ids: readonly string[]): void {
    const before = new Set((this.before.get(tally.objectApiName) ?? []).map(idKey));
    for (const id of ids) if (before.has(idKey(id))) this.own.add(idKey(id));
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
   * As the run ends, keep with the snapshot all it left, once a run that
   * nothing stopped counts no more what the runs before it left and that holds
   * nothing to mask any more.
   *
   * @param told - Whether every record created while it went was looked for.
   * @returns Why the store did not keep it, when it did not.
   */
  async end<T extends MaskedWork>(
    work: readonly T[],
    stopped: boolean,
    readsOf: (of: T) => LeftBeforeReads,
    told = true,
  ): Promise<string | undefined> {
    if (!stopped) await this.readAgain(work, readsOf);
    return this.snapshot.said.close(
      work.flatMap(({ tally: { objectApiName }, progress: { notInSnapshot } }) =>
        notInSnapshot ? [{ objectApiName, ...notInSnapshot }] : [],
      ),
      told && work.every(({ tally }) => tally.done),
    );
  }

  /** Of what the runs before it left, count no more what holds nothing to mask (`leftBefore.ts`). */
  private async readAgain<T extends MaskedWork>(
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
        if (tally.createdByRunUser !== undefined) {
          tally.createdByRunUser -= [...gone].filter((id) => this.own.has(id)).length;
        }
      }
      if (!tally.done || progress.notInSnapshot === undefined) continue;
      // One past where the run before stopped, and not met, left the org since.
      const left = { records: tally.notInSnapshot ?? 0, ids: tally.notInSnapshotIds ?? [] };
      if (left.records > 0) progress.notInSnapshot = left;
      else delete progress.notInSnapshot;
    }
  }
}

/** Records left for want of a copy, as where a run stopped keeps them. */
export type LeftOfObject = NonNullable<MaskingProgress['notInSnapshot']>;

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
export function firstNamed(ids: string[]): string[] {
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

/** What snapshot `snapshotId` keeps in its metadata of the records a masking left ({@link LeftSaid}). */
export function leftSaidWith(
  store: Pick<ConfigStore, 'get' | 'set'>,
  snapshotId: string,
  log: (line: string) => void,
): LeftSaid {
  const key = `backup:${snapshotId}`;
  const kept = (): MaskingOfSnapshot | undefined =>
    store.get<{ masking?: MaskingOfSnapshot }>(key)?.masking;
  const keep = (masking: MaskingOfSnapshot): void =>
    store.set(key, { ...store.get<object>(key), masking }, 'backups');
  return {
    left: () => kept()?.notInSnapshot ?? [],
    open: (since) => {
      const masking = kept();
      // A snapshot kept before its run was with it says nothing of what is left.
      if (!masking) return;
      const now: MaskingOfSnapshot = { ...masking, leftUnsaid: true };
      if (since !== undefined) keepRecognizedSince(now, since);
      if (isDeepStrictEqual(now, masking)) return;
      try {
        keep(now);
      } catch (err: unknown) {
        throw new Error(
          `The masking wrote nothing: that it goes on could not be kept with snapshot ` +
            `${snapshotId} (${extractErrorMessage(err)}), whose verification would take what it ` +
            'leaves for masked. Resume it once this machine can write its store again.',
        );
      }
    },
    keep: (left) => {
      try {
        const masking = kept();
        if (masking) keep(withNotInSnapshot(masking, left));
      } catch (err: unknown) {
        log(
          `[WARN] dataops:anonymize: the ${left.records} ${left.objectApiName} record(s) snapshot ` +
            `${snapshotId} holds no copy of were not kept with it yet: ${extractErrorMessage(err)}`,
        );
      }
    },
    close: (left, whole) => {
      try {
        const masking = kept();
        if (!masking) return left.length > 0 ? 'it keeps nothing of its run' : undefined;
        const now: MaskingOfSnapshot = { ...masking };
        delete now.notInSnapshot;
        if (whole) delete now.leftUnsaid;
        keep(left.length > 0 ? { ...now, notInSnapshot: [...left] } : now);
        return undefined;
      } catch (err: unknown) {
        return extractErrorMessage(err);
      }
    },
  };
}

/**
 * What a masking's end says when what it left could not be kept with its
 * snapshot. Empty when it was, and begun with a space.
 */
export function leftNotKeptSentence(snapshotId: string, why: string | undefined): string {
  return why === undefined
    ? ''
    : ` Snapshot ${snapshotId} could not be told what the run left (${why}): a verification of it ` +
        'says incomplete, even where the run left none. A new run, with a snapshot of its own, ' +
        'can be verified once this machine can write its store again.';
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
 *
 * @param snapshotId - Undefined of a run that found no value to keep, and took none.
 */
export function snapshotSentence(
  tallies: readonly MaskingTally[],
  snapshotId: string | undefined,
): string {
  const left = perObject(tallies, (t) => t.notInSnapshot);
  const settled = perObject(tallies, (t) => t.settledSince);
  const gone = perObject(tallies, (t) => t.leftSince);
  return (
    (left.records > 0
      ? ` ${left.records} record(s) keep their values (${left.named}): ` +
        (snapshotId !== undefined
          ? `snapshot ${snapshotId} holds no copy of them, most often because they were created ` +
            'after it was read'
          : 'no snapshot holds a copy of them, as they came once the run had found none to keep') +
        ', and no restore could have given them back. Run it again to mask them: a new run goes over ' +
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
