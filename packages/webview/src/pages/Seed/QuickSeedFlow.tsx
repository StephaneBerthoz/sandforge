import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import type { SalesforceOrg } from '@sandforge/shared';
import { Select } from '../../components/ui/Select';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { RunOutcome, runDrawnAsFailed, runOutcomeOf } from '../../components/ui/RunOutcome';
import { CheckpointFirstOption } from '../../components/ui/CheckpointFirstOption';
import { DangerConfirm } from '../../components/ui/DangerConfirm';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Input } from '../../components/ui/Input';
import { ProgressAnnouncer } from '../../components/ui/ProgressBar';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RunDeletedLine } from '../../components/ui/RunDeletedLine';
import { RunReactionPart } from '../../components/ui/RunReactionPart';
import { useFocusOnChange } from '../../hooks/useFocusOnChange';
import { useWorkFocus } from '../../hooks/useOutcomeFocus';
import { useRunDeletion } from '../../stores/useRunDeletionStore';
import { orgOptionLabel } from '../../utils/orgFormatters';
import { Step7Execute } from './Step7_Execute';
import { SeedRunRemoval } from './SeedRunRemoval';
import { SeedVerifyPart } from './SeedVerifyPart';
import { recordToOpen, SeedOpenRecord } from './SeedOpenRecord';
import { SeedObjectsTable, SeedRefusals, seedOutcomeSentence, seedPlannedOf } from './SeedOutcome';
import { seedEndSpoken } from './seedEndSpoken';
import { refusalsOf, SeedLeftToWrite, SeedStoppedByFile } from './SeedRunStop';
import { TakeCheckpointNow } from '../../components/ui/TakeCheckpointNow';
import { SeedAutomationNotice } from './SeedAutomationNotice';
import { SeedContactPointRulesNotice } from './SeedContactPointRulesNotice';
import { writtenBy } from './contactPointRules';
import { SeedLocalePicker } from './SeedLocalePicker';
import { TemplateContactPointsOption } from './TemplateContactPointsOption';
import { refusedForEmails, useSeedAutomation } from './useSeedAutomation';
import type { QuickSeedState } from './useQuickSeed';
import { entriesAtCounts, rowsOfEntries, typedCount } from './templateCounts';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { SeedFitProposalCard, SeedFitResultLine } from './SeedFitProposal';
import { ReportRunLink, ReviewOnceLine } from '../../components/ui/runReportParts';
import { reportedObjectsOf } from '../../utils/issueUrl';
import { orgDisplayName, seedEntriesByObject, seedObjectRecords } from '@sandforge/shared';
import { formatNumber, formatSeconds } from '../../utils/formatters';
import { cn } from '../../theme';
import { withColon } from '../../i18n/typography';

/** Props for the QuickSeedFlow component. */
export interface QuickSeedFlowProps {
  /** Quick Seed state and actions. */
  quickSeed: QuickSeedState;
  /** Available orgs to select from. */
  orgs: SalesforceOrg[];
  /**
   * What the confirmation's way back to the gallery says: Back, or Other
   * templates when a fill opened it and the gallery was never shown.
   */
  backLabel?: string;
}

/**
 * Renders the Quick Seed flow based on current phase: one confirmation of the
 * template picked — its record counts and the org, preselected, and a single
 * Start — then the run, which can be stopped, and its results.
 *
 * The counts used to be set in a dialog whose "Start Seeding" started
 * nothing, before a second step that asked for the org and had its own
 * "Start Seeding": two buttons of one name, of which the first was not one.
 */
export const QuickSeedFlow: React.FC<QuickSeedFlowProps> = ({ quickSeed, orgs, backLabel }) => {
  const { t } = useTranslation();
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);

  const template = quickSeed.selectedTemplate;
  const templateName = template
    ? template.name.startsWith('seed.')
      ? t(template.name)
      : template.name
    : '';
  const countOf = (objectApiName: string, recordCount: number): number =>
    quickSeed.customizedCounts[objectApiName] ?? recordCount;
  // What the run writes: an object set to 0 is left out, with what needs it.
  const entries = template ? entriesAtCounts(template, quickSeed.customizedCounts) : [];
  // Counted by object, as its results are: one given twice is one line, its entries together.
  const written = seedObjectRecords(entries);
  const templateObjects = template ? seedObjectRecords(template.objects) : [];
  const templateEntries = seedEntriesByObject(template?.objects ?? []);
  const totalRecords = written.reduce((sum, obj) => sum + obj.recordCount, 0);
  const runOrg = orgs.find((org) => org.id === quickSeed.selectedOrgId);
  const runOrgName = runOrg ? orgDisplayName(runOrg) : '';
  // What the org runs as the records are created, read once per org and
  // template: a count changed is counted from the same read.
  const automation = useSeedAutomation(
    quickSeed.phase === 'confirm' ? quickSeed.selectedOrgId : '',
    templateObjects.map((obj) => obj.objectApiName),
  );
  const records = Object.fromEntries(written.map((obj) => [obj.objectApiName, obj.recordCount]));
  const refused = refusedForEmails(automation, records, quickSeed.muteAutomation);
  // The email and phone fields by the types of the org: a name does not tell each.
  const contactPointFields = automation.preview?.contactPointFields;

  /*
   * The counts are one line, each object's inputs behind Change the counts:
   * seven inputs labelled with API names put Start under the fold of a first
   * fill. They open by themselves when they are what to look at: counts other
   * than the template's (a fit's, or typed), none left to write, or back from
   * a run that was refused or ended.
   */
  const countsId = useId();
  const [countsOpen, setCountsOpen] = useState(false);
  const countsChanged = templateObjects.some(
    (obj) => countOf(obj.objectApiName, obj.recordCount) !== obj.recordCount,
  );
  const phaseBefore = useRef(quickSeed.phase);
  const backFromRun = phaseBefore.current !== 'confirm' && quickSeed.phase === 'confirm';
  useEffect(() => {
    phaseBefore.current = quickSeed.phase;
  }, [quickSeed.phase]);
  const countsWanted =
    quickSeed.phase === 'confirm' && (countsChanged || written.length === 0 || backFromRun);
  useEffect(() => {
    if (countsWanted) setCountsOpen(true);
  }, [countsWanted]);

  /*
   * Each phase is drawn in place of the last, and the button that moved on —
   * Use This, Start, Seed again, the Cancel's confirmation — goes with it:
   * the keyboard is handed to what the new phase shows, its card's title, the
   * run, then its results. Opened from the gallery, the flow takes it at once.
   */
  const flowRef = useRef<HTMLDivElement>(null);
  const phaseTarget = useRef<HTMLElement | null>(null);
  const showsPhase = useCallback((element: HTMLElement | null) => {
    phaseTarget.current = element;
  }, []);
  useFocusOnChange(phaseTarget, quickSeed.phase, { scope: flowRef, onMount: true });
  // A run asked for again from its refusal, the phase the same: it goes back to the run.
  useWorkFocus(quickSeed.isRunning ? 'running' : null, phaseTarget);

  const result = quickSeed.executionResult;
  /** Whether a removal left nothing of the run on screen. */
  const deleted = useRunDeletion(result?.operationId)?.whole === true;
  /** The records the run set out to create, which the page and the announcer both say. */
  const planned = result ? seedPlannedOf(written, result) : 0;
  /*
   * The run's end, said from the results: the execution screen's announcer
   * unmounts in the pass that draws them, and its last word was a percentage.
   */
  const outcomeSpoken = result ? seedEndSpoken(t, result, planned, runOrgName) : '';

  return (
    <div ref={flowRef} className="flex flex-col gap-(--sf-space-3)" data-testid="quick-seed-flow">
      {quickSeed.error && (
        <ErrorBanner
          message={quickSeed.error}
          code={null}
          module="seed"
          report={{ module: 'Seed', outcome: 'failed', orgType: runOrg?.orgType }}
          onDismiss={() => quickSeed.setError(null)}
          data-testid="quick-seed-error"
        />
      )}

      {/* ----- CONFIRM PHASE: counts, org, Start ----- */}
      {quickSeed.phase === 'confirm' && template && (
        <Card data-testid="quick-seed-confirm">
          <CardHeader
            titleRef={showsPhase}
            title={t('seed.quickSeed.templateSelected', { name: templateName })}
            action={
              <Badge variant="default">{t('seed.gallery.records', { count: totalRecords })}</Badge>
            }
          />
          <CardBody>
            <div className="flex flex-col gap-3">
              {/* The org first: the counts are what it has room for, and
                  what the notices under them read in it. */}
              <Select
                label={t('seed.quickSeed.selectOrg')}
                options={orgs.map((org) => ({
                  value: org.id,
                  label: orgOptionLabel(org, t),
                }))}
                value={quickSeed.selectedOrgId}
                onChange={(e) => quickSeed.selectOrg(e.target.value)}
                placeholder={t('seed.quickSeed.selectOrg')}
                data-testid="quick-seed-org-selector"
              />

              <div className="flex flex-col gap-1" data-testid="quick-seed-counts">
                <p
                  className="text-xs text-(--sf-text-primary)"
                  data-testid="quick-seed-counts-line"
                >
                  <span className="font-medium">{t('common.recordCountLabel')}</span>{' '}
                  <span className="text-(--sf-text-secondary)">
                    {written
                      .map((obj) => `${obj.objectApiName} ${formatNumber(obj.recordCount)}`)
                      .join(' · ')}
                  </span>
                </p>
                <button
                  type="button"
                  className="flex items-center gap-1 self-start text-xs text-(--sf-text-link) hover:underline"
                  aria-expanded={countsOpen}
                  aria-controls={countsId}
                  onClick={() => setCountsOpen((was) => !was)}
                  data-testid="quick-seed-counts-toggle"
                >
                  {t('seed.quickSeed.changeCounts')}
                  <ChevronDown
                    size={12}
                    aria-hidden="true"
                    className={cn('transition-transform', countsOpen && 'rotate-180')}
                  />
                </button>
                {/* Hidden rather than left out: aria-controls names it, and
                    the counts typed are kept while it is closed. */}
                <div id={countsId} className="flex flex-col gap-1" hidden={!countsOpen}>
                  {templateObjects.map((obj) => {
                    const rows = rowsOfEntries(templateEntries.get(obj.objectApiName) ?? []);
                    return (
                      <div key={obj.objectApiName} className="flex items-center gap-3 text-xs">
                        <span className="w-40 truncate text-(--sf-text-primary)">
                          {obj.objectApiName}
                        </span>
                        <Input
                          type="number"
                          min={0}
                          max={rows}
                          value={countOf(obj.objectApiName, obj.recordCount)}
                          onChange={(e) =>
                            quickSeed.setCount(obj.objectApiName, typedCount(e.target.value))
                          }
                          className="w-24"
                          aria-label={t('a11y.recordCountFor', { object: obj.objectApiName })}
                          data-testid={`quick-seed-count-${obj.objectApiName}`}
                        />
                        {rows !== undefined && (
                          <span
                            className="text-(--sf-text-secondary)"
                            data-testid={`quick-seed-rows-${obj.objectApiName}`}
                          >
                            {t('seed.quickSeed.countIsRows')}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <SeedLocalePicker
                value={quickSeed.locale}
                onChange={quickSeed.setLocale}
                testId="quick-seed-locale"
              />

              {quickSeed.selectedOrgId && written.length > 0 && (
                <SeedAutomationNotice
                  automation={automation}
                  orgName={runOrgName}
                  records={records}
                  mute={{
                    checked: quickSeed.muteAutomation,
                    onChange: quickSeed.setMuteAutomation,
                  }}
                />
              )}

              {/* The org's rules that may refuse the emails and numbers it writes. */}
              <SeedContactPointRulesNotice
                automation={automation}
                orgName={runOrgName}
                written={writtenBy(entries, quickSeed.keepContactPoints, contactPointFields)}
                muted={quickSeed.muteAutomation}
              />

              {/* The addresses and numbers the template sets itself, and the
                  choice to keep them: the run replaced them unsaid. */}
              <TemplateContactPointsOption
                objects={entries}
                {...(contactPointFields ? { described: contactPointFields } : {})}
                replacedBefore={quickSeed.contactPointsReplaced}
                checked={quickSeed.keepContactPoints}
                onChange={quickSeed.setKeepContactPoints}
                testId="quick-seed-keep-contact-points"
              />

              {/* The run's question says its cost, before anything is taken. */}
              {quickSeed.selectedOrgId && written.length > 0 && (
                <CheckpointFirstOption
                  checked={quickSeed.checkpointFirst}
                  onChange={quickSeed.setCheckpointFirst}
                  orgId={quickSeed.selectedOrgId}
                  costSaid="question"
                  testId="quick-seed-checkpoint-first"
                />
              )}

              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={quickSeed.reset}
                  data-testid="btn-quick-seed-back"
                >
                  {backLabel ?? t('common.back')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!quickSeed.selectedOrgId || written.length === 0 || refused}
                  onClick={quickSeed.execute}
                  data-testid="btn-quick-seed-start"
                >
                  {t('seed.quickSeed.startSeeding')}
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      )}

      {/* ----- EXECUTING PHASE ----- */}
      {quickSeed.phase === 'executing' && (
        <div
          ref={showsPhase}
          tabIndex={-1}
          role="group"
          aria-label={t('seed.running')}
          className="flex flex-col gap-(--sf-space-3)"
          data-testid="quick-seed-executing"
        >
          <Step7Execute
            isRunning={quickSeed.isRunning}
            objectProgress={quickSeed.objectProgress}
            overallPercent={quickSeed.overallPercent}
            elapsedMs={quickSeed.elapsedMs}
          />
          {/* Refused for what the org has left: the counts that fit, the one
              click that seeds them, and the way back to set them by hand. */}
          {!quickSeed.isRunning && quickSeed.fitProposal && (
            <SeedFitProposalCard
              proposal={quickSeed.fitProposal}
              org={runOrgName}
              onSeed={quickSeed.seedFitted}
              onChangeCounts={quickSeed.seedAgain}
              testId="quick-seed-fit"
            />
          )}
          {/* What became of the checkpoint a stopped run took first. */}
          {!quickSeed.isRunning && (
            <RewindBeforeRun
              checkpoint={quickSeed.stoppedCheckpoint}
              orgId={quickSeed.selectedOrgId}
              beside="run"
              compact
              testId="quick-seed-error-checkpoint"
            />
          )}
          {/* What a run an error ended had created by then, and its deletion. */}
          {!quickSeed.isRunning && quickSeed.stoppedRunId !== undefined && (
            <SeedRunRemoval runId={quickSeed.stoppedRunId} />
          )}
          {/* Stopped with no counts to offer: back to what the refusal says to
              change, Checkpoint first among it. The screen had no way out. */}
          {quickSeed.canSetUpAgain && !quickSeed.fitProposal && (
            <div>
              <Button
                variant="secondary"
                size="sm"
                onClick={quickSeed.backToConfirm}
                data-testid="btn-quick-seed-back-to-confirm"
              >
                {t('common.back')}
              </Button>
            </div>
          )}
          {/* Offered once the run has reported progress, i.e. is registered:
              the wizard's Cancel, which the one-click path did not have. */}
          {quickSeed.isRunning && quickSeed.operationId && (
            <div>
              <Button
                variant="danger"
                size="sm"
                onClick={() => setShowCancelConfirm(true)}
                data-testid="btn-quick-seed-cancel"
              >
                {t('common.stopRun')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* ----- RESULTS PHASE ----- */}
      {quickSeed.phase === 'results' && (
        <div className="flex flex-col gap-(--sf-space-3)" data-testid="quick-seed-results">
          <ProgressAnnouncer message={outcomeSpoken} immediate testId="quick-seed-result-status" />
          {result ? (
            <RunOutcome
              kind={runOutcomeOf({
                status: result.status,
                stopped: result.cancelled === true,
                simulation: false,
                written: result.totalRecordsCreated,
                shortfalls: 0,
              })}
              failed={runDrawnAsFailed({
                status: result.status,
                cancelled: result.cancelled === true,
                failedRecords: result.totalRecordsFailed,
              })}
              sentence={seedOutcomeSentence(t, {
                stopped: result.cancelled === true,
                created: result.totalRecordsCreated,
                failed: result.totalRecordsFailed,
                planned,
                unanswered: result.mayHaveWritten === true,
                org: runOrgName,
              })}
              headingRef={showsPhase}
              testId="quick-seed-result"
              lines={
                <>
                  {/* What the removal below, or History's, took of it since. */}
                  <RunDeletedLine runId={result.operationId} testId="quick-seed-result-deleted" />
                  <SeedStoppedByFile result={result} testId="quick-seed-result-stopped-by-file" />
                  <SeedLeftToWrite result={result} testId="quick-seed-result-left" />
                  {/* The counts the run set out with, when they came from a fit. */}
                  {quickSeed.fitApplied && (
                    <SeedFitResultLine
                      fitted={quickSeed.fitApplied}
                      org={runOrgName}
                      testId="quick-seed-result-fitted"
                    />
                  )}
                </>
              }
              refusals={
                (result.objectResults.some(
                  (obj) => refusalsOf(obj, result.stoppedByFile).length > 0,
                ) ||
                  (!result.cancelled && result.status !== 'success')) && (
                  <div className="flex flex-col gap-2">
                    <SeedRefusals
                      results={result.objectResults}
                      notSent={result.notSent}
                      stoppedByFile={result.stoppedByFile}
                    />
                    {/* A run that did not do all it set out to, reported in a
                        click with its counts and codes. */}
                    {!result.cancelled && result.status !== 'success' && (
                      <ReportRunLink
                        facts={{
                          module: 'Seed',
                          outcome: result.status === 'partial' ? 'partial' : 'failed',
                          orgType: runOrg?.orgType,
                          objects: reportedObjectsOf(result.objectResults),
                        }}
                        testId="quick-seed-result-report"
                      />
                    )}
                  </div>
                )
              }
              primary={
                /* The seeded data, in the org: the payoff, first. */
                !deleted &&
                recordToOpen(result) && (
                  <>
                    <SeedOpenRecord result={result} orgName={runOrgName} />
                    {/* A fill that worked, asked about once. */}
                    {!result.cancelled &&
                      result.status === 'success' &&
                      result.totalRecordsCreated > 0 && (
                        <ReviewOnceLine
                          runId={result.operationId}
                          report={{
                            module: 'Seed',
                            orgType: runOrg?.orgType,
                            objects: reportedObjectsOf(result.objectResults),
                          }}
                          testId="quick-seed-result-review"
                        />
                      )}
                  </>
                )
              }
              next={
                /* What to do with what the run wrote: read it back, keep the
                   org as it now is, or take the run back. A run that wrote
                   nothing and took no checkpoint has none. */
                (result.totalRecordsCreated > 0 || result.checkpoint !== undefined) && (
                  <section
                    aria-labelledby="quick-seed-next-steps-title"
                    className="flex flex-col gap-(--sf-space-2)"
                    data-testid="quick-seed-result-next"
                  >
                    <h3
                      id="quick-seed-next-steps-title"
                      className="text-xs font-semibold text-(--sf-text-primary)"
                    >
                      {t('common.runOutcome.nextSteps')}
                    </h3>
                    {result.totalRecordsCreated > 0 && !deleted && (
                      <SeedVerifyPart
                        runId={result.operationId}
                        testId="quick-seed-result-verify"
                      />
                    )}
                    {/* What the org's automation did because of it, once asked. */}
                    {result.totalRecordsCreated > 0 && !deleted && (
                      <RunReactionPart
                        module="seed"
                        runId={result.operationId}
                        testId="quick-seed-result-reaction"
                      />
                    )}
                    {/* The org as the template filled it, kept before the testers start. */}
                    <TakeCheckpointNow
                      orgId={quickSeed.selectedOrgId}
                      wrote={result.totalRecordsCreated > 0 && !deleted}
                      testId="quick-seed-checkpoint-now"
                    />
                    {result.totalRecordsCreated > 0 && (
                      <SeedRunRemoval runId={result.operationId} />
                    )}
                    {/* Under the removal, which takes back what the run wrote alone. */}
                    <RewindBeforeRun
                      checkpoint={result.checkpoint}
                      orgId={quickSeed.selectedOrgId}
                      beside="run"
                      muted={result.mutedAutomation !== undefined}
                      testId="quick-seed-result-checkpoint"
                    />
                  </section>
                )
              }
            >
              <SeedObjectsTable
                results={result.objectResults}
                notSent={result.notSent}
                testIds={{
                  table: 'quick-seed-result-objects',
                  notes: (objectApiName) => `quick-seed-result-notes-${objectApiName}`,
                  writtenByThePlatform: (objectApiName) =>
                    `quick-seed-result-written-by-the-platform-${objectApiName}`,
                }}
              />

              {/* What the run muted of the org's automation, when its box was ticked. */}
              <MutedAutomationResult
                muted={result.mutedAutomation}
                org={runOrgName}
                testId="quick-seed-result-muted"
              />

              <div
                className="flex flex-wrap items-center gap-3 text-xs text-(--sf-text-secondary)"
                data-testid="quick-seed-result-summary"
              >
                <span>
                  {withColon(t('seed.recordsCreated'))}{' '}
                  <strong className="text-(--sf-text-primary)">
                    {formatNumber(result.totalRecordsCreated)}
                  </strong>
                </span>
                {result.totalRecordsFailed > 0 && (
                  <span>
                    {withColon(t('seed.recordsFailed'))}{' '}
                    <strong className="text-(--sf-text-primary)">
                      {formatNumber(result.totalRecordsFailed)}
                    </strong>
                  </span>
                )}
                <span>
                  {withColon(t('seed.executionTime'))} {formatSeconds(result.duration)}
                </span>
              </div>

              <div className="flex flex-wrap gap-2" data-testid="quick-seed-result-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={quickSeed.reset}
                  data-testid="btn-back-to-gallery"
                >
                  {t('seed.quickSeed.backToGallery')}
                </Button>
                {/* Back to the confirmation, as the wizard's goes back to its
                    first step: it wrote the template again at once. */}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={quickSeed.seedAgain}
                  data-testid="btn-seed-again-quick"
                >
                  {t('seed.seedAgain')}
                </Button>
              </div>
            </RunOutcome>
          ) : (
            <div className="text-center py-8 text-xs text-(--sf-text-secondary)">
              {t('common.noData')}
            </div>
          )}
        </div>
      )}

      <DangerConfirm
        open={showCancelConfirm}
        onClose={() => setShowCancelConfirm(false)}
        onConfirm={() => {
          setShowCancelConfirm(false);
          quickSeed.cancel();
        }}
        title={t('common.stopRun')}
        description={t('seed.cancelRunConfirm')}
        // Stopping writes nothing: a question, not a word to type.
        confirmLabel={t('common.stopRun')}
        dismissLabel={t('common.keepRunning')}
      />
    </div>
  );
};
