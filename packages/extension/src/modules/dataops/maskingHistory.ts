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
 * Chatter's feed tracking (`FeedTrackedChange`) and Field Audit Trail
 * (`FieldHistoryArchive`) are not read: neither is reached by these deletes.
 *
 * Counts, object and field names only: never a value a line holds.
 */

import type { Connection } from 'jsforce';
import * as z from 'zod';
import type { MaskingHistoryObject, MaskingHistoryRunObject } from '@sandforge/shared';
import { historyHoldsValues } from '@sandforge/shared';

import { formatSaveError } from '../../core/common/existingRecordMatch.js';
import { articleReads } from '../../core/common/articleReads.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { readOnce } from '../../core/connection/readOnce.js';
import {
  readFieldDefinitions,
  type ObjectFieldDefinitions,
  type ToolingRead,
} from '../../core/precheck/fieldDefinitions.js';
import { idLists, isRecordId, RECORDS_PER_CALL } from './RecordRemoval.js';

/** The code a run asked to delete field history is refused under, where the user may not. */
export const HISTORY_NOT_DELETABLE = 'HISTORY_NOT_DELETABLE';

/** The two gestures in Setup that let the user delete lines of field history. */
export const HISTORY_SETUP_WAY =
  'In Setup, turn on "Enable Delete from Field History" (User Interface), then give the user ' +
  'the "Delete From Field History" permission in a permission set.';

/**
 * The most records of a run held to a condition whose lines are counted
 * before it: their ids are read first, and the lines counted by two hundred.
 * Past them, the count says at least.
 */
export const HISTORY_COUNT_RECORDS = 2_000;

/** An API name, as it goes into a statement: letters, digits and underscores. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What the history read and its deletes ask of an org. */
export interface HistoryOrg {
  describe(objectApiName: string): Promise<unknown>;
  /** The number a `SELECT COUNT()` answers. */
  count(soql: string): Promise<number>;
  /** The `Id` of every row a statement selects, its pages followed. */
  ids(soql: string): Promise<string[]>;
  /** Delete up to two hundred rows of one object, each on its own: the org's answer per row. */
  destroy(objectApiName: string, ids: string[]): Promise<unknown>;
  /** The Tooling reads `FieldDefinition` is asked through. */
  tooling: ToolingRead;
}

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
  return {
    describe,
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

/** What a run needs of an object's history to count and delete its lines. */
export interface HistoryOfObject extends MaskingHistoryObject {
  parentField: string;
  /** The names the history writes the run's fields under: its `Field IN (…)`. */
  names: string[];
}

/** `names` quoted for an `IN (…)`. */
function quoted(names: readonly string[]): string {
  return names.map((name) => `'${name}'`).join(', ');
}

/** The lines of `of` that hold a value of its fields: its statement from `FROM` on. */
function linesOf(of: Pick<HistoryOfObject, 'historyObject' | 'parentField' | 'names'>): string {
  return `FROM ${of.historyObject} WHERE Field IN (${quoted(of.names)})`;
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
  if ('all' in records) return { rows: await org.count(`SELECT COUNT() ${linesOf(of)}`) };
  let ids: string[];
  let atLeast = false;
  if ('where' in records) {
    if (!API_NAME.test(objectApiName)) throw new Error(`Not an object name: ${objectApiName}`);
    ids = await org.ids(
      `SELECT Id FROM ${objectApiName} WHERE ${records.where} ORDER BY Id ` +
        `LIMIT ${HISTORY_COUNT_RECORDS + 1}`,
    );
    if (ids.length > HISTORY_COUNT_RECORDS) {
      ids = ids.slice(0, HISTORY_COUNT_RECORDS);
      atLeast = true;
    }
  } else {
    ids = records.ids.filter(isRecordId);
  }
  let rows = 0;
  for (const list of idLists(ids)) {
    rows += await org.count(`SELECT COUNT() ${linesOf(of)} AND ${of.parentField} IN (${list})`);
  }
  return atLeast ? { rows, atLeast: true } : { rows };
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
 * @param count - Whether to count the lines; a run that only needs to know
 *   whether it may delete them does not.
 * @param definitions - What `FieldDefinition` already answered for some of
 *   the objects, by object name, its refusal included: those are not asked
 *   again. A caller that read the classification gives it: one statement per
 *   object, not two.
 */
export async function readMaskingHistory(
  org: HistoryOrg,
  targets: readonly HistoryTarget[],
  options: { count: boolean; definitions?: ReadonlyMap<string, ObjectFieldDefinitions> },
): Promise<HistoryOfObject[]> {
  const wanted = targets.filter((t) => t.fields.length > 0 && API_NAME.test(t.objectApiName));
  if (wanted.length === 0) return [];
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
    const defs = definitions.get(target.objectApiName);
    let described: unknown;
    try {
      described = await org.describe(target.objectApiName);
    } catch {
      // The run itself reads this describe, and says why it cannot.
      continue;
    }
    const history = historyOf(described);
    if (!history) continue;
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
    if (defs?.refused === undefined && allTracked.length === 0) continue;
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
      found.push(entry);
      continue;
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
    found.push(entry);
  }
  return found;
}

/** What one delete of lines of history did. */
export interface HistoryPurged {
  deleted: number;
  refused: number;
  /** Lines still holding a value of the fields, for the records, counted after. */
  left: number;
  /** The records whose lines it did not reach: a stop came first. */
  notReached: string[];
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
 * back. A refusal of the org is counted, and the rest goes on.
 */
export async function purgeHistoryLines(
  org: HistoryOrg,
  of: Pick<HistoryOfObject, 'historyObject' | 'parentField' | 'names'>,
  parents: readonly string[],
  stop: () => boolean = () => false,
): Promise<HistoryPurged> {
  const purged: HistoryPurged = {
    ...{ deleted: 0, refused: 0, left: 0, notReached: [], errors: [] },
    mostPerCall: 0,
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
    const [list] = idLists(ids.slice(at, at + RECORDS_PER_CALL));
    const where = `${linesOf(of)} AND ${of.parentField} IN (${list})`;
    let lines: string[];
    try {
      lines = await org.ids(`SELECT Id ${where}`);
    } catch (err: unknown) {
      if (stop()) {
        purged.notReached = ids.slice(at);
        break;
      }
      note(extractErrorMessage(err));
      continue;
    }
    // Their read, their deletes, and the count of what is left.
    const calls = 2 + Math.ceil(lines.length / RECORDS_PER_CALL);
    purged.mostPerCall = Math.max(purged.mostPerCall, calls);
    // A record holds as many lines as its fields changed: a stop is heard
    // before each call, and the lines left are read again.
    let stopped = false;
    for (let from = 0; from < lines.length; from += RECORDS_PER_CALL) {
      stopped = stop();
      if (stopped) break;
      const part = lines.slice(from, from + RECORDS_PER_CALL);
      try {
        const answer = deleteAnswerSchema.safeParse(await org.destroy(of.historyObject, part));
        const rows = answer.success ? answer.data : [];
        for (const row of rows) {
          if (row.success) {
            purged.deleted++;
            continue;
          }
          purged.refused++;
          const first = row.errors?.[0];
          note(formatSaveError(first ?? 'The org gave no reason.'));
        }
        // An answer that names fewer lines than were sent says nothing of the rest.
        purged.refused += Math.max(0, part.length - rows.length);
      } catch (err: unknown) {
        purged.refused += part.length;
        note(extractErrorMessage(err));
      }
    }
    if (stopped) {
      purged.notReached = ids.slice(at);
      break;
    }
    try {
      purged.left += await org.count(`SELECT COUNT() ${where}`);
    } catch (err: unknown) {
      note(extractErrorMessage(err));
    }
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
 * The deletes of field history a run makes as it goes: the records it masked
 * are handed over as each write is answered, and their lines deleted once
 * the write is over (`flush`). What a stop left undeleted is kept
 * (`pending`), for a resume.
 */
export class HistoryPurge {
  private readonly waiting = new Map<string, string[]>();
  private readonly done = new Map<string, Omit<HistoryPurged, 'notReached' | 'mostPerCall'>>();
  /** The most requests two hundred records of an object took: their lines read, one delete, a count. */
  private readonly perCall = new Map<string, number>();

  /**
   * @param org - The org.
   * @param of - The objects whose history the run deletes, as
   *   {@link readMaskingHistory} found them: each deletable.
   */
  constructor(
    private readonly org: HistoryOrg,
    private readonly of: readonly HistoryOfObject[],
  ) {}

  private historyOf(objectApiName: string): HistoryOfObject | undefined {
    return this.of.find((o) => o.objectApiName.toLowerCase() === objectApiName.toLowerCase());
  }

  /** Whether the run deletes the history of this object. */
  covers(objectApiName: string): boolean {
    return this.historyOf(objectApiName) !== undefined;
  }

  /** Records of an object the run masked: their lines are deleted at the next `flush`. */
  add(objectApiName: string, ids: readonly string[]): void {
    const of = this.historyOf(objectApiName);
    if (!of) return;
    const list = this.waiting.get(of.objectApiName) ?? [];
    for (const id of ids) if (isRecordId(id) && !list.includes(id)) list.push(id);
    this.waiting.set(of.objectApiName, list);
  }

  /**
   * Delete the lines of the records of an object handed over so far. A stop
   * keeps the records it did not reach for the next flush, or for a resume.
   */
  async flush(objectApiName: string, stop: () => boolean = () => false): Promise<void> {
    const of = this.historyOf(objectApiName);
    if (!of) return;
    const ids = this.waiting.get(of.objectApiName) ?? [];
    if (ids.length === 0) return;
    const purged = await purgeHistoryLines(this.org, of, ids, stop);
    if (purged.notReached.length > 0) this.waiting.set(of.objectApiName, purged.notReached);
    else this.waiting.delete(of.objectApiName);
    const most = Math.max(this.perCall.get(of.objectApiName) ?? 0, purged.mostPerCall);
    this.perCall.set(of.objectApiName, most);
    const sum = this.done.get(of.objectApiName) ?? { deleted: 0, refused: 0, left: 0, errors: [] };
    sum.deleted += purged.deleted;
    sum.refused += purged.refused;
    sum.left += purged.left;
    for (const error of purged.errors) if (!sum.errors.includes(error)) sum.errors.push(error);
    this.done.set(of.objectApiName, sum);
  }

  /** Flush every object. */
  async flushAll(stop: () => boolean = () => false): Promise<void> {
    for (const objectApiName of [...this.waiting.keys()]) await this.flush(objectApiName, stop);
  }

  /** The records whose lines were not deleted yet, per object: what a resume deletes. */
  pending(): Array<{ objectApiName: string; ids: string[] }> {
    return [...this.waiting]
      .filter(([, ids]) => ids.length > 0)
      .map(([objectApiName, ids]) => ({ objectApiName, ids: [...ids] }));
  }

  /**
   * What deleting the lines of `calls` times two hundred records of an object
   * more sends, about: as many as the most it took so far.
   */
  requestsFor(objectApiName: string, calls: number): number {
    const of = this.historyOf(objectApiName);
    return of ? calls * (this.perCall.get(of.objectApiName) || 3) : 0;
  }

  /** What the run's end says of the history of each object it deletes from. */
  result(): MaskingHistoryRunObject[] {
    return this.of.map((of) => {
      const sum = this.done.get(of.objectApiName) ?? {
        deleted: 0,
        refused: 0,
        left: 0,
        errors: [],
      };
      const notReached = this.waiting.get(of.objectApiName)?.length ?? 0;
      return {
        objectApiName: of.objectApiName,
        historyObject: of.historyObject,
        trackedFields: [...of.trackedFields],
        deleted: sum.deleted,
        refused: sum.refused,
        left: sum.left,
        ...(notReached > 0 ? { notReached } : {}),
        ...(sum.errors.length > 0 ? { unread: sum.errors.join(' ') } : {}),
      };
    });
  }
}

/** The objects whose history a run may not delete, among those it keeps lines on. */
export function notDeletable(objects: readonly MaskingHistoryObject[]): MaskingHistoryObject[] {
  // A history that keeps no value of what the run writes has nothing to delete.
  return objects.filter((o) => historyHoldsValues(o) && !o.deletable);
}

/**
 * Why a run asked to delete field history is refused before it writes: the
 * history objects the user may not delete from, and the two gestures in
 * Setup that let them.
 */
export function historyNotDeletableMessage(objects: readonly MaskingHistoryObject[]): string {
  const named = objects.map((o) => o.historyObject || o.objectApiName).join(', ');
  return (
    `Nothing was written: the field history of what the run writes cannot be deleted by this ` +
    `user (${named}). ${HISTORY_SETUP_WAY} Or run it without deleting the history.`
  );
}

/**
 * What a run's end says of the field history it deleted, in one sentence; or
 * nothing when it was not asked to delete any.
 */
export function historyRunSentence(objects: readonly MaskingHistoryRunObject[]): string {
  if (objects.length === 0) return '';
  const sum = (key: 'deleted' | 'refused' | 'left' | 'notReached'): number =>
    objects.reduce((total, o) => total + (o[key] ?? 0), 0);
  const each = objects.map((o) => `${o.historyObject} ${o.deleted ?? 0}`).join(', ');
  const notReached = sum('notReached');
  const unread = objects.find((o) => o.unread !== undefined)?.unread;
  return (
    `Field history: ${sum('deleted')} line(s) deleted for good (${each}), ${sum('refused')} ` +
    `refused by the org, ${sum('left')} left holding a value of a masked field.` +
    (notReached > 0
      ? ` The history of ${notReached} masked record(s) was not reached before the run stopped.`
      : '') +
    (unread !== undefined ? ` The org said: ${unread}` : '')
  );
}
