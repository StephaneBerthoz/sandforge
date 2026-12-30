import React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  OperationObjectUnderWay,
  QuickSyncPreview,
  SyncExecutionResult,
} from '@sandforge/shared';
import { Card, CardHeader, CardBody } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { ProgressBar } from '../../../components/ui/ProgressBar';
import { SyncRunControls } from '../SyncRunControls';
import { SyncPricebookLine } from '../SyncPricebookLine';
import { SyncReadCutLine, readCutOf } from '../SyncReadCutLine';
import { ForgeCurrenciesResult } from '../../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../../Forge/PriceCurrenciesResult';
import { SyncEarlierCopiesNotice } from '../SyncEarlierCopies';
import { SyncRunRemoval } from '../syncRemovalParts';
import { SyncObjectNotes, SyncRunOutcome, syncNotesOf, writtenOfObject } from '../SyncOutcome';
import { SyncWrittenLines, hasWrittenLines } from '../SyncWrittenLines';
import { stillRanOf } from '../../shared/RecordTypeGivenLine';
import { ForgeContactPointsResult } from '../../Forge/ForgeContactPointsResult';
import { SyncAnonymizedLine } from '../SyncAnonymizedLine';
import { useAnonymizationModeStore } from '../../../stores/useAnonymizationModeStore';
import { AutomationMuteBox } from '../../../components/ui/AutomationMuteBox';
import { CheckpointFirstOption } from '../../../components/ui/CheckpointFirstOption';
import { MutedAutomationResult } from '../../../components/ui/MutedAutomationResult';
import { RewindBeforeRun } from '../../../components/ui/RewindBeforeRun';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useRunDeletion } from '../../../stores/useRunDeletionStore';
import { orgDisplayName } from '@sandforge/shared';
import { formatNumber, formatEstimateSec } from '../../../utils/formatters';
import { withColon } from '../../../i18n/typography';

/** Props for the QuickSyncPreviewStep component. */
export interface QuickSyncPreviewStepProps {
  /** Preview data from the backend. */
  preview: QuickSyncPreview | null;
  /** Whether that estimate is being read: said in its place, and Go waits for it, as it does with none read. */
  previewLoading?: boolean;
  /** Execution result after sync completes. */
  result: SyncExecutionResult | null;
  /** Whether sync is currently executing. */
  isExecuting: boolean;
  /** The id the extension runs the sync under, once sent: what Pause and Cancel name. */
  runOperationId?: string | null;
  /** Whether the extension has begun it: see `SyncRunControls`. */
  runBegan?: boolean;
  /** The object the run is at and how many of its records went, once it says so. */
  underWay?: OperationObjectUnderWay;
  /** Callback to execute the sync. */
  onExecute: () => void;
  /** Callback to reset and start a new Quick Sync. */
  onReset: () => void;
  /** Callback to go back to previous step. */
  onBack: () => void;
  /** The orgs the sync goes between: what the last run between them left in the target is said. */
  sourceOrgId?: string;
  targetOrgId?: string;
  /** Open the history entry of the run of this operation id; absent, the results offer no way there. */
  onOpenHistory?: (operationId: string) => void;
  /** Whether the run mutes the target's automation, and the box's toggle; no box without. */
  mute?: { checked: boolean; onChange: (mute: boolean) => void; org: string };
  /** Whether the run takes a checkpoint first, and the box's toggle; no box without. */
  checkpoint?: { checked: boolean; onChange: (first: boolean) => void };
}

/**
 * Quick Sync Screen 3: Preview and execute.
 *
 * Before execution: the preview data with object breakdown, record counts
 * and API call estimates, and a prominent button naming the target it writes
 * into; the ribbon over the Sync page names the two orgs.
 * During execution: a bar, the object under way and how many of its records went.
 * After execution: reuses the SyncPage Step6 results pattern.
 */
export const QuickSyncPreviewStep: React.FC<QuickSyncPreviewStepProps> = ({
  preview,
  previewLoading = false,
  result,
  isExecuting,
  runOperationId = null,
  runBegan,
  underWay,
  onExecute,
  onReset,
  onBack,
  sourceOrgId = '',
  targetOrgId = '',
  onOpenHistory,
  mute,
  checkpoint,
}) => {
  const { t } = useTranslation();
  // A quick sync's configuration says nothing of anonymization: the mode decides.
  const anonymizes = useAnonymizationModeStore((st) => st.setting === 'everything');
  const orgs = useOrgStore((s) => s.orgs);
  const targetOrg = orgs.find((o) => o.id === targetOrgId);
  const targetName = orgDisplayName(targetOrg, targetOrgId);
  /** Whether a removal left nothing of the run on screen. */
  const deleted = useRunDeletion(result?.created?.runId)?.whole === true;

  // During execution
  if (isExecuting) {
    return (
      <div className="flex flex-col gap-4 py-4" data-testid="quick-sync-executing">
        {/* The run counts its records object by object, and says no share of
            the whole: the bar says it is busy, the line under it where it is. */}
        <ProgressBar indeterminate label={t('quickSync.executing')} variant="default" />
        {underWay && (
          <p
            className="flex flex-wrap gap-x-3 text-xs text-text-secondary"
            data-testid="quick-sync-under-way"
          >
            <span className="font-medium text-text-primary">
              {t('quickSync.underWay', {
                object: underWay.apiName,
                at: formatNumber(underWay.at),
                of: formatNumber(underWay.of),
              })}
            </span>
            <span>
              {underWay.rows === undefined
                ? t('quickSync.sent', { sent: formatNumber(underWay.sent) })
                : t('quickSync.sentOf', {
                    sent: formatNumber(underWay.sent),
                    rows: formatNumber(underWay.rows),
                  })}
            </span>
          </p>
        )}
        <SyncRunControls operationId={runOperationId} kind="run" began={runBegan} />
      </div>
    );
  }

  // After execution — results view (reuses SyncPage Step6 pattern)
  if (result) {
    return (
      <div className="flex flex-col gap-3" data-testid="quick-sync-results">
        <SyncRunOutcome
          result={result}
          org={targetName}
          testId="quick-sync-result"
          next={
            (result.created || result.checkpoint) && (
              <>
                {/* What the run created, and its removal, as the Sync tab offers it:
                    Quick Sync inserts every record, so a wrong pick or a run started
                    twice was taken back only from the History tab, which nothing here
                    named. */}
                {result.created && (
                  <SyncRunRemoval runId={result.created.runId} testId="quick-sync-result-removal" />
                )}
                {/* Under the removal, which takes back what the run wrote alone. */}
                <RewindBeforeRun
                  checkpoint={result.checkpoint}
                  orgId={targetOrgId}
                  beside="run"
                  muted={result.mutedAutomation !== undefined}
                  testId="quick-sync-result-checkpoint"
                />
              </>
            )
          }
        >
          {/* What the run muted of the target's automation, when its box was ticked. */}
          <MutedAutomationResult
            muted={result.mutedAutomation}
            org={mute?.org ?? targetOrgId}
            testId="quick-sync-result-muted"
          />
          {/* The emails and phone numbers it wrote, said once for the run. */}
          {result.contactPoints && <ForgeContactPointsResult report={result.contactPoints} />}
          {/* And what it anonymized before it wrote. */}
          {result.anonymization && (
            <SyncAnonymizedLine
              report={result.anonymization}
              testId="quick-sync-result-anonymized"
            />
          )}
          {result.objectResults.map((obj) => (
            <Card key={obj.objectApiName}>
              <CardHeader
                title={obj.objectApiName}
                subtitle={`${t(`syncParts.operations.${obj.operation}`)} — ${writtenOfObject(obj)}`}
              />
              {(readCutOf(result, obj.objectApiName) !== undefined ||
                obj.standardPricebookMatched ||
                hasWrittenLines(obj) ||
                (obj.currenciesReplaced?.length ?? 0) > 0 ||
                (obj.pricesSettled?.length ?? 0) > 0 ||
                syncNotesOf(obj).length > 0) && (
                <CardBody>
                  {/* Read up to the bound, as the Sync tab says it: the run copied part of it. */}
                  <SyncReadCutLine
                    cap={readCutOf(result, obj.objectApiName)}
                    testId={`quick-sync-result-read-cut-${obj.objectApiName}`}
                  />
                  {/* No refusal: said beside the object's line, as the Sync tab says it. */}
                  {obj.standardPricebookMatched && (
                    <SyncPricebookLine
                      testId={`quick-sync-result-pricebook-${obj.objectApiName}`}
                    />
                  )}
                  <SyncWrittenLines
                    result={obj}
                    testId={`quick-sync-result-written-${obj.objectApiName}`}
                    stillRan={stillRanOf(result.mutedAutomation)}
                  />
                  {/* No refusal either: the rows written in another currency, and
                      the prices read in one the target lacks, said as the Sync
                      tab and its history say them. Quick Sync runs the same
                      sync, and its results said neither. */}
                  {obj.currenciesReplaced && obj.currenciesReplaced.length > 0 && (
                    <ForgeCurrenciesResult entries={obj.currenciesReplaced} />
                  )}
                  {obj.pricesSettled && obj.pricesSettled.length > 0 && (
                    <PriceCurrenciesResult entries={obj.pricesSettled} />
                  )}
                  <SyncObjectNotes
                    result={obj}
                    testId={`quick-sync-result-notes-${obj.objectApiName}`}
                  />
                </CardBody>
              )}
            </Card>
          ))}
        </SyncRunOutcome>
        {/* What comes next: a second Quick Sync inserts the same records
            again, unless they were deleted since, and the run's history
            entry holds what it wrote. */}
        {result.created && !deleted && (
          <p className="text-xs text-text-secondary" data-testid="quick-sync-again-inserts">
            {t('quickSync.againInserts')}
          </p>
        )}
        <div className="flex justify-center gap-(--sf-space-2) mt-2">
          {onOpenHistory && (
            <Button
              variant="secondary"
              onClick={() => onOpenHistory(result.operationId)}
              data-testid="quick-sync-open-history"
            >
              {t('quickSync.openHistory')}
            </Button>
          )}
          <Button variant="primary" onClick={onReset} data-testid="quick-sync-new-btn">
            {t('quickSync.newQuickSync')}
          </Button>
        </div>
      </div>
    );
  }

  // Before execution — preview view
  return (
    <div className="flex flex-col gap-4" data-testid="quick-sync-preview-step">
      {/* The orgs it copies between are named once, by the ribbon over the
          page, which names Quick Sync's pair while it is open: two badges
          here named them a second time. */}
      <p className="text-xs text-(--sf-text-secondary)">{t('quickSync.preview')}</p>

      {previewLoading && (
        <p
          className="text-xs text-(--sf-text-secondary)"
          role="status"
          data-testid="quick-sync-preview-reading"
        >
          {t('quickSync.previewReading')}
        </p>
      )}

      {/* No estimate, and none being read: its read failed, which the error
          under the step says. Go waits, as the copies the last run left and
          the boxes beside it are said with the estimate alone. */}
      {!preview && !previewLoading && (
        <p className="text-xs text-text-primary" data-testid="quick-sync-preview-unread">
          {t('quickSync.previewUnread')}
        </p>
      )}

      {preview && (
        <>
          {/* Summary bar */}
          <div
            className="flex items-center gap-4 text-xs text-(--sf-text-primary)"
            data-testid="quick-sync-preview-summary"
          >
            <Badge variant="info">
              {t('quickSync.objectCount', { count: preview.objects.length })}
            </Badge>
            <span>
              {withColon(t('quickSync.totalRecords'))}{' '}
              <strong>{formatNumber(preview.totalRecords)}</strong>
            </span>
            <span>
              {withColon(t('quickSync.totalApiCalls'))}{' '}
              <strong>{formatNumber(preview.totalApiCalls)}</strong>
            </span>
            <span>
              {withColon(t('quickSync.estimatedDuration'))}{' '}
              <strong>{formatEstimateSec(preview.estimatedDurationSec)}</strong>
            </span>
          </div>

          {/* Per-object table */}
          <div className="flex flex-col gap-2" data-testid="quick-sync-preview-objects">
            {preview.objects.map((obj) => (
              <div
                key={obj.objectApiName}
                className="flex flex-col gap-1 px-3 py-2 rounded-sm bg-(--sf-bg-primary) border border-(--sf-border)"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-(--sf-text-primary)">
                      {obj.objectApiName}
                    </span>
                    {obj.isParentDependency && (
                      <Badge variant="warning" className="text-[8px]">
                        {t('quickSync.parentDependency')}
                      </Badge>
                    )}
                  </div>
                  {/* The records are counted; the calls are a guess — one for
                      each batch of them — and are said to be one, as the
                      summary above says its own. */}
                  <div className="flex items-center gap-4 text-[10px] text-(--sf-text-secondary)">
                    {/* Counted past the bound a run reads to: said, as the
                        run copies the bound's worth alone. */}
                    {obj.heldInSource !== undefined ? (
                      <span
                        className="text-status-warning"
                        data-testid={`quick-sync-preview-read-cut-${obj.objectApiName}`}
                      >
                        {t('quickSync.readCut', {
                          read: formatNumber(obj.recordCount),
                          held: formatNumber(obj.heldInSource),
                        })}
                      </span>
                    ) : (
                      <span>{t('common.recordCount', { count: obj.recordCount })}</span>
                    )}
                    <span>
                      {t('common.estimatedApiCallCount', { count: obj.estimatedApiCalls })}
                    </span>
                  </div>
                </div>
                {/* Counted apart, as the run's own check says them. */}
                {(obj.personContactsLinked ?? 0) > 0 && (
                  <p
                    className="text-xs text-(--sf-text-secondary)"
                    data-testid={`quick-sync-person-contacts-${obj.objectApiName}`}
                  >
                    {t('sync.writeCheck.personContactsLinked', { count: obj.personContactsLinked })}
                  </p>
                )}
                {/* What the copies go without: Quick Sync shows no mapping, and
                    left these fields out without a word. */}
                {obj.fieldsNotCopied && obj.fieldsNotCopied.length > 0 && (
                  <details
                    className="text-xs text-(--sf-text-secondary)"
                    data-testid={`quick-sync-not-copied-${obj.objectApiName}`}
                  >
                    <summary className="cursor-pointer">
                      {t('quickSync.notCopied', { count: obj.fieldsNotCopied.length })}
                    </summary>
                    <p className="font-mono wrap-break-word">{obj.fieldsNotCopied.join(', ')}</p>
                    <p>{t('quickSync.notCopiedWhy')}</p>
                  </details>
                )}
                {obj.fieldsUnread !== undefined && (
                  <p
                    className="text-xs text-status-warning"
                    data-testid={`quick-sync-fields-unread-${obj.objectApiName}`}
                  >
                    {t('quickSync.fieldsUnread', { reason: obj.fieldsUnread })}
                  </p>
                )}
              </div>
            ))}
          </div>

          {/* The bound of each read, said before the run as Review says it:
              the preview counted every record, the run read the bound's worth. */}
          {preview.readCap !== undefined && (
            <p
              className="text-xs text-(--sf-text-secondary)"
              data-testid="quick-sync-preview-read-cap"
            >
              {t('sync.reviewObjects.readCap', { cap: formatNumber(preview.readCap) })}
            </p>
          )}
        </>
      )}

      {/* Quick Sync inserts every record, every time: what the last run
          between these orgs created that is still in the target is said
          before it inserts it again. */}
      {preview && (
        <SyncEarlierCopiesNotice
          sourceOrgId={sourceOrgId}
          targetOrgId={targetOrgId}
          objects={preview.objects.map((obj) => obj.objectApiName)}
          context="quickSync"
          testId="quick-sync-earlier-copies"
        />
      )}

      {/* The run's gate reads what the target runs as it starts: the box says
          what muting does, the results what it did. */}
      {preview && mute && (
        <AutomationMuteBox
          offer="atStart"
          orgId={targetOrgId}
          checked={mute.checked}
          onChange={mute.onChange}
          org={mute.org}
          testId="quick-sync-mute"
        />
      )}

      {/* Quick Sync simulates nothing: the run's question says the cost. */}
      {preview && checkpoint && (
        <CheckpointFirstOption
          checked={checkpoint.checked}
          onChange={checkpoint.onChange}
          orgId={targetOrgId}
          costSaid="question"
          testId="quick-sync-checkpoint-first"
        />
      )}

      {/* What the run does, said before it: the results said both only
          afterwards. */}
      <p className="text-xs text-text-primary" data-testid="quick-sync-inserts-note">
        {t('quickSync.insertsNeutralized')}
      </p>
      {anonymizes && (
        <p className="text-xs text-text-primary" data-testid="quick-sync-anonymized-note">
          {t('sync.anonymize.review')}
        </p>
      )}

      {/* Navigation */}
      <div className="flex justify-between mt-2">
        <Button variant="ghost" onClick={onBack} data-testid="quick-sync-preview-back">
          {t('quickSync.back')}
        </Button>
        <Button
          variant="primary"
          size="lg"
          onClick={onExecute}
          disabled={previewLoading || !preview}
          data-testid="quick-sync-go-btn"
        >
          {t('quickSync.syncInto', { target: targetName })}
        </Button>
      </div>
    </div>
  );
};
