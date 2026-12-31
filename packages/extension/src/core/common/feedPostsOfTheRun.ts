/**
 * The posts Salesforce adds to a feed by itself as a run writes: that of a
 * record created, under the record (`CreateRecordEvent`), that of an email,
 * under its case (`EmailMessageEvent`), and those of a comment, of an activity
 * and of an article attached, under theirs.
 *
 * A copy sent the source's own beside them. Read after a clone of cases on a
 * real org, the feed of each held every entry twice: six posts of emails for
 * three emails, and two of its creation, one dated as in the source, the other
 * at the hour of the run.
 *
 * So the one read stands for the one Salesforce wrote: linked to it, as the
 * task of an email is, and never sent, with the comments people left on it
 * hung from there. Found in the target rather than supposed, as Salesforce
 * posts the creation of a case and not that of an account: one it wrote none
 * for goes as any post does.
 *
 * And by what it tells of, not by its place: the post read of an email stands
 * for the one Salesforce wrote for the copy of that email. A run does not write
 * its emails in the order the source did — one refused for its address goes
 * again after the others, one not at all —, and taken in their order the posts
 * hung what people answered on an email under the post of the next one. Where
 * either org leaves which email a post tells of unsaid (`whatPostsTellOf.ts`),
 * the post is sent as read, its comments with it, and the run says so.
 *
 * The feed goes after the records it tells of (`emailWriteEdges`), whose posts
 * are there by then.
 */

import type { FeedPostsNotLookedUp } from '@sandforge/shared';
import { logger } from '../../logger.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import {
  FEED_ITEM,
  RECORD_CREATED_POST,
  writtenWithWords,
  type SoqlQuery,
} from './platformRecords.js';
import { ReadCutShortError } from './soqlQueryHelper.js';
import {
  OBJECTS_TOLD_OF,
  keyOfRecord,
  postsUnder,
  readsUnder,
  tellsOfARecordUnder,
  tiedPosts,
  toldOfUnder,
  whatPostsTellOf,
  type MayBeToldOf,
  type PostMade,
} from './whatPostsTellOf.js';

type Row = Readonly<Record<string, unknown>>;

/** A feed item's lookup at the record it is under. */
const PARENT = RECORD_CREATED_POST.parent;

/** The column that says what a post tells of. */
const TYPE = RECORD_CREATED_POST.field;

/** The objects whose records of the run count here: a post, and what makes Salesforce add one. */
const TOLD_OF_IN_A_FEED: ReadonlySet<string> = new Set([FEED_ITEM, ...OBJECTS_TOLD_OF]);

/** Whether a post holds words of its own, which the one Salesforce wrote would not say. */
const saysSomething = ({ Body: body }: Row): boolean =>
  typeof body === 'string' && body.trim() !== '';

/**
 * Which post of Salesforce's `row`, a feed item with its parent's id in the
 * target, may stand for: its type, or nothing. The words of the post of an
 * email or of a comment are the record's, which the run copies; those of the
 * post of a creation are someone's.
 */
function postOf(row: Row): string | undefined {
  if (typeof row[PARENT] !== 'string' || row[PARENT] === '') return undefined;
  const type = row[TYPE];
  if (typeof type !== 'string') return undefined;
  if (tellsOfARecordUnder(type)) return type;
  return type === RECORD_CREATED_POST.value && !saysSomething(row) ? type : undefined;
}

/** A row that may stand for a post of Salesforce's: its place, the record it is under, and its own id when it has one. */
interface Candidate {
  readonly index: number;
  readonly parent: string;
  readonly own?: string;
}

/** The rows of `records` that may stand for a post of Salesforce's, by type. */
function candidatesOf(records: readonly Row[]): Map<string, Candidate[]> {
  const byType = new Map<string, Candidate[]>();
  records.forEach((row, index) => {
    const type = postOf(row);
    if (type === undefined) return;
    const { Id: id } = row;
    const candidate = {
      index,
      parent: String(row[PARENT]),
      ...(typeof id === 'string' ? { own: keyOfRecord(id) } : {}),
    };
    const others = byType.get(type);
    if (others) others.push(candidate);
    else byType.set(type, [candidate]);
  });
  return byType;
}

/** The records rows are under, each once. */
const parentsOf = (rows: readonly Candidate[]): string[] => [
  ...new Set(rows.map(({ parent }) => parent)),
];

/** How many of these feed items the platform may write itself. */
export function feedPostsMaybe(records: readonly Row[]): number {
  return [...candidatesOf(records).values()].reduce((sum, rows) => sum + rows.length, 0);
}

/** The reads of the target `held` makes at most for these feed items, for a run's gate to count. */
export function feedPostReads(records: readonly Row[]): number {
  let reads = 0;
  for (const [type, rows] of candidatesOf(records)) {
    reads += readsUnder(type, parentsOf(rows).length);
  }
  return reads;
}

/** The feed a run copies, where it reads it. */
export interface FeedRead {
  /** Each row as its source holds it, by the place of the row sent: its id and that of the record it is under. */
  readonly rows: readonly Row[];
  /**
   * The record each post of `type` under these records of the source tells of,
   * by the post's id. Left out by a run that cannot ask the source, which then
   * says of no post what it tells of.
   */
  readonly tellOf?: (
    type: string,
    parents: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  /**
   * The record of the target that is the copy of this one of the source, once
   * the run has one: of an email, and of a post when {@link FeedPostsOfTheRun}
   * is told of the run's records by `isACopy`.
   */
  readonly copyOf: (sourceId: string) => string | undefined;
}

/** {@link FeedRead.tellOf} of a source asked by `query`; none of a run that cannot ask it. */
export function tellOfIn(query: SoqlQuery | undefined): Pick<FeedRead, 'tellOf'> {
  return query ? { tellOf: (type, parents) => whatPostsTellOf(query, type, parents) } : {};
}

/** One for a run, shared by the pages and the calls it writes its feed in. */
export class FeedPostsOfTheRun {
  /** The posts of the target one read stands for already. */
  private readonly taken = new Set<string>();
  /** The posts, and the records Salesforce adds one for, that the run wrote, as {@link wrote} was told. */
  private readonly written = new Set<string>();
  /** The rows sent as read as the target's posts could not be looked up, and why. */
  private asRead: FeedPostsNotLookedUp | undefined;
  /** The rows sent as read as what each tells of could not be told, where Salesforce wrote such posts. */
  private untied = 0;
  /** The rows of a simulation that may stand for a post of Salesforce's. */
  private maybe = 0;

  /**
   * @param isACopy - Whether the record of this id in the target is one the run
   *   wrote, or one it goes on from. Left out by a run that tells {@link wrote}
   *   of each instead.
   */
  constructor(private readonly isACopy?: (targetId: string) => boolean) {}

  /** Keep in mind a record the run wrote, when it is a post or one Salesforce adds a post for. */
  wrote(objectApiName: string, targetId: string): void {
    if (TOLD_OF_IN_A_FEED.has(objectApiName)) this.written.add(keyOfRecord(targetId));
  }

  /**
   * The posts Salesforce wrote in the target that rows of `records` stand for,
   * by the index of each. None for an object that is no feed. When they cannot
   * be looked up, none either: each row goes as read, which {@link said} tells,
   * and so does one that stands for one of them, but which cannot be told.
   *
   * @param records - The rows as they would be sent, their parent's id the
   *   target's. One that has an `Id` the target holds there stands for that post,
   *   as in a sandbox made of the source.
   * @param read - The same rows in the source, and what its posts tell of.
   */
  async held(
    query: SoqlQuery,
    objectApiName: string,
    records: readonly Row[],
    read: FeedRead,
  ): Promise<Map<number, string>> {
    const held = new Map<number, string>();
    if (objectApiName !== FEED_ITEM) return held;
    for (const [type, rows] of candidatesOf(records)) {
      try {
        const there = new Map<string, PostMade[]>();
        for (const [parent, posts] of await postsUnder(query, type, parentsOf(rows))) {
          const added = posts.filter(({ id }) => !this.ofTheRun(id));
          if (added.length > 0) there.set(parent, added);
        }
        const left = this.ofTheirOwnId(rows, there, held);
        const more = tellsOfARecordUnder(type)
          ? await this.byWhatTheyTellOf(query, type, left, there, read)
          : this.ofTheirCreation(left, there);
        for (const [index, post] of more) held.set(index, post);
      } catch (err: unknown) {
        if (err instanceof ReadCutShortError) throw err;
        this.asRead = {
          records:
            (this.asRead?.records ?? 0) + rows.filter(({ index }) => !held.has(index)).length,
          why: this.asRead?.why ?? extractErrorMessage(err),
        };
      }
    }
    return held;
  }

  /** Count the rows a simulation would send that a run may link instead: it writes nothing, so nothing is posted. */
  simulated(objectApiName: string, records: readonly Row[]): void {
    if (objectApiName === FEED_ITEM) this.maybe += feedPostsMaybe(records);
  }

  /** What the line of an object says of its rows: those a simulation could not tell, those sent as read. */
  note(objectApiName: string): string {
    if (objectApiName !== FEED_ITEM) return '';
    return [...(this.maybe > 0 ? [feedPostsMaybeWords(this.maybe)] : []), ...this.said()]
      .map((words) => `, ${words}`)
      .join('');
  }

  /** What is said of the rows sent as read that may stand beside a post of Salesforce's: a sentence a reason. */
  said(): string[] {
    return [
      ...(this.asRead ? [feedPostsUnreadWords(this.asRead.records, this.asRead.why)] : []),
      ...(this.untied > 0 ? [feedPostsUntiedWords(this.untied)] : []),
    ];
  }

  /** The rows sent as read as the target's posts could not be looked up, and why; undefined of none. */
  get notLookedUp(): FeedPostsNotLookedUp | undefined {
    return this.asRead;
  }

  /** The rows sent as read as what each tells of could not be told, where Salesforce wrote such posts. */
  get notTied(): number {
    return this.untied;
  }

  /** Whether the run wrote the record of this id in the target. */
  private ofTheRun(targetId: string): boolean {
    return this.written.has(keyOfRecord(targetId)) || this.isACopy?.(targetId) === true;
  }

  /** The rows left once each whose own post the target holds, among `there`, stands for it, in `held`. */
  private ofTheirOwnId(
    rows: readonly Candidate[],
    there: ReadonlyMap<string, readonly PostMade[]>,
    held: Map<number, string>,
  ): Candidate[] {
    const byKey = new Map(
      [...there.values()].flatMap((posts) => posts.map(({ id }) => [keyOfRecord(id), id] as const)),
    );
    return rows.filter(({ index, own }) => {
      const post = own === undefined ? undefined : byKey.get(own);
      if (post === undefined) return true;
      this.taken.add(keyOfRecord(post));
      held.set(index, post);
      return false;
    });
  }

  /** The post of the creation of the record each row is under, one a record: the last one there. */
  private ofTheirCreation(
    rows: readonly Candidate[],
    there: ReadonlyMap<string, readonly PostMade[]>,
  ): Map<number, string> {
    const linked = new Map<number, string>();
    for (const { index, parent } of rows) {
      const posts = [...(there.get(keyOfRecord(parent)) ?? [])].sort(
        (a, b) => order(String(a.at), String(b.at)) || order(a.id, b.id),
      );
      const last = posts.at(-1);
      if (last === undefined || posts.some(({ id }) => this.taken.has(keyOfRecord(id)))) continue;
      this.taken.add(keyOfRecord(last.id));
      linked.set(index, last.id);
    }
    return linked;
  }

  /**
   * The post each row stands for by what it tells of: that of the target on the
   * copy of the email, the comment, the activity or the article the row tells
   * of in the source. A row whose record the run copied none of goes as any
   * post does, Salesforce having written nothing for it. So does one that
   * cannot be told, counted where Salesforce wrote a post under the same record
   * that no other row stands for ({@link notTied}).
   *
   * @param there - The posts of `type` the target holds that the run did not
   *   write, by the record each is under.
   */
  private async byWhatTheyTellOf(
    query: SoqlQuery,
    type: string,
    rows: readonly Candidate[],
    there: ReadonlyMap<string, readonly PostMade[]>,
    { rows: sources, tellOf, copyOf }: FeedRead,
  ): Promise<Map<number, string>> {
    const linked = new Map<number, string>();
    if (!rows.some(({ parent }) => there.has(keyOfRecord(parent)))) return linked;
    const toldOf = await toldOfUnder(query, type, parentsOf(rows));
    const pairs = [...(await this.toldInTheSource(type, rows, sources, tellOf))];
    const told = new Map(pairs.map(([post, record]) => [keyOfRecord(post), record]));
    /** The records of the target whose post the run has linked already, on an earlier page or in the run it goes on from. */
    const linkedBefore = new Set(
      pairs.flatMap(([post, record]) => {
        const [own, copy] = [copyOf(post), copyOf(record)];
        return own !== undefined && copy !== undefined && this.ofTheRun(own)
          ? [keyOfRecord(copy)]
          : [];
      }),
    );
    /** The post of each record of the target, by the record's key; and the record of each post. */
    const postOf = new Map<string, string>();
    const recordOf = new Map<string, string>();
    for (const [parent, added] of there) {
      for (const [post, record] of tiedAmong(added, toldOf.get(parent) ?? [], linkedBefore)) {
        postOf.set(keyOfRecord(record), post);
        recordOf.set(keyOfRecord(post), record);
      }
    }
    /** The records of the target a post of the source is known to tell of. */
    const awaited = new Set(
      pairs.flatMap(([, source]) => {
        const copy = copyOf(source);
        return copy === undefined ? [] : [keyOfRecord(copy)];
      }),
    );
    /** Whether Salesforce wrote this post with a record of the run, and no row is known to stand for it. */
    const alone = ({ id }: PostMade): boolean => {
      const record = recordOf.get(keyOfRecord(id));
      return (
        !this.taken.has(keyOfRecord(id)) &&
        (record === undefined || (this.ofTheRun(record) && !awaited.has(keyOfRecord(record))))
      );
    };
    for (const { index, parent } of rows) {
      const { Id: id } = sources[index] ?? {};
      const source = typeof id === 'string' ? told.get(keyOfRecord(id)) : undefined;
      const copy = source === undefined ? undefined : copyOf(source);
      if (source !== undefined && copy === undefined) continue;
      const post = copy === undefined ? undefined : postOf.get(keyOfRecord(copy));
      if (post !== undefined && !this.taken.has(keyOfRecord(post))) {
        this.taken.add(keyOfRecord(post));
        linked.set(index, post);
      } else if (there.get(keyOfRecord(parent))?.some(alone)) {
        this.untied++;
      }
    }
    return linked;
  }

  /** What the posts of the source tell of, by the post's key; of none when the source will not say. */
  private async toldInTheSource(
    type: string,
    rows: readonly Candidate[],
    sources: readonly Row[],
    tellOf: FeedRead['tellOf'],
  ): Promise<ReadonlyMap<string, string>> {
    const parents = rows.flatMap(({ index }) => {
      const parent = sources[index]?.[PARENT];
      return typeof parent === 'string' && parent !== '' ? [parent] : [];
    });
    try {
      return (await tellOf?.(type, [...new Set(parents)])) ?? new Map();
    } catch (err: unknown) {
      if (err instanceof ReadCutShortError) throw err;
      logger.warn(
        `[feed] what the ${type} posts of the source tell of could not be read, so they go as ` +
          `read: ${extractErrorMessage(err)}`,
      );
      return new Map();
    }
  }
}

/**
 * What the posts Salesforce `added` under a record tell of, among `records`:
 * without those whose post is linked already, and so no longer among them,
 * where that tells of more.
 */
function tiedAmong(
  added: readonly PostMade[],
  records: readonly MayBeToldOf[],
  linkedBefore: ReadonlySet<string>,
): Map<string, string> {
  const tied = tiedPosts(added, records);
  const others = records.filter(({ id }) => !linkedBefore.has(keyOfRecord(id)));
  if (tied.size === added.length || others.length === records.length) return tied;
  const more = tiedPosts(added, others);
  return more.size > tied.size ? more : tied;
}

/** Which of two texts comes first. */
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** What a run says of `records` entries of a feed sent as read, the target's posts not looked up. */
export const feedPostsUnreadWords = (records: number, why: string): string =>
  'the posts Salesforce wrote in the target for the records created and the emails were not ' +
  `looked up, so ${records} went as read and may stand beside them: ${why}`;

/** What a run says of `records` entries of a feed sent as read, what each tells of not told. */
export const feedPostsUntiedWords = (records: number): string =>
  `${records} went as read, with the comments left on them, and may stand beside the posts ` +
  'Salesforce wrote: which email, comment, activity or article each tells of could not be told';

/** What a simulation says of `rows` entries of a feed that Salesforce may write itself. */
export const feedPostsMaybeWords = (rows: number): string =>
  `up to ${rows} of them written by the platform with ${writtenWithWords(FEED_ITEM)}, where the ` +
  'target follows it: a run links each to the one it finds there and does not send it';
