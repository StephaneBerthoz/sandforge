/**
 * The sweep a removal of a Forge run, or of a Frozen load, may be asked to
 * make before the run's own records go: what the target's automation created
 * during the run, as the run's user, that the run's id map does not hold.
 * Made after them, a record the automation hung under one of the run's after
 * its last write held that record back as a record that stays.
 *
 * Run for real into a client sandbox, a clone of 1 284 records made the
 * target's automation create some 585 more in the same minute, as the user
 * the run wrote as: 484 feed items, 66 assets — a Case flow "cloned the
 * insured risk" into a new Asset for each case and linked it — and 35 tasks.
 * No remap held them, and a removal takes back only what the run wrote: some
 * went in cascade with their parents, the assets stayed.
 *
 * What a sweep looks at:
 * - the window: the run's writes as the target dated them
 *   (`ForgeWrittenBetween`), from {@link SWEEP_LEAD_MS} before the first to
 *   {@link SWEEP_TRAIL_MS} after the last — the org dates a record to the
 *   second, and what the target's automation does once the save is committed
 *   (an asynchronous path, a queued job) lands seconds after the write;
 * - the user: the one the run kept it wrote as, or else the one who created
 *   the run's records, read from them, in the org or its recycle bin — the
 *   run's own records may be gone by then;
 * - the objects the run wrote, the objects the platform and its automation
 *   commonly fill beside a record ({@link SWEEP_SIDE_OBJECTS}), and the
 *   objects the target's flows on the run's objects create
 *   (`ForgeTargetFlow.creates`), said when they could not all be read;
 * - minus every record the run's id map holds: what the run wrote, linked to
 *   or matched; and never an object of {@link NEVER_SWEPT}.
 *
 * A sweep takes only what is tied to the run ({@link SweepInput.ties},
 * {@link sweepTiesLeaving}). The run's user is not proof enough: a quote line the
 * platform copied from an opportunity line the run inserted carries the run's
 * user as its creator, as the run's own lines do.
 * Every child object of the run's objects is looked at too, counted first,
 * five counts a composite where the org lets them go so
 * ({@link SweepOrg.counts}), {@link SWEEP_LOOK_BOUND} objects at most; what is
 * tied goes (`made`, `madeOver`), what came late or tied to nothing is listed
 * and kept unless asked for (`sweepLate`, `sweepUntied`), and a record a
 * record of the run points at by a lookup the org refuses its delete for —
 * the asset a case of the run names — waits for that record to go
 * ({@link sweepParts}). The ties are read before the sweep's first delete:
 * once a record of the run is deleted, a lookup the org clears with it
 * (`Task.AccountId`) no longer tells the tie.
 *
 * The duplicate record sets the target's rules made with what the sweep
 * takes, every item of which names a record of the run or one the sweep
 * takes, go too, as a removal takes those of the run's records
 * (`duplicateRecordSets`): their object is among those the removal reads
 * the target's automation on before anything is deleted ({@link SweepParts.takes}).
 *
 * Hand work is not swept: records the run's user created in the window on
 * objects people make by hand ({@link HAND_WORK_OBJECTS}), tied to nothing of
 * the run, are said, left, and refuse what is tied to nothing. Nothing outside
 * the window, or created by anyone else, is ever deleted: each row the org
 * answers is checked again against both before its delete is sent.
 */

import type {
  AuditObjectCounts,
  ForgeLastModified,
  ForgeRemovalLeftCount,
  ForgeRemovalSpan,
  ForgeRunBeside,
  ForgeSweepAutomationGaps,
  ForgeSweepClasses,
  ForgeSweepFound,
  ForgeSweepLeftClass,
  ForgeSweepListing,
  ForgeSweepObjectResult,
  ForgeSweepMark,
  ForgeSweepResult,
  ForgeSweepUnread,
  ForgeSweepWindow,
  ForgeSweepWouldEnd,
  ForgeTargetAutomation,
  ForgeUndoStatus,
  ForgeUnendedRun,
  ForgeWrittenBetween,
} from '@sandforge/shared';
import { HAND_WORK_OBJECTS, notAllRead } from '@sandforge/shared';

import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { networkFailureOf } from '../../core/common/isNetworkError.js';
import { mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import {
  ACCOUNT_CONTACT_RELATION,
  isPersonAccountRow,
  RECORD_CREATED_POST,
} from '../../core/common/platformRecords.js';
import { COPY_FLAG, EVENT } from '../../core/common/calendarRows.js';
import { LONGEST_CALL_MS } from '../../core/common/callStillRunning.js';
import type { RowPrints } from '../../core/common/rowPrints.js';
import { limitSplitting, type LimitSplitting } from '../../core/common/governorLimit.js';
import { readOtherColumns, wideStatement } from '../../core/common/wideRead.js';
import { emptyCounts } from '../audit/auditTrail.js';
import type { CompositeReader } from '../checkpoint/compositeQueries.js';
import { takingChanged } from '../../core/engine/sameSentTwice.js';
import { KeptAbove } from '../../core/removal/keptAbove.js';
import { lockResendNote } from '../../core/removal/deleteRecords.js';
import { everyRowOf } from '../../core/removal/everyRowOf.js';
import { ChangesAhead } from '../../core/removal/changesAhead.js';
import { unlessChanged } from '../../core/removal/unlessChanged.js';
import { emailsSaidOnce } from '../../core/removal/undeletableEmails.js';
import { describedObjectSchema, type DescribedObject } from '../dataops/DataQualityScanner.js';
import { archivedAsked } from '../dataops/archivedActivities.js';
import { idLists, readRecordsById, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import {
  deleteLimitNotes,
  deleteSplittingOnLimits,
  removalOrder,
  sweptHeldCheck,
  takenAlong,
  withGivenBackSpans,
  type DeleteOutcome,
  type ReadsOrg,
  type RecordKeys,
  type RemovalOrg,
  type SweptRecords,
} from './ForgeRunRemoval.js';
import {
  changesOfFound,
  foundChangeOf,
  redatedAlso,
  userNamesOf,
  type ChangesWhileWriting,
  type FoundChange,
} from './changedWhileWriting.js';
import {
  DUPLICATE_SET_OBJECT,
  duplicateSetsRead,
  keptAgainstTheEnd,
} from './duplicateRecordSets.js';
import { rowsOfCalls, type PrintedCall } from './callRowsRecognized.js';
import {
  handWorkCounted,
  handWorkFound,
  ofCallsPart,
  type UnansweredRows,
} from './handWorkOfCalls.js';
import { refusedRecordsOf } from './refusedRecords.js';
import { callSpan, mayHaveWritten, type OtherRun } from './runsBesideCalls.js';
import {
  failedRead,
  leftOut,
  notReadYet,
  objectNotRead,
  readsUnfinished,
  type FailedRead,
} from './sweepReads.js';
import { sweepRefusalOf, type SweepRefusal, type SweepRefusalReason } from './sweepRefusals.js';
import {
  LATE_WITHIN_MS,
  MADE_WITHIN_MS,
  SAME_SAVE_MS,
  goneOnceThrough,
  overTheRuns,
  objectsMaybeTied,
  sweepTiesLeaving,
  type SweepAnchor,
  type SweepCandidate,
  type SweepClass,
  type SweepPointer,
  type SweepReference,
  type SweepTie,
  type SweepTieInput,
  type SweepTurn,
} from './sweepTies.js';
import {
  platformLinksReached,
  platformWritten,
  postsReadAsPlatforms,
  runsChangeOf,
  type PlatformFlags,
} from './sweepPlatformRows.js';

/**
 * The objects the platform and the target's automation commonly fill beside
 * a record it was saved for: activities, feed, email messages, notes, case
 * comments and file links. Looked at by every sweep, whatever the run wrote.
 */
export const SWEEP_SIDE_OBJECTS: readonly string[] = [
  'Task',
  'Event',
  'FeedItem',
  'FeedComment',
  'EmailMessage',
  'ContentDocumentLink',
  'Note',
  'CaseComment',
];

/**
 * Objects no sweep ever looks at, whatever created their records in the
 * window: users, groups and their members, permission sets and their
 * assignments, record types, profiles and roles. The permission sets a run's
 * mute assigned are created by the run's user in its window: swept as tied to
 * nothing, they would take the bypass from another run under way.
 */
export const NEVER_SWEPT: readonly string[] = [
  'User',
  'Group',
  'GroupMember',
  'PermissionSet',
  'PermissionSetAssignment',
  'PermissionSetGroup',
  'RecordType',
  'Profile',
  'UserRole',
];

/** How far before the run's first write a sweep looks: the second the org dates a record to. */
export const SWEEP_LEAD_MS = 1_000;

/**
 * How far after the run's last write a sweep looks: what the target's
 * automation runs once the save is committed — an asynchronous path, a queued
 * job, a platform event's subscriber — writes seconds after the record.
 */
export const SWEEP_TRAIL_MS = 60_000;

/**
 * The most records a sweep takes of one object. Past it, none of them is
 * swept: that many records created in the run's window are more than a run's
 * side effects are known to come to, and are said rather than deleted.
 */
export const SWEEP_OBJECT_BOUND = 10_000;

/**
 * The most objects a sweep counts the records of: the run's objects, the side
 * objects, what the automation creates and the hand-work objects first, then
 * the children of the run's objects. An account has some
 * 165 child objects on a scratch org; past the bound, the rest are named, not
 * looked at.
 */
export const SWEEP_LOOK_BOUND = 300;

/** Rows one read of an object's records takes: the most one page of a query answers. */
const PAGE = 2_000;

/** The run's records read per object to tell the user it wrote as. */
export const USER_SAMPLE = 50;

/** Objects whose records are read for that user before it is taken as told. */
const USER_SAMPLE_OBJECTS = 3;

/** Names said per object a sweep found records of. */
const NAMES_SHOWN = 3;

/** Reasons kept per object: an org repeats the same few. */
const REASON_LIMIT = 5;

/** The parts of an automation read whose refusal leaves what its flows create unknown. */
const CREATING_PARTS: ReadonlySet<string> = new Set([
  'flows',
  'processes',
  'triggers',
  'conditions',
  'definitions',
]);

/**
 * The lookups a tie is never read from: who owns, created and last modified a
 * record, and its record type, point at no record a run creates.
 */
const NOT_A_TIE: ReadonlySet<string> = new Set([
  'OwnerId',
  'CreatedById',
  'LastModifiedById',
  'RecordTypeId',
]);

/** A 15- or 18-character Salesforce id. */
const SF_ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** A date the org wrote, in epoch milliseconds; NaN when there is none to read. */
function epochOf(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/** A date as a SOQL literal takes it, to the second. */
function soqlDate(epoch: number): string {
  return new Date(epoch).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** The window a sweep looks in, in epoch milliseconds. */
interface Window {
  from: number;
  to: number;
}

/**
 * The window a sweep looks in, from the run's writes as the target dated
 * them: a second before the first, a minute after the last, each to the
 * second. Undefined for a run whose writes were not dated.
 */
export function sweepWindowOf(
  written: ForgeWrittenBetween | undefined,
): ForgeSweepWindow | undefined {
  const window = windowOf(written);
  return window && { from: soqlDate(window.from), to: soqlDate(window.to) };
}

function windowOf(written: ForgeWrittenBetween | undefined): Window | undefined {
  const first = epochOf(written?.first);
  const last = epochOf(written?.last);
  if (!Number.isFinite(first) || !Number.isFinite(last)) return undefined;
  return {
    from: Math.floor((first - SWEEP_LEAD_MS) / 1000) * 1000,
    to: Math.ceil((Math.max(first, last) + SWEEP_TRAIL_MS) / 1000) * 1000,
  };
}

/** What a sweep reads of the target's automation: the objects its flows create, and what it could not tell. */
export interface SweepAutomation {
  creates: string[];
  gaps?: ForgeSweepAutomationGaps;
}

/**
 * The objects the target's flows and processes create when the run's
 * records are saved, from what the target runs on the run's objects; and
 * what of it could not be told — a flow whose metadata was not read, an Apex
 * trigger, which no metadata reads for what it creates, a part of the read
 * the org refused. A flow that starts on a delete fires on the removal, not
 * on the run, and is left out.
 *
 * @param automation - The read, or why it failed.
 */
export function sweepAutomationOf(
  automation: ForgeTargetAutomation | { error: string },
): SweepAutomation {
  if ('error' in automation) {
    const { reason: error, mayPass } = failedRead(automation.error);
    return {
      creates: [],
      gaps: { flowsNotRead: 0, triggers: 0, error, ...(mayPass ? { mayPass } : {}) },
    };
  }
  const creates: string[] = [];
  let flowsNotRead = 0;
  let triggers = 0;
  for (const object of automation.objects) {
    for (const flow of [...object.flows, ...(object.processes ?? [])]) {
      if (flow.startsOn === 'delete') continue;
      if (notAllRead(flow)) flowsNotRead++;
      for (const name of flow.creates ?? []) {
        if (!creates.some((known) => known.toLowerCase() === name.toLowerCase()))
          creates.push(name);
      }
    }
    triggers += object.triggers.filter((trigger) =>
      trigger.events.some((event) => event !== 'beforeDelete' && event !== 'afterDelete'),
    ).length;
  }
  const parts = automation.unread.filter((part) => CREATING_PARTS.has(part.part));
  const refused = parts.map((part) => part.reason);
  const mayPass = parts.some(
    (part) => part.unreachable !== undefined || mayPassByTheNextRun(part.reason),
  );
  if (flowsNotRead === 0 && triggers === 0 && refused.length === 0) return { creates };
  return {
    creates,
    gaps: {
      flowsNotRead,
      triggers,
      ...(refused.length > 0 ? { error: [...new Set(refused)].join('; ') } : {}),
      ...(mayPass ? { mayPass } : {}),
    },
  };
}

/**
 * What tells the records tied to a run from the rest of what its user
 * created in its window ({@link sweepTiesLeaving}), beside the records it created
 * ({@link SweepInput.created}), which tie the most.
 */
export interface SweepTies {
  /**
   * The records the run only wrote over — a Sync run's updates and matched
   * upserts — per object: what is tied to them alone is `madeOver`. With the
   * span of their writes on the org's clock when the run kept it; absent,
   * the run's.
   */
  writtenOver?: ReadonlyArray<{
    readonly objectApiName: string;
    readonly ids: readonly string[];
    readonly between?: ForgeWrittenBetween;
    /** Set when the run never had the answer of a call that wrote some of them. */
    readonly cut?: true;
  }>;
  /**
   * The records of the runs of this machine that wrote to the target within
   * the run's window, each run's ids together: never swept, and while there
   * is one, what is tied to nothing is not swept either — whose it is cannot
   * be told. A run whose records could not be named (`idsUntold`) wrote in
   * the window all the same: nothing keeps its records from being tied, and
   * what is tied to nothing is not swept. One that wrote only outside the
   * window, where what came late is still read (`outsideWindow`), made
   * nothing of what is tied to nothing: its records alone are left out.
   * What came late is not swept either while one whose records could not be
   * named is there, unless it creates none (`createsNone`): an Autopilot copy
   * written under the run's records ten minutes later came late too, and
   * went with it. Nor are the records of a call no answer came for told by
   * the values it sent while one whose records are not all named may have
   * written its object meanwhile (`runsThatMayHaveWritten`): they are left,
   * and the run is named ({@link ForgeSweepListing.callsBeside}).
   */
  otherRuns?: readonly OtherRun[];
  /**
   * The ids of the assignments the run's mute created: never swept. No caller
   * has them to pass: a lease keeps no ids, and {@link NEVER_SWEPT} holds what
   * they would be ids of.
   */
  leased?: readonly string[];
  /** What the run's mute kept quiet and what still ran, said with the listing. */
  muted?: ForgeSweepListing['muted'];
  /**
   * When the run's first removal began, on the org's clock: a record created
   * since is a removal's doing, never the run's. Absent, the removal under
   * way's own start, as its spans say, or none.
   */
  removalBegan?: string;
  /**
   * The records an earlier sweep found made for the run, by id: `made` still,
   * though a removal since deleted the record they were tied to and the org
   * cleared the lookup that told it.
   */
  madeEarlier?: readonly string[];
  /**
   * The records an earlier sweep found made late for the run and left, by
   * id: `late` still, though the record they were tied to went since and the
   * org cleared the lookup that told it.
   */
  lateEarlier?: readonly string[];
  /**
   * Who had last modified what the run's first sweep found, as it counted it
   * (`ForgeSweepMark.lastModified`): what a sweep left no longer says it.
   */
  countedEarlier?: readonly ForgeLastModified[];
}

/** What a sweep is told of the run it sweeps after. */
export interface SweepInput {
  /** When the target dated the run's writes; a run it did not date is not swept. */
  writtenBetween: ForgeWrittenBetween | undefined;
  /**
   * The records the run created, per object, by target id: the objects it
   * wrote, and the records the user it wrote as is read from. Only a few ids
   * of each are read.
   */
  created: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>;
  /**
   * Objects the run wrote to that none of its ids names: the call it stopped
   * during, whose records the org never gave the ids of. Looked at right
   * after the objects it created, a run cut during its first call of an
   * object no other list holds had that object looked at by no sweep.
   */
  calledObjects?: readonly string[];
  /**
   * The rows of the calls and of the Bulk API jobs of the run no answer came
   * for: how much of what is found, tied to the run or not, it may have
   * written itself.
   */
  unansweredRows?: readonly UnansweredRows[];
  /**
   * The REST calls among them, each with when it went, by this machine's
   * clock, and how far the org's stood ahead of it then, when the run says:
   * read now otherwise. The org may run such a call for ten minutes
   * (`callStillRunning`): what the run's user created of its object until then
   * is listed, past the run's window and an earlier removal included, and
   * when the list was read is said (`ForgeSweepListing.readAt`). A call that
   * landed two minutes after the run was killed was in no list, and settled.
   *
   * With the prints of its rows when the run kept them: once the org can no
   * longer be running it, the records of the call are told by the values it
   * sent (`callRowsRecognized.ts`), and taken with the run.
   */
  calls?: ReadonlyArray<{
    readonly objectApiName: string;
    readonly at: string;
    /** When each of its sends went, `at` dating the last, of a call that went several times. */
    readonly sends?: readonly string[];
    ahead?: number;
    prints?: RowPrints;
  }>;
  /** Every record the run's id map holds — written, linked to or matched — by key: never swept. */
  remap: RecordKeys;
  /** What the target's automation creates, as {@link sweepAutomationOf} reads it. */
  automation: SweepAutomation;
  /**
   * The user the run kept it wrote as (`runUserId`): taken before anything
   * is read to tell it.
   */
  runUserId?: string;
  /**
   * The user the run wrote as, told where the sweep's own read cannot
   * (`seedSweepInput`): of a Sync run that created nothing and only wrote
   * over records the target held, by those records; of a run that created
   * records, by who created those a whole read found, its first ones gone.
   */
  user?: string;
  /**
   * Why the run's user cannot be told, when the read that would tell it
   * failed or found two users (`seedSweepInput`): the sweep's refusal says it
   * rather than its own, which said none of the run's records was left.
   */
  userRefusal?: SweepRefusalReason;
  /**
   * Whether `seedSweepInput`'s read of the run's records went to its end:
   * what it did not find tells that nothing of the run is left only then.
   */
  createdReadWhole?: boolean;
  /** What tells the records tied to the run, the only ones it takes, from the rest, which it lists. */
  ties: SweepTies;
  /**
   * The objects whose records are never deleted there: a reload deactivates
   * them (`undeletableObjects`), so its sweep leaves what it finds of them,
   * whatever it is asked, and what hangs from them alone, and counts them
   * apart (`ForgeSweepListing.leftInPlace`). Run for real, one output of a
   * reload named a contact under an account it kept as someone's, then said
   * its sweep had deleted it. Of them, `ofTheRuns` tells those the runs
   * themselves wrote and a reload deactivated since: in no class, a link of
   * a tie only. Absent, a sweep takes any object it finds.
   */
  leaves?: { readonly objects: readonly string[]; readonly ofTheRuns?: RecordKeys };
  /**
   * Which part of the run it sweeps after, by the name its removals give it
   * (`RunRemovalOptions.ofPart`): what they counted of that part tells whose
   * the changes of what is found are. Absent, every part.
   */
  ofPart?: string;
  /**
   * Of a run cut and taken up, the records its other parts created, part by
   * part and per object. What the run's user created that hangs from one of
   * them — through a relationship the org deletes along — and from none of
   * this sweep's own, is that part's, never this sweep's: live, the lines
   * the platform copied under the quote a resume synced pointed at the cut
   * part's product too, and the cut part's sweep took them for its own, the
   * line items they were paired with along. Counted apart
   * (`ForgeSweepListing.otherParts`).
   */
  otherParts?: ReadonlyArray<{
    part: number;
    created: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>;
  }>;
  /**
   * Read as changed since the run what someone else than its user changed
   * while it was still writing, as its removal does
   * (`RunRemovalOptions.readWhoChanged`): a task a flow opened, which a
   * colleague had taken up before the run ended, was deleted with the rest.
   */
  readWhoChanged?: true;
  /** Stops the sweep before its next call to the org. */
  signal?: AbortSignal;
  /**
   * The most objects it counts the records of, when fewer than
   * {@link SWEEP_LOOK_BOUND}: the read a command line makes as its run ends
   * (`observeOrgReaction`) looks at fewer, and says how many it left.
   */
  lookBound?: number;
}

/**
 * The org a sweep works on: a removal's, and, where the connection carries
 * them, its counts sent several to a call.
 */
export type SweepOrg = RemovalOrg & {
  /**
   * The answers of `SELECT COUNT()` statements, in their order: each the
   * count, or why it could not be read. Five go in one composite, which costs
   * the org one request of its day as one query does
   * ({@link sweepCountsOf}). Absent, each goes in a call of its own.
   */
  counts?(statements: readonly string[]): Promise<Array<number | FailedRead>>;
};

/**
 * The counts of a sweep sent through `reader`'s composites: five a call,
 * three calls in flight, as the checkpoint's reads send theirs. Tasks and
 * events are counted with those the org archived.
 */
export function sweepCountsOf(
  reader: Pick<CompositeReader, 'lane'>,
): NonNullable<SweepOrg['counts']> {
  return (statements) =>
    Promise.all(
      statements.map(async (statement): Promise<number | FailedRead> => {
        const lane = reader.lane({ oneRow: true });
        try {
          const { soql, options } = archivedAsked(statement);
          const page = await lane.query(soql, options);
          return page.totalSize ?? page.records.length;
        } catch (err: unknown) {
          return failedRead(err);
        } finally {
          lane.close();
        }
      }),
    );
}

/** A record a sweep found, as far as its delete and its class need it. */
interface SweepRow {
  id: string;
  modified: number;
  modifiedBy?: string;
  /** When it was created: what tells a record changed since from a record made late. */
  created: number;
  /** Whose its last change was, where its dates do not tell it: see {@link SweepInput.readWhoChanged}. */
  changedBy?: FoundChange;
  /** Its class, which says whether it is taken. */
  class: SweepClass;
  sameSave?: boolean;
  /** Set of a record of a call no answer came for, told by its values. */
  ofCall?: true;
  /** Set of one that holds the values of a row of such a call, with nothing to say who wrote it. */
  alike?: true;
  /** When it goes against the run's own records. */
  turn: SweepTurn;
  name?: string;
}

/** What a sweep found, before it deletes anything. */
interface SweepFindings {
  listing: ForgeSweepListing;
  window?: Window;
  /** The run's last write on the org's clock, epoch milliseconds: what a change since is told by. */
  lastWrite?: number;
  /** The user the run wrote as: the one it kept, or the one its records told. */
  user?: string;
  /** Per object, the records to sweep: an object past the bound is not among them. */
  rows: Map<string, SweepRow[]>;
  /** The records found of the objects it leaves ({@link SweepInput.leaves}), by key: what one hangs from stays with it. */
  leaves?: ReadonlySet<string>;
  /** Whether a stop came before the reads were through. */
  stopped: boolean;
  /**
   * The org the order of the deletes is read from: the describes the sweep
   * already read, so nothing more is read once the sweep was asked.
   */
  ordering?: ReadsOrg;
  /**
   * Of the duplicate record sets found ({@link DUPLICATE_SET_OBJECT}), by id,
   * the keys of the records found that their items name: a set one of which
   * stays is that record's report, and stays with it.
   */
  reports?: Map<string, string[]>;
  /** The lookups between the records found and the run's: what goes with what, and what holds what. */
  links?: Pick<SweepTieInput, 'candidates' | 'pointers'>;
  /** What told whose the last changes of the records found were, when it was asked. */
  changes?: ChangesWhileWriting;
  /** Who had last modified them, for the next sweep: see {@link SweepParts.counted}. */
  counted?: ForgeLastModified[];
}

/** The flag of a contact that tells a person account's own. */
const PERSON_ACCOUNT_FLAG = 'IsPersonAccount';

/** An object's describe, as far as a sweep reads it. */
interface SweptObject {
  name: string;
  /** The column it is read by for when a record was last modified. */
  modified: string;
  /** The column that says who last modified a record, where the object keeps it. */
  modifiedBy?: string;
  /** The field that names a record, where the object has one. */
  nameField?: string;
  /** Its lookups a tie may be read from, by field name. */
  references: string[];
  /** A contact in an org with person accounts: its `IsPersonAccount` is read. */
  personFlag?: true;
  /** A feed item: its `Type` is read, to tell the posts of these types the platform wrote. */
  posts?: ReadonlySet<string>;
  /**
   * The flag of a record the platform writes with another, by no automation,
   * and deletes with it, which is left out as it is read, of the count the
   * bound holds too: `IsDirect` of an account-contact relation, `IsChild` of
   * the copy of an event in an invitee's calendar. Live, the read after a seed
   * of contacts under accounts counted three relations as made by the target's
   * automation, where the clone of the same said them the platform's.
   */
  alongFlag?: string;
}

/** The flag of an account-contact relation that tells the one the platform writes with its contact. */
const DIRECT_FLAG = 'IsDirect';

/**
 * Why the sweep of a run that created nothing is refused when none of the
 * records it wrote over tells the user it wrote as: what a removal of its
 * call reads to name the word that settles it instead (`settleCoveredCall`).
 */
export const USER_UNTOLD_REFUSAL = sweepRefusalOf({ code: 'userUntold' }).refusal;

/**
 * The user the run wrote as, by the creator of its records, read from the
 * org and its recycle bin: a run's records may be gone by the time it is
 * swept, a removal having taken them. A few records of a few objects are
 * read; their creators must agree.
 */
async function runUserOf(
  org: RemovalOrg,
  created: SweepInput['created'],
  stopped: () => boolean,
  told?: string,
  untold?: SweepRefusalReason,
): Promise<{ user: string } | { refusal: SweepRefusalReason }> {
  /** The id of each creator, by its key. */
  const creators = new Map<string, string>();
  let objectsRead = 0;
  let failure: string | undefined;
  for (const { objectApiName, ids } of created) {
    if (objectsRead >= USER_SAMPLE_OBJECTS || creators.size > 1 || stopped()) break;
    const sample = ids.slice(0, USER_SAMPLE);
    if (sample.length === 0) continue;
    try {
      const [list] = idLists(sample, sample.length);
      const answer = await org.queryDeleted(
        `SELECT CreatedById FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${list})`,
      );
      let told = false;
      for (const row of answer.records) {
        const creator = (row as { CreatedById?: unknown } | null)?.CreatedById;
        // It goes into the sweep's queries: an id, or nothing.
        if (typeof creator === 'string' && SF_ID_RE.test(creator)) {
          if (!creators.has(recordKey(creator))) creators.set(recordKey(creator), creator);
          told = true;
        }
      }
      if (told) objectsRead++;
    } catch (err: unknown) {
      failure ??= extractErrorMessage(err);
    }
  }
  if (creators.size === 1) return { user: [...creators.values()][0] };
  // None of its first records read: who created those a whole read found.
  if (creators.size === 0 && told !== undefined) return { user: told };
  // Nor told: why the read that would have told it could not, as it is.
  if (creators.size === 0 && untold !== undefined) return { refusal: untold };
  if (creators.size > 1) return { refusal: { code: 'severalUsers', users: creators.size } };
  return { refusal: { code: 'userGone', ...(failure ? { said: failure } : {}) } };
}

/** One object of the org's list, with what it says of its records where it says it. */
interface ListedObject {
  name: string;
  queryable?: boolean;
  deletable?: boolean;
  createable?: boolean;
  layoutable?: boolean;
}

/** The objects the org lists, by lower-cased API name, or undefined when it would not list them. */
async function objectsListed(org: RemovalOrg): Promise<Map<string, ListedObject> | undefined> {
  try {
    const global = (await org.describeGlobal()) as { sobjects?: unknown } | null;
    const sobjects = Array.isArray(global?.sobjects) ? global.sobjects : [];
    const listed = new Map<string, ListedObject>();
    for (const sobject of sobjects) {
      const entry = (sobject ?? {}) as Record<string, unknown>;
      if (typeof entry.name !== 'string') continue;
      const flag = (key: string): { [key: string]: boolean } =>
        typeof entry[key] === 'boolean' ? { [key]: entry[key] } : {};
      listed.set(entry.name.toLowerCase(), {
        name: entry.name,
        ...flag('queryable'),
        ...flag('deletable'),
        ...flag('createable'),
        ...flag('layoutable'),
      });
    }
    return listed;
  } catch {
    return undefined;
  }
}

/**
 * Whether an object a run's object has as a child is one a sweep looks at:
 * one people work with, whose records may be queried, created and deleted —
 * which leaves out what the org keeps for itself behind a record, its
 * history, its sharing rows. A flag the org does not give is not held
 * against it.
 */
function childLookedAt(listed: ListedObject): boolean {
  return (
    listed.queryable !== false &&
    listed.deletable !== false &&
    listed.createable !== false &&
    listed.layoutable !== false &&
    !NEVER_SWEPT.some((name) => name.toLowerCase() === listed.name.toLowerCase())
  );
}

/**
 * How a sweep reads an object, or why it cannot: `undated` when no read by
 * creator and date ever covers it, which is the object's doing, not the read's.
 */
async function sweptObjectOf(
  objectApiName: string,
  describeOf: (objectApiName: string) => Promise<DescribedObject>,
  /** The objects of the calls the run stopped during: a post there may be a call's own. */
  calledObjects?: readonly string[],
): Promise<SweptObject | Omit<ForgeSweepUnread, 'objectApiName'>> {
  let described;
  try {
    described = await describeOf(objectApiName);
  } catch (err: unknown) {
    return objectNotRead(failedRead(err));
  }
  if (described.queryable === false) {
    return { reason: 'The org does not let it be queried.', code: 'notQueryable' };
  }
  if (described.deletable !== true) {
    return { reason: 'The org does not let its records be deleted.', code: 'notDeletable' };
  }
  const fields = new Set(described.fields.map((field) => field.name));
  if (!fields.has('CreatedById') || !fields.has('CreatedDate')) {
    return {
      reason:
        'It keeps no creator or creation date to tell what the run’s user created in the ' +
        'window: its records are deleted with the records they belong to.',
      code: 'undated',
      undated: true,
    };
  }
  const relation = sameName(described.name, ACCOUNT_CONTACT_RELATION);
  if (relation && !fields.has(DIRECT_FLAG)) {
    return {
      reason:
        'Which of its records the platform wrote with their contact could not be read: the ' +
        `user SandForge connects as may not read ${DIRECT_FLAG}.`,
      code: 'flagUnread',
      field: DIRECT_FLAG,
    };
  }
  const modified = fields.has('LastModifiedDate')
    ? 'LastModifiedDate'
    : fields.has('SystemModstamp')
      ? 'SystemModstamp'
      : 'CreatedDate';
  const nameField = described.fields.find((field) => field.nameField === true)?.name;
  return {
    name: described.name,
    modified,
    ...(fields.has('LastModifiedById') ? { modifiedBy: 'LastModifiedById' } : {}),
    ...(nameField && nameField !== 'Id' ? { nameField } : {}),
    references: tieFieldsOf(described),
    // The contact's describe lists the flag only in an org with person accounts.
    ...(sameName(described.name, 'Contact') && fields.has(PERSON_ACCOUNT_FLAG)
      ? { personFlag: true as const }
      : {}),
    ...(sameName(described.name, RECORD_CREATED_POST.objectApiName) &&
    fields.has(RECORD_CREATED_POST.field)
      ? { posts: postsReadAsPlatforms(described.name, calledObjects) }
      : {}),
    ...(relation ? { alongFlag: DIRECT_FLAG } : {}),
    ...(sameName(described.name, EVENT) && fields.has(COPY_FLAG) ? { alongFlag: COPY_FLAG } : {}),
  };
}

/** Whether two API names name the same object, whatever their case. */
function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * The lookups of an object a tie may be read from: every reference field but
 * who owns, created and last modified a record and its record type, and but
 * those that point only at users, groups and the like, which no run creates.
 * Polymorphic ones count: `WhatId`, `WhoId`, `ParentId`, `LinkedEntityId`,
 * `RelatedToId`.
 */
function tieFieldsOf(described: DescribedObject): string[] {
  return described.fields
    .filter(
      (field) =>
        field.type === 'reference' &&
        !NOT_A_TIE.has(field.name) &&
        !(
          (field.referenceTo ?? []).length > 0 &&
          (field.referenceTo ?? []).every((to) => NEVER_SWEPT.includes(to))
        ),
    )
    .map((field) => field.name);
}

/** The condition every read of a sweep carries: the user, and the window. */
function createdBy(user: string, window: Window): string {
  return (
    `CreatedById = '${user}' AND CreatedDate >= ${soqlDate(window.from)} ` +
    `AND CreatedDate <= ${soqlDate(window.to)}`
  );
}

/** The same, for a sweep that reads what any of `creators` created. */
function createdByAny(creators: readonly string[], window: Window): string {
  if (creators.length === 1) return createdBy(creators[0], window);
  return (
    `CreatedById IN (${creators.map((creator) => `'${creator}'`).join(', ')}) ` +
    `AND CreatedDate >= ${soqlDate(window.from)} AND CreatedDate <= ${soqlDate(window.to)}`
  );
}

/** What a sweep read of what it may take, before it classes it. */
interface SweepReading {
  /**
   * The tie of each record found that has one, by key: absent from a sweep
   * refused, or stopped before it had read them.
   */
  ties?: ReadonlyMap<string, SweepTie>;
  /**
   * Class what was read, but what `elsewhere` holds in a better class: the
   * records the other sweeps of the same go found, by key ({@link SweepsInOneGo}).
   */
  finish(elsewhere?: ReadonlyMap<string, SweepClass>): Promise<SweepFindings>;
}

/**
 * The sweeps made in one go, each of a run of its own: of the loads a reload
 * replaces, or of the loads a removal sweeps with the one it takes back. What
 * one of them finds tied to its run is no hand work of the others', nor tied
 * to nothing, nor late: it is that one's to take, or to say it keeps. Told of
 * its own run alone, the sweep of one load said "where neither the run nor
 * its automation writes: Contact: 1 (left)" of the contact the sweep of the
 * load before it deleted in the same go.
 */
export class SweepsInOneGo {
  private readonly readings: Array<() => Promise<SweepReading>> = [];

  /**
   * @param ahead - What is kept of what someone changed of what they, and the
   *   deletes they go around, have yet to delete: each dates anew records the
   *   others take.
   */
  constructor(readonly ahead = new ChangesAhead()) {}

  /** Take in a sweep of the go, by what it reads: read once, by whichever sweep asks first. */
  join(read: () => Promise<SweepReading>): void {
    this.readings.push(read);
  }

  /** The best class each record found by the sweeps other than `own` is in, by key. */
  async besides(own: () => Promise<SweepReading>): Promise<ReadonlyMap<string, SweepClass>> {
    const best = new Map<string, SweepClass>();
    for (const read of this.readings) {
      if (read === own) continue;
      // One whose read failed says so itself, and holds nothing.
      const { ties } = await read().catch((): Partial<SweepReading> => ({}));
      for (const [key, tie] of ties ?? []) {
        const known = best.get(key);
        if (known === undefined || CLASS_RANK[tie.class] > CLASS_RANK[known]) {
          best.set(key, tie.class);
        }
      }
    }
    return best;
  }
}

/**
 * Read what a sweep would take: the run's window and user, then what is tied
 * to the run among what that user created ({@link findTied}).
 */
async function readSweep(
  org: SweepOrg,
  input: SweepInput,
  removalSpans: readonly ForgeRemovalSpan[] = [],
): Promise<SweepReading> {
  const stopped = (): boolean => input.signal?.aborted === true;
  const listing: ForgeSweepListing = {
    looked: [],
    found: [],
    unread: [],
    handWork: [],
    ...(input.automation.gaps ? { automationGaps: input.automation.gaps } : {}),
  };
  const findings: SweepFindings = { listing, rows: new Map(), stopped: false };
  const asItIs: SweepReading = { finish: async () => findings };
  const window = windowOf(input.writtenBetween);
  if (!window) {
    Object.assign(listing, sweepRefusalOf({ code: 'undatedRun' }));
    return asItIs;
  }
  findings.window = window;
  findings.lastWrite = Math.max(
    epochOf(input.writtenBetween?.first),
    epochOf(input.writtenBetween?.last),
  );
  listing.window = { from: soqlDate(window.from), to: soqlDate(window.to) };
  const calls = await callEndsOf(org, input.calls, input.ties.otherRuns ?? [], listing);

  // A user told goes into the sweep's queries: an id, or nothing.
  const kept =
    input.runUserId !== undefined && SF_ID_RE.test(input.runUserId) ? input.runUserId : undefined;
  const toldUser = input.user !== undefined && SF_ID_RE.test(input.user) ? input.user : undefined;
  const createdAny = input.created.some((object) => object.ids.length > 0);
  // Its records tell it first; told by who created those of them a whole
  // read found, a run's user goes when the first ones are gone.
  const told = kept
    ? { user: kept }
    : createdAny
      ? await runUserOf(org, input.created, stopped, toldUser, input.userRefusal)
      : toldUser !== undefined
        ? { user: toldUser }
        : { refusal: input.userRefusal ?? { code: 'userUntold' as const } };
  if ('refusal' in told) {
    Object.assign(listing, sweepRefusalOf(told.refusal));
    findings.stopped = stopped();
    return asItIs;
  }
  findings.user = told.user;
  return findTied(org, input, input.ties, told.user, findings, window, removalSpans, calls);
}

/**
 * Until when the org may run each of the calls no answer came for, by object,
 * epoch milliseconds on its clock, the last of an object's calls; and those
 * whose rows the run kept the prints of, each with those of `otherRuns` that
 * may have written its object meanwhile, which `besideCalls` holds of all the
 * calls. The org's time now is kept in `listing` (`readAt`), read before any
 * record is.
 */
async function callEndsOf(
  org: Pick<RemovalOrg, 'serverTime'>,
  calls: SweepInput['calls'],
  otherRuns: readonly OtherRun[],
  listing: ForgeSweepListing,
): Promise<{ ends: Map<string, number>; printed: PrintedCall[]; besideCalls: Set<OtherRun> }> {
  const ends = new Map<string, number>();
  const printed: PrintedCall[] = [];
  const besideCalls = new Set<OtherRun>();
  if (!calls?.length) return { ends, printed, besideCalls };
  const before = Date.now();
  const orgNow = epochOf(await org.serverTime().catch(() => undefined));
  if (Number.isFinite(orgNow)) listing.readAt = new Date(orgNow).toISOString();
  const aheadNow = orgNow - (before + Date.now()) / 2;
  for (const { objectApiName, at, sends = [at], ahead, prints } of calls) {
    const sent = epochOf(at);
    const went = sent + (ahead ?? aheadNow);
    const first = epochOf(sends[0]);
    const end = went + LONGEST_CALL_MS;
    const key = objectApiName.toLowerCase();
    if (!Number.isFinite(end)) continue;
    ends.set(key, Math.max(end, ends.get(key) ?? end));
    // By either clock: the other runs are dated by this machine's, or by the org's.
    const during = callSpan(sent, went, first);
    const beside = otherRuns.flatMap((run) => {
      const named = mayHaveWritten(run, objectApiName, during);
      if (named) besideCalls.add(run);
      return named ?? [];
    });
    if (prints) {
      const each = sends.map((one) => epochOf(one) + (went - sent));
      printed.push({ objectApiName, prints, went: each[0], sends: each, ended: end, beside });
    }
  }
  return { ends, printed, besideCalls };
}

// ─── What ties a record to the run ───────────────────────────────────────────

/**
 * A record a sweep found, before its class: with who created it and what it
 * points at, and whether the platform wrote it with a record — a link of a
 * tie, never in a class (`platformWritten`).
 */
interface TiedRow extends Omit<SweepRow, 'class' | 'sameSave' | 'turn'>, PlatformFlags {
  creator: string;
  /** Its lookups read, field by field, to a record id's key. */
  references: Array<{ field: string; key: string }>;
}

/** The answer of each `SELECT COUNT()` in its order, `undefined` for one a stop left unsent. */
async function countsOf(
  org: SweepOrg,
  statements: readonly string[],
  stopped: () => boolean,
): Promise<Array<number | FailedRead | undefined>> {
  if (statements.length === 0) return [];
  if (org.counts) {
    try {
      return await org.counts(statements);
    } catch (err: unknown) {
      const failed = failedRead(err);
      return statements.map(() => failed);
    }
  }
  const answers: Array<number | FailedRead | undefined> = [];
  for (const statement of statements) {
    if (stopped()) {
      answers.push(undefined);
      continue;
    }
    try {
      answers.push((await org.query(statement)).totalSize);
    } catch (err: unknown) {
      answers.push(failedRead(err));
    }
  }
  return answers;
}

/**
 * The ids of the org's Automated Process users, which its asynchronous
 * automation may run as; none when the org would not say, which `listing`
 * says when it may the next time.
 */
async function automatedProcessUsers(
  org: RemovalOrg,
  listing: ForgeSweepListing,
): Promise<string[]> {
  try {
    const answer = await org.query("SELECT Id FROM User WHERE UserType = 'AutomatedProcess'");
    return answer.records
      .map((row) => (row as { Id?: unknown } | null)?.Id)
      .filter((value): value is string => typeof value === 'string' && SF_ID_RE.test(value));
  } catch (err: unknown) {
    const failed = failedRead(err);
    if (failed.mayPass) listing.unread.push(leftOut('User', 'automatedUserUnread', failed));
    return [];
  }
}

/**
 * Read the records of one object any of `creators` created between `from`
 * and `to`, with every lookup a tie may be read from — in groups of columns
 * when the object is too wide to name them in one query — page after page by
 * id, the records `excluded` holds left out. Each row is checked again
 * against the creators and the span before it is kept.
 */
async function readTiedRows(
  org: RemovalOrg,
  object: SweptObject,
  creators: ReadonlyMap<string, string>,
  span: Window,
  excluded: (key: string) => boolean,
  stopped: () => boolean,
  runsChange: (post: TiedRow) => boolean = () => false,
): Promise<{ rows: TiedRow[]; overBound: boolean; stopped: boolean } | FailedRead> {
  const name = assertSoqlIdentifier(object.name);
  const columns = [
    ...new Set(
      [
        'Id',
        'CreatedById',
        'CreatedDate',
        object.modified,
        object.modifiedBy,
        object.nameField,
        object.personFlag ? PERSON_ACCOUNT_FLAG : undefined,
        object.posts ? RECORD_CREATED_POST.field : undefined,
        object.alongFlag,
        ...object.references,
      ]
        .filter((column): column is string => column !== undefined)
        .map(assertSoqlIdentifier),
    ),
  ];
  const read = async (statement: string): Promise<Array<Record<string, unknown>>> =>
    (await org.query(statement)).records.filter(
      (record): record is Record<string, unknown> => typeof record === 'object' && record !== null,
    );
  const rows: TiedRow[] = [];
  /** The rows read but those the platform wrote with a record: what the bound counts. */
  let counted = 0;
  let after: string | undefined;
  for (;;) {
    if (stopped()) return { rows, overBound: false, stopped: true };
    const soql =
      `SELECT ${columns.join(', ')} FROM ${name} WHERE ${createdByAny([...creators.values()], span)}` +
      `${after ? ` AND Id > '${after}'` : ''} ORDER BY Id LIMIT ${PAGE}`;
    let page: Array<Record<string, unknown>>;
    try {
      const wide = wideStatement(soql);
      page = wide ? await readOtherColumns(await read(wide.first), wide, read) : await read(soql);
    } catch (err: unknown) {
      return failedRead(err);
    }
    for (const row of page) {
      if (typeof row.Id !== 'string') continue;
      after = row.Id;
      const creator = typeof row.CreatedById === 'string' ? recordKey(row.CreatedById) : '';
      const created = epochOf(row.CreatedDate);
      if (!creators.has(creator) || !(created >= span.from && created <= span.to)) continue;
      if (excluded(recordKey(row.Id))) continue;
      if (object.alongFlag && row[object.alongFlag] === true) continue;
      const modifiedBy = object.modifiedBy ? row[object.modifiedBy] : undefined;
      const named = object.nameField ? row[object.nameField] : undefined;
      const references: TiedRow['references'] = [];
      for (const field of object.references) {
        const value = row[field];
        if (typeof value === 'string' && SF_ID_RE.test(value)) {
          references.push({ field, key: recordKey(value) });
        }
      }
      const tied: TiedRow = {
        id: row.Id,
        modified: epochOf(row[object.modified]),
        created,
        creator,
        references,
        ...(typeof modifiedBy === 'string' ? { modifiedBy } : {}),
        ...(typeof named === 'string' && named.trim() !== ''
          ? { name: named.trim().slice(0, 80) }
          : {}),
        ...(object.personFlag && isPersonAccountRow(row) ? { personContact: true as const } : {}),
      };
      const type = object.posts ? row[RECORD_CREATED_POST.field] : undefined;
      if (typeof type === 'string' && object.posts?.has(type)) {
        if (type === RECORD_CREATED_POST.value) tied.recordCreatedPost = true;
        else if (runsChange(tied)) tied.runChangePost = true;
      }
      rows.push(tied);
      // Past the bound, what would be taken: the platform's rows are read on,
      // as the links they are, and counted nowhere.
      if (!platformWritten(tied) && ++counted > SWEEP_OBJECT_BOUND) {
        return {
          rows: rows.filter((one) => !platformWritten(one)).slice(0, SWEEP_OBJECT_BOUND),
          overBound: true,
          stopped: false,
        };
      }
    }
    if (page.length < PAGE) return { rows, overBound: false, stopped: false };
  }
}

/** A record of the run's a sweep ties records to, with its object and its id as the run kept it. */
interface Anchor extends SweepAnchor {
  objectApiName: string;
  id: string;
}

/** The describes a sweep reads, each once, but one no answer came to: asked again when it is needed again. */
interface Describes {
  /** The describe, or the org's refusal. */
  of(objectApiName: string): Promise<DescribedObject>;
  /** The describe, or undefined when the org refused it. */
  now(objectApiName: string): Promise<DescribedObject | undefined>;
  /** What the org does to `child`'s `field` when the record of `parent` it names goes. */
  relation(
    parent: string,
    child: string,
    field: string,
  ): Promise<{ cascade: boolean; restricted: boolean }>;
}

function describesOf(org: RemovalOrg): Describes {
  const held = new Map<string, Promise<DescribedObject>>();
  const of = (name: string): Promise<DescribedObject> => {
    const key = name.toLowerCase();
    let described = held.get(key);
    if (!described) {
      described = (async () => describedObjectSchema.parse(await org.describe(name)))();
      held.set(key, described);
      // Asked again, it fails again: no unhandled refusal in between.
      described.catch((err: unknown) => {
        if (mayPassByTheNextRun(err)) held.delete(key);
      });
    }
    return described;
  };
  const now = async (name: string): Promise<DescribedObject | undefined> => {
    try {
      return await of(name);
    } catch {
      return undefined;
    }
  };
  return {
    of,
    now,
    async relation(parent, child, field) {
      const relation = (await now(parent))?.childRelationships?.find(
        (r) => r.childSObject.toLowerCase() === child.toLowerCase() && r.field === field,
      );
      return {
        cascade: relation?.cascadeDelete === true,
        restricted: relation?.restrictedDelete === true,
      };
    },
  };
}

/**
 * The objects a sweep counts: those it always looks at, the hand-work ones,
 * then the children of the run's objects people work with, up to
 * {@link SWEEP_LOOK_BOUND}, or the fewer its input asks
 * (`SweepInput.lookBound`); past it, named as not looked at.
 */
async function objectsToCount(
  org: RemovalOrg,
  anchorObjects: readonly string[],
  creates: readonly string[],
  describes: Describes,
  listing: ForgeSweepListing,
  stopped: () => boolean,
  bound: number = SWEEP_LOOK_BOUND,
  called: readonly string[] = [],
  /** Those of the calls whose records may be told: what hangs from them is looked at too. */
  told: readonly string[] = [],
): Promise<{ looked: string[]; notLooked: string[] } | undefined> {
  const listed = await objectsListed(org);
  const inOrg = (name: string): ListedObject | undefined =>
    listed ? listed.get(name.toLowerCase()) : { name };
  const looked: string[] = [];
  const notLooked: string[] = [];
  const has = (name: string): boolean =>
    looked.some((known) => known.toLowerCase() === name.toLowerCase());
  const never = (name: string): boolean =>
    NEVER_SWEPT.some((known) => known.toLowerCase() === name.toLowerCase());
  const look = (name: string, said: boolean): void => {
    if (has(name) || never(name)) return;
    const spelled = inOrg(name)?.name;
    if (!spelled) {
      if (said) {
        listing.unread.push({
          objectApiName: name,
          reason: 'The org has no such object.',
          code: 'noSuchObject',
        });
      }
      return;
    }
    if (looked.length >= bound) {
      if (!notLooked.includes(spelled)) notLooked.push(spelled);
      return;
    }
    looked.push(spelled);
  };
  for (const name of anchorObjects) look(name, true);
  for (const name of called) look(name, true);
  for (const name of SWEEP_SIDE_OBJECTS) look(name, false);
  for (const name of creates) look(name, true);
  for (const name of HAND_WORK_OBJECTS) look(name, false);
  for (const name of new Set([...anchorObjects, ...told])) {
    if (stopped()) return undefined;
    let described: DescribedObject | undefined;
    try {
      described = await describes.of(name);
    } catch (err: unknown) {
      const failed = failedRead(err);
      if (failed.mayPass) listing.unread.push(leftOut(name, 'childrenUnread', failed));
    }
    for (const relation of described?.childRelationships ?? []) {
      const child = inOrg(relation.childSObject);
      if (child && childLookedAt(child) && !has(child.name)) look(child.name, false);
    }
  }
  return { looked, notLooked };
}

/**
 * The run's records' lookups to the records found, read from the run's
 * records still in the org by the ids found: per lookup of a run's object to
 * an object found, one query per {@link RECORDS_PER_CALL} ids. A lookup that
 * cannot be read is said; what only it ties is then tied to nothing.
 */
async function pointersOf(
  org: RemovalOrg,
  anchorObjects: readonly string[],
  anchors: ReadonlyMap<string, Anchor>,
  found: ReadonlyMap<string, TiedRow[]>,
  describes: Describes,
  listing: ForgeSweepListing,
  stopped: () => boolean,
): Promise<{ pointers: SweepPointer[]; unread: TieNotRead[] } | undefined> {
  const pointers: SweepPointer[] = [];
  const unread: TieNotRead[] = [];
  const foundByObject = new Map([...found.keys()].map((name) => [name.toLowerCase(), name]));
  for (const anchorObject of found.size > 0 ? anchorObjects : []) {
    let described: DescribedObject;
    try {
      described = await describes.of(anchorObject);
    } catch (err: unknown) {
      const { reason: refused, mayPass } = failedRead(err);
      const entry: ForgeSweepUnread = {
        objectApiName: anchorObject,
        reason:
          `What its lookups point at among the records found could not be read (${refused}): ` +
          'what only they tie is left as tied to nothing.',
        code: 'tieUnread',
        said: refused,
        ...(mayPass ? { mayPass } : {}),
      };
      listing.unread.push(entry);
      unread.push({ entry });
      continue;
    }
    const fields = described.fields.filter(
      (field) => field.type === 'reference' && !NOT_A_TIE.has(field.name),
    );
    for (const field of fields) {
      for (const to of field.referenceTo ?? []) {
        const target = foundByObject.get(to.toLowerCase());
        if (!target) continue;
        const ids = (found.get(target) ?? []).map((row) => row.id);
        const { cascade, restricted } = await describes.relation(target, anchorObject, field.name);
        const lookup = assertSoqlIdentifier(field.name);
        for (const list of idLists(ids)) {
          if (stopped()) return undefined;
          let rows: Array<Record<string, unknown>>;
          try {
            rows = await everyRowOf(
              (soql) => org.query(soql),
              `SELECT Id, ${lookup} FROM ${assertSoqlIdentifier(anchorObject)} ` +
                `WHERE ${lookup} IN (${list})`,
            );
          } catch (err: unknown) {
            const { reason: refused, mayPass } = failedRead(err);
            const entry: ForgeSweepUnread = {
              objectApiName: anchorObject,
              reason:
                `What its ${field.name} points at among the records found could not be read ` +
                `(${refused}): what only it ties is left as tied to nothing.`,
              code: 'tieUnread',
              field: field.name,
              said: refused,
              ...(mayPass ? { mayPass } : {}),
            };
            listing.unread.push(entry);
            unread.push({ entry, target });
            continue;
          }
          for (const row of rows) {
            const { Id: from, [field.name]: value } = row;
            if (typeof from !== 'string' || typeof value !== 'string') continue;
            if (!anchors.has(recordKey(from))) continue;
            pointers.push({
              from: recordKey(from),
              to: recordKey(value),
              restricted,
              ...(cascade ? { cascade } : {}),
            });
          }
        }
      }
    }
  }
  return { pointers, unread };
}

/** A lookup of the run's records to those found that could not be read. */
interface TieNotRead {
  /** The entry that says it. */
  entry: ForgeSweepUnread;
  /** The object it points at; absent when the run's object could not be described: any of them. */
  target?: string;
}

/**
 * Date the records the run created that something found is tied to, by
 * their `CreatedDate` in the org or its recycle bin: those alone are read.
 * One that cannot be read keeps no date, and is taken as written in the
 * run's span. False when a stop came first.
 */
async function dateAnchors(
  org: RemovalOrg,
  anchors: ReadonlyMap<string, Anchor>,
  linked: ReadonlySet<string>,
  stopped: () => boolean,
): Promise<boolean> {
  const toDate = new Map<string, string[]>();
  for (const key of linked) {
    const anchor = anchors.get(key);
    if (anchor?.kind !== 'created') continue;
    toDate.set(anchor.objectApiName, [...(toDate.get(anchor.objectApiName) ?? []), anchor.id]);
  }
  for (const [objectApiName, ids] of toDate) {
    for (const list of idLists(ids)) {
      if (stopped()) return false;
      try {
        const answer = await org.queryDeleted(
          `SELECT Id, CreatedDate FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${list})`,
        );
        for (const row of answer.records) {
          const { Id: id, CreatedDate: date } = (row ?? {}) as Record<string, unknown>;
          const anchor = typeof id === 'string' ? anchors.get(recordKey(id)) : undefined;
          const at = epochOf(date);
          if (anchor && Number.isFinite(at)) {
            anchor.from = at;
            anchor.to = at;
          }
        }
      } catch {
        // Undated, a record of the run is taken as written in the run's span.
      }
    }
  }
  return true;
}

/** Of the records found, the keys of those {@link SweepInput.leaves} names, apart from those the runs wrote. */
function neverDeletedAmong(
  found: ReadonlyMap<string, readonly TiedRow[]>,
  leaves: SweepInput['leaves'],
): { left: Set<string>; ofTheRuns: Set<string> } {
  const left = new Set<string>();
  const ofTheRuns = new Set<string>();
  const objects = new Set((leaves?.objects ?? []).map((name) => name.toLowerCase()));
  for (const [objectApiName, rows] of objects.size > 0 ? found : []) {
    if (!objects.has(objectApiName.toLowerCase())) continue;
    for (const { id } of rows) {
      const key = recordKey(id);
      (leaves?.ofTheRuns?.has(key) ? ofTheRuns : left).add(key);
    }
  }
  return { left, ofTheRuns };
}

/** The records that hold the values of a row a call sent, whose they are not told. */
interface AlikeRows {
  /** Their keys. */
  alike: ReadonlySet<string>;
  /** Of those, the ones another run may have written, each with these runs. */
  beside: ReadonlyMap<string, readonly ForgeRunBeside[]>;
  /** The other runs that may have written the object of a call no answer came for, in its time. */
  besideCalls: ReadonlySet<OtherRun>;
}

/** Each run of `runs` once, however many records or calls name it. */
function eachRunOnce(runs: readonly ForgeRunBeside[]): ForgeRunBeside[] {
  return [...new Map(runs.map((run) => [JSON.stringify(run), run])).values()];
}

/**
 * Put each record found in its class, per object, into the listing and the
 * rows to sweep: what is tied to nothing on an object people make by hand is
 * hand work, never swept, and refuses what is tied to nothing, as another run
 * of this machine in the window does.
 *
 * @param left - The keys of what is left whatever is asked, counted apart
 *   ({@link sweepTiesLeaving}).
 * @param ofTheRuns - The keys of what the runs wrote and a reload deactivated
 *   since: in no class ({@link SweepInput.leaves}).
 */
function classify(
  found: ReadonlyMap<string, TiedRow[]>,
  tied: ReadonlyMap<string, SweepTie>,
  ties: SweepTies,
  findings: SweepFindings,
  lastWrite: number,
  removalSpans: readonly ForgeRemovalSpan[],
  unanswered: SweepInput['unansweredRows'],
  left: ReadonlySet<string>,
  ofTheRuns: ReadonlySet<string>,
  { alike, beside, besideCalls }: AlikeRows,
): void {
  const { listing } = findings;
  const handWorkKeys = new Set(HAND_WORK_OBJECTS.map((name) => name.toLowerCase()));
  // The records of the other runs of the window: what hangs from one is that
  // run's own sweep to take, and no hand work.
  const ofOtherRuns = new Set(
    (ties.otherRuns ?? []).flatMap((run) => (run.outsideWindow ? [] : run.ids.map(recordKey))),
  );
  const untied: ForgeRemovalLeftCount[] = [];
  const late: ForgeRemovalLeftCount[] = [];
  const order: readonly SweepClass[] = ['made', 'madeOver', 'late', 'untied'];
  for (const [objectApiName, rows] of found) {
    const kept: SweepRow[] = [];
    const handWork: TiedRow[] = [];
    let inPlace = 0;
    for (const row of rows) {
      // A person account's own contact is that account's: the platform makes
      // it in the account's save and deletes it with it, and a removal never
      // names it (`ForgeRunRemoval`). It stays a link a task under it is tied
      // by, in no class. Live, the read after a sync of 117 accounts, 70 of
      // them person accounts, said "Contact: 70" made by the target's
      // automation, which made none, and --sweep-list that it would delete them.
      // So is the platform's post of a record's creation (`RECORD_CREATED_POST`),
      // a feed item it writes in the record's save when a feed tracks the
      // object, deleted with the record: live, a sync of 622 cases read
      // "FeedItem: 622" made by the target's automation, and --sweep-list
      // that it would delete them, as the removal found them gone with the cases.
      // So are the posts it writes as the run's user in the save of a change
      // the run made to a record it created or wrote over (`CHANGE_POSTS`): the
      // record's history of the run's own write, which no automation made.
      const key = recordKey(row.id);
      if (platformWritten(row) || ofTheRuns.has(key)) continue;
      const tie = tied.get(key);
      if (!tie) continue;
      if (
        tie.class === 'untied' &&
        handWorkKeys.has(objectApiName.toLowerCase()) &&
        !row.references.some((reference) => ofOtherRuns.has(reference.key))
      ) {
        handWork.push(row);
        continue;
      }
      if (left.has(key)) {
        inPlace++;
        continue;
      }
      kept.push({
        id: row.id,
        modified: row.modified,
        created: row.created,
        class: tie.class,
        sameSave: tie.sameSave,
        ...(tie.ofCall ? { ofCall: true as const } : {}),
        ...(alike.has(key) ? { alike: true as const } : {}),
        turn: tie.turn,
        ...(row.modifiedBy !== undefined ? { modifiedBy: row.modifiedBy } : {}),
        ...(row.changedBy !== undefined ? { changedBy: row.changedBy } : {}),
        ...(row.name !== undefined ? { name: row.name } : {}),
      });
    }
    if (handWork.length > 0) {
      const told = kept.filter((row) => row.ofCall).length;
      const judged = handWork.map(({ id, name }) => ({
        id,
        ...(name !== undefined ? { name } : {}),
        ...(alike.has(recordKey(id)) ? { alike: true as const } : {}),
      }));
      listing.handWork.push(handWorkFound(objectApiName, judged, unanswered, told));
    }
    // Those left alone: one tied to the run otherwise goes with what it is tied to.
    const mayBeTheirs = [...handWork, ...kept.filter((row) => row.class === 'untied')].flatMap(
      ({ id }) => {
        const runs = beside.get(recordKey(id));
        return runs ? [runs] : [];
      },
    );
    if (mayBeTheirs.length > 0) {
      (listing.callsBeside ??= []).push({
        objectApiName,
        count: mayBeTheirs.length,
        runs: eachRunOnce(mayBeTheirs[0]),
      });
    }
    if (inPlace > 0) (listing.leftInPlace ??= []).push({ objectApiName, count: inPlace });
    if (kept.length === 0) continue;
    const classes: ForgeSweepClasses = { made: 0, madeOver: 0, late: 0, untied: 0 };
    let sameSave = 0;
    let ofCall = 0;
    let changed = 0;
    let changedDuring = 0;
    // By class: a list counted a task changed since among what --sweep-untied
    // would delete, which the sweep then kept.
    const changedIn: NonNullable<ForgeSweepClasses['changedIn']> = {};
    const redated: NonNullable<ForgeSweepClasses['redatedByAutomation']> = {};
    for (const row of kept) {
      classes[row.class]++;
      if (row.sameSave) sameSave++;
      if (row.ofCall) ofCall++;
      if (row.changedBy === 'automation') {
        redated[row.class] = redatedAlso(
          redated[row.class],
          row.modifiedBy ?? '',
          row.modified > lastWrite,
        );
      }
      if (changedSince(row, lastWrite, removalSpans)) {
        changed++;
        changedIn[row.class] = (changedIn[row.class] ?? 0) + 1;
        if (row.changedBy === 'someone') changedDuring++;
      }
    }
    // Those told apart are counted as the call's: these are of the others.
    const mayBeOfCall =
      ofCallsPart(objectApiName, kept.length - ofCall, unanswered, ofCall).ofCalls ?? 0;
    listing.found.push({
      objectApiName,
      count: kept.length,
      // The records it takes first.
      names: order
        .flatMap((name) => kept.filter((row) => row.class === name))
        .flatMap((row) => (row.name ? [row.name] : []))
        .slice(0, NAMES_SHOWN),
      classes: {
        ...classes,
        ...(sameSave > 0 ? { sameSave } : {}),
        ...(ofCall > 0 ? { ofCall } : {}),
        ...(changed > 0 ? { changed, changedIn } : {}),
        ...(changedDuring > 0 ? { changedDuring } : {}),
        ...(Object.keys(redated).length > 0 ? { redatedByAutomation: redated } : {}),
      },
      ...(ofCall > 0
        ? {
            callRecords: kept
              .filter((row) => row.ofCall)
              .map(({ id, name, created }) => ({
                id,
                ...(name !== undefined ? { name } : {}),
                created: soqlDate(created),
              })),
          }
        : {}),
      ...(mayBeOfCall > 0 ? { ofCalls: mayBeOfCall } : {}),
    });
    if (classes.untied > 0) untied.push({ objectApiName, count: classes.untied });
    if (classes.late > 0) late.push({ objectApiName, count: classes.late });
    findings.rows.set(objectApiName, kept);
  }

  const refusals: SweepRefusalReason[] = [];
  if (listing.handWork.length > 0) {
    refusals.push({ code: 'handWork', objects: handWorkCounted(listing.handWork) });
  }
  // One outside the window that may have written the object of a call in its
  // time counts: that object is read until the call can no longer run.
  const others = (ties.otherRuns ?? []).filter(
    (run) =>
      besideCalls.has(run) ||
      (run.outsideWindow !== true &&
        (run.ids.length > 0 || run.idsUntold === true || (run.unanswered ?? []).length > 0)),
  );
  if (others.length > 0) {
    refusals.push({ code: 'otherRuns', runs: others.length, ...unendedOf(others) });
  }
  if (refusals.length > 0) refusals.push({ code: 'otherMachines' });
  listing.untied = {
    objects: untied,
    ...(refusals.length > 0 ? sweepRefusalOf(...refusals) : {}),
  };
  listing.late = late;
  const lateWriters = (ties.otherRuns ?? []).filter(
    (run) =>
      (run.idsUntold === true && run.createsNone !== true) || (run.unanswered ?? []).length > 0,
  );
  if (late.length > 0 && lateWriters.length > 0) {
    const { refusal, refusalReasons } = sweepRefusalOf({
      code: 'lateOfAnotherRun',
      ...unendedOf(lateWriters),
    });
    listing.lateRefusal = refusal;
    listing.lateRefusalReasons = refusalReasons;
  }
}

/** Of the runs a sweep is refused for, those that never said they ended, for the refusal to name. */
function unendedOf(runs: NonNullable<SweepTies['otherRuns']>): { unended?: ForgeUnendedRun[] } {
  const unended = runs.flatMap((run) => (run.unended ? [run.unended] : []));
  return unended.length > 0 ? { unended } : {};
}

/**
 * Find what a sweep would take among what the run's user created, reading
 * only, every read before the first delete: the objects the run's records have
 * as children beside those every sweep looks at, counted first; the records
 * the run's user — and the org's Automated Process user — created in the
 * window, and up to
 * {@link LATE_WITHIN_MS} after the run's last write for what comes late; their
 * lookups, the run's records' lookups to them, and when the records of the
 * run they are tied to were created; then each one's class.
 */
async function findTied(
  org: SweepOrg,
  input: SweepInput,
  ties: SweepTies,
  user: string,
  findings: SweepFindings,
  window: Window,
  removalSpans: readonly ForgeRemovalSpan[],
  { ends: callEnds, printed, besideCalls }: Awaited<ReturnType<typeof callEndsOf>>,
): Promise<SweepReading> {
  const { listing } = findings;
  const stopped = (): boolean => input.signal?.aborted === true;
  const haltedAt = (): SweepFindings => {
    findings.stopped = true;
    return findings;
  };
  const halt = (): SweepReading => {
    haltedAt();
    return { finish: async () => findings };
  };

  // The run's span, and how far past it what comes late is read: never past
  // the removal's start, whose own doing is never the run's.
  const first = epochOf(input.writtenBetween?.first);
  const last = Math.max(first, epochOf(input.writtenBetween?.last));
  const removalBegan = Math.min(
    Number.POSITIVE_INFINITY,
    ...[ties.removalBegan, ...removalSpans.map((span) => span.first)]
      .map(epochOf)
      .filter(Number.isFinite),
  );
  const lateEnd = Math.ceil((last + LATE_WITHIN_MS) / 1000) * 1000;
  // What the automation of a call told by its rows brought came with it, a
  // removal already begun or not.
  const readAt = epochOf(listing.readAt);
  const overCalls = printed.filter((call) => readAt >= call.ended);
  const span: Window = {
    from: window.from,
    to: Math.max(
      window.to,
      Math.min(lateEnd, Math.floor(removalBegan / 1000) * 1000),
      ...overCalls.map((call) => Math.ceil((call.ended + MADE_WITHIN_MS) / 1000) * 1000),
    ),
  };
  /** The span read of an object: carried to the end of a call of the run on it no answer came for. */
  const spanOf = (objectApiName: string): Window => {
    const end = callEnds.get(objectApiName.toLowerCase());
    return end === undefined || end <= span.to ? span : { from: span.from, to: end };
  };

  // The records of the run, by key: what it created, then what it only
  // wrote over. Never what it only linked to.
  const anchors = new Map<string, Anchor>();
  const runSpan = { from: first, to: last };
  for (const { objectApiName, ids } of input.created) {
    for (const id of ids) {
      anchors.set(recordKey(id), {
        kind: 'created',
        objectApiName,
        id,
        from: Number.NaN,
        to: Number.NaN,
      });
    }
  }
  for (const { objectApiName, ids, between, cut } of ties.writtenOver ?? []) {
    const from = epochOf(between?.first);
    const to = epochOf(between?.last);
    for (const id of ids) {
      if (anchors.has(recordKey(id))) continue;
      anchors.set(recordKey(id), { kind: 'overwritten', objectApiName, id, from, to, cut });
    }
  }
  const anchorObjects = [
    ...new Set(
      [...input.created, ...(ties.writtenOver ?? [])]
        .filter((object) => object.ids.length > 0)
        .map((object) => object.objectApiName),
    ),
  ];
  const excludedKeys = new Set<string>([
    ...(ties.otherRuns ?? []).flatMap((run) => run.ids.map(recordKey)),
    ...(ties.leased ?? []).map(recordKey),
  ]);
  const excluded = (key: string): boolean =>
    input.remap.has(key) || anchors.has(key) || excludedKeys.has(key);
  // The post of a change on a record the run created or wrote over, by the
  // run's user, in the span it wrote it in: the platform's record of the run's
  // own write.
  const runsChange = runsChangeOf(anchors, runSpan, recordKey(user));

  const ap = await automatedProcessUsers(org, listing);
  const creators = new Map<string, string>([[recordKey(user), user]]);
  for (const id of ap) if (!creators.has(recordKey(id))) creators.set(recordKey(id), id);
  const automatedProcess = new Set(ap.map(recordKey).filter((key) => key !== recordKey(user)));

  const describes = describesOf(org);
  const toCount = await objectsToCount(
    org,
    anchorObjects,
    input.automation.creates,
    describes,
    listing,
    stopped,
    Math.min(SWEEP_LOOK_BOUND, input.lookBound ?? SWEEP_LOOK_BOUND),
    input.calledObjects,
    overCalls.map((call) => call.objectApiName),
  );
  if (!toCount) return halt();
  const { looked, notLooked } = toCount;
  listing.looked = looked;
  if (notLooked.length > 0) listing.notLooked = notLooked;
  const callWindows = looked.flatMap((objectApiName) => {
    const end = callEnds.get(objectApiName.toLowerCase());
    return end !== undefined && end > window.to ? [{ objectApiName, until: soqlDate(end) }] : [];
  });
  if (callWindows.length > 0) listing.callWindows = callWindows;

  // Counted first: only the objects that hold something are described and read.
  const counted = await countsOf(
    org,
    looked.map(
      (name) =>
        `SELECT COUNT() FROM ${assertSoqlIdentifier(name)} WHERE ${createdByAny([...creators.values()], spanOf(name))}`,
    ),
    stopped,
  );
  if (stopped()) return halt();
  const found = new Map<string, TiedRow[]>();
  const overBound: ForgeSweepFound[] = [];
  /**
   * Read the records of one object: `false` once a stop came, and why, when
   * no answer that stays came to a read of it.
   */
  const look = async (
    objectApiName: string,
    count: number | FailedRead,
  ): Promise<boolean | (FailedRead & { mayPass: true })> => {
    // An object the org would not count is said in the sweep's words when its
    // describe tells why — no creator to tell what the run's user created —,
    // in the org's otherwise. One that keeps no creator by its nature is no
    // object looked at either: live, every sweep and every read after a run
    // named ContentDocumentLink both looked at and not, whatever the run.
    const swept = await sweptObjectOf(objectApiName, describes.of, input.calledObjects);
    if ('reason' in swept) {
      if (swept.mayPass) return { reason: swept.reason, mayPass: swept.mayPass };
      listing.unread.push({ objectApiName, ...swept });
      if (swept.undated) listing.looked = listing.looked.filter((name) => name !== objectApiName);
      return true;
    }
    // A count no answer came to says nothing of the object: its records are read.
    if (typeof count === 'object' && !count.mayPass) {
      listing.unread.push({ objectApiName, reason: count.reason });
      return true;
    }
    const spanRead = spanOf(objectApiName);
    const read = await readTiedRows(org, swept, creators, spanRead, excluded, stopped, runsChange);
    if ('reason' in read) {
      if (read.mayPass) return { reason: read.reason, mayPass: read.mayPass };
      listing.unread.push({ objectApiName, reason: read.reason });
      return true;
    }
    if (read.stopped) return false;
    if (read.overBound) {
      overBound.push({
        objectApiName,
        count: read.rows.length,
        names: read.rows.flatMap((row) => (row.name ? [row.name] : [])).slice(0, NAMES_SHOWN),
        overBound: true,
      });
    } else if (read.rows.length > 0) {
      found.set(objectApiName, read.rows);
    }
    return true;
  };
  const notAnswered: Array<{ objectApiName: string; count: number | FailedRead }> = [];
  for (const [at, objectApiName] of looked.entries()) {
    const count = counted[at];
    if (count === undefined) return halt();
    if (count === 0) continue;
    if (stopped()) return halt();
    const told = await look(objectApiName, count);
    if (told === false) return halt();
    if (told !== true) notAnswered.push({ objectApiName, count });
  }
  // Read once more after the others: the connection a read was cut with may be
  // back by then. While it is not, each object waits as long as the one
  // before, and none is asked after the first the network did not reach.
  let cut: FailedRead | undefined;
  for (const { objectApiName, count } of notAnswered) {
    if (stopped()) return halt();
    const told: boolean | FailedRead = cut ?? (await look(objectApiName, count));
    if (told === false) return halt();
    if (told === true) continue;
    listing.unread.push({ objectApiName, ...objectNotRead(told) });
    if (networkFailureOf(told.reason) !== undefined) cut = told;
  }

  // What hangs from a record of another part of the run, and from none of
  // this one's, is that part's.
  const ofOtherPart = new Map<string, { part: number; objectApiName: string }>();
  for (const { part, created } of input.otherParts ?? []) {
    for (const { objectApiName, ids } of created) {
      for (const id of ids) ofOtherPart.set(recordKey(id), { part, objectApiName });
    }
  }
  const ofOtherParts = new Map<number, ForgeRemovalLeftCount[]>();
  for (const [objectApiName, rows] of ofOtherPart.size > 0 ? [...found] : []) {
    const ours: TiedRow[] = [];
    for (const row of rows) {
      let theirs: number | undefined;
      let own = false;
      for (const reference of row.references) {
        const parent = anchors.get(reference.key) ?? ofOtherPart.get(reference.key);
        if (!parent) continue;
        const { cascade } = await describes.relation(
          parent.objectApiName,
          objectApiName,
          reference.field,
        );
        if (!cascade) continue;
        if (anchors.has(reference.key)) own = true;
        else theirs ??= ofOtherPart.get(reference.key)?.part;
      }
      if (theirs === undefined || own) {
        ours.push(row);
        continue;
      }
      // What the platform wrote with that part's record goes with it, and that
      // part's own sweep counts it nowhere: neither does this one.
      if (platformWritten(row)) continue;
      const counts = ofOtherParts.get(theirs) ?? [];
      const count = counts.find((counted) => counted.objectApiName === objectApiName);
      if (count) count.count++;
      else counts.push({ objectApiName, count: 1 });
      ofOtherParts.set(theirs, counts);
    }
    if (ours.length > 0) found.set(objectApiName, ours);
    else found.delete(objectApiName);
  }
  if (ofOtherParts.size > 0) {
    listing.otherParts = [...ofOtherParts].map(([part, objects]) => ({ part, objects }));
  }

  // The records of the calls no answer came for, told by the values they
  // hold: the run's own, though none of its lines names them.
  const alike = new Set<string>();
  /** Those another run may have written, with the runs, by key. */
  const beside = new Map<string, readonly ForgeRunBeside[]>();
  /** The records of the run's, those among them. */
  const tying = new Map<string, Anchor>(anchors);
  for (const objectApiName of new Set(overCalls.map((call) => call.objectApiName))) {
    if (stopped()) return halt();
    const entry = [...found].find(([name]) => sameName(name, objectApiName));
    const described = entry && (await describes.now(entry[0]));
    if (!entry || !described) continue;
    const mayBe = entry[1].filter(
      (row) => row.creator === recordKey(user) && !platformWritten(row),
    );
    const told = await rowsOfCalls(org, overCalls, described, mayBe, readAt);
    for (const id of told.alike) alike.add(recordKey(id));
    const runs = overCalls
      .filter((call) => sameName(call.objectApiName, objectApiName))
      .flatMap((call) => call.beside ?? []);
    for (const id of told.beside) beside.set(recordKey(id), runs);
    for (const { id, created } of mayBe.filter((row) => told.ofCall.has(row.id))) {
      tying.set(recordKey(id), {
        kind: 'created',
        objectApiName: entry[0],
        id,
        from: created,
        to: created,
        ofCall: true,
      });
    }
  }
  const tyingObjects = [
    ...new Set([...anchorObjects, ...[...tying.values()].map((anchor) => anchor.objectApiName)]),
  ];

  // The lookups of the records found, to the run's records and to one another.
  const reached = platformLinksReached(found);
  const read = (row: TiedRow): boolean => !platformWritten(row) || reached.has(recordKey(row.id));
  const objectOf = new Map<string, string>();
  for (const [key, anchor] of anchors) objectOf.set(key, anchor.objectApiName);
  for (const [objectApiName, rows] of found) {
    for (const row of rows) objectOf.set(recordKey(row.id), objectApiName);
  }
  const candidates: SweepCandidate[] = [];
  const linked = new Set<string>();
  for (const [objectApiName, rows] of found) {
    for (const row of rows) {
      const references: SweepReference[] = [];
      for (const reference of row.references) {
        const parent = objectOf.get(reference.key);
        if (!parent) continue;
        if (anchors.has(reference.key) && read(row)) linked.add(reference.key);
        const { cascade } = await describes.relation(parent, objectApiName, reference.field);
        references.push({ key: reference.key, cascade });
      }
      const ofAutomation = automatedProcess.has(row.creator);
      const callEnd = callEnds.get(objectApiName.toLowerCase()) ?? Number.NaN;
      candidates.push({
        key: recordKey(row.id),
        created: row.created,
        automatedProcess: ofAutomation,
        references,
        ...(!ofAutomation && row.created <= callEnd ? { mayBeOfCall: true as const } : {}),
      });
    }
  }
  const pointed = await pointersOf(
    org,
    tyingObjects,
    tying,
    new Map([...found].map(([objectApiName, rows]) => [objectApiName, rows.filter(read)])),
    describes,
    listing,
    stopped,
  );
  if (!pointed) return halt();
  const { pointers } = pointed;
  for (const { entry, target } of pointed.unread) {
    entry.mayTie = objectsMaybeTied(candidates, objectOf, target);
  }
  findings.links = { candidates, pointers };
  for (const pointer of pointers) linked.add(pointer.from);
  if (!(await dateAnchors(org, anchors, linked, stopped))) return halt();

  const never = neverDeletedAmong(found, input.leaves);
  const { ties: tied, left } = sweepTiesLeaving(
    {
      anchors: tying,
      candidates,
      pointers,
      runSpan,
      window,
      removalBegan,
      madeEarlier: new Set((ties.madeEarlier ?? []).map(recordKey)),
      lateEarlier: new Set((ties.lateEarlier ?? []).map(recordKey)),
    },
    never.left,
  );
  if (left.size + never.ofTheRuns.size > 0)
    findings.leaves = new Set([...left, ...never.ofTheRuns]);
  if (input.readWhoChanged) {
    const wrote = { start: window.from, end: last };
    const { lastModified } = input.writtenBetween ?? {};
    const { ofPart } = input;
    const { changes, counted } = await changesOfFound(org, found, {
      created: input.created,
      user,
      wrote,
      lastModified,
      removals: removalSpans.flatMap((span) =>
        span.counted && (ofPart === undefined || span.counted.parts.includes(ofPart))
          ? [span.counted]
          : [],
      ),
      removedBefore: removalSpans.length > 0,
      ...((ties.madeEarlier ?? []).length + (ties.lateEarlier ?? []).length > 0
        ? { sweptBefore: ties.countedEarlier ?? [] }
        : {}),
    });
    findings.changes = changes;
    if (counted) findings.counted = counted;
    for (const [objectApiName, rows] of found) {
      for (const row of rows) {
        const changedBy = foundChangeOf(changes, objectApiName, row, wrote);
        if (changedBy) row.changedBy = changedBy;
      }
    }
  }
  const finish = async (elsewhere?: ReadonlyMap<string, SweepClass>): Promise<SweepFindings> => {
    for (const [key, better] of elsewhere ?? []) {
      const tie = tied.get(key);
      if (tie && CLASS_RANK[better] > CLASS_RANK[tie.class]) tied.delete(key);
    }
    classify(
      found,
      tied,
      ties,
      findings,
      last,
      removalSpans,
      input.unansweredRows,
      left,
      never.ofTheRuns,
      { alike, beside, besideCalls },
    );
    const named = listing.found.flatMap(({ classes }) =>
      Object.values(classes?.redatedByAutomation ?? {}).flatMap(({ users }) => users),
    );
    if (named.length > 0) listing.userNames = await userNamesOf(org, named);
    if (stopped()) return haltedAt();
    await setsOfWhatItTakes(org, describes, findings, {
      user,
      span,
      lastWrite: last,
      removalSpans,
      isRun: (key) => anchors.has(key) || input.remap.has(key),
    });
    listing.found.push(...overBound);
    Object.assign(listing, refusedRecordsOf(listing, findings.rows));
    if (ties.muted) listing.muted = ties.muted;
    // The order of the deletes is read from the describes read already: once
    // the sweep was asked, it reads nothing more before its first delete.
    findings.ordering = {
      query: (soql) => org.query(soql),
      describe: async (name) => (await describes.now(name)) ?? org.describe(name),
      describeGlobal: () => org.describeGlobal(),
    };
    return findings;
  };
  return { ties: new Map(tied), finish };
}

/** The rank of each class, the weakest first: a set goes as the weakest record it reports. */
const CLASS_RANK: Readonly<Record<SweepClass, number>> = {
  untied: 0,
  late: 1,
  madeOver: 2,
  made: 3,
};

/**
 * Add to what a sweep found the duplicate record sets the target's rules
 * made with it, as a removal reads those of the run's records
 * (`duplicateSetsRead`): created in the sweep's span, by whoever created it
 * — the org's Automated Process user does — every item naming a record of
 * the run or one found, at least one of those. A set goes as the weakest
 * class of the records found it reports — one reporting a record made late
 * is taken only with what came late — and before the run's records. The platform restamps a set as it reports a record into it: one
 * the run's user last modified within a minute of the latest record it
 * reports is no change since the run. A set whose items name only the run's
 * records is the removal's, and none of an object the org would not let be
 * read or deleted is taken: it is said unread. A read that fails finds none,
 * and is said when it may be answered the next time.
 */
async function setsOfWhatItTakes(
  org: SweepOrg,
  describes: Describes,
  findings: SweepFindings,
  run: {
    user: string;
    span: Window;
    lastWrite: number;
    removalSpans: readonly ForgeRemovalSpan[];
    isRun: (key: string) => boolean;
  },
): Promise<void> {
  const swept = new Map<string, SweepRow>();
  for (const rows of findings.rows.values()) {
    for (const row of rows) swept.set(recordKey(row.id), row);
  }
  if (swept.size === 0 || findings.rows.has(DUPLICATE_SET_OBJECT)) return;
  const sets = (
    await duplicateSetsRead(org, {
      has: (key) => swept.has(key) || run.isRun(key),
      start: run.span.from,
      end: run.span.to,
      user: run.user,
      unread: (err) =>
        findings.listing.unread.push({
          objectApiName: DUPLICATE_SET_OBJECT,
          ...objectNotRead(failedRead(err)),
        }),
    })
  ).filter((set) => !run.isRun(recordKey(set.id)) && set.names.some((key) => swept.has(key)));
  if (sets.length === 0) return;
  const object = await sweptObjectOf(DUPLICATE_SET_OBJECT, describes.of);
  if ('reason' in object) {
    findings.listing.unread.push({ objectApiName: DUPLICATE_SET_OBJECT, ...object });
    return;
  }
  const reports = new Map<string, string[]>();
  const rows = sets.map((set): SweepRow => {
    const named = set.names.flatMap((key) => {
      const row = swept.get(key);
      return row ? [row] : [];
    });
    reports.set(
      set.id,
      named.map((row) => recordKey(row.id)),
    );
    const weakest = named.reduce<SweepClass>(
      (worst, row) => (CLASS_RANK[row.class] < CLASS_RANK[worst] ? row.class : worst),
      'made',
    );
    const latest = Math.max(...named.map((row) => row.created));
    const restamped =
      set.modifiedBy !== undefined &&
      recordKey(set.modifiedBy) === recordKey(run.user) &&
      set.modified <= latest + MADE_WITHIN_MS;
    return {
      id: set.id,
      created: set.created,
      modified: restamped ? Math.min(set.modified, set.created) : set.modified,
      ...(set.modifiedBy !== undefined ? { modifiedBy: set.modifiedBy } : {}),
      class: weakest,
      turn: 'before',
    };
  });
  findings.rows.set(DUPLICATE_SET_OBJECT, rows);
  findings.reports = reports;
  const classes: ForgeSweepClasses = { made: 0, madeOver: 0, late: 0, untied: 0 };
  let changed = 0;
  const changedIn: NonNullable<ForgeSweepClasses['changedIn']> = {};
  for (const row of rows) {
    classes[row.class]++;
    if (changedSince(row, run.lastWrite, run.removalSpans)) {
      changed++;
      changedIn[row.class] = (changedIn[row.class] ?? 0) + 1;
    }
  }
  const { listing } = findings;
  listing.found.push({
    objectApiName: DUPLICATE_SET_OBJECT,
    count: rows.length,
    names: [],
    classes: { ...classes, ...(changed > 0 ? { changed, changedIn } : {}) },
  });
  if (classes.late > 0) {
    listing.late = [
      ...(listing.late ?? []),
      { objectApiName: DUPLICATE_SET_OBJECT, count: classes.late },
    ];
  }
  if (classes.untied > 0 && listing.untied) {
    listing.untied = {
      ...listing.untied,
      objects: [
        ...listing.untied.objects,
        { objectApiName: DUPLICATE_SET_OBJECT, count: classes.untied },
      ],
    };
  }
}

/**
 * Whether a record was changed since the run by someone other than a
 * removal of it: last modified after the save of the run's last write, and
 * after the save that created it — a date that cannot be read cannot show
 * it was left alone. As the removal reads the run's own records: modified
 * after the run's end, changed since, whoever changed it.
 *
 * The minute the window reads after the last write is no proof: the run's
 * automation runs as the run's user, and so may a person. Run for real on the
 * trap org, a follow-up task the load's user edited 48 seconds after the
 * load was listed among what --sweep-untied deletes, unchanged. What the
 * automation writes after the last write's save reads as changed since too,
 * and is kept unless the request includes what changed.
 *
 * Told who changed it (`SweepInput.readWhoChanged`), what someone else
 * changed as the run still wrote is changed too, and what an automation that
 * writes to every record changed right after one was created is not, though
 * the run had ended.
 */
function changedSince(
  row: SweepRow,
  lastWrite: number,
  removalSpans: readonly ForgeRemovalSpan[],
): boolean {
  if (row.changedBy !== undefined) return row.changedBy === 'someone';
  const since = Math.max(lastWrite, row.created) + SAME_SAVE_MS;
  return !(row.modified <= since) && !byRemoval(row, removalSpans);
}

/** Whether a removal of the run, as the user it ran as, last modified the record while it ran. */
function byRemoval(row: SweepRow, removalSpans: readonly ForgeRemovalSpan[]): boolean {
  const { modifiedBy } = row;
  return (
    modifiedBy !== undefined &&
    removalSpans.some(
      (span) =>
        recordKey(modifiedBy) === recordKey(span.userId) &&
        row.modified >= epochOf(span.first) &&
        row.modified <= epochOf(span.last) &&
        // Someone's, signed in as that user while a call of the removal waited to go again.
        !span.changedAsItWrote?.some((id) => recordKey(id) === recordKey(row.id)),
    )
  );
}

/**
 * List what a sweep would take, reading only: what a removal's confirmation
 * shows, and what the command line prints before it deletes anything.
 *
 * @param removalSpans - When the earlier removals of the run ran, and as
 *   whom: what they changed is no change since the run.
 * @param told - As {@link listSweeps} takes it.
 */
export async function listSweep(
  org: SweepOrg,
  input: SweepInput,
  removalSpans: readonly ForgeRemovalSpan[] = [],
  take?: SweepTake,
  told?: (parts: SweepParts) => void,
): Promise<ForgeSweepListing> {
  const [listing] = await listSweeps(org, [{ input, removalSpans }], take, told);
  return listing;
}

/** What a sweep is asked to take beside what is tied to the run and unchanged since. */
export type SweepTake = Partial<Pick<SweepOptions, 'includeChanged' | 'sweepLate' | 'sweepUntied'>>;

/**
 * {@link listSweep} of the sweeps made in one go ({@link SweepsInOneGo}), each
 * listing in its place.
 *
 * @param take - What the sweeps would be asked to take, for each listing to
 *   say how its own would end (`ForgeSweepListing.wouldEnd`): what hangs from
 *   the records it takes is read too, as the sweep reads it before it deletes.
 * @param told - Given each sweep so asked, once it has read, in their order:
 *   what tells how it would leave a call of the run no answer came for.
 */
export async function listSweeps(
  org: SweepOrg,
  sweeps: ReadonlyArray<{ input: SweepInput; removalSpans?: readonly ForgeRemovalSpan[] }>,
  take?: SweepTake,
  told?: (parts: SweepParts) => void,
): Promise<ForgeSweepListing[]> {
  const among = new SweepsInOneGo();
  if (take) {
    const asked = sweeps.map(({ input, removalSpans = [] }) =>
      sweepParts(org, input, { includeChanged: false, ...take, removalSpans, among }),
    );
    const listings: ForgeSweepListing[] = [];
    for (const parts of asked) {
      await parts.ask();
      const listing = listedAsAsked(parts);
      if (!listing) throw new Error('The sweep was stopped before it had read what it would take.');
      told?.(parts);
      listings.push(listing);
    }
    return listings;
  }
  const reads = sweeps.map(({ input, removalSpans = [] }) => {
    const read = onceOnly(async () =>
      readSweep(org, input, (await withGivenBackSpans(org, { removalSpans })).removalSpans),
    );
    among.join(read);
    return read;
  });
  const listings: ForgeSweepListing[] = [];
  for (const read of reads) {
    const reading = await read();
    listings.push((await reading.finish(await among.besides(read))).listing);
  }
  return listings;
}

/**
 * What a sweep found once asked, with how it would end; undefined for one
 * stopped before it had read.
 *
 * @param runGoes - For the preview of the removal it goes with, once read: as
 *   {@link sweepEndWith} takes it. Without it, the run's records go, but for
 *   those that one the sweep keeps holds.
 */
export function listedAsAsked(
  parts: Pick<SweepParts, 'listing' | 'wouldEnd' | 'foreseen'>,
  runGoes?: (key: string) => boolean,
): ForgeSweepListing | undefined {
  const { listing } = parts;
  const wouldEnd = runGoes ? sweepEndWith(parts, runGoes) : parts.wouldEnd;
  return listing && { ...listing, ...(wouldEnd ? { wouldEnd } : {}) };
}

/**
 * How a sweep would end with the removal it goes with, that removal's preview
 * read: a record a flow made above one of the run that stays, the household
 * account of its contact, stays with it, and so does one it points at by a
 * lookup the org refuses the delete for.
 *
 * @param runGoes - Whether the removal takes the record of the run of that
 *   key (`takenByRemoval`).
 */
export function sweepEndWith(
  parts: Pick<SweepParts, 'foreseen'>,
  runGoes: (key: string) => boolean,
): ForgeSweepWouldEnd {
  return endOfSweep(parts.foreseen(runGoes));
}

/** How a sweep ends, `result` what it says of itself: its status, and per object what it keeps. */
function endOfSweep({
  status,
  objects,
  ...reads
}: Pick<ForgeSweepResult, 'status' | 'objects' | 'unread' | 'automationGaps'>): ForgeSweepWouldEnd {
  const kept = objects
    .filter((object) => object.keptChanged + (object.keptDependents ?? 0) + object.refused > 0)
    .map((object) => ({
      objectApiName: object.objectApiName,
      keptChanged: object.keptChanged,
      ...(object.keptChangedDuring ? { keptChangedDuring: object.keptChangedDuring } : {}),
      ...(object.keptDependents ? { keptDependents: object.keptDependents } : {}),
      ...(object.heldBy ? { heldBy: object.heldBy } : {}),
      ...(object.heldUnread ? { heldUnread: object.heldUnread } : {}),
      ...(object.refused > 0 ? { refused: object.refused } : {}),
    }));
  const notRead = status === 'refused' ? [] : notReadYet(reads);
  return {
    status,
    ...(kept.length > 0 ? { kept } : {}),
    ...(notRead.length > 0 ? { notRead } : {}),
  };
}

/** `read`, made once however often it is asked. */
function onceOnly<T>(read: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => (made ??= read());
}

/** How a sweep goes, beside what it is told of the run. */
export interface SweepOptions {
  /** Delete too the records modified since the run by someone other than a removal of it. */
  includeChanged: boolean;
  /**
   * When the removals of the run that wrote ran, the one the sweep follows
   * included, and as which user: what each changed while it ran was its own
   * doing, not a change since the run.
   */
  removalSpans: readonly ForgeRemovalSpan[];
  /**
   * Take too what the sweep finds tied to the run but made late (`late`),
   * unless that is refused (`ForgeSweepListing.lateRefusal`): listed and kept
   * otherwise.
   */
  sweepLate?: boolean;
  /**
   * Take too what the sweep finds tied to nothing of the run (`untied`),
   * unless that is refused (`ForgeSweepListing.untied.refusal`): listed and
   * kept otherwise.
   */
  sweepUntied?: boolean;
  /** The sweeps made in one go with this one, of other runs: see {@link SweepsInOneGo}. */
  among?: SweepsInOneGo;
  /**
   * Asked once the records are found, before the first delete, with what was
   * found: why the sweep stops there, when it does — Production Guard's
   * refusal, a person declining, by its code or in words. Nothing is asked
   * when nothing is to be taken.
   */
  approve?: (listing: ForgeSweepListing) => Promise<SweepRefusalReason | string | undefined>;
}

/**
 * What a sweep keeps of what it found, as it was asked, by class: what came
 * late without `sweepLate`, and what is tied to nothing without `sweepUntied`,
 * or either while that is refused. Said with its result: a `--sweep` ended a success
 * with five tasks left, which its line before the first delete alone had named.
 */
function sweepLeftOf(
  listing: ForgeSweepListing,
  options: Pick<SweepOptions, 'sweepLate' | 'sweepUntied'>,
): ForgeSweepLeftClass[] {
  const left: ForgeSweepLeftClass[] = [];
  const late = listing.late ?? [];
  const { lateRefusal, lateRefusalReasons } = listing;
  if (late.length > 0 && (options.sweepLate !== true || lateRefusal !== undefined)) {
    left.push({
      class: 'late',
      objects: late,
      option: '--sweep-late',
      ...(lateRefusal !== undefined ? { refusal: lateRefusal } : {}),
      ...(lateRefusalReasons ? { refusalReasons: lateRefusalReasons } : {}),
    });
  }
  const { objects: untied = [], refusal, refusalReasons } = listing.untied ?? {};
  if (untied.length > 0 && (options.sweepUntied !== true || refusal !== undefined)) {
    left.push({
      class: 'untied',
      objects: untied,
      option: '--sweep-untied',
      ...(refusal !== undefined ? { refusal } : {}),
      ...(refusalReasons ? { refusalReasons } : {}),
    });
  }
  return left;
}

/** Of one object's records, `found`, a sweep has deleted and kept none yet. */
function notSwept(objectApiName: string, found: number): ForgeSweepObjectResult {
  return {
    objectApiName,
    found,
    deleted: 0,
    alreadyGone: 0,
    keptChanged: 0,
    refused: 0,
    reasons: [],
  };
}

/** Where a sweep stands with one object's records. */
interface ObjectSweep {
  result: ForgeSweepObjectResult;
  /** The records the org refused, by id, with its reason. */
  refused: Map<string, string>;
  /**
   * Of them, those refused for a limit of the target's automation and not
   * sent again smaller: sent once more, they would be refused the same.
   */
  limited: Set<string>;
  /** The records that wait for the run's own: under them in cascade, or pointed at by them. */
  later: string[];
  /**
   * Of `later`, those under them in cascade: the org takes them along as the
   * removal deletes the run's records, and the sweep finds them gone.
   */
  along: Set<string>;
  /**
   * The records the org could not lock, sent again (`DeleteOutcome.lockResends`),
   * by id, with what their last answer was: what the object's result says of
   * them (`lockResendNote`), as a removal's says it.
   */
  lockResent: Map<string, DeleteOutcome['kind']>;
}

/**
 * A sweep in the parts a removal makes it in, around the run's own records:
 * `ask` before a mute's lease, `first` as the removal's `sweep`,
 * `automationMade` as its `automationMade`, `afterRemoval` as its
 * `afterRemoval`.
 */
export interface SweepParts {
  /**
   * Find what to take and ask, deleting nothing: the sweep's reads and its
   * question, for a removal to make before it takes a mute's lease. A person
   * taking their time over the question then holds no permission set
   * assigned. Asked once, however often it is called; `first` makes it when
   * nobody has. A refused sweep deletes nothing, now or after.
   */
  ask(): Promise<void>;
  /**
   * What the sweep found, once `ask` has read it, what it keeps among it
   * included: what a sweep that took nothing says it left. Undefined before,
   * and for a sweep stopped before it had read the run's user.
   */
  readonly listing: ForgeSweepListing | undefined;
  /**
   * The objects the sweep deletes records of, once `ask` has read them and
   * nothing refused it: what the removal adds to the objects it reads the
   * target's automation on, plans its mute from and asks about. On a real org,
   * a Flow on an asset the run never wrote refused the sweep's delete, after
   * the removal had said that nothing fired and that there was nothing to mute.
   */
  readonly takes: readonly string[];
  /**
   * Delete what goes before the run's records — what neither goes along with
   * one of them nor waits for one — once `ask` found it and nothing refused
   * it; it resolves to whether it deleted anything. A refused sweep deletes
   * nothing, now or after.
   *
   * @param splitting - The sizes the deletes go at once the target's
   *   automation refused one for a Salesforce limit, and the smaller calls
   *   allowed: the removal's, which the sweep spends with it, for this part
   *   and the one after. Absent, the sweep's own, of 2 000 smaller calls.
   */
  first(splitting?: LimitSplitting): Promise<boolean>;
  /**
   * The ids of what `first` and `afterRemoval` would delete, as the org wrote
   * them, once `ask` found it and nothing refused it: what a preview of the
   * removal, which deletes nothing, is told goes. Counted without it, a
   * preview with `--sweep` kept the run's records for a task the sweep takes.
   */
  readonly wouldTake: SweptRecords;
  /**
   * How the sweep would end, the org refusing nothing, and what it would keep
   * of what it takes, once `ask` has read it: a preview of the removal, or
   * the list of its sweep, ends as the sweep would. Undefined before, and for
   * a sweep stopped before it had read.
   */
  readonly wouldEnd?: ForgeSweepWouldEnd;
  /**
   * The ids of what the sweep takes, as the org wrote them, filled by
   * `first` before the removal's first write: a record among them under a
   * record of the run holds it back no more. What the sweep keeps, changed
   * since, is not among them.
   */
  readonly automationMade: SweptRecords;
  /**
   * The ids of what the sweep found made for the run (`made`, `madeOver`),
   * as the org wrote them: what the run keeps beside it for the next sweep
   * (`SweepTies.madeEarlier`), once a lookup that told the tie may be gone.
   * Filled by `ask`, whatever its question is answered: a sweep refused
   * there left them tied to a run whose records a reload's purge then took.
   */
  readonly made: ReadonlySet<string>;
  /**
   * The ids of what the sweep found made late for the run (`late`), filled by
   * `ask` as `made` is: what the run keeps for the next sweep
   * (`SweepTies.lateEarlier`), which takes them when what came late is asked
   * for. Its record gone, nothing else told them the run's.
   */
  readonly late: ReadonlySet<string>;
  /**
   * The ids of what the sweep found and said gone, as the org wrote them:
   * deleted, gone already at its delete, or no longer in the org once the
   * run's records went (`goneAlong`). Filled as it goes; what the run keeps
   * for the next sweep (`made`, `late`) loses them (`madeKept`).
   */
  readonly gone: ReadonlySet<string>;
  /**
   * Who had last modified what it found, as `ask` read it: what the run keeps
   * for the next sweep ({@link sweepMarkOf}). Undefined when nobody else than
   * who created it had, and after a sweep that kept its own.
   */
  readonly counted?: ForgeLastModified[];
  /**
   * Once the run's records are deleted: delete what waited for them, what
   * should have gone with them still in the org, then send once more what
   * the org refused; it resolves to whether it deleted anything. Nothing,
   * for a sweep whose first part did not end.
   *
   * @param splitting - As `first` takes it.
   */
  afterRemoval(splitting?: LimitSplitting): Promise<boolean>;
  /** What the sweep did so far: what `first` did, with what `afterRemoval` did once it ran. */
  result(): ForgeSweepResult;
  /**
   * What `result` would say once the sweep and the removal are through, as
   * `ask` read what they find: for a preview, which deletes nothing. What the
   * org would refuse for a reason of its own is not known.
   *
   * @param runGoes - Whether the removal takes the record of the run of that
   *   key (`recordKey`): what hangs from it in cascade goes along, and what it
   *   holds by a lookup the org restricts the delete by can go.
   */
  foreseen(runGoes: (key: string) => boolean): ForgeSweepResult;
}

/**
 * A sweep made in parts, around the run's own records: before them, what
 * neither goes along with them nor waits for them; with them, in cascade,
 * what is under them; after them, what they point at by a lookup the org
 * refuses the delete for. Records modified since the run are kept unless the
 * request includes them; the rest is deleted children before their parents,
 * {@link RECORDS_PER_CALL} at a time, stopped between two calls when asked.
 * What the org refuses is counted with its reasons, and sent once more after
 * the last part. A refused sweep deletes nothing.
 */
export function sweepParts(org: SweepOrg, input: SweepInput, asked: SweepOptions): SweepParts {
  let options = asked;
  const stopped = (): boolean => input.signal?.aborted === true;
  /** The removal's sizes and smaller calls once a part is handed them; the sweep's own before. */
  let splitting = limitSplitting();
  /** Of what it takes, by id, what a record of the run hangs from. */
  const overRunRecords = new Set<string>();
  const wouldTake = Object.assign(new Set<string>(), { overRunRecords });
  /** The date each record it takes had as it was read, by its key. */
  const readAs = new Map<string, number>();
  const dated = (key: string): number | undefined => readAs.get(key);
  /** What someone changed of what it and the removal have yet to delete, before either dates it anew. */
  const ahead = asked.among?.ahead ?? new ChangesAhead();
  const automationMade = Object.assign(new Set<string>(), { overRunRecords, dated, ahead });
  const made = new Set<string>();
  const late = new Set<string>();
  const gone = new Set<string>();
  const read = onceOnly(async () => {
    options = await withGivenBackSpans(org, asked);
    return readSweep(org, input, options.removalSpans);
  });
  asked.among?.join(read);
  const readFrom = Date.now();
  /** When its first part was through, the removal writing from then on. */
  let handedOver: number | undefined;
  // Read before the question and before the removal, the dates told nothing
  // of what someone changed since: each delete reads those of its records.
  const looked = unlessChanged(org, {
    from: readFrom,
    toGo: () =>
      new Map(
        [...taking].map(([name, rows]) => [name, rows.filter(({ id }) => !gone.has(id)).length]),
      ),
    ahead,
    dated,
    describe: (objectApiName) => (found?.ordering ?? org).describe(objectApiName),
    wroteFrom: () => handedOver,
  });
  const sweeps: ObjectSweep[] = [];
  let state: 'new' | 'asked' | 'cancelled' | 'refused' | 'first' | 'done' = 'new';
  let refused: Partial<SweepRefusal> = {};
  /** `ask`'s one call, however often it is asked, and what it found and takes. */
  let asking: Promise<void> | undefined;
  let found: SweepFindings | undefined;
  let taking = new Map<string, SweepRow[]>();
  let base: Omit<ForgeSweepResult, 'status' | 'objects' | keyof SweepRefusal> = {
    unread: [],
    handWork: [],
  };
  /** Of what it takes, by id, the objects of the records that stay under each: kept. */
  const heldUnder = new Map<string, readonly string[]>();
  /** Of those, by id, the ones kept as what hangs from them could not be read. */
  const heldUnread = new Set<string>();
  /** Per object, why what hangs from its records could not be read. */
  const unreadWhy = new Map<string, string>();
  /**
   * By id, what stays though a delete of the sweep could take it along, with
   * its object: what a delete left as someone changed it after the sweep read
   * it; and, once the removal is through, the records of the run that
   * hang from what the sweep takes, those still in the org.
   */
  const staying = new Map<string, string>();
  /** Of these, the ones what they hang from was read for. */
  const readAbove = new Set<string>();
  /** What they hang from, once there is one: it stays with them. */
  let above: KeptAbove | undefined;
  /** How it would end, once `ask` has read it. */
  let wouldEnd: ForgeSweepWouldEnd | undefined;
  /** Whether the sweep keeps the record as changed since the run. */
  const keptAsChanged = (row: SweepRow, { lastWrite = Number.NaN }: SweepFindings): boolean =>
    !options.includeChanged && changedSince(row, lastWrite, options.removalSpans);

  /**
   * Read below what the sweep takes, as a removal reads what goes along with
   * the run's records, children first, so that one kept holds what it hangs
   * from in turn (`sweptHeldCheck`): one a record that stays hangs from is
   * kept, never sent, and holds back the record of the run it hangs from.
   * What it keeps changed since stays, and is not read. Unread, what the
   * sweep took went with what a person had hung under it since: a contact
   * the target's automation made with an account of the run, let go along
   * with the account, took along the campaign member someone added to it.
   */
  const readHeldUnder = async (
    findings: SweepFindings,
    rows: ReadonlyMap<string, readonly SweepRow[]>,
  ): Promise<void> => {
    const taken = new Set<string>();
    const sent = new Map<string, string[]>();
    for (const [objectApiName, all] of rows) {
      const ids = all.filter((row) => !keptAsChanged(row, findings)).map((row) => row.id);
      for (const id of ids) taken.add(id);
      sent.set(objectApiName, ids);
    }
    if (taken.size === 0 || !findings.window) return;
    const created = new Set(input.created.flatMap(({ ids }) => ids.map(recordKey)));
    const describing = findings.ordering ?? org;
    const check = sweptHeldCheck(describing, {
      runStart: findings.window.from,
      runEnd: findings.lastWrite ?? Number.NaN,
      runRecords: { has: (key) => created.has(key) },
      taken,
      ...(findings.leaves ? { leaves: findings.leaves } : {}),
      removalSpans: options.removalSpans,
      includeChanged: options.includeChanged,
      ...(findings.user ? { runUserId: findings.user } : {}),
      ...(findings.changes ? { changes: findings.changes } : {}),
    });
    const order = await removalOrder(
      describing,
      [...rows.keys()].map((objectApiName) => ({ objectApiName })),
    );
    for (const { objectApiName } of order) {
      // A set's items are the reports of the records it names, which its
      // own check reads: not read again as what hangs from it.
      if (objectApiName === DUPLICATE_SET_OBJECT) continue;
      const ids = sent.get(objectApiName) ?? [];
      if (ids.length === 0) continue;
      if (stopped()) return;
      const verdict = await check(objectApiName, ids);
      if (verdict.reason !== undefined) unreadWhy.set(objectApiName, verdict.reason);
      for (const id of ids) {
        if (!verdict.held.has(recordKey(id))) continue;
        taken.delete(id);
        const unread = verdict.unread.has(recordKey(id));
        heldUnder.set(id, unread ? [] : verdict.holders);
        if (unread) heldUnread.add(id);
      }
    }
    // Once what stays below what it takes is known, a set reporting it stays too.
    holdSetsOfWhatStays(findings, rows, taken);
  };

  /**
   * Keep the duplicate record sets one of whose items reports a record found
   * that the sweep does not send — of a class it does not take, changed since,
   * or held by what hangs from it —, never sent: deleted, the set would take
   * that record's report with it. Said kept for the item that stays.
   */
  const holdSetsOfWhatStays = (
    findings: SweepFindings,
    rows: ReadonlyMap<string, readonly SweepRow[]>,
    taken: Set<string>,
  ): void => {
    const reports = findings.reports;
    if (!reports) return;
    const going = new Set(
      [...rows]
        .filter(([objectApiName]) => objectApiName !== DUPLICATE_SET_OBJECT)
        .flatMap(([, all]) =>
          all.filter((row) => taken.has(row.id)).map((row) => recordKey(row.id)),
        ),
    );
    for (const row of rows.get(DUPLICATE_SET_OBJECT) ?? []) {
      if (heldUnder.has(row.id)) continue;
      if ((reports.get(row.id) ?? []).every((key) => going.has(key))) continue;
      taken.delete(row.id);
      heldUnder.set(row.id, ['DuplicateRecordItem']);
    }
  };

  /**
   * Count a record kept for what stays under it: never sent, nor let go along
   * with the run's record it hangs from, which then holds that record.
   */
  const keepForItsHolders = ({ result: counts }: Pick<ObjectSweep, 'result'>, id: string): void => {
    counts.keptDependents = (counts.keptDependents ?? 0) + 1;
    if (heldUnread.has(id)) counts.heldUnread = (counts.heldUnread ?? 0) + 1;
    counts.heldBy = [...new Set([...(counts.heldBy ?? []), ...(heldUnder.get(id) ?? [])])];
  };

  /**
   * Count in `result` a record the sweep keeps, as changed since the run or
   * for what stays under it — never sent then, nor let go along with the
   * run's record it hangs from, which it holds; false for one it sends.
   */
  const countKept = (
    result: ForgeSweepObjectResult,
    row: SweepRow,
    findings: SweepFindings,
  ): boolean => {
    if (keptAsChanged(row, findings)) {
      result.keptChanged++;
      if (row.changedBy === 'someone') {
        result.keptChangedDuring = (result.keptChangedDuring ?? 0) + 1;
      }
      return true;
    }
    if (!heldUnder.has(row.id)) return false;
    keepForItsHolders({ result }, row.id);
    return true;
  };
  /** Count in `result` a record above one of the run that stays, with what of the run hangs from it. */
  const keepAbove = (
    result: ForgeSweepObjectResult,
    id: string,
    runGoes: (key: string) => boolean,
  ): void => {
    const under = new Set(
      (found?.links?.pointers ?? [])
        .filter(({ from, to, cascade }) => cascade && to === recordKey(id) && !runGoes(from))
        .map(({ from }) => from),
    );
    const holders = input.created
      .filter(({ ids }) => ids.some((created) => under.has(recordKey(created))))
      .map(({ objectApiName }) => objectApiName);
    result.keptDependents = (result.keptDependents ?? 0) + 1;
    if (holders.length > 0) {
      result.heldBy = [...new Set([...(result.heldBy ?? []), ...holders])];
    }
  };
  /** How it would end: each record it takes sent, but for those it keeps, and none refused. */
  const endOf = (findings: SweepFindings, left: ForgeSweepLeftClass[]): ForgeSweepWouldEnd => {
    const objects = [...taking].map(([objectApiName, rows]) => {
      const result = notSwept(objectApiName, rows.length);
      result.deleted = rows.filter((row) => !countKept(result, row, findings)).length;
      return result;
    });
    return endOfSweep({
      status: sweepStatus(objects, false, {
        classLeft: askedAndLeft({ left }, options),
        unfinished: readsUnfinished(base),
      }),
      objects,
      ...base,
    });
  };

  /**
   * Keep, of what is still to go, what the records of `staying` hang from:
   * the task someone wrote on while the network was down stayed, then went
   * with the contact of the sweep it hung from, which a later call deleted,
   * and the sweep ended a success. Nothing is read while none was left so.
   */
  const holdWhatTheyHangFrom = async (): Promise<void> => {
    const left = [...staying].filter(([id]) => !readAbove.has(id));
    if (!found || left.length === 0) return;
    const findings = found;
    above ??= new KeptAbove(findings.ordering ?? org);
    for (const objectApiName of new Set(left.map(([, name]) => name))) {
      const ids = left.flatMap(([id, name]) => (name === objectApiName ? [id] : []));
      await above.leave(objectApiName, ids);
      for (const id of ids) readAbove.add(id);
    }
    const taken = new Set<string>();
    const held = new Set(heldUnder.keys());
    for (const [objectApiName, rows] of taking) {
      for (const row of rows) {
        if (held.has(row.id) || staying.has(row.id)) continue;
        if (keptAsChanged(row, findings)) continue;
        const holders = gone.has(row.id) ? undefined : above.holdersOf(row.id);
        if (!holders) {
          taken.add(row.id);
          continue;
        }
        heldUnder.set(row.id, holders);
        if (above.unread === undefined) continue;
        heldUnread.add(row.id);
        unreadWhy.set(objectApiName, above.unread);
      }
    }
    holdSetsOfWhatStays(findings, taking, taken);
    for (const sweep of sweeps) {
      for (const { id } of taking.get(sweep.result.objectApiName) ?? []) {
        if (held.has(id) || !heldUnder.has(id)) continue;
        sweep.refused.delete(id);
        sweep.limited.delete(id);
        sweep.later = sweep.later.filter((later) => later !== id);
        automationMade.delete(id);
        keepForItsHolders(sweep, id);
      }
    }
  };

  /**
   * Count a record found gone at its delete, and apart, one the sweep left to
   * go in cascade with a record of the run: live, a contact role made by hand
   * went with the run's contact the removal deleted, and the sweep said
   * "1 already gone", as if someone else had taken it.
   */
  const goneAlready = (sweep: ObjectSweep, id: string): void => {
    sweep.result.alreadyGone++;
    if (sweep.along.has(id)) sweep.result.withRemoval = (sweep.result.withRemoval ?? 0) + 1;
  };
  const settle = (
    sweep: ObjectSweep,
    batch: readonly string[],
    outcomes: DeleteOutcome[],
  ): void => {
    batch.forEach((id, index) => {
      const outcome = outcomes[index];
      if (outcome.lockResends !== undefined || sweep.lockResent.has(id)) {
        sweep.lockResent.set(id, outcome.kind);
      }
      if (outcome.kind === 'refused' && !outcome.changed) {
        sweep.refused.set(id, outcome.reason);
        if (outcome.limit || outcome.undeletable) sweep.limited.add(id);
        // Whether someone changed it is not known: what it hangs from waits.
        if (outcome.unlooked) staying.set(id, sweep.result.objectApiName);
        return;
      }
      sweep.refused.delete(id);
      sweep.limited.delete(id);
      if (outcome.kind === 'refused') {
        // Kept as what someone had changed when the sweep read it is.
        sweep.result.keptChanged++;
        staying.set(id, sweep.result.objectApiName);
        automationMade.delete(id);
        return;
      }
      gone.add(id);
      if (outcome.kind === 'deleted') sweep.result.deleted++;
      else goneAlready(sweep, id);
    });
  };
  /**
   * Delete `ids` of one object, a call at a time, but those a record that
   * stays hangs from; false when a stop came first. Sent once the run's
   * records are deleted (`after`), what goes is counted so: records that records of the run pointed at (`pointedAt`), or
   * records that hung from one of them and were still there (`under`).
   */
  const send = async (
    sweep: ObjectSweep,
    ids: readonly string[],
    after?: 'pointedAt' | 'under',
  ): Promise<boolean> => {
    let toGo = [...ids];
    while (toGo.length > 0) {
      if (stopped()) return false;
      await holdWhatTheyHangFrom();
      toGo = toGo.filter((id) => !heldUnder.has(id));
      const batch = toGo.splice(0, RECORDS_PER_CALL);
      if (batch.length === 0) break;
      const before = sweep.result.deleted;
      // A call the target's automation refuses for a limit goes again
      // smaller, within the smaller calls the removal allows itself.
      const go = () =>
        deleteSplittingOnLimits(looked, sweep.result.objectApiName, batch, splitting, {
          stopped,
          settle: (sent, outcomes) => settle(sweep, sent, [...outcomes]),
        });
      const cut = await (options.includeChanged ? takingChanged(go) : go());
      if (after && sweep.result.deleted > before) {
        const more = sweep.result.deleted - before;
        sweep.result.afterRemoval = (sweep.result.afterRemoval ?? 0) + more;
        if (after === 'under') {
          sweep.result.afterRemovalUnder = (sweep.result.afterRemovalUnder ?? 0) + more;
        }
      }
      if (cut) return false;
    }
    return true;
  };
  const deleted = (): number => sweeps.reduce((sum, sweep) => sum + sweep.result.deleted, 0);
  /**
   * What it found and kept — made late, tied to nothing — read back once the
   * run's records are gone: one the org no longer holds — what hangs from
   * them went along with them — is said so, not left. Run for real on the trap org, a removal said
   * "left, made late: DuplicateRecordItem: 25" of the duplicate items its
   * contacts had taken with them. Found by a query, each was seen; a read
   * that fails, or a stop, leaves them left. Nothing is deleted from it.
   */
  const settleLeft = async (): Promise<void> => {
    const left = base.left ?? [];
    if (left.length === 0 || !found) return;
    const rows = found.rows;
    const staying: ForgeSweepLeftClass[] = [];
    const goneAlong: NonNullable<ForgeSweepResult['goneAlong']> = [];
    for (const kept of left) {
      const stays: ForgeRemovalLeftCount[] = [];
      const went: ForgeRemovalLeftCount[] = [];
      for (const count of kept.objects) {
        const ids = (rows.get(count.objectApiName) ?? [])
          .filter((row) => row.class === kept.class)
          .map((row) => row.id);
        const seenGone = stopped()
          ? []
          : (
              await takenAlong(
                ids,
                (asked) => readRecordsById(org, count.objectApiName, [], asked),
                () => true,
              )
            ).gone;
        for (const id of seenGone) gone.add(id);
        const away = Math.min(seenGone.length, count.count);
        if (count.count > away) stays.push({ ...count, count: count.count - away });
        if (away > 0) went.push({ objectApiName: count.objectApiName, count: away });
      }
      if (stays.length > 0) staying.push({ ...kept, objects: stays });
      if (went.length > 0) goneAlong.push({ class: kept.class, objects: went });
    }
    if (goneAlong.length === 0) return;
    const rest = { ...base };
    delete rest.left;
    base = { ...rest, ...(staying.length > 0 ? { left: staying } : {}), goneAlong };
  };

  const ask = (): Promise<void> => {
    asking ??= (async () => {
      const reading = await read();
      const findings = await reading.finish(await asked.among?.besides(read));
      found = findings;
      const { listing } = findings;
      base = {
        ...(listing.window ? { window: listing.window } : {}),
        unread: [
          ...listing.unread,
          ...listing.found
            .filter((found) => found.overBound)
            .map((found): ForgeSweepUnread => ({
              objectApiName: found.objectApiName,
              reason:
                `More than ${SWEEP_OBJECT_BOUND} records created by the run's user in the window: ` +
                'the sweep deletes none, as that many are more than the run’s side effects come to.',
              code: 'overBound',
              bound: SWEEP_OBJECT_BOUND,
            })),
        ],
        ...(listing.automationGaps ? { automationGaps: listing.automationGaps } : {}),
        handWork: handWorkCounted(listing.handWork),
        ...(listing.leftInPlace ? { leftInPlace: listing.leftInPlace } : {}),
      };
      // A stop before the run's user was read leaves it untold: the refusal
      // that says so is the stop's doing, and the sweep was cancelled.
      if (findings.stopped) {
        state = 'cancelled';
        return;
      }
      // What it found tied to the run, kept for the next sweep whatever is
      // answered below.
      for (const rows of findings.rows.values()) {
        for (const row of rows) {
          if (row.class === 'made' || row.class === 'madeOver') made.add(row.id);
          else if (row.class === 'late') late.add(row.id);
        }
      }
      if (listing.refusal !== undefined) {
        state = 'refused';
        const { refusal, refusalReasons } = listing;
        refused = { refusal, ...(refusalReasons ? { refusalReasons } : {}) };
        wouldEnd = { status: 'refused' };
        return;
      }
      const untiedTaken = options.sweepUntied === true && listing.untied?.refusal === undefined;
      const lateTaken = options.sweepLate === true && listing.lateRefusal === undefined;
      const taken = (row: SweepRow): boolean =>
        row.class === 'made' ||
        row.class === 'madeOver' ||
        (row.class === 'late' && lateTaken) ||
        (row.class === 'untied' && untiedTaken);
      taking = new Map(
        [...findings.rows]
          .map(([objectApiName, all]) => [objectApiName, all.filter(taken)] as const)
          .filter(([, all]) => all.length > 0),
      );
      for (const [objectApiName, rows] of taking) {
        // A set is read by the date it was made at, not the org's of it.
        if (objectApiName === DUPLICATE_SET_OBJECT) continue;
        for (const { id, modified } of rows) readAs.set(recordKey(id), modified);
      }
      // Read with the rest, before the question: once asked, the sweep reads
      // nothing more before its first delete, but whether someone changed
      // what that delete takes.
      await readHeldUnder(findings, taking);
      if (stopped()) {
        state = 'cancelled';
        return;
      }
      const left = sweepLeftOf(listing, options);
      wouldEnd = endOf(findings, left);
      if (options.approve && taking.size > 0) {
        const answer = await options.approve(listing);
        if (answer !== undefined) {
          state = 'refused';
          refused = typeof answer === 'string' ? { refusal: answer } : sweepRefusalOf(answer);
          return;
        }
      }
      if (left.length > 0) base = { ...base, left };
      const created = new Set(input.created.flatMap(({ ids }) => ids.map(recordKey)));
      const over = overTheRuns(findings.links ?? { candidates: [], pointers: [] }, (key) =>
        created.has(key),
      );
      for (const rows of taking.values()) {
        for (const row of rows) {
          if (keptAsChanged(row, findings) || heldUnder.has(row.id)) continue;
          wouldTake.add(row.id);
          if (over.has(recordKey(row.id))) overRunRecords.add(row.id);
        }
      }
      state = 'asked';
    })();
    return asking;
  };

  const result = (): ForgeSweepResult => {
    if (state === 'refused') {
      return { status: 'refused', refusal: '', ...refused, objects: [], ...base };
    }
    if (state === 'new' || state === 'asked') {
      return { status: 'cancelled', objects: [], ...base };
    }
    const objects = sweeps.map(({ result, refused, lockResent }) => {
      result.refused = refused.size;
      const unread = unreadWhy.get(result.objectApiName);
      result.reasons = emailsSaidOnce([
        ...new Set([
          ...(unread !== undefined && (result.heldUnread ?? 0) > 0 ? [unread] : []),
          ...deleteLimitNotes(result.objectApiName, splitting),
          // Sent again after a wait, a record the org could not lock was
          // said only once it was refused for good.
          ...lockResendNote(lockResent.values()),
          ...refused.values(),
        ]),
      ]).slice(0, REASON_LIMIT);
      return result;
    });
    const waiting = sweeps.some((sweep) => sweep.later.length > 0);
    return {
      status: sweepStatus(objects, state === 'cancelled', {
        waiting,
        classLeft: askedAndLeft(base, options),
        unfinished: readsUnfinished(base),
      }),
      objects,
      ...base,
    };
  };

  return {
    wouldTake,
    automationMade,
    made,
    late,
    gone,
    result,

    get counted() {
      return found?.counted;
    },

    get listing() {
      return found && !found.stopped ? found.listing : undefined;
    },

    get wouldEnd() {
      return wouldEnd;
    },

    get takes() {
      return state === 'asked' ? [...taking.keys()] : [];
    },

    ask,

    async first(given?: LimitSplitting) {
      if (given) splitting = given;
      await ask();
      if (state !== 'asked' || !found) return false;
      const findings = found;
      const rows = taking;
      const order = await removalOrder(
        findings.ordering ?? org,
        [...rows.keys()].map((objectApiName) => ({ objectApiName })),
      );
      const now: Array<[ObjectSweep, string[]]> = [];
      for (const { objectApiName } of order) {
        const all = rows.get(objectApiName) ?? [];
        const sweep: ObjectSweep = {
          result: notSwept(objectApiName, all.length),
          refused: new Map(),
          limited: new Set(),
          later: [],
          along: new Set(),
          lockResent: new Map(),
        };
        sweeps.push(sweep);
        const before: string[] = [];
        for (const row of all) {
          if (countKept(sweep.result, row, findings)) continue;
          if (row.changedBy === 'automation' && !options.includeChanged) {
            sweep.result.redatedByAutomation = redatedAlso(
              sweep.result.redatedByAutomation,
              row.modifiedBy ?? '',
              row.modified > (findings.lastWrite ?? Number.NaN),
            );
          }
          automationMade.add(row.id);
          if (row.turn === 'before') before.push(row.id);
          else sweep.later.push(row.id);
          if (row.turn === 'with') sweep.along.add(row.id);
        }
        now.push([sweep, before]);
      }
      for (const [sweep, ids] of now) {
        if (!(await send(sweep, ids))) {
          state = 'cancelled';
          return deleted() > 0;
        }
      }
      // Before the removal deletes the run's records: what stays holds them.
      await holdWhatTheyHangFrom();
      handedOver = Date.now();
      state = 'first';
      return deleted() > 0;
    },

    async afterRemoval(given?: LimitSplitting) {
      if (given) splitting = given;
      if (state !== 'first') return false;
      const before = deleted();
      // Of the run's records under what the sweep takes, one still there was
      // kept by the removal, or none ran: gone, it is not found, and holds nothing.
      const under = new Set(
        (found?.links?.pointers ?? []).flatMap(({ from, cascade }) => (cascade ? [from] : [])),
      );
      for (const { objectApiName, ids } of under.size > 0 ? input.created : []) {
        for (const id of ids) if (under.has(recordKey(id))) staying.set(id, objectApiName);
      }
      for (const sweep of sweeps) {
        const ids = sweep.later.splice(0);
        // What hung from a record of the run and is still there: the org did
        // not take it along, the record it hung from left in the org. Counted
        // with what waited for the run's records to stop naming it, it was
        // said to have gone "once the records of the run that point at them
        // were gone".
        const under = ids.filter((id) => sweep.along.has(id));
        const pointedAt = ids.filter((id) => !sweep.along.has(id));
        if (!(await send(sweep, pointedAt, 'pointedAt')) || !(await send(sweep, under, 'under'))) {
          state = 'cancelled';
          return deleted() > before;
        }
      }
      // What the org refused goes once more, once the rest has gone: a record
      // refused for one hanging from it may be free by then, as a removal finds.
      if (deleted() > 0) {
        for (const sweep of sweeps) {
          const again = [...sweep.refused.keys()].filter((id) => !sweep.limited.has(id));
          if (!(await send(sweep, again))) {
            state = 'cancelled';
            return deleted() > before;
          }
        }
      }
      // What the org still refused is read back, as the removal reads back
      // its own (`takenAlong`): one it no longer holds went with a record of
      // the run, and is gone. Run for real with Team Selling on, the member
      // the org adds to an opportunity's team was refused before the
      // opportunity, went with it, and the sweep still said it refused one:
      // the removal ended partial with nothing left. The sweep found each of
      // them by a query, so the session saw them; a read that fails leaves
      // them refused. Nothing is decided from it: what it deletes was shown.
      for (const sweep of sweeps) {
        if (stopped()) break;
        const { gone: seen } = await takenAlong(
          [...sweep.refused.keys()],
          (ids) => readRecordsById(org, sweep.result.objectApiName, [], ids),
          () => true,
        );
        for (const id of seen) {
          sweep.refused.delete(id);
          if (sweep.lockResent.has(id)) sweep.lockResent.set(id, 'gone');
          goneAlready(sweep, id);
          gone.add(id);
        }
      }
      await settleLeft();
      state = 'done';
      return deleted() > before;
    },

    foreseen(runGoes) {
      if (state !== 'asked' || !found) return result();
      const findings = found;
      const goes = goneOnceThrough(
        findings.links ?? { candidates: [], pointers: [] },
        new Set([...wouldTake].map(recordKey)),
        runGoes,
      );
      const over = overTheRuns(
        findings.links ?? { candidates: [], pointers: [] },
        (key) => !runGoes(key),
      );
      const left = (rows: readonly SweepRow[]): SweepRow[] =>
        rows.filter(({ id }) => !goes.has(recordKey(id)));
      const objects = [...taking].map(([objectApiName, all]): ForgeSweepObjectResult => {
        const stays = left(all);
        const counts = notSwept(objectApiName, all.length);
        counts.deleted = all.length - stays.length;
        for (const row of stays) {
          if (countKept(counts, row, findings)) continue;
          if (over.has(recordKey(row.id))) keepAbove(counts, row.id, runGoes);
          else counts.refused++;
        }
        return counts;
      });
      const { left: listed, ...rest } = base;
      const leftClasses = (listed ?? []).flatMap((kept) => {
        const stays = kept.objects.flatMap((count) => {
          const rows = (findings.rows.get(count.objectApiName) ?? []).filter(
            (row) => row.class === kept.class,
          );
          const away = rows.length - left(rows).length;
          return count.count > away ? [{ ...count, count: count.count - away }] : [];
        });
        return stays.length > 0 ? [{ ...kept, objects: stays }] : [];
      });
      const foretold = { ...rest, ...(leftClasses.length > 0 ? { left: leftClasses } : {}) };
      return {
        status: sweepStatus(objects, false, {
          classLeft: askedAndLeft(foretold, options),
          unfinished: readsUnfinished(foretold),
        }),
        objects,
        ...foretold,
      };
    },
  };
}

/**
 * Sweep in one go, the run's own records gone already or left as they are:
 * find what is tied to the run, keep what someone changed since the run
 * unless the request includes it, and delete the rest, children before their
 * parents — what waits for one of the run's records last, where it goes only
 * once that record went — {@link RECORDS_PER_CALL} at a time, stopped between two calls when asked. Records the org refuses
 * are counted with its reasons, and sent once more when the rest has gone. A
 * refused sweep deletes nothing.
 */
export async function sweepRunRecords(
  org: SweepOrg,
  input: SweepInput,
  options: SweepOptions,
): Promise<ForgeSweepResult> {
  const parts = sweepParts(org, input, options);
  await parts.first();
  await parts.afterRemoval();
  return parts.result();
}

/**
 * How a sweep ended: nothing it found left in the org is a success; some
 * deleted and some left, partial; none deleted and some left, a failure.
 * Records still waiting for the run's own are left, and so is a class it was
 * asked to take and did not (`askedAndLeft`): a refused --sweep-untied ended
 * a success, exit 0, above the thirty tasks it left, where the help says a
 * sweep that did not take all it was asked to exits 3. Nor is it a success
 * while what an object holds is not known, its read cut (`readsUnfinished`):
 * live, the network lost for six seconds as a sweep read left emails, notes
 * and comments not looked at, and it ended a success, exit 0.
 */
function sweepStatus(
  objects: readonly ForgeSweepObjectResult[],
  cancelled: boolean,
  { waiting = false, classLeft = false, unfinished = false },
): ForgeUndoStatus {
  if (cancelled) return 'cancelled';
  const left =
    waiting ||
    classLeft ||
    objects.some((object) => keptAgainstTheEnd(object) + object.refused > 0);
  if (!left) return unfinished ? 'partial' : 'success';
  return objects.some((object) => object.deleted > 0) ? 'partial' : 'failure';
}

/**
 * Whether a sweep left a class it was asked to take (`sweepLeftOf`): what is
 * tied to nothing, with `--sweep-untied`, or what came late, with
 * `--sweep-late`, while taking it is refused. A class
 * left unasked was no part of what it had to do.
 */
function askedAndLeft(
  result: Pick<ForgeSweepResult, 'left'>,
  options: Pick<SweepOptions, 'sweepLate' | 'sweepUntied'>,
): boolean {
  return (result.left ?? []).some(
    (left) =>
      (left.class === 'late' && options.sweepLate === true) ||
      (left.class === 'untied' && options.sweepUntied === true),
  );
}

/**
 * The sweep as the run it followed keeps it: when it ended, what every sweep
 * of the run deleted, and what the last one kept, had refused and could not
 * read, or that it was stopped before its end. Nothing for a sweep that would
 * not run: it leaves the run as it found it.
 *
 * @param earlier - The mark the sweeps before this one left on the run.
 * @param counted - What it counted of what it found (`SweepParts.counted`),
 *   kept unless a sweep before it counted: that one read all there was.
 */
export function sweepMarkOf(
  result: ForgeSweepResult,
  sweptAt: string,
  earlier?: ForgeSweepMark,
  counted?: ForgeLastModified[],
): ForgeSweepMark | undefined {
  if (result.status === 'refused') return undefined;
  const sum = (count: (object: ForgeSweepObjectResult) => number): number =>
    result.objects.reduce((total, object) => total + count(object), 0);
  const during = sum((object) => object.keptChangedDuring ?? 0);
  const notRead = notReadYet(result).length;
  const lastModified = earlier?.lastModified ?? counted;
  return {
    sweptAt,
    deleted: (earlier?.deleted ?? 0) + sum((object) => object.deleted),
    keptChanged: sum((object) => object.keptChanged),
    ...(during > 0 ? { keptChangedDuring: during } : {}),
    refused: sum((object) => object.refused),
    ...(notRead > 0 ? { notRead } : {}),
    ...(result.status === 'cancelled' ? { stopped: true as const } : {}),
    ...(lastModified ? { lastModified } : {}),
  };
}

/** What a sweep deleted and what the org refused, per object, for the audit trail. */
export function sweepAuditObjects(result: ForgeSweepResult): AuditObjectCounts[] {
  return result.objects
    .filter((object) => object.deleted + object.refused > 0)
    .map((object) => ({
      ...emptyCounts(object.objectApiName),
      deleted: object.deleted,
      failed: object.refused,
    }));
}

/**
 * What a sweep's entry in the audit trail says beside its counts: that it is
 * a sweep, of which run, and its totals. Counts and words only.
 */
export function sweepAuditDetails(
  result: ForgeSweepResult,
  forgeId: string,
): Record<string, string | number | boolean> {
  const sum = (count: (object: ForgeSweepObjectResult) => number): number =>
    result.objects.reduce((total, object) => total + count(object), 0);
  return {
    sweep: true,
    forgeId,
    found: sum((object) => object.found),
    deleted: sum((object) => object.deleted),
    keptChanged: sum((object) => object.keptChanged),
    refused: sum((object) => object.refused),
    handWork: result.handWork.reduce((total, count) => total + count.count, 0),
    ...(result.leftInPlace
      ? { leftInPlace: result.leftInPlace.reduce((total, count) => total + count.count, 0) }
      : {}),
  };
}

/** Records a sweep found, over every object. */
export function sweepFoundCount(listing: Pick<ForgeSweepListing, 'found'>): number {
  return listing.found.reduce((sum, found) => sum + found.count, 0);
}

/** The objects a sweep found records of, by API name. */
export function sweepFoundObjects(listing: Pick<ForgeSweepListing, 'found'>): string[] {
  return listing.found.map((found) => found.objectApiName);
}
