import React from 'react';
import { useTranslation } from 'react-i18next';
import { useRunDeletion } from '../../stores/useRunDeletionStore';
import { useSyncHistoryStore } from '../../stores/useSyncHistoryStore';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { Icon } from '../../components/ui/Icon';
import { formatStoredDate, formatNumber } from '../../utils/formatters';
import { useRunNoteText } from '../../utils/useRunNotes';
import { useRunErrorText } from './useRunErrorText';
import { runFileStopWords } from '../../utils/runFileStop';
import { SyncDeltaLine } from './SyncDeltaLine';
import { SyncPricebookLine } from './SyncPricebookLine';
import { SyncReadCutLine, readCutOf } from './SyncReadCutLine';
import { SyncFilesLine, SyncFilesSummary } from './SyncFilesLine';
import { SyncRunRemoval, SyncRunVerify } from './syncRemovalParts';
import { syncRunWroteRecords } from './syncRunWrote';
import { SyncAlreadyCopiedLine } from './SyncWriteCheck';
import { SyncEarlierCopiesNotice } from './SyncEarlierCopies';
import { SyncObjectNotes, syncNotesOf, writtenOfObject, syncNotSentAgainOf } from './SyncOutcome';
import { useSyncNoteText } from './syncNoteParts';
import { RecordErrorGroups } from '../../components/ui/RecordErrorGroups';
import { ForgeCurrenciesResult } from '../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../Forge/PriceCurrenciesResult';
import { ForgeContactPointsResult } from '../Forge/ForgeContactPointsResult';
import { SyncAnonymizedLine } from './SyncAnonymizedLine';
import { SyncMatchedOnlyLines } from './SyncMatchedOnlyLines';
import { SyncRelatedLines } from './SyncRelatedLines';
import { SyncWrittenLines, hasWrittenLines, linkedOf } from './SyncWrittenLines';
import { stillRanOf } from '../shared/RecordTypeGivenLine';
import { heldRecordChoiceOf } from './heldRecordChoice';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RunDeletedLine } from '../../components/ui/RunDeletedLine';
import { RunReactionPart } from '../../components/ui/RunReactionPart';
import { RewoundMark } from '../../components/ui/RewoundMark';
import { SyncMatchKeyLine } from './SyncMatchKeyLine';
import type { RewoundMark as RewoundMarkOf, SyncHistoryEntry } from '@sandforge/shared';
import { syncRefusedForGood } from '@sandforge/shared';
import { withColon } from '../../i18n/typography';

/** Map sync status to badge variant. */
const statusVariant: Record<string, BadgeVariant> = {
  success: 'success',
  partial: 'warning',
  failure: 'error',
};

/** What started the run, in words. */
const TRIGGERED_BY_KEYS: Record<SyncHistoryEntry['triggeredBy'], string> = {
  manual: 'sync.history.triggeredManual',
  schedule: 'sync.history.triggeredSchedule',
  rerun: 'sync.history.triggeredRerun',
  pipeline: 'sync.history.triggeredPipeline',
};

/** Props for {@link SyncHistoryDetail}. */
export interface SyncHistoryDetailProps {
  /** The mark of the rewind that took the run back, when one did. */
  rewound?: RewoundMarkOf;
}

/**
 * SyncHistoryDetail renders the detailed view of a single sync execution.
 * Shows per-object results, config snapshot summary, and a "Run Again" button.
 */
export const SyncHistoryDetail: React.FC<SyncHistoryDetailProps> = ({ rewound }) => {
  const { t } = useTranslation();
  const noteText = useSyncNoteText();
  const runText = useRunNoteText();
  const { selectedEntry, clearSelection, rerun } = useSyncHistoryStore();
  const why = useRunErrorText(selectedEntry?.result.error);

  const deletion = useRunDeletion(selectedEntry?.result.created?.runId);

  if (!selectedEntry) return null;

  const { result, configSnapshot, startTime, endTime, triggeredBy } = selectedEntry;
  /** The records it wrote, while the target may still hold some. */
  const wrote =
    result.created && syncRunWroteRecords(result.created) && deletion?.whole !== true
      ? result.created
      : undefined;
  const heldChoice = heldRecordChoiceOf(configSnapshot);

  return (
    <div
      className="flex flex-col gap-(--sf-space-3) p-(--sf-space-3) border border-(--sf-border) rounded-sm"
      data-testid="sync-history-detail"
    >
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-(--sf-space-2)">
          <h4 className="text-sm font-semibold text-text-primary">
            {configSnapshot.name ?? t('sync.history.detailTitle')}
          </h4>
          {/* A run a cancel stopped reads as cancelled, not as the partial
              status its objects came to; the text below says before what. */}
          {result.cancelled ? (
            <Badge variant="default">{t('syncParts.cancelled')}</Badge>
          ) : (
            <Badge variant={statusVariant[result.status] ?? 'default'}>
              {t(`sync.history.status_${result.status}`)}
            </Badge>
          )}
        </div>
        <button
          type="button"
          className="text-xs px-2 py-1 rounded-sm bg-(--sf-button-secondary-bg) text-(--sf-button-secondary-fg) outline-1 -outline-offset-1 outline-(--sf-button-secondary-border) hover:bg-(--sf-button-secondary-hover)"
          onClick={clearSelection}
          data-testid="detail-close-btn"
          aria-label={t('common.close')}
        >
          <Icon name="close" />
        </button>
      </div>

      {/* Meta info. The times are read from storage: one that is not a date
          reads as unknown, where formatting it threw and the detail did not
          open. */}
      <div className="flex gap-(--sf-space-3) text-xs text-text-secondary">
        <span>{formatStoredDate(startTime, 'yyyy-MM-dd HH:mm:ss') ?? t('common.dateUnknown')}</span>
        <span>
          {withColon(t('sync.history.triggeredBy'))} {t(TRIGGERED_BY_KEYS[triggeredBy])}
        </span>
        {endTime && (
          <span>
            {withColon(t('sync.history.endTime'))}{' '}
            {formatStoredDate(endTime, 'HH:mm:ss') ?? t('common.dateUnknown')}
          </span>
        )}
      </div>

      {/* A rewind took the run back: before its removal, which then finds
          what the rewind deleted gone, and keeps what it gave back. */}
      {rewound && <RewoundMark mark={rewound} testId="sync-history-detail-rewound" />}
      {/* And what its removal, below, took of it since. */}
      <RunDeletedLine runId={result.created?.runId} testId="sync-history-detail-deleted" />

      {/* Summary cards */}
      <div className="grid grid-cols-4 gap-(--sf-space-2)">
        <Card>
          <CardBody>
            <div className="text-center">
              <div className="text-lg font-bold text-text-primary">
                {formatNumber(result.totalProcessed)}
              </div>
              <div className="text-[10px] text-text-secondary">{t('syncParts.totalProcessed')}</div>
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <div className="text-center">
              <div className="text-lg font-bold text-status-success">
                {formatNumber(result.totalSuccess)}
              </div>
              <div className="text-[10px] text-text-secondary">{t('syncParts.totalSuccess')}</div>
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <div className="text-center">
              <div className="text-lg font-bold text-status-error">
                {formatNumber(result.totalFailed - syncNotSentAgainOf(result))}
              </div>
              <div className="text-[10px] text-text-secondary">{t('syncParts.totalFailed')}</div>
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardBody>
            <div className="text-center">
              <div className="text-lg font-bold text-text-secondary">
                {formatNumber(result.totalSkipped)}
              </div>
              <div className="text-[10px] text-text-secondary">{t('syncParts.totalSkipped')}</div>
            </div>
          </CardBody>
        </Card>
      </div>

      {/*
        Why the run ended. Until 1.23.1 a run that threw before it read an
        object showed "failure" and four zeroes, with its reason only in the
        output channel and a toast the user had already dismissed.
      */}
      {why && (
        <Card>
          <CardBody>
            <h5 className="mb-1 text-xs font-semibold text-status-error">
              {t('sync.history.failureReason')}
            </h5>
            <p className="text-[11px] text-text-primary" data-testid="history-failure-reason">
              {runText(why)}
            </p>
          </CardBody>
        </Card>
      )}

      {/* The files of the records it wrote, when the configuration copies them. */}
      {configSnapshot.files && (
        <SyncFilesSummary
          outcomes={result.objectResults.flatMap((obj) => (obj.files ? [obj.files] : []))}
          testId="history-files-summary"
        />
      )}

      {/* The emails and phone numbers the run wrote, said once for it. */}
      {result.contactPoints && <ForgeContactPointsResult report={result.contactPoints} />}
      {/* And what it anonymized before it wrote. */}
      {result.anonymization && (
        <SyncAnonymizedLine report={result.anonymization} testId="history-anonymized" />
      )}
      {/* And the objects it matched and never wrote. */}
      <SyncMatchedOnlyLines matched={result.matched} testId="history-matched-only" />
      <SyncRelatedLines related={result.related} testId="history-related" />

      {/* Per-object results */}
      <div className="flex flex-col gap-(--sf-space-2)">
        <h5 className="text-xs font-semibold text-text-primary">
          {t('sync.history.objectResults')}
        </h5>
        {result.objectResults.map((obj) => (
          <Card key={obj.objectApiName} data-testid={`object-result-${obj.objectApiName}`}>
            <CardHeader
              title={obj.objectApiName}
              subtitle={`${t(`syncParts.operations.${obj.operation}`)} - ${writtenOfObject(obj)}`}
            />
            <CardBody>
              <div
                className="flex gap-(--sf-space-3) text-[10px]"
                data-testid={`history-counts-${obj.objectApiName}`}
              >
                <span>
                  {withColon(t('sync.history.processed'))} {formatNumber(obj.processed)}
                </span>
                <span className="text-status-success">
                  {withColon(t('sync.history.successCount'))} {formatNumber(obj.success)}
                </span>
                <span className="text-status-error">
                  {withColon(t('sync.history.failedCount'))} {formatNumber(syncRefusedForGood(obj))}
                </span>
                {/* What the run linked rather than wrote is kept among the
                    result's skipped: counted linked, as the lines under it say. */}
                <span>
                  {withColon(t('sync.history.skippedCount'))}{' '}
                  {formatNumber(Math.max(0, obj.skipped - linkedOf(obj)))}
                </span>
                {obj.notSentAgain && (
                  <span>
                    {withColon(t('syncParts.totalNotSentAgain'))}{' '}
                    {formatNumber(obj.notSentAgain.records)}
                  </span>
                )}
                {linkedOf(obj) > 0 && (
                  <span>
                    {withColon(t('sync.history.linkedCount'))} {formatNumber(linkedOf(obj))}
                  </span>
                )}
                {(obj.notSent ?? 0) > 0 && (
                  <span className="text-status-warning">
                    {t('sync.history.notSentCount')}: {obj.notSent}
                  </span>
                )}
              </div>
              {/* Read up to the bound: the run copied part of the object. */}
              {readCutOf(result, obj.objectApiName) !== undefined && (
                <div className="mt-1">
                  <SyncReadCutLine
                    cap={readCutOf(result, obj.objectApiName)}
                    testId={`history-read-cut-${obj.objectApiName}`}
                  />
                </div>
              )}
              {/* The standard price book matched: no refusal either. */}
              {obj.standardPricebookMatched && (
                <div className="mt-1">
                  <SyncPricebookLine testId={`history-pricebook-${obj.objectApiName}`} />
                </div>
              )}
              {obj.delta && (
                <div className="mt-1">
                  <SyncDeltaLine delta={obj.delta} testId={`history-delta-${obj.objectApiName}`} />
                </div>
              )}
              {obj.matchKey && (
                <div className="mt-1">
                  <SyncMatchKeyLine
                    matchKey={obj.matchKey}
                    testId={`history-match-key-${obj.objectApiName}`}
                  />
                </div>
              )}
              {/* Not inserted a second time: an earlier run copied them. */}
              {obj.alreadyCopied !== undefined && obj.alreadyCopied > 0 && (
                <div className="mt-1">
                  <SyncAlreadyCopiedLine
                    count={obj.alreadyCopied}
                    anonymizes={result.anonymization !== undefined}
                    testId={`history-copied-${obj.objectApiName}`}
                  />
                </div>
              )}
              {/* Nor those it linked to records the target held: no run copied them. */}
              {obj.alreadyLinked !== undefined && obj.alreadyLinked > 0 && (
                <div className="mt-1">
                  <SyncAlreadyCopiedLine
                    count={obj.alreadyLinked}
                    linked
                    copies={obj.alreadyLinkedToCopies}
                    testId={`history-linked-${obj.objectApiName}`}
                  />
                </div>
              )}
              {obj.files && (
                <div className="mt-1">
                  <SyncFilesLine files={obj.files} testId={`history-files-${obj.objectApiName}`} />
                </div>
              )}
              {/* Linked rather than written, written without a lookup or a
                  field, given a record type by the target: no refusal. What
                  still ran of a muted run is named where the target set
                  another type than its describe said. */}
              {hasWrittenLines(obj) && (
                <div className="mt-1">
                  <SyncWrittenLines
                    result={obj}
                    stillRan={stillRanOf(result.mutedAutomation)}
                    testId={`history-written-${obj.objectApiName}`}
                  />
                </div>
              )}
              {/* What it noted of an object the target refused nothing of is
                  no error, as the results say it. */}
              <SyncObjectNotes result={obj} testId={`history-notes-${obj.objectApiName}`} />
              {obj.errors.length > 0 && syncNotesOf(obj).length === 0 && (
                <div className="mt-1">
                  <RecordErrorGroups
                    objectApiName={obj.objectApiName}
                    errors={obj.errors}
                    {...(obj.refusalsDropped
                      ? {
                          recordsFailed: syncRefusedForGood(obj),
                          recordsListed: syncRefusedForGood(obj) - obj.refusalsDropped,
                        }
                      : {})}
                    testIdPrefix="sync-history"
                    sayOther={noteText}
                  />
                </div>
              )}
              {/* The rows written in another currency: no error, said as Forge's results say them. */}
              {obj.currenciesReplaced && obj.currenciesReplaced.length > 0 && (
                <div className="mt-1">
                  <ForgeCurrenciesResult entries={obj.currenciesReplaced} />
                </div>
              )}
              {/* The prices read in a currency the target lacks: no refusal either. */}
              {obj.pricesSettled && obj.pricesSettled.length > 0 && (
                <div className="mt-1">
                  <PriceCurrenciesResult entries={obj.pricesSettled} />
                </div>
              )}
            </CardBody>
          </Card>
        ))}
      </div>

      {/* What the run created, and its removal. */}
      {result.created && (
        <SyncRunRemoval
          runId={result.created.runId}
          testId="history-removal"
          {...(rewound ? { rewound } : {})}
        />
      )}

      {/* What the run wrote, read back from the target once asked: nothing
          of a run that only deleted, nor of one deleted since. */}
      {wrote && <SyncRunVerify runId={wrote.runId} testId="history-verify" />}

      {/* What the target's automation did because of it, once asked. */}
      {wrote && <RunReactionPart module="sync" runId={wrote.runId} testId="history-reaction" />}

      {/* Under the removal: the rewind reaches past what the run wrote. */}
      <RewindBeforeRun
        checkpoint={result.checkpoint}
        orgId={configSnapshot.targetOrgId}
        beside="run"
        compact
        muted={result.mutedAutomation !== undefined}
        testId="history-checkpoint"
      />

      {/* Config snapshot summary */}
      <div className="flex flex-col gap-(--sf-space-1)">
        <h5 className="text-xs font-semibold text-text-primary">
          {t('sync.history.configSnapshot')}
        </h5>
        <div className="flex gap-(--sf-space-2) text-[10px] text-text-secondary flex-wrap">
          <Badge variant="default">{t(`sync.modes.${configSnapshot.mode}`)}</Badge>
          {/* What its runs did with a record the target held, as the first
              step asks it: "Bidirectional" said a direction no run took. */}
          {heldChoice !== null && (
            <span data-testid="history-held-records">
              {t('sync.heldRecordsChosen', { choice: t(`sync.conflicts.${heldChoice}`) })}
            </span>
          )}
          <span>{t('common.objectCount', { count: configSnapshot.objects.length })}</span>
          <span>
            {t('sync.fieldMappingCount', {
              count: configSnapshot.objects.reduce((sum, o) => sum + o.fieldMappings.length, 0),
            })}
          </span>
        </div>
      </div>

      {/* Before Run again: a run of a saved configuration leaves what its
          earlier runs copied as it is; any other inserts every record again,
          and is told how many the last run created that the target holds. */}
      <SyncEarlierCopiesNotice
        sourceOrgId={configSnapshot.sourceOrgId}
        targetOrgId={configSnapshot.targetOrgId}
        objects={configSnapshot.objects
          .filter((o) => o.operation === 'insert')
          .map((o) => o.objectApiName)}
        configId={configSnapshot.id}
        context="runAgain"
        {...(deletion ? { deletedAt: deletion.at } : {})}
        testId="history-earlier-copies"
      />

      {/* Run Again button */}
      <div className="flex justify-end">
        <button
          type="button"
          className="text-xs px-3 py-1.5 rounded-sm bg-(--sf-button-bg) text-(--sf-button-fg) hover:bg-(--sf-button-hover)"
          onClick={() => rerun(selectedEntry.id)}
          data-testid="rerun-btn"
        >
          <Icon name="debug-restart" /> {t('sync.history.runAgain')}
        </button>
      </div>
    </div>
  );
};
