/**
 * What an Autopilot run is held to before it writes: the records its plan
 * counts, against `sandforge.safety.confirmAboveRecords`, the data storage
 * the target has left, the daily emails its flows would send for them and
 * whether the target delivers them — Forge's write gate (`ForgeRunGate`), on
 * the plan.
 *
 * Autopilot consulted the Production Guard and nothing else. Run for real
 * with plan only, a plan of 2.6 million records for a target with 22 MB of
 * data storage left would have gone straight to "executing… (REAL)": nothing
 * looked at either figure, where a Forge clone is asked about past the
 * setting and refused past the storage.
 *
 * Kept apart from the executor, so the bridge and the command line read it
 * without loading it.
 */

import type {
  EarlierCopies,
  EarlierRunsUnread,
  AutopilotFitReport,
  CheckpointRefusal,
  ExecutionPlan,
  ForgeEmailLimit,
  ForgeTargetAutomation,
  RunCheckpointEstimate,
  RunCheckpointTaken,
} from '@sandforge/shared';
import type { BeforeRunTake } from '../checkpoint/beforeRunCheckpoint.js';
import type { RUN_CANCELLED } from '../forge/forgeAudit.js';
import type {
  RunConfirmationAnswer,
  SafetyTier,
  WriteConfirmation,
} from '../../core/precheck/ProductionGuard.js';
import { largeVolumeThreshold } from '../../core/precheck/ProductionGuard.js';
import {
  apiBudgetCheckOf,
  apiBudgetRefusal,
  checkpointPartOf,
  checkpointScopeStop,
  confirmationApiOf,
  confirmationStorageOf,
  countedTargetEmails,
  deliverabilityPartOf,
  overEmailOf,
  runRequestsEstimate,
  type RunRequestParts,
  storageCheckOf,
  sourceApiBudgetRefusal,
  storageRefusal,
  takeCheckpointFirst,
  writePlanOf,
  type ApiBudget,
  type ApiBudgetCheck,
  type DataStorage,
  type EmailCheck,
  type EmailLimit,
  type StorageCheck,
  type CHECKPOINT_REFUSED,
  type TargetEmails,
  type WritePlan,
  EMAILS_NOT_ACCEPTED,
} from '../forge/ForgeRunGate.js';
import { runEmailsSaidOf, type RunEmailsSaid } from '../forge/runEmailsSaid.js';
import { splitAllowanceAnswerOf } from '../../core/common/governorLimit.js';
import {
  ACCOUNT_CONTACT_RELATION,
  EMAIL_MESSAGE,
  FLAGS_THE_PLATFORM_LEAVES,
  STATUS_LIFECYCLES,
  TASK,
} from '../../core/common/platformRecords.js';
import { EMAIL_RELATION } from '../../core/common/emailRelations.js';
import { emailTaskRequestsOfThePlan } from '../forge/emailTasksAtTheGate.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../../core/engine/lockedRows.js';
import { IDENTITY_REQUESTS } from '../../core/precheck/orgKindLive.js';
import { IDS_PER_READ } from './SchemaScanner.js';
import type { RunEmails } from '../forge/targetDeliverability.js';

/**
 * The codes a run's write gate stops it with on the error channel, each
 * worded by the page in the interface language: Forge's gate codes, under
 * Autopilot's name so neither page reads the other's.
 */
export const AUTOPILOT_GATE_CODES = {
  STORAGE_EXCEEDED: 'AUTOPILOT_STORAGE_EXCEEDED',
  // One code for every module's run past the target's daily API requests.
  API_BUDGET_EXCEEDED: 'API_BUDGET_EXCEEDED',
  WRITE_DECLINED: 'AUTOPILOT_WRITE_DECLINED',
  CONFIRMATION_UNAVAILABLE: 'AUTOPILOT_CONFIRMATION_UNAVAILABLE',
  // One code for every module's run refused for the checkpoint it takes first.
  CHECKPOINT_REFUSED: 'CHECKPOINT_REFUSED',
  // The run's Stop while it took the checkpoint first: a cancel, nothing written.
  RUN_CANCELLED: 'RUN_CANCELLED',
  // A lease that did not hold what it was to keep quiet left running a sender
  // of emails its question did not ask about: nothing written.
  EMAILS_NOT_ACCEPTED,
} as const;

/**
 * The codes of a fit that could not be made, each worded by the page in the
 * interface language: the plan under review stays as it was.
 */
export const AUTOPILOT_FIT_CODES = {
  /** No plan to fit: the window was reloaded since it was made. */
  NO_PLAN: 'AUTOPILOT_NO_PLAN',
  /** The target would not say what it has left of its storage. */
  STORAGE_UNREAD: 'AUTOPILOT_FIT_STORAGE_UNREAD',
  /** The source refused a read of the records to choose from. */
  READ_REFUSED: 'AUTOPILOT_FIT_READ_REFUSED',
  /** The plan changed, or a run started, while the fit read. */
  STALE: 'AUTOPILOT_FIT_STALE',
} as const;

/**
 * What a plan writes, of which of its records it writes again, and what it
 * reads of its source beside and does not write.
 */
export interface AutopilotWritePlan extends WritePlan {
  /**
   * Per object, the rows the run leaves out (`rowsLeftOutOfThePlan`): in none
   * of the counts, read all the same. Absent when there are none.
   */
  notWritten?: ReadonlyMap<string, number>;
  /**
   * The updates of its own records once they are in, at most: of a cycle of
   * lookups, those that waited; of orders and contracts, their status; of who
   * an event invites, the invitation. Absent when there are none.
   */
  updatedAfter?: ReadonlyArray<{ rows: number }>;
}

/**
 * The records a plan writes, per object, and the data storage they take: the
 * plan's counts, as a run of whole tables counts before it reads anything,
 * sized as Forge sizes them (`countedStorageBytes`) — a person account at
 * 4 KB, being an account and a contact, and its contact at nothing of its
 * own, the platform writing it with the account.
 *
 * Every record went at 2 KB: a plan of person accounts said half the storage
 * they take.
 *
 * @param plan - The plan, whose waves name the objects it writes.
 * @param recordCounts - The records of each, as the scan counted them.
 * @param personAccounts - Of the accounts and contacts, how many are person
 *   accounts or their contacts, as the scan counted them.
 * @param notWritten - Per object, how many of them the run does not write
 *   (`rowsNotWritten`).
 */
export function autopilotWritePlan(
  plan: Pick<ExecutionPlan, 'waves'> & Partial<Pick<ExecutionPlan, 'cycleResolutions'>>,
  recordCounts: ReadonlyMap<string, number>,
  personAccounts: ReadonlyMap<string, number> = new Map(),
  notWritten: ReadonlyMap<string, number> = new Map(),
): AutopilotWritePlan {
  const inACycle = new Set<string>(plan.cycleResolutions?.flatMap(({ objects }) => objects));
  const written = writePlanOf(
    plan.waves
      .flatMap((wave) => wave.objects)
      .map((objectApiName) => {
        const persons = personAccounts.get(objectApiName);
        return {
          objectApiName,
          rows: [],
          counted: {
            rows: (recordCounts.get(objectApiName) ?? 0) - (notWritten.get(objectApiName) ?? 0),
            ...(persons !== undefined ? { personAccounts: persons } : {}),
          },
        };
      }),
  );
  const updatedAfter = written.objects.flatMap(({ objectApiName, rows }) =>
    [
      inACycle.has(objectApiName),
      Object.hasOwn(STATUS_LIFECYCLES, objectApiName),
      Object.hasOwn(FLAGS_THE_PLATFORM_LEAVES, objectApiName),
    ].flatMap((updated) => (updated && rows > 0 ? [{ rows }] : [])),
  );
  return {
    ...written,
    ...(updatedAfter.length > 0 ? { updatedAfter } : {}),
    ...(notWritten.size > 0 ? { notWritten } : {}),
  };
}

/** The objects a plan writes, each once, in the order of its waves. */
export function objectsThePlanWrites(plan: Pick<ExecutionPlan, 'waves'>): string[] {
  return [...new Set(plan.waves.flatMap((wave) => wave.objects.map(String)))];
}

/** The emails a plan makes the target send, per daily limit, or why they could not be said. */
export type AutopilotEmails = TargetEmails;

/**
 * The emails the target's automation sends as a plan inserts its records,
 * against the daily limits the target has left: Forge's email check, on the
 * plan's counts (`countedTargetEmails`). What runs on the objects the plan
 * writes is read as Forge reads it, through the target automation reader,
 * and the limits only when something sends.
 *
 * Autopilot read none of the target's automation: a plan of contacts into a
 * Developer Edition, whose contact flow sends two emails a record, would have
 * taken it past its fifteen single emails a day, and every contact past them
 * would have been refused by its flow (`CANNOT_EXECUTE_FLOW_TRIGGER`), with
 * nothing said before the run.
 *
 * @param input.readAutomation - What the target runs on the given objects.
 * @param input.readLimits - The target's daily email limits, as `/limits` say them.
 */
export async function autopilotEmails(input: {
  plan: WritePlan;
  objects: readonly string[];
  readAutomation: (objects: readonly string[]) => Promise<ForgeTargetAutomation>;
  readLimits: () => Promise<Partial<Record<ForgeEmailLimit, EmailLimit>>>;
}): Promise<AutopilotEmails> {
  return countedTargetEmails(input);
}

/** The limits a plan's emails go past, as a run's question names them. */
function overEmailsOf(checks: readonly EmailCheck[]): NonNullable<WriteConfirmation['emails']> {
  return checks.filter((check) => check.verdict === 'exceeds').map(overEmailOf);
}

/** The limits a plan's emails are counted against that the target did not say it has left of. */
function unreadEmailsOf(
  checks: readonly EmailCheck[],
): NonNullable<WriteConfirmation['emailsUnread']> {
  return checks
    .filter((check) => check.verdict === 'unread')
    .map((check) => ({ limit: check.limit, emails: check.emails, unread: check.unread ?? '' }));
}

/**
 * The requests a run sends once its writes are through to read back the
 * record type the target gave the records it created without one: one an
 * object, at most, of those the plan writes records of — the `readBack` part
 * of its API requests. A run read them back, up to one an object, and none of
 * them was counted.
 */
export function autopilotReadBackOf(plan: Pick<WritePlan, 'objects'>): number {
  return plan.objects.filter(({ rows }) => rows > 0).length;
}

/**
 * The plan's calls against the daily API requests the target has left, read
 * from the same `/limits` as its storage, or on their own when the storage
 * could not be, as Sync reads them: a Standard User's `/limits` list the
 * daily requests and not the storage, and the run took both for unread. The
 * checkpoint the run takes first reads the target too, and so do the reads
 * back of the record types given and the read of whether the target delivers
 * its emails: their requests are counted beside the plan's. Who the run writes
 * as is counted with the plan's.
 *
 * @param readApiBudget - The target's daily API requests, read on their own.
 * @param checkpoint - What the checkpoint taken first would cost; absent when not asked.
 * @param parts - The reads back ({@link autopilotReadBackOf}) and the read of
 *   the deliverability (`deliverabilityPartOf`); absent or 0 when there are none.
 */
export async function autopilotApiCheck(
  plan: Pick<AutopilotWritePlan, 'objects' | 'updatedAfter'>,
  storage: DataStorage | { unread: string },
  readApiBudget: () => Promise<ApiBudget>,
  checkpoint?: Pick<RunCheckpointEstimate, 'estimate'>,
  parts: Pick<RunRequestParts, 'readBack' | 'deliverability' | 'mute'> & {
    /** What the run reads of the target's record types for its picklists (`picklistReadsOf`). */
    readonly picklistReads?: number;
  } = {},
): Promise<ApiBudgetCheck> {
  const budget =
    'unread' in storage
      ? await readApiBudget().catch((err: unknown) => ({
          unread: err instanceof Error ? err.message : String(err),
        }))
      : storage.dailyApiRequests;
  const { readBack = 0, deliverability = 0, mute = 0, picklistReads = 0 } = parts;
  const { objects, updatedAfter = [] } = plan;
  // So may the tasks of its emails (`emailTaskLinks.ts`): their count has the target's clock.
  const tasks = emailTaskRequestsOfThePlan(objects);
  const relations = objects.some(
    ({ objectApiName, rows }) => objectApiName === ACCOUNT_CONTACT_RELATION && rows > 0,
  );
  const clock = tasks === 0 && (relations || updatedAfter.length > 0) ? 1 : 0;
  return apiBudgetCheckOf(
    {
      run:
        // Who it writes as, for the sweep of its removal (`keepRunUser`).
        IDENTITY_REQUESTS +
        picklistReads +
        runRequestsEstimate(
          objects.flatMap(({ objectApiName, rows }) =>
            objectApiName === ACCOUNT_CONTACT_RELATION
              ? // Any of them may be the platform's: read in the target, and given
                // by an update what it lacks (`autopilotDirectRelations.ts`).
                [{ rows }, { rows }, { rows }]
              : [{ rows }],
          ),
        ) +
        tasks +
        // What someone set since, read before each update of its own records.
        runRequestsEstimate(updatedAfter.flatMap((update) => [update, update])) +
        clock,
      ...checkpointPartOf(checkpoint),
      ...(mute > 0 ? { mute } : {}),
      ...(readBack > 0 ? { readBack } : {}),
      ...(deliverability > 0 ? { deliverability } : {}),
    },
    budget,
  );
}

/**
 * The API requests a run takes of its source: a read of every 200 records of
 * each object the plan writes — a `SELECT FIELDS(ALL)` page holds no more
 * (`pageSoql`), and a parent read by id asks for as many a call
 * ({@link IDS_PER_READ}). The scan's reads are behind it.
 *
 * Autopilot reads every record it writes from its source, and only the
 * target's requests were judged: a plan of 300 000 records reads some 1 500
 * pages of a source that is often a production org, whose integrations draw
 * on the same daily requests.
 *
 * @param namesAhead - The requests that read who the run copies before its
 *   first write, of a plan that reads its texts for them
 *   (`plannedOneLineTexts`): none for any other.
 */
export function autopilotSourceReads(
  { objects, notWritten = new Map() }: Pick<AutopilotWritePlan, 'objects' | 'notWritten'>,
  namesAhead = 0,
): number {
  const readsOf = (rows: number): number => Math.ceil(Math.max(0, rows) / IDS_PER_READ);
  const read = new Map(objects.map(({ objectApiName, rows }) => [objectApiName, rows]));
  const rowsOf = (name: string): number => read.get(name) ?? 0;
  // Those it leaves out are told as they are read, among the others.
  for (const [name, rows] of notWritten) read.set(name, rowsOf(name) + rows);
  // Whom its emails are tied to is asked as they go, before their tasks.
  const tied = rowsOf(EMAIL_RELATION) > 0 && rowsOf(TASK) > 0 ? rowsOf(EMAIL_MESSAGE) : 0;
  return [...read.values()].reduce((sum, rows) => sum + readsOf(rows), namesAhead + readsOf(tied));
}

/** The source a plan reads, as its gate holds it: see {@link AutopilotGateInput.source}. */
export interface AutopilotSource {
  /** Its name, as the refusal says it. */
  org: string;
  /** Its daily API requests, as its `/limits` say them. */
  readApiBudget: () => Promise<ApiBudget>;
  /**
   * What the scan and the fit read of it to make the plan, spent before any
   * gate ({@link sourceReadBeforeOf}): said in the question beside the run's
   * reads. Absent when none was counted.
   */
  readBefore?: { scan?: number; fit?: number };
  /** The requests that read the names of the run ahead: see {@link autopilotSourceReads}. */
  namesAhead?: number;
}

/**
 * The requests the scan and the fit of the plan under review read of the
 * source to make it, as the question and Review say them beside the run's
 * reads, which they are spent before; undefined when none was counted. The
 * question said the run's reads alone, where the command line said what the
 * scan had spent of the same day.
 *
 * @param scan - The requests the scan sent the source (`SchemaScanResult.sourceRequests`).
 * @param fit - The fit of the plan under review, when it was fitted.
 * @param beside - What the command reads beside them: the record types and the
 *   lookups past a cut of a dry run, which the panel does not read, and the
 *   records that leave empty a field the target requires, with the lookups of
 *   those under the ones it leaves out, and the records of a dry run read for the picklist values the target
 *   does not take, both of which the panel counts with the scan's, as it does
 *   the counts of the email relations the run leaves out and of the records it
 *   leaves to the platform.
 */
export function sourceReadBeforeOf(
  scan: number | undefined,
  fit: Pick<AutopilotFitReport, 'requestsRead'> | undefined,
  {
    recordTypes = 0,
    lookups = 0,
    required = 0,
    picklists = 0,
    emailRelations = 0,
    leftToThePlatform = 0,
  }: {
    recordTypes?: number;
    lookups?: number;
    required?: number;
    picklists?: number;
    emailRelations?: number;
    leftToThePlatform?: number;
  } = {},
):
  | {
      scan?: number;
      fit?: number;
      recordTypes?: number;
      lookups?: number;
      required?: number;
      picklists?: number;
      emailRelations?: number;
      leftToThePlatform?: number;
    }
  | undefined {
  const read = {
    ...(scan !== undefined && scan > 0 ? { scan } : {}),
    ...(fit !== undefined && fit.requestsRead > 0 ? { fit: fit.requestsRead } : {}),
    ...(recordTypes > 0 ? { recordTypes } : {}),
    ...(lookups > 0 ? { lookups } : {}),
    ...(required > 0 ? { required } : {}),
    ...(picklists > 0 ? { picklists } : {}),
    ...(emailRelations > 0 ? { emailRelations } : {}),
    ...(leftToThePlatform > 0 ? { leftToThePlatform } : {}),
  };
  return Object.keys(read).length > 0 ? read : undefined;
}

/**
 * The plan's reads ({@link autopilotSourceReads}) against the daily API
 * requests its source has left; unread, with why, when the source would not
 * say.
 */
export async function autopilotSourceApiCheck(
  plan: Pick<AutopilotWritePlan, 'objects' | 'notWritten'>,
  readApiBudget: () => Promise<ApiBudget>,
  namesAhead = 0,
): Promise<ApiBudgetCheck> {
  const budget = await readApiBudget().catch((err: unknown) => ({
    unread: err instanceof Error ? err.message : String(err),
  }));
  return apiBudgetCheckOf(autopilotSourceReads(plan, namesAhead), budget);
}

/** Why a run's gate stopped it: Forge's codes for the same stops. */
export type AutopilotGateCode =
  | 'STORAGE_EXCEEDED'
  | 'API_BUDGET_EXCEEDED'
  | 'WRITE_DECLINED'
  | 'CONFIRMATION_UNAVAILABLE';

/**
 * Why the gate of a plan that takes a checkpoint first stopped it for that
 * checkpoint: refused at its scope or at its take, or the take failed
 * (`CHECKPOINT_REFUSED`); the run's Stop while the take read (`RUN_CANCELLED`).
 */
export type AutopilotCheckpointCode = typeof CHECKPOINT_REFUSED | typeof RUN_CANCELLED;

/**
 * What the gate came to: the run goes on, or it stops before its first
 * write, and why. A run that goes on names the checkpoint it took first.
 * `emails` is what became of its emails: what the check after the lease and
 * the audit entry read; absent when there is nothing to say of them.
 */
export type AutopilotGateOutcome =
  | {
      go: true;
      check: StorageCheck;
      asked: boolean;
      checkpoint?: RunCheckpointTaken;
      emails?: RunEmailsSaid;
      /**
       * The smaller calls the run may make when a Salesforce limit of the
       * target's automation refuses one of its calls: absent when the target
       * did not say what it has left of its daily API requests.
       */
      splitAllowance?: number;
    }
  | {
      go: false;
      code: AutopilotGateCode;
      message: string;
      check: StorageCheck;
      emails?: RunEmailsSaid;
      /**
       * Of a plan refused for the API requests its reads take of the source,
       * what they come to against what it has left: absent when the target's
       * requests, or anything else, refused it.
       */
      source?: { estimate: number; remaining: number; max: number };
    };

/**
 * What the gate of a plan that takes a checkpoint first came to: as
 * {@link AutopilotGateOutcome}, or stopped for its checkpoint, with the
 * take's own refusal when it refused. Typed apart, so that a host that asks
 * for no checkpoint has no stop of one to word.
 */
export type AutopilotCheckpointGateOutcome =
  | AutopilotGateOutcome
  | {
      go: false;
      code: AutopilotCheckpointCode;
      message: string;
      check: StorageCheck;
      refusal?: CheckpointRefusal;
      emails?: RunEmailsSaid;
    };

/**
 * The checkpoint a plan is asked to take of what it writes before its first
 * write (`Checkpoint first`), as its gate holds it: what its scope said at
 * the gate, through the port of the checkpoints bound to the run, and the
 * take, which the gate makes once the question is answered.
 */
export interface AutopilotCheckpointFirst {
  /**
   * What it would hold and cost: the objects the plan writes, and those the
   * flows that still run create as it inserts and updates them.
   */
  estimate: RunCheckpointEstimate;
  /** The take, held to what the gate said it takes; the mute's lease comes after it. */
  take(planned: RunCheckpointEstimate): Promise<BeforeRunTake>;
}

/** What a plan is held to at its gate: see {@link gateAutopilotWrite}. */
export interface AutopilotGateInput {
  plan: AutopilotWritePlan;
  storage: DataStorage | { unread: string };
  readApiBudget: () => Promise<ApiBudget>;
  confirmAboveRecords: number;
  emails?: readonly EmailCheck[];
  emailsUncounted?: string;
  org: string;
  orgTier: SafetyTier;
  confirm: (question: WriteConfirmation) => Promise<RunConfirmationAnswer>;
  checkpointFirst?: AutopilotCheckpointFirst;
  /**
   * The requests the run sends to read back the record types the target
   * gave ({@link autopilotReadBackOf}); absent or 0 when there are none.
   */
  readBack?: number;
  /**
   * The requests the run sends for what the target's record types allow of
   * its picklists (`picklistReadsOf`); absent or 0 when there are none.
   */
  picklistReads?: number;
  /**
   * What the lease of the run's mute sends the target from its take to its
   * release (`muteLeaseRequests`); absent or 0 for a run that does not mute.
   */
  mute?: number;
  /**
   * What the plan's emails came to at their gate: what still runs that may
   * send one once the mute's plan holds, and whether the target delivers
   * them, read only when something may (`runEmailsOf`). Absent when nothing
   * was read.
   */
  runEmails?: RunEmails;
  /**
   * What the last run between the two orgs created of these records that is
   * still in the target: the plan is asked about it when a person chose some
   * of them, and says it in any question it asks.
   */
  earlierCopies?: EarlierCopies;
  /** The runs kept that could not be read: one may have made such copies, and the plan is asked about it. */
  earlierRunsUnread?: EarlierRunsUnread;
  /**
   * Of a plan that anonymizes, the objects whose classification the source
   * org did not give: a field it alone names personal is written there as
   * read, and the plan is asked about them.
   */
  classificationNotRead?: WriteConfirmation['classificationNotRead'];
  /**
   * The source the run reads its records from: a plan whose reads take more
   * of its daily API requests than it has left is refused. Absent, the
   * source is not judged.
   */
  source?: AutopilotSource;
}

/**
 * Hold a plan to the gate, as the panel holds it: refused past the storage
 * the target has left; asked about past `confirmAboveRecords` records, near
 * that storage, when its writes would leave the target under a tenth of its
 * daily API requests, as a seed is asked, when the target would not say
 * what it has left, past a daily email limit the target's flows would send
 * against, as Forge's gate asks, when what the target runs could not be
 * read, as Sync's asks, or when its reads would leave the source under a
 * tenth of its daily API requests; let through otherwise.
 *
 * Asked to take a checkpoint first, the plan is refused before its question
 * when the checkpoint's scope was refused, its requests are counted with the
 * plan's, and it is always asked: the checkpoint reads whole tables of the
 * target, not the plan's records, and the question says its cost before
 * anything is taken. Once the question is answered, the gate takes it —
 * before the mute's lease, which its caller takes on a plan let through —
 * and a take refused, failed or stopped stops the plan with nothing written.
 *
 * @param input.plan - The records the plan writes ({@link autopilotWritePlan}).
 * @param input.storage - What the target said of its storage, or why it said nothing.
 * @param input.readApiBudget - The daily API requests the target has, as its
 *   `/limits` say: read when the storage could not be.
 * @param input.confirmAboveRecords - The volume past which the run asks; 0 never asks.
 * @param input.emails - The emails the plan makes the target send ({@link autopilotEmails}).
 * @param input.emailsUncounted - Why some of them were not counted: what of
 *   the target's automation could not be read (`AutopilotEmails.unread`).
 * @param input.confirm - Puts the question (`ProductionGuard.confirmRun`).
 * @param input.checkpointFirst - The checkpoint the plan takes first; absent when not asked.
 * @param input.runEmails - What its emails are judged on: where the target
 *   delivers them, or would not say, the plan is asked about them first, and
 *   the answer sends them ("Execute and send the emails").
 */
export function gateAutopilotWrite(
  input: AutopilotGateInput & { checkpointFirst?: undefined },
): Promise<AutopilotGateOutcome>;
export function gateAutopilotWrite(
  input: AutopilotGateInput,
): Promise<AutopilotCheckpointGateOutcome>;
export async function gateAutopilotWrite(
  input: AutopilotGateInput,
): Promise<AutopilotCheckpointGateOutcome> {
  const { plan } = input;
  const check = storageCheckOf(plan, input.storage);
  if (plan.totalRows === 0) return { go: true, check, asked: false };
  const checkpoint = input.checkpointFirst?.estimate;
  const refused = checkpointScopeStop(checkpoint);
  if (refused) return { go: false, ...refused, check };
  const refusal = storageRefusal(check, input.org);
  if (refusal) {
    return {
      go: false,
      code: 'STORAGE_EXCEEDED',
      message: `${refusal} Nothing was written.`,
      check,
    };
  }
  // Refused past the daily API requests the target has left, as the run
  // would stop part way through: the checkpoint's among them, the reads back
  // of the record types given and the read of the deliverability.
  const api = await autopilotApiCheck(plan, input.storage, input.readApiBudget, checkpoint, {
    ...(input.readBack !== undefined ? { readBack: input.readBack } : {}),
    ...(input.picklistReads !== undefined ? { picklistReads: input.picklistReads } : {}),
    ...(input.mute !== undefined ? { mute: input.mute } : {}),
    ...deliverabilityPartOf(input.runEmails?.ofRun),
  });
  // The records a lock refuses go again past what was counted, inserts and
  // updates alike: said, with their bound, as Sync's gate says them. Short of
  // them, a plan that would leave the target under a tenth of its day is
  // asked about, as a seed is: it went on without a word.
  const overBudget = apiBudgetRefusal(api, input.org, LOCK_RESENDS_NOT_COUNTED);
  if (overBudget) return { go: false, code: 'API_BUDGET_EXCEEDED', message: overBudget, check };
  // And past those its source has left: the run reads every record it
  // writes from it, and stopped part way, it would take the source's own
  // integrations down with it. A source that would not say is not judged.
  // One the reads would leave under a tenth of its day's requests is asked
  // about, in its figures: only past them was it refused, and short of that
  // a run went on without a word.
  let sourceNear: WriteConfirmation['sourceApiRequests'];
  if (input.source) {
    const reads = await autopilotSourceApiCheck(
      plan,
      input.source.readApiBudget,
      input.source.namesAhead,
    );
    const overSource = sourceApiBudgetRefusal(reads, input.source.org);
    if (overSource !== undefined && reads.verdict === 'exceeds') {
      return {
        go: false,
        code: 'API_BUDGET_EXCEEDED',
        message: overSource,
        check,
        source: { estimate: reads.estimate, remaining: reads.remaining, max: reads.max },
      };
    }
    if (reads.verdict === 'near') {
      const { readBefore } = input.source;
      sourceNear = {
        org: input.source.org,
        estimate: reads.estimate,
        remaining: reads.remaining,
        max: reads.max,
        // And what the scan and the fit read of it before, which the
        // question said nothing of.
        ...(readBefore ? { readBefore: { ...readBefore } } : {}),
      };
    }
  }
  const threshold = input.confirmAboveRecords;
  const aboveRecords = threshold > 0 && plan.totalRows > threshold ? threshold : undefined;
  const overEmails = overEmailsOf(input.emails ?? []);
  // A limit the target would not say what it has left of is asked about, as
  // storage it would not say is: said only in the log, nobody saw it.
  const unreadEmails = unreadEmailsOf(input.emails ?? []);
  // And so is an automation that could not be read, whose emails were not
  // counted at all, as a Sync run asks: Autopilot logged it and wrote.
  const uncounted = input.emailsUncounted;
  // And so are the emails of what still runs, where the target delivers
  // them or would not say: the answer to the question sends them.
  const emailsGate = input.runEmails?.gate;
  const delivered = emailsGate?.verdict === 'asks';
  const { classificationNotRead = [] } = input;
  // The checkpoint asked first is taken once the plan may write: after its
  // question, before the lease its caller takes.
  const go = async (asked: boolean): Promise<AutopilotCheckpointGateOutcome> => {
    const emails = runEmailsSaidOf(emailsGate, asked && delivered);
    const first = input.checkpointFirst;
    const allowed = splitAllowanceAnswerOf(api);
    if (first === undefined) return { go: true, check, asked, ...emails, ...allowed };
    const took = await takeCheckpointFirst(() => first.take(first.estimate));
    return 'stop' in took
      ? { go: false, ...took.stop, check, ...emails }
      : { go: true, check, asked, checkpoint: took.checkpoint, ...emails, ...allowed };
  };
  if (
    aboveRecords === undefined &&
    check.verdict === 'fits' &&
    overEmails.length === 0 &&
    unreadEmails.length === 0 &&
    uncounted === undefined &&
    checkpoint === undefined &&
    api.verdict !== 'near' &&
    sourceNear === undefined &&
    input.earlierCopies?.asked !== true &&
    input.earlierRunsUnread === undefined &&
    classificationNotRead.length === 0 &&
    !delivered
  ) {
    return go(false);
  }
  const line = largeVolumeThreshold(input.orgTier);
  const answer = await input.confirm({
    stage: 'write',
    module: 'autopilot',
    org: input.org,
    orgTier: input.orgTier,
    objects: plan.objects.map(({ objectApiName, rows }) => ({ objectApiName, rows })),
    total: plan.totalRows,
    ...(aboveRecords !== undefined ? { aboveRecords } : {}),
    ...(line !== undefined && plan.totalRows > line ? { largeVolume: line } : {}),
    storage: confirmationStorageOf(check),
    counted: true,
    ...(overEmails.length > 0 ? { emails: overEmails } : {}),
    ...(unreadEmails.length > 0 ? { emailsUnread: unreadEmails } : {}),
    ...(uncounted !== undefined ? { emailsUncounted: uncounted } : {}),
    ...confirmationApiOf(api),
    ...(sourceNear !== undefined ? { sourceApiRequests: sourceNear } : {}),
    ...(checkpoint !== undefined ? { checkpoint } : {}),
    ...(input.earlierCopies ? { earlierCopies: input.earlierCopies } : {}),
    ...(input.earlierRunsUnread ? { earlierRunsUnread: input.earlierRunsUnread } : {}),
    ...(classificationNotRead.length > 0 ? { classificationNotRead } : {}),
    ...emailsGate?.confirmation,
  });
  if (answer === 'confirmed') return go(true);
  const unsent = runEmailsSaidOf(emailsGate, false);
  return answer === 'declined'
    ? {
        go: false,
        code: 'WRITE_DECLINED',
        message: 'The Autopilot run was cancelled before it wrote anything. Nothing was written.',
        check,
        ...unsent,
      }
    : {
        go: false,
        code: 'CONFIRMATION_UNAVAILABLE',
        message:
          'The Autopilot run needed a confirmation before it wrote, and there was no one to ' +
          'ask. Nothing was written: run it again from the Autopilot page, where the question ' +
          'is asked.',
        check,
        ...unsent,
      };
}
