/**
 * What field history keeps of what a masking, or an erasure in place, writes
 * over: said before the run writes, and deleted after it, when asked.
 *
 * Asked live of a scratch org whose contacts tracked Email and Phone, an
 * update of the two — what a masking writes — added to `ContactHistory` one
 * line per record and field, the original value in `OldValue`: a masking left
 * in the org, in clear, every value it had just written over, and said
 * nothing of it. A sandbox copied from production holds the history the
 * production had, those values among it, before any masking.
 *
 * A line of history is deleted through the REST API, one call per two hundred
 * (`DELETE /composite/sobjects?ids=`), and for good: the lines deleted on that
 * org were not in the recycle bin after. Two things must hold first, the
 * org's preference "Enable Delete from Field History" (Setup, User Interface)
 * and the permission "Delete From Field History" in a set the user holds;
 * with either missing, the describe of the history object says
 * `deletable: false`, which is all the run reads to know it.
 *
 * The history object is found by the describe of the object, as its child
 * relationship `Histories`: `ContactHistory`, `LeadHistory`, `CaseHistory`,
 * `OpportunityFieldHistory`, `X__History`. Which fields it tracks is read from
 * `FieldDefinition` (`readFieldDefinitions`), on the object written: on
 * Account for the fields of a person account, as the same org showed — a
 * person account whose `PersonEmail` changed, with `Contact.Email` tracked
 * and Account's history off, wrote no line anywhere.
 *
 * The feed of a record keeps the same changes as posts, which `maskingFeed.ts`
 * reads and deletes: what a run says, counts and deletes of its history, it
 * says, counts and deletes of the feed beside it, by the same choice. Field
 * Audit Trail (`FieldHistoryArchive`) is not read: these deletes do not reach
 * it.
 *
 * Counts, object and field names only: never a value a line or a post holds.
 */

import type { Connection } from 'jsforce';
import * as z from 'zod';
import type { MaskingHistoryObject } from '@sandforge/shared';
import { historyHoldsValues } from '@sandforge/shared';

import { formatSaveError } from '../../core/common/existingRecordMatch.js';
import { articleReads } from '../../core/common/articleReads.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { MAX_SELECT_URI_CHARS, uriLength } from '../../core/common/wideRead.js';
import { readOnce } from '../../core/connection/readOnce.js';
import {
  readFieldDefinitions,
  type ObjectFieldDefinitions,
  type ToolingRead,
} from '../../core/precheck/fieldDefinitions.js';
import {
  countTrackedPosts,
  FEED_DELETE_RIGHT,
  FEED_POSTS,
  feedFieldNames,
  feedOf,
  noteUnread,
  type FeedOrg,
  type RecordsUnread,
} from './maskingFeed.js';
import { idLists, isRecordId, RECORDS_PER_CALL } from './RecordRemoval.js';

/** The code a run asked to delete field history is refused under, where the user may not. */
export const HISTORY_NOT_DELETABLE = 'HISTORY_NOT_DELETABLE';

/** The two gestures in Setup that let the user delete lines of field history. */
export const HISTORY_SETUP_WAY =
  'In Setup, turn on "Enable Delete from Field History" (User Interface), then give the user ' +
  'the "Delete From Field History" permission in a permission set.';

/** Said beside the lines of field history a run deleted: what the org moved to its archive stays. */
export const ARCHIVE_NOT_READ =
  'Field Audit Trail, where the org keeps one, holds its own copy of such lines, which is not read.';

/** Said before a run that asks for no post of what it writes: what it makes one of all the same. */
export const POSTS_MADE_ALL_THE_SAME =
  'one is made all the same of a followed text of 255 characters or fewer it redacts, of a ' +
  'value that holds a control character, and of every record where the org refuses its SOAP ' +
  'API to the session';

/** What lets a user the org says may not delete the posts of a feed do it. */
export const FEED_SETUP_WAY = `The posts of a feed are deleted by a user who has access to Chatter. ${FEED_DELETE_RIGHT}`;

/**
 * The most records of a run held to a condition whose lines are counted
 * before it: their ids are read first, and the lines counted by two hundred.
 * Past them, the count says at least.
 */
export const HISTORY_COUNT_RECORDS = 2_000;

/** An API name, as it goes into a statement: letters, digits and underscores. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What the history read and its deletes ask of an org. */
export interface HistoryOrg extends FeedOrg {
  describe(objectApiName: string): Promise<unknown>;
  /** The number a `SELECT COUNT()` answers. */
  count(soql: string): Promise<number>;
  /** The `Id` of every row a statement selects, its pages followed. */
  ids(soql: string): Promise<string[]>;
  /** The Tooling reads `FieldDefinition` is asked through. */
  tooling: ToolingRead;
}

/** A page of rows, as the org answers one: a statement's, or a sub-select's under a row. */
const pageOfRows = z.object({
  done: z.boolean().optional(),
  nextRecordsUrl: z.string().optional(),
  records: z.array(z.record(z.string(), z.unknown())),
});
type PageOfRows = z.infer<typeof pageOfRows>;

/**
 * The history reads and deletes over a jsforce connection.
 *
 * @param onRequest - Told after each call, with what it was: the run counts
 *   its requests and watches the org's day.
 * @param describe - The run's own describes, each object asked once.
 */
export function historyOrgOf(
  conn: Pick<Connection, 'describe' | 'query' | 'queryMore' | 'destroy' | 'tooling'> &
    Partial<Pick<Connection, 'instanceUrl'>>,
  onRequest: (what: string) => void = () => {},
  describe: (objectApiName: string) => Promise<unknown> = (name) => conn.describe(name),
): HistoryOrg {
  const reads = articleReads(conn);
  /** The rows of a page and of those after it. */
  const pagesFrom = async (first: PageOfRows): Promise<Array<Record<string, unknown>>> => {
    const rows = [...first.records];
    let page = first;
    while (page.done === false && page.nextRecordsUrl) {
      page = await reads.queryMore<Record<string, unknown>>(page.nextRecordsUrl);
      onRequest('feed read');
      for (const row of page.records) rows.push(row);
    }
    return rows;
  };
  return {
    describe,
    rows: async (soql) => {
      const first = await reads.query<Record<string, unknown>>(soql);
      onRequest('feed read');
      const rows = await pagesFrom(first);
      // A sub-select that holds more than a page of its own ends in the next.
      for (const row of rows) {
        for (const [name, value] of Object.entries(row)) {
          const under = pageOfRows.safeParse(value);
          if (!under.success || under.data.done !== false) continue;
          row[name] = { ...under.data, done: true, records: await pagesFrom(under.data) };
        }
      }
      return rows;
    },
    count: async (soql) => {
      const answer = await conn.query(soql);
      onRequest('history count');
      return answer.totalSize;
    },
    ids: async (soql) => {
      let page = await reads.query<Record<string, unknown>>(soql);
      onRequest('history read');
      const ids = page.records.map((row) => row.Id);
      while (!page.done && page.nextRecordsUrl) {
        page = await reads.queryMore<Record<string, unknown>>(page.nextRecordsUrl);
        onRequest('history read');
        ids.push(...page.records.map((row) => row.Id));
      }
      return ids.filter(isRecordId);
    },
    destroy: async (objectApiName, ids) => {
      const answer = await conn.destroy(objectApiName, ids);
      onRequest('history delete');
      return answer;
    },
    tooling: {
      // Which fields the org tracks, which no run changes: a command asks it once.
      query: (soql) =>
        readOnce(`${conn.instanceUrl ?? ''} tooling ${soql}`, async () => {
          const page = await conn.tooling.query(soql);
          onRequest('history fields');
          return page;
        }),
      more: async (url) => {
        const page = await conn.tooling.queryMore(url);
        onRequest('history fields');
        return page;
      },
    },
  };
}

const describedSchema = z
  .object({
    deletable: z.boolean().optional(),
    fields: z
      .array(
        z
          .object({
            name: z.string(),
            compoundFieldName: z.string().nullish(),
            type: z.string().nullish(),
            length: z.number().nullish(),
            extraTypeInfo: z.string().nullish(),
          })
          .loose(),
      )
      .optional(),
    childRelationships: z
      .array(
        z
          .object({
            childSObject: z.string(),
            field: z.string(),
            relationshipName: z.string().nullish(),
          })
          .loose(),
      )
      .optional(),
  })
  .loose();

/** An object's history, as its describe names it: the object, and its field naming the record. */
export interface HistoryOfRecords {
  historyObject: string;
  parentField: string;
}

/**
 * The history object of an object, from its describe: the child relationship
 * `Histories`. None when the object has none.
 */
export function historyOf(described: unknown): HistoryOfRecords | undefined {
  const parsed = describedSchema.safeParse(described);
  if (!parsed.success) return undefined;
  const found = (parsed.data.childRelationships ?? []).find(
    (r) => r.relationshipName === 'Histories',
  );
  if (!found || !API_NAME.test(found.childSObject) || !API_NAME.test(found.field)) return undefined;
  return { historyObject: found.childSObject, parentField: found.field };
}

/** The text areas past 255 characters a history tracks without their value. */
const SHORT_TEXT_AREA = 255;

/**
 * The fields of `fields` whose changes the history tracks without their
 * value, by the object's describe: a long text area — a text area of more
 * than 255 characters — and a rich text area. On a scratch org whose cases
 * track Description (32,000 characters), a change of it wrote
 * `{"Field":"Description","DataType":"StringPlusClob","OldValue":null,
 * "NewValue":null}`, and a solution's rich text SolutionNote the same with
 * `HtmlStringPlusClob`: a masking leaves nothing of them there. The describe
 * says it before any line exists, and the run has read it already; the
 * DataType of the lines says it only of a field changed before.
 */
export function fieldsTrackedWithoutValue(fields: readonly string[], described: unknown): string[] {
  const parsed = describedSchema.safeParse(described);
  const describedFields = parsed.success ? (parsed.data.fields ?? []) : [];
  return fields.filter((field) => {
    const found = describedFields.find((f) => f.name.toLowerCase() === field.toLowerCase());
    return (
      found?.type === 'textarea' &&
      ((found.length ?? 0) > SHORT_TEXT_AREA || found.extraTypeInfo === 'richtextarea')
    );
  });
}

/**
 * The names a history writes the changes of `fields` under, its `Field`
 * column: each field, the compound field it is part of (`MailingAddress` for
 * `MailingStreet`, `Name` for `FirstName`), and Account's name as `TextName`
 * besides `Name`. A name too many selects no line; one too few leaves the
 * lines under it. A field tracked without its value is left out: its lines
 * hold none, and are neither counted nor deleted.
 */
export function historyFieldNames(
  objectApiName: string,
  fields: readonly string[],
  described: unknown,
): string[] {
  const parsed = describedSchema.safeParse(described);
  const describedFields = parsed.success ? (parsed.data.fields ?? []) : [];
  const valueless = new Set(
    fieldsTrackedWithoutValue(fields, described).map((f) => f.toLowerCase()),
  );
  const names: string[] = [];
  const add = (name: string | null | undefined): void => {
    if (!name || !API_NAME.test(name)) return;
    if (!names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
  };
  for (const field of fields) {
    if (valueless.has(field.toLowerCase())) continue;
    add(field);
    add(
      describedFields.find((f) => f.name.toLowerCase() === field.toLowerCase())?.compoundFieldName,
    );
  }
  if (objectApiName.toLowerCase() === 'account' && names.some((n) => n === 'Name')) add('TextName');
  return names;
}

/** The records a run is for, on one object: every one, those a condition selects, or these. */
export type HistoryRecords = { all: true } | { where: string } | { ids: readonly string[] };

/** One object a run writes: the fields it writes there, and the records. */
export interface HistoryTarget {
  objectApiName: string;
  fields: readonly string[];
  records: HistoryRecords;
}

/** What a run needs of an object's history, or of its feed, to count and delete what it holds. */
export interface HistoryOfObject extends MaskingHistoryObject {
  parentField: string;
  /** The names the history, or the feed, says the run's fields under. */
  names: string[];
}

/** `names` quoted for an `IN (…)`. */
function quoted(names: readonly string[]): string {
  return names.map((name) => `'${name}'`).join(', ');
}

/**
 * The names one statement reads the lines of: all of them, or as many as leave
 * its URI room for two hundred ids. A masking of everything names each text of
 * one line of its object, a few hundred on a wide one, and the org refuses a
 * statement for its length.
 */
export function namesPerStatement(names: readonly string[]): string[][] {
  const groups: string[][] = [];
  let length = Infinity;
  for (const name of names) {
    const cost = uriLength(`'${name}', `);
    if (length + cost > MAX_SELECT_URI_CHARS) {
      groups.push([]);
      length = 0;
    }
    groups.at(-1)!.push(name);
    length += cost;
  }
  return groups;
}

/**
 * The lines of `of` that hold a value of its fields: its statements from
 * `FROM` on, one as a rule ({@link namesPerStatement}), no line in two.
 */
function linesOf(of: Pick<HistoryOfObject, 'historyObject' | 'parentField' | 'names'>): string[] {
  return namesPerStatement(of.names).map(
    (names) => `FROM ${of.historyObject} WHERE Field IN (${quoted(names)})`,
  );
}

/**
 * The records a count is for, by Id: none for every record of the object;
 * the first {@link HISTORY_COUNT_RECORDS} a condition selects, and whether it
 * selects more; or those given.
 */
async function idsToCount(
  org: Pick<HistoryOrg, 'ids'>,
  objectApiName: string,
  records: HistoryRecords,
): Promise<{ ids?: string[]; atLeast: boolean }> {
  if ('all' in records) return { atLeast: false };
  if ('ids' in records) return { ids: records.ids.filter(isRecordId), atLeast: false };
  if (!API_NAME.test(objectApiName)) throw new Error(`Not an object name: ${objectApiName}`);
  const ids = await org.ids(
    `SELECT Id FROM ${objectApiName} WHERE ${records.where} ORDER BY Id ` +
      `LIMIT ${HISTORY_COUNT_RECORDS + 1}`,
  );
  return { ids: ids.slice(0, HISTORY_COUNT_RECORDS), atLeast: ids.length > HISTORY_COUNT_RECORDS };
}

/**
 * Count the lines of history of `of` that hold a value of its fields, for
 * `records`: one count for every record of the object; by two hundred ids
 * for a run held to a condition, whose first {@link HISTORY_COUNT_RECORDS}
 * records are read, or to given records. The `created` line a record has,
 * which holds no value, is not counted.
 */
export async function countHistoryLines(
  org: Pick<HistoryOrg, 'count' | 'ids'>,
  objectApiName: string,
  of: Pick<HistoryOfObject, 'historyObject' | 'parentField' | 'names'>,
  records: HistoryRecords,
): Promise<{ rows: number; atLeast?: true }> {
  if (of.names.length === 0) return { rows: 0 };
  const { ids, atLeast } = await idsToCount(org, objectApiName, records);
  const lines = linesOf(of);
  let rows = 0;
  if (ids === undefined) {
    for (const each of lines) rows += await org.count(`SELECT COUNT() ${each}`);
    return { rows };
  }
  for (const list of idLists(ids)) {
    for (const each of lines) {
      rows += await org.count(`SELECT COUNT() ${each} AND ${of.parentField} IN (${list})`);
    }
  }
  return atLeast ? { rows, atLeast: true } : { rows };
}

/** What of its history a run asks for. */
export interface HistoryRead {
  /**
   * Whether to count the lines and the posts; a run that only deletes them, or
   * counts what is left, does not. The posts a user may not delete are counted
   * all the same: whether there are some says if a run that deletes is refused.
   */
  count: boolean;
  /** Only the feeds, which the describes a run has read already say: nothing more is asked of the org. */
  feedsOnly?: boolean;
  /**
   * What `FieldDefinition` already answered for some of the objects, by
   * object name, its refusal included: those are not asked again. A caller
   * that read the classification gives it: one statement per object, not two.
   */
  definitions?: ReadonlyMap<string, ObjectFieldDefinitions>;
}

/** What the page and the command line are told of an object's history: no statement's parts. */
export function saidOfHistory({
  parentField: _parent,
  names: _names,
  ...said
}: HistoryOfObject): MaskingHistoryObject {
  return said;
}

/**
 * What field history keeps of what a run writes, object by object: which of
 * the fields it writes the history tracks, the lines that already hold their
 * values for the records it is for, and whether the user may delete them.
 *
 * An object whose history tracks none of the fields the run writes is left
 * out, as is one with no history: the run adds nothing to it. One whose
 * tracking the org would not say (`FieldDefinition` refused, for want of
 * View Setup) is kept, its lines counted, with what the org said under
 * `unread`. Nothing here stops a run: a read the org refuses is said.
 *
 * The feed of an object the org follows is one more entry, `feed`, after its
 * history: the posts that hold a value of the fields written, none of them
 * the run's. One that holds none is there with `rows` at zero.
 */
export async function readMaskingHistory(
  org: HistoryOrg,
  targets: readonly HistoryTarget[],
  options: HistoryRead,
): Promise<HistoryOfObject[]> {
  const wanted = targets.filter((t) => t.fields.length > 0 && API_NAME.test(t.objectApiName));
  if (wanted.length === 0) return [];
  if (options.feedsOnly) return feedsWritten(wanted, (name) => org.describe(name));
  const given = (objectApiName: string): ObjectFieldDefinitions | undefined =>
    [...(options.definitions ?? [])].find(
      ([name]) => name.toLowerCase() === objectApiName.toLowerCase(),
    )?.[1];
  const toRead = wanted.map((t) => t.objectApiName).filter((name) => given(name) === undefined);
  const { objects: read } =
    toRead.length > 0
      ? await readFieldDefinitions(org.tooling, toRead)
      : { objects: new Map<string, ObjectFieldDefinitions>() };
  const definitions = new Map(
    wanted.map((t) => [t.objectApiName, given(t.objectApiName) ?? read.get(t.objectApiName)]),
  );
  const found: HistoryOfObject[] = [];
  for (const target of wanted) {
    let described: unknown;
    try {
      described = await org.describe(target.objectApiName);
    } catch {
      // The run itself reads this describe, and says why it cannot.
      continue;
    }
    const reads = idsReadOnce(org);
    const defs = definitions.get(target.objectApiName);
    const history = await historyEntry(reads, target, described, defs, options);
    if (history) found.push(history);
    const feed = await feedEntry(reads, target, described, options);
    if (feed) found.push(feed);
  }
  return found;
}

/** The reads of `org`, a statement that selects ids asked once: the history and the feed read the same. */
function idsReadOnce(org: HistoryOrg): HistoryOrg {
  const asked = new Map<string, Promise<string[]>>();
  return {
    describe: (name) => org.describe(name),
    count: (soql) => org.count(soql),
    rows: (soql) => org.rows(soql),
    destroy: (objectApiName, ids) => org.destroy(objectApiName, ids),
    tooling: org.tooling,
    ids: (soql) => {
      const answer = asked.get(soql) ?? org.ids(soql);
      asked.set(soql, answer);
      return answer;
    },
  };
}

/** The history of one object a run writes, as {@link readMaskingHistory} says it; or nothing. */
async function historyEntry(
  org: HistoryOrg,
  target: HistoryTarget,
  described: unknown,
  defs: ObjectFieldDefinitions | undefined,
  options: { count: boolean },
): Promise<HistoryOfObject | undefined> {
  const history = historyOf(described);
  if (!history) return undefined;
  const parsed = describedSchema.safeParse(described);
  const compoundOf = (field: string): string | undefined =>
    (parsed.success ? (parsed.data.fields ?? []) : []).find(
      (f) => f.name.toLowerCase() === field.toLowerCase(),
    )?.compoundFieldName ?? undefined;
  const tracked = (name: string | undefined): boolean =>
    name !== undefined && defs?.fields.get(name.toLowerCase())?.historyTracked === true;
  const valueless = fieldsTrackedWithoutValue(target.fields, described);
  const allTracked = target.fields.filter((f) => tracked(f) || tracked(compoundOf(f)));
  const trackedFields = allTracked.filter((f) => !valueless.includes(f));
  const withoutValue = allTracked.filter((f) => valueless.includes(f));
  if (defs?.refused === undefined && allTracked.length === 0) return undefined;
  const entry: HistoryOfObject = {
    objectApiName: target.objectApiName,
    historyObject: history.historyObject,
    parentField: history.parentField,
    names: historyFieldNames(target.objectApiName, target.fields, described),
    trackedFields,
    ...(withoutValue.length > 0 ? { withoutValue } : {}),
    deletable: false,
    ...(defs?.refused !== undefined
      ? { unread: `which fields its history tracks was not read: ${defs.refused}` }
      : {}),
  };
  try {
    const own = describedSchema.parse(await org.describe(history.historyObject));
    entry.deletable = own.deletable === true;
  } catch (err: unknown) {
    entry.unread = `${history.historyObject} was not read: ${extractErrorMessage(err)}`;
    return entry;
  }
  if (options.count) {
    try {
      const counted = await countHistoryLines(org, target.objectApiName, entry, target.records);
      entry.rows = counted.rows;
      if (counted.atLeast) entry.atLeast = true;
    } catch (err: unknown) {
      entry.unread = `its lines were not counted: ${extractErrorMessage(err)}`;
    }
  }
  return entry;
}

/** The feed of one object a run writes, as {@link readMaskingHistory} says it; or nothing. */
async function feedEntry(
  org: HistoryOrg,
  target: HistoryTarget,
  described: unknown,
  options: { count: boolean },
): Promise<HistoryOfObject | undefined> {
  const entry = feedWritten(target, described);
  if (!entry) return undefined;
  try {
    entry.deletable = describedSchema.parse(await org.describe(FEED_POSTS)).deletable === true;
  } catch (err: unknown) {
    entry.unread = `${FEED_POSTS} was not read: ${extractErrorMessage(err)}`;
    return entry;
  }
  // A run asks no count, but of posts the user may not delete: it is refused
  // where there are some, as its dry run is, and only there.
  if (!options.count && entry.deletable) return entry;
  try {
    const { ids, atLeast } = await idsToCount(org, target.objectApiName, target.records);
    const counted = await countTrackedPosts(org, entry, ids);
    entry.rows = counted.rows;
    entry.trackedFields = counted.fields;
    if (counted.atLeast || atLeast) entry.atLeast = true;
    if (counted.commented > 0) entry.commented = counted.commented;
    if (counted.withOtherFields > 0) entry.withOtherFields = counted.withOtherFields;
  } catch (err: unknown) {
    entry.unread = `its posts were not counted: ${extractErrorMessage(err)}`;
  }
  return entry;
}

/** The feed of an object a run writes, when the org follows it, from its describe alone. */
function feedWritten(
  { objectApiName, fields }: Pick<HistoryTarget, 'objectApiName' | 'fields'>,
  described: unknown,
): HistoryOfObject | undefined {
  const feed = feedOf(described);
  if (feed === undefined) return undefined;
  const history = historyFieldNames(objectApiName, fields, described);
  const names = feedFieldNames(objectApiName, history, fields);
  if (names.length === 0) return undefined;
  const of = { objectApiName, historyObject: feed, feed: true as const, parentField: 'ParentId' };
  return { ...of, names, trackedFields: [], deletable: false };
}

/** The names the posts of an object say `fields` under, from its describe, in lowercase. */
export function postNamesOf(
  objectApiName: string,
  fields: readonly string[],
  described: unknown,
): ReadonlySet<string> {
  const names = feedWritten({ objectApiName, fields }, described)?.names ?? [];
  return new Set(names.map((name) => name.toLowerCase()));
}

/** The feeds of the objects a run writes, each from its describe: one refused is left out. */
async function feedsWritten(
  targets: readonly HistoryTarget[],
  describe: (objectApiName: string) => Promise<unknown>,
): Promise<HistoryOfObject[]> {
  const feeds: HistoryOfObject[] = [];
  for (const target of targets) {
    const described = await describe(target.objectApiName).catch(() => undefined);
    const feed = feedWritten(target, described);
    if (feed) feeds.push(feed);
  }
  return feeds;
}

/** What one delete of lines of history did. */
export interface HistoryPurged {
  deleted: number;
  refused: number;
  /**
   * Lines still holding a value of the fields, for the records read, counted
   * after; or, when that count failed, those no delete answered it deleted.
   */
  left: number;
  /** The records whose lines it did not reach: a stop came first. */
  notReached: string[];
  /** The records whose lines it could not read: neither `left` nor `refused` counts theirs. */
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
 * Delete, for good, the lines of history of `of` that hold a value of its
 * fields for the records `parents` lists: read by two hundred records, then
 * deleted by two hundred lines, each line on its own, and counted again
 * after. The `created` line of a record, which holds no value, stays. A stop
 * is honoured before each two hundred records: those not reached are given
 * back, as are those whose lines could not be read. A refusal of the org is
 * counted, and the rest goes on.
 */
export async function purgeHistoryLines(
  org: HistoryOrg,
  of: Pick<HistoryOfObject, 'historyObject' | 'parentField' | 'names'>,
  parents: readonly string[],
  stop: () => boolean = () => false,
): Promise<HistoryPurged> {
  const purged: HistoryPurged = {
    ...{ deleted: 0, refused: 0, left: 0, notReached: [], errors: [] },
    ...{ unread: { ids: [], why: [] }, mostPerCall: 0 },
  };
  const ids = parents.filter(isRecordId);
  const note = (message: string): void => {
    if (!purged.errors.includes(message) && purged.errors.length < 5) purged.errors.push(message);
  };
  if (of.names.length === 0) return purged;
  for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
    if (stop()) {
      purged.notReached = ids.slice(at);
      break;
    }
    const records = ids.slice(at, at + RECORDS_PER_CALL);
    const [list] = idLists(records);
    const wheres = linesOf(of).map((each) => `${each} AND ${of.parentField} IN (${list})`);
    let lines: string[] = [];
    try {
      for (const where of wheres) lines = lines.concat(await org.ids(`SELECT Id ${where}`));
    } catch (err: unknown) {
      if (stop()) {
        purged.notReached = ids.slice(at);
        break;
      }
      noteUnread(purged.unread, records, err);
      continue;
    }
    // Their read, their deletes, and the count of what is left.
    const calls = 2 * wheres.length + Math.ceil(lines.length / RECORDS_PER_CALL);
    purged.mostPerCall = Math.max(purged.mostPerCall, calls);
    // A record holds as many lines as its fields changed: a stop is heard
    // before each call, and the lines left are read again.
    let stopped = false;
    let gone = 0;
    let refused = 0;
    const refusals: string[] = [];
    /** Whether a line the org gave no answer of may be deleted. */
    let unanswered = false;
    for (let from = 0; from < lines.length; from += RECORDS_PER_CALL) {
      stopped = stop();
      if (stopped) break;
      const part = lines.slice(from, from + RECORDS_PER_CALL);
      try {
        const answer = deleteAnswerSchema.safeParse(await org.destroy(of.historyObject, part));
        const rows = answer.success ? answer.data : [];
        for (const row of rows) {
          if (row.success) {
            gone++;
            continue;
          }
          refused++;
          const first = row.errors?.[0];
          refusals.push(formatSaveError(first ?? 'The org gave no reason.'));
        }
        // An answer that names fewer lines than were sent says nothing of the rest.
        refused += Math.max(0, part.length - rows.length);
        if (rows.length < part.length) unanswered = true;
      } catch (err: unknown) {
        unanswered = true;
        refused += part.length;
        refusals.push(extractErrorMessage(err));
      }
    }
    purged.deleted += gone;
    if (stopped) {
      purged.notReached = ids.slice(at);
      break;
    }
    // Once each delete was answered, no more is left than what none of them deleted.
    let left = lines.length - gone;
    try {
      let counted = 0;
      for (const where of wheres) counted += await org.count(`SELECT COUNT() ${where}`);
      left = counted;
    } catch (err: unknown) {
      if (unanswered) {
        noteUnread(purged.unread, records, err);
        continue;
      }
    }
    purged.left += left;
    purged.refused += refused;
    for (const refusal of refusals) note(refusal);
  }
  return purged;
}

/**
 * The lines of field history still holding a value of `fields` for the
 * records `ids` lists, on one object: what a proof of a masking says of the
 * history, without a value. `none` when the object has no history; `unread`
 * with what the org said when it would not tell.
 */
export async function countHistoryLeft(
  org: Pick<HistoryOrg, 'describe' | 'count' | 'ids'>,
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
): Promise<{ historyObject: string; left: number } | { none: true } | { unread: string }> {
  try {
    const described = await org.describe(objectApiName);
    const history = historyOf(described);
    if (!history) return { none: true };
    const names = historyFieldNames(objectApiName, fields, described);
    const { rows } = await countHistoryLines(org, objectApiName, { ...history, names }, { ids });
    return { historyObject: history.historyObject, left: rows };
  } catch (err: unknown) {
    return { unread: extractErrorMessage(err) };
  }
}

/**
 * The posts of the feed still holding a value of `fields` for the records
 * `ids` lists, on one object: what a proof of a masking says of the feed,
 * without a value. `none` where the org does not follow the object.
 */
export async function countFeedLeft(
  org: Pick<HistoryOrg, 'describe' | 'rows'>,
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
): Promise<
  { historyObject: string; left: number; commented: number } | { none: true } | { unread: string }
> {
  try {
    const feed = feedWritten({ objectApiName, fields }, await org.describe(objectApiName));
    if (!feed) return { none: true };
    const { rows, commented } = await countTrackedPosts(org, feed, ids);
    return { historyObject: feed.historyObject, left: rows, commented };
  } catch (err: unknown) {
    return { unread: extractErrorMessage(err) };
  }
}

/** The objects whose history, or feed, a run may not delete, among those it keeps lines on. */
export function notDeletable(objects: readonly MaskingHistoryObject[]): MaskingHistoryObject[] {
  // A history that keeps no value of what the run writes has nothing to delete.
  return objects.filter((o) => historyHoldsValues(o) && !o.deletable);
}

/**
 * Why a run asked to delete field history and feed posts is refused before
 * it writes: the history objects the user may not delete from, with the two
 * gestures in Setup that let them, and the feeds, with the access it takes.
 */
export function historyNotDeletableMessage(objects: readonly MaskingHistoryObject[]): string {
  const named = (of: readonly MaskingHistoryObject[]): string =>
    of.map((o) => o.historyObject || o.objectApiName).join(', ');
  const lines = objects.filter((o) => !o.feed);
  const feeds = objects.filter((o) => o.feed === true);
  const own = (of: readonly MaskingHistoryObject[]): MaskingHistoryObject[] =>
    of.filter((o) => !o.elsewhere);
  const elsewhere = objects.filter((o) => o.elsewhere === true);
  const what = [
    ...(own(lines).length > 0
      ? [`the field history of what the run writes (${named(own(lines))})`]
      : []),
    ...(own(feeds).length > 0 ? [`the posts of its feed (${named(own(feeds))})`] : []),
    ...(elsewhere.length > 0
      ? [`what other records say of the person erased (${named(elsewhere)})`]
      : []),
  ].join(' or ');
  return (
    `Nothing was written: this user cannot delete ${what}. ` +
    (lines.length > 0 ? `${HISTORY_SETUP_WAY} ` : '') +
    (feeds.length > 0 ? `${FEED_SETUP_WAY} ` : '') +
    `Or run it without deleting the history.`
  );
}
