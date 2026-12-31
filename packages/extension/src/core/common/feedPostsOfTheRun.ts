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
 * for goes as any post does. And one for one: of the posts under a record, no
 * more are linked to than the run wrote emails, comments or activities there.
 *
 * The feed goes after the records it tells of (`emailWriteEdges`), whose posts
 * are there by then.
 */

import type { FeedPostsNotLookedUp } from '@sandforge/shared';
import { extractErrorMessage } from './extractErrorMessage.js';
import {
  FEED_ITEM,
  POSTED_UNDER,
  RECORD_CREATED_POST,
  writtenWithWords,
  type SoqlQuery,
} from './platformRecords.js';
import { ReadCutShortError } from './soqlQueryHelper.js';
import { sanitizeSoqlValue } from './soqlValidator.js';

type Row = Readonly<Record<string, unknown>>;

/** A feed item's lookup at the record it is under. */
const PARENT = RECORD_CREATED_POST.parent;

/** The column that says what a post tells of. */
const TYPE = RECORD_CREATED_POST.field;

/** Ids per `IN` list when the target is asked about them. */
const PARENTS_PER_STATEMENT = 200;

/** The objects whose records of the run count here: a post, and what makes Salesforce add one. */
const TOLD_OF_IN_A_FEED: ReadonlySet<string> = new Set([
  FEED_ITEM,
  ...Object.values(POSTED_UNDER).flatMap((causes) =>
    causes.map(({ objectApiName }) => objectApiName),
  ),
]);

/** The part of an id both of its forms share. */
const keyOf = (id: string): string => id.slice(0, 15);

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
  if (Object.hasOwn(POSTED_UNDER, type)) return type;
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
      ...(typeof id === 'string' ? { own: keyOf(id) } : {}),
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
    const lists = Math.ceil(parentsOf(rows).length / PARENTS_PER_STATEMENT);
    const causes = Object.hasOwn(POSTED_UNDER, type) ? POSTED_UNDER[type].length : 0;
    reads += lists * (1 + causes);
  }
  return reads;
}

/** One for a run, shared by the pages and the calls it writes its feed in. */
export class FeedPostsOfTheRun {
  /** The posts of the target one read stands for already. */
  private readonly taken = new Set<string>();
  /** The posts, and the records Salesforce adds one for, that the run wrote, as {@link wrote} was told. */
  private readonly written = new Set<string>();
  /** The rows sent as read as the target's posts could not be looked up, and why. */
  private asRead: FeedPostsNotLookedUp | undefined;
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
    if (TOLD_OF_IN_A_FEED.has(objectApiName)) this.written.add(keyOf(targetId));
  }

  /**
   * The posts Salesforce wrote in the target that rows of `records` stand for,
   * by the index of each. None for an object that is no feed. When they cannot
   * be looked up, none either: each row goes as read, which {@link unread} says.
   *
   * @param records - The rows as they would be sent, their parent's id the
   *   target's. One that has an `Id` the target holds there stands for that post,
   *   as in a sandbox made of the source.
   */
  async held(
    query: SoqlQuery,
    objectApiName: string,
    records: readonly Row[],
  ): Promise<Map<number, string>> {
    const held = new Map<number, string>();
    if (objectApiName !== FEED_ITEM) return held;
    for (const [type, rows] of candidatesOf(records)) {
      try {
        const { mine, free } = await this.postsLeft(query, type, rows);
        for (const { index, parent, own } of rows) {
          const post = mine.get(own ?? '') ?? free.get(keyOf(parent))?.shift();
          if (post === undefined) continue;
          this.taken.add(keyOf(post));
          held.set(index, post);
        }
      } catch (err: unknown) {
        if (err instanceof ReadCutShortError) throw err;
        this.asRead = {
          records: (this.asRead?.records ?? 0) + rows.length,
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
    const unread = this.unread(objectApiName);
    return (
      (this.maybe > 0 ? `, ${feedPostsMaybeWords(this.maybe)}` : '') + (unread ? `, ${unread}` : '')
    );
  }

  /** What is said of the rows sent as read as the target's posts could not be looked up; none otherwise. */
  unread(objectApiName: string): string | undefined {
    if (objectApiName !== FEED_ITEM || !this.asRead) return undefined;
    return feedPostsUnreadWords(this.asRead.records, this.asRead.why);
  }

  /** The rows sent as read as the target's posts could not be looked up, and why; undefined of none. */
  get notLookedUp(): FeedPostsNotLookedUp | undefined {
    return this.asRead;
  }

  /** Whether the run wrote the record of this id in the target. */
  private ofTheRun(targetId: string): boolean {
    return this.written.has(keyOf(targetId)) || this.isACopy?.(targetId) === true;
  }

  /**
   * The posts of `type` under the records `rows` are under: those of the ids
   * the rows have themselves, by that id, and those Salesforce added with the
   * run's records, by the record they are under, the first added first, those
   * already stood for left out. The last ones there: a case the target held has
   * those of its own emails before.
   */
  private async postsLeft(
    query: SoqlQuery,
    type: string,
    rows: readonly Candidate[],
  ): Promise<{ mine: Map<string, string>; free: Map<string, string[]> }> {
    const parents = parentsOf(rows);
    const own = new Set(rows.map((row) => row.own));
    const mine = new Map<string, string>();
    const mineUnder = new Map<string, number>();
    const read = await rowsUnder(
      query,
      parents,
      `SELECT Id, CreatedDate, ${PARENT} FROM ${FEED_ITEM} WHERE ${TYPE} = '${type}' AND ${PARENT}`,
    );
    const under = new Map<string, Array<{ id: string; at: string }>>();
    for (const { Id: id, CreatedDate: at, [PARENT]: parent } of read) {
      if (typeof id !== 'string' || this.ofTheRun(id)) continue;
      const of = keyOf(String(parent));
      if (own.has(keyOf(id))) {
        mine.set(keyOf(id), id);
        mineUnder.set(of, (mineUnder.get(of) ?? 0) + 1);
        continue;
      }
      const post = { id, at: String(at) };
      const others = under.get(of);
      if (others) others.push(post);
      else under.set(of, [post]);
    }
    if (under.size === 0) return { mine, free: new Map() };
    const most = await this.causesUnder(query, type, parents);
    const left = new Map<string, string[]>();
    for (const [parent, posts] of under) {
      const count = (most?.get(parent) ?? (most ? 0 : 1)) - (mineUnder.get(parent) ?? 0);
      if (count <= 0) continue;
      posts.sort((a, b) => order(a.at, b.at) || order(a.id, b.id));
      left.set(
        parent,
        posts
          .slice(-count)
          .map(({ id }) => id)
          .filter((id) => !this.taken.has(keyOf(id))),
      );
    }
    return { mine, free: left };
  }

  /**
   * How many of the records Salesforce posts as `type` the run wrote under each
   * of `parents`; none of a post of the parent's own creation, which is one.
   */
  private async causesUnder(
    query: SoqlQuery,
    type: string,
    parents: readonly string[],
  ): Promise<Map<string, number> | undefined> {
    if (!Object.hasOwn(POSTED_UNDER, type)) return undefined;
    const causes = new Map<string, number>();
    for (const { objectApiName, parent } of POSTED_UNDER[type]) {
      const read = await rowsUnder(
        query,
        parents,
        `SELECT Id, ${parent} FROM ${objectApiName} WHERE ${parent}`,
      );
      for (const { Id: id, [parent]: of } of read) {
        if (typeof id !== 'string' || !this.ofTheRun(id)) continue;
        const key = keyOf(String(of));
        causes.set(key, (causes.get(key) ?? 0) + 1);
      }
    }
    return causes;
  }
}

/** Which of two texts comes first. */
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The rows of `select`, which ends on the lookup held to `ids`, a list at a time. */
async function rowsUnder(query: SoqlQuery, ids: readonly string[], select: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let at = 0; at < ids.length; at += PARENTS_PER_STATEMENT) {
    const list = ids
      .slice(at, at + PARENTS_PER_STATEMENT)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    for (const row of await query(`${select} IN (${list})`)) rows.push(row);
  }
  return rows;
}

/** What a run says of `records` entries of a feed sent as read, the target's posts not looked up. */
export const feedPostsUnreadWords = (records: number, why: string): string =>
  'the posts Salesforce wrote in the target for the records created and the emails were not ' +
  `looked up, so ${records} went as read and may stand beside them: ${why}`;

/** What a simulation says of `rows` entries of a feed that Salesforce may write itself. */
export const feedPostsMaybeWords = (rows: number): string =>
  `up to ${rows} of them written by the platform with ${writtenWithWords(FEED_ITEM)}, where the ` +
  'target follows it: a run links each to the one it finds there and does not send it';
