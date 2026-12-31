import React, { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Square } from 'lucide-react';
import type {
  ForgeExecutionResult,
  ForgeFileObject,
  ForgeRemovalPlan,
  ForgeSweepListing,
  ForgeUndoMark,
  ForgeUndoObjectResult,
  ForgeUndoResult,
  ForgeUndoStatus,
} from '@sandforge/shared';
import {
  activatedRecordHints,
  forgeRemovalPlanCountsLeft,
  forgeRunCountsCreated,
  forgeRunCountsLeft,
  forgeRunLinkedKeptCount,
  relationsLeftOf,
  removalTookAll,
  sweepTakenObjects,
} from '@sandforge/shared';
import { cn } from '../../theme';
import { formatNumber, formatStoredDate } from '../../utils/formatters';
import { removalReasonText } from '../../utils/removalReason';
import { Button } from '../../components/ui/Button';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { useOperationCancel } from '../../hooks/useOperationCancel';
import { useOutcomeFocus, useWorkFocus } from '../../hooks/useOutcomeFocus';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { AutomationMuteBox } from '../../components/ui/AutomationMuteBox';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import {
  RedatedByAutomationLine,
  type WrittenBy,
} from '../../components/ui/RedatedByAutomationLine';
import { colon } from '../../i18n/typography';
import {
  ForgeRelationsEmptied,
  ForgeRelationsToEmpty,
  markOfRelationsAlone,
  relationsMarkPart,
  relationsToEmptyOf,
} from './ForgeRelationsRemoval';
import { ForgeOtherPartsNote } from './ForgeOtherPartsNote';
import { ForgeRemovalAutomation } from './ForgeRemovalAutomation';
import { ForgeRemovalBeside } from './ForgeRemovalBeside';
import {
  CallsBeside,
  ForgeRemovalSweep,
  ForgeRunSweepResult,
  type SweepTicks,
} from './ForgeRemovalSweep';
import { removalHeldParts } from './removalHeldParts';

/**
 * What a removal takes back — a Forge run, a Frozen load, a checkpoint's
 * replay into another org (a Frozen load of the checkpoint, never said as a
 * load), what was added to an org since a checkpoint its rewind deletes, or
 * what a rewind brought back that its undo sends back to the recycle bin —
 * which is all its result's words change with: the removal is the same.
 */
export type RemovalSubject = 'run' | 'load' | 'replay' | 'rewind' | 'rewindUndo';

/** What a removal's result says first, by what it took back and how it ended. */
const RESULT_TITLE_KEYS: Record<RemovalSubject, Record<ForgeUndoStatus, string>> = {
  run: {
    success: 'runRemoval.resultSuccess',
    partial: 'runRemoval.resultPartial',
    failure: 'runRemoval.resultFailure',
    cancelled: 'runRemoval.resultCancelled',
  },
  load: {
    success: 'runRemoval.load.resultSuccess',
    partial: 'runRemoval.load.resultPartial',
    failure: 'runRemoval.load.resultFailure',
    // Says nothing of what was taken back.
    cancelled: 'runRemoval.resultCancelled',
  },
  replay: {
    success: 'runRemoval.replay.resultSuccess',
    partial: 'runRemoval.replay.resultPartial',
    failure: 'runRemoval.replay.resultFailure',
    cancelled: 'runRemoval.resultCancelled',
  },
  rewind: {
    success: 'runRemoval.rewind.resultSuccess',
    partial: 'runRemoval.rewind.resultPartial',
    failure: 'runRemoval.rewind.resultFailure',
    cancelled: 'runRemoval.resultCancelled',
  },
  rewindUndo: {
    success: 'runRemoval.rewindUndo.resultSuccess',
    partial: 'runRemoval.rewindUndo.resultPartial',
    failure: 'runRemoval.rewindUndo.resultFailure',
    cancelled: 'runRemoval.resultCancelled',
  },
};

/**
 * What that first line says of a removal partial by its sweep alone, where the
 * title of a partial removal says that records of the run stay: none did, and
 * what stays is the sweep's, listed under it.
 */
const SWEEP_LEFT_KEYS: Partial<Record<RemovalSubject, string>> = {
  run: 'runRemoval.resultSweepLeft',
  load: 'runRemoval.load.resultSweepLeft',
  replay: 'runRemoval.replay.resultSweepLeft',
};

/** Whether a removal's own records all went: partial then, something else made it so. */
export function tookAllItsRecords(objects: readonly ForgeUndoObjectResult[]): boolean {
  return objects.every(
    (object) =>
      object.keptChanged + object.keptDependents + object.refused + (object.notVisible ?? 0) === 0,
  );
}

/** What a record kept for a change since is said to have changed since. */
const CHANGED_KEYS: Record<RemovalSubject, string> = {
  run: 'runRemoval.resultChanged',
  load: 'runRemoval.load.resultChanged',
  replay: 'runRemoval.replay.resultChanged',
  rewind: 'runRemoval.rewind.resultChanged',
  rewindUndo: 'runRemoval.rewindUndo.resultChanged',
};

/** What a record kept is said to have been changed by someone else during. */
const CHANGED_DURING_KEYS: Record<RemovalSubject, string> = {
  run: 'runRemoval.resultChangedDuring',
  load: 'runRemoval.load.resultChangedDuring',
  replay: 'runRemoval.replay.resultChangedDuring',
  // A rewind deletes what was added since its checkpoint: it says so of all it keeps.
  rewind: 'runRemoval.rewind.resultChanged',
  rewindUndo: 'runRemoval.rewindUndo.resultChangedDuring',
};

/** What went from under the records kept as changed, by what wrote them: said of a removal alone. */
const UNDER_KEPT_KEYS: Partial<Record<RemovalSubject, string>> = {
  load: 'runRemoval.load.resultUnderKept',
  replay: 'runRemoval.replay.resultUnderKept',
};

/** What wrote the records a removal reads as changed by the target's automation. */
const WRITTEN_BY: Record<RemovalSubject, WrittenBy> = {
  run: 'run',
  load: 'load',
  replay: 'replay',
  rewind: 'rewind',
  rewindUndo: 'rewind',
};

/**
 * What a removal took along that was not what it took back, by what it took
 * back: records added or changed since, under the ones it deleted.
 */
const TOOK_ALONG_KEYS: Record<RemovalSubject, string> = {
  run: 'runRemoval.resultTookAlong',
  load: 'runRemoval.load.resultTookAlong',
  replay: 'runRemoval.replay.resultTookAlong',
  rewind: 'runRemoval.rewind.resultTookAlong',
  rewindUndo: 'runRemoval.rewindUndo.resultTookAlong',
};

/**
 * What a removal took along that came with what it took back without being
 * written by it: made by the platform or the target's automation as it wrote.
 */
const CAME_ALONG_KEYS: Record<RemovalSubject, string> = {
  run: 'runRemoval.resultCameAlong',
  load: 'runRemoval.load.resultCameAlong',
  replay: 'runRemoval.replay.resultCameAlong',
  rewind: 'runRemoval.rewind.resultCameAlong',
  rewindUndo: 'runRemoval.rewindUndo.resultCameAlong',
};

/** What the files a removal leaves in the org are said not to have come with. */
const FILES_LEFT_KEYS: Record<RemovalSubject, string> = {
  run: 'runRemoval.resultFilesLeft',
  load: 'runRemoval.load.resultFilesLeft',
  replay: 'runRemoval.replay.resultFilesLeft',
  rewind: 'runRemoval.rewind.resultFilesLeft',
  rewindUndo: 'runRemoval.rewindUndo.resultFilesLeft',
};

/**
 * The objects a removal counts files under — a Salesforce File by its
 * document, a legacy attachment by itself — which its confirmation counts as
 * files: "ContentDocument: 1 record" read as a record of an object nobody
 * syncs.
 */
const FILE_OBJECTS: ReadonlySet<string> = new Set<ForgeFileObject>([
  'ContentDocument',
  'Attachment',
]);

/** The colour of that first line. */
const RESULT_TITLE_CLASSES: Record<ForgeUndoStatus, string> = {
  success: 'text-status-success',
  partial: 'text-status-warning',
  failure: 'text-status-error',
  cancelled: 'text-status-warning',
};

/**
 * What a removal says of the records the target's automation likely made, by
 * what it took back: held by records created during it (`held`), after its
 * last write (`heldAfter`), or some of each (`heldPartlyAfter`).
 */
const AUTOMATION_HELD_KEYS: Partial<
  Record<
    RemovalSubject,
    { held: string; heldAfter: string; heldPartlyAfter: string; takeBack: string; note: string }
  >
> = {
  run: {
    held: 'runRemoval.heldByAutomation',
    heldAfter: 'runRemoval.heldByAutomationAfter',
    heldPartlyAfter: 'runRemoval.heldByAutomationPartlyAfter',
    takeBack: 'runRemoval.takeBackMade',
    note: 'runRemoval.takeBackMadeNote',
  },
  load: {
    held: 'runRemoval.load.heldByAutomation',
    heldAfter: 'runRemoval.load.heldByAutomationAfter',
    heldPartlyAfter: 'runRemoval.load.heldByAutomationPartlyAfter',
    takeBack: 'runRemoval.load.takeBackMade',
    note: 'runRemoval.load.takeBackMadeNote',
  },
  replay: {
    held: 'runRemoval.replay.heldByAutomation',
    heldAfter: 'runRemoval.replay.heldByAutomationAfter',
    heldPartlyAfter: 'runRemoval.replay.heldByAutomationPartlyAfter',
    takeBack: 'runRemoval.replay.takeBackMade',
    note: 'runRemoval.replay.takeBackMadeNote',
  },
};

/** A count in a sentence: the plural the count picks, the number as the reader writes it. */
function counted(
  t: TFunction,
  key: string,
  count: number,
  extra: Record<string, string> = {},
): string {
  return t(key, { count, formatted: formatNumber(count), ...extra });
}

/**
 * What a removal's button says: the act and its size, as a plan counts it. A
 * button that said Confirm under a typed name said nothing of what it deletes.
 * Nothing in the plan is the sweep alone, "Remove 0 records" being false; or a
 * plan that counts none, of a run whose ids are in its journal, for which the
 * size is not known here.
 *
 * @param plan - What the removal takes, per object.
 * @param sweep - Whether a sweep goes with it, which takes records the plan does not count.
 */
export function removalConfirmLabel(
  t: TFunction,
  plan: ReadonlyArray<{ objectApiName: string; count: number }>,
  sweep: boolean,
): string {
  const count = plan.reduce((sum, object) => sum + object.count, 0);
  if (count === 0) return t(sweep ? 'runRemoval.confirmSweep' : 'common.confirm');
  const files = plan.some((object) => FILE_OBJECTS.has(object.objectApiName));
  if (sweep) {
    return counted(
      t,
      files ? 'runRemoval.confirmRemoveFilesSweep' : 'runRemoval.confirmRemoveSweep',
      count,
    );
  }
  return counted(t, files ? 'runRemoval.confirmRemoveFiles' : 'runRemoval.confirmRemove', count);
}

/**
 * Whether a plan holds a quote and lines under it or under its opportunity:
 * set as the quote its opportunity syncs, the quote got a copy of each line
 * item the run inserted, which the run's id map does not hold. A plan counts
 * none of them before the removal reads them as it begins.
 */
function mayHoldQuoteCopies(
  plan: ReadonlyArray<{ objectApiName: string; count: number }>,
): boolean {
  const objects = new Set(
    plan.filter((object) => object.count > 0).map((object) => object.objectApiName),
  );
  return (
    objects.has('Quote') && (objects.has('QuoteLineItem') || objects.has('OpportunityLineItem'))
  );
}

/** What became of one object's records, the counts that are not zero, in reading order. */
function outcomeParts(
  t: TFunction,
  object: ForgeUndoObjectResult,
  subject: RemovalSubject,
): string[] {
  const parts: string[] = [];
  if (object.deleted > 0) parts.push(counted(t, 'runRemoval.resultDeleted', object.deleted));
  if (object.alreadyGone > 0) {
    parts.push(counted(t, 'runRemoval.resultGone', object.alreadyGone));
  }
  // A plan of 2 quote lines ended in 4 deleted, and nothing said where the
  // other 2 came from.
  if ((object.platformCopies ?? 0) > 0) {
    // Or the sets the target's duplicate rules made of the run's records,
    // which stayed empty once those had gone.
    const copiesKey =
      object.objectApiName === 'DuplicateRecordSet'
        ? 'runRemoval.resultDuplicateSets'
        : 'runRemoval.resultPlatformCopies';
    parts.push(counted(t, copiesKey, object.platformCopies ?? 0));
  }
  // Not found, and not in the recycle bin, or that one unread: never said gone.
  if ((object.notVisible ?? 0) > 0) {
    const notVisibleKey = object.binUnread
      ? 'runRemoval.resultNotVisibleBinUnread'
      : 'runRemoval.resultNotVisible';
    parts.push(counted(t, notVisibleKey, object.notVisible ?? 0));
  }
  // Dated anew by the org alone, as far as it tells: never said changed.
  const redated = object.keptRedated ?? 0;
  const during = object.keptChangedDuring ?? 0;
  if (object.keptChanged > redated + during) {
    parts.push(counted(t, CHANGED_KEYS[subject], object.keptChanged - redated - during));
  }
  if (during > 0) parts.push(counted(t, CHANGED_DURING_KEYS[subject], during));
  if (redated > 0) {
    const box = t('runRemoval.removeIncludeChanged');
    parts.push(counted(t, 'runRemoval.resultRedated', redated, { box }));
  }
  parts.push(...removalHeldParts(t, object));
  if (object.refused > 0) parts.push(counted(t, 'runRemoval.resultRefused', object.refused));
  // A removal stopped part way names what it never got to, an object it
  // never reached too: left in the org, for a removal of what it left.
  if ((object.notReached ?? 0) > 0) {
    parts.push(counted(t, 'runRemoval.resultNotReached', object.notReached ?? 0));
  }
  return parts;
}

/** How many records of each object a removal's question names, a line per object. */
export const RemovalCounts: React.FC<{
  objects: ReadonlyArray<{ objectApiName: string; count: number }>;
  /** Each line's test id takes it, with its object. */
  testId: string;
}> = ({ objects, testId }) => {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col gap-0.5">
      {objects.map((object) => (
        <li
          key={object.objectApiName}
          data-testid={`${testId}-${object.objectApiName}`}
          className="font-mono"
        >
          {counted(
            t,
            FILE_OBJECTS.has(object.objectApiName)
              ? 'runRemoval.removeFiles'
              : 'runRemoval.removeObject',
            object.count,
            { object: object.objectApiName },
          )}
        </li>
      ))}
    </ul>
  );
};

/** Props for {@link ForgeRunRemovalPlan}. */
export interface ForgeRunRemovalPlanProps {
  /** How many records of each object the removal takes, in the order it takes them. */
  plan: ReadonlyArray<{ objectApiName: string; count: number }>;
  /** Records the run or load linked to, which the removal leaves where they are. */
  linked: number;
  /**
   * When the removal that left these records in the org ended, written as the
   * panel writes its dates: absent before any removal left some.
   */
  leftBy?: string;
  /**
   * What stays in the org, and why, said right under what goes: the second
   * line of the question, before anything it can be asked to do besides.
   */
  stays?: React.ReactNode;
}

/**
 * What a removal would take, object by object in the order it takes them,
 * then what it leaves, the linked records among them: the counts a
 * confirmation names — once a removal left records in the org, the ones it
 * left, and it says so.
 */
export const ForgeRunRemovalPlan: React.FC<ForgeRunRemovalPlanProps> = ({
  plan,
  linked,
  leftBy,
  stays,
}) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5" data-testid="forge-removal-plan">
      {leftBy !== undefined && (
        <p data-testid="forge-removal-left-by">{t('runRemoval.removeLeftBy', { date: leftBy })}</p>
      )}
      {plan.length > 0 && <RemovalCounts objects={plan} testId="forge-removal-plan" />}
      {mayHoldQuoteCopies(plan) && (
        <p data-testid="forge-removal-quote-copies">{t('runRemoval.removeQuoteCopies')}</p>
      )}
      {stays !== undefined && <div data-testid="forge-removal-stays">{stays}</div>}
      {linked > 0 && (
        <p data-testid="forge-removal-linked">{counted(t, 'runRemoval.removeLinked', linked)}</p>
      )}
    </div>
  );
};

/**
 * A run as its removal's confirmation reads it: what it created, and, to read
 * what the target runs as the records go, which run of the history it is and
 * the org it wrote to.
 */
type RemovableRun = Pick<
  ForgeExecutionResult,
  | 'idRemapTable'
  | 'idRemapExisting'
  | 'idRemapCreated'
  | 'idRemapWithTheirRecord'
  | 'undo'
  | 'removalLeft'
> &
  Partial<
    Pick<
      ForgeExecutionResult,
      | 'forgeId'
      | 'targetOrgId'
      | 'remapInJournal'
      | 'removalLeftByObject'
      | 'idRemapByObject'
      | 'linkedExistingCount'
      | 'journalGone'
      | 'runUserId'
      | 'directRelations'
    >
  >;

/** Whether a run is given by the removal plan kept of it, the history having dropped it. */
function isKeptPlan(run: RemovableRun | ForgeRemovalPlan): run is ForgeRemovalPlan {
  return 'objects' in run && Array.isArray(run.objects);
}

/**
 * Every record a run created, counted per object in the order a removal takes
 * them, whatever its removals took: what a removal taking them all again sets
 * out to take. Nothing for a plan kept of a run whose ids are in its journal,
 * which counts what is left of them alone.
 */
export function forgeRunCountsCreatedOf(
  run: RemovableRun | ForgeRemovalPlan,
): Array<{ objectApiName: string; count: number }> {
  if (!isKeptPlan(run)) return forgeRunCountsCreated(run);
  if (run.inJournal) return [];
  return run.objects.map(({ objectApiName, ids }) => ({ objectApiName, count: ids.length }));
}

/**
 * Whether what a run's last removal kept, none of the run's own records left,
 * may be the sets the target's duplicate rules made of them, which no plan
 * lists: the run kept the user it wrote as, and that removal kept or had
 * refused records all the same. A removal with the records changed since
 * reads those sets again and takes them (`forge:undo`). Offered nothing, the
 * run left such a set in the org, empty. Never a run the history dropped,
 * whose plan keeps no user.
 */
export function setsLeftOf(run: RemovableRun | ForgeRemovalPlan): boolean {
  if (isKeptPlan(run)) return false;
  return (
    run.runUserId !== undefined &&
    run.undo !== undefined &&
    !removalTookAll(run.undo) &&
    forgeRunCountsLeft(run).length === 0
  );
}

/** Props for {@link ForgeRunRemovalConfirm}. */
export interface ForgeRunRemovalConfirmProps {
  /**
   * The run whose removal is being confirmed — its history entry, or the plan
   * kept of it once the history dropped it; null while none is.
   */
  run: RemovableRun | ForgeRemovalPlan | null;
  /** The org it wrote to, as the user knows it: the word typed to confirm. */
  org: string;
  /** Whether the records changed since the run go too. */
  includeChanged: boolean;
  onIncludeChangedChange: (includeChanged: boolean) => void;
  /**
   * Whether a sweep follows the removal (`ForgeRemovalSweep`): offered for a
   * run the history holds, never ticked unasked. Absent, no sweep is offered.
   */
  sweep?: boolean;
  onSweepChange?: (sweep: boolean) => void;
  /** The ticks under the sweep's list: what it keeps, taken too (`useRemovalSweep`). */
  sweepTicks?: SweepTicks;
  onSweepTicksChange?: (ticks: SweepTicks) => void;
  /**
   * The removal takes every record the run created again, as `forge:undo`
   * does asked `again` (`backAfterRemoval`): when the undo that brought them
   * back ended, written as the panel writes its dates. Absent, it takes what
   * the run's removals left.
   */
  againAfter?: string;
  /**
   * Whether the removal mutes the target's automation through its own
   * bypass, as the box beside what it fires is left, and its toggle: off
   * unless ticked, offered only when a bypass silences something it fires.
   * Absent, no box is offered.
   */
  muteAutomation?: boolean;
  onMuteAutomationChange?: (mute: boolean) => void;
  onClose: () => void;
  onConfirm: () => void;
}

/**
 * The confirmation of a removal of a run's records, wherever it is asked for
 * — the history of runs, or the results of the run: the org named and typed,
 * the records it takes per object and the linked ones it keeps, what an
 * earlier removal left when one did, what the target runs as the records go,
 * and whether the records changed since the run go too. One confirmation, so
 * the two places never say two things.
 *
 * A run the history holds is offered a sweep beside its removal: what the
 * target's automation made for the run, as its user, that the run's id map
 * does not hold — listed once ticked, before the org's name is typed, with
 * what it keeps and the ticks that take that too. A run the history dropped
 * keeps no id map, and is offered none.
 *
 * Its button says what it does and how much, as every removal's does, the
 * sweep included once it is ticked.
 *
 * Asked to take every record the run created again — an undo of a rewind
 * brought back what its removal found gone — it lists them all, and says the
 * undo dated them as changed since the run: they stay unless included.
 *
 * Of a run none of whose own records is left, whose last removal kept the
 * sets the target's duplicate rules made of them (`setsLeftOf`), it says so,
 * and stays held until the records changed since are included, or the sweep
 * ticked: without either the removal has nothing to delete.
 */
export const ForgeRunRemovalConfirm: React.FC<ForgeRunRemovalConfirmProps> = ({
  run,
  org,
  includeChanged,
  onIncludeChangedChange,
  sweep = false,
  onSweepChange,
  sweepTicks,
  onSweepTicksChange,
  againAfter,
  muteAutomation = false,
  onMuteAutomationChange,
  onClose,
  onConfirm,
}) => {
  const { t } = useTranslation();
  const again = againAfter !== undefined;
  // Counted, as a run whose ids are in its journal counts them.
  const plan = useMemo(
    () =>
      run
        ? again
          ? forgeRunCountsCreatedOf(run)
          : isKeptPlan(run)
            ? forgeRemovalPlanCountsLeft(run)
            : forgeRunCountsLeft(run)
        : [],
    [run, again],
  );
  const linked = run ? (isKeptPlan(run) ? run.linked : forgeRunLinkedKeptCount(run)) : 0;
  const sweepOffered =
    onSweepChange !== undefined && run !== null && !isKeptPlan(run) && run.forgeId !== undefined;
  const setsAgain = run !== null && !again && setsLeftOf(run);
  // What the run filled of relations it did not make: emptied again beside
  // the records, or alone when none of those is left.
  const relations = relationsToEmptyOf(run, again);
  const relationsAlone = relations > 0 && plan.length === 0;
  // What the sweep's list says it deletes: what fires as those records go is
  // read with the run's, and the box that mutes it offered with them.
  const [sweepListing, setSweepListing] = useState<ForgeSweepListing | null>(null);
  const sweptObjects = useMemo(
    () =>
      sweepOffered && sweep && sweepListing
        ? sweepTakenObjects(sweepListing, sweepTicks ?? {})
        : [],
    [sweepOffered, sweep, sweepListing, sweepTicks],
  );
  return (
    <DangerConfirm
      open={run !== null}
      onClose={onClose}
      onConfirm={onConfirm}
      title={t(relationsAlone ? 'runRemoval.relations.title' : 'runRemoval.removeTitle', { org })}
      // What goes first, by object below, then what stays: the rules behind
      // the two are one click away, under Details.
      description={t(
        relationsAlone
          ? 'runRemoval.relations.description'
          : setsAgain
            ? 'runRemoval.removeSetsAgainNote'
            : plan.length > 0
              ? 'runRemoval.question.deletes'
              : 'runRemoval.question.deletesUncounted',
        { org },
      )}
      {...(relationsAlone ? {} : { details: [t('runRemoval.removeDescription', { org })] })}
      confirmText={org}
      confirmLabel={
        relationsAlone && !(sweepOffered && sweep)
          ? counted(t, 'runRemoval.relations.confirm', relations)
          : removalConfirmLabel(t, plan, sweepOffered && sweep)
      }
      {...(setsAgain && relations === 0 && !includeChanged && !(sweepOffered && sweep)
        ? { held: t('runRemoval.removeSetsAgainHeld') }
        : {})}
    >
      <ForgeRunRemovalPlan
        plan={plan}
        linked={linked}
        {...(relationsAlone ? {} : { stays: t('runRemoval.question.stays', { org }) })}
        {...(run?.undo && !again && !setsAgain
          ? {
              leftBy:
                formatStoredDate(run.undo.removedAt, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
            }
          : {})}
      />
      {again && (
        <p className="mt-1.5" data-testid="forge-removal-again-note">
          {t('runRemoval.removeAgainNote', { date: againAfter })}
        </p>
      )}
      <ForgeRemovalBeside forgeId={run?.forgeId} again={again} includeChanged={includeChanged} />
      <ForgeRelationsToEmpty count={relations} org={org} />
      <ForgeRemovalAutomation
        forgeId={run?.forgeId}
        org={org}
        targetOrgId={run?.targetOrgId}
        again={again}
        sweptObjects={sweptObjects}
        {...(onMuteAutomationChange
          ? {
              muteBox: (offer) => (
                <AutomationMuteBox
                  offer={offer}
                  checked={muteAutomation}
                  onChange={onMuteAutomationChange}
                  org={org}
                  testId="forge-removal-automation-mute"
                />
              ),
            }
          : {})}
      />
      <label className="flex items-center gap-2 mt-2 cursor-pointer">
        <input
          type="checkbox"
          checked={includeChanged}
          onChange={(e) => onIncludeChangedChange(e.target.checked)}
          data-testid="forge-removal-include-changed"
        />
        {t('runRemoval.removeIncludeChanged')}
      </label>
      {sweepOffered && (
        <>
          <label className="flex items-center gap-2 mt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={sweep}
              onChange={(e) => onSweepChange?.(e.target.checked)}
              data-testid="forge-removal-sweep-toggle"
            />
            {t('runRemoval.removeSweep')}
          </label>
          {sweep && (
            <ForgeRemovalSweep
              forgeId={run?.forgeId}
              org={org}
              {...(sweepTicks ? { ticks: sweepTicks } : {})}
              {...(onSweepTicksChange ? { onTicksChange: onSweepTicksChange } : {})}
              onListing={setSweepListing}
            />
          )}
        </>
      )}
    </DangerConfirm>
  );
};

/** Props for {@link ForgeRunRemovalRunning}. */
export interface ForgeRunRemovalRunningProps {
  /** The id of the request that started the removal, which the extension runs it under. */
  requestId: string | null;
  /** The test id of the line that says it runs; its Stop takes it with `-stop`. */
  testId: string;
}

/**
 * A Forge run's removal under way, from the card that asked for it: that it
 * runs, and its Stop, as Seed's, Sync's and Frozen's removal cards offer one.
 * The extension runs it under the request's id, which the Stop names to
 * `execution:abort`; under an id of its own, only Live Operations could stop
 * it. Stopped, it ends once the call under way is answered, and says what it
 * removed by then.
 */
export const ForgeRunRemovalRunning: React.FC<ForgeRunRemovalRunningProps> = ({
  requestId,
  testId,
}) => {
  const { t } = useTranslation();
  const { requested, cancel } = useOperationCancel(requestId, {
    title: t('runRemoval.stopRefused'),
    message: t('runRemoval.stopRefusedDetail'),
  });
  const line = useWorkFocus<HTMLParagraphElement>(requested ? 'stopping' : 'removing');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p
        ref={line}
        role="status"
        tabIndex={-1}
        data-testid={testId}
        className="text-xs text-text-secondary focus:outline-hidden"
      >
        {requested ? t('runRemoval.stopping') : t('runRemoval.removing')}
      </p>
      {requestId && (
        <Button
          variant="danger"
          size="sm"
          icon={<Square size={11} />}
          disabled={requested}
          focusableWhenDisabled
          onClick={cancel}
          data-testid={`${testId}-stop`}
          className="text-[11px]"
        >
          {t('runRemoval.stopRemoval')}
        </Button>
      )}
    </div>
  );
};

/** Props for {@link ForgeRunRemovalResult}. */
export interface ForgeRunRemovalResultProps {
  /** What the removal did, and the removal whose leftovers it took up, if any. */
  result: Pick<
    ForgeUndoResult,
    | 'status'
    | 'objects'
    | 'userNames'
    | 'leftBy'
    | 'mayHaveBeenWritten'
    | 'callsBeside'
    | 'notLookedFor'
    | 'sweep'
    | 'mutedAutomation'
    | 'heldByOtherParts'
    | 'otherPartsLeft'
    | 'otherPartsNotRemoved'
    | 'wholeOrgNotSwept'
    | 'relations'
  >;
  /** The org it removed from, as the user knows it. */
  org: string;
  /** What it took back: a Forge run unless said. */
  subject?: RemovalSubject;
  /**
   * What the files it leaves are said not to have come with, when the
   * subject's own words would be false: a rewind to a checkpoint that holds
   * files leaves only those the checkpoint holds, or attached outside it.
   */
  filesLeftKey?: string;
  /**
   * Opens the confirmation again with its sweep ticked and its list read:
   * offered when records of the run were kept for what the target's
   * automation likely made. Absent where no removal can follow, as for a run
   * the history dropped, which is offered no sweep.
   */
  onTakeBackMade?: () => void;
  /**
   * Opens the confirmation again with its sweep's list read, for what a call
   * of the run may have written: given for a run a sweep can still list, its
   * records all gone included. Absent, the org itself is where to look.
   */
  onListCalls?: () => void;
  /**
   * The title of a removal its caller knows better than its status does: a
   * seed that took every record its file names, partial for a call or a job
   * of it still open, said "the others stay, as listed" with none listed.
   */
  titleKey?: string;
}

/**
 * What a removal did, object by object — deleted, already gone, kept because
 * changed since the run or because records that stay depend on them, refused
 * — with what the org said about the refusals, the lines the platform copied
 * as the run wrote, the files attached to the records deleted that stay in the
 * org (the removal takes only what the run created), and, for a removal of
 * what an earlier one left, which one. A sweep asked with it says what it did
 * after; a sweep that ran alone, with nothing of the run left to remove, says
 * it alone.
 *
 * Records kept for what was created under them during the run, as its user,
 * are likely held by the target's automation: the result names it and offers
 * the sweep, the one way that takes those and no colleague's work. What the
 * org dated after the run's last write, within a minute of its record, is the
 * automation run late or a person working as the run's user, and is said so,
 * as the command line says it: it read "during the run" since the removal
 * told them apart (`heldByAutomationAfterRun`). Before it,
 * the only way out was to include what changed, which takes that work too.
 */
export const ForgeRunRemovalResult: React.FC<ForgeRunRemovalResultProps> = ({
  result,
  org,
  subject = 'run',
  filesLeftKey = FILES_LEFT_KEYS[subject],
  onTakeBackMade,
  onListCalls,
  titleKey: givenTitleKey,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  const heading = useOutcomeFocus<HTMLHeadingElement>(result);
  // Said once for the removal: the same objects go unchecked under every
  // object that has them.
  const unchecked = [...new Set(result.objects.flatMap((object) => object.unchecked))];
  const heldByAutomation = result.objects.reduce(
    (sum, object) => sum + (object.heldByAutomation ?? 0),
    0,
  );
  const heldAfterRun = Math.min(
    heldByAutomation,
    result.objects.reduce((sum, object) => sum + (object.heldByAutomationAfterRun ?? 0), 0),
  );
  const automationHolders = [
    ...new Set(result.objects.flatMap((object) => object.automationHolders ?? [])),
  ];
  const heldByRefused = result.objects.reduce((sum, o) => sum + (o.heldByRefused ?? 0), 0);
  const refusedHolders = [...new Set(result.objects.flatMap((o) => o.refusedHolders ?? []))];
  const heldByOtherParts = [
    ...new Set((result.heldByOtherParts ?? []).flatMap((part) => part.objects)),
  ];
  const otherPartsLeft = (result.otherPartsLeft ?? []).reduce((sum, part) => sum + part.records, 0);
  // Of a rewind, what was created since the checkpoint is what it takes.
  const automationKeys = AUTOMATION_HELD_KEYS[subject];
  if (result.sweep && result.objects.length === 0 && !result.relations) {
    return <ForgeRunSweepResult result={result.sweep} org={org} userNames={result.userNames} />;
  }
  // A sweep that took all it was asked to made nothing partial: a Sync
  // removal is partial too for a value it could not give back, listed under it.
  const sweepLeft =
    result.status === 'partial' &&
    result.sweep !== undefined &&
    result.sweep.status !== 'success' &&
    tookAllItsRecords(result.objects);
  // Partial for the relations it could not empty again alone: no record of
  // the run stays, as the title of a partial removal says some do.
  const relationsLeft =
    result.status === 'partial' &&
    result.relations !== undefined &&
    relationsLeftOf(result.relations) > 0 &&
    tookAllItsRecords(result.objects);
  const titleKey =
    givenTitleKey ??
    (sweepLeft ? SWEEP_LEFT_KEYS[subject] : undefined) ??
    (relationsLeft ? 'runRemoval.relations.resultLeft' : undefined) ??
    RESULT_TITLE_KEYS[subject][result.status];
  return (
    <section
      aria-labelledby={headingId}
      data-testid="forge-removal-result"
      className="flex flex-col gap-1 mt-1.5 text-[11px]"
    >
      <h4
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className={cn(
          'text-[11px] font-semibold focus:outline-hidden',
          RESULT_TITLE_CLASSES[result.status],
        )}
      >
        {t(titleKey, { org })}
      </h4>
      {result.leftBy !== undefined && (
        <p data-testid="forge-removal-result-left-by" className="text-text-secondary">
          {t('runRemoval.resultLeftBy', {
            date: formatStoredDate(result.leftBy, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
          })}
        </p>
      )}
      <ul className="flex flex-col gap-1">
        {result.objects.map((object) => (
          <li
            key={object.objectApiName}
            data-testid={`forge-removal-result-${object.objectApiName}`}
            className="text-text-secondary"
          >
            <span className="font-mono text-text-primary">{object.objectApiName}</span>
            {colon()}
            {outcomeParts(t, object, subject).join(' · ')}
            {/* Kept and said so, an order in Draft lost unsaid the lines the
                run had written under it. */}
            {object.takenUnderKept && object.takenUnderKept.count > 0 && (
              <p
                data-testid={`forge-removal-under-kept-${object.objectApiName}`}
                className="ml-3 mt-0.5 wrap-break-word"
              >
                {counted(
                  t,
                  UNDER_KEPT_KEYS[subject] ?? 'runRemoval.resultUnderKept',
                  object.takenUnderKept.count,
                  {
                    objects: object.takenUnderKept.objects.join(', '),
                  },
                )}
              </p>
            )}
            {object.takenUnderOtherParts && object.takenUnderOtherParts.count > 0 && (
              <p
                data-testid={`forge-removal-under-other-parts-${object.objectApiName}`}
                className="ml-3 mt-0.5 wrap-break-word"
              >
                {counted(t, 'runRemoval.resultUnderOtherParts', object.takenUnderOtherParts.count, {
                  objects: object.takenUnderOtherParts.objects.join(', '),
                })}
              </p>
            )}
            <RedatedByAutomationLine
              redated={object.redatedByAutomation}
              userNames={result.userNames}
              of={WRITTEN_BY[subject]}
              testId={`forge-removal-redated-by-automation-${object.objectApiName}`}
            />
            {/* Taken along unsaid, a contact made by hand under an account of
                a load went with the account, the result counting the load's
                contacts alone. */}
            {object.tookAlong && object.tookAlong.count > 0 && (
              <p
                data-testid={`forge-removal-took-along-${object.objectApiName}`}
                className="ml-3 mt-0.5 wrap-break-word"
              >
                {counted(t, TOOK_ALONG_KEYS[subject], object.tookAlong.count, {
                  objects: object.tookAlong.objects.join(', '),
                })}
              </p>
            )}
            {/* Gone with them unsaid too, the contact a trigger made with an
                account of a load: it came with the load, unchanged since. */}
            {object.cameAlong && object.cameAlong.count > 0 && (
              <p
                data-testid={`forge-removal-came-along-${object.objectApiName}`}
                className="ml-3 mt-0.5 wrap-break-word"
              >
                {counted(t, CAME_ALONG_KEYS[subject], object.cameAlong.count, {
                  objects: object.cameAlong.objects.join(', '),
                })}
              </p>
            )}
            {/* Of a run stopped and taken up: the lines its other part wrote
                under an order this one activated go with the order. */}
            {object.tookOfOtherParts && object.tookOfOtherParts.count > 0 && (
              <p
                data-testid={`forge-removal-took-of-other-parts-${object.objectApiName}`}
                className="ml-3 mt-0.5 wrap-break-word"
              >
                {counted(t, 'runRemoval.resultTookOfOtherParts', object.tookOfOtherParts.count, {
                  objects: object.tookOfOtherParts.objects.join(', '),
                })}
              </p>
            )}
            {object.reasons.length > 0 && (
              <ul className="ml-3 mt-0.5 list-disc list-inside wrap-break-word">
                {object.reasons.map((reason) => (
                  <li key={reason}>{removalReasonText(reason, t)}</li>
                ))}
              </ul>
            )}
            {activatedRecordHints(object.reasons).map((hint) => (
              <ErrorExplanation key={hint.explanationKey} hint={hint} className="ml-3 mt-0.5" />
            ))}
            {object.filesLeft && object.filesLeft.count > 0 && (
              <p
                data-testid={`forge-removal-files-${object.objectApiName}`}
                className="ml-3 mt-0.5 wrap-break-word"
              >
                {counted(t, filesLeftKey, object.filesLeft.count, {
                  org,
                  names:
                    object.filesLeft.names.join(', ') +
                    (object.filesLeft.count > object.filesLeft.names.length ? ', …' : ''),
                })}
              </p>
            )}
          </li>
        ))}
      </ul>
      <ForgeRelationsEmptied said={result.relations} org={org} />
      {/* Kept with an order the org would not give back to a draft, its items
          and prices stay however often what changed since is included. */}
      {heldByRefused > 0 && (
        <p
          data-testid="forge-removal-held-by-refused"
          className="text-status-warning wrap-break-word"
        >
          {counted(t, 'runRemoval.resultHeldByRefused', heldByRefused, {
            objects: refusedHolders.join(', '),
          })}
        </p>
      )}
      {/* Of a run stopped and taken up, what one part's removal leaves to the
          other: its own advice was to include what changed, which takes what
          others added since too; removing the other part takes the holders. */}
      {heldByOtherParts.length > 0 && (
        <p
          data-testid="forge-removal-held-by-other-parts"
          className="text-text-secondary wrap-break-word"
        >
          {t('runRemoval.resultHeldByOtherParts', { objects: heldByOtherParts.join(', ') })}
        </p>
      )}
      {otherPartsLeft > 0 && (
        <p data-testid="forge-removal-other-parts-left" className="text-text-secondary">
          {counted(t, 'runRemoval.resultOtherPartsLeft', otherPartsLeft, { org })}
        </p>
      )}
      {/* Said unless the line above already names that part and its removal. */}
      {heldByOtherParts.length === 0 && (
        <ForgeOtherPartsNote
          parts={result.otherPartsNotRemoved ?? []}
          org={org}
          testId="forge-removal-other-parts-not-removed"
        />
      )}
      {unchecked.length > 0 && (
        <p data-testid="forge-removal-unchecked" className="text-text-secondary">
          {t('runRemoval.resultUnchecked', { objects: unchecked.join(', ') })}
        </p>
      )}
      {/* A call of the run whose answer was lost may have written its rows:
          the removal knows no id of theirs, and says so rather than read as
          one that took everything. */}
      {(result.mayHaveBeenWritten ?? 0) > 0 && (
        <p data-testid="forge-removal-unreachable" className="text-status-warning">
          {counted(t, 'runRemoval.resultMayHaveBeenWritten', result.mayHaveBeenWritten ?? 0, {
            org,
          })}
        </p>
      )}
      {/* Of those, what the org holds of the same values, and which other run
          may have written it: said, for no one to delete another's by hand. */}
      <CallsBeside
        objects={result.callsBeside}
        words="runRemoval.resultCallsBeside"
        testId="forge-removal-calls-beside"
        org={org}
      />
      {/* Why some of them were never looked for in the org: counted with the
          rest, they read as rows the target was searched for. */}
      {(result.notLookedFor?.notJournaled ?? 0) > 0 && (
        <p data-testid="forge-removal-not-journaled" className="text-text-secondary">
          {counted(t, 'runRemoval.resultNotJournaled', result.notLookedFor?.notJournaled ?? 0, {
            org,
          })}
        </p>
      )}
      {(result.notLookedFor?.callsAfterRemoval ?? 0) > 0 && (
        <p data-testid="forge-removal-calls-not-looked-for" className="text-status-warning">
          {counted(
            t,
            'runRemoval.resultCallsNotLookedFor',
            result.notLookedFor?.callsAfterRemoval ?? 0,
            { org },
          )}
        </p>
      )}
      {/* What to do about them: said out of the removal's reach and no more,
          they were left to be found in the org by nothing. */}
      {(result.mayHaveBeenWritten ?? 0) + (result.notLookedFor?.callsAfterRemoval ?? 0) > 0 && (
        <div data-testid="forge-removal-calls-way" className="flex flex-col gap-1">
          <p className="text-text-secondary">
            {t(onListCalls ? 'runRemoval.resultCallsListed' : 'runRemoval.resultCallsByDate', {
              org,
            })}
          </p>
          {onListCalls && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onListCalls}
              data-testid="forge-removal-list-calls"
              className="self-start text-[11px]"
            >
              {t('runRemoval.resultCallsShowList')}
            </Button>
          )}
        </div>
      )}
      {result.sweep && (
        <ForgeRunSweepResult result={result.sweep} org={org} userNames={result.userNames} />
      )}
      {/* Of a clone of the whole org removed without its sweep, as it is
          unless asked: what the target's automation made in the run's hours
          was not looked for, and stays. */}
      {result.wholeOrgNotSwept && (
        <p data-testid="forge-removal-whole-org-not-swept" className="text-text-secondary">
          {t('runRemoval.wholeOrgNotSwept', { org })}
        </p>
      )}
      {automationKeys && heldByAutomation > 0 && (
        <div data-testid="forge-removal-held-by-automation" className="flex flex-col gap-1">
          <p className="text-status-warning wrap-break-word">
            {counted(
              t,
              heldAfterRun === 0
                ? automationKeys.held
                : heldAfterRun === heldByAutomation
                  ? automationKeys.heldAfter
                  : automationKeys.heldPartlyAfter,
              heldByAutomation,
              { objects: automationHolders.join(', '), after: formatNumber(heldAfterRun) },
            )}
          </p>
          {/* A sweep that left them left them for a reason its list says. */}
          {result.sweep && (
            <p data-testid="forge-removal-held-sweep-left" className="text-text-secondary">
              {t('runRemoval.heldSweepLeft')}
            </p>
          )}
          {onTakeBackMade && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={onTakeBackMade}
                data-testid="forge-removal-take-back-made"
                className="self-start text-[11px]"
              >
                {t(automationKeys.takeBack)}
              </Button>
              <p className="text-text-secondary">{t(automationKeys.note)}</p>
            </>
          )}
        </div>
      )}
      {/* What the removal muted of what it fired, when its box was ticked. */}
      <MutedAutomationResult
        muted={result.mutedAutomation}
        org={org}
        testId="forge-removal-result-muted"
      />
    </section>
  );
};

/** Props for {@link ForgeRunRemovalMark}. */
export interface ForgeRunRemovalMarkProps {
  /** What the history entry remembers of the removal. */
  mark: ForgeUndoMark;
  /** When the removal ended, written as the panel writes its dates. */
  date: string;
}

/**
 * The line a run whose records were removed carries above its action: what
 * every removal took, and what the last one left — kept, refused, or not
 * reached before a cancel.
 */
export const ForgeRunRemovalMark: React.FC<ForgeRunRemovalMarkProps> = ({ mark, date }) => {
  const { t } = useTranslation();
  const notReached = mark.notReached ?? 0;
  const notVisible = mark.notVisible ?? 0;
  const parts = [
    mark.deleted > 0 ? counted(t, 'runRemoval.resultDeleted', mark.deleted) : undefined,
    mark.alreadyGone > 0 ? counted(t, 'runRemoval.resultGone', mark.alreadyGone) : undefined,
    mark.kept > 0 ? counted(t, 'runRemoval.resultKept', mark.kept) : undefined,
    mark.refused > 0 ? counted(t, 'runRemoval.resultRefused', mark.refused) : undefined,
    notReached > 0 ? counted(t, 'runRemoval.resultNotReached', notReached) : undefined,
    notVisible > 0 ? counted(t, 'runRemoval.resultNotVisible', notVisible) : undefined,
    relationsMarkPart(t, mark),
  ].filter((part): part is string => part !== undefined);
  return (
    <p data-testid="forge-removal-mark" className="text-[10px] text-text-secondary">
      {t(markOfRelationsAlone(mark) ? 'runRemoval.relations.emptiedOn' : 'runRemoval.removedOn', {
        date,
      })}{' '}
      {parts.join(' · ')}
    </p>
  );
};
