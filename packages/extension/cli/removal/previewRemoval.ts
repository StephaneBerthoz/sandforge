/**
 * `--remove … --preview` of `sandforge seed` and `sandforge sync`: what a
 * removal of a run would do, read as the removal reads the run before its
 * first write, and nothing written — to the org, or beside the summary or the
 * run's file — and nothing asked.
 *
 * Seed's removal had it; Sync's, which deletes, gives values back and brings
 * records back from the recycle bin, had none, and an agent asked to take a
 * Sync run back had to run the removal to learn what it would do. A Sync
 * run's preview also says what its removal gives back, less what someone
 * changed, by the removal's own rule and with who; and what it brings back, as
 * most a removal would write: which are still in the recycle bin is not read,
 * and the preview says so.
 */
import type { Connection } from 'jsforce';
import type { ForgeRemovalSteps, ForgeSweepListing, MaskingsAhead } from '@sandforge/shared';
import {
  removalStepsBypassesOf,
  removalStepsWithSweep,
  sweepTakenObjects,
} from '@sandforge/shared';
import { maskingsAheadLines } from '../../src/modules/dataops/maskingsAhead.js';
import {
  removalOrg,
  setBackToDraftOf,
  type RemovalOrg,
  type RemovalPreviewObject,
  type UndeletableObject,
} from '../../src/modules/forge/ForgeRunRemoval.js';
import { previewUnreadOf } from '../../src/modules/forge/removalWrites.js';
import { datesIn } from '../../src/modules/forge/movedDates.js';
import { takenByRemoval } from '../../src/modules/forge/previewedRemoval.js';
import { removalStatusWithSweep } from '../../src/modules/forge/removalOutcome.js';
import {
  listedAsAsked,
  sweepParts,
  type SweepInput,
  type SweepParts,
} from '../../src/modules/forge/ForgeRunSweep.js';
import {
  bypassesToAssign,
  removalStepsAutomationLines,
  removalStepsAutomationRefusal,
} from '../../src/modules/forge/ForgeRunGate.js';
import { previewedSyncStatus } from '../../src/modules/sync/previewedSyncRemoval.js';
import { previewSyncRun, type GivenBackPreview } from '../../src/modules/sync/SyncRunRemoval.js';
import {
  syncRemovalPlan,
  syncRestorePlan,
  syncUndeletePlan,
  type SyncRunCreations,
  type SyncRunKept,
  type SyncRunRemovalState,
} from '../../src/modules/sync/SyncRunCreations.js';
import {
  callOfRecord,
  runCallsNow,
  underwayOf,
  unreadJobsOf,
  type UnderwayCount,
  type RunCallsNow,
} from '../../src/modules/sync/unansweredCalls.js';
import {
  callAfterSweep,
  inFlightCallJson,
  inFlightCallLine,
  nothingToRemoveLines,
  orgClock,
  restCallUnderWay,
  type InFlightCall,
  type OrgClock,
} from '../inFlightCall.js';
import {
  duplicateSetsOfRemoval,
  objectsRemovedWithSets,
  setsTakenAfterPreviewed,
} from '../../src/modules/seed/seedRunSweep.js';
import {
  heldByAutomationNotes,
  heldCounted,
  lastChangedByLines,
  previewObjectLines,
} from './previewWords.js';
import { withUpsertsLookedFor } from '../../src/modules/sync/upsertsMadeAnew.js';
import { bringBackSteps } from '../../src/modules/sync/relationsMadeAgain.js';
import type { SyncUndeleteObject } from '../../src/modules/sync/SyncRunCreations.js';
import { bringBackCounts, bringBackLines, type BringBackCounts } from './bringBackLines.js';
import { previewStaysLine } from './previewStays.js';
import { givenBackHere } from './givenBackHere.js';
import { keptAsChangedWords } from './keptWords.js';
import { lessWhatIsInBin } from './deletesInBin.js';
import { unreadJobsLines } from './ownJobsUnread.js';
import { callsUnderwayNotes, overwritesUnderwayWords } from './undeletedLines.js';
import { namedIn, redatedByAutomationLines } from './redatedByAutomation.js';
import { lookedForIn } from './valuesFrom.js';
import {
  sweepClassOptions,
  sweepListingLines,
  sweepOptionWords,
  sweepOrgOf,
  targetAutomationReader,
  type SweepClassArgs,
} from '../sandforge-clone.js';
import { acceptedJobsIn } from '../unreadJobs.js';
import { countRequests } from '../../src/core/precheck/orgKindLive.js';
import { loadOrg, makeConn } from '../sfSession.js';
import { readOrgRecord, typeTarget, type TypedTarget } from '../targetKind.js';
import { relayTakes } from '../relayWords.js';
import { onStopSignal, stopExitCode, type StopSignal } from '../stopSignals.js';
import { DONE_EXIT, dryRunExit, endWith, PARTIAL_EXIT } from '../exitCodes.js';
import { elapsedSince } from '../elapsedSince.js';
import type { MaskingStores } from '../maskingStores.js';
import {
  previewNextLine,
  refusedLine,
  refusedRemovalSummary,
  wouldBeRefusedLine,
  type RunRefusal,
} from '../runRefused.js';
import { removalUnconfirmed, type StagingArgs } from '../stagingGate.js';
import { UNDELETABLE_NOT_LEFT } from '../undeletableAnswer.js';
import { otherOrgRefusal } from './otherOrgWords.js';

export { PREVIEW_UNREAD } from './previewWords.js';

/** What `--remove --preview` says a removal of the run would do. */
export interface RunRemovalPreview {
  /** The run's records a removal would set out to take. */
  planned: number;
  /** Per object, in the order a removal would take them: children before their parents. */
  objects: RemovalPreviewObject[];
  /** The objects whose records the user may not delete, with how many are in the org. */
  undeletable?: UndeletableObject[];
  /** The names of the users who changed records of the run since, by user Id. */
  userNames: Record<string, string>;
  /**
   * Of a Sync run, what its removal gives back of the records the run wrote
   * over, before it deletes anything: per object, those whose values from
   * before are kept (`upTo`), and of these how many it would give back, leave
   * as someone changed them, find gone, and leave to the next removal while
   * the org may still be writing them; how many keep the run's values,
   * their values from before no longer kept; until when the backup store
   * keeps the rest; and the folder they are read in, or were looked for in.
   */
  giveBack?: {
    objects: Array<GiveBackObject>;
    notKept: number;
    keptUntil?: string;
    valuesFrom?: string;
  };
  /**
   * Of a Sync run, what its removal brings back from the recycle bin of the
   * records it deleted, as the source had: per object, the most it would,
   * fewer if some left the bin since, how many it cannot, and how many the
   * org may still be deleting.
   */
  bringBack?: BringBackCounts[];
  /**
   * Of a Sync run, what its removal would do to the maskings of
   * `sandforge dataops` left stopped on the target, and how many records come
   * back in clear behind them: absent when nothing.
   */
  maskings?: MaskingsAhead;
  /** The folders those were looked for in, when it gives values back. */
  maskingStores?: string[];
}

/**
 * What a removal would give back of one object: `upTo`, the records it sets
 * out to, then what becomes of each. `underway` are those the org may still be
 * writing over for the run, left for the next removal, and `retryAt` when to
 * ask again, when that can be told: absent when there are none.
 */
export type GiveBackObject = { objectApiName: string; upTo: number } & Partial<
  Omit<GivenBackPreview, 'objectApiName' | 'planned'>
> &
  UnderwayCount;

/** What was read of an object none of whose records was. */
const NONE_READ: Omit<GivenBackPreview, 'objectApiName' | 'planned'> = {
  toGiveBack: 0,
  changedSince: 0,
  keptChanged: 0,
  changedBy: {},
  alreadyGone: 0,
  unread: 0,
  reasons: [],
};

/**
 * What a Sync run's preview does not read of what its removal gives back:
 * whether a record changed since holds those values already, and whether the
 * org still takes each.
 */
export const PREVIEW_GIVEN_BACK_UNREAD =
  'not read by a preview: which records changed since the run hold their values from before ' +
  'already, which the removal counts as given back and not as kept, and which of those values the ' +
  'org no longer takes, such as a picklist value deactivated since: the records to give back are ' +
  'the most a removal would write';

/**
 * What a Sync run's preview does not read of what its removal brings back:
 * which of the deleted records are still in the recycle bin. Its count is the
 * most a removal would bring back.
 */
export const PREVIEW_BACK_UNREAD =
  'not read by a preview: which of the records to bring back are still in the recycle bin: ' +
  'their count is the most a removal would bring back';

/** What `--remove --preview --json` prints: one JSON document, alone on stdout. */
export function removalPreviewJson(answer: {
  /** The script the preview is of; `sandforge-seed` unless given. */
  tool?: PreviewCommand['tool'];
  summary: string;
  target: string;
  includeChanged: boolean;
  preview: RunRemovalPreview;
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
  /** The REST call the run stopped during, whose records its file does not name. */
  inFlightCall?: InFlightCall;
  /** The jobs the removal would wait for that the org cannot be asked about, by their ids. */
  unreadJobs?: string[];
}): string {
  return `${JSON.stringify(
    {
      tool: answer.tool ?? 'sandforge-seed',
      action: 'remove-preview',
      summary: answer.summary,
      target: answer.target,
      includeChanged: answer.includeChanged,
      ...inFlightCallJson(answer.inFlightCall),
      ...(answer.unreadJobs ? { unreadJobs: answer.unreadJobs } : {}),
      preview: answer.preview,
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

/** What a preview says of one object's records to give back, as the removal then says what it did of them. */
function giveBackLines(
  o: GiveBackObject,
  includeChanged: boolean,
  userNames: Readonly<Record<string, string>>,
): string[] {
  const named = namedIn(userNames);
  const { keptChanged = 0, changedSince = 0, alreadyGone = 0, unread = 0 } = o;
  const left = [
    ...keptAsChangedWords({ ...o, keptChanged }, 'run', 'left as they are'),
    alreadyGone > 0 ? `${alreadyGone} no longer in the org` : '',
    unread > 0 ? `${unread} left, not read` : '',
    overwritesUnderwayWords(o),
  ].filter(Boolean);
  return [
    `  ${o.objectApiName}: ${o.toGiveBack ?? o.upTo} of ${o.upTo} to give back their values from ` +
      'before the run' +
      (includeChanged && changedSince > 0 ? `, ${changedSince} of them changed since` : '') +
      (left.length > 0 ? `; ${left.join(', ')}` : ''),
    ...lastChangedByLines(o.changedBy ?? {}, named),
    ...redatedByAutomationLines(o.redatedByAutomation, named),
    ...(o.reasons ?? []).map((reason) => `      ${reason}`),
  ];
}

/** What `--remove --preview` prints without `--json`. Exported so it can be tested. */
export function removalPreviewLines(
  preview: RunRemovalPreview,
  refusals: readonly RunRefusal[],
  notes: readonly string[],
  includeChanged: boolean,
  /** The org, as the command names it. */
  target = 'the target',
): string[] {
  const lines = ['preview: what a removal would do; nothing was written'];
  // Given back and brought back first, as the removal writes them before it deletes.
  lines.push(
    ...bringBackLines(
      preview.bringBack ?? [],
      (upTo) => `up to ${upTo} the run deleted to bring back from the bin`,
    ),
  );
  const givenBack = preview.giveBack?.objects ?? [];
  for (const o of givenBack) lines.push(...giveBackLines(o, includeChanged, preview.userNames));
  const valuesFrom = preview.giveBack?.valuesFrom;
  if (givenBack.length > 0 && valuesFrom !== undefined) {
    lines.push(`  values from before read in ${valuesFrom}`);
  }
  if ((preview.giveBack?.notKept ?? 0) > 0) {
    lines.push(
      `  values from before no longer kept: ${preview.giveBack?.notKept} record(s) the run ` +
        `wrote over keep its values${lookedForIn(valuesFrom)}`,
    );
  }
  if (preview.giveBack?.keptUntil !== undefined && preview.giveBack.objects.length > 0) {
    lines.push(`  values from before kept until ${preview.giveBack.keptUntil}`);
  }
  lines.push(...maskingsAheadLines(preview.maskings, target));
  lines.push(
    ...previewObjectLines(preview.objects, {
      includeChanged,
      userNames: preview.userNames,
      also: givenBack,
    }),
  );
  for (const refusal of refusals) lines.push(wouldBeRefusedLine(refusal, 'a removal'));
  return [...lines, ...notes];
}

/** What a preview reads of the line of the removal it previews. */
export interface PreviewArgs extends SweepClassArgs, StagingArgs {
  summaryPath: string;
  target: string;
  json: boolean;
  includeChanged: boolean;
  sweep: boolean;
  leaveUndeletable: boolean;
  acceptAutomation: boolean;
  muteAutomation: boolean;
}

/** What a preview reads of the run, as the removal took it in: its summary or its file. */
export interface PreviewSubject {
  /** The Organization id of the org it wrote to, when it says it. */
  targetOrgId?: string;
  /** What earlier removals of it did. */
  earlier?: SyncRunRemovalState;
  /** Its file's store, when it is taken back from its file. */
  runs?: SyncRunCreations;
  /** The store that settles its calls, when it is taken back from its summary beside its file. */
  callStore?: Pick<SyncRunCreations, 'settleInFlight'>;
  /** The user it wrote as, when its summary or its file keeps it. */
  runUserId?: string;
}

/**
 * What a Sync run's removal gives back and brings back before it deletes,
 * read from this machine: what the run wrote over that the backup store still
 * keeps, and what it deleted.
 */
export interface PreviewBack {
  giveBack: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>;
  /** Records the run wrote over whose values from before are no longer kept. */
  notKept: number;
  keptUntil?: string;
  /** The folder the values from before are read in, or were looked for in. */
  valuesFrom?: string;
  bringBack: readonly SyncUndeleteObject[];
  /** Why the backup store could not be read, said as a note. */
  unread?: string;
}

/** The command whose removal is previewed, and what only it knows. */
export interface PreviewCommand {
  tool: 'sandforge-seed' | 'sandforge-sync';
  /** How its lines name it: `sandforge seed`. */
  name: string;
  /** Why the removal is refused in that org, when it is: a production org. */
  productionRefusal: (target: string, org: TypedTarget) => string | undefined;
  /** What a sweep asked with the removal is told, as the removal tells it. */
  sweepInput: (
    conn: Connection,
    organizationId: string,
    clock: OrgClock,
    run: SyncRunKept,
  ) => Promise<SweepInput>;
  /** Of a Sync run, what its removal gives back and brings back. */
  back?: PreviewBack;
  /** Of a Sync run, what its removal would do to the maskings left stopped on the org. */
  maskings?: (organizationId: string, org: RemovalOrg) => Promise<MaskingsAhead | undefined>;
  /** The folders those are looked for in (`maskingStores.ts`). */
  maskingStores?: Pick<MaskingStores, 'lines' | 'json'>;
  /** What only the command knows of the records it would keep as changed, or not give back for it. */
  changedWords?: (
    objects: ReadonlyArray<Pick<RemovalPreviewObject, 'keptChanged' | 'keptChangedDuring'>>,
  ) => string[];
}

/** The calls of the run the org may still be running, that a preview counts records of. */
export type CallsLeft = Pick<RunCallsNow<unknown>, 'deleting' | 'overwriting'>;

/** Of the calls the org may still be running, those over a record a removal still has to take care of. */
export function callsLeft(run: SyncRunKept, { deleting, overwriting }: CallsLeft): CallsLeft {
  const over = (
    calls: CallsLeft['deleting'],
    plan: ReadonlyArray<{ readonly ids: readonly string[] }>,
  ): CallsLeft['deleting'] => {
    if (calls.length === 0) return [];
    const left = new Set(plan.flatMap(({ ids }) => ids.map((id) => id.slice(0, 15))));
    return calls.filter(({ call }) => call.ids.some((id) => left.has(id.slice(0, 15))));
  };
  return {
    deleting: over(deleting, syncUndeletePlan(run)),
    overwriting: over(overwriting, syncRestorePlan(run)),
  };
}

/**
 * A preview's counts of what the removal gives back and brings back, as the
 * JSON says them.
 *
 * An object whose every record waits for a call of the run is counted like
 * the others: left out, the JSON of a preview said there was nothing to give
 * back, where the removal ended partial with them left.
 *
 * @param read - What the records to give back were read as, once they were:
 *   those the org may still be writing are not.
 */
function backOf(
  back: PreviewBack | undefined,
  calls: CallsLeft,
  read?: readonly GivenBackPreview[],
): Pick<RunRemovalPreview, 'giveBack' | 'bringBack'> {
  if (!back) return {};
  const beingWritten = callOfRecord(calls.overwriting);
  const objects = new Map<string, readonly string[]>();
  for (const { objectApiName, ids } of back.giveBack) {
    objects.set(objectApiName, (objects.get(objectApiName) ?? []).concat(ids));
  }
  const giveBackOf = (objectApiName: string, ids: readonly string[]): GiveBackObject => {
    const waits = underwayOf(ids, beingWritten);
    // With their store not read, the removal gives none of them back.
    if (back.unread !== undefined) {
      const unread = ids.length - (waits.underway ?? 0);
      return { objectApiName, upTo: ids.length, toGiveBack: 0, unread, ...waits };
    }
    if (read === undefined) return { objectApiName, upTo: ids.length, ...waits };
    const {
      objectApiName: named,
      planned,
      ...counts
    } = read.find((one) => one.objectApiName === objectApiName) ?? {
      objectApiName,
      planned: 0,
      ...NONE_READ,
    };
    return { objectApiName: named, upTo: planned + (waits.underway ?? 0), ...counts, ...waits };
  };
  return {
    ...(back.giveBack.length > 0 || back.notKept > 0
      ? {
          giveBack: {
            objects: [...objects].map(([objectApiName, ids]) => giveBackOf(objectApiName, ids)),
            notKept: back.notKept,
            ...(back.keptUntil !== undefined ? { keptUntil: back.keptUntil } : {}),
            ...(back.valuesFrom !== undefined ? { valuesFrom: back.valuesFrom } : {}),
          },
        }
      : {}),
    ...(back.bringBack.length > 0
      ? { bringBack: bringBackCounts(back.bringBack, callOfRecord(calls.deleting)) }
      : {}),
  };
}

/**
 * Say what a removal of the run would do, and do nothing (`--preview`): the
 * removal's own reading of the run's records before its first write
 * (`previewSyncRun`), what the target runs as they go, and what a removal
 * would be refused for, each under the code the removal is refused with — a
 * production org, that automation without `--accept-automation`, a sandbox
 * marked Staging without `--accept-staging`, objects the user may not delete
 * without `--leave-undeletable`. Nothing is written to
 * the org, nor beside the summary or the run's file, and nothing is asked. A
 * preview only reads, so a production org is read and the refusal a removal
 * would meet is said; an org that is not the one the run wrote to is
 * refused, exit 1, as the removal refuses it, under `OTHER_ORG`. It ends on 1
 * as soon as the removal would be refused, as every dry run (`dryRunExit`),
 * and on 3 as the removal does (`previewedSyncStatus`): it would leave a record
 * of the run, its sweep some of what it is asked to take, a call of the run
 * would stay named after it, or the org may still be running a delete or an
 * update of the run, whose records it leaves for the next one. Its last line
 * then says how many stay, and why.
 *
 * With `--sweep`, what the sweep would take is listed as `--sweep-list` lists
 * it, and what fires as its records go is read with the run's own: previewed
 * without it, `sandforge-env destroy --sweep` blocked nothing, and the
 * removal then refused the sweep's automation, the destroy stopped part way.
 * A call of the run is judged by what that sweep would leave of it, as the
 * removal judges it, with nothing written: taken for settled by any sweep,
 * a call it left named ended the preview on 0 and the removal on 3.
 */
export async function previewRemoval(
  command: PreviewCommand,
  args: PreviewArgs,
  subject: PreviewSubject,
  kept: SyncRunKept,
  say: (line: string) => void,
  t0: number,
): Promise<void> {
  let run = kept;
  const plan = syncRemovalPlan(run);
  const back = command.back;
  /** The calls of the run the org may still be running, once it was asked. */
  let calls: CallsLeft = { deleting: [], overwriting: [] };
  /** Of these, the jobs a person's word settles. */
  const waited = () => unreadJobsOf([...calls.deleting, ...calls.overwriting]);
  /** Whether the removal gives back or brings back anything before it deletes. */
  const backLeft = (back?.giveBack.length ?? 0) > 0 || (back?.bringBack.length ?? 0) > 0;
  /** Whether it would leave records of the run it can no longer give their values back to. */
  const notKept = (back?.notKept ?? 0) > 0;
  const notes: string[] = [];
  /** With --sweep, what the sweep would take, once read. */
  let sweepListing: ForgeSweepListing | undefined;
  /** Every request the preview sent the target, as the org counts them: none until it is reached. */
  let requestsSent: () => number = () => 0;
  /** The REST call the run stopped during: a preview names it, and settles nothing. */
  let call = restCallUnderWay(run);
  /** Whether the removal would leave a call of the run named: any, but for a sweep that settles it. */
  let callStays = call !== undefined;
  const listingWords = sweepOptionWords('--sweep-list');
  // A Bulk API job the run's file names that no line of it answers: a
  // removal reads it back into the file first. A preview writes no file.
  const jobs = subject.runs !== undefined ? (run.jobs ?? []).length : 0;
  if (jobs > 0) {
    notes.push(
      `the run's file names ${jobs} Bulk API job(s) no line of it answers: a removal reads back ` +
        'what they created first and deletes it with the rest; this preview counts only what the ' +
        'file holds',
    );
  }
  if (back?.unread !== undefined) notes.push(back.unread);
  const answer = (
    preview: RunRemovalPreview,
    refusals: readonly RunRefusal[],
    /** Whether a removal has anything to do: its notes say what to do otherwise. */
    left = true,
  ): void => {
    // A call of the run whose rows no file names stays so but for a sweep that
    // looks for them: the removal ends on 3 for it, and so does this.
    const leavesCalls = calls.deleting.length + calls.overwriting.length > 0 || callStays;
    const own = removalStatusWithSweep(previewedSyncStatus(preview), sweepListing?.wouldEnd);
    const status = own === 'success' && leavesCalls ? 'partial' : own;
    endWith(dryRunExit(refusals, status === 'success' ? DONE_EXIT : PARTIAL_EXIT));
    const stays =
      refusals.length > 0
        ? undefined
        : previewStaysLine(status, {
            ...preview,
            sweep: sweepListing?.wouldEnd,
            also: leavesCalls ? ['the org may still run a call of the run, or have run it'] : [],
          });
    if ((back?.giveBack.length ?? 0) > 0) notes.push(PREVIEW_GIVEN_BACK_UNREAD);
    if ((back?.bringBack.length ?? 0) > 0) notes.push(PREVIEW_BACK_UNREAD);
    const writes = {
      bringsBack: (back?.bringBack.length ?? 0) > 0,
      givesBack: (back?.giveBack.length ?? 0) > 0,
      deletes: preview.planned > 0 || args.sweep,
    };
    if (writes.bringsBack || writes.givesBack || writes.deletes) {
      notes.push(previewUnreadOf(writes));
    }
    if (args.json) {
      // Said on stderr too: it exited 1 there with nothing said of why.
      for (const refusal of refusals) say(wouldBeRefusedLine(refusal, 'a removal'));
      process.stdout.write(
        removalPreviewJson({
          tool: command.tool,
          summary: args.summaryPath,
          target: args.target,
          includeChanged: args.includeChanged,
          preview,
          refusals,
          notes,
          elapsedMs: elapsedSince(t0),
          sent: requestsSent(),
          ...(sweepListing ? { sweepListing } : {}),
          ...(call ? { inFlightCall: call } : {}),
          ...waited(),
        }),
      );
      if (stays) say(stays);
      return;
    }
    say('');
    const { includeChanged, target } = args;
    for (const line of removalPreviewLines(preview, refusals, notes, includeChanged, target)) {
      say(line);
    }
    const next = left ? previewNextLine(refusals) : undefined;
    if (next) say(next);
    say(`\ndone in ${elapsedSince(t0)}ms`);
    if (stays) say(stays);
  };

  say(`${command.name} --remove  ${args.summaryPath}  --preview  of ${args.target}`);
  // A sweep still has the run's window to look in.
  const upsertsNamed = (run.upsertsNamed?.length ?? 0) > 0;
  if (plan.length === 0 && !backLeft && !notKept && !args.sweep && !upsertsNamed) {
    const { earlier } = subject;
    const removedAt = earlier?.undo?.removedAt ?? earlier?.restoredAt ?? earlier?.undeletedAt;
    const accepted = acceptedJobsIn(subject.runs, run.runId);
    const said = nothingToRemoveLines(removedAt, call, args.target, listingWords, jobs, accepted);
    notes.push(...said.map((line) => line.trim()));
    answer({ planned: 0, objects: [], userNames: {}, ...backOf(back, calls) }, [], false);
    return;
  }

  const session = await loadOrg(args.target);
  const conn = makeConn(session);
  requestsSent = countRequests(conn);
  const org = await readOrgRecord(args.target, () => typeTarget(conn));
  if (
    subject.targetOrgId !== undefined &&
    subject.targetOrgId.slice(0, 15) !== org.id.slice(0, 15)
  ) {
    const refused = otherOrgRefusal(args.target, { ...subject, run }, 'preview');
    process.stderr.write(`${refusedLine(refused)}\n`);
    if (args.json) {
      process.stdout.write(
        refusedRemovalSummary(
          {
            tool: command.tool,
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
  // As the removal looks for them, its marks not written.
  run = await withUpsertsLookedFor({
    run,
    org: removalOrg(conn, `${command.name} --remove --preview`),
    say: (line) => notes.push(line.trim()),
  });
  call = restCallUnderWay(run);
  callStays = call !== undefined;
  if (call) notes.push(inFlightCallLine(call, args.target, listingWords).trim());
  // Read as the removal reads them: what another's dated anew is no change.
  const dates = datesIn(org.id, run.runId);
  const refusals: RunRefusal[] = [];
  const production = command.productionRefusal(args.target, org);
  if (production) refusals.push({ code: 'PRODUCTION_TARGET', message: production });
  // Those the run was deleting or writing over as it stopped, and that the org
  // may still be: a removal leaves them for the next one, but for what a REST
  // delete has put in the recycle bin by now, which it brings back.
  const reading = removalOrg(conn, `${command.name} --remove --preview`);
  const now = await runCallsNow(run, reading, { leaveOpen: true });
  const { deleting, overwriting } = callsLeft(run, now);
  calls = { deleting: await lessWhatIsInBin(reading, deleting), overwriting };
  notes.push(...callsUnderwayNotes(calls), ...unreadJobsLines(waited()));
  const beingWritten = callOfRecord(calls.overwriting);
  // With --sweep, what it would take, found and listed as the removal's own
  // finds it before its first delete; nothing is deleted. What it takes holds
  // no record of the run back.
  let wouldTake: SweepParts['wouldTake'] | undefined;
  let parts: SweepParts | undefined;
  const clock = orgClock();
  if (args.sweep) {
    parts = sweepParts(
      givenBackHere(dates.reading(sweepOrgOf(conn, `${command.name} --remove --preview --sweep`))),
      await command.sweepInput(conn, org.id, clock, run),
      {
        includeChanged: args.includeChanged,
        removalSpans: subject.earlier?.removalSpans ?? [],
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
  }
  /**
   * Judge the calls of the run by what the sweep would leave of them, as the
   * removal does once it is through.
   *
   * @param runGoes - Whether the removal takes the record of the run of a key.
   */
  const foreseeCalls = async (runGoes: (key: string) => boolean) => {
    if (!parts || !call) return;
    const judged = await callAfterSweep({
      store: subject.runs ?? subject.callStore,
      run,
      call,
      listing: parts.listing,
      sweep: parts.foreseen(runGoes),
      clock,
      foreseen: true,
      by: 'sweep',
      say: (line) => notes.push(line.trim()),
    });
    callStays = judged?.settled !== true;
    // Settled by the sweep alone, once it runs: named as it is until then.
    if (callStays) call = judged;
  };
  // What the target runs as a removal takes the run back, and as its sweep
  // deletes, read and said as the removal says it before its first write:
  // the sets its deletes would leave empty among them, read as it reads them;
  // of a Sync run, what fires as it brings back and gives back first, the
  // triggers that run after an undelete among it.
  const sets = await duplicateSetsOfRemoval(
    removalOrg(conn, `${command.name} --remove --preview`),
    run.created,
  );
  const removed = [...new Set(plan.map(({ objectApiName }) => objectApiName))];
  const names = (objects: ReadonlyArray<{ objectApiName: string }>): string[] => [
    ...new Set(objects.map(({ objectApiName }) => objectApiName)),
  ];
  const steps: ForgeRemovalSteps = removalStepsWithSweep(
    {
      ...(back ? { ...bringBackSteps(back.bringBack), giveBack: names(back.giveBack) } : {}),
      setToDraft: setBackToDraftOf(removed),
      delete: objectsRemovedWithSets(removed, sets, { userKept: subject.runUserId !== undefined }),
    },
    sweepListing ? sweepTakenObjects(sweepListing, args) : [],
  );
  const written = [...new Set(Object.values(steps).flat())];
  // A removal that has nothing to write makes nothing fire, and asks nothing.
  if (written.length > 0) {
    const automation = back
      ? await targetAutomationReader(conn).read(args.target, written, { undeletes: true })
      : await targetAutomationReader(conn).read(args.target, steps.delete ?? []);
    say('');
    for (const line of removalStepsAutomationLines(automation, args.target, steps)) say(line);
    const automationStop = removalStepsAutomationRefusal(automation, args.target, {
      steps,
      assign: bypassesToAssign(automation, removalStepsBypassesOf(automation, steps)),
      mayMute: !args.muteAutomation && relayTakes('--mute-automation'),
    });
    if (automationStop && !args.acceptAutomation) {
      refusals.push({ code: 'AUTOMATION_NOT_ACCEPTED', message: automationStop });
    }
    const gives = back ? [...back.bringBack, ...back.giveBack] : [];
    const staging = await removalUnconfirmed(args, org, steps, gives);
    if (staging) refusals.push(staging);
  }
  // What it gives back or brings back may have been masked since, by a
  // masking left stopped: said with the count, as the removal then does it.
  const maskings = backLeft
    ? await command.maskings?.(
        org.id,
        dates.reading(removalOrg(conn, `${command.name} --remove --preview`)),
      )
    : undefined;
  for (const line of command.maskingStores?.lines(backLeft) ?? []) notes.push(line.trim());
  const ahead = { ...(maskings ? { maskings } : {}), ...command.maskingStores?.json(backLeft) };
  // Nothing of the run left to delete nor to give back: the sweep goes alone,
  // or the records brought back.
  if (plan.length === 0 && (back?.giveBack.length ?? 0) === 0) {
    await foreseeCalls(takenByRemoval(run.created, {}));
    if (!backLeft && !notKept) notes.push('nothing left of the run to delete');
    const preview = { planned: 0, objects: [], userNames: {}, ...backOf(back, calls), ...ahead };
    // Records that keep the run's values may be all it leaves, and nothing takes them up.
    answer(preview, refusals, backLeft || args.sweep || upsertsNamed);
    return;
  }

  // Ctrl-C stops the reads before the next one; nothing is said of a preview
  // stopped part way.
  const stop = new AbortController();
  let stoppedBy: StopSignal | undefined;
  const releaseStop = onStopSignal((signal) => {
    stoppedBy = signal;
    stop.abort();
  });
  let read: Awaited<ReturnType<typeof previewSyncRun>>;
  try {
    read = await previewSyncRun({
      run: now.run,
      org: givenBackHere(dates.reading(removalOrg(conn, `${command.name} --remove --preview`))),
      includeChanged: args.includeChanged,
      // The user the run wrote as: the sets the target's duplicate rules made
      // of its records, which a removal deletes with them, are counted among
      // what it would delete. The preview said "Lead: 2 to delete of 2", and
      // the removal that followed deleted the set too.
      ...(subject.runUserId ? { runUserId: subject.runUserId } : {}),
      ...(wouldTake ? { automationMade: wouldTake } : {}),
      ...(back && back.unread === undefined
        ? {
            givesBack: back.giveBack.map(({ objectApiName, ids }) => ({
              objectApiName,
              ids: ids.filter((id) => !beingWritten.has(id.slice(0, 15))),
            })),
            overwrote: now.overwrote,
          }
        : {}),
      landing: now.landing,
      signal: stop.signal,
    });
  } finally {
    releaseStop();
  }
  const preview = read.outcome.preview;
  if (!preview) {
    process.stderr.write(
      'interrupted: the preview stopped before it was through, and wrote nothing\n',
    );
    process.exit(stopExitCode(stoppedBy ?? 'SIGINT'));
  }
  notes.push(...(read.notes ?? []));
  const undeletable = read.outcome.undeletable ?? [];
  const runGoes = takenByRemoval(run.created, read.outcome);
  await foreseeCalls(runGoes);
  if (parts) sweepListing = listedAsAsked(parts, runGoes);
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
  // The sets the pass after its deletes takes, on a line of their own, last,
  // as the removal's result counts them: the preview counted the run's
  // records alone, and the removal that followed deleted the sets too. A run
  // that kept its user has its removal take its own sets itself, counted
  // among its copies above, and the pass the others its deletes leave empty.
  // Each set is judged by the records it names, as the preview sends or
  // keeps each.
  const takenAfter: Awaited<ReturnType<typeof setsTakenAfterPreviewed>> =
    plan.length > 0
      ? await setsTakenAfterPreviewed(sets, run.created, preview.objects, {
          kept: read.outcome.previewKept ?? new Set<string>(),
          ...(read.outcome.duplicateSets ? { taken: read.outcome.duplicateSets } : {}),
        })
      : {};
  if (takenAfter.note) notes.push(takenAfter.note);
  notes.push(...heldByAutomationNotes(preview.objects, { sweep: args.sweep }));
  const ofTheRun = heldCounted(preview.objects);
  const objects = takenAfter.object ? [...ofTheRun, takenAfter.object] : ofTheRun;
  notes.push(...(command.changedWords?.([...objects, ...(read.givenBack ?? [])]) ?? []));
  answer(
    {
      // The sum of its lines, the duplicate record sets the removal takes
      // among them, as the clone's preview counts it.
      planned: objects.reduce((sum, object) => sum + object.planned, 0),
      objects,
      ...(undeletable.length > 0 ? { undeletable } : {}),
      userNames: preview.userNames,
      ...backOf(back, calls, read.givenBack),
      ...ahead,
    },
    refusals,
  );
}
