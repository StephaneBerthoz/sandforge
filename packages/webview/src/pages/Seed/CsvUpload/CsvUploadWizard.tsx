import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useRunDeletion } from '../../../stores/useRunDeletionStore';
import { useBridgeQuery } from '../../../hooks/useBridgeQuery';
import { useFocusOnChange } from '../../../hooks/useFocusOnChange';
import { useLatestRef } from '../../../hooks/useLatestRef';
import { useOperationCancel } from '../../../hooks/useOperationCancel';
import { useOutcomeFocus, useWorkFocus } from '../../../hooks/useOutcomeFocus';
import { Button } from '../../../components/ui/Button';
import { CheckpointFirstOption } from '../../../components/ui/CheckpointFirstOption';
import { RewindBeforeRun } from '../../../components/ui/RewindBeforeRun';
import { Select } from '../../../components/ui/Select';
import { Skeleton } from '../../../components/ui/Skeleton';
import { Badge } from '../../../components/ui/Badge';
import { FileDropZone } from '../../../components/ui/FileDropZone';
import { AwaitedRead } from '../../../components/ui/AwaitedRead';
import { ErrorBanner } from '../../../components/ui/ErrorBanner';
import { RunDeletedLine } from '../../../components/ui/RunDeletedLine';
import { RunReactionPart } from '../../../components/ui/RunReactionPart';
import { orgOptionLabel } from '../../../utils/orgFormatters';
import { formatNumber } from '../../../utils/formatters';
import { CSV_IMPORT_MAX_COLUMNS, orgDisplayName } from '@sandforge/shared';
import { useRunNoteText } from '../../../utils/useRunNotes';
import { CsvPreview } from './CsvPreview';
import { CsvColumnMapper } from './CsvColumnMapper';
import { CsvValidationPanel, EXPECTED_KEYS } from './CsvValidationPanel';
import { SeedLimitNote } from '../SeedLimitNote';
import { SeedRunRemoval } from '../SeedRunRemoval';
import { KeepContactPointsOption } from '../KeepContactPointsOption';
import { CopiedAsHeldNotice } from '../../shared/CopiedAsHeldNotice';
import { ForgeContactPointsResult } from '../../Forge/ForgeContactPointsResult';
import { WrittenWithoutFields } from '../../shared/WrittenWithoutFields';
import { TakeCheckpointNow } from '../../../components/ui/TakeCheckpointNow';
import { useCsvImport } from './useCsvImport';
import type { CsvImportStep } from './useCsvImport';

/** Props for the CsvUploadWizard component. */
export interface CsvUploadWizardProps {
  /** Callback when the user wants to return to mode selection. */
  onBack: () => void;
  /**
   * Told whether an import is running: the page hides its way back while it
   * does, since leaving loses the import's answer and stops nothing.
   */
  onRunningChange?: (running: boolean) => void;
}

/** Wizard step definition for the CSV import flow. */
interface StepDef {
  id: CsvImportStep;
  labelKey: string;
}

/** Step definitions for the 4-step wizard. */
const CSV_STEPS: StepDef[] = [
  { id: 'upload', labelKey: 'seed.csv.wizard.stepUpload' },
  { id: 'map', labelKey: 'seed.csv.wizard.stepMap' },
  { id: 'validate', labelKey: 'seed.csv.wizard.stepValidate' },
  { id: 'execute', labelKey: 'seed.csv.wizard.stepExecute' },
];

/** Map step ID to numeric index. */
const STEP_INDEX: Record<CsvImportStep, number> = {
  upload: 0,
  map: 1,
  validate: 2,
  execute: 3,
};

/**
 * Four-step CSV import wizard: Upload -> Map Columns -> Validate -> Execute.
 *
 * Integrates FileDropZone, CsvColumnMapper, CsvValidationPanel, and
 * execution progress into a linear wizard flow. Uses useCsvImport hook
 * for all state management.
 */
export const CsvUploadWizard: React.FC<CsvUploadWizardProps> = ({ onBack, onRunningChange }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const orgs = useOrgStore((s) => s.orgs);
  const csv = useCsvImport(t);
  /** Whether a removal left nothing of the import on screen. */
  const deleted = useRunDeletion(csv.executionResult?.runId)?.whole === true;

  /*
   * The import runs in the extension under the id of its request, which a
   * Cancel names on `execution:abort`, as Live Operations' does: it stops
   * before its next batch, and what it wrote stays in the org. The page had
   * no Stop, and its Cancel only left the wizard while every row was written.
   */
  const running = csv.executionStatus === 'executing';
  const { requested: stopRequested, cancel: stopImport } = useOperationCancel(
    running ? csv.runRequestId : null,
    { title: t('common.runCancelRefused'), message: t('common.runCancelRefusedDetail') },
  );
  /*
   * Next goes as the file is checked, Proceed as the import is offered, and
   * the import's own button as it runs: the keyboard goes to the step, to
   * where the import stands, then to what it wrote.
   */
  const wizardRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  useFocusOnChange(stepRef, csv.step, { scope: wizardRef });
  const runningLine = useWorkFocus<HTMLSpanElement>(running ? 'running' : null);
  const outcome = useOutcomeFocus<HTMLDivElement>(csv.executionResult);
  const toldRunning = useLatestRef(onRunningChange);
  useEffect(() => {
    toldRunning.current?.(running);
  }, [running, toldRunning]);
  useEffect(() => () => toldRunning.current?.(false), [toldRunning]);

  const describeGlobal = useBridgeQuery<{ objects: Array<{ apiName: string; label: string }> }>(
    'seed:describe-global',
    csv.targetOrgId ? { orgId: csv.targetOrgId } : undefined,
    // Another org's objects are not this one's, read or not.
    { skip: !csv.targetOrgId, dropOnChange: true },
  );

  const currentIndex = STEP_INDEX[csv.step];
  const unlisted = csv.validationResult?.unlistedValues ?? [];
  const stoppedFor = csv.executionResult?.stoppedFor ?? [];
  /** The rows kept back, by what the extension says of each, which is English. */
  const notSent = new Map((csv.executionResult?.rowsNotSent ?? []).map((row) => [row.said, row]));
  const rowErrors = (csv.executionResult?.errors ?? [])
    .filter((why) => !stoppedFor.includes(why))
    .map((why) => {
      const kept = notSent.get(why);
      if (!kept) return noteText(why);
      const { row, column, expected } = kept;
      return t('seed.csv.wizard.rowNotSent', { row, column, how: t(EXPECTED_KEYS[expected]) });
    });
  // What Proceed Anyway leaves of the file: rows not sent, and rows sent in
  // error, which all are when no column goes to a field every record needs.
  const unsentRows = csv.validationResult?.unsentRowCount ?? 0;
  const rowsInError = csv.validationResult?.requiredUnmapped?.length
    ? csv.parsedRows.length
    : (csv.validationResult?.errorRowCount ?? 0);
  const doubtfulRows = rowsInError - unsentRows;

  /** Navigate to previous step. */
  const handleBack = () => {
    const steps: CsvImportStep[] = ['upload', 'map', 'validate', 'execute'];
    const idx = steps.indexOf(csv.step);
    if (idx > 0) {
      csv.setStep(steps[idx - 1]);
    }
  };

  /** Navigate to next step. */
  const handleNext = () => {
    const steps: CsvImportStep[] = ['upload', 'map', 'validate', 'execute'];
    const idx = steps.indexOf(csv.step);
    if (idx < steps.length - 1) {
      csv.setStep(steps[idx + 1]);
    }
  };

  /** Auto-trigger validation when entering validate step. */
  const validateOnEntry = useLatestRef(() => {
    if (csv.step === 'validate' && !csv.validationResult && csv.executionStatus !== 'validating') {
      csv.handleValidate();
    }
  });
  useEffect(() => {
    validateOnEntry.current();
  }, [csv.step, validateOnEntry]);

  const canGoNext = (): boolean => {
    switch (csv.step) {
      case 'upload':
        return (
          !!csv.file && !!csv.targetOrgId && !!csv.targetObjectApiName && csv.headers.length > 0
        );
      case 'map':
        return (
          csv.columnMappings.some((m) => m.sfFieldApiName !== '') && csv.columnsOverLimit === 0
        );
      case 'validate':
        return false; // Proceed via CsvValidationPanel
      case 'execute':
        return false;
      default:
        return false;
    }
  };

  const orgOptions = orgs.map((org) => ({
    value: org.id,
    label: orgOptionLabel(org, t),
  }));

  const objectOptions =
    describeGlobal.data?.objects.map((obj) => ({
      value: obj.apiName,
      label: `${obj.label} (${obj.apiName})`,
    })) ?? [];

  return (
    <div ref={wizardRef} className="flex flex-col gap-4" data-testid="csv-upload-wizard">
      {/* Step indicator */}
      <nav
        className="flex gap-1"
        role="group"
        aria-label={t('a11y.csvImportSteps', 'CSV import steps')}
        data-testid="csv-step-indicator"
      >
        {CSV_STEPS.map((step, i) => {
          const isCompleted = i < currentIndex;
          const isCurrent = i === currentIndex;

          return (
            <div
              key={step.id}
              className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs ${
                isCurrent
                  ? 'bg-status-info/10 font-semibold text-(--sf-text-primary)'
                  : 'text-(--sf-text-secondary)'
              }`}
              data-testid={`csv-indicator-${step.id}`}
            >
              {/* A done step shows a check: the fade that used to tell future steps
                  apart made their labels unreadable. */}
              <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold bg-(--sf-bg-input) text-(--sf-text-input)">
                {isCompleted ? '\u2713' : i + 1}
              </span>
              {t(step.labelKey)}
            </div>
          );
        })}
      </nav>

      {/* What stopped the import: an object whose fields could not be read,
          or a check or a write that failed. Said nowhere: a failed check left
          its step empty. */}
      {csv.error && (
        <ErrorBanner message={csv.error} code={null} module="seed" data-testid="csv-error" />
      )}
      {/* What became of the checkpoint a stopped import took first. */}
      {!running && !csv.executionResult && (
        <RewindBeforeRun
          checkpoint={csv.stoppedCheckpoint}
          orgId={csv.targetOrgId}
          beside="run"
          compact
          testId="csv-error-checkpoint"
        />
      )}
      {/* What an import an error ended had created by then, and its deletion. */}
      {!running && !csv.executionResult && csv.stoppedRunId !== undefined && (
        <SeedRunRemoval runId={csv.stoppedRunId} />
      )}

      {/* Step content. Named after the step it shows, and focusable: the Seed
          page hands it the keyboard when the import opens, in place of the
          card that opened it, as the other wizards' steps take it. */}
      <div
        ref={stepRef}
        className="flex-1"
        role="group"
        aria-label={t(CSV_STEPS[currentIndex].labelKey)}
        tabIndex={-1}
        data-testid="csv-step-content"
      >
        {/* STEP 1: Upload */}
        {csv.step === 'upload' && (
          <div className="flex flex-col gap-3" data-testid="csv-step-upload">
            <Select
              label={t('seed.csv.wizard.selectOrg')}
              options={orgOptions}
              value={csv.targetOrgId}
              onChange={(e) => {
                csv.setTargetOrgId(e.target.value);
              }}
              placeholder={t('seed.csv.wizard.selectOrg')}
              data-testid="csv-org-selector"
            />

            {csv.targetOrgId &&
              (describeGlobal.loading || describeGlobal.error !== null ? (
                <>
                  <AwaitedRead
                    reading={describeGlobal.loading}
                    readingText={t('common.readingObjects', {
                      org: orgDisplayName(
                        orgs.find((org) => org.id === csv.targetOrgId),
                        csv.targetOrgId,
                      ),
                    })}
                    error={describeGlobal.error}
                    errorCode={describeGlobal.errorCode}
                    onRetry={describeGlobal.refetch}
                    testId="csv-objects"
                  />
                  {describeGlobal.loading && <Skeleton variant="rect" height="40px" />}
                </>
              ) : (
                <Select
                  label={t('seed.csv.wizard.selectObject')}
                  options={objectOptions}
                  value={csv.targetObjectApiName}
                  onChange={(e) => {
                    csv.handleObjectSelected(csv.targetOrgId, e.target.value);
                  }}
                  placeholder={t('seed.csv.wizard.selectObject')}
                  data-testid="csv-object-selector"
                />
              ))}

            <FileDropZone
              onFileSelected={csv.handleFileSelected}
              accept=".csv"
              disabled={!csv.targetOrgId}
              fileName={csv.file?.name}
            />

            {/* Why none of the file was kept, under the zone it was chosen in:
                only another file clears it, not the object chosen after it. */}
            {csv.fileRefusal && (
              <ErrorBanner message={csv.fileRefusal} data-testid="csv-file-refusal" />
            )}
            {csv.fileNotes.length > 0 && (
              <div
                className="flex flex-col gap-1 text-xs text-status-warning"
                role="note"
                data-testid="csv-file-notes"
              >
                {csv.fileNotes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
              </div>
            )}
            {csv.previewRows.length > 0 && (
              <CsvPreview
                headers={csv.headers}
                rows={csv.previewRows}
                totalRowCount={csv.parsedRows.length}
              />
            )}
          </div>
        )}

        {/* STEP 2: Map Columns */}
        {csv.step === 'map' && (
          <div data-testid="csv-step-map">
            {csv.describeLoading ? (
              <div className="flex flex-col gap-2">
                <Skeleton variant="text" width="40%" height="1em" />
                <Skeleton variant="rect" height="200px" />
              </div>
            ) : (
              <>
                {/* Only the mapped columns are sent, so a wide export goes
                    once enough of them are left unmapped. */}
                {csv.columnsOverLimit > 0 && (
                  <ErrorBanner
                    message={t('seed.csv.wizard.tooManyColumns', {
                      columns: formatNumber(CSV_IMPORT_MAX_COLUMNS + csv.columnsOverLimit),
                      max: formatNumber(CSV_IMPORT_MAX_COLUMNS),
                    })}
                    className="mb-3"
                    data-testid="csv-too-many-columns"
                  />
                )}
                <CsvColumnMapper
                  headers={csv.headers}
                  columnMappings={csv.columnMappings}
                  describeFields={csv.describeFields}
                  objectApiName={csv.targetObjectApiName}
                  onMappingChange={csv.handleMappingChange}
                />
              </>
            )}
          </div>
        )}

        {/* STEP 3: Validate */}
        {csv.step === 'validate' && (
          <div data-testid="csv-step-validate">
            {csv.validateLoading || csv.executionStatus === 'validating' ? (
              <div className="flex flex-col items-center gap-3 py-6">
                <Skeleton variant="rect" height="100px" />
                <span className="text-xs text-(--sf-text-secondary)">
                  {t('seed.csv.validation.title')}...
                </span>
              </div>
            ) : csv.validationResult ? (
              <CsvValidationPanel
                validationResult={csv.validationResult}
                totalRows={csv.parsedRows.length}
                onBack={() => csv.setStep('map')}
                onProceed={() => csv.setStep('execute')}
              />
            ) : null}
          </div>
        )}

        {/* STEP 4: Execute */}
        {csv.step === 'execute' && (
          <div className="flex flex-col gap-4" data-testid="csv-step-execute">
            {csv.executionStatus === 'idle' && (
              <div className="flex flex-col items-center gap-3 py-6">
                <span className="text-sm text-(--sf-text-primary)">
                  {t('seed.csv.wizard.execute')}
                </span>
                <Badge variant="default" data-testid="csv-rows-to-send">
                  {t('common.recordCount', { count: csv.parsedRows.length - unsentRows })}
                </Badge>
                {unsentRows > 0 && (
                  <p
                    className="text-xs text-status-warning max-w-md"
                    role="note"
                    data-testid="csv-unsent-rows"
                  >
                    {t('seed.csv.wizard.unsentRows', { count: unsentRows })}
                  </p>
                )}
                {doubtfulRows > 0 && (
                  <p
                    className="text-xs text-status-warning max-w-md"
                    role="note"
                    data-testid="csv-doubtful-rows"
                  >
                    {t('seed.csv.wizard.doubtfulRows', { count: doubtfulRows })}
                  </p>
                )}
                {/* What the check let through though no list names it. */}
                {unlisted.length > 0 && (
                  <p
                    className="text-xs text-status-warning max-w-md"
                    role="note"
                    data-testid="csv-unlisted-values"
                  >
                    {t('seed.csv.wizard.unlistedValues', {
                      count: unlisted.reduce((sum, { count }) => sum + count, 0),
                      fields: unlisted.map(({ field }) => field).join(', '),
                    })}
                  </p>
                )}
                {/* The import's question says its cost, before anything is taken. */}
                <CheckpointFirstOption
                  checked={csv.checkpointFirst}
                  onChange={csv.setCheckpointFirst}
                  orgId={csv.targetOrgId}
                  costSaid="question"
                  testId="csv-checkpoint-first"
                  className="self-stretch max-w-md mx-auto w-full"
                />
                {/* Off unless ticked: the file's addresses go in under
                    .invalid and its numbers as fictional ones, as a clone
                    from an org writes them. The import wrote them as the
                    file held them, and the target's flows reached the real
                    people an export of a production named. */}
                <KeepContactPointsOption
                  checked={csv.keepContactPoints}
                  onChange={csv.setKeepContactPoints}
                  hint={t('seed.csv.wizard.keepContactPointsHint')}
                  testId="csv-keep-contact-points"
                  containerTestId="csv-contact-points"
                  className="self-stretch max-w-md mx-auto w-full"
                />
                {/* Anonymize everything set: the import anonymizes nothing,
                    and says so with the masking that does. */}
                <CopiedAsHeldNotice
                  module="seedCsv"
                  testId="csv-copied-as-held"
                  className="max-w-md"
                />
                <Button
                  variant="primary"
                  size="sm"
                  onClick={csv.handleExecute}
                  data-testid="execute-button"
                >
                  {t('seed.csv.wizard.execute')}
                </Button>
              </div>
            )}

            {csv.executionStatus === 'executing' && (
              <div className="flex flex-col items-center gap-3 py-6" data-testid="csv-executing">
                <Skeleton variant="rect" height="60px" />
                <span
                  ref={runningLine}
                  tabIndex={-1}
                  className="text-xs text-(--sf-text-secondary) focus:outline-hidden"
                  data-testid="csv-running"
                >
                  {t('seed.csv.wizard.executing')}
                </span>
                {csv.runRequestId && (
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={stopRequested}
                    focusableWhenDisabled
                    onClick={stopImport}
                    data-testid="csv-stop"
                  >
                    {t('common.stopRun')}
                  </Button>
                )}
                {stopRequested && (
                  <p
                    role="status"
                    className="text-[11px] text-(--sf-text-secondary)"
                    data-testid="csv-stopping"
                  >
                    {t('common.runStopping')}
                  </p>
                )}
              </div>
            )}

            {csv.executionStatus === 'complete' && csv.executionResult && (
              <div className="flex flex-col items-center gap-3 py-6" data-testid="csv-complete">
                <div
                  ref={outcome}
                  tabIndex={-1}
                  className="flex flex-col items-center gap-3 focus:outline-hidden"
                  data-testid="csv-outcome"
                >
                  {/* What the removal below, or History's, took of it since. */}
                  <RunDeletedLine runId={csv.executionResult.runId} testId="csv-result-deleted" />
                  {/* A stopped import is said as one: it read as a success. */}
                  {stoppedFor.length > 0 ? (
                    <Badge variant="warning" data-testid="csv-stopped">
                      {t('seed.csv.wizard.stopped', { count: csv.executionResult.insertedCount })}
                    </Badge>
                  ) : csv.executionResult.cancelled ? (
                    <Badge variant="warning" data-testid="csv-cancelled">
                      {t('seed.csv.wizard.cancelled', {
                        count: csv.executionResult.insertedCount,
                      })}
                    </Badge>
                  ) : (
                    <Badge variant={csv.executionResult.insertedCount > 0 ? 'success' : 'default'}>
                      {t('seed.csv.wizard.inserted', { count: csv.executionResult.insertedCount })}
                    </Badge>
                  )}
                  {csv.executionResult.failedCount > 0 && (
                    <Badge variant="error">
                      {t('seed.csv.wizard.failed', { count: csv.executionResult.failedCount })}
                    </Badge>
                  )}
                  {/* Neither imported nor failed: without them, what a stop let in read as the file. */}
                  {(csv.executionResult.notSent ?? 0) > 0 && (
                    <Badge variant="warning" data-testid="csv-never-sent">
                      {t('seed.csv.wizard.neverSent', { count: csv.executionResult.notSent })}
                    </Badge>
                  )}
                </div>
                {/* What stopped it, when nobody did, apart from what refused rows. */}
                {stoppedFor.length > 0 && (
                  <ErrorBanner
                    message={[t('seed.csv.wizard.stoppedWhy'), ...stoppedFor.map(noteText)].join(
                      '\n',
                    )}
                    className="self-stretch max-w-md mx-auto w-full"
                    data-testid="csv-stopped-why"
                  />
                )}
                {/* The smaller calls a limit of the target's automation cost,
                    under the counts and apart from the errors. */}
                {csv.executionResult.limitCost && (
                  <div className="self-stretch max-w-md mx-auto w-full">
                    <SeedLimitNote cost={csv.executionResult.limitCost} testId="csv-notes" />
                  </div>
                )}
                {/* What became of the rows' emails and phone numbers. */}
                {csv.executionResult.contactPoints && (
                  <div className="self-stretch max-w-md mx-auto w-full">
                    <ForgeContactPointsResult report={csv.executionResult.contactPoints} />
                  </div>
                )}
                {/* The rows in the org without a value it refused: an address, or a list's. */}
                {csv.executionResult.writtenWithoutFields && (
                  <div
                    className="self-stretch max-w-md mx-auto w-full text-xs text-text-secondary"
                    data-testid="csv-written-without-fields"
                  >
                    <WrittenWithoutFields
                      written={csv.executionResult.writtenWithoutFields}
                      testId="csv-written-without-fields"
                    />
                  </div>
                )}
                {rowErrors.length > 0 && (
                  <div className="flex flex-col gap-1 max-w-md">
                    {rowErrors.slice(0, 5).map((err, i) => (
                      <span key={i} className="text-[10px] text-status-error">
                        {err}
                      </span>
                    ))}
                  </div>
                )}
                {/* What the import created, kept as a seed's is: taken back
                    from here, or later from Earlier seeds. */}
                {csv.executionResult.runId && (
                  <div className="self-stretch max-w-md mx-auto w-full flex flex-col gap-3">
                    <SeedRunRemoval runId={csv.executionResult.runId} />
                    {/* What the org's automation did because of it, once asked. */}
                    {!deleted && (
                      <RunReactionPart
                        module="seed"
                        runId={csv.executionResult.runId}
                        testId="csv-result-reaction"
                      />
                    )}
                  </div>
                )}
                {/* Under the removal, which takes back what the import wrote alone. */}
                <RewindBeforeRun
                  checkpoint={csv.executionResult.checkpoint}
                  orgId={csv.targetOrgId}
                  beside="run"
                  testId="csv-result-checkpoint"
                  className="self-stretch max-w-md mx-auto w-full"
                />
                {/* The org as the import filled it, kept before the testers
                    start: above Done, which leaves the results. */}
                <TakeCheckpointNow
                  orgId={csv.targetOrgId}
                  wrote={csv.executionResult.insertedCount > 0 && !deleted}
                  testId="csv-checkpoint-now"
                  className="self-stretch max-w-md mx-auto w-full"
                />
                <Button variant="primary" size="sm" onClick={onBack} data-testid="done-button">
                  {t('seed.csv.wizard.done')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Navigation bar */}
      <div className="flex justify-between items-center pt-2 border-t border-(--sf-border)">
        <div className="flex gap-2">
          {/* Not while the import runs: leaving stopped nothing, and the
              import's answer was lost with the wizard. */}
          {!running && (
            <Button variant="secondary" size="sm" onClick={onBack} data-testid="csv-cancel-button">
              {t('seed.csv.wizard.cancel')}
            </Button>
          )}
          {/* Until the import is asked to run, and once it was refused before
              it wrote: past that, going on again would write its rows twice. */}
          {csv.step !== 'upload' && (csv.step !== 'execute' || csv.executionStatus === 'idle') && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleBack}
              data-testid="csv-back-button"
            >
              {t('seed.csv.wizard.back')}
            </Button>
          )}
        </div>
        {(csv.step === 'upload' || csv.step === 'map') && (
          <Button
            variant="primary"
            size="sm"
            onClick={handleNext}
            disabled={!canGoNext()}
            data-testid="csv-next-button"
          >
            {t('seed.csv.wizard.next')}
          </Button>
        )}
      </div>
    </div>
  );
};
