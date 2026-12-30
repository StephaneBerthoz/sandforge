import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { SyncExecutionResult, SyncObjectResult } from '@sandforge/shared';
import { syncCutShort, syncRefusedForGood } from '@sandforge/shared';
import { PartSuspense } from '../../components/ui/PartSuspense';
import { RecordErrorGroups } from '../../components/ui/RecordErrorGroups';
import { RunDeletedLine } from '../../components/ui/RunDeletedLine';
import { RunOutcome, runDrawnAsFailed, runOutcomeOf } from '../../components/ui/RunOutcome';
import { formatNumber } from '../../utils/formatters';
import { useRunNoteText } from '../../utils/useRunNotes';
import { unansweredSentence } from '../../utils/unansweredRun';
import { ValuesSetSince } from '../shared/ValuesSetSince';
import { readCutOf } from './SyncReadCutLine';
import { SyncNoteLines, useSyncNoteText } from './syncNoteParts';
import { useRunErrorText } from './useRunErrorText';
import { withColon } from '../../i18n/typography';

/** The sum of one count over a run's objects. */
function sumOf(result: SyncExecutionResult, count: (object: SyncObjectResult) => number): number {
  return result.objectResults.reduce((sum, object) => sum + count(object), 0);
}

/** The records of a run a stop left before they were sent again: failed, and written by the next run. */
export function syncNotSentAgainOf(result: SyncExecutionResult): number {
  return sumOf(result, (object) => object.notSentAgain?.records ?? 0);
}

/**
 * The records of an object the run wrote, of all it was to: of one a stop cut
 * part way, those never sent among them. Counted of those sent alone, an
 * object stopped at 26 of its 35 records read "26/26".
 */
export function writtenOfObject(object: SyncObjectResult): string {
  return `${object.success}/${object.processed + (object.notSent ?? 0)}`;
}

/**
 * What a run wrote and what the target refused of it. The totals of a result
 * count neither the records a delta run deleted as the source had, nor the
 * deletes refused, nor the records an earlier run left without a lookup that
 * this one set: a run that did nothing else read as one that wrote nothing.
 */
function countsOf(result: SyncExecutionResult): {
  /** The records it wrote. */
  synced: number;
  /** Of the records it sent to be written, those refused. */
  unwritten: number;
  /** The records a stop kept from the object it cut. */
  notSent: number;
  /** The records of the objects its configuration deletes. */
  removed: number;
  /** The records it deleted because the source had. */
  deleted: number;
  /** Every record refused, written or deleted. */
  failed: number;
  /** Those refused as first sent, that a stop left before they went again. */
  notSentAgain: number;
} {
  const set = sumOf(result, (object) => object.lookupsFromEarlierRuns?.set ?? 0);
  // The totals add an object the run deletes to those it writes.
  const deletes = (count: 'success' | 'failed'): number =>
    sumOf(result, (object) => (object.operation === 'delete' ? object[count] : 0));
  const removed = deletes('success');
  const written = result.totalSuccess - removed;
  const notSentAgain = syncNotSentAgainOf(result);
  return {
    synced: written > 0 ? written : set,
    unwritten: written > 0 ? result.totalFailed - deletes('failed') : 0,
    notSent: sumOf(result, (object) => (object.operation === 'delete' ? 0 : (object.notSent ?? 0))),
    removed,
    deleted: sumOf(result, (object) => object.delta?.deleted ?? 0),
    failed:
      result.totalFailed -
      notSentAgain +
      sumOf(result, (object) => object.delta?.deleteFailed ?? 0),
    notSentAgain,
  };
}

/** Whether the run ended before its last object: at the person's cancel, or by itself. */
const stoppedEarly = (result: SyncExecutionResult): boolean =>
  result.cancelled === true || syncCutShort(result);

/**
 * The run in one sentence: what it wrote and where, what it deleted, as its
 * configuration asks or as the source had, and how many records failed. "Of" only when the target refused
 * some, or a stop kept some from the object it cut: what a run skips, an earlier run copied, or the target held.
 */
export function syncOutcomeSentence(
  t: TFunction,
  result: SyncExecutionResult,
  org: string,
): string {
  const { synced, unwritten, notSent, removed, deleted, failed, notSentAgain } = countsOf(result);
  const where = org || t('syncParts.outcome.theTarget');
  const count = { count: synced, formatted: formatNumber(synced), org: where };
  const said: string[] = [];
  if (synced + removed + deleted === 0 && result.mayHaveWritten === true) {
    said.push(unansweredSentence(t, stoppedEarly(result), where));
  } else if (stoppedEarly(result)) {
    said.push(
      synced > 0
        ? notSent > 0
          ? t('syncParts.outcome.stoppedOfRead', {
              ...count,
              total: formatNumber(synced + unwritten + notSent),
            })
          : t('syncParts.outcome.stopped', count)
        : removed + deleted > 0
          ? t('syncParts.outcome.stoppedEarly')
          : t('syncParts.outcome.stoppedNothing', { org: where }),
    );
  } else if (synced > 0) {
    said.push(
      unwritten > 0
        ? t('syncParts.outcome.syncedOf', {
            count: synced + unwritten,
            written: formatNumber(synced),
            total: formatNumber(synced + unwritten),
            org: where,
          })
        : t('syncParts.outcome.synced', count),
    );
  } else if (removed + deleted === 0) {
    said.push(t('syncParts.outcome.nothing', { org: where }));
  }
  if (removed > 0) {
    said.push(
      t('syncParts.outcome.removed', {
        count: removed,
        formatted: formatNumber(removed),
        org: where,
      }),
    );
  }
  if (deleted > 0) {
    said.push(
      t('syncParts.outcome.deleted', {
        count: deleted,
        formatted: formatNumber(deleted),
        org: where,
      }),
    );
  }
  if (failed > 0) {
    said.push(t('syncParts.outcome.failed', { count: failed, formatted: formatNumber(failed) }));
  }
  if (notSentAgain > 0) {
    said.push(
      t('syncParts.outcome.notSentAgain', {
        count: notSentAgain,
        formatted: formatNumber(notSentAgain),
      }),
    );
    // The same for every object of the run: what the whole of it does, made again.
    const runAgain = result.objectResults.find((object) => object.notSentAgain?.runAgain)
      ?.notSentAgain?.runAgain;
    if (runAgain) said.push(t(`syncParts.outcome.notSentAgainThen.${runAgain}`));
  }
  return said.join(' ');
}

/**
 * The objects that went in short of something the run's status does not
 * count: a lookup or a field left out of their records, a value the target
 * keeps in a field it takes only as a record is created, files not copied, or
 * a read the bound cut. Each says which on its own lines.
 */
export function syncObjectsShort(result: SyncExecutionResult): number {
  return result.objectResults.filter(
    (object) =>
      readCutOf(result, object.objectApiName) !== undefined ||
      (object.lookupsLeftOut?.length ?? 0) > 0 ||
      (object.lookupsFromEarlierRuns?.kept.length ?? 0) > 0 ||
      object.writtenWithoutFields !== undefined ||
      object.createOnlyKept !== undefined ||
      (object.encryptedLeftOut?.length ?? 0) > 0 ||
      (object.files !== undefined &&
        object.files.tooLarge +
          object.files.pastRunCap +
          object.files.external +
          object.files.recordNotWritten +
          object.files.failed >
          0),
  ).length;
}

/** The objects of the run that `holds` is true of, by name. */
function objectsOf(
  result: SyncExecutionResult,
  holds: (object: SyncObjectResult) => boolean,
): string[] {
  return result.objectResults.filter(holds).map((object) => object.objectApiName);
}

/** Whether the run could not carry all that the source deleted of an object. */
const deletionsOwed = (object: SyncObjectResult): boolean =>
  object.delta?.deletionError !== undefined;

/** Whether the run left an object out before it wrote. */
const leftOutWhole = (object: SyncObjectResult): boolean => object.leftOutWhole === true;

/** Whether the target refused some of an object: a record sent, or a delete the source called for. */
const refusedSome = (object: SyncObjectResult): boolean =>
  syncRefusedForGood(object) > 0 || (object.delta?.deleteFailed ?? 0) > 0;

/**
 * What a run notes of an object the target refused nothing of: records left
 * to the platform, files not copied, a watermark not saved, why it was left
 * out. Kept with the refusals in `errors`, they were drawn as refusals.
 */
export function syncNotesOf(object: SyncObjectResult): readonly string[] {
  return refusedSome(object) ? [] : object.errors;
}

/** Props for {@link SyncObjectNotes}. */
export interface SyncObjectNotesProps {
  result: SyncObjectResult;
  testId: string;
}

/** The notes of one object ({@link syncNotesOf}), under its other lines, none of them an error. */
export const SyncObjectNotes: React.FC<SyncObjectNotesProps> = ({ result, testId }) => {
  const notes = syncNotesOf(result);
  if (notes.length === 0) return null;
  return (
    <PartSuspense fallback={null}>
      <SyncNoteLines notes={notes} testId={testId} />
    </PartSuspense>
  );
};

/** Props for {@link SyncRunOutcomeLines}. */
interface SyncRunOutcomeLinesProps {
  result: SyncExecutionResult;
  org: string;
  testId: string;
}

/**
 * Under the sentence, a line for each thing the run is short of. A run whose
 * status is no success never opens on the sentence alone: it read as one that
 * went through, but for the colour of an icon no screen reader says.
 */
const SyncRunOutcomeLines: React.FC<SyncRunOutcomeLinesProps> = ({ result, org, testId }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const short = syncObjectsShort(result);
  const owed = objectsOf(result, deletionsOwed);
  const leftOut = objectsOf(result, leftOutWhole);
  // Of a run a person stopped, the objects it had not come to: its sentence
  // counts none of them. Nothing more than the sentence says, it is left out.
  const why = useRunErrorText(result.error === 'Cancelled.' ? undefined : result.error);
  const line = (id: string, text: string): React.ReactNode => (
    <p className="text-xs text-text-primary" data-testid={`${testId}-${id}`}>
      {text}
    </p>
  );
  const unsaid =
    result.status !== 'success' &&
    !stoppedEarly(result) &&
    why === undefined &&
    short + owed.length + leftOut.length + countsOf(result).failed === 0;
  return (
    <>
      {/* What the removal below, or the history's, took of it since. */}
      <RunDeletedLine runId={result.created?.runId} testId={`${testId}-deleted`} />
      {why !== undefined && line('why', noteText(why))}
      {owed.length > 0 &&
        line(
          'deletions',
          t('syncParts.outcome.deletionsOwed', {
            org: org || t('syncParts.outcome.theTarget'),
            objects: owed.join(', '),
          }),
        )}
      {leftOut.length > 0 &&
        line('left-out', t('syncParts.outcome.leftOut', { objects: leftOut.join(', ') }))}
      {short > 0 &&
        line(
          'short',
          t('syncParts.outcome.short', { count: short, formatted: formatNumber(short) }),
        )}
      {unsaid &&
        line('status', t(result.status === 'partial' ? 'syncParts.partial' : 'syncParts.failed'))}
    </>
  );
};

/** Props for {@link SyncRunOutcome}. */
export interface SyncRunOutcomeProps {
  result: SyncExecutionResult;
  /** The target, as the user knows it; empty when the page does not know it. */
  org: string;
  /** What to do next with what the run wrote: its removal, its check, the rewind. */
  next?: React.ReactNode;
  /** The run in detail, object by object. */
  children: React.ReactNode;
  /** Every test id starts with it: `sync-result` on the wizard, `quick-sync-result` on Quick Sync. */
  testId: string;
}

/**
 * The results of a Sync or a Quick Sync, in the order Forge's and Seed's are
 * read in: one sentence, what the target refused by reason, the next steps,
 * then the objects. They opened on a badge and three totals, and what was
 * refused was under each object, below everything the run could be asked.
 */
export const SyncRunOutcome: React.FC<SyncRunOutcomeProps> = ({
  result,
  org,
  next,
  children,
  testId,
}) => {
  const { t } = useTranslation();
  const noteText = useSyncNoteText();
  const { synced, removed, deleted, failed, notSentAgain } = countsOf(result);
  const cancelled = result.cancelled === true;
  const refused = result.objectResults.filter(
    (object) => refusedSome(object) && object.errors.length > 0,
  );
  return (
    <RunOutcome
      kind={runOutcomeOf({
        status: result.status,
        stopped: stoppedEarly(result) || result.error !== undefined,
        simulation: false,
        written: synced + removed + deleted,
        shortfalls:
          syncObjectsShort(result) +
          objectsOf(result, (object) => deletionsOwed(object) || leftOutWhole(object)).length,
      })}
      failed={runDrawnAsFailed({ status: result.status, cancelled, failedRecords: failed })}
      sentence={syncOutcomeSentence(t, result, org)}
      lines={<SyncRunOutcomeLines result={result} org={org} testId={testId} />}
      refusals={
        refused.length > 0 && (
          <div className="flex flex-col gap-3" data-testid={`${testId}-refusals`}>
            {refused.map((object) => (
              <div
                key={object.objectApiName}
                className="flex flex-col gap-1 rounded-sm border border-status-error/30 px-3 py-2"
              >
                <span className="font-mono text-xs text-text-primary">{object.objectApiName}</span>
                <RecordErrorGroups
                  objectApiName={object.objectApiName}
                  errors={object.errors}
                  {...(object.refusalsDropped
                    ? {
                        recordsFailed: syncRefusedForGood(object),
                        recordsListed: syncRefusedForGood(object) - object.refusalsDropped,
                      }
                    : {})}
                  testIdPrefix={testId}
                  sayOther={noteText}
                />
              </div>
            ))}
          </div>
        )
      }
      next={
        next && (
          <section
            aria-labelledby={`${testId}-next-title`}
            className="flex flex-col gap-2"
            data-testid={`${testId}-next`}
          >
            <h3 id={`${testId}-next-title`} className="text-xs font-semibold text-text-primary">
              {t('common.runOutcome.nextSteps')}
            </h3>
            {next}
          </section>
        )
      }
      testId={testId}
    >
      <ValuesSetSince values={result.valuesSetSince} testId={`${testId}-set-since`} />
      {children}
      {/* The totals, under what they add up. */}
      <div
        className="flex flex-wrap items-center gap-3 text-xs text-text-secondary"
        data-testid={`${testId}-summary`}
      >
        <span>
          {withColon(t('syncParts.totalProcessed'))}{' '}
          <strong className="text-text-primary">{formatNumber(result.totalProcessed)}</strong>
        </span>
        <span>
          {withColon(t('syncParts.totalSuccess'))}{' '}
          <strong className="text-text-primary">{formatNumber(result.totalSuccess)}</strong>
        </span>
        {result.totalFailed - notSentAgain > 0 && (
          <span className="text-status-error">
            {withColon(t('syncParts.totalFailed'))}{' '}
            <strong>{formatNumber(result.totalFailed - notSentAgain)}</strong>
          </span>
        )}
        {notSentAgain > 0 && (
          <span data-testid={`${testId}-not-sent-again`}>
            {withColon(t('syncParts.totalNotSentAgain'))}{' '}
            <strong className="text-text-primary">{formatNumber(notSentAgain)}</strong>
          </span>
        )}
      </div>
    </RunOutcome>
  );
};
