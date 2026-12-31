/**
 * Which record each post Salesforce added to a feed by itself tells of, in the
 * org it was added in: which email, which comment, which activity, which
 * article of those under the same record.
 *
 * No post is known to say it. `FeedItem.RelatedRecordId` is described as the
 * version of a file; where it names one of those records all the same, that
 * settles it. Otherwise the post is told by its date and its place: Salesforce
 * writes it as it takes the record, in the same second or a few later, one a
 * record. So a post is tied to a record where as many posts as records stand
 * together in time, each in the order it was made. Where they do not, a post is
 * missing, or a record, and nothing says which: none of them is tied. Taken by
 * their rank all the same, what people answered on one email was hung under
 * the post of another.
 */

import { FEED_ITEM, POSTED_UNDER, RECORD_CREATED_POST, type SoqlQuery } from './platformRecords.js';
import { sanitizeSoqlValue } from './soqlValidator.js';

type Row = Readonly<Record<string, unknown>>;

/** A feed item's lookup at the record it is under, and the column that says what it tells of. */
const { parent: PARENT, field: TYPE } = RECORD_CREATED_POST;

/** The column that names the record itself, where Salesforce fills it. */
const RELATED = 'RelatedRecordId';

/** Ids per `IN` list of a read. */
const PARENTS_PER_STATEMENT = 200;

/**
 * How long after the record it tells of a post is still taken for its own, in
 * milliseconds, and so how far apart the posts and the records of one lot
 * stand. Read on real orgs: the same second, or the next.
 */
const SOON_AFTER_MS = 5_000;

/** A post Salesforce made, as {@link tiedPosts} reads it. */
export interface PostMade {
  readonly id: string;
  /** When it was made, as the org dates it. */
  readonly at?: unknown;
  /** What it names, when it names a record. */
  readonly related?: unknown;
}

/** A record a post may tell of. */
export interface MayBeToldOf {
  readonly objectApiName: string;
  readonly id: string;
  readonly at?: unknown;
}

/**
 * An id as it is compared: what both forms of one share, for a record of an
 * org; as it is written, for the reference a dataset gives a record.
 */
export const keyOfRecord = (id: string): string =>
  /^[A-Za-z0-9]{18}$/.test(id) ? id.slice(0, 15) : id;

/** Whether an org gave this id, and so in the order it made its records: a dataset's references say none. */
const isOfAnOrg = ({ id }: { readonly id: string }): boolean =>
  /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(id);

/** An instant an org wrote, in milliseconds; none when it wrote none. */
function instantOf(at: unknown): number | undefined {
  const time = typeof at === 'string' && at !== '' ? Date.parse(at) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
}

/** Which of two comes first. */
const order = <T extends string | number>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);

/** A post or a record with its instant, when it has one. */
type Made<T> = T & { readonly time: number | undefined };
const made = <T extends { readonly at?: unknown }>(one: T): Made<T> => ({
  ...one,
  time: instantOf(one.at),
});

/** What stands together: the posts, and the records they may tell of. */
interface Lot {
  readonly posts: Made<PostMade>[];
  readonly records: Made<MayBeToldOf>[];
}

/** The posts and the records apart in time by more than {@link SOON_AFTER_MS}, each lot on its own. */
function lotsOf(posts: readonly Made<PostMade>[], records: readonly Made<MayBeToldOf>[]): Lot[] {
  const all = [
    ...records.map((record) => ({ record, time: record.time ?? 0 })),
    ...posts.map((post) => ({ post, time: post.time ?? 0 })),
  ].sort((a, b) => order(a.time, b.time));
  const lots: Lot[] = [];
  let last: number | undefined;
  for (const one of all) {
    if (last === undefined || one.time - last > SOON_AFTER_MS)
      lots.push({ posts: [], records: [] });
    last = one.time;
    const lot = lots[lots.length - 1];
    if ('post' in one) lot.posts.push(one.post);
    else lot.records.push(one.record);
  }
  return lots;
}

/**
 * The posts of a lot, each with the record made in the same place: none where
 * the two are not as many, where a post would stand before its record, where
 * two records of two objects cannot be told in order, their ids being of two
 * sequences, or where the ids alone are to say the order and those of the posts
 * go against their dates: an org does not always give its ids in turn.
 *
 * @param dated - Whether the dates say the order, the ids within a second; the
 *   ids alone otherwise.
 */
function inTheirPlaces({ posts, records }: Lot, dated: boolean): Array<[string, string]> {
  if (posts.length !== records.length) return [];
  const first = (a: Made<PostMade>, b: Made<PostMade>): number =>
    (dated ? order(a.time ?? 0, b.time ?? 0) : 0) || order(a.id, b.id);
  const inOrder = [...posts].sort(first);
  const toldOf = [...records].sort(first);
  /** Whether each has a place among the others, by its date or by an id that says it. */
  const told = (all: readonly (Made<PostMade> | Made<MayBeToldOf>)[]): boolean =>
    all.every(isOfAnOrg) ||
    all.every(({ time }, at) => at === 0 || (dated && time !== all[at - 1].time));
  const mixed = toldOf.some((record, at) => {
    if (at === 0) return false;
    const { objectApiName, time } = toldOf[at - 1];
    return objectApiName !== record.objectApiName && (!dated || time === record.time);
  });
  if (mixed || !(told(inOrder) && told(toldOf))) return [];
  const before = inOrder.some(({ time }, at) => {
    const { time: since } = toldOf[at];
    return time !== undefined && since !== undefined && time < since;
  });
  const inTurn = inOrder.every(
    ({ time }, at) => at === 0 || (time ?? 0) >= (inOrder[at - 1].time ?? 0),
  );
  if (before || !inTurn) return [];
  return inOrder.map(({ id }, at) => [id, toldOf[at].id]);
}

/**
 * The record each of these posts tells of, by the post's id; one that cannot be
 * told is left out.
 *
 * @param posts - The posts of one type under one record, all of them.
 * @param records - What they may tell of there, all of it.
 */
export function tiedPosts(
  posts: readonly PostMade[],
  records: readonly MayBeToldOf[],
): Map<string, string> {
  const tied = new Map<string, string>();
  const byKey = new Map(records.map((record) => [keyOfRecord(record.id), record]));
  const others: PostMade[] = [];
  for (const post of posts) {
    const key = typeof post.related === 'string' ? keyOfRecord(post.related) : '';
    const named = byKey.get(key);
    if (named === undefined) {
      others.push(post);
      continue;
    }
    tied.set(post.id, named.id);
    byKey.delete(key);
  }
  const lot: Lot = { posts: others.map(made), records: [...byKey.values()].map(made) };
  const dated = [...lot.posts, ...lot.records].every(({ time }) => time !== undefined);
  const together = dated
    ? lotsOf(lot.posts, lot.records).filter((one) => one.posts.length > 0 && one.records.length > 0)
    : [];
  // Dates that bring no post near any record say nothing of them: the emails
  // written with the date they had in the source, their posts at the hour of
  // the run. Then all of them stand together, in the order of their ids.
  const pairs =
    together.length > 0
      ? together.flatMap((one) => inTheirPlaces(one, true))
      : inTheirPlaces(lot, false);
  for (const [post, record] of pairs) tied.set(post, record);
  return tied;
}

/** Whether Salesforce adds a post of `type` for a record put under another: what {@link tiedPosts} is for. */
export const tellsOfARecordUnder = (type: string): boolean => Object.hasOwn(POSTED_UNDER, type);

/** What posts tell of, by its object: the lookup at what it is put under, and the type of its posts. */
const TOLD_OF: ReadonlyMap<string, { readonly parent: string; readonly type: string }> = new Map(
  Object.entries(POSTED_UNDER).flatMap(([type, records]) =>
    records.map(({ objectApiName, parent }) => [objectApiName, { parent, type }] as const),
  ),
);

/** The objects whose records a post under another tells of: emails, comments, activities and articles. */
export const OBJECTS_TOLD_OF: readonly string[] = [...TOLD_OF.keys()];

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

/** Keep `one` among those under a record, by the record's key. */
function put<T>(under: Map<string, T[]>, parent: unknown, one: T): void {
  const key = keyOfRecord(String(parent));
  const others = under.get(key);
  if (others) others.push(one);
  else under.set(key, [one]);
}

/** The posts of `type` an org holds under these records, by the record each is under. */
export async function postsUnder(
  query: SoqlQuery,
  type: string,
  parents: readonly string[],
): Promise<Map<string, PostMade[]>> {
  const under = new Map<string, PostMade[]>();
  const read = await rowsUnder(
    query,
    parents,
    `SELECT Id, CreatedDate, ${PARENT}, ${RELATED} FROM ${FEED_ITEM} WHERE ${TYPE} = '${type}' AND ${PARENT}`,
  );
  for (const { Id: id, CreatedDate: at, [PARENT]: parent, [RELATED]: related } of read) {
    if (typeof id === 'string') put(under, parent, { id, at, related });
  }
  return under;
}

/** What posts of `type` may tell of that an org holds under these records, by the record each is under. */
export async function toldOfUnder(
  query: SoqlQuery,
  type: string,
  parents: readonly string[],
): Promise<Map<string, MayBeToldOf[]>> {
  const under = new Map<string, MayBeToldOf[]>();
  for (const { objectApiName, parent } of POSTED_UNDER[type] ?? []) {
    const read = await rowsUnder(
      query,
      parents,
      `SELECT Id, CreatedDate, ${parent} FROM ${objectApiName} WHERE ${parent}`,
    );
    for (const { Id: id, CreatedDate: at, [parent]: of } of read) {
      if (typeof id === 'string') put(under, of, { objectApiName, id, at });
    }
  }
  return under;
}

/** The requests {@link postsUnder} and {@link toldOfUnder} make at most for posts of `type` under so many records. */
export function readsUnder(type: string, parents: number): number {
  return Math.ceil(parents / PARENTS_PER_STATEMENT) * (1 + (POSTED_UNDER[type]?.length ?? 0));
}

/**
 * The record each post of `type` under these records tells of, by the post's
 * id, read in the org that holds them.
 */
export async function whatPostsTellOf(
  query: SoqlQuery,
  type: string,
  parents: readonly string[],
): Promise<Map<string, string>> {
  const posts = await postsUnder(query, type, parents);
  if (posts.size === 0) return new Map();
  return tiedUnderEach(posts, await toldOfUnder(query, type, parents));
}

/** {@link tiedPosts} of the posts under each record, as one. */
function tiedUnderEach(
  posts: ReadonlyMap<string, readonly PostMade[]>,
  toldOf: ReadonlyMap<string, readonly MayBeToldOf[]>,
): Map<string, string> {
  const tied = new Map<string, string>();
  for (const [parent, made] of posts) {
    for (const [post, record] of tiedPosts(made, toldOf.get(parent) ?? [])) {
      tied.set(post, record);
    }
  }
  return tied;
}

/**
 * The same of rows in hand, those of an export: given each as its org held it,
 * says which record each post of its feed tells of.
 */
export class PostsRead {
  /** The posts, then what they may tell of, by type and by the record they are under. */
  private readonly posts = new Map<string, Map<string, PostMade[]>>();
  private readonly toldOf = new Map<string, Map<string, MayBeToldOf[]>>();

  /** Keep a row in mind by its id: a post Salesforce made, or a record it makes one for. */
  read(objectApiName: string, id: string, row: Row): void {
    const { CreatedDate: at } = row;
    if (objectApiName === FEED_ITEM) {
      const { [TYPE]: type, [PARENT]: parent, [RELATED]: related } = row;
      if (typeof type !== 'string' || !tellsOfARecordUnder(type) || !parent) return;
      put(ofType(this.posts, type), parent, { id, at, related });
      return;
    }
    const told = TOLD_OF.get(objectApiName);
    if (!told || !row[told.parent]) return;
    put(ofType(this.toldOf, told.type), row[told.parent], { objectApiName, id, at });
  }

  /** The record each post tells of, by the post's id: those that can be told. */
  tied(): Map<string, string> {
    return new Map(
      [...this.posts].flatMap(([type, posts]) => [
        ...tiedUnderEach(posts, this.toldOf.get(type) ?? new Map<string, MayBeToldOf[]>()),
      ]),
    );
  }
}

/** What `byType` holds of a type, a map of its own once asked. */
function ofType<T>(byType: Map<string, Map<string, T[]>>, type: string): Map<string, T[]> {
  const held = byType.get(type) ?? new Map<string, T[]>();
  byType.set(type, held);
  return held;
}
