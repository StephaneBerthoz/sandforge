/**
 * What the feed of a record keeps of what a masking, or an erasure in place,
 * writes over: the posts Salesforce makes when a followed field changes.
 *
 * Where an object's feed tracking is on — it is, for the name of a contact
 * and of an account, on an org as Salesforce delivers it — a change of a
 * followed field makes a post of type `TrackedChange` in the feed of the
 * record, and each of its changes (`FeedTrackedChange`) keeps the value before
 * and the one after: read on an org whose contacts had just been masked, the
 * feed of each said the real first and last name beside the made-up ones.
 *
 * What the platform lets a run do of them, as its describes and its answers
 * say it:
 *
 * - a change is read only under its post (`FeedTrackedChanges`): it is
 *   neither queryable nor deletable on its own. A post that says the change
 *   of a masked field and of another goes whole;
 * - `FeedItem` is deletable and not undeletable: a post deleted is answered by
 *   no read afterwards, the recycle bin's included, and its comments go with
 *   it;
 * - who may delete the post of someone else is not in the describe: "Modify
 *   All Data" or "Moderate Chatter". The org's answer says it, post by post.
 *
 * A post a person wrote is of another type, and is neither read nor deleted
 * here. A tracked post people commented on holds what they wrote: it is kept,
 * and counted, unless the run is asked for those too.
 *
 * Counts and field names only: the values a post holds are looked at to know
 * that it holds one, and go nowhere.
 */

import type { Connection } from 'jsforce';
import * as z from 'zod';

import { formatSaveError } from '../../core/common/existingRecordMatch.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { soapFieldsOf } from '../../core/connection/soapValues.js';
import { UpdatesWithoutPost } from '../../core/connection/updateWithoutPost.js';
import { idLists, isRecordId, RECORDS_PER_CALL } from './RecordRemoval.js';

/** The object the posts of every feed are, and are deleted from. */
export const FEED_POSTS = 'FeedItem';

/** Who may delete the posts of a feed others made: the platform's rule. */
export const FEED_DELETE_RIGHT =
  'Deleting a post someone else made takes the "Modify All Data" permission, or ' +
  '"Moderate Chatter".';

/**
 * The most posts of an object read before a run for every record of it: the
 * field a post is about is read under the post, never counted by the org.
 * Past them, the count says at least.
 */
export const FEED_COUNT_POSTS = 2_000;

/** The posts one statement reads: the most a user without "View All Data" may ask of a feed. */
const POSTS_PER_READ = 1_000;

const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What the reads and deletes of posts ask of an org. */
export interface FeedOrg {
  /** Every row a statement selects, its pages and those of its sub-selects followed. */
  rows(soql: string): Promise<Array<Record<string, unknown>>>;
  /** Delete up to two hundred rows of one object, each on its own: the org's answer per row. */
  destroy(objectApiName: string, ids: string[]): Promise<unknown>;
}

const describedSchema = z
  .object({
    feedEnabled: z.boolean().optional(),
    childRelationships: z
      .array(z.object({ childSObject: z.string(), relationshipName: z.string().nullish() }).loose())
      .optional(),
  })
  .loose();

/**
 * The feed of an object, from its describe: `ContactFeed`, `X__Feed`. None
 * where the org does not follow the object: a change of it makes no post.
 */
export function feedOf(described: unknown): string | undefined {
  const parsed = describedSchema.safeParse(described);
  if (!parsed.success || parsed.data.feedEnabled !== true) return undefined;
  const found = (parsed.data.childRelationships ?? []).find((r) => r.relationshipName === 'Feeds');
  return found && API_NAME.test(found.childSObject) ? found.childSObject : undefined;
}

/**
 * Whether the org says it does not follow an object now. A change of it makes
 * no post then; those made while it did follow it, if any, are not read, and
 * say what they said.
 */
export function feedNotFollowed(described: unknown): boolean {
  const parsed = describedSchema.safeParse(described);
  return parsed.success && parsed.data.feedEnabled === false;
}

const partsSchema = z
  .object({
    fields: z.array(
      z.object({ name: z.string(), compoundFieldName: z.string().nullish() }).loose(),
    ),
  })
  .loose();

/** The compound fields `fields` are part of, from their object's describe: `Name` for `LastName`. */
function wholesOf(fields: readonly string[], described: unknown): string[] {
  const parsed = partsSchema.safeParse(described);
  return (parsed.success ? parsed.data.fields : []).flatMap(({ name, compoundFieldName }) =>
    compoundFieldName && fields.includes(name) ? [compoundFieldName] : [],
  );
}

/** Every row a statement selects, its pages followed. */
async function everyRow(
  conn: Pick<Connection, 'query' | 'queryMore'>,
  soql: string,
): Promise<Array<Record<string, unknown>>> {
  let page = await conn.query<Record<string, unknown>>(soql);
  const rows = [...page.records];
  while (!page.done && page.nextRecordsUrl) {
    page = await conn.queryMore<Record<string, unknown>>(page.nextRecordsUrl);
    for (const row of page.records) rows.push(row);
  }
  return rows;
}

/**
 * The updates of a run that writes over personal values: of an object the org
 * follows, they ask Salesforce for no post (`updateWithoutPost.ts`).
 */
export function updatesOutOfFeed(
  conn: Connection,
  describe: (objectApiName: string) => Promise<unknown>,
  log: (line: string) => void,
  headers?: () => Record<string, string>,
): UpdatesWithoutPost {
  const follows = async (name: string): Promise<boolean> =>
    feedOf(await describe(name)) !== undefined;
  // Told by the posts themselves, as those a run made are counted at its end.
  const postedOf = async (
    name: string,
    ids: readonly string[],
    fields: readonly string[],
  ): Promise<string[]> => {
    const described = await describe(name);
    const historyObject = feedOf(described);
    if (historyObject === undefined) return [];
    const names = feedFieldNames(name, wholesOf(fields, described), fields);
    const org = { rows: (soql: string) => everyRow(conn, soql) };
    return (await countTrackedPosts(org, { historyObject, names }, ids)).fields;
  };
  return new UpdatesWithoutPost(conn, {
    follows,
    fieldsOf: async (name) => soapFieldsOf(await describe(name)),
    postedOf,
    log,
    ...(headers ? { headers } : {}),
  });
}

/**
 * The names the posts of a feed say the changes of `fields` under, given
 * those a field history writes them under (`names`). A post names its fields
 * with their object, `Contact.FirstName`; that of a person account says a
 * field of the contact it is as the contact's: `Contact.Email` for
 * `PersonEmail`, `Contact.Score__c` for `Score__pc`.
 */
export function feedFieldNames(
  objectApiName: string,
  names: readonly string[],
  fields: readonly string[],
): string[] {
  const all = [...names, ...fields].filter((name) => API_NAME.test(name));
  if (objectApiName.toLowerCase() === 'account') {
    for (const field of [...all]) {
      const person = /^Person([A-Z]\w*)$/.exec(field)?.[1] ?? /^(\w+)__pc$/.exec(field)?.[1];
      if (person === undefined) continue;
      all.push(`Contact.${field.endsWith('__pc') ? `${person}__c` : person}`);
    }
  }
  return all.filter(
    (name, i) => all.findIndex((n) => n.toLowerCase() === name.toLowerCase()) === i,
  );
}

/** The feed a run counts and deletes posts of, and the names its fields go by there. */
export interface FeedNames {
  /** `ContactFeed`: read for every record of the object. */
  historyObject: string;
  names: readonly string[];
}

/** A post that holds a value of a field the run writes. */
export interface TrackedPost {
  id: string;
  /** The record it is about. */
  record?: string;
  /** The comments people left under it. */
  comments: number;
  /** The run's fields it holds a value of, by the name the post gives them, without their object. */
  fields: string[];
  /** Whether it says the change of another field too. */
  others: boolean;
}

const postSchema = z
  .object({
    Id: z.string(),
    ParentId: z.string().nullish(),
    CommentCount: z.number().nullish(),
    FeedTrackedChanges: z
      .object({
        records: z.array(
          z.object({ FieldName: z.string(), OldValue: z.unknown(), NewValue: z.unknown() }).loose(),
        ),
      })
      .loose()
      .nullish(),
  })
  .loose();

const filled = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

/** A post Salesforce made for the changes of one save. */
export interface PostOfChanges {
  id: string;
  /** The record it is about, where the row says it. */
  record?: string;
  /** The comments people left under it. */
  comments: number;
  /** Each change: the field, as the post names it, and the values before and after. */
  changes: Array<{ name: string; values: readonly unknown[] }>;
}

/** The changes a row of a feed, read with its `FeedTrackedChanges`, says; nothing of a row that is no post. */
export function changesOfPost(row: unknown): PostOfChanges | undefined {
  const parsed = postSchema.safeParse(row);
  if (!parsed.success || !isRecordId(parsed.data.Id)) return undefined;
  const { Id: id, ParentId: record, CommentCount: comments } = parsed.data;
  const { FeedTrackedChanges: under } = parsed.data;
  return {
    id,
    ...(record ? { record } : {}),
    comments: comments ?? 0,
    changes: (under?.records ?? []).map(({ FieldName: name, OldValue, NewValue }) => ({
      name,
      values: [OldValue, NewValue],
    })),
  };
}

/** What a row of a feed is to the run: the post, when it holds a value of its fields. */
function trackedPostOf(row: unknown, names: ReadonlySet<string>): TrackedPost | undefined {
  const post = changesOfPost(row);
  if (!post) return undefined;
  const fields: string[] = [];
  let others = false;
  for (const { name, values } of post.changes) {
    const bare = name.slice(name.lastIndexOf('.') + 1);
    if (!names.has(bare.toLowerCase()) && !names.has(name.toLowerCase())) {
      others = true;
      continue;
    }
    // A long text is followed without its value: such a change says nothing of it.
    if (values.some(filled) && !fields.includes(bare)) fields.push(bare);
  }
  if (fields.length === 0) return undefined;
  const { id, record, comments } = post;
  return { id, ...(record ? { record } : {}), comments, fields, others };
}

/**
 * The tracked posts `where` selects that hold a value of the run's fields, a
 * read at a time: by Id, {@link POSTS_PER_READ} posts each, so that a user
 * without "View All Data" is answered too. `read` counts the posts gone
 * through, those of other fields among them.
 */
async function* trackedPosts(
  org: Pick<FeedOrg, 'rows'>,
  of: FeedNames,
  from: string,
): AsyncGenerator<{ posts: TrackedPost[]; read: number }> {
  const names = new Set(of.names.map((name) => name.toLowerCase()));
  let after: string | undefined;
  for (;;) {
    const rows = await org.rows(
      'SELECT Id, ParentId, CommentCount, ' +
        '(SELECT FieldName, OldValue, NewValue FROM FeedTrackedChanges) ' +
        `${from}${after === undefined ? '' : ` AND Id > '${after}'`} ORDER BY Id LIMIT ${POSTS_PER_READ}`,
    );
    const posts = rows.flatMap((row) => trackedPostOf(row, names) ?? []);
    yield { posts, read: rows.length };
    const last = rows.at(-1)?.Id;
    if (rows.length < POSTS_PER_READ || !isRecordId(last)) return;
    after = last;
  }
}

/** The tracked posts of the records a list of ids names. */
const postsOf = (list: string): string =>
  `FROM ${FEED_POSTS} WHERE Type = 'TrackedChange' AND ParentId IN (${list})`;

/** What the posts of a feed hold of the fields of a run, counted. */
export interface PostsCounted {
  /** Posts that hold a value of them. */
  rows: number;
  /** Of them, those people commented on. */
  commented: number;
  /** Of them, those that say the change of another field too. */
  withOtherFields: number;
  /** The run's fields they hold a value of. */
  fields: string[];
  /** Not every post was read: there are at least `rows`. */
  atLeast?: true;
}

function countIn(sum: PostsCounted, posts: readonly TrackedPost[]): void {
  for (const post of posts) {
    sum.rows++;
    if (post.comments > 0) sum.commented++;
    if (post.others) sum.withOtherFields++;
    for (const field of post.fields) if (!sum.fields.includes(field)) sum.fields.push(field);
  }
}

/**
 * Count the posts of a feed that hold a value of the run's fields: of the
 * records `ids` lists, by two hundred; or, with none given, of every record
 * of the object, in the first {@link FEED_COUNT_POSTS} posts Salesforce made
 * for a change of it.
 *
 * @param onPosts - Given the posts of each read, once counted.
 */
export async function countTrackedPosts(
  org: Pick<FeedOrg, 'rows'>,
  of: FeedNames,
  ids?: readonly string[],
  onPosts: (posts: readonly TrackedPost[]) => void = () => {},
): Promise<PostsCounted> {
  const sum: PostsCounted = { rows: 0, commented: 0, withOtherFields: 0, fields: [] };
  if (of.names.length === 0) return sum;
  if (ids !== undefined) {
    for (const list of idLists(ids.filter(isRecordId))) {
      for await (const { posts } of trackedPosts(org, of, postsOf(list))) {
        countIn(sum, posts);
        onPosts(posts);
      }
    }
    return sum;
  }
  if (!API_NAME.test(of.historyObject)) throw new Error(`Not an object name: ${of.historyObject}`);
  let read = 0;
  const every = `FROM ${of.historyObject} WHERE Type = 'TrackedChange'`;
  for await (const page of trackedPosts(org, of, every)) {
    countIn(sum, page.posts);
    read += page.read;
    if (read >= FEED_COUNT_POSTS) return { ...sum, atLeast: true };
  }
  return sum;
}

/**
 * The records a delete could not tell the end of: what holds their values was
 * not read, or the count after a delete that got no answer was not. Whether
 * they still hold one is not known.
 */
export interface RecordsUnread {
  ids: string[];
  /** Why, in the org's words, each reason once. */
  why: string[];
}

/** Add the records of a call to those unread, with what the org said. */
export function noteUnread(unread: RecordsUnread, ids: readonly string[], err: unknown): void {
  for (const id of ids) unread.ids.push(id);
  const why = extractErrorMessage(err);
  if (!unread.why.includes(why) && unread.why.length < 5) unread.why.push(why);
}

/** What one delete of the posts of a feed did. */
export interface PostsPurged {
  deleted: number;
  refused: number;
  /**
   * Posts still holding a value of the fields, for the records read, counted
   * after; or, when that count failed, those no delete answered it deleted.
   */
  left: number;
  /**
   * Of those left, the ones kept because people commented on them; none when
   * those were asked for too: one left then, the org refused.
   */
  commented: number;
  /** The comments that went with the posts deleted. */
  commentsDeleted: number;
  /** The run's fields the posts it read hold a value of. */
  fields: string[];
  /** The records whose posts it did not reach: a stop came first. */
  notReached: string[];
  /** The records whose posts it could not read: neither `left` nor `refused` counts theirs. */
  unread: RecordsUnread;
  /** What the org refused, the first of each, in its words. */
  errors: string[];
  /** The most requests it sent for two hundred records. */
  mostPerCall: number;
}

const deleteAnswerSchema = z.array(
  z
    .object({
      success: z.boolean(),
      errors: z.array(z.union([z.object({ message: z.string() }).loose(), z.string()])).optional(),
    })
    .loose(),
);

/**
 * Delete the posts that hold a value of the run's fields for the records
 * `parents` lists: read by two hundred records, deleted by two hundred posts,
 * each on its own, and counted again after. Those people commented on stay
 * unless `commented` is asked for. A stop is honoured before each two hundred
 * records and before each call that deletes: the records not reached are given
 * back, as are those whose posts could not be read. A refusal of the org is
 * counted, and the rest goes on.
 */
export async function deleteTrackedPosts(
  org: FeedOrg,
  of: FeedNames,
  parents: readonly string[],
  options: { commented?: boolean; stop?: () => boolean } = {},
): Promise<PostsPurged> {
  const stop = options.stop ?? ((): boolean => false);
  const purged: PostsPurged = {
    ...{ deleted: 0, refused: 0, left: 0, commented: 0, commentsDeleted: 0 },
    ...{ fields: [], notReached: [], unread: { ids: [], why: [] }, errors: [], mostPerCall: 0 },
  };
  if (of.names.length === 0) return purged;
  const ids = parents.filter(isRecordId);
  for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
    if (stop()) {
      purged.notReached = ids.slice(at);
      break;
    }
    const records = ids.slice(at, at + RECORDS_PER_CALL);
    const [list] = idLists(records);
    const found: TrackedPost[] = [];
    let calls = 0;
    try {
      for await (const { posts } of trackedPosts(org, of, postsOf(list!))) {
        calls++;
        for (const post of posts) found.push(post);
      }
    } catch (err: unknown) {
      if (stop()) {
        purged.notReached = ids.slice(at);
        break;
      }
      noteUnread(purged.unread, records, err);
      continue;
    }
    for (const field of found.flatMap((post) => post.fields)) {
      if (!purged.fields.includes(field)) purged.fields.push(field);
    }
    const toDelete = found.filter((post) => post.comments === 0 || options.commented === true);
    const gone = new Set<string>();
    let refused = 0;
    const refusals: string[] = [];
    /** Whether a post the org gave no answer of may be deleted. */
    let unanswered = false;
    let stopped = false;
    for (let from = 0; from < toDelete.length; from += RECORDS_PER_CALL) {
      stopped = stop();
      if (stopped) break;
      const part = toDelete.slice(from, from + RECORDS_PER_CALL);
      calls++;
      try {
        const answer = deleteAnswerSchema.safeParse(
          await org.destroy(
            FEED_POSTS,
            part.map((post) => post.id),
          ),
        );
        const rows = answer.success ? answer.data : [];
        rows.forEach((row, i) => {
          const post = part[i];
          if (row.success) {
            if (post) gone.add(post.id);
            purged.commentsDeleted += post?.comments ?? 0;
            return;
          }
          refused++;
          refusals.push(formatSaveError(row.errors?.[0] ?? 'The org gave no reason.'));
        });
        // An answer that names fewer posts than were sent says nothing of the rest.
        refused += Math.max(0, part.length - rows.length);
        if (rows.length < part.length) unanswered = true;
      } catch (err: unknown) {
        unanswered = true;
        refused += part.length;
        refusals.push(extractErrorMessage(err));
      }
    }
    purged.deleted += gone.size;
    purged.mostPerCall = Math.max(purged.mostPerCall, calls);
    if (stopped) {
      purged.notReached = ids.slice(at);
      break;
    }
    // Nothing deleted, nothing changed: what was read is what is left. Nor is
    // more, once each delete was answered, than what none of them deleted.
    let left = found.filter((post) => !gone.has(post.id));
    if (gone.size > 0 || unanswered) {
      try {
        const after: TrackedPost[] = [];
        for await (const { posts } of trackedPosts(org, of, postsOf(list!))) {
          calls++;
          for (const post of posts) after.push(post);
        }
        left = after;
      } catch (err: unknown) {
        if (unanswered) {
          noteUnread(purged.unread, records, err);
          continue;
        }
      }
    }
    purged.mostPerCall = Math.max(purged.mostPerCall, calls);
    purged.refused += refused;
    for (const refusal of refusals) noteOnce(purged.errors, refusal);
    const kept: PostsCounted = { rows: 0, commented: 0, withOtherFields: 0, fields: [] };
    countIn(kept, left);
    purged.left += kept.rows;
    if (options.commented !== true) purged.commented += kept.commented;
  }
  return purged;
}

/** Keep a refusal of the org once, the first five at most. */
function noteOnce(errors: string[], refusal: string): void {
  if (!errors.includes(refusal) && errors.length < 5) errors.push(refusal);
}
