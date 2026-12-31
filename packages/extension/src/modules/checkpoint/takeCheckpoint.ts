/**
 * Taking a checkpoint of an org: what the org is and lets the user do, which
 * objects it holds and what reading them costs, the moment it is of, what was
 * in the recycle bin then, every record of every object as it is read, and
 * what moved while it was read.
 *
 * The order is the one a rewind depends on.
 *
 * - Nothing of the org is read before the guard has said it is no production
 *   org and its user sees and may put back every record — with View All Data
 *   and Modify All Data, or object by object; and no record before the org's
 *   lock is held, the scope is settled and its counts fit the limit and the
 *   requests the org has left today. A refusal names why, and leaves nothing
 *   behind.
 * - Without View All Data and Modify All Data, the scope keeps only the
 *   objects the user is proven to see and put back whole, each with how
 *   (`checkpointAccess.ts`), once described: an object hangs from what its
 *   parents' describes say. One left out is named with why; one asked for by
 *   name refuses the take — unless the take is asked to leave it out, named,
 *   as a checkpoint before a run is — as does a scope of which none is
 *   proven. The file says, of the user, which of the two they had, and of
 *   each object how it was held: a rewind to it reads its user's permissions
 *   again.
 * - T0, the moment the checkpoint is of, is read on the org's clock before the
 *   records are counted. An object counted empty is then one read empty after
 *   T0, as any other object read after it is, and its snapshot is not asked
 *   for: on a Developer Edition org most objects are empty, and reading each
 *   one would cost a request apiece of a day's 15,000.
 * - The recycle bin at T0 is what it holds stamped before T0's second: the
 *   org drops a literal's milliseconds, and `< T` and `>= T` split its bin
 *   exactly. A record deleted after T0 cannot be among them, as its delete
 *   stamped it and a stamp never moves in the bin; one deleted in T0's own
 *   second before it is left out, and reads later as deleted while the
 *   checkpoint was taken: brought back, never lost.
 * - The snapshot reads children first, the order a removal deletes them in: a
 *   row it holds then names only parents that still existed when they were
 *   read after it. It is read by a DataOps handler of its own, bound to the
 *   checkpoint's folder, which holds every row of an object or keeps nothing:
 *   a checkpoint holding part of an object would have its rewind delete the
 *   rest as created since. Its pages are put down compressed as they come,
 *   never plain first. Each object's index is written from its file once
 *   read, and must hold as many rows as the read kept.
 * - A custom setting is held only when the take names it, in either mode, and
 *   the guard then asks for Customize Application too: a rewind sets its rows
 *   back, whoever changed them since. Each is held with its kind, a hierarchy
 *   or a list, which the rewind reads to bring back no row over another of the
 *   same owner or name. The scope offers every custom setting the org lists,
 *   with its kind and rows, to pick from.
 * - The files follow the snapshot, once it is indexed: the links of its
 *   records to files, read through the records, and each file a link names,
 *   read by its id (`checkpointFiles.ts`). A file another user owns is seen
 *   no other way by a user without Query All Files (P-A7).
 * - The replay annex follows them, before T1 (`replay/replayAnnex.ts`): the
 *   org's record types and queues, its standard price book when the catalog
 *   is held, and the users the records name, read from the snapshot. A
 *   checkpoint holds no setup, and its records name these by ids another org
 *   does not have: the annex is what a replay there finds them by once this
 *   org is gone. A part the org will not answer is named, and the take goes
 *   on. The org's data storage, from the day's limits, and its Staging mark
 *   are kept with the org: a replay masks what may be production's records.
 *   Of such an org, the annex keeps how it classifies the fields held, one
 *   Tooling request for ten objects (`replay/replayClassification.ts`).
 * - T1 follows every read. What moved between T0 and T1 after its object was
 *   read is counted, the warning the take ends with: each record is held as it
 *   was read, and a rewind treats what moved since as changed since.
 * - Every request the take sends the org is counted, phase by phase, the
 *   snapshot's own connection's and the SOAP calls among them, and said beside
 *   what the take estimated before it read a record. The org's own count of
 *   its day trails the calls by a minute or two and takes in every call made
 *   to it meanwhile: only the take's count tells which of its reads an
 *   estimate prices short.
 *
 * A take that is stopped or fails keeps nothing: its folder goes, and the
 * records' values with it. One that never ends — its process killed — leaves
 * a checkpoint listed as being taken, which can only be deleted.
 */

import { readdir, rm, stat } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import * as z from 'zod';
import {
  CHECKPOINT_STEP_DATE,
  checkpointBeforeRunSchema,
  checkpointIgnoredFieldsSchema,
  checkpointNameSchema,
  sanitizeSoqlObjectName,
  type CheckpointBeforeRun,
  type CheckpointCustomSettingKind,
  type CheckpointCustomSettings,
  type CheckpointEstimate,
  type CheckpointLeftOutObject,
  type CheckpointObject,
  type CheckpointObjectAccess,
  type CheckpointOrgTier,
  type CheckpointFiles,
  type CheckpointRefusal,
  type CheckpointScopeCustomSetting,
  type CheckpointScopeFiles,
  type CheckpointScopeMode,
  type CheckpointReplayAnnexSummary,
  type CheckpointScopeObject,
  type CheckpointTakePhase,
  type CheckpointTakeRequests,
  type OrgCheckpoint,
  type OrgTypeAndEdition,
} from '@sandforge/shared';
import { DataOpsHandler } from '../../bridge/handlers/DataOpsHandler.js';
import type { HandlerDeps } from '../../bridge/handlers/HandlerTypes.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { getQueryLimits, resolveOrgTier } from '../../core/common/queryLimits.js';
import type { IngestJobReading } from '../../core/engine/ingestJobRead.js';
import { jsforceBulk } from '../../core/engine/jsforceBulk.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import {
  countRequests,
  TOOLING_REQUEST_WEIGHT,
  type TypedTarget,
} from '../../core/precheck/orgKindLive.js';
import { toolingReadOf } from '../../core/precheck/readOrgClassification.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import type { ConfigEntry } from '../../core/storage/ConfigStoreBackend.js';
import { StepCancelledError } from '../automation/StepExecutor.js';
import {
  BackupRecordStore,
  nodeBackupFiles,
  type BackupRecordStoreDeps,
} from '../dataops/BackupRecordStore.js';
import type { ApiBudget } from '../forge/ForgeRunGate.js';
import { orgDateTime } from '../sync/SyncDelta.js';
import { readEncryptedView } from '../sync/encryptedFields.js';
import {
  CheckpointStoreError,
  DEFAULT_KEEP_DAYS,
  binFileOf,
  compressedFieldPrints,
  expiresAtFor,
  makePrivateDir,
  newFolderId,
  type CheckpointFolder,
  type OrgCheckpointStore,
  type OrgLockHolder,
} from './OrgCheckpointStore.js';
import {
  checkpointDescribeSchema,
  objectCapture,
  type CheckpointDescribe,
  type ObjectCapture,
} from './checkpointFields.js';
import { fingerprintOf, type ObjectFingerprint } from './checkpointFingerprint.js';
import { linksCountRead, takeFiles } from './checkpointFiles.js';
import { coverageOf, parentsToDescribe } from './checkpointAccess.js';
import {
  guardCheckpoint,
  type CheckpointGrants,
  type CheckpointGuardConnection,
} from './checkpointGuard.js';
import { compressedSnapshotFiles } from './compressedSnapshotFiles.js';
import {
  FILE_LINK_OBJECT,
  FILE_OBJECT,
  customSettingKindOf,
  globalObjectSchema,
  isCustomSetting,
  resolveScope,
  scopeCandidates,
  withoutRefusedReads,
  type GlobalObject,
  type ScopeLeftOut,
  type ScopeLeftOutReason,
  type ScopedObject,
} from './checkpointScope.js';
import {
  OrgReadStopped,
  QUERIES_PER_COMPOSITE,
  SUBREQUESTS_PER_COMPOSITE,
  compositeConnectionOf,
  compositeReader,
  type CompositeQueryConnection,
  type CompositeReader,
} from './compositeQueries.js';
import {
  binLedgerRead,
  changeReadsFrom,
  countRead,
  countRecords,
  readChanges,
  readStreams,
  soqlInstant,
  spoolReads,
  spooledRows,
  type ObjectChanges,
  type ObjectRead,
} from './orgStreams.js';
import {
  budgetRefusal,
  readBudget,
  snapshotGroupReads,
  takeEstimate,
  type CheckpointBudget,
  type TakenObject,
} from './rewindEstimate.js';
import { SnapshotIndex, snapshotFileOf, writeSnapshotIndex } from './snapshotIndex.js';
import {
  annexCalls,
  hasPersonAccounts,
  holdsCatalog,
  namedUsersOf,
  readReplayAnnexOfOrg,
  userLookupsOf,
  writeReplayAnnex,
  type AnnexAsk,
} from './replay/replayAnnex.js';
import {
  classificationCalls,
  readCheckpointClassification,
  takeReadsClassification,
} from './replay/replayClassification.js';

// ─── Limits and figures ──────────────────────────────────────────────────────

/** The records a take holds at most, all objects together, unless it is given another limit. */
export const DEFAULT_MAX_TOTAL = 500_000;

/**
 * The most rows a snapshot reads of one object: the bound DataOps holds
 * `sandforge.backup.maxRecordsPerObject` to. An object past it, or past the
 * take's own limit, is left out before reading, never read in part. No limit
 * a take is given lifts it: an object past it is held by no checkpoint.
 */
export const OBJECT_ROWS_MAX = 1_000_000;

/** The least that setting takes: a limit under it still reads that many rows of an object. */
const SNAPSHOT_CAP_MIN = 100;

/** What a checkpoint's folder holds while its take checks what moved: removed before it ends. */
const STABILITY_DIR = 'taking';

/** The most characters a left-out object's reason holds in the checkpoint's file. */
const REASON_MAX = 500;

// ─── What the take reads the org through ─────────────────────────────────────

/**
 * What a take reads an org through, beside the connection its snapshot's own
 * handler opens: queries and describes, alone or in composites; the global
 * describe; the org's clock; and the user it reads as.
 */
export interface TakeOrg extends CompositeQueryConnection {
  describeGlobal(): Promise<unknown>;
  /**
   * The objects the org's Tooling API serves, which are metadata: none when
   * it cannot say. Absent, none.
   */
  toolingObjects?(): Promise<string[]>;
  /**
   * The org's Tooling reads, which the take of an org that may hold real data
   * reads its classification of fields through (`replay/replayClassification.ts`).
   * Absent, the take reads none, and a replay reads the other org's.
   */
  tooling?(): ToolingRead;
  /** The org's clock now, as it dates what it writes (SOAP `getServerTimestamp`). */
  serverTime(): Promise<string>;
  /** The id of the user the connection reads as (SOAP `getUserInfo`). */
  userId(): Promise<string>;
  /** How a Bulk API job another run left in the org is read back, before a rewind. */
  ingestJobs?: IngestJobReading;
  /**
   * The requests sent the org so far through this connection and through each
   * one handed to {@link countAlso}, SOAP calls among them: each is one of the
   * org's daily requests. Absent, the take does not say what it sent.
   */
  requestsSent?(): number;
  /**
   * Count among {@link requestsSent} what `connection` sends the org from now
   * on: the connection the snapshot's own handler reads through.
   */
  countAlso?(connection: Connection): void;
}

/**
 * A jsforce connection, as a take reads the org through it. Every request it
 * sends is counted from here on, and those of the connections handed to
 * `countAlso`.
 */
export function takeOrgOf(conn: Connection): TakeOrg {
  const composite = compositeConnectionOf(conn);
  const counts = [countRequests(conn)];
  return {
    get version() {
      return conn.version;
    },
    request: (request) => composite.request(request),
    query: (soql, options) => composite.query(soql, options),
    queryMore: (nextRecordsUrl) => composite.queryMore(nextRecordsUrl),
    describeGlobal: async () => await conn.describeGlobal(),
    toolingObjects: async () => {
      try {
        const answer = await conn.tooling.describeGlobal();
        return answer.sobjects.map((sobject) => sobject.name);
      } catch {
        return [];
      }
    },
    tooling: () => toolingReadOf(conn),
    serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
    userId: async () => (await conn.soap.getUserInfo()).userId,
    get ingestJobs() {
      return jsforceBulk(conn);
    },
    requestsSent: () => counts.reduce((total, count) => total + count(), 0),
    countAlso: (connection) => {
      counts.push(countRequests(connection));
    },
  };
}

// ─── What a take is asked, and what it answers ───────────────────────────────

/** What a take, or its scope alone, is asked. */
export interface TakeRequest {
  /** The org's id in the registry: what the snapshot's own handler connects through. */
  orgId: string;
  /** How the user knows the org: its alias, else its username. */
  orgName: string;
  alias?: string;
  /** The user SandForge connects as. */
  username: string;
  instanceUrl: string;
  /** The org as the registry holds it; undefined when it holds none, which the guard refuses. */
  registered: OrgTypeAndEdition | undefined;
  /** When the scratch org expires, as the registry knows it. */
  scratchExpiresAt?: string;
  mode: CheckpointScopeMode;
  /** The objects picked, in `picked` mode. */
  objects?: readonly string[];
  /** Objects to leave out, in either mode. */
  excluded?: readonly string[];
  /** The custom settings to hold, by name, or `all`, in either mode; none unless given. */
  customSettings?: Readonly<CheckpointCustomSettings>;
  /** What it is called; the date and time of T0 by default. */
  name?: string;
  /**
   * What it is called, without {@link name}: each `{date}` in it put in the
   * place of T0, as a take not given a name is called (`2026-10-22 14:05
   * UTC`). A pipeline's Checkpoint step names each take so, which keeps a
   * nightly step's checkpoints apart.
   */
  nameWithDate?: string;
  /** Days until it expires; 0 keeps it until it is deleted. */
  keepDays?: number;
  /** Fields, `Object.Field`, neither compared nor written back. */
  ignoredFields?: readonly string[];
  /** The records it holds at most, all objects together: {@link DEFAULT_MAX_TOTAL} unless given. */
  maxTotal?: number;
  /**
   * Of picked objects, leave out — named, with why — one asked for by name
   * that a user without View All Data and Modify All Data is not proven to
   * hold whole, rather than refuse the take for it. A checkpoint a run takes
   * before its first write holds what it can of what the run writes and says
   * what it does not: the run's objects are its own, not the person's pick.
   * A take of which no object is proven is refused all the same.
   */
  unprovenLeftOut?: boolean;
  /** The run the take is made before, written into the checkpoint's file ({@link CheckpointBeforeRun}). */
  beforeRun?: CheckpointBeforeRun;
}

/** How far a take is. */
export interface TakeProgress {
  percentage: number;
  /** Objects read so far, of {@link totalObjects}. */
  processedObjects: number;
  totalObjects: number;
  step: string;
}

/** What a take works with. */
export interface TakeDeps {
  org: TakeOrg;
  store: OrgCheckpointStore;
  /** What the snapshot's own DataOps handler is built from: the host's log, its orgs and their credentials. */
  handler: Pick<HandlerDeps, 'log' | 'orgManager' | 'orgRegistry'>;
  /** Stops the take between two reads: nothing is kept. */
  signal?: AbortSignal;
  onProgress?: (progress: TakeProgress) => void;
  /**
   * What else of this machine is writing to the org, said as a refusal names
   * it — a SandForge run of this window, a run file written elsewhere — or
   * nothing. Asked once the org's lock is held, before anything is read.
   */
  runWriting?: (organizationId: string) => Promise<string | undefined> | string | undefined;
  /** This machine's clock: the checkpoint's id and its expiry. */
  now?: () => Date;
  /**
   * The files the snapshot's values are written through, over the
   * checkpoint's folder: compressed as each page comes
   * ({@link compressedSnapshotFiles}) unless another is given — the plain
   * files of a backup, as SandForge 1.69 and earlier wrote a snapshot, which
   * every reader of a checkpoint still reads.
   */
  snapshotFiles?: (dir: string) => BackupRecordStoreDeps;
}

/** The files a take writes its snapshot through when it is given none: compressed. */
function compressedFilesOf(dir: string): BackupRecordStoreDeps {
  return compressedSnapshotFiles(nodeBackupFiles(dir));
}

/** An object the take could not check for what moved while it was read, and why. */
export interface NotChecked {
  objectApiName: string;
  reason: string;
}

/** What is said of such an object: a person may have changed records there as it was read. */
export function movedUntold({ objectApiName, reason }: NotChecked): string {
  return (
    `What changed in ${objectApiName} while the checkpoint was taken could not be told ` +
    `(${reason.replace(/\.$/, '')}): it holds these records as they were read, and a rewind ` +
    'treats what changed there meanwhile as changed since.'
  );
}

/** How a take ended, when it was not stopped and did not fail. */
export type TakeOutcome =
  | {
      taken: true;
      checkpoint: OrgCheckpoint;
      /**
       * Objects whose read of what moved while the take ran failed: the
       * checkpoint holds them whole, and what moved there is not counted.
       */
      notChecked: NotChecked[];
      /**
       * The requests the take sent the org, phase by phase, as its org
       * counted them; absent when the org does not count them.
       */
      requests?: CheckpointTakeRequests;
      /** What the take estimated, phase by phase, before it read a record. */
      estimate: CheckpointEstimate;
    }
  | { taken: false; refusal: CheckpointRefusal };

/** What a take would hold and cost, read from the org's describes and counts: nothing kept. */
export interface TakeScope {
  mode: CheckpointScopeMode;
  objects: CheckpointScopeObject[];
  leftOut: CheckpointLeftOutObject[];
  estimate: CheckpointEstimate;
  /** The refusal a take would meet before reading a record, when it would meet one. */
  refusal?: CheckpointRefusal;
  /** What it would hold of the org's files, and what it could not see of them; absent for a take refused before its scope is read. */
  files?: CheckpointScopeFiles;
  /** Every custom setting the org lists, held or not, to pick from; absent for a take refused before its scope is read. */
  customSettings?: CheckpointScopeCustomSetting[];
}

/** Why a take ended without a checkpoint: it was stopped. Nothing of it is kept. */
export class CheckpointTakeStopped extends Error {
  constructor() {
    super('The checkpoint was stopped before it was taken: nothing of it was kept.');
    this.name = 'CheckpointTakeStopped';
  }
}

// ─── Words ───────────────────────────────────────────────────────────────────

/** What a take did not do, as each refusal ends. */
const NOTHING_READ = 'No record was read.';

/** Why the scope left an object out, as a person reads it. */
const LEFT_OUT_WORDS: Readonly<Record<ScopeLeftOutReason, string>> = {
  excludedByUser: 'Left out as asked.',
  notFound: 'The org has no object of this name.',
  chatter:
    'Chatter posts, comments and feeds are left out: Salesforce brings a post back only with ' +
    'what it was posted on.',
  history: "History is left out: it is the org's own trace of changes.",
  sharing: 'Sharing is left out: the org keeps it itself.',
  changeEvent: 'Change events are left out.',
  unsupportedKind:
    'Left out: neither the recycle bin nor an update reaches this kind of object as it ' +
    'reaches a record.',
  customSetting:
    'Custom settings are left out unless you pick them as custom settings: they are ' +
    'configuration, which a rewind sets back.',
  notCustomSetting: 'Picked as a custom setting: the org has no custom setting of this name.',
  files:
    'Documents of the Documents tab are left out: they are shared content kept in folders, as ' +
    'setup is.',
  heldWithFiles:
    "Held with its file (ContentDocument): Salesforce neither deletes nor brings back a file's " +
    'version on its own, and reads the links of a file through the records they tie it to.',
  setup: "Users, permissions and setup are left out, and so are the org's own logs and jobs.",
  platformCreated:
    'Left out: Salesforce alone creates its records, such as approvals, Einstein insights, ' +
    'Data.com clean info and invoices, and no permission lets a user create one.',
  metadata: "Left out: it is metadata, which a checkpoint doesn't hold.",
  notWritable:
    'Left out: the user SandForge connects as may not create, edit and delete its records.',
  notDescribed: 'Left out: the org would not describe it.',
  noSystemModstamp:
    'Left out: it has no SystemModstamp, so nothing would tell a record changed since.',
  noRecycleBin:
    'Left out: the org deletes its records for good, with no recycle bin, so nothing would ' +
    'tell one deleted since, nor bring it back.',
  unreadable: 'Left out: the org refuses to read it whole.',
  noViewAll:
    'Without View All Data and Modify All Data, an object is held only with View All and ' +
    'Modify All on it, and the user SandForge connects as has neither on this one: a record ' +
    'they cannot see would read as deleted since.',
  noModifyAll:
    'Without View All Data and Modify All Data, an object is held only with View All and ' +
    'Modify All on it, and the user SandForge connects as has View All on this one, not ' +
    'Modify All: a rewind could not put back what others changed.',
  activities:
    'Without View All Data and Modify All Data, tasks and events are left out: Salesforce has ' +
    'no View All for activities, and a private one linked to no record stays out of sight.',
  catalog:
    'Without View All Data and Modify All Data, products and price books are left out: ' +
    'Salesforce has no View All or Modify All for them.',
  filesNotProven:
    'Without View All Data and Modify All Data, files are left out: nothing proves the user ' +
    'sees every file.',
  settingNotProven:
    'Without View All Data and Modify All Data, custom settings are left out: no permission ' +
    'on an object proves the user sees and writes every row.',
  parentNotSeen:
    'Without View All Data and Modify All Data, an object with no permissions of its own is ' +
    'held only when the user has View All and Modify All on every record it hangs from, which ' +
    'is not proven here.',
};

/** An object the scope left out, as the checkpoint's file and the take's answer name it. */
function leftOutOf(out: ScopeLeftOut): CheckpointLeftOutObject {
  const words = LEFT_OUT_WORDS[out.reason];
  const reason = out.detail === undefined ? words : `${words.replace(/\.$/, '')} (${out.detail}).`;
  return {
    objectApiName: out.objectApiName,
    code: out.reason,
    reason: clipped(reason),
    ...(out.detail === undefined ? {} : { detail: clipped(out.detail) }),
  };
}

/**
 * An object left out for its size, as a person reads it. Past the limit the
 * take was given, a higher one holds it, which each surface names in its own
 * words; past {@link OBJECT_ROWS_MAX}, none does, and the reason says so
 * rather than leave a rewind to be trusted with an object it never reads.
 * Exported so it can be tested.
 */
export function pastTheLimit(
  objectApiName: string,
  records: number,
  limit: number,
): CheckpointLeftOutObject {
  return {
    objectApiName,
    code: 'pastTheLimit',
    records,
    limit,
    reason:
      records > OBJECT_ROWS_MAX
        ? `${objectApiName} has ${records} records, more than any checkpoint holds of one ` +
          `object (${OBJECT_ROWS_MAX}): left out of the checkpoint, and a rewind to it does not ` +
          `touch ${objectApiName}. Data Export, in Setup, or a Bulk API query keeps a copy of it.`
        : `${objectApiName} has ${records} records, past the checkpoint's limit of ${limit} for ` +
          'one object: left out of the checkpoint, as part of it would be taken for all of it.',
  };
}

/**
 * The least limit, `from` or more, a take of a scope whose objects hold
 * `records` is not refused at: raised to it, the take keeps every object of
 * as many records or fewer, up to {@link OBJECT_ROWS_MAX}, and their records
 * together are within it. Each limit tried keeps more objects than the one
 * before, so it is tried again with their records until they fit. Past
 * {@link OBJECT_ROWS_MAX}, no limit a take is given holds what it would keep.
 * Exported so it can be tested.
 *
 * @param records - The records of each object of the scope: those the take
 *   keeps, and those its limit left out for their size.
 * @param from - What the limit must reach: the records the take keeps, or an
 *   object's own, for the limit that holds it.
 */
export function holdingLimit(records: readonly number[], from: number): number {
  let limit = from;
  for (;;) {
    const held = records
      .filter((count) => count <= Math.min(limit, OBJECT_ROWS_MAX))
      .reduce((total, count) => total + count, 0);
    if (held <= limit) return limit;
    limit = held;
  }
}

function clipped(text: string): string {
  return text.length <= REASON_MAX ? text : `${text.slice(0, REASON_MAX - 1)}…`;
}

/** The refusal of a take while another one, a rewind or an undo of the org holds its lock. */
export function takeLockedRefusal(orgName: string, holder: OrgLockHolder): CheckpointRefusal {
  const what =
    holder.operation === 'take'
      ? `A checkpoint of ${orgName} is being taken`
      : holder.operation === 'rewind'
        ? `A rewind is writing to ${orgName}`
        : holder.operation === 'undo'
          ? `An undo is writing to ${orgName}`
          : holder.operation === 'empty'
            ? `An emptying of its objects is writing to ${orgName}`
            : `SandForge is deleting checkpoints of ${orgName}`;
  return {
    code: 'RUN_WRITING',
    message: `${what} (process ${holder.pid} on ${holder.host}): take the checkpoint once it has ended. ${NOTHING_READ}`,
  };
}

// ─── Reading the scope ───────────────────────────────────────────────────────

/** The org's answer to a call it refused, in its words; undefined for a call that never reached it. */
function orgRefusal(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const code = (err as { errorCode?: unknown }).errorCode;
  return typeof code === 'string' ? extractErrorMessage(err) : undefined;
}

/** A stop, from whichever read saw it, as the take says it. */
function stopped(err: unknown, signal: AbortSignal | undefined): boolean {
  return (
    err instanceof OrgReadStopped ||
    err instanceof StepCancelledError ||
    err instanceof CheckpointTakeStopped ||
    signal?.aborted === true
  );
}

const globalDescribeSchema = z.object({ sobjects: z.array(globalObjectSchema) }).loose();

/** One object of the scope, described, as the take keeps it. */
interface Described {
  scoped: ScopedObject;
  label: string;
  describe: CheckpointDescribe;
  capture: ObjectCapture;
  /** Its kind, when it is a custom setting the take holds. */
  customSetting?: CheckpointCustomSettingKind;
  /** How its user holds it whole: set once the user's permissions are read against the scope. */
  access?: CheckpointObjectAccess;
}

/** The scope read from the org's describes: what a take would hold, before any count. */
interface DescribedScope {
  /** Objects described, the link of a file among them when the scope holds files. */
  described: number;
  /** Of them, those whose describe was asked again alone. */
  describedAlone: number;
  objects: Described[];
  leftOut: ScopeLeftOut[];
  /** The objects of files a scope of picked objects holds though they were not picked. */
  addedToPicked: string[];
  /**
   * When the scope holds files, the objects whose records a link may tie a
   * file to, in lower case, as the describe of a link names them; absent
   * when it holds none.
   */
  linkable?: ReadonlySet<string>;
  /** Every custom setting the global describe lists, with its label, held or not. */
  settings: Array<{ objectApiName: string; label: string }>;
}

/** Whether `name` names a file's object, whatever its case. */
function isFileObject(name: string): boolean {
  return name.toLowerCase() === FILE_OBJECT.toLowerCase();
}

/**
 * The objects whose records a link may tie a file to, in lower case, from
 * the describe of a link's `LinkedEntityId`; or why it could not tell.
 */
function linkableOf(
  linkObject: string | undefined,
  describes: ReadonlyMap<string, CheckpointDescribe>,
  errors: ReadonlyMap<string, string>,
): { linkable: Set<string> } | { why: string } {
  if (linkObject === undefined) return { why: `the org lists no ${FILE_LINK_OBJECT}` };
  const described = describes.get(linkObject);
  if (described === undefined) return { why: errors.get(linkObject) ?? 'it was not described' };
  const entity = described.fields.find((field) => field.name.toLowerCase() === 'linkedentityid');
  const targets = entity?.referenceTo ?? [];
  if (targets.length === 0) return { why: 'its describe names no record a link ties a file to' };
  return { linkable: new Set(targets.map((name) => name.toLowerCase())) };
}

/**
 * Describe `names`, 25 a composite. One the composite did not answer is asked
 * again alone: the org's refusal leaves it out in its words, and any other
 * failure fails the take — an object a dropped call left out would be one a
 * rewind never puts back, and nothing would say so.
 *
 * @returns The describes, the org's refusals, and how many were asked alone:
 *   a request each beside the composites, which the estimate counts.
 */
async function describeAll(
  org: TakeOrg,
  reader: CompositeReader,
  names: readonly string[],
): Promise<{
  describes: Map<string, CheckpointDescribe>;
  errors: Map<string, string>;
  alone: number;
}> {
  const describes = new Map<string, CheckpointDescribe>();
  const errors = new Map<string, string>();
  let alone = 0;
  const answers = await Promise.allSettled(names.map((name) => reader.describe(name)));
  for (const [at, answer] of answers.entries()) {
    const name = names[at];
    let body: unknown;
    if (answer.status === 'fulfilled' && 'body' in answer.value) {
      body = answer.value.body;
    } else if (answer.status === 'rejected' && answer.reason instanceof OrgReadStopped) {
      throw answer.reason;
    } else {
      alone++;
      try {
        body = await org.request({
          method: 'GET',
          url: `/services/data/v${org.version}/sobjects/${sanitizeSoqlObjectName(name)}/describe`,
        });
      } catch (err: unknown) {
        const refusal = orgRefusal(err);
        if (refusal === undefined) {
          throw new Error(
            `The org did not answer the describe of ${name}: ${extractErrorMessage(err)}`,
          );
        }
        errors.set(name, refusal);
        continue;
      }
    }
    const parsed = checkpointDescribeSchema.safeParse(body);
    if (parsed.success) describes.set(name, parsed.data);
    else errors.set(name, 'its describe does not read as one');
  }
  return { describes, errors, alone };
}

/** The objects a take would hold, described, with the ones left out, from the org's describes. */
async function describeScope(
  org: TakeOrg,
  reader: CompositeReader,
  request: TakeRequest,
): Promise<DescribedScope> {
  const global = globalDescribeSchema.parse(await org.describeGlobal());
  const tooling = (await org.toolingObjects?.()) ?? [];
  const candidates = scopeCandidates(
    global.sobjects,
    {
      mode: request.mode,
      ...(request.objects ? { objects: request.objects } : {}),
      ...(request.excluded ? { excluded: request.excluded } : {}),
      ...(request.customSettings ? { customSettings: request.customSettings } : {}),
    },
    tooling,
  );
  // A scope that holds files describes their links too, beside its objects:
  // the records a link may tie a file to are what the take reads links of.
  const holdsFiles = candidates.candidates.some(isFileObject);
  const linkObject = holdsFiles
    ? global.sobjects.find((object) => object.name.toLowerCase() === FILE_LINK_OBJECT.toLowerCase())
        ?.name
    : undefined;
  const names =
    linkObject === undefined ? candidates.candidates : [...candidates.candidates, linkObject];
  const { describes, errors, alone } = await describeAll(org, reader, names);
  let linkable: ReadonlySet<string> | undefined;
  let linksUnread: string | undefined;
  if (holdsFiles) {
    const links = linkableOf(linkObject, describes, errors);
    if ('linkable' in links) linkable = links.linkable;
    else linksUnread = links.why;
    if (linkObject !== undefined) describes.delete(linkObject);
  }
  let scope = resolveScope(candidates, describes, errors);
  // A file whose links cannot be read is no file a rewind can tell anchored:
  // left out, with why, rather than held without them.
  if (linksUnread !== undefined) {
    const file = scope.objects.find(({ objectApiName }) => isFileObject(objectApiName));
    if (file !== undefined) {
      scope = withoutRefusedReads(
        scope,
        new Map([
          [
            file.objectApiName,
            `its links to records, ${FILE_LINK_OBJECT}, could not be described: ${linksUnread}`,
          ],
        ]),
      );
    }
  }
  const encrypted = await readEncryptedView(async (soql) => (await org.query(soql)).records);
  const view = {
    viewsEncryptedData: encrypted.views,
    ...(encrypted.unread !== undefined ? { encryptedUnread: encrypted.unread } : {}),
  };
  const labels = new Map(
    global.sobjects.map((object: GlobalObject) => [object.name, labelOf(object)]),
  );
  const settings = global.sobjects.filter(isCustomSetting);
  const settingNames = new Set(settings.map((object) => object.name));
  const all = [...describes.values()];
  const objects: Described[] = [];
  for (const scoped of scope.objects) {
    const describe = describes.get(scoped.objectApiName);
    if (!describe) continue;
    objects.push({
      scoped,
      label: labels.get(scoped.objectApiName) ?? scoped.objectApiName,
      describe,
      capture: await objectCapture(describe, all, view),
      ...(settingNames.has(scoped.objectApiName)
        ? { customSetting: customSettingKindOf(describe) }
        : {}),
    });
  }
  return {
    described: names.length,
    describedAlone: alone,
    objects,
    leftOut: scope.leftOut,
    addedToPicked: candidates.addedToPicked,
    ...(linkable !== undefined && objects.some(({ scoped }) => isFileObject(scoped.objectApiName))
      ? { linkable }
      : {}),
    settings: settings.map((object) => ({ objectApiName: object.name, label: labelOf(object) })),
  };
}

function labelOf(object: GlobalObject): string {
  const label: unknown = object.label;
  return typeof label === 'string' && label !== '' ? label : object.name;
}

/**
 * The records of each of `objects`, five counts a composite. A count the
 * composite did not answer is asked again alone: the org's refusal of an
 * unfiltered read leaves the object out in its words, and never fails the
 * take; any other failure does.
 *
 * @returns The counts, the org's refusals, and how many were asked alone: a
 *   request each beside the composites, which the estimate counts.
 */
async function countAll(
  org: TakeOrg,
  reader: CompositeReader,
  objects: readonly Described[],
  signal: AbortSignal | undefined,
): Promise<{ counts: Map<string, number>; refused: Map<string, string>; alone: number }> {
  const answers = await countRecords(
    reader,
    objects.map(({ capture }) => ({
      objectApiName: capture.objectApiName,
      readMode: capture.readMode,
    })),
    signal,
  );
  const counts = new Map<string, number>();
  const refused = new Map<string, string>();
  let alone = 0;
  for (const [at, answer] of answers.entries()) {
    const { objectApiName, readMode } = objects[at].capture;
    if ('count' in answer) {
      counts.set(objectApiName, answer.count);
      continue;
    }
    alone++;
    const read = countRead(objectApiName, readMode);
    try {
      const page = await org.query(read.soql, { scanAll: read.scanAll });
      if (typeof page.totalSize !== 'number') {
        throw new Error('The org gave no count of its records.');
      }
      counts.set(objectApiName, page.totalSize);
    } catch (err: unknown) {
      const refusal = orgRefusal(err);
      if (refusal === undefined) {
        throw new Error(
          `The org did not count the records of ${objectApiName}: ${extractErrorMessage(err)}`,
        );
      }
      refused.set(objectApiName, refusal);
    }
  }
  return { counts, refused, alone };
}

/**
 * What the counts tell of an object beyond its records, for the estimate:
 * its recycle bin at T0, and of one holding records, its records stamped
 * since the change reads' start and its links to files when the take reads
 * them.
 */
type Recount = Pick<TakenObject, 'inBin' | 'stampedSince' | 'links'>;

/** One object a take holds, with what it records of it before reading it. */
interface Planned extends Described {
  records: number;
  /** For each of its column groups after the first, the ids a read of it by id names a statement. */
  otherGroups: number[];
  recount: Recount;
}

/** Whether the take reads the links of `objectApiName`'s records: a record a link may tie a file to. */
function readsLinksOf(objectApiName: string, linkable: ReadonlySet<string> | undefined): boolean {
  return linkable?.has(objectApiName.toLowerCase()) === true && !isFileObject(objectApiName);
}

/**
 * Count, five counts a call, what the take reads of each object beyond its
 * records: its recycle bin at T0, of an object holding no record too; and of
 * one holding records, its records stamped since the change reads' start,
 * live or in the bin, and the links of its records to files when the take
 * reads them. A count the org does not answer prices nothing more, or, for
 * links, their read by the records' ids.
 *
 * The bin of an object holding no record is the take's too: it reads every
 * object's, and keeps each id. Seen on a scratch org whose bin held 64,792
 * contacts and 11,739 products, none of either live: their pages of ids were
 * 37 requests more than estimated, and 2.1 MB of the checkpoint left out of
 * its size. One emptied just before the take moved too, as its last phase
 * reads it: of an object that holds nothing but records in the bin, what was
 * stamped since is counted next, and of no other that holds nothing.
 *
 * @returns Per object, what was counted, and how many calls counted it.
 */
async function recountsOf(
  reader: CompositeReader,
  objects: ReadonlyArray<{ objectApiName: string; records: number }>,
  linkable: ReadonlySet<string> | undefined,
  readFrom: string,
  signal: AbortSignal | undefined,
): Promise<{ calls: number; of: Map<string, Recount> }> {
  type Counted = ObjectRead & { counts: keyof Recount };
  const stampedSince = (object: string): Counted => ({
    objectApiName: object,
    soql: `SELECT COUNT() FROM ${object} WHERE SystemModstamp >= ${changeReadsFrom(readFrom)}`,
    scanAll: true,
    counts: 'stampedSince',
  });
  const reads: Counted[] = [];
  for (const { objectApiName, records } of objects) {
    const object = sanitizeSoqlObjectName(objectApiName);
    reads.push({
      objectApiName: object,
      soql: `SELECT COUNT() FROM ${object} WHERE IsDeleted = true AND SystemModstamp < ${soqlInstant(readFrom)}`,
      scanAll: true,
      counts: 'inBin',
    });
    if (records === 0) continue;
    reads.push(stampedSince(object));
    if (readsLinksOf(object, linkable)) reads.push({ ...linksCountRead(object), counts: 'links' });
  }
  const of = new Map<string, Recount>();
  // Each answers in one row, so three calls go at a time: one after the other,
  // a wide org's page waited on these longest of all.
  const count = async (asked: readonly Counted[]): Promise<number> => {
    const outcomes = await readStreams(reader, asked, () => undefined, signal, { oneRow: true });
    outcomes.forEach((outcome, at) => {
      const { objectApiName, counts } = asked[at];
      const counted = outcome.read ? outcome.totalSize : undefined;
      const recount = of.get(objectApiName) ?? {};
      if (counts === 'links') recount.links = counted ?? null;
      else if (counted !== undefined) recount[counts] = counted;
      of.set(objectApiName, recount);
    });
    return Math.ceil(asked.length / QUERIES_PER_COMPOSITE);
  };
  const calls = await count(reads);
  const emptied = objects
    .filter(({ records }) => records === 0)
    .map(({ objectApiName }) => sanitizeSoqlObjectName(objectApiName))
    .filter((object) => (of.get(object)?.inBin ?? 0) > 0);
  return { calls: calls + (await count(emptied.map(stampedSince))), of };
}

/**
 * What `checkpoint.json` says of an object of the plan: as the take writes
 * it once it ran, and as its estimate counts its bytes before, with the
 * counts and the print it has then.
 */
function entryOf(
  {
    scoped,
    capture,
    customSetting,
    access,
  }: Pick<Planned, 'scoped' | 'capture' | 'customSetting' | 'access'>,
  records: number,
  inBin: number,
  fingerprint: string,
): CheckpointObject {
  return {
    objectApiName: scoped.objectApiName,
    records,
    inBin,
    readOrder: scoped.readOrder,
    readMode: capture.readMode,
    undeletable: capture.undeletable,
    cascadeParents: capture.cascadeParents,
    restrictParents: capture.restrictParents,
    fingerprint,
    fields: capture.fields,
    leftOutFields: capture.leftOutFields,
    ...(customSetting !== undefined ? { customSetting } : {}),
    ...(access !== undefined ? { access } : {}),
  };
}

/** What a take would hold and cost, settled before any record is read. */
interface Plan {
  objects: Planned[];
  leftOut: CheckpointLeftOutObject[];
  estimate: CheckpointEstimate;
  /** The most rows the snapshot reads of one object. */
  objectLimit: number;
  /** Each object's field prints, by object, from its describe: what the take keeps of them. */
  prints: Record<string, ObjectFingerprint>;
  /** {@link DescribedScope.linkable}, when the take holds files. */
  linkable?: ReadonlySet<string>;
  /** The refusal the gates give, when they give one. */
  refusal?: CheckpointRefusal;
}

/**
 * What the replay annex of a take of these objects asks beside the users
 * their records name: the column of person account types of an org that
 * has them, the standard price book of a checkpoint that holds the catalog.
 */
function annexAskOf(objects: readonly Planned[]): AnnexAsk {
  return {
    personAccounts: hasPersonAccounts(objects.map(({ describe }) => describe)),
    catalog: holdsCatalog(objects.map(({ scoped }) => scoped.objectApiName)),
  };
}

/** The rows a page of the snapshot reads, as its handler reads the org's kind. */
function pageRowsOf(registered: OrgTypeAndEdition | undefined): number {
  const developmentTier = registered?.orgType === 'Sandbox' || registered?.orgType === 'Scratch';
  return getQueryLimits(resolveOrgTier(developmentTier)).defaultQueryLimit;
}

/**
 * The scope counted and held to the take's limits: objects the org will not
 * read whole and objects past the limit for one object left out, named; the
 * rest refused past the take's limit or past the requests the org has left
 * today. What the take reads of each object beyond its records is counted
 * from `readFrom`, T0, for the estimate, with what reading its user's
 * permissions object by object sent (`proven`).
 */
async function planOf(
  org: TakeOrg,
  reader: CompositeReader,
  request: TakeRequest,
  scope: DescribedScope,
  budget: ApiBudget,
  readFrom: string,
  signal: AbortSignal | undefined,
  proven: AccessReads = NO_ACCESS_READS,
  classifies = false,
): Promise<Plan> {
  const maxTotal = request.maxTotal ?? DEFAULT_MAX_TOTAL;
  if (!Number.isInteger(maxTotal) || maxTotal < 1) {
    throw new RangeError(`Not a number of records: ${maxTotal}`);
  }
  const objectLimit = Math.min(maxTotal, OBJECT_ROWS_MAX);
  const { counts, refused, alone } = await countAll(org, reader, scope.objects, signal);
  const readable = withoutRefusedReads(
    {
      mode: request.mode,
      objects: scope.objects.map(({ scoped }) => scoped),
      leftOut: scope.leftOut,
      packages: [],
    },
    refused,
  );
  const byName = new Map(scope.objects.map((object) => [object.scoped.objectApiName, object]));
  const leftOut = readable.leftOut.map(leftOutOf);
  const objects: Planned[] = [];
  for (const scoped of readable.objects) {
    const object = byName.get(scoped.objectApiName);
    const records = counts.get(scoped.objectApiName);
    if (object === undefined || records === undefined) continue;
    if (records > objectLimit) {
      leftOut.push(pastTheLimit(scoped.objectApiName, records, objectLimit));
      continue;
    }
    objects.push({
      ...object,
      scoped: { ...scoped, readOrder: objects.length },
      records,
      otherGroups: snapshotGroupReads(
        scoped.objectApiName,
        object.capture.fields,
        object.capture.readMode,
      ),
      recount: {},
    });
  }
  const linkable = objects.some(({ scoped }) => isFileObject(scoped.objectApiName))
    ? scope.linkable
    : undefined;
  const recounts = await recountsOf(
    reader,
    objects.map(({ scoped, records }) => ({ objectApiName: scoped.objectApiName, records })),
    linkable,
    readFrom,
    signal,
  );
  for (const object of objects) {
    object.recount = recounts.of.get(object.scoped.objectApiName) ?? {};
  }
  leftOut.sort((a, b) =>
    a.objectApiName < b.objectApiName ? -1 : a.objectApiName > b.objectApiName ? 1 : 0,
  );
  // Made from the describes already read: the take writes these very prints.
  const prints: Record<string, ObjectFingerprint> = {};
  for (const { scoped, describe } of objects) {
    prints[scoped.objectApiName] = fingerprintOf(describe.fields);
  }
  const cost = withAccessReads(
    proven,
    takeEstimate({
      described: scope.described,
      describedAlone: scope.describedAlone,
      counted: scope.objects.length,
      countedAlone: alone,
      recountCalls: recounts.calls,
      objects: objects.map((object): TakenObject => ({
        records: object.records,
        otherGroups: object.otherGroups,
        ...object.recount,
        // None in the bin yet: the take reads it after the estimate.
        entry: entryOf(object, object.records, 0, prints[object.scoped.objectApiName].digest),
      })),
      pageRows: pageRowsOf(request.registered),
      leftOut,
      printsBytes: (await compressedFieldPrints(prints)).length,
      // The annex, and of an org that may hold real data its classification.
      annexCalls:
        annexCalls(annexAskOf(objects)) +
        (classifies
          ? TOOLING_REQUEST_WEIGHT *
            classificationCalls(
              objects.map(({ scoped }) => scoped.objectApiName),
              annexAskOf(objects).personAccounts,
            )
          : 0),
    }),
  );
  const estimate: CheckpointEstimate = { ...cost, apiRequestsLeft: budget.remaining };
  const plan: Plan = {
    objects,
    leftOut,
    estimate,
    objectLimit,
    prints,
    ...(linkable !== undefined ? { linkable } : {}),
  };
  // Said alike by every surface, a run's checkpoint first among them, which
  // has no limit of its own to raise: "raise the limit" sent the page, which
  // had no field for it, and a run, which has none, looking for one. A
  // surface that takes a limit names it beside this, by the code.
  if (cost.records > maxTotal) {
    // The limit a surface names is one the take, asked again with it, is not
    // refused at: raised to the records it kept, it kept the objects left out
    // for their size too, and was refused again for all of them.
    const scoped = [
      ...objects.map((object) => object.records),
      ...leftOut.flatMap((out) => (out.code === 'pastTheLimit' ? [out.records ?? 0] : [])),
    ];
    return {
      ...plan,
      refusal: {
        code: 'TOO_MANY_RECORDS',
        message:
          `The objects this checkpoint would keep hold ${cost.records} records in ` +
          `${request.orgName}, past its limit of ${maxTotal}: pick fewer objects. ${NOTHING_READ}`,
        holdingLimit: holdingLimit(scoped, cost.records),
      },
    };
  }
  const overBudget = budgetRefusal('take', cost.apiRequests, budget, request.orgName);
  return overBudget === undefined ? plan : { ...plan, refusal: overBudget };
}

/**
 * {@link guardCheckpoint}'s view of the take's org: it reads the answer's
 * records and next pages, nothing else of jsforce's query.
 */
function guardConnectionOf(org: TakeOrg): CheckpointGuardConnection {
  return {
    query: (soql: string) => org.query(soql),
    queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
  } as unknown as CheckpointGuardConnection;
}

/** What reading the user's permissions object by object sent, phase by phase, beyond the take's own reads. */
interface AccessReads {
  /** The guard's reads of the user and their permission rows. */
  guard: number;
  /** The describes of the objects the scope's objects hang from. */
  scope: number;
}

/** What a take of a user with View All Data and Modify All Data sends to read them: nothing more. */
const NO_ACCESS_READS: AccessReads = { guard: 0, scope: 0 };

/** `cost` with what reading the user's permissions object by object sent, in the phases that send it. */
function withAccessReads<T extends Pick<CheckpointEstimate, 'apiRequests' | 'requestsByPhase'>>(
  reads: AccessReads,
  cost: T,
): T {
  if (reads.guard + reads.scope === 0) return cost;
  const byPhase = cost.requestsByPhase;
  return {
    ...cost,
    apiRequests: cost.apiRequests + reads.guard + reads.scope,
    ...(byPhase !== undefined
      ? {
          requestsByPhase: {
            ...byPhase,
            guard: byPhase.guard + reads.guard,
            scope: byPhase.scope + reads.scope,
          },
        }
      : {}),
  };
}

/** The objects a take was asked for by name, in lower case: those picked, and the custom settings named. */
function namedObjectsOf(request: TakeRequest): Set<string> {
  const named = [
    ...(request.mode === 'picked' ? (request.objects ?? []) : []),
    ...(Array.isArray(request.customSettings) ? request.customSettings : []),
  ];
  return new Set(named.map((name) => name.toLowerCase()));
}

/** Names as a sentence reads them: `A`, `A and B`, `A, B and C`. */
function listed(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The scope a take may hold, as its user's permissions prove it, what proving it sent, and the refusal it meets. */
interface HeldWhole {
  scope: DescribedScope;
  reads: AccessReads;
  refusal?: CheckpointRefusal;
}

/**
 * The objects of `scope` the user is proven to see and put back whole, each
 * with how (`checkpointAccess.ts`), the others left out with why. With View
 * All Data and Modify All Data, every object, `org`. Without them, the
 * objects each object hangs from that the scope did not describe are
 * described first, 25 a composite: what a lookup's delete takes along only
 * its parent's describe says. An object asked for by name and not proven
 * refuses the take, naming it: the person asked for it, and it does not go
 * in silence — unless the take is asked to leave it out, named
 * ({@link TakeRequest.unprovenLeftOut}). One the scope holds otherwise is
 * left out, named; and when no object is proven, the take is refused.
 */
async function heldWholeOf(
  org: TakeOrg,
  reader: CompositeReader,
  request: TakeRequest,
  scope: DescribedScope,
  grants: CheckpointGrants,
  signal: AbortSignal | undefined,
): Promise<HeldWhole> {
  if (grants.kind === 'org') {
    return {
      scope: { ...scope, objects: scope.objects.map((object) => ({ ...object, access: 'org' })) },
      reads: NO_ACCESS_READS,
    };
  }
  const names = scope.objects.map(({ scoped }) => scoped.objectApiName);
  const input = {
    grants: grants.objects,
    describes: scope.objects.map(({ describe }) => describe),
    customSettings: scope.objects
      .filter(({ customSetting }) => customSetting !== undefined)
      .map(({ scoped }) => scoped.objectApiName),
  };
  const wanted = parentsToDescribe(names, input);
  let parents: CheckpointDescribe[] = [];
  let described = 0;
  if (wanted.length > 0) {
    try {
      const read = await describeAll(org, reader, wanted);
      parents = [...read.describes.values()];
      described = Math.ceil(wanted.length / SUBREQUESTS_PER_COMPOSITE) + read.alone;
    } catch (err: unknown) {
      // A parent the org did not describe proves nothing: what hangs from
      // it is left out, named, never held on a guess.
      if (stopped(err, signal)) throw err;
    }
  }
  const coverage = coverageOf(names, { ...input, describes: [...input.describes, ...parents] });
  const named = namedObjectsOf(request);
  const objects: Described[] = [];
  const leftOut: ScopeLeftOut[] = [...scope.leftOut];
  const refusedByName: ScopeLeftOut[] = [];
  for (const object of scope.objects) {
    const name = object.scoped.objectApiName;
    const proof = coverage.get(name);
    if (proof !== undefined && 'access' in proof) {
      objects.push({ ...object, access: proof.access });
      continue;
    }
    const out: ScopeLeftOut = {
      objectApiName: name,
      reason: proof?.reason ?? 'noViewAll',
      ...(proof?.detail !== undefined ? { detail: proof.detail } : {}),
    };
    leftOut.push(out);
    if (named.has(name.toLowerCase()) && request.unprovenLeftOut !== true) refusedByName.push(out);
  }
  const kept = new Set(objects.map(({ scoped }) => scoped.objectApiName));
  const held: HeldWhole = {
    scope: {
      ...scope,
      objects,
      leftOut,
      addedToPicked: scope.addedToPicked.filter((name) => kept.has(name)),
    },
    reads: { guard: grants.requests, scope: described },
  };
  if (refusedByName.length > 0) {
    const one = refusedByName.length === 1;
    return {
      ...held,
      refusal: {
        code: 'PERMISSIONS',
        message:
          `${request.username} doesn't have View All Data and Modify All Data, and the ` +
          `checkpoint can't hold ${listed(refusedByName.map((out) => out.objectApiName))}, asked ` +
          'for by name. ' +
          `${refusedByName.map((out) => `${out.objectApiName}: ${leftOutOf(out).reason}`).join(' ')} ` +
          `Leave ${one ? 'it' : 'them'} out, or give the user View All Data and Modify All ` +
          `Data. ${NOTHING_READ}`,
      },
    };
  }
  if (objects.length === 0 && scope.objects.length > 0) {
    return {
      ...held,
      refusal: {
        code: 'PERMISSIONS',
        message:
          `${request.username} doesn't have View All Data and Modify All Data, nor View All ` +
          'and Modify All on any object this checkpoint would hold: without them, a checkpoint ' +
          'holds only the objects its user sees and puts back whole. Give the user View All and ' +
          'Modify All on the objects to hold, or View All Data and Modify All Data. ' +
          NOTHING_READ,
      },
    };
  }
  return held;
}

/** The scope's objects as the take's answer lists them, before anything is read. */
function scopeObjectsOf(plan: Plan): CheckpointScopeObject[] {
  return plan.objects.map(({ scoped, label, capture, records, customSetting, access }) => ({
    objectApiName: scoped.objectApiName,
    label,
    ...(scoped.namespace !== undefined ? { namespace: scoped.namespace } : {}),
    records,
    undeletable: capture.undeletable,
    leftOutFields: capture.leftOutFields,
    ...(customSetting !== undefined ? { customSetting } : {}),
    ...(access !== undefined ? { access } : {}),
  }));
}

/** Whether a take is asked to hold any custom setting: its guard asks for Customize Application. */
function namesCustomSettings(request: Pick<TakeRequest, 'customSettings'>): boolean {
  const named = request.customSettings;
  return named !== undefined && (named === 'all' || named.length > 0);
}

/**
 * Every custom setting the org lists, to pick from, with its kind and rows:
 * those the plan holds as it read them, the others described and counted
 * here, 25 describes and 5 counts a composite. A custom setting the org
 * would not describe or count is offered without what it would not say.
 * Asked by the scope alone: a take reads only those it holds.
 */
async function offeredSettings(
  org: TakeOrg,
  reader: CompositeReader,
  scope: DescribedScope,
  plan: Plan,
  signal: AbortSignal | undefined,
): Promise<CheckpointScopeCustomSetting[]> {
  const held = new Map(plan.objects.map((object) => [object.scoped.objectApiName, object]));
  const others = scope.settings.filter(({ objectApiName }) => !held.has(objectApiName));
  // A describe that never reached the org leaves the offer without kinds,
  // never the scope without an answer: none of these is held.
  let describes = new Map<string, CheckpointDescribe>();
  if (others.length > 0) {
    try {
      ({ describes } = await describeAll(
        org,
        reader,
        others.map(({ objectApiName }) => objectApiName),
      ));
    } catch (err: unknown) {
      if (stopped(err, signal)) throw err;
    }
  }
  const counted = others.filter(({ objectApiName }) => describes.has(objectApiName));
  const answers = await countRecords(
    reader,
    counted.map(({ objectApiName }) => ({ objectApiName, readMode: 'query' as const })),
    signal,
  );
  const records = new Map<string, number>();
  answers.forEach((answer, at) => {
    if ('count' in answer) records.set(counted[at].objectApiName, answer.count);
  });
  return scope.settings.map(({ objectApiName, label }): CheckpointScopeCustomSetting => {
    const planned = held.get(objectApiName);
    if (planned?.customSetting !== undefined) {
      return { objectApiName, label, kind: planned.customSetting, records: planned.records };
    }
    const describe = describes.get(objectApiName);
    const count = records.get(objectApiName);
    return {
      objectApiName,
      label,
      ...(describe !== undefined ? { kind: customSettingKindOf(describe) } : {}),
      ...(count !== undefined ? { records: count } : {}),
    };
  });
}

/** An estimate of nothing: a take refused before its scope was read. */
const NO_ESTIMATE: CheckpointEstimate = {
  records: 0,
  apiRequests: 0,
  apiRequestsLeft: 0,
  seconds: 0,
  bytes: 0,
};

/**
 * What a take of the org would hold and cost, and the refusal it would meet
 * before reading a record, read from its describes and counts: no record is
 * read, nothing is kept. The guard is asked first, and an org it refuses is
 * not read at all.
 */
export async function scopeCheckpoint(deps: TakeDeps, request: TakeRequest): Promise<TakeScope> {
  const empty = { mode: request.mode, objects: [], leftOut: [], estimate: NO_ESTIMATE };
  const guard = await guardCheckpoint(
    guardConnectionOf(deps.org),
    {
      act: 'take',
      orgName: request.orgName,
      registered: request.registered,
      username: request.username,
      customSettings: namesCustomSettings(request),
    },
    { userId: () => deps.org.userId() },
  );
  if (!guard.allowed) return { ...empty, refusal: guard.refusal };
  const holder = deps.store.heldBy(guard.org.id);
  const writing = holder === undefined ? await deps.runWriting?.(guard.org.id) : undefined;
  const reader = compositeReader(deps.org, deps.signal);
  try {
    const budget = await readBudget(deps.org, request.orgName);
    const held = await heldWholeOf(
      deps.org,
      reader,
      request,
      await describeScope(deps.org, reader, request),
      guard.grants,
      deps.signal,
    );
    const { scope } = held;
    // The moment a take begun now would be of: what its reads beyond the
    // records are counted from.
    const readFrom = await deps.org.serverTime();
    const plan = await planOf(
      deps.org,
      reader,
      request,
      scope,
      budget,
      readFrom,
      deps.signal,
      held.reads,
      classifiesOf(deps.org, guard, budget, request),
    );
    const answer: TakeScope = {
      mode: request.mode,
      objects: scopeObjectsOf(plan),
      leftOut: plan.leftOut,
      estimate: plan.estimate,
      files: {
        held: plan.objects.some(({ scoped }) => isFileObject(scoped.objectApiName)),
        queryAllFiles: guard.queryAllFiles,
        addedToPicked: scope.addedToPicked,
      },
      customSettings: await offeredSettings(deps.org, reader, scope, plan, deps.signal),
    };
    const refusal =
      holder !== undefined
        ? takeLockedRefusal(request.orgName, holder)
        : writing !== undefined
          ? { code: 'RUN_WRITING' as const, message: writing }
          : (held.refusal ?? plan.refusal);
    return refusal === undefined ? answer : { ...answer, refusal };
  } catch (err: unknown) {
    if (stopped(err, deps.signal)) throw new CheckpointTakeStopped();
    throw err;
  }
}

// ─── What the take sends ─────────────────────────────────────────────────────

/** The requests a take sends, phase by phase, as its org counts them. */
interface PhaseCount {
  /** Count from now on in `phase`: what was sent since the last phase began is that one's. */
  enter(phase: CheckpointTakePhase): void;
  /** What was sent so far, phase by phase; undefined when the org does not count. */
  requests(): CheckpointTakeRequests | undefined;
}

/** A count of what the take sends `org`, in its first phase, the guard's. */
function phaseCount(org: TakeOrg): PhaseCount {
  const sent = org.requestsSent ? (): number => org.requestsSent?.() ?? 0 : undefined;
  const byPhase: Record<CheckpointTakePhase, number> = {
    guard: 0,
    scope: 0,
    start: 0,
    counts: 0,
    bin: 0,
    snapshot: 0,
    stability: 0,
  };
  let phase: CheckpointTakePhase = 'guard';
  let at = sent?.() ?? 0;
  const settle = (): void => {
    if (!sent) return;
    const now = sent();
    byPhase[phase] += now - at;
    at = now;
  };
  return {
    enter(next) {
      settle();
      phase = next;
    },
    requests() {
      if (!sent) return undefined;
      settle();
      const total = Object.values(byPhase).reduce((sum, requests) => sum + requests, 0);
      return { total, byPhase: { ...byPhase } };
    },
  };
}

// ─── The take ────────────────────────────────────────────────────────────────

/** The org's edition, as `Organization.OrganizationType` gives it: the guard reads it of an org that is not a sandbox only. */
async function editionOf(org: TakeOrg, typed: TypedTarget): Promise<string> {
  if (typed.edition !== undefined) return typed.edition;
  const answer = await org.query('SELECT OrganizationType FROM Organization LIMIT 1');
  const edition = answer.records[0]?.OrganizationType;
  if (typeof edition !== 'string' || edition === '') {
    throw new Error('The org did not say its edition (Organization.OrganizationType).');
  }
  return edition;
}

/** The name of the user an org's flows and processes write as, among its users of that type. */
const AUTOMATED_PROCESS_NAME = 'Automated Process';

/**
 * The org's Automated Process user, whose writes in answer to a rewind are
 * the rewind's own; none when it has none. An org has more than one user of
 * that type: a scratch org and a Developer Edition both have "Automated
 * Process" and "Data.com Clean" (P-B4), and one of them read with `LIMIT 1`
 * and no order was either — whose writes, the cleaning service's, are no
 * answer to a rewind. The one named so is taken; an org that names its one
 * user of the type otherwise has it taken all the same, and one that has
 * several, none so named, has none taken.
 */
async function automatedProcessUserOf(org: TakeOrg): Promise<string | undefined> {
  const answer = await org.query("SELECT Id, Name FROM User WHERE UserType = 'AutomatedProcess'");
  const users = answer.records.filter(
    (user): user is { Id: string; Name?: unknown } => typeof user.Id === 'string',
  );
  const named = users.find((user) => user.Name === AUTOMATED_PROCESS_NAME);
  if (named !== undefined) return named.Id;
  return users.length === 1 ? users[0].Id : undefined;
}

/** A name of T0 as a person reads it, for a checkpoint not given one: `2026-10-22 14:05 UTC`. */
function defaultNameOf(readFrom: string): string {
  const at = new Date(Date.parse(readFrom)).toISOString();
  return `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

/** A name with each `{date}` in it put in the place of T0, as {@link defaultNameOf} says it. */
function nameDated(name: string, readFrom: string): string {
  return name.split(CHECKPOINT_STEP_DATE).join(defaultNameOf(readFrom));
}

/** A stamp as the org gives it, in milliseconds; NaN for anything else. */
function stampMs(value: unknown): number {
  const at = orgDateTime(value);
  return at === null ? Number.NaN : Date.parse(at);
}

/** The key the org knows a record by: its id's first fifteen characters. */
function keyOf(id: unknown): string | undefined {
  return typeof id === 'string' && id.length >= 15 ? id.slice(0, 15) : undefined;
}

/** The ids an object had in the recycle bin at T0, by key, from its bin file. */
async function binKeysOf(folder: CheckpointFolder, objectApiName: string): Promise<Set<string>> {
  const keys = new Set<string>();
  for await (const row of spooledRows(binFileOf(folder, objectApiName))) {
    const key = keyOf(row.Id);
    if (key !== undefined) keys.add(key);
  }
  return keys;
}

/** Counts of what moved while a take read, after its object was read. */
interface Moved {
  changed: number;
  deleted: number;
  created: number;
}

/**
 * What of one object moved between its read and T1, from the reads of what
 * moved since T0: a record the snapshot holds stamped otherwise since is
 * changed; a live record it does not hold appeared after its object was
 * read; a record deleted since that it holds, or that was live at T0 — dated
 * before T0's second, and not in the bin then — was deleted while the take
 * ran. What was made and deleted while it ran leaves nothing to count, and
 * what moved after T1 is a change since the checkpoint, not while it was
 * taken.
 */
async function movedOf(
  folder: CheckpointFolder,
  snapshotId: string,
  objectApiName: string,
  changes: Extract<ObjectChanges, { moved: boolean }>,
  t0s: number,
  t1: number,
): Promise<Moved> {
  const moved: Moved = { changed: 0, deleted: 0, created: 0 };
  if (!changes.live && !changes.deleted) return moved;
  const index = await SnapshotIndex.read(folder, snapshotId, objectApiName);
  if (changes.live) {
    for await (const row of spooledRows(changes.live.file)) {
      const stamp = stampMs(row.SystemModstamp);
      if (!(stamp <= t1)) continue;
      const held = index.stampOf(row.Id);
      if (held === undefined) moved.created++;
      else if (held !== stamp) moved.changed++;
    }
  }
  if (changes.deleted) {
    let bin: Set<string> | undefined;
    for await (const row of spooledRows(changes.deleted.file)) {
      if (!(stampMs(row.SystemModstamp) <= t1)) continue;
      if (index.has(row.Id)) {
        moved.deleted++;
        continue;
      }
      if (!(stampMs(row.CreatedDate) < t0s)) continue;
      bin ??= await binKeysOf(folder, objectApiName);
      const key = keyOf(row.Id);
      if (key !== undefined && !bin.has(key)) moved.deleted++;
    }
  }
  return moved;
}

/** Bytes the files under `dir` take. */
async function bytesUnder(dir: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) bytes += await bytesUnder(path);
    else if (entry.isFile()) bytes += (await stat(path)).size;
  }
  return bytes;
}

/**
 * Bytes a checkpoint's folder takes once `checkpoint` is its file: every
 * other file as it is, its own as the store writes it. Measured before, the
 * folder held the file of the take under way, which lists no object: on an
 * org of 200 objects, a sixth of the checkpoint went uncounted. The count is
 * written into the file it counts, so it is counted with its own digits.
 */
async function bytesKept(folder: CheckpointFolder, checkpoint: OrgCheckpoint): Promise<number> {
  const others = (await bytesUnder(folder.dir)) - (await stat(folder.checkpointFile)).size;
  const fileWith = (bytes: number): number =>
    Buffer.byteLength(`${JSON.stringify({ ...checkpoint, bytes }, null, 2)}\n`, 'utf8');
  let bytes = others + fileWith(others);
  bytes = others + fileWith(bytes);
  return bytes;
}

/**
 * The product's config store, kept in the checkpoint's `snapshots.json`: the
 * snapshot's DataOps metadata, as the command lines keep a store of their
 * own. Its owner's alone to read.
 */
function snapshotsStoreOf(folder: CheckpointFolder): ConfigStore {
  const file = folder.snapshotsFile;
  const store = new ConfigStore({
    getData: () =>
      existsSync(file)
        ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, ConfigEntry>)
        : {},
    setData: (data) =>
      writeFileSync(file, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 }),
  });
  store.initialize();
  return store;
}

/** What the snapshot's metadata says of the org it was read from. */
const snapshotMetaSchema = z.object({ organizationId: z.string().optional() }).loose();

/**
 * A DataOps handler of the checkpoint's own: its snapshot's metadata in the
 * checkpoint's `snapshots.json`, its files in the checkpoint's `backups/`,
 * written through `files`, no entry of its own in the registry nor in Live
 * Operations — the take's are the checkpoint's — and its progress passed on
 * to the take. It reads at most `cap` rows of an object, and the take never
 * asks it for an object past it.
 *
 * Built over the few dependencies a snapshot reads: the log, the org and its
 * credentials, the config store, the setting of the cap, the broker its
 * progress goes through, and message ids.
 */
async function snapshotHandlerOf(
  folder: CheckpointFolder,
  files: BackupRecordStoreDeps,
  deps: TakeDeps,
  cap: number,
  progress: (percentage: number, step: string) => void,
): Promise<{ handler: DataOpsHandler; config: ConfigStore }> {
  const config = snapshotsStoreOf(folder);
  let sent = 0;
  const handlerDeps = {
    log: deps.handler.log,
    orgManager: deps.handler.orgManager,
    orgRegistry: deps.handler.orgRegistry,
    configStore: config,
    broker: {
      postToWebview: (message: { type?: unknown; payload?: unknown }) => {
        if (message.type !== 'operation:progress') return;
        const payload = message.payload as { percentage?: unknown; currentStep?: unknown };
        if (typeof payload.percentage === 'number' && typeof payload.currentStep === 'string') {
          progress(payload.percentage, payload.currentStep);
        }
      },
    },
    services: {
      getSandforgeSetting: <T>(key: string, fallback: T): T =>
        key === 'backup.maxRecordsPerObject' ? (cap as T) : fallback,
    },
    nextId: () => `${folder.checkpointId}-${++sent}`,
  };
  const handler = new DataOpsHandler(handlerDeps as unknown as HandlerDeps);
  handler.setBackupRecordStore(new BackupRecordStore(files));
  await handler.swept();
  return { handler, config };
}

/** Whether two Organization Ids name one org: the 15-character id and its 18-character form alike. */
function sameOrganization(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/**
 * Take a checkpoint of the org: see the module's comment.
 *
 * @returns The checkpoint, kept; or the refusal a guard or a gate gave
 *   before any record was read, with nothing kept.
 * @throws {CheckpointTakeStopped} When the take was stopped: nothing is kept.
 * @throws When it failed: nothing is kept, and the error says why.
 */
export async function takeCheckpoint(deps: TakeDeps, request: TakeRequest): Promise<TakeOutcome> {
  const { org, store, signal } = deps;
  const now = deps.now ?? (() => new Date());
  // What the request names is checked before the org is asked anything.
  const ignoredFields = checkpointIgnoredFieldsSchema.parse([...(request.ignoredFields ?? [])]);
  const named = request.name === undefined ? undefined : checkpointNameSchema.parse(request.name);
  // Checked with any date in its place, before the org is asked anything:
  // every date reads as long.
  const withDate = request.nameWithDate;
  if (withDate !== undefined) checkpointNameSchema.parse(nameDated(withDate, now().toISOString()));
  const settings = request.customSettings === 'all' ? [] : (request.customSettings ?? []);
  for (const objectApiName of [
    ...(request.objects ?? []),
    ...(request.excluded ?? []),
    ...settings,
  ]) {
    sanitizeSoqlObjectName(objectApiName);
  }
  // Checked as the file is read back: one it would not read would leave a
  // checkpoint listed damaged, its take spent.
  const beforeRun =
    request.beforeRun === undefined
      ? undefined
      : checkpointBeforeRunSchema.parse(request.beforeRun);
  const keepDays = request.keepDays ?? DEFAULT_KEEP_DAYS;
  expiresAtFor(now(), keepDays);
  const report = (percentage: number, step: string, processed = 0, total = 0): void =>
    deps.onProgress?.({
      percentage: Math.round(percentage),
      processedObjects: processed,
      totalObjects: total,
      step,
    });

  report(0, `Checking ${request.orgName}`);
  const count = phaseCount(org);
  const guard = await guardCheckpoint(
    guardConnectionOf(org),
    {
      act: 'take',
      orgName: request.orgName,
      registered: request.registered,
      username: request.username,
      customSettings: namesCustomSettings(request),
    },
    { userId: () => org.userId() },
  );
  if (!guard.allowed) return { taken: false, refusal: guard.refusal };
  const organizationId = guard.org.id;
  const checkpointId = newFolderId('ck', now());
  const locked = store.lock(organizationId, 'take', checkpointId);
  if ('busy' in locked) {
    return { taken: false, refusal: takeLockedRefusal(request.orgName, locked.busy) };
  }
  let folder: CheckpointFolder | undefined;
  let taking: OrgCheckpoint | undefined;
  try {
    const writing = await deps.runWriting?.(organizationId);
    if (writing !== undefined) {
      return { taken: false, refusal: { code: 'RUN_WRITING', message: writing } };
    }
    const reader = compositeReader(org, signal);
    const edition = await editionOf(org, guard.org);
    const budget = await readBudget(org, request.orgName);
    report(2, `Reading the objects of ${request.orgName}`);
    count.enter('scope');
    const held = await heldWholeOf(
      org,
      reader,
      request,
      await describeScope(org, reader, request),
      guard.grants,
      signal,
    );
    if (held.refusal !== undefined) return { taken: false, refusal: held.refusal };
    const { scope } = held;
    count.enter('start');
    const userId = await org.userId();
    const automatedProcessUserId = await automatedProcessUserOf(org);
    const readFrom = await org.serverTime();
    report(8, `Counting the records of ${scope.objects.length} objects`);
    count.enter('counts');
    const classifies = classifiesOf(org, guard, budget, request);
    const plan = await planOf(
      org,
      reader,
      request,
      scope,
      budget,
      readFrom,
      signal,
      held.reads,
      classifies,
    );
    if (plan.refusal !== undefined) return { taken: false, refusal: plan.refusal };
    if (plan.objects.length === 0) {
      throw new Error(
        `None of the objects asked for can be kept in a checkpoint of ${request.orgName}: ` +
          `${plan.leftOut.map((out) => `${out.objectApiName}: ${out.reason}`).join(' ') || 'there are none.'}`,
      );
    }
    if (signal?.aborted) throw new CheckpointTakeStopped();

    folder = await store.create(organizationId, checkpointId);
    const snapshotId = `snapshot-${checkpointId}`;
    taking = {
      version: 1,
      checkpointId,
      name:
        named ??
        (withDate !== undefined
          ? checkpointNameSchema.parse(nameDated(withDate, readFrom))
          : defaultNameOf(readFrom)),
      org: {
        organizationId,
        ...(request.alias !== undefined ? { alias: request.alias } : {}),
        username: request.username,
        instanceUrl: request.instanceUrl,
        isSandbox: guard.org.sandbox,
        organizationType: edition,
        tier: guard.tier,
        ...(request.scratchExpiresAt !== undefined
          ? { scratchExpiresAt: request.scratchExpiresAt }
          : {}),
        // Read from the day's limits, no request more: what tells a copy of
        // production's records from a developer's sandbox to a replay.
        ...(budget.dataStorageMaxMB !== undefined
          ? { dataStorageMaxMB: budget.dataStorageMaxMB }
          : {}),
        // Org Manager's mark is of a sandbox alone (`guardTierOf`).
        ...(request.registered?.staging === true && guard.org.sandbox
          ? { staging: true as const }
          : {}),
      },
      takenBy: {
        userId,
        ...(automatedProcessUserId !== undefined ? { automatedProcessUserId } : {}),
        // Both true unless the user's permissions were read object by object.
        viewAllData: guard.grants.kind === 'org' || guard.grants.viewAllData,
        modifyAllData: guard.grants.kind === 'org' || guard.grants.modifyAllData,
        queryAllFiles: guard.queryAllFiles,
      },
      readFrom,
      takenAt: readFrom,
      scope: { mode: request.mode, leftOut: plan.leftOut },
      objects: [],
      ignoredFields,
      snapshotId,
      movedWhileTaken: { changed: 0, deleted: 0, created: 0 },
      bytes: 0,
      expiresAt: expiresAtFor(now(), keepDays),
      status: 'taking',
      takenOn: { host: hostname(), pid: process.pid },
      ...(beforeRun !== undefined ? { beforeRun } : {}),
    };
    await store.write(taking);

    report(12, 'Reading the recycle bin as it was at the checkpoint');
    count.enter('bin');
    const bin = await spoolReads(
      reader,
      plan.objects.map(({ scoped }) => ({
        ...binLedgerRead(scoped.objectApiName, readFrom),
        file: binFileOf(folder as CheckpointFolder, scoped.objectApiName),
      })),
      signal,
    );
    const inBin = new Map<string, number>();
    for (const outcome of bin) {
      if (!outcome.read) {
        throw new Error(
          `The recycle bin of ${outcome.objectApiName} could not be read whole: ${outcome.reason}`,
        );
      }
      inBin.set(outcome.objectApiName, outcome.rows);
    }

    count.enter('snapshot');
    const { records, files } = await snapshotOf(
      folder,
      snapshotId,
      plan,
      request,
      deps,
      organizationId,
      reader,
      report,
    );
    report(88, `Reading the record types, users and queues ${request.orgName} names`);
    const replayAnnex = await replayAnnexOf(
      folder,
      snapshotId,
      plan,
      reader,
      organizationId,
      signal,
      classifies ? org.tooling?.() : undefined,
    );

    report(89, 'Reading the time on the org');
    count.enter('stability');
    const takenAt = await org.serverTime();
    report(90, `Checking what changed in ${request.orgName} while it was read`);
    const { movedWhileTaken, notChecked } = await stabilityOf(
      folder,
      snapshotId,
      plan,
      reader,
      readFrom,
      takenAt,
      signal,
    );

    const { prints } = plan;
    await store.writeFingerprints(folder, prints);
    const objects: CheckpointObject[] = plan.objects.map((object) => {
      const name = object.scoped.objectApiName;
      return entryOf(object, records.get(name) ?? 0, inBin.get(name) ?? 0, prints[name].digest);
    });
    if (signal?.aborted) throw new CheckpointTakeStopped();
    const ready: OrgCheckpoint = {
      ...taking,
      takenAt,
      objects,
      movedWhileTaken,
      bytes: 0,
      expiresAt: expiresAtFor(now(), keepDays),
      status: 'ready',
      ...(files !== undefined ? { files } : {}),
      replayAnnex,
    };
    const checkpoint: OrgCheckpoint = { ...ready, bytes: await bytesKept(folder, ready) };
    await store.write(checkpoint);
    report(100, `Checkpoint '${checkpoint.name}' taken`, objects.length, objects.length);
    const requests = count.requests();
    return {
      taken: true,
      checkpoint,
      notChecked,
      ...(requests !== undefined ? { requests } : {}),
      estimate: plan.estimate,
    };
  } catch (err: unknown) {
    if (folder !== undefined) await discard(store, folder, taking, deps);
    if (stopped(err, signal)) throw new CheckpointTakeStopped();
    throw err;
  } finally {
    locked.lock.release();
  }
}

/**
 * Read every object of the plan that holds records into the snapshot,
 * children first, then index each object's file: one row per record, as many
 * as the read kept, or the take fails. An object counted empty is held as one
 * read empty: an empty file and an empty index. The files are written
 * through the take's snapshot files, compressed unless it was given others.
 * Then, when the plan holds files, their links to the records read and the
 * files they name (`takeFiles`).
 *
 * @returns The rows the snapshot holds of each object, and what the
 *   checkpoint holds of the files when it holds them.
 */
async function snapshotOf(
  folder: CheckpointFolder,
  snapshotId: string,
  plan: Plan,
  request: TakeRequest,
  deps: TakeDeps,
  organizationId: string,
  reader: CompositeReader,
  report: (percentage: number, step: string, processed?: number, total?: number) => void,
): Promise<{ records: Map<string, number>; files?: CheckpointFiles }> {
  const read = plan.objects.filter((object) => object.records > 0);
  const kept = new Map<string, number>();
  const files = (deps.snapshotFiles ?? compressedFilesOf)(folder.dir);
  if (read.length > 0) {
    const cap = Math.max(SNAPSHOT_CAP_MIN, plan.objectLimit);
    const { handler, config } = await snapshotHandlerOf(
      folder,
      files,
      deps,
      cap,
      (percentage, step) => report(15 + percentage * 0.65, step),
    );
    const taken = await handler.backupForPipeline(
      {
        operationId: snapshotId,
        orgId: request.orgId,
        objects: read.map(({ scoped }) => scoped.objectApiName),
        fields: new Map(read.map(({ scoped, capture }) => [scoped.objectApiName, capture.fields])),
        scanAll: read
          .filter(({ capture }) => capture.readMode === 'scanAllLive')
          .map(({ scoped }) => scoped.objectApiName),
        origin: 'checkpoint',
        failWhenTruncated: true,
        // The snapshot reads through a connection of its own: what it sends
        // is counted with the take's.
        onConnection: (connection) => deps.org.countAlso?.(connection),
      },
      deps.signal,
    );
    // The handler connects through the registry, the take through its own
    // connection: an alias pointed at another org between the two would
    // have the checkpoint of one org hold the records of another.
    const meta = snapshotMetaSchema.safeParse(config.get<unknown>(`backup:${snapshotId}`));
    const readFromOrg = meta.success ? meta.data.organizationId : undefined;
    if (readFromOrg === undefined || !sameOrganization(readFromOrg, organizationId)) {
      throw new Error(
        `The snapshot was read from ${readFromOrg === undefined ? 'an org that did not say which it is' : `another org (${readFromOrg})`}, ` +
          `not from ${request.orgName}: it is not kept.`,
      );
    }
    for (const object of taken.objects) kept.set(object.objectApiName, object.recordCount);
  }
  report(82, 'Indexing the snapshot', 0, plan.objects.length);
  for (const [at, { scoped }] of plan.objects.entries()) {
    const name = scoped.objectApiName;
    const rows = kept.get(name) ?? 0;
    if (!kept.has(name)) {
      await makePrivateDir(join(folder.dir, 'backups'));
      await files.writeFile(snapshotFileOf(folder, snapshotId, name), '');
      kept.set(name, 0);
    }
    const index = await writeSnapshotIndex(folder, snapshotId, name);
    if (index.rows !== rows) {
      throw new CheckpointStoreError(
        'damaged',
        `The snapshot of ${name} holds ${index.rows} records where its read kept ${rows}: it is not kept.`,
      );
    }
    report(
      82 + (6 * (at + 1)) / plan.objects.length,
      `Indexed ${name}`,
      at + 1,
      plan.objects.length,
    );
  }
  const file = plan.objects.find(({ scoped }) => isFileObject(scoped.objectApiName));
  if (file === undefined || plan.linkable === undefined) return { records: kept };
  report(88, 'Reading the links of files to the records read');
  const held = await takeFiles({
    reader,
    folder,
    snapshotId,
    linked: plan.objects
      .map(({ scoped }) => scoped.objectApiName)
      .filter((name) => (kept.get(name) ?? 0) > 0 && readsLinksOf(name, plan.linkable)),
    documentsInSnapshot: (kept.get(file.scoped.objectApiName) ?? 0) > 0,
    ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
  });
  return { records: kept, files: held };
}

/**
 * The replay annex of the take, read once its snapshot is indexed and before
 * T1, then written into the checkpoint's folder (`replay/replayAnnex.ts`):
 * the users its records name by a lookup a replay sets, read from the
 * snapshot, then the org's record types, queues and standard price book with
 * those users, five statements a call. A part the org will not answer is
 * named in it, and the take goes on: the checkpoint rewinds its org as
 * ever, and a replay gives that part the other org's defaults. Of an org
 * that may hold real data, the annex keeps how it classifies the fields the
 * checkpoint holds too (`classify`), which a replay masks by once the org
 * is gone.
 *
 * @returns What `checkpoint.json` counts of it.
 */
async function replayAnnexOf(
  folder: CheckpointFolder,
  snapshotId: string,
  plan: Plan,
  reader: CompositeReader,
  organizationId: string,
  signal: AbortSignal | undefined,
  classify: ToolingRead | undefined,
): Promise<CheckpointReplayAnnexSummary> {
  const users = await namedUsersOf(
    folder,
    snapshotId,
    plan.objects.map(({ scoped, describe, capture }) => ({
      objectApiName: scoped.objectApiName,
      userLookups: userLookupsOf(describe, capture.fields),
    })),
  );
  const annex = await readReplayAnnexOfOrg({
    reader,
    organizationId,
    users,
    ...annexAskOf(plan.objects),
    ...(signal !== undefined ? { signal } : {}),
  });
  if (classify === undefined) return writeReplayAnnex(folder, annex);
  const { classification } = await readCheckpointClassification(
    classify,
    plan.objects.map(({ scoped, capture }) => ({
      objectApiName: scoped.objectApiName,
      fields: capture.fields,
    })),
  );
  return writeReplayAnnex(folder, { ...annex, classification });
}

/**
 * Whether the take reads how the org classifies the fields it keeps: of an
 * org that may hold real data, whose checkpoint replays masked only, and
 * whose Tooling API it can read. Told before the take, by what its estimate
 * counts too.
 */
function classifiesOf(
  org: TakeOrg,
  guard: { tier: CheckpointOrgTier; org: { sandbox: boolean } },
  budget: Pick<CheckpointBudget, 'dataStorageMaxMB'>,
  request: TakeRequest,
): boolean {
  return (
    org.tooling !== undefined &&
    takeReadsClassification({
      tier: guard.tier,
      ...(budget.dataStorageMaxMB !== undefined
        ? { dataStorageMaxMB: budget.dataStorageMaxMB }
        : {}),
      ...(request.registered?.staging === true && guard.org.sandbox
        ? { staging: true as const }
        : {}),
    })
  );
}

/**
 * What moved in each object of the plan between its read and T1, read once
 * T1 is: the newest stamp of each object, then what moved since T0 in those
 * that did. An object whose read failed is named, not counted: the
 * checkpoint holds it whole all the same.
 */
async function stabilityOf(
  folder: CheckpointFolder,
  snapshotId: string,
  plan: Plan,
  reader: CompositeReader,
  readFrom: string,
  takenAt: string,
  signal: AbortSignal | undefined,
): Promise<{ movedWhileTaken: Moved; notChecked: NotChecked[] }> {
  const dir = join(folder.dir, STABILITY_DIR);
  const movedWhileTaken: Moved = { changed: 0, deleted: 0, created: 0 };
  const notChecked: NotChecked[] = [];
  try {
    const changes = await readChanges(
      reader,
      plan.objects.map(({ capture }) => ({
        objectApiName: capture.objectApiName,
        readMode: capture.readMode,
        held: false,
      })),
      readFrom,
      dir,
      signal,
    );
    const t0s = Date.parse(soqlInstant(readFrom));
    const t1 = Date.parse(takenAt);
    for (const change of changes) {
      if ('unread' in change) {
        notChecked.push({ objectApiName: change.objectApiName, reason: change.unread });
        continue;
      }
      if (!change.moved) continue;
      const moved = await movedOf(folder, snapshotId, change.objectApiName, change, t0s, t1);
      movedWhileTaken.changed += moved.changed;
      movedWhileTaken.deleted += moved.deleted;
      movedWhileTaken.created += moved.created;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { movedWhileTaken, notChecked };
}

/**
 * Keep nothing of a take that did not end: its checkpoint marked failed —
 * never used, should its folder outlive what follows — then its folder
 * removed, the records' values with it.
 */
async function discard(
  store: OrgCheckpointStore,
  folder: CheckpointFolder,
  taking: OrgCheckpoint | undefined,
  deps: TakeDeps,
): Promise<void> {
  try {
    if (taking !== undefined) await store.write({ ...taking, status: 'failed' });
  } catch (err: unknown) {
    deps.handler.log(
      `[WARN] checkpoint ${folder.checkpointId}: not marked failed: ${extractErrorMessage(err)}`,
    );
  }
  try {
    await rm(folder.dir, { recursive: true, force: true });
  } catch (err: unknown) {
    deps.handler.log(
      `[WARN] checkpoint ${folder.checkpointId}: what its take wrote was not deleted: ${extractErrorMessage(err)}`,
    );
  }
}
