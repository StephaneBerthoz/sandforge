/**
 * What a part that takes a clone up keeps, as it writes, of how the org dates
 * the records of the parts before it: read right before each write that goes
 * to them, or under them, and right after its answer. The org dates a record
 * anew when another is written under it, and its last date alone says nothing
 * of who had changed it before: see `changedAtResume`, which reads what is
 * kept here for a removal.
 *
 * It costs a read before and a read after of each object the write names
 * records of earlier parts of; a write that names none costs nothing.
 */
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { readRecordsById } from '../dataops/RecordRemoval.js';
import {
  foundBeforeLine,
  ID_RE,
  keyOf,
  leftAfterLine,
  stampsKeptLine,
  type Stamp,
} from './changedAtResume.js';
import { BulkJobLostError } from './forgeBulkWrite.js';
import { TARGET_WRITES } from './targetWatch.js';

/**
 * How far above what a write names its reads go: an order's item, its order,
 * the account of that order, whose roll-ups the item can change.
 */
const LEVELS_READ = 3;

/**
 * Records of an object the writes of another left as they were, past which
 * they are not read for it any more: a contact dates no account anew where
 * nothing sums contacts. One it does after all reads as changed.
 */
const LEFT_ALONE = 200;

/** Reads of one object's records sent at once. */
const READS_AT_ONCE = 4;

/** How often what others changed is read again while a write is under way: a Bulk API job takes minutes. */
const READ_AGAIN_EVERY_MS = 30_000;

/** What {@link ResumeStamps} reads of the journal of the run taken up, and writes to it. */
export interface ResumedJournal {
  /** The objects earlier parts created records of. */
  readonly createdBefore: ReadonlySet<string>;
  /** The object of a record an earlier part created; undefined for any other. */
  createdEarlier(targetId: string): string | undefined;
  /** Keep a line, written at once: the write it is about may be the last. */
  keepStamps(line: string): void;
}

/** The target, as {@link ResumeStamps} reads it. */
export interface StampedTarget {
  queryRecords(orgId: string, soql: string): Promise<ReadonlyArray<Record<string, unknown>>>;
  describeFields(
    orgId: string,
    objectApiName: string,
  ): Promise<ReadonlyArray<{ name: string; isReference: boolean; referenceTo?: string[] }>>;
  /** The user the run writes as; without it, nothing is read. */
  runningUser?(orgId: string): Promise<string | undefined>;
}

/** The part under way, once it takes a run up. */
interface PartUnderWay {
  journal: ResumedJournal;
  target: StampedTarget;
  orgId: string;
  /** Key of the user it writes as. */
  user: string;
}

/** How the org dates a record of an object a write goes to or under. */
interface StampOf extends Stamp {
  objectApiName: string;
}

/** Whether `sent` settled within `ms`. */
async function settledWithin(sent: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([
      sent.then(
        () => true,
        () => true,
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Keeps, of a part that takes a run up, how each of its writes to the target
 * finds and leaves the records of the parts before it: those the write names,
 * and those they hang from in turn. A part that takes nothing up, or whose
 * target does not say as whom it writes, reads nothing.
 */
export class ResumeStamps {
  private part?: PartUnderWay;
  private writes = 0;
  /** Per object written and object read, the records left as they were; -1 once one was not. */
  private readonly leftAlone = new Map<string, number>();

  /** @param gone - Whether the target takes nothing more: it is asked nothing then. */
  constructor(private readonly gone: () => boolean) {}

  /** Begin a part, over the journal of the run it takes up, if any. */
  async begin(
    journal: ResumedJournal | undefined,
    target: StampedTarget,
    orgId: string,
  ): Promise<void> {
    this.part = undefined;
    this.writes = 0;
    this.leftAlone.clear();
    if (!journal || journal.createdBefore.size === 0) return;
    const user = await target.runningUser?.(orgId).catch(() => undefined);
    if (user === undefined || !ID_RE.test(user)) return;
    journal.keepStamps(stampsKeptLine(user));
    this.part = { journal, target, orgId, user: keyOf(user) };
  }

  /** `deps`, each write of theirs to the target of the part under way read before and after. */
  watching<D extends object>(deps: D): D {
    return new Proxy(deps, {
      get: (target, property, receiver) => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (!TARGET_WRITES.has(property) || typeof value !== 'function') return value;
        return (...args: unknown[]): Promise<unknown> =>
          this.around(args, async () => (await Reflect.apply(value, target, args)) as unknown);
      },
    });
  }

  private async around(args: readonly unknown[], send: () => Promise<unknown>): Promise<unknown> {
    const { part } = this;
    const [orgId, written, ...rows] = args;
    if (!part || orgId !== part.orgId || typeof written !== 'string') return send();
    const before = await this.aboveOf(part, written, rows);
    if (before.size === 0) return send();
    const write = ++this.writes;
    part.journal.keepStamps(foundBeforeLine(write, [...before.values()], new Date()));
    const keepAfter = (left: readonly Stamp[], lostAt?: Date): void =>
      part.journal.keepStamps(leftAfterLine(write, left, lostAt));
    /** Keys of the records someone else changed as the write went. */
    const others = new Set<string>();
    const moved = async (): Promise<StampOf[]> => {
      const now = await this.stampsOf(part, before);
      const changed = now.filter(({ id, at }) => at !== before.get(keyOf(id))?.at);
      for (const { id, by } of changed) if (keyOf(by) !== part.user) others.add(keyOf(id));
      return changed.filter(({ id }) => !others.has(keyOf(id)));
    };
    const sent = send();
    while (!(await settledWithin(sent, READ_AGAIN_EVERY_MS))) await moved();
    try {
      const answer = await sent;
      const left = await moved();
      this.learn(written, before, new Set(left.map(({ id }) => keyOf(id))));
      keepAfter(left);
      return answer;
    } catch (thrown: unknown) {
      // A job lost once closed goes on in the org: its write stays without an
      // end, and the part ends with the job, read back since.
      if (!(thrown instanceof BulkJobLostError)) {
        if (whatTheWriteLeft(thrown) !== 'may-have-written') keepAfter([]);
        else keepAfter(await moved(), new Date());
      }
      throw thrown;
    }
  }

  /** How the org dates the records of earlier parts `rows` name, and those above them, by key. */
  private async aboveOf(
    part: PartUnderWay,
    written: string,
    rows: readonly unknown[],
  ): Promise<Map<string, StampOf>> {
    const found = new Map<string, StampOf>();
    if (this.gone()) return found;
    let named = idsIn(rows.flat());
    for (let level = 0; level < LEVELS_READ && named.size > 0; level++) {
      const byObject = new Map<string, Map<string, string>>();
      for (const id of named) {
        if (found.has(keyOf(id))) continue;
        const objectApiName = part.journal.createdEarlier(id);
        if (!objectApiName || this.leavesAlone(written, objectApiName)) continue;
        const ids = byObject.get(objectApiName) ?? new Map<string, string>();
        byObject.set(objectApiName, ids.set(keyOf(id), id));
      }
      named = new Set();
      for (const [objectApiName, ids] of byObject) {
        const lookups = await this.lookupsOf(part, objectApiName);
        const { stamps, rows: read } = await this.read(part, objectApiName, ids.values(), lookups);
        for (const stamp of stamps) found.set(keyOf(stamp.id), stamp);
        for (const id of idsIn(read)) named.add(id);
      }
    }
    return found;
  }

  /** The lookups of `objectApiName` to the objects earlier parts created records of. */
  private async lookupsOf(part: PartUnderWay, objectApiName: string): Promise<string[]> {
    try {
      const fields = await part.target.describeFields(part.orgId, objectApiName);
      return fields.flatMap(({ name, isReference, referenceTo }) =>
        isReference && referenceTo?.some((to) => part.journal.createdBefore.has(to)) ? [name] : [],
      );
    } catch {
      return [];
    }
  }

  /** How the org dates `records` now. */
  private async stampsOf(
    part: PartUnderWay,
    records: ReadonlyMap<string, StampOf>,
  ): Promise<StampOf[]> {
    const byObject = new Map<string, Set<string>>();
    for (const { id, objectApiName } of records.values()) {
      byObject.set(objectApiName, (byObject.get(objectApiName) ?? new Set()).add(id));
    }
    const read: StampOf[][] = [];
    for (const [objectApiName, ids] of byObject) {
      read.push((await this.read(part, objectApiName, ids)).stamps);
    }
    return read.flat();
  }

  /** The records `ids` as the org dates them, and their rows; none of an object it refuses the read of. */
  private async read(
    { target, orgId }: PartUnderWay,
    objectApiName: string,
    ids: Iterable<string>,
    lookups: readonly string[] = [],
  ): Promise<{ stamps: StampOf[]; rows: Array<Record<string, unknown>> }> {
    try {
      const rows = await readRecordsById(
        {
          query: async (soql) => {
            const records = [...(await target.queryRecords(orgId, soql))];
            return { totalSize: records.length, records };
          },
        },
        objectApiName,
        ['LastModifiedDate', 'LastModifiedById', ...lookups],
        [...ids],
        READS_AT_ONCE,
      );
      const stamps = rows.flatMap(({ Id: id, LastModifiedDate: at, LastModifiedById: by }) =>
        typeof id === 'string' && typeof at === 'string' && typeof by === 'string'
          ? [{ id, objectApiName, at, by }]
          : [],
      );
      return { stamps, rows };
    } catch {
      return { stamps: [], rows: [] };
    }
  }

  private leavesAlone(written: string, objectApiName: string): boolean {
    return (this.leftAlone.get(`${written} ${objectApiName}`) ?? 0) >= LEFT_ALONE;
  }

  /** Count the records of each object a write of `written` left as they were. */
  private learn(
    written: string,
    before: ReadonlyMap<string, StampOf>,
    moved: ReadonlySet<string>,
  ): void {
    for (const [key, { objectApiName }] of before) {
      const pair = `${written} ${objectApiName}`;
      const left = this.leftAlone.get(pair) ?? 0;
      if (left >= 0) this.leftAlone.set(pair, moved.has(key) ? -1 : left + 1);
    }
  }
}

/** The ids the values of `rows` hold. */
function idsIn(rows: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    for (const value of Object.values(row)) {
      if (typeof value === 'string' && ID_RE.test(value)) ids.add(value);
    }
  }
  return ids;
}
