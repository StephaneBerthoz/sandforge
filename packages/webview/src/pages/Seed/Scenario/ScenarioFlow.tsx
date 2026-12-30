import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SalesforceOrg } from '@sandforge/shared';
import { Badge, type BadgeVariant } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { CheckpointFirstOption } from '../../../components/ui/CheckpointFirstOption';
import { DangerConfirm } from '../../../components/ui/DangerConfirm';
import { ErrorBanner } from '../../../components/ui/ErrorBanner';
import { Input } from '../../../components/ui/Input';
import { MutedAutomationResult } from '../../../components/ui/MutedAutomationResult';
import { ProgressAnnouncer } from '../../../components/ui/ProgressBar';
import { RecordErrorGroups } from '../../../components/ui/RecordErrorGroups';
import { RewindBeforeRun } from '../../../components/ui/RewindBeforeRun';
import { RunDeletedLine } from '../../../components/ui/RunDeletedLine';
import { RunReactionPart } from '../../../components/ui/RunReactionPart';
import { SchemaIssueText } from '../../../components/ui/SchemaIssueText';
import { Select } from '../../../components/ui/Select';
import { TakeCheckpointNow } from '../../../components/ui/TakeCheckpointNow';
import { useFocusOnChange } from '../../../hooks/useFocusOnChange';
import { useWorkFocus } from '../../../hooks/useOutcomeFocus';
import { useRunDeletion } from '../../../stores/useRunDeletionStore';
import { orgOptionLabel } from '../../../utils/orgFormatters';
import { useRunNoteText } from '../../../utils/useRunNotes';
import { SeedAutomationNotice } from '../SeedAutomationNotice';
import { SeedContactPointRulesNotice } from '../SeedContactPointRulesNotice';
import { SeedObjectBadge, seedObjectsOf, SeedWrittenByThePlatformLine } from '../SeedObjectBadge';
import { hasNotes, SeedObjectNotes } from '../SeedObjectNotes';
import { SeedOpenRecord } from '../SeedOpenRecord';
import { SeedRunRemoval } from '../SeedRunRemoval';
import { seedEndSpoken } from '../seedEndSpoken';
import { seedPlannedOf } from '../SeedOutcome';
import { refusalsOf, SeedLeftToWrite, SeedStoppedByFile } from '../SeedRunStop';
import { SeedVerifyPart } from '../SeedVerifyPart';
import { Step7Execute } from '../Step7_Execute';
import { refusedForEmails, useSeedAutomation } from '../useSeedAutomation';
import { ScenarioKnowledgeResult } from './ScenarioKnowledgeResult';
import { ScenarioReview } from './ScenarioReview';
import { ScenarioTestFile } from './ScenarioTestFile';
import { useScenarioSeed } from './useScenarioSeed';
import type { ScenarioPicked } from './scenarioPacks';
import { orgDisplayName } from '@sandforge/shared';
import { useRefusalText } from '../../../hooks/useRefusalText';
import { formatNumber } from '../../../utils/formatters';
import { withColon } from '../../../i18n/typography';

/** Props of a scenario's flow. */
export interface ScenarioFlowProps {
  /** The pack picked in the gallery, or drafted. */
  picked: ScenarioPicked;
  orgs: SalesforceOrg[];
  /** Back to the gallery. */
  onClose: () => void;
}

const STATUS_VARIANT: Record<string, BadgeVariant> = {
  success: 'success',
  partial: 'warning',
  failure: 'error',
};

/** The object a scenario's articles are written to. */
const ARTICLES = 'Knowledge__kav';

/**
 * The one field a Knowledge base turned on afresh gives an article's body, in
 * place of its summary, and how much it holds when the org did not say.
 */
const SUMMARY = 'Summary';
const SUMMARY_LENGTH = 1000;

/** The largest seed a pack is compiled with. */
const MAX_SEED = 2 ** 32 - 1;

/**
 * A scenario pack from its review to its results: the review, then the org
 * it is written to with what the run writes there — read of the org: its
 * case statuses, its Knowledge —, the seed's own gates and Start, the run,
 * which can be stopped, and its results with the agent's test file.
 */
export const ScenarioFlow: React.FC<ScenarioFlowProps> = ({ picked, orgs, onClose }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  const scenario = useScenarioSeed(picked);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const { preparation, phase, result } = scenario;

  const objects = preparation?.objects.map((object) => object.objectApiName) ?? [];
  // A scenario's run publishes its articles once written: its mute is planned for that too.
  const automation = useSeedAutomation(phase === 'confirm' ? scenario.orgId : '', objects, true);
  const records = Object.fromEntries(
    (preparation?.objects ?? []).map((object) => [object.objectApiName, object.recordCount]),
  );
  const refused = refusedForEmails(automation, records, scenario.muteAutomation);
  const runOrg = orgs.find((org) => org.id === scenario.orgId);
  const runOrgName = runOrg ? orgDisplayName(runOrg) : '';
  const total = Object.values(records).reduce((sum, count) => sum + count, 0);

  // Each phase is drawn in place of the last, and the button that moved on
  // went with it: the keyboard goes to what the new phase shows.
  const flowRef = useRef<HTMLDivElement>(null);
  const phaseTarget = useRef<HTMLElement | null>(null);
  const showsPhase = useCallback((element: HTMLElement | null) => {
    phaseTarget.current = element;
  }, []);
  useFocusOnChange(phaseTarget, phase, { scope: flowRef, onMount: true });
  // A run asked for again from its refusal, the phase the same: it goes back to the run.
  useWorkFocus(scenario.isRunning ? 'running' : null, phaseTarget);

  const knowledge = preparation?.knowledge;
  const runInfo = result?.scenario;
  const statusesFrom = preparation?.caseStatusFrom;
  const statusesUnsaid = useRefusalText(
    statusesFrom?.from === 'default' ? statusesFrom.reason : undefined,
  );
  const notKept = useRefusalText(
    runInfo?.companion.kind === 'failed' ? runInfo.companion.message : undefined,
  );
  const deletion = useRunDeletion(result?.operationId);
  /** Whether a removal left nothing of the run on screen. */
  const deleted = deletion?.whole === true;

  /** The records the run set out to create, which the page and the announcer both say. */
  const planned = result ? seedPlannedOf(preparation?.objects ?? [], result) : 0;
  const outcomeSpoken = result ? seedEndSpoken(t, result, planned, runOrgName) : '';

  return (
    <div ref={flowRef} className="flex flex-col gap-(--sf-space-3)" data-testid="scenario-flow">
      {scenario.error && (
        <ErrorBanner
          message={scenario.error}
          code={null}
          module="seed"
          onDismiss={() => scenario.setError(null)}
          data-testid="scenario-error"
        />
      )}

      {phase === 'review' && (
        <ScenarioReview
          titleRef={showsPhase}
          pack={scenario.pack}
          source={scenario.source}
          mustSave={scenario.mustSave}
          onEdit={scenario.edit}
          onSave={scenario.save}
          saving={scenario.saving}
          saved={scenario.saved}
          onContinue={scenario.toConfirm}
          onBack={onClose}
        />
      )}

      {phase === 'confirm' && (
        <Card data-testid="scenario-confirm">
          <CardHeader
            titleRef={showsPhase}
            title={t('seed.scenario.confirm.title', { name: scenario.pack.name })}
            action={
              preparation ? (
                <Badge variant="default">{t('seed.gallery.records', { count: total })}</Badge>
              ) : undefined
            }
          />
          <CardBody>
            <div className="flex flex-col gap-3 text-xs text-(--sf-text-primary)">
              <Select
                label={t('seed.quickSeed.selectOrg')}
                options={orgs.map((org) => ({ value: org.id, label: orgOptionLabel(org, t) }))}
                value={scenario.orgId}
                onChange={(e) => scenario.selectOrg(e.target.value)}
                placeholder={t('seed.quickSeed.selectOrg')}
                data-testid="scenario-org-selector"
              />
              {/* The draws' seed, named Variant: labelled "Seed" under "Seed
                  Retail orders", it read as the module, not as the number to
                  change before a second run in the same org. */}
              <Input
                id="scenario-seed"
                type="number"
                min={0}
                label={t('seed.scenario.confirm.variant')}
                hint={t('seed.scenario.confirm.variantHint')}
                value={scenario.seed}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  if (Number.isInteger(value) && value >= 0 && value <= MAX_SEED) {
                    scenario.setSeed(value);
                  }
                }}
                className="w-32"
                data-testid="scenario-seed"
              />
              {knowledge?.available === true && knowledge.bodyFields.length > 1 && (
                <Select
                  label={t('seed.scenario.knowledge.bodyField')}
                  options={knowledge.bodyFields.map((field) => ({ value: field, label: field }))}
                  value={scenario.bodyField ?? knowledge.bodyFields[0]}
                  onChange={(e) => scenario.setBodyField(e.target.value)}
                  data-testid="scenario-body-field"
                />
              )}
              {scenario.orgId && scenario.preparing && (
                <p aria-busy="true" data-testid="scenario-preparing">
                  {t('seed.scenario.confirm.preparing')}
                </p>
              )}
              {scenario.issues.length > 0 && (
                <div role="alert" className="text-status-error" data-testid="scenario-issues">
                  <p>{t('seed.scenario.confirm.issues')}</p>
                  <ul className="list-disc pl-4">
                    {scenario.issues.map((issue) => (
                      <li key={issue} className="break-words">
                        <SchemaIssueText line={issue} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {preparation && (
                <div className="flex flex-col gap-2" data-testid="scenario-plan">
                  <span className="font-medium">{t('seed.scenario.confirm.objects')}</span>
                  <ul className="flex flex-col gap-0.5">
                    {preparation.objects.map((object) => (
                      <li key={object.objectApiName} className="flex gap-3">
                        <span className="w-40 truncate">{object.objectApiName}</span>
                        <span>{formatNumber(object.recordCount)}</span>
                        {object.optional && (
                          <span className="text-(--sf-text-secondary)">
                            {t('seed.scenario.confirm.optional')}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p>{t('seed.scenario.confirm.tests', { count: preparation.tests })}</p>
                  <p data-testid="scenario-statuses">
                    {preparation.caseStatusFrom.from === 'org'
                      ? t('seed.scenario.confirm.statusOrg', {
                          open: preparation.options.caseStatus.open,
                          closed: preparation.options.caseStatus.closed,
                        })
                      : t('seed.scenario.confirm.statusDefault', {
                          reason: statusesUnsaid,
                        })}
                  </p>
                  {preparation.knowledge.available ? (
                    <>
                      <p data-testid="scenario-knowledge-body">
                        {preparation.options.articleBodyField === SUMMARY
                          ? t('seed.scenario.knowledge.bodySummary', {
                              length: preparation.options.articleBodyLength ?? SUMMARY_LENGTH,
                            })
                          : preparation.options.articleBodyField
                            ? t('seed.scenario.knowledge.body', {
                                field: preparation.options.articleBodyField,
                              })
                            : t('seed.scenario.knowledge.summaryFallback')}
                      </p>
                      <p
                        className="text-(--sf-text-secondary)"
                        data-testid="scenario-knowledge-publication"
                      >
                        {t('seed.scenario.knowledge.published')}
                      </p>
                    </>
                  ) : (
                    // Turned off, or closed to the user alone: each its own way out.
                    <p
                      className="text-status-warning"
                      data-testid={`scenario-knowledge-${
                        preparation.knowledge.why === 'notCreateable' ? 'not-createable' : 'absent'
                      }`}
                    >
                      {t(
                        preparation.knowledge.why === 'notCreateable'
                          ? 'seed.scenario.knowledge.notCreateable'
                          : 'seed.scenario.knowledge.absent',
                      )}
                    </p>
                  )}
                  <p className="text-(--sf-text-secondary)">{t('seed.scenario.confirm.gates')}</p>
                  <p className="text-(--sf-text-secondary)">
                    {t('seed.scenario.knowledge.notRewound')}
                  </p>
                  <p className="text-(--sf-text-secondary)">{t('seed.scenario.confirm.notInV1')}</p>
                </div>
              )}
              {scenario.orgId && preparation && (
                <SeedAutomationNotice
                  automation={automation}
                  orgName={runOrgName}
                  records={records}
                  mute={{ checked: scenario.muteAutomation, onChange: scenario.setMuteAutomation }}
                  countsFrom="scenario"
                />
              )}
              {/* The org's rules that may refuse the emails and numbers it writes. */}
              {scenario.orgId && preparation && (
                <SeedContactPointRulesNotice
                  automation={automation}
                  orgName={runOrgName}
                  written={preparation.objects.map(({ objectApiName, fields = [] }) => ({
                    objectApiName,
                    fields,
                  }))}
                  muted={scenario.muteAutomation}
                />
              )}
              {/* The run's question says its cost, before anything is taken. */}
              {scenario.orgId && preparation && (
                <CheckpointFirstOption
                  checked={scenario.checkpointFirst}
                  onChange={scenario.setCheckpointFirst}
                  orgId={scenario.orgId}
                  costSaid="question"
                  testId="scenario-checkpoint-first"
                />
              )}
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={scenario.backToReview}
                  data-testid="btn-scenario-confirm-back"
                >
                  {t('common.back')}
                </Button>
                <Button
                  size="sm"
                  disabled={!scenario.orgId || !preparation || scenario.preparing || refused}
                  onClick={scenario.execute}
                  data-testid="btn-scenario-start"
                >
                  {t('seed.scenario.confirm.start')}
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      )}

      {phase === 'executing' && (
        <div
          ref={showsPhase}
          tabIndex={-1}
          role="group"
          aria-label={t('seed.running')}
          className="flex flex-col gap-(--sf-space-3)"
          data-testid="scenario-executing"
        >
          <Step7Execute
            isRunning={scenario.isRunning}
            objectProgress={scenario.objectProgress}
            overallPercent={scenario.overallPercent}
            elapsedMs={scenario.elapsedMs}
          />
          {scenario.isRunning && scenario.operationId && (
            <div>
              <Button
                variant="danger"
                size="sm"
                onClick={() => setConfirmCancel(true)}
                data-testid="btn-scenario-cancel"
              >
                {t('common.stopRun')}
              </Button>
            </div>
          )}
          {!scenario.isRunning && (
            <>
              {/* What became of the checkpoint a stopped run took first. */}
              <RewindBeforeRun
                checkpoint={scenario.stoppedCheckpoint}
                orgId={scenario.orgId}
                beside="run"
                compact
                testId="scenario-error-checkpoint"
              />
              {/* What a run an error ended had created by then, and its deletion. */}
              {scenario.stoppedRunId !== undefined && (
                <SeedRunRemoval runId={scenario.stoppedRunId} />
              )}
              <div className="flex gap-2">
                {/* Back to what the refusal says to change, its boxes as they were. */}
                {scenario.canSetUpAgain && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={scenario.toConfirm}
                    data-testid="btn-scenario-back-to-confirm"
                  >
                    {t('common.back')}
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onClose}
                  data-testid="btn-scenario-back-after-error"
                >
                  {t('seed.quickSeed.backToGallery')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {phase === 'results' && result && (
        <div className="flex flex-col gap-(--sf-space-3)" data-testid="scenario-results">
          <ProgressAnnouncer message={outcomeSpoken} immediate testId="scenario-result-status" />
          <div
            ref={showsPhase}
            tabIndex={-1}
            role="group"
            aria-label={t('seed.results.title')}
            className="flex items-center gap-3 text-xs"
            data-testid="scenario-result-summary"
          >
            {result.cancelled ? (
              <Badge variant="default">
                {t(
                  result.stoppedByFile !== undefined
                    ? 'home.opStatus.stopped'
                    : 'home.opStatus.cancelled',
                )}
              </Badge>
            ) : (
              <Badge variant={STATUS_VARIANT[result.status]}>
                {result.status === 'success'
                  ? t('seed.complete')
                  : result.status === 'partial'
                    ? t('seed.partial')
                    : t('seed.failed')}
              </Badge>
            )}
            <span className="text-(--sf-text-primary)">
              {withColon(t('seed.recordsCreated'))}{' '}
              <strong>
                {formatNumber(result.totalRecordsCreated)}
                {/* Of all it was to create, for one a stop cut: alone, it read as the whole run. */}
                {result.notSent && `/${formatNumber(planned)}`}
              </strong>
            </span>
            {result.totalRecordsFailed > 0 && (
              <span className="text-status-error">
                {withColon(t('seed.recordsFailed'))}{' '}
                <strong>{formatNumber(result.totalRecordsFailed)}</strong>
              </span>
            )}
          </div>

          {/* What the removal below, or History's, took of it since. */}
          <RunDeletedLine runId={result.operationId} testId="scenario-result-deleted" />

          <SeedStoppedByFile result={result} testId="scenario-result-stopped-by-file" />
          <SeedLeftToWrite result={result} testId="scenario-result-left" />

          {/* What the run muted of the org's automation, when its box was ticked. */}
          <MutedAutomationResult
            muted={result.mutedAutomation}
            org={runOrgName}
            testId="scenario-result-muted"
          />

          {seedObjectsOf(result.objectResults, result.notSent).map(
            ({ result: object, notSent }) => {
              const refusals = refusalsOf(object, result.stoppedByFile);
              return (
                <Card key={object.objectApiName}>
                  <CardHeader
                    title={object.objectApiName}
                    action={<SeedObjectBadge result={object} notSent={notSent} />}
                  />
                  {(refusals.length > 0 || object.writtenByThePlatform || hasNotes(object)) && (
                    <CardBody>
                      {/* The contact roles linked to the one the platform wrote
                      with their opportunity, which the badge alone said. */}
                      <SeedWrittenByThePlatformLine
                        result={object}
                        testId={`scenario-result-written-by-the-platform-${object.objectApiName}`}
                      />
                      <SeedObjectNotes
                        result={object}
                        testId={`scenario-result-notes-${object.objectApiName}`}
                      />
                      {refusals.length > 0 && (
                        <RecordErrorGroups
                          objectApiName={object.objectApiName}
                          errors={refusals}
                          skips={object.skipped}
                          recordsFailed={object.recordsFailed}
                          module="seed"
                          testIdPrefix="scenario-result"
                        />
                      )}
                    </CardBody>
                  )}
                </Card>
              );
            },
          )}

          <ScenarioKnowledgeResult
            knowledge={result.knowledge}
            articles={result.objectResults.find((object) => object.objectApiName === ARTICLES)}
          />

          {/* Nothing to read back, nor to ask the org about, of a run deleted since. */}
          {result.totalRecordsCreated > 0 && !deleted && (
            <SeedVerifyPart runId={result.operationId} testId="scenario-result-verify" />
          )}
          {/* What the org's automation did because of it, once asked. */}
          {result.totalRecordsCreated > 0 && !deleted && (
            <RunReactionPart
              module="seed"
              runId={result.operationId}
              testId="scenario-result-reaction"
            />
          )}
          {result.totalRecordsCreated > 0 && <SeedRunRemoval runId={result.operationId} />}
          {/* Under the removal, which takes back what the run wrote alone. */}
          <RewindBeforeRun
            checkpoint={result.checkpoint}
            orgId={scenario.orgId}
            beside="run"
            muted={result.mutedAutomation !== undefined}
            testId="scenario-result-checkpoint"
          />

          {runInfo && (
            <Card data-testid="scenario-results-tests">
              <CardBody>
                {!deleted && (
                  <p
                    className="mb-2 text-xs text-(--sf-text-secondary)"
                    data-testid="scenario-results-open-cases"
                  >
                    {t('seed.scenario.results.openCases', {
                      written: runInfo.openCasesWritten,
                      total: runInfo.openCases,
                    })}
                  </p>
                )}
                {runInfo.companion.kind === 'kept' ? (
                  <ScenarioTestFile
                    runId={result.operationId}
                    orgId={scenario.orgId}
                    packId={runInfo.packId}
                    topics={scenario.pack.topics.map((topic) => ({
                      key: topic.key,
                      label: topic.label,
                    }))}
                    stale={deleted}
                    partlyDeleted={deletion !== undefined && !deleted}
                  />
                ) : (
                  <p className="text-xs text-status-warning" data-testid="scenario-results-no-file">
                    {runInfo.companion.kind === 'none'
                      ? t('seed.scenario.results.noCase')
                      : t('seed.scenario.results.companionFailed', {
                          message: noteText(notKept ?? ''),
                        })}
                  </p>
                )}
              </CardBody>
            </Card>
          )}

          <div className="flex flex-wrap gap-2 pt-2" data-testid="scenario-result-actions">
            {!deleted && <SeedOpenRecord result={result} orgName={runOrgName} />}
            <Button
              variant="secondary"
              size="sm"
              onClick={onClose}
              data-testid="btn-scenario-back-to-gallery"
            >
              {t('seed.quickSeed.backToGallery')}
            </Button>
          </div>

          <TakeCheckpointNow
            orgId={scenario.orgId}
            wrote={result.totalRecordsCreated > 0 && !deleted}
            testId="scenario-checkpoint-now"
          />
        </div>
      )}

      <DangerConfirm
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => {
          setConfirmCancel(false);
          scenario.cancel();
        }}
        title={t('common.stopRun')}
        description={t('seed.cancelRunConfirm')}
        confirmLabel={t('common.stopRun')}
        dismissLabel={t('common.keepRunning')}
      />
    </div>
  );
};
