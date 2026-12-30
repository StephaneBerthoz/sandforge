/**
 * What tells, of the records of a clone, those someone else than its user
 * changed while it was still writing from those the target's own automation
 * dated anew.
 *
 * A removal reads a record modified after the run's end as changed since, and
 * keeps it. One modified before it was the run's, whoever had modified it: an
 * order a colleague completed while the clone went on under it was deleted
 * with the rest, and nothing said it. Who last modified a record is all the
 * org keeps, and it names two very different users: a colleague, and the one
 * an integration or a scheduled job of the org works as, which writes to
 * every record it is given. Kept for a colleague's, the records of the second
 * leave a clone nobody can take back.
 *
 * So a record someone else than the run's user was the last to modify stays,
 * said changed by someone, unless what the org answers shows the change was
 * its own:
 *
 * - its user is one the platform works as (`User.UserType`);
 * - it came in the save that created the record, or within
 *   {@link SAME_SAVE_MS} of it, before anyone can have opened it;
 * - its user wrote so to nearly every record of the run. Either to most
 *   records of one of its objects within {@link REACTS_WITHIN_MS} of their
 *   creation, which is a reaction, not a person: their changes that soon are
 *   the org's on any object, and all of them are on an object they changed
 *   nearly whole, a record the run wrote to again being reacted to again. Or,
 *   whatever the time, to nearly all of its records: of {@link MANY_RECORDS}
 *   or more over however many objects, of fewer over several.
 *
 * A change made once the run had ended proves nothing of a user who had
 * reacted to none of its records as it wrote: a colleague who changed the
 * last three tasks five seconds after their clone ended had them deleted for
 * having been so quick. It is no proof against anyone either: the records an
 * integration had not come to by then are left out of what it left alone, as
 * long as half of the run is left to tell by ({@link STILL_TELLING}).
 *
 * A run may write for hours after its last creation, or pause for as long: a
 * Real-Time session does both, and a team goes through the leads it brought
 * in meanwhile. So what someone else changed while the run wrote nothing is
 * theirs, whatever else they changed, and so is what they changed once it
 * had created its last record, but for who reacts to nearly each creation:
 * neither counts for or against them. Of a session, thirty leads a colleague
 * had gone through one by one were deleted as an automation's.
 *
 * Those the last rule takes are said, with the user, for a reader who knows
 * them for a colleague. It errs on keeping: a slower automation that wrote to
 * a part of the records only, or a run of a few, leaves records that stay
 * until the removal is told to take what changed. It errs the other way for a
 * colleague who changed nearly every record of the run before it ended, and
 * for a change something else than the run wrote over since: the org keeps the
 * last alone. What the run itself found changed as it wrote to its records
 * again is kept with the count (`changedBefore`). How many objects a run wrote
 * does not tell a person from a machine: asked for three, a clone of an
 * account and its cases, each dated anew eleven seconds after, kept them all.
 *
 * How many records each user was the last to modify is counted by the run
 * itself as it ends, in the dates it reads back anyway, and kept in its
 * journal and with its span (`ForgeWrittenBetween.lastModified`). A run of a
 * version before, one killed and one of the whole org kept none: the first
 * removal counts in what the org holds, and keeps what it counted with when
 * it ran (`ForgeRemovalSpan.counted`). The next one reads that and never
 * counts those records again: what is left is what the first kept, and says
 * nothing of who wrote to the rest. Its count forgotten, a second removal
 * kept for good, as a colleague's, 51 of 72 records nobody had changed.
 */
import type {
  ForgeChangeBefore,
  ForgeLastModified,
  ForgeRedatedByAutomation,
  ForgeRemovalCount,
} from '@sandforge/shared';
import * as z from 'zod';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { withinAPause, type Stretch } from '../sync/writingTimes.js';
import { SAME_SAVE_MS } from './sweepTies.js';

/**
 * How soon after a record was created an automation of the org is taken to
 * have reacted to it. As far as a removal reads past the end of a run its
 * machine's clock dated: an automation slower than that dates the last
 * records of a run after its end, where they were always kept.
 */
export const REACTS_WITHIN_MS = 10_000;

/** The part of an object's records, or of the run's, a user reacted to for it to be a reaction to them all. */
const NEARLY_ALL = 0.8;
/** Records of an object a user reacted to, at least: one or two may be a person's. */
const REACTED_RECORDS = 3;
/** The part of the run's records a user changed at any time for it to be the org's doing. */
const EVERY_RECORD = 0.95;
/**
 * The part of the run's records that still tell, those a user changed too late
 * to tell left out, for what they changed of these to be read as the org's: a
 * colleague who changed five of 23 as the run wrote and the other eighteen
 * twenty minutes later had changed all five of the five, and lost them.
 */
const STILL_TELLING = 0.5;
/** Of a run of that many, whatever it wrote: nobody goes through so many while it writes. */
const MANY_RECORDS = 20;
/** Of a run of fewer, how many, over how many objects. */
const FEW_RECORDS = { records: 5, objects: 3 } as const;

/** Users counted per object at most, those with the most records: one below them changed nearly all of nothing. */
const USERS_COUNTED = 10;

/** The kinds of user the platform itself works as. */
export const PLATFORM_USER_TYPES: ReadonlySet<string> = new Set([
  'AutomatedProcess',
  'CloudIntegrationUser',
]);

/** The tag of the line that keeps who last modified the records of a part, as it ended. */
const LAST_MODIFIED_TAG = 'y';

const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** Who last modified the records of a run, as its summary, its plan and its journal keep it. */
export const lastModifiedSchema = z.array(
  z.object({
    objectApiName: z.string().min(1),
    records: z.number().int().nonnegative(),
    by: z.array(
      z.object({
        userId: z.string().regex(/^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/),
        records: z.number().int().nonnegative(),
        soon: z.number().int().nonnegative(),
        late: z.number().int().nonnegative().optional(),
      }),
    ),
    before: z
      .array(z.object({ id: z.string().regex(RECORD_ID), at: z.string(), by: z.string() }))
      .optional()
      .catch(undefined),
  }),
);

/** What a removal counted, as the file, the history and the plan it is kept in hold it. */
export const removalCountSchema = z.object({
  parts: z.array(z.string().min(1).max(200)).min(1),
  lastModified: lastModifiedSchema,
});
const lineSchema = z.tuple([z.literal(LAST_MODIFIED_TAG), lastModifiedSchema]);

/** A user by the first fifteen characters of their id. */
const keyOf = (id: string): string => id.slice(0, 15);

/** A date the org gave, in epoch milliseconds; NaN for none. */
const epochOf = (value: unknown): number =>
  typeof value === 'string' ? Date.parse(value) : Number.NaN;

/** What the parts of a run cut and taken up counted as they ended, and how many records they created. */
export interface CountedByParts {
  lastModified: readonly ForgeLastModified[];
  created: number;
}

/** How many records `counted` counts: fewer than a run created, it does not tell of the whole run. */
export const countedRecords = (counted: readonly ForgeLastModified[]): number =>
  counted.reduce((sum, { records }) => sum + records, 0);

/** The line of the journal that keeps `counted`, what a part counted of its records as it ended. */
export function lastModifiedLine(counted: readonly ForgeLastModified[]): string {
  return JSON.stringify([LAST_MODIFIED_TAG, counted]);
}

/** What a line of a journal says of it; nothing for any other line, or one cut as it was written. */
export function lastModifiedOf(line: string): ForgeLastModified[] | undefined {
  if (!line.startsWith(`["${LAST_MODIFIED_TAG}"`)) return undefined;
  try {
    const read = lineSchema.safeParse(JSON.parse(line));
    return read.success ? read.data[1] : undefined;
  } catch {
    return undefined;
  }
}

/** The dates and users the org gives a record, as a read of it answers them. */
export interface LastChange {
  /** The id of the user who last modified it; absent where the org does not say. */
  modifier?: string;
  /** The id of the one who created it. */
  creator?: string;
  /** When it was created; NaN where the org does not say. */
  created: number;
  modified: number;
}

/** The columns a {@link LastChange} is read from. */
export const LAST_CHANGE_COLUMNS: readonly string[] = [
  'CreatedDate',
  'LastModifiedDate',
  'CreatedById',
  'LastModifiedById',
];

/** {@link LastChange} of a row read with {@link LAST_CHANGE_COLUMNS}. */
export function lastChangeOf(row: Readonly<Record<string, unknown>>): LastChange {
  const { LastModifiedById: modifier, CreatedById: creator } = row;
  return {
    ...(typeof modifier === 'string' ? { modifier } : {}),
    ...(typeof creator === 'string' ? { creator } : {}),
    created: epochOf(row.CreatedDate),
    modified: epochOf(row.LastModifiedDate),
  };
}

/** Whether a change came within `ms` of the record's creation. */
export const within = ({ created, modified }: LastChange, ms: number): boolean =>
  modified >= created && modified <= created + ms;

/** Whether the user who created a record was the last to modify it, as far as the org says. */
export const byItsCreator = ({ modifier, creator }: LastChange): boolean =>
  modifier === undefined || creator === undefined || keyOf(modifier) === keyOf(creator);

/** Of one object, what a user was the last to modify: as the run wrote, and once it had ended. */
interface ChangedBy {
  userId: string;
  records: number;
  soon: number;
  after: { records: number; soon: number };
}

/** Counts, record by record, who was the last to modify those of a run. */
export class LastModifiedCount {
  private readonly objects = new Map<string, { records: number; by: Map<string, ChangedBy> }>();

  private byAnother = false;

  /**
   * @param runUsers - The keys of the users the run wrote as, where all are
   *   known and the records are older than the run: who created one then says
   *   nothing of who wrote it. Absent, its creator stands for the run.
   */
  constructor(private readonly runUsers?: ReadonlySet<string>) {}

  /** Whether the run was the last to modify a record. */
  private byTheRun(change: LastChange): boolean {
    if (!this.runUsers) return byItsCreator(change);
    return change.modifier === undefined || this.runUsers.has(keyOf(change.modifier));
  }

  /** Count `records` of an object, changed by nobody the org names. */
  records(objectApiName: string, records: number): void {
    this.of(objectApiName).records += records;
  }

  private changed(objectApiName: string, change: LastChange, asItWrote: boolean): void {
    if (change.modifier === undefined) return;
    const { by } = this.of(objectApiName);
    const key = keyOf(change.modifier);
    let user = by.get(key);
    if (!user) {
      user = { userId: change.modifier, records: 0, soon: 0, after: { records: 0, soon: 0 } };
      by.set(key, user);
    }
    const of = asItWrote ? user : user.after;
    of.records++;
    if (within(change, REACTS_WITHIN_MS)) of.soon++;
  }

  /**
   * Count a record of a run that began at `since`, in a row read with
   * {@link LAST_CHANGE_COLUMNS}: one last modified before holds the dates and
   * the user of its source.
   */
  row(objectApiName: string, row: Readonly<Record<string, unknown>>, since: number): void {
    const change = lastChangeOf(row);
    this.records(objectApiName, 1);
    if (!(change.modified >= since)) return;
    this.changed(objectApiName, change, true);
    if (!this.byTheRun(change)) this.byAnother = true;
  }

  /** Count who last modified a record {@link records} counted, read once the run had ended. */
  since(objectApiName: string, change: LastChange, wrote: Wrote): void {
    if (!(change.modified >= wrote.start)) return;
    this.changed(objectApiName, change, whileCreating(wrote, change.modified));
    if (!this.byTheRun(change)) this.byAnother = true;
  }

  /** What is kept of what it counted: nothing when the run was the last to modify each record. */
  get kept(): { lastModified?: ForgeLastModified[] } {
    return this.byAnother ? { lastModified: this.counted } : {};
  }

  private of(objectApiName: string) {
    let object = this.objects.get(objectApiName);
    if (!object) {
      object = { records: 0, by: new Map() };
      this.objects.set(objectApiName, object);
    }
    return object;
  }

  /**
   * What it counted, per object. What a user changed once the run had ended,
   * or had created its last record, or while it wrote nothing, counts with
   * the rest when it came as soon after the creation as what they had reacted
   * to as the run wrote, and is left out (`late`) otherwise.
   */
  get counted(): ForgeLastModified[] {
    const reacted = new Set<string>();
    for (const { by } of this.objects.values()) {
      for (const [user, { soon }] of by) if (soon > 0) reacted.add(user);
    }
    return [...this.objects].map(([objectApiName, { records, by }]) => ({
      objectApiName,
      records,
      by: [...by]
        .map(([user, { userId, records: changed, soon, after }]) => {
          const more = reacted.has(user) ? after.soon : 0;
          const late = after.records - more;
          return {
            userId,
            records: changed + more,
            soon: soon + more,
            ...(late > 0 ? { late } : {}),
          };
        })
        .sort((a, b) => b.records - a.records)
        .slice(0, USERS_COUNTED),
    }));
  }
}

/** What the org does of its own through one user: on every object, or, past what it does right after a creation, on these. */
type Automation = 'everywhere' | ReadonlySet<string>;

/**
 * The users nearly every record of a run was last modified by, as `counted`
 * tells it, by key, each with the objects all their changes are read as the
 * org's on: see the module's comment.
 *
 * @param whole - Whether `counted` counts every record of the run: a part of
 *   them tells only of who came right after a creation.
 * @param toldBy - The least part of the records to tell that by, those a user
 *   changed too late to tell left out: a few opened as they came, and the
 *   rest gone through later, are a colleague's.
 */
export function automationAmong(
  counted: readonly ForgeLastModified[],
  whole: boolean,
  toldBy = 0,
): Map<string, Automation> {
  type Sum = { records: number; soon: number; late: number };
  const none: Sum = { records: 0, soon: 0, late: 0 };
  const plus = (sum: Sum, more: Sum): Sum => ({
    records: sum.records + more.records,
    soon: sum.soon + more.soon,
    late: sum.late + more.late,
  });
  const objects = new Map<string, { size: number; by: Map<string, Sum> }>();
  // The parts of a run cut and taken up each count their own records.
  for (const { objectApiName, records, by } of counted) {
    const object = objects.get(objectApiName) ?? { size: 0, by: new Map<string, Sum>() };
    objects.set(objectApiName, object);
    object.size += records;
    for (const { userId, records: changed, soon, late = 0 } of by) {
      const user = keyOf(userId);
      object.by.set(user, plus(object.by.get(user) ?? none, { records: changed, soon, late }));
    }
  }
  const sizes = [...objects.values()].map(({ size }) => size).filter((size) => size > 0);
  const all = sizes.reduce((sum, size) => sum + size, 0);
  /** Whether a user reacted to nearly all of `size` records, those they changed too late to tell left out. */
  const reactedTo = ({ soon, late }: Sum, size: number): boolean =>
    soon >= REACTED_RECORDS && size - late >= size * toldBy && soon >= (size - late) * NEARLY_ALL;
  const automation = new Map<string, Automation>();
  for (const user of new Set([...objects.values()].flatMap(({ by }) => [...by.keys()]))) {
    const theirs = [...objects].map(([name, { size, by }]) => ({
      name,
      size,
      sum: by.get(user) ?? none,
    }));
    const total = theirs.reduce((sum, object) => plus(sum, object.sum), none);
    const told = all - total.late;
    const everywhere =
      whole &&
      told >= all * STILL_TELLING &&
      total.records >= told * EVERY_RECORD &&
      (told >= MANY_RECORDS ||
        (total.records >= FEW_RECORDS.records && sizes.length >= FEW_RECORDS.objects));
    if (everywhere) automation.set(user, 'everywhere');
    else if (reactedTo(total, all) || theirs.some(({ sum, size }) => reactedTo(sum, size))) {
      const nearlyWhole = theirs.filter(
        ({ sum, size }) => sum.records > 0 && sum.records >= (size - sum.late) * NEARLY_ALL,
      );
      automation.set(user, new Set(nearlyWhole.map(({ name }) => name)));
    }
  }
  return automation;
}

/** Those of {@link automationAmong} who react to the creations, told by half of the records or more. */
const reactingAmong = (counted: readonly ForgeLastModified[]): Map<string, Automation> =>
  automationAmong(counted, false, STILL_TELLING);

/** A part of a run, by the name every removal of the run gives it. */
export interface RunPartNamed {
  /** Its place in the run's journal; in the panel, the run it is, by its id. */
  part: string;
  /**
   * How many records it created per object, whatever its removals took since.
   * Absent where that is not known any more: once a removal wrote, what is
   * left of it is not counted.
   */
  created?: ReadonlyArray<{ readonly objectApiName: string; readonly count: number }>;
  /** Of one that wrote over records it had not created, what tells of those: {@link WroteOver}. */
  wroteOver?: WroteOver;
}

/**
 * What tells of the records a run wrote over, for the removal of those it
 * created: who changed nearly everything it wrote is told by both, and the
 * few records it created prove nobody the org's automation
 * (`WrittenOverChanges`).
 */
export interface WroteOver {
  /** Be handed who had last modified what the run created. */
  createdBy(counted: readonly ForgeLastModified[]): void;
  /** Who had last modified everything it wrote, read from the org the first time it is asked. */
  counted(): Promise<readonly ForgeLastModified[]>;
}

/**
 * The name the count of what a part created alone is kept by, where it wrote
 * over others too: no later removal reads it for a count of the whole part.
 */
export const createdAlone = (part: string): string => `${part} (created)`;

/**
 * What the counts the removals of a run made tell of the records of `parts`:
 * each of them, and all of them as one. One that leaves out some of the parts
 * tells only of who came right after a creation: six records a colleague went
 * through, the last part of a run taken up, tell nothing of what he changed
 * of the 82 before.
 */
export function countsTelling(
  counts: readonly ForgeRemovalCount[],
  parts: readonly string[],
): Array<{ records: readonly ForgeLastModified[]; whole: boolean }> {
  const all: ForgeRemovalCount = {
    parts: counts.flatMap((count) => count.parts),
    lastModified: counts.flatMap((count) => count.lastModified),
  };
  return [...counts, all].map(({ parts: counted, lastModified }) => ({
    records: lastModified,
    whole: parts.length > 0 && parts.every((part) => counted.includes(part)),
  }));
}

/** For each of an object's records, by its place among them, who created and last modified it. */
export class PlaceChanges {
  private readonly users: string[] = [''];
  private readonly places = new Map<string, number>();
  private modifiers = new Uint32Array(0);
  private creators = new Uint32Array(0);
  private created = new Float64Array(0);

  private indexOf(user: string | undefined): number {
    if (user === undefined) return 0;
    let index = this.places.get(user);
    if (index === undefined) {
      index = this.users.push(user) - 1;
      this.places.set(user, index);
    }
    return index;
  }

  set(place: number, change: LastChange): void {
    if (place >= this.created.length) {
      const size = Math.max(place + 1, this.created.length * 2, 64);
      const modifiers = new Uint32Array(size);
      modifiers.set(this.modifiers);
      const creators = new Uint32Array(size);
      creators.set(this.creators);
      const created = new Float64Array(size).fill(Number.NaN);
      created.set(this.created);
      [this.modifiers, this.creators, this.created] = [modifiers, creators, created];
    }
    this.modifiers[place] = this.indexOf(change.modifier);
    this.creators[place] = this.indexOf(change.creator);
    this.created[place] = change.created;
  }

  /** Those of the record at `place`, last modified `modified`; its users absent for one never read. */
  at(place: number, modified: number): LastChange {
    if (place >= this.created.length) return { created: Number.NaN, modified };
    const modifier = this.users[this.modifiers[place]];
    const creator = this.users[this.creators[place]];
    return {
      ...(modifier ? { modifier } : {}),
      ...(creator ? { creator } : {}),
      created: this.created[place],
      modified,
    };
  }
}

/** When a part of the run wrote, on the org's clock. */
export interface Wrote {
  start: number;
  end: number;
  /** When it was not writing in between, where that is known (`WritingTimes`). */
  pauses?: readonly Stretch[];
  /** When it had created its last record, where it is known to have written on after. */
  createdUntil?: number;
}

/**
 * Whether `at` falls while a run was creating its records, and not in one of
 * its pauses: only then does how many of them someone else changed tell the
 * org's automation from a person.
 */
function whileCreating({ end, createdUntil = end, pauses }: Wrote, at: number): boolean {
  return at <= Math.min(end, createdUntil) && !withinAPause(pauses, at);
}

/**
 * Whether someone else than the user of the run was the last to modify a
 * record, between its first write and its last: after the save that made it,
 * and not the user that made it, a run taken up by another writing as them.
 * One last modified before the run holds the date and the user of its source.
 */
function byAnother(change: LastChange, wrote: Wrote, runUser: string | undefined): boolean {
  const { modifier, creator, created, modified } = change;
  if (modifier === undefined || keyOf(modifier) === runUser) return false;
  if (!(modified >= wrote.start && modified <= wrote.end)) return false;
  if (!(created >= wrote.start)) return true;
  if (within(change, SAME_SAVE_MS)) return false;
  return creator === undefined || keyOf(creator) !== keyOf(modifier);
}

/** Tells, as a removal reads the records of a run, whose the last change of each was. */
export class ChangesWhileWriting {
  private readonly automation: Array<ReadonlyMap<string, Automation>>;
  /** Of {@link automation}, those who react to the creations: see {@link reactingAmong}. */
  private readonly reacting: Array<ReadonlyMap<string, Automation>>;
  /** By key, whether the platform works as each user the org was asked of. */
  private readonly asked = new Map<string, boolean>();
  private user?: string;
  private readonly readUser: () => Promise<string | undefined>;
  private readonly runUsers?: ReadonlySet<string>;
  /**
   * What the run found changed of a record before it wrote to it again, by
   * object and by its key (`changedBefore`): of one the run alone wrote to
   * since, whose last change says nothing of it.
   */
  before: ReadonlyMap<string, ReadonlyMap<string, readonly ForgeChangeBefore[]>> = new Map();

  /**
   * @param counted - What each count made of the run's records says, the
   *   run's own and the removal's.
   * @param run - The key of the user the run wrote as; where the run kept
   *   none, `read` tells it, asked once someone else shows. Of a rewind,
   *   which another user may have taken up, the keys of all it wrote as.
   */
  constructor(
    private readonly org: Pick<OrgSession, 'query'>,
    counted: ReadonlyArray<{ records: readonly ForgeLastModified[]; whole: boolean }>,
    run: {
      runUser?: string | undefined;
      read: () => Promise<string | undefined>;
      runUsers?: ReadonlySet<string>;
    },
  ) {
    this.automation = counted.map(({ records, whole }) => automationAmong(records, whole));
    this.reacting = counted.map(({ records }) => reactingAmong(records));
    this.user = run.runUser;
    this.readUser = run.read;
    if (run.runUsers) this.runUsers = run.runUsers;
  }

  /** {@link byAnother}, of a run that wrote as several too. */
  private anothers(change: LastChange, wrote: Wrote): boolean {
    if (change.modifier !== undefined && this.runUsers?.has(keyOf(change.modifier))) return false;
    return byAnother(change, wrote, this.user);
  }

  /**
   * Ask what is not known yet to tell whose `changes` are: who the run wrote
   * as, and whether the platform works as those who made them. Nothing is
   * asked of the org for changes that are the run's, or its automation's.
   */
  async learn(
    changes: Iterable<readonly [change: LastChange, objectApiName: string, wrote: Wrote]>,
  ): Promise<void> {
    const unknown = new Map<string, string>();
    for (const [change, objectApiName, wrote] of changes) {
      const { modifier } = change;
      if (modifier === undefined || this.asked.has(keyOf(modifier))) continue;
      if (!this.anothers(change, wrote) || this.automations(change, objectApiName, wrote)) continue;
      unknown.set(keyOf(modifier), modifier);
    }
    if (unknown.size === 0) return;
    if (this.user === undefined) {
      this.user = await this.readUser();
      if (this.user !== undefined) unknown.delete(this.user);
      if (unknown.size === 0) return;
    }
    for (const key of unknown.keys()) this.asked.set(key, false);
    try {
      for (const row of await readRecordsById(
        this.org,
        'User',
        ['UserType'],
        [...unknown.values()],
      )) {
        if (typeof row.Id !== 'string') continue;
        this.asked.set(keyOf(row.Id), PLATFORM_USER_TYPES.has(String(row.UserType)));
      }
    } catch {
      // Not told: each is taken for someone.
    }
  }

  /**
   * Whether the user who made a change is one the org's automation works as,
   * for all the counts say, and the change one of its: right after the record
   * was created, or on an object it changed nearly whole. Never the user who
   * created the record: the one the run wrote as, where the run kept none,
   * was the last to modify each record it had just created. But for a run all
   * of whose users are known: an integration brings in the records it then
   * goes on writing to.
   */
  reacted(change: LastChange, objectApiName: string, among = this.automation): boolean {
    if (change.modifier === undefined) return false;
    const user = keyOf(change.modifier);
    if (user === this.user || this.runUsers?.has(user)) return false;
    if (!this.runUsers && change.creator !== undefined && keyOf(change.creator) === user) {
      return false;
    }
    return among.some((users) => {
      const of = users.get(user);
      return (
        of !== undefined &&
        (of === 'everywhere' || of.has(objectApiName) || within(change, REACTS_WITHIN_MS))
      );
    });
  }

  /**
   * {@link reacted}, for a change made before the run ended: never while it
   * wrote nothing, and once it had created its last record only for who
   * reacts to its creations. An automation that dates a record anew follows a
   * write; when a person goes through the records is all that tells them from
   * one.
   */
  private automations(change: LastChange, objectApiName: string, wrote: Wrote): boolean {
    if (withinAPause(wrote.pauses, change.modified)) return false;
    const creating = whileCreating(wrote, change.modified);
    return this.reacted(change, objectApiName, creating ? this.automation : this.reacting);
  }

  /** {@link reacted}, for a change no later than {@link REACTS_WITHIN_MS} after the record was created. */
  reactedSoon(change: LastChange, objectApiName: string): boolean {
    return within(change, REACTS_WITHIN_MS) && this.reacted(change, objectApiName);
  }

  /** Tell by one more count of the run's records, read since what was asked. */
  count(records: readonly ForgeLastModified[], whole: boolean): void {
    this.automation.push(automationAmong(records, whole));
    this.reacting.push(reactingAmong(records));
  }

  /**
   * The change of a record as the run wrote, once {@link learn} was told of
   * it: `paused` for one the run's own user made between two of its calls, by
   * hand then.
   */
  whose(
    change: LastChange,
    objectApiName: string,
    wrote: Wrote,
  ): 'run' | 'automation' | 'someone' | 'paused' {
    if (!this.anothers(change, wrote)) {
      return withinAPause(wrote.pauses, change.modified) ? 'paused' : 'run';
    }
    if (this.asked.get(keyOf(change.modifier ?? '')) === true) return 'run';
    return this.automations(change, objectApiName, wrote) ? 'automation' : 'someone';
  }
}

/** `redated`, with one more record that `user` was the last to modify, once the run had ended or before. */
export function redatedAlso(
  redated: ForgeRedatedByAutomation | undefined,
  user: string,
  ended: boolean,
): ForgeRedatedByAutomation {
  const { count, users, afterRun = 0 } = redated ?? { count: 0, users: [] };
  const after = afterRun + (ended ? 1 : 0);
  return {
    count: count + 1,
    users: users.includes(user) ? users : [...users, user],
    ...(after > 0 ? { afterRun: after } : {}),
  };
}

/** What two calls told of the same object's records an automation dated anew, as one. */
export function redatedMerged(
  into: ForgeRedatedByAutomation | undefined,
  from: ForgeRedatedByAutomation,
): ForgeRedatedByAutomation {
  if (!into) return from;
  const after = (into.afterRun ?? 0) + (from.afterRun ?? 0);
  return {
    count: into.count + from.count,
    users: [...new Set([...into.users, ...from.users])],
    ...(after > 0 ? { afterRun: after } : {}),
  };
}

/**
 * The names of the users `ids` names, by user Id, as the org gives them; a
 * read that fails leaves them named by their Id.
 */
export async function userNamesOf(
  org: Pick<OrgSession, 'query'>,
  ids: Iterable<string>,
): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  const asked = [...new Set(ids)].sort();
  if (asked.length === 0) return names;
  try {
    for (const row of await readRecordsById(org, 'User', ['Name'], asked)) {
      if (typeof row.Id === 'string' && typeof row.Name === 'string') names[row.Id] = row.Name;
    }
  } catch {
    // Unread: the users stay named by their Id.
  }
  return names;
}

/**
 * The names of the users a removal, or its sweep, says it read as the
 * target's automation, for who reads its result: only that reader knows one
 * of them for a colleague. The org is asked nothing when it names none.
 *
 * @param known - Names read already, a removal's own as those of its sweep
 *   are read: given back with the rest, and not asked again.
 */
export async function automationNames(
  org: Pick<OrgSession, 'query'>,
  objects: ReadonlyArray<{ redatedByAutomation?: ForgeRedatedByAutomation }>,
  known?: Readonly<Record<string, string>>,
): Promise<{ userNames?: Record<string, string> }> {
  const users = objects
    .flatMap(({ redatedByAutomation }) => redatedByAutomation?.users ?? [])
    .filter((user) => known?.[user] === undefined);
  if (users.length === 0) return known ? { userNames: { ...known } } : {};
  return { userNames: { ...known, ...(await userNamesOf(org, users)) } };
}

/** A record a sweep found that the target's automation made for the run, with who last changed it. */
export interface FoundRecord {
  creator: string;
  created: number;
  modifiedBy?: string;
  modified: number;
}

/** Whose the last change of a record a sweep found was, where that is not the run's own doing: only the first keeps it. */
export type FoundChange = 'someone' | 'automation';

/** Of the run's own records, how many objects', and how many of each, are read to tell who writes to them all. */
const READ_OF_THE_RUN = { objects: 5, records: 200 } as const;

/**
 * {@link ChangesWhileWriting} for what a sweep found beside the run's records,
 * told by what the run counted as it ended and by the records found
 * themselves. Where neither proves a user that shows the org's automation, a
 * few of the run's own records are read, which that user then changed too: a
 * run of a version before counted nothing, and a flow may have made one task.
 *
 * @param run - The records the run created, the user it wrote as, when it
 *   wrote, and what it counted as it ended; whether an earlier removal took
 *   some of its records, and what its removals counted of them; and what an
 *   earlier sweep counted of what is found, once one ran: what is left of
 *   either is what they kept, or were refused, and tells nothing.
 * @returns With what tells them, what was counted of what was found, for the
 *   next sweep.
 */
export async function changesOfFound(
  org: Pick<OrgSession, 'query'>,
  found: ReadonlyMap<string, readonly FoundRecord[]>,
  run: {
    created: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>;
    user: string;
    wrote: Wrote;
    lastModified?: readonly ForgeLastModified[] | undefined;
    removals: readonly ForgeRemovalCount[];
    removedBefore: boolean;
    sweptBefore?: readonly ForgeLastModified[];
  },
): Promise<{ changes: ChangesWhileWriting; counted?: ForgeLastModified[] }> {
  const { wrote, lastModified = [], removals, sweptBefore } = run;
  const created = run.created.reduce((sum, { ids }) => sum + ids.length, 0);
  const now = new LastModifiedCount();
  const asked: Array<[LastChange, string, Wrote]> = [];
  for (const [objectApiName, rows] of found) {
    now.records(objectApiName, rows.length);
    for (const row of rows) {
      const change = changeOfFound(row);
      now.since(objectApiName, change, wrote);
      asked.push([change, objectApiName, wrote]);
    }
  }
  const changes = new ChangesWhileWriting(
    org,
    [
      ...[lastModified, removals.flatMap((count) => count.lastModified)].map((records) => ({
        records,
        whole: countedRecords(records) >= created,
      })),
      { records: sweptBefore ?? now.counted, whole: false },
    ],
    { runUser: keyOf(run.user), read: async () => run.user },
  );
  await changes.learn(asked);
  const { lastModified: counted } = sweptBefore ? {} : now.kept;
  const told = { changes, ...(counted ? { counted } : {}) };
  if (run.removedBefore) return told;
  const untold = asked.some(
    ([change, object]) =>
      changes.whose(change, object, wrote) === 'someone' ||
      (change.modified > wrote.end &&
        change.modifier !== undefined &&
        keyOf(change.modifier) !== keyOf(run.user) &&
        within(change, REACTS_WITHIN_MS) &&
        !changes.reactedSoon(change, object)),
  );
  if (!untold) return told;
  const ofTheRun = new LastModifiedCount();
  const most = [...run.created]
    .sort((a, b) => b.ids.length - a.ids.length)
    .slice(0, READ_OF_THE_RUN.objects);
  for (const { objectApiName, ids } of most) {
    try {
      const rows = await readRecordsById(
        org,
        objectApiName,
        LAST_CHANGE_COLUMNS,
        ids.slice(0, READ_OF_THE_RUN.records),
      );
      ofTheRun.records(objectApiName, rows.length);
      for (const row of rows) ofTheRun.since(objectApiName, lastChangeOf(row), wrote);
    } catch {
      // An object that does not say who changed its records tells nothing.
    }
  }
  changes.count(ofTheRun.counted, false);
  return told;
}

/** {@link LastChange} of a record a sweep found. */
const changeOfFound = ({ creator, created, modifiedBy, modified }: FoundRecord): LastChange => ({
  ...(modifiedBy !== undefined ? { modifier: modifiedBy } : {}),
  creator,
  created,
  modified,
});

/**
 * Whose the last change of a record a sweep found was: someone's, made while
 * the run wrote; or the target's automation's, made then or, though the run
 * had ended, right after the record was created. Nothing where the dates tell
 * it alone.
 */
export function foundChangeOf(
  changes: ChangesWhileWriting,
  objectApiName: string,
  row: FoundRecord,
  wrote: Wrote,
): FoundChange | undefined {
  const change = changeOfFound(row);
  const whose = changes.whose(change, objectApiName, wrote);
  if (whose === 'someone' || whose === 'automation') return whose;
  return change.modified > wrote.end && changes.reactedSoon(change, objectApiName)
    ? 'automation'
    : undefined;
}
