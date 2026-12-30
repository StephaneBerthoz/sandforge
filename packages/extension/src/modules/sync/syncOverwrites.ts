/**
 * What a Sync run writes over, kept before it writes: the values the records
 * of the target an update or an upsert reaches hold, of the fields the call
 * writes, read from the target before each call and kept in the DataOps
 * backup store — on disk, its owner's alone to read, under the retention of
 * `sandforge.backup.maxAgeDays` and deletable from the Restore tab — and named
 * in the run's file by id, so that removing the run gives them back
 * (`SyncRunRestore`).
 *
 * An update overwrote the record holding the source record's id, an upsert
 * the one holding its key, and nothing kept what they held: Review said it,
 * and no removal could take it back. DataOps' masking keeps the values it
 * masks first, and writes nothing it could not keep; so does this. A call
 * whose records' values cannot be read or kept is not sent: its rows are
 * answered refused, with why, and the run goes on with the next call.
 *
 * What is kept is what a call is about to change and nothing else: the fields
 * it writes, of the records the target holds under its key — not those an
 * upsert creates, nor those the run created itself, which its removal
 * deletes — each field of a record once, as it was before the run first wrote
 * it. A call writing a record again — the lookups a second pass sets — keeps
 * only the fields the first did not write. The rows of a call the target
 * refused go again: of a record someone changed meanwhile, what it holds by
 * then is kept too, in a line after, which is the one given back
 * (`keptLines`). A field holding a file's content
 * (base64), which a query of several records does not return, is not kept.
 */

import { mayHoldWhatWasSent } from '../../core/common/changedSinceSent.js';
import type { BulkOperation } from '../../core/engine/BulkApiExecutor.js';
import {
  assertSoqlIdentifier,
  sanitizeSoqlValue,
  soqlNumber,
} from '../../core/common/soqlValidator.js';
import type { CallLine } from '../../core/engine/callLines.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import type { OperationOutcome } from './DataSync.js';
import type { UnmatchedWrites } from './unmatchedWrites.js';
import { same, type LeavesToTarget } from './lateEdits.js';
import type { HeldStamp, SyncCreationRecorder } from './SyncRunCreations.js';
import type { TargetWriteFields } from './targetWriteFields.js';
import { ENCRYPTED_FIELD_TYPE, type ViewsEncrypted } from './encryptedFields.js';

/** Where the values a run writes over go before it writes: one backup of the DataOps store. */
export interface OverwriteBackup {
  /** The backup's id, which the run's file names. */
  readonly id: string;
  /**
   * Keep `records` of `objectApiName` — each its `Id` and the values of the
   * fields about to be written — on disk, before the call that writes over
   * them goes. Throws when they could not be kept.
   */
  keep(objectApiName: string, records: ReadonlyArray<Record<string, unknown>>): Promise<void>;
}

/** What the keeper needs. */
export interface SyncOverwriteKeeperDeps {
  /** Every row a statement over the target returns. */
  query: (soql: string) => Promise<Array<Record<string, unknown>>>;
  backup: OverwriteBackup;
  /** The run's recorder: the records written over go into its file by id. */
  recorder: Pick<
    SyncCreationRecorder,
    'overwriting' | 'overwriteOpened' | 'overwrote' | 'overwriteBroke' | 'flush' | 'unkept'
  >;
  /**
   * What the target says of the object's fields, the describe the write reads
   * too: a field holding a file's content is not read. Absent, every field
   * the call writes is read.
   */
  describe?: (objectApiName: string) => Promise<TargetWriteFields>;
  /**
   * Whether the run's user reads classic encrypted fields in clear
   * (`viewsEncryptedDataOnce`), asked the first time a call writes one.
   * Without it they read masked, and are not kept: the mask kept as the value
   * from before was written back by the run's removal, or counted given back.
   * Absent, they are kept as any field.
   */
  viewsEncrypted?: ViewsEncrypted;
}

/** What the keeper read of the records a call reaches, right before it goes. */
export interface ReadBeforeACall {
  /** When the read began, by `monotonicNow`. */
  began: number;
  /** When the target dates each record's last change, in epoch milliseconds, by its first fifteen characters. */
  modified: ReadonlyMap<string, number>;
}

/** See the module's comment. */
export interface SyncOverwriteKeeper {
  /**
   * Before a call of `rows` of `objectName`: read what it writes over and
   * keep it. Answers why the call must not go when that could not be done,
   * nothing otherwise.
   *
   * @param leaves - Of a run that settles its conflicts: the fields of a row
   *   the target keeps, someone having changed them there since the run
   *   compared the two. They are taken out of the row, and not kept.
   */
  before(
    objectName: string,
    operation: BulkOperation,
    rows: ReadonlyArray<Record<string, unknown>>,
    externalIdField?: string,
    leaves?: LeavesToTarget,
  ): Promise<string | undefined>;
  /**
   * What the last {@link before} of `objectName` read; nothing when it read
   * none, or the target dates no change of the object.
   */
  read(objectName: string): ReadBeforeACall | undefined;
  /**
   * The call {@link before} was asked of is the Bulk API job `jobId`, which
   * the org has just opened: the line that names it, when the call writes over
   * records the run's file names, waited for before the job is closed.
   */
  opened(objectName: string, jobId: string): CallLine;
  /**
   * The call broke once it was out: each record it names may be written, and
   * stays named, whatever the answer its rows are then given says.
   */
  broke(objectName: string): void;
  /**
   * A call answered, one outcome per row it sent: what it wrote over, and what
   * it created; `unmatched`, what it wrote that no row was matched to.
   */
  answered(
    objectName: string,
    operation: BulkOperation,
    outcomes: readonly OperationOutcome[],
    unmatched?: UnmatchedWrites,
  ): void;
}

/**
 * The id of the backup a run keeps what it writes over in: named after the
 * run, in the letters a backup's files are named with, never `__`.
 */
export function overwriteBackupIdOf(runId: string): string {
  return `sync-before-${runId.replace(/[^A-Za-z0-9-]+/g, '-')}`.slice(0, 200);
}

/**
 * The least time between two writes of a run's backup metadata as records
 * are kept: a second. Each write is a whole write of the store VS Code keeps
 * the metadata in, and a call answers in less.
 */
export const BACKUP_META_EVERY_MS = 1_000;

/** What a backup's metadata is kept in: the config store DataOps lists its backups from. */
export interface BackupMetaStore {
  set<T>(key: string, value: T, category?: string): void;
}

/** The files of the DataOps backup store a backup's records go to (`BackupRecordStore`). */
export interface BackupRecordFiles {
  begin(operationId: string, objectApiName: string): Promise<void>;
  append(operationId: string, objectApiName: string, records: readonly unknown[]): Promise<void>;
}

/**
 * A run's backup in the DataOps store, as a DataOps backup of the target is
 * kept: its records in the store's files, one to a line, and its metadata
 * under `backup:<id>`, which lists it on the Restore tab, where it can be
 * restored or deleted, and which the retention of `sandforge.backup.maxAgeDays`
 * goes by. `origin` and `runId` say it is a Sync run's.
 *
 * The metadata is written before an object's first records, so the store's
 * sweep of files without metadata never takes them; again as records are
 * kept, {@link BACKUP_META_EVERY_MS} at most between two, marked partial,
 * with how many records it holds so far; and once the run ends (`close`),
 * whole. It was written only before the first records and at the end: a
 * window that closed under a run of one object left its backup listed on
 * the Restore tab as a whole backup of 0 records, which invited its
 * deletion, and with it what the run's removal gives back.
 */
export function storeOverwriteBackup(input: {
  runId: string;
  /** The org the run wrote to, as the Restore tab lists its backups. */
  orgId: string;
  /** Its own Organization id, when known: a restore into another org is told. */
  organizationId?: string;
  files: BackupRecordFiles;
  meta: BackupMetaStore;
  now?: () => Date;
  /** The least time between two writes of the metadata as records are kept: {@link BACKUP_META_EVERY_MS}. */
  everyMs?: number;
}): OverwriteBackup & { close(): void } {
  const id = overwriteBackupIdOf(input.runId);
  const counts = new Map<string, number>();
  const every = input.everyMs ?? BACKUP_META_EVERY_MS;
  const clock = (): number => (input.now?.() ?? new Date()).getTime();
  let timestamp: string | undefined;
  /** When the metadata was last written as records were kept. */
  let written = Number.NEGATIVE_INFINITY;
  /** The write the throttle put off, which says the last records kept within a moment. */
  let later: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const writeMeta = (partial: boolean): void => {
    if (timestamp === undefined) return;
    const objects = [...counts].map(([objectApiName, recordCount]) => ({
      objectApiName,
      recordCount,
      truncated: false,
    }));
    input.meta.set(
      `backup:${id}`,
      {
        operationId: id,
        orgId: input.orgId,
        ...(input.organizationId !== undefined ? { organizationId: input.organizationId } : {}),
        objects,
        partial,
        timestamp,
        totalRecords: objects.reduce((sum, object) => sum + object.recordCount, 0),
        origin: 'sync',
        runId: input.runId,
      },
      'backups',
    );
  };
  /** The records kept so far said, partial: now, or once the throttle allows. */
  const sayKept = (): void => {
    if (closed) return;
    const wait = written + every - clock();
    if (wait <= 0) {
      if (later !== undefined) clearTimeout(later);
      later = undefined;
      written = clock();
      writeMeta(true);
      return;
    }
    later ??= setTimeout(() => {
      later = undefined;
      if (closed) return;
      written = clock();
      try {
        writeMeta(true);
      } catch {
        // Said again by the next records kept, or whole by `close`.
      }
    }, wait);
    // A timer of its own never keeps the host, or a command line, running.
    later.unref?.();
  };
  return {
    id,
    keep: async (objectApiName, records) => {
      if (records.length === 0) return;
      if (!counts.has(objectApiName)) {
        timestamp ??= (input.now?.() ?? new Date()).toISOString();
        counts.set(objectApiName, 0);
        writeMeta(true);
        await input.files.begin(id, objectApiName);
      }
      await input.files.append(id, objectApiName, records);
      counts.set(objectApiName, (counts.get(objectApiName) ?? 0) + records.length);
      sayKept();
    },
    close: () => {
      closed = true;
      if (later !== undefined) clearTimeout(later);
      later = undefined;
      writeMeta(false);
    },
  };
}

/** Records one statement names at most: what one `IN` list holds, short enough for a URL. */
const KEYS_PER_QUERY = 200;

/**
 * When the org last dated a record modified, and by whom, read with what a
 * call writes over: kept in the run's file (`SyncRunKept.heldBefore`), they
 * tell a change someone made between two runs from an earlier run's write.
 * Only `LastModifiedDate` was compared, and a colleague's edit made between
 * two runs of one configuration was stamped as the later run's: the earlier
 * run's removal then wrote its values from before over the edit.
 */
const STAMP_FIELDS = ['LastModifiedDate', 'LastModifiedById'] as const;

/** Columns past which a statement names fewer records, so it stays short enough for a URL. */
const WIDE_COLUMNS = 100;

/** The most characters the `IN` list of one statement takes: an external id can be long. */
const KEY_CHARACTERS_PER_QUERY = 4_000;

/**
 * What the keeper's statements name an object's records by, as far as their
 * count goes: the most characters one key's literal takes in the `IN` list,
 * quotes included, and whether a call may write so many fields that a
 * statement names more than {@link WIDE_COLUMNS} columns, and fewer records.
 */
export interface OverwriteKeyShape {
  characters: number;
  wide: boolean;
}

/** A record's id as a statement names it: eighteen characters at most, between quotes. */
export const ID_KEY_CHARACTERS = 20;

/** The most characters a text field holds, where its describe does not say. */
const TEXT_KEY_LENGTH = 255;

/**
 * The most characters a text key of `length` characters takes in the `IN`
 * list of a statement: each of them may be a quote or a backslash, which the
 * statement escapes into two (`literalOf`), and the two quotes around it.
 * Nothing at the gate reads a key's value: it counts the records before
 * anything is read, a simulation's as a run's.
 */
export function textKeyCharacters(length: number = TEXT_KEY_LENGTH): number {
  return 2 * Math.max(0, length) + 2;
}

/**
 * What the keeper names an object's records by as a write keyed on
 * `keyField` sends them, from the target's describe of it: an id; a number,
 * by its digits, a sign, a point and the zero a long one takes after it
 * (`soqlNumber`); any other key by the characters its
 * field holds escaped, between quotes ({@link textKeyCharacters}). Counted
 * at its length alone, a key of quotes or backslashes filled more
 * statements than counted: 200 keys of 80 such characters were read in nine,
 * counted six. A call may write every field the user may write, besides the
 * id, the key and the two stamps: past {@link WIDE_COLUMNS} columns, a
 * statement names fewer records. Without a describe, a key of 255
 * characters, and a wide call.
 */
export function overwriteKeyOf(
  keyField: string,
  target: Pick<TargetWriteFields, 'creatable' | 'fields'> | undefined,
): OverwriteKeyShape {
  const wide = target === undefined || target.creatable.size + 4 > WIDE_COLUMNS;
  if (keyField.toLowerCase() === 'id') return { characters: ID_KEY_CHARACTERS, wide };
  const field = target?.fields?.find((f) => f.name.toLowerCase() === keyField.toLowerCase());
  if (field && ['double', 'int', 'long', 'currency', 'percent'].includes(field.type ?? '')) {
    return { characters: (field.precision ?? field.digits ?? 18) + 3, wide };
  }
  return { characters: textKeyCharacters(field?.length ?? TEXT_KEY_LENGTH), wide };
}

/**
 * The records one statement of the keeper names at most, by keys of `key`'s
 * shape: its `IN` list closes at {@link KEYS_PER_QUERY} keys, a quarter of
 * them past {@link WIDE_COLUMNS} columns, and before the key that would take
 * it past {@link KEY_CHARACTERS_PER_QUERY} characters, each key counted with
 * the comma and space after it. 181 ids, then.
 */
export function keysPerOverwriteRead(key: OverwriteKeyShape): number {
  const perQuery = key.wide ? KEYS_PER_QUERY / 4 : KEYS_PER_QUERY;
  const byLength = Math.floor((KEY_CHARACTERS_PER_QUERY + 2) / (Math.max(1, key.characters) + 2));
  return Math.max(1, Math.min(perQuery, byLength));
}

/**
 * The statements the keeper sends the target before an object's calls, at
 * most: of each call, its keys {@link keysPerOverwriteRead} a statement; and
 * the first again, without the stamps, for an object the target would not
 * read them of. Counted nowhere, a run updating 600 accounts sent four reads
 * of what it wrote over beside its three calls, and no gate held it to them.
 *
 * @param calls - The keys each call carries, in the calls' order.
 */
export function overwriteReadsOf(calls: readonly number[], key: OverwriteKeyShape): number {
  const per = keysPerOverwriteRead(key);
  const statements = calls.reduce((sum, keys) => sum + Math.ceil(Math.max(0, keys) / per), 0);
  return statements > 0 ? statements + 1 : 0;
}

/** A record by its first fifteen characters: the same record, whichever length its id is in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * A value of the key a call matches records on, as the target compares it:
 * an id by its first fifteen characters, as written; a text external id
 * without regard to case, as Salesforce matches one; a number as a number.
 * Undefined for a row that carries none.
 */
function keyOf(value: unknown, byId: boolean): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return `#${value}`;
  if (typeof value !== 'string' || value === '') return undefined;
  return byId ? recordKey(value) : value.toLowerCase();
}

/** A key's value as an `IN` list carries it. */
function literalOf(value: unknown): string {
  const number = typeof value === 'number' ? soqlNumber(value) : undefined;
  return number ?? `'${sanitizeSoqlValue(String(value))}'`;
}

/** Values in lists one statement each, by count and by length. */
function inLists(values: readonly unknown[], perQuery: number): string[][] {
  const lists: string[][] = [];
  let list: string[] = [];
  let length = 0;
  for (const value of values) {
    const literal = literalOf(value);
    if (
      list.length > 0 &&
      (list.length >= perQuery || length + literal.length > KEY_CHARACTERS_PER_QUERY)
    ) {
      lists.push(list);
      list = [];
      length = 0;
    }
    list.push(literal);
    length += literal.length + 2;
  }
  if (list.length > 0) lists.push(list);
  return lists;
}

/** The {@link STAMP_FIELDS} of a record read with them. */
export function stampOf(record: Readonly<Record<string, unknown>>): HeldStamp | undefined {
  const { Id: id, LastModifiedDate: at, LastModifiedById: by } = record;
  if (typeof id !== 'string' || typeof at !== 'string') return undefined;
  return { id, at, ...(typeof by === 'string' ? { by } : {}) };
}

/**
 * The {@link STAMP_FIELDS} of records a call is about to delete, read before
 * it goes: the org dates them anew as it deletes them, and again as a removal
 * brings them back. A case a colleague had changed after a run created it,
 * deleted by a later run as its source record was, came back at that run's
 * removal as the first one's own, whose removal then deleted it.
 *
 * Nothing of those the target would not say: no delete is held back for them.
 */
export async function stampsBeforeDelete(
  query: (soql: string) => Promise<readonly unknown[]>,
  objectName: string,
  ids: readonly string[],
): Promise<HeldStamp[]> {
  const stamps: HeldStamp[] = [];
  try {
    const from = `SELECT Id, ${STAMP_FIELDS.join(', ')} FROM ${assertSoqlIdentifier(objectName)}`;
    for (const list of inLists(ids, KEYS_PER_QUERY)) {
      for (const row of await query(`${from} WHERE Id IN (${list.join(', ')})`)) {
        const stamp = stampOf(row as Record<string, unknown>);
        if (stamp) stamps.push(stamp);
      }
    }
  } catch {
    // Not told: the file says none, as one kept before did.
  }
  return stamps;
}

/** Why a call is not sent: what it would have written over could not be kept. */
function refusalOf(objectName: string, rows: number, err: unknown): string {
  return (
    `What these ${rows} ${objectName} record(s) would write over in the target could not be ` +
    `read and kept first (${extractErrorMessage(err)}), so none of them was written: a run ` +
    'writes over nothing it cannot put back.'
  );
}

/**
 * Tells a run's keeper of the records the platform made for the run
 * (`SyncOrchestratorDeps.madeForTheRun`): its removal deletes them, so an
 * update of one writes over nothing to give back.
 */
export function madeForTheRunBy(
  keeper: Pick<SyncOverwriteKeeper, 'answered'>,
): (objectName: string, ids: readonly string[]) => void {
  return (objectName, ids) =>
    keeper.answered(
      objectName,
      'insert',
      ids.map((id) => ({ id, success: true, errors: [] })),
    );
}

/**
 * The keeper of one run: see the module's comment.
 *
 * @param deps - The target's reads, the backup, the run's recorder.
 */
export function syncOverwriteKeeper(deps: SyncOverwriteKeeperDeps): SyncOverwriteKeeper {
  /** Per object, per record, the fields whose values from before are kept, and written over. */
  const kept = new Map<string, Map<string, Set<string>>>();
  /**
   * Per object, of each record a call the target refused was to write, the
   * values the backup holds: its rows sent again find them there, and add only
   * what the record holds otherwise by then. Let go once the record is written.
   */
  const inBackup = new Map<string, Map<string, Map<string, unknown>>>();
  /** The records the run created, by key: its removal deletes them, so nothing of them is kept. */
  const created = new Set<string>();
  /**
   * Per object, the call under way that names records: the record each row
   * reaches, those named, how many of the others the run writes again, and
   * the fields it kept of each.
   */
  const calls = new Map<
    string,
    {
      reaches: Array<string | undefined>;
      named: string[];
      again: number;
      added: ReadonlyMap<string, ReadonlySet<string>>;
    }
  >();
  /** Per object, the fields that hold a file's content, read once. */
  const unreadable = new Map<string, Promise<ReadonlySet<string>>>();
  /** Per object, the encrypted fields the run's user reads masked, read once. */
  const maskedOf = new Map<string, Promise<ReadonlySet<string>>>();
  /** Per object, the encrypted fields its file names as not kept already. */
  const unkeptNamed = new Map<string, Set<string>>();
  /** Per object, the records whose stamps from before the run its file holds already. */
  const stampedOf = new Map<string, Set<string>>();
  /** Per object, false once a read of its stamps was refused: it is read without them. */
  const stampsRead = new Map<string, boolean>();
  /** Per object, what the last call's read found of its records. */
  const lastRead = new Map<string, ReadBeforeACall>();

  const maskedFieldsOf = (objectName: string): Promise<ReadonlySet<string>> => {
    const describe = deps.describe;
    const views = deps.viewsEncrypted;
    if (!describe || !views) return Promise.resolve(new Set());
    let fields = maskedOf.get(objectName);
    if (!fields) {
      fields = describe(objectName).then(
        async (answer) => {
          const encrypted = (answer.fields ?? [])
            .filter((field) => field.type === ENCRYPTED_FIELD_TYPE)
            .map((field) => field.name);
          return encrypted.length > 0 && !(await views()) ? new Set(encrypted) : new Set<string>();
        },
        () => new Set<string>(),
      );
      maskedOf.set(objectName, fields);
    }
    return fields;
  };

  const contentFieldsOf = (objectName: string): Promise<ReadonlySet<string>> => {
    const describe = deps.describe;
    if (!describe) return Promise.resolve(new Set());
    let fields = unreadable.get(objectName);
    if (!fields) {
      fields = describe(objectName).then(
        (answer) =>
          new Set(
            (answer.fields ?? [])
              .filter((field) => field.type === 'base64' || field.queryable === false)
              .map((field) => field.name),
          ),
        () => new Set<string>(),
      );
      unreadable.set(objectName, fields);
    }
    return fields;
  };

  /** Whether the run's file names records of the call of `objectName` under way. */
  const inItsFile = (objectName: string): boolean => {
    const call = calls.get(objectName);
    return call !== undefined && call.named.length + call.again > 0;
  };
  const broke = (objectName: string): void => {
    const named = inItsFile(objectName);
    for (const key of calls.get(objectName)?.added.keys() ?? []) {
      inBackup.get(objectName)?.delete(key);
    }
    calls.delete(objectName);
    if (named) deps.recorder.overwriteBroke?.(objectName);
  };

  return {
    before: async (objectName, operation, rows, externalIdField, leaves) => {
      // One left there answered nothing: a job that could not be read back.
      broke(objectName);
      lastRead.delete(objectName);
      if ((operation !== 'update' && operation !== 'upsert') || rows.length === 0) return undefined;
      const keyField = operation === 'update' ? 'Id' : (externalIdField ?? 'Id');
      const byId = keyField === 'Id';
      try {
        assertSoqlIdentifier(objectName);
        assertSoqlIdentifier(keyField);
        const skipped = await contentFieldsOf(objectName);
        const masked = await maskedFieldsOf(objectName);
        /** The fields the call writes, of every row. */
        const fields = new Set<string>();
        /** The encrypted fields it writes that the run's user reads masked: not kept. */
        const maskedWritten = new Set<string>();
        /** One value of each key the rows carry, as the statement names it. */
        const values = new Map<string, unknown>();
        for (const row of rows) {
          const key = keyOf(row[keyField], byId);
          if (key !== undefined && !values.has(key)) values.set(key, row[keyField]);
          for (const [field, value] of Object.entries(row)) {
            if (field === 'Id' || field === keyField || field === 'attributes') continue;
            if (skipped.has(field)) continue;
            if (typeof value === 'object' && value !== null) continue;
            if (masked.has(field)) {
              maskedWritten.add(field);
              continue;
            }
            fields.add(assertSoqlIdentifier(field));
          }
        }
        if (values.size === 0 || (fields.size === 0 && maskedWritten.size === 0)) return undefined;

        // What the target holds under each key, of the fields the call writes,
        // and when it was last modified, by whom: an object that has no such
        // stamps is read without them, as it was.
        const base = ['Id', ...(byId ? [] : [keyField]), ...fields];
        const stamped = [...base, ...STAMP_FIELDS.filter((field) => !base.includes(field))];
        const perQuery = stamped.length > WIDE_COLUMNS ? KEYS_PER_QUERY / 4 : KEYS_PER_QUERY;
        const held = new Map<string, Array<Record<string, unknown>>>();
        const modified = new Map<string, number>();
        const began = monotonicNow();
        let columns = stampsRead.get(objectName) === false ? base : stamped;
        for (const list of inLists([...values.values()], perQuery)) {
          const statement = (named: readonly string[]): string =>
            `SELECT ${named.join(', ')} FROM ${objectName} WHERE ${keyField} IN (${list.join(', ')})`;
          let rowsHeld: Array<Record<string, unknown>>;
          try {
            rowsHeld = await deps.query(statement(columns));
          } catch (err: unknown) {
            if (columns === base) throw err;
            columns = base;
            stampsRead.set(objectName, false);
            rowsHeld = await deps.query(statement(columns));
          }
          for (const record of rowsHeld) {
            const key = keyOf(byId ? record.Id : record[keyField], byId);
            if (key === undefined || typeof record.Id !== 'string') continue;
            held.set(key, [...(held.get(key) ?? []), record]);
            const at = Date.parse(String(record.LastModifiedDate));
            if (Number.isFinite(at)) modified.set(recordKey(record.Id), at);
          }
        }
        if (modified.size > 0) lastRead.set(objectName, { began, modified });

        // Of each row, the record it reaches — one the target holds alone
        // under its key — and what of it is not kept yet.
        const ofObject = kept.get(objectName) ?? new Map<string, Set<string>>();
        const reaches: Array<string | undefined> = [];
        const keeping = new Map<string, Record<string, unknown>>();
        const fieldsOf = new Map<string, Set<string>>();
        /** Each record's stamps as read, by its first fifteen characters. */
        const stampsOf = new Map<string, HeldStamp>();
        for (const row of rows) {
          const key = keyOf(row[keyField], byId);
          const found = key === undefined ? undefined : held.get(key);
          const record = found?.length === 1 ? found[0] : undefined;
          const id = record?.Id as string | undefined;
          reaches.push(id);
          if (!record || id === undefined) continue;
          for (const field of leaves?.(row, record) ?? []) delete row[field];
          // One the run created keeps nothing of its own, but what someone
          // typed in it since is theirs, and in no backup.
          if (created.has(recordKey(id))) continue;
          const stamp = stampOf(record);
          if (stamp) stampsOf.set(recordKey(id), stamp);
          const already = ofObject.get(recordKey(id));
          const values: Record<string, unknown> = keeping.get(recordKey(id)) ?? { Id: id };
          const adding = fieldsOf.get(recordKey(id)) ?? new Set<string>();
          for (const field of Object.keys(row)) {
            if (!fields.has(field) || already?.has(field) || field in values) continue;
            values[field] = record[field] ?? null;
            adding.add(field);
          }
          if (adding.size === 0) continue;
          keeping.set(recordKey(id), values);
          fieldsOf.set(recordKey(id), adding);
        }
        // Of a record the target holds, an encrypted field read masked is
        // not kept, and the run's file says so: its removal leaves it as the
        // run wrote it, and says why.
        if (
          maskedWritten.size > 0 &&
          reaches.some((id) => id !== undefined && !created.has(recordKey(id)))
        ) {
          const named = unkeptNamed.get(objectName) ?? new Set<string>();
          const fresh = [...maskedWritten].filter((field) => !named.has(field));
          if (fresh.length > 0) {
            for (const field of fresh) named.add(field);
            unkeptNamed.set(objectName, named);
            deps.recorder.unkept?.(objectName, fresh, deps.viewsEncrypted?.unread?.());
          }
        }
        // Of a record whose values are kept already, and of one the run
        // created, the file says it is written again: the org may still be
        // writing it as the run is undone.
        const again = [
          ...new Map(
            reaches.flatMap((id): Array<[string, string]> => {
              const key = id === undefined ? '' : recordKey(id);
              if (id === undefined || keeping.has(key)) return [];
              return ofObject.has(key) || created.has(key) ? [[key, id]] : [];
            }),
          ).values(),
        ];
        if (keeping.size === 0) {
          // The line that says the call goes follows it, and is waited for.
          if (again.length > 0) {
            deps.recorder.overwriting?.(objectName, deps.backup.id, [], undefined, again);
          }
          calls.set(objectName, { reaches, named: [], again: again.length, added: new Map() });
          return undefined;
        }

        // On disk before the call goes: the values in the backup — but
        // those it holds already — and the records it names in the run's file.
        const records = [...keeping.values()];
        const stored = inBackup.get(objectName) ?? new Map<string, Map<string, unknown>>();
        const toKeep = records.flatMap((record) => {
          const known = stored.get(recordKey(record.Id as string));
          const fresh = Object.entries(record).filter(
            ([field, value]) =>
              field === 'Id' || !known?.has(field) || !same(known.get(field), value),
          );
          return fresh.length > 1 ? [Object.fromEntries(fresh)] : [];
        });
        if (toKeep.length > 0) await deps.backup.keep(objectName, toKeep);
        for (const record of toKeep) {
          const known = stored.get(recordKey(record.Id as string)) ?? new Map<string, unknown>();
          for (const [field, value] of Object.entries(record)) {
            if (field !== 'Id') known.set(field, value);
          }
          stored.set(recordKey(record.Id as string), known);
        }
        inBackup.set(objectName, stored);
        const named = records.map((record) => record.Id as string);
        // Of each record the run had not written yet, its stamps as the call
        // found them: a later call finds the run's own.
        const firstStamped = stampedOf.get(objectName) ?? new Set<string>();
        const stamps: HeldStamp[] = [];
        for (const id of named) {
          const key = recordKey(id);
          if (firstStamped.has(key)) continue;
          firstStamped.add(key);
          const stamp = stampsOf.get(key);
          if (stamp) stamps.push(stamp);
        }
        stampedOf.set(objectName, firstStamped);
        if (again.length > 0) {
          const held = stamps.length > 0 ? stamps : undefined;
          deps.recorder.overwriting?.(objectName, deps.backup.id, named, held, again);
        } else if (stamps.length > 0)
          deps.recorder.overwriting?.(objectName, deps.backup.id, named, stamps);
        else deps.recorder.overwriting?.(objectName, deps.backup.id, named);
        const unkept = await deps.recorder.flush();
        if (unkept !== undefined) {
          // The call does not go: left counted, a run that sent nothing said
          // it wrote over the records it names.
          deps.recorder.overwrote?.(objectName, named);
          throw new Error(`the run's file could not be written: ${unkept}`);
        }
        for (const [key, adding] of fieldsOf) {
          const known = ofObject.get(key) ?? new Set<string>();
          for (const field of adding) known.add(field);
          ofObject.set(key, known);
        }
        kept.set(objectName, ofObject);
        calls.set(objectName, { reaches, named, again: again.length, added: fieldsOf });
        return undefined;
      } catch (err: unknown) {
        return refusalOf(objectName, rows.length, err);
      }
    },
    read: (objectName) => lastRead.get(objectName),
    opened: (objectName, jobId) =>
      inItsFile(objectName) ? deps.recorder.overwriteOpened?.(objectName, jobId) : undefined,
    broke,
    answered: (objectName, operation, outcomes, unmatched) => {
      if (operation === 'insert' || operation === 'upsert') {
        for (const outcome of outcomes) {
          if (
            outcome.success &&
            typeof outcome.id === 'string' &&
            outcome.id !== '' &&
            (operation === 'insert' || outcome.created === true)
          ) {
            created.add(recordKey(outcome.id));
          }
        }
      }
      for (const id of unmatched?.created ?? []) created.add(recordKey(id));
      const call = calls.get(objectName);
      calls.delete(objectName);
      if (!call || call.named.length + call.again === 0) return;
      // Written over: a row the target took, onto the record it reaches, or
      // may have taken, its answer lost and the record changed since: left out,
      // the removal gave back every value but its, and said it had taken back
      // all. A row it created — the record was gone by then — wrote over nothing.
      const written = new Set<string>();
      outcomes.forEach((outcome, at) => {
        const id = call.reaches[at];
        const wrote = outcome.success
          ? outcome.created !== true
          : mayHoldWhatWasSent(outcome.errors);
        if (id !== undefined && wrote) {
          written.add(recordKey(id));
        }
      });
      // So is a record the job wrote that no row was matched to: said not
      // written, the run's removal did not give it back.
      for (const id of unmatched?.ids ?? []) written.add(recordKey(id));
      const notWritten = call.named.filter((id) => !written.has(recordKey(id)));
      // What a call the target refused kept is kept again by the call that
      // sends its rows again — without the owner the target did not have, a
      // field a rule refused: kept as written already, the call that wrote
      // the record named none of it, and its removal had nothing to give back.
      const ofObject = kept.get(objectName);
      for (const id of notWritten) {
        const known = ofObject?.get(recordKey(id));
        for (const field of call.added.get(recordKey(id)) ?? []) known?.delete(field);
      }
      for (const key of written) inBackup.get(objectName)?.delete(key);
      deps.recorder.overwrote?.(objectName, notWritten);
    },
  };
}
