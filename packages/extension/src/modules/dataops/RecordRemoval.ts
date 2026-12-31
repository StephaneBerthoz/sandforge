import * as z from 'zod';
import type { Connection } from 'jsforce';
import type { RelatedRecordCount, RemovalOutcome } from '@sandforge/shared';
import { recordWriteHeaders } from '@sandforge/shared';

import {
  assertSoqlFieldPath,
  assertSoqlIdentifier,
  sanitizeSoqlValue,
} from '../../core/common/soqlValidator.js';
import { formatSaveError, saveErrorDetail } from '../../core/common/existingRecordMatch.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  emailNobodyDeletes,
  refusedForAnUnknown,
  sentApart,
  undeletableEmailsOf,
  type ApartHooks,
} from '../../core/removal/undeletableEmails.js';
import { checkApiLimits } from '../../core/common/sforceLimitParser.js';
import {
  conditionHeaders,
  datedByTheOrgAs,
  type WriteCondition,
} from '../../core/common/updateUnlessChanged.js';
import { deleteMeets } from '../../core/removal/refusingCascades.js';
import { askedWithArchived } from './archivedActivities.js';
import type { DescribedObject } from './DataQualityScanner.js';

/**
 * What the compliance and cleanup work needs from an org: describes, queries
 * that come back in one page, and the two writes an erasure makes — an update
 * that overwrites fields, a delete that sends records to the recycle bin.
 */
export interface OrgSession {
  describe(objectApiName: string): Promise<unknown>;
  describeGlobal(): Promise<unknown>;
  /** `scanAll` reads the archived activities and the recycle bin too (`queryAll`). */
  query(
    soql: string,
    options?: { scanAll?: boolean },
  ): Promise<{ totalSize: number; records: unknown[] }>;
  /**
   * Write `records` over the org's, in one call. Held to `condition`, those the
   * org dates modified later are refused, each alone (`updateUnlessChanged`):
   * whoever wraps an org passes it on, or a change made since they were read is
   * written over.
   */
  update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    condition?: WriteCondition,
  ): Promise<unknown>;
  destroy(objectApiName: string, ids: string[]): Promise<unknown>;
}

/**
 * The session over a jsforce connection. Each query answers in one page: every
 * query the compliance and cleanup work sends carries a LIMIT within it.
 *
 * @param conn - The org's connection.
 * @param context - Names the work in the API-usage warnings.
 */
export function orgSession(conn: Connection, context: string): OrgSession {
  return {
    describe: (objectApiName) => conn.describe(objectApiName),
    describeGlobal: () => conn.describeGlobal(),
    query: async (soql, options) => {
      const answer = options?.scanAll
        ? await conn.query<Record<string, unknown>>(soql, { scanAll: true })
        : await conn.query<Record<string, unknown>>(soql);
      checkApiLimits(conn.limitInfo, context);
      return { totalSize: answer.totalSize, records: answer.records };
    },
    // A duplicate rule can block an edit as it blocks a create: an erasure, or
    // an order a removal drafts and gives its status back, would be refused.
    update: (objectApiName, records, condition) =>
      conn
        .sobject(objectApiName)
        .update(records as Array<Record<string, unknown> & { Id: string }>, {
          headers: { ...recordWriteHeaders(), ...conditionHeaders(condition) },
        }),
    destroy: (objectApiName, ids) => conn.sobject(objectApiName).destroy(ids),
  };
}

/**
 * Records one write carries, and Ids one `IN` list names: the most the org
 * takes in one collection call, and a list short enough for a query sent in a
 * URL.
 */
export const RECORDS_PER_CALL = 200;

/**
 * Relationships whose records are counted before a delete. Past it, the
 * related objects left are named as not counted rather than queried: an
 * account has some fifty cascading relationships, most of them the org's own
 * bookkeeping, and the ones people work with come well under this.
 */
export const RELATED_COUNT_LIMIT = 30;

/** Columns past which a read by Id names fewer records per query. */
const WIDE_OBJECT_COLUMNS = 100;

/** Queries sent at once while counting related records. */
export const RELATED_COUNT_CONCURRENCY = 4;

/** How many rejected rows are echoed back: an org repeats a handful of reasons. */
export const ERROR_SAMPLE_LIMIT = 10;

/** A Salesforce record Id: 15 or 18 letters and digits. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** Whether a string can be a record Id, and so be written into a query. */
export function isRecordId(value: unknown): value is string {
  return typeof value === 'string' && RECORD_ID.test(value);
}

/** The key both lengths of a record's Id share. */
export const recordKeyOf = (id: string): string => id.slice(0, 15);

/** `ids` in lists of at most `size`, quoted for an `IN (…)`. */
export function idLists(ids: readonly string[], size: number = RECORDS_PER_CALL): string[] {
  const lists: string[] = [];
  for (let at = 0; at < ids.length; at += size) {
    lists.push(
      ids
        .slice(at, at + size)
        .map((id) => `'${sanitizeSoqlValue(id)}'`)
        .join(', '),
    );
  }
  return lists;
}

/** One row of a write's answer. */
const saveResultSchema = z
  .object({
    success: z.boolean(),
    id: z.string().nullish(),
    errors: z.array(z.union([z.object({ message: z.string() }).loose(), z.string()])).optional(),
  })
  .loose();

/** One object of `describeGlobal`, as far as it is read here. */
const globalObjectSchema = z
  .object({
    name: z.string(),
    label: z.string(),
    queryable: z.boolean().optional(),
    createable: z.boolean().optional(),
    layoutable: z.boolean().optional(),
  })
  .loose();

const describeGlobalSchema = z.object({ sobjects: z.array(globalObjectSchema) }).loose();

/**
 * The org's objects a person works with, by name, with their labels:
 * queryable, createable, and given a page layout. That leaves out what the org
 * keeps for itself behind a record — its history, its sharing rows, its feed.
 */
export async function workedObjects(
  conn: Pick<OrgSession, 'describeGlobal'>,
): Promise<Map<string, string>> {
  const global = describeGlobalSchema.parse(await conn.describeGlobal());
  return new Map(
    global.sobjects
      .filter((o) => o.queryable === true && o.createable === true && o.layoutable === true)
      .map((o) => [o.name, o.label]),
  );
}

/** What the org deletes along with some records, as far as it was counted. */
export interface RelatedRecords {
  related: RelatedRecordCount[];
  /** Labels of the related objects left uncounted: past the limit, or refused. */
  uncounted: string[];
}

/** Run `tasks` with at most `limit` in flight; the results come back in the tasks' order. */
export async function inPool<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = new Array<T>(tasks.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

/** A count, or a read, of the rows a statement selects. */
type Ask = (soql: string) => Promise<{ totalSize: number; records: unknown[] }>;

/** How many rows of `child` a condition selects, those of `gone` left out. */
export async function countExcept(
  ask: Ask,
  child: string,
  where: string,
  gone: readonly string[],
): Promise<number> {
  const count = async (condition: string): Promise<number> =>
    (await ask(`SELECT COUNT() FROM ${child} WHERE ${condition}`)).totalSize;
  let rows = await count(where);
  for (const list of rows > 0 ? idLists(gone) : []) {
    rows -= await count(`${where} AND Id IN (${list})`);
  }
  return rows;
}

/**
 * The records of other objects the org deletes along with `ids`: for every
 * relationship the describe marks `cascadeDelete` to an object people work
 * with, how many of its records point at one of `ids`. An account takes its
 * contacts and opportunities with it, a contact its tasks and campaign
 * memberships — none of which the delete itself names. The tasks and events
 * the org archived go with the others, and are counted with them. Those the
 * org refuses the delete for instead are not: `planDelete` reads them.
 *
 * @param conn - The org.
 * @param object - The describe of the object whose records are deleted.
 * @param ids - The records to delete.
 * @param worked - {@link workedObjects} of the org.
 * @param before - Per object, the records the same act deletes before these.
 */
export async function countRelated(
  conn: Pick<OrgSession, 'query'>,
  object: DescribedObject,
  ids: readonly string[],
  worked: ReadonlyMap<string, string>,
  before: ReadonlyMap<string, readonly string[]> = new Map(),
): Promise<RelatedRecords> {
  if (ids.length === 0) return { related: [], uncounted: [] };
  const relationships = (object.childRelationships ?? []).filter(
    (r) => worked.has(r.childSObject) && deleteMeets(r, object.name).along,
  );
  const counted = relationships.slice(0, RELATED_COUNT_LIMIT);
  const uncounted = new Set(
    relationships
      .slice(RELATED_COUNT_LIMIT)
      .map((r) => worked.get(r.childSObject) ?? r.childSObject),
  );
  const lists = idLists(ids);
  const ask = askedWithArchived((soql, options) => conn.query(soql, options));

  const answers = await inPool(
    counted.map((relationship) => async () => {
      try {
        const child = assertSoqlIdentifier(relationship.childSObject);
        const field = assertSoqlIdentifier(relationship.field);
        const { alongRows } = deleteMeets(relationship, object.name);
        let records = 0;
        for (const list of lists) {
          records += await countExcept(
            ask,
            child,
            `${field} IN (${list})${alongRows !== undefined ? ` AND ${alongRows}` : ''}`,
            before.get(relationship.childSObject) ?? [],
          );
        }
        return { relationship, records };
      } catch {
        return { relationship, records: null };
      }
    }),
    RELATED_COUNT_CONCURRENCY,
  );

  const byObject = new Map<string, number>();
  for (const { relationship, records } of answers) {
    const label = worked.get(relationship.childSObject) ?? relationship.childSObject;
    if (records === null) {
      uncounted.add(label);
      continue;
    }
    byObject.set(
      relationship.childSObject,
      (byObject.get(relationship.childSObject) ?? 0) + records,
    );
  }
  const related = [...byObject]
    .filter(([, records]) => records > 0)
    .map(([objectApiName, records]) => ({
      objectApiName,
      label: worked.get(objectApiName) ?? objectApiName,
      records,
    }))
    .sort((a, b) => b.records - a.records || a.label.localeCompare(b.label));
  return { related, uncounted: [...uncounted].sort() };
}

/**
 * The records one query of {@link readRecordsById} names. A query travels in
 * a URL: a wide object names fewer records per query, so the columns and the
 * Ids together stay short of what the org accepts.
 */
export function recordsPerRead(columns: number): number {
  return columns > WIDE_OBJECT_COLUMNS ? RECORDS_PER_CALL / 4 : RECORDS_PER_CALL;
}

/**
 * Read `fields` of the records `ids` names, in lists the org takes: their
 * own, or those of a record they name (`Account.Name`). Records deleted since
 * they were found simply do not come back.
 *
 * @param atOnce - Lists read at once; the records come back in the order of
 *   the lists all the same.
 * @param orThose - Of a list of the ids, the condition of other records to
 *   read with those.
 */
export async function readRecordsById(
  conn: Pick<OrgSession, 'query'>,
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
  atOnce = 1,
  orThose?: (list: string) => string,
): Promise<Array<Record<string, unknown>>> {
  const object = assertSoqlIdentifier(objectApiName);
  const names = [...new Set(['Id', ...fields])].map(assertSoqlFieldPath);
  const columns = names.join(', ');
  const perQuery = recordsPerRead(names.length);
  const answers = await inPool(
    idLists(ids, perQuery).map(
      (list) => () =>
        conn.query(
          `SELECT ${columns} FROM ${object} WHERE Id IN (${list})` +
            (orThose ? ` OR (${orThose(list)})` : ''),
        ),
    ),
    atOnce,
  );
  const records: Array<Record<string, unknown>> = [];
  for (const answer of answers) {
    for (const record of answer.records) {
      if (typeof record !== 'object' || record === null) continue;
      const values: Record<string, unknown> = { ...(record as Record<string, unknown>) };
      delete values.attributes;
      records.push(datedByTheOrgAs(values, record as Record<string, unknown>));
    }
  }
  return records;
}

/** What one write did to one object. */
export interface WriteCounts {
  done: number;
  failed: number;
  errors: Array<{ objectApiName: string; message: string; recordId?: string }>;
  /** Of a run that deletes, whether these were written over instead: a text that names the person. */
  writesOver?: true;
}

/**
 * What the org answers of a record that is gone already: deleted with another
 * of the same call, as the copies of an event in invitees' calendars go with
 * it, with its parent deleted by the same act, or by someone since. Of a
 * delete, that record is done with.
 */
const GONE = 'ENTITY_IS_DELETED';

/** The calls a delete sends again so, at most: those an object may take for a limit. */
const CALLS_APART = 500;

/** What the org says of a record it refused to write or delete; nothing of one it took. */
function refusalOf(row: unknown): string | undefined {
  const parsed = saveResultSchema.safeParse(row);
  if (parsed.success && parsed.data.success) return undefined;
  const first = parsed.success ? parsed.data.errors?.[0] : undefined;
  return first === undefined ? undefined : formatSaveError(first);
}

/**
 * Count the rows of a write's answer, keeping a sample of what the org
 * refused. A row refused names no record: `ids`, those sent, in the order the
 * answer follows, say which.
 *
 * @param deleting - Whether the write deletes: see {@link GONE}.
 */
function countAnswer(
  answer: unknown,
  objectApiName: string,
  counts: WriteCounts,
  ids: readonly unknown[],
  deleting = false,
): void {
  const rows = Array.isArray(answer) ? answer : [answer];
  for (const [at, row] of rows.entries()) {
    const parsed = saveResultSchema.safeParse(row);
    const first = parsed.success ? parsed.data.errors?.[0] : undefined;
    if (
      (parsed.success && parsed.data.success) ||
      (deleting && saveErrorDetail(first).statusCode === GONE)
    ) {
      counts.done++;
      continue;
    }
    counts.failed++;
    if (counts.errors.length < ERROR_SAMPLE_LIMIT) {
      const message = formatSaveError(first ?? 'The org gave no reason.');
      const recordId = ids[at];
      counts.errors.push({
        objectApiName,
        message,
        ...(isRecordId(recordId) ? { recordId } : {}),
      });
    }
  }
}

/**
 * Write `records` over the org's, {@link RECORDS_PER_CALL} at a time. A call
 * the org refuses whole counts every record of it as refused, and the rest
 * still go.
 *
 * @param signal - A cancel, honoured before each call: what the calls before
 *   it wrote is counted, the rest is not sent.
 */
export async function updateRecords(
  conn: Pick<OrgSession, 'update'>,
  objectApiName: string,
  records: ReadonlyArray<Record<string, unknown>>,
  signal?: AbortSignal,
): Promise<WriteCounts> {
  const counts: WriteCounts = { done: 0, failed: 0, errors: [] };
  for (let at = 0; at < records.length; at += RECORDS_PER_CALL) {
    if (signal?.aborted) break;
    const batch = records.slice(at, at + RECORDS_PER_CALL);
    try {
      countAnswer(
        await conn.update(objectApiName, [...batch]),
        objectApiName,
        counts,
        batch.map((record) => record.Id),
      );
    } catch (err: unknown) {
      counts.failed += batch.length;
      if (counts.errors.length < ERROR_SAMPLE_LIMIT) {
        counts.errors.push({ objectApiName, message: extractErrorMessage(err) });
      }
    }
  }
  return counts;
}

/**
 * Delete `ids`, {@link RECORDS_PER_CALL} at a time. The org sends them to its
 * recycle bin, and deletes along with them what cascades from them.
 *
 * A call the org refuses for an unknown exception goes again apart from the
 * record it may be for, most often an email nobody can delete
 * (`undeletableEmails.ts`), in {@link CALLS_APART} calls more at most.
 *
 * @param signal - A cancel, honoured before each call: what the calls before
 *   it deleted is counted, the rest stays in the org.
 * @param onAnswer - Told what the org answered of the records of each call,
 *   in the end for those that went again.
 */
export async function deleteRecords(
  conn: Pick<OrgSession, 'destroy' | 'query'>,
  objectApiName: string,
  ids: readonly string[],
  signal?: AbortSignal,
  onAnswer?: (ids: readonly string[], rows: readonly unknown[]) => void,
): Promise<WriteCounts> {
  const counts: WriteCounts = { done: 0, failed: 0, errors: [] };
  let apart = 0;
  /** The records of a call sent apart that threw, and what it threw: those of the calls before it hold their answers. */
  let broken: { ids: ReadonlySet<string>; message: string } | undefined;
  const send = async (part: string[]): Promise<unknown[]> => {
    const answer = await conn.destroy(objectApiName, part);
    return Array.isArray(answer) ? answer : [answer];
  };
  const hooks: ApartHooks<unknown> = {
    unknown: (row) => refusedForAnUnknown(refusalOf(row) ?? ''),
    send: async (part) => {
      try {
        return await send(part);
      } catch (err: unknown) {
        broken = { ids: new Set(part), message: extractErrorMessage(err) };
        return [];
      }
    },
    emailsOf: (part) =>
      undeletableEmailsOf((...asked) => conn.query(...asked), objectApiName, part),
    mayCall: () => signal?.aborted !== true && broken === undefined && apart++ < CALLS_APART,
  };
  for (let at = 0; at < ids.length; at += RECORDS_PER_CALL) {
    if (signal?.aborted) break;
    const batch = ids.slice(at, at + RECORDS_PER_CALL);
    broken = undefined;
    try {
      const { answers, emails } = await sentApart(batch, await send([...batch]), hooks);
      const rows = answers.map((row, index) => {
        const email = emails.get(batch[index]);
        const message =
          email !== undefined
            ? emailNobodyDeletes(email)
            : broken?.ids.has(batch[index])
              ? broken.message
              : undefined;
        return message === undefined ? row : { success: false, errors: [{ message }] };
      });
      countAnswer(rows, objectApiName, counts, batch, true);
      onAnswer?.(batch, rows);
    } catch (err: unknown) {
      counts.failed += batch.length;
      if (counts.errors.length < ERROR_SAMPLE_LIMIT) {
        counts.errors.push({ objectApiName, message: extractErrorMessage(err) });
      }
    }
  }
  return counts;
}

/**
 * The words Seed, Sync, Restore and Anonymize already use for a write that
 * did not fully land.
 */
export function writeStatus(done: number, failed: number): RemovalOutcome['status'] {
  if (failed === 0) return 'success';
  if (done === 0) return 'failure';
  return 'partial';
}

/** The outcome of writes to several objects, summed; an object written twice is counted once. */
export function removalOutcome(
  perObject: ReadonlyArray<{ objectApiName: string; counts: WriteCounts }>,
): RemovalOutcome {
  const done = perObject.reduce((sum, o) => sum + o.counts.done, 0);
  const failed = perObject.reduce((sum, o) => sum + o.counts.failed, 0);
  const objects = new Map<string, RemovalOutcome['objects'][number]>();
  for (const { objectApiName, counts } of perObject) {
    const known = objects.get(objectApiName);
    objects.set(objectApiName, {
      objectApiName,
      done: (known?.done ?? 0) + counts.done,
      failed: (known?.failed ?? 0) + counts.failed,
    });
  }
  return {
    status: writeStatus(done, failed),
    done,
    failed,
    objects: [...objects.values()],
    errors: perObject.flatMap((o) => o.counts.errors).slice(0, ERROR_SAMPLE_LIMIT),
  };
}
