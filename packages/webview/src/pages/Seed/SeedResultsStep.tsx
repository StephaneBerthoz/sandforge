import React, { Suspense, lazy, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { withEnglish } from '../../i18n/englishNamespaces';
import type {
  SeedExecutionResult,
  SeedTemplate,
  SeedTemplateSaveResponse,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFileSave } from '../../hooks/useFileSave';
import { Badge } from '../../components/ui/Badge';
import type { BadgeVariant } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { SeedRunRemoval } from './SeedRunRemoval';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { RecordErrorGroups } from '../../components/ui/RecordErrorGroups';
import { SeedOpenRecord } from './SeedOpenRecord';
import { SeedObjectBadge, SeedWrittenByThePlatformLine } from './SeedObjectBadge';
import { hasNotes, SeedObjectNotes } from './SeedObjectNotes';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { TakeCheckpointNow } from '../../components/ui/TakeCheckpointNow';
import type { ObjectLabels } from '../../utils/objectLabels';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { SeedResultAsCode } from './SeedTemplateFiles';

/*
 * The verification of what the run wrote, loaded once its results show, with
 * its English and Forge's words for what its records come to (`forgeRun`),
 * which it shows as Forge shows them: most seeds never open it.
 */
const SeedRunVerify = lazy(() =>
  withEnglish(
    () => import('./SeedRunVerify'),
    ['dataops', 'forge', 'forgeRun', 'seedVerify'],
  )().then((module) => ({ default: module.SeedRunVerify })),
);

const RESULTS_STATUS_VARIANT: Record<string, BadgeVariant> = {
  success: 'success',
  partial: 'warning',
  failure: 'error',
};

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
    (template?.objects ?? []).map((object) => [object.objectApiName, object.recordCount]),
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
 * Step 4 (Run) of the Seed wizard, once the run has ended: summary,
 * per-object cards, actions.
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
      name: `${objects} — ${new Date().toISOString().slice(0, 10)}`,
      description: template.description,
    };
    saveTemplate.mutate({ template: named as unknown as Record<string, unknown> });
  }, [template, saveTemplate]);

  // The button had no handler: it was shown on every results step and saved
  // nothing. The host writes the file, as every export in the panel does.
  const { save, saving } = useFileSave();
  const handleExportCsv = useCallback(() => {
    if (!executionResult) return;
    const date = new Date().toISOString().slice(0, 10);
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
        <>
          {/* Summary table */}
          <div className="flex items-center gap-3 text-xs" data-testid="result-summary">
            {/* A seed the Cancel stopped reads as cancelled, not as partially
                complete: what it inserted stays in the org, and is listed below. */}
            {executionResult.cancelled ? (
              <Badge variant="default">{t('home.opStatus.cancelled')}</Badge>
            ) : (
              <Badge variant={RESULTS_STATUS_VARIANT[executionResult.status]}>
                {executionResult.status === 'success'
                  ? t('seed.complete')
                  : executionResult.status === 'partial'
                    ? t('seed.partial')
                    : t('seed.failed')}
              </Badge>
            )}
            <span className="text-(--sf-text-primary)">
              {t('seed.recordsCreated')}: <strong>{executionResult.totalRecordsCreated}</strong>
            </span>
            {executionResult.totalRecordsFailed > 0 && (
              <span className="text-status-error">
                {t('seed.recordsFailed')}: <strong>{executionResult.totalRecordsFailed}</strong>
              </span>
            )}
            <span className="text-(--sf-text-secondary)">
              {t('seed.executionTime')}: {(executionResult.duration / 1000).toFixed(1)}s
            </span>
          </div>

          {/* What the run muted of the org's automation, when its box was ticked. */}
          <MutedAutomationResult
            muted={executionResult.mutedAutomation}
            org={orgName}
            testId="seed-result-muted"
          />

          {/* Per-object results */}
          {executionResult.objectResults.map((obj) => (
            <Card key={obj.objectApiName}>
              <CardHeader title={obj.objectApiName} action={<SeedObjectBadge result={obj} />} />
              {(obj.errors.length > 0 ||
                obj.aiFallback ||
                obj.writtenByThePlatform ||
                hasNotes(obj)) && (
                <CardBody>
                  <div className="flex flex-col gap-1">
                    {/* The contact roles linked to the one the platform wrote
                        with their opportunity, which the counts above leave out. */}
                    <SeedWrittenByThePlatformLine
                      result={obj}
                      testId="seed-result-written-by-the-platform"
                    />
                    {obj.aiFallback && (
                      <p
                        className="text-[10px] text-status-warning"
                        data-testid="seed-result-ai-fallback"
                      >
                        {obj.aiFallback.reason === 'no-answer'
                          ? t('seed.results.aiFallback', {
                              fields: obj.aiFallback.fields.join(', '),
                            })
                          : t('seed.results.aiFallbackShort', {
                              fields: obj.aiFallback.fields.join(', '),
                            })}
                      </p>
                    )}
                    {/* How a limit made the run cut its calls, and what that
                        cost: no error, said apart from the refusals. */}
                    <SeedObjectNotes
                      result={obj}
                      testId={`seed-result-notes-${obj.objectApiName}`}
                    />
                    <RecordErrorGroups
                      objectApiName={obj.objectApiName}
                      errors={obj.errors}
                      recordsFailed={obj.recordsFailed}
                      module="seed"
                      testIdPrefix="seed-result"
                    />
                  </div>
                </CardBody>
              )}
            </Card>
          ))}

          {/* What the run created, and its removal: the records stay in the org
              until it is taken back, as the command line could. */}
          {executionResult.totalRecordsCreated > 0 && (
            <SeedRunRemoval runId={executionResult.operationId} />
          )}
          {/* What the run wrote, read back from the org once it has settled:
              a seed's verdict was never said, its lookups having no source
              to be read against. */}
          {executionResult.totalRecordsCreated > 0 && (
            <PartBoundary data-testid="seed-verify-failed">
              <Suspense fallback={<div aria-busy="true" />}>
                <SeedRunVerify runId={executionResult.operationId} testId="seed-result-verify" />
              </Suspense>
            </PartBoundary>
          )}
          {/* Under the removal, which takes back what the run wrote alone: the
              rewind takes back everything since, whoever did it. */}
          <RewindBeforeRun
            checkpoint={executionResult.checkpoint}
            orgId={orgId}
            beside="run"
            muted={executionResult.mutedAutomation !== undefined}
            testId="seed-result-checkpoint"
          />

          {/* Action buttons: the seeded data in the org first, then Save,
              Export CSV, Seed Again */}
          <div className="flex flex-wrap gap-2 pt-2" data-testid="result-actions">
            <SeedOpenRecord
              result={executionResult}
              orgName={orgName}
              {...(objectLabels ? { objectLabels } : {})}
            />
            <Button
              variant="secondary"
              size="sm"
              // Disabled while a save is in flight, so a double click does not
              // store the run twice.
              disabled={!template || saveTemplate.loading}
              onClick={handleSaveTemplate}
              data-testid="btn-save-template"
            >
              {t('seed.saveAsTemplate')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={saving}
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

          {/* The org as the run filled it, kept before the testers start. */}
          <TakeCheckpointNow
            orgId={orgId}
            wrote={executionResult.totalRecordsCreated > 0}
            testId="seed-checkpoint-now"
          />
        </>
      )}
    </div>
  );
};
