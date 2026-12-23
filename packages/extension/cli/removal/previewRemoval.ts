/**
 * `--remove … --preview` of `sandforge seed` and `sandforge sync`: what a
 * removal of a run would do, read as the removal reads the run before its
 * first write, and nothing written — to the org, or beside the summary or the
 * run's file — and nothing asked.
 *
 * Seed's removal had it; Sync's, which deletes, gives values back and brings
 * records back from the recycle bin, had none, and an agent asked to take a
 * Sync run back had to run the removal to learn what it would do. A Sync
 * run's preview also says what its removal gives back and brings back, as
 * most a removal would write: which records were changed since, which the
 * restore leaves, and which are still in the recycle bin, is not read, and the
 * preview says so.
 */
import type { Connection } from 'jsforce';
import type { ForgeRemovalSteps, ForgeSweepListing } from '@sandforge/shared';
import {
  removalStepsBypassesOf,
  removalStepsWithSweep,
  sweepTakenObjects,
} from '@sandforge/shared';
import {
  removalOrg,
  setBackToDraftOf,
  type RemovalPreviewObject,
  type UndeletableObject,
} from '../../src/modules/forge/ForgeRunRemoval.js';
import { listSweep, type SweepInput } from '../../src/modules/forge/ForgeRunSweep.js';
import {
  bypassesToAssign,
  removalStepsAutomationLines,
  removalStepsAutomationRefusal,
} from '../../src/modules/forge/ForgeRunGate.js';
import { previewSyncRun } from '../../src/modules/sync/SyncRunRemoval.js';
import {
  syncRemovalPlan,
  type SyncRunCreations,
  type SyncRunKept,
  type SyncRunRemovalState,
} from '../../src/modules/sync/SyncRunCreations.js';
import {
  inFlightCallJson,
  inFlightCallLine,
  nothingToRemoveLines,
  orgClock,
  restCallUnderWay,
  type InFlightCall,
  type OrgClock,
} from '../../src/modules/sync/inFlightCall.js';
import {
  duplicateSetsOfRemoval,
  objectsRemovedWithSets,
  setsTakenAfterPreviewed,
} from '../../src/modules/seed/seedRunSweep.js';
import {
  platformCopiesWords,
  sweepListingLines,
  sweepOptionWords,
  sweepOrgOf,
  targetAutomationReader,
  type SweepClassArgs,
} from '../sandforge-clone.js';
import { acceptedJobsIn } from '../unreadJobs.js';
import { countRequests } from '../../src/core/precheck/orgKindLive.js';
import { loadOrg, makeConn } from '../sfSession.js';
import { typeTarget, type TypedTarget } from '../targetKind.js';
import { relayTakes } from '../relayWords.js';
import { onStopSignal, stopExitCode, type StopSignal } from '../stopSignals.js';
import { elapsedSince } from '../elapsedSince.js';
import {
  OTHER_ORG,
  refusedLine,
  refusedRemovalSummary,
  wouldBeRefusedLine,
  type RunRefusal,
} from '../runRefused.js';
import { UNDELETABLE_NOT_LEFT } from '../undeletableAnswer.js';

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
   * over, before it deletes anything: per object, the most it would give back,
   * fewer if some were changed since (left unless `--include-changed`) or
   * are gone; how many keep the run's values, their values from before no
   * longer kept; and until when the backup store keeps the rest.
   */
  giveBack?: {
    objects: Array<{ objectApiName: string; upTo: number }>;
    notKept: number;
    keptUntil?: string;
  };
  /**
   * Of a Sync run, what its removal brings back from the recycle bin of the
   * records it deleted, as the source had: per object, the most it would,
   * fewer if some left the bin since.
   */
  bringBack?: Array<{ objectApiName: string; upTo: number }>;
}

/**
 * What a preview never reads, said with each: what the target's automation
 * does as the records go, and what hangs from them, which a removal reads
 * record by record at each object's turn.
 */
export const PREVIEW_UNREAD =
  "not read by a preview: what the target's automation does as the records go — a trigger " +
  'or a flow that deletes, keeps or creates other records — and what hangs from them, which a ' +
  'removal reads at each object’s turn: a record kept for records that stay is counted with ' +
  'those to delete';

/**
 * What a Sync run's preview does not read of what its removal gives back and
 * brings back: which records were changed since the run, which are gone, and
 * which deleted records are still in the recycle bin. Its counts are the most
 * a removal would write.
 */
export const PREVIEW_BACK_UNREAD =
  'not read by a preview: which of the records to give back were changed since the run — a ' +
  'removal leaves those as they are, unless --include-changed — or are gone, and which of ' +
  'those to bring back are still in the recycle bin: the counts to give back and to bring ' +
  'back are the most a removal would write';

/**
 * The line a preview's text ends on: the removal it previews. The line
 * `audit --left` gives a run ends with `--preview`, and run as given it
 * removed nothing and named nowhere what takes the run back. None in a
 * production org, whose refusal no flag of the removal answers.
 */
export function previewNextLine(refusals: readonly RunRefusal[]): string | undefined {
  if (refusals.some(({ code }) => code === 'PRODUCTION_TARGET')) return undefined;
  return refusals.length === 0
    ? 'the same command without --preview takes the run back'
    : 'the same command without --preview takes the run back, once each refusal above is ' +
        'answered as it says';
}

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
}): string {
  return `${JSON.stringify(
    {
      tool: answer.tool ?? 'sandforge-seed',
      action: 'remove-preview',
      summary: answer.summary,
      target: answer.target,
      includeChanged: answer.includeChanged,
      ...inFlightCallJson(answer.inFlightCall),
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

/** What `--remove --preview` prints without `--json`. Exported so it can be tested. */
export function removalPreviewLines(
  preview: RunRemovalPreview,
  refusals: readonly RunRefusal[],
  notes: readonly string[],
  includeChanged: boolean,
): string[] {
  const named = (userId: string): string => preview.userNames[userId] ?? userId;
  const lines = ['preview: what a removal would do; nothing was written'];
  // Given back and brought back first, as the removal writes them before it deletes.
  for (const o of preview.bringBack ?? []) {
    lines.push(`  ${o.objectApiName}: up to ${o.upTo} the run deleted to bring back from the bin`);
  }
  for (const o of preview.giveBack?.objects ?? []) {
    lines.push(
      `  ${o.objectApiName}: up to ${o.upTo} to give back their values from before the run, ` +
        'fewer if changed since',
    );
  }
  if ((preview.giveBack?.notKept ?? 0) > 0) {
    lines.push(
      `  values from before no longer kept: ${preview.giveBack?.notKept} record(s) the run ` +
        'wrote over keep its values',
    );
  }
  if (preview.giveBack?.keptUntil !== undefined && preview.giveBack.objects.length > 0) {
    lines.push(`  values from before kept until ${preview.giveBack.keptUntil}`);
  }
  for (const o of preview.objects) {
    const counts = [
      o.toDelete > 0 ? `${o.toDelete} to delete` : '',
      includeChanged && o.changedSince > 0 ? `${o.changedSince} of them changed since the run` : '',
      o.alreadyGone > 0 ? `${o.alreadyGone} gone already` : '',
      o.notVisible > 0 ? `${o.notVisible} not visible` : '',
      o.keptChanged > 0 ? `${o.keptChanged} kept, changed since the run` : '',
      o.undeletable > 0 ? `${o.undeletable} left, the user may not delete them` : '',
      o.unread > 0 ? `${o.unread} left, not read` : '',
    ].filter(Boolean);
    lines.push(
      `  ${o.objectApiName}: ${counts.join(', ') || 'nothing'} of ${o.planned}${platformCopiesWords(o)}`,
    );
    const by = Object.entries(o.changedBy).sort((a, b) => b[1] - a[1]);
    if (by.length > 0) {
      lines.push(
        `      last changed by: ${by.map(([userId, n]) => `${named(userId)} ${n}`).join(' · ')}`,
      );
    }
    for (const reason of o.reasons) lines.push(`      ${reason}`);
  }
  for (const refusal of refusals) lines.push(wouldBeRefusedLine(refusal, 'a removal'));
  return [...lines, ...notes];
}

/** What a preview reads of the line of the removal it previews. */
export interface PreviewArgs extends SweepClassArgs {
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
  bringBack: ReadonlyArray<{ objectApiName: string; ids: readonly string[] }>;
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
  sweepInput: (conn: Connection, organizationId: string, clock: OrgClock) => Promise<SweepInput>;
  /** Of a Sync run, what its removal gives back and brings back. */
  back?: PreviewBack;
}

/** A preview's counts of what the removal gives back and brings back, as the JSON says them. */
function backOf(back: PreviewBack | undefined): Pick<RunRemovalPreview, 'giveBack' | 'bringBack'> {
  if (!back) return {};
  const upTo = (objects: PreviewBack['giveBack']) =>
    objects.map(({ objectApiName, ids }) => ({ objectApiName, upTo: ids.length }));
  return {
    ...(back.giveBack.length > 0 || back.notKept > 0
      ? {
          giveBack: {
            objects: upTo(back.giveBack),
            notKept: back.notKept,
            ...(back.keptUntil !== undefined ? { keptUntil: back.keptUntil } : {}),
          },
        }
      : {}),
    ...(back.bringBack.length > 0 ? { bringBack: upTo(back.bringBack) } : {}),
  };
}

/**
 * Say what a removal of the run would do, and do nothing (`--preview`): the
 * removal's own reading of the run's records before its first write
 * (`previewSyncRun`), what the target runs as they go, and what a removal
 * would be refused for, each under the code the removal is refused with — a
 * production org, that automation without `--accept-automation`, objects the
 * user may not delete without `--leave-undeletable`. Nothing is written to
 * the org, nor beside the summary or the run's file, and nothing is asked. A
 * preview only reads, so a production org is read and the refusal a removal
 * would meet is said; an org that is not the one the run wrote to is
 * refused, exit 1, as the removal refuses it, under `OTHER_ORG`.
 *
 * With `--sweep`, what the sweep would take is listed as `--sweep-list` lists
 * it, and what fires as its records go is read with the run's own: previewed
 * without it, `sandforge-env destroy --sweep` blocked nothing, and the
 * removal then refused the sweep's automation, the destroy stopped part way.
 */
export async function previewRemoval(
  command: PreviewCommand,
  args: PreviewArgs,
  subject: PreviewSubject,
  run: SyncRunKept,
  say: (line: string) => void,
  t0: number,
): Promise<void> {
  const plan = syncRemovalPlan(run);
  const back = command.back;
  const backPreview = backOf(back);
  /** Whether the removal gives back or brings back anything before it deletes. */
  const backLeft = (back?.giveBack.length ?? 0) > 0 || (back?.bringBack.length ?? 0) > 0;
  const notes: string[] = [];
  /** With --sweep, what the sweep would take, once read. */
  let sweepListing: ForgeSweepListing | undefined;
  /** Every request the preview sent the target, as the org counts them: none until it is reached. */
  let requestsSent: () => number = () => 0;
  /** The REST call the run stopped during: a preview names it, and settles nothing. */
  const call = restCallUnderWay(run);
  const listingWords = sweepOptionWords('--sweep-list');
  // A Bulk API job the run's file names that no line of it answers: a
  // removal reads it back into the file first. A preview writes no file.
  const jobs = subject.runs !== undefined ? (run.jobs ?? []).length : 0;
  if (jobs > 0) {
    notes.push(
      `the run's file names ${jobs} Bulk API job(s) no line of it answers: a removal reads ` +
        'back what they created first and removes it with the rest; this preview counts only ' +
        'what the file holds',
    );
  }
  if (back?.unread !== undefined) notes.push(back.unread);
  const answer = (
    preview: RunRemovalPreview,
    refusals: readonly RunRefusal[],
    /** Whether a removal has anything to do: its notes say what to do otherwise. */
    left = true,
  ): void => {
    if (backLeft) notes.push(PREVIEW_BACK_UNREAD);
    notes.push(PREVIEW_UNREAD);
    if (args.json) {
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
        }),
      );
      return;
    }
    say('');
    for (const line of removalPreviewLines(preview, refusals, notes, args.includeChanged)) {
      say(line);
    }
    const next = left ? previewNextLine(refusals) : undefined;
    if (next) say(next);
    say(`\ndone in ${elapsedSince(t0)}ms`);
  };

  say(`${command.name} --remove  ${args.summaryPath}  --preview  of ${args.target}`);
  // A sweep still has the run's window to look in.
  if (plan.length === 0 && !backLeft && !args.sweep) {
    const { earlier } = subject;
    const removedAt = earlier?.undo?.removedAt ?? earlier?.restoredAt ?? earlier?.undeletedAt;
    const accepted = acceptedJobsIn(subject.runs, run.runId);
    const said = nothingToRemoveLines(removedAt, call, args.target, listingWords, jobs, accepted);
    notes.push(...said.map((line) => line.trim()));
    answer({ planned: 0, objects: [], userNames: {}, ...backPreview }, [], false);
    return;
  }
  if (call) notes.push(inFlightCallLine(call, args.target, listingWords).trim());

  const session = await loadOrg(args.target);
  const conn = makeConn(session);
  requestsSent = countRequests(conn);
  const org = await typeTarget(conn);
  if (
    subject.targetOrgId !== undefined &&
    subject.targetOrgId.slice(0, 15) !== org.id.slice(0, 15)
  ) {
    const refused = {
      code: OTHER_ORG,
      message:
        `${args.target} is not the org the run wrote to (${subject.targetOrgId}): its records ` +
        'are read in that org only. Nothing of the run was read.',
    };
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
  const refusals: RunRefusal[] = [];
  const production = command.productionRefusal(args.target, org);
  if (production) refusals.push({ code: 'PRODUCTION_TARGET', message: production });
  // With --sweep, what it would take, listed as the removal lists it before
  // its first delete; nothing is deleted.
  if (args.sweep) {
    sweepListing = await listSweep(
      sweepOrgOf(conn, `${command.name} --remove --preview --sweep`),
      await command.sweepInput(conn, org.id, orgClock()),
      subject.earlier?.removalSpans ?? [],
    );
    say('');
    for (const line of sweepListingLines(sweepListing, args.target, args, true)) say(line);
  }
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
      ...(back ? { bringBack: names(back.bringBack), giveBack: names(back.giveBack) } : {}),
      setToDraft: setBackToDraftOf(removed),
      delete: objectsRemovedWithSets(removed, sets, { userKept: subject.runUserId !== undefined }),
    },
    sweepListing ? sweepTakenObjects(sweepListing, args) : [],
  );
  const automation = back
    ? await targetAutomationReader(conn).read(
        args.target,
        [...new Set(Object.values(steps).flat())],
        { undeletes: true },
      )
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
  // Nothing of the run left to delete, the sweep goes alone, or the values
  // given back and the records brought back.
  if (plan.length === 0) {
    if (!backLeft) notes.push('nothing left of the run to remove');
    answer({ planned: 0, objects: [], userNames: {}, ...backPreview }, refusals);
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
      run,
      org: removalOrg(conn, `${command.name} --remove --preview`),
      includeChanged: args.includeChanged,
      // The user the run wrote as: the sets the target's duplicate rules made
      // of its records, which a removal deletes with them, are counted among
      // what it would delete. The preview said "Lead: 2 to delete of 2", and
      // the removal that followed deleted the set too.
      ...(subject.runUserId ? { runUserId: subject.runUserId } : {}),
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
  const undeletable = read.outcome.undeletable ?? [];
  if (undeletable.length > 0 && !args.leaveUndeletable) {
    const named = undeletable.map((o) => `${o.objectApiName} (${o.records} records)`).join(', ');
    refusals.push({
      code: UNDELETABLE_NOT_LEFT,
      message:
        `The user SandForge connects as may not delete the records of ${named} in ` +
        `${args.target}: a removal stops before its first delete, unless given ` +
        '--leave-undeletable, which removes the rest and leaves those.',
    });
  }
  // The sets the pass after its deletes takes, on a line of their own, last,
  // as the removal's result counts them: the preview counted the run's
  // records alone, and the removal that followed deleted the sets too. A run
  // that kept its user has its removal take its own sets itself, counted
  // among its copies above, and the pass the others its deletes leave empty.
  // Each set is judged by the records it names, as the preview sends or
  // keeps each.
  const takenAfter = await setsTakenAfterPreviewed(sets, run.created, preview.objects, {
    kept: read.outcome.previewKept ?? new Set<string>(),
    ...(read.outcome.duplicateSets ? { taken: read.outcome.duplicateSets } : {}),
  });
  if (takenAfter.note) notes.push(takenAfter.note);
  const objects = takenAfter.object ? [...preview.objects, takenAfter.object] : preview.objects;
  answer(
    {
      // The sum of its lines, the duplicate record sets the removal takes
      // among them, as the clone's preview counts it.
      planned: objects.reduce((sum, object) => sum + object.planned, 0),
      objects,
      ...(undeletable.length > 0 ? { undeletable } : {}),
      userNames: preview.userNames,
      ...backPreview,
    },
    refusals,
  );
}
