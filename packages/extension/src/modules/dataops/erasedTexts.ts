/**
 * The texts an erasure looks for the person in: those of the records it
 * writes over, and those of the records that hang from them — their cases,
 * the comments, the tasks, the events, the emails and the posts, and what is
 * written under each of those.
 *
 * In place, the person is taken out of each, by what a masking of everything
 * reads a text by (`erasedPeople.ts`). A delete takes the person's records and
 * leaves the texts of the others: what they say is counted, and replaced when
 * asked. The records that hang are written before the person's own: stopped
 * half way, an erasure leaves the person where a search still finds them.
 *
 * Whoever points at the person is someone too: who reports to them, whom they
 * married, the company they own. What says who such a record is stays as it
 * is, though it holds the same name, phone or street (`whoARecordIs.ts`).
 *
 * What is left is said, field by field: a text the user may not write, one of
 * an email sent, one the org refused, a key other records are found by, what
 * says who another record is, one that still holds a word that is also their
 * name, and one that holds an address or a number that may be theirs. Counts,
 * object and field names only: never what a text says.
 */

import type {
  DataOpsAutomationObject,
  SubjectTextField,
  SubjectTextLeft,
  SubjectTexts,
  RemovalOutcome,
} from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { givenBack } from '../../core/common/recordByRecord.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { deleteMeets } from '../../core/removal/refusingCascades.js';
import { askedWithArchived, byIdReads } from './archivedActivities.js';
import {
  describedObjectSchema,
  type DescribedField,
  type DescribedObject,
} from './DataQualityScanner.js';
import type { ErasedPeople, TextRead } from './erasedPeople.js';
import { savedRow } from './erasureHistory.js';
import { copyFlagRead, followsItsEvent } from './invitedCopies.js';
import type { HistoryTarget } from './maskingHistory.js';
import { keepsItsFields, masksDraftsAlone } from './neverChanged.js';
import { isFilledValue } from './personalDataFields.js';
import { TextsCutOfRecords } from './textsCut.js';
import {
  idLists,
  inPool,
  isRecordId,
  readRecordsById,
  recordKeyOf,
  RECORDS_PER_CALL,
  RELATED_COUNT_CONCURRENCY,
  RELATED_COUNT_LIMIT,
  updateRecords,
  workedObjects,
  type OrgSession,
  type WriteCounts,
} from './RecordRemoval.js';
import type { PreparedErasure } from './SubjectErasure.js';
import { fieldsOfWhoItIs } from './whoARecordIs.js';

type Row = Record<string, unknown>;
type Reads = Pick<OrgSession, 'describe' | 'describeGlobal' | 'query'>;

/** The records read of one object that hangs from the person's, the newest first. */
export const HANGING_MOST = 10_000;

/** The Ids one statement asks for: the most a user without "View All Data" may ask of a feed. */
const IDS_PER_READ = 1_000;

/** The records read at once where a text may be long: an answer of long texts is cut short. */
const LONG_TEXTS_PER_READ = 50;

/** The characters past which a text is long. */
const LONG = 4_000;

/** The characters one call writes at most. */
const WRITTEN_PER_CALL = 2_000_000;

/** What people write under a record: read of the person's, and of what hangs from them. */
const WRITTEN_UNDER: ReadonlySet<string> = new Set([
  'CaseComment',
  'EmailMessage',
  'Event',
  'FeedComment',
  'FeedItem',
  'Note',
  'Task',
]);

/** What nothing is written under. */
const WITHOUT_ANY: ReadonlySet<string> = new Set(['CaseComment', 'FeedComment', 'Note']);

/** A user is no record of the person's: what they sign in as. */
const NOT_THEIRS: ReadonlySet<string> = new Set(['User']);

/** The contact a person account is. */
const PERSON_CONTACT = 'PersonContactId';

/** An object that shows its person's fields as its own: those the user may not write follow them. */
const SHOWS_ITS_PERSON = 'CampaignMember';

/** The types of a text. */
const TEXTS: ReadonlySet<string> = new Set(['string', 'textarea', 'combobox', 'encryptedstring']);

/** The types of a field that holds an address or a number and nothing else. */
const POINTS: ReadonlySet<string> = new Set(['email', 'phone']);

const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** Whether a field holds a text people write, which the org does not make up itself. */
function isAText(field: DescribedField): boolean {
  return (
    TEXTS.has(field.type.toLowerCase()) && field.calculated !== true && field.autoNumber !== true
  );
}

/** One object whose records hang from the person's, and those of its texts that name them. */
interface Hanging {
  object: DescribedObject;
  fields: DescribedField[];
  ids: string[];
}

/** The texts of the records of one object an erasure writes over. */
interface OwnTexts {
  fields: DescribedField[];
}

/** Counts of texts, by object, field and what became of them. */
class Counted {
  private readonly counts = new Map<string, SubjectTextField & { why?: SubjectTextLeft }>();

  add(
    object: Pick<DescribedObject, 'name' | 'label'>,
    field: Pick<DescribedField, 'name' | 'label'>,
    records: number,
    why?: SubjectTextLeft,
  ): void {
    if (records === 0) return;
    const key = [object.name, field.name, why ?? ''].join('|');
    const known = this.counts.get(key);
    if (known) known.records += records;
    else {
      this.counts.set(key, {
        objectApiName: object.name,
        objectLabel: object.label,
        fieldApiName: field.name,
        fieldLabel: field.label,
        records,
        ...(why ? { why } : {}),
      });
    }
  }

  /** Those replaced, and those left with why. */
  said(): Pick<SubjectTexts, 'replaced' | 'left'> {
    const all = [...this.counts.values()];
    return {
      replaced: all.filter(({ why }) => why === undefined),
      left: all.flatMap((one) => (one.why === undefined ? [] : [{ ...one, why: one.why }])),
    };
  }
}

/** What an erasure reads the texts by. */
export interface TextsAsked {
  /** Of a delete, whether the texts of the records that stay are written over. */
  replaces: boolean;
}

/** The texts of one erasure: see the module's comment. */
export class ErasedTexts {
  private readonly own = new Map<PreparedErasure, OwnTexts>();
  private readonly hanging: Hanging[] = [];
  private readonly counted = new Counted();
  /** What it did of those it was to replace. */
  private readonly done = new Counted();
  /**
   * Of those, the texts that lost their end to the length of their field. What
   * the review says has none: what is made up for the person is not known yet.
   */
  private readonly wereCut = new Counted();
  /** Of the records being written, which of their texts were cut. */
  private readonly cutOf = new TextsCutOfRecords();
  private readonly unread = new Map<string, SubjectTexts['unread'][number]>();
  /** The records that hang from the person's it wrote for their texts, per object. */
  private readonly wrote = new Map<string, { done: number; failed: number }>();

  private constructor(private readonly replaces: boolean) {}

  /**
   * Read the texts of an erasure, and write nothing.
   *
   * @param conn - The org; each object described more than once.
   * @param prepared - What the erasure does with the person's records.
   * @param people - Whom the texts are read for.
   */
  static async read(
    conn: Reads,
    prepared: readonly PreparedErasure[],
    people: ErasedPeople,
    { replaces }: TextsAsked,
  ): Promise<ErasedTexts> {
    const texts = new ErasedTexts(replaces);
    if (people.empty) return texts;
    for (const object of prepared) await texts.readOwn(conn, object, people);
    const theirs = new Set(prepared.flatMap(idsOf).map(recordKeyOf));
    for (const [name, ids] of await texts.whatHangs(conn, prepared, theirs)) {
      await texts.readHanging(conn, name, [...ids.values()], people);
    }
    return texts;
  }

  /** What the review says of them; undefined where no text names the person. */
  planned(): SubjectTexts | undefined {
    return this.saying(this.counted.said());
  }

  /**
   * What became of them once the erasure is over; undefined where none named
   * the person.
   *
   * @param stopped - Whether it stopped before its end: what it did not come
   *   to is said left.
   */
  outcome(stopped = false): SubjectTexts | undefined {
    const { replaced: found, left } = this.counted.said();
    // A delete not asked to replace them leaves each as it was found.
    if (!this.replaces) return this.saying({ replaced: found, left });
    const ran = this.done.said();
    const reached = new Map<string, number>();
    for (const { objectApiName, fieldApiName, records } of [...ran.replaced, ...ran.left]) {
      const key = `${objectApiName}|${fieldApiName}`;
      reached.set(key, (reached.get(key) ?? 0) + records);
    }
    const notReached = found.flatMap((text) => {
      const over = reached.get(`${text.objectApiName}|${text.fieldApiName}`) ?? 0;
      return stopped && text.records > over
        ? [{ ...text, records: text.records - over, why: 'notReached' as const }]
        : [];
    });
    const said = this.saying(
      { replaced: ran.replaced, left: [...left, ...ran.left, ...notReached] },
      this.wereCut,
    );
    const wrote = { done: 0, failed: 0 };
    for (const { done, failed } of this.wrote.values()) {
      wrote.done += done;
      wrote.failed += failed;
    }
    return said && { ...said, wrote };
  }

  /**
   * What an erasure did with the person's own records: `outcome` without the
   * records written for their texts alone, which `wrote` counts.
   */
  ofThePerson(outcome: RemovalOutcome): RemovalOutcome {
    if (this.wrote.size === 0) return outcome;
    const objects = outcome.objects.flatMap((object) => {
      const { done, failed } = this.wrote.get(object.objectApiName) ?? { done: 0, failed: 0 };
      const own = { ...object, done: object.done - done, failed: object.failed - failed };
      return done + failed > 0 && own.done + own.failed === 0 ? [] : [own];
    });
    return {
      ...outcome,
      done: objects.reduce((sum, { done }) => sum + done, 0),
      failed: objects.reduce((sum, { failed }) => sum + failed, 0),
      objects,
    };
  }

  /** @param cut - Of those replaced, the texts cut to the length of their field. */
  private saying(
    texts: Pick<SubjectTexts, 'replaced' | 'left'>,
    cut?: Counted,
  ): SubjectTexts | undefined {
    const unread = [...this.unread.values()];
    if (texts.replaced.length + texts.left.length + unread.length === 0) return undefined;
    const short = cut?.said().replaced ?? [];
    return {
      ...texts,
      ...(short.length > 0 ? { cut: short } : {}),
      asked: this.replaces,
      unread,
      writes: this.writes(),
    };
  }

  /** The records that hang from the person's whose texts name them, per object. */
  private writes(): DataOpsAutomationObject[] {
    return this.hanging.map(({ object, ids }) => ({
      objectApiName: object.name,
      records: ids.length,
    }));
  }

  /** Those the erasure writes over: none of a delete not asked to. */
  get written(): DataOpsAutomationObject[] {
    return this.replaces ? this.writes() : [];
  }

  /**
   * `targets`, the fields whose history an erasure looks for, with the texts
   * it writes over: a line of the history of a subject holds it as it was.
   */
  withTheirHistory(
    targets: readonly HistoryTarget[],
    prepared: readonly PreparedErasure[],
  ): HistoryTarget[] {
    const byObject = new Map<string, { fields: Set<string>; ids: Set<string> }>();
    const add = (name: string, fields: readonly string[], ids: readonly string[]): void => {
      const known = byObject.get(name) ?? { fields: new Set(), ids: new Set() };
      fields.forEach((field) => known.fields.add(field));
      ids.forEach((id) => known.ids.add(id));
      byObject.set(name, known);
    };
    for (const { objectApiName, fields, records } of targets) {
      if ('ids' in records) add(objectApiName, fields, records.ids);
    }
    for (const object of prepared) {
      const fields = this.own.get(object)?.fields.map(({ name }) => name) ?? [];
      if (fields.length > 0) add(object.objectApiName, fields, idsOf(object));
    }
    for (const { object, fields, ids } of this.replaces ? this.hanging : []) {
      add(
        object.name,
        fields.map(({ name }) => name),
        ids,
      );
    }
    return [...byObject].map(([objectApiName, { fields, ids }]) => ({
      objectApiName,
      fields: [...fields],
      records: { ids: [...ids] },
    }));
  }

  /** The texts of the records an erasure in place writes over, that no field of it does. */
  private async readOwn(
    conn: Reads,
    prepared: PreparedErasure,
    people: ErasedPeople,
  ): Promise<void> {
    const { records = [], erased = [], plan } = prepared;
    if (prepared.ids || plan.refused || records.length === 0) return;
    const object = describedObjectSchema.parse(await conn.describe(prepared.objectApiName));
    const written = new Set([
      ...erased.map(({ field }) => field.name),
      ...(plan.kept ?? []).map(({ fieldApiName }) => fieldApiName),
    ]);
    const fields = object.fields.filter(
      (field) =>
        isAText(field) &&
        !written.has(field.name) &&
        // Written through its parts, the name follows them.
        !(field.nameField === true && field.updateable !== true),
    );
    const naming = new Set<DescribedField>();
    const others = givenBack();
    for (const record of records) {
      await others();
      if (followsItsEvent(object.name, record)) continue;
      for (const field of fields) {
        if (this.reads(object, field, record, people, false)) naming.add(field);
      }
    }
    if (naming.size > 0) this.own.set(prepared, { fields: [...naming] });
  }

  /**
   * Read one text of a record, and count it: whether the erasure is to write
   * over it.
   *
   * @param saysWhoItIs - Whether the field says who the record is, which stays.
   */
  private reads(
    object: DescribedObject,
    field: DescribedField,
    record: Row,
    people: ErasedPeople,
    hangs: boolean,
    saysWhoItIs = false,
  ): boolean {
    const value = record[field.name];
    if (typeof value !== 'string' || value.trim() === '') return false;
    if (POINTS.has(field.type.toLowerCase()) && !people.holds(value)) return false;
    const { text, unsure, others } = people.outOf(value, readFrom(object, field, record, hangs));
    if (text === value) {
      if (unsure) this.counted.add(object, field, 1, 'unsure');
      // "New number: (212) 555-0199" on their own record is theirs as often
      // as not; on another's that does not name them, it is no one's to say.
      if (others && !hangs) this.counted.add(object, field, 1, 'mayBeTheirs');
      return false;
    }
    const kept = saysWhoItIs ? 'anotherPerson' : whyKept(object, field, record);
    this.counted.add(object, field, 1, kept);
    if (kept) return false;
    if (unsure) this.counted.add(object, field, 1, 'unsure');
    if (others) this.counted.add(object, field, 1, 'mayBeTheirs');
    return true;
  }

  /** The records that hang from the person's, by object, and what is written under those. */
  private async whatHangs(
    conn: Reads,
    prepared: readonly PreparedErasure[],
    theirs: ReadonlySet<string>,
  ): Promise<Map<string, Map<string, string>>> {
    const found = new Map<string, Map<string, string>>();
    const worked = await workedObjects(conn);
    const from = async (
      name: string,
      ids: readonly string[],
      may: (child: string) => boolean,
      along: boolean,
    ): Promise<void> => {
      if (ids.length === 0) return;
      const object = describedObjectSchema.parse(await conn.describe(assertSoqlIdentifier(name)));
      const lookups = (object.childRelationships ?? []).filter(
        (each) =>
          API_NAME.test(each.childSObject) &&
          API_NAME.test(each.field) &&
          !NOT_THEIRS.has(each.childSObject) &&
          may(each.childSObject) &&
          // What a delete takes along keeps nothing.
          !(along && deleteMeets(each, object.name).along),
      );
      const [asked, past] = [
        lookups.filter(
          ({ childSObject }, at) => WRITTEN_UNDER.has(childSObject) || at < RELATED_COUNT_LIMIT,
        ),
        lookups.filter(
          ({ childSObject }, at) => !WRITTEN_UNDER.has(childSObject) && at >= RELATED_COUNT_LIMIT,
        ),
      ];
      for (const { childSObject } of past) this.notRead(childSObject, worked, 'many');
      await inPool(
        asked.map(({ childSObject, field }) => async () => {
          const known = found.get(childSObject) ?? new Map<string, string>();
          found.set(childSObject, known);
          try {
            if (!(await hangingIds(conn, childSObject, field, ids, theirs, known))) {
              this.notRead(childSObject, worked, 'many');
            }
          } catch (err: unknown) {
            this.notRead(childSObject, worked, 'refused', extractErrorMessage(err));
          }
        }),
        RELATED_COUNT_CONCURRENCY,
      );
    };
    const isWorkedWith = (child: string): boolean => WRITTEN_UNDER.has(child) || worked.has(child);
    for (const object of prepared) {
      if (object.plan.refused) continue;
      await from(object.objectApiName, idsOf(object), isWorkedWith, object.ids !== undefined);
      const contacts = await contactsOf(conn, object);
      await from('Contact', contacts, isWorkedWith, object.ids !== undefined);
    }
    // What is written under those, each once: the comments of a case.
    const first = [...found].map(([name, ids]) => [name, [...ids.values()]] as const);
    for (const [name, ids] of first) {
      if (WITHOUT_ANY.has(name)) continue;
      await from(name, ids, (child) => WRITTEN_UNDER.has(child), false);
    }
    return found;
  }

  /** Say that the texts of an object were not all read, and why. */
  private notRead(
    name: string,
    labels: ReadonlyMap<string, string>,
    why: 'many' | 'refused',
    reason?: string,
  ): void {
    this.unread.set(name, {
      objectApiName: name,
      objectLabel: labels.get(name) ?? name,
      why,
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  /** Read the texts of the records of one object that hang from the person's. */
  private async readHanging(
    conn: Reads,
    name: string,
    ids: readonly string[],
    people: ErasedPeople,
  ): Promise<void> {
    if (ids.length === 0) return;
    let object: DescribedObject;
    const naming = new Map<string, Set<DescribedField>>();
    try {
      object = describedObjectSchema.parse(await conn.describe(assertSoqlIdentifier(name)));
      const fields = object.fields.filter(
        (field) =>
          (isAText(field) || (POINTS.has(field.type.toLowerCase()) && isWritten(object, field))) &&
          (isWritten(object, field) || saysIt(object, field)),
      );
      if (fields.length === 0) return;
      const ofWhoItIs = new Set(fields.filter(fieldsOfWhoItIs(object.name, object.fields)));
      await eachRow(conn, object, fields, ids, (row) => {
        for (const field of fields) {
          if (!this.reads(object, field, row, people, true, ofWhoItIs.has(field))) continue;
          const id = String(row.Id);
          naming.set(id, (naming.get(id) ?? new Set()).add(field));
        }
      });
    } catch (err: unknown) {
      this.notRead(name, new Map(), 'refused', extractErrorMessage(err));
      return;
    }
    if (naming.size === 0) return;
    const fields = new Set([...naming.values()].flatMap((some) => [...some]));
    this.hanging.push({ object, fields: [...fields], ids: [...naming.keys()] });
  }

  /**
   * Write over the texts of the records that hang from the person's, each
   * read again right before: what someone wrote in it since stays.
   *
   * @param people - Whom they are read for, with what is made up for them.
   * @param onObject - Told as each object is done.
   * @param signal - A cancel, honoured before each record and each call.
   */
  async writeHanging(
    conn: Pick<OrgSession, 'query' | 'update'>,
    people: ErasedPeople,
    onObject?: (objectApiName: string, counts: WriteCounts) => void,
    signal?: AbortSignal,
  ): Promise<Array<{ objectApiName: string; counts: WriteCounts }>> {
    const results: Array<{ objectApiName: string; counts: WriteCounts }> = [];
    for (const { object, fields, ids } of this.replaces ? this.hanging : []) {
      if (signal?.aborted) break;
      const counts: WriteCounts = { done: 0, failed: 0, errors: [], writesOver: true };
      const told = this.savedBy(conn, object, fields);
      let rows: Row[] = [];
      let size = 0;
      const send = async (): Promise<void> => {
        if (rows.length === 0) return;
        const answered = await updateRecords(told, object.name, rows, signal);
        counts.done += answered.done;
        counts.failed += answered.failed;
        counts.errors.push(...answered.errors);
        [rows, size] = [[], 0];
      };
      try {
        await eachRow(
          conn,
          object,
          fields,
          ids,
          async (record) => {
            const row = this.withoutThem(object, fields, record, people, true);
            if (!row) return;
            rows.push(row);
            size += Object.values(row).reduce((sum: number, text) => sum + String(text).length, 0);
            if (size >= WRITTEN_PER_CALL || rows.length >= RECORDS_PER_CALL) await send();
          },
          signal,
        );
        await send();
      } catch (err: unknown) {
        // A read refused: what it had written is counted, and the rest is left.
        this.notRead(object.name, new Map(), 'refused', extractErrorMessage(err));
        counts.failed += ids.length - counts.done - counts.failed;
        counts.errors.push({ objectApiName: object.name, message: extractErrorMessage(err) });
      }
      this.wrote.set(object.name, { done: counts.done, failed: counts.failed });
      results.push({ objectApiName: object.name, counts });
      onObject?.(object.name, counts);
    }
    return results;
  }

  /** A row that writes over the texts of a record that name the person; undefined where none does. */
  private withoutThem(
    object: DescribedObject,
    fields: readonly DescribedField[],
    record: Row,
    people: ErasedPeople,
    hangs: boolean,
  ): Row | undefined {
    const row: Row = {};
    const id = String(record.Id);
    this.cutOf.reading(id);
    for (const field of fields) {
      const value = record[field.name];
      if (typeof value !== 'string' || whyKept(object, field, record)) continue;
      const isAPoint = POINTS.has(field.type.toLowerCase());
      if (isAPoint && !people.holds(value)) continue;
      const { text, cut } = people.outOf(value, readFrom(object, field, record, hangs));
      if (cut) this.cutOf.note(id, field.name);
      // An address emptied leaves a token no address field takes.
      if (text !== value) row[field.name] = isAPoint && text.startsWith('[') ? null : text;
    }
    return Object.keys(row).length > 0 ? { Id: record.Id, ...row } : undefined;
  }

  /**
   * The texts of the records an erasure writes over, by record: read again,
   * so that what someone wrote in one since the review stays.
   *
   * @param signal - A cancel, honoured before each record: what it had come to
   *   is given, which is not all.
   */
  async ownWritten(
    conn: Pick<OrgSession, 'query'>,
    prepared: PreparedErasure,
    people: ErasedPeople,
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, Row>> {
    const own = this.own.get(prepared);
    const written = new Map<string, Row>();
    if (!own) return written;
    const object = { name: prepared.objectApiName, label: prepared.plan.label, fields: own.fields };
    await eachRow(
      conn,
      object,
      own.fields,
      idsOf(prepared),
      (record) => {
        const row = this.withoutThem(object, own.fields, record, people, false);
        if (row) written.set(String(record.Id), row);
      },
      signal,
    );
    return written;
  }

  /**
   * The session the person's own records are written through, their texts with
   * them: a record the org refuses goes again without its texts, so that a
   * rule on a description keeps no name, and those texts are said left.
   *
   * @returns The session, and what to call once every record was sent.
   */
  apartFromTheirTexts(
    conn: Pick<OrgSession, 'update'>,
    prepared: PreparedErasure,
  ): { conn: Pick<OrgSession, 'update'>; end: () => void } {
    const own = this.own.get(prepared);
    if (!own) return { conn, end: () => {} };
    const object = { name: prepared.objectApiName, label: prepared.plan.label };
    const names = new Set(own.fields.map(({ name }) => name));
    /** The rows whose texts were neither written nor given up: one refused for a field goes again. */
    const waiting = new Map<unknown, Row>();
    const settle = (row: Row, why?: SubjectTextLeft): void => {
      if (!waiting.delete(row.Id)) return;
      for (const field of own.fields) {
        if (field.name in row) this.done.add(object, field, 1, why);
      }
      this.noteCut(object, own.fields, row, why === undefined);
    };
    const settled = new Set<unknown>();
    const update: OrgSession['update'] = async (objectApiName, rows, condition) => {
      const answer = await conn.update(objectApiName, rows, condition);
      const answers: unknown[] = [...(Array.isArray(answer) ? answer : [answer])];
      const again: Array<{ at: number; bare: Row }> = [];
      for (const [at, row] of rows.entries()) {
        if (!own.fields.some(({ name }) => name in row)) continue;
        if (!settled.has(row.Id)) waiting.set(row.Id, row);
        settled.add(row.Id);
        if (savedRow(answers[at])) settle(row);
        else {
          const kept = Object.entries(row).filter(([name]) => !names.has(name));
          if (kept.length > 1) again.push({ at, bare: Object.fromEntries(kept) });
        }
      }
      if (again.length === 0) return answers;
      const second = await conn.update(
        objectApiName,
        again.map(({ bare }) => bare),
        condition,
      );
      const told: unknown[] = Array.isArray(second) ? second : [second];
      for (const [place, { at }] of again.entries()) {
        if (!savedRow(told[place])) continue;
        answers[at] = told[place];
        settle(rows[at], 'refused');
      }
      return answers;
    };
    return {
      conn: { update },
      end: () => {
        for (const row of [...waiting.values()]) settle(row, 'refused');
      },
    };
  }

  /** Count the texts cut of a record the org has answered for, those of one it saved alone. */
  private noteCut(
    object: Pick<DescribedObject, 'name' | 'label'>,
    fields: readonly DescribedField[],
    row: Row,
    saved: boolean,
  ): void {
    const cut = this.cutOf.answered(String(row.Id));
    if (!saved) return;
    for (const field of fields) if (cut.includes(field.name)) this.wereCut.add(object, field, 1);
  }

  /** `conn`, the texts of each record it saves counted as replaced, and those of one refused as left. */
  private savedBy(
    conn: Pick<OrgSession, 'update'>,
    object: DescribedObject,
    fields: readonly DescribedField[],
  ): Pick<OrgSession, 'update'> {
    const count = (rows: readonly Row[], isSaved: (at: number) => boolean): void => {
      for (const field of fields) {
        const at = rows.flatMap((row, index) => (field.name in row ? [index] : []));
        const saved = at.filter(isSaved).length;
        this.done.add(object, field, saved);
        this.done.add(object, field, at.length - saved, 'refused');
      }
      rows.forEach((row, index) => this.noteCut(object, fields, row, isSaved(index)));
    };
    return {
      update: async (objectApiName, rows, condition) => {
        let answers: unknown[];
        try {
          const answer = await conn.update(objectApiName, rows, condition);
          answers = Array.isArray(answer) ? answer : [answer];
        } catch (err: unknown) {
          count(rows, () => false);
          throw err;
        }
        count(rows, (at) => savedRow(answers[at]));
        return answers;
      },
    };
  }
}

/** The texts of an erasure as the log of its request keeps them: how many, and nothing else. */
export function textsOfTheRequest({ asked, replaced, left }: SubjectTexts): {
  replaced: number;
  left: number;
} {
  const sum = (some: ReadonlyArray<{ records: number }>): number =>
    some.reduce((all, { records }) => all + records, 0);
  return asked
    ? { replaced: sum(replaced), left: sum(left) }
    : { replaced: 0, left: sum(replaced) + sum(left) };
}

/** The Ids of the person's records an erasure acts on. */
function idsOf({ ids, records = [], plan }: PreparedErasure): string[] {
  if (plan.refused) return [];
  return ids ?? records.map(({ Id: id }) => id).filter(isRecordId);
}

/** The contacts the accounts of an erasure are, which their cases and tasks point at. */
async function contactsOf(conn: Reads, prepared: PreparedErasure): Promise<string[]> {
  const { fields } = describedObjectSchema.parse(await conn.describe(prepared.objectApiName));
  if (!fields.some(({ name }) => name === PERSON_CONTACT)) return [];
  const rows = await readRecordsById(
    conn,
    prepared.objectApiName,
    [PERSON_CONTACT],
    idsOf(prepared),
  );
  return rows.map((row) => row[PERSON_CONTACT]).filter(isRecordId);
}

/** Where a text of a record stands. */
const readFrom = (
  { name }: Pick<DescribedObject, 'name'>,
  field: DescribedField,
  record: Row,
  hangs: boolean,
): TextRead => ({
  objectApiName: name,
  field,
  hangs,
  ...(hangs ? {} : { of: String(record.Id) }),
});

/** Whether the user may write a field, of an object whose records they may. */
function isWritten(object: DescribedObject, field: DescribedField): boolean {
  return object.updateable !== false && field.updateable === true;
}

/**
 * Whether a text the user may not write says something of its own: a long
 * one, or any of an object no one may write. A line of text the org fills in
 * itself, the name of the contact of a campaign's member, follows them.
 */
function saysIt(object: DescribedObject, field: DescribedField): boolean {
  if (object.name === SHOWS_ITS_PERSON || field.nameField === true) return false;
  return object.updateable === false || field.type === 'textarea' || field.name.endsWith('__c');
}

/** Why a text that names the person is left as it is; undefined where it is written over. */
function whyKept(
  object: Pick<DescribedObject, 'name' | 'updateable'>,
  field: DescribedField,
  record: Row,
): SubjectTextLeft | undefined {
  if (keepsItsFields(object.name, record, [field.name], isFilledValue)) return 'sentEmail';
  if (object.updateable === false || field.updateable !== true) return 'readOnly';
  return field.unique === true || field.externalId === true ? 'key' : undefined;
}

/**
 * The Ids of the records of `child` whose `field` points at one of `parents`,
 * added to `known`, the person's own left out.
 *
 * @returns False once it holds the most it reads.
 */
async function hangingIds(
  conn: Reads,
  child: string,
  field: string,
  parents: readonly string[],
  theirs: ReadonlySet<string>,
  known: Map<string, string>,
): Promise<boolean> {
  const ask = askedWithArchived((soql, options) => conn.query(soql, options));
  for (const list of idLists(parents)) {
    let before: string | undefined;
    for (;;) {
      const { records } = await ask(
        `SELECT Id FROM ${assertSoqlIdentifier(child)} WHERE ${assertSoqlIdentifier(field)} IN (${list})` +
          `${before === undefined ? '' : ` AND Id < '${before}'`} ORDER BY Id DESC LIMIT ${IDS_PER_READ}`,
      );
      const ids = records.map((row) => (row as Row | null)?.Id).filter(isRecordId);
      for (const id of ids) {
        if (known.size >= HANGING_MOST) return false;
        if (!theirs.has(recordKeyOf(id))) known.set(recordKeyOf(id), id);
      }
      const last = ids.at(-1);
      if (last === undefined || last === before || records.length < IDS_PER_READ) break;
      before = last;
    }
  }
  return true;
}

/**
 * Each record of `ids` with `fields`, and what says whether it may be
 * written. An answer of long texts comes with fewer rows than it was asked
 * for: those are asked for again.
 *
 * @param visit - Done with each, the process given back between two of them.
 * @param signal - A cancel, honoured before each read and each record.
 */
async function eachRow(
  conn: Pick<OrgSession, 'query'>,
  object: Pick<DescribedObject, 'name' | 'fields'>,
  fields: readonly DescribedField[],
  ids: readonly string[],
  visit: (row: Row) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const names = fields.map(({ name }) => name);
  const asked = [
    ...names,
    ...(masksDraftsAlone(object.name) ? ['Status'] : []),
    ...copyFlagRead(object.name, names),
  ];
  const reads = byIdReads((soql, options) => conn.query(soql, options), object.name);
  const isLong = fields.some(({ length = 0 }) => length > LONG);
  const perRead = isLong ? LONG_TEXTS_PER_READ : RECORDS_PER_CALL;
  const others = givenBack();
  for (let at = 0; at < ids.length; at += perRead) {
    let left = ids.slice(at, at + perRead);
    while (left.length > 0) {
      if (signal?.aborted) return;
      const rows = await readRecordsById(reads, object.name, asked, left);
      const come = new Set(rows.map(({ Id: id }) => recordKeyOf(String(id))));
      for (const row of rows) {
        await others();
        if (signal?.aborted) return;
        if (!followsItsEvent(object.name, row)) await visit(row);
      }
      const missing = left.filter((id) => !come.has(recordKeyOf(id)));
      // None came: those are gone, or out of the user's sight.
      if (missing.length === left.length) break;
      left = missing;
    }
  }
}
