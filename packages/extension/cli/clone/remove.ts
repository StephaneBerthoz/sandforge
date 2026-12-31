/* eslint-disable no-console */
/**
 * `sandforge clone --remove`: the removal of the records a run created, from
 * the summary the run printed or from its journal, and what `--remove
 * --preview` says it would do; with what the removal keeps beside the summary
 * for the next one, and the typing of the org it is pointed at.
 *
 * In a module of its own so that a change to the removal does not touch the
 * clone; `sandforge-clone.ts` starts it on `--remove` and gives on what it
 * exported.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, resolve as resolvePath } from 'node:path';
import type { Connection } from 'jsforce';
import { countRequests, loadOrg, makeConn, type SfOrg } from '../sfSession.js';
import { journalDirOf } from '../journalDir.js';
import { relayTakes } from '../relayWords.js';
import {
  countedByPartsOf,
  idsOf,
  laterPartsOf,
  machineSpanOf,
  runPartName,
  runPartsOf,
  spansOf,
  spanToTakeOf,
  stillLeft,
  type RunPart,
} from '../cloneRunParts.js';
import { fileConfigStore } from '../fileConfigStore.js';
import { elapsedSince } from '../elapsedSince.js';
import { onStopSignal, stopExitCode, type StopSignal } from '../stopSignals.js';
import { DONE_EXIT, dryRunExit, endWith } from '../exitCodes.js';
import type {
  ForgeRemovalSpan,
  ForgeRunObjectRecords,
  ForgeRelationsGivenBack,
  ForgeSweepListing,
  ForgeSweepMark,
  ForgeSweepResult,
  ForgeUndoObjectResult,
  ForgeJobUnderway,
  ForgeCallUnderway,
  ForgeUndoStatus,
} from '@sandforge/shared';
import {
  forgeRemovalPlanLeft,
  forgeRunLinkedKept,
  relationsLeftOf,
  sweepTakenObjects,
  isDeveloperEdition,
} from '@sandforge/shared';
import { OWNER_ONLY_FILE_MODE, shutOwnerOnlySync } from '../../src/core/storage/ownerOnlyFiles.js';
import {
  objectsRemovedOf,
  removalOrg,
  removeRunRecords,
  setBackToDraftOf,
  spanDatedOf,
  type RemovalPreviewObject,
  type RunPartAlongside,
  type RunPartTaken,
  type RunRemovalOutcome,
  type UndeletableObject,
} from '../../src/modules/forge/ForgeRunRemoval.js';
import { datesIn } from '../../src/modules/forge/movedDates.js';
import { automationNames } from '../../src/modules/forge/changedWhileWriting.js';
import { DUPLICATE_SET_OBJECT } from '../../src/modules/forge/duplicateRecordSets.js';
import { runPartsSaid } from '../../src/modules/forge/runParts.js';
import {
  removalAuditObjects,
  removalAuditOutcome,
  removalStatus,
  removalStatusWithSweep,
} from '../../src/modules/forge/removalOutcome.js';
import { previewedRemovalStatus } from '../../src/modules/forge/previewedRemoval.js';
import {
  SWEEP_LOOK_BOUND,
  listedAsAsked,
  listSweep,
  sweepAuditDetails,
  sweepAuditObjects,
  sweepMarkOf,
  sweepParts,
  type SweepParts,
  type SweepTies,
} from '../../src/modules/forge/ForgeRunSweep.js';
import { madeKept } from '../../src/modules/forge/sweepTies.js';
import {
  acceptedGoneKept,
  acceptedGoneOf,
  journalRemovalPlan,
  journalRemovalsAfter,
  lastRemovalOf,
  readEarlierRemovals,
  jobsUnderwayAfter,
  leavesAsBefore,
  relationsLeftAfter,
  removalsPath,
  runKey,
  type AcceptedGone,
  type EarlierRemovals,
  type RunRemovals,
} from '../../src/modules/forge/cloneRunRemovals.js';
import { nameOf } from '../invocation.js';
import { noteRunWritten, recordWriteRun } from '../../src/modules/audit/auditTrail.js';
import type { AuditDeps, WriteRun } from '../../src/modules/audit/auditTrail.js';
import { auditCliRun } from '../auditTrail.js';
import {
  isMuteRefusedError,
  muteForRun,
  muteLines,
  muteOrgOf,
  type HeldMute,
  type RunMute,
} from '../../src/modules/forge/AutomationMuteLease.js';
import { ForgeRunJournal, nodeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { JournalUnwrittenError } from '../../src/modules/forge/forgeAborted.js';
import { removalNotKept } from '../cloneTakeUp.js';
import {
  forgeRunStopWords,
  forgeRunWriting,
  forgeRunWritingWords,
  lockForgeRun,
  type ForgeRunLockHolder,
} from '../../src/modules/forge/ForgeRunLock.js';
import {
  callsBesideOf,
  inFlightLines,
  inFlightTargetOf,
  unnamedUncertainRows,
  unreachableAfter,
  type InFlightReconciliation,
} from '../../src/modules/forge/ForgeInFlight.js';
import {
  jobsStillWriting,
  jobsStillWritingWords,
  rowsInJobs,
  unreadJobsIn,
  removalStatusWithJobs,
} from '../../src/modules/forge/jobsUnderway.js';
import {
  relationsAuditObjects,
  relationsGivenBackWords,
  removalStatusWithRelations,
} from '../../src/modules/forge/relationsGivenBack.js';
import { previewUnreadOf } from '../../src/modules/forge/removalWrites.js';
import {
  callsOfTheAnswer,
  callsUnderwayWords,
  removalStatusWithCalls,
  rowsUnderway,
} from '../../src/modules/forge/callsUnderway.js';
import { extractErrorMessage } from '../../src/core/common/extractErrorMessage.js';
import { orgNotReachedOf } from '../../src/core/common/orgNotReached.js';
import { auditMutedOf, type MutedAutomation } from '@sandforge/shared';
import {
  RUN_WRITING,
  previewNextLine,
  refusedLine,
  refusedRemovalSummary,
  wouldBeRefusedLine,
  type RunRefusal,
} from '../runRefused.js';
import { REFUSED_EXIT, untypedTargetCode, untypedTargetRefusal } from '../targetKind.js';
import { organizationRefused, untypedWords } from '../../src/core/precheck/orgKindLive.js';
import { UNDELETABLE_NOT_LEFT, undeletableAnswer } from '../undeletableAnswer.js';
import {
  targetAutomationReader,
  type RunSummary,
  runSummaryOfFile,
  runOfSummary,
  removalPlan,
  platformCopiesWords,
  tookAlongLines,
  sweepOptionWords,
  sweepListingLines,
  sweepUnsaid,
  heldByPartsLines,
  type HeldByPart,
  sweepLines,
  partsBeside,
  cliSweepInput,
  sweepClassOptions,
  sweepPartsOptions,
  sweepOrgOf,
  summarySweepTies,
  type RunInParts,
} from '../removal/sweepCli.js';
import { changedRuleLines, keptLines } from '../removal/keptWords.js';
import { heldByAutomationNotes, heldCounted, previewObjectLines } from '../removal/previewWords.js';
import { previewStaysLine, sweepListLeaves, sweepListStaysLine } from '../removal/previewStays.js';
import { givenBackHere } from '../removal/givenBackHere.js';
import { otherOrgCloneRefusal } from '../removal/otherOrgWords.js';
import { reasonLines } from '../removal/reasonLines.js';
import { namedIn } from '../removal/redatedByAutomation.js';
import { removalStoppedLine } from '../removal/removalStopped.js';
import {
  callWritesOf,
  recordedAhead,
  windowOfItsJournal,
  withItsBin,
} from '../removal/writtenOver.js';
import { writesWindow } from '../../src/modules/seed/seedRunSweep.js';
import { savedText, textNamedBy } from '../savedText.js';
import { filesLeftLine, removalCounts, uncheckedLines } from '../removal/removalCounts.js';
import { ACCEPT_NOT_VISIBLE, type RemoveArgs, parseRemoveArgs } from './args.js';
import { saidLine, saidThrown } from '../saidLine.js';
import { removalStop, removalUnconfirmed } from '../stagingGate.js';
import { runsBesideClone } from './runsBesideClone.js';
import { ownOptionWords } from '../relayWords.js';
import { jsforceBulk } from '../../src/core/engine/jsforceBulk.js';
import { settleUnreadJobs } from '../../src/modules/sync/settledJobs.js';
import { unreadJobsLines } from '../removal/ownJobsUnread.js';
import { refuseJobsNotNamed } from '../unreadJobs.js';
import { unseenIn } from '../../src/core/metadata/readAs.js';
import { journalCopiedFrom } from './copiedJournal.js';
import {
  ofThisPartAlone,
  otherPartsLeftLines,
  otherPartsLeftOf,
  otherPartsUnreadLines,
  otherPartsUnreadOf,
  statusBeside,
  type OtherPartsLeft,
  type OtherPartsUnread,
} from './otherPartsLeft.js';
import { goesByRemovalRead, readRemoval } from './removalRead.js';
import {
  relationsFilledOption,
  relationsPlanLines,
  relationsToEmpty,
  removalAutomationOf,
} from './relationsToEmpty.js';

/** What a removal, and its preview, say of a run that created nothing. */
const NOTHING_CREATED = 'The run created no record: there is nothing of it to delete.';

/** How the removal is played again once a job, or a call, of the run is over. */
const AGAIN = 'run this line again';

/** The most objects a run's line names by name: a clone of the whole org copies hundreds. */
const SUBJECT_OBJECTS_NAMED = 12;

/** What a run's summary says it cloned, as {@link cloneSubjectOf} takes it. */
function subjectOfSummary(summary: RunSummary): Parameters<typeof cloneSubjectOf>[0] {
  const { roots, result, ...rest } = summary;
  return {
    ...(rest.record !== undefined ? { record: rest.record } : {}),
    ...(rest.objects ? { objects: rest.objects } : {}),
    ...(rest.wholeOrg ? { wholeOrg: true as const } : {}),
    ...(roots
      ? {
          roots: {
            ...roots,
            ...(result.roots !== undefined ? { count: result.roots.read } : {}),
          },
        }
      : {}),
  };
}

/**
 * What a run's lines and summary call what it cloned: the records it took as
 * its roots — "37 Account records (query)" —, its record, or the tables it
 * read — the first of them by name, and how many more, past
 * {@link SUBJECT_OBJECTS_NAMED} — or the whole org.
 */
export function cloneSubjectOf(run: {
  record?: string;
  objects?: ReadonlyArray<{ objectApiName: string }>;
  wholeOrg?: true;
  roots?: { objectApiName: string; from: 'query' | 'records'; count?: number };
}): string {
  if (run.roots) {
    const { objectApiName, from, count } = run.roots;
    const how = from === 'query' ? 'query' : 'named';
    return count !== undefined
      ? `${count} ${objectApiName} record${count === 1 ? '' : 's'} (${how})`
      : `the ${objectApiName} records ${from === 'query' ? 'a query chose' : 'named'}`;
  }
  if (run.record) return run.record;
  const objects = (run.objects ?? []).map((object) => object.objectApiName);
  const named =
    objects.length <= SUBJECT_OBJECTS_NAMED
      ? objects.join(', ')
      : `${objects.slice(0, SUBJECT_OBJECTS_NAMED).join(', ')} and ` +
        `${objects.length - SUBJECT_OBJECTS_NAMED} more object(s)`;
  if (run.wholeOrg) return objects.length > 0 ? `the whole org (${named})` : 'the whole org';
  return objects.length > 0 ? named : 'the run';
}

/** An org an entry of `--audit` names: the alias it was reached by, and the user the command ran as. */
export type AuditedOrg = { alias: string; username: string };

/**
 * What `--audit` records with: the panel's own store, kept in the file, and
 * the orgs the command reached by their own ids, the way the Frozen command
 * registers them. Exported so it can be tested.
 */
export function auditDepsOf(path: string, orgs: ReadonlyMap<string, AuditedOrg>): AuditDeps {
  return {
    configStore: fileConfigStore(path),
    orgManager: { getOrg: (id) => orgs.get(id) },
    log: (message) => process.stderr.write(`${saidLine(message)}\n`),
  };
}

/**
 * Add one run's entry to this machine's audit trail (`auditTrail.ts`), as the
 * panel adds its own (`recordWriteRun`), and to the one `--audit` keeps, a
 * copy. A file that can no longer be written is said, and the run's own
 * outcome stands. With the flag or without, what the run created and deleted
 * is noted for the next storage gate of its org (`noteRunWritten`), as the
 * panel notes it.
 */
function recordCliRun(
  path: string | undefined,
  orgs: ReadonlyMap<string, AuditedOrg>,
  run: WriteRun,
): void {
  if (!path) {
    noteRunWritten(run);
    auditCliRun(run, orgs);
    return;
  }
  try {
    recordWriteRun(auditDepsOf(path, orgs), run);
  } catch (err: unknown) {
    process.stderr.write(
      `The run's entry could not be added to the audit trail in ${path} (${saidLine(extractErrorMessage(err))}).\n`,
    );
  }
}

/** An org as the command types it before it writes to it or deletes from it. */
export interface TypedOrg {
  /** The org's own id, `Organization.Id`. */
  id: string;
  /** Whether the org says it is a sandbox. */
  sandbox: boolean;
  /**
   * The edition an org that is not a sandbox says it is,
   * `Organization.OrganizationType`; absent when it said none.
   */
  edition?: string;
}

/**
 * The org a connection reaches, typed from its `Organization` record as the
 * panel types an org it connects (`OrgHandler`) and the Frozen command types
 * its own: never from the alias or the instance URL, as a sandbox's My Domain
 * says "sandbox" only until someone renames it. An answer that does not say
 * `IsSandbox: true` is a production org's, as an org of unknown type is to
 * Production Guard. Exported so it can be tested.
 */
export async function typeOrg(conn: Connection): Promise<TypedOrg> {
  const answer = await conn.query<{ Id?: string; IsSandbox?: boolean }>(
    'SELECT Id, IsSandbox FROM Organization LIMIT 1',
  );
  const row = answer.records[0];
  if (typeof row?.Id !== 'string') {
    throw new Error('The org gave no Organization record: whether it is a sandbox cannot be told.');
  }
  if (row.IsSandbox === true) return { id: row.Id, sandbox: true };
  // A Developer Edition org says IsSandbox false and holds nobody's business:
  // its edition tells it from a production org. Asked of an org that is not a
  // sandbox alone; an answer that does not say leaves it a production org.
  try {
    const typed = await conn.query<{ OrganizationType?: string }>(
      'SELECT OrganizationType FROM Organization LIMIT 1',
    );
    const edition = typed.records[0]?.OrganizationType;
    return typeof edition === 'string' && edition !== ''
      ? { id: row.Id, sandbox: false, edition }
      : { id: row.Id, sandbox: false };
  } catch {
    return { id: row.Id, sandbox: false };
  }
}

/**
 * The org a run is removed from, previewed or verified in, typed by
 * {@link typeOrg}. One that does not say what it is ends the command on a
 * `refused (ORG_UNTYPED): …` line, or the code of what refused the call on the
 * way, a proxy or a certificate, exit {@link REFUSED_EXIT}, as a clone ends:
 * what `typeOrg` threw ended it on "FATAL:" and the error's stack.
 */
export async function typeRunOrg(
  conn: Connection,
  alias: string,
  does: 'delete' | 'read',
): Promise<TypedOrg> {
  try {
    return await typeOrg(conn);
  } catch (err: unknown) {
    const notReached = orgNotReachedOf(err);
    const words =
      does === 'delete'
        ? untypedTargetRefusal(alias, err, {
            tool: 'sandforge clone --remove',
            action: 'delete',
            readOnly: '--preview',
          })
        : notReached !== undefined
          ? `${alias} was not reached. ${notReached.said} ${notReached.fix} Nothing of the run was read.`
          : organizationRefused(err)
            ? `${untypedWords(alias, err, 'organizationRefused')} Nothing of the run was read.`
            : `${alias} did not say what org it is (${extractErrorMessage(err)}), and a run is read ` +
              `in the org it wrote to only. "sf org display --target-org ${alias}" says what sf ` +
              'holds for it. Nothing of the run was read.';
    // On one line: jsforce says an org that answers a page of HTML in eight.
    const message = words.replace(/\s*\n\s*/g, ' ');
    process.stderr.write(`${refusedLine({ code: untypedTargetCode(err), message })}\n`);
    return process.exit(REFUSED_EXIT);
  }
}

/**
 * Why the command will not write to an org, or delete from it: the org is not
 * a sandbox. Nothing when it is one.
 *
 * The help always called the target a sandbox, and nothing checked it: a
 * clone, or a removal, went to whatever org the alias named. Production Guard
 * refuses a delete on a production org and asks before any write there; the
 * command has no one to ask, and the Frozen command refuses such an org for
 * both, its load at its entry guards and its removal at Production Guard. So
 * this one refuses it too — but a Developer Edition org, which says IsSandbox
 * false: refused, it left those who try SandForge with a Trailhead playground
 * and no sandbox nowhere to clone into, as the panel does not, and the Frozen
 * command no longer does either. Exported so it can be tested.
 *
 * @param action - What was about to happen: a clone writes, a removal deletes.
 */
export function productionRefusal(
  alias: string,
  org: TypedOrg,
  action: 'clone' | 'remove',
): string | undefined {
  if (org.sandbox || isDeveloperEdition(org.edition)) return undefined;
  const what =
    action === 'clone'
      ? 'sandforge clone writes to sandboxes and Developer Edition orgs only. Nothing was written; --dry-run, which only reads, runs against it.'
      : 'sandforge clone deletes records from sandboxes and Developer Edition orgs only. Nothing was deleted.';
  const said = org.edition
    ? `IsSandbox false, edition ${org.edition}`
    : 'IsSandbox false, and no edition';
  return `${alias} is a production org (its Organization record says ${said}): ${what}`;
}

/**
 * What a sweep refused for the user the run wrote as is told: the flag that
 * names that user, and how to read the id of the user sf signs in as, when
 * the summary keeps none and the line gave none. A run's records gone, or
 * created by several users, the sweep was refused with no way to go on.
 * Nothing for any other refusal. Exported so it can be tested.
 */
export function sweepUserHint(
  refusal: string | undefined,
  run: { kept: boolean; given: boolean; target: string },
): string | undefined {
  if (refusal === undefined || run.kept || run.given) return undefined;
  if (!/user the run wrote as|different users/.test(refusal)) return undefined;
  return (
    `  --sweep-user <id> names the user the run wrote as, which its summary does not keep: ` +
    `"sf org display user --target-org ${run.target}" gives the id of the user sf signs in ` +
    'as, the one a run of this machine wrote as'
  );
}

/**
 * What a removal leaves of what the target held before the run, said with its
 * plan and by its preview: the records the run linked to, but for those the
 * platform wrote with a record it created and those linked to a record it
 * created itself, which go with that one, and the records --upsert wrote over.
 */
function heldRecordsStayLine(summary: RunSummary): string {
  return (
    `${heldRecordsStaying(summary)} record(s) the target already held, which the run linked ` +
    'to or wrote over, stay'
  );
}

/** The records {@link heldRecordsStayLine} says stay, counted. */
function heldRecordsStaying(summary: RunSummary): number {
  return (
    forgeRunLinkedKept({
      idRemapTable: summary.result.remapTable,
      idRemapExisting: summary.result.existingSourceIds,
      idRemapCreated: summary.result.createdByObject,
      idRemapWithTheirRecord: summary.result.withTheirRecordSourceIds,
    }).length + summary.result.updatedSourceIds.length
  );
}

/**
 * What a removal is about to take, said before it deletes anything: the run
 * and the org, the records per object, and what stays — the records the target
 * already held, and, without `--include-changed`, those changed since the run.
 * Exported so it can be tested.
 */
export function removalPlanLines(
  summary: RunSummary,
  plan: readonly ForgeRunObjectRecords[],
  args: Pick<RemoveArgs, 'target' | 'includeChanged'>,
): string[] {
  const planned = plan.reduce((sum, object) => sum + object.ids.length, 0);
  const ended = summary.result.writtenBetween?.last ?? summary.finishedAt;
  return [
    `the clone of ${cloneSubjectOf(subjectOfSummary(summary))} wrote to ${args.target}${ended ? ` until ${ended}` : ''}; ` +
      `a removal deletes the ${planned} record(s) it created, children first:`,
    ...plan.map((object) => `  ${object.objectApiName}: ${object.ids.length}`),
    ...quoteCopiesLines(plan),
    heldRecordsStayLine(summary),
    ...changedRuleLines(args.includeChanged),
  ];
}

/**
 * What a removal of one part of a run cut and taken up takes after its own
 * records, said with its plan: what an earlier removal of another part left,
 * per part and object. Nothing when there is none. Exported so it can be
 * tested.
 */
export function partsLeftLines(
  left: ReadonlyArray<{ part: Pick<RunPart, 'part'>; plan: readonly ForgeRunObjectRecords[] }>,
): string[] {
  return left.flatMap(({ part, plan }) => [
    `then the ${idsOf(plan).length} record(s) of the run's part ${part.part} (its summary's ` +
      '"part") an earlier --remove of that part left, once these are gone:',
    ...plan.map((object) => `  ${object.objectApiName}: ${object.ids.length}`),
  ]);
}

/**
 * What a plan says, before anything is read, of the lines the platform copies
 * when a run creates a quote and lines under it, or under its opportunity:
 * set as the quote its opportunity syncs, the quote gets a copy of each line
 * item the run inserts, which the run's id map does not hold. The removal
 * reads them as it begins and takes them with the run's own lines, counted
 * apart (`platformCopiesWords`); `--preview` counts them. Nothing for a plan
 * without a quote and its lines. Exported so it can be tested.
 */
export function quoteCopiesLines(plan: readonly ForgeRunObjectRecords[]): string[] {
  const objects = new Set(plan.filter((o) => o.ids.length > 0).map((o) => o.objectApiName));
  const lines = objects.has('QuoteLineItem') || objects.has('OpportunityLineItem');
  if (!objects.has('Quote') || !lines) return [];
  return [
    '  and the lines the platform copied between a quote the run synced and its opportunity, ' +
      'read as the removal begins and counted apart (--preview counts them)',
  ];
}

/**
 * What settles the records of the run a removal found neither in the org nor
 * in its recycle bin, which count as left until then: an object that skips
 * the bin, or a bin emptied since, left a run nothing was left of to be
 * removed for ever, exit 3 each time. Those whose bin could not be read may
 * be in it, and no option settles them: a removal that reads it does.
 */
function notVisibleLines(
  objects: readonly ForgeUndoObjectResult[],
  target: string,
  relations?: ForgeRelationsGivenBack,
): string[] {
  type Unseen = Pick<ForgeUndoObjectResult, 'notVisible' | 'binUnread'>;
  const linesOf = (unseen: readonly Unseen[], what: string): string[] => {
    const countOf = (binUnread: boolean): number =>
      unseen.reduce(
        (sum, object) =>
          sum + ((object.binUnread ?? false) === binUnread ? (object.notVisible ?? 0) : 0),
        0,
      );
    const [nowhere, unread] = [countOf(false), countOf(true)];
    return [
      ...(nowhere > 0
        ? [
            `${nowhere} ${what} found neither in ${target} nor in its recycle bin ` +
              'count as left: once you are sure they are gone, ' +
              `${ownOptionWords(ACCEPT_NOT_VISIBLE, 'removal')} settles them`,
          ]
        : []),
      ...(unread > 0
        ? [
            `${unread} ${what} not found in ${target} count as left: its recycle bin, ` +
              'where they may be, could not be read. Run the removal again once it answers',
          ]
        : []),
    ];
  };
  return [
    ...linesOf(objects, 'record(s) of the run'),
    ...linesOf(relations ? [relations] : [], 'relation(s) the run had filled fields of'),
  ];
}

/**
 * What a removal did, as the Frozen command says it: how it ended, then per
 * object what became of its records — deleted, already gone, kept as changed
 * since the run, kept for the records that stay and which, refused — with the
 * org's words and the files left in the org, and the objects that go with
 * their parent unchecked. Exported so it can be tested.
 *
 * @param userNames - The names of the users it says it read as the target's automation, by Id.
 */
export function removalLines(
  status: ForgeUndoStatus,
  objects: readonly ForgeUndoObjectResult[],
  mayHaveBeenWritten = 0,
  userNames?: Readonly<Record<string, string>>,
): string[] {
  const unchecked = [...new Set(objects.flatMap((o) => o.unchecked))];
  return [
    `removal: ${status.toUpperCase()}`,
    ...objects.flatMap((o) => [
      `  ${o.objectApiName}: ${removalCounts(o) || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
      ...keptLines(o, namedIn(userNames), 'went'),
      ...tookAlongLines(o),
      ...reasonLines(o.reasons),
      ...(o.filesLeft && o.filesLeft.count > 0 ? [`      ${filesLeftLine(o.filesLeft)}`] : []),
    ]),
    ...uncheckedLines(unchecked),
    // Records a call of the run may have written before its answer was lost:
    // no id of theirs is known, and nothing here reaches them.
    ...(mayHaveBeenWritten > 0
      ? [
          `not reachable: ${mayHaveBeenWritten} record(s) a call of the run may have written ` +
            `before its answer was lost may be in the org, under ids the run never learned; ${listedWords()}`,
        ]
      : []),
  ];
}

/**
 * What a sweep of one part's summary says it leaves of the run's other parts
 * (`otherPartIdsOf`): each part with records left — with what the sweep found
 * pointing at them (`ForgeSweepListing.otherParts`) — and what takes them:
 * the removal of that part's summary, or of this one once its own are gone,
 * for a part an earlier removal was asked for and left (`partsLeft`).
 * Exported so it can be tested.
 *
 * @param goes - Once that removal is read, whether it takes the record of the
 *   run of a key, the first fifteen characters of its id.
 */
export function otherPartsSweepLines(
  run: Pick<RunInParts, 'parts' | 'part' | 'earlier'> | undefined,
  listing?: Pick<ForgeSweepListing, 'otherParts'>,
  goes?: (key: string) => boolean,
): string[] {
  const asked = new Set(run?.earlier?.partsRemoved ?? []);
  return partsBeside(run).flatMap((other) => {
    const hanging = (listing?.otherParts ?? [])
      .filter(({ part }) => part === other.part)
      .flatMap(({ objects }) => objects)
      .reduce((sum, object) => sum + object.count, 0);
    const ids = idsOf(stillLeft(other.created, run?.earlier?.removalLeft));
    const left = ids.length + hanging;
    if (left === 0) return [];
    const kept = goes ? ids.filter((id) => !goes(id.slice(0, 15))).length : 0;
    return [
      `a sweep of this summary leaves the ${left} record(s) of the run's part ${other.part} ` +
        `(its summary's "part"), the run's own, never the target's automation's: ` +
        (asked.has(other.part)
          ? 'an earlier --remove of that part left them, which the removal of this summary ' +
            'deletes once its own records are gone' +
            (kept > 0 ? `, but for ${kept} it would keep (--preview says why)` : '')
          : "--remove of that part's summary deletes them"),
    ];
  });
}

/** The exit code of a removal that left records of the run in the org. */
const RECORDS_LEFT_EXIT = 3;

/**
 * What the removals file holds once a removal has run: what the earlier
 * removals of the run left, with what this one left over it for a record both
 * stamped, when this one ran, and the records of the run still to take — those
 * it set out to take less those it deleted or found gone — as the wizard adds
 * a removal's to the run's history entry. Nothing when this removal stamped
 * nothing, took nothing and did not say when it ran: it has nothing to add.
 * Exported so it can be tested.
 *
 * A second removal of a summary once set out to take every record the run
 * created again: a record the first deleted from an object that skips the
 * recycle bin was found neither in the org nor in the bin, and counted as not
 * visible to the user, and the removal exited 3 for records already gone.
 *
 * @param plan - What this removal set out to take.
 * @param sweep - What the sweeps of the run took, this one's included, when one ran.
 * @param made - What this removal's sweep found made for the run, by id: kept
 *   with what earlier sweeps found ({@link madeKept}).
 * @param late - What it found made late for the run, kept the same way.
 * @param sweptGone - What it said gone (`SweepParts.gone`): kept no more.
 * @param ended - How this removal of the run's records ended, when one ran
 *   (`lastRemovalOf`): kept while it kept records changed since the run, for
 *   the line that takes the run back to ask `--include-changed`.
 */
export function removalsAfter(
  run: string,
  earlier: EarlierRemovals | undefined,
  outcome: Pick<RunRemovalOutcome, 'stamps' | 'span'> & {
    gone?: readonly string[];
    accepted?: AcceptedGone;
    /** The relations it left with what the run filled, when it set out to empty some. */
    relationsLeft?: number;
    /** The jobs of the run it found the org still writing; absent when it could not look. */
    jobs?: readonly ForgeJobUnderway[];
  },
  plan: readonly ForgeRunObjectRecords[] = [],
  sweep?: ForgeSweepMark,
  made: Iterable<string> = [],
  late: Iterable<string> = [],
  sweptGone: Iterable<string> = [],
  ended?: { last: RunRemovals['lastRemoval'] },
): RunRemovals | undefined {
  const gone = new Set(outcome.gone ?? []);
  const said = [...sweptGone];
  const kept = madeKept(earlier?.made, made, said);
  const keptLate = madeKept(earlier?.late, late, said);
  const findsChanged =
    kept.join() !== (earlier?.made ?? []).join() ||
    keptLate.join() !== (earlier?.late ?? []).join();
  const last = ended ? ended.last : earlier?.lastRemoval;
  const leaves = {
    ...relationsLeftAfter(earlier, outcome),
    ...jobsUnderwayAfter(earlier, outcome),
  };
  if (
    Object.keys(outcome.stamps).length === 0 &&
    !outcome.span &&
    gone.size === 0 &&
    !sweep &&
    !findsChanged &&
    leavesAsBefore(leaves, earlier) &&
    JSON.stringify(last) === JSON.stringify(earlier?.lastRemoval)
  ) {
    return undefined;
  }
  const swept = sweep ?? earlier?.sweep;
  const left =
    gone.size > 0
      ? plan.flatMap(({ ids }) => ids.filter((id) => !gone.has(id)))
      : earlier?.removalLeft;
  return {
    tool: 'sandforge-clone',
    version: 1,
    run,
    removalStamps: { ...earlier?.removalStamps, ...outcome.stamps },
    removalSpans: [...(earlier?.removalSpans ?? []), ...(outcome.span ? [outcome.span] : [])],
    ...(left ? { removalLeft: left } : {}),
    ...leaves,
    ...(swept ? { sweep: swept } : {}),
    ...(kept.length > 0 ? { made: kept } : {}),
    ...(keptLate.length > 0 ? { late: keptLate } : {}),
    ...(earlier?.partsRemoved ? { partsRemoved: earlier.partsRemoved } : {}),
    ...(last ? { lastRemoval: last } : {}),
    ...acceptedGoneKept(earlier, outcome.accepted),
  };
}

/**
 * The run a summary is one part of, when the run was cut and taken up and
 * its journal is there: its parts, and what its removals keep beside its
 * journal — the file the journal's own removal keeps, which a removal of any
 * of its summaries reads and adds to as well. Undefined for a run of one
 * part, or whose journal is gone; why that file cannot be read, said after
 * its name, refuses the removal as its own file does. Exported so it can be
 * tested.
 *
 * @param held - What a preview holds in memory in place of a file, by path.
 */
export async function runInPartsOf(
  summary: Pick<RunSummary, 'journal' | 'part'>,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
  held: ReadonlyMap<string, string> = new Map(),
): Promise<RunInParts | { refusal: string } | undefined> {
  const journal = summary.journal;
  if (journal === undefined || !existsSync(journal)) return undefined;
  const parts = await runPartsOf(journal, journals);
  const whole = parts.length > 1 ? await journals.readAt(journal, 'all') : undefined;
  if (!whole) return undefined;
  const file = removalsPath(journal);
  let text: string | undefined;
  try {
    text = held.get(resolvePath(file)) ?? readFileSync(file, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      return {
        refusal: `${file} cannot be read: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  // As the journal's own removal names the run, with what no row was matched to.
  const created = journalRemovalPlan(whole);
  const key = runKey(created);
  const read = readEarlierRemovals(text, key);
  if ('refusal' in read) return { refusal: `${file} ${read.refusal}` };
  return {
    parts,
    ...(summary.part !== undefined ? { part: summary.part } : {}),
    file,
    key,
    created,
    ...(read.earlier ? { earlier: read.earlier } : {}),
  };
}

/** {@link runInPartsOf}, for a command: what its removals kept, unreadable, ends it with exit 2. */
async function partsReadOf(
  ...of: Parameters<typeof runInPartsOf>
): Promise<RunInParts | undefined> {
  const inParts = await runInPartsOf(...of);
  if (inParts && 'refusal' in inParts) {
    process.stderr.write(`${saidLine(inParts.refusal)}\n`);
    process.exit(2);
  }
  return inParts;
}

/**
 * Of a run cut and taken up, the parts other than the summary's that an
 * earlier removal was asked for and left records of, each with those
 * records: held, most often, by the records of the summary's own part, which
 * the removal of that part takes first. Exported so it can be tested.
 */
export function partsLeft(
  run: Pick<RunInParts, 'parts' | 'part' | 'earlier'>,
): Array<{ part: RunPart; plan: ForgeRunObjectRecords[] }> {
  const asked = new Set(run.earlier?.partsRemoved ?? []);
  return run.parts.flatMap((part) => {
    if (part.part === run.part || !asked.has(part.part)) return [];
    const plan = stillLeft(part.created, run.earlier?.removalLeft);
    return plan.length > 0 ? [{ part, plan }] : [];
  });
}

/**
 * Of the journal of a run cut and taken up, removed whole, `plan` part by
 * part: the records of the run's last part first, then those of each part
 * before it, the latest first, each part to be read against its own span,
 * with what the parts after it wrote, as the removals of its summaries read
 * it. Read
 * over the run's whole window, the gap between its parts included, a contact
 * a colleague changed between the parts was taken for the run's own write
 * and went, and so did a contact role someone made then. A part with no
 * record left in `plan` is passed over. Undefined for a run of one part.
 * Exported so it can be tested.
 */
export function journalPartsOf(
  run: Pick<RunInParts, 'parts'>,
  plan: readonly ForgeRunObjectRecords[],
): Array<{ part: RunPart; plan: ForgeRunObjectRecords[] }> | undefined {
  if (run.parts.length < 2) return undefined;
  return [...run.parts]
    .sort((a, b) => b.part - a.part)
    .flatMap((part) => {
      const ofPart = stillLeft(plan, idsOf(part.created));
      return ofPart.length > 0 ? [{ part, plan: ofPart }] : [];
    });
}

/**
 * Of a run cut and taken up, the parts other than the summary's that no
 * removal was asked for yet and whose records are of objects among those
 * holding what this removal kept for records that stay, each with those
 * objects: the records of the same run, most often — the resume's quote and
 * lines under the opportunity the cut part wrote —, which the removal of that
 * part takes first, then what this one left. Live, removing the cut part
 * first kept seven records for the resume's, and said only that
 * `--include-changed` took them. Empty when nothing was so kept. The lines
 * the platform copied onto a quote of that part count as its own, as its
 * removal takes them (`objectsRemovedOf`).
 */
function heldByOtherParts(
  run: Pick<RunInParts, 'parts' | 'part' | 'earlier'>,
  objects: ReadonlyArray<Pick<ForgeUndoObjectResult, 'keptDependents' | 'heldBy'>>,
): Array<{ part: number; objects: string[] }> {
  const holders = [...new Set(objects.flatMap((o) => (o.keptDependents > 0 ? o.heldBy : [])))];
  const asked = new Set(run.earlier?.partsRemoved ?? []);
  const objectsOf = (part: RunPart): string[] =>
    stillLeft(part.created, run.earlier?.removalLeft).map((o) => o.objectApiName);
  return run.parts.flatMap((part) => {
    if (part.part === run.part || asked.has(part.part)) return [];
    const wrote = new Set(
      objectsRemovedOf(
        objectsOf(part),
        run.parts.flatMap((other) => (other.part === part.part ? [] : objectsOf(other))),
      ),
    );
    const held = holders.filter((object) => wrote.has(object));
    return held.length > 0 ? [{ part: part.part, objects: held }] : [];
  });
}

/** What {@link heldByOtherParts} found, said after the removal's result: what takes it. */
function heldByOtherPartsLines(
  held: ReadonlyArray<{ part: number; objects: readonly string[] }>,
): string[] {
  return held.map(
    ({ part, objects }) =>
      `of what this removal kept for records that stay, what the run's part ${part} (its ` +
      `summary's "part") holds — its ${objects.join(', ')} records — is deleted by --remove of ` +
      "that part's summary, once that part's own records are gone, without --include-changed",
  );
}

/**
 * The run's other parts, as a removal of `part` hands them over to be read
 * before its first write (`RunRemovalOptions.otherParts`): those with records
 * left, each dated as its journal dates it, with what the run's removals
 * stamped and what its later parts wrote. Exported so it can be tested.
 */
export function otherPartsOf(
  run: Pick<RunInParts, 'parts' | 'earlier'>,
  part: number,
  stamps: Readonly<Record<string, string>>,
): Array<{ part: number; alongside: RunPartAlongside }> {
  return run.parts.flatMap((other) => {
    if (other.part === part) return [];
    const plan = stillLeft(other.created, run.earlier?.removalLeft);
    const span = machineSpanOf(other);
    if (plan.length === 0 || !span) return [];
    const laterParts = laterPartsOf(run.parts, other.part);
    return [
      {
        part: other.part,
        alongside: {
          plan,
          span,
          ...(Object.keys(stamps).length > 0 ? { removalStamps: stamps } : {}),
          ...(laterParts.length > 0 ? { laterParts } : {}),
        },
      },
    ];
  });
}

/** Where the records no removal reaches are found: said out of reach and no more, nothing found them. */
const listedWords = (): string =>
  `${sweepOptionWords('--sweep-list')} names, by Id and name, what the run's user created on those ` +
  "objects then and nothing ties to the run: delete in the org those that are the run's";

/**
 * Of the records of the run a call may have written before its answer was
 * lost, those no removal reaches. The rows looked for and found, by it or by
 * an earlier one, go with the run's, as do those of a job under way once it
 * has ended, and of a call the org may still be running once it is over.
 */
function outOfReachOf(summary: RunSummary, reconciled: InFlightReconciliation | undefined): number {
  const { mayHaveBeenWritten, remapTable } = summary.result;
  const unnamed = mayHaveBeenWritten?.map(({ objectApiName, sourceIds }) => ({
    objectApiName,
    sourceIds: sourceIds.filter((id) => remapTable[id] === undefined),
  }));
  return unreachableAfter(unnamed, reconciled) - rowsInJobs(reconciled) - rowsUnderway(reconciled);
}

/**
 * The span a removal reads the run's records against, as the wizard passes a
 * history entry's: as the target dated it. A run the target did not date
 * ends when it was recorded, read on the org's clock as its journal kept it,
 * or, of one that kept none, as the removal starts. One that has no end of
 * its own, killed or its window closed, ends as a part of a run cut and taken
 * up does, by the lines it wrote in its journal ({@link spanToTakeOf}), and
 * the calls it was killed during by when they landed: what someone changed
 * since stays.
 *
 * With who last modified its records, and what someone had changed of those it
 * wrote to again: where the summary keeps neither, as its journal says them.
 */
async function spanOfTheRun(
  summary: Pick<RunSummary, 'journal' | 'part' | 'elapsedMs' | 'finishedAt' | 'result'>,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<RunPartTaken['span']> {
  const { journal, finishedAt } = summary;
  const { writtenBetween, remapInJournal, changedAsItWrote } = summary.result;
  const said =
    (!writtenBetween || remapInJournal) && journal !== undefined && existsSync(journal)
      ? await runPartsSaid(journals.linesAt(journal)).catch(() => [])
      : [];
  const own = said.length === 1 ? said[0] : said.find(({ part }) => part === summary.part);
  const counted = writtenBetween?.lastModified;
  const lastModified = [
    ...(counted ?? []),
    ...(own?.lastModified ?? []).filter(({ before }) => !counted || before !== undefined),
  ];
  const modified = lastModified.length > 0 ? { lastModified } : {};
  if (writtenBetween) return { ...spanDatedOf(writtenBetween), ...modified };
  if (journal !== undefined && existsSync(journal)) {
    const end = await journals.lastEndAt(journal);
    const parts = !end || end.status === 'interrupted' ? await runPartsOf(journal, journals) : [];
    const span = parts.length === 1 ? spanToTakeOf(parts[0]) : undefined;
    if (span) return span;
  }
  return {
    runDurationMs: summary.elapsedMs,
    ...(finishedAt ? { runRecordedAt: new Date(finishedAt) } : {}),
    ...recordedAhead(summary, journals),
    ...(changedAsItWrote ? { changedAsItWrote } : {}),
    ...modified,
  };
}

/**
 * What one removal takes of a run, as `removeRunRecords` is handed it: the
 * first part, those that go with it, each with its own span and what the
 * parts after it wrote, and the run's other parts, left where they are but
 * for what its deletes restamp. Of the journal of a run cut and taken up,
 * every part with records left in `plan`; of one part's summary, that part,
 * and what earlier removals of the others left, held most often by this
 * part's own. Of a run of one part, or one whose journal is gone, `plan`
 * alone. A part of the journal whose lines say no date is read over the run's
 * whole window, `span`. Exported so it can be tested.
 */
export function partsTaken(
  run: Pick<RunInParts, 'parts' | 'part' | 'earlier'> | undefined,
  removal: {
    plan: readonly ForgeRunObjectRecords[];
    /** The span of the run, or of the summary's part, as its summary dates it. */
    span: RunPartTaken['span'];
    /** Whether it is the removal of one part's summary, rather than of the journal. */
    ofItsSummary: boolean;
    /** What earlier removals stamped, handed over with the parts left where they are. */
    stamps: Readonly<Record<string, string>>;
    /** Every record the run, or the summary's part, created, whatever its removals took. */
    created: readonly ForgeRunObjectRecords[];
  },
): {
  first: RunPartTaken;
  withParts: Array<{ part: number; taken: RunPartTaken }>;
  alongside: RunPartAlongside[];
} {
  const { plan, span, ofItsSummary, stamps, created } = removal;
  const taken = (
    part: number | undefined,
    ofPart: readonly ForgeRunObjectRecords[],
    partSpan: RunPartTaken['span'],
  ): RunPartTaken => {
    const laterParts = part === undefined ? [] : laterPartsOf(run?.parts ?? [], part);
    const all = run?.parts.find((other) => other.part === part)?.created ?? created;
    return {
      plan: ofPart,
      span: partSpan,
      ...(laterParts.length > 0 ? { laterParts } : {}),
      ofPart: {
        part: runPartName(part),
        created: all.map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length })),
      },
    };
  };
  const others = (left: ReturnType<typeof partsLeft>, orOver?: RunPartTaken['span']) =>
    left.flatMap(({ part, plan: ofPart }) => {
      const partSpan = orOver ? (spanToTakeOf(part) ?? orOver) : machineSpanOf(part);
      return partSpan ? [{ part: part.part, taken: taken(part.part, ofPart, partSpan) }] : [];
    });
  if (!run) return { first: taken(undefined, plan, span), withParts: [], alongside: [] };
  if (!ofItsSummary) {
    const [first, ...withParts] = others(journalPartsOf(run, plan) ?? [], span);
    return { first: first?.taken ?? taken(undefined, plan, span), withParts, alongside: [] };
  }
  const withParts = others(partsLeft(run));
  const went = new Set(withParts.map(({ part }) => part));
  return {
    first: taken(run.part, plan, span),
    withParts,
    alongside:
      run.part === undefined
        ? []
        : otherPartsOf(run, run.part, stamps).flatMap((other) =>
            went.has(other.part) ? [] : [other.alongside],
          ),
  };
}

/**
 * The objects of what the run's other parts left in the org, beside the
 * summary's part: an opportunity among them may sync with a quote of this
 * part, whose lines the platform copied, and the removal takes those copies
 * on an object the part never wrote (`objectsRemovedOf`). None for the
 * journal's own removal, whose plan holds every part, or a run of one part.
 */
function otherPartObjectsOf(
  run: Pick<RunInParts, 'parts' | 'earlier' | 'part'> | undefined,
): string[] {
  if (run?.part === undefined) return [];
  return [
    ...new Set(
      run.parts.flatMap((other) =>
        other.part === run.part
          ? []
          : stillLeft(other.created, run.earlier?.removalLeft).map((o) => o.objectApiName),
      ),
    ),
  ];
}

/**
 * What the file beside a run's journal holds once a removal of one of its
 * summaries has run: what the run's removals left on its records, this one's
 * stamps over them — those it left on the records of every part —, when
 * each of its calls ran, the run's records still to take, and the parts it
 * was asked for. Nothing when it stamped nothing, took nothing, did not say
 * when it ran and was asked for no part not asked for before. Exported so it
 * can be tested.
 */
export function runRemovalsAfter(
  run: Pick<RunInParts, 'key' | 'created' | 'earlier'>,
  taken: {
    stamps: Readonly<Record<string, string>>;
    spans: readonly ForgeRemovalSpan[];
    gone: readonly string[];
    parts: readonly number[];
    /** Of `gone`, what it took for gone at a person's word. */
    accepted?: AcceptedGone;
    /** The jobs of the run it found the org still writing; absent when it could not look. */
    jobs?: readonly ForgeJobUnderway[];
  },
): RunRemovals | undefined {
  const earlier = run.earlier;
  const leaves = { ...relationsLeftAfter(earlier, {}), ...jobsUnderwayAfter(earlier, taken) };
  const asked = [...new Set([...(earlier?.partsRemoved ?? []), ...taken.parts])].sort(
    (a, b) => a - b,
  );
  if (
    Object.keys(taken.stamps).length === 0 &&
    taken.spans.length === 0 &&
    taken.gone.length === 0 &&
    leavesAsBefore(leaves, earlier) &&
    asked.length === (earlier?.partsRemoved?.length ?? 0)
  ) {
    return undefined;
  }
  const gone = new Set(taken.gone.map((id) => id.slice(0, 15)));
  const left = (earlier?.removalLeft ?? idsOf(run.created)).filter(
    (id) => !gone.has(id.slice(0, 15)),
  );
  return {
    tool: 'sandforge-clone',
    version: 1,
    run: run.key,
    removalStamps: { ...earlier?.removalStamps, ...taken.stamps },
    removalSpans: spansOf(earlier?.removalSpans, taken.spans),
    removalLeft: left,
    ...leaves,
    ...(earlier?.sweep ? { sweep: earlier.sweep } : {}),
    ...(earlier?.made ? { made: earlier.made } : {}),
    ...(earlier?.late ? { late: earlier.late } : {}),
    partsRemoved: asked,
    ...acceptedGoneKept(earlier, taken.accepted),
  };
}

/**
 * What a removal of one part of a run is told of the earlier removals of the
 * run, its own and those of the run's other parts and of its journal: their
 * stamps over its own, when each ran, and what its own left. Exported so it
 * can be tested.
 */
export function earlierOfTheRun(
  own: EarlierRemovals | undefined,
  run: EarlierRemovals | undefined,
): EarlierRemovals | undefined {
  if (!run) return own;
  return {
    ...own,
    removalStamps: { ...own?.removalStamps, ...run.removalStamps },
    removalSpans: spansOf(own?.removalSpans, run.removalSpans),
    // The journal's own removal empties the relations every part filled.
    ...(run.relationsLeft === 0 ? { relationsLeft: 0 } : {}),
  };
}

/** What the removals of a run keep beside its journal, for the reading of one of its summaries. */
interface KeptBesideItsJournal {
  file: string;
  /** The records that journal names, which what is left was told among. */
  created: ForgeRunObjectRecords[];
  earlier?: EarlierRemovals;
  /** Why the file there cannot be read, said after its name. */
  unread?: string;
}

/**
 * The journal what a removal took is kept beside too, when it keeps it in
 * `removalsFile` first: the one its summary names, or, given a journal, the
 * one of this machine's folder it is a copy of (`journalCopiedFrom`).
 * Undefined when there is none, or it is that file's own.
 */
async function journalKeptBeside(
  journal: string | undefined,
  removalsFile: string,
  journals: Pick<ForgeRunJournal, 'headAt' | 'pathOf'>,
): Promise<string | undefined> {
  if (journal === undefined || !existsSync(journal)) return undefined;
  return resolvePath(removalsPath(journal)) === resolvePath(removalsFile)
    ? journalCopiedFrom(journal, journals)
    : journal;
}

/**
 * What the removals of a run of one part keep beside its journal, for the
 * removal of a summary saved elsewhere: the journal's own removal keeps there
 * alone what it did. Unread, the removal of the summary planned the records
 * the journal's had taken, and kept as changed since the run one it had
 * written to. Undefined when nothing is kept there apart from the summary's
 * own file.
 */
async function keptBesideItsJournal(
  summary: Pick<RunSummary, 'journal'>,
  removalsFile: string,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
  held: ReadonlyMap<string, string> = new Map(),
): Promise<KeptBesideItsJournal | undefined> {
  const journal = await journalKeptBeside(summary.journal, removalsFile, journals);
  if (journal === undefined) return undefined;
  const file = removalsPath(journal);
  if (!existsSync(file)) return undefined;
  const read = await journals.readAt(journal, 'all');
  if (!read) return undefined;
  const created = journalRemovalPlan(read);
  let text: string;
  try {
    text = held.get(resolvePath(file)) ?? savedText(file);
  } catch (err: unknown) {
    return { file, created, unread: `cannot be read: ${extractErrorMessage(err)}` };
  }
  const kept = readEarlierRemovals(text, runKey(created));
  if ('refusal' in kept) return { file, created, unread: kept.refusal };
  return kept.earlier ? { file, created, earlier: kept.earlier } : undefined;
}

/**
 * Of the records a run created, those its earlier removals left, and what
 * they wrote to them, as `--verify` reads them: from beside the summary, and
 * from beside the run's journal, where a removal of the journal or of the
 * run's other part keeps what it did. What a removal took is not looked for,
 * as the panel verifies what a run's history entry says is left: it read as
 * missing. A file that cannot be read is said, and the verification goes on
 * without it.
 */
export async function leftByEarlierRemovals(
  summary: Pick<RunSummary, 'journal' | 'part'>,
  summaryPath: string,
  created: ForgeRunObjectRecords[],
): Promise<{
  records: ForgeRunObjectRecords[];
  removalStamps?: Readonly<Record<string, string>>;
  unread: string[];
}> {
  const file = removalsPath(summaryPath);
  let text: string | undefined;
  try {
    text = savedText(file);
  } catch {
    // No removal kept anything beside the summary.
  }
  const unread: string[] = [];
  const own = readEarlierRemovals(text, runKey(created));
  if ('refusal' in own) unread.push(`${file} ${own.refusal}`);
  const ownEarlier = 'refusal' in own ? undefined : own.earlier;
  const inParts = await runInPartsOf(summary);
  if (inParts && 'refusal' in inParts) unread.push(inParts.refusal);
  const beside = inParts ?? (await keptBesideItsJournal(summary, file));
  if (beside && 'unread' in beside) unread.push(`${beside.file} ${beside.unread}`);
  const runEarlier = beside && 'earlier' in beside ? beside.earlier : undefined;
  const removalStamps = earlierOfTheRun(ownEarlier, runEarlier)?.removalStamps;
  return {
    records: stillLeft(
      forgeRemovalPlanLeft({ objects: created, removalLeft: ownEarlier?.removalLeft }),
      runEarlier?.removalLeft,
      beside && 'created' in beside ? beside.created : undefined,
    ),
    ...(removalStamps ? { removalStamps } : {}),
    unread,
  };
}

/**
 * {@link earlierOfTheRun} for a run of one part, whose journal names the same
 * records as its summary: what the sweeps of either found is the run's too.
 */
function earlierOfOnePart(
  own: EarlierRemovals | undefined,
  journal: EarlierRemovals | undefined,
): EarlierRemovals | undefined {
  const both = earlierOfTheRun(own, journal);
  if (!both || !journal) return both;
  const made = madeKept(own?.made, journal.made ?? []);
  const late = madeKept(own?.late, journal.late ?? []);
  const sweep = own?.sweep ?? journal.sweep;
  return {
    ...both,
    ...(sweep ? { sweep } : {}),
    ...(made.length > 0 ? { made } : {}),
    ...(late.length > 0 ? { late } : {}),
  };
}

/**
 * Write a JSON file — the removals file, a run's summary — whole or not at
 * all: a process stopped while it wrote would leave half a file, which the
 * next removal refuses. Says why it could not, or nothing once it is written.
 * Exported so it can be tested.
 *
 * @param ownerOnly - Whether only its owner may read it: what a removal
 *   keeps names the run's records and the org, as the run files do. The
 *   summary is the user's, written under their umask, as a shell writes one.
 */
export function writeWhole(path: string, value: unknown, ownerOnly = false): string | undefined {
  const written = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(written, JSON.stringify(value, null, 2) + '\n', {
      encoding: 'utf8',
      ...(ownerOnly ? { mode: OWNER_ONLY_FILE_MODE } : {}),
    });
    if (ownerOnly) shutOwnerOnlySync(written, OWNER_ONLY_FILE_MODE);
    renameSync(written, path);
    return undefined;
  } catch (err: unknown) {
    try {
      rmSync(written, { force: true });
    } catch {
      // Left where it is: the removals file itself is untouched.
    }
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * What each removals file of a run names it by — that beside each of its
 * journals, the one the summary names and the one that is a copy of, and that
 * beside what the removal was given —: the records it created, as `summary`
 * and those journals now say them.
 */
async function recordsByRemovalsFile(
  journals: ForgeRunJournal,
  itsJournals: readonly string[],
  summaryPath: string,
  summary: RunSummary,
): Promise<Map<string, ForgeRunObjectRecords[]>> {
  const files = new Map<string, ForgeRunObjectRecords[]>();
  for (const journal of itsJournals) {
    const whole = await journals.readAt(journal, 'all');
    files.set(resolvePath(removalsPath(journal)), whole ? journalRemovalPlan(whole) : []);
  }
  return files.set(resolvePath(removalsPath(summaryPath)), removalPlan(summary));
}

/**
 * A removals file as its run's own once the run names more records: a Bulk
 * API job of the run ended since the last removal, and what it wrote, found
 * now, is the run's. The file names its run by the records it created, so it
 * was then read as another run's, and replaced with all it said. The records
 * found are added to those left to take. Nothing when it stands as it is.
 */
function withMoreRecords(
  file: string,
  before: readonly ForgeRunObjectRecords[],
  now: readonly ForgeRunObjectRecords[],
): RunRemovals | undefined {
  const run = runKey(now);
  if (run === runKey(before)) return undefined;
  let text: string;
  try {
    text = savedText(file);
  } catch {
    // None there, or one the removal's own reading refuses.
    return undefined;
  }
  const kept = readEarlierRemovals(text, runKey(before));
  if ('refusal' in kept || !kept.earlier) return undefined;
  const { removalLeft, ...rest } = kept.earlier;
  const had = new Set(idsOf(before).map((id) => id.slice(0, 15)));
  const found = idsOf(now).filter((id) => !had.has(id.slice(0, 15)));
  return {
    tool: 'sandforge-clone',
    version: 1,
    run,
    ...rest,
    ...(removalLeft ? { removalLeft: [...removalLeft, ...found] } : {}),
  };
}

/** Keep a removals file its run's own ({@link withMoreRecords}). Says why it could not, or nothing. */
function keptOnWithMoreRecords(
  file: string,
  before: readonly ForgeRunObjectRecords[],
  now: readonly ForgeRunObjectRecords[],
): string | undefined {
  const kept = withMoreRecords(file, before, now);
  const failure = kept && writeWhole(file, kept, true);
  return failure === undefined
    ? undefined
    : `What earlier removals left on the run's records could not be kept on in ${file} ` +
        `(${failure}): this removal may keep a record they wrote to as changed since the run, ` +
        'which --include-changed then deletes.';
}

/**
 * Keep beside the journal of a run of one part what a removal of one of its
 * summaries took ({@link journalRemovalsAfter}), as the removal of the journal
 * keeps it there: what this machine left in the org is read from the
 * journals and the file beside each (`sandforge audit --left`, Reports), and
 * the run, taken back from a summary saved anywhere, read as left. Nothing
 * for a summary that names no journal, or one not on this machine, nor for
 * the journal's own removal, whose file it is; for that of a copy of it,
 * beside the one of the journals folder. Says why it could not, or nothing
 * once it is kept. Exported so it can be tested.
 *
 * @param journal - The journal the summary names.
 * @param removalsFile - The file the removal kept what it did in, beside what it was given.
 * @param taken - What it stamped, when it ran, what it deleted or found gone, and how it ended.
 */
export async function keepBesideItsJournal(
  journal: string | undefined,
  removalsFile: string,
  taken: Parameters<typeof journalRemovalsAfter>[1],
  journals: Pick<ForgeRunJournal, 'readAt' | 'headAt' | 'pathOf'> = nodeRunJournal(journalDirOf()),
): Promise<string | undefined> {
  const own = await journalKeptBeside(journal, removalsFile, journals);
  if (own === undefined) return undefined;
  const file = removalsPath(own);
  const notKept = (why: string): string =>
    `What this removal deleted could not be kept beside the run's journal, in ${file} (${why}): ` +
    `${nameOf('sandforge-audit')} --left and a --remove of the journal read the run's records as ` +
    'still there.';
  try {
    const read = await journals.readAt(own, 'all');
    if (!read) return notKept('the journal does not read');
    const created = journalRemovalPlan(read);
    const key = runKey(created);
    let text: string | undefined;
    try {
      text = readFileSync(file, 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') throw err;
    }
    const before = readEarlierRemovals(text, key);
    // A file there the command did not write is not overwritten, as beside a summary.
    if ('refusal' in before) return `${file} ${before.refusal}`;
    const after = journalRemovalsAfter(
      { key, created, ...(before.earlier ? { earlier: before.earlier } : {}) },
      taken,
    );
    const failure = after ? writeWhole(file, after, true) : undefined;
    return failure !== undefined ? notKept(failure) : undefined;
  } catch (err: unknown) {
    return notKept(extractErrorMessage(err));
  }
}

/**
 * Remove from its target the records a run created, from the summary the run
 * printed with `--json`: the removal the wizard runs on a run of its History
 * (`removeRunRecords`), on the plan it reads from a history entry, dated by
 * the target's own dates of the run's writes. Exported so it can be tested.
 *
 * The summary, and what earlier removals of it kept beside it, are read and
 * checked before any org is contacted; then the target is typed, and refused
 * unless it is a sandbox and the org the run wrote to. What the removal left
 * on the run's records is kept beside the summary for the next one. Exits 0
 * when every record planned went, deleted or found gone,
 * {@link RECORDS_LEFT_EXIT} when some stayed, 2 on a bad command line or a
 * summary or removals file that cannot be read, 1 when the removal could not
 * run.
 *
 * The lock of the run's journal is held while the removal deletes, and let
 * go once it ends, however it ends: a run that would take the journal up
 * meanwhile is refused, the removal named. Given a copy of that journal, it
 * holds the one of the journals folder too, which the run itself writes.
 */
export async function removeMain(argv: string[] = process.argv): Promise<void> {
  const held: Array<{ release(): void }> = [];
  try {
    await removeUnderItsLock(argv, held);
  } finally {
    for (const lock of held) lock.release();
  }
}

/** {@link removeMain}, each lock kept in `held` once taken. */
async function removeUnderItsLock(argv: string[], held: Array<{ release(): void }>): Promise<void> {
  const t0 = Date.now();
  const args = parseRemoveArgs(argv);
  // In --json mode stdout carries the outcome alone, for a parser to read.
  const say = (line: string): void => (args.json ? console.error : console.log)(saidLine(line));

  const text = textNamedBy('--remove', args.summaryPath);
  let read = await runSummaryOfFile(args.summaryPath, text, args.target);
  if ('refusal' in read) {
    process.stderr.write(`--remove ${args.summaryPath} ${saidLine(read.refusal)}\n`);
    process.exit(2);
  }
  // A run still writing its journal is no run to take back: its records would
  // be deleted under it as it goes on, and what it writes after never offered
  // for removal. Refused before any org is reached, its preview too, the run
  // named as the lock it holds on its journal names it. The removal itself
  // takes that lock for as long as it deletes: a --resume given meanwhile,
  // from this terminal, another or VS Code, went on writing under it.
  const writingRefusal = (writing: ForgeRunLockHolder): RunRefusal => ({
    code: RUN_WRITING,
    message:
      `${forgeRunWritingWords(writing)}. A removal now would delete under it what it goes on ` +
      `writing: ${forgeRunStopWords(writing)}, then run the removal. Nothing was read or deleted.`,
  });
  const journalsHere = nodeRunJournal(journalDirOf());
  const itsJournal = read.summary.journal;
  /** The journal of the folder the one it is given is a copy of: the one the run writes. */
  const copiedFrom =
    itsJournal === undefined ? undefined : await journalCopiedFrom(itsJournal, journalsHere);
  const toHold = [itsJournal, copiedFrom].filter((journal) => journal !== undefined);
  if (args.preview) {
    for (const journal of toHold) {
      const writing = forgeRunWriting(journal);
      if (writing) refuseBeforeAnyRead(writingRefusal(writing));
    }
    return previewRemoval(args, read.summary, say, t0, argv.slice(2));
  }
  if (args.acceptUnreadJobs) {
    // A word for no job of the run settled nothing of it, and the removal said nothing of it.
    const jobs = toHold
      .filter((journal) => existsSync(journal))
      .flatMap((journal) => journalsHere.openCallsAt(journal));
    refuseJobsNotNamed(args.acceptUnreadJobs, { jobs }, true);
  }
  for (const journal of toHold) {
    const taken = lockForgeRun(journal, {
      journalId: basename(journal).replace(/\.ndjson$/, ''),
      ranFrom: 'commandLine',
      target: args.target,
      removes: true,
    });
    if ('busy' in taken) refuseBeforeAnyRead(writingRefusal(taken.busy));
    held.push(taken.lock);
  }
  /** The org, reached once: before the plan when the run's journal has calls to look for. */
  let reached: { session: SfOrg; conn: Connection; org: TypedOrg } | undefined;
  /**
   * Every request the removal sent the target, as the org counts them, from
   * the `sf` commands that loaded it to its last delete: none until it is
   * reached. Its `--json` said nothing of them, and a removal of a large run
   * costs more of the day's requests than the run did.
   */
  let requestsSent: () => number = () => 0;
  const reach = async (): Promise<{ session: SfOrg; conn: Connection; org: TypedOrg }> => {
    if (!reached) {
      const session = await loadOrg(args.target);
      const conn = makeConn(session);
      requestsSent = countRequests(conn);
      reached = { session, conn, org: await typeRunOrg(conn, args.target, 'delete') };
    }
    return reached;
  };
  // The insert calls the run had under way when it stopped, their answer
  // never kept: looked for in the target before the removal is planned, and
  // what it holds of them kept in the journal as the run's, removed with the
  // rest. A run killed during a call left that call's records behind. Given a
  // copy of the journal, in the one it is a copy of too, each for its own
  // open calls: read for the copy alone, once the org had not answered for the
  // other, the records of the call were never named there.
  let reconciled: InFlightReconciliation | undefined;
  const withCallsOpen = toHold.filter(
    (journal) => existsSync(journal) && journalsHere.callsInFlightAt(journal) > 0,
  );
  if (withCallsOpen.length > 0) {
    const { conn, org } = await reach();
    if (read.summary.targetOrgId !== undefined && !sameRecord(read.summary.targetOrgId, org.id)) {
      refuseBeforeAnyRead(await otherOrgCloneRefusal(args.target, read.summary, 'delete'));
    }
    const recordsOf = (summary: RunSummary) =>
      recordsByRemovalsFile(journalsHere, toHold, args.summaryPath, summary);
    const had = await recordsOf(read.summary);
    // Told by the summary of the run alone: a copy of its journal names what
    // an earlier removal took, which the org no longer holds.
    const heard = runOfSummary(args.summaryPath)?.heard;
    await settleUnreadJobs(args.acceptUnreadJobs, jsforceBulk(conn));
    for (const journal of withCallsOpen) {
      const found = await journalsHere
        .reconcileAt(
          journal,
          inFlightTargetOf(
            conn,
            runsBesideClone({ organizationId: org.id, alias: args.target, journal }),
          ),
          heard,
        )
        .catch((err: unknown) => {
          if (!(err instanceof JournalUnwrittenError)) throw err;
          return refuseBeforeAnyRead(removalNotKept(journal, err));
        });
      if (journal === itsJournal) reconciled = found;
    }
    for (const line of reconciled ? inFlightLines(reconciled, args.target, 'removal') : []) {
      say(line);
    }
    // What a job that ended wrote is in the journal, whichever row each
    // record is: removed with the run's. Live, the line said the journal
    // named none of 2 522 rows whose 2 520 records it named. A job the org
    // has not ended is said on its own line, with what it may still write:
    // live, the line said the rows of a job open, nothing processed, stayed.
    const unnamed =
      (reconciled ? unnamedUncertainRows(reconciled) : 0) -
      rowsInJobs(reconciled) -
      rowsUnderway(reconciled);
    if (unnamed > 0) {
      say(
        `  the journal names none of the ${unnamed} row(s) that may be in ${args.target}: they ` +
          `stay, and ${sweepOptionWords('--sweep-list')} shows what the run's user created in ` +
          "the run's window",
      );
    }
    read = await runSummaryOfFile(args.summaryPath, savedText(args.summaryPath), args.target);
    if ('refusal' in read) {
      process.stderr.write(`--remove ${args.summaryPath} ${saidLine(read.refusal)}\n`);
      process.exit(2);
    }
    for (const [file, has] of await recordsOf(read.summary)) {
      const notKept = keptOnWithMoreRecords(file, had.get(file) ?? [], has);
      if (notKept !== undefined) process.stderr.write(`${saidLine(notKept)}\n`);
    }
  }
  let { summary } = read;
  // The run's records go from the org it wrote to, and from no other. A
  // summary that names that org by its id is checked against the org's own
  // once it answers, whatever alias names it now; one printed before the
  // summary carried the id has its alias alone.
  if (summary.targetOrgId === undefined && summary.target !== args.target) {
    process.stderr.write(
      `The run wrote to ${summary.target}, and its records are deleted from that org only: give ` +
        `--target ${summary.target}.\n`,
    );
    process.exit(2);
  }

  const unreachable = outOfReachOf(summary, reconciled);
  /** The Bulk API jobs of the run the org has not ended: what they write is there after this removal. */
  const underway = jobsStillWriting(reconciled);
  const unreadJobs = unreadJobsIn(underway);
  /** The same, for what this removal keeps: nothing is known of them without the run's journal. */
  const itsJobs = itsJournal !== undefined && existsSync(itsJournal) ? { jobs: underway } : {};
  /** The calls of the run the org may still be running: what they write is there after this removal. */
  const callsUnderway = callsOfTheAnswer(reconciled);
  /** How a removal that ended on `status` ends, what the org is still writing for the run counted. */
  const whileItWrites = (status: ForgeUndoStatus): ForgeUndoStatus =>
    removalStatusWithCalls(removalStatusWithJobs(status, underway), callsUnderway);
  /** Records of the run an earlier removal of this summary took: not planned again. */
  let removedEarlier = 0;
  /** What the sweep found, said before its first delete: what it took, and what it listed and kept. */
  let sweepListing: ForgeSweepListing | undefined;
  /** What the removal muted of the target's automation, asked with --mute-automation. */
  let mutedAutomation: MutedAutomation | undefined;
  /** Why it stopped for objects its user may not delete, once it did. */
  let undeletableRefused: RunRefusal | undefined;
  /** Of a run cut and taken up, its parts not removed yet whose records may hold what it kept. */
  let keptForParts: Array<{ part: number; objects: string[] }> = [];
  /**
   * Whether a sweep of the run could not tell the window it wrote in once
   * this removal ended: a sweep is then refused, and none is offered.
   */
  let windowUntold = false;
  /** The names of the users the result says it read as the target's automation; `--json` gives their Ids. */
  let userNames: Record<string, string> | undefined;
  /** Of a run cut and taken up, removed by one of its summaries: what its other parts still hold. */
  let otherPartsLeft: OtherPartsLeft | undefined;
  /** Of a part that took a run up: the run's journal, when it does not tell the other parts here. */
  let otherPartsUnread: OtherPartsUnread | undefined;
  /** Whether the run was cut and taken up: its journal says two parts or more. */
  let ranInParts = false;
  /**
   * Of a run cut and taken up, removed by one of its summaries: what the
   * automation alone held of the summary's own part, and, part by part, of
   * what an earlier removal of another part left, which it took up too: what
   * holds what it kept of those is that part's sweep's to take, not this
   * summary's.
   */
  let byPart: HeldByPart | undefined;
  /** What holds the records of the run it kept, and what takes them. */
  const heldLines = (objects: ForgeUndoObjectResult[]): string[] =>
    heldByPartsLines(objects, byPart, {
      sweep: args.sweep,
      windowUntold,
      inParts: ranInParts,
      includeChanged: args.includeChanged,
    });
  /** What the run's other parts still hold, or that it is not known, and what deletes it. */
  const otherPartsLines = (): string[] => [
    ...otherPartsLeftLines(otherPartsLeft, argv.slice(2)),
    ...otherPartsUnreadLines(otherPartsUnread, argv.slice(2)),
  ];
  /**
   * @param removalsFile - Where what the removal left on the run's records
   *   was kept, when it was.
   * @param sweep - What the sweep did, when one ran.
   * @param relations - What became of the relations of contacts the target
   *   held whose empty fields the run filled, when it had some to empty.
   */
  const output = (
    status: ForgeUndoStatus,
    objects: ForgeUndoObjectResult[],
    orgId?: string,
    removalsFile?: string,
    sweep?: ForgeSweepResult,
    relations?: ForgeRelationsGivenBack,
  ) => {
    const stillRunning = callsUnderwayWords(callsUnderway, args.target, AGAIN);
    if (args.json) {
      process.stdout.write(
        JSON.stringify(
          {
            tool: 'sandforge-clone',
            version: 1,
            action: 'remove',
            summary: args.summaryPath,
            target: args.target,
            ...(orgId ? { targetOrgId: orgId } : {}),
            includeChanged: args.includeChanged,
            result: {
              status,
              planned: objects.reduce((sum, o) => sum + o.planned, 0),
              objects,
              ...(unreachable > 0 ? { mayHaveBeenWritten: unreachable } : {}),
              ...callsBesideOf(reconciled),
              ...(removedEarlier > 0 ? { removedEarlier } : {}),
              ...(sweep ? { sweep } : {}),
              ...(sweepListing ? { sweepListing } : {}),
              // Of a clone of the whole org removed without its sweep, as
              // the panel's removal says it: what the target's automation
              // made during the run stays.
              ...(wholeOrgSweepLine(summary, args) !== undefined
                ? { wholeOrgNotSwept: true as const }
                : {}),
              ...(mutedAutomation ? { mutedAutomation } : {}),
              ...(keptForParts.length > 0 ? { heldByOtherParts: keptForParts } : {}),
              ...(otherPartsLeft ? { otherPartsLeft } : {}),
              ...(otherPartsUnread ? { otherPartsUnread } : {}),
              ...(underway.length > 0 ? { underway } : {}),
              ...(relations ? { relations } : {}),
              ...(callsUnderway.length > 0 ? { callsUnderway } : {}),
            },
            ...unreadJobs,
            ...(removalsFile ? { removalsFile } : {}),
            apiRequests: { sent: requestsSent() },
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        ) + '\n',
      );
      for (const line of heldLines(objects)) console.error(saidLine(line));
      for (const line of notVisibleLines(objects, args.target, relations))
        console.error(saidLine(line));
      for (const line of heldByOtherPartsLines(keptForParts)) console.error(saidLine(line));
      for (const line of otherPartsLines()) console.error(saidLine(line));
      for (const line of jobsStillWritingWords(underway, AGAIN)) console.error(saidLine(line));
      for (const line of unreadJobsLines(unreadJobs)) console.error(saidLine(line));
      for (const line of stillRunning) console.error(saidLine(line));
      return;
    }
    // A sweep alone took none of the run's records: only its own lines are said.
    if (objects.length > 0 || relations || !sweep) {
      for (const line of removalLines(status, objects, unreachable, userNames))
        console.log(saidLine(line));
    }
    for (const line of relationsGivenBackWords(relations)) console.log(saidLine(line));
    if (sweep) for (const line of sweepLines(sweep, userNames)) console.log(saidLine(line));
    for (const line of heldLines(objects)) console.log(saidLine(line));
    for (const line of notVisibleLines(objects, args.target, relations))
      console.log(saidLine(line));
    for (const line of heldByOtherPartsLines(keptForParts)) console.log(saidLine(line));
    for (const line of otherPartsLines()) console.log(saidLine(line));
    for (const line of jobsStillWritingWords(underway, AGAIN)) console.log(saidLine(line));
    for (const line of unreadJobsLines(unreadJobs)) console.log(saidLine(line));
    for (const line of stillRunning) console.log(saidLine(line));
    if (removalsFile) {
      console.log(
        `what this removal left on the run's records is kept in ${removalsFile}, ` +
          'which the next --remove of this summary reads',
      );
    }
    console.log(`\ndone in ${elapsedSince(t0)}ms`);
  };

  /**
   * End a removal with nothing of the run to take, in `words`: a success,
   * unless the org is still writing for the run, by a job or by a call, which
   * it says in their place, or another part of the run holds records, which
   * `inParts` tells, or may, its journal unread.
   */
  const endWithNothing = (words: string, inParts: RunInParts | undefined): void => {
    otherPartsLeft = otherPartsLeftOf(inParts, summary.journal);
    const others = otherPartsLeft ?? otherPartsUnread;
    const itself = whileItWrites('success');
    if (itself === 'success') say(ofThisPartAlone(words, others));
    const status = statusBeside(itself, others);
    output(status, []);
    if (status !== 'success') process.exit(RECORDS_LEFT_EXIT);
  };

  const created = removalPlan(summary);
  // A run that created nothing may have filled relations the target held.
  const filledSome = relationsToEmpty(summary.result, undefined).length > 0;
  // A sweep, or its listing, looks for what the target's automation made all
  // the same: a run that only wrote over records, or lost the answer of its
  // calls, ended here as a success, and nothing said it had listed nothing.
  if (created.length === 0 && !filledSome && !args.sweep && !args.sweepList) {
    const ofItsRun = await partsReadOf(summary);
    otherPartsUnread = otherPartsUnreadOf(summary, ofItsRun);
    endWithNothing(NOTHING_CREATED, ofItsRun);
    return;
  }

  // What earlier removals of this summary left on the run's records, which the
  // wizard keeps in the run's history and the command beside the summary.
  // Unread, a second removal would take what the first wrote to a record it
  // left — a status given back, an amount its deleted children changed — for
  // a change since the run, and keep the record. Read and checked before any
  // org is contacted, as the summary is.
  const run = runKey(created);
  const removalsFile = removalsPath(args.summaryPath);
  let removalsText: string | undefined;
  try {
    removalsText = savedText(removalsFile);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      process.stderr.write(`${removalsFile} cannot be read: ${saidThrown(err)}\n`);
      process.exit(2);
    }
  }
  const before = readEarlierRemovals(removalsText, run);
  if ('refusal' in before) {
    process.stderr.write(`${removalsFile} ${saidLine(before.refusal)}\n`);
    process.exit(2);
  }
  const { otherRun, earlier: ownEarlier } = before;
  // A run cut and taken up: what the removals of its other parts, and of its
  // journal, left on its records is read too, kept beside its journal.
  const inParts = await partsReadOf(summary);
  otherPartsUnread = otherPartsUnreadOf(summary, inParts);
  ranInParts = inParts !== undefined || otherPartsUnread !== undefined;
  /** The run in its parts, for the removal below. */
  const itsParts: RunInParts | undefined = inParts;
  const ofTheRun =
    inParts && resolvePath(removalsFile) !== resolvePath(inParts.file) ? inParts : undefined;
  // Of a run of one part, or of a copy of its journal, what the removals of its journal did.
  const beside = ofTheRun ? undefined : await keptBesideItsJournal(summary, removalsFile);
  const earlier = ofTheRun
    ? earlierOfTheRun(ownEarlier, ofTheRun.earlier)
    : earlierOfOnePart(ownEarlier, beside?.earlier);

  say(`sandforge clone --remove  ${args.summaryPath}  from ${args.target}`);
  if (beside?.unread !== undefined) say(`${beside.file} ${beside.unread}`);
  const sweepOff = wholeOrgSweepLine(summary, args);
  if (sweepOff !== undefined) say(sweepOff);
  // What earlier removals took is not planned again, as the panel plans only
  // what a run's history entry says is left (`forgeRemovalPlanLeft`).
  const ownPlan = forgeRemovalPlanLeft({
    objects: created,
    removalLeft: ownEarlier?.removalLeft,
  });
  const itsJournals = ofTheRun ?? beside;
  const plan = stillLeft(ownPlan, itsJournals?.earlier?.removalLeft, itsJournals?.created);
  const count = (objects: readonly ForgeRunObjectRecords[]): number =>
    objects.reduce((sum, object) => sum + object.ids.length, 0);
  removedEarlier = count(created) - count(plan);
  if (count(created) > count(ownPlan)) {
    say(
      `${count(created) - count(ownPlan)} record(s) deleted by an earlier --remove of this summary`,
    );
  }
  if (count(ownPlan) > count(plan)) {
    say(
      `${count(ownPlan) - count(plan)} record(s) deleted by an earlier --remove of the run's ` +
        (ofTheRun ? 'other part or of its journal' : 'journal'),
    );
  }
  // What an earlier removal of another part of the run was asked for and
  // left, its records held by this part's: taken once this part's are gone.
  const leftByOtherParts = ofTheRun ? partsLeft(ofTheRun) : [];
  // Asked to take what changed since the run, a removal reads again the sets
  // the target's duplicate rules made of the run's records, whatever is left
  // of them: an earlier removal may have kept one as changed since the run,
  // which no plan names. Live, a set kept so stayed in the org, empty, and
  // the second removal, with --include-changed, said nothing was left.
  const setsAgain =
    args.includeChanged && created.length > 0 && summary.result.runUserId !== undefined;
  /** The relations it empties again of what the run filled. */
  const toEmpty = relationsToEmpty(summary.result, earlier);
  // A sweep, or its listing, still has the run's window to look in.
  if (
    plan.length === 0 &&
    leftByOtherParts.length === 0 &&
    toEmpty.length === 0 &&
    !args.sweep &&
    !args.sweepList &&
    !setsAgain
  ) {
    // A job an earlier removal found still writing is said no more once it has ended.
    const ended = removalsAfter(run, earlier, { stamps: {}, ...itsJobs });
    const notKept = ended && writeWhole(removalsFile, ended, true);
    if (notKept !== undefined) {
      process.stderr.write(`${removalsFile} could not be written: ${saidLine(notKept)}\n`);
    }
    endWithNothing('nothing left of the run to delete', ofTheRun);
    return;
  }
  const { session, conn, org } = await reach();
  /** The removal's entry in the audit trail, with --audit; one operation id for the process. */
  const audited = new Map([[org.id, { alias: args.target, username: session.username }]]);
  const operationId = `sandforge-clone-${randomUUID()}`;
  /** The removal's mute, planned from what it read; its lease is taken before the first delete. */
  let removalMute: RunMute | undefined;
  const recordRemoval = (run: Omit<WriteRun, 'action' | 'module' | 'operationId' | 'orgId'>) =>
    recordCliRun(args.audit, audited, {
      action: 'cleanup_delete',
      module: 'forge',
      operationId,
      orgId: org.id,
      ...run,
      ...(mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
    });
  // A listing deletes nothing; a removal and a sweep delete, and a
  // production org is refused before either reads anything.
  const refusal = args.sweepList ? undefined : productionRefusal(args.target, org, 'remove');
  if (refusal) endRefused({ code: 'PRODUCTION_TARGET', message: refusal });
  if (summary.targetOrgId !== undefined && !sameRecord(summary.targetOrgId, org.id)) {
    refuseBeforeAnyRead(await otherOrgCloneRefusal(args.target, summary, 'delete'));
  }
  if (args.acceptNotVisible) {
    // A record sharing hides from the user is found nowhere too, and is there.
    const unseen = await unseenIn(removalOrg(conn, 'sandforge clone --remove'), args.target);
    if (unseen !== undefined) {
      endRefused({
        code: 'NOT_VISIBLE_UNPROVEN',
        message:
          `${ACCEPT_NOT_VISIBLE}: ${unseen}: a record of the run it cannot see may still be in ` +
          'the org. Run the same command as a user who has View All Data. Nothing was deleted.',
      });
    }
  }
  /** The summary as given, when it said no window of its own: dated from its journal, if at all. */
  const undated = summary.result.writtenBetween === undefined ? summary : undefined;
  summary = await datedFromItsJournal(conn, summary);

  // What other removals dated anew of the run's records, and what this one does of theirs.
  const dates = datesIn(org.id);

  // Read only for a sweep, or its listing.
  const sweepTies = (): Promise<SweepTies> =>
    summarySweepTies(org.id, args.target, summary, created, earlier, ofTheRun);

  if (args.sweepList) {
    // What a sweep would delete, read and said; nothing is deleted, the
    // run's own records included.
    let asked: SweepParts | undefined;
    const listing = await listSweep(
      givenBackHere(dates.reading(sweepOrgOf(conn, 'sandforge clone --sweep-list'))),
      await cliSweepInput(conn, args.target, summary, created, await sweepTies(), {
        ofTheRun,
        ...(args.sweepUser !== undefined ? { user: args.sweepUser } : {}),
      }),
      earlier?.removalSpans ?? [],
      { includeChanged: args.includeChanged, ...sweepClassOptions(args) },
      (parts) => {
        asked = parts;
      },
    );
    // The sweep of the same line goes with the removal, which takes what an
    // earlier one left of another part: read here for what it would keep of it.
    const goes = leftByOtherParts.length > 0 ? await goesWithRemoval(asked?.wouldTake) : undefined;
    // Read before a sweep, with what --sweep-late and --sweep-untied would
    // take: on stderr with --json, stdout carrying the listing alone. Said
    // only without it, a list read before a sweep lost the warning that what
    // a person made by hand as the run's user reads as the automation's.
    for (const line of sweepListingLines(listing, args.target, args, true)) say(line);
    const hint = sweepUserHint(listing.refusal, {
      kept: summary.result.runUserId !== undefined,
      given: args.sweepUser !== undefined,
      target: args.target,
    });
    if (hint !== undefined) say(hint);
    for (const line of otherPartsSweepLines(ofTheRun, listing, goes)) say(line);
    if (args.json) {
      process.stdout.write(
        JSON.stringify(
          {
            tool: 'sandforge-clone',
            version: 1,
            action: 'sweep-list',
            summary: args.summaryPath,
            target: args.target,
            targetOrgId: org.id,
            listing,
            apiRequests: { sent: requestsSent() },
            elapsedMs: elapsedSince(t0),
          },
          null,
          2,
        ) + '\n',
      );
    } else {
      console.log(`\ndone in ${elapsedSince(t0)}ms`);
    }
    // A list a sweep would be refused for, or would leave some of, ends as
    // that sweep does: ending 0, it read as a list of what would go. So does
    // one of a run the org may still write for, or that another part holds.
    const others = otherPartsLeftOf(inParts, summary.journal, goes) ?? otherPartsUnread;
    const also = [
      ...(whileItWrites('success') === 'success' ? [] : ['the org may still write for the run']),
      ...(others ? ['another part of the run holds records, or may'] : []),
    ];
    const stays = sweepListStaysLine(listing, also);
    if (stays) say(stays);
    if (sweepListLeaves(listing, also)) process.exit(RECORDS_LEFT_EXIT);
    return;
  }
  const runUserId = summary.result.runUserId;

  // Ctrl-C stops the removal, or the sweep, before its next call to the org,
  // as Cancel does in the panel: an order the removal set to Draft for its
  // delete gets its status back on the way out, where a process killed
  // outright left it a draft. A SIGTERM or a SIGHUP stops it the same way.
  const stop = new AbortController();
  const interrupt = (): void => stop.abort();
  // The removal is said first; what the target runs as its records go is
  // asked about once the sweep has read what it takes, below.
  /**
   * Whether the removal takes records of the run: this part's, what another's
   * left, or the sets its records went in, read again (`setsAgain`); or
   * empties relations it filled again.
   */
  const takesRecords =
    plan.length > 0 || leftByOtherParts.length > 0 || setsAgain || toEmpty.length > 0;
  if (plan.length > 0 || leftByOtherParts.length > 0) {
    sayThePlan();
  } else if (setsAgain) {
    say(
      "nothing left of the run's own records to delete: the duplicate record sets the target's " +
        'rules made of them are read again, and deleted though changed since the run',
    );
    for (const line of relationsPlanLines(toEmpty)) say(line);
  } else if (toEmpty.length > 0) {
    say('nothing left of the run to delete, only what it filled to empty again');
    for (const line of relationsPlanLines(toEmpty)) say(line);
  } else if (whileItWrites('success') === 'success') {
    say(
      ofThisPartAlone(
        created.length === 0 ? NOTHING_CREATED : 'nothing left of the run to delete',
        otherPartsLeftOf(ofTheRun, summary.journal) ?? otherPartsUnread,
      ),
    );
  }

  // The sweep goes in three parts around the run's records, as the panel's
  // does (`sweepParts`): before them, what the target's automation made for
  // the run that neither goes with them nor waits for them — a record it hung
  // under one of them after the run's last write would otherwise hold it back
  // as a record that stays; with them, in cascade, what hangs from them; after
  // them, what one of them points at through a lookup the org restricts the
  // delete by, an asset a case of the run names. The removal makes the first
  // once it has read the run's records: a child it deletes under one of them
  // restamps that record when a roll-up counts it, which read afterwards was a
  // change since the run.
  const parts = args.sweep
    ? sweepParts(
        givenBackHere(dates.watching(sweepOrgOf(conn, 'sandforge clone --sweep', stop.signal))),
        await cliSweepInput(conn, args.target, summary, created, await sweepTies(), {
          signal: stop.signal,
          ofTheRun,
          ...(args.sweepUser !== undefined ? { user: args.sweepUser } : {}),
        }),
        {
          includeChanged: args.includeChanged,
          // What the earlier removals of the run changed while they ran is no
          // change since the run.
          removalSpans: earlier?.removalSpans ?? [],
          ...sweepClassOptions(args),
          // What it found, said before the first delete: --sweep asked for it.
          approve: async (listing) => {
            sweepListing = listing;
            say('');
            for (const line of sweepListingLines(listing, args.target, args)) say(line);
            const hint = sweepUserHint(listing.refusal, {
              kept: summary.result.runUserId !== undefined,
              given: args.sweepUser !== undefined,
              target: args.target,
            });
            if (hint !== undefined) say(hint);
            for (const line of otherPartsSweepLines(ofTheRun, listing)) say(line);
            return undefined;
          },
        },
      )
    : undefined;

  // The sweep reads what it takes and says it here, before the lease: the
  // lease is held for the deletes alone. It deletes at its turn.
  if (parts) {
    const releaseStop = onStopSignal(interrupt);
    try {
      await parts.ask();
    } finally {
      releaseStop();
    }
    const unsaid = sweepUnsaid(parts, sweepListing);
    if (unsaid) {
      sweepListing = unsaid;
      say('');
      for (const line of sweepListingLines(unsaid, args.target, args)) say(line);
      for (const line of otherPartsSweepLines(ofTheRun, unsaid)) say(line);
    }
  }

  // What the target runs as the records go is read on what the removal and
  // the sweep delete together, before the first delete and before the lease.
  // Read before the sweep, a Flow on an asset the run never wrote refused the
  // sweep's delete after the removal had said that nothing fired. A sweep that
  // goes alone asks too; a Ctrl-C during its read asks nothing.
  const sweptObjects = parts?.takes ?? [];
  if ((takesRecords || sweptObjects.length > 0) && !stop.signal.aborted) {
    await checkTheAutomation(sweptObjects);
    const takes = [...plan.map(({ objectApiName }) => objectApiName), ...sweptObjects];
    // Of another part of the run, or its duplicate record sets alone: records all the same.
    const deletes = { delete: takes.length > 0 ? takes : [DUPLICATE_SET_OBJECT] };
    const staging = await removalStop(args, org, deletes, [], stop);
    if (staging) endRefused(staging);
  }

  // A Ctrl-C during the sweep stops the removal too; with nothing of the run
  // left, the sweep goes alone, under the lease as the removal's would.
  let outcome: RunRemovalOutcome | undefined;
  if (takesRecords) {
    outcome = await removeThePlan();
    // Stopped before its first delete, for objects the user may not delete:
    // nothing was removed.
    if (outcome.stoppedForUndeletable) {
      if (undeletableRefused) endRefused(undeletableRefused);
      process.exit(1);
    }
  } else if (parts) {
    const held = await takeTheLease();
    const releaseStop = onStopSignal(interrupt);
    try {
      await parts.first();
      await parts.afterRemoval();
    } finally {
      releaseStop();
      if (held) {
        mutedAutomation = await held.release();
        for (const line of muteLines(mutedAutomation, args.target)) say(line);
      }
    }
  }
  const sweep = parts?.result();
  if (sweep) {
    recordCliRun(args.audit, audited, {
      action: 'cleanup_delete',
      module: 'forge',
      operationId: `${operationId}-sweep`,
      orgId: org.id,
      outcome: sweep.status === 'refused' ? 'stopped' : sweep.status,
      ...(sweep.status === 'refused' ? { code: 'SWEEP_REFUSED' } : {}),
      objects: sweepAuditObjects(sweep),
      details: sweepAuditDetails(sweep, run),
      // A sweep alone has no entry of the removal's to name its mute.
      ...(!takesRecords && mutedAutomation ? { muted: auditMutedOf(mutedAutomation) } : {}),
    });
  }

  /** What the removal would take, read before a list ends as the sweep that goes with it does. */
  async function goesWithRemoval(
    wouldTake: SweepParts['wouldTake'] | undefined,
  ): Promise<(key: string) => boolean> {
    const taken = partsTaken(itsParts, {
      plan,
      span: await spanOfTheRun(summary),
      ofItsSummary: ofTheRun !== undefined,
      stamps: earlier?.removalStamps ?? {},
      created,
    });
    const read = await readRemoval(
      givenBackHere(dates.reading(removalOrg(conn, 'sandforge clone --sweep-list'))),
      {
        taken,
        inParts: itsParts,
        earlier,
        runUserId: summary.result.runUserId,
        wouldTake,
        relations: relationsFilledOption(toEmpty, summary, ofTheRun ? [] : itsParts?.parts),
        includeChanged: args.includeChanged,
      },
    );
    return goesByRemovalRead(taken, created, read);
  }

  /** What the run would remove said, and what earlier removals left that it does not read as a change. */
  function sayThePlan(): void {
    for (const line of removalPlanLines(summary, plan, args)) say(line);
    for (const line of partsLeftLines(leftByOtherParts)) say(line);
    for (const line of relationsPlanLines(toEmpty)) say(line);
    if (ownEarlier) {
      say(
        `what earlier removals of this summary left on the run's records, read from ` +
          `${removalsFile}, is not a change since the run`,
      );
    } else if (otherRun) {
      say(
        `${removalsFile} is of another run: it is not read, and what this removal leaves on ` +
          'the records, if anything, takes its place',
      );
    }
    if (ofTheRun?.earlier) {
      say(
        `what the removals of the run's other part or of its journal left on its records, read ` +
          `from ${ofTheRun.file}, is no change since the run`,
      );
    } else if (
      beside?.earlier &&
      beside.earlier.removalSpans.length > (ownEarlier?.removalSpans.length ?? 0)
    ) {
      say(
        `what the removals of the run's journal left on its records, read from ${beside.file}, ` +
          'is no change since the run',
      );
    }
  }

  /**
   * What the target runs as the records go, said before the first delete, and
   * asked as the clone asks about what fires as it inserts: a removal deletes,
   * and what runs before or after a delete runs then, with what fires as an
   * activated order is set back to Draft for its delete.
   *
   * @param swept - The objects the sweep deletes records of, read with the
   *   run's own; it sets none of them back to Draft. So are the copies the
   *   platform made of the run's lines on an object the run never wrote,
   *   which the removal takes with its own.
   */
  /**
   * End the removal refused before its first delete, as a refused run ends:
   * its line names its code, and with --json stdout carries it. Refused for a
   * production org, what fires as it deletes, its mute or objects its user
   * may not delete, it said a sentence on stderr and left stdout empty.
   */
  function endRefused(refused: RunRefusal): never {
    recordRemoval({ outcome: 'stopped', code: refused.code });
    return refuseBeforeAnyRead(refused);
  }

  /**
   * End the removal refused, its line and, with --json, stdout naming its
   * code, with no entry in the audit trail: refused for another org than the
   * one the run wrote to, it deleted nothing from either and reads nothing
   * of the run. It said a sentence on stderr and left stdout empty.
   */
  function refuseBeforeAnyRead(refused: RunRefusal): never {
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedRemovalSummary(
          {
            tool: 'sandforge-clone',
            summary: args.summaryPath,
            target: args.target,
            elapsedMs: elapsedSince(t0),
          },
          refused,
        ),
      );
    }
    return process.exit(1);
  }

  async function checkTheAutomation(swept: readonly string[]): Promise<void> {
    const runObjects = [
      ...new Set(
        [...plan, ...leftByOtherParts.flatMap((left) => left.plan)].map(
          (object) => object.objectApiName,
        ),
      ),
    ];
    // The sets the target's duplicate rules made of the run's records among
    // them, which the removal takes when the run kept its user; read again,
    // with none of the run's own records left, they are all it takes.
    const removed = [
      ...new Set([
        ...objectsRemovedOf(runObjects, otherPartObjectsOf(ofTheRun), {
          userKept: runUserId !== undefined,
        }),
        ...(runObjects.length === 0 && setsAgain ? [DUPLICATE_SET_OBJECT] : []),
        ...swept,
      ]),
    ];
    const itsAutomation = removalAutomationOf({
      removed,
      drafted: setBackToDraftOf(runObjects),
      givesBack: toEmpty.length > 0,
    });
    const read = await targetAutomationReader(conn).read(args.target, itsAutomation.reads);
    say('');
    for (const line of itsAutomation.lines(read, args.target)) say(line);
    // Asked to mute, the removal plans it from what it read, and asks only
    // for what still runs; refused, it deletes nothing.
    if (args.muteAutomation) {
      try {
        removalMute = await muteForRun(async () => muteOrgOf(conn), read, {
          writes: itsAutomation.writes,
        });
        mutedAutomation = removalMute.muted;
        for (const line of muteLines(removalMute.muted, args.target)) say(`  ${line}`);
      } catch (err: unknown) {
        if (!isMuteRefusedError(err)) throw err;
        endRefused(err.refusal);
      }
    }
    const automationStop = itsAutomation.refusal(
      removalMute?.automation ?? read,
      args.target,
      // Relayed by a command that does not mute, the mute is not offered.
      removalMute === undefined && relayTakes('--mute-automation'),
    );
    if (automationStop && !args.acceptAutomation) {
      endRefused({ code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop });
    }
  }

  /**
   * The mute's lease, taken before the first delete and given back as the
   * removal ends, whatever it ended on; none once a stop came, or for a
   * removal that mutes nothing. Refused, nothing is deleted.
   */
  async function takeTheLease() {
    const held =
      removalMute?.prepared && !stop.signal.aborted
        ? await removalMute.prepared
            .acquire(`sandforge clone --remove ${operationId}`)
            .catch((err: unknown) => {
              if (!isMuteRefusedError(err)) throw err;
              return endRefused(err.refusal);
            })
        : undefined;
    if (held) mutedAutomation = held.outcome;
    return held;
  }

  /** How the removal of the run's records ended, its sweep aside; of a sweep alone, as one that took all it had. */
  function endedAs(removal: RunRemovalOutcome | undefined): ForgeUndoStatus {
    if (!removal) return whileItWrites('success');
    return whileItWrites(
      removalStatusWithRelations(
        removalStatus(removal.objects, removal.cancelled === true),
        removal.relations,
      ),
    );
  }

  /** The removal of what is left of the run, its sweep first, recorded as it always was. */
  async function removeThePlan(): Promise<RunRemovalOutcome> {
    // The lease, taken right before the first write, once every question is
    // answered: the removal asks what to do of the records its user may not
    // delete once it has read them, and a lease taken before it kept the sets
    // assigned while the question stayed open, for nothing once it was answered
    // no. A stop before then assigns nothing.
    let held: HeldMute | undefined;
    const releaseStop = onStopSignal(interrupt);
    const runSpan = await spanOfTheRun(summary);
    // The parts of the run it takes, as one: of the journal of a run cut and
    // taken up, every part with records left; of one part's summary, that part
    // and what earlier removals of the others left. Each is read against its
    // own span, and their records go together, children before their parents
    // whichever part wrote them.
    const { first, withParts, alongside } = partsTaken(itsParts, {
      plan,
      span: runSpan,
      ofItsSummary: ofTheRun !== undefined,
      stamps: earlier?.removalStamps ?? {},
      created,
    });
    const takenWith = withParts.map(({ taken }) => taken);
    let removal: RunRemovalOutcome;
    try {
      removal = await removeRunRecords(
        givenBackHere(dates.watching(removalOrg(conn, 'sandforge clone --remove'))),
        first.plan,
        {
          ...first.span,
          ...(earlier
            ? { removalStamps: earlier.removalStamps, removalSpans: earlier.removalSpans }
            : {}),
          ...sweepPartsOptions(parts),
          ...(runUserId ? { runUserId } : {}),
          ...(first.laterParts ? { laterParts: first.laterParts } : {}),
          ...(first.ofPart ? { ofPart: first.ofPart } : {}),
          ...(takenWith.length > 0 ? { withParts: takenWith } : {}),
          ...countedByPartsOf(itsParts),
          // Of a run cut and taken up, its other parts, read before the first
          // write: what its deletes restamp of their records is the run's doing.
          ...(alongside.length > 0 ? { otherParts: alongside } : {}),
          ...relationsFilledOption(toEmpty, summary, ofTheRun ? [] : itsParts?.parts),
          includeChanged: args.includeChanged,
          sayTakenUnderKept: true,
          readWhoChanged: true,
          ...(args.acceptNotVisible ? { acceptNotVisible: true } : {}),
          onUndeletable: undeletableAnswer(args.leaveUndeletable, args.target, (refused) => {
            undeletableRefused = refused;
          }),
          beforeFirstWrite: async () => {
            held = await takeTheLease();
          },
          signal: stop.signal,
        },
      );
    } finally {
      releaseStop();
      if (held) {
        mutedAutomation = await held.release();
        for (const line of muteLines(mutedAutomation, args.target)) say(line);
      }
    }
    if (ofTheRun && removal.automationHeldByPart) {
      const [own, ...others] = removal.automationHeldByPart;
      byPart = {
        own,
        others: others.map((objects, place) => ({ part: withParts[place].part, objects })),
      };
    }
    if (removal.stoppedForUndeletable) return removal;
    // A removal after an earlier one of the summary takes what that one left,
    // as the panel records it: with when that one ended, by the org's clock.
    const leftBy = earlier?.removalSpans.at(-1)?.last;
    recordRemoval({
      outcome: removalAuditOutcome({ status: endedAs(removal) }),
      objects: [
        ...removalAuditObjects(removal.objects),
        ...relationsAuditObjects(removal.relations),
      ],
      ...(leftBy ? { leftBy } : {}),
    });
    return removal;
  }

  // Kept beside the summary whatever the removal ended on, cancelled
  // included, as the wizard adds it to the run's history. A file that cannot
  // be written is said, and the removal's own outcome stands: the next one may
  // then read what this one wrote as changes since the run.
  const swept =
    sweep && sweepMarkOf(sweep, new Date().toISOString(), earlier?.sweep, parts?.counted);
  const objects = outcome?.objects ?? [];
  const ended = endedAs(outcome);
  const relations = outcome?.relations;
  const itsRelations = relations ? { relationsLeft: relationsLeftOf(relations) } : {};
  const accepted = acceptedGoneOf(objects, new Date());
  const removals = removalsAfter(
    run,
    earlier,
    outcome
      ? { ...outcome, ...itsRelations, ...itsJobs, ...(accepted ? { accepted } : {}) }
      : { stamps: {}, ...itsJobs },
    plan,
    swept,
    parts?.made ?? [],
    parts?.late ?? [],
    parts?.gone ?? [],
    outcome ? { last: lastRemovalOf(ended, objects, relations) } : undefined,
  );
  // The journal's own removal asks for every part of the run, as one.
  if (removals && inParts && !ofTheRun) {
    removals.partsRemoved = inParts.parts.map((part) => part.part);
  }
  const failure = removals ? writeWhole(removalsFile, removals, true) : undefined;
  if (failure) {
    process.stderr.write(
      `What this removal left on the run's records could not be kept in ${removalsFile} ` +
        `(${saidLine(failure)}): a later --remove of this summary may keep a record this removal ` +
        'wrote to as changed since the run, which --include-changed then deletes.\n',
    );
  }
  // Of a run cut and taken up, what this removal took and left is kept beside
  // the run's journal too, for the removals of its other parts and of the
  // journal: what this part's deletes restamped of another part's records is
  // what the removal of that part reads as no change since the run.
  let ofTheRunNow: RunRemovals | undefined;
  if (ofTheRun?.part !== undefined && outcome && !outcome.stoppedForUndeletable) {
    ofTheRunNow = runRemovalsAfter(ofTheRun, {
      stamps: Object.assign({}, outcome.stamps, ...(outcome.otherPartStamps ?? [])) as Record<
        string,
        string
      >,
      spans: outcome.span ? [outcome.span] : [],
      // With what another part wrote that went with them.
      gone: [...outcome.gone, ...(outcome.otherPartsTook ?? []).flat()],
      parts: [ofTheRun.part, ...leftByOtherParts.map((left) => left.part.part)],
      ...(accepted ? { accepted } : {}),
      ...itsJobs,
    });
    const notKept = ofTheRunNow ? writeWhole(ofTheRun.file, ofTheRunNow, true) : undefined;
    if (notKept) {
      process.stderr.write(
        `What this removal left on the run's records could not be kept in ${ofTheRun.file} ` +
          `(${saidLine(notKept)}): a later --remove of the run's other part or of its journal ` +
          'may keep a record this removal wrote to as changed since the run, which ' +
          '--include-changed then deletes.\n',
      );
    }
  }
  // Of a run of one part, or taken back by a copy of its journal, what it took
  // is kept beside the run's journal too, where what this machine left in the
  // org is read from.
  if (!ofTheRun && outcome && !outcome.stoppedForUndeletable) {
    const notKept = await keepBesideItsJournal(summary.journal, removalsFile, {
      stamps: outcome.stamps,
      ...(outcome.span ? { span: outcome.span } : {}),
      gone: outcome.gone,
      lastRemoval: lastRemovalOf(ended, objects, relations),
      ...itsRelations,
      ...itsJobs,
      ...(accepted ? { accepted } : {}),
      ...(inParts ? { parts: inParts.parts.map((part) => part.part) } : {}),
    });
    if (notKept !== undefined) process.stderr.write(`${saidLine(notKept)}\n`);
  }
  otherPartsLeft = otherPartsLeftOf(
    ofTheRunNow ? { ...ofTheRun, parts: ofTheRun?.parts ?? [], earlier: ofTheRunNow } : ofTheRun,
    summary.journal,
  );
  const status = statusBeside(
    removalStatusWithSweep(ended, sweep),
    otherPartsLeft ?? otherPartsUnread,
  );
  if (ofTheRun?.part !== undefined) keptForParts = heldByOtherParts(ofTheRun, objects);
  // A run the target dated only by the records its journal names, or never:
  // read again once they went, a sweep of it may have no window to look in.
  if (undated && !args.sweep && objects.some((object) => (object.heldByAutomation ?? 0) > 0)) {
    const { result } = await datedFromItsJournal(conn, undated);
    windowUntold =
      (result.writtenBetween ?? (await windowOfItsJournal(conn, undated))) === undefined;
  }
  if (!args.json) {
    ({ userNames } = await automationNames(removalOrg(conn, 'sandforge clone --remove'), [
      ...objects,
      ...(sweep?.objects ?? []),
    ]));
  }
  const keptIn = removals && !failure ? removalsFile : undefined;
  output(status, objects, org.id, keptIn, sweep, relations);
  const cut = removalStoppedLine('clone', { status, objects, relations }, argv.slice(2));
  if (cut !== undefined) process.stderr.write(`${saidLine(cut)}\n`);
  if (status !== 'success') process.exit(RECORDS_LEFT_EXIT);
}

// ─── --remove --preview ──────────────────────────────────────────────────────

/** What `--remove --preview` says a removal of the run would do. */
export interface CloneRemovalPreview {
  /**
   * What a removal would set out to take, as `objects` counts it: the run's
   * records, and what it reads with them as it begins and takes with them —
   * the sets the target's duplicate rules made of them, the lines the
   * platform copied under a quote the run synced. Counted from the run's
   * records alone, it said 2 629 where its objects came to 2 631, as the
   * removal then planned them.
   */
  planned: number;
  /** Per object, in the order a removal would take them: children before their parents. */
  objects: RemovalPreviewObject[];
  /** The objects whose records the user may not delete, with how many are in the org. */
  undeletable?: UndeletableObject[];
  /** The names of the users who changed records of the run since, by user Id. */
  userNames: Record<string, string>;
  /**
   * The records the target already held, which the run linked to or wrote
   * over: a removal leaves them where they are. Said with a plan, as the
   * line of `notes` that says they stay, which a pipeline read it out of.
   */
  alreadyHeld?: number;
  /**
   * The Bulk API jobs of the run the org has not ended: a removal run now
   * ends partial, as this preview does, and one run once they have ended
   * takes what they wrote.
   */
  underway?: ForgeJobUnderway[];
  /**
   * The relations of contacts the target held whose empty fields the run
   * filled, which a removal empties again: what it would do of them. None is
   * deleted, and `planned` does not count them.
   */
  relations?: ForgeRelationsGivenBack;
  /**
   * The calls of the run the org may still be running: a removal run now ends
   * partial, as this preview does, and one run once they are over takes what
   * they wrote.
   */
  callsUnderway?: ForgeCallUnderway[];
  /**
   * Of a run cut and taken up, previewed by one of its summaries: what its
   * other parts would still hold once a removal of this one ran, those it
   * takes with it left out. It ends partial for them, as this preview does.
   */
  otherPartsLeft?: OtherPartsLeft;
  /**
   * Of a part that took a run up, whose journal does not tell the other parts
   * here: a removal cannot say what they hold, and ends partial for it, as
   * this preview does.
   */
  otherPartsUnread?: OtherPartsUnread;
}

/** What `--remove --preview --json` prints: one JSON document, alone on stdout. Exported so it can be tested. */
export function clonePreviewJson(answer: {
  summary: string;
  target: string;
  targetOrgId?: string;
  includeChanged: boolean;
  preview: CloneRemovalPreview;
  /**
   * What a removal run now would be refused for, each in its own words under
   * `refusals`, and beside them, in their order, the code a removal is
   * refused with under `refusalCodes`.
   */
  refusals: readonly RunRefusal[];
  notes: readonly string[];
  elapsedMs: number;
  /** Every request the preview sent the target, as the org counts them: none when it reached none. */
  sent: number;
  /** With `--sweep`, what the sweep would take, as `--sweep-list` lists it. */
  sweepListing?: ForgeSweepListing;
  /** The jobs of the run the org would not let be read, which `--accept-unread-job` settles. */
  unreadJobs?: readonly string[];
}): string {
  return `${JSON.stringify(
    {
      tool: 'sandforge-clone',
      version: 1,
      action: 'remove-preview',
      summary: answer.summary,
      target: answer.target,
      ...(answer.targetOrgId !== undefined ? { targetOrgId: answer.targetOrgId } : {}),
      includeChanged: answer.includeChanged,
      preview: answer.preview,
      ...(answer.unreadJobs ? { unreadJobs: answer.unreadJobs } : {}),
      ...(answer.sweepListing ? { sweepListing: answer.sweepListing } : {}),
      refusals: answer.refusals.map(({ message }) => message),
      refusalCodes: answer.refusals.map(({ code }) => code),
      notes: answer.notes,
      apiRequests: { sent: answer.sent },
      elapsedMs: answer.elapsedMs,
    },
    null,
    2,
  )}\n`;
}

/** What `--remove --preview` prints without `--json`. Exported so it can be tested. */
export function clonePreviewLines(
  preview: CloneRemovalPreview,
  refusals: readonly RunRefusal[],
  notes: readonly string[],
  includeChanged: boolean,
): string[] {
  const lines = [
    'preview: what a removal would do; nothing was written',
    ...previewObjectLines(preview.objects, { includeChanged, userNames: preview.userNames }),
  ];
  for (const refusal of refusals) lines.push(wouldBeRefusedLine(refusal, 'a removal'));
  return [...lines, ...notes];
}

/**
 * Say what a removal of the run would do, and do nothing (`--preview`): the
 * removal's own reading of the run's records before its first write, and of
 * what hangs from them, which it reads at each object's turn
 * (`removeRunRecords` with `previewOnly` and `previewHeld`), what the target
 * runs as they go, and what a removal would be refused for, each under the
 * code the removal is refused with — a production org, another org than the
 * one the run wrote to, that automation without `--accept-automation`, a
 * sandbox marked Staging without `--accept-staging`, objects the user may not
 * delete without `--leave-undeletable`. The calls under way
 * when the run stopped are looked for in the target, and what is found of them
 * is counted, as the removal does. Nothing is written: not to the org, not to
 * the run's journal, not beside the summary; and nothing is asked. A preview
 * only reads, so a production org is read and the refusal a removal would meet
 * is said; an org that is not the one the run wrote to is refused, exit 1, as
 * the removal refuses it, under `OTHER_ORG`.
 *
 * With `--sweep`, what the sweep would take is listed as `--sweep-list` lists
 * it, and what fires as its records go is read with the run's own: previewed
 * without it, `sandforge-env destroy --sweep` blocked nothing, and the
 * removal then refused the sweep's automation, the destroy stopped part way.
 */
async function previewRemoval(
  args: RemoveArgs,
  read: RunSummary,
  say: (line: string) => void,
  t0: number,
  /** The words it was typed with, the script's own left out. */
  words: readonly string[],
): Promise<void> {
  let summary = read;
  const notes: string[] = [];
  /** With --sweep, what the sweep would take, once read. */
  let sweepListing: ForgeSweepListing | undefined;
  /** Every request the preview sent the target, as the org counts them: none until it is reached. */
  let requestsSent: () => number = () => 0;
  const answer = (
    preview: CloneRemovalPreview,
    refusals: readonly RunRefusal[],
    orgId?: string,
    /** Whether a removal has anything to do: its notes say why otherwise. */
    left = true,
  ) => {
    // The removal's dry run: its code is the removal's own, 1 once refused,
    // and 3 once it would leave any record of the run, as the removal ends.
    const others = preview.otherPartsLeft ?? preview.otherPartsUnread;
    const { objects, relations } = preview;
    const own = removalStatusWithCalls(
      removalStatusWithJobs(previewedRemovalStatus(objects, relations), underway),
      itsCalls?.callsUnderway ?? [],
    );
    const status = statusBeside(removalStatusWithSweep(own, sweepListing?.wouldEnd), others);
    endWith(dryRunExit(refusals, status === 'success' ? DONE_EXIT : RECORDS_LEFT_EXIT));
    const stays =
      refusals.length > 0
        ? undefined
        : previewStaysLine(status, {
            objects,
            ...(relations ? { relations } : {}),
            sweep: sweepListing?.wouldEnd,
            also: [
              ...(underway.length > 0 || itsCalls ? ['the org may still write for the run'] : []),
              ...(others ? ['another part of the run holds records, or may'] : []),
            ],
          });
    const writes = {
      bringsBack: false,
      givesBack: relations !== undefined,
      deletes: preview.planned > 0 || args.sweep,
    };
    if (writes.givesBack || writes.deletes) notes.push(previewUnreadOf(writes));
    if (args.json) {
      // Said on stderr too: it exited 1 there with nothing said of why.
      for (const refusal of refusals) say(wouldBeRefusedLine(refusal, 'a removal'));
      process.stdout.write(
        clonePreviewJson({
          summary: args.summaryPath,
          target: args.target,
          ...(orgId !== undefined ? { targetOrgId: orgId } : {}),
          includeChanged: args.includeChanged,
          preview,
          refusals,
          notes,
          elapsedMs: elapsedSince(t0),
          sent: requestsSent(),
          ...(sweepListing ? { sweepListing } : {}),
          ...unreadJobsIn(underway),
        }),
      );
      if (stays) say(stays);
      return;
    }
    say('');
    for (const line of clonePreviewLines(preview, refusals, notes, args.includeChanged)) say(line);
    const next = left ? previewNextLine(refusals) : undefined;
    if (next) say(next);
    say(`\ndone in ${elapsedSince(t0)}ms`);
    if (stays) say(stays);
  };

  // The flag that changes what the plan below counts, named with it: a preview
  // with --include-changed read, in a log, as one without.
  say(
    `sandforge clone --remove  ${args.summaryPath}  --preview` +
      `${args.includeChanged ? ' --include-changed' : ''}  of ${args.target}`,
  );
  if (summary.targetOrgId === undefined && summary.target !== args.target) {
    process.stderr.write(
      `The run wrote to ${summary.target}, and its records are read in that org only: ` +
        `give --target ${summary.target}.\n`,
    );
    process.exit(2);
  }
  /** The org, reached once: before the plan when the run's journal has calls to look for. */
  let reached: { conn: Connection; org: TypedOrg } | undefined;
  const reach = async (): Promise<{ conn: Connection; org: TypedOrg }> => {
    if (reached) return reached;
    const conn = makeConn(await loadOrg(args.target));
    requestsSent = countRequests(conn);
    const org = await typeRunOrg(conn, args.target, 'read');
    if (summary.targetOrgId !== undefined && !sameRecord(summary.targetOrgId, org.id)) {
      const refused = await otherOrgCloneRefusal(args.target, summary, 'preview');
      process.stderr.write(`${refusedLine(refused)}\n`);
      if (args.json) {
        process.stdout.write(
          refusedRemovalSummary(
            {
              tool: 'sandforge-clone',
              action: 'remove-preview',
              summary: args.summaryPath,
              target: args.target,
              elapsedMs: elapsedSince(t0),
            },
            refused,
          ),
        );
      }
      process.exit(1);
    }
    reached = { conn, org };
    return reached;
  };
  // The calls the run had under way when it stopped, looked for in the target
  // as the removal looks for them before it plans, and said as it says them:
  // read only — the jobs left open too, which the removal aborts once their
  // hour is past. Live, a preview right after a run was killed as its Bulk API
  // job opened said only that the journal named calls under way; the removal
  // run next named the job, open, and when it would abort it.
  //
  // What is found is held in memory, for the journal and what earlier removals
  // kept to be read from here on as the removal will have written them: it
  // finds both as they were. Said and not counted, the records found were
  // missing below, and those the org had dated anew as they landed read as
  // changed since the run: live, 9 records of 14 were announced kept, and the
  // removal run next deleted the 14.
  let journals = nodeRunJournal(journalDirOf());
  const held = new Map<string, string>();
  let reconciled: InFlightReconciliation | undefined;
  /** The calls the org may still be running, as the preview names them; none when there are none. */
  let itsCalls: { callsUnderway: ForgeCallUnderway[] } | undefined;
  const journalOfRun = summary.journal;
  if (
    journalOfRun !== undefined &&
    existsSync(journalOfRun) &&
    journals.callsInFlightAt(journalOfRun) > 0
  ) {
    const { conn, org } = await reach();
    journals = journals.addingInMemory(journalOfRun);
    const recordsOf = (of: RunSummary) =>
      recordsByRemovalsFile(journals, [journalOfRun], args.summaryPath, of);
    const had = await recordsOf(summary);
    reconciled = await journals.reconcileAt(
      journalOfRun,
      inFlightTargetOf(
        conn,
        runsBesideClone({ organizationId: org.id, alias: args.target, journal: journalOfRun }),
        { leaveOpen: true },
      ),
      runOfSummary(args.summaryPath)?.heard,
    );
    notes.push(...inFlightLines(reconciled, args.target, 'preview'));
    const callsUnderway = callsOfTheAnswer(reconciled);
    if (callsUnderway.length > 0) itsCalls = { callsUnderway };
    const again = await runSummaryOfFile(
      args.summaryPath,
      savedText(args.summaryPath),
      args.target,
      journals,
    );
    if ('refusal' in again) {
      process.stderr.write(`--remove ${args.summaryPath} ${saidLine(again.refusal)}\n`);
      process.exit(2);
    }
    ({ summary } = again);
    for (const [file, has] of await recordsOf(summary)) {
      const kept = withMoreRecords(file, had.get(file) ?? [], has);
      if (kept) held.set(file, JSON.stringify(kept));
    }
  }
  const unreachable = outOfReachOf(summary, reconciled);
  if (unreachable > 0) {
    notes.push(
      `${unreachable} record(s) a call of the run may have written before its answer was lost ` +
        `may be in the org, under ids the run never learned: no removal reaches them; ${listedWords()}`,
    );
  }
  // What a job the org has not ended writes is there after a removal run now.
  const underway = jobsStillWriting(reconciled);
  notes.push(...jobsStillWritingWords(underway, 'run the removal again'));
  notes.push(...unreadJobsLines(unreadJobsIn(underway)));
  const itsJobs = underway.length > 0 ? { underway } : {};
  /** Why a removal has nothing to take: while the org still writes for the run, that is not known. */
  const nothingToTake = (words: string): string[] =>
    underway.length > 0 || itsCalls ? [] : [words];
  const created = removalPlan(summary);
  const filledSome = relationsToEmpty(summary.result, undefined).length > 0;
  // A run cut and taken up: what the removals of its other parts, and of its
  // journal, left is read as the removal reads it, and what those parts hold.
  const inParts = await partsReadOf(summary, journals, held);
  const otherPartsLeft = otherPartsLeftOf(inParts, summary.journal);
  const otherPartsUnread = otherPartsUnreadOf(summary, inParts);
  /** What the run's other parts hold once a removal ran, `left` what it leaves them, and what deletes it. */
  const besideNotes = (left: OtherPartsLeft | undefined): string[] => [
    ...otherPartsLeftLines(left, words),
    ...otherPartsUnreadLines(otherPartsUnread, words),
  ];
  /** What a removal has nothing to take of: this part alone, once another holds records, or may. */
  const nothingOf = (said: string): void => {
    notes.push(...besideNotes(otherPartsLeft));
    notes.push(...nothingToTake(ofThisPartAlone(said, otherPartsLeft ?? otherPartsUnread)));
  };
  const itsOthers = (left: OtherPartsLeft | undefined) => ({
    ...(left ? { otherPartsLeft: left } : {}),
    ...(otherPartsUnread ? { otherPartsUnread } : {}),
  });
  if (created.length === 0 && !filledSome && !args.sweep) {
    nothingOf(NOTHING_CREATED);
    answer(
      {
        planned: 0,
        objects: [],
        userNames: {},
        ...itsJobs,
        ...itsCalls,
        ...itsOthers(otherPartsLeft),
      },
      [],
      undefined,
      false,
    );
    return;
  }
  // What earlier removals of the summary took, and left on the run's records:
  // read, never written, as the removal reads it before its first delete.
  const removalsFile = removalsPath(args.summaryPath);
  let removalsText: string | undefined;
  try {
    removalsText = held.get(resolvePath(removalsFile)) ?? savedText(removalsFile);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      process.stderr.write(`${removalsFile} cannot be read: ${saidThrown(err)}\n`);
      process.exit(2);
    }
  }
  const before = readEarlierRemovals(removalsText, runKey(created));
  if ('refusal' in before) {
    process.stderr.write(`${removalsFile} ${saidLine(before.refusal)}\n`);
    process.exit(2);
  }
  const ofTheRun =
    inParts && resolvePath(removalsFile) !== resolvePath(inParts.file) ? inParts : undefined;
  const beside = ofTheRun
    ? undefined
    : await keptBesideItsJournal(summary, removalsFile, journals, held);
  if (beside?.unread !== undefined) notes.push(`${beside.file} ${beside.unread}`);
  const earlier = ofTheRun
    ? earlierOfTheRun(before.earlier, ofTheRun.earlier)
    : earlierOfOnePart(before.earlier, beside?.earlier);
  const ownPlan = forgeRemovalPlanLeft({
    objects: created,
    removalLeft: before.earlier?.removalLeft,
  });
  const itsJournals = ofTheRun ?? beside;
  const plan = stillLeft(ownPlan, itsJournals?.earlier?.removalLeft, itsJournals?.created);
  const leftByOtherParts = ofTheRun ? partsLeft(ofTheRun) : [];
  const count = (objects: readonly ForgeRunObjectRecords[]): number =>
    objects.reduce((sum, object) => sum + object.ids.length, 0);
  if (count(created) > count(ownPlan)) {
    notes.push(
      `${count(created) - count(ownPlan)} record(s) deleted by an earlier --remove of this summary`,
    );
  }
  if (count(ownPlan) > count(plan)) {
    notes.push(
      `${count(ownPlan) - count(plan)} record(s) deleted by an earlier --remove of the run's ` +
        (ofTheRun ? 'other part or of its journal' : 'journal'),
    );
  }
  for (const { part, plan: left } of leftByOtherParts) {
    notes.push(
      `with them, ${count(left)} record(s) of the run's part ${part.part} an earlier --remove ` +
        'of that part left, read against that part, once these are gone',
    );
  }
  // Asked to take what changed since the run, the preview reads again the
  // sets the target's duplicate rules made of the run's records, as the
  // removal does (`setsAgain`).
  const setsAgain =
    args.includeChanged && created.length > 0 && summary.result.runUserId !== undefined;
  const toEmpty = relationsToEmpty(summary.result, earlier);
  /** Whether a removal has records of the run to take, or relations it filled to empty again. */
  const takesRecords =
    plan.length > 0 || leftByOtherParts.length > 0 || setsAgain || toEmpty.length > 0;
  // A sweep still has the run's window to look in.
  if (!takesRecords && !args.sweep) {
    nothingOf('nothing left of the run to delete');
    answer(
      {
        planned: 0,
        objects: [],
        userNames: {},
        ...itsJobs,
        ...itsCalls,
        ...itsOthers(otherPartsLeft),
      },
      [],
      undefined,
      false,
    );
    return;
  }

  const { conn, org } = await reach();
  const dates = datesIn(org.id);
  const refusals: RunRefusal[] = [];
  const production = productionRefusal(args.target, org, 'remove');
  if (production) refusals.push({ code: 'PRODUCTION_TARGET', message: production });
  summary = await datedFromItsJournal(conn, summary, journals);
  // With --sweep, what it would take, found and listed as the removal's own
  // finds it before its first delete; nothing is deleted. What it takes holds
  // no record of the run back.
  let wouldTake: SweepParts['wouldTake'] | undefined;
  let parts: SweepParts | undefined;
  if (args.sweep) {
    parts = sweepParts(
      givenBackHere(dates.reading(sweepOrgOf(conn, 'sandforge clone --remove --preview --sweep'))),
      await cliSweepInput(
        conn,
        args.target,
        summary,
        created,
        await summarySweepTies(org.id, args.target, summary, created, earlier, ofTheRun),
        {
          ofTheRun,
          journals,
          ...(args.sweepUser !== undefined ? { user: args.sweepUser } : {}),
        },
      ),
      {
        includeChanged: args.includeChanged,
        removalSpans: earlier?.removalSpans ?? [],
        ...sweepClassOptions(args),
      },
    );
    await parts.ask();
    ({ wouldTake } = parts);
    sweepListing = listedAsAsked(parts);
  }
  if (sweepListing) {
    say('');
    for (const line of sweepListingLines(sweepListing, args.target, args, true)) say(line);
    const hint = sweepUserHint(sweepListing.refusal, {
      kept: summary.result.runUserId !== undefined,
      given: args.sweepUser !== undefined,
      target: args.target,
    });
    if (hint !== undefined) say(hint);
    for (const line of otherPartsSweepLines(ofTheRun, sweepListing)) say(line);
  }
  // What the target runs as a removal takes the run back, and as its sweep
  // deletes, read and said as the removal says it before its first delete.
  const runObjects = [
    ...new Set(
      [...plan, ...leftByOtherParts.flatMap((left) => left.plan)].map(
        (object) => object.objectApiName,
      ),
    ),
  ];
  const swept = sweepListing ? sweepTakenObjects(sweepListing, args) : [];
  const removed = [
    ...new Set([
      ...objectsRemovedOf(runObjects, otherPartObjectsOf(ofTheRun), {
        userKept: summary.result.runUserId !== undefined,
      }),
      ...(runObjects.length === 0 && setsAgain ? [DUPLICATE_SET_OBJECT] : []),
      ...swept,
    ]),
  ];
  const itsAutomation = removalAutomationOf({
    removed,
    drafted: setBackToDraftOf(runObjects),
    givesBack: toEmpty.length > 0,
  });
  const automation = await targetAutomationReader(conn).read(args.target, itsAutomation.reads);
  say('');
  for (const line of itsAutomation.lines(automation, args.target)) say(line);
  const automationStop = itsAutomation.refusal(
    automation,
    args.target,
    !args.muteAutomation && relayTakes('--mute-automation'),
  );
  if (automationStop && !args.acceptAutomation) {
    refusals.push({ code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop });
  }
  const staging = await removalUnconfirmed(args, org, { delete: removed });
  if (staging) refusals.push(staging);
  // Nothing of the run left, the sweep goes alone.
  if (!takesRecords) {
    nothingOf(created.length === 0 ? NOTHING_CREATED : 'nothing left of the run to delete');
    answer(
      {
        planned: 0,
        objects: [],
        userNames: {},
        ...itsJobs,
        ...itsCalls,
        ...itsOthers(otherPartsLeft),
      },
      refusals,
      org.id,
    );
    return;
  }
  if (plan.length === 0 && leftByOtherParts.length === 0 && setsAgain) {
    notes.push(
      "nothing left of the run's own records to delete: the duplicate record sets the target's " +
        'rules made of them are read again, and deleted though changed since the run',
    );
  }

  // Ctrl-C stops the reads before the next one; nothing is said of a preview
  // stopped part way.
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  const releaseStop = onStopSignal((signal) => {
    stoppedBy = signal;
    stop.abort();
  });
  const runSpan = await spanOfTheRun(summary, journals);
  // The parts of the run the removal would take as one, each read against its
  // own span: see `partsTaken`.
  const taken = partsTaken(inParts, {
    plan,
    span: runSpan,
    ofItsSummary: ofTheRun !== undefined,
    stamps: earlier?.removalStamps ?? {},
    created,
  });
  let outcome: RunRemovalOutcome;
  try {
    outcome = await readRemoval(
      givenBackHere(dates.reading(removalOrg(conn, 'sandforge clone --remove --preview'))),
      {
        taken,
        inParts,
        earlier,
        runUserId: summary.result.runUserId,
        wouldTake,
        relations: relationsFilledOption(toEmpty, summary, ofTheRun ? [] : inParts?.parts),
        includeChanged: args.includeChanged,
        signal: stop.signal,
      },
    );
  } finally {
    releaseStop();
  }
  const { preview } = outcome;
  if (!preview) {
    process.stderr.write(
      'interrupted: the preview stopped before it was through, and wrote nothing\n',
    );
    process.exit(stopExitCode(stoppedBy ?? 'SIGINT'));
  }
  const undeletable = outcome.undeletable ?? [];
  const goes = goesByRemovalRead(taken, created, outcome);
  if (parts) sweepListing = listedAsAsked(parts, goes);
  // What the removal takes of the run's other parts is not what they hold once it ran.
  const leftBeside = otherPartsLeftOf(inParts, summary.journal, goes);
  notes.push(...besideNotes(leftBeside));
  if (undeletable.length > 0 && !args.leaveUndeletable) {
    const named = undeletable.map((o) => `${o.objectApiName} (${o.records} records)`).join(', ');
    refusals.push({
      code: UNDELETABLE_NOT_LEFT,
      message:
        `The user SandForge connects as may not delete the records of ${named} in ` +
        `${args.target}: a removal stops before its first delete, unless given ` +
        '--leave-undeletable, which deletes the rest and leaves those.',
    });
  }
  notes.push(...heldByAutomationNotes(preview.objects, { sweep: args.sweep }));
  notes.push(
    ...relationsGivenBackWords(outcome.relations, 'preview').map((line) => line.trimStart()),
  );
  // As the removal says it with its plan: run for real, the removal said
  // what stays, and the preview read first to know what it takes did not.
  const withPlan = plan.length > 0 || leftByOtherParts.length > 0;
  if (withPlan) notes.push(heldRecordsStayLine(summary));
  answer(
    {
      planned: preview.objects.reduce((sum, object) => sum + object.planned, 0),
      objects: heldCounted(preview.objects),
      ...(undeletable.length > 0 ? { undeletable } : {}),
      userNames: preview.userNames,
      ...(withPlan ? { alreadyHeld: heldRecordsStaying(summary) } : {}),
      ...itsJobs,
      ...itsCalls,
      ...itsOthers(leftBeside),
      ...(outcome.relations ? { relations: outcome.relations } : {}),
    },
    refusals,
    org.id,
  );
}

/**
 * A summary taken from a run's journal alone, dated as the target dated the
 * run's writes (`writtenBetween`, read by `ForgeRunJournal.writtenBetweenAt`,
 * as the panel dates a run a closed window stopped): from when the first
 * record its journal says it created was created to its last write — the last
 * record it created, or, later, the last it wrote to since, a lookup the
 * second pass filled in or a status given back, as that record was last
 * modified, no later than the journal's last line allows. A run that created
 * none, which only wrote over records or lost the answer of its calls, is
 * dated by when its calls went, moved onto the org's clock (`writesWindow`):
 * a sweep of it had no window to look in. Built from the
 * journal, a summary said no window, and `--remove <journal> --sweep` was
 * refused for want of one. Read from the recycle bin when the org holds none
 * of them live. A summary that says its window, or whose journal names no
 * record the target holds, live or in its recycle bin, is left as it is.
 * Exported so it can be tested.
 */
export async function datedFromItsJournal(
  conn: Connection,
  summary: RunSummary,
  journals: ForgeRunJournal = nodeRunJournal(journalDirOf()),
): Promise<RunSummary> {
  if (summary.result.writtenBetween || summary.journal === undefined) return summary;
  if (!existsSync(summary.journal)) return summary;
  // A run whose records a removal took is dated from the recycle bin, which
  // still holds them, as a sweep after its removal is made: dated from the
  // org alone, `--sweep-list` of the journal once the run was removed was
  // refused, "The target did not date this run's writes" (exit 3).
  const writtenBetween =
    (await journals.writtenBetweenAt(summary.journal, conn)) ??
    (await journals.writtenBetweenAt(summary.journal, withItsBin(conn))) ??
    (removalPlan(summary).length === 0
      ? await writesWindow(callWritesOf(conn, summary, journals))
      : undefined);
  if (!writtenBetween) return summary;
  return { ...summary, result: { ...summary.result, writtenBetween } };
}

/** Whether two ids name the same record, whichever length each is written in. */
function sameRecord(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/**
 * What the removal of a clone of the whole org says of its sweep when none is
 * asked: it is off. The run's window spans the hours it wrote in, and a
 * sweep looks at {@link SWEEP_LOOK_BOUND} objects at most, of the hundreds
 * such a run writes: what the target's automation made for it is listed or
 * taken only on asking, never by default. Nothing for any other run, or once
 * a sweep, or its listing, is asked. Exported so it can be tested.
 */
export function wholeOrgSweepLine(
  summary: Pick<RunSummary, 'wholeOrg'>,
  args: Pick<RemoveArgs, 'sweep' | 'sweepList'>,
): string | undefined {
  if (summary.wholeOrg !== true || args.sweep || args.sweepList) return undefined;
  return (
    'the sweep is off for a clone of the whole org: its window spans the hours the run wrote in, ' +
    `and a sweep looks at ${SWEEP_LOOK_BOUND} objects at most; ` +
    `${sweepOptionWords('--sweep-list')} lists what the target's automation made for it, and ` +
    `${sweepOptionWords('--sweep')} deletes it`
  );
}

// Read by the clone itself as well.
export { recordCliRun, sameRecord };
