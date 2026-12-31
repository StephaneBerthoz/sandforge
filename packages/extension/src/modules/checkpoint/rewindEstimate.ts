/**
 * What the acts of a checkpoint cost, said before they run — the API requests
 * each sends the org, about how long it takes, what it keeps on this machine —
 * and the refusal of an act that would take more requests than the org has
 * left today, given before it reads a record.
 *
 * How an org counts its daily requests was asked of a scratch org and a
 * Developer Edition org, both answering alike:
 *
 * - one composite costs one request, whatever it holds: forty composites of
 *   five queries took 37 to 53 requests off the day, not 200, and over whole
 *   windows the count fell by 189 for 190 calls sent, and by 195 for 192. An
 *   estimate counts calls, never subrequests: five queries a call
 *   ({@link QUERIES_PER_COMPOSITE}), twenty-five describes
 *   ({@link SUBREQUESTS_PER_COMPOSITE});
 * - a cursor's next page is one of a composite's five queries: the pages of
 *   reads run together drain five a call;
 * - a SOAP call — the org's clock, the user a session runs as, an undelete of
 *   up to 200 records — costs a request like any other, and the count of a
 *   connection's requests did not see them (a live run made 17 it never
 *   showed): every one is listed here, by what sends it;
 * - `/limits` costs one, and trails the calls by a minute or two: it is read
 *   once, before anything else, and never to measure a run;
 * - pages are not all of a size — 2,000 rows, then 1,972 — so an estimate
 *   takes 2,000 a page where nothing reads one into a page.
 *
 * - a Bulk API 2.0 job costs one request per call it sends, its records none:
 *   asked live, a job of 200 deletes — opened, its CSV sent, closed, its state
 *   read twice — took five off the day, as many as it sent. A removal deletes
 *   an object's records past 10,000 (`BULK_DELETE_THRESHOLD`) through such
 *   jobs, which also read their results three ways once through; each job is
 *   priced by those calls (`bulkJobRequests`), its reads of its state as many
 *   as its time leaves room for, one every five seconds
 *   (`BULK_POLL_INTERVAL_MS`). Priced as the REST calls of 200 records it
 *   stands for, a job of 50,000 deletes was counted 250 requests for some 25.
 *
 * An act's requests are what it sends whatever it holds, each named, and what
 * each brick it goes through sends per call and per record, counted as the
 * brick's own code sends it: the change reads (`orgStreams.ts`), the bring back
 * (`undeleteRunDeletions`), the give-back (`restoreOverwrites`) and the
 * removal (`removeRunRecords`). What cannot be known before — a record sent
 * again without a field the org refused, what the org's automation does in
 * answer — is left out, and the estimate is about.
 */

import { BYTES_PER_MB } from '@sandforge/shared';
import type {
  CheckpointEstimate,
  CheckpointLeftOutObject,
  CheckpointObject,
  CheckpointReadMode,
  CheckpointRefusal,
  CheckpointTakePhase,
  ForgeEmailLimit,
  RewindDiff,
  RewindDiffObject,
} from '@sandforge/shared';
import * as z from 'zod';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { keyOf } from '../../core/connection/seenInTheOrg.js';
import { TOOLING_REQUEST_WEIGHT } from '../../core/precheck/orgKindLive.js';
import { EMAIL_RELATION, settlingReads } from '../../core/common/emailRelations.js';
import {
  ACCOUNT,
  DELETED_PAST_DRAFT,
  EMAIL_MESSAGE,
  STATUS_LIFECYCLES,
  TASK,
} from '../../core/common/platformRecords.js';
import { columnGroups, idsPerStatement } from '../../core/common/wideRead.js';
import {
  bulkJobRequests,
  bulkJobSeconds,
  bulkJobStateReads,
} from '../../core/engine/bulkJobCost.js';
import { RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { DUPLICATE_SET_OBJECT } from '../forge/duplicateRecordSets.js';
import { pagesPastTheFirst } from '../forge/everyDependent.js';
import { BULK_DELETE_JOB_RECORDS, BULK_DELETE_THRESHOLD } from '../forge/ForgeRunRemoval.js';
import { ASKED_AGAIN_MS } from '../forge/changedMeanwhile.js';
import { DATED_THROUGH, datingLookups, LEVELS_DATED } from '../../core/removal/changesAhead.js';
import { SUMMED_THROUGH, tiesIn } from '../../core/removal/recordTies.js';
import {
  apiBudgetCheckOf,
  readApiBudget,
  readEmailLimits,
  runRequestsEstimate,
  type ApiBudget,
  type EmailLimit,
  type LimitsTransport,
  type RunRequestParts,
} from '../forge/ForgeRunGate.js';
import {
  ONE_ROW_CALLS_IN_FLIGHT,
  QUERIES_PER_COMPOSITE,
  SUBREQUESTS_PER_COMPOSITE,
} from './compositeQueries.js';
import { fieldHistoryOf } from './changesUnderWrites.js';
import { deletedOutsideOf } from './relationsOutside.js';
import { SNAPSHOT_CHUNK_IDS, snapshotIndexBytes } from './snapshotIndex.js';
import { RUN_RECORDS_PAGE } from './spooledRunRecords.js';

// ─── Figures ─────────────────────────────────────────────────────────────────

/**
 * Bytes a record's row takes in the snapshot on this machine, compressed,
 * about. Plain, a row was measured on six standard objects at 0.36 to 0.73
 * KB with the writable fields that hold a value and 1.1 to 1.8 KB with every
 * field, and the snapshot keeps the writable ones, empty or not: about 1 KB,
 * what the plain snapshot was estimated at. Compressed in members of 64 KiB,
 * synthetic Contact rows of 714 bytes took 70, a tenth; a real org's values
 * repeat less than synthetic ones, and 300 is a fold of 3.3, kept until the
 * rows of a real org, read on its worst object, say better.
 */
export const BYTES_PER_RECORD_KEPT = 300;

/**
 * Bytes `checkpoint.json` takes beside its objects and the ones it leaves
 * out, about: the org, the user, the dates, the names. 949 on a scratch org.
 */
const CHECKPOINT_FILE_REST_BYTES = 1_024;

/** Bytes an object read keeps in `snapshots.json`, its snapshot's DataOps metadata, about. */
const SNAPSHOT_META_BYTES_PER_OBJECT = 160;

/**
 * Bytes a rewind's journal keeps of a record it gives back: the values it
 * writes over, kept before it writes them, about 0.5 KB a record.
 */
const JOURNAL_BYTES_PER_VALUES = 500;

/**
 * Bytes a rewind's journal keeps of a record it deletes or brings back: its
 * id on a line, about.
 */
const JOURNAL_BYTES_PER_ID = 40;

/**
 * Requests a take's guard phase sends whatever the org holds: the guard's
 * reads of the org's Organization record and edition (one of them asked by
 * the take itself of a sandbox, whose edition the guard does not read) and of
 * the user's permissions, then the day's limits.
 */
const TAKE_GUARD_REQUESTS = 4;

/**
 * Requests a take's scope sends beside its object describes: the two global
 * describes, the data API's and the Tooling API's, which the org counts
 * twice, and the user's View Encrypted Data permission. Counted once, it left
 * each take of an org one request under what it sent.
 */
const TAKE_SCOPE_REQUESTS = 1 + TOOLING_REQUEST_WEIGHT + 1;

/**
 * Requests a take sends once its scope is read: the user it reads as and T0
 * on the org's clock, both SOAP calls, and the org's Automated Process user.
 */
const TAKE_START_REQUESTS = 3;

/**
 * Requests a take's snapshot sends beside its pages: which org it read, asked
 * once the objects are read. None when no object holds a record, as then no
 * snapshot is read.
 */
const SNAPSHOT_ORG_REQUESTS = 1;

/**
 * Rows the org gives a page of a snapshot at most, whatever it is asked: a
 * take of 60,000 contacts read 49 columns a row in pages of 1,000 where 2,000
 * were asked, 61 calls where its estimate said 31 (P-D2, a scratch org),
 * while the narrow reads beside it — ids, stamps — came back 2,000 a page.
 * The org keeps the right to answer fewer rows than asked; nothing says how
 * many, nor from how many columns. A snapshot reads every field a person
 * sets, dozens of columns on most objects: its pages are priced at this, and
 * a narrow object, which the org may answer in fuller pages, is priced above
 * what it sends.
 */
export const SNAPSHOT_PAGE_ROWS = 1_000;

/** Requests a take's last phase sends before its reads of what moved: T1 on the org's clock, a SOAP call. */
const STABILITY_CLOCK_REQUESTS = 1;

/** Ids a take's read by id names: of records whose links it reads, of files it reads. */
const FILE_IDS_PER_READ = 200;

/**
 * Bytes a link between a file and a record takes in a checkpoint's files,
 * compressed, about: 147 plain, 27 compressed on synthetic ids, which repeat
 * more than an org's.
 */
const BYTES_PER_FILE_LINK_KEPT = 60;

/** Bytes a file takes in a checkpoint's files — its latest version and size — compressed, about: 23 on synthetic ids. */
const BYTES_PER_FILE_KEPT = 50;

/**
 * Bytes an id of the recycle bin at T0 takes in the checkpoint's `bin/`, in
 * clear, a line each as the take spools it: `{"Id":"…"}`, 18 characters,
 * and its line break. Measured on a scratch org whose bin held 77,624 ids:
 * 2,173,472 bytes, 85 % of the checkpoint, where the estimate counted none.
 */
export const BYTES_PER_BIN_ID_KEPT = Buffer.byteLength(
  `${JSON.stringify({ Id: '0'.repeat(18) })}\n`,
);

/**
 * The term the reads by id of a snapshot read through the recycle bin keep
 * to (DataOps' `LIVE_ROWS`): a Task's or an Event's other column groups name
 * it beside their ids, which leaves room for fewer ids.
 */
const SNAPSHOT_LIVE_ROWS = 'IsDeleted = false';

/**
 * Requests a rewind, and an undo, send whatever they hold before their first
 * read of a record: the guard's three — the org's Organization record, its
 * edition (asked of an org that is not a sandbox, a Developer Edition org's
 * case), the user's View All Data and Modify All Data — and the day's limits.
 */
const ACT_FIXED_REQUESTS = 4;

/**
 * Requests an act sends, beside {@link ACT_FIXED_REQUESTS}, to read its user
 * object by object, as the last read counted them (`RewindDiff.access`): the
 * user's id, their permission rows — those of the sets assigned on their
 * own, the groups they are assigned, each group's aggregate, page by page —
 * and the describes that prove an object held through what it hangs from.
 * None with View All Data and Modify All Data, which read nothing more.
 */
function accessRequestsOf(diff: Partial<Pick<RewindDiff, 'access'>>): number {
  return diff.access?.kind === 'perObject' ? diff.access.requests : 0;
}

/**
 * Requests a read of what changed since a checkpoint sends whatever it finds:
 * the moment it reads from, on the org's clock (a SOAP call). The names of
 * the users who last changed what it finds are read only when it finds some,
 * two hundred a read.
 */
const DIFF_FIXED_REQUESTS = 1;

/** Users whose names one read of `User` asks, by their ids. */
const USERS_PER_READ = 200;

/**
 * Requests per batch of 200 `undeleteRunDeletions` sends when it is asked
 * for no stamps: the batch read in the recycle bin, then among the live
 * records, and the undelete itself (a SOAP call). Asked for none, it reads
 * neither the org's clock nor its user.
 */
const UNDELETE_REQUESTS_PER_BATCH = 3;

/**
 * Requests per batch of 200 a rewind sends beside the undelete's own: what
 * the undelete left on its records, read back by their ids.
 */
const REWIND_UNDELETE_STAMPS_PER_BATCH = 1;

/** The user a rewind writes as, a SOAP call, read once it will write. */
const REWIND_USER_REQUESTS = 1;

/**
 * SOAP calls one call of `restoreOverwrites` sends for one object, whatever
 * it gives back: the org's clock as its writes begin, and the user it writes
 * as, read once for the stamps it says back.
 */
const RESTORE_FIXED_REQUESTS = 2;

/**
 * Requests one call of `removeRunRecords` sends whatever it deletes: the
 * org's global describe, which tells the objects its dependents check reads,
 * and the org's clock and the user it runs as, both SOAP calls.
 */
const REMOVAL_FIXED_REQUESTS = 3;

/**
 * Rows a page of a read takes, in an estimate. The org gives about as many,
 * not always as many: nothing reads this into a page.
 */
export const ESTIMATE_PAGE_ROWS = 2_000;

/**
 * Columns past which a read by id names a quarter as many ids a statement,
 * as `readRecordsById` and `restoreOverwrites` do: the columns and the ids
 * together stay short of the longest statement the org takes.
 */
const WIDE_READ_COLUMNS = 100;

/** The columns every column group of a snapshot carries: the id, and the stamp a write moves. */
const CARRIED_COLUMNS = ['Id', 'SystemModstamp'];

/**
 * Relationships counted, for an object whose describe the caller did not
 * read, where its dependents and the children that come back with it are
 * read: the most a removal was seen to read for one object, a contact's 23
 * per 200 records (`ForgeRunRemoval.ts`, 12,000 contacts in 1,380 reads).
 */
const UNDESCRIBED_RELATIONSHIPS = 23;

/** Seconds a call of 25 describes takes, about (2.1 to 2.9 s measured). */
export const SECONDS_PER_DESCRIBE_CALL = 2.5;
/**
 * Seconds a composite of five small queries takes, about (0.23 to 0.45 s
 * measured); a SOAP call of the clock or the user too.
 */
export const SECONDS_PER_SMALL_CALL = 0.35;
/** Seconds a page of the snapshot takes, about. */
export const SECONDS_PER_PAGE = 1;
/**
 * Seconds a call of pages of ids takes, about: five pages of 2,000 ids in one
 * composite, 0.86 to 0.91 s measured.
 */
const SECONDS_PER_ID_PAGES = 0.9;
/** Seconds a read of up to 200 records by their ids takes, about. */
const SECONDS_PER_READ = 0.5;
/** Seconds a read of a record's dependents takes, about: a quarter of a second on a scratch org. */
const SECONDS_PER_DEPENDENTS_READ = 0.25;
/**
 * Seconds a write of up to 200 records takes, about: 2,000 contacts deleted
 * in 8.6 s by ten calls.
 */
export const SECONDS_PER_WRITE = 0.86;

/** The file version, whose records a removal deletes by their document, never by a job. */
const FILE_VERSION = 'ContentVersion';

/**
 * The file, whose records a removal deletes by REST calls of 200 only,
 * however many: nothing asked the Bulk API what it does to a file's versions
 * and links, and 12,000 files take 60 calls.
 */
const FILE_DOCUMENT = 'ContentDocument';

/** The link of a file to a record, which the org dates no change of: nothing is read before its delete. */
const FILE_LINK = 'ContentDocumentLink';

/** Links one REST call of a rewind removes, inserts or updates: a collection of 200. */
const LINKS_PER_CALL = 200;

/**
 * Bytes a rewind's journal keeps of a link it removes — its two ends and its
 * sharing, which an undo inserts again — about.
 */
const JOURNAL_BYTES_PER_LINK = 150;

// ─── Counting ────────────────────────────────────────────────────────────────

/** Requests and time, about, of a part of an act. */
export interface Cost {
  apiRequests: number;
  /** Seconds, unrounded. */
  seconds: number;
}

const NOTHING: Cost = { apiRequests: 0, seconds: 0 };

/** `count` calls of `secondsEach`. */
function calls(count: number, secondsEach: number): Cost {
  return { apiRequests: count, seconds: count * secondsEach };
}

/**
 * What `count` composites of one-row reads cost — pre-checks, counts — sent
 * {@link ONE_ROW_CALLS_IN_FLIGHT} at a time: a request each, and for each
 * three the time of one. Three in flight at once answered in 0.32 to 0.65 s
 * on two orgs, where the three sent one after the other took 0.84 to 1.31 s
 * (P-D3), and one alone 0.23 to 0.45 s.
 */
function oneRowCalls(count: number): Cost {
  return {
    apiRequests: count,
    seconds: callsFor(count, ONE_ROW_CALLS_IN_FLIGHT) * SECONDS_PER_SMALL_CALL,
  };
}

function sum(...costs: readonly Cost[]): Cost {
  return costs.reduce(
    (total, cost) => ({
      apiRequests: total.apiRequests + cost.apiRequests,
      seconds: total.seconds + cost.seconds,
    }),
    NOTHING,
  );
}

/** Calls of `per` items each that `items` take. */
function callsFor(items: number, per: number): number {
  return items > 0 ? Math.ceil(items / per) : 0;
}

/** Calls of {@link RECORDS_PER_CALL} records that `records` take. */
function batches(records: number): number {
  return callsFor(records, RECORDS_PER_CALL);
}

/** The column groups a read of `fields` names them in, the id and the stamp in every one. */
function readGroupsOf(fields: readonly string[]): number {
  return columnGroups(fields, CARRIED_COLUMNS).length;
}

/** Ids one read by id names, for an object read with `fields`. */
function idsPerRead(fields: readonly string[]): number {
  return fields.length > WIDE_READ_COLUMNS ? RECORDS_PER_CALL / 4 : RECORDS_PER_CALL;
}

/** Calls a read of `records` records by their ids takes, with every one of `fields`. */
function readsById(records: number, fields: readonly string[]): number {
  return callsFor(records, idsPerRead(fields)) * readGroupsOf(fields);
}

// ─── The take ────────────────────────────────────────────────────────────────

/** One object a take holds, as its estimate reads it. */
export interface TakenObject {
  records: number;
  /**
   * Ids in its recycle bin at T0, counted before the take reads them, of an
   * object holding no record too: what prices the bin's pages past the
   * first, and what `bin/` keeps of them. Absent, one page and no byte.
   */
  inBin?: number;
  /**
   * Its records stamped since the change reads' start — five minutes before
   * T0 — live or in the bin, counted before the take reads any: what the
   * take's last phase reads again of an object that moved before T0, as one
   * a load just before the take filled. Absent, none.
   */
  stampedSince?: number;
  /**
   * Present for an object whose records' links to files the take reads: how
   * many there are, counted before; `null` when the org would not count
   * them, which it then reads by lists of the records' ids.
   */
  links?: number | null;
  /**
   * For each of its column groups after the first, the ids one statement
   * reading it by id names ({@link snapshotGroupReads}): none for an object
   * one statement reads whole.
   */
  otherGroups?: readonly number[];
  /**
   * What `checkpoint.json` will say of it — its fields and those left out,
   * its parents — with the counts and the print the take has before it
   * reads: as long as the ones it writes, but for a digit or two. Absent,
   * its entry is not counted.
   */
  entry?: CheckpointObject;
}

/** What a take's estimate is made from. */
export interface TakeEstimateInput {
  /** Objects described: the scope's candidates, 25 a composite. */
  described: number;
  /** Of them, those whose describe a composite did not answer, each asked again alone. */
  describedAlone?: number;
  /**
   * Objects counted: every object the scope kept once described, those the
   * org then would not count whole and those past the limit for one object
   * among them. As many as {@link objects} unless given.
   */
  counted?: number;
  /** Of them, those whose count a composite did not answer, each asked again alone. */
  countedAlone?: number;
  /**
   * The calls of the counts asked once the records are, five a call: of each
   * object, its recycle bin at T0; of each holding records, its records
   * stamped since the change reads' start, and its links to files when they
   * are read; then, of each that holds none but in its bin, what was stamped
   * since.
   */
  recountCalls?: number;
  /** Per object the take holds, its records and how its other column groups are read. */
  objects: readonly TakenObject[];
  /** Rows a page of the snapshot reads: what the org's kind reads at a time. */
  pageRows: number;
  /** The objects the checkpoint names as left out, and why: listed in `checkpoint.json`. */
  leftOut?: readonly CheckpointLeftOutObject[];
  /**
   * Bytes of `fingerprints.json.gz`, measured on the prints the take will
   * write, made from the describes it already read. Absent, not counted.
   */
  printsBytes?: number;
  /**
   * The calls the take's replay annex sends once the snapshot is read
   * (`annexCalls`, `replay/replayAnnex.ts`): its record types, queues,
   * standard price book and the users its records name. Absent, none.
   */
  annexCalls?: number;
}

/**
 * Bytes the items of a list take in a file written as
 * `JSON.stringify(…, null, 2)`, the list `depth` levels inside it, beside
 * what the empty list, `[]`, takes: each line of an item indented two spaces
 * a level, the comma and line break between two items, and the line breaks
 * and indent around them.
 */
function listedJsonBytes(items: readonly unknown[], depth: number): number {
  if (items.length === 0) return 0;
  let bytes = 2 * (items.length - 1) + 2 + 2 * (depth - 1);
  for (const item of items) {
    const text = JSON.stringify(item, null, 2);
    let lines = 1;
    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) lines++;
    bytes += Buffer.byteLength(text, 'utf8') + lines * 2 * depth;
  }
  return bytes;
}

/**
 * The bytes a take keeps on this machine, about, made of what each part
 * costs:
 *
 * - each record's row, compressed ({@link BYTES_PER_RECORD_KEPT}): the one
 *   part it cannot know before it reads the rows;
 * - each row of the index, 43 bytes;
 * - the field prints, compressed, as measured on them;
 * - the links of its records to files, and a file each link names, as
 *   counted before the take reads them;
 * - each id of its recycle bin at T0, kept in clear
 *   ({@link BYTES_PER_BIN_ID_KEPT}), as counted before the take reads them;
 * - `checkpoint.json`, which lists every object kept with its fields and
 *   every object left out with why, counted as it will be written.
 *
 * On an org of a thousand objects, most of them empty, the last two are
 * most of the checkpoint. A plain checkpoint of a scratch org's 202 objects
 * holding 70 records took 887,925 bytes, `checkpoint.json` 338,858 of them,
 * where the estimate before the compression — `records × 1,000` and the
 * index, nothing of the rest — said 74,066: twelve times too few. On the
 * same org, its bin since grown to 77,624 ids, a compressed checkpoint took
 * 2,564,779 bytes, its bin 2,173,472 of them, where the estimate, counting
 * none of the bin, said 402,332.
 */
export function takeBytes(
  input: Pick<TakeEstimateInput, 'objects' | 'leftOut' | 'printsBytes'>,
): number {
  let bytes = CHECKPOINT_FILE_REST_BYTES + (input.printsBytes ?? 0);
  const entries: CheckpointObject[] = [];
  for (const object of input.objects) {
    bytes += object.records * BYTES_PER_RECORD_KEPT + snapshotIndexBytes(object.records, 2);
    if (object.records > 0) bytes += SNAPSHOT_META_BYTES_PER_OBJECT;
    bytes += (object.inBin ?? 0) * BYTES_PER_BIN_ID_KEPT;
    // A link and the file it names, at most, one file a link.
    bytes += (object.links ?? 0) * (BYTES_PER_FILE_LINK_KEPT + BYTES_PER_FILE_KEPT);
    if (object.entry !== undefined) entries.push(object.entry);
  }
  // Each list as checkpoint.json nests it: its objects, and its scope's left out.
  return bytes + listedJsonBytes(entries, 2) + listedJsonBytes(input.leftOut ?? [], 3);
}

/**
 * For each column group of a snapshot's object after the first, the ids one
 * statement reading it by id names, as the snapshot's handler reads them
 * (`readOtherColumnsAtOneStamp`): every group carries the id and the stamp,
 * and an object read through the recycle bin keeps each read to its live
 * rows. None for an object whose fields one statement names.
 */
export function snapshotGroupReads(
  objectApiName: string,
  fields: readonly string[],
  readMode: CheckpointReadMode,
): number[] {
  const [, ...others] = columnGroups(fields, CARRIED_COLUMNS);
  const where = readMode === 'scanAllLive' ? SNAPSHOT_LIVE_ROWS : undefined;
  return others.map((group) => idsPerStatement(objectApiName, group, where));
}

/** Statements the reads by id of a page of `rows` rows send, one column group after another. */
function groupReadsOf(rows: number, otherGroups: readonly number[]): number {
  return otherGroups.reduce((total, ids) => total + callsFor(rows, Math.max(1, ids)), 0);
}

/**
 * The snapshot's calls for one object: its pages, `pageRows` rows each and
 * what is left on the last, a call each; and each page's other column groups
 * read by its ids, as many a statement as the group leaves room for, so a
 * page of fewer rows takes fewer statements and a group of many columns more.
 */
function snapshotCallsOf(object: TakenObject, pageRows: number): { pages: number; reads: number } {
  if (object.records === 0) return { pages: 0, reads: 0 };
  const full = Math.floor(object.records / pageRows);
  const rest = object.records - full * pageRows;
  const groups = object.otherGroups ?? [];
  return {
    pages: full + (rest > 0 ? 1 : 0),
    reads: full * groupReadsOf(pageRows, groups) + groupReadsOf(rest, groups),
  };
}

/**
 * The API requests, time and disk a take costs, about, phase by phase as the
 * take sends them, a composite one request whatever it holds:
 *
 * - `guard`: the org, its edition and the user's permissions, then the day's
 *   limits;
 * - `scope`: the two global describes, the Tooling API's counted twice, the
 *   objects' describes 25 a call and again alone each one a call did not
 *   answer, the View Encrypted Data permission;
 * - `start`: the user, the Automated Process user and T0;
 * - `counts`: every object kept once described, five a call, three calls in
 *   flight, and again alone each count a call did not answer — an object
 *   then left out, as the org would not count it or as it holds more than
 *   one object may, was counted all the same — then, five a call and three
 *   calls in flight too, what the next phases' reads hold of each object: its
 *   recycle bin at T0, and of one holding records, its records stamped since
 *   the change reads' start, and its links to files; then, of those that hold
 *   none but in the bin, what was stamped since too;
 * - `bin`: the recycle bin at T0, five objects at a time, each page of ids a
 *   call for the longest of the five;
 * - `snapshot`: a page a call, of {@link SNAPSHOT_PAGE_ROWS} rows at most
 *   whatever is asked, each page's other column groups by its ids, the read
 *   of which org the snapshot is of; then the links of each object's records
 *   to files, five objects at a time, a page of a statement each call — read
 *   by lists of 200 records' ids where the org would not count them — and
 *   the files they name, read by lists of 200 ids, five lists a call; then
 *   the replay annex, five statements a call: the record types, the queues
 *   and the objects they take, the standard price book of a checkpoint that
 *   holds the catalog, and the users the records name, 200 a statement; and
 *   of an org that may hold real data, how it classifies the fields, read
 *   through the Tooling API, each statement counted twice;
 * - `stability`: T1, each object's newest stamp, five a call, three calls in
 *   flight, and, for each object stamped since the change reads' start, its
 *   records stamped since and those deleted since, read as the bin is, then
 *   its count, three calls in flight.
 *
 * The page size the org answers is read off the snapshot's own reads: its
 * handler asks for a page of the org's kind, 2,000 rows in a sandbox or a
 * scratch org (`Sforce-Query-Options: batchSize`), and the org answers fewer
 * for a wide projection — 1,000 for 49 columns (P-D2) — so a snapshot page
 * is priced at {@link SNAPSHOT_PAGE_ROWS} at most. The narrow reads beside
 * it, of ids and stamps, the bin and the stability phase, came back 2,000 a
 * page, and are priced so.
 *
 * Not known before the take reads them, and left out: what moves while the
 * take runs; the users the records name past the first 200, a statement each 200 more; the files a link names that another
 * link of the same file names too, which the estimate takes for one each;
 * and the rows a write moved between two column groups, read again.
 *
 * Its disk is {@link takeBytes}.
 */
export function takeEstimate(
  input: TakeEstimateInput,
): Omit<CheckpointEstimate, 'apiRequestsLeft'> {
  const kept = input.objects.length;
  const describeCalls = callsFor(input.described, SUBREQUESTS_PER_COMPOSITE);
  const describedAlone = input.describedAlone ?? 0;
  // The counts of the objects kept, the recounts and the newest stamps go
  // three calls in flight; a count asked alone, one after the other. The
  // describes go three calls in flight too, and are priced one after the
  // other: how much sooner three of them answer was not timed on an org.
  const countedTogether = sum(
    oneRowCalls(callsFor(input.counted ?? kept, QUERIES_PER_COMPOSITE)),
    oneRowCalls(input.recountCalls ?? 0),
  );
  const countedApart = input.countedAlone ?? 0;
  const counts = countedTogether.apiRequests + countedApart;
  const fiveAtATime = oneRowCalls(callsFor(kept, QUERIES_PER_COMPOSITE));
  const pageRows = Math.min(input.pageRows, SNAPSHOT_PAGE_ROWS);
  let pages = 0;
  let reads = 0;
  let records = 0;
  for (const object of input.objects) {
    records += object.records;
    const calls = snapshotCallsOf(object, pageRows);
    pages += calls.pages;
    reads += calls.reads;
  }
  const bin = streamedReadsCost(input.objects.map((object) => pagesOf(object.inBin ?? 0)));
  const files = filesCost(input.objects);
  const moved = input.objects.filter((object) => (object.stampedSince ?? 0) > 0);
  const changes = sum(
    streamedReadsCost(moved.flatMap((object) => [pagesOf(object.stampedSince ?? 0), 1])),
    oneRowCalls(callsFor(moved.length, QUERIES_PER_COMPOSITE)),
  );
  const snapshot = pages + reads + (pages > 0 ? SNAPSHOT_ORG_REQUESTS : 0);
  const annex = input.annexCalls ?? 0;
  const requestsByPhase: Record<CheckpointTakePhase, number> = {
    guard: TAKE_GUARD_REQUESTS,
    scope: TAKE_SCOPE_REQUESTS + describeCalls + describedAlone,
    start: TAKE_START_REQUESTS,
    counts,
    bin: bin.apiRequests,
    snapshot: snapshot + files.apiRequests + annex,
    stability: STABILITY_CLOCK_REQUESTS + fiveAtATime.apiRequests + changes.apiRequests,
  };
  return {
    records,
    apiRequests: Object.values(requestsByPhase).reduce((total, phase) => total + phase, 0),
    requestsByPhase,
    seconds: Math.ceil(
      describeCalls * SECONDS_PER_DESCRIBE_CALL +
        (describedAlone + countedApart + annex) * SECONDS_PER_SMALL_CALL +
        countedTogether.seconds +
        fiveAtATime.seconds +
        bin.seconds +
        changes.seconds +
        files.seconds +
        pages * SECONDS_PER_PAGE +
        reads * SECONDS_PER_READ,
    ),
    bytes: takeBytes(input),
  };
}

/**
 * What a take's reads of its files cost (`takeFiles`): the links of each
 * object's records, five objects at a time — the statement the org would not
 * count tried all the same, then the object's records' ids read 200 a
 * statement, five a call — and the files the links name, 200 a statement,
 * five a call, one file a link at most.
 */
function filesCost(objects: readonly TakenObject[]): Cost {
  const linked = objects.filter((object) => object.links !== undefined);
  if (linked.length === 0) return NOTHING;
  let byIds = 0;
  let named = 0;
  for (const object of linked) {
    if (object.links === null)
      byIds += callsFor(callsFor(object.records, FILE_IDS_PER_READ), QUERIES_PER_COMPOSITE);
    else named += object.links ?? 0;
  }
  return sum(
    streamedReadsCost(linked.map((object) => pagesOf(object.links ?? 0))),
    calls(byIds, SECONDS_PER_READ),
    calls(callsFor(callsFor(named, FILE_IDS_PER_READ), QUERIES_PER_COMPOSITE), SECONDS_PER_READ),
  );
}

// ─── The bricks a rewind and an undo go through ──────────────────────────────

/** Pages a read of `rows` rows takes: its first page, asked even when nothing answers it. */
function pagesOf(rows: number): number {
  return Math.max(1, callsFor(rows, ESTIMATE_PAGE_ROWS));
}

/**
 * What streamed reads cost, given each one's pages in the order they are
 * sent (`readStreams`): five at a time, their first pages in one composite,
 * then a page of each read still open a call, until the last of the five
 * ends, before the next five are opened. Five reads cost as many calls as
 * the longest of them has pages.
 */
export function streamedReadsCost(pages: readonly number[]): Cost {
  let first = 0;
  let next = 0;
  for (let start = 0; start < pages.length; start += QUERIES_PER_COMPOSITE) {
    const longest = Math.max(1, ...pages.slice(start, start + QUERIES_PER_COMPOSITE));
    first += 1;
    next += longest - 1;
  }
  return sum(calls(first, SECONDS_PER_SMALL_CALL), calls(next, SECONDS_PER_ID_PAGES));
}

/** An object the change reads found moved, in their order, with the rows of its L and D. */
export interface MovedObject {
  objectApiName: string;
  /** Rows of what moved since among the live records (L). */
  live: number;
  /** Rows of what was deleted since (D). */
  deleted: number;
}

/**
 * What the change reads of a checkpoint's objects cost (`readChanges`): the
 * pre-check of every object, five a call, three calls in flight; then, for
 * each object that moved, the read of what moved (L) and the read of what was
 * deleted (D), streamed five at a time; then the count of each object that
 * moved or that the checkpoint holds records of, five a call, three in
 * flight.
 */
export function changeReadsCost(input: {
  /** Objects read. */
  objects: number;
  /** Of them, those counted whether they moved or not: the checkpoint holds records of them. */
  held: readonly string[];
  /** Of them, those that moved, in the order the reads take them. */
  moved: readonly MovedObject[];
}): Cost {
  const counted = new Set([...input.held, ...input.moved.map((object) => object.objectApiName)]);
  return sum(
    oneRowCalls(callsFor(input.objects, QUERIES_PER_COMPOSITE)),
    streamedReadsCost(
      input.moved.flatMap(({ live, deleted }) => [pagesOf(live), pagesOf(deleted)]),
    ),
    oneRowCalls(callsFor(counted.size, QUERIES_PER_COMPOSITE)),
  );
}

/**
 * What `undeleteRunDeletions` costs when it is asked for no stamps, per
 * object the records it brings back: per batch of 200, the bin read, the
 * live read and the undelete.
 */
export function undeleteCost(records: readonly number[]): Cost {
  const batchCount = records.reduce((total, count) => total + batches(count), 0);
  return sum(
    calls(batchCount * (UNDELETE_REQUESTS_PER_BATCH - 1), SECONDS_PER_READ),
    calls(batchCount, SECONDS_PER_WRITE),
  );
}

/** An object a rewind brings records back to, as its bring back reads it. */
export interface BroughtBackObject {
  /** Records sent to the undelete: those that come back with a parent are not. */
  records: number;
  /** Child relationships it deletes along: the children that come back with each batch. */
  cascades: number;
  /** Emails, whose task comes back with each: what names it is read with every batch. */
  emails?: boolean;
}

/**
 * The reads that tell which tasks come back with a batch of emails
 * (`emailTaskTogether.ts`): the task each email in the bin names, then those
 * of these the bin holds, or, where a deleted email no longer tells it, the
 * task each names once back.
 */
const EMAIL_TASK_READS = 2;

/**
 * The reads, per batch of emails about to be deleted, that tell which of them
 * a task keeps (`ForgeRunRemoval.emailsOfTasksHeld`): the task each names,
 * which goes with it, then who changed those tasks last, and when.
 */
const EMAIL_HELD_READS = 2;

/** What those reads cost of the records of an object, sent or gone along: nothing but of emails. */
const emailsHeldCost = (objectApiName: string | undefined, batchCount: number): Cost =>
  objectApiName === EMAIL_MESSAGE
    ? calls(batchCount * EMAIL_HELD_READS, SECONDS_PER_READ)
    : NOTHING;

/**
 * What a rewind's bring back costs (`rewindOrg`): per batch of 200 of an
 * object, the undelete's own three requests, the children the recycle bin
 * holds of the batch read through each of the relationships they come back
 * through before it goes, five reads a call, and what the undelete left on
 * its records read back; of emails, what names the tasks that come back with
 * them.
 */
export function bringBackCost(objects: readonly BroughtBackObject[]): Cost {
  return sum(
    ...objects
      .filter((object) => object.records > 0)
      .map(({ records, cascades, emails }) => {
        const batchCount = batches(records);
        return sum(
          undeleteCost([records]),
          calls(batchCount * callsFor(cascades, QUERIES_PER_COMPOSITE), SECONDS_PER_SMALL_CALL),
          calls(batchCount * REWIND_UNDELETE_STAMPS_PER_BATCH, SECONDS_PER_READ),
          calls(emails === true ? batchCount * EMAIL_TASK_READS : 0, SECONDS_PER_READ),
        );
      }),
  );
}

/** Records of one object an act writes, and how. */
interface RecordsWritten {
  objectApiName: string;
  does: 'write' | 'delete' | 'undelete';
  records: number;
  /** Set of an update no date of its records holds back: they are read before it too. */
  unheld?: true;
}

/** The update that sets records back to Draft before their delete: none but of an object {@link toDraftCost} prices. */
function setToDraft(objectApiName: string, records: number): RecordsWritten[] {
  return isSetToDraft(objectApiName)
    ? [{ objectApiName, does: 'write', records, unheld: true }]
    : [];
}

/** Whether a removal sets the records of an object past Draft back to Draft before it deletes them. */
function isSetToDraft(objectApiName: string): boolean {
  return STATUS_LIFECYCLES[objectApiName] !== undefined && !DELETED_PAST_DRAFT.has(objectApiName);
}

/** What sums the records of an object: see `changesAhead.ts`. */
function summing(
  objectApiName: string,
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
): readonly string[] {
  const known = SUMMED_THROUGH[objectApiName]?.map((field) => field.replace(/Id$/, ''));
  if (known) return known;
  return objectApiName.endsWith('__c') ? (relationships?.get(objectApiName)?.masters ?? []) : [];
}

/** How many objects, of `watched`, a write of `written` may sign records of, as `datedAnewBy` tells them. */
function signedObjects(
  { objectApiName, does, unheld }: RecordsWritten,
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
  watched: ReadonlySet<string>,
): number {
  const known = relationships?.get(objectApiName);
  // As many as go in one call, for an object whose lookups the caller did not read.
  if (known === undefined) return Math.min(watched.size, QUERIES_PER_COMPOSITE);
  const signed = new Set(known.names);
  let level = known.names ?? [];
  for (let up = 1; up < LEVELS_DATED; up++) {
    level = level.flatMap((name) => summing(name, relationships));
    for (const name of level) signed.add(name);
  }
  if (unheld) signed.add(objectApiName);
  if (does !== 'write') {
    for (const name of known.clears ?? []) signed.add(name);
    // What goes or comes back with them, as deep as it hangs, and what each hangs from.
    const along = new Map<string, Set<string>>();
    const parents = [objectApiName];
    for (const parent of parents) {
      for (const child of relationships?.get(parent)?.cascadeChildren ?? []) {
        const hangsFrom = along.get(child);
        along.set(child, (hangsFrom ?? new Set()).add(parent));
        if (!hangsFrom && watched.has(child)) parents.push(child);
      }
    }
    for (const master of watched) {
      if (master === objectApiName || signed.has(master)) continue;
      const under = relationships?.get(master)?.cascadeChildren ?? [];
      const dates = under.some((child) => {
        const from = along.get(child);
        return (
          from !== undefined &&
          (from.size > 1 || !from.has(master)) &&
          (child.endsWith('__c') || DATED_THROUGH[child] !== undefined)
        );
      });
      if (dates) signed.add(master);
    }
  }
  return [...signed].filter((name) => watched.has(name)).length;
}

/**
 * What reading what others change costs an act that writes `written`
 * (`OthersMeanwhile`): before each of its calls, the objects of `watched` the
 * call may sign records of, five a call. Not counted: a Bulk API job has them
 * read again every half minute it lasts, and an account given its owner back
 * has what is under it read too.
 *
 * @param lately - The rows of each object others changed in the minutes before
 *   it begins, which each of these reads gives again until those minutes are
 *   past ({@link ASKED_AGAIN_MS}): the pages after the first of the longest are
 *   counted for each.
 */
export function othersReadCost(
  written: readonly RecordsWritten[],
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
  watched: ReadonlySet<string>,
  lately: RewindDiff['stampedLately'] = [],
): Cost {
  const requests = written
    .filter(({ records }) => records > 0)
    .reduce((total, of) => {
      const sent =
        of.does === 'delete' && of.records >= BULK_DELETE_THRESHOLD
          ? callsFor(of.records, BULK_DELETE_JOB_RECORDS)
          : batches(of.records);
      const signed = signedObjects(of, relationships, watched);
      return total + sent * callsFor(signed, QUERIES_PER_COMPOSITE);
    }, 0);
  const withThose = Math.min(requests, Math.ceil(ASKED_AGAIN_MS / 1_000 / SECONDS_PER_WRITE));
  const rows = lately.flatMap(({ objectApiName: name, count }) =>
    watched.has(name) ? [count] : [],
  );
  return sum(
    calls(requests, SECONDS_PER_SMALL_CALL),
    calls(withThose * (pagesOf(Math.max(0, ...rows)) - 1), SECONDS_PER_ID_PAGES),
  );
}

/**
 * What giving `records` records of one object their values back costs, in
 * chunks of {@link SNAPSHOT_CHUNK_IDS}, a call of `restoreOverwrites` each:
 * per chunk, its clock and its user; the org's values read by id, in the
 * object's column groups; per update, its records' dates read again right
 * before it (`changedSinceRead`); the updates; and the stamps they left read
 * back.
 */
export function restoreCost(records: number, fields: readonly string[]): Cost {
  let cost = NOTHING;
  for (let left = records; left > 0; left -= SNAPSHOT_CHUNK_IDS) {
    const chunk = Math.min(left, SNAPSHOT_CHUNK_IDS);
    cost = sum(
      cost,
      calls(RESTORE_FIXED_REQUESTS, SECONDS_PER_SMALL_CALL),
      calls(readsById(chunk, fields), SECONDS_PER_READ),
      calls(batches(chunk), SECONDS_PER_READ),
      calls(runRequestsEstimate([{ rows: chunk }]), SECONDS_PER_WRITE),
      calls(batches(chunk), SECONDS_PER_READ),
    );
  }
  return cost;
}

/**
 * What a rewind's bring back costs beyond its own for the `records` records
 * of one object of the checkpoint that come back with a parent it brings
 * back: as each batch of what it brings back is named, the records the bin
 * holds under them through each of the object's `cascades`, five a call, 200
 * of them at a time — at most a part-full read per batch it brings back
 * (`topBatches`), and one per 200 of them; of `emails`, what names the tasks
 * that come back with them, read as often. Under records outside the
 * checkpoint that come back with a parent, what the bin holds is read as it
 * is found, and not counted.
 */
function cameBackUnderCost(
  records: number,
  cascades: number,
  topBatches: number,
  emails: boolean,
): Cost {
  if (records === 0 || topBatches === 0) return NOTHING;
  return sum(
    calls(
      (topBatches + batches(records)) * callsFor(cascades, QUERIES_PER_COMPOSITE),
      SECONDS_PER_SMALL_CALL,
    ),
    calls(emails ? (topBatches + batches(records)) * EMAIL_TASK_READS : 0, SECONDS_PER_READ),
  );
}

/** The relationships of an object, as its describe lists them, that a rewind reads through. */
export interface ObjectRelationships {
  /**
   * Child relationships the org deletes along or restricts a delete by, to an
   * object a person works in: what the dependents check reads. Not told which
   * objects those are, every one of them, the most it reads.
   */
  dependents: number;
  /**
   * Of {@link dependents}, those something in the org points through, as the
   * removal asks each first, past one read of the object's records: those
   * alone are read for each 200. Absent, every one is.
   */
  pointing?: number;
  /** Child relationships the org deletes along: the children that come back with a record. */
  cascades: number;
  /**
   * The objects of those children, by API name: a record of one the rewind
   * deletes may hold values of this one's in place. Absent, any object read
   * before this one in the checkpoint's order may.
   */
  cascadeChildren?: string[];
  /** The objects its lookups name: a write to one of its records may sign records of theirs. */
  names?: string[];
  /** Of those, the ones it is a detail of, which may sum it. */
  masters?: string[];
  /** The objects a lookup of which a delete of one of its records clears, and signs those records. */
  clears?: string[];
  /** The org keeps the object's field history: read of what a rewind gave back (`changesUnderWrites.ts`). */
  history?: true;
  /**
   * Of the child relationships the org deletes along, those to an object
   * outside the checkpoint, and of them those to an object a person works
   * in. A read of what changed since describes the org's objects once when
   * an object it would delete records of has the first, and reads the
   * second under every two hundred of those records — of emails, the task
   * each names too, which no relationship lists. Absent, both are counted
   * from the objects outside the last read found records in.
   */
  outside?: { all: number; worked: number };
}

const childRelationshipsSchema = z
  .object({
    name: z.string().nullish(),
    childRelationships: z
      .array(
        z
          .object({
            childSObject: z.string().optional(),
            field: z.string().optional(),
            cascadeDelete: z.boolean().optional(),
            restrictedDelete: z.boolean().optional(),
          })
          .loose(),
      )
      .nullish(),
  })
  .loose();

/** What is outside a checkpoint, as {@link relationshipsOf} tells an object's children. */
export interface CheckpointBounds {
  /** The checkpoint's objects, by API name in lower case. */
  inCheckpoint: ReadonlySet<string>;
  /**
   * The objects a person works in (`workedObjects`), by API name; none known
   * when the org's objects were not described.
   */
  worked?: ReadonlySet<string>;
}

/**
 * An object's relationships as its describe lists them: every one the org
 * deletes along or restricts a delete by, of which the dependents check reads
 * those whose child people work in only — those alone, given the objects a
 * person works in. Given the checkpoint's bounds, those it deletes along to
 * an object outside them too.
 *
 * A command line's rewind of a record created since in each of three
 * objects, in a checkpoint of 204 objects of a scratch org, was estimated at
 * 287 requests and sent 155: its preview priced a fresh read of the org,
 * which a rewind from the preview it just showed does not send, and every
 * relationship the three objects' describes list. Replayed on the memory
 * org, whose describes had listed no relationship to an object no one works
 * in, the estimate was exact until they listed some: an object's history,
 * sharing rows and feed, which the check never reads.
 */
export function relationshipsOf(describe: unknown, bounds?: CheckpointBounds): ObjectRelationships {
  const { name: objectApiName, childRelationships } = childRelationshipsSchema.parse(describe);
  const children = childRelationships ?? [];
  const cascading = children.filter((r) => r.cascadeDelete === true);
  const workedIn = bounds?.worked;
  const relationships: ObjectRelationships = {
    dependents: children.filter(
      (r) =>
        (r.cascadeDelete === true || r.restrictedDelete === true) &&
        (workedIn === undefined || (r.childSObject !== undefined && workedIn.has(r.childSObject))),
    ).length,
    cascades: cascading.length,
    cascadeChildren: [
      ...new Set(cascading.flatMap((r) => (r.childSObject === undefined ? [] : [r.childSObject]))),
    ],
  };
  const { lookups, cleared } = tiesIn(describe);
  const dating = datingLookups(lookups);
  if (dating.length > 0) relationships.names = [...new Set(dating.map(({ to: [name] }) => name))];
  const masters = dating.filter(({ master }) => master).map(({ to: [name] }) => name);
  if (masters.length > 0) relationships.masters = masters;
  if (cleared.size > 0) relationships.clears = [...cleared.keys()];
  if (fieldHistoryOf(describe) !== undefined) relationships.history = true;
  if (bounds === undefined) return relationships;
  const outside = children.filter(
    (r) =>
      r.cascadeDelete === true &&
      r.childSObject !== undefined &&
      !bounds.inCheckpoint.has(r.childSObject.toLowerCase()),
  );
  const worked = outside.filter(
    (r) => r.childSObject !== undefined && bounds.worked?.has(r.childSObject) === true,
  );
  // The task an email names goes with it, and is read beside them.
  const tasks =
    objectApiName === EMAIL_MESSAGE && !bounds.inCheckpoint.has(TASK.toLowerCase()) ? 1 : 0;
  return { ...relationships, outside: { all: outside.length, worked: worked.length + tasks } };
}

/**
 * The relationships of an object the removal's check of dependents reads, as
 * its describe lists them: those the org deletes along or restricts a delete
 * by, to an object a person works in — every such one, not told which those
 * are. What a preview asks the org of, as the removal asks it, whether
 * anything points through each ({@link ObjectRelationships.pointing}).
 */
export function dependentRelationshipsOf(
  describe: unknown,
  worked: ReadonlySet<string> | undefined,
): Array<{ childSObject: string; field: string }> {
  return (childRelationshipsSchema.parse(describe).childRelationships ?? []).flatMap((r) =>
    (r.cascadeDelete === true || r.restrictedDelete === true) &&
    r.childSObject !== undefined &&
    r.field !== undefined &&
    (worked === undefined || worked.has(r.childSObject))
      ? [{ childSObject: r.childSObject, field: r.field }]
      : [],
  );
}

/** The relationships of `objectApiName` given, or the most read for one object when none were. */
function relationshipsFor(
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
  objectApiName: string,
): ObjectRelationships {
  return (
    relationships?.get(objectApiName) ?? {
      dependents: UNDESCRIBED_RELATIONSHIPS,
      cascades: UNDESCRIBED_RELATIONSHIPS,
    }
  );
}

/**
 * What deleting `records` records of one object costs, as the removal sends
 * them (`deleteRounds`): past {@link BULK_DELETE_THRESHOLD}, jobs of one size
 * of up to {@link BULK_DELETE_JOB_RECORDS} records, each priced by the calls
 * it sends; else, and for a file and its versions whatever their number,
 * REST calls of 200. Before each of them, one read of what someone changed of
 * its records since they were read (`unlessChanged`), which takes the records
 * they hang from too. Not counted: an object still to go read by the date of
 * its changes beside it (`changesAhead`), as one that names what goes, seldom
 * since the children go first.
 */
function deletesCost(records: number, objectApiName: string | undefined): Cost {
  if (
    records < BULK_DELETE_THRESHOLD ||
    objectApiName === FILE_VERSION ||
    objectApiName === FILE_DOCUMENT
  ) {
    const sent = runRequestsEstimate([{ rows: records }]);
    return sum(
      calls(sent, SECONDS_PER_WRITE),
      calls(objectApiName === FILE_LINK ? 0 : sent, SECONDS_PER_READ),
    );
  }
  const jobs = Math.ceil(records / BULK_DELETE_JOB_RECORDS);
  const size = Math.ceil(records / jobs);
  let cost = NOTHING;
  for (let left = records; left > 0; left -= size) {
    const job = Math.min(left, size);
    cost = sum(cost, {
      apiRequests: bulkJobRequests({ stateReads: bulkJobStateReads(job) }) + 1,
      seconds: bulkJobSeconds(job) + SECONDS_PER_READ,
    });
  }
  return cost;
}

/**
 * What one call of `removeRunRecords` costs, per object the records it
 * deletes: the global describe, its clock and its user; per object, its
 * describe, its records read by id, the reads of what depends on them — each
 * relationship asked once whether anything points through it when the object
 * has more than one batch, then read per batch, and of emails the tasks that
 * go with them ({@link EMAIL_HELD_READS}) — and the deletes, as REST
 * calls of 200 or, past 10,000 records of an object, as the Bulk API jobs the
 * removal sends them in, each with the read of what changed that goes before
 * it (`deletesCost`); before them, an order past Draft set
 * back to Draft (`toDraftCost`).
 *
 * Which records a record that stays holds is known only once the rest has
 * gone: those it holds are checked again then, and what the removal leaves
 * is read back, a few requests per 200 records held that are not counted.
 *
 * Told of an object the relationships something in the org points through
 * (`pointing`), those alone are read per batch of a page of more than one:
 * the others the removal asks once and reads no further. Not told, every
 * one is, the most it reads: a rewind of 1,000 contacts of an org whose
 * contacts held nothing but their account relations was estimated 173
 * requests and sent 84, twenty relationships priced five reads each.
 *
 * Told how many records hang from an object's through each relationship
 * (`under`), the pages past the first of a read that fills its limit are
 * counted (`pagesPastTheFirst`): uncounted, a rewind of an account under
 * which 2,000 opportunities hung said 76 requests and sent 84.
 *
 * @param pageRecords - The records of an object the removal is handed a page
 *   at a time, and checks its dependents for a page at a time: a rewind's
 *   spooled plan comes in pages of 2,000 (`RUN_RECORDS_PAGE`), each of more
 *   than one batch asking its relationships again whether anything points
 *   through them. A plan held in memory is one page.
 */
export function removalCost(
  objects: ReadonlyArray<{
    records: number;
    dependents: number;
    pointing?: number;
    objectApiName?: string;
    under?: readonly number[];
  }>,
  pageRecords = Number.POSITIVE_INFINITY,
): Cost {
  const removed = objects.filter((object) => object.records > 0);
  if (removed.length === 0) return NOTHING;
  return sum(
    calls(REMOVAL_FIXED_REQUESTS, SECONDS_PER_SMALL_CALL),
    ...removed.map(({ records, dependents, pointing, objectApiName, under }) => {
      const batchCount = batches(records);
      /** Per page: one of more than one batch asks each relationship first, and reads those that answer. */
      let dependentReads = (under ?? []).reduce(
        (pages, rows) => pages + pagesPastTheFirst(rows, batchCount),
        0,
      );
      const readsOf = (page: number): number =>
        page > 1 ? dependents + Math.min(pointing ?? dependents, dependents) * page : dependents;
      for (let left = records; left > 0; left -= pageRecords) {
        dependentReads += readsOf(batches(Math.min(left, pageRecords)));
      }
      return sum(
        calls(1, SECONDS_PER_SMALL_CALL),
        calls(batchCount, SECONDS_PER_READ),
        calls(dependentReads, SECONDS_PER_DEPENDENTS_READ),
        emailsHeldCost(objectApiName, batchCount),
        toDraftCost(objectApiName, batchCount, dependentReads),
        deletesCost(records, objectApiName),
      );
    }),
  );
}

/**
 * What a removal reads below what goes with its parents when it is asked to
 * (`RunRemovalOptions.goesWithParentReadBelow`) — an undo sends back to the
 * recycle bin what came back with the records it removes: per object, its
 * describe, unless the removal described it for its own records, and the
 * reads of what depends on its records, each relationship asked once
 * whether anything points through it past one batch, then read per batch, and
 * of emails the tasks that go with them ({@link EMAIL_HELD_READS}).
 * What goes along a level further down is read too, uncounted: what came
 * with it is not known before.
 *
 * @param described - The objects the removal reads records of: described already.
 */
export function readBelowCost(
  along: ReadonlyArray<{ objectApiName: string; count: number }>,
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
  described: ReadonlySet<string>,
): Cost {
  return sum(
    ...along
      .filter(({ count }) => count > 0)
      .map(({ objectApiName, count }) => {
        const { dependents } = relationshipsFor(relationships, objectApiName);
        const anyPointing = count > RECORDS_PER_CALL ? dependents : 0;
        return sum(
          calls(described.has(objectApiName) ? 0 : 1, SECONDS_PER_DESCRIBE_CALL),
          calls(anyPointing + dependents * batches(count), SECONDS_PER_DEPENDENTS_READ),
          emailsHeldCost(objectApiName, batches(count)),
        );
      }),
  );
}

/**
 * What a removal sends to set an object's records past Draft back to Draft
 * before it deletes them, the one way the platform deletes an order
 * (`backToDraft`): the org's statuses read once, which tell the Draft one;
 * per batch, the records' own status read by id and what holds them read as
 * their delete reads it; what someone changed of them read, then an update,
 * of 200 a call, every record counted as past Draft, which only those are;
 * and, as it ends, their status read again by id, to give it back to those the
 * delete left (`putBackStatuses`), which it reads whatever the delete did.
 * Nothing for an object with no status lifecycle, nor for a contract, deleted
 * as it stands.
 */
function toDraftCost(
  objectApiName: string | undefined,
  batchCount: number,
  dependentsReads: number,
): Cost {
  if (objectApiName === undefined || !isSetToDraft(objectApiName)) return NOTHING;
  return sum(
    calls(1, SECONDS_PER_SMALL_CALL),
    calls(batchCount, SECONDS_PER_READ),
    calls(dependentsReads, SECONDS_PER_DEPENDENTS_READ),
    calls(batchCount, SECONDS_PER_READ),
    calls(batchCount, SECONDS_PER_WRITE),
    calls(batchCount, SECONDS_PER_READ),
  );
}

// ─── A read of what changed since a checkpoint ───────────────────────────────

/**
 * An object of a checkpoint, as an estimate reads it. Whether Salesforce
 * undeletes its records on their own tells, of its records gone for good,
 * those a read found by scanning its ids from those it named so as they lay
 * in the recycle bin: absent, it does. Its place in the checkpoint's order
 * and its fields a parent's delete takes it along by tell which objects its
 * records may hold values of in place: absent, any object.
 */
export type EstimatedObject = Pick<CheckpointObject, 'objectApiName' | 'records' | 'fields'> &
  Partial<Pick<CheckpointObject, 'undeletable' | 'readOrder' | 'cascadeParents'>>;

/** What the reads of what changed since a checkpoint are estimated from. */
export interface DiffEstimateInput {
  /** The checkpoint's objects (`OrgCheckpoint.objects`). */
  objects: readonly EstimatedObject[];
  /**
   * What the last read found: the objects that moved, those it could not
   * read, the records to delete that go with a parent it deletes too, never
   * sent, and, of the records to delete of objects Salesforce undeletes only
   * with their parent, those deleted on their own, whatever the reason Undo
   * couldn't bring them back. Told neither, every record to delete is
   * counted sent.
   */
  diff: Pick<RewindDiff, 'objects' | 'unread'> &
    Partial<
      Pick<
        RewindDiff,
        | 'undoCannot'
        | 'withParentDeleted'
        | 'parentsOutsideRequests'
        | 'relationsRequests'
        | 'fieldsRequests'
        | 'described'
        | 'stampedLately'
        | 'activeLastHour'
        | 'files'
        | 'filesRequests'
        | 'access'
      >
    >;
  /**
   * Per object, its relationships as its describe lists them
   * ({@link relationshipsOf}). One not given, of an object the rewind
   * deletes from or brings back to, is counted at the most a removal was
   * seen to read for one object; and what a read counts outside the
   * checkpoint under its records to delete, from the objects outside the
   * last read found records in.
   */
  relationships?: ReadonlyMap<string, ObjectRelationships>;
}

/** Records created or brought back since that a rewind deletes, in its first pass. */
function deletedFirst(object: RewindDiffObject): number {
  return object.toDelete.createdSince + object.toDelete.broughtBackSince;
}

/**
 * Records a rewind sends to the undelete: those that come back with a parent
 * are not sent; carriers are, to be deleted again by the second pass.
 */
function sentBack(object: RewindDiffObject): number {
  return object.toBringBack.inBin + object.toBringBack.deletedWhileTaken + carriers(object);
}

/** Records a rewind brings back for a moment, with what they took along, and deletes again. */
function carriers(object: RewindDiffObject): number {
  return object.toBringBack.carriers ?? 0;
}

/** Records the second pass deletes: what came back with a parent, and the carriers. */
function deletedNext(object: RewindDiffObject): number {
  return object.toDelete.comesBackWithParent + carriers(object);
}

/**
 * Records deleted since with a parent the rewind does not bring back: read in
 * the bin as those it brings back are, and their object described to tell
 * them.
 */
function stranded(object: RewindDiffObject): number {
  return object.cannotUndo
    .filter(
      (cannot) =>
        cannot.reason === 'deletedWithCreatedParent' ||
        cannot.reason === 'deletedWithParentOutside',
    )
    .reduce((total, cannot) => total + cannot.count, 0);
}

/** Records a rewind brings back, those that come with a parent included: not the carriers. */
function broughtBack(object: RewindDiffObject): number {
  return sentBack(object) - carriers(object) + object.toBringBack.withParent;
}

/**
 * Records a rewind gives their checkpoint values back: those changed since,
 * and those it brings back that the snapshot holds, which come back with the
 * values they had when deleted.
 */
function givenBack(object: RewindDiffObject): number {
  return object.toGiveBack.records + object.toBringBack.inBin + object.toBringBack.withParent;
}

/** Records deleted since that the recycle bin no longer holds, and that a rewind cannot make again. */
function goneForGood(object: RewindDiffObject): number {
  return object.cannotUndo
    .filter((cannot) => cannot.reason === 'goneForGood')
    .reduce((total, cannot) => total + cannot.count, 0);
}

/** Records a rewind makes again with new Ids: those the recycle bin no longer gives back. */
function toRecreate(object: RewindDiffObject): number {
  return object.toRecreate ?? 0;
}

/**
 * Records deleted since that the recycle bin no longer gives back, which a
 * read finds by scanning their object's ids: those made again, and those
 * that cannot be.
 */
function lost(object: RewindDiffObject): number {
  return goneForGood(object) + toRecreate(object);
}

/**
 * Calls the reads of what lies outside the checkpoint under `records`
 * records to delete take: a chunk of {@link SNAPSHOT_CHUNK_IDS} at a time, a
 * read of each of `relationships` per 200 of them, five reads a call.
 */
function outsideReads(records: number, relationships: number): number {
  let reads = 0;
  for (let left = records; left > 0 && relationships > 0; left -= SNAPSHOT_CHUNK_IDS) {
    const chunk = Math.min(left, SNAPSHOT_CHUNK_IDS);
    reads += callsFor(relationships * batches(chunk), QUERIES_PER_COMPOSITE);
  }
  return reads;
}

/** One object of the checkpoint as a read of what changed since reads it. */
interface ObjectRead {
  objectApiName: string;
  /** Rows of its read of what moved, among the live records (L). */
  live: number;
  /** Rows of its read of what was deleted (D). */
  deleted: number;
  /** Records whose current values it reads by id. */
  valued: number;
  /** Whether it is described up front: it has records to bring back, or read coming back. */
  backTo: boolean;
  /** Records it finds to delete: its describe after, and what lies outside under them. */
  deletes: number;
  /** Whether every id of it is scanned for the records gone for good. */
  scans: boolean;
  /** Whether its drift describe came back whole, answering for its relationships. */
  whole: boolean;
  /** Its relationships to objects outside the checkpoint, as described or as last found. */
  outside: { all: number; worked: number };
}

/** The objects outside the checkpoint whose records hang from those of `object`, as a read counted them. */
function heldOutside(object: RewindDiffObject): number {
  const named = [...object.outside, ...(object.platformRows ?? [])];
  return new Set(named.map(({ objectApiName }) => objectApiName)).size;
}

/**
 * How a read finds `object`, as the last read found it: what moved, which
 * values it reads, what it describes. A record of an object Salesforce
 * undeletes only with its parent, found in the bin with its parent staying,
 * is gone for good: brought back by nothing, it was still read as one coming
 * back. Of any other object, a record gone for good was found by scanning the
 * object's ids.
 */
function readOf(
  object: RewindDiffObject,
  held: EstimatedObject,
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
): ObjectRead {
  const gone = lost(object);
  return {
    objectApiName: object.objectApiName,
    live: object.toGiveBack.records + object.touched + deletedFirst(object) + object.unexplained,
    deleted: broughtBack(object) + deletedNext(object) + stranded(object),
    valued: object.toGiveBack.records + object.touched + object.toBringBack.withParent,
    backTo:
      broughtBack(object) + carriers(object) + stranded(object) > 0 ||
      (held.undeletable === false && gone > 0),
    deletes: deletedFirst(object),
    scans: gone > 0 && held.undeletable !== false,
    whole: object.schemaDrift !== undefined,
    outside: relationships?.get(object.objectApiName)?.outside ?? {
      all: heldOutside(object),
      worked: heldOutside(object),
    },
  };
}

/**
 * How a read finds `object` once a pass of the rewind went through, as the
 * last read found it: what it gave back and brought back moved since and holds
 * its checkpoint values — its values read, nothing to do —, what it deleted is
 * in the recycle bin, what came back with a parent waits for the second pass
 * until it deletes it, and what it does not touch is found as before. A
 * record brought back that was deleted while the checkpoint was taken is live
 * and not in the snapshot: found, and left, as one the checkpoint does not
 * explain. A record made again is live under its new Id, which the checkpoint
 * holds it by: stamped since, its values read; only what could not be made
 * again is still scanned for.
 */
function readAfterPass(
  object: RewindDiffObject,
  held: EstimatedObject,
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
  secondPassThrough: boolean,
  kept = 0,
): ObjectRead {
  const first = readOf(object, held, relationships);
  const back = object.toBringBack;
  const waiting = secondPassThrough ? 0 : deletedNext(object);
  return {
    ...first,
    live:
      object.toGiveBack.records +
      object.touched +
      object.unexplained +
      broughtBack(object) +
      toRecreate(object) +
      waiting +
      kept,
    deleted: Math.max(
      0,
      deletedFirst(object) + deletedNext(object) - waiting - kept + stranded(object),
    ),
    valued:
      object.toGiveBack.records +
      object.touched +
      back.inBin +
      back.withParent +
      toRecreate(object),
    backTo: stranded(object) > 0 || (held.undeletable === false && goneForGood(object) > 0),
    scans: goneForGood(object) > 0 && held.undeletable !== false,
    deletes: waiting + kept,
  };
}

/**
 * What one read of the org since the checkpoint costs, each part as
 * `rewindDiff` sends it, given how it finds each object (`reads`), the
 * objects it reads again for being unread last time, and the users it names:
 *
 * - its clock;
 * - the change reads, of the objects that moved and of those the last read
 *   could not read, in the checkpoint's order, the drift describes of the
 *   objects something moved in between their pre-checks and the rest, 25 a
 *   call with a file's link, and, after the counts, of those nothing moved in
 *   that hold fewer records than the checkpoint, 25 a call: as many as the
 *   last read described (`RewindDiff.described`), or, of a diff that does not
 *   say, every object at once;
 * - the values of the records changed since, and of those that come back
 *   with a parent — their lookup names a record brought back, so they are
 *   read whatever their stamps — by id, in each object's column groups;
 * - the describes of the objects it brings records back to, 25 a call, which
 *   tell the lookups that name them; then the describe of each object it
 *   deletes records of that none of those was; the org's objects, described
 *   once, when one of them deletes records along outside the checkpoint; and
 *   a read of each such relationship to an object a person works in, per 200
 *   records to delete, five a call;
 * - every id of each object some of whose records it found gone for good, an
 *   object at a time;
 * - the names of the users who last changed what it found, 200 a read, five
 *   reads a call; none when it found nothing to delete or give back;
 * - for a checkpoint that holds files, the describe of a file's link beside
 *   the drift describes, the org's objects described once — what tells the
 *   object of the record a link names — and what its reads of the links and
 *   the files sent, as the last read counted them (`filesRequests`): those
 *   reads follow the links and files found, which an estimate cannot know
 *   before;
 * - of the custom fields gone from a drift describe, the reads of the
 *   Tooling API's `FieldDefinition` that told those deleted from those
 *   hidden, as the last read counted them (`fieldsRequests`).
 *
 * A drift describe that came back whole — the object's fields changed in the
 * day before the take or since, which its drift tells — answers for its
 * relationships too, and the object is not described again.
 */
function readCost(
  objects: readonly EstimatedObject[],
  reads: ReadonlyMap<string, ObjectRead>,
  unread: ReadonlySet<string>,
  users: number,
  described: RewindDiff['described'],
  parentsOutside = 0,
  files?: FilesRead,
  fieldsTold = 0,
): Cost {
  const moved: MovedObject[] = [];
  const scans: Cost[] = [];
  let values = 0;
  let describedFirst = 0;
  let describedAfter = 0;
  let describesGlobal = false;
  let outside = 0;
  for (const { objectApiName, records, fields } of objects) {
    const read = reads.get(objectApiName);
    if (read === undefined) {
      if (unread.has(objectApiName)) moved.push({ objectApiName, live: 0, deleted: 0 });
      continue;
    }
    moved.push({ objectApiName, live: read.live, deleted: read.deleted });
    values += readsById(read.valued, fields);
    if (read.backTo && !read.whole) describedFirst++;
    if (read.scans) scans.push(streamedReadsCost([pagesOf(records)]));
    if (read.deletes === 0) continue;
    if (!read.whole && !read.backTo) describedAfter++;
    if (read.outside.all > 0) describesGlobal = true;
    outside += outsideReads(read.deletes, read.outside.worked);
  }
  if (files !== undefined) describesGlobal = true;
  const link = files !== undefined ? 1 : 0;
  const describes =
    described === undefined
      ? callsFor(objects.length + link, SUBREQUESTS_PER_COMPOSITE)
      : callsFor(described.first + link, SUBREQUESTS_PER_COMPOSITE) +
        callsFor(described.later, SUBREQUESTS_PER_COMPOSITE);
  return sum(
    calls(DIFF_FIXED_REQUESTS, SECONDS_PER_SMALL_CALL),
    calls(describes, SECONDS_PER_DESCRIBE_CALL),
    changeReadsCost({
      objects: objects.length,
      held: objects.filter((object) => object.records > 0).map((object) => object.objectApiName),
      moved,
    }),
    calls(values, SECONDS_PER_READ),
    calls(callsFor(describedFirst, SUBREQUESTS_PER_COMPOSITE), SECONDS_PER_DESCRIBE_CALL),
    calls(describedAfter, SECONDS_PER_SMALL_CALL),
    calls(describesGlobal ? 1 : 0, SECONDS_PER_DESCRIBE_CALL),
    calls(outside, SECONDS_PER_SMALL_CALL),
    calls(parentsOutside, SECONDS_PER_SMALL_CALL),
    calls(fieldsTold, SECONDS_PER_SMALL_CALL),
    calls(files?.requests ?? 0, SECONDS_PER_READ),
    ...scans,
    calls(callsFor(callsFor(users, USERS_PER_READ), QUERIES_PER_COMPOSITE), SECONDS_PER_SMALL_CALL),
  );
}

/** What the reads of a checkpoint's files sent, as the last read counted them. */
interface FilesRead {
  requests: number;
}

/** The files' part of a read, for a diff of a checkpoint that holds files; none for one that holds none. */
function filesReadOf(diff: DiffEstimateInput['diff']): FilesRead | undefined {
  return diff.files !== undefined ? { requests: diff.filesRequests ?? 0 } : undefined;
}

/** The checkpoint's objects the last read found, by name, each with how a read finds it. */
function readsOf(
  input: DiffEstimateInput,
  find: (object: RewindDiffObject, held: EstimatedObject) => ObjectRead,
): Map<string, ObjectRead> {
  const found = new Map(input.diff.objects.map((object) => [object.objectApiName, object]));
  const reads = new Map<string, ObjectRead>();
  for (const held of input.objects) {
    const object = found.get(held.objectApiName);
    if (object) reads.set(held.objectApiName, find(object, held));
  }
  return reads;
}

/**
 * What one read of the org since the checkpoint costs as the last read found
 * the org — a preview, a rewind's fresh diff — each part as `rewindDiff`
 * sends it: see {@link readCost}.
 */
export function diffEstimate(input: DiffEstimateInput): Cost {
  const users = new Set(input.diff.objects.flatMap((object) => Object.keys(object.lastChangedBy)));
  return readCost(
    input.objects,
    readsOf(input, (object, held) => readOf(object, held, input.relationships)),
    new Set(input.diff.unread.map((object) => object.objectApiName)),
    users.size,
    input.diff.described,
    (input.diff.parentsOutsideRequests ?? 0) + (input.diff.relationsRequests ?? 0),
    filesReadOf(input.diff),
    input.diff.fieldsRequests ?? 0,
  );
}

/**
 * What a rewind limited to some objects leaves of `found`, an object not
 * picked as the read found it, once it deleted what `act` counts of it.
 */
function leftOf(found: RewindDiffObject, act: RewindDiffObject): RewindDiffObject {
  const less = (all: number, taken: number): number => Math.max(0, all - taken);
  return {
    ...found,
    toDelete: {
      createdSince: less(deletedFirst(found), deletedFirst(act)),
      broughtBackSince: 0,
      comesBackWithParent: less(
        found.toDelete.comesBackWithParent,
        act.toDelete.comesBackWithParent,
      ),
    },
  };
}

/** One object read in two parts: what the rewind did to some of its records, and what it left of them. */
function readTogether(done: ObjectRead, left: ObjectRead): ObjectRead {
  return {
    ...done,
    live: done.live + left.live,
    deleted: done.deleted + left.deleted,
    valued: done.valued + left.valued,
    backTo: done.backTo || left.backTo,
    deletes: done.deletes + left.deletes,
    scans: done.scans || left.scans,
  };
}

/**
 * What a read of the org costs once a pass of the rewind went through, as the
 * last read found it (`readAfterPass`): the read after the first pass, which
 * plans the second, or the verify, once the second deleted what came back
 * with a parent. Before the second, the records that came back with a parent
 * are to delete, and the users who last changed them named.
 *
 * A rewind limited to some objects reads every object again. It finds as
 * before those it writes nothing to and, of an object not picked it deletes
 * records of, the records it leaves. It reads the files of a checkpoint that
 * holds some, whichever objects are picked: left out with the files, which it
 * does not write, that read was two requests short of what was sent, live.
 */
function readAfterPassCost(
  input: DiffEstimateInput & Pick<RewindEstimateInput, 'readDiff' | 'kept'>,
  secondPassThrough: boolean,
  stampedAnew = false,
): Cost {
  const kept = new Map(
    (input.kept ?? []).map(({ objectApiName, count }) => [objectApiName, count]),
  );
  // Before the second, what it finds to give back — the activation the org
  // stamped anew on what the first made again — names who last changed it;
  // so does what it finds still to delete, which it kept.
  const names =
    (!secondPassThrough &&
      (stampedAnew || input.diff.objects.some((object) => deletedNext(object) > 0))) ||
    kept.size > 0;
  // What a pass made again in an object nothing moved in moved it: its
  // describe goes with the others', before the change reads.
  const described = input.diff.described;
  const read = input.readDiff ?? input.diff;
  const acts = new Map(input.diff.objects.map((object) => [object.objectApiName, object]));
  /** Who last changed what it finds as before, whose names it reads as the last read did. */
  const users = new Set<string>();
  let accountsLeft = false;
  const foundBefore = (object: RewindDiffObject, held: EstimatedObject): ObjectRead => {
    const before = readOf(object, held, input.relationships);
    if (before.deletes > 0 || before.valued > 0 || deletedNext(object) > 0) {
      for (const user of Object.keys(object.lastChangedBy)) users.add(user);
    }
    if (object.objectApiName === ACCOUNT && before.deletes > 0) accountsLeft = true;
    return before;
  };
  const reads = readsOf({ ...input, diff: read }, (object, held) => {
    const act = acts.get(object.objectApiName);
    if (act === undefined) return foundBefore(object, held);
    const done = readAfterPass(
      act,
      held,
      input.relationships,
      secondPassThrough,
      kept.get(object.objectApiName),
    );
    return act === object ? done : readTogether(done, foundBefore(leftOf(object, act), held));
  });
  return readCost(
    input.objects,
    reads,
    new Set(read.unread.map((object) => object.objectApiName)),
    Math.max(names ? 1 : 0, users.size),
    described === undefined ? undefined : { first: described.first + described.later, later: 0 },
    (input.diff.parentsOutsideRequests ?? 0) +
      // Read again of the accounts it kept or left, still to delete.
      (kept.has(ACCOUNT) || accountsLeft ? (input.diff.relationsRequests ?? 0) : 0),
    filesReadOf(read),
    input.diff.fieldsRequests ?? 0,
  );
}

// ─── The rewind and the undo ─────────────────────────────────────────────────

/** What a rewind's estimate is made from. */
export interface RewindEstimateInput extends DiffEstimateInput {
  /**
   * Requests the preview's read of the org's automation took
   * (`ForgeTargetAutomation.requests`): the rewind reads it again before it
   * writes. 0 when the preview read none.
   */
  automationRequests: number;
  /**
   * Requests the preview's read of whether the org delivers the emails its
   * automation sends took (`DeliverabilityRead.requests`): the rewind reads
   * it again before it writes, when something that still runs sends one.
   * Absent when the preview read none.
   */
  deliverabilityRequests?: number;
  /**
   * Requests the lease of the mute the rewind holds while it writes sends,
   * from its take to its release, the leases other runs left past their end
   * released as it is taken (`muteLeaseRequests`). Absent when it mutes
   * nothing.
   */
  muteRequests?: number;
  /**
   * The duplicate record sets the preview named, which the org's rules made
   * since the checkpoint of the records the rewind deletes
   * (`rewindDuplicateSets.ts`): the pass that deletes those records reads
   * them again, with their items, and deletes them first. Absent, none.
   */
  duplicateSets?: number;
  /**
   * Of a rewind limited to some objects, the diff of every object: it reads
   * them all again, before its first pass and after each, the objects it
   * leaves found as before. Absent, {@link diff} is every object read. Priced
   * on the objects picked alone, a rewind of contacts whose accounts and
   * account relations it left read 1,024 records more than its estimate said.
   */
  readDiff?: DiffEstimateInput['diff'];
  /** The objects a rewind is limited to: what others change is read in those alone. Absent, every one. */
  picked?: ReadonlySet<string>;
  /**
   * The users whose writes are the rewind's own (`rewindWriters`), as far as
   * its preview knows them. What they alone changed in the minutes before,
   * its reads of what others change leave out.
   */
  own?: readonly string[];
  /**
   * The rewind acts on the diff the command line just showed, read in the
   * same command, and reads no fresh one: the objects it brings records back
   * to are then described as it brings them back.
   */
  reusesPreview?: boolean;
  /**
   * Per object, the records to delete its plan keeps, for what hangs from
   * them that it leaves — what outside the checkpoint was made since under
   * them, without `acceptOutside` —, and those they hang from: the read after
   * each pass finds them still to delete, reads what lies outside under them
   * again, and names who changed them. Priced as gone, the rewind of every
   * object of a run that kept two contacts for their duplicate rule's items,
   * and the account they hang from, sent 90 requests for 81 estimated, live.
   * Absent, none.
   */
  kept?: ReadonlyArray<{ objectApiName: string; count: number }>;
}

/**
 * What making records again costs, per object the records it makes: an insert
 * of 200 records a call. Its describe, which tells the fields a new record
 * takes, is read with those of every object the rewind writes to. A lookup to
 * a record made after the one that names it — a record pointing at one of its
 * own object — is filled in by an update of its own and the read before it,
 * not counted.
 */
export function recreateCost(perObject: readonly number[]): Cost {
  return sum(...perObject.map((records) => calls(batches(records), SECONDS_PER_WRITE)));
}

/**
 * What the emails made again add ({@link recreateCost}): whom their relations
 * tie them to, the relations Salesforce wrote with them and when, 200 a read,
 * and the addresses of the emails (`settlingReads`); and, 200 tasks at a time,
 * when the emails went in, which task each names, the tasks Salesforce wrote
 * and whose they are, then an update that gives those what the checkpoint
 * holds.
 */
export function emailsRemadeCost(remade: {
  emails: number;
  relations: number;
  tasks: number;
}): Cost {
  const settled = remade.relations === 0 ? 0 : settlingReads(remade.relations);
  // Those of an email that stands are settled too, and nothing else is read of it.
  const relations = calls(settled + batches(remade.relations), SECONDS_PER_READ);
  if (remade.emails === 0) return relations;
  return sum(
    relations,
    calls(batches(remade.relations), SECONDS_PER_READ),
    calls(4 * batches(remade.tasks), SECONDS_PER_READ),
    calls(batches(remade.tasks), SECONDS_PER_WRITE),
  );
}

/**
 * What telling the tasks Salesforce wrote again as `relations` tied emails to
 * their contacts costs (`emailTasksTwice.ts`), one a relation: those the
 * rewind deletes, and those of the same contacts, 200 a read.
 */
export function emailTasksTwiceCost(relations: number): Cost {
  return calls(2 * batches(relations), SECONDS_PER_READ);
}

/**
 * The fields the org stamps as an order or a contract is activated — when,
 * and by whom —, by API name in lower case: a record made again as a draft,
 * then given its status back, is stamped anew, and the read after the first
 * pass finds it differing from the checkpoint, which the second pass gives
 * back. The checkpoint of an activated order of a C1 org held both.
 */
const ACTIVATION_STAMPS: ReadonlySet<string> = new Set(['activateddate', 'activatedbyid']);

/**
 * What giving the orders and contracts a rewind makes again their status
 * back costs: the platform refuses one made past Draft, so each is made at
 * the org's Draft status, read once per object from its statuses
 * (`OrderStatus`, `ContractStatus`), then given its own, 200 an update —
 * every record counted as past Draft, which only those are. The org's clock
 * is asked once, and each update is held to the read right before it
 * (`giveOwedValues`): two reads, the products made under an order having dated
 * it again within the second. Nothing for an object with no status lifecycle.
 */
export function statusBackCost(
  objects: ReadonlyArray<{ objectApiName: string; records: number }>,
): Cost {
  const drafted = objects.filter(
    ({ objectApiName, records }) => records > 0 && STATUS_LIFECYCLES[objectApiName] !== undefined,
  );
  return sum(
    calls(drafted.length > 0 ? 1 : 0, SECONDS_PER_SMALL_CALL),
    ...drafted.map(({ records }) =>
      sum(
        calls(1, SECONDS_PER_SMALL_CALL),
        calls(2 * batches(records), SECONDS_PER_READ),
        calls(batches(records), SECONDS_PER_WRITE),
      ),
    ),
  );
}

/** Bytes, about, a rewind keeps in its journal for 15 days. */
function journalBytes(given: number, ids: number): number {
  return given * JOURNAL_BYTES_PER_VALUES + ids * JOURNAL_BYTES_PER_ID;
}

/**
 * What one more call of `restoreOverwrites` over some records of an object
 * costs beyond what one over all of them costs: its clock and its user, and
 * a part-full read of each column group, update with the read before it, and
 * stamps read.
 */
function splitCost(fields: readonly string[]): Cost {
  return sum(
    calls(RESTORE_FIXED_REQUESTS, SECONDS_PER_SMALL_CALL),
    calls(readGroupsOf(fields), SECONDS_PER_READ),
    calls(1, SECONDS_PER_READ),
    calls(1, SECONDS_PER_WRITE),
    calls(1, SECONDS_PER_READ),
  );
}

/** How a rewind may give an object's records back, as far as the diff tells. */
interface GivenBackWays {
  /** After its deletes: records of an object it deletes may hold values of these in place. */
  held: boolean;
  /** Before them as well: records of an object it deletes may be parents of these. */
  twice: boolean;
  /** In its second pass: records of an object that comes back with a parent may hold them. */
  nextPass: boolean;
}

/**
 * What giving `records` records of one object back costs, as `rewindOrg`
 * gives them, a chunk of 2,000 a call (`restoreCost`):
 *
 * - an order's status, alone, before its other fields: a call of its own per
 *   chunk, on the orders that were Draft at the checkpoint;
 * - records it gives back after its deletes — values the records it deletes
 *   held in place — kept first, read by id before the pass writes, and given
 *   back in calls of their own;
 * - of those, records it gives back before its deletes as well, children of
 *   records it deletes: given back before in calls of their own too;
 * - records whose children come back with a parent, given back by the second
 *   pass after it deleted those: kept first, and given back there.
 *
 * Which of an object's records each of these takes is known once the rewind
 * plans its pass: an object that may take some is counted as if each took
 * all of its records, so the count is the most it sends.
 */
function givenBackCost(
  objectApiName: string,
  records: number,
  fields: readonly string[],
  ways: GivenBackWays,
): Cost {
  if (records === 0) return NOTHING;
  const status =
    objectApiName === 'Order'
      ? fields.find((field) => field.toLowerCase() === 'status')
      : undefined;
  const statusFields = status === undefined ? [] : [status];
  const phase = (count: number): Cost =>
    sum(restoreCost(count, fields), status ? restoreCost(count, statusFields) : NOTHING);
  const split = sum(splitCost(fields), status ? splitCost(statusFields) : NOTHING);
  const keptFirst = calls(readsById(records, fields), SECONDS_PER_READ);
  return sum(
    phase(records),
    ways.held ? sum(keptFirst, split) : NOTHING,
    ways.held && ways.twice ? sum(phase(records), split) : NOTHING,
    ways.nextPass ? sum(keptFirst, split) : NOTHING,
  );
}

/**
 * Whether records of `child` may hold values of `parent`'s in place: the
 * describe of `parent` lists `child` among the objects its delete takes along;
 * or, not described, `child` is held by some parent's delete and read before
 * `parent` in the checkpoint's order, children first.
 */
function mayHangFrom(
  child: EstimatedObject | undefined,
  childName: string,
  parent: EstimatedObject,
  relationships: ReadonlyMap<string, ObjectRelationships> | undefined,
): boolean {
  const children = relationships?.get(parent.objectApiName)?.cascadeChildren;
  if (children !== undefined) return children.includes(childName);
  if (child?.cascadeParents !== undefined && child.cascadeParents.length === 0) return false;
  if (child?.readOrder !== undefined && parent.readOrder !== undefined) {
    return child.readOrder < parent.readOrder;
  }
  return true;
}

/**
 * What a rewind sends once it has read the org and found something to write,
 * each part as `rewindOrg` sends it:
 *
 * - the user it writes as, and what changed since the read it acts on, asked
 *   just before its first write: the newest stamp of each object, five a call
 *   (`changedBeforeWriting.ts`), then the records of those something was
 *   stamped in over the five minutes before that read. What it reads of an
 *   object only when something was changed meanwhile is not counted;
 * - pass 1: the bring back, parents first (`bringBackCost`), and the org's
 *   objects described for it unless the read before did; what it makes again
 *   (`recreateCost`), and the status of the orders and contracts it makes as
 *   drafts (`statusBackCost`); the give-back, before and after the deletes
 *   (`givenBackCost`); the removal of what was created or brought back since
 *   (`removalCost`);
 * - the read after it, which plans pass 2 and is the verify when pass 2 has
 *   nothing to do;
 * - pass 2 and the verify after it, when records come back with a parent:
 *   pass 2 deletes them, and gives back what they held in place; and when it
 *   makes again orders or contracts whose activation the checkpoint holds,
 *   which the org stamps anew as they are given their status back: pass 2
 *   gives it back;
 * - the links between files and records it removes, inserts again and gives
 *   their sharing back, 200 a call each (`linkWritesCost`).
 *
 * The read after a pass finds the org as the rewind leaves it, never a
 * preview's worth of work. Not counted: a record sent again without a field
 * the org refused, what the org's automation does in answer, a second pass
 * for what the first left refused, and the records the first leaves for one
 * of these reasons, which the read after it finds.
 */
export function rewindWritesCost(input: RewindEstimateInput): Cost {
  const objects = input.diff.objects;
  const heldOf = new Map(input.objects.map((object) => [object.objectApiName, object]));
  const relationships = (objectApiName: string): ObjectRelationships =>
    relationshipsFor(input.relationships, objectApiName);
  // Every reason together: of an object Salesforce undeletes only with its
  // parent, a record Undo couldn't bring back is sent on its own, whether its
  // parent stays or is deleted after it.
  const alone = input.diff.undoCannot
    ? input.diff.undoCannot.reduce(
        (sum, { objectApiName, count }) =>
          sum.set(objectApiName, (sum.get(objectApiName) ?? 0) + count),
        new Map<string, number>(),
      )
    : undefined;
  const along = input.diff.withParentDeleted
    ? new Map(
        input.diff.withParentDeleted.map(({ objectApiName, count }) => [objectApiName, count]),
      )
    : undefined;
  /**
   * Records the first pass hands its removal: all but those that go with a
   * parent it deletes too, which hold nothing given back in place. A diff that
   * does not count those tells, of an object Salesforce undeletes only with
   * its parent, the records deleted on their own, but those that come back
   * with a parent, which the second pass deletes.
   */
  const kept = new Map(
    (input.kept ?? []).map(({ objectApiName, count }) => [objectApiName, count]),
  );
  /**
   * Of {@link deletedFirst}, what its plan keeps for what hangs from it is
   * neither sent nor gone with a parent: priced as sent, the contacts and
   * relations a rewind kept for a duplicate rule's items made every rewind
   * that keeps something estimate 118 requests where it sent 86, live.
   */
  const sentFirst = (object: RewindDiffObject): number =>
    Math.max(0, sentOrAlong(object) - (kept.get(object.objectApiName) ?? 0));
  const sentOrAlong = (object: RewindDiffObject): number => {
    if (along !== undefined) {
      return Math.max(0, deletedFirst(object) - (along.get(object.objectApiName) ?? 0));
    }
    if (alone === undefined || heldOf.get(object.objectApiName)?.undeletable !== false) {
      return deletedFirst(object);
    }
    const own = (alone.get(object.objectApiName) ?? 0) - object.toDelete.comesBackWithParent;
    return Math.max(0, Math.min(deletedFirst(object), own));
  };
  const deleting = objects.filter((object) => sentFirst(object) > 0);
  const comingBack = objects.filter((object) => deletedNext(object) > 0);
  /** Whether records of one of `children` may hang from records of `parent`. */
  const holds = (parent: EstimatedObject, children: readonly RewindDiffObject[]): boolean =>
    children.some(
      (child) =>
        child.objectApiName !== parent.objectApiName &&
        mayHangFrom(
          heldOf.get(child.objectApiName),
          child.objectApiName,
          parent,
          input.relationships,
        ),
    );
  /** Whether records of `child` may hang from records of one of `parents`. */
  const hangs = (child: EstimatedObject, parents: readonly RewindDiffObject[]): boolean =>
    parents.some((parent) => {
      const held = heldOf.get(parent.objectApiName);
      return (
        held !== undefined &&
        parent.objectApiName !== child.objectApiName &&
        mayHangFrom(child, child.objectApiName, held, input.relationships)
      );
    });
  /**
   * How many records hang from those of `object` the removal is handed, by
   * object: those outside the checkpoint, those Salesforce writes of its own,
   * and those of the checkpoint that go with a parent, never sent.
   */
  const hangingUnder = (object: RewindDiffObject): number[] => {
    const held = heldOf.get(object.objectApiName);
    const withParent = [...(along ?? [])].filter(
      ([name, count]) =>
        count > 0 &&
        held !== undefined &&
        mayHangFrom(heldOf.get(name), name, held, input.relationships),
    );
    return [
      ...[...object.outside, ...(object.platformRows ?? [])].map(({ count }) => count),
      ...withParent.map(([, count]) => count),
    ];
  };
  const topBatches = objects.reduce((total, object) => total + batches(sentBack(object)), 0);
  const sets = input.duplicateSets ?? 0;
  // The org's objects, described once a record with children to read comes
  // back — which of them the org does not query — unless the read the rewind
  // acts on described them, for records to delete with children outside it.
  const describedBefore =
    input.reusesPreview !== true &&
    objects.some(
      (object) =>
        deletedFirst(object) > 0 &&
        (input.relationships?.get(object.objectApiName)?.outside?.all ?? heldOutside(object)) > 0,
    );
  const backWithChildren = objects.some(
    (object) => sentBack(object) > 0 && relationships(object.objectApiName).cascades > 0,
  );
  // What goes with a parent and is set back to Draft first — an order past
  // Draft would keep it —, as the removal sets it back: its statuses, then a
  // batch's own status and what holds them read, and an update. Priced as
  // nothing, a rewind of accounts whose order went with one sent 88 requests
  // for 75 estimated, live.
  // Its object is described to read what holds them, which the removal
  // describes for its own objects alone: one none of whose records it sends
  // is described for it (`DependentsCheck.heldAmong`), live.
  const draftedAlong = objects.map((object) => {
    const records = along?.get(object.objectApiName) ?? 0;
    if (records === 0) return NOTHING;
    const { dependents, pointing } = relationships(object.objectApiName);
    const page = batches(records);
    const drafted = toDraftCost(
      object.objectApiName,
      page,
      page > 1 ? dependents + Math.min(pointing ?? dependents, dependents) * page : dependents,
    );
    return drafted.apiRequests > 0 && sentFirst(object) === 0
      ? sum(drafted, calls(1, SECONDS_PER_DESCRIBE_CALL))
      : drafted;
  });
  const remadeOf = (name: string): number =>
    objects
      .filter(({ objectApiName }) => objectApiName === name)
      .reduce((records, object) => records + toRecreate(object), 0);
  const passOne = sum(
    ...draftedAlong,
    calls(backWithChildren && !describedBefore ? 1 : 0, SECONDS_PER_DESCRIBE_CALL),
    bringBackCost(
      objects.map((object) => ({
        records: sentBack(object),
        cascades: relationships(object.objectApiName).cascades,
        emails: object.objectApiName === EMAIL_MESSAGE,
      })),
    ),
    ...objects.map((object) =>
      cameBackUnderCost(
        object.toBringBack.withParent,
        relationships(object.objectApiName).cascades,
        topBatches,
        object.objectApiName === EMAIL_MESSAGE,
      ),
    ),
    ...objects.map((object) => {
      const held = heldOf.get(object.objectApiName);
      if (held === undefined) return NOTHING;
      return givenBackCost(object.objectApiName, givenBack(object), held.fields, {
        held: holds(held, deleting),
        twice: hangs(held, deleting),
        nextPass: holds(held, comingBack),
      });
    }),
    recreateCost(objects.map(toRecreate)),
    emailsRemadeCost({
      emails: remadeOf(EMAIL_MESSAGE),
      relations: remadeOf(EMAIL_RELATION),
      tasks: remadeOf(TASK),
    }),
    objects.some(({ objectApiName }) => objectApiName === TASK)
      ? emailTasksTwiceCost(
          objects
            .filter(({ objectApiName }) => objectApiName === EMAIL_RELATION)
            .reduce((written, object) => written + toRecreate(object) + givenBack(object), 0),
        )
      : NOTHING,
    statusBackCost(
      objects.map((object) => ({
        objectApiName: object.objectApiName,
        records: toRecreate(object),
      })),
    ),
    // The sets read again before the deletes, to the last, then their items,
    // 200 sets a read, their object described — whether its user may delete
    // them —, and deleted in the same removal, their items hanging from them.
    calls(
      sets > 0 ? 2 + pagesPastTheFirst(sets, 1) + callsFor(sets, RECORDS_PER_CALL) : 0,
      SECONDS_PER_READ,
    ),
    removalCost(
      [
        ...objects.map((object) => ({
          objectApiName: object.objectApiName,
          records: sentFirst(object),
          dependents: relationships(object.objectApiName).dependents,
          pointing: relationships(object.objectApiName).pointing,
          under: hangingUnder(object),
        })),
        ...deletedOutsideOf(input.diff).map(({ objectApiName, count }) => ({
          objectApiName,
          records: count,
          dependents: relationships(objectApiName).dependents,
        })),
        { objectApiName: DUPLICATE_SET_OBJECT, records: sets, dependents: 1 },
      ],
      RUN_RECORDS_PAGE,
    ),
  );
  // What it gave back, read once it is through: what someone changed in the
  // moment before it wrote it, by the field history of each object the org
  // keeps one of.
  const given = objects.filter((object) => givenBack(object) > 0);
  const underWrites = calls(
    callsFor(
      given.filter((object) => {
        const known = input.relationships?.get(object.objectApiName);
        return known === undefined || known.history === true;
      }).length,
      QUERIES_PER_COMPOSITE,
    ),
    SECONDS_PER_READ,
  );
  // What it makes again of the orders and contracts whose activation the
  // checkpoint holds: the second pass gives it back, every record counted as
  // past Draft, as their status is (`statusBackCost`). Not counted, a rewind
  // that made an activated order again, live, sent 48 requests for 33
  // estimated, its second pass giving the order back its checkpoint values,
  // on both gates of the C1 orgs.
  const stamped = objects.flatMap((object) => {
    const held = heldOf.get(object.objectApiName);
    const records = toRecreate(object);
    if (records === 0 || held === undefined) return [];
    if (STATUS_LIFECYCLES[object.objectApiName] === undefined) return [];
    return held.fields.some((field) => ACTIVATION_STAMPS.has(field.toLowerCase()))
      ? [{ objectApiName: object.objectApiName, records, cost: restoreCost(records, held.fields) }]
      : [];
  });
  const passTwo =
    comingBack.length > 0 || stamped.length > 0
      ? sum(
          removalCost(
            comingBack.map((object) => ({
              objectApiName: object.objectApiName,
              records: deletedNext(object),
              dependents: relationships(object.objectApiName).dependents,
              pointing: relationships(object.objectApiName).pointing,
            })),
            RUN_RECORDS_PAGE,
          ),
          ...stamped.map(({ cost }) => cost),
          readAfterPassCost(input, true),
        )
      : NOTHING;
  const asked = input.objects.length - (input.readDiff ?? input.diff).unread.length;
  const written: RecordsWritten[] = [
    ...objects.flatMap((object): RecordsWritten[] => {
      const { objectApiName } = object;
      const remade = toRecreate(object);
      const [first, next] = [sentFirst(object), deletedNext(object)];
      return [
        { objectApiName, does: 'undelete', records: sentBack(object) },
        { objectApiName, does: 'write', records: remade },
        // Then the status of those made as drafts.
        ...(STATUS_LIFECYCLES[objectApiName] === undefined
          ? []
          : [{ objectApiName, does: 'write', records: remade } as const]),
        { objectApiName, does: 'write', records: givenBack(object) },
        ...setToDraft(objectApiName, first + (along?.get(objectApiName) ?? 0)),
        { objectApiName, does: 'delete', records: first },
        ...setToDraft(objectApiName, next),
        { objectApiName, does: 'delete', records: next },
      ];
    }),
    ...stamped.map(({ objectApiName, records }) => ({
      objectApiName,
      does: 'write' as const,
      records,
    })),
    ...deletedOutsideOf(input.diff).map(({ objectApiName, count }) => ({
      objectApiName,
      does: 'delete' as const,
      records: count,
    })),
  ];
  const watched = new Set(
    input.objects
      .map((object) => object.objectApiName)
      .filter((name) => input.picked?.has(name) !== false),
  );
  // What ties the objects it watches and those it writes to, described
  // together before its first write, but those its read of the org described.
  const tied = new Set([
    ...watched,
    ...written.flatMap(({ objectApiName, records }) => (records > 0 ? [objectApiName] : [])),
  ]);
  const undescribed = [...tied].filter(
    (name) => input.reusesPreview === true || input.relationships?.has(name) !== true,
  );
  const read = input.readDiff ?? input.diff;
  const own = new Set((input.own ?? []).map(keyOf));
  const othersActive = (read.activeLastHour ?? []).some((user) => !own.has(keyOf(user)));
  const othersRead = sum(
    calls(callsFor(undescribed.length, SUBREQUESTS_PER_COMPOSITE), SECONDS_PER_DESCRIBE_CALL),
    othersReadCost(
      written,
      input.relationships,
      watched,
      othersActive ? read.stampedLately : undefined,
    ),
  );
  return sum(
    calls(REWIND_USER_REQUESTS, SECONDS_PER_SMALL_CALL),
    oneRowCalls(callsFor(Math.max(0, asked), QUERIES_PER_COMPOSITE)),
    streamedReadsCost((read.stampedLately ?? []).map(({ count }) => pagesOf(count))),
    passOne,
    linkWritesCost(input.diff.files),
    readAfterPassCost(input, false, stamped.length > 0),
    passTwo,
    underWrites,
    othersRead,
  );
}

/** Links a rewind writes: those it removes, inserts again and gives their sharing back. */
function linksWritten(files: RewindDiff['files']): number {
  return files === undefined ? 0 : files.unlink + files.relink + files.updateLinks;
}

/**
 * What a rewind's writes of links cost: each of the three kinds in REST
 * collections of 200 — a link removed, one inserted again under a new Id
 * (Salesforce brings none back from the recycle bin), one given its sharing
 * back — never mixed in one call. Not counted: what the rewind reads again
 * of the links to tell what the org did not bring back with a file or a
 * record, which follows what it finds.
 */
export function linkWritesCost(files: RewindDiff['files']): Cost {
  if (files === undefined) return NOTHING;
  return calls(
    callsFor(files.unlink, LINKS_PER_CALL) +
      callsFor(files.relink, LINKS_PER_CALL) +
      callsFor(files.updateLinks, LINKS_PER_CALL),
    SECONDS_PER_WRITE,
  );
}

/**
 * The API requests, time and disk a rewind costs, about, from what the
 * preview found, in the order a rewind goes: the guard and the day's limits;
 * the fresh diff, unless it acts on the one the command line just read; and,
 * once it has something to write, the automation read and its writes
 * (`rewindWritesCost`). The records counted are the three numbers of the
 * preview and the records it makes again; the bytes, what the journal keeps
 * of them and of the links it writes. A rewind that writes links alone —
 * a file linked since to a record that stays — writes all the same.
 */
export function rewindEstimate(
  input: RewindEstimateInput,
): Omit<CheckpointEstimate, 'apiRequestsLeft'> {
  const objects = input.diff.objects;
  const toDelete = objects.reduce(
    (total, object) => total + deletedFirst(object) + object.toDelete.comesBackWithParent,
    0,
  );
  const toGiveBack = objects.reduce((total, object) => total + object.toGiveBack.records, 0);
  const toBringBack = objects.reduce((total, object) => total + broughtBack(object), 0);
  const recreated = objects.reduce((total, object) => total + toRecreate(object), 0);
  const records = toDelete + toGiveBack + toBringBack + recreated;
  const reads = sum(
    calls(ACT_FIXED_REQUESTS + accessRequestsOf(input.diff), SECONDS_PER_SMALL_CALL),
    input.reusesPreview === true
      ? NOTHING
      : diffEstimate({ ...input, diff: input.readDiff ?? input.diff }),
  );
  const files = input.diff.files;
  if (records === 0 && linksWritten(files) === 0) {
    return {
      records: 0,
      apiRequests: reads.apiRequests,
      seconds: Math.ceil(reads.seconds),
      bytes: 0,
    };
  }
  const cost = sum(
    reads,
    calls(input.automationRequests, SECONDS_PER_READ),
    calls(input.deliverabilityRequests ?? 0, SECONDS_PER_SMALL_CALL),
    calls(input.muteRequests ?? 0, SECONDS_PER_SMALL_CALL),
    rewindWritesCost(input),
  );
  return {
    records,
    apiRequests: cost.apiRequests,
    seconds: Math.ceil(cost.seconds),
    // A record made again is journaled twice: before its insert, by the Id
    // it had, and after, by its new one.
    bytes:
      journalBytes(
        objects.reduce((total, object) => total + givenBack(object), 0),
        toDelete + toBringBack + 2 * recreated,
      ) + linkJournalBytes(files),
  };
}

/**
 * Bytes, about, a rewind's journal keeps of the links it writes: a link it
 * removes whole, which an undo inserts again; the Id of one it inserts,
 * which an undo removes; the sharing a link had, which an undo gives back.
 */
function linkJournalBytes(files: RewindDiff['files']): number {
  if (files === undefined) return 0;
  return (
    files.unlink * JOURNAL_BYTES_PER_LINK +
    files.relink * JOURNAL_BYTES_PER_ID +
    files.updateLinks * JOURNAL_BYTES_PER_LINK
  );
}

/** What a rewind did to one object, as its journal says: what an undo takes back. */
export interface RewoundObject {
  objectApiName: string;
  /** Records it deleted: an undo brings them back. */
  deleted: number;
  /** Records it brought back: an undo sends them back to the recycle bin. */
  broughtBack: number;
  /** Records it gave values back: an undo gives them the values it wrote over. */
  givenBack: number;
  /**
   * Of {@link givenBack}, those whose values records it deleted held in
   * place: an undo gives them back in calls of their own, before those
   * records come back. Absent when there is none.
   */
  givenBackHeld?: number;
}

/**
 * SOAP calls an undo that gives values back sends once: the org's clock, which
 * the writes that give them back are held to (`updateUnlessChanged`), and
 * whatever else the undo dates is read on.
 */
const UNDO_CLOCK_REQUESTS = 1;

/**
 * What an undo's give-back of `records` records of one object costs, a chunk
 * of {@link SNAPSHOT_CHUNK_IDS} a call of `restoreOverwrites`: per chunk, the
 * org's values read by id in the object's column groups, the updates, and
 * before each its records' dates read again.
 */
function undoGiveBackCalls(records: number, fields: readonly string[]): Cost {
  let cost = NOTHING;
  for (let left = records; left > 0; left -= SNAPSHOT_CHUNK_IDS) {
    const chunk = Math.min(left, SNAPSHOT_CHUNK_IDS);
    cost = sum(
      cost,
      calls(readsById(chunk, fields), SECONDS_PER_READ),
      calls(batches(chunk), SECONDS_PER_READ),
      calls(runRequestsEstimate([{ rows: chunk }]), SECONDS_PER_WRITE),
    );
  }
  return cost;
}

/**
 * What an undo's give-back of one object's records costs: those held in
 * place given back in calls of their own, before the records that held them
 * come back, the rest after (`undoGiveBackCalls`); then every one read again
 * by id, a chunk at a time, once the undo is through.
 */
function undoRestoreCost(object: RewoundObject, fields: readonly string[]): Cost {
  const held = Math.min(object.givenBackHeld ?? 0, object.givenBack);
  let reread = NOTHING;
  for (let left = object.givenBack; left > 0; left -= SNAPSHOT_CHUNK_IDS) {
    reread = sum(
      reread,
      calls(readsById(Math.min(left, SNAPSHOT_CHUNK_IDS), fields), SECONDS_PER_READ),
    );
  }
  return sum(
    undoGiveBackCalls(held, fields),
    undoGiveBackCalls(object.givenBack - held, fields),
    reread,
  );
}

/**
 * SOAP calls an undo sends once, before its first undelete, when it brings
 * records back and gives some back: its user, who the records its undeletes
 * restamp are read by, beside the clock ({@link UNDO_CLOCK_REQUESTS}).
 */
const UNDO_RESTAMPED_FIXED_REQUESTS = 1;

/**
 * What reading what an undo's undeletes restamped of one object's records it
 * gives back costs (`undoRewind`): before its first undelete, a read by id
 * per {@link RECORDS_PER_CALL} records of whether each changed since the
 * rewind; before each of its give-backs, another of those that did not, those
 * held in place apart from the rest.
 */
function undoRestampedReads(object: RewoundObject): Cost {
  const held = Math.min(object.givenBackHeld ?? 0, object.givenBack);
  return calls(
    batches(object.givenBack) + batches(held) + batches(object.givenBack - held),
    SECONDS_PER_READ,
  );
}

/** What an undo's estimate is made from. */
export interface UndoEstimateInput {
  /** The checkpoint's objects (`OrgCheckpoint.objects`). */
  objects: readonly EstimatedObject[];
  /** What the rewind's journal says it did, per object. */
  rewound: readonly RewoundObject[];
  /** Requests a read of the org's automation takes: the undo reads it before it writes. */
  automationRequests: number;
  /** As {@link RewindEstimateInput.relationships}. */
  relationships?: ReadonlyMap<string, ObjectRelationships>;
  /**
   * What goes back to the recycle bin with its parent, per object
   * (`SpooledUndoPlans.goesWithParent`): read below as it goes
   * ({@link readBelowCost}). Absent, nothing is.
   */
  along?: ReadonlyArray<{ objectApiName: string; count: number }>;
  /**
   * What comes back with the records it brings back, per object
   * (`SpooledUndoPlans.comesWithParent`): the emails among it are read for the
   * task each names. Absent, none is.
   */
  comingAlong?: ReadonlyArray<{ objectApiName: string; count: number }>;
}

/**
 * The reads of an undo that tell which tasks came back with the emails it
 * brings back (`TasksBackWithEmails`), when it sends tasks of its own: per
 * batch of the emails it sends, and of those that come back with a record.
 */
function tasksBackCost({ rewound, comingAlong = [] }: UndoEstimateInput): Cost {
  const sent = (name: string): number =>
    rewound.find(({ objectApiName }) => objectApiName === name)?.deleted ?? 0;
  if (sent(TASK) === 0) return NOTHING;
  const along =
    comingAlong.find(({ objectApiName }) => objectApiName === EMAIL_MESSAGE)?.count ?? 0;
  const batchCount = batches(sent(EMAIL_MESSAGE)) + batches(along);
  return calls(batchCount * EMAIL_TASK_READS, SECONDS_PER_READ);
}

/**
 * The API requests and time an undo costs, about, from what the rewind's
 * journal says it did (`rewoundObjects`), each brick as `undoRewind` sends
 * it: the guard and the day's limits; the automation read; the removal of
 * what the rewind brought back; what it deleted brought back, saying back no
 * stamps, and which tasks came back with its emails; what its undeletes restamped of what it gives back, read before each
 * give-back; what it wrote over given back, by chunks of 2,000; and one verify,
 * the records it gave back read again by their ids. What it brought back and
 * sent back the bricks read around their own writes, and are not read again.
 * It keeps nothing more on this machine.
 */
export function undoEstimate(
  input: UndoEstimateInput,
): Omit<CheckpointEstimate, 'apiRequestsLeft'> {
  const fieldsOf = new Map(input.objects.map((object) => [object.objectApiName, object.fields]));
  const records = input.rewound.reduce(
    (total, object) => total + object.deleted + object.broughtBack + object.givenBack,
    0,
  );
  const fixed = calls(ACT_FIXED_REQUESTS, SECONDS_PER_SMALL_CALL);
  if (records === 0) {
    return {
      records: 0,
      apiRequests: fixed.apiRequests,
      seconds: Math.ceil(fixed.seconds),
      bytes: 0,
    };
  }
  const brings = input.rewound.some((object) => object.deleted > 0);
  const gives = input.rewound.some((object) => object.givenBack > 0);
  /** The objects the undo's removal reads records of. */
  const removed = new Set(
    input.rewound.filter((object) => object.broughtBack > 0).map((object) => object.objectApiName),
  );
  const goingAlong = (input.along ?? []).map((object) => object.objectApiName);
  const describedByRemoval = new Set([
    ...removed,
    ...(removed.size > 0 ? (input.along ?? []) : [])
      .filter(({ count }) => count > 0)
      .map(({ objectApiName }) => objectApiName),
  ]);
  const restamped =
    brings && gives
      ? sum(
          calls(UNDO_RESTAMPED_FIXED_REQUESTS, SECONDS_PER_SMALL_CALL),
          ...input.rewound.map(undoRestampedReads),
        )
      : NOTHING;
  const cost = sum(
    fixed,
    calls(input.automationRequests, SECONDS_PER_READ),
    restamped,
    removalCost(
      input.rewound.map((object) => ({
        objectApiName: object.objectApiName,
        records: object.broughtBack,
        dependents: relationshipsFor(input.relationships, object.objectApiName).dependents,
      })),
    ),
    // Read only by a removal that runs: one that has records of its own.
    removed.size > 0 ? readBelowCost(input.along ?? [], input.relationships, removed) : NOTHING,
    // Saying back no stamps — an undo taken up again plans only what the one
    // before left — it reads neither the clock nor its user.
    undeleteCost(input.rewound.map((object) => object.deleted)),
    tasksBackCost(input),
    gives ? calls(UNDO_CLOCK_REQUESTS, SECONDS_PER_SMALL_CALL) : NOTHING,
    othersReadCost(
      input.rewound.flatMap(({ objectApiName, deleted, givenBack, givenBackHeld }) => {
        const held = Math.min(givenBackHeld ?? 0, givenBack);
        return [
          { objectApiName, does: 'undelete' as const, records: deleted },
          { objectApiName, does: 'write' as const, records: held },
          { objectApiName, does: 'write' as const, records: givenBack - held },
        ];
      }),
      input.relationships,
      new Set([
        ...input.rewound
          .filter((object) => object.broughtBack + object.givenBack > 0)
          .map((object) => object.objectApiName),
        ...goingAlong,
      ]),
    ),
    // Once its values are back, its deletes read so what goes along with theirs alone.
    othersReadCost(
      input.rewound.map(({ objectApiName, broughtBack }) => ({
        objectApiName,
        does: 'delete',
        records: broughtBack,
      })),
      input.relationships,
      new Set(goingAlong),
    ),
    // The objects it writes to described for it, but those its removal describes.
    calls(
      input.rewound.filter(
        (object) =>
          object.deleted + object.givenBack > 0 && !describedByRemoval.has(object.objectApiName),
      ).length,
      SECONDS_PER_DESCRIBE_CALL,
    ),
    ...input.rewound.map((object) =>
      undoRestoreCost(object, fieldsOf.get(object.objectApiName) ?? []),
    ),
  );
  return { records, apiRequests: cost.apiRequests, seconds: Math.ceil(cost.seconds), bytes: 0 };
}

// ─── The budget gate ─────────────────────────────────────────────────────────

/** An act a checkpoint refuses past the requests the org has left today. */
export type BudgetedAct = 'take' | 'rewind' | 'undo';

/** What each act says it is, what to do, and what it did not do, as its refusal reads. */
const BUDGET_WORDS: Readonly<Record<BudgetedAct, { what: string; then: string; done: string }>> = {
  take: {
    what: 'This checkpoint',
    then:
      'Take it once the org has requests to spare — the limit is counted over the last 24 ' +
      'hours — or pick fewer objects.',
    done: 'No record was read.',
  },
  rewind: {
    what: 'This rewind',
    // A rewind limited to some objects reads and writes theirs alone: the
    // way through a day's limit that does not wait for it.
    then:
      'Rewind once the org has requests to spare — the limit is counted over the last 24 ' +
      'hours — or rewind fewer of its objects at a time, which sends only theirs (the objects ' +
      'ticked in the preview, or --object on a command line).',
    done: 'No record was read or written.',
  },
  undo: {
    what: 'This undo',
    then:
      'Undo the rewind once the org has requests to spare — the limit is counted over the last ' +
      '24 hours — while the recycle bin still holds what it brings back.',
    done: 'No record was read or written.',
  },
};

/** What an org has left today, as an act reads it once before anything else of it. */
export interface CheckpointBudget extends ApiBudget {
  /**
   * What it has left of its daily email limits, read from the same answer —
   * those it lists — or why it could not be read: an act whose writes send
   * emails is held to them (`rewindEmails.ts`).
   */
  emails: Partial<Record<ForgeEmailLimit, EmailLimit>> | { unread: string };
  /**
   * What it has left of its file storage, in MB, read from the same answer;
   * absent when it does not say. A file in the recycle bin takes none, and
   * its undelete counts it again (P-A8): what a rewind brings back of files
   * is held to it (`fileStorageRefusal`).
   */
  fileStorage?: { max: number; remaining: number };
  /**
   * Its data storage, in MB, read from the same answer; absent when it does
   * not say. What tells a Partial Copy or a Full sandbox, which may hold
   * production's records, from a developer's: a take keeps it, and a replay
   * of the checkpoint in another org reads it.
   */
  dataStorageMaxMB?: number;
}

/** What `/limits` says of an org's file storage, when it says it. */
const fileStorageSchema = z
  .object({ FileStorageMB: z.object({ Max: z.number(), Remaining: z.number() }).loose() })
  .loose();

/** What `/limits` says of an org's data storage, when it says it. */
const dataStorageSchema = z
  .object({ DataStorageMB: z.object({ Max: z.number().int().nonnegative() }).loose() })
  .loose();

/**
 * The requests the org has left today, read once, before anything else of
 * the act: an act that cannot tell does not run, as one that runs the org out
 * of them stops its integrations too. Its daily email limits, its file
 * storage and its data storage are read from the same answer, no request
 * more.
 *
 * @throws When the org does not say, naming it.
 */
export async function readBudget(org: LimitsTransport, orgName: string): Promise<CheckpointBudget> {
  let answer: unknown;
  let budget: ApiBudget;
  try {
    answer = await org.request({ method: 'GET', url: '/limits' });
    budget = await readApiBudget({ request: () => Promise.resolve(answer) });
  } catch (err: unknown) {
    throw new Error(
      `${orgName} did not say how many API requests it has left today: ${extractErrorMessage(err)}`,
    );
  }
  let emails: CheckpointBudget['emails'];
  try {
    emails = await readEmailLimits({ request: () => Promise.resolve(answer) });
  } catch (err: unknown) {
    emails = { unread: extractErrorMessage(err) };
  }
  const files = fileStorageSchema.safeParse(answer);
  const data = dataStorageSchema.safeParse(answer);
  return {
    ...budget,
    emails,
    ...(files.success
      ? {
          fileStorage: {
            max: files.data.FileStorageMB.Max,
            remaining: files.data.FileStorageMB.Remaining,
          },
        }
      : {}),
    ...(data.success ? { dataStorageMaxMB: data.data.DataStorageMB.Max } : {}),
  };
}

/**
 * What the parts of an act's requests beside its own are for, as its refusal
 * names them: a rewind's and an undo's lease of the mute they hold while they
 * write, and their read of whether the org delivers the emails its
 * automation sends.
 */
const ACT_PART_WORDS: Readonly<
  Partial<Record<Exclude<keyof RunRequestParts, 'run'>, (orgName: string) => string>>
> = {
  mute: (orgName) =>
    `to assign and take back the permission sets that mute ${orgName}'s automation`,
  deliverability: (orgName) => `to read whether ${orgName} delivers its emails`,
};

/** The parts a refusal names: " (2 of them to read whether DEV delivers its emails)", or nothing. */
function actPartsWords(parts: RunRequestParts | undefined, orgName: string): string {
  if (parts === undefined) return '';
  const named = Object.entries(ACT_PART_WORDS)
    .flatMap(([part, words]) => {
      const requests = parts[part as keyof RunRequestParts] ?? 0;
      return requests > 0 && words ? [{ requests, words: words(orgName) }] : [];
    })
    .map(({ requests, words }, i) => `${requests}${i === 0 ? ' of them' : ''} ${words}`);
  return named.length > 0 ? ` (${named.join(', ')})` : '';
}

/**
 * The refusal of an act that would take more API requests than `budget`
 * leaves the org today, in the words a person reads; nothing when it fits.
 * Given its parts, the shared sum counts them (`apiBudgetCheckOf`), and the
 * refusal names those beside the act's own.
 */
export function budgetRefusal(
  act: BudgetedAct,
  apiRequests: number | RunRequestParts,
  budget: ApiBudget,
  orgName: string,
): CheckpointRefusal | undefined {
  const check = apiBudgetCheckOf(apiRequests, budget);
  if (check.verdict !== 'exceeds') return undefined;
  const words = BUDGET_WORDS[act];
  return {
    code: 'API_BUDGET',
    message:
      `${words.what} takes about ${check.estimate} API requests` +
      `${actPartsWords(check.parts, orgName)}; ${orgName} has ` +
      `${budget.remaining} of its ${budget.max} left today. ${words.then} ${words.done}`,
  };
}

/**
 * What each act that brings files back from the recycle bin says it does, and
 * what to do. The refusal comes once the act has read the org — the preview
 * its records, the rewind its fresh diff, the undo the files it would bring
 * back — and before its first write: nothing was written, which is all it
 * can say.
 */
const FILE_STORAGE_WORDS: Readonly<Record<'rewind' | 'undo', { then: string; done: string }>> = {
  rewind: {
    then: 'Free file storage, then rewind again.',
    done: 'Nothing was written.',
  },
  undo: {
    then: 'Free file storage, then undo the rewind again while the recycle bin still holds them.',
    done: 'Nothing was written.',
  },
};

/** Bytes as a person reads a size of file storage: whole megabytes, rounded up past the first. */
function storageMegabytes(bytes: number): string {
  const megabytes = bytes / BYTES_PER_MB;
  return megabytes < 1
    ? `${Math.max(1, Math.round(megabytes * 10)) / 10} MB`
    : `${Math.ceil(megabytes)} MB`;
}

/**
 * The refusal of an act that would bring back from the recycle bin files
 * taking more file storage than the org has left, in the words a person
 * reads; nothing when they fit, or when the org did not say what it has
 * left. A file in the bin takes no storage and its undelete counts it again
 * (P-A8): bringing back exactly what is left fits.
 *
 * @param need - The files it brings back, and the bytes they take once back.
 * @param remainingMb - What the org has left of its file storage, in MB (`/limits`).
 */
export function fileStorageRefusal(
  act: 'rewind' | 'undo',
  need: { files: number; bytes: number },
  remainingMb: number | undefined,
  orgName: string,
): CheckpointRefusal | undefined {
  if (remainingMb === undefined || need.files === 0) return undefined;
  if (need.bytes <= remainingMb * BYTES_PER_MB) return undefined;
  const words = FILE_STORAGE_WORDS[act];
  const files = need.files === 1 ? '1 file' : `${need.files} files`;
  return {
    code: 'FILE_STORAGE',
    message:
      `Bringing back ${files} takes ${storageMegabytes(need.bytes)} of file storage; ` +
      `${orgName} has ${remainingMb} MB left. ${words.then} ${words.done}`,
  };
}

/**
 * An act's estimate against the requests the org has left today, and its
 * refusal when it would take more.
 */
export interface BudgetGate {
  estimate: CheckpointEstimate;
  refusal?: CheckpointRefusal;
}

/**
 * Hold an act's estimate to the requests the org has left today: the day's
 * limits read, and nothing else of the org, so a refusal comes before any
 * record is read or written.
 *
 * @throws When the org does not say what it has left: the act does not run.
 */
export async function budgetGate(
  org: LimitsTransport,
  act: BudgetedAct,
  orgName: string,
  cost: Omit<CheckpointEstimate, 'apiRequestsLeft'>,
): Promise<BudgetGate> {
  const budget = await readBudget(org, orgName);
  const estimate: CheckpointEstimate = { ...cost, apiRequestsLeft: budget.remaining };
  const refusal = budgetRefusal(act, cost.apiRequests, budget, orgName);
  return refusal === undefined ? { estimate } : { estimate, refusal };
}
