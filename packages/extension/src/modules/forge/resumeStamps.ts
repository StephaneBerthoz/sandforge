/**
 * What a part that takes a clone up, a resume or a retry of it, keeps, as it writes, of how the org dates
 * the records of the parts before it: read right before each write that goes
 * to them, or under them, and right after its answer. The org dates a record
 * anew when another is written under it, and its last date alone says nothing
 * of who had changed it before: see `changedAtResume`, which reads what is
 * kept here for a removal.
 *
 * For each object a write names records of earlier parts of, and each those
 * hang from, three levels up, it costs a request per {@link RECORDS_PER_CALL}
 * of its records before the write and as many after: a hundred for a Bulk API
 * job of 10,000 cases, each under an account of its own. While a write lasts,
 * it costs one request an object every half minute, whatever the number of
 * records: read by their ids each time, those of such a job took fifty, a
 * thousand in the ten minutes it ran. A write that names none costs nothing,
 * and an object the writes of another leave as it is is read no more for it
 * ({@link LEFT_ALONE}). A run's gate counts them ({@link datesReadRequests}).
 */
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { bulkJobSeconds } from '../../core/engine/bulkJobCost.js';
import { readRecordsById, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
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

/** Records a write that left alone all those it was read for counts for, at least: five such writes in a row, and it is read no more. */
const LEFT_ALONE_BY_A_WRITE = 40;

/** Reads of one object's records sent at once. */
const READS_AT_ONCE = 4;

/** How often what others changed is read again while a write is under way: a Bulk API job takes minutes. */
const READ_AGAIN_EVERY_MS = 30_000;

/**
 * How far apart two of these reads may be, from when the first began to when
 * the second ended: past it — this machine asleep, a read of minutes — what
 * others changed between them is not known, the end of the write covering it.
 */
const READS_APART_MS = 2 * READ_AGAIN_EVERY_MS;

/** Records one such read names at most: past them, which others changed is not known. */
const CHANGES_READ = 2_000;

/**
 * How long before the last date the org gave the records a read looks for
 * what others changed from: a transaction may end ten minutes after it dated
 * what it wrote.
 */
const CHANGES_READ_FROM_MS = 10 * 60_000;

/** What {@link ResumeStamps} reads of the journal of the run taken up, and writes to it. */
export interface ResumedJournal {
  /** The objects earlier parts created records of. */
  readonly createdBefore: ReadonlySet<string>;
  /** The object of a record an earlier part created; undefined for any other. */
  createdEarlier(targetId: string): string | undefined;
  /** How many records of an object earlier parts wrote, at least those they created; absent, not known. */
  earlierRecordsOf?(objectApiName: string): number;
  /**
   * Keep a line, written at once: the write it is about may be the last. One
   * said `first`, before what it is of goes, throws when it cannot be written.
   */
  keepStamps(line: string, first?: true): void;
}

/** How many records of an object the parts before `journal`'s may have created: any number where it does not say. */
const earlierRecordsIn = (journal: ResumedJournal, objectApiName: string): number =>
  journal.earlierRecordsOf?.(objectApiName) ?? Number.POSITIVE_INFINITY;

/**
 * `journal` as that of a part whose run follows others: `before`, the records
 * the runs it retries created, are of earlier parts too. A retry writes in a
 * journal of its own, which says nothing of them: an order whose refused item
 * it wrote read as changed since the run, and neither part could be removed.
 */
function withRunsBefore(
  journal: ResumedJournal,
  before: readonly ForgeRunObjectRecords[],
): ResumedJournal {
  if (before.length === 0) return journal;
  const objects = new Map(
    before.flatMap(({ objectApiName, ids }) => ids.map((id) => [keyOf(id), objectApiName])),
  );
  const created = new Map<string, number>();
  for (const objectApiName of objects.values()) {
    created.set(objectApiName, (created.get(objectApiName) ?? 0) + 1);
  }
  return {
    createdBefore: new Set([...journal.createdBefore, ...objects.values()]),
    createdEarlier: (id) => journal.createdEarlier(id) ?? objects.get(keyOf(id)),
    earlierRecordsOf: (objectApiName) =>
      (created.get(objectApiName) ?? 0) + earlierRecordsIn(journal, objectApiName),
    keepStamps: (line) => journal.keepStamps(line),
  };
}

/** A field, as {@link ResumeStamps} reads its describe. */
interface DescribedLookup {
  name: string;
  isReference: boolean;
  referenceTo?: string[];
}

/** The target, as {@link ResumeStamps} reads it. */
export interface StampedTarget {
  queryRecords(orgId: string, soql: string): Promise<ReadonlyArray<Record<string, unknown>>>;
  describeFields(orgId: string, objectApiName: string): Promise<readonly DescribedLookup[]>;
  /** The user the run writes as; without it, nothing is read. */
  runningUser?(orgId: string): Promise<string | undefined>;
}

/** The part under way, once it takes a run up. */
interface PartUnderWay {
  journal: ResumedJournal;
  target: StampedTarget;
  orgId: string;
  /** The user it writes as. */
  user: string;
}

/**
 * The requests the writes of one object take to read the dates of the records
 * above its rows, each under a record of its own of each object: what the gate
 * of a run that takes another up counts with its writes. An object whose records
 * they leave as they were is read no more ({@link LEFT_ALONE}), which only the
 * writes tell: counted so, a run whose every call dated the accounts of its
 * rows anew took a hundred times what it was let through for.
 *
 * @param writes - The rows of each of its Bulk API jobs, which last, and those sent by REST.
 * @param above - The lookups through which they read the records above it, at every level: see {@link ResumeStamps.withDatesRead}.
 */
export function datesReadRequests(
  { jobs, rest }: { jobs: readonly number[]; rest: number },
  above: number,
): number {
  const beforeAndAfter = (rows: number): number => 2 * Math.ceil(rows / RECORDS_PER_CALL);
  const asItLasts = (rows: number): number =>
    Math.floor((bulkJobSeconds(rows, 'save') * 1_000) / READ_AGAIN_EVERY_MS);
  return jobs.reduce(
    (sum, rows) => sum + above * (beforeAndAfter(rows) + asItLasts(rows)),
    above * beforeAndAfter(rest),
  );
}

/** What others changed as a write went, of the records it was read for. */
export interface ChangedByOthers {
  /** The keys of those someone else than the run's user changed. */
  records: Set<string>;
  /** The objects a read of such changes missed, or did not hold them all of. */
  unknownOf: Set<string>;
}

/** How the org dates a record of an object a write goes to or under. */
export interface StampOf extends Stamp {
  objectApiName: string;
}

/** Whether `sent` settled within `ms`. */
export async function settledWithin(sent: Promise<unknown>, ms: number): Promise<boolean> {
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
 * Add to `others` those of `before` someone else than the run's user has
 * changed since they were read: one request an object, whatever the number
 * of its records. Looked for from `YESTERDAY` by the org's clock at the
 * earliest, where a run that copied its source's dates found years-old ones.
 *
 * An object whose changes could not all be read is one none of whose
 * records the write is said to have dated: what the end of it would cover
 * is not known.
 */
async function readChangesOfOthers(
  { query, user }: Pick<ReadOfOthers, 'query' | 'user'>,
  before: ReadonlyMap<string, StampOf>,
  others: ChangedByOthers,
): Promise<void> {
  const objects = new Set<string>();
  let last = 0;
  for (const { objectApiName, at } of before.values()) {
    objects.add(objectApiName);
    last = Math.max(last, Date.parse(at) || 0);
  }
  const from = new Date(Math.max(0, last - CHANGES_READ_FROM_MS)).toISOString();
  for (const objectApiName of objects) {
    if (others.unknownOf.has(objectApiName)) continue;
    try {
      const changed = await query(
        `SELECT Id, LastModifiedDate FROM ${assertSoqlIdentifier(objectApiName)} ` +
          `WHERE SystemModstamp >= YESTERDAY AND SystemModstamp >= ${from} ` +
          `AND LastModifiedById != '${user}' LIMIT ${CHANGES_READ}`,
      );
      for (const { Id: id, LastModifiedDate: at } of changed) {
        if (typeof id !== 'string') continue;
        const found = before.get(keyOf(id));
        if (found && found.at !== at) others.records.add(keyOf(id));
      }
      if (changed.length >= CHANGES_READ) others.unknownOf.add(objectApiName);
    } catch {
      others.unknownOf.add(objectApiName);
    }
  }
}

/** What {@link changesOfOthersWhile} reads with. */
export interface ReadOfOthers {
  query(soql: string): Promise<ReadonlyArray<Record<string, unknown>>>;
  /** The user the write goes as. */
  user: string;
  /** When the read of the records before the write began, on this machine's clock. */
  readFrom: number;
  /** Read at each of these times beside what others changed: what is known since `since`, on this machine's clock. */
  alongside?(since: number, others: ChangedByOthers): Promise<void>;
}

/**
 * Wait for a write to settle, whatever it answers, and say which of `before`
 * someone else than its user changed meanwhile: read every half minute, an
 * object whose changes could not all be read, or read in time, said unknown.
 */
export async function changesOfOthersWhile(
  sent: Promise<unknown>,
  before: ReadonlyMap<string, StampOf>,
  org: ReadOfOthers,
): Promise<ChangedByOthers> {
  const others: ChangedByOthers = { records: new Set(), unknownOf: new Set() };
  let lastReadFrom = org.readFrom;
  /** Told late, what others changed since the last read is not known of any object. */
  const unlessLate = (): void => {
    if (Date.now() - lastReadFrom <= READS_APART_MS) return;
    for (const { objectApiName } of before.values()) others.unknownOf.add(objectApiName);
  };
  while (!(await settledWithin(sent, READ_AGAIN_EVERY_MS))) {
    const from = Date.now();
    await readChangesOfOthers(org, before, others);
    await org.alongside?.(lastReadFrom, others);
    unlessLate();
    lastReadFrom = from;
  }
  unlessLate();
  return others;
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
  /** The lookups of each object, as the gate of the part under way read them. */
  private readonly described = new Map<string, Promise<DescribedLookup[]>>();

  /** @param gone - Whether the target takes nothing more: it is asked nothing then. */
  constructor(private readonly gone: () => boolean) {}

  /**
   * Begin a part, over the journal of the run it takes up, if any, or its own
   * when it retries one: `before`, the records the runs it retries created.
   */
  async begin(
    own: ResumedJournal | undefined,
    target: StampedTarget,
    orgId: string,
    before: readonly ForgeRunObjectRecords[] = [],
  ): Promise<void> {
    this.part = undefined;
    this.writes = 0;
    this.leftAlone.clear();
    this.described.clear();
    const journal = own && withRunsBefore(own, before);
    if (!journal || journal.createdBefore.size === 0) return;
    const user = await target.runningUser?.(orgId).catch(() => undefined);
    if (user === undefined || !ID_RE.test(user)) return;
    journal.keepStamps(stampsKeptLine(user), true);
    this.part = { journal, target, orgId, user };
  }

  /**
   * `objects`, each with how many reads a call of its writes may take of the
   * dates of the records of the parts before, for the gate of the part under
   * way to count: one for each lookup and object it may name there, two
   * lookups of a case to accounts naming four hundred of them in a call, at
   * every level, an account and then its parent being two reads.
   */
  async withDatesRead<O extends { objectApiName: string }>(
    objects: readonly O[],
  ): Promise<ReadonlyArray<O & { datesRead?: number }>> {
    const { part } = this;
    if (!part) return objects;
    const lookupsOf = (objectApiName: string): Promise<DescribedLookup[]> =>
      this.lookupsKept(part, objectApiName);
    return Promise.all(
      objects.map(async (object) => {
        let datesRead = 0;
        let below = new Set([object.objectApiName]);
        for (let level = 0; level < LEVELS_READ; level++) {
          const lookups = (await Promise.all([...below].map(lookupsOf))).flat();
          const named = lookups
            .flatMap(({ referenceTo = [] }) => referenceTo)
            .filter((to) => part.journal.createdBefore.has(to));
          below = new Set(named);
          datesRead += named.length;
        }
        return datesRead > 0 ? { ...object, datesRead } : object;
      }),
    );
  }

  /** The objects the parts before created the records `ids` for, of the part under way. */
  objectsOf(ids: Iterable<string>): Set<string> {
    const { part } = this;
    return new Set(part ? [...ids].flatMap((id) => part.journal.createdEarlier(id) ?? []) : []);
  }

  /**
   * The reads one call of the part under way takes of those dates, before it
   * goes and after its answer, at most: of the records of the parts before its
   * rows name, and of those they hang from in turn, for a gate to count: no
   * more of an object than those parts wrote, two hundred contacts of one
   * account reading one. None of a part that takes nothing up.
   *
   * @param named - The object of the records each lookup of a row names, once a lookup.
   * @param rows - How many rows the call takes, each naming records of its own.
   */
  async readsAroundACall(named: Iterable<string>, rows: number): Promise<number> {
    const { part } = this;
    if (!part) return 0;
    const { createdBefore } = part.journal;
    const add = (to: Map<string, number>, objectApiName: string, times: number): void => {
      if (!createdBefore.has(objectApiName)) return;
      to.set(objectApiName, (to.get(objectApiName) ?? 0) + times);
    };
    const statements = (objectApiName: string, times: number): number =>
      Math.ceil(
        Math.min(rows * times, earlierRecordsIn(part.journal, objectApiName)) / RECORDS_PER_CALL,
      );
    let reads = 0;
    /** Per object, through how many paths a row reaches it: a read a level before the call, all at once after. */
    const reached = new Map<string, number>();
    let level = new Map<string, number>();
    for (const objectApiName of named) add(level, objectApiName, 1);
    for (let at = 1; at <= LEVELS_READ; at++) {
      const above = new Map<string, number>();
      for (const [objectApiName, times] of level) {
        reads += statements(objectApiName, times);
        add(reached, objectApiName, times);
        if (at === LEVELS_READ) continue;
        for (const { referenceTo = [] } of await this.lookupsKept(part, objectApiName)) {
          for (const to of referenceTo) add(above, to, times);
        }
      }
      level = above;
    }
    for (const [objectApiName, times] of reached) reads += statements(objectApiName, times);
    return reads;
  }

  /** {@link lookupsOf}, kept for the gate of the part under way, which asks it of each file. */
  private lookupsKept(part: PartUnderWay, objectApiName: string): Promise<DescribedLookup[]> {
    const lookups = this.described.get(objectApiName) ?? this.lookupsOf(part, objectApiName);
    this.described.set(objectApiName, lookups);
    return lookups;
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
    const readFrom = Date.now();
    const before = await this.aboveOf(part, written, rows);
    if (before.size === 0) return send();
    const write = ++this.writes;
    part.journal.keepStamps(foundBeforeLine(write, [...before.values()], new Date()), true);
    const keepAfter = (left: readonly Stamp[], lostAt?: Date): void =>
      part.journal.keepStamps(leftAfterLine(write, left, lostAt));
    const sent = send();
    const others = await changesOfOthersWhile(sent, before, {
      query: (soql) => part.target.queryRecords(part.orgId, soql),
      user: part.user,
      readFrom,
    });
    const moved = async (): Promise<StampOf[]> =>
      (await this.stampsOf(part, before)).filter(
        ({ id, at, by, objectApiName }) =>
          at !== before.get(keyOf(id))?.at &&
          keyOf(by) === keyOf(part.user) &&
          !others.records.has(keyOf(id)) &&
          !others.unknownOf.has(objectApiName),
      );
    try {
      const answer = await sent;
      const left = await moved();
      this.learn(written, before, new Set(left.map(({ id }) => keyOf(id))), others.unknownOf);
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
        const lookups = (await this.lookupsOf(part, objectApiName)).map(({ name }) => name);
        const { stamps, rows: read } = await this.read(part, objectApiName, ids.values(), lookups);
        for (const stamp of stamps) found.set(keyOf(stamp.id), stamp);
        for (const id of idsIn(read)) named.add(id);
      }
    }
    return found;
  }

  /** The lookups of `objectApiName` to the objects earlier parts created records of. */
  private async lookupsOf(
    { journal, target, orgId }: PartUnderWay,
    objectApiName: string,
  ): Promise<DescribedLookup[]> {
    try {
      const fields = await target.describeFields(orgId, objectApiName);
      return fields.filter(
        ({ isReference, referenceTo }) =>
          isReference && referenceTo?.some((to) => journal.createdBefore.has(to)),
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

  /** Count the records of each object a write of `written` left as they were, `unknownOf` apart. */
  private learn(
    written: string,
    before: ReadonlyMap<string, StampOf>,
    moved: ReadonlySet<string>,
    unknownOf: ReadonlySet<string>,
  ): void {
    const leftOf = new Map<string, number>();
    for (const [key, { objectApiName }] of before) {
      const left = leftOf.get(objectApiName) ?? 0;
      leftOf.set(objectApiName, left < 0 || moved.has(key) ? -1 : left + 1);
    }
    for (const [objectApiName, left] of leftOf) {
      if (unknownOf.has(objectApiName)) continue;
      const pair = `${written} ${objectApiName}`;
      const known = this.leftAlone.get(pair) ?? 0;
      const alone = known >= 0 && left >= 0;
      this.leftAlone.set(pair, alone ? known + Math.max(left, LEFT_ALONE_BY_A_WRITE) : -1);
    }
  }
}

/** The ids the values of `rows` hold. */
export function idsIn(rows: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    for (const value of Object.values(row)) {
      if (typeof value === 'string' && ID_RE.test(value)) ids.add(value);
    }
  }
  return ids;
}
