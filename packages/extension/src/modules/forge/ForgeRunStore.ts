import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, writeSync } from 'node:fs';
import type { ForgeRelationFilled, ForgeRelationWrites, ForgeRowsLeft } from '@sandforge/shared';
import type { CallNoted, CallsOut } from '../sync/callsOut.js';
import type { ReadClock } from '../sync/clockReadings.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { tellingSendsAgain } from '../../core/engine/sameSentTwice.js';
import {
  addressesInMemory,
  keepAddresses,
  type AddressesPlace,
  type GivenBook,
} from '../../core/common/keptAddresses.js';
import { logger } from '../../logger.js';
import { ForgeJournalRefusedError } from './forgeAborted.js';
import { HeldRunFile, bytesOf } from './heldRunFile.js';
import { JournalClock } from './journalClock.js';
import type { RunDraws } from './runMaskingKey.js';
import { memoryJournalKey, nodeJournalKey, type JournalKey } from './journalKey.js';
import { statusSentLine } from './statusSent.js';
import { UpdatesKept, type UpdateKept } from './updatesSent.js';
import type { PendingFkUpdate } from './stages/BatchWriter.js';

/**
 * What a run that writes keeps of what it wrote, on disk as it goes: the
 * journal of the run, and what the run looks up in it.
 *
 * A run read page by page holds a page of rows whatever its tables hold, and
 * kept in memory all the same the source and target id of every record it
 * wrote, the ids it read, the lookups it owed to its second pass and the
 * statuses it owed to its end — a few hundred bytes a row, past a million
 * rows several hundred MB of the extension host. Here each goes to the end of
 * the journal as one line, and what the run asks of them is answered by an
 * index of a few bytes a record, which holds no id, over the lines, and by a
 * cache of the records asked for last. A lookup reads its line back.
 *
 * The journal is what a run stopped part way leaves: what it created, to
 * remove; where each object's read stood, the lookups and statuses still
 * owed, to resume from. A run that resumes another goes on in the same
 * journal, as a part of its own (`beginPart`): what an earlier part wrote is
 * found, and linked to, and none of it is this part's own.
 *
 * Ids alone, never a value of a record — but for the status a draft is owed,
 * and, of each insert call before it goes, a fingerprint of what each of its
 * rows writes, which holds none of it and is made under a key kept in a file
 * of its own beside the journal (`sent`, `journalKey.ts`).
 */

/** The journal file of a run, as its store writes and reads it. */
export interface RunFile {
  /** Bytes the file holds, what an `append` that threw part way wrote included. */
  size(): number;
  /** Add `text`, or its bytes, at the end of the file. */
  append(text: string | Buffer): void;
  /** Up to `length` bytes from `offset`. */
  read(offset: number, length: number): Buffer;
  close(): void;
  /** The key the run makes names, addresses and numbers up with, kept apart from the file: see `runMaskingKey.ts`. */
  maskingKey?(): string | undefined;
  /** Where the addresses it gave are kept, beside that key: see `keptAddresses.ts`. */
  addresses?(): AddressesPlace | undefined;
  /** The key the rows of its calls are printed under, kept beside it. */
  readonly key: JournalKey;
}

/**
 * What a journal and the files beside it are made with: their owner's alone,
 * as the checkpoints, locks and run histories beside them are. They name the
 * records each run wrote, and the org it wrote them to.
 */
export const RUN_FILE_MODE = 0o600;

/**
 * A journal file on disk, at `filePath`: created when it is not there, added
 * to when it is. `readOnly` opens it as it is, for a reading that writes
 * nothing: one that is not there is then an error. `draws` keeps what the run
 * makes names up with; without it, the run draws its own and keeps none.
 */
export function nodeRunFile(
  filePath: string,
  { draws, ...options }: { readOnly?: true; draws?: RunDraws } = {},
): RunFile {
  const fd = options.readOnly ? openSync(filePath, 'r') : openSync(filePath, 'a+', RUN_FILE_MODE);
  let size = fstatSync(fd).size;
  return {
    size: () => size,
    append: (text) => {
      const bytes = bytesOf(text);
      let written = 0;
      // Opened to add, every write goes to the end of the file. Counted as
      // they go: a disk that fills up takes the start of a line.
      while (written < bytes.length) {
        const took = writeSync(fd, bytes, written);
        written += took;
        size += took;
      }
    },
    read: (offset, length) => {
      const buffer = Buffer.alloc(length);
      let got = 0;
      while (got < length) {
        const n = readSync(fd, buffer, got, length - got, offset + got);
        if (n === 0) break;
        got += n;
      }
      return buffer.subarray(0, got);
    },
    close: () => closeSync(fd),
    ...(draws
      ? {
          maskingKey: () => draws.keyOf(filePath),
          addresses: () => draws.addressesOf(filePath),
        }
      : {}),
    key: nodeJournalKey(filePath, options),
  };
}

/** A journal file held in memory: `text()` is what it holds. */
export function memoryRunFile(initial = ''): RunFile & { text(): string } {
  let bytes = Buffer.from(initial, 'utf8');
  let size = bytes.length;
  let key: string | undefined;
  const addresses = addressesInMemory();
  return {
    size: () => size,
    append: (text) => {
      const added = bytesOf(text);
      if (size + added.length > bytes.length) {
        const grown = Buffer.alloc(Math.max(size + added.length, bytes.length * 2, 1024));
        bytes.copy(grown, 0, 0, size);
        bytes = grown;
      }
      added.copy(bytes, size);
      size += added.length;
    },
    read: (offset, length) => Buffer.from(bytes.subarray(offset, Math.min(size, offset + length))),
    close: () => {},
    maskingKey: () => (key ??= randomBytes(32).toString('hex')),
    addresses: () => addresses,
    key: memoryJournalKey(),
    text: () => bytes.subarray(0, size).toString('utf8'),
  };
}

/** What a source id maps onto: a record the run created, one the target held, or one an upsert wrote over. */
export type RemapKind = 'created' | 'existing' | 'updated';

/** A source id the store maps, as it last registered it. */
export interface StoredMapping {
  kind: RemapKind;
  sourceId: string;
  targetId: string;
  /** The object it was registered with; none for a mapping registered without one. */
  objectApiName?: string;
  /** Whether an earlier part of the run registered it: in the target before this part, none of its own. */
  earlier: boolean;
}

/** The rows a read counted as failed: how many, and the codes the target refused them with. */
export interface RowsLost {
  rows: number;
  codes: string[];
}

/** The rows lost a checkpoint line names, or nothing when it does not read as such. */
function rowsLostOf(value: unknown): RowsLost | undefined {
  const { rows, codes } = (value ?? {}) as Record<string, unknown>;
  if (typeof rows !== 'number' || !Number.isInteger(rows) || rows <= 0) return undefined;
  const named = Array.isArray(codes) ? codes : [];
  return {
    rows,
    codes: named.filter((code) => /^[A-Z][A-Z0-9_]*$/.test(String(code))).map(String),
  };
}

/** Where the read of an object read page by page stood once a page was written. */
export interface StoredCheckpoint {
  lastId: string;
  read: number;
  /** Of the rows read, those every part up to there counted as failed; absent for none. */
  lost?: RowsLost;
  /** Set once the object was read to its end. */
  done?: true;
}

/**
 * The key a checkpoint is kept under in {@link ForgeRunStore.checkpoints}:
 * the object's name, or, for a second read of the object the run makes after
 * its turn — the emails on a case, read again once the tasks they name are
 * written — the object's name and that read's, `EmailMessage/afterTask`. Each
 * read resumes after its own last id: the second read of an object stops
 * where the first one never was. An API name holds no `/`, so no key of a
 * pass is one of an object.
 */
export function checkpointKey(objectApiName: string, pass?: string): string {
  return pass === undefined ? objectApiName : `${objectApiName}/${pass}`;
}

/** The name of a pass, as a checkpoint line carries it: letters and digits. */
const PASS_NAME = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * The plan of a sample of the whole org a run writes, as its journal names
 * it: the folder it is kept in, beside the journal, and the SHA-256 of its
 * ids. A part that takes the run up writes that plan and no other.
 */
export interface StoredSamplePlan {
  dir: string;
  sha256: string;
}

/** The SHA-256 of a plan's ids, as its manifest writes it. */
const PLAN_SHA = /^[0-9a-f]{64}$/;

/**
 * The roots of a clone from the records a query chose, as its journal names
 * them before its first write: their object, their ids, the SHA-256 of them,
 * when they were read, and the query that chose them. A part that takes the
 * run up writes these roots, and reads no query again.
 */
export interface StoredRoots {
  objectApiName: string;
  ids: string[];
  sha256: string;
  readAt: string;
  query?: { where?: string; orderBy?: string; limit?: number };
}

/** A record id, as a line of roots names one. */
const ROOT_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** The rows a line `{"due":…}` of a journal names (`ForgeRunStore.owesRows`), or undefined when it does not read. */
export function rowsOwedOf(line: object): ForgeRowsLeft | undefined {
  const due = (line as { due?: unknown }).due;
  if (typeof due !== 'object' || due === null) return undefined;
  const { object, ids } = due as Record<string, unknown>;
  if (typeof object !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(object)) return undefined;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && ROOT_ID.test(id))) {
    return undefined;
  }
  return { objectApiName: object, sourceIds: ids as string[] };
}

/** The roots a line names, or nothing when it does not read as roots. */
export function storedRootsOf(value: unknown): StoredRoots | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { objectApiName, ids, sha256, readAt, query } = value as Record<string, unknown>;
  if (typeof objectApiName !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(objectApiName)) {
    return undefined;
  }
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && ROOT_ID.test(id))) {
    return undefined;
  }
  if (typeof sha256 !== 'string' || !PLAN_SHA.test(sha256)) return undefined;
  if (typeof readAt !== 'string' || !Number.isFinite(Date.parse(readAt))) return undefined;
  let kept: StoredRoots['query'];
  if (typeof query === 'object' && query !== null) {
    const { where, orderBy, limit } = query as Record<string, unknown>;
    kept = {
      ...(typeof where === 'string' ? { where } : {}),
      ...(typeof orderBy === 'string' ? { orderBy } : {}),
      ...(typeof limit === 'number' && Number.isInteger(limit) ? { limit } : {}),
    };
  }
  return {
    objectApiName,
    ids: ids as string[],
    sha256,
    readAt,
    ...(kept ? { query: kept } : {}),
  };
}

/** A lookup owed to the second pass, as the store gives it back. */
export interface StoredOwedLookup {
  update: PendingFkUpdate;
  /**
   * Owed to a row the run this one retries wrote: patched once its record is
   * written, dropped unsaid when it is not — the run retried said it.
   */
  toRowWrittenBefore: boolean;
}

/** A status owed to a record written as a draft. */
export interface StoredStatus {
  objectApiName: string;
  id: string;
  status: string;
}

/**
 * How the target holds a record owed a status: a draft; past Draft, the
 * status it had never taken from it; or either, a call that would have
 * changed it never having had its answer.
 */
export type HeldAs = 'draft' | 'past' | 'unknown';

/** Per object, the records of this part: created, linked to, written over. */
export interface StoredCounts {
  objectApiName: string;
  created: number;
  linked: number;
  updated?: number;
}

/** The kind codes of the index. */
const CREATED = 1;
const EXISTING = 2;
const UPDATED = 3;
/** A source id read and not mapped: what tells a lookup at a record outside the clone. */
const READ = 4;

const KIND_CODE: Readonly<Record<RemapKind, number>> = {
  created: CREATED,
  existing: EXISTING,
  updated: UPDATED,
};
const KIND_OF_CODE: Readonly<Record<number, RemapKind>> = {
  [CREATED]: 'created',
  [EXISTING]: 'existing',
  [UPDATED]: 'updated',
};
const LINE_TAG: Readonly<Record<number, string>> = {
  [CREATED]: 'c',
  [EXISTING]: 'e',
  [UPDATED]: 'u',
  [READ]: 'i',
};
const CODE_OF_TAG: Readonly<Record<string, number>> = {
  c: CREATED,
  e: EXISTING,
  u: UPDATED,
  i: READ,
};

/** The tag of a line that says an insert call is about to go: see `ForgeRunStore.sent`. */
export const SENT_TAG = 'x';
/** The tag of a line that says an insert call's answer is counted: see `ForgeRunStore.answered`. */
export const ANSWERED_TAG = 'a';
/**
 * The tag of a line that says of a call of feed items which posts the platform
 * writes too its rows hold: see `ForgeRunStore.sent`. A version that does not
 * know it skips the line.
 */
export const FEED_CALL_TAG = 'f';
/** The tag of a line that names the Bulk API job a call went as: see `ForgeRunStore.jobOpened`. */
export const JOB_TAG = 'j';
/** The tag of a line that says when such a job ended: see {@link jobEndedLine}. */
export const JOB_ENDED_TAG = 'd';
/**
 * The tag of a line that names records a Bulk API job wrote that no row was
 * matched to: see `ForgeRunStore.createdUnattributed`. Not `u`, which an
 * update's mapping holds.
 */
export const UNATTRIBUTED_TAG = 'n';
/**
 * The tag of a mark that says the record a source id is linked to is one the
 * platform wrote with a record the run created, and deletes with it: see
 * `ForgeRunStore.withTheirRecord`.
 */
export const WITH_THEIR_RECORD_TAG = 't';
/**
 * The tag of a line that names the fields an update fills of a relation the
 * target held before the run: see `ForgeRunStore.filled`. A word: every
 * letter is the tag of another line.
 */
export const FILLED_TAG = 'filled';
/**
 * The tag of a line that names, of such a relation, the fields the target
 * refused of the update: see `ForgeRunStore.notFilled`. A version that does
 * not know it skips the line.
 */
export const REFUSED_TAG = 'refused';
/**
 * The tag of a line that says when the target dated the updates of relations
 * it took without a field it refused: see `ForgeRunStore.givenShort`.
 */
export const GIVEN_SHORT_TAG = 'short';
/**
 * The tag of a line that counts, of an object, rows a part linked to what the
 * platform wrote itself with a record the run created: see
 * `ForgeRunStore.writtenByThePlatform`.
 */
export const BY_THE_PLATFORM_TAG = 'b';
/**
 * The tag of a mark on a row the journal names and may stop at: what the row
 * owes goes after its own line, and a disk that filled up between the two, or
 * a process killed there, left the row owing nothing. Its lookups are owed
 * beside the mark (`reconcileInFlight`), and its status as one of a row found
 * after the stop: see `ForgeRunStore.wasFoundAfterStop`. A version that does
 * not know it skips the line.
 */
export const CUT_OFF_TAG = 'z';
/** The tag of a mark that says how the target holds a record owed a status: see {@link HeldAs}. */
export const HELD_AS_TAG = 'k';
/** The tag of a line that names a row that did not go in, under a record owed a status: see `ForgeRunStore.rowNotIn`. */
export const NOT_IN_TAG = 'r';
/** The tag of a line of an article's publication, sent or refused: see `ForgeRunStore.publishing`. */
export const PUBLISHING_TAG = 'v';
/**
 * What ends the line of a record a call under way when the run stopped had
 * created, found in the target since, whose call never said what its rows
 * went in without — a journal of 1.61: see `ForgeRunStore.owesUntold`.
 */
export const FOUND_AFTER_STOP = 'found';
/**
 * What ends the line of such a record when its call said what each row went
 * in without (`ForgeRunStore.sent`): the lookups it owes are in the journal
 * beside it, as the call's answer would have left them, and nothing else is.
 */
export const FOUND_OWING_KEPT = 'found-owed';

/**
 * A lookup a row goes in without, its record not in the target yet: what the
 * second pass fills in once it is (`NullifiedFk`), kept with the call that
 * sends the row.
 */
export interface OwedAtInsert {
  /** The field, as the target names it. */
  field: string;
  /** The source id of the record it names. */
  sourceRefId: string;
  /** Set when only an insert sets it: the second pass says it is left empty. */
  insertOnly?: true;
}

/**
 * The line that says when the Bulk API job the call `callId` went as ended,
 * as the org dated it (`orgAt`) and on this machine's clock (`at`): written
 * by a reconciliation that read the job back once its sender had stopped
 * (`reconcileInFlight`). Such a job writes its rows after the journal's last
 * line, and a removal reads a record of the run modified after the run's end
 * as changed since it: live, a removal kept all 2 520 cases a job wrote after
 * its run was killed (`keptChanged`), and the 20 accounts they hung from. The
 * part that sent the call ends no earlier than this (`writeBoundsAt`, and the
 * command line's parts).
 */
export function jobEndedLine(callId: string, jobId: string, orgAt: string, at: string): string {
  return JSON.stringify([JOB_ENDED_TAG, callId, jobId, orgAt, at]);
}

/**
 * When a line written by {@link jobEndedLine} says its job ended, as the org
 * dated it and on this machine's clock; nothing for any other line, or one
 * whose dates do not read.
 */
export function jobEndedTimesOf(text: string): { orgAt: string; at: string } | undefined {
  if (!text.startsWith(`["${JOB_ENDED_TAG}"`)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value)) return undefined;
  const [, , , orgAt, at] = value as unknown[];
  if (typeof orgAt !== 'string' || !Number.isFinite(Date.parse(orgAt))) return undefined;
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return undefined;
  return { orgAt, at };
}

/** A line of the publication of an article version: see {@link publicationOf}. */
export interface PublicationLine {
  objectApiName: string;
  id: string;
  /** When it went, on this machine's clock; absent of the line that says the org refused it. */
  at?: string;
}

/**
 * What a line written by `ForgeRunStore.publishing` or `notPublished` says;
 * nothing for any other line, or one that does not read.
 */
export function publicationOf(text: string): PublicationLine | undefined {
  if (!text.startsWith(`["${PUBLISHING_TAG}"`)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value)) return undefined;
  const [, objectApiName, id, at] = value as unknown[];
  if (typeof objectApiName !== 'string' || typeof id !== 'string') return undefined;
  if (at === undefined) return { objectApiName, id };
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return undefined;
  return { objectApiName, id, at };
}

/**
 * The line that owes `update` to the second pass, as the store writes it
 * (`ForgeRunStore.owe`), and as a reconciliation writes it for a row it
 * found (`reconcileInFlight`).
 */
export function owedLine(update: PendingFkUpdate, toRowWrittenBefore = false): string {
  return JSON.stringify([
    toRowWrittenBefore ? 'w' : 'o',
    update.objectApiName,
    update.newId,
    update.sourceId ?? '',
    update.fieldName,
    update.sourceRefId,
    update.insertOnly ? 1 : 0,
    ...(update.found === undefined ? [] : [update.found]),
  ]);
}

/** The lookup a line of {@link owedLine} owes, by its fields; undefined for one cut short. */
function owedOf(value: readonly unknown[] | undefined): PendingFkUpdate | undefined {
  if (!value || value.length < 7) return undefined;
  const [, objectApiName, newId, sourceId, fieldName, sourceRefId, insertOnly, found] = value;
  return {
    objectApiName: String(objectApiName),
    newId: String(newId),
    sourceId: sourceId ? String(sourceId) : undefined,
    fieldName: String(fieldName),
    sourceRefId: String(sourceRefId),
    ...(insertOnly === 1 ? { insertOnly: true as const } : {}),
    ...(typeof found === 'string' || found === null ? { found } : {}),
  };
}

/** Lines held before they are written, past which they are written at once. */
const FLUSH_BYTES = 1024 * 1024;
/** Bytes read at once when the journal is gone through from its start. */
const SCAN_BYTES = 1024 * 1024;
/** Records the cache holds: a few pages of rows and what they name. */
const CACHE_SIZE = 20_000;
/** Ids a line of `ForgeRunStore.owesRows` holds. */
const ROWS_OWED_A_LINE = 1_000;
/** Ids read held before they are kept: see `noteRead`. */
const READS_HELD = 20_000;
/** Fullness of the index past which it doubles. */
const INDEX_LOAD = 0.6;
/** Samples kept per object of the statuses owed, for a run that stops before giving them. */
const STATUS_SAMPLES = 3;

/** First 32-bit hash of an id (FNV-1a). */
export function hashA(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Second 32-bit hash of an id, independent of the first. */
export function hashB(id: string): number {
  let h = 0x9747b28c;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 0x5bd1e995);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

/** What the cache holds of a source id: its line, and what the line says. */
interface CachedRecord {
  /** Offset of its latest line in the journal. */
  at: number;
  code: number;
  targetId: string;
  objectApiName: string;
}

/**
 * The index of the source ids of a journal: per id, the offset and length of
 * its latest line and the kind of record it holds, under two hashes of the id.
 * No id is kept: one whose hashes match is read back from its line.
 */
export class SourceIdIndex {
  private capacity = 1024;
  private used = 0;
  private h1 = new Uint32Array(this.capacity);
  private h2 = new Uint32Array(this.capacity);
  /** Offset of the line, plus one; 0 for a free slot. */
  private at = new Float64Array(this.capacity);
  private len = new Uint16Array(this.capacity);
  private code = new Uint8Array(this.capacity);

  constructor(private readonly keyAt: (offset: number, length: number) => string) {}

  get size(): number {
    return this.used;
  }

  /** Slots the index holds: a slot `find` gives is below it, and stays the key's until the index grows. */
  get slots(): number {
    return this.capacity;
  }

  /** The slot of `id`, or the bitwise complement of the free slot it would take. */
  find(id: string, a: number, b: number, cachedAt?: number): number {
    const mask = this.capacity - 1;
    let slot = b & mask;
    for (;;) {
      const at = this.at[slot];
      if (at === 0) return ~slot;
      if (
        this.h1[slot] === a &&
        this.h2[slot] === b &&
        (cachedAt === at - 1 || this.keyAt(at - 1, this.len[slot]) === id)
      ) {
        return slot;
      }
      slot = (slot + 1) & mask;
    }
  }

  offsetOf(slot: number): number {
    return this.at[slot] - 1;
  }

  lengthOf(slot: number): number {
    return this.len[slot];
  }

  codeOf(slot: number): number {
    return this.code[slot];
  }

  /** Point `slot` — found, or the complement of a free one — at a line. */
  put(found: number, a: number, b: number, offset: number, length: number, code: number): void {
    let slot = found;
    if (found < 0) {
      if (this.used + 1 > this.capacity * INDEX_LOAD) {
        this.grow();
        slot = this.freeSlotFor(b);
      } else {
        slot = ~found;
      }
      this.used++;
      this.h1[slot] = a;
      this.h2[slot] = b;
    }
    this.at[slot] = offset + 1;
    this.len[slot] = length;
    this.code[slot] = code;
  }

  /** The first free slot from where `b` starts its probe: for an id known not to be there. */
  private freeSlotFor(b: number): number {
    const mask = this.capacity - 1;
    let slot = b & mask;
    while (this.at[slot] !== 0) slot = (slot + 1) & mask;
    return slot;
  }

  private grow(): void {
    const { h1, h2, at, len, code } = this;
    this.capacity *= 2;
    this.h1 = new Uint32Array(this.capacity);
    this.h2 = new Uint32Array(this.capacity);
    this.at = new Float64Array(this.capacity);
    this.len = new Uint16Array(this.capacity);
    this.code = new Uint8Array(this.capacity);
    for (let i = 0; i < at.length; i++) {
      if (at[i] === 0) continue;
      const slot = this.freeSlotFor(h2[i]);
      this.h1[slot] = h1[i];
      this.h2[slot] = h2[i];
      this.at[slot] = at[i];
      this.len[slot] = len[i];
      this.code[slot] = code[i];
    }
  }
}

/**
 * What the line of a status owed no more says after the record, when the run
 * never took it: the target refused the draft (`ForgeRunStore.keptStatus`).
 */
export const STATUS_KEPT = 'kept';

/** What the line of a lookup owed no more says after the field, when someone set it and the run did not. */
export const LEFT_AS_SET = 'theirs';

/**
 * The key a mark line is found by (see `ForgeRunStore.patched`,
 * `ForgeRunStore.gaveStatus` and `ForgeRunStore.noteHeldAs`): a lookup filled
 * in, or left as someone set it, by its record and field; a status given back,
 * and how the target holds a record owed one, by its record. Empty for a line
 * that is no mark.
 */
function markKeyOf(value: readonly unknown[] | undefined): string {
  if (!value) return '';
  if (value[0] === 'p' && value.length >= 3) return filledKey(String(value[1]), String(value[2]));
  if (value[0] === 'g' && value.length >= 3) return givenKey(String(value[2]));
  if (value[0] === HELD_AS_TAG && value.length >= 4) return heldAsKey(String(value[2]));
  if (value[0] === WITH_THEIR_RECORD_TAG && value.length >= 2) {
    return withTheirRecordKey(String(value[1]));
  }
  return '';
}

/** The key of the mark of a record written with one the run created. */
function withTheirRecordKey(sourceId: string): string {
  return `t\u0000${sourceId}`;
}

/** The key of the mark of a lookup filled in. */
function filledKey(recordId: string, fieldName: string): string {
  return `p\u0000${recordId}\u0000${fieldName}`;
}

/** The key of the mark of a status given back. */
function givenKey(recordId: string): string {
  return `g\u0000${recordId}`;
}

/** The key of the mark of how the target holds a record owed a status. */
function heldAsKey(recordId: string): string {
  return `${HELD_AS_TAG}\u0000${recordId}`;
}

/** What {@link HeldAs} is kept as beside its mark: its place here. */
const HELD_AS: readonly HeldAs[] = ['draft', 'past', 'unknown'];

/**
 * Whether the journal ends part way through a line, as a disk that filled up
 * or a process killed leaves it: what is added next goes on a line of its own.
 */
export function cutPartWay(file: RunFile): boolean {
  const size = file.size();
  return size > 0 && file.read(size - 1, 1)[0] !== 10;
}

/** A line of the journal, with where it starts. */
export interface JournalLine {
  offset: number;
  length: number;
  text: string;
}

/** Every line of a journal file, from its start, read a chunk at a time, each with where it starts. */
export function* journalLines(file: RunFile): Generator<JournalLine> {
  const end = file.size();
  let offset = 0;
  let rest: Buffer = Buffer.alloc(0);
  let restAt = 0;
  while (offset < end) {
    const chunk = file.read(offset, Math.min(SCAN_BYTES, end - offset));
    if (chunk.length === 0) break;
    offset += chunk.length;
    const bytes: Buffer = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
    let start = 0;
    for (;;) {
      const newline = bytes.indexOf(10, start);
      if (newline < 0) break;
      if (newline > start) {
        yield {
          offset: restAt + start,
          length: newline - start,
          text: bytes.toString('utf8', start, newline),
        };
      }
      start = newline + 1;
    }
    rest = bytes.subarray(start);
    restAt += start;
  }
}

/**
 * The store of a run's journal. Opened on a journal that holds lines already
 * — the head the handler or the command wrote, and the parts of a run it
 * resumes — it reads them once to build its index; `beginPart` starts the
 * part the run writes.
 */
export class ForgeRunStore {
  private readonly index: SourceIdIndex;
  private readonly cache = new Map<string, CachedRecord>();
  private pending: string[] = [];
  private pendingBytes = 0;
  private flushQueued = false;
  /** Offset where the part under way starts: a line before it is an earlier part's. */
  private partStart = Number.POSITIVE_INFINITY;
  private parts = 0;
  /** When the first part began, by the clock of the machine it ran on. */
  firstBegan?: string;
  /** Source ids mapped, in every part. */
  private mappedCount = 0;
  /** Per object, this part's records. */
  private readonly counts = new Map<string, { created: number; linked: number; updated: number }>();
  /** Per object, the records earlier parts mapped with it. */
  private readonly earlierByObject = new Map<string, number>();
  /** Whether earlier parts were handed records of a run they retried, which a journal names no object of. */
  handedRecordsOver = false;
  /** Per object, those of them mapped after the object's last checkpoint. */
  private readonly earlierPastCheckpoint = new Map<string, number>();
  private readonly checkpointsByObject = new Map<string, StoredCheckpoint>();
  private owedCount = 0;
  private readonly statuses = new Map<string, { count: number; samples: StoredStatus[] }>();
  /** Per object, the statuses given back, in every part. */
  private readonly given = new Map<string, number>();
  /** Whether a part said how the target holds a record owed a status: see {@link noteHeldAs}. */
  private heldAsNoted = false;
  /** Whether a part named a row that did not go in: see {@link rowNotIn}. */
  private notInNoted = false;
  /**
   * The marks of what the run did once and must not do again when a part
   * takes it up — the lookups filled in, the statuses given back — under two
   * hashes of their key, each read back from its line when they match: a few
   * bytes a mark, and no id.
   */
  private readonly marks: SourceIdIndex;
  /**
   * The records the run created, in every part, by the first fifteen
   * characters of their id: an index over the lines of their registration,
   * as the source ids' is, read back when they match — no id held. What
   * tells a row the target refused as a copy of a record the run had just
   * written from one linked to a record the target held before the run
   * (`createdTarget`). Measured on a million records created: 2²¹ slots,
   * 38 MB, as much as the index of their source ids; a set of their ids took
   * 89 MB.
   */
  private readonly createdTargets: SourceIdIndex;
  /**
   * The records a Bulk API job of the run wrote that no row was matched to
   * (`createdUnattributed`), by the same key: a few, those of the rows of a
   * job its results did not name.
   */
  private readonly createdUnattributedKeys = new Set<string>();
  /** Of those, the ones a job of this part wrote, by object: see {@link unattributed}. */
  private readonly unattributedHere = new Map<string, string[]>();
  private readsHeld: string[] = [];
  /** The records this part marked as written with one the run created: see {@link withTheirRecord}. */
  private withTheirRecordMarked = 0;
  /** The objects earlier parts created records of: what a part taking the run up reads as it begins. */
  readonly createdBefore = new Set<string>();
  /** Insert calls this store kept the sending of: what numbers the next one. */
  private callsSent = 0;
  /**
   * The source ids of the rows a call under way when the run stopped had
   * written, found in the target since (`reconcileInFlight`): a few hundred
   * at most, the rows of the calls a run had under way.
   */
  private readonly foundAfterStop = new Set<string>();
  /** Of those, the rows whose call never said what they went in without: see `owesUntold`. */
  private readonly foundOwingUntold = new Set<string>();
  /** The lookups {@link namesAnother} was told of. */
  private readonly namingAnother = new Set<string>();
  /** The plan of the sample the run writes, the last the journal named. */
  private plan?: StoredSamplePlan;
  private rootsNamed?: StoredRoots;
  /** By object, the rows earlier parts were to write: see {@link owesRows}. */
  private readonly rowsOwed = new Map<string, string[]>();

  private readonly file: HeldRunFile;
  private toldRefused?: (why: string) => void;
  /** What {@link unkept} names once the file is let go. */
  private unkeptAtEnd?: StoredMapping[];

  private constructor(file: RunFile) {
    this.file = new HeldRunFile(file, (why) => this.toldRefused?.(why));
    this.index = new SourceIdIndex((offset, length) => this.idOfLine(offset, length));
    this.marks = new SourceIdIndex((offset, length) =>
      markKeyOf(parseLine(this.lineAt(offset, length))),
    );
    this.createdTargets = new SourceIdIndex((offset, length) => {
      const value = parseLine(this.lineAt(offset, length));
      return value ? recordKeyOf(String(value[2] ?? '')) : '';
    });
  }

  /** The store of the journal `file`, its lines read once. */
  static open(file: RunFile): ForgeRunStore {
    const store = new ForgeRunStore(file);
    store.readWhatIsThere();
    return store;
  }

  /**
   * Tell `told` as the disk first refuses a line of the journal, whichever it
   * is: the run stops there, its next call named by no line. Thrown from the
   * write of the lines held, which no call waits for, it ended the process of
   * a command line, and what the run had created went unsaid.
   */
  onRefused(told: (why: string) => void): void {
    this.toldRefused = told;
    if (this.file.refused !== undefined) told(this.file.refused);
  }

  /** Why lines of the journal are not on the disk; undefined when they all are. */
  get unwritten(): string | undefined {
    return this.file.unwritten ? this.file.refused : undefined;
  }

  /**
   * The source ids mapped by a line the disk did not take whole: what the run
   * knows it wrote and its journal does not name, which its summary has to.
   * None while the disk takes every line, nor once it took them as the file
   * was let go.
   */
  unkept(): StoredMapping[] {
    if (this.unkeptAtEnd) return this.unkeptAtEnd;
    this.flush();
    return this.unwritten === undefined ? [] : [...this.mappings(this.file.onDisk)];
  }

  /** Write every line held, before what they name goes: refused, it must not. */
  private keep(): void {
    this.flush();
    if (this.file.refused !== undefined) throw new ForgeJournalRefusedError(this.file.refused);
  }

  /** Parts the journal held when it was opened, and the one under way once begun. */
  get partCount(): number {
    return this.parts;
  }

  /** Whether an earlier part wrote to this journal: the run under way resumes it. */
  get resumes(): boolean {
    return this.checkpointsByObject.size > 0 || this.earlierByObject.size > 0 || this.owedCount > 0;
  }

  /** Source ids earlier parts mapped. */
  get earlierMapped(): number {
    return this.partStart === Number.POSITIVE_INFINITY ? this.mappedCount : this.mappedBeforePart;
  }

  private mappedBeforePart = 0;
  /** What keeps the target's clock beside this machine's as the part writes: see {@link orgClock}. */
  private clock?: JournalClock;

  /** Start the part the run writes: what was there before is an earlier part's. */
  beginPart(startedAt: Date): void {
    this.flush();
    this.mappedBeforePart = this.mappedCount;
    this.withTheirRecordMarked = 0;
    if (cutPartWay(this.file)) this.write('');
    this.partStart = this.file.size() + this.pendingBytes;
    this.write({ part: { n: this.parts, startedAt: startedAt.toISOString() } });
    this.firstBegan ??= startedAt.toISOString();
    this.parts++;
    this.keep();
  }

  /**
   * Tell how the target's clock is read: now, as the part begins, again as it
   * goes on, and as it ends (`JournalClock`). Without it, none is kept.
   */
  orgClock(read: ReadClock | undefined): void {
    this.clock = read && new JournalClock(read, (line) => void this.write(line));
    this.clock?.began();
  }

  /** Where the run's calls are noted while they are out: see {@link noteCalls}. */
  callsOut?: CallsOut;
  /** By the id of each insert call the run waits on, its note: see {@link noteCalls}. */
  private readonly noted = new Map<string, CallNoted>();
  /** By the id of each call no answer closed, its line as one more send of it dates it: see {@link through}. */
  private readonly lineOf = new Map<string, (at: Date) => string>();

  /** Note each call of the run while it is out, in `callsOut`: a rewind of the org waits for it. */
  noteCalls(callsOut: CallsOut): void {
    this.callsOut = callsOut;
  }

  /** How far the target's clock stood ahead of this machine's as the part began, where it was read. */
  async clockAhead(): Promise<number | undefined> {
    return this.clock?.aheadAtFirst();
  }

  /** The part ended: wait for what the target says of its clock, a few seconds at most. */
  async settleClock(): Promise<void> {
    await this.clock?.ended();
  }

  /* ---- the plan of a sample ---- */

  /**
   * Name the plan of the sample of the whole org the run writes, before its
   * first write, written at once: a part that takes the run up reads that
   * plan, held to its SHA-256, and refuses to go on without it.
   */
  nameSamplePlan(plan: StoredSamplePlan): void {
    if (!PLAN_SHA.test(plan.sha256)) throw new Error('Not the SHA-256 of a plan.');
    this.write({ sample: { dir: plan.dir, sha256: plan.sha256 } });
    this.plan = { dir: plan.dir, sha256: plan.sha256 };
    this.keep();
  }

  /** The plan of a sample the journal names, in any part; none for a run that copies every record. */
  get samplePlan(): StoredSamplePlan | undefined {
    return this.plan ? { ...this.plan } : undefined;
  }

  /* ---- the roots of a clone from records ---- */

  /**
   * Name the roots of a clone from the records a query chose, before its
   * first write, written at once: a part that takes the run up writes these
   * and reads no query again (`ROOTS_PLAN_GONE` when none is named).
   */
  nameRoots(roots: StoredRoots): void {
    const read = storedRootsOf(roots);
    if (!read) throw new Error('Not the roots of a clone from records.');
    this.write({ roots: read });
    this.rootsNamed = read;
    this.keep();
  }

  /** The roots the journal names, the last named, in any part; none for any other run. */
  get roots(): StoredRoots | undefined {
    return this.rootsNamed ? { ...this.rootsNamed, ids: [...this.rootsNamed.ids] } : undefined;
  }

  /**
   * Keep which rows of `objectApiName` the part is about to write, by source
   * id, once its gate let them through: a part that takes the run up reads
   * its records anew, and says by them which the source no longer holds.
   */
  owesRows(objectApiName: string, sourceIds: readonly string[]): void {
    for (let at = 0; at < sourceIds.length; at += ROWS_OWED_A_LINE) {
      this.write({
        due: { object: objectApiName, ids: sourceIds.slice(at, at + ROWS_OWED_A_LINE) },
      });
    }
    this.keep();
  }

  /** The rows earlier parts were to write, those written since among them; none of a journal kept before 1.96.0. */
  rowsOwedBefore(): ForgeRowsLeft[] {
    return [...this.rowsOwed].map(([objectApiName, sourceIds]) => ({ objectApiName, sourceIds }));
  }

  /* ---- what the run wrote: source id to target id ---- */

  /** Register what `sourceId` maps onto, as the latest word on it. */
  setMapping(kind: RemapKind, sourceId: string, targetId: string, objectApiName?: string): void {
    const code = KIND_CODE[kind];
    const a = hashA(sourceId);
    const b = hashB(sourceId);
    const cached = this.cache.get(sourceId);
    const found = this.index.find(sourceId, a, b, cached?.at);
    const wasMapped = found >= 0 && this.index.codeOf(found) !== READ;
    if (wasMapped) this.uncount(sourceId, found, cached);
    const line = JSON.stringify([LINE_TAG[code], sourceId, targetId, objectApiName ?? '']);
    const offset = this.write(line);
    this.index.put(found, a, b, offset, Buffer.byteLength(line), code);
    if (code === CREATED) this.indexCreated(targetId, offset, Buffer.byteLength(line));
    if (!wasMapped) this.mappedCount++;
    if (objectApiName) {
      const counts = this.countsOf(objectApiName);
      if (code === CREATED) counts.created++;
      else if (code === EXISTING) counts.linked++;
      else counts.updated++;
    }
    this.remember(sourceId, { at: offset, code, targetId, objectApiName: objectApiName ?? '' });
  }

  /** Take off this part's counts the record `sourceId` held before it is registered again. */
  private uncount(sourceId: string, slot: number, cached: CachedRecord | undefined): void {
    const at = this.index.offsetOf(slot);
    if (at < this.partStart) return;
    const code = this.index.codeOf(slot);
    const record = cached?.at === at ? cached : this.recordAt(sourceId, slot);
    const counts = record?.objectApiName ? this.counts.get(record.objectApiName) : undefined;
    if (!counts) return;
    if (code === CREATED) counts.created--;
    else if (code === EXISTING) counts.linked--;
    else counts.updated--;
  }

  private countsOf(objectApiName: string): { created: number; linked: number; updated: number } {
    let counts = this.counts.get(objectApiName);
    if (!counts) {
      counts = { created: 0, linked: 0, updated: 0 };
      this.counts.set(objectApiName, counts);
    }
    return counts;
  }

  /** What `sourceId` maps onto, in any part; none when it maps onto nothing. */
  mapping(sourceId: string): StoredMapping | undefined {
    const record = this.lookUp(sourceId);
    if (!record || record.code === READ) return undefined;
    return {
      kind: KIND_OF_CODE[record.code],
      sourceId,
      targetId: record.targetId,
      ...(record.objectApiName ? { objectApiName: record.objectApiName } : {}),
      earlier: record.at < this.partStart,
    };
  }

  /**
   * Whether `targetId` is a record the run created, in any part: a row's,
   * whose latest word is still that it was created, or one a Bulk API job of
   * the run wrote under no row. A row the target refused as a copy of such a
   * record is linked to the run's own, not to one the target held.
   */
  createdTarget(targetId: string): boolean {
    return (
      this.createdUnattributedKeys.has(recordKeyOf(targetId)) ||
      this.creationOf(targetId) !== undefined
    );
  }

  /** The object of the row a part before this one created `targetId` for; undefined for any other record. */
  createdEarlier(targetId: string): string | undefined {
    const created = this.creationOf(targetId);
    if (!created || created.offset >= this.partStart) return undefined;
    return created.objectApiName;
  }

  /** The line that created `targetId` for a row, while that row's latest word is still so. */
  private creationOf(targetId: string): { offset: number; objectApiName: string } | undefined {
    if (this.createdTargets.size === 0) return undefined;
    const key = recordKeyOf(targetId);
    const slot = this.createdTargets.find(key, hashA(key), hashB(key));
    if (slot < 0) return undefined;
    const offset = this.createdTargets.offsetOf(slot);
    const value = parseLine(this.lineAt(offset, this.createdTargets.lengthOf(slot)));
    if (!value) return undefined;
    const sourceId = String(value[1]);
    const latest = this.index.find(sourceId, hashA(sourceId), hashB(sourceId));
    const still =
      latest >= 0 &&
      this.index.offsetOf(latest) === offset &&
      this.index.codeOf(latest) === CREATED;
    return still ? { offset, objectApiName: String(value[3] ?? '') } : undefined;
  }

  /** Index the line at `offset` as the one that created `targetId`. */
  private indexCreated(targetId: string, offset: number, length: number): void {
    const key = recordKeyOf(targetId);
    if (!key) return;
    const a = hashA(key);
    const b = hashB(key);
    this.createdTargets.put(this.createdTargets.find(key, a, b), a, b, offset, length, CREATED);
  }

  /** The target id `sourceId` maps onto, in any part. */
  targetOf(sourceId: string): string | undefined {
    const record = this.lookUp(sourceId);
    return record && record.code !== READ ? record.targetId : undefined;
  }

  /** Source ids mapped, in every part. */
  get mappedSize(): number {
    return this.mappedCount;
  }

  /** Per object, the records this part created, linked to and wrote over. */
  countsByObject(): StoredCounts[] {
    const out: StoredCounts[] = [];
    for (const [objectApiName, { created, linked, updated }] of this.counts) {
      if (created + linked + updated === 0) continue;
      out.push(
        updated > 0
          ? { objectApiName, created, linked, updated }
          : { objectApiName, created, linked },
      );
    }
    return out;
  }

  /**
   * Of the rows this part linked to a record, those linked to one the run
   * created itself, in this part or an earlier one — the target refused the
   * row as a copy of a record the run had written, or of one a job of the run
   * wrote under no row — and not marked as written with their record
   * (`withTheirRecord`). Counted as linked to a record the target held, a
   * removal said ten of a run's own accounts would stay. Counted only when
   * this part created the record, a part that took the run up said a row
   * linked to the first part's account was in the target before the run,
   * where its line, asking `createdTarget`, said the run had created it.
   * Read from the journal, and only when the part linked any: three passes
   * over its lines, a few bytes a record held, and no id.
   */
  linkedToCreatedCount(): number {
    let linked = 0;
    for (const counts of this.counts.values()) linked += counts.linked;
    if (linked === 0) return 0;
    const start = this.partStart === Number.POSITIVE_INFINITY ? 0 : this.partStart;
    const targetKeyAt = (offset: number, length: number): string => {
      const value = parseLine(this.lineAt(offset, length));
      return value ? String(value[2]).slice(0, 15) : '';
    };
    /** The code of the latest word, in any part, on the mapping a line holds, when the line is that word and names its object. */
    const latestWord = (line: JournalLine, value: unknown[]): number | undefined => {
      const code = CODE_OF_TAG[String(value[0])];
      if (code === undefined || code === READ || !value[3]) return undefined;
      const sourceId = String(value[1]);
      const slot = this.index.find(sourceId, hashA(sourceId), hashB(sourceId), line.offset);
      return slot >= 0 && this.index.offsetOf(slot) === line.offset ? code : undefined;
    };
    /** The same, of this part's lines alone. */
    const latestCode = (line: JournalLine, value: unknown[]): number | undefined =>
      line.offset < start ? undefined : latestWord(line, value);
    const keyed = (index: SourceIdIndex, key: string, line: JournalLine): void => {
      const a = hashA(key);
      const b = hashB(key);
      index.put(index.find(key, a, b), a, b, line.offset, line.length, 0);
    };
    const has = (index: SourceIdIndex, key: string): boolean =>
      index.size > 0 && index.find(key, hashA(key), hashB(key)) >= 0;

    // The records this part's linked rows name.
    const named = new SourceIdIndex(targetKeyAt);
    for (const line of this.lines()) {
      if (!line.text.startsWith('["')) continue;
      const value = parseLine(line.text);
      if (!value || latestCode(line, value) !== EXISTING) continue;
      if (this.markedWithTheirRecord(String(value[1]))) continue;
      keyed(named, String(value[2]).slice(0, 15), line);
    }
    if (named.size === 0) return 0;
    // Of them, those the run created, in any part: by a row, or by a job
    // under no row.
    const own = new SourceIdIndex(targetKeyAt);
    const jobsOwn = new Set<string>();
    for (const line of this.lines()) {
      if (!line.text.startsWith('["')) continue;
      const value = parseLine(line.text);
      if (!value) continue;
      if (value[0] === UNATTRIBUTED_TAG && Array.isArray(value[2])) {
        for (const id of value[2]) {
          const key = String(id).slice(0, 15);
          if (has(named, key)) jobsOwn.add(key);
        }
        continue;
      }
      if (latestWord(line, value) !== CREATED) continue;
      const key = String(value[2]).slice(0, 15);
      if (has(named, key)) keyed(own, key, line);
    }
    if (own.size === 0 && jobsOwn.size === 0) return 0;
    // The linked rows that name one of those.
    let count = 0;
    for (const line of this.lines()) {
      if (!line.text.startsWith('["')) continue;
      const value = parseLine(line.text);
      if (!value || latestCode(line, value) !== EXISTING) continue;
      if (this.markedWithTheirRecord(String(value[1]))) continue;
      const key = String(value[2]).slice(0, 15);
      if (has(own, key) || jobsOwn.has(key)) count++;
    }
    return count;
  }

  /** Per object, the records earlier parts mapped with it; past its checkpoint, with `pastCheckpoint`. */
  earlierRecordsOf(objectApiName: string, pastCheckpoint = false): number {
    return (
      (pastCheckpoint ? this.earlierPastCheckpoint : this.earlierByObject).get(objectApiName) ?? 0
    );
  }

  /**
   * Every source id mapped, as last registered, in the order of those last
   * registrations: the journal read from its start.
   *
   * @param endingPast - Only those of the lines that end past this offset.
   */
  *mappings(endingPast = 0): Generator<StoredMapping> {
    for (const line of this.lines()) {
      if (line.offset + line.length < endingPast || !line.text.startsWith('["')) continue;
      const value = parseLine(line.text);
      if (!value) continue;
      const code = CODE_OF_TAG[String(value[0])];
      if (code === undefined || code === READ) continue;
      const sourceId = String(value[1]);
      const slot = this.index.find(sourceId, hashA(sourceId), hashB(sourceId), line.offset);
      if (slot < 0 || this.index.offsetOf(slot) !== line.offset) continue;
      const objectApiName = String(value[3] ?? '');
      yield {
        kind: KIND_OF_CODE[code],
        sourceId,
        targetId: String(value[2]),
        ...(objectApiName ? { objectApiName } : {}),
        earlier: line.offset < this.partStart,
      };
    }
  }

  /* ---- the ids read ---- */

  /**
   * Keep that the run read `sourceId`. Held until `settleReads` — at the end
   * of the page — and kept then only when the id maps onto nothing: one the
   * run wrote is told by its mapping.
   */
  noteRead(sourceId: string): void {
    this.readsHeld.push(sourceId);
    if (this.readsHeld.length >= READS_HELD) this.settleReads();
  }

  /** Keep the ids read and held that map onto nothing: see `noteRead`. */
  settleReads(): void {
    const held = this.readsHeld;
    this.readsHeld = [];
    for (const sourceId of held) {
      const a = hashA(sourceId);
      const b = hashB(sourceId);
      const found = this.index.find(sourceId, a, b, this.cache.get(sourceId)?.at);
      if (found >= 0) continue;
      const line = JSON.stringify([LINE_TAG[READ], sourceId]);
      const offset = this.write(line);
      this.index.put(found, a, b, offset, Buffer.byteLength(line), READ);
    }
  }

  /** Whether the run, in any part, read `sourceId` or maps it. */
  wasRead(sourceId: string): boolean {
    if (this.readsHeld.includes(sourceId)) return true;
    const found = this.index.find(
      sourceId,
      hashA(sourceId),
      hashB(sourceId),
      this.cache.get(sourceId)?.at,
    );
    return found >= 0;
  }

  /* ---- where each object's read stood ---- */

  /**
   * Keep where the read of `objectApiName` stands, once a page of it is
   * written: of its read at its turn, or of the pass `pass` that reads it
   * again later (see {@link checkpointKey}). The pass goes on the line as a
   * field of its own, beside the object's name, which the journal's readers
   * hold to an API name.
   */
  checkpoint(objectApiName: string, checkpoint: StoredCheckpoint, pass?: string): void {
    if (pass !== undefined && !PASS_NAME.test(pass)) {
      throw new Error(`Not the name of a pass: ${JSON.stringify(pass.slice(0, 40))}`);
    }
    this.settleReads();
    this.write({
      at: { object: objectApiName, ...(pass !== undefined ? { pass } : {}), ...checkpoint },
    });
    this.checkpointsByObject.set(checkpointKey(objectApiName, pass), { ...checkpoint });
    this.flush();
  }

  /**
   * Where each read stood when the last part stopped: per object, and per
   * pass that reads an object again, under {@link checkpointKey}.
   */
  checkpoints(): Map<string, StoredCheckpoint> {
    return new Map(this.checkpointsByObject);
  }

  /* ---- what is owed to the second pass and to the end ---- */

  /** Owe a lookup to the second pass. */
  owe(update: PendingFkUpdate, toRowWrittenBefore = false): void {
    this.owedCount++;
    this.write(owedLine(update, toRowWrittenBefore));
  }

  /** Lookups owed, in every part. */
  get owed(): number {
    return this.owedCount;
  }

  /** The lookups owed, in every part, `size` at a time: the journal read from its start. */
  *owedPages(size: number): Generator<StoredOwedLookup[]> {
    let page: StoredOwedLookup[] = [];
    for (const line of this.lines()) {
      if (!line.text.startsWith('["o"') && !line.text.startsWith('["w"')) continue;
      const update = owedOf(parseLine(line.text));
      if (!update) continue;
      page.push({ update, toRowWrittenBefore: line.text.startsWith('["w"') });
      if (page.length >= size) {
        yield page;
        page = [];
      }
    }
    if (page.length > 0) yield page;
  }

  /**
   * Keep that the lookup `fieldName` of the record `recordId` was filled in:
   * a run that fills in its lookups node by node, from memory, says so here,
   * and a run that takes it up owes again only those it had not; so does the
   * second pass that reads what the journal owes, and a part that takes up a
   * run stopped during that pass sends none of them again (`wasPatched`).
   */
  patched(recordId: string, fieldName: string): void {
    this.clock?.wrote();
    this.mark(JSON.stringify(['p', recordId, fieldName]), filledKey(recordId, fieldName));
  }

  /** Whether a part of the run, this one or an earlier one, filled in the lookup `fieldName` of `recordId`. */
  wasPatched(recordId: string, fieldName: string): boolean {
    return this.hasMark(filledKey(recordId, fieldName));
  }

  /**
   * Hold, as long as the run is under way, that the second pass came to the
   * lookup `fieldName` of `recordId`, which names another record nothing says
   * whose (`WHOSE_NOT_KNOWN`): owed still, it is said so already.
   */
  namesAnother(recordId: string, fieldName: string): void {
    this.namingAnother.add(filledKey(recordId, fieldName));
  }

  /** Whether the second pass of this part came to it so. */
  saidToNameAnother(recordId: string, fieldName: string): boolean {
    return this.namingAnother.has(filledKey(recordId, fieldName));
  }

  /**
   * Keep that someone had set the lookup `fieldName` of the record `recordId`
   * before the second pass came to it: it stays as it is, and the run owes it
   * no more, in the mark of one filled in. {@link LEFT_AS_SET} tells it from
   * one the run wrote.
   */
  leftAsSet(recordId: string, fieldName: string): void {
    const line = JSON.stringify(['p', recordId, fieldName, LEFT_AS_SET]);
    this.mark(line, filledKey(recordId, fieldName));
  }

  /** Write a mark line and index it under `key`, in place of the one there, with `code` beside it. */
  private mark(line: string, key: string, code = 0): void {
    const a = hashA(key);
    const b = hashB(key);
    const found = this.marks.find(key, a, b);
    const offset = this.write(line);
    this.marks.put(found, a, b, offset, Buffer.byteLength(line), code);
  }

  private hasMark(key: string): boolean {
    return this.marks.size > 0 && this.marks.find(key, hashA(key), hashB(key)) >= 0;
  }

  /**
   * The lookups earlier parts owed that none of them filled in
   * (`patched`), in the order owed: what a run that fills in its lookups
   * from memory, and stopped before it filled them all in, leaves to the
   * part that takes it up. The journal read twice from its start.
   */
  owedLeftByEarlierParts(): PendingFkUpdate[] {
    const filled = new Set<string>();
    for (const line of this.lines()) {
      if (line.offset >= this.partStart) break;
      if (!line.text.startsWith('["p"')) continue;
      const value = parseLine(line.text);
      if (value && value.length >= 3) filled.add(`${String(value[1])}\u0000${String(value[2])}`);
    }
    const left: PendingFkUpdate[] = [];
    for (const line of this.lines()) {
      if (line.offset >= this.partStart) break;
      if (!line.text.startsWith('["o"')) continue;
      const owed = owedOf(parseLine(line.text));
      if (owed && !filled.has(`${owed.newId}\u0000${owed.fieldName}`)) left.push(owed);
    }
    return left;
  }

  /** Owe a record written as a draft its status. */
  oweStatus(objectApiName: string, id: string, status: string): void {
    this.write(JSON.stringify(['s', objectApiName, id, status]));
    this.tallyStatus({ objectApiName, id, status });
  }

  private tallyStatus(owed: StoredStatus): void {
    let tally = this.statuses.get(owed.objectApiName);
    if (!tally) {
      tally = { count: 0, samples: [] };
      this.statuses.set(owed.objectApiName, tally);
    }
    tally.count++;
    if (tally.samples.length < STATUS_SAMPLES) tally.samples.push(owed);
  }

  /**
   * Keep that the status owed to `id` was given back: a part that takes up a
   * run stopped while its statuses went back gives only the others.
   */
  gaveStatus(objectApiName: string, id: string): void {
    this.clock?.wrote();
    this.noLongerOwed(objectApiName, id);
  }

  /**
   * Keep that `id` is owed its status no more, having never lost it: the
   * target refused the draft it was asked to be. Said by a line of its own
   * (`STATUS_KEPT`), as the run wrote nothing to the record: marked as a
   * status given back, what someone changed in it since passed for the run's.
   */
  keptStatus(objectApiName: string, id: string): void {
    this.noLongerOwed(objectApiName, id, STATUS_KEPT);
  }

  private noLongerOwed(objectApiName: string, id: string, ...why: string[]): void {
    if (this.statusGiven(id)) return;
    this.mark(JSON.stringify(['g', objectApiName, id, ...why]), givenKey(id));
    this.given.set(objectApiName, (this.given.get(objectApiName) ?? 0) + 1);
  }

  /**
   * Keep, at once, that the article version `id` is about to be published. A
   * request each, once every record is written: of a run killed among them, no
   * other line says how long it went on, and its removal read the articles it
   * had published as changed since. Its answer is `gaveStatus` once published,
   * {@link notPublished} once refused, and nothing when it never came.
   */
  publishing(objectApiName: string, id: string, at: Date = new Date()): void {
    this.clock?.wrote();
    this.write(JSON.stringify([PUBLISHING_TAG, objectApiName, id, at.toISOString()]));
    this.flush();
  }

  /** Keep, at once, the statuses a call is about to give back (`statusSent`). */
  sendingStatuses(
    objectApiName: string,
    statuses: ReadonlyArray<{ readonly id: string; readonly status: string }>,
  ): void {
    this.clock?.wrote();
    this.write(statusSentLine(objectApiName, statuses, new Date()));
    this.flush();
  }

  /** The updates under way, and those no answer closed. */
  private readonly updates = new UpdatesKept((line, now) => {
    this.write(line);
    if (now) this.flush();
  });
  private updatesGone = 0;

  /** Keep, at once, that an update of `records` is about to go, until it is answered (`updatesSent`). */
  updating(
    objectApiName: string,
    records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ): UpdateKept {
    this.clock?.wrote();
    const call = `${Math.max(0, this.parts - 1)}.${++this.updatesGone}`;
    return this.updates.goes(call, objectApiName, records);
  }

  /** The updates of the run no answer closed so far, as its window keeps them. */
  get updatesUnanswered(): UpdatesKept['unanswered'] {
    return this.updates.unanswered;
  }

  /** Keep that the org refused to publish `id`: what is written to it since is not the run's. */
  notPublished(objectApiName: string, id: string): void {
    this.write(JSON.stringify([PUBLISHING_TAG, objectApiName, id]));
  }

  /**
   * Keep, at once, how a write finds or leaves the records of earlier parts
   * (`changedAtResume`).
   *
   * @param first - Said before what it is of goes, which a refused line stops.
   */
  keepStamps(line: string, first?: true): void {
    this.write(line);
    if (first) this.keep();
    else this.flush();
  }

  /**
   * Keep, at once and before the update goes, the fields it fills of the
   * relations of contacts the target held before the run, how it found each,
   * and when it goes: a removal of the run empties them again, of one killed
   * as the update went too.
   */
  filled(relations: readonly ForgeRelationFilled[], at: Date = new Date()): void {
    if (relations.length === 0) return;
    this.clock?.wrote();
    for (const { id, fields, found } of relations) {
      this.write(
        JSON.stringify([
          FILLED_TAG,
          id,
          fields,
          at.toISOString(),
          ...(found ? [found.at, found.by] : []),
        ]),
      );
    }
    this.flush();
  }

  /**
   * Keep, once the target answered, the fields it refused of those
   * {@link filled} named: the relation holds nothing of the run there. A run
   * killed before it is taken to have filled them, as its answer is lost.
   */
  notFilled(relations: ReadonlyArray<Pick<ForgeRelationFilled, 'id' | 'fields'>>): void {
    if (relations.length === 0) return;
    for (const { id, fields } of relations) {
      this.write(JSON.stringify([REFUSED_TAG, id, fields]));
    }
    this.flush();
  }

  /**
   * Keep when the target dated the updates of the relations it took without a
   * field it refused, all those of the part so far: a retry of a run killed
   * later gives them that field, once the target takes it.
   */
  givenShort({ first, last, by }: ForgeRelationWrites): void {
    this.write(JSON.stringify([GIVEN_SHORT_TAG, first, last, by]));
  }

  /** Whether a part of the run gave back the status owed to `id`, or left it the one it has. */
  statusGiven(id: string): boolean {
    return this.hasMark(givenKey(id));
  }

  /**
   * Keep how the target holds the record `id`, owed a status, when it is not
   * the draft it was written as: a retry owes an activated order its status
   * before it asks for the draft, and a part that takes the retry up would
   * otherwise take one it never set back for a draft. The last said counts.
   */
  noteHeldAs(objectApiName: string, id: string, as: HeldAs): void {
    const line = JSON.stringify([HELD_AS_TAG, objectApiName, id, as]);
    this.mark(line, heldAsKey(id), HELD_AS.indexOf(as));
    this.heldAsNoted = true;
  }

  /** How the target holds the record `id`, owed a status, as far as the run knows. */
  heldAs(id: string): HeldAs {
    if (!this.heldAsNoted) return 'draft';
    const key = heldAsKey(id);
    const found = this.marks.find(key, hashA(key), hashB(key));
    return found < 0 ? 'draft' : HELD_AS[this.marks.codeOf(found)];
  }

  /** Whether the target holds each record owed a status as a draft, as far as the run knows. */
  get owesDraftsAlone(): boolean {
    return !this.heldAsNoted;
  }

  /**
   * Per object, the statuses owed in every part and not given back yet, and
   * the first few of them.
   */
  statusesOwed(): Map<string, { count: number; samples: StoredStatus[] }> {
    const owed = new Map<string, { count: number; samples: StoredStatus[] }>();
    for (const [object, tally] of this.statuses) {
      const count = tally.count - (this.given.get(object) ?? 0);
      if (count <= 0) continue;
      owed.set(object, {
        count,
        samples: tally.samples.filter(({ id }) => !this.statusGiven(id)),
      });
    }
    return owed;
  }

  /**
   * Every status owed, in every part, in the order owed, and whether a part
   * before this one owed it: the journal read from its start.
   */
  *statusLines(): Generator<StoredStatus & { earlier: boolean }> {
    const thisPart = this.partStart === Number.POSITIVE_INFINITY ? 0 : this.partStart;
    for (const line of this.lines()) {
      if (!line.text.startsWith('["s"')) continue;
      const value = parseLine(line.text);
      if (!value || value.length < 4) continue;
      yield {
        objectApiName: String(value[1]),
        id: String(value[2]),
        status: String(value[3]),
        earlier: line.offset < thisPart,
      };
    }
  }

  /**
   * Keep that the row `sourceId` did not go in, under `parentId`, a record of
   * the source whose status needs such rows: the part that gives that status
   * says it is short of them, and may read none of them (`ShortOfRows`).
   */
  rowNotIn(sourceId: string, parentId: string): void {
    this.write(JSON.stringify([NOT_IN_TAG, sourceId, parentId]));
    this.notInNoted = true;
  }

  /** The rows named so, with what each goes under, in every part: the journal read from its start. */
  *rowsNotIn(): Generator<readonly [row: string, parent: string]> {
    if (!this.notInNoted) return;
    for (const line of this.lines()) {
      if (!line.text.startsWith(`["${NOT_IN_TAG}"`)) continue;
      const value = parseLine(line.text);
      if (value && value.length >= 3) yield [String(value[1]), String(value[2])];
    }
  }

  /* ---- the records the platform wrote with the run's ---- */

  /**
   * Keep that the record `sourceId` is linked to is one the platform wrote
   * with a record the run created, and deletes with it — a person account's
   * contact, the task of an email: see `ExecutionSummary.withTheirRecordSourceIds`.
   * A mark, as a lookup filled in is: a run of millions of such records held
   * their ids to its end.
   *
   * Marked once in each part that meets it, not once in the journal: a part
   * counts and lists the records it linked to (`counts`), so it counts and
   * lists those of them the platform wrote too. Marked once in the journal, a
   * part that met again a record a part stopped before it had marked counted
   * it among the records it linked to and not among those, and a removal of
   * the run said it kept a record that goes with the run's.
   */
  withTheirRecord(sourceId: string): void {
    const key = withTheirRecordKey(sourceId);
    const a = hashA(key);
    const b = hashB(key);
    const found = this.marks.find(key, a, b);
    const thisPart = this.partStart === Number.POSITIVE_INFINITY ? 0 : this.partStart;
    if (found >= 0 && this.marks.offsetOf(found) >= thisPart) return;
    const line = JSON.stringify([WITH_THEIR_RECORD_TAG, sourceId]);
    const offset = this.write(line);
    this.marks.put(found, a, b, offset, Buffer.byteLength(line), 0);
    this.withTheirRecordMarked++;
  }

  /** The records this part marked so (`withTheirRecord`). */
  get withTheirRecordCount(): number {
    return this.withTheirRecordMarked;
  }

  /** Whether this part marked `sourceId` so (`withTheirRecord`): an earlier part's mark is its own. */
  markedWithTheirRecord(sourceId: string): boolean {
    if (this.withTheirRecordMarked === 0) return false;
    const key = withTheirRecordKey(sourceId);
    const found = this.marks.find(key, hashA(key), hashB(key));
    const thisPart = this.partStart === Number.POSITIVE_INFINITY ? 0 : this.partStart;
    return found >= 0 && this.marks.offsetOf(found) >= thisPart;
  }

  /** Their source ids, in the order marked: this part's lines of the journal, read from its start. */
  *withTheirRecordIds(): Generator<string> {
    if (this.withTheirRecordMarked === 0) return;
    for (const line of this.lines()) {
      if (line.offset < this.partStart) continue;
      if (!line.text.startsWith(`["${WITH_THEIR_RECORD_TAG}"`)) continue;
      const value = parseLine(line.text);
      if (value && value.length >= 2) yield String(value[1]);
    }
  }

  /**
   * Count, of `objectApiName`, `rows` the part linked to what the platform
   * wrote itself with a record the run created — the contact of a person
   * account, the relation of an event's who, the task of an email: see
   * `ExecutionSummary.writtenByThePlatform`. A line of the journal, read back
   * for the history entry of a part a closed window stopped, which said them
   * with the records the target held: a run that ends counts them in memory.
   */
  writtenByThePlatform(objectApiName: string, rows: number): void {
    if (rows <= 0) return;
    this.write(JSON.stringify([BY_THE_PLATFORM_TAG, objectApiName, rows]));
  }

  /* ---- the insert calls, sent and answered ---- */

  /** The key the rows of the part's calls are printed under, once one was asked for. */
  private printedUnder?: string;
  /** Whether the part made it: no call of an earlier one was printed under it. */
  private keyMade = false;

  /**
   * The key the rows of a call are printed under before it goes ({@link sent}):
   * the one kept beside the journal by a part stopped during a call, or a new
   * one. One the disk will not keep throws as a line it refuses does
   * ({@link ForgeJournalRefusedError}): the call does not go, its rows would be
   * recognized by no resume.
   */
  printKey(): string {
    if (this.printedUnder !== undefined) return this.printedUnder;
    try {
      const kept = this.file.key.read();
      this.keyMade = kept === undefined;
      this.printedUnder = kept ?? this.file.key.make();
      return this.printedUnder;
    } catch (err: unknown) {
      throw new ForgeJournalRefusedError(extractErrorMessage(err));
    }
  }

  /**
   * Keep, before an insert call goes, what it sends: its object, the rows'
   * source ids in the order sent, the fields whose values fingerprint them
   * and each row's fingerprint (`ForgeInFlight.rowFingerprint`), made under
   * {@link printKey} — no value of a record — and the lookups each row goes in without, owed to the second
   * pass once it is in, as `[row, field, source id named, insert only]`.
   * Written at once, with what is held: a process killed while the call is
   * under way leaves the line, which a run taken up reads the call's rows back
   * from in the target (`reconcileInFlight`). Says the call's id, which
   * {@link answered} closes.
   *
   * A row found so is owed what it went in without, and nothing more. Kept
   * without it, a run taken up owed every lookup of every row it found: run
   * for real, 200 contacts found after a kill each had their account written
   * to again, one update each, though the insert had set it.
   *
   * An upsert call is kept too, with the external id it matches by
   * (`upsertField`) and, per row, the fingerprint of that id's value alone
   * (`externalKey`), a hash as the others are: a row of it the target took
   * may have created a record or written over one, and only the records it
   * created are the run's. They were never kept, and a removal of a run whose
   * upsert was under way counted its rows as written nowhere it could reach.
   *
   * A line the disk refuses throws ({@link ForgeJournalRefusedError}): the
   * call does not go, and the run stops there.
   *
   * An insert call sent as a Bulk API job keeps, per row, the key the job's
   * results find it by (`jobKey`, `ForgeInFlight.jobRowKeys`): every value it
   * carries, hashed as the fingerprint is, after an empty external id. Its
   * fingerprint alone holds the fields every row of the call fills, and on a
   * real target those of 2 522 cases were three fields of the same value on
   * every row: one fingerprint for all of them, and a run killed once its job
   * was closed could not be taken up, its 2 520 cases written by the job
   * matched to no row.
   *
   * A call of feed items says beside it, in a line of its own
   * ({@link FEED_CALL_TAG}), which of the posts the platform writes with a
   * record its rows hold (`platformPosts`): of three cases created, the target
   * holds three posts of their creation, dated in the window the call's rows
   * are looked for in, and a call that never went in left every row said
   * possibly there.
   */
  sent(
    objectApiName: string,
    fields: readonly string[],
    rows: ReadonlyArray<{
      sourceId: string;
      fingerprint: string;
      owes?: readonly OwedAtInsert[];
      /** The fingerprint of the row's external id value, for an upsert call. */
      externalKey?: string;
      /** For an insert call sent as a Bulk API job, the key its results find the row by. */
      jobKey?: string;
    }>,
    at: Date = new Date(),
    upsertField?: string,
    platformPosts?: readonly string[],
  ): string {
    this.keepGiven();
    this.clock?.wrote();
    this.callsSent++;
    const callId = `${Math.max(0, this.parts - 1)}.${this.callsSent}`;
    if (platformPosts) this.write(JSON.stringify([FEED_CALL_TAG, callId, platformPosts]));
    const line = (sentAt: Date): string =>
      JSON.stringify([
        SENT_TAG,
        callId,
        objectApiName,
        sentAt.toISOString(),
        fields,
        rows.map(({ sourceId, fingerprint, externalKey, jobKey }) =>
          upsertField !== undefined && externalKey !== undefined
            ? [sourceId, fingerprint, externalKey]
            : jobKey !== undefined
              ? [sourceId, fingerprint, '', jobKey]
              : [sourceId, fingerprint],
        ),
        rows.flatMap(({ owes }, row) =>
          (owes ?? []).map(({ field, sourceRefId, insertOnly }) => [
            row,
            field,
            sourceRefId,
            insertOnly ? 1 : 0,
          ]),
        ),
        ...(upsertField !== undefined ? [upsertField] : []),
      ]);
    this.write(line(at));
    this.lineOf.set(callId, line);
    try {
      this.keep();
    } catch (refused: unknown) {
      // Never sent: closed, should the disk take its line as the file is let go.
      this.answered(callId);
      throw refused;
    }
    const doing = upsertField === undefined ? ('insert' as const) : ('update' as const);
    const noted = this.callsOut?.noted({ doing, objectApiName, rows: rows.length });
    if (noted) this.noted.set(callId, noted);
    return callId;
  }

  /**
   * Do `send`, the call `callId`. Each time it goes on with one more send of
   * its own (`tellOneMoreSend`), as an upsert asking for no post does through
   * REST with the rows XML does not carry, its line is written again first,
   * dated by that send, and so is its note. What the send before created is in
   * the target already: a run stopped then is looked at from the first of
   * these lines to ten minutes after the last (`reconcileInFlight`). A line
   * the disk refuses keeps that send from going.
   */
  through<Answer>(callId: string, send: () => Promise<Answer>): Promise<Answer> {
    const noted = this.noted.get(callId);
    return tellingSendsAgain(
      () => {
        const line = this.lineOf.get(callId);
        if (line) this.write(line(new Date()));
        this.keep();
      },
      () => (noted ? noted.sent(send) : send()),
    );
  }

  /**
   * Keep that the answer of the call `callId` is counted: written after the
   * lines of what it created, which a reader of the call finds first.
   */
  answered(callId: string): void {
    this.lineOf.delete(callId);
    this.noted.get(callId)?.answered();
    this.noted.delete(callId);
    this.write(JSON.stringify([ANSWERED_TAG, callId]));
  }

  /**
   * Keep the id the org gave the Bulk API job the call `callId` went as, once
   * it opened it and before anything of it is closed: written at once. A
   * process killed while the job ran leaves the call open with its job, which
   * a run taken up reads back by that id (`reconcileInFlight`) — what the job
   * wrote, row by row — where a REST call's rows are looked for in the target.
   */
  jobOpened(callId: string, jobId: string): void {
    this.write(JSON.stringify([JOB_TAG, callId, jobId]));
    this.flush();
    this.noted.get(callId)?.opened(jobId);
  }

  /**
   * Keep the target ids of records of `objectApiName` a Bulk API job wrote
   * that no row of it was matched to: the run's, though no source row maps to
   * them, which a removal of the run takes back with its records
   * (`JournalPart.runRecords`).
   */
  createdUnattributed(objectApiName: string, targetIds: readonly string[]): void {
    if (targetIds.length === 0) return;
    this.write(JSON.stringify([UNATTRIBUTED_TAG, objectApiName, [...targetIds]]));
    for (const id of targetIds) this.createdUnattributedKeys.add(recordKeyOf(id));
    const known = this.unattributedHere.get(objectApiName) ?? [];
    this.unattributedHere.set(objectApiName, known.concat(targetIds));
  }

  /** What {@link createdUnattributed} kept in this part, per object: what the run's summary says of it. */
  unattributed(): Array<{ objectApiName: string; ids: string[] }> {
    return [...this.unattributedHere].map(([objectApiName, ids]) => ({
      objectApiName,
      ids: [...ids],
    }));
  }

  /**
   * Whether `sourceId` is a row a call under way when an earlier part stopped
   * had written, found in the target since: its answer never came, and
   * nothing it owed — the lookups it went in without — was kept with it. Or
   * the row the journal was cut at, before what it owed ({@link CUT_OFF_TAG}).
   */
  wasFoundAfterStop(sourceId: string): boolean {
    return this.foundAfterStop.has(sourceId);
  }

  /**
   * Whether `sourceId` is such a row whose call never said what its rows went
   * in without (`FOUND_AFTER_STOP`): a journal of 1.61, whose rows found are
   * owed again every lookup they name. One whose call said it is owed that
   * alone, in the journal beside it (`FOUND_OWING_KEPT`).
   */
  owesUntold(sourceId: string): boolean {
    return this.foundOwingUntold.has(sourceId);
  }

  /** How many rows a call under way when the run stopped had written, and how many of them owe it untold. */
  get foundSinceTheStop(): { rows: number; untold: number } {
    return { rows: this.foundAfterStop.size, untold: this.foundOwingUntold.size };
  }

  /* ---- the file ---- */

  /** Write every line held. */
  flush(): void {
    if (this.pending.length === 0) return;
    const text = this.pending.join('');
    this.pending = [];
    this.pendingBytes = 0;
    this.file.append(text);
  }

  /**
   * The key every part of the run makes names, addresses and numbers up with:
   * the one kept for the journal, or a new one, kept from there on. Undefined
   * where the journal is kept nowhere it could be. A secret: it goes into no line.
   */
  maskingKey(): string | undefined {
    return this.file.maskingKey();
  }

  /** Keeps the addresses given since the last call: see {@link keepAddresses}. */
  private keepGiven: () => void = () => undefined;

  /**
   * Have `book` give again the addresses, and the numbers of a run that
   * anonymizes everything, that the parts before this one gave, and keep
   * beside its key those it gives, before each call that writes them.
   */
  keepAddresses(book: GivenBook): void {
    const place = this.file.addresses();
    if (!place) return;
    this.keepGiven = keepAddresses(book, place, (why) => {
      logger.warn(`Forge: the addresses the run gave were not kept (${extractErrorMessage(why)})`);
    });
  }

  /** Write what is held, and let the file go. */
  close(): void {
    this.keepGiven();
    this.settleReads();
    this.flush();
    this.file.retry();
    this.unkeptAtEnd = this.unkept();
    this.file.close();
    // Every call it printed answered, and said so on the disk: none is looked for by it.
    if (this.keyMade && this.lineOf.size === 0 && !this.file.unwritten) this.file.key.forget();
  }

  /**
   * Add a line, held until the next flush: once the calls under way have
   * registered what they wrote — the next turn of the event loop — or at
   * once past a size. Returns its offset in the journal.
   */
  private write(value: string | object): number {
    const line = typeof value === 'string' ? value : JSON.stringify(value);
    const offset = this.file.size() + this.pendingBytes;
    const text = `${line}\n`;
    this.pending.push(text);
    this.pendingBytes += Buffer.byteLength(text);
    if (this.pendingBytes >= FLUSH_BYTES) {
      this.flush();
    } else if (!this.flushQueued) {
      this.flushQueued = true;
      queueMicrotask(() => {
        this.flushQueued = false;
        this.flush();
      });
    }
    return offset;
  }

  /** The text of the line at `offset`, written first when it is still held. */
  private lineAt(offset: number, length: number): string {
    if (offset + length > this.file.size()) this.flush();
    return this.file.read(offset, length).toString('utf8');
  }

  /** The source id a registration line holds. */
  private idOfLine(offset: number, length: number): string {
    const value = parseLine(this.lineAt(offset, length));
    return value ? String(value[1]) : '';
  }

  /** What the index says of `sourceId`, read back from its line, through the cache. */
  private lookUp(sourceId: string): CachedRecord | undefined {
    const cached = this.cache.get(sourceId);
    if (cached) {
      // Asked again, kept longer.
      this.cache.delete(sourceId);
      this.cache.set(sourceId, cached);
      return cached;
    }
    const slot = this.index.find(sourceId, hashA(sourceId), hashB(sourceId));
    if (slot < 0) return undefined;
    const record = this.recordAt(sourceId, slot);
    if (record) this.remember(sourceId, record);
    return record;
  }

  private recordAt(sourceId: string, slot: number): CachedRecord | undefined {
    const at = this.index.offsetOf(slot);
    const value = parseLine(this.lineAt(at, this.index.lengthOf(slot)));
    if (!value || String(value[1]) !== sourceId) return undefined;
    return {
      at,
      code: this.index.codeOf(slot),
      targetId: String(value[2] ?? ''),
      objectApiName: String(value[3] ?? ''),
    };
  }

  private remember(sourceId: string, record: CachedRecord): void {
    this.cache.delete(sourceId);
    this.cache.set(sourceId, record);
    if (this.cache.size > CACHE_SIZE) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }

  /** Every line of the journal, from its start, the lines held written first. */
  private *lines(): Generator<JournalLine> {
    this.flush();
    yield* journalLines(this.file);
  }

  /** Read the lines the journal holds already: the index, the parts, what is owed. */
  private readWhatIsThere(): void {
    for (const line of this.lines()) {
      if (line.text.startsWith('["')) {
        const value = parseLine(line.text);
        if (value) this.readRegistration(line, value);
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line.text);
      } catch {
        continue;
      }
      if (typeof parsed !== 'object' || parsed === null) continue;
      if ('part' in parsed) {
        this.parts++;
        const part: unknown = parsed.part;
        if (typeof part === 'object' && part !== null && 'startedAt' in part) {
          if (typeof part.startedAt === 'string') this.firstBegan ??= part.startedAt;
        }
      } else if ('sample' in parsed) {
        const sample = (parsed as { sample: unknown }).sample;
        if (typeof sample !== 'object' || sample === null) continue;
        const { dir, sha256 } = sample as Record<string, unknown>;
        // A line that does not read as the name of a plan names none.
        if (typeof dir !== 'string' || dir === '' || typeof sha256 !== 'string') continue;
        if (!PLAN_SHA.test(sha256)) continue;
        this.plan = { dir, sha256 };
      } else if ('roots' in parsed) {
        // A line that does not read as roots names none.
        const roots = storedRootsOf((parsed as { roots: unknown }).roots);
        if (roots) this.rootsNamed = roots;
      } else if ('at' in parsed) {
        const at = (parsed as { at: unknown }).at;
        if (typeof at !== 'object' || at === null) continue;
        const { object, pass, lastId, read, lost, done } = at as Record<string, unknown>;
        if (typeof object !== 'string' || typeof lastId !== 'string' || typeof read !== 'number') {
          continue;
        }
        // A line of a pass whose name is not one is no checkpoint of it.
        if (pass !== undefined && (typeof pass !== 'string' || !PASS_NAME.test(pass))) continue;
        const before = rowsLostOf(lost);
        this.checkpointsByObject.set(checkpointKey(object, pass), {
          lastId,
          read,
          ...(before ? { lost: before } : {}),
          ...(done === true ? { done } : {}),
        });
        // Only the read at the object's turn says which of its records an
        // earlier part mapped past where it stood: a pass reads other rows.
        if (pass === undefined) this.earlierPastCheckpoint.delete(object);
      } else if ('due' in parsed) {
        const due = rowsOwedOf(parsed);
        if (!due) continue;
        const owed = this.rowsOwed.get(due.objectApiName) ?? [];
        for (const id of due.sourceIds) owed.push(id);
        this.rowsOwed.set(due.objectApiName, owed);
      }
    }
  }

  private readRegistration(line: JournalLine, value: unknown[]): void {
    const tag = String(value[0]);
    if (tag === 'o' || tag === 'w') {
      this.owedCount++;
      return;
    }
    if (tag === 's') {
      if (value.length >= 4) {
        this.tallyStatus({
          objectApiName: String(value[1]),
          id: String(value[2]),
          status: String(value[3]),
        });
      }
      return;
    }
    if (tag === 'p' || tag === 'g' || tag === WITH_THEIR_RECORD_TAG) {
      const key = markKeyOf(value);
      if (!key) return;
      const a = hashA(key);
      const b = hashB(key);
      const found = this.marks.find(key, a, b);
      if (tag === 'g' && found < 0) {
        const object = String(value[1]);
        this.given.set(object, (this.given.get(object) ?? 0) + 1);
      }
      this.marks.put(found, a, b, line.offset, line.length, 0);
      return;
    }
    if (tag === HELD_AS_TAG) {
      const key = markKeyOf(value);
      const code = HELD_AS.findIndex((as) => as === value[3]);
      if (!key || code < 0) return;
      const a = hashA(key);
      const b = hashB(key);
      this.marks.put(this.marks.find(key, a, b), a, b, line.offset, line.length, code);
      this.heldAsNoted = true;
      return;
    }
    if (tag === NOT_IN_TAG) {
      this.notInNoted = true;
      return;
    }
    if (tag === UNATTRIBUTED_TAG) {
      if (Array.isArray(value[2])) {
        this.createdBefore.add(String(value[1]));
        for (const id of value[2]) this.createdUnattributedKeys.add(recordKeyOf(String(id)));
      }
      return;
    }
    if (tag === CUT_OFF_TAG) {
      this.foundAfterStop.add(String(value[1]));
      return;
    }
    const code = CODE_OF_TAG[tag];
    if (code === undefined) return;
    const sourceId = String(value[1]);
    if (code === CREATED && (value[4] === FOUND_AFTER_STOP || value[4] === FOUND_OWING_KEPT)) {
      this.foundAfterStop.add(sourceId);
      if (value[4] === FOUND_AFTER_STOP) this.foundOwingUntold.add(sourceId);
    }
    const a = hashA(sourceId);
    const b = hashB(sourceId);
    const found = this.index.find(sourceId, a, b);
    const wasMapped = found >= 0 && this.index.codeOf(found) !== READ;
    // An id read once it is mapped adds nothing.
    if (code === READ && found >= 0) return;
    this.index.put(found, a, b, line.offset, line.length, code);
    if (code === READ) return;
    if (code === CREATED) this.indexCreated(String(value[2] ?? ''), line.offset, line.length);
    if (!wasMapped) this.mappedCount++;
    const objectApiName = String(value[3] ?? '');
    if (!objectApiName) {
      this.handedRecordsOver = true;
      return;
    }
    if (code === CREATED) this.createdBefore.add(objectApiName);
    this.earlierByObject.set(objectApiName, (this.earlierByObject.get(objectApiName) ?? 0) + 1);
    this.earlierPastCheckpoint.set(
      objectApiName,
      (this.earlierPastCheckpoint.get(objectApiName) ?? 0) + 1,
    );
  }
}

/**
 * A record id by its first fifteen characters, as the org names a record in
 * the words of a refusal: what a record created and a record linked to are
 * matched by.
 */
function recordKeyOf(id: string): string {
  return id.slice(0, 15);
}

/** A registration line, read; undefined for a line that is not one. */
function parseLine(text: string): unknown[] | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
