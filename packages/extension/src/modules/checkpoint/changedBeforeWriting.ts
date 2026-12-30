/**
 * What of the org was changed, made, deleted or brought back before a
 * rewind's first write, whoever did it: never the rewind's own doing.
 *
 * A rewind tells what its own writes and the automation they set off did from
 * what a person did by who changed a record last and when: a change made by
 * the user it writes as after it read the org is its own. On an org whose
 * people, or whose other runs, sign in as that user, a change they made while
 * the question of the command line waited for its answer was taken for it too:
 * a masking that had just ended was undone whole, a record made meanwhile was
 * deleted, and nothing said so. So the org is asked once more, just before
 * the first write, what changed since the read the rewind acts on: the newest
 * stamp of each object, a row an object, then the records of those that moved.
 *
 * - The records changed since that read: no pass acts on them, one confirmed
 *   included, as it is no longer as it was shown.
 * - The records that read found differing and the first pass leaves, nobody
 *   having confirmed them: the second pass never takes them for the rewind's
 *   own, though its automation dates them since.
 * - The records someone changed while a call of the rewind waited for the
 *   connection to come back: the next pass leaves them ({@link withChangedAsItWrote}).
 *
 * A rewind that reads the org again once it was confirmed, as the panel's
 * does, finds there what was changed since its preview: a record confirmed
 * and changed again is told by its date in the two reads, and is left too
 * ({@link changedSinceShown}).
 */

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { sanitizeSoqlObjectName, type OrgCheckpoint, type RewindDiff } from '@sandforge/shared';
import { OrgReadStopped, type CompositeReader, type OrgRow } from './compositeQueries.js';
import {
  changeReadsFrom,
  deletedSpoolOf,
  liveSpoolOf,
  preCheck,
  soqlInstant,
  spooledRows,
  spoolReads,
  type SpooledRead,
} from './orgStreams.js';
import { CheckpointStoreError, previewDirOf, type CheckpointFolder } from './OrgCheckpointStore.js';
import { classFileOf, type RewindClass } from './rewindDiff.js';
import { readRewindJournal, takenUpNext } from './rewindJournal.js';
import { RecordKeySet } from './spooledRunRecords.js';
import { someonesSince } from './typedSinceStop.js';

/** The second `at` falls in, among some eighteen hours: 16 bits, never none. */
function secondOf(at: number): number {
  return (Math.floor(at / 1_000) % 0xffff) + 1;
}

/** How a record is said to have changed before the first write. */
type ChangedBeforeSaid = { since: 'preview' } | { since: 'read'; by: string };

/** See the module's comment. */
export class ChangedBefore {
  /** The records changed since the read the rewind acts on, but by the rewind; flags: who, by their place in {@link users}, plus one. */
  private readonly since = new RecordKeySet();
  private readonly users: string[] = [];

  /** Those of {@link since} the org holds in its recycle bin. */
  private readonly deleted = new RecordKeySet();

  /** Those changed near that read which it holds as they are; flags: when, see {@link secondOf}. */
  private readonly asRead = new RecordKeySet();

  /** Those someone changed while a call of the rewind waited to go again; flags as {@link since}'s. */
  private readonly asItWrote = new RecordKeySet();

  /** The objects this asked and could not read, each with why, said by {@link notes}. */
  private readonly failed = new Map<string, string>();

  /**
   * @param left - The records that read found differing which the first pass leaves.
   * @param unread - The objects that read could not read: whose a change in
   *   them is cannot be told.
   * @param asPreviewed - Whether that read is the preview itself: a change
   *   since is one made since the preview.
   * @param shown - The records confirmed as the preview showed them and
   *   changed again before that read, which are among those left.
   */
  constructor(
    private readonly left: Pick<RecordKeySet, 'has'>,
    private readonly unread: ReadonlySet<string>,
    private readonly asPreviewed: boolean,
    readonly shown?: Pick<RecordKeySet, 'has'>,
  ) {}

  /**
   * Whether the first pass has something to leave: a record changed since the
   * read the rewind acts on, or an object whose changes could not be read.
   */
  get found(): boolean {
    return this.since.size > 0 || this.failed.size > 0;
  }

  /** Hold a record `by` changed since the read the rewind acts on, `deleted` when that change deleted it. */
  add(id: string, by: string, deleted = false): void {
    if (deleted) this.deleted.add(id);
    if (!this.since.has(id)) this.since.add(id, this.placeOf(by));
  }

  /**
   * Hold a record someone changed while a call of the rewind waited to go
   * again, as the rewind was told (`core/engine/changedAsItWrote.ts`): made
   * by the user `by` it writes as, their change bears that user's name, and
   * the second pass took it for its own.
   */
  addAsItWrote(id: string, by: string): void {
    if (!this.asItWrote.has(id)) this.asItWrote.add(id, this.placeOf(by));
  }

  /** The place of a user in {@link users}, plus one. */
  private placeOf(by: string): number {
    const at = this.users.indexOf(by);
    return at < 0 ? this.users.push(by) : at + 1;
  }

  /**
   * Hold a record a delete of the rewind left for what `by` changed of it as
   * the rewind ran: a later one may have dated it anew, as the rewind's own.
   * What `owners`, the keys of the rewind's users, changed then is its own.
   */
  keptFor(id: string, by: string | undefined, owners: ReadonlySet<string>): void {
    if (by !== undefined && !owners.has(by.slice(0, 15))) this.add(id, by);
  }

  /** Hold that the read the rewind acts on holds a record's change of `at`, near as it is to it. */
  readWith(id: string, at: number): void {
    this.asRead.add(id, secondOf(at));
  }

  /**
   * Hold a change someone else made once the rewind had asked what changed
   * before its first write, whoever the org names since: none that read, or
   * this one, already held.
   */
  addMeanwhile(id: string, { by = '', at }: { by?: string; at: number }): void {
    if (!this.foundAt(id, at)) this.add(id, by);
  }

  /** Whether the read the rewind acts on found that change of the record. */
  foundAt(id: string, at: number): boolean {
    return this.asRead.flagsOf(id) === secondOf(at);
  }

  /** Tell that what changed in an object since that read could not be read. */
  couldNotRead(objectApiName: string, reason: string): void {
    this.failed.set(objectApiName, reason);
  }

  /** Whether what changed in an object since that read could not be read: no pass acts on its records. */
  unreadOf(objectApiName: string): boolean {
    return this.failed.has(objectApiName);
  }

  /** What the person who asked for the rewind is told of the objects it could not read. */
  notes(): string[] {
    return [...this.failed].map(
      ([objectApiName, reason]) =>
        `What changed in ${objectApiName} just before the rewind wrote could not be read ` +
        `(${reason}): what differs in it is left as it is, and named. Rewind again to undo it.`,
    );
  }

  /**
   * Whether no pass acts on the record: it was changed since the read the
   * rewind acts on, or between its preview and that read, or it is of an
   * object whose changes could not be read, where nothing tells that it was
   * not; or someone changed it while a call of the rewind waited.
   */
  has(objectApiName: string, id: string): boolean {
    return (
      this.since.has(id) ||
      this.asItWrote.has(id) ||
      this.shown?.has(id) === true ||
      this.failed.has(objectApiName)
    );
  }

  /** Whether the record was deleted since that read: nothing hangs from its parent by it any more. */
  gone(id: string): boolean {
    return this.deleted.has(id);
  }

  /** Whether a change of the record by the rewind's users may be another's: the second pass does not take it for its own. */
  mayHold(objectApiName: string, id: string): boolean {
    return (
      this.since.has(id) ||
      this.asItWrote.has(id) ||
      this.left.has(id) ||
      this.unread.has(objectApiName) ||
      this.failed.has(objectApiName)
    );
  }

  /**
   * How the record is said to have changed, `owners` the keys of the rewind's
   * users; undefined for one this does not name.
   */
  said(id: string, owners: ReadonlySet<string>): ChangedBeforeSaid | undefined {
    const asItWrote = this.asItWrote.flagsOf(id);
    if (asItWrote > 0) return { since: 'read', by: this.users[asItWrote - 1] };
    const at = this.since.flagsOf(id);
    if (at === 0) return this.left.has(id) ? { since: 'preview' } : undefined;
    const by = this.users[at - 1];
    if (this.asPreviewed && owners.has(by.slice(0, 15))) return { since: 'preview' };
    return { since: 'read', by };
  }
}

/**
 * `early`, and `ids`, the records someone changed while a call of the rewind
 * waited to go again, by the user it writes as when the org names no one else:
 * its next pass leaves them, and they are said changed as it ran.
 */
export function withChangedAsItWrote(
  early: ChangedBefore | undefined,
  ids: readonly string[],
  by: string,
): ChangedBefore | undefined {
  if (ids.length === 0) return early;
  const held = early ?? new ChangedBefore(new RecordKeySet(), new Set(), false);
  for (const id of ids) held.addAsItWrote(id, by);
  return held;
}

/** Who last changed a record, and when, as a read of the org found it. */
interface LastChange {
  by?: string;
  at?: string;
}

/** Whose the last change of a record that still differs is: see {@link whoseChange}. */
export interface WhoseChange {
  /** The rewind's own doing, another's as it ran, or neither: changed before it, or since the preview. */
  whose: 'rewind' | 'another' | 'neither';
  /** Of another's, who, when the org says. */
  by?: string;
}

/**
 * Whose the last change of a record that still differs once the org was read
 * again is, from who changed it last (`now`), then and as the rewind first
 * read the org (`read`).
 *
 * One dated after Tr, and so already as that read found it, was changed
 * before the first write and not since: nobody's doing but someone else's,
 * whoever the org names. On an org whose people sign in as the user SandForge
 * connects as, a relation changed as the rewind read the org was taken for
 * its own, said kept in the words of the relations kept with their contacts,
 * and the rewind said partial. Nor is one changed before the first write the
 * rewind's own once its automation dated it again (`early`).
 */
export function whoseChange(
  id: string,
  now: LastChange | undefined,
  read: LastChange | undefined,
  rewind: {
    /** Tr, less the second the org dates to: what it dates no later was made before. */
    before: number;
    early: Pick<ChangedBefore, 'said'> | undefined;
    /** Whether the last change is by its users, or no later than a date it left. */
    mine: boolean;
    /** The keys of its users. */
    owners: ReadonlySet<string>;
  },
): WhoseChange {
  const { before, mine } = rewind;
  const at = (change: LastChange | undefined): number => Date.parse(change?.at ?? '');
  const said = rewind.early?.said(id, rewind.owners);
  const by = mine && said?.since === 'read' ? said.by : now?.by;
  const another: WhoseChange = { whose: 'another', ...(by ? { by } : {}) };
  if (said?.since === 'read') return another;
  if (!(at(now) > before)) return { whose: 'neither' };
  const beforeWriting = at(read) > before && at(now) <= at(read);
  if (!mine || beforeWriting) return another;
  return { whose: said === undefined ? 'rewind' : 'neither' };
}

/** The date of a row's last change, in milliseconds; NaN when it has none. */
function changedAt(row: OrgRow): number {
  return typeof row.LastModifiedDate === 'string' ? Date.parse(row.LastModifiedDate) : Number.NaN;
}

/** The rows of a file of the read the rewind acts on; none when it kept no such file, having found nothing. */
async function* rowsOf(file: string): AsyncGenerator<OrgRow> {
  try {
    yield* spooledRows(file);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** The records of `file` that `wanted` holds, by key, each with when it was last changed. */
async function readBefore(file: string, wanted: RecordKeySet): Promise<Map<string, number>> {
  const held = new Map<string, number>();
  for await (const row of rowsOf(file)) {
    if (typeof row.Id === 'string' && wanted.has(row.Id)) {
      held.set(row.Id.slice(0, 15), changedAt(row));
    }
  }
  return held;
}

/** Whose changes, and since when, are those of a rewind stopped part way. */
interface StoppedRewind {
  since: number;
  /** Whether a change made since then is someone's all the same ({@link someonesSince}). */
  someones: (row: OrgRow) => boolean;
  /** Those it was told someone changed while a call of it waited: theirs, whoever the org names. */
  theirs: RecordKeySet;
}

/**
 * The rewind of a checkpoint that stopped part way after the preview
 * `previewId` was made, and that this one takes up on that same preview: what
 * its users changed since it began is the rewind's own doing, to finish, up to
 * the last call it had sent.
 * Undefined when there is none: a preview made after the stop shows what it did.
 */
async function stoppedAfterPreview(
  folder: CheckpointFolder,
  last: OrgCheckpoint['lastRewind'],
  previewId: string,
): Promise<StoppedRewind | undefined> {
  if (last === undefined || !takenUpNext(last, undefined)) return undefined;
  try {
    const read = await readRewindJournal(folder, last.rewindId);
    const { head, lastWriteAt } = read;
    // Both by this machine's clock, the preview's id to the second.
    const wrote = lastWriteAt?.replace(/[-:]/g, '').replace('T', '-') ?? '';
    if (wrote < previewId.slice('pv-'.length)) return undefined;
    const theirs = new RecordKeySet();
    for (const id of read.changedAsItWrote ?? []) theirs.add(id);
    return {
      theirs,
      since: Date.parse(soqlInstant(head.startedAt)),
      someones: someonesSince(read),
    };
  } catch (err: unknown) {
    // Lost or damaged, its journal is said as the rewind opens it.
    if (err instanceof CheckpointStoreError) return undefined;
    throw err;
  }
}

/**
 * What a rewind that reads the org again leaves of what was confirmed on its
 * preview: the records changed again between the two reads, whoever did it.
 * They are no longer as they were shown, and the values someone gave them
 * since were written over, or the record deleted, without a word. Told by the
 * date of their last change in each read, both on disk: no request more.
 *
 * One live now that the preview found in the recycle bin was brought back
 * since. One deleted since is not confirmed as such, and is left already.
 * What a rewind stopped part way on the same preview did is not left: this
 * one finishes it.
 *
 * @param request - The rewind's: its checkpoint, and the preview confirmed.
 * @param freshDir - The folder of the read the rewind acts on.
 * @param classes - The classes of records a pass acts on.
 */
export async function changedSinceShown(
  request: {
    checkpoint: Pick<OrgCheckpoint, 'lastRewind'> & {
      objects: readonly { objectApiName: string }[];
    };
    folder: CheckpointFolder;
    previewId: string;
  },
  freshDir: string,
  classes: readonly RewindClass[],
): Promise<ChangedBefore> {
  const { checkpoint, folder, previewId } = request;
  const previewDir = previewDirOf(folder, previewId);
  const stopped = await stoppedAfterPreview(folder, checkpoint.lastRewind, previewId);
  const changed = new RecordKeySet();
  for (const { objectApiName } of checkpoint.objects) {
    const confirmed = new RecordKeySet();
    for (const cls of classes) {
      for await (const { Id } of rowsOf(classFileOf(previewDir, objectApiName, cls))) {
        if (typeof Id === 'string') confirmed.add(Id);
      }
    }
    if (confirmed.size === 0) continue;
    const shown = await readBefore(liveSpoolOf(previewDir, objectApiName), confirmed);
    for await (const row of rowsOf(liveSpoolOf(freshDir, objectApiName))) {
      if (typeof row.Id !== 'string' || !confirmed.has(row.Id)) continue;
      const [before, now] = [shown.get(row.Id.slice(0, 15)), changedAt(row)];
      if (before !== undefined && now <= before) continue;
      const itsOwn =
        stopped !== undefined &&
        !stopped.theirs.has(row.Id) &&
        (now >= stopped.since ? !stopped.someones(row) : before === undefined);
      if (!itsOwn) changed.add(row.Id);
    }
  }
  return new ChangedBefore(changed, new Set(), false, changed);
}

/**
 * Ask the org what changed since the read a rewind acts on: see the module's
 * comment.
 *
 * From five minutes before that read, as every read of what changed starts
 * (`changeReadsFrom`): a transaction still open as it went dates its changes
 * before it, and shows them only once it ends. A record that read holds as it
 * is now changed before it. One stamped again under the date of its last
 * change — a roll-up recalculated — nobody changed.
 *
 * @param request - The rewind's: its checkpoint, and whether it acts on its
 *   preview as read.
 * @param read - The read the rewind acts on, and its folder, which holds what
 *   it found of each object: what is read here is kept there too.
 * @param acted - The classes of records a pass acts on, per object the
 *   records its first pass does, and those confirmed it leaves
 *   ({@link changedSinceShown}).
 * @returns What was changed; undefined when it was stopped.
 */
export async function changedBeforeWriting(
  reader: CompositeReader,
  request: { checkpoint: Pick<OrgCheckpoint, 'objects'>; reusesPreview?: unknown },
  read: { diff: Pick<RewindDiff, 'readAt' | 'unread'>; dir: string },
  acted: {
    classes: readonly RewindClass[];
    records: ReadonlyMap<string, Pick<RecordKeySet, 'has'>>;
    shown?: ChangedBefore['shown'];
  },
  signal?: AbortSignal,
): Promise<ChangedBefore | undefined> {
  const { readAt } = read.diff;
  const asPreviewed = request.reusesPreview !== undefined;
  const unread = new Set(read.diff.unread.map(({ objectApiName }) => objectApiName));
  const objects = request.checkpoint.objects
    .map(({ objectApiName }) => objectApiName)
    .filter((name) => !unread.has(name));
  const left = new RecordKeySet();
  for (const name of objects) {
    for (const cls of acted.classes) {
      for await (const { Id } of rowsOf(classFileOf(read.dir, name, cls))) {
        if (typeof Id === 'string' && acted.records.get(name)?.has(Id) !== true) left.add(Id);
      }
    }
  }
  const changed = new ChangedBefore(left, unread, asPreviewed, acted.shown);
  try {
    const since = changeReadsFrom(readAt);
    const from = Date.parse(since);
    const moved: string[] = [];
    for (const check of await preCheck(reader, objects, readAt, signal)) {
      if ('unread' in check) changed.couldNotRead(check.objectApiName, check.unread);
      else if (check.moved) moved.push(check.objectApiName);
    }
    const dir = join(read.dir, `early-${randomBytes(4).toString('hex')}`);
    const reads = moved.map((objectApiName): SpooledRead => {
      const object = sanitizeSoqlObjectName(objectApiName);
      return {
        objectApiName: object,
        soql:
          `SELECT Id, IsDeleted, LastModifiedDate, LastModifiedById FROM ${object} ` +
          `WHERE SystemModstamp >= ${since}`,
        scanAll: true,
        file: liveSpoolOf(dir, object),
      };
    });
    for (const [at, outcome] of (await spoolReads(reader, reads, signal)).entries()) {
      const name = moved[at];
      if (!outcome.read) {
        changed.couldNotRead(name, outcome.reason);
        continue;
      }
      const found = new RecordKeySet();
      for await (const row of spooledRows(reads[at].file)) found.add(String(row.Id));
      const live = await readBefore(liveSpoolOf(read.dir, name), found);
      const deleted = await readBefore(deletedSpoolOf(read.dir, name), found);
      for await (const row of spooledRows(reads[at].file)) {
        const id = String(row.Id);
        const key = id.slice(0, 15);
        const when = changedAt(row);
        const asRead =
          row.IsDeleted === true
            ? deleted.has(key)
            : !deleted.has(key) && (when < from || live.get(key) === when);
        // Found so by a read the rewind made once it was confirmed, but
        // changed as that read went. A preview showed it so, and it was
        // confirmed so.
        const whileReading = !asPreviewed && when > Date.parse(readAt);
        if (asRead && !whileReading) {
          changed.readWith(id, when);
          continue;
        }
        changed.add(
          id,
          typeof row.LastModifiedById === 'string' ? row.LastModifiedById : '',
          row.IsDeleted === true,
        );
      }
    }
  } catch (err: unknown) {
    if (err instanceof OrgReadStopped) return undefined;
    throw err;
  }
  return changed;
}
