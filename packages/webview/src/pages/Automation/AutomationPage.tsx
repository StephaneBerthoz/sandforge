import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { OrgCheckpoint, PipelineDefinition } from '@sandforge/shared';
import { useTranslation } from 'react-i18next';
import { useHoldsPage } from '../../bridge/backToOwnPage';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { m } from 'framer-motion';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { PageTabs } from '../../components/ui/PageTabs';
import type { PageTab } from '../../components/ui/PageTabs';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Icon } from '../../components/ui/Icon';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Skeleton } from '../../components/ui/Skeleton';
import { BentoTile } from '../../components/ui/BentoGrid';
import { Badge } from '../../components/ui/Badge';
import { fadeIn } from '../../motion/presets';
import { PipelineCanvas } from './PipelineCanvas';
import { StepPalette } from './StepPalette';
import { StepConfigPanel } from './StepConfigPanel';
import { PipelineExecutionView } from './PipelineExecutionView';
import { TriggerConfigPanel } from './TriggerConfigPanel';
import { PipelineHistoryView } from './PipelineHistoryView';
import {
  ExportPipelineDialog,
  PipelineQuestion,
  RewindStepConfirm,
  RunConfirm,
  SchedulerCalendar,
} from './automationParts';
import { draftSuggestionText, useAutomationPageData } from './useAutomationPageData';
import { blockedSteps, templateBlockers, typeBlocker } from './stepRunnability';
import { isNewStepName, stepTypeLabel } from './stepTypeLabel';
import { templateCategoryWords } from './pipelineTemplateWords';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';
import { PipelineHeader } from './PipelineHeader';
import { PipelineKpis } from './PipelineKpis';
import { formatTriggerTime } from './TriggerConfigPanel';
import { withColon } from '../../i18n/typography';

/** Main Automation page — wired to extension via bridge hooks. */
export const AutomationPage: React.FC = () => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const orgIds = useMemo(() => new Set(orgs.map((org) => org.id)), [orgs]);
  const blockedNoticeId = useId();
  const savedListId = useId();
  const savedListHeadingId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  /**
   * The pipeline Open… showed the saved list for, by id: the list closes by
   * itself once another pipeline takes the canvas.
   */
  const [listOpenFor, setListOpenFor] = useState<string | null>(null);
  /** The saved pipeline whose Delete waits for an answer to its question. */
  const [askingDelete, setAskingDelete] = useState<PipelineDefinition | null>(null);
  /** The Rewind step whose preview is open, its confirmation typed below it, and its checkpoint. */
  const [confirming, setConfirming] = useState<{
    stepId: string;
    checkpoint: OrgCheckpoint;
  } | null>(null);
  /** The saved pipeline Export… is open for. */
  const [exporting, setExporting] = useState<PipelineDefinition | null>(null);
  /**
   * The template another page asked the page to open on, by its id: Back
   * into service's "Automate after each refresh…" names Sandbox Refresh
   * Post-Processing. Marked on its card until the page closes.
   */
  const [askedTemplateId, setAskedTemplateId] = useState<string | undefined>(undefined);
  const templatesId = useId();

  // Templates second: the empty canvas offers them, and the one a refresh
  // calls for sat on the fifth tab. Start holds what was two tabs, Triggers
  // and Scheduler: what starts this pipeline, then every run planned. The
  // ids stay, as every page's tab ids do.
  const AUTOMATION_TABS: PageTab[] = [
    { id: 'canvas', label: t('automation.steps'), icon: 'project' },
    { id: 'marketplace', label: t('automation.marketplace'), icon: 'package' },
    { id: 'triggers', label: t('automation.triggers'), icon: 'zap' },
    { id: 'history', label: t('automation.history'), icon: 'history' },
  ];

  const {
    pipeline,
    error,
    clearError,
    isRunning,
    pipelinesLoading,
    savedPipelines,
    syncConfigs,
    seedTemplates,
    maskingTemplates,
    rewindSteps,
    savedSteps,
    handleConfirmRewind,
    handleRevokeRewind,
    rewindGrantAnswer,
    rewindGrantPending,
    stepAround,
    declaredVariables,
    triggerStatuses,
    savedTriggers,
    sandboxes,
    pipelineSchedules,
    historyEntries,
    executionData,
    dryRunning,
    dryRunResult,
    dismissDryRun,
    handleDryRunPipeline,
    exportable,
    savedPipeline,
    outsideStale,
    historyOutside,
    handleHandedOver,
    handleResumeSchedule,
    resumedFrom,
    savingPipeline,
    marketplaceLoading,
    marketplaceError,
    marketplaceTemplates,
    pipelineGen,
    draftSuggestions,
    stepCount,
    runBlockers,
    activeTab,
    setActiveTab,
    selectedStepId,
    setSelectedStepId,
    showGenPrompt,
    setShowGenPrompt,
    genDescription,
    setGenDescription,
    handleCreatePipeline,
    unsavedChanges,
    pendingSwitch,
    handleConfirmDiscard,
    handleKeepEditing,
    handleRenamePipeline,
    handleDeletePipeline,
    deletingPipelineId,
    handleRunPipeline,
    runQuestion,
    handleRunConfirmed,
    closeRunQuestion,
    handleCancelRun,
    handleAnswerApproval,
    handleSavePipeline,
    handleLoadPipeline,
    handleInstallTemplate,
    handleAddStep,
    handleRemoveStep,
    handleUpdateStep,
    handleAddTrigger,
    handleRemoveTrigger,
    handleToggleTrigger,
    handleUpdateTriggerConfig,
    handleGeneratePipeline,
    handleGenSubmit,
  } = useAutomationPageData();

  // A pipeline built with buttons alone is an edit like any other.
  useHoldsPage(unsavedChanges);

  // The step confirmed is the one saved: its preview closes once the
  // extension kept the confirmation, and with the step or its org gone.
  const confirmingStep = confirming
    ? savedSteps?.find((saved) => saved.id === confirming.stepId)
    : undefined;
  const confirmingOrg = confirmingStep
    ? orgs.find((org) => org.id === confirmingStep.config['orgId'])
    : undefined;
  // The configuration of the step picked on the canvas comes above the list
  // under Add a step, and into view: below the list and a note of ninety words it
  // started under the fold, and a click on a step seemed to do nothing.
  const selectedStep = pipeline?.steps.find((s) => s.id === selectedStepId);
  const generateButton = useRef<HTMLButtonElement>(null);
  const stepConfigRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedStepId === '') return;
    stepConfigRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedStepId]);
  useEffect(() => {
    if (
      rewindGrantAnswer?.granted &&
      confirming &&
      rewindGrantAnswer.stepId === confirming.stepId
    ) {
      setConfirming(null);
    }
  }, [rewindGrantAnswer, confirming]);

  // Once another pipeline takes the canvas, the keyboard goes to its name,
  // where the Open… list or the button that opened it was, and is gone: it
  // was left on the page itself. Not as the page opens, and not when
  // something else holds it.
  const shownPipelineId = useRef(pipeline?.id);
  useEffect(() => {
    if (shownPipelineId.current === pipeline?.id) return;
    shownPipelineId.current = pipeline?.id;
    const active = document.activeElement;
    if (pipeline && (active === null || active === document.body)) nameRef.current?.focus();
  }, [pipeline]);

  const navigate = useAppStore((s) => s.navigate);
  const navigationIntent = useAppStore((s) => s.navigationIntent);
  const clearNavigationIntent = useAppStore((s) => s.clearNavigationIntent);

  // Read once: a later visit opens as the page left it.
  useEffect(() => {
    if (navigationIntent?.route !== 'automation') return;
    if (navigationIntent.automationTemplateId) {
      setAskedTemplateId(navigationIntent.automationTemplateId);
      setActiveTab('marketplace');
    }
    clearNavigationIntent();
  }, [navigationIntent, clearNavigationIntent, setActiveTab]);

  // The template asked for, in view with its Install button under the
  // keyboard, once the list holds it: nothing is installed until that click,
  // which asks first when the canvas holds unsaved changes.
  const askedCardRef = useRef<HTMLDivElement>(null);
  const askedInstallRef = useRef<HTMLButtonElement>(null);
  const askShown = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (askedTemplateId === undefined || askShown.current === askedTemplateId) return;
    if (activeTab !== 'marketplace' || !askedInstallRef.current) return;
    askShown.current = askedTemplateId;
    askedCardRef.current?.scrollIntoView?.({ block: 'nearest' });
    askedInstallRef.current.focus();
  }, [askedTemplateId, activeTab, marketplaceTemplates]);

  if (orgs.length === 0) {
    return (
      <EmptyState
        module="automation"
        title={t('nav.automation')}
        description={t('moduleSummary.automation')}
        actionLabel={t('emptyState.connectOrg')}
        onAction={() => navigate('orgs')}
      />
    );
  }

  const palette = <StepPalette key="palette" onAddStep={handleAddStep} />;
  const stepConfig = (
    <div key="config" ref={stepConfigRef} className="scroll-mt-4">
      <StepConfigPanel
        step={selectedStep}
        onUpdate={handleUpdateStep}
        syncConfigs={syncConfigs}
        seedTemplates={seedTemplates}
        maskingTemplates={maskingTemplates}
        rewind={{
          ...(rewindSteps ? { steps: rewindSteps } : {}),
          ...(savedSteps ? { savedSteps } : {}),
          blocker: runBlockers.find((blocked) => blocked.stepId === selectedStepId)?.blocker,
          onPreview: (stepId, checkpoint) => setConfirming({ stepId, checkpoint }),
          onRevoke: handleRevokeRewind,
          answer: rewindGrantAnswer,
        }}
      />
    </div>
  );

  // Not while a run lasts: its progress is drawn on the pipeline on the canvas.
  const listOpen = pipeline !== undefined && listOpenFor === pipeline.id && !isRunning;
  const showSavedList =
    !pipelinesLoading && (listOpen || (pipeline === undefined && savedPipelines.length > 0));
  /** What a question names a pipeline by: its name, or a new one's when it has none yet. */
  const nameOf = (p: PipelineDefinition): string => p.name.trim() || t('automation.newPipeline');

  return (
    <m.div
      className="flex flex-col gap-(--sf-space-4) p-(--sf-space-4)"
      data-testid="automation-page"
      variants={fadeIn}
      initial="hidden"
      animate="visible"
    >
      <PipelineHeader
        pipeline={pipeline}
        stepCount={stepCount}
        unsaved={unsavedChanges}
        saving={savingPipeline}
        running={isRunning}
        dryRunning={dryRunning}
        exportable={exportable}
        runBlocked={runBlockers.length > 0}
        blockedNoticeId={blockedNoticeId}
        listOpen={listOpen}
        listId={savedListId}
        nameRef={nameRef}
        onCreate={handleCreatePipeline}
        onToggleList={() => setListOpenFor(listOpen ? null : (pipeline?.id ?? null))}
        onRename={handleRenamePipeline}
        onSave={handleSavePipeline}
        onRun={handleRunPipeline}
        onDryRun={handleDryRunPipeline}
        onExport={() => setExporting(savedPipeline ?? null)}
      />
      <ModuleHowTo module="automation" />

      {/* Said from every tab: the file a launcher runs no longer holds what
          was saved since, and runs the pipeline as it was. */}
      {outsideStale && savedPipeline?.runsOutside && (
        <p
          role="note"
          className="rounded-lg border border-dashed border-subtle bg-surface-1 px-3 py-2 text-xs text-text-primary"
          data-testid="pipeline-outside-stale"
        >
          {t('automation.outside.stale', {
            time: formatTriggerTime(savedPipeline.runsOutside.since) ?? t('common.dateUnknown'),
            file: savedPipeline.runsOutside.file,
          })}
        </p>
      )}

      {error && (
        <ErrorBanner
          message={error}
          code={null}
          onDismiss={clearError}
          data-testid="automation-error"
        />
      )}

      {/* Outside the tabs, next to the Run button it disables: a pipeline
          installed from Templates or drafted by the AI lands here with
          steps the extension refuses, and the reader has to learn which, and
          why, whichever tab is open. */}
      {pipeline && runBlockers.length > 0 && (
        <div
          id={blockedNoticeId}
          role="note"
          className="flex flex-col gap-1 rounded-lg border border-dashed border-subtle bg-surface-1 px-3 py-2"
          data-testid="pipeline-blocked"
        >
          <p className="text-xs font-semibold text-text-primary">
            {t('automation.runnability.pipelineBlocked')}
          </p>
          <ul className="flex flex-col gap-0.5">
            {runBlockers.map((blocked) => (
              <li
                key={blocked.stepId}
                className="text-xs text-text-secondary"
                data-testid={`pipeline-blocked-${blocked.stepId}`}
              >
                <span className="font-medium text-text-primary">{blocked.stepName}</span>
                {!isNewStepName(blocked.stepName, blocked.stepType, t) &&
                  ` (${stepTypeLabel(blocked.stepType, t)})`}{' '}
                — {t(`automation.runnability.${blocked.blocker}`)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Beside the draft, what it leaves out and where that work runs — a
          sync asked for with a comparison, which only the Sync page runs: the
          generator said it, and the page showed nothing of it. */}
      {pipeline && draftSuggestions.length > 0 && (
        <div
          role="note"
          className="flex flex-col gap-1 rounded-lg border border-dashed border-subtle bg-surface-1 px-3 py-2"
          data-testid="pipeline-draft-suggestions"
        >
          <p className="text-xs font-semibold text-text-primary">
            {t('automation.draftSuggestions.title')}
          </p>
          <ul className="flex flex-col gap-0.5">
            {draftSuggestions.map((suggestion) => (
              <li key={JSON.stringify(suggestion)} className="text-xs text-text-secondary">
                {draftSuggestionText(t, suggestion)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Loading skeleton while pipelines query loads */}
      {pipelinesLoading && (
        <div className="flex gap-3" data-testid="automation-loading">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="flex-1">
              <Skeleton variant="rect" height="88px" />
            </div>
          ))}
        </div>
      )}

      {/* The saved pipelines: the chooser while no pipeline is open, and
          what Open… shows beside one. Each opens with its name and is
          deleted with its own button: one button for the whole row could
          hold no second action. */}
      {showSavedList && (
        <section
          id={savedListId}
          aria-labelledby={savedListHeadingId}
          className="flex flex-col gap-2"
          data-testid="saved-pipelines"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 id={savedListHeadingId} className="text-xs font-semibold text-text-primary">
              {t('automation.savedPipelines')}
            </h3>
            {listOpen && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setListOpenFor(null)}
                data-testid="saved-pipelines-close"
              >
                {t('common.close')}
              </Button>
            )}
          </div>
          {savedPipelines.length === 0 ? (
            <p className="text-xs text-text-secondary" data-testid="saved-pipelines-none">
              {t('automation.lifecycle.noneSaved')}
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-2">
              {savedPipelines.map((p) => {
                const current = p.id === pipeline?.id;
                const nameId = `${savedListId}-name-${p.id}`;
                return (
                  <li
                    key={p.id}
                    className={`flex items-center gap-2 rounded-lg border bg-surface-2 pr-2 transition-colors hover:border-active ${current ? 'border-active' : 'border-subtle'}`}
                  >
                    <button
                      type="button"
                      onClick={() => handleLoadPipeline(p)}
                      aria-current={current ? 'true' : undefined}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-3 py-2 text-left cursor-pointer"
                      data-testid={`saved-pipeline-${p.id}`}
                    >
                      <span id={nameId} className="truncate text-sm font-medium text-text-primary">
                        {p.name}
                      </span>
                      <Badge variant="default">v{p.version}</Badge>
                      <span className="text-xs text-text-secondary">
                        {t('automation.stepCount', { count: p.steps.length })}
                      </span>
                      {blockedSteps(p.steps, orgIds, {
                        syncConfigs,
                        ...(seedTemplates ? { seedTemplates } : {}),
                        ...(maskingTemplates ? { maskingTemplates } : {}),
                        ...(stepAround.tierOf ? { tierOf: stepAround.tierOf } : {}),
                        declared: new Set((p.variables ?? []).map((variable) => variable.name)),
                      }).length > 0 && (
                        <Badge variant="warning" data-testid={`saved-pipeline-blocked-${p.id}`}>
                          {t('automation.runnability.cannotRun')}
                        </Badge>
                      )}
                    </button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setAskingDelete(p)}
                      loading={deletingPipelineId === p.id}
                      aria-describedby={nameId}
                      data-testid={`saved-pipeline-delete-${p.id}`}
                    >
                      {t('common.delete')}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* The pipeline open, and only it: when it next starts, how its last
          run ended. */}
      {pipeline && (
        <PipelineKpis
          pipelineId={pipeline.id}
          statuses={triggerStatuses}
          triggers={savedTriggers ?? []}
          sandboxes={sandboxes}
          history={historyEntries}
          {...(savedPipeline?.runsOutside
            ? { outsideRunner: savedPipeline.runsOutside.runner }
            : {})}
        />
      )}

      <PageTabs tabs={AUTOMATION_TABS} activeTab={activeTab} onTabChange={setActiveTab} />

      <BentoTile className="p-0" hover={false}>
        <div className="p-4" data-testid="automation-content">
          {activeTab === 'canvas' && (
            <div className="flex flex-col gap-(--sf-space-4)">
              {/* No banner over the canvas: the palette offers only the steps
                  a pipeline runs. One read "Coming soon" above it, about the
                  steps the palette then listed disabled. A step that cannot
                  run reaches the canvas only from a template, a draft or a
                  saved pipeline, and is marked where it sits. */}
              <div className="flex items-center gap-(--sf-space-2)">
                <Button
                  ref={generateButton}
                  variant="secondary"
                  size="sm"
                  onClick={handleGeneratePipeline}
                  loading={pipelineGen.loading}
                  data-testid="generate-pipeline-btn"
                >
                  {t('automation.generatePipeline')}
                </Button>
                {/* A draft the model is slow to write can be stopped, as a
                    chat question can: the button span until its answer or
                    its timeout, and nothing else could end the wait. */}
                {pipelineGen.loading && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      // Stop goes with the wait it ends: the button that asked has the keyboard back.
                      generateButton.current?.focus();
                      pipelineGen.stop();
                    }}
                    data-testid="generate-pipeline-stop"
                  >
                    {t('ai.stop')}
                  </Button>
                )}
              </div>
              <div className="flex gap-(--sf-space-4)">
                <div className="flex-1 min-w-0">
                  {confirmingStep && confirmingOrg && confirming && !isRunning ? (
                    <RewindStepConfirm
                      step={confirmingStep}
                      org={confirmingOrg}
                      checkpoint={confirming.checkpoint}
                      onClose={() => setConfirming(null)}
                      onConfirm={(typed) => handleConfirmRewind(confirming.stepId, typed)}
                      pending={rewindGrantPending}
                      answer={rewindGrantAnswer}
                    />
                  ) : isRunning ? (
                    <PipelineExecutionView
                      execution={executionData}
                      onCancel={handleCancelRun}
                      onAnswerApproval={handleAnswerApproval}
                    />
                  ) : (
                    <>
                      {/* What the last dry run would do, above the pipeline
                          it ran: History keeps none, and the view of the run
                          closed as it ended. */}
                      {dryRunResult && (
                        <div className="mb-(--sf-space-4)" data-testid="dry-run-result">
                          <PipelineExecutionView execution={dryRunResult} onClose={dismissDryRun} />
                        </div>
                      )}
                      <PipelineCanvas
                        steps={pipeline?.steps}
                        hasPipeline={pipeline !== undefined}
                        orgIds={orgIds}
                        declared={declaredVariables}
                        syncConfigs={syncConfigs}
                        around={stepAround}
                        selectedStepId={selectedStepId}
                        onSelectStep={(id) => {
                          setSelectedStepId(id);
                        }}
                        onRemoveStep={handleRemoveStep}
                        onBrowseTemplates={() => setActiveTab('marketplace')}
                      />
                    </>
                  )}
                </div>
                {/* 288 pixels, where 192 wrapped every label of a step's
                    configuration onto two or three lines. The two parts keep
                    their keys as they swap places, so neither is drawn anew. */}
                <div className="w-72 shrink-0 flex flex-col gap-3" data-testid="automation-side">
                  {selectedStep ? [stepConfig, palette] : [palette, stepConfig]}
                </div>
              </div>
            </div>
          )}

          {/* Start: what starts the pipeline open, then every run planned,
              the sync schedules with the pipelines'. */}
          {activeTab === 'triggers' && (
            <div className="flex flex-col gap-(--sf-space-6)" data-testid="automation-start">
              <TriggerConfigPanel
                triggers={pipeline?.triggers}
                statuses={triggerStatuses}
                savedTriggers={savedTriggers}
                sandboxes={sandboxes}
                pipelineBlocked={runBlockers.length > 0}
                {...(pipeline?.runsOutside ? { runsOutside: pipeline.runsOutside } : {})}
                onResumeSchedule={handleResumeSchedule}
                {...(resumedFrom ? { resumedFrom } : {})}
                onAddTrigger={handleAddTrigger}
                onRemoveTrigger={handleRemoveTrigger}
                onToggleTrigger={handleToggleTrigger}
                onUpdateTriggerConfig={handleUpdateTriggerConfig}
              />
              <div className="border-t border-subtle pt-(--sf-space-4)">
                <SchedulerCalendar pipelineSchedules={pipelineSchedules} />
              </div>
            </div>
          )}

          {activeTab === 'history' && (
            <PipelineHistoryView entries={historyEntries} outside={historyOutside} />
          )}

          {activeTab === 'marketplace' && (
            <div data-testid="marketplace-content" className="flex flex-col gap-(--sf-space-3)">
              <h2 className="text-sm font-semibold text-text-primary">
                {t('automation.marketplace')}
              </h2>
              {/* A template card is read on its own, and its description
                  promises work its steps do not do: the steps only show up on
                  the canvas after Install. Say it here, before the button, and
                  on each card whose steps cannot run. */}
              <p
                role="note"
                className="rounded-lg border border-dashed border-subtle bg-surface-1 px-3 py-2 text-xs text-text-secondary"
                data-testid="automation-marketplace-steps-note"
              >
                {t('automation.marketplaceStepsNote')}
              </p>
              {marketplaceLoading && (
                <div className="flex gap-3" data-testid="marketplace-loading">
                  {Array.from({ length: 3 }, (_, i) => (
                    <div key={i} className="flex-1">
                      <Skeleton variant="rect" height="120px" />
                    </div>
                  ))}
                </div>
              )}
              {marketplaceError && (
                <ErrorBanner message={marketplaceError} data-testid="marketplace-error" />
              )}
              {marketplaceTemplates.length > 0 ? (
                <div className="grid gap-(--sf-space-2)">
                  {marketplaceTemplates.map((tpl) => {
                    // Each step as a run checks it, once installed: read
                    // for its step types alone, a card whose Pre-check named
                    // a check SandForge does not have was offered as one
                    // that runs. A host that sends the types alone is read
                    // for them, as before.
                    const blocked = tpl.steps
                      ? templateBlockers(tpl.steps)
                      : (tpl.stepTypes ?? []).flatMap((type) => {
                          const blocker = typeBlocker(type);
                          return blocker ? [{ name: '', type, blocker }] : [];
                        });
                    const blockedTypes = [
                      ...new Set(
                        blocked
                          .filter((step) => typeBlocker(step.type) !== undefined)
                          .map((step) => step.type),
                      ),
                    ];
                    const stepsBlocked = blocked.filter(
                      (step) => typeBlocker(step.type) === undefined,
                    );
                    const asked = tpl.id === askedTemplateId;
                    const nameId = `${templatesId}-name-${tpl.id}`;
                    return (
                      <div
                        key={tpl.id}
                        ref={asked ? askedCardRef : undefined}
                        className={`p-(--sf-space-3) rounded-xl border bg-surface-2 ${asked ? 'border-active' : 'border-subtle'}`}
                        data-asked={asked ? 'true' : undefined}
                        data-testid={`marketplace-template-${tpl.id}`}
                      >
                        <div className="flex items-center justify-between">
                          <span id={nameId} className="text-sm font-medium text-text-primary">
                            {tpl.name}
                          </span>
                          <Badge variant="default">{templateCategoryWords(t, tpl.category)}</Badge>
                        </div>
                        <p className="text-xs text-text-secondary mt-1">{tpl.description}</p>
                        {blocked.length > 0 && (
                          <p
                            className="flex flex-wrap items-center gap-1 text-xs text-text-secondary mt-1"
                            data-testid={`marketplace-template-blocked-${tpl.id}`}
                          >
                            <Badge variant="warning">{t('automation.runnability.cannotRun')}</Badge>
                            {blockedTypes.length > 0 && (
                              <span>
                                {t('automation.runnability.templateBlocked', {
                                  types: blockedTypes
                                    .map((type) => stepTypeLabel(type, t))
                                    .join(', '),
                                })}
                              </span>
                            )}
                            {stepsBlocked.map((step, index) => (
                              <span key={`${index}:${step.name}`} className="block w-full">
                                {t('automation.runnability.templateStepBlocked', {
                                  step: step.name,
                                  reason: t(`automation.runnability.${step.blocker}`),
                                })}
                              </span>
                            ))}
                          </p>
                        )}
                        <div className="flex items-center justify-between mt-2">
                          <span className="text-xs text-text-secondary">
                            {withColon(t('automation.marketplaceAuthor'))} {tpl.author}
                          </span>
                          {/* Named by its template: nine buttons read
                              "Install" alike to a screen reader. */}
                          <Button
                            ref={asked ? askedInstallRef : undefined}
                            variant="secondary"
                            size="sm"
                            onClick={() => handleInstallTemplate(tpl)}
                            aria-describedby={nameId}
                            data-testid={`install-template-${tpl.id}`}
                          >
                            {t('automation.installTemplate')}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                !marketplaceLoading && (
                  <EmptyState
                    icon={<Icon name="package" />}
                    title={t('automation.noMarketplaceTemplates')}
                    description={t('automation.noMarketplaceTemplatesDesc')}
                  />
                )
              )}
            </div>
          )}
        </div>
      </BentoTile>

      {exporting && (
        <ExportPipelineDialog
          pipeline={exporting}
          onClose={() => setExporting(null)}
          onHandedOver={handleHandedOver}
        />
      )}

      {pipeline && (
        <RunConfirm
          open={runQuestion.open}
          pipeline={pipeline}
          acts={runQuestion.acts}
          orgs={orgs}
          syncConfigs={syncConfigs}
          maskingTemplates={maskingTemplates}
          onClose={closeRunQuestion}
          onConfirm={handleRunConfirmed}
        />
      )}

      {showGenPrompt && (
        <GeneratePipelineDialog
          description={genDescription}
          onDescriptionChange={setGenDescription}
          onSubmit={handleGenSubmit}
          onClose={() => setShowGenPrompt(false)}
        />
      )}

      {/* Before a new, opened, installed or drafted pipeline takes the place
          of one whose changes are not saved: they went without a word. */}
      <PipelineQuestion
        open={pendingSwitch !== null && pipeline !== undefined}
        onClose={handleKeepEditing}
        onConfirm={handleConfirmDiscard}
        title={pipeline ? t('automation.lifecycle.discardTitle', { name: nameOf(pipeline) }) : ''}
        description={t('automation.lifecycle.discardDescription')}
        confirmLabel={t('automation.lifecycle.discard')}
        dismissLabel={t('automation.lifecycle.keepEditing')}
        variant="warning"
      />

      <PipelineQuestion
        open={askingDelete !== null}
        onClose={() => setAskingDelete(null)}
        onConfirm={() => {
          if (askingDelete) handleDeletePipeline(askingDelete);
          setAskingDelete(null);
        }}
        title={
          askingDelete ? t('automation.lifecycle.deleteTitle', { name: nameOf(askingDelete) }) : ''
        }
        description={t('automation.lifecycle.deleteDescription')}
        confirmLabel={t('automation.lifecycle.deleteConfirm')}
      />
    </m.div>
  );
};

/** Props for GeneratePipelineDialog. */
interface GeneratePipelineDialogProps {
  description: string;
  onDescriptionChange: (description: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

/**
 * Prompt dialog for generating a pipeline from a description. Its own
 * component so the focus trap is set up when the dialog opens, not when the
 * page mounts.
 */
const GeneratePipelineDialog: React.FC<GeneratePipelineDialogProps> = ({
  description,
  onDescriptionChange,
  onSubmit,
  onClose,
}) => {
  const { t } = useTranslation();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, onClose);

  return (
    // eslint-disable-next-line a11y/click-events-have-key-events, a11y/no-noninteractive-element-interactions -- useFocusTrap above closes this on Escape; the backdrop click is the mouse shortcut for the same thing.
    <div
      ref={dialogRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      {/* eslint-disable-next-line a11y/click-events-have-key-events, a11y/no-static-element-interactions -- not an action: it stops a click inside the dialog from reaching the backdrop and closing it. There is nothing for a keyboard to do here. */}
      <div
        className="w-[400px] rounded-xl border border-subtle bg-surface-1 p-4 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={titleId} className="text-sm font-semibold text-text-primary mb-3">
          {t('automation.generatePipeline')}
        </h3>
        <input
          className="w-full rounded-lg border border-subtle bg-surface-2 px-3 py-2 text-sm text-text-primary placeholder:text-text-secondary focus:outline-hidden focus:border-active"
          placeholder={t('automation.generatePipelinePrompt')}
          aria-label={t('automation.generatePipelinePrompt')}
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSubmit();
          }}
          // eslint-disable-next-line a11y/no-autofocus -- the dialog opens on an explicit action and this is its only field; focus starts where the work is.
          autoFocus
        />
        <div className="flex justify-end gap-2 mt-3">
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" size="sm" onClick={onSubmit} disabled={!description.trim()}>
            {t('automation.generatePipeline')}
          </Button>
        </div>
      </div>
    </div>
  );
};
