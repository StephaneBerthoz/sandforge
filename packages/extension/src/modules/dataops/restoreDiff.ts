/**
 * Which rows of a backup a restore writes: the ones whose values the org no
 * longer holds.
 *
 * A restore used to upsert every row of the snapshot. Run for real, a backup
 * of 12 000 contacts, three of whose titles had been changed since, was put
 * back with 12 000 upserts, sixty calls, to write three rows. Each batch is
 * now read from the org first, by Id and with the fields the restore would
 * write, and only the rows where one of them differs are sent. A row the read
 * does not find — deleted for good, out of the user's sight — goes as before,
 * and the org's answer says what became of it.
 *
 * Every read here finds the tasks and events the org archived (`byIdReads`),
 * whichever caller asks: a plain query leaves them out, and one left out was
 * written over as if nothing were known of it.
 */

import { encryptedViewWords } from '@sandforge/shared';

import { mayBeMaskOf, type MaskedFieldsOf } from '../sync/encryptedFields.js';
import { laterStands } from '../sync/keptLines.js';
import {
  byAPerson,
  WHO_CHANGED_COLUMNS,
  type WrittenOverChanges,
} from '../sync/writtenOverChanges.js';
import type { OrgSession } from './RecordRemoval.js';
import { RECORDS_PER_CALL, idLists, isRecordId, readRecordsById } from './RecordRemoval.js';
import { writesAField } from './restoreFields.js';
import { byIdReads } from './archivedActivities.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';

/**
 * Characters of field names one read names at most. A query travels in a
 * URL, which the org refuses past some 16 000 characters (414, URI Too Long,
 * on a scratch org); 200 Ids take 4 200 of them, and a backup of an object
 * with hundreds of fields named every one of them in each row.
 */
const COLUMN_CHARACTERS_PER_READ = 3_000;

/** What a restore makes of one batch of a backup's rows. */
export interface RowsToRestore {
  /** The rows to write, in the batch's order. */
  write: Array<Record<string, unknown>>;
  /** How many of the batch's rows the org holds as the backup does: not written. */
  unchanged: number;
  /** Why the org's values could not be read, when they could not: every row is then written. */
  unread?: string;
  /**
   * Of the rows to write whose record was read, the fields the org holds
   * otherwise, by the record's first fifteen characters: what the write puts
   * back. Absent when there are none.
   */
  differs?: Map<string, string[]>;
}

/** A record by its first fifteen characters, whichever length its Id is written in. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/**
 * Whether a value the backup kept is the one the org holds now. An empty
 * value is one whether the answer leaves it out or says null; a value the
 * answer gives as a number and the backup kept as its text — or the reverse —
 * is the same value. A compound value is compared whole.
 */
export function sameValue(kept: unknown, now: unknown): boolean {
  const a = kept ?? null;
  const b = now ?? null;
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a === 'object' || typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return String(a) === String(b);
}

/** `fields` in groups whose names stay short of what one read names. */
export function columnGroups(fields: readonly string[]): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  let length = 0;
  for (const field of fields) {
    if (group.length > 0 && length + field.length + 2 > COLUMN_CHARACTERS_PER_READ) {
      groups.push(group);
      group = [];
      length = 0;
    }
    group.push(field);
    length += field.length + 2;
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/**
 * The rows of `rows` the restore writes: those whose record the org does not
 * hold with every value the row would write — read by Id, a few columns at a
 * time for a wide object — and every row when that read fails, as a restore
 * wrote them all before.
 *
 * @param rows - One batch of the backup's rows, as the restore would send
 *   them: `Id` and the fields this org lets it write.
 */
export async function rowsToRestore(
  conn: Pick<OrgSession, 'query'>,
  objectApiName: string,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<RowsToRestore> {
  const read = await heldNow(conn, objectApiName, rows);
  if (read === undefined) {
    // Rows that name no record, for the org to refuse; or no field, for which nothing is written.
    const write = rows.filter(writesAField);
    return { write, unchanged: rows.length - write.length };
  }
  if ('unread' in read) return { write: [...rows], unchanged: 0, unread: read.unread };
  const now = read.now;

  const differs = new Map<string, string[]>();
  const write = rows.filter((row) => {
    if (!isRecordId(row.Id)) return true;
    const held = now.get(keyOf(row.Id));
    if (!held) return true;
    const fields = Object.keys(row).filter(
      (field) => field.toLowerCase() !== 'id' && !sameValue(row[field], held[field]),
    );
    if (fields.length > 0) differs.set(keyOf(row.Id), fields);
    return fields.length > 0;
  });
  return {
    write,
    unchanged: rows.length - write.length,
    ...(differs.size > 0 ? { differs } : {}),
  };
}

/**
 * The records a write of a restore puts back, each with the fields it changes
 * when they were read (`RowsToRestore.differs`): what a masking run still open
 * is told of just before (`restoredRuns.ts`).
 */
export function rowsPutBack(
  write: ReadonlyArray<Record<string, unknown>>,
  differs: RowsToRestore['differs'],
): Array<{ id: string; fields?: string[] }> {
  return write.flatMap(({ Id }) => {
    if (!isRecordId(Id)) return [];
    const fields = differs?.get(keyOf(Id));
    return [{ id: Id, ...(fields ? { fields } : {}) }];
  });
}

/**
 * What the org holds now of the records of `rows`, by their first fifteen
 * characters, read by Id with the fields the rows name — a few columns at a
 * time for a wide object; undefined when the rows name no record or no
 * field, and why when the read failed.
 */
async function heldNow(
  conn: Pick<OrgSession, 'query'>,
  objectApiName: string,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<{ now: Map<string, Record<string, unknown>> } | { unread: string } | undefined> {
  const ids = rows.map((row) => row.Id).filter(isRecordId);
  const fields = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter(
    (field) => field.toLowerCase() !== 'id',
  );
  if (ids.length === 0 || fields.length === 0) return undefined;
  const now = new Map<string, Record<string, unknown>>();
  const byId = byIdReads((soql, options) => conn.query(soql, options), objectApiName);
  try {
    for (const group of columnGroups(fields)) {
      for (const row of await readRecordsById(byId, objectApiName, group, ids)) {
        if (typeof row.Id !== 'string') continue;
        now.set(keyOf(row.Id), { ...now.get(keyOf(row.Id)), ...row });
      }
    }
  } catch (err: unknown) {
    return { unread: extractErrorMessage(err) };
  }
  return { now };
}

/** What the org holds of the rows a restore wrote, read again once it answered. */
export interface HeldAfterWrite {
  /** Rows the org said it saved and holds otherwise now. */
  notHeld: number;
  /** Of those, per field, how many it holds otherwise: names alone, never a value. */
  fields: Record<string, number>;
  /** Those rows' Ids, for a count to leave them out: no answer carries one. Absent when none. */
  notHeldIds?: string[];
  /** Why the org could not be read again, when it could not: nothing is proven held then. */
  unread?: string;
  /** Rows the read again did not find, or a field of which it did not answer; absent when none. */
  unproven?: number;
  /** What it wrote in encrypted fields its user reads masked: held or not, nothing here tells; absent when none. */
  notReadBack?: {
    rows: number;
    fields: string[];
    /** Why the org would not say whether the user reads them in clear, when it would not. */
    unread?: string;
  };
}

/**
 * Of the rows a restore wrote and the org said it saved, those it holds
 * otherwise now, read again by Id as {@link rowsToRestore} reads before the
 * write. The org answers success for a row a before-save flow, a trigger or
 * a workflow field update then changes: counted as restored, the value of
 * the backup was not what the org held, and nothing said so. A row the read
 * does not find, or whose field it does not answer, is proven neither held nor
 * otherwise, and counted apart.
 *
 * So is a value written in an encrypted field its user reads masked: the
 * value written differs from its mask whatever the field holds, and a restore
 * that put every value back accused the org's automation of setting them
 * again. A mask is answered for a value alone: a field emptied, or filled
 * where the write left it empty, is held otherwise all the same.
 *
 * @param rows - The rows written, as the restore sent them: `Id` and the fields it wrote.
 * @param readMasked - The encrypted fields of an object its user reads masked
 *   (`maskedEncryptedFields`), asked only when a row differs from what was written.
 */
export async function heldAfterWrite(
  conn: Pick<OrgSession, 'query'>,
  objectApiName: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  readMasked?: MaskedFieldsOf,
): Promise<HeldAfterWrite> {
  const read = await heldNow(conn, objectApiName, rows);
  if (read === undefined) return { notHeld: 0, fields: {} };
  if ('unread' in read) return { notHeld: 0, fields: {}, unread: read.unread };
  const fields: Record<string, number> = {};
  const notHeldIds: string[] = [];
  let unproven = 0;
  const differing: Array<{ row: Record<string, unknown>; now: Record<string, unknown> }> = [];
  for (const row of rows) {
    const now = isRecordId(row.Id) ? read.now.get(keyOf(row.Id)) : undefined;
    const written = Object.keys(row).filter((field) => field.toLowerCase() !== 'id');
    if (!now || !written.every((field) => field in now)) unproven++;
    if (now && written.some((field) => field in now && !sameValue(row[field], now[field]))) {
      differing.push({ row, now });
    }
  }
  const masked = new Set(
    differing.length > 0 && readMasked
      ? (await readMasked(objectApiName)).map((field) => field.toLowerCase())
      : [],
  );
  const hidden = { rows: 0, fields: new Set<string>() };
  for (const { row, now } of differing) {
    const otherwise: string[] = [];
    const unseen: string[] = [];
    for (const field of Object.keys(row)) {
      if (field.toLowerCase() === 'id' || !(field in now)) continue;
      if (sameValue(row[field], now[field])) continue;
      const mask = masked.has(field.toLowerCase()) && mayBeMaskOf(row[field], now[field]);
      (mask ? unseen : otherwise).push(field);
    }
    if (otherwise.length > 0) notHeldIds.push(String(row.Id));
    for (const field of otherwise) fields[field] = (fields[field] ?? 0) + 1;
    if (unseen.length > 0) hidden.rows++;
    for (const field of unseen) hidden.fields.add(field);
  }
  const unread = readMasked?.unread?.();
  return {
    notHeld: notHeldIds.length,
    fields,
    ...(notHeldIds.length > 0 ? { notHeldIds } : {}),
    ...(unproven > 0 ? { unproven } : {}),
    ...(hidden.rows > 0
      ? {
          notReadBack: {
            rows: hidden.rows,
            fields: [...hidden.fields].sort(),
            ...(unread !== undefined ? { unread } : {}),
          },
        }
      : {}),
  };
}

/** What a restore's answer says of the rows the org holds otherwise after the write, per object. */
export interface NotHeldAnswer {
  total: number;
  objects: Array<{ objectApiName: string; count: number; fields: string[] }>;
}

/** What it says of the rows whose encrypted fields its user reads masked, once written. */
export interface NotReadBackAnswer extends NotHeldAnswer {
  /** Why the org would not say whether the user reads them in clear, when it would not. */
  encryptedUnread?: string;
}

/** Rows and fields counted per object, in the order the objects came. */
class ObjectCounts {
  private readonly of = new Map<string, { count: number; fields: Set<string> }>();

  add(objectApiName: string, count: number, fields: readonly string[]): void {
    const object = this.of.get(objectApiName) ?? { count: 0, fields: new Set<string>() };
    object.count += count;
    for (const field of fields) object.fields.add(field);
    this.of.set(objectApiName, object);
  }

  total(): number {
    let total = 0;
    for (const { count } of this.of.values()) total += count;
    return total;
  }

  /** What the answer carries of them; undefined when none was counted. */
  answer(): NotHeldAnswer | undefined {
    if (this.of.size === 0) return undefined;
    return {
      total: this.total(),
      objects: [...this.of].map(([objectApiName, { count, fields }]) => ({
        objectApiName,
        count,
        fields: [...fields].sort(),
      })),
    };
  }

  /** `Contact 3 (Department, Title), …` */
  words(): string {
    return [...this.of]
      .map(([name, { count, fields }]) => `${name} ${count} (${[...fields].sort().join(', ')})`)
      .join(', ');
  }
}

/**
 * The rows a restore wrote that the org holds otherwise once read again, per
 * object and field, as its answer and its sentence say them: names and
 * counts, never a value nor an Id. The rows whose encrypted fields its user
 * reads masked are kept apart, and are nobody's doing.
 */
export class NotHeldTally {
  private readonly otherwise = new ObjectCounts();
  private readonly masked = new ObjectCounts();
  private readonly ids = new Set<string>();
  private encryptedUnread: string | undefined;
  private unread = false;

  /** Count what a read after one write found of `objectApiName`. */
  add(objectApiName: string, held: HeldAfterWrite): void {
    if (held.unread !== undefined || held.unproven !== undefined) this.unread = true;
    if (held.notHeld > 0) this.otherwise.add(objectApiName, held.notHeld, Object.keys(held.fields));
    for (const id of held.notHeldIds ?? []) this.ids.add(keyOf(id));
    if (!held.notReadBack) return;
    this.masked.add(objectApiName, held.notReadBack.rows, held.notReadBack.fields);
    this.encryptedUnread ??= held.notReadBack.unread;
  }

  total(): number {
    return this.otherwise.total();
  }

  /** Whether a record is one of those the org holds otherwise. */
  has(id: string): boolean {
    return this.ids.has(keyOf(id));
  }

  /** Whether every row written was read again, each field of it, and the org held it as written. */
  allHeld(): boolean {
    return !this.unread && this.total() === 0 && this.masked.total() === 0;
  }

  /** What the answer carries; undefined when the org held every row as written. */
  answer(): NotHeldAnswer | undefined {
    return this.otherwise.answer();
  }

  /** What the answer carries of the rows whose encrypted fields are read masked; undefined when none. */
  notReadBack(): NotReadBackAnswer | undefined {
    const answer = this.masked.answer();
    if (!answer || this.encryptedUnread === undefined) return answer;
    return { ...answer, encryptedUnread: this.encryptedUnread };
  }

  /** What the restore's message adds, `; …`; empty when the org held every row as written. */
  sentence(): string {
    const said: string[] = [];
    if (this.total() > 0) {
      said.push(
        `; ${this.total()} written back that the org holds otherwise after the write — its ` +
          'automation (a before-save Flow, an Apex trigger, a workflow field update) set them ' +
          `again: ${this.otherwise.words()}`,
      );
    }
    if (this.masked.total() > 0) {
      const reads =
        this.encryptedUnread === undefined
          ? ' and reads these fields masked, so nothing here tells what they hold now'
          : ', so these fields may be read masked, and nothing here tells what they hold now';
      said.push(
        `; ${this.masked.total()} written, not read back: ` +
          encryptedViewWords(this.encryptedUnread, 'the user SandForge connects as') +
          `${reads}: ${this.masked.words()}`,
      );
    }
    return said.join('');
  }
}

/** What reading the records of a Sync run's backup in the org needs: a query, the recycle bin's included. */
export interface ChangedSinceRead {
  query(soql: string, options?: { scanAll?: boolean }): Promise<{ records: unknown[] }>;
}

/** What tells {@link changedSinceRun} the run's own writes from a person's changes. */
export interface ChangedSinceOf {
  late?: Readonly<Record<string, string>> | undefined;
  wroteOver?: Pick<WrittenOverChanges, 'judge' | 'whose'> | undefined;
}

/**
 * Of the records `ids` a Sync run wrote over, those changed since the run,
 * by their first fifteen characters: modified, by the org's clock, after the
 * run's last write (`runEnd`, `runEndOnOrgClock`), or by a person while it was
 * still writing, or deleted since — in the recycle bin. A restore of the run's backup leaves them as they are unless
 * it includes the changed ones, as removing the run does (`SyncRunRestore`):
 * the change, or the delete, is someone's, and the run's values went with
 * it. A record the org shows neither way — out of the user's sight — is not
 * one of them, and goes to the org as before, which says what became of it.
 *
 * A restore told the first by the run's end alone wrote over what a colleague
 * had changed in the hours a Real-Time session lasted, once it had ended.
 *
 * @param of - `late`, the date the org gave the records an update of the run,
 *   whose answer was lost, wrote after `runEnd`, by Id (`landedLate`): those
 *   are not changed since. `wroteOver`, what tells whose the changes made while
 *   the run was still writing are, as its removal reads them.
 */
export async function changedSinceRun(
  conn: ChangedSinceRead,
  objectApiName: string,
  ids: readonly string[],
  runEnd: number,
  { late = {}, wroteOver }: ChangedSinceOf = {},
): Promise<Set<string>> {
  const object = assertSoqlIdentifier(objectApiName);
  const changed = new Set<string>();
  const named = ids.filter(isRecordId);
  const byId = byIdReads((soql, options) => conn.query(soql, options), object);
  for (let at = 0; at < named.length; at += RECORDS_PER_CALL) {
    const batch = named.slice(at, at + RECORDS_PER_CALL);
    const [list] = idLists(batch, batch.length);
    const held = new Set<string>();
    const read = async (columns: readonly string[]): Promise<Array<Record<string, unknown>>> =>
      (await byId.query(`SELECT Id, ${columns.join(', ')} FROM ${object} WHERE Id IN (${list})`))
        .records as Array<Record<string, unknown>>;
    // Of an object that does not say who changed its records, when they were alone.
    const rows = wroteOver
      ? await read(WHO_CHANGED_COLUMNS).catch(() => read(['LastModifiedDate']))
      : await read(['LastModifiedDate']);
    const modifiedAt = (row: Record<string, unknown>): number =>
      Date.parse(String(row.LastModifiedDate ?? ''));
    const landed = (row: Record<string, unknown>): boolean =>
      modifiedAt(row) <= Date.parse(late[String(row.Id)] ?? '');
    await wroteOver?.judge(
      objectApiName,
      rows.filter((row) => !landed(row)),
    );
    for (const row of rows) {
      if (typeof row.Id !== 'string') continue;
      held.add(keyOf(row.Id));
      const theirs = byAPerson(wroteOver?.whose(row.Id));
      if (theirs || !(modifiedAt(row) <= runEnd || landed(row))) changed.add(keyOf(row.Id));
    }
    const missing = batch.filter((id) => !held.has(keyOf(id)));
    if (missing.length === 0) continue;
    const [gone] = idLists(missing, missing.length);
    const deleted = await conn.query(
      `SELECT Id FROM ${object} WHERE Id IN (${gone}) AND IsDeleted = true`,
      { scanAll: true },
    );
    for (const row of deleted.records as Array<Record<string, unknown>>) {
      if (typeof row.Id === 'string') changed.add(keyOf(row.Id));
    }
  }
  return changed;
}

/**
 * The rows of `rows` whose record is not one of `left` (by its first fifteen
 * characters), read again from `rows` each time they are gone through.
 */
export function withoutRecords<T extends Record<string, unknown>>(
  rows: AsyncIterable<readonly T[]>,
  left: ReadonlySet<string>,
): AsyncIterable<T[]> {
  return {
    async *[Symbol.asyncIterator]() {
      for await (const batch of rows) {
        const kept = batch.filter((row) => !(isRecordId(row.Id) && left.has(keyOf(row.Id))));
        if (kept.length > 0) yield kept;
      }
    },
  };
}

/** A backup's rows of one object, merged by record, and how many lines they were read from. */
export interface MergedRows {
  /** Each record once, `size` at a time; read again from the backup each time. */
  batches: AsyncIterable<Array<Record<string, unknown>>>;
  /** The lines the last pass read, before they were merged. */
  lines(): number;
}

/**
 * A backup's rows of one object, each record once: the lines it was kept in
 * merged, each field as the last line holding it kept it.
 *
 * A Sync run keeps, before each call that writes over records, the values of
 * the fields that call writes (`syncOverwrites`): a record two calls wrote —
 * an update, then the pass that sets its lookups — is kept in two lines, each
 * with the fields its call wrote first, and one it kept a value twice of was
 * changed by someone between a call the target refused and the next
 * (`keptLines`). Restored as they came, two lines of one record went in one
 * upsert, which the org refuses for the Id it names twice. The removal of the
 * run reads them the same way (`SyncRunRestore`). The object's rows are held
 * while they are merged: a Sync run's backup holds what it wrote over, which
 * its removal reads whole too.
 *
 * @param rows - The backup's rows of the object, read from the start each
 *   time they are gone through.
 */
export function mergedById(
  rows: AsyncIterable<readonly Record<string, unknown>[]>,
  size: number,
): MergedRows {
  let lines = 0;
  return {
    batches: {
      async *[Symbol.asyncIterator]() {
        const merged = new Map<string, Record<string, unknown>>();
        /** Rows that name no record: left as they are, for the org to answer. */
        const unnamed: Array<Record<string, unknown>> = [];
        let counted = 0;
        for await (const batch of rows) {
          for (const row of batch) {
            counted++;
            if (!isRecordId(row.Id)) {
              unnamed.push({ ...row });
              continue;
            }
            const kept = merged.get(keyOf(row.Id));
            if (!kept) {
              merged.set(keyOf(row.Id), { ...row });
              continue;
            }
            const stands = laterStands(row);
            for (const [field, value] of Object.entries(row)) {
              if (field !== 'Id' && (stands || !(field in kept))) kept[field] = value;
            }
          }
        }
        lines = counted;
        const records = [...merged.values(), ...unnamed];
        for (let at = 0; at < records.length; at += size) yield records.slice(at, at + size);
      },
    },
    lines: () => lines,
  };
}
