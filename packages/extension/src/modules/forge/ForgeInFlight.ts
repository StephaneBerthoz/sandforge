/**
 * The insert calls a run had sent when it stopped and whose answer never
 * reached its journal, looked for in the target before anything is written
 * again.
 *
 * Run for real between two scratch orgs, a clone of 12 060 contacts was
 * killed at 5 600 written, and its journal held 5 400. One call of 200 rows
 * was under way: the org committed it, its answer never reached the journal,
 * and the resume wrote those rows again — the target ended with 12 200
 * contacts, 200 of them twice.
 *
 * So the journal keeps a line before each insert call goes
 * (`ForgeRunStore.sent`): the object, the rows' source ids in the order sent,
 * the fields whose values tell the rows apart, and per row a fingerprint of
 * those values — a hash, never the values. The call's answer closes it
 * (`ForgeRunStore.answered`). A call the journal names no answer of is read
 * back here: the target's records of its object created by the user the run
 * writes as, in the window of the run's last writes, that no line of the
 * journal names, each fingerprinted the same way from the fields read back
 * and matched to a row one for one — by fingerprint, then by the order the
 * call sent them, which is the order the org created them in. A record
 * matched is the call's once it was created as a call creates
 * (`callRowsProven.ts`): a person may have typed the row in since. Its row is
 * then in the target: it goes into the journal as a record the run created,
 * which the run links to and a removal takes back, and is never sent again;
 * the lookups it went in without, which the sent line names, are owed to the
 * second pass as the call's answer would have owed them, and no other.
 * A row matched to nothing is written by the resume when nothing is left
 * unexplained in the window. A row the target may hold — more records than
 * rows under its fingerprint, a record that may be a person's, or records left
 * unmatched beside it, which the target's own automation may have changed as
 * it saved them — is not written
 * unless the user says so: a duplicate is a decision. A record the platform
 * writes with another is none of them: the contact of a person account, and,
 * beside calls of feed items whose lines say they sent none, the posts of a
 * record's creation and of its changes ({@link writtenAside}).
 *
 * An upsert call is kept and read back the same way, by the value of the
 * external id it matches on, which the target holds one record of at most
 * (`externalIdKey`): a record of the window carrying a row's value is the one
 * the row created, the run's, which a removal takes back; a row no such
 * record carries wrote over one the target held before the run, which stays,
 * or wrote nothing. Upsert calls were not kept, and a removal of a run whose
 * upsert was under way left what that call created in the target.
 *
 * A call sent as a Bulk API job is kept with the id the org gave the job
 * (`ForgeRunStore.jobOpened`), and read back by it rather than looked for in
 * the target: the job goes on to its end on the org's side whatever became of
 * the run, and its results say, row by row, what it wrote. Each of its
 * results is laid on its row by every value the row was sent with, as the
 * run that sent the job lays them (`cellsKey`): the key the journal keeps of
 * each row of an insert job (`jobRowKeys`), recomputed from the cells the
 * result echoes — the records it wrote, those it refused, those it left
 * unprocessed. A journal that kept no such key matches by the fingerprint,
 * which may be one for many rows: live, 2 522 cases had one, and the 2 520
 * records their job wrote were matched to none. Rows that share a key or a
 * fingerprint the job wrote records under are linked to none of them, and
 * said so (`untold`): never a record taken for another row's. A job still
 * running leaves its rows uncertain, and is said with what the org says of
 * it (`underway`); one never closed wrote nothing; and the records it wrote
 * that no row could be matched to are kept as the run's
 * (`ForgeRunStore.createdUnattributed`), for a removal to take back. Beside
 * such records, a row no result was laid on may be one of them, and stays
 * uncertain, as one the window leaves unexplained does. When the job ended
 * is kept too (`jobEndedLine`): it wrote after the journal's last line.
 *
 * Memory stays bounded as the journal's readers keep it: the journal is gone
 * through with the records it names held as hashed keys, a few bytes each and
 * no id, and the window is read a page at a time, keeping of each record its
 * id and its fingerprints.
 */

import { createHmac } from 'node:crypto';
import type { ForgeExecutionResult, ForgeRunBeside, ForgeUndoResult } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { newPrintKey } from '../../core/common/rowPrints.js';
import {
  CONTACT,
  isPersonAccountRow,
  PERSON_ACCOUNT_FLAG,
  RECORD_CREATED_POST,
} from '../../core/common/platformRecords.js';
import { COPY_FLAG, EVENT, isCopyForAnInvitee } from '../../core/common/calendarRows.js';
import { buildBulkCsv, cellsKey } from '../../core/engine/bulkCsv.js';
import type { JsforceIngestJobResults } from '../../core/engine/BulkApiExecutor.js';
import { readJobResults, type JobResultsRead } from '../../core/engine/ingestJobRead.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import {
  ANSWERED_TAG,
  CUT_OFF_TAG,
  cutPartWay,
  FEED_CALL_TAG,
  FOUND_AFTER_STOP,
  FOUND_OWING_KEPT,
  hashA,
  hashB,
  JOB_ENDED_TAG,
  JOB_TAG,
  jobEndedLine,
  journalLines,
  owedLine,
  SENT_TAG,
  UNATTRIBUTED_TAG,
  type OwedAtInsert,
  type RemapKind,
  type RunFile,
} from './ForgeRunStore.js';
import { HashedKeys, unattributedOf } from './journalRecords.js';
import { cursorPages } from './queryAllPages.js';
import { platformPostAmong } from './sweepPlatformRows.js';
import { clockOf } from './journalClock.js';
import { aheadAt, type ClockReading } from '../sync/clockReadings.js';
import { tellsRecords, writtenByTheCall, type MatchedField } from './callRowsProven.js';
import {
  callSpan,
  createdBy,
  madeSpan,
  mayHaveWritten,
  runsThatMayHaveWritten,
  type OtherRun,
  type RunsDuring,
} from './runsBesideCalls.js';
import { runsBesideNamed } from './runsBesideWords.js';
import {
  LONGEST_CALL_MS,
  callEndsWords,
  callLeftMs,
  endsAt,
} from '../../core/common/callStillRunning.js';

/** A Salesforce id, as every id a journal holds is. */
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
/** An API name, of an object or of a field. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
/** A date and time as the org writes one, or as a row read from it holds one. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Values longer than this tell nothing: a long text the target may trim, or a
 * rich text it cleans as it saves, would match no record of its row.
 */
const LONGEST_VALUE = 255;

/** Fields a call's fingerprints take, at most: enough to tell rows apart, and a query of a sensible length. */
const MOST_FIELDS = 40;

/**
 * How long before a call was sent its records may be dated, by the org's
 * clock once this machine's is set to it: the two clocks may still differ by
 * the time a request takes.
 */
export const IN_FLIGHT_LEAD_MS = 2 * 60_000;

/**
 * How long after the journal's last line a call under way may have been
 * committed: a request the org takes longer to answer than this times out,
 * and the records of a call are dated as it saves them.
 */
export const IN_FLIGHT_TRAIL_MS = LONGEST_CALL_MS;

/**
 * The fields of a call's rows whose values fingerprint them: those every row
 * sends a plain value in — a text, a number, a yes or no — none longer than
 * {@link LONGEST_VALUE}, sorted, {@link MOST_FIELDS} at most. A field one row
 * leaves empty is left out for all of them: an empty field takes the target's
 * default, which the row did not send.
 */
export function fingerprintFields(payloads: readonly Record<string, unknown>[]): string[] {
  const [first] = payloads;
  if (!first) return [];
  return Object.keys(first)
    .filter((field) => field !== 'Id' && API_NAME.test(field))
    .filter((field) => payloads.every((payload) => fingerprinted(payload[field])))
    .sort()
    .slice(0, MOST_FIELDS);
}

/** Whether a value goes into a fingerprint: see {@link fingerprintFields}. */
function fingerprinted(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '' && value.length <= LONGEST_VALUE;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'boolean';
}

/**
 * A value as both sides of a match read it: a record's id by its first
 * fifteen characters, a date and time in one form, a number as a number,
 * the values of a multi-select list in one order, a text without the case
 * and the spaces the target may change as it saves it.
 */
function canonical(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (RECORD_ID.test(text)) return text.slice(0, 15);
  if (DATE_TIME.test(text)) {
    const at = Date.parse(text);
    if (Number.isFinite(at)) return new Date(at).toISOString();
  }
  if (text !== '' && Number.isFinite(Number(text))) return String(Number(text));
  const words = text.replace(/\s+/g, ' ').toLowerCase();
  return words.includes(';')
    ? words
        .split(';')
        .map((part) => part.trim())
        .sort()
        .join(';')
    : words;
}

/**
 * The fingerprint of a row, or of a record read back, over `fields`: a hash of
 * its values under the key of its journal, fourteen characters, which tells two
 * rows apart and holds neither. Without a key, as journals kept them before
 * 1.96.0: a hash anyone makes again from a value they try.
 */
export function rowFingerprint(
  row: Record<string, unknown>,
  fields: readonly string[],
  key: string | undefined,
): string {
  return hashed(
    fields.map((field) => `${field}\u0001${canonical(row[field])}`).join('\u0002'),
    key,
  );
}

/**
 * What a hash made under a key begins with. One made without begins with a
 * `0` or a `1`, 32 bits written in seven characters: a journal begun by an
 * earlier version, and gone on with by this one, holds both.
 */
const KEYED = 'k';
/** Characters of the hash itself kept after it, six bits each. */
const KEYED_LENGTH = 13;

/** A hash of `text` under `key`, fourteen characters; two of it alone without one. */
function hashed(text: string, key: string | undefined): string {
  if (key === undefined) {
    return hashA(text).toString(36).padStart(7, '0') + hashB(text).toString(36).padStart(7, '0');
  }
  const made = createHmac('sha256', Buffer.from(key, 'base64url')).update(text);
  return KEYED + made.digest('base64url').slice(0, KEYED_LENGTH);
}

/** Whether the rows of `call` were printed under a key: all of them were, or none. */
function keyed(call: SentCall): boolean {
  return call.rows.some(({ fingerprint }) => fingerprint.startsWith(KEYED));
}

/**
 * The key each row of an insert sent as a Bulk API job is found by in the
 * job's results, in the order given: every value the job sends of it, in the
 * form the platform echoes it in (`cellsKey`), hashed as a fingerprint is.
 * Rows the job would take for twins — kept out of it, and written by REST —
 * share theirs; any other two rows have their own.
 */
export function jobRowKeys(
  payloads: readonly Record<string, unknown>[],
  key: string | undefined,
): string[] {
  const csv = buildBulkCsv('insert', payloads);
  return csv.rows.map((cells) =>
    hashed(cellsKey(csv.columns.map((column, i) => [column, cells[i] ?? ''] as const)), key),
  );
}

/** A job's own columns in its results, beside those it echoes: `sf__Id`, `sf__Created`, `sf__Error`. */
const RESULT_COLUMN = /^sf__/;

/** The key of the row a result of a job echoes: see {@link jobRowKeys}. */
function resultRowKey(result: Readonly<Record<string, unknown>>, key: string | undefined): string {
  const cells: Array<[string, string]> = [];
  for (const [field, value] of Object.entries(result)) {
    if (RESULT_COLUMN.test(field)) continue;
    cells.push([field, typeof value === 'string' ? value : value == null ? '' : String(value)]);
  }
  return hashed(cellsKey(cells), key);
}

/**
 * The fingerprint of the external id a row is upserted by, its value alone,
 * as {@link rowFingerprint} takes it — the same for the row sent and for the
 * record read back, whichever case or spacing the target keeps the value in.
 */
export function externalIdKey(
  row: Record<string, unknown>,
  field: string,
  key: string | undefined,
): string {
  return rowFingerprint(row, [field], key);
}

/** A row of a call the journal says was sent. */
interface SentRow {
  sourceId: string;
  fingerprint: string;
  /** The lookups it went in without, owed to the second pass once it is in. */
  owes: OwedAtInsert[];
  /** For an upsert call: the fingerprint of the external id value it matches on. */
  externalKey?: string;
  /** For an insert call sent as a Bulk API job: the key its results find it by (`jobRowKeys`). */
  jobKey?: string;
}

/** A call the journal says was sent, as {@link reconcileInFlight} reads it back. */
interface SentCall {
  callId: string;
  objectApiName: string;
  /** When it was sent, on the clock of the machine that sent it. */
  at: number;
  fields: string[];
  /** Its rows, in the order sent: each source id and fingerprint. */
  rows: SentRow[];
  /**
   * Whether the line says what each row went in without: not one of 1.61,
   * whose rows found are owed again every lookup they name.
   */
  owesKept: boolean;
  /**
   * The external id an upsert call matches its rows by: a row of it the
   * target took created a record, or wrote over one it held. Absent for an
   * insert.
   */
  upsertField?: string;
}

/** The lookups a sent line says its rows went in without, onto `rows`; false for a line that says it wrongly. */
function readOwes(owed: unknown, rows: SentRow[]): boolean {
  if (!Array.isArray(owed)) return false;
  for (const entry of owed) {
    if (!Array.isArray(entry) || entry.length < 4) return false;
    const [row, field, sourceRefId, insertOnly] = entry as unknown[];
    if (typeof row !== 'number' || !Number.isInteger(row) || !rows[row]) return false;
    if (typeof field !== 'string' || !API_NAME.test(field)) return false;
    if (typeof sourceRefId !== 'string' || !RECORD_ID.test(sourceRefId)) return false;
    rows[row].owes.push({ field, sourceRefId, ...(insertOnly === 1 ? { insertOnly: true } : {}) });
  }
  return true;
}

/** The call a sent line holds; nothing for any other line. */
function sentCallOf(text: string): SentCall | undefined {
  if (!text.startsWith(`["${SENT_TAG}"`)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value) || value.length < 6) return undefined;
  const [, callId, objectApiName, at, fields, rows, owed, upsertField] = value as unknown[];
  if (typeof callId !== 'string' || typeof objectApiName !== 'string') return undefined;
  if (!API_NAME.test(objectApiName) || typeof at !== 'string') return undefined;
  const sentAt = Date.parse(at);
  if (!Number.isFinite(sentAt) || !Array.isArray(fields) || !Array.isArray(rows)) return undefined;
  if (!fields.every((field) => typeof field === 'string' && API_NAME.test(field))) return undefined;
  if (upsertField !== undefined && (typeof upsertField !== 'string' || !API_NAME.test(upsertField)))
    return undefined;
  const read: SentRow[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 2) return undefined;
    const [sourceId, fingerprint, externalKey, jobKey] = row as unknown[];
    if (typeof sourceId !== 'string' || !RECORD_ID.test(sourceId)) return undefined;
    if (typeof fingerprint !== 'string') return undefined;
    if (externalKey !== undefined && typeof externalKey !== 'string') return undefined;
    if (jobKey !== undefined && typeof jobKey !== 'string') return undefined;
    read.push({
      sourceId,
      fingerprint,
      owes: [],
      // A row of an insert job keeps no external id: its place is left empty.
      ...(typeof externalKey === 'string' && externalKey !== '' ? { externalKey } : {}),
      ...(typeof jobKey === 'string' && jobKey !== '' ? { jobKey } : {}),
    });
  }
  const owesKept = owed !== undefined;
  if (owesKept && !readOwes(owed, read)) return undefined;
  return {
    callId,
    objectApiName,
    at: sentAt,
    fields: fields as string[],
    rows: read,
    owesKept,
    ...(typeof upsertField === 'string' ? { upsertField } : {}),
  };
}

/** The call id an answered line closes; nothing for any other line. */
function answeredCallOf(text: string): string | undefined {
  if (!text.startsWith(`["${ANSWERED_TAG}"`)) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && typeof value[1] === 'string' ? value[1] : undefined;
  } catch {
    return undefined;
  }
}

/** The call a line saying when its job ended names; nothing for any other line. */
function jobEndedOf(text: string): string | undefined {
  if (!text.startsWith(`["${JOB_ENDED_TAG}"`)) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) && typeof value[1] === 'string' ? value[1] : undefined;
  } catch {
    return undefined;
  }
}

/** The call and the job a job line names; nothing for any other line. */
function jobOf(text: string): { callId: string; jobId: string } | undefined {
  if (!text.startsWith(`["${JOB_TAG}"`)) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return undefined;
    const [, callId, jobId] = value as unknown[];
    if (typeof callId !== 'string' || typeof jobId !== 'string' || jobId === '') return undefined;
    return { callId, jobId };
  } catch {
    return undefined;
  }
}

/** The call a line of its feed items names, with the posts the platform writes too it says they hold; nothing for any other line. */
function feedCallOf(text: string): { callId: string; posts: string[] } | undefined {
  if (!text.startsWith(`["${FEED_CALL_TAG}"`)) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return undefined;
    const [, callId, posts] = value as unknown[];
    if (typeof callId !== 'string' || !Array.isArray(posts)) return undefined;
    return { callId, posts: posts.map(String) };
  } catch {
    return undefined;
  }
}

/** Records the platform writes with others, which no call looked for sent: the column that tells one, and whether a row is one. */
interface WrittenAside {
  column: string;
  is: (row: Record<string, unknown>) => boolean;
}

/**
 * What the platform writes of `objectApiName` with other records, in the
 * window the rows of `calls` are looked for in:
 *
 * - the contact of a person account, written with the account: no call
 *   inserts one. The journal names those the run looked up, and says nothing
 *   of them where that read failed.
 * - the copies of an event in the calendars of the users it invites, which
 *   hold what the call sent of the event: no call inserts one.
 * - the posts of a record's creation and of its changes, where every call says
 *   which its rows hold (`feedPosts`, by call id): one of a kind none of them
 *   sent. The API takes an insert of two of the three kinds, so a call that
 *   says nothing, of a journal kept before, may have sent one.
 */
function writtenAside(
  objectApiName: string,
  calls: readonly SentCall[],
  feedPosts: ReadonlyMap<string, readonly string[]>,
): WrittenAside | undefined {
  if (objectApiName === CONTACT) return { column: PERSON_ACCOUNT_FLAG, is: isPersonAccountRow };
  if (objectApiName === EVENT) {
    return { column: COPY_FLAG, is: (row) => isCopyForAnInvitee(EVENT, row) };
  }
  if (objectApiName !== RECORD_CREATED_POST.objectApiName) return undefined;
  if (!calls.every((call) => feedPosts.has(call.callId))) return undefined;
  const sent = new Set(calls.flatMap((call) => feedPosts.get(call.callId) ?? []));
  return { column: RECORD_CREATED_POST.field, is: (row) => platformPostAmong(row, sent) };
}

/** A mapping line: a record a run created, linked to or wrote over. */
function mappingOf(
  text: string,
): { sourceId: string; targetId: string; object: string } | undefined {
  if (!text.startsWith('["c"') && !text.startsWith('["e"') && !text.startsWith('["u"')) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return undefined;
    const [, sourceId, targetId, object] = value as unknown[];
    if (typeof sourceId !== 'string' || typeof targetId !== 'string') return undefined;
    if (!RECORD_ID.test(sourceId) || !RECORD_ID.test(targetId)) return undefined;
    return { sourceId, targetId, object: typeof object === 'string' ? object : '' };
  } catch {
    return undefined;
  }
}

/** Every source id a line of the journal `file` names a record of, whichever part it is of. */
export function sourceIdsNamedIn(file: RunFile): Set<string> {
  const named = new Set<string>();
  for (const line of journalLines(file)) {
    const mapping = mappingOf(line.text);
    if (mapping) named.add(mapping.sourceId);
  }
  return named;
}

/** The times a line of the journal holds: its head's start, a part's, an end, a call sent. */
function timeOf(text: string): number {
  const match = /"(?:startedAt|at)":"([^"]{10,40})"/.exec(text);
  if (match) return Date.parse(match[1]);
  return Number.NaN;
}

/** What a reconciliation reads of the org a run wrote to. */
export interface InFlightTarget {
  /** A query's rows, a page at a time. */
  queryPages(soql: string): AsyncIterable<Record<string, unknown>[]>;
  /** The id of the user the run writes as, who created the run's records. */
  userId(): Promise<string>;
  /** The org's clock now, as it writes a date: what this machine's clock is set to. */
  serverTime?(): Promise<string>;
  /**
   * A Bulk API job read back by its id: its state, and once it has ended,
   * its results (`readJobResults`). Without it, a call sent as a job is
   * looked for in the target as a REST call is.
   */
  readJob?(jobId: string): Promise<JobResultsRead>;
  /** The fields of an object: asked when what a call sent must tell its records from a person's. */
  fieldsOf?(objectApiName: string): Promise<readonly MatchedField[]>;
  /**
   * The other runs of this machine that wrote there in the time of the calls
   * looked for by their records: what one of them names is none of the calls',
   * and what one names none of is nobody's to say.
   */
  otherRuns?: RunsDuring;
}

/**
 * The org a run wrote to, over its connection, as a reconciliation reads it:
 * its records a page at a time, the user the connection is of, its clock.
 *
 * @param otherRuns - The other runs of this machine there (`InFlightTarget.otherRuns`).
 * @param options.leaveOpen - For a read that writes nothing, a removal's
 *   preview: a job left open past its hour of grace is said open, and left
 *   so, where a read of it aborts it otherwise (`readJobResults`).
 */
export function inFlightTargetOf(
  conn: Connection,
  otherRuns: RunsDuring,
  options: { leaveOpen?: true } = {},
): InFlightTarget {
  return {
    otherRuns,
    queryPages: (soql) =>
      cursorPages<Record<string, unknown>>(
        {
          query: async (q) => conn.query<Record<string, unknown>>(q),
          queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
        },
        soql,
      ),
    userId: async () => (await conn.identity()).user_id,
    serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
    // Through the typed adapter, which holds what the org says of a job to an
    // ingest job's states: a state it does not name is not read as one.
    readJob: (jobId) =>
      readJobResults(jsforceBulk(conn), jobId, options.leaveOpen ? { leaveOpen: true } : {}),
    fieldsOf: async (objectApiName) => (await conn.describe(objectApiName)).fields,
  };
}

/** Rows of one object. */
export interface InFlightObjectRows {
  objectApiName: string;
  rows: number;
}

/** A Bulk API job a run had under way that could not be read back: see {@link InFlightReconciliation.jobsNotRead}. */
export interface InFlightJobNotRead {
  objectApiName: string;
  jobId: string;
  /** Its rows not mapped yet. */
  rows: number;
  /** Why it could not be read. */
  reason: string;
  /** Whether the org says it holds no such job. */
  gone?: true;
  /** When its call was sent, on the clock of the machine that sent it, and how far the org's runs ahead. */
  sentAt: number;
  ahead: number;
}

/** A Bulk API job a run had under way that the org has not ended yet: see {@link InFlightReconciliation.underway}. */
export interface InFlightJobUnderway {
  objectApiName: string;
  /** The job, by the id the org gave it. */
  jobId: string;
  /**
   * The rows it holds, not mapped yet: among the uncertain. Those of its call
   * kept out of it are not (`InFlightReconciliation.keptOutOfJobs`).
   */
  rows: number;
  /** Its state as the org says it: `Open`, `UploadComplete` or `InProgress`. */
  state?: string;
  /** The rows the org has processed of it so far. */
  processed?: number;
  /**
   * For a job still open, when its hour of grace ends on the org's clock:
   * a read of it from then aborts it if it is open still (`readJobResults`).
   */
  openUntil?: string;
  /** How long that hour has left, on this machine's clock, as it was read. */
  graceLeftMs?: number;
}

/**
 * What a run says itself of the records it wrote, in its summary or its
 * history entry: of a call whose answer it heard and its journal could not
 * take, the only word there is. The disk full as the call was answered, the
 * journal names the call and none of its records.
 */
export interface HeardAnswers {
  /** What each source id maps onto, and how the run came to it. */
  records: ReadonlyMap<string, { kind: RemapKind; targetId: string }>;
  /** The rows of the calls whose answer the run lost too. */
  lost: ReadonlySet<string>;
  /** The records Bulk API jobs of the run wrote that no row was matched to. */
  unattributed: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>;
}

/**
 * {@link HeardAnswers} of the ids a run kept: its table, and which of them it
 * created or linked to a record the target held; it wrote over the others.
 */
export function heardAnswersOf(kept: {
  table: Readonly<Record<string, string>>;
  created: ReadonlyArray<{ sourceIds: readonly string[] }>;
  existing: readonly string[];
  mayHaveBeenWritten?: ReadonlyArray<{ sourceIds: readonly string[] }>;
  unattributed?: HeardAnswers['unattributed'];
}): HeardAnswers {
  const created = new Set(kept.created.flatMap(({ sourceIds }) => sourceIds));
  const existing = new Set(kept.existing);
  return {
    records: new Map(
      Object.entries(kept.table).map(([sourceId, targetId]) => [
        sourceId,
        {
          kind: created.has(sourceId) ? 'created' : existing.has(sourceId) ? 'existing' : 'updated',
          targetId,
        },
      ]),
    ),
    lost: new Set((kept.mayHaveBeenWritten ?? []).flatMap(({ sourceIds }) => sourceIds)),
    unattributed: kept.unattributed ?? [],
  };
}

/** A call a run had under way that the org may still be running: see {@link InFlightReconciliation.callsUnderway}. */
export interface InFlightCallUnderway {
  objectApiName: string;
  /** Its rows no record of the target was found for: among the uncertain. */
  rows: number;
  /** When it went, by the clock of the machine that sent it. */
  sentAt: string;
  /** When it is over at the latest, by this machine's clock. */
  until: string;
  /** How long that is from when it was looked for. */
  leftMs: number;
}

/** What a reconciliation found of the calls a run had under way when it stopped. */
export interface InFlightReconciliation {
  /** Insert calls the journal names no answer of, nor what the run says of itself. */
  calls: number;
  /**
   * Per object, the records of the calls the run heard the answer of and its
   * journal could not take, as the run names them ({@link HeardAnswers}): now
   * in the journal as the run's, none of them looked for.
   */
  heard?: InFlightObjectRows[];
  /** Per object, the rows found in the target: now in the journal as the run's. */
  found: InFlightObjectRows[];
  /** Per object, the rows not in the target: the resume writes them. */
  notFound: InFlightObjectRows[];
  /**
   * Per object, the rows the target may hold already: written again only
   * when the user says so, each of them may then be there twice.
   */
  uncertain: InFlightObjectRows[];
  /**
   * Per object, the records of the target that hold the values of a row of
   * those, and that nothing says the call wrote rather than a person
   * (`callRowsProven.ts`), or than `runs`, the other runs of this machine
   * that may have written them: theirs until someone says so, they stay.
   */
  alike?: Array<{ objectApiName: string; ids: string[]; runs?: ForgeRunBeside[] }>;
  /** Per object, why the target could not be read: its rows are among the uncertain. */
  unread: Array<{ objectApiName: string; reason: string }>;
  /**
   * The Bulk API jobs still open or running, as the org says them: their
   * rows are among the uncertain, known once the job has ended. Run for real,
   * a resume a few minutes after its run was killed found its job open, 0
   * rows processed, and said only that the target held records it could not
   * tell from them.
   */
  underway?: InFlightJobUnderway[];
  /** The Bulk API jobs that could not be read back, their rows among the uncertain (`jobsStillWriting`). */
  jobsNotRead?: InFlightJobNotRead[];
  /**
   * The calls the org may still be running, sent less than ten minutes
   * before they were looked for by the org's clock (`callStillRunning`): of
   * their rows, those not found are among the uncertain, and known once it
   * is over. A run killed one second after it sent ten contacts and taken up
   * at once found none, wrote them again, and the org wrote the first ten 45
   * seconds later.
   */
  callsUnderway?: InFlightCallUnderway[];
  /**
   * Per object, of the rows not found, those kept out of a Bulk API job the
   * org has not ended, or that could not be read: rows of the same values,
   * which its results could not have told apart, held back for calls of
   * their own that were never sent. The target holds none of them whatever
   * the job writes.
   */
  keptOutOfJobs?: InFlightObjectRows[];
  /**
   * Per object, of the uncertain rows, those of a Bulk API job that ended:
   * which of them a record it wrote is cannot be told, and every record it
   * wrote with an id is in the journal as the run's, under no row
   * (`ForgeRunStore.createdUnattributed`), which a removal takes back.
   */
  ofEndedJobs?: InFlightObjectRows[];
  /**
   * Per object, of those, the rows the journal cannot tell apart: several of
   * them under one key, or one fingerprint, under which the job wrote
   * records. None of those records is linked to a row.
   */
  untold?: InFlightObjectRows[];
  /**
   * Per object, the records Bulk API jobs wrote that no row could be matched
   * to, in the journal as the run's under no row: a removal takes them back.
   */
  unattributed?: InFlightObjectRows[];
  /**
   * Per object, of those, the ones the journal did not name yet: a call left
   * open is read again, and its job says the same records.
   */
  newlyUnattributed?: InFlightObjectRows[];
  /**
   * The source ids of the rows of those calls, each looked for: a call that
   * threw before its answer is among them, and the rows a run's own count
   * says it may have written (`ForgeExecutionResult.mayHaveBeenWritten`) are
   * known once looked for. None when no call was under way.
   */
  lookedFor?: ReadonlySet<string>;
  /**
   * Where the key the rows of those calls are printed under is kept, when it
   * does not read there and some of their rows are uncertain: a journal copied
   * or moved without it recognizes no record of theirs. Put back there, it
   * tells them.
   */
  keyMissing?: string;
}

/** A reconciliation that found no call under way. */
function noCallsInFlight(): InFlightReconciliation {
  return { calls: 0, found: [], notFound: [], uncertain: [], unread: [] };
}

/** Count a row of `objectApiName` in `list`. */
function tally(list: InFlightObjectRows[], objectApiName: string, rows = 1): void {
  if (rows <= 0) return;
  const known = list.find((entry) => entry.objectApiName === objectApiName);
  if (known) known.rows += rows;
  else list.push({ objectApiName, rows });
}

/** A date for a SOQL condition: to the second, as the org dates records. */
function soqlDate(epoch: number): string {
  return new Date(epoch).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** A record of the window no line of the journal names: its id, and its fingerprint under each call's fields. */
interface Candidate {
  id: string;
  /** When the org created it, in epoch milliseconds; NaN when it does not say. */
  created: number;
  fingerprints: Map<string, string>;
  /** Per external id an upsert call of its object matches by, the fingerprint of its value. */
  externalKeys: Set<string>;
  /** Matched to a row. */
  taken: boolean;
}

/**
 * The lines that keep `row` as the record `id` its call created: the record,
 * and the lookups the row went in without, owed to the second pass, as the
 * call's answer would have kept them.
 */
function foundLines(call: SentCall, row: SentRow, id: string): string[] {
  return [
    JSON.stringify([
      'c',
      row.sourceId,
      id,
      call.objectApiName,
      call.owesKept ? FOUND_OWING_KEPT : FOUND_AFTER_STOP,
    ]),
    ...owedLinesOf(call, row, id),
  ];
}

/** The lines that owe the second pass the lookups `row`, written as the record `id`, went in without. */
function owedLinesOf(call: SentCall, row: SentRow, id: string): string[] {
  return row.owes.map(({ field, sourceRefId, insertOnly }) =>
    owedLine({
      objectApiName: call.objectApiName,
      newId: id,
      sourceId: row.sourceId,
      fieldName: field,
      sourceRefId,
      ...(insertOnly ? { insertOnly } : {}),
    }),
  );
}

/**
 * What the journal keeps of the rows it names, read line by line: the lookups
 * each owes, and the last row it says was written, which is the one it stops
 * at when the disk filled up, or the process was killed, before what that row
 * owes was written after it.
 */
class RowsNamed {
  /** The rows of the open calls the run wrote, by source id: the record each became. */
  private readonly written = new Map<string, string>();
  /** The lookups the journal owes a row, as `<source id> <field>`. */
  private readonly owed = new Set<string>();
  /** The rows marked already: see `CUT_OFF_TAG`. */
  private readonly marked = new Set<string>();
  private last: string | undefined;

  /** @param openSources - The source ids of the rows of the open calls. */
  constructor(private readonly openSources: ReadonlySet<string>) {}

  /** The row `mapping` names, on the line `text`: one linked to was not written, and owes nothing. */
  named(text: string, mapping: { sourceId: string; targetId: string }): void {
    if (text.startsWith('["e"')) return;
    this.last = mapping.sourceId;
    // Found after the stop, its line says so itself.
    if (text.endsWith(`"${FOUND_OWING_KEPT}"]`)) this.marked.add(mapping.sourceId);
    if (this.openSources.has(mapping.sourceId)) {
      this.written.set(mapping.sourceId, mapping.targetId);
    }
  }

  /** Any other line of the journal: a lookup owed, a row marked. */
  read(text: string): void {
    const owes = text.startsWith('["o"') || text.startsWith('["w"');
    if (!owes && !text.startsWith(`["${CUT_OFF_TAG}"`)) return;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return;
    }
    if (!Array.isArray(value)) return;
    if (owes) this.owed.add(`${String(value[3])} ${String(value[4])}`);
    else this.marked.add(String(value[1]));
  }

  /** The lines that owe the rows of `calls` the lookups the journal was cut before, and mark the row it stops at. */
  cutOff(calls: readonly SentCall[]): string[] {
    const lines: string[] = [];
    for (const call of calls) {
      for (const row of call.rows) {
        const id = this.written.get(row.sourceId);
        if (id === undefined) continue;
        const owes = row.owes.filter(({ field }) => !this.owed.has(`${row.sourceId} ${field}`));
        lines.push(...owedLinesOf(call, { ...row, owes }, id));
        if (call.owesKept && row.sourceId === this.last && !this.marked.has(row.sourceId)) {
          lines.push(JSON.stringify([CUT_OFF_TAG, row.sourceId]));
        }
      }
    }
    return lines;
  }
}

/**
 * The lines that keep `row` as linked to the record `id` the target held,
 * which it wrote nothing of, or as having written over it, short of the
 * lookups it went in without.
 */
function heldLines(
  call: SentCall,
  row: SentRow,
  id: string,
  kind: 'existing' | 'updated',
): string[] {
  const line = (tag: string): string => JSON.stringify([tag, row.sourceId, id, call.objectApiName]);
  return kind === 'updated' ? [line('u'), ...owedLinesOf(call, row, id)] : [line('e')];
}

/**
 * Keep what `heard` says of the rows of `calls` the journal does not name, and
 * close each call it says the answer of: a row it says nothing of was refused,
 * or never sent. Returns the calls left to look for: those it says nothing of,
 * or lost the answer of a row of. Adds to `lines`, and to what the journal
 * names (`mapped`, `named`).
 */
function withHeardAnswers(
  calls: readonly SentCall[],
  heard: HeardAnswers,
  { mapped, named, lines }: { mapped: Set<string>; named: HashedKeys; lines: string[] },
  outcome: InFlightReconciliation,
): SentCall[] {
  const answered = new Set<string>();
  const left = calls.filter((call) => {
    const told = call.rows.filter(
      ({ sourceId }) => !mapped.has(sourceId) && heard.records.has(sourceId),
    );
    if (told.length === 0) return true;
    for (const row of told) {
      const { kind, targetId } = heard.records.get(row.sourceId)!;
      mapped.add(row.sourceId);
      named.add(targetId.slice(0, 15));
      if (kind !== 'created') {
        lines.push(...heldLines(call, row, targetId, kind));
        continue;
      }
      lines.push(...foundLines(call, row, targetId));
      tally((outcome.heard ??= []), call.objectApiName);
    }
    answered.add(call.objectApiName);
    if (call.rows.some(({ sourceId }) => !mapped.has(sourceId) && heard.lost.has(sourceId))) {
      return true;
    }
    lines.push(JSON.stringify([ANSWERED_TAG, call.callId]));
    return false;
  });
  for (const { objectApiName, ids } of heard.unattributed) {
    if (!answered.has(objectApiName)) continue;
    const newly = ids.filter((id) => !named.has(id.slice(0, 15)));
    if (newly.length === 0) continue;
    lines.unshift(JSON.stringify([UNATTRIBUTED_TAG, objectApiName, newly]));
    for (const id of newly) named.add(id.slice(0, 15));
    tally((outcome.heard ??= []), objectApiName, newly.length);
  }
  return left;
}

/** What a reconciliation made of a call read back by its job. */
interface JobReconciled {
  /** The lines to add to the journal: rows found, records no row was matched to, the call closed. */
  lines: string[];
  /** The target ids it took, found or kept unmatched: none of them a record of another call. */
  taken: string[];
}

/** A call sent as a job, read back by its job: see {@link reconcileByJob}. */
interface JobCall {
  call: SentCall;
  /** The key its rows are printed under; undefined for a journal kept before 1.96.0. */
  key: string | undefined;
  /** Its rows not mapped yet. */
  rows: readonly SentRow[];
  /** The job, by the id the org gave it. */
  jobId: string;
  /** What the org says of it. */
  read: JobResultsRead;
  /**
   * How far the org's clock runs ahead of this machine's, in milliseconds:
   * when the job ended is kept on both.
   */
  ahead: number;
  /** Whether the journal says already when the job ended. */
  endKept: boolean;
}

/**
 * Of `rows`, not mapped yet, those the job `call` went as holds, and those
 * kept out of it: rows of the call that share a key (`jobRowKeys`), to be
 * written by REST once the job had answered, which it never did. A call kept
 * without its rows' keys, or an upsert, tells none apart: all are the job's.
 */
function heldByTheJob(
  call: SentCall,
  rows: readonly SentRow[],
): { inJob: SentRow[]; keptOut: SentRow[] } {
  const perKey = new Map<string, number>();
  if (call.upsertField === undefined) {
    for (const { jobKey } of call.rows) {
      if (jobKey !== undefined) perKey.set(jobKey, (perKey.get(jobKey) ?? 0) + 1);
    }
  }
  const inJob: SentRow[] = [];
  const keptOut: SentRow[] = [];
  for (const row of rows) {
    const shared = row.jobKey !== undefined && (perKey.get(row.jobKey) ?? 0) > 1;
    (shared ? keptOut : inJob).push(row);
  }
  return { inJob, keptOut };
}

/**
 * Read back by its job the call `call`, its rows not mapped yet `rows`.
 *
 * Each result of the job is laid on its row by the key the journal kept of
 * it (`jobRowKeys`), every value the row was sent with, as the run that sent
 * the job laid them: a record it wrote is found, a row it refused or left
 * unprocessed was not written, and the resume writes it. Rows that share a
 * key were kept out of the job as twins, and written by nothing: the resume
 * writes them. Of a journal that kept no key, or of an upsert, the records
 * are matched by the fingerprint over the call's fields, or by the value of
 * the external id, a record it created and not one it wrote over, one for one.
 *
 * Several rows under one key or fingerprint under which the job wrote
 * records are linked to none of those records, which are kept as the run's
 * without a row, and said (`untold`). A record the job wrote under no row's
 * key leaves uncertain the rows no result was laid on: it may be one of them,
 * its cells not what the run sent. The call is closed once every row is
 * found or known not written; and once the job has ended, when it did is kept
 * ({@link jobEndedLine}).
 *
 * @param named - The records the journal names: none of them the job's to match.
 * @param unattributed - Those of them named as the run's under no row
 *   (`createdUnattributed`), by an earlier reconciliation of this call: the
 *   job's still, matched again, and not named a second time.
 */
function reconcileByJob(
  job: JobCall,
  named: HashedKeys,
  unattributed: HashedKeys,
  outcome: InFlightReconciliation,
): JobReconciled {
  const { call, rows, read } = job;
  const { objectApiName } = call;
  const closed = JSON.stringify([ANSWERED_TAG, call.callId]);
  if (read.state === 'never-closed') {
    // Never closed, it wrote nothing: the resume writes its rows.
    tally(outcome.notFound, objectApiName, rows.length);
    return { lines: [closed], taken: [] };
  }
  if (read.state === 'running' || read.state === 'unread') {
    // What the job does with its rows is not known yet; those kept out of it
    // never left. Live, a refusal said 3 476 rows had gone in a job of 2 206.
    const { inJob, keptOut } = heldByTheJob(call, rows);
    tally(outcome.uncertain, objectApiName, inJob.length);
    if (keptOut.length > 0) {
      tally(outcome.notFound, objectApiName, keptOut.length);
      tally((outcome.keptOutOfJobs ??= []), objectApiName, keptOut.length);
    }
    if (read.state === 'unread') {
      outcome.unread.push({ objectApiName, reason: read.reason });
      (outcome.jobsNotRead ??= []).push({
        objectApiName,
        jobId: job.jobId,
        rows: inJob.length,
        reason: read.reason,
        ...(read.gone ? { gone: true } : {}),
        sentAt: call.at,
        ahead: job.ahead,
      });
      return { lines: [], taken: [] };
    }
    (outcome.underway ??= []).push({
      objectApiName,
      jobId: job.jobId,
      rows: inJob.length,
      ...(read.info ? { state: read.info.state } : {}),
      ...(read.info?.numberRecordsProcessed !== undefined
        ? { processed: read.info.numberRecordsProcessed }
        : {}),
      ...(read.openUntil ? { openUntil: read.openUntil } : {}),
      ...(read.graceLeftMs !== undefined ? { graceLeftMs: read.graceLeftMs } : {}),
    });
    return { lines: [], taken: [] };
  }
  const reconciled =
    call.upsertField === undefined && rows.every((row) => row.jobKey !== undefined)
      ? byRowKeys(call, rows, read.results, named, unattributed, outcome, job.key)
      : byFingerprints(call, rows, read.results, named, unattributed, outcome, job.key);
  // What the job wrote, it wrote after the journal's last line: the part
  // that sent it ends no earlier than the job, as the org dated its end.
  const orgEnd = Date.parse(read.info.systemModstamp ?? '');
  if (!job.endKept && reconciled.taken.length > 0 && Number.isFinite(orgEnd)) {
    reconciled.lines.unshift(
      jobEndedLine(
        call.callId,
        job.jobId,
        new Date(orgEnd).toISOString(),
        new Date(orgEnd - job.ahead).toISOString(),
      ),
    );
  }
  return reconciled;
}

/**
 * The rows of `call` read back by the key each was sent with (`jobRowKeys`):
 * see {@link reconcileByJob}.
 */
function byRowKeys(
  call: SentCall,
  rows: readonly SentRow[],
  results: JsforceIngestJobResults,
  named: HashedKeys,
  unattributed: HashedKeys,
  outcome: InFlightReconciliation,
  printedUnder: string | undefined,
): JobReconciled {
  const { objectApiName } = call;
  /** Per key, the records the job wrote under it that no line names yet. */
  const wrote = new Map<string, string[]>();
  /** Keys under which the job wrote a record and gave no id of it. */
  const wroteUnnamed = new Set<string>();
  for (const result of results.successfulResults ?? []) {
    const id = result['sf__Id'];
    const key = resultRowKey(result, printedUnder);
    if (typeof id !== 'string' || !RECORD_ID.test(id)) {
      wroteUnnamed.add(key);
      continue;
    }
    const known = id.slice(0, 15);
    if (named.has(known) && !unattributed.has(known)) continue;
    wrote.set(key, [...(wrote.get(key) ?? []), id]);
  }
  /** Keys of the rows the job refused, or did not process: not written. */
  const notWritten = new Set<string>();
  const unprocessed = results.unprocessedRecords;
  for (const result of [
    ...(results.failedResults ?? []),
    ...(Array.isArray(unprocessed) ? unprocessed : []),
  ]) {
    notWritten.add(resultRowKey(result, printedUnder));
  }
  const byKey = new Map<string, SentRow[]>();
  for (const row of rows) {
    const key = row.jobKey ?? '';
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  const lines: string[] = [];
  const taken: string[] = [];
  const unmatched: string[] = [];
  /** The rows no result was laid on: none written, unless the job wrote a record no row is. */
  let noResult = 0;
  let doubtful = false;
  /** Rows uncertain whose every record the journal names. */
  let ofEnded = 0;
  for (const [key, same] of byKey) {
    const holding = wrote.get(key) ?? [];
    wrote.delete(key);
    const unnamed = wroteUnnamed.delete(key);
    if (same.length === 1 && holding.length === 1 && !unnamed) {
      lines.push(...foundLines(call, same[0], holding[0]));
      taken.push(holding[0]);
      tally(outcome.found, objectApiName);
      continue;
    }
    if (holding.length > 0 || unnamed) {
      // Several rows under one key, or one row two records echo: which
      // record is which row cannot be told. Linked to none, and said.
      tally(outcome.uncertain, objectApiName, same.length);
      if (same.length > 1) tally((outcome.untold ??= []), objectApiName, same.length);
      if (!unnamed) ofEnded += same.length;
      unmatched.push(...holding);
      doubtful = true;
      continue;
    }
    // Rows that share a key were kept out of the job as twins, and a row the
    // job refused or left unprocessed wrote nothing: the resume writes them.
    if (same.length > 1 || notWritten.has(key)) {
      tally(outcome.notFound, objectApiName, same.length);
      continue;
    }
    noResult += same.length;
  }
  // A record the job wrote under no row's key is the run's, under no row: a
  // row no result was laid on may be it, and is never written a second time.
  let unexplained = wroteUnnamed.size > 0;
  for (const ids of wrote.values()) {
    unmatched.push(...ids);
    if (ids.length > 0) unexplained = true;
  }
  if (noResult > 0) {
    tally(unexplained ? outcome.uncertain : outcome.notFound, objectApiName, noResult);
    if (unexplained) {
      doubtful = true;
      if (wroteUnnamed.size === 0) ofEnded += noResult;
    }
  }
  if (ofEnded > 0) tally((outcome.ofEndedJobs ??= []), objectApiName, ofEnded);
  lines.push(...closingLines(call, unmatched, unattributed, doubtful, outcome));
  return { lines, taken: [...taken, ...unmatched] };
}

/**
 * The lines that end a reconciliation of `call` by its job: the records it
 * wrote that no row was matched to, as the run's, those an earlier
 * reconciliation named left out; and, once no row is doubtful, the line that
 * closes the call. A call left open is read again, and its job says the same.
 */
function closingLines(
  call: SentCall,
  unmatched: readonly string[],
  unattributed: HashedKeys,
  doubtful: boolean,
  outcome: InFlightReconciliation,
): string[] {
  if (unmatched.length > 0) {
    tally((outcome.unattributed ??= []), call.objectApiName, unmatched.length);
  }
  const newly = unmatched.filter((id) => !unattributed.has(id.slice(0, 15)));
  if (newly.length > 0) {
    tally((outcome.newlyUnattributed ??= []), call.objectApiName, newly.length);
  }
  return [
    ...(newly.length > 0 ? [JSON.stringify([UNATTRIBUTED_TAG, call.objectApiName, newly])] : []),
    ...(doubtful ? [] : [JSON.stringify([ANSWERED_TAG, call.callId])]),
  ];
}

/**
 * The rows of `call` read back by their fingerprint over the call's fields,
 * or for an upsert by the value of its external id: a journal that kept no
 * key of its rows. See {@link reconcileByJob}.
 */
function byFingerprints(
  call: SentCall,
  rows: readonly SentRow[],
  results: JsforceIngestJobResults,
  named: HashedKeys,
  unattributed: HashedKeys,
  outcome: InFlightReconciliation,
  printedUnder: string | undefined,
): JobReconciled {
  const { objectApiName } = call;
  const upsertField = call.upsertField;
  /** Per fingerprint, the records the job created under it that no line names yet. */
  const held = new Map<string, string[]>();
  for (const result of results.successfulResults ?? []) {
    const id = result['sf__Id'];
    if (typeof id !== 'string' || !RECORD_ID.test(id)) continue;
    const key = id.slice(0, 15);
    if (named.has(key) && !unattributed.has(key)) continue;
    // A record an upsert wrote over was the target's before the run: not its own.
    if (upsertField !== undefined && String(result['sf__Created']).toLowerCase() !== 'true') {
      continue;
    }
    const fingerprint =
      upsertField !== undefined
        ? externalIdKey(result, upsertField, printedUnder)
        : rowFingerprint(result, call.fields, printedUnder);
    held.set(fingerprint, [...(held.get(fingerprint) ?? []), id]);
  }
  const byKey = new Map<string, SentRow[]>();
  for (const row of rows) {
    const key = upsertField !== undefined ? (row.externalKey ?? '') : row.fingerprint;
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  const lines: string[] = [];
  const taken: string[] = [];
  const unmatched: string[] = [];
  /** The rows no record of the job carries the fingerprint of. */
  let unfound = 0;
  let doubtful = false;
  for (const [key, same] of byKey) {
    const holding = key === '' ? [] : (held.get(key) ?? []);
    held.delete(key);
    if (holding.length === 0) {
      unfound += same.length;
      continue;
    }
    if (same.length === 1 && holding.length === 1) {
      lines.push(...foundLines(call, same[0], holding[0]));
      taken.push(holding[0]);
      tally(outcome.found, objectApiName);
      continue;
    }
    // Which row each record is cannot be told: the rows may be there, and
    // the records are the run's all the same. Several rows under one
    // fingerprint are said so: live, the three fields every one of 2 522
    // cases filled held the same values on all of them.
    tally(outcome.uncertain, objectApiName, same.length);
    tally((outcome.ofEndedJobs ??= []), objectApiName, same.length);
    if (same.length > 1) tally((outcome.untold ??= []), objectApiName, same.length);
    unmatched.push(...holding);
    doubtful = true;
  }
  // Records the job wrote under no row's fingerprint are the run's, under no
  // row. A job's results echo the cells it was sent, so such a record is a
  // row whose cells the fingerprint did not find again: any row no record was
  // found for may be it, and stays uncertain — never written a second time —
  // as a row the window cannot explain does. With none, a row no record was
  // found for was refused, left unprocessed, kept out of the job, or an
  // upsert that wrote over a record the target held: the resume writes it.
  let unexplained = false;
  for (const ids of held.values()) {
    unmatched.push(...ids);
    if (ids.length > 0) unexplained = true;
  }
  if (unfound > 0) {
    tally(unexplained ? outcome.uncertain : outcome.notFound, objectApiName, unfound);
    if (unexplained) {
      doubtful = true;
      tally((outcome.ofEndedJobs ??= []), objectApiName, unfound);
    }
  }
  lines.push(...closingLines(call, unmatched, unattributed, doubtful, outcome));
  return { lines, taken: [...taken, ...unmatched] };
}

/**
 * The insert calls the journal `file` names no answer of: read without the
 * target, to know whether a reconciliation has anything to look for.
 */
export function callsInFlight(file: RunFile): number {
  return unansweredCalls(file).size;
}

/** The objects of the calls {@link callsInFlight} counts, each once, in the order they went. */
export function objectsInFlight(file: RunFile): string[] {
  return [...new Set([...unansweredCalls(file).values()].map(({ call }) => call.objectApiName))];
}

/** The calls the journal names no answer of, by id, each with the Bulk API job it went as, if one. */
function unansweredCalls(file: RunFile): Map<string, { call: SentCall; job?: string }> {
  const open = new Map<string, { call: SentCall; job?: string }>();
  for (const line of journalLines(file)) {
    const answered = answeredCallOf(line.text);
    if (answered !== undefined) {
      open.delete(answered);
      continue;
    }
    const job = jobOf(line.text);
    if (job) {
      const sent = open.get(job.callId);
      if (sent) sent.job = job.jobId;
      continue;
    }
    const call = line.text.startsWith(`["${SENT_TAG}"`) ? sentCallOf(line.text) : undefined;
    if (call) open.set(call.callId, { call });
  }
  return open;
}

/** An insert or upsert call a run sent that its journal names no answer of: see {@link openCallsOf}. */
export interface OpenInsertCall {
  objectApiName: string;
  /** Its rows that no line of the journal names a record of. */
  rows: number;
  /** When it went, by the clock of the machine that sent it. */
  at: string;
  /** The Bulk API job it went as, when it went as one. */
  job?: string;
}

/**
 * The insert calls the journal `file` names no answer of, in the order they
 * went, each with the rows of it no record is named of: what the target may
 * hold of the run that no list of its records counts. A call whose every row
 * is named, the run stopped before it closed it, leaves nothing unknown.
 *
 * @param named - Rows whose record is known from elsewhere, by source id.
 */
export function openCallsOf(
  file: RunFile,
  named: ReadonlySet<string> = new Set(),
): OpenInsertCall[] {
  return openRowsOf(file, named).map(({ call, job, sourceIds }) => ({
    objectApiName: call.objectApiName,
    rows: sourceIds.length,
    at: new Date(call.at).toISOString(),
    ...(job !== undefined ? { job } : {}),
  }));
}

/**
 * The rows of those calls no record is named of, by object: what a clone of
 * the same rows makes again. Of the calls sent since `since` alone, when it is
 * given: those of the last part of a run are not the part's before it.
 */
export function rowsUnansweredIn(
  file: RunFile,
  since?: string,
): Array<{ objectApiName: string; sourceIds: string[] }> {
  const from = since === undefined ? -Infinity : Date.parse(since);
  return openRowsOf(file)
    .filter(({ call }) => call.at >= from)
    .map(({ call, sourceIds }) => ({ objectApiName: call.objectApiName, sourceIds }));
}

/** Each call the journal names no answer of, with those of its rows no record is named of; none but has some. */
function openRowsOf(
  file: RunFile,
  named: ReadonlySet<string> = new Set(),
): Array<{ call: SentCall; job?: string; sourceIds: string[] }> {
  const open = unansweredCalls(file);
  if (open.size === 0) return [];
  const unnamed = new Set(
    [...open.values()].flatMap(({ call }) => call.rows.map((row) => row.sourceId)),
  );
  for (const line of journalLines(file)) {
    const mapping = mappingOf(line.text);
    if (mapping) unnamed.delete(mapping.sourceId);
  }
  for (const sourceId of named) unnamed.delete(sourceId);
  return [...open.values()].flatMap(({ call, job }) => {
    const sourceIds = call.rows
      .map((row) => row.sourceId)
      .filter((sourceId) => unnamed.has(sourceId));
    return sourceIds.length > 0 ? [{ call, sourceIds, ...(job !== undefined ? { job } : {}) }] : [];
  });
}

/**
 * When the journal `file` says each of the rows `sourceIds` names was sent,
 * by source id, in epoch milliseconds on the clock of the machine that ran it:
 * from its first call to the last call the journal had seen go when the last
 * of its own was answered. A call's answer carries no time: it came no
 * sooner than that. A Bulk API job writes for minutes with no other call
 * going: the rows of one are sent until the first time the journal gives
 * after its answer.
 */
export function rowsSentIn(
  file: RunFile,
  sourceIds: ReadonlySet<string>,
): Map<string, { from: number; to: number }> {
  const spans = new Map<string, { from: number; to: number }>();
  /** The calls under way, each with those of its rows asked about. */
  const open = new Map<string, string[]>();
  const jobs = new Set<string>();
  /** The rows of the jobs answered since the last time the journal gave. */
  let ofJobs: string[] = [];
  let last = Number.NEGATIVE_INFINITY;
  const until = (sourceIds: readonly string[]): void => {
    for (const sourceId of sourceIds) {
      const span = spans.get(sourceId);
      if (span) span.to = Math.max(span.to, last);
    }
  };
  for (const line of journalLines(file)) {
    const answered = answeredCallOf(line.text);
    if (answered !== undefined) {
      const rows = open.get(answered) ?? [];
      if (jobs.has(answered)) ofJobs = ofJobs.concat(rows);
      else until(rows);
      open.delete(answered);
      continue;
    }
    const job = jobOf(line.text);
    if (job && open.has(job.callId)) jobs.add(job.callId);
    const call = sentCallOf(line.text);
    const at =
      call?.at ??
      Date.parse(/^\{"(?:end|part)":.*"(?:at|startedAt)":"([^"]+)"/.exec(line.text)?.[1] ?? '');
    if (!Number.isFinite(at)) continue;
    last = Math.max(last, at);
    until(ofJobs);
    ofJobs = [];
    if (!call) continue;
    const asked = call.rows.flatMap((row) => (sourceIds.has(row.sourceId) ? [row.sourceId] : []));
    if (asked.length === 0) continue;
    open.set(call.callId, asked);
    for (const sourceId of asked) {
      const span = spans.get(sourceId);
      spans.set(sourceId, {
        from: Math.min(span?.from ?? call.at, call.at),
        to: Math.max(span?.to ?? call.at, call.at),
      });
    }
  }
  return spans;
}

/**
 * Look for the rows of the insert calls the journal names no answer of in
 * the target, and keep in the journal what was found: a line per row found,
 * as a record the run created, and, for each call whose every row is found
 * or known not to be there, a line that closes it. A row not found is known
 * not to be there only once the org can no longer be running its call
 * (`callStillRunning`). Lines added at the end of
 * the journal, before the part that takes the run up begins: the rows found
 * are the part's that sent them, which a removal of the run takes back.
 *
 * A journal kept before calls were journaled has none: nothing is read of
 * the target, and nothing written.
 *
 * @param file - The journal, opened to add to.
 * @param target - The org the run wrote to.
 * @param now - This machine's clock, set against the org's.
 * @param heard - What the run says itself of the records it wrote, taken at
 *   its word for the calls it heard the answer of ({@link HeardAnswers}): the
 *   records of a call its journal was cut before were looked for by their
 *   values, and those the target had changed as it saved them were left there,
 *   named by nothing, with the summary that named them in hand.
 */
export async function reconcileInFlight(
  file: RunFile,
  target: InFlightTarget,
  now: () => Date = () => new Date(),
  heard?: HeardAnswers,
): Promise<InFlightReconciliation> {
  const outcome = noCallsInFlight();
  // The calls left open, the jobs they went as, and the journal's last time.
  const open = new Map<string, { offset: number; length: number; sends: number[] }>();
  const jobs = new Map<string, string>();
  /** Of the calls of feed items left open, what each says of its rows: see {@link writtenAside}. */
  const feedPosts = new Map<string, string[]>();
  /** The calls whose job the journal says when it ended. */
  const ended = new Set<string>();
  let last = Number.NEGATIVE_INFINITY;
  const clock: ClockReading[] = [];
  for (const line of journalLines(file)) {
    const read = clockOf(line.text);
    if (read) {
      clock.push(read);
      continue;
    }
    const answered = answeredCallOf(line.text);
    if (answered !== undefined) {
      open.delete(answered);
      feedPosts.delete(answered);
      continue;
    }
    const job = jobOf(line.text);
    if (job) {
      jobs.set(job.callId, job.jobId);
      continue;
    }
    const feedCall = feedCallOf(line.text);
    if (feedCall) {
      feedPosts.set(feedCall.callId, feedCall.posts);
      continue;
    }
    const endedCall = jobEndedOf(line.text);
    if (endedCall !== undefined) {
      ended.add(endedCall);
      continue;
    }
    if (line.text.startsWith(`["${SENT_TAG}"`)) {
      const call = sentCallOf(line.text);
      if (call) {
        // Of a call that went several times, a line each: the last tells when
        // it may end, and what any created is looked for from the first.
        const sends = [...(open.get(call.callId)?.sends ?? []), call.at];
        open.set(call.callId, { offset: line.offset, length: line.length, sends });
        last = Math.max(last, call.at);
      }
      continue;
    }
    if (line.text.startsWith('{')) {
      const at = timeOf(line.text);
      if (Number.isFinite(at)) last = Math.max(last, at);
    }
  }
  if (open.size === 0) {
    file.key.forget();
    return outcome;
  }
  const unanswered: SentCall[] = [];
  for (const { offset, length } of open.values()) {
    const call = sentCallOf(file.read(offset, length).toString('utf8'));
    if (call) unanswered.push(call);
  }
  const objects = new Set(unanswered.map((call) => call.objectApiName));
  const openSources = new Set(unanswered.flatMap((call) => call.rows.map((row) => row.sourceId)));
  outcome.lookedFor = openSources;
  // What the journal names already: the rows of the open calls it mapped —
  // their answer came in, and the line that closes their call did not —
  // and, of their objects, every record it names, which is none of theirs.
  const mapped = new Set<string>();
  const named = new HashedKeys();
  // The records a job wrote that no row was matched to, as the run kept
  // them: none of them a record of a call looked for in the window, and a
  // call read again by its job matches them again.
  const unattributed = new HashedKeys();
  const rowsNamed = new RowsNamed(openSources);
  for (const line of journalLines(file)) {
    const kept = unattributedOf(line.text);
    if (kept) {
      if (objects.has(kept.object)) {
        for (const id of kept.ids) {
          named.add(id.slice(0, 15));
          unattributed.add(id.slice(0, 15));
        }
      }
      continue;
    }
    const mapping = mappingOf(line.text);
    if (!mapping) {
      rowsNamed.read(line.text);
      continue;
    }
    rowsNamed.named(line.text, mapping);
    if (openSources.has(mapping.sourceId)) mapped.add(mapping.sourceId);
    if (mapping.object === '' || objects.has(mapping.object)) {
      named.add(mapping.targetId.slice(0, 15));
    }
  }

  const lines = rowsNamed.cutOff(unanswered);
  const calls = heard
    ? withHeardAnswers(unanswered, heard, { mapped, named, lines }, outcome)
    : unanswered;
  outcome.calls = calls.length;

  // The key their rows are printed under. Lost, the prints are of nothing one
  // can make again: made under another, none is any row's, and what the org
  // holds of them is said uncertain.
  const kept = keyKept(file);
  const underKey = kept ?? newPrintKey();
  const keyOf = (call: SentCall): string | undefined => (keyed(call) ? underKey : undefined);

  // This machine's clock against the org's: a call's records are dated by the
  // org. As the run kept the two (`journalClock`), or, for one that kept no
  // reading, as they stand now — which says too whether the org may still be
  // running a call looked for by its records.
  const readJob = target.readJob?.bind(target);
  const byRecords = calls.some((call) => !readJob || !jobs.has(call.callId));
  let gapNow: number | undefined;
  if ((clock.length === 0 || byRecords) && target.serverTime) {
    try {
      const before = now().getTime();
      const orgNow = Date.parse(await target.serverTime());
      if (Number.isFinite(orgNow)) gapNow = orgNow - (before + now().getTime()) / 2;
    } catch {
      // Untold: this machine's clock stands for the org's, give or take the lead.
    }
  }
  const ahead = (at: number): number => aheadAt(clock, at) ?? gapNow ?? 0;
  let user: string | undefined;
  let userUnread: string | undefined;

  /** The calls the org may still be running, by id. */
  const running = new Map<string, InFlightCallUnderway>();
  // The calls sent as jobs first, each read back by its job: what they took
  // is no record for the calls looked for in the window to match.
  const byJob = new Set<string>();
  if (readJob) {
    for (const call of calls) {
      const jobId = jobs.get(call.callId);
      if (jobId === undefined) continue;
      byJob.add(call.callId);
      const rows = call.rows.filter((row) => !mapped.has(row.sourceId));
      if (rows.length === 0) {
        lines.push(JSON.stringify([ANSWERED_TAG, call.callId]));
        continue;
      }
      const reconciled = reconcileByJob(
        {
          call,
          rows,
          jobId,
          read: await readJob(jobId),
          ahead: ahead(call.at),
          endKept: ended.has(call.callId),
          key: keyOf(call),
        },
        named,
        unattributed,
        outcome,
      );
      lines.push(...reconciled.lines);
      for (const id of reconciled.taken) named.add(id.slice(0, 15));
    }
  }

  /** When each send of a call went, its line dating the last. */
  const sendsOf = ({ callId, at }: { callId: string; at: number }): number[] =>
    open.get(callId)?.sends ?? [at];

  // The runs of this machine beside the calls looked for by their records.
  // The same rows cloned again, the first call having written nothing, left
  // records of the same values, in one save, that the first run took for its
  // own: its resume linked to them and its removal deleted them. What a run
  // names is none of the calls'.
  const beside = await runsBesideThose(
    calls
      .filter(({ callId }) => !byJob.has(callId))
      .filter(({ rows }) => rows.some(({ sourceId }) => !mapped.has(sourceId)))
      .map((call) => callSpan(call.at, call.at + ahead(call.at), sendsOf(call)[0])),
    target,
  );
  for (const run of beside) for (const id of createdBy(run)) named.add(id.slice(0, 15));

  for (const objectApiName of objects) {
    const ofObject = calls.filter(
      (call) => call.objectApiName === objectApiName && !byJob.has(call.callId),
    );
    if (ofObject.length === 0) continue;
    const rowsLeft = ofObject.map((call) => ({
      call,
      rows: call.rows.filter((row) => !mapped.has(row.sourceId)),
    }));
    const left = rowsLeft.reduce((sum, { rows }) => sum + rows.length, 0);
    if (left === 0) {
      for (const { call } of rowsLeft) lines.push(JSON.stringify([ANSWERED_TAG, call.callId]));
      continue;
    }
    // Read before the records are: a call that ends in between is looked for
    // again, where one taken for over then would have its rows written twice.
    const machineNow = now().getTime();
    const orgNow = machineNow + (gapNow ?? ahead(machineNow));
    /** Name `call` among those the org may still be running, `rows` of its rows not found; false once it is over. */
    const mayStillRun = (call: SentCall, rows = 1): boolean => {
      const leftMs = callLeftMs(call.at + ahead(call.at), orgNow);
      if (leftMs === 0) return false;
      const named = running.get(call.callId);
      if (named) named.rows += rows;
      else {
        running.set(call.callId, {
          objectApiName,
          rows,
          sentAt: new Date(call.at).toISOString(),
          until: endsAt(leftMs, machineNow),
          leftMs,
        });
      }
      return true;
    };
    /** What the rows of `call` are printed over, and under a key or not. */
    const setOf = (call: SentCall): string =>
      `${keyed(call) ? KEYED : ''} ${call.fields.join(',')}`;
    const fieldSets = new Map<string, { fields: string[]; key: string | undefined }>();
    for (const call of ofObject) {
      fieldSets.set(setOf(call), { fields: call.fields, key: keyOf(call) });
    }
    /** The external ids the upsert calls of the object match by, and the keys each is printed under. */
    const upsertCalls = ofObject.flatMap((call) =>
      call.upsertField ? [{ field: call.upsertField, key: keyOf(call) }] : [],
    );
    const upsertFields = [...new Set(upsertCalls.map(({ field }) => field))];
    const fields = [
      ...new Set([...ofObject.flatMap((call) => call.fields), ...upsertFields]),
    ].sort();
    // A run that writes the source's audit fields dates its records by the
    // source and names their creator from it: the system stamp is the org's
    // own, and the user is told by the fingerprint then.
    const stamped = fields.includes('CreatedDate');
    let candidates: Candidate[];
    try {
      if (user === undefined && userUnread === undefined) {
        try {
          user = await target.userId();
        } catch (err: unknown) {
          userUnread = extractErrorMessage(err);
        }
      }
      if (user === undefined)
        throw new Error(`the user the run writes as is not known: ${userUnread}`);
      const firsts = ofObject.map((call) => sendsOf(call)[0]);
      const from = Math.min(...firsts.map((at) => at + ahead(at))) - IN_FLIGHT_LEAD_MS;
      const to = last + ahead(last) + IN_FLIGHT_TRAIL_MS;
      const dated = stamped ? 'SystemModstamp' : 'CreatedDate';
      const by = fields.includes('CreatedById') ? '' : `CreatedById = '${user}' AND `;
      /** The window's records, but those the platform wrote aside where it is told by which. */
      const read = async (aside?: WrittenAside): Promise<Candidate[]> => {
        const columns = new Set(['Id', dated, ...fields, ...(aside ? [aside.column] : [])]);
        const soql =
          `SELECT ${[...columns].join(', ')} ` +
          `FROM ${assertSoqlIdentifier(objectApiName)} ` +
          `WHERE ${by}${dated} >= ${soqlDate(from)} AND ${dated} <= ${soqlDate(to)} ORDER BY Id`;
        const records: Candidate[] = [];
        for await (const page of target.queryPages(soql)) {
          for (const record of page) {
            const id = record['Id'];
            if (typeof id !== 'string' || !RECORD_ID.test(id)) continue;
            if (named.has(id.slice(0, 15))) continue;
            if (aside?.is(record)) continue;
            const fingerprints = new Map<string, string>();
            for (const [set, { fields, key }] of fieldSets) {
              fingerprints.set(set, rowFingerprint(record, fields, key));
            }
            const externalKeys = new Set<string>();
            for (const { field, key } of upsertCalls) {
              externalKeys.add(`${field} ${externalIdKey(record, field, key)}`);
            }
            const created = Date.parse(String(record[dated]));
            records.push({ id, created, fingerprints, externalKeys, taken: false });
          }
        }
        return records;
      };
      // An org without person accounts refuses the column that tells their
      // contacts, by its name.
      const aside = writtenAside(objectApiName, ofObject, feedPosts);
      candidates = await read(aside).catch((err: unknown) => {
        if (!aside || !extractErrorMessage(err).includes(aside.column)) throw err;
        return read();
      });
    } catch (err: unknown) {
      outcome.unread.push({ objectApiName, reason: extractErrorMessage(err) });
      tally(outcome.uncertain, objectApiName, left);
      for (const { call, rows } of rowsLeft) if (rows.length > 0) mayStillRun(call, rows.length);
      continue;
    }
    candidates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // The records under each fingerprint, per set of fields, in the order of their ids.
    const index = new Map<string, Map<string, Candidate[]>>();
    for (const key of fieldSets.keys()) {
      const byFingerprint = new Map<string, Candidate[]>();
      for (const candidate of candidates) {
        const fingerprint = candidate.fingerprints.get(key) ?? '';
        const same = byFingerprint.get(fingerprint) ?? [];
        same.push(candidate);
        byFingerprint.set(fingerprint, same);
      }
      index.set(key, byFingerprint);
    }

    let tells: Promise<readonly MatchedField[]> | undefined;
    /**
     * Keep each row of `call` matched to a record as that record, which the
     * call created: see `foundLines`. Returns how many it may not have: those
     * records may be a person's, or another run's that names none and may have
     * been writing as the org made them, and stay where they are.
     */
    const found = async (
      call: SentCall,
      matched: ReadonlyArray<{ row: SentRow; candidate: Candidate }>,
    ): Promise<number> => {
      const rows = rowsLeft.find((one) => one.call === call)?.rows.length ?? 0;
      const went = call.at + ahead(call.at);
      const sends = sendsOf(call);
      const during = callSpan(call.at, went, sends[0]);
      const near = beside.filter((run) => mayHaveWritten(run, objectApiName, during));
      /** The other runs that may have made each record: with one, nothing says the call did. */
      const theirs = new Map(
        matched.map(({ candidate }) => {
          const made = madeSpan(candidate.created, went - call.at, during, stamped);
          return [candidate, runsThatMayHaveWritten(near, objectApiName, made)];
        }),
      );
      const written = matched.every(({ candidate }) => theirs.get(candidate)?.length)
        ? []
        : await writtenByTheCall(
            matched.map((match) => ({ ...match, created: match.candidate.created })),
            {
              rows,
              went: sends[0] + (went - call.at),
              sends: sends.map((at) => at + (went - call.at)),
              clockKept: aheadAt(clock, call.at) !== undefined,
              tells: async () => {
                if (call.upsertField !== undefined) return true;
                tells ??= Promise.resolve(target.fieldsOf?.(objectApiName) ?? []).catch(() => []);
                return tellsRecords(call.fields, await tells);
              },
            },
          );
      for (const { row, candidate } of written) {
        if (theirs.get(candidate)?.length) continue;
        candidate.taken = true;
        lines.push(...foundLines(call, row, candidate.id));
        tally(outcome.found, objectApiName);
      }
      const notTheCalls = matched.filter(({ candidate }) => !candidate.taken);
      for (const { candidate } of notTheCalls) {
        const runs = theirs.get(candidate) ?? [];
        addAlike((outcome.alike ??= []), objectApiName, [candidate.id], runs);
      }
      return notTheCalls.length;
    };

    const doubtful = new Set<string>();
    // The upsert calls first, each row by the value of the external id it
    // matches on, which the target holds one record of at most: a record of
    // the window carrying it is the one the row created, and a row none
    // carries created nothing — it wrote over a record the target held before
    // the run, which stays, or it wrote nothing. Neither is the run's to take.
    for (const { call, rows } of rowsLeft) {
      const field = call.upsertField;
      if (field === undefined) continue;
      const held = new Map<string, Candidate[]>();
      for (const candidate of candidates) {
        if (candidate.taken) continue;
        for (const each of candidate.externalKeys) {
          if (!each.startsWith(`${field} `)) continue;
          const key = each.slice(field.length + 1);
          held.set(key, [...(held.get(key) ?? []), candidate]);
        }
      }
      /** Whether a record of the window may be one of the rows, which no print tells: their key is lost. */
      const untold =
        kept === undefined && keyed(call) && candidates.some((candidate) => !candidate.taken);
      const byKey = new Map<string, SentRow[]>();
      for (const row of rows) {
        const key = row.externalKey ?? '';
        byKey.set(key, [...(byKey.get(key) ?? []), row]);
      }
      const matched: Array<{ row: SentRow; candidate: Candidate }> = [];
      for (const [key, same] of byKey) {
        const holding = key === '' ? [] : (held.get(key) ?? []);
        // A value two rows share, two records carry, or a row kept without
        // one: which is which cannot be told.
        if (key === '' || same.length > 1 || holding.length > 1) {
          tally(outcome.uncertain, objectApiName, same.length);
          doubtful.add(call.callId);
          mayStillRun(call, same.length);
          continue;
        }
        if (holding.length === 1) matched.push({ row: same[0], candidate: holding[0] });
        else if (mayStillRun(call) || untold) {
          tally(outcome.uncertain, objectApiName);
          doubtful.add(call.callId);
        } else tally(outcome.notFound, objectApiName);
      }
      const unproven = await found(call, matched);
      if (unproven > 0) {
        tally(outcome.uncertain, objectApiName, unproven);
        doubtful.add(call.callId);
        mayStillRun(call, unproven);
      }
    }

    // Each insert call's rows matched in turn, to the records left unmatched.
    const unmatched: SentCall[] = [];
    for (const { call, rows } of rowsLeft) {
      if (call.upsertField !== undefined) continue;
      const key = setOf(call);
      const byFingerprint = new Map<string, SentRow[]>();
      for (const row of rows) {
        const same = byFingerprint.get(row.fingerprint) ?? [];
        same.push(row);
        byFingerprint.set(row.fingerprint, same);
      }
      const matched: Array<{ row: SentRow; candidate: Candidate }> = [];
      for (const [fingerprint, same] of byFingerprint) {
        const held = (index.get(key)?.get(fingerprint) ?? []).filter(
          (candidate) => !candidate.taken,
        );
        if (held.length > same.length) {
          // More records than rows under the fingerprint: which are the
          // call's cannot be told.
          for (let row = 0; row < same.length; row++) unmatched.push(call);
          doubtful.add(call.callId);
          continue;
        }
        // As many or fewer: the call's, in the order it sent them, which is
        // the order the org created them in.
        held.forEach((candidate, index) => matched.push({ row: same[index], candidate }));
        for (let row = held.length; row < same.length; row++) unmatched.push(call);
      }
      // Those that may be a person's explain nothing of the window: their
      // rows are ones the target may hold.
      for (let row = await found(call, matched); row > 0; row--) {
        unmatched.push(call);
        doubtful.add(call.callId);
      }
    }
    // A record of the window none of the rows matched may be one of them,
    // changed by the target as it saved it: a row matched to nothing is then
    // one the target may hold. With none left, it is not there, once the org
    // can no longer be running the call.
    const unexplained = candidates.some((candidate) => !candidate.taken);
    // One that may be a person's for a call may be written by another of the object.
    const taken = new Set(candidates.flatMap(({ id, taken }) => (taken ? [id] : [])));
    for (const kept of outcome.alike ?? []) kept.ids = kept.ids.filter((id) => !taken.has(id));
    for (const call of unmatched) {
      if (mayStillRun(call) || unexplained || doubtful.has(call.callId)) {
        tally(outcome.uncertain, objectApiName);
        doubtful.add(call.callId);
      } else {
        tally(outcome.notFound, objectApiName);
      }
    }
    for (const { call } of rowsLeft) {
      if (!doubtful.has(call.callId)) lines.push(JSON.stringify([ANSWERED_TAG, call.callId]));
    }
  }
  if (running.size > 0) outcome.callsUnderway = [...running.values()];
  if (kept === undefined && outcome.uncertain.length > 0 && calls.some(keyed)) {
    outcome.keyMissing = file.key.path;
  }
  if (lines.length > 0) file.append(`${cutPartWay(file) ? '\n' : ''}${lines.join('\n')}\n`);
  // Every call closed, nothing is looked for by its rows' prints again.
  const closed = lines.filter((line) => answeredCallOf(line) !== undefined).length;
  if (closed === open.size) file.key.forget();
  return outcome;
}

/** The key kept beside the journal `file`, or undefined for one that is not there, or cannot be read. */
function keyKept(file: RunFile): string | undefined {
  try {
    return file.key.read();
  } catch {
    return undefined;
  }
}

/** The runs of this machine that wrote in the time of `calls`, which a target told of none has none of. */
async function runsBesideThose(
  calls: readonly { from: number; to: number }[],
  { otherRuns }: InFlightTarget,
): Promise<readonly OtherRun[]> {
  const from = calls.reduce((first, call) => Math.min(first, call.from), Number.POSITIVE_INFINITY);
  const to = calls.reduce((last, call) => Math.max(last, call.to), Number.NEGATIVE_INFINITY);
  return otherRuns && calls.length > 0 ? otherRuns({ from, to }) : [];
}

/**
 * Add to `alike` records of an object that hold the values of a row of a
 * call: apart, those another run may have written, with the runs, each once.
 */
function addAlike(
  alike: NonNullable<InFlightReconciliation['alike']>,
  objectApiName: string,
  ids: readonly string[],
  runs: readonly ForgeRunBeside[],
): void {
  let kept = alike.find(
    (one) => one.objectApiName === objectApiName && (one.runs !== undefined) === runs.length > 0,
  );
  if (!kept)
    alike.push((kept = { objectApiName, ids: [], ...(runs.length > 0 ? { runs: [] } : {}) }));
  for (const id of ids) if (!kept.ids.includes(id)) kept.ids.push(id);
  for (const run of runs) {
    const same = JSON.stringify(run);
    if (!kept.runs?.some((one) => JSON.stringify(one) === same)) kept.runs?.push(run);
  }
}

/** Per object, the records of `alike` another run of this machine may have written, with the runs. */
function besideRuns({ alike = [] }: InFlightReconciliation) {
  return alike.flatMap(({ objectApiName, ids, runs }) =>
    runs && ids.length > 0 ? [{ objectApiName, count: ids.length, runs }] : [],
  );
}

/** What a removal's answer says of them, when there are any: see `ForgeUndoResult.callsBeside`. */
export function callsBesideOf(
  reconciled: InFlightReconciliation | undefined,
): Pick<ForgeUndoResult, 'callsBeside'> {
  const callsBeside = reconciled ? besideRuns(reconciled) : [];
  return callsBeside.length > 0 ? { callsBeside } : {};
}

/** The rows the target may hold already, each object with the runs that may have written its records. */
export function uncertainWithRuns(
  reconciled: InFlightReconciliation,
): Array<InFlightObjectRows & { runs?: ForgeRunBeside[] }> {
  const beside = new Map(besideRuns(reconciled).map((one) => [one.objectApiName, one.runs]));
  return reconciled.uncertain.map((entry) => {
    const runs = beside.get(entry.objectApiName);
    return { ...entry, ...(runs ? { runs } : {}) };
  });
}

/** The most records of an object a line names by their ids. */
const IDS_NAMED = 10;

/** `ids` as a line names them: the first ten, and how many more. */
export function idsNamed(ids: readonly string[]): string {
  const more = ids.length > IDS_NAMED ? ` and ${ids.length - IDS_NAMED} more` : '';
  return `${ids.slice(0, IDS_NAMED).join(', ')}${more}`;
}

/**
 * The lines a command or a log says of a reconciliation: the calls under way
 * when the run stopped, what of their rows the target holds, and what it may
 * hold — for a resume, what it writes; for a removal, what it takes back; for
 * a removal's preview, what the removal would, which its counts count too.
 * None when no call was under way.
 */
export function inFlightLines(
  reconciled: InFlightReconciliation,
  org: string,
  before: 'resume' | 'removal' | 'preview' = 'resume',
): string[] {
  const heard = reconciled.heard ?? [];
  if (reconciled.calls === 0 && heard.length === 0) return [];
  const each = (list: InFlightObjectRows[]): string =>
    list.map(({ objectApiName, rows }) => `${rows} ${objectApiName}`).join(', ');
  /** What becomes of the records found, as each says it. */
  const kept = {
    resume: 'kept as written by the run and not written again',
    removal: 'kept as written by the run and deleted with its records',
    preview:
      'which a removal keeps as written by the run and deletes with its records, counted here',
  }[before];
  const lines = [
    ...(heard.length > 0
      ? [
          `the run's journal was cut before the last records it wrote, named by the run itself, ` +
            `${kept}: ${each(heard)}`,
        ]
      : []),
    ...(reconciled.calls > 0
      ? [
          `${reconciled.calls} insert or upsert call(s) were under way when the run stopped, their ` +
            `answer never kept: their rows were looked for in ${org}` +
            (before === 'preview' ? ', as a removal looks for them first' : ''),
        ]
      : []),
  ];
  if (reconciled.found.length > 0) {
    lines.push(`  found in ${org}, ${kept}: ${each(reconciled.found)}`);
  }
  if (reconciled.notFound.length > 0) {
    lines.push(
      before === 'resume'
        ? `  not in ${org}, written by the resume: ${each(reconciled.notFound)}`
        : `  not in ${org}, nothing of them to delete: ${each(reconciled.notFound)}`,
    );
  }
  if ((reconciled.keptOutOfJobs ?? []).length > 0) {
    lines.push(
      `  of those, never sent, their values the same as another row's and kept out of the ` +
        `Bulk API job for it: ${each(reconciled.keptOutOfJobs ?? [])}`,
    );
  }
  if (reconciled.uncertain.length > 0) {
    lines.push(`  may already be in ${org}: ${each(reconciled.uncertain)}`);
  }
  for (const { objectApiName, ids, runs } of reconciled.alike ?? []) {
    if (ids.length === 0) continue;
    lines.push(
      `  ${objectApiName}: ${ids.length} record(s) in ${org} hold the values of a row of the call, ` +
        (runs
          ? `and another run of this machine may have written them: ${runsBesideNamed(runs)}: ` +
            'kept as no record of this run, '
          : 'and nothing says that the call wrote them and not someone, by hand or with another ' +
            'tool: kept as no record of the run, ') +
        idsNamed(ids),
    );
  }
  for (const job of reconciled.underway ?? []) {
    lines.push(`  ${underwayWords(job, before === 'resume' ? 'resume' : 'removal')}`);
  }
  for (const { objectApiName, rows, sentAt, until, leftMs } of reconciled.callsUnderway ?? []) {
    const from = `from ${callEndsWords(until, leftMs)}`;
    lines.push(
      `  ${objectApiName}: ${rows} row(s) went in a call sent at ${sentAt}, which ${org} may ` +
        'still be running: ' +
        (before === 'resume'
          ? `a resume ${from}, knows what it wrote`
          : `a removal ${from}, deletes what it wrote`),
    );
  }
  for (const { objectApiName, rows } of reconciled.untold ?? []) {
    lines.push(
      `  ${objectApiName}: ${rows} row(s) the journal cannot tell apart, several under one ` +
        'fingerprint, under which the Bulk API job wrote records: none of those records is ' +
        'linked to a row',
    );
  }
  if ((reconciled.unattributed ?? []).length > 0) {
    lines.push(
      `  written by a Bulk API job and matched to no row, ` +
        `${before === 'resume' ? 'kept as written by the run' : kept}: ` +
        each(reconciled.unattributed ?? []),
    );
  }
  for (const { objectApiName, reason } of reconciled.unread) {
    lines.push(`  ${objectApiName} could not be read in ${org}: ${reason}`);
  }
  if (reconciled.keyMissing !== undefined) {
    lines.push(`  ${keyMissingWords(reconciled.keyMissing, before)}`);
  }
  return lines;
}

/**
 * What is said of a journal whose key file is missing or cannot be read,
 * `path` where it was kept: none of the records its calls wrote could be
 * recognized, and that file put back lets them be.
 */
export function keyMissingWords(
  path: string,
  before: 'resume' | 'removal' | 'preview' = 'resume',
): string {
  const again = {
    resume: 'resume the run',
    removal: 'delete the records of the run',
    preview: 'preview the deletion of its records',
  }[before];
  return (
    'The key file that lets SandForge recognize the records of those rows is missing or cannot ' +
    `be read, so none of them could be matched. Put ${path} back where the run kept it, then ` +
    `${again} again.`
  );
}

/**
 * Whether a reconciliation says records of the target are the run's: rows
 * found, or records a Bulk API job wrote that no row was matched to, which
 * the journal names, and an entry kept before may not.
 */
export function tookSome(
  reconciled: Pick<InFlightReconciliation, 'found' | 'unattributed'>,
): boolean {
  return reconciled.found.length > 0 || (reconciled.unattributed ?? []).length > 0;
}

/** Minutes, rounded up, of a span of milliseconds: what is said of the time left. */
function minutesOf(ms: number): number {
  return Math.max(1, Math.ceil(ms / 60_000));
}

/**
 * What a job the run had under way and the org has not ended is, said with
 * its id, its state and what it processed: one still open was never closed
 * by its sender, and closed would write its rows, until its hour of grace
 * ends and a read of it aborts it — an hour a preview, which aborts nothing,
 * may find past; one closed goes on to its end on the org's side, and is
 * read once it has ended.
 */
function underwayWords(job: InFlightJobUnderway, before: 'resume' | 'removal'): string {
  const head =
    `${job.objectApiName}: Bulk API job ${job.jobId} is ${job.state ?? 'not ended'}` +
    (job.processed !== undefined ? `, ${job.processed} row(s) processed` : '');
  if (job.state === 'Open') {
    const from =
      job.openUntil !== undefined
        ? ` from ${job.openUntil}` +
          (job.graceLeftMs !== undefined && job.graceLeftMs > 0
            ? `, in about ${minutesOf(job.graceLeftMs)} minute(s),`
            : '')
        : ' an hour after it was opened';
    return (
      `${head}: the run stopped before it closed it, and closed, it would still write them; ` +
      `${before === 'resume' ? 'a resume' : 'a removal'}${from} aborts it if it is open still` +
      (before === 'resume' ? ', then writes its rows' : '')
    );
  }
  return (
    `${head}: the org writes it to its end whatever became of the run; ` +
    (before === 'resume'
      ? 'a resume once it has ended reads what it wrote'
      : 'a removal once it has ended deletes what it wrote')
  );
}

/**
 * What a resume that stops before it writes says of the rows kept out of a
 * job whose end is not known (`InFlightReconciliation.keptOutOfJobs`): beside
 * the rows the target may hold, and none of them.
 */
export function keptOutWords(keptOut: readonly InFlightObjectRows[]): string {
  const each = keptOut.map(({ objectApiName, rows }) => `${rows} ${objectApiName}`).join(', ');
  const total = keptOut.reduce((sum, { rows }) => sum + rows, 0);
  return (
    `${total} more row(s) of those calls (${each}) were never sent: their values are the same as ` +
    "another row's, which kept them out of the job. The target holds none of them, and the " +
    'resume writes them.'
  );
}

/** The rows a reconciliation left uncertain, every object together. */
export function uncertainRows(reconciled: InFlightReconciliation): number {
  return reconciled.uncertain.reduce((sum, { rows }) => sum + rows, 0);
}

/**
 * Of the rows a reconciliation left uncertain, those whose records, if the
 * target holds them, the journal does not name: every row but those of a
 * Bulk API job that ended, every record of which it named as the run's
 * (`ofEndedJobs`). What a removal leaves behind, and says so.
 */
export function unnamedUncertainRows(reconciled: InFlightReconciliation): number {
  const named = (reconciled.ofEndedJobs ?? []).reduce((sum, { rows }) => sum + rows, 0);
  return Math.max(0, uncertainRows(reconciled) - named);
}

/**
 * What a removal says a call of the run may have written under ids no one
 * knows, once the rows of the calls it had under way were looked for in the
 * target ({@link reconcileInFlight}): those the target may hold, and those the
 * run's own count names that no call looked for sent — an upsert, which a
 * journal kept before upsert calls were does not hold. A call that threw
 * before its answer stays open in the journal: found since, its rows are the
 * run's, and removed. The rows of a Bulk API job that ended are not among
 * them: every record it wrote is in the journal, whichever row each is, and
 * removed ({@link unnamedUncertainRows}). Without a reconciliation, the run's
 * own count.
 */
export function unreachableAfter(
  mayHaveBeenWritten: ForgeExecutionResult['mayHaveBeenWritten'],
  reconciled: InFlightReconciliation | undefined,
): number {
  const looked = reconciled?.lookedFor ?? new Set<string>();
  const notLooked = (mayHaveBeenWritten ?? []).reduce(
    (sum, { sourceIds }) => sum + sourceIds.filter((id) => !looked.has(id)).length,
    0,
  );
  return notLooked + (reconciled ? unnamedUncertainRows(reconciled) : 0);
}
