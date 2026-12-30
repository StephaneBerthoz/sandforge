import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  SeedExecutionResult,
  SeedTemplate,
  SeedTemplateSaveResponse,
} from '@sandforge/shared';
import { seedObjectRecords, localDay } from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFileSave } from '../../hooks/useFileSave';
import { Button } from '../../components/ui/Button';
import { RunOutcome, runDrawnAsFailed, runOutcomeOf } from '../../components/ui/RunOutcome';
import { SeedRunRemoval } from './SeedRunRemoval';
import { SeedVerifyPart } from './SeedVerifyPart';
import { recordToOpen, SeedOpenRecord } from './SeedOpenRecord';
import { SeedObjectsTable, SeedRefusals, seedOutcomeSentence, seedPlannedOf } from './SeedOutcome';
import { SeedLeftToWrite, SeedStoppedByFile } from './SeedRunStop';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RunDeletedLine } from '../../components/ui/RunDeletedLine';
import { RunReactionPart } from '../../components/ui/RunReactionPart';
import { TakeCheckpointNow } from '../../components/ui/TakeCheckpointNow';
import type { ObjectLabels } from '../../utils/objectLabels';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { SeedResultAsCode } from './SeedTemplateFiles';
import { ReviewOnceLine } from '../../components/ui/runReportParts';
import { reportedObjectsOf } from '../../utils/issueUrl';
import { useOrgStore } from '../../stores/useOrgStore';
import { useRunDeletion } from '../../stores/useRunDeletionStore';
import { withColon } from '../../i18n/typography';
import { formatNumber, formatSeconds } from '../../utils/formatters';

/**
 * The CSV of a run's results, one row per object: the records the run asked
 * for, the ones it created and the ones it failed, then the ids of the records
 * it created.
 *
 * The host posts at most the first 1,000 ids of an object, however many it
 * created (SeedOpsHandler caps the lists it sends to the webview), so the last
 * column counts the created records whose id the file does not hold: a cut
 * list is not read as the whole run. "Requested" is the count the run's
 * template asked for, which a relation sets for its child object; it is empty
 * when the step has no template.
 *
 * The last column counts the records linked to one the platform wrote itself
 * rather than created: the contact roles linked to the one written with each
 * opportunity, which a role object whose roles were all linked showed as
 * nothing written, 0 created and 0 failed. It comes after the others, so a
 * reader of the columns before it finds them where they were.
 */
export function buildSeedResultsCsv(
  result: SeedExecutionResult,
  template: SeedTemplate | null,
): string {
  const requested = new Map(
    seedObjectRecords(template?.objects ?? []).map((object) => [
      object.objectApiName,
      object.recordCount,
    ]),
  );
  const rows = [
    [
      'Object',
      'Requested',
      'Created',
      'Failed',
      'Created IDs',
      'Created IDs not listed',
      'Linked to a record the platform wrote',
    ],
    ...result.objectResults.map((object) => [
      object.objectApiName,
      String(requested.get(object.objectApiName) ?? ''),
      String(object.recordsCreated),
      String(object.recordsFailed),
      object.createdIds.join(' '),
      String(Math.max(0, object.recordsCreated - object.createdIds.length)),
      String(object.writtenByThePlatform?.records ?? 0),
    ]),
  ];
  return rows.map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',')).join('\n');
}

/** Props for the SeedResultsStep section. */
export interface SeedResultsStepProps {
  /** Execution result returned by the backend, if any. */
  executionResult: SeedExecutionResult | undefined;
  /** Whether the run started from this step is going, its result to come. */
  isRunning?: boolean;
  /**
   * Whether the last run stopped with no result: refused, or failed. The
   * banner above and, for what fits, the card under the refusal say why.
   */
  stopped?: boolean;
  /** The template the run was built from, saved by "Save as template". */
  template: SeedTemplate | null;
  /** How the page names the org the run wrote to (`orgDisplayName`): never in a command line. */
  orgName: string;
  /** The org the run wrote to, by its id in the registry. */
  orgId?: string;
  /** The labels of the org's objects, from the describes the wizard read. */
  objectLabels?: ObjectLabels;
  /** Restart the wizard at the select step. */
  onSeedAgain: () => void;
}

/**
 * Step 4 (Run) of the Seed wizard, once the run has ended: one sentence of
 * what it created, the refusals, the record to open, the next steps, then
 * the objects in one table and the actions.
 *
 * The run starts from this step, on its Start seeding: it said "No data
 * available" before the run, through it, and beside the counts that fit once
 * it was refused, where nothing was missing.
 */
export const SeedResultsStep: React.FC<SeedResultsStepProps> = ({
  executionResult,
  isRunning = false,
  stopped = false,
  template,
  orgName,
  orgId,
  objectLabels,
  onSeedAgain,
}) => {
  const { t } = useTranslation();
  /** Whether a removal left nothing of the run on screen. */
  const deleted = useRunDeletion(executionResult?.operationId)?.whole === true;
  /** The type of the org the run wrote to, which a report of it may say. */
  const orgType = useOrgStore((s) => s.orgs.find((org) => org.id === orgId)?.orgType);

  const saveTemplate = useBridgeMutation<SeedTemplateSaveResponse['payload']>(
    'seed:template:save',
    {
      responseType: 'seed:template:save:response',
    },
  );

  /**
   * Store the configuration this run used, so the next run can start from it.
   * The id is left out: the host creates a new template rather than writing
   * over one that happens to share the run's throwaway id. The name is the
   * objects and the day, which is what the gallery lists it by.
   */
  const handleSaveTemplate = useCallback(() => {
    if (!template) return;
    const objects = template.objects.map((o) => o.objectApiName).join(', ');
    const named = {
      ...template,
      id: undefined,
      name: `${objects} — ${localDay()}`,
      description: template.description,
    };
    saveTemplate.mutate({ template: named as unknown as Record<string, unknown> });
  }, [template, saveTemplate]);

  // The button had no handler: it was shown on every results step and saved
  // nothing. The host writes the file, as every export in the panel does.
  const { save, saving } = useFileSave();
  const handleExportCsv = useCallback(() => {
    if (!executionResult) return;
    const date = localDay();
    save(`sandforge-seed-results-${date}.csv`, buildSeedResultsCsv(executionResult, template), [
      'csv',
    ]);
  }, [executionResult, template, save]);

  return (
    <div className="flex flex-col gap-(--sf-space-3)" data-testid="seed-step-results-content">
      {!executionResult ? (
        !stopped && (
          <p
            role="status"
            className="text-center py-8 text-xs text-(--sf-text-secondary)"
            data-testid="seed-results-waiting"
          >
            {isRunning ? t('seed.running') : t('seed.results.notRun')}
          </p>
        )
      ) : (
        <RunOutcome
          kind={runOutcomeOf({
            status: executionResult.status,
            stopped: executionResult.cancelled === true,
            simulation: false,
            written: executionResult.totalRecordsCreated,
            shortfalls: 0,
          })}
          failed={runDrawnAsFailed({
            status: executionResult.status,
            cancelled: executionResult.cancelled === true,
            failedRecords: executionResult.totalRecordsFailed,
          })}
          sentence={seedOutcomeSentence(t, {
            stopped: executionResult.cancelled === true,
            created: executionResult.totalRecordsCreated,
            failed: executionResult.totalRecordsFailed,
            planned: seedPlannedOf(template?.objects ?? [], executionResult),
            unanswered: executionResult.mayHaveWritten === true,
            org: orgName,
          })}
          testId="seed-result"
          lines={
            <>
              {/* What the removal below, or History's, took of it since. */}
              <RunDeletedLine runId={executionResult.operationId} testId="seed-result-deleted" />
              <SeedStoppedByFile result={executionResult} testId="seed-result-stopped-by-file" />
              <SeedLeftToWrite result={executionResult} testId="seed-result-left" />
            </>
          }
          refusals={
            <SeedRefusals
              results={executionResult.objectResults}
              notSent={executionResult.notSent}
              stoppedByFile={executionResult.stoppedByFile}
            />
          }
          primary={
            /* The seeded data, in the org: the payoff, first. */
            !deleted &&
            recordToOpen(executionResult) && (
              <>
                <SeedOpenRecord
                  result={executionResult}
                  orgName={orgName}
                  {...(objectLabels ? { objectLabels } : {})}
                />
                {/* A seed that worked, asked about once on the machine. */}
                {!executionResult.cancelled && executionResult.status === 'success' && (
                  <ReviewOnceLine
                    runId={executionResult.operationId}
                    report={{
                      module: 'Seed',
                      orgType,
                      objects: reportedObjectsOf(executionResult.objectResults),
                    }}
                    testId="seed-result-review"
                  />
                )}
              </>
            )
          }
          next={
            /* What to do with what the run wrote: read it back, keep the org
               as it now is, or take the run back. */
            (executionResult.totalRecordsCreated > 0 ||
              executionResult.checkpoint !== undefined) && (
              <section
                aria-labelledby="seed-next-steps-title"
                className="flex flex-col gap-(--sf-space-2)"
                data-testid="seed-result-next"
              >
                <h3
                  id="seed-next-steps-title"
                  className="text-xs font-semibold text-(--sf-text-primary)"
                >
                  {t('common.runOutcome.nextSteps')}
                </h3>
                {/* What the run wrote, read back from the org once it has
                    settled: a seed's verdict was never said, its lookups
                    having no source to be read against. */}
                {executionResult.totalRecordsCreated > 0 && !deleted && (
                  <SeedVerifyPart runId={executionResult.operationId} testId="seed-result-verify" />
                )}
                {/* What the org's automation did because of it, once asked. */}
                {executionResult.totalRecordsCreated > 0 && !deleted && (
                  <RunReactionPart
                    module="seed"
                    runId={executionResult.operationId}
                    testId="seed-result-reaction"
                  />
                )}
                {/* The org as the run filled it, kept before the testers start. */}
                <TakeCheckpointNow
                  orgId={orgId}
                  wrote={executionResult.totalRecordsCreated > 0 && !deleted}
                  testId="seed-checkpoint-now"
                />
                {/* What the run created, and its removal: the records stay in
                    the org until it is taken back, as the command line could. */}
                {executionResult.totalRecordsCreated > 0 && (
                  <SeedRunRemoval runId={executionResult.operationId} />
                )}
                {/* Under the removal, which takes back what the run wrote
                    alone: the rewind takes back everything since, whoever did it. */}
                <RewindBeforeRun
                  checkpoint={executionResult.checkpoint}
                  orgId={orgId}
                  beside="run"
                  muted={executionResult.mutedAutomation !== undefined}
                  testId="seed-result-checkpoint"
                />
              </section>
            )
          }
        >
          <SeedObjectsTable
            results={executionResult.objectResults}
            notSent={executionResult.notSent}
            testIds={{
              table: 'seed-result-objects',
              notes: (objectApiName) => `seed-result-notes-${objectApiName}`,
              writtenByThePlatform: () => 'seed-result-written-by-the-platform',
            }}
          />

          {/* What the run muted of the org's automation, when its box was ticked. */}
          <MutedAutomationResult
            muted={executionResult.mutedAutomation}
            org={orgName}
            testId="seed-result-muted"
          />

          <div
            className="flex flex-wrap items-center gap-3 text-xs text-(--sf-text-secondary)"
            data-testid="result-summary"
          >
            <span>
              {withColon(t('seed.recordsCreated'))}{' '}
              <strong className="text-(--sf-text-primary)">
                {formatNumber(executionResult.totalRecordsCreated)}
              </strong>
            </span>
            {executionResult.totalRecordsFailed > 0 && (
              <span>
                {withColon(t('seed.recordsFailed'))}{' '}
                <strong className="text-(--sf-text-primary)">
                  {formatNumber(executionResult.totalRecordsFailed)}
                </strong>
              </span>
            )}
            <span>
              {withColon(t('seed.executionTime'))} {formatSeconds(executionResult.duration)}
            </span>
          </div>

          {/* What is kept of the run, and a new one: Save, Export CSV, Seed again. */}
          <div className="flex flex-wrap gap-2" data-testid="result-actions">
            <Button
              variant="secondary"
              size="sm"
              disabled={!template}
              // Held while a save is in flight, so a double click does not
              // store the run twice.
              loading={saveTemplate.loading}
              onClick={handleSaveTemplate}
              data-testid="btn-save-template"
            >
              {t('seed.saveAsTemplate')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={saving}
              focusableWhenDisabled
              onClick={handleExportCsv}
              data-testid="btn-export-csv"
            >
              {t('seed.exportCsv')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={onSeedAgain}
              data-testid="btn-seed-again"
            >
              {t('seed.seedAgain')}
            </Button>
            {saveTemplate.data?.success === true && (
              <span
                className="self-center text-[10px] text-(--sf-text-secondary)"
                data-testid="seed-template-saved"
              >
                {t('seed.templateSaved')}
              </span>
            )}
            {saveTemplate.error && (
              <span
                className="self-center text-[10px] text-status-error"
                data-testid="seed-template-save-error"
              >
                {saveTemplate.error}
              </span>
            )}
          </div>

          {/* The run as a file of the project, a line and a resource of sandforge.yaml. */}
          {template && <SeedResultAsCode template={template} orgId={orgId} />}
        </RunOutcome>
      )}
    </div>
  );
};
