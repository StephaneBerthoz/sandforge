import React from 'react';
import { useTranslation } from 'react-i18next';
import { CopiedAsHeldNotice } from '../shared/CopiedAsHeldNotice';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';
import { SyncAnonymizedLine } from './SyncAnonymizedLine';
import type {
  BaseMessage,
  MappingType,
  OperationStarted,
  SyncConflictStrategy,
} from '@sandforge/shared';
import {
  FILE_COPY_CEILING_MB,
  SYNC_FILES_MAX_RUN_MB,
  freeSyncConfigName,
  orgDisplayName,
} from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import type { NavigationIntent } from '../../stores/useAppStore';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Skeleton } from '../../components/ui/Skeleton';
import { SkeletonTable } from '../../components/ui/SkeletonTable';
import { Select } from '../../components/ui/Select';
import { Badge } from '../../components/ui/Badge';
import { ProgressAnnouncer, ProgressBar } from '../../components/ui/ProgressBar';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { OrgRibbon } from '../../components/ui/OrgRibbon';
import { orgOptionLabel } from '../../utils/orgFormatters';
import { orgToFill } from '../../utils/orgToFill';
import { SyncWizard } from './SyncWizard';
import type { SyncWizardStep } from './SyncWizard';
import { FieldMappingCanvas } from './FieldMappingCanvas';
import { TransformBuilder } from './TransformBuilder';
import { ObjectSetEditor } from './ObjectSetEditor';
import { SyncTemplatePicker } from './SyncTemplatePicker';
import { GrappeProgressPanel } from '../../components/GrappeProgressPanel';
import { useGrappeStore } from '../../stores/useGrappeStore';
import { useSyncPageData, OFFERED_CONFLICT_STRATEGIES, SYNC_STEP } from './useSyncPageData';
import { QuickSyncCard } from './QuickSync/QuickSyncCard';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useSyncHistoryMessages } from './useSyncHistoryMessages';
import {
  ConflictListPanel,
  ConflictResolutionPanel,
  QuickSyncFlow,
  preloadQuickSyncFlow,
  preloadSimulationResults,
  RealTimeSyncPanel,
  SyncHistoryPanel,
  SyncSchedulePanel,
  SyncSimulationResults,
} from './syncPanels';
import type { QuickSyncRunPhase } from './QuickSync/QuickSyncFlow';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { useConflictStore } from '../../stores/useConflictStore';
// Listens to the extension from the moment it loads: the real-time changes and
// the conflicts they raise land in their stores while the Real-Time tab, which
// loads on demand, is closed.
import '../../stores/useCDCLiveStore';
import { useSyncHistoryStore } from '../../stores/useSyncHistoryStore';
import { SplitView } from '../../components/ui/SplitView';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { SyncRunControls } from './SyncRunControls';
import { SyncReviewObjects } from './SyncReviewObjects';
import { SyncAlreadyCopiedLine } from './SyncWriteCheck';
import { SyncDeltaLine } from './SyncDeltaLine';
import { SyncPricebookLine } from './SyncPricebookLine';
import { SyncReadCutLine, readCutOf } from './SyncReadCutLine';
import { SyncFilesLine, SyncFilesSummary } from './SyncFilesLine';
import { SyncRunRemoval, SyncRunVerify } from './syncRemovalParts';
import { syncRunWroteRecords } from './syncRunWrote';
import { SyncObjectNotes, SyncRunOutcome, syncNotesOf } from './SyncOutcome';
import { handleTabListKeyDown } from '../../components/ui/tabListKeys';
import { ForgeCurrenciesResult } from '../Forge/ForgeCurrenciesResult';
import { PriceCurrenciesResult } from '../Forge/PriceCurrenciesResult';
import { ForgeContactPointsResult } from '../Forge/ForgeContactPointsResult';
import { SyncMatchedOnlyLines } from './SyncMatchedOnlyLines';
import { SyncRelatedLines } from './SyncRelatedLines';
import { SyncWrittenLines, hasWrittenLines } from './SyncWrittenLines';
import { stillRanOf } from '../shared/RecordTypeGivenLine';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';
import { AutomationMuteBox } from '../../components/ui/AutomationMuteBox';
import { CheckpointFirstOption } from '../../components/ui/CheckpointFirstOption';
import { MutedAutomationResult } from '../../components/ui/MutedAutomationResult';
import { RewindBeforeRun } from '../../components/ui/RewindBeforeRun';
import { RunReactionPart } from '../../components/ui/RunReactionPart';
import { SyncConfigFileActions, SyncConfigImport } from './SyncConfigFiles';
import { SyncMatchKeyLine } from './SyncMatchKeyLine';
import { PartSuspense } from '../../components/ui/PartSuspense';

/** Tab options for the Sync page. `schedules` is the Saved tab, by the id it always had. */
type SyncTab = 'sync' | 'history' | 'schedules' | 'realtime';

/**
 * The tabs the page offers. Real-Time streams the source org's change events
 * for the objects it publishes, and lists under Conflicts the changes it held
 * for a decision: nothing else pushes to that list, since a Sync run resolves
 * its collisions by its strategy alone. Conflicts was a tab of its own, which
 * only Real-Time fed.
 */
const OFFERED_SYNC_TABS: readonly SyncTab[] = ['sync', 'history', 'schedules', 'realtime'];

/**
 * The tab another page opens Sync on: Back into service asks for Saved, where
 * "Run full next time" reads everything again after a refresh. Conflicts is a
 * section of Real-Time now, which a page that asks for it lands on.
 */
function openingTab(intent: NavigationIntent | null): SyncTab {
  if (intent?.route !== 'sync' || intent.syncConfig || intent.syncTab === undefined) return 'sync';
  const asked = intent.syncTab === 'conflicts' ? 'realtime' : intent.syncTab;
  return OFFERED_SYNC_TABS.includes(asked) ? asked : 'sync';
}

/**
 * The rest of a toggle's hint, one click away: the sentence under the toggle
 * says what it does, and the screen reader reads that sentence alone on
 * focus. The hints ran to 770 characters at ten pixels, read in full on every
 * focus.
 */
const ToggleDetails: React.FC<{ testId: string; children: React.ReactNode }> = ({
  testId,
  children,
}) => {
  const { t } = useTranslation();
  return (
    <details className="text-xs text-text-secondary" data-testid={testId}>
      <summary className="cursor-pointer text-text-primary">{t('common.details')}</summary>
      <p className="mt-1">{children}</p>
    </details>
  );
};

const SYNC_STEPS: SyncWizardStep[] = [
  { id: 'select-and-configure', labelKey: 'sync.selectAndConfigure' },
  // Passes with nothing set: two orgs of the same schema need no mapping and
  // no rule. Field Mapping and Transforms were two steps over the same object.
  { id: 'fields', labelKey: 'sync.fields', optional: true },
  { id: 'review', labelKey: 'sync.review' },
  // Named for its two buttons: Simulate, then Run the sync.
  { id: 'execute', labelKey: 'sync.execute' },
  { id: 'results', labelKey: 'sync.results' },
];

/** Badge showing unresolved conflict count, hidden when zero. */
const ConflictCountBadge: React.FC = () => {
  const count = useConflictStore((s) => s.conflicts.filter((c) => !c.resolved).length);
  if (count === 0) return null;
  return (
    <Badge variant="warning" data-testid="conflict-count-badge">
      {count}
    </Badge>
  );
};

/**
 * The changes real-time replication held for a decision, under the panel that
 * holds them: list and decision side by side. They had a tab of their own,
 * whose name read as the conflicts of every Sync run, while a run settles
 * what it finds by its strategy and holds nothing.
 */
const ConflictsSection: React.FC = () => {
  const { t } = useTranslation();
  const headingId = React.useId();
  const selectedConflictId = useConflictStore((s) => s.selectedConflictId);
  const conflicts = useConflictStore((s) => s.conflicts);
  const selectedConflict = conflicts.find((c) => c.id === selectedConflictId);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-(--sf-space-2)"
      data-testid="sync-conflicts-section"
    >
      {/* The count is on the tab, which a change held while another tab is
          open has to reach. */}
      <h3 id={headingId} className="text-sm font-semibold text-text-primary">
        {t('sync.realtime.conflictsTitle')}
      </h3>
      <p className="text-xs text-text-secondary">{t('sync.realtime.conflictsHint')}</p>
      <SplitView
        ratio="60/40"
        selected={selectedConflict?.id}
        left={
          <PartBoundary data-testid="sync-conflicts-failed">
            <PartSuspense fallback={<SkeletonTable rows={3} columns={4} />}>
              <ConflictListPanel />
            </PartSuspense>
          </PartBoundary>
        }
        right={
          selectedConflict ? (
            // Keyed on the conflict id so selecting another conflict remounts the
            // panel instead of swapping the prop underneath its local state: the
            // per-field choices of one record can never stay armed on the next.
            <PartBoundary data-testid="sync-conflict-failed">
              <PartSuspense fallback={null}>
                <ConflictResolutionPanel key={selectedConflict.id} conflict={selectedConflict} />
              </PartSuspense>
            </PartBoundary>
          ) : (
            <div
              className="flex items-center justify-center h-full text-xs text-text-secondary"
              data-testid="conflict-placeholder"
            >
              {t('sync.conflictResolution.selectConflict')}
            </div>
          )
        }
      />
    </section>
  );
};

/** Wrapper that only mounts GrappeProgressPanel when grappe is active. */
const SyncGrappePanel: React.FC = () => {
  const { active, operationId } = useGrappeStore();
  if (!active && !operationId) return null;
  return <GrappeProgressPanel announce={false} />;
};

/** Main Sync page — wired to extension via bridge hooks. */
export const SyncPage: React.FC = () => {
  const { t } = useTranslation();
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const navigate = useAppStore((s) => s.navigate);
  const [quickSyncActive, setQuickSyncActive] = React.useState(false);
  /** Where Quick Sync's run is, as its flow says: what its boundary says if it breaks. */
  const [quickSyncRun, setQuickSyncRun] = React.useState<QuickSyncRunPhase>('none');
  /** The request that run was sent by, which its answer names. */
  const quickSyncRunId = React.useRef<string | undefined>(undefined);
  /**
   * Whether that run began: sent, it waits for Production Guard, which may ask
   * a person first, and the extension announces it once let go. Read as going
   * on since it was sent, it named Live Operations over a run not listed there.
   */
  const [quickSyncBegan, setQuickSyncBegan] = React.useState(false);
  useMessageListener<OperationStarted>('operation:started', ({ payload }) => {
    if (payload.operationId === quickSyncRunId.current) setQuickSyncBegan(true);
  });
  // The run's answer ends it here too: a flow that broke meanwhile says
  // nothing more, and the run read as going on until the panel was reloaded,
  // every saved configuration's Run held for it.
  const quickSyncAnswered = React.useCallback((answer: BaseMessage) => {
    if (answer.correlationId !== undefined && answer.correlationId === quickSyncRunId.current) {
      setQuickSyncRun('none');
    }
  }, []);
  useMessageListener('sync:execute:response', quickSyncAnswered);
  useMessageListener('sync:error', quickSyncAnswered);
  /** Whether its flow stays behind the other tabs: from Go until this tab has shown how the run ended. */
  const [quickSyncHeld, setQuickSyncHeld] = React.useState(false);
  /** The orgs Quick Sync copies between, as its flow reports them: what the header names while it is open. */
  const [quickSyncPair, setQuickSyncPair] = React.useState<{
    sourceOrgId: string;
    targetOrgId: string;
  } | null>(null);
  /** The name typed for the configuration a save stores; null while the one proposed stands. */
  const [configNameDraft, setConfigNameDraft] = React.useState<string | null>(null);
  const configNameId = React.useId();
  // Read before the page data clears it.
  const [activeTab, setActiveTab] = React.useState<SyncTab>(() =>
    openingTab(useAppStore.getState().navigationIntent),
  );
  const optionsHeadingId = React.useId();
  const deltaHintId = React.useId();
  const deletesHintId = React.useId();
  const filesHintId = React.useId();
  const contactPointsHintId = React.useId();
  const anonymizeHintId = React.useId();
  const heldRecordsHintId = React.useId();
  const filesNeedSaveId = React.useId();
  const filesAsIsWarningId = React.useId();
  const filesNeedAsIsId = React.useId();
  const transformsNeedFieldId = React.useId();
  const openedUnreadId = React.useId();

  // Subscribed here rather than in SyncHistoryPanel: an export's save answer
  // arrives after the dialog closes, which the user may well do from another
  // tab, and the page outlives every tab of it.
  useSyncHistoryMessages();

  const {
    availableObjects,
    unwritableObjects,
    sourceFields,
    targetFields,
    result,
    simulation,
    isRunning,
    isSimulating,
    runOperationId,
    objectsLoading,
    fieldsLoading,
    error,
    errorCode,
    clearError,
    piiWarnings,
    currentStep,
    setCurrentStep,
    sourceOrgId,
    targetOrgId,
    findsHeldRecords,
    mode,
    setMode,
    propagateDeletes,
    setPropagateDeletes,
    copyFiles,
    setCopyFiles,
    keepContactPoints,
    setKeepContactPoints,
    anonymize,
    setAnonymize,
    fileCaps,
    setFileCap,
    filesAsIs,
    setFilesAsIs,
    deltaBlockers,
    conflictStrategy,
    setConflictStrategy,
    strategyNotice,
    dismissStrategyNotice,
    objectEntries,
    mappedObject,
    setMappedObject,
    mappings,
    setMappings,
    transforms,
    handleSourceOrgChange,
    handleTargetOrgChange,
    handleAddObject,
    handleRemoveObject,
    handleObjectChange,
    handleAddMapping,
    handleRemoveMapping,
    handleMappingTypeChange,
    handleAddTransform,
    handlePickTransformField,
    handleRemoveTransform,
    handleChangeTransformConfig,
    muteAutomation,
    setMuteAutomation,
    checkpointFirst,
    setCheckpointFirst,
    stoppedCheckpoint,
    wroteBeforeCut,
    handleExecute,
    handleSimulate,
    handleSaveConfig,
    handleOpenSavedConfig,
    handleNewSync,
    savedRunLabel,
    openedConfigLabel,
    openedConfigEntries,
    openedConfigMatched,
    openedConfigGone,
    savedRunStarting,
    configSaved,
    savedConfigs,
    saveReuseId,
    saveRefusedName,
    writeOrder,
    writeOrderLoading,
    writeOrderUnread,
    writeOrderEncrypted,
    writeOrderFilters,
    writeOrderReadCap,
    filesNeedSave,
    transformsNeedField,
    handleApplyTemplate,
    handleTakeQuickSync,
    canGoNext,
    isFinished,
    overallPercent,
    elapsedMs,
  } = useSyncPageData();
  /** The wizard's run the extension has begun, by its id: sent alone, it waits as Quick Sync's does. */
  const [wizardRunBegun, setWizardRunBegun] = React.useState<string | null>(null);
  useMessageListener<OperationStarted>('operation:started', ({ payload }) => {
    if (payload.operationId === runOperationId) setWizardRunBegun(payload.operationId);
  });
  // What a run anonymizes when its configuration says nothing: every personal
  // field in the mode everything, which the setting says.
  const everythingSet = useAnonymizationModeStore((st) => st.setting === 'everything');
  const anonymizes = anonymize ?? everythingSet;

  const sourceOrg = orgs.find((o) => o.id === sourceOrgId);
  const targetOrg = orgs.find((o) => o.id === targetOrgId);
  /** What keeps Simulate and Run off, said beside them. */
  /**
   * A saved configuration opened here runs once what each of its objects does
   * is on screen: until it is read back, Simulate and Run wait, and say why.
   */
  const openedUnread = openedConfigLabel !== null && openedConfigEntries === null;
  /**
   * A file cannot be anonymized: the extension refuses a run that
   * anonymizes its records and copies their files, the files not accepted as
   * they are. Simulate and Run wait for the acceptance, under Files. A saved
   * configuration opened here runs as it was saved, accepted or not.
   */
  const filesNeedAsIs = openedConfigLabel === null && copyFiles && anonymizes && !filesAsIs;
  const runHeldBy =
    [
      filesNeedSave && filesNeedSaveId,
      filesNeedAsIs && filesNeedAsIsId,
      transformsNeedField && transformsNeedFieldId,
      openedUnread && openedUnreadId,
    ]
      .filter(Boolean)
      .join(' ') || undefined;

  React.useEffect(() => {
    if (activeTab === 'sync' && quickSyncRun === 'none') setQuickSyncHeld(false);
  }, [activeTab, quickSyncRun]);

  // Quick Sync's flow and a simulation's results come in chunks of their own:
  // fetched once the Sync tab has painted, they are in by the time its card
  // is clicked, or Simulate answers.
  React.useEffect(() => {
    if (activeTab !== 'sync') return;
    preloadQuickSyncFlow();
    preloadSimulationResults();
  }, [activeTab]);

  if (orgs.length < 2) {
    // Sync copies between two orgs. With one, the empty state offered only to
    // connect another: Seed fills the one there is.
    const fill = orgs.length === 1 ? orgToFill(orgs, selectedOrgId) : undefined;
    return (
      <EmptyState
        module="sync"
        title={t('nav.sync')}
        description={t('moduleSummary.sync')}
        steps={[
          orgs.length === 1
            ? t('emptyState.connectSecondViaSfdx')
            : t('emptyState.connectTwoViaSfdx'),
          t('sync.emptyState.step2'),
          t('sync.emptyState.step3'),
          t('sync.emptyState.step4'),
        ]}
        actionLabel={t('emptyState.connectOrg')}
        onAction={() => navigate('orgs')}
        {...(fill
          ? {
              tourLabel: t('emptyState.onlyOneOrgSeed'),
              onTourClick: () => navigate('seed', { seedMode: 'quick-seed', targetOrgId: fill.id }),
            }
          : {})}
      />
    );
  }

  const orgOptions = orgs.map((org) => ({
    value: org.id,
    label: orgOptionLabel(org, t),
  }));
  // The name proposed for a saved configuration is the pair it runs between,
  // numbered from (2) when another saved configuration has it; it is data,
  // not a label to translate. A name typed over it is kept.
  const targetOrgName = orgDisplayName(targetOrg, targetOrgId);
  const pairName = `${orgDisplayName(sourceOrg, sourceOrgId)} → ${targetOrgName}`;
  const configName =
    configNameDraft ?? freeSyncConfigName(savedConfigs, pairName, saveReuseId ?? undefined);
  const configNameUsable = configName.trim() !== '';
  /** The host's refusal of the name, while the field still holds that name. */
  const configNameRefusal =
    saveRefusedName !== null && saveRefusedName === configName.trim()
      ? t('syncParts.savedConfigs.duplicateName', { name: saveRefusedName })
      : undefined;
  const handleSaveNamed = () => {
    if (configNameUsable) handleSaveConfig(configName.trim());
  };
  // While Quick Sync is open, the header names its pair: it named the
  // wizard's, or none, above the button that runs Quick Sync.
  const headerSource = quickSyncActive
    ? orgs.find((o) => o.id === quickSyncPair?.sourceOrgId)
    : sourceOrg;
  const headerTarget = quickSyncActive
    ? orgs.find((o) => o.id === quickSyncPair?.targetOrgId)
    : targetOrg;
  const conflictOptions: { value: SyncConflictStrategy; label: string }[] =
    OFFERED_CONFLICT_STRATEGIES.map((value) => ({
      value,
      label: t(`sync.conflicts.${value}`),
    }));
  // Reading a saved configuration back starts its run: the wizard's buttons
  // are not offered meanwhile.
  const busy = isRunning || isSimulating || savedRunStarting;

  return (
    <div className="flex flex-col gap-(--sf-space-4) p-(--sf-space-4)" data-testid="sync-page">
      <PageHeader title={t('nav.sync')} subtitle={t('moduleSummary.sync')} icon="sync" />
      {(headerSource || headerTarget) && <OrgRibbon source={headerSource} target={headerTarget} />}
      <ModuleHowTo
        module="sync"
        pastFirstStep={quickSyncActive || currentStep !== SYNC_STEP.select}
      />

      {error && (
        <ErrorBanner
          message={error}
          code={errorCode}
          onDismiss={clearError}
          data-testid="sync-error"
        />
      )}

      {/* Tab navigation */}
      <div
        className="flex gap-0 border-b border-(--sf-border)"
        role="tablist"
        data-testid="sync-tabs"
      >
        {OFFERED_SYNC_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`sync-tab-${tab}`}
            aria-selected={activeTab === tab}
            // Only the selected tab's panel is drawn, so only it is named.
            aria-controls={activeTab === tab ? `sync-tabpanel-${tab}` : undefined}
            // One stop in the Tab order, the arrows between the tabs, as
            // every tab bar of the panel has them.
            tabIndex={activeTab === tab ? 0 : -1}
            onKeyDown={(event) =>
              handleTabListKeyDown(event, OFFERED_SYNC_TABS, activeTab, (id) =>
                setActiveTab(id as SyncTab),
              )
            }
            className={`text-xs px-4 py-2 border-b-2 transition-colors flex items-center gap-1.5 ${
              activeTab === tab
                ? 'border-(--sf-accent) text-text-primary font-semibold'
                : 'border-transparent text-text-secondary hover:text-text-primary'
            }`}
            onClick={() => setActiveTab(tab)}
            data-testid={`tab-${tab}`}
          >
            {t(`sync.tabs.${tab}`)}
            {tab === 'realtime' && <ConflictCountBadge />}
          </button>
        ))}
      </div>

      {/* The selected tab's content, named by its tab: the bar had the arrow
          keys of the tab pattern and no panel for its tabs to control. */}
      <div
        role="tabpanel"
        id={`sync-tabpanel-${activeTab}`}
        aria-labelledby={`sync-tab-${activeTab}`}
        className="flex flex-col gap-(--sf-space-4)"
        data-testid="sync-tabpanel"
      >
        {/* History tab */}
        {activeTab === 'history' && (
          <PartBoundary data-testid="sync-history-failed">
            <PartSuspense fallback={<SkeletonTable rows={5} columns={5} />}>
              <SyncHistoryPanel />
            </PartSuspense>
          </PartBoundary>
        )}

        {/* Saved tab: the saved configurations, each of which opens on the
          execute step of the Sync tab, as the wizard's own run does, then
          the schedules. */}
        {activeTab === 'schedules' && (
          <PartBoundary data-testid="sync-schedules-failed">
            <PartSuspense fallback={<SkeletonTable rows={3} columns={5} />}>
              <SyncSchedulePanel
                onOpenConfig={(configId, label) => {
                  setQuickSyncActive(false);
                  setActiveTab('sync');
                  handleOpenSavedConfig(configId, label);
                }}
                onImportSfdmu={() => navigate('migration')}
                renderConfigFile={(config, disabled) => (
                  <SyncConfigFileActions config={config} disabled={disabled} />
                )}
                renderConfigImport={(saved, disabled) => (
                  <SyncConfigImport saved={saved} disabled={disabled} />
                )}
                // Quick Sync's run too: Open puts its flow away.
                runDisabled={busy || (quickSyncActive && quickSyncRun !== 'none')}
              />
            </PartSuspense>
          </PartBoundary>
        )}

        {/* Real-time tab, and the changes it held for a decision */}
        {activeTab === 'realtime' && (
          <>
            <PartBoundary data-testid="sync-realtime-failed">
              <PartSuspense fallback={<SkeletonTable rows={3} columns={4} />}>
                <RealTimeSyncPanel sourceOrgId={sourceOrgId} targetOrgId={targetOrgId} />
              </PartSuspense>
            </PartBoundary>
            <ConflictsSection />
          </>
        )}

        {/* Sync tab (default). One way into Quick Sync, on the first step
          alone: two cards there started it under two names, and one of them
          stayed above every later step, Review and Results included. */}
        {activeTab === 'sync' && !quickSyncActive && currentStep === SYNC_STEP.select && (
          <QuickSyncCard onStart={() => setQuickSyncActive(true)} />
        )}

        {/* Kept behind the other tabs while it runs, not put away with this
          one: the run's progress, Pause, Cancel and end are in it alone.
          Another tab opened meanwhile lost all four, and offered the same
          run again. */}
        {quickSyncActive && (activeTab === 'sync' || quickSyncHeld) && (
          <div hidden={activeTab !== 'sync'} data-testid="sync-quick">
            <PartBoundary
              note={
                quickSyncRun === 'sent'
                  ? t(quickSyncBegan ? 'errorBoundary.runGoesOn' : 'errorBoundary.runNotBegun')
                  : undefined
              }
              data-testid="sync-quick-failed"
            >
              <PartSuspense fallback={<Skeleton variant="rect" height="140px" />}>
                <QuickSyncFlow
                  onBack={() => setQuickSyncActive(false)}
                  runBegan={quickSyncBegan}
                  onRunChange={(phase, operationId) => {
                    if (operationId !== quickSyncRunId.current) setQuickSyncBegan(false);
                    quickSyncRunId.current = operationId;
                    setQuickSyncRun(phase);
                    if (phase !== 'none') setQuickSyncHeld(true);
                  }}
                  onPairChange={(source, target) =>
                    setQuickSyncPair({ sourceOrgId: source, targetOrgId: target })
                  }
                  // What it picked, onto the wizard's first step, where each object
                  // takes a filter: Back to wizard leaves them behind.
                  onOpenInWizard={(pick) => {
                    handleTakeQuickSync(pick);
                    setQuickSyncActive(false);
                  }}
                  // The run's entry on the History tab: what it wrote, and its removal.
                  onOpenHistory={(operationId) => {
                    useSyncHistoryStore.getState().openRun(operationId);
                    setActiveTab('history');
                  }}
                />
              </PartSuspense>
            </PartBoundary>
          </div>
        )}

        {activeTab === 'sync' && !quickSyncActive && (
          <SyncWizard
            steps={SYNC_STEPS}
            currentStep={currentStep}
            onStepChange={setCurrentStep}
            canGoNext={canGoNext()}
            isFinished={isFinished}
            canGoBack={!busy}
            canRevisitSteps={!busy}
          >
            {/* Step 0: Select orgs + Configure objects (merged) */}
            {currentStep === SYNC_STEP.select && (
              <div className="flex flex-col gap-4" data-testid="sync-step-orgs">
                <p className="text-xs text-text-secondary">{t('sync.selectOrgsDesc')}</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <Select
                    label={t('sync.source')}
                    options={orgOptions}
                    value={sourceOrgId}
                    onChange={(e) => handleSourceOrgChange(e.target.value)}
                    placeholder={t('sync.source')}
                  />
                  <Select
                    label={t('sync.target')}
                    options={orgOptions}
                    value={targetOrgId}
                    onChange={(e) => handleTargetOrgChange(e.target.value)}
                    placeholder={t('sync.target')}
                  />
                </div>
                {/* Next stays off for one org on both sides: said, as it was not. */}
                {sourceOrgId !== '' && sourceOrgId === targetOrgId && (
                  <p
                    className="text-xs text-status-warning"
                    role="status"
                    data-testid="sync-same-org"
                  >
                    {t('sync.sameOrgWarning')}
                  </p>
                )}
                {/* Template picker — only show when both orgs are selected */}
                {sourceOrgId && targetOrgId && (
                  <details className="mt-2" data-testid="sync-template-section">
                    <summary className="text-xs font-semibold text-text-primary cursor-pointer">
                      {t('sync.templates.title')}
                    </summary>
                    <div className="mt-2">
                      <SyncTemplatePicker onApply={handleApplyTemplate} />
                    </div>
                  </details>
                )}

                {/* Object set editor — inline in merged step */}
                {sourceOrgId &&
                  (objectsLoading ? (
                    <div
                      className="flex flex-col gap-(--sf-space-3)"
                      data-testid="sync-objects-skeleton"
                    >
                      <Skeleton variant="text" width="30%" height="1em" />
                      <Skeleton variant="rect" height="140px" />
                      <Skeleton variant="text" width="50%" height="1em" />
                    </div>
                  ) : (
                    <ObjectSetEditor
                      entries={objectEntries}
                      availableObjects={availableObjects}
                      unwritableObjects={unwritableObjects}
                      onAdd={handleAddObject}
                      onRemove={handleRemoveObject}
                      onChange={handleObjectChange}
                      matchOnFields
                    />
                  ))}

                {/* What a run does with a record the target already holds,
                  asked once an object finds one: an upsert by its key, an
                  update by its id. The page asked for a Direction and a
                  Conflict Strategy side by side: Bidirectional wrote to the
                  target alone, as every run does, and on the default
                  direction the strategy was never read. */}
                {findsHeldRecords && (
                  <div
                    className="flex flex-col gap-(--sf-space-2) rounded-sm border border-(--sf-border) p-(--sf-space-2)"
                    data-testid="sync-held-records"
                  >
                    <Select
                      label={t('sync.conflictStrategy')}
                      options={conflictOptions}
                      value={conflictStrategy}
                      onChange={(e) => setConflictStrategy(e.target.value as SyncConflictStrategy)}
                      aria-describedby={heldRecordsHintId}
                      data-testid="sync-held-records-choice"
                    />
                    <p id={heldRecordsHintId} className="text-xs text-text-secondary">
                      {t('sync.conflictStrategyHint')}
                    </p>
                    {/* A draft saved when manual review was offered: it reopens
                      on keeping the target's values, and says so, rather than
                      going on writing the source values under a name that
                      promised a decision. */}
                    {strategyNotice && (
                      <div
                        className="flex items-start justify-between gap-(--sf-space-2) text-xs text-text-primary"
                        role="status"
                        data-testid="sync-strategy-notice"
                      >
                        <p>{t('sync.strategyNotice.manualReplaced')}</p>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={dismissStrategyNotice}
                          data-testid="sync-strategy-notice-dismiss"
                        >
                          {t('common.dismiss')}
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {/* The run's options, once the objects are picked: three boxes
                  came before the objects, and the Marketplace capture had to
                  grow to show the objects at all. */}
                <section
                  aria-labelledby={optionsHeadingId}
                  className="flex flex-col gap-(--sf-space-2)"
                  data-testid="sync-options"
                >
                  <h3 id={optionsHeadingId} className="text-xs font-semibold text-text-primary">
                    {t('sync.optionsTitle')}
                  </h3>
                  {/* Full or delta. The Mode dropdown offered "incremental",
                    "delta" and "cdc" while every run was a full sync; a delta
                    run now reads each object from its last good run, so it is
                    offered alone, with what it needs said beside it. */}
                  <div
                    className="flex flex-col gap-(--sf-space-2) rounded-sm border border-(--sf-border) p-(--sf-space-2)"
                    data-testid="sync-delta-settings"
                  >
                    <label className="flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={mode === 'delta'}
                        onChange={(e) => setMode(e.target.checked ? 'delta' : 'full')}
                        aria-describedby={deltaHintId}
                        data-testid="sync-delta-toggle"
                      />
                      {t('sync.delta.toggle')}
                    </label>
                    <p id={deltaHintId} className="text-xs text-text-secondary">
                      {t('sync.delta.toggleHint')}
                    </p>
                    <ToggleDetails testId="sync-delta-details">
                      {t('sync.delta.toggleDetails')}
                    </ToggleDetails>
                    {/* Dimmed by colour, not opacity: a faded label falls below
                      AA on the light themes. */}
                    <label
                      className={`flex items-start gap-2 text-xs ${
                        mode === 'delta'
                          ? 'text-text-primary cursor-pointer'
                          : 'text-text-secondary'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={propagateDeletes}
                        disabled={mode !== 'delta'}
                        onChange={(e) => setPropagateDeletes(e.target.checked)}
                        aria-describedby={deletesHintId}
                        data-testid="sync-delta-deletes"
                      />
                      {t('sync.delta.deletes')}
                    </label>
                    <p id={deletesHintId} className="text-xs text-text-secondary">
                      {t('sync.delta.deletesHint')}
                    </p>
                    <ToggleDetails testId="sync-delta-deletes-details">
                      {t('sync.delta.deletesDetails')}
                    </ToggleDetails>
                    {deltaBlockers.length > 0 && (
                      <p
                        className="text-xs text-status-warning"
                        role="alert"
                        data-testid="sync-delta-blockers"
                      >
                        {t('sync.delta.needsKey', { objects: deltaBlockers.join(', ') })}
                      </p>
                    )}
                  </div>

                  {/* Emails and phone numbers: neutralized unless unticked, as a
                    Forge run's are. Copied as read into a sandbox whose flows
                    email and text the contacts they are written for, the copies
                    were real people. */}
                  <div
                    className="flex flex-col gap-(--sf-space-2) rounded-sm border border-(--sf-border) p-(--sf-space-2)"
                    data-testid="sync-contact-points-settings"
                  >
                    <label className="flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!keepContactPoints}
                        onChange={(e) => setKeepContactPoints(!e.target.checked)}
                        aria-describedby={contactPointsHintId}
                        data-testid="sync-contact-points-toggle"
                      />
                      {t('sync.contactPoints.toggle')}
                    </label>
                    <p id={contactPointsHintId} className="text-xs text-text-secondary">
                      {t('sync.contactPoints.toggleHint')}
                    </p>
                    <ToggleDetails testId="sync-contact-points-details">
                      {t('sync.contactPoints.toggleDetails')}
                    </ToggleDetails>
                  </div>

                  {/* Every personal field anonymized before the write: ticked in
                    the mode everything. The configuration keeps the choice
                    only where it departs from the mode, so that it follows the
                    mode wherever it runs otherwise. */}
                  <div
                    className="flex flex-col gap-(--sf-space-2) rounded-sm border border-(--sf-border) p-(--sf-space-2)"
                    data-testid="sync-anonymize-settings"
                  >
                    <label className="flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={anonymizes}
                        onChange={(e) =>
                          setAnonymize(
                            e.target.checked === everythingSet ? undefined : e.target.checked,
                          )
                        }
                        aria-describedby={anonymizeHintId}
                        data-testid="sync-anonymize-toggle"
                      />
                      {t('sync.anonymize.toggle')}
                    </label>
                    <p id={anonymizeHintId} className="text-xs text-text-secondary">
                      {t('sync.anonymize.toggleHint')}
                    </p>
                    <ToggleDetails testId="sync-anonymize-details">
                      {t('sync.anonymize.toggleDetails')}
                    </ToggleDetails>
                  </div>

                  {/* The files of the records it writes: off unless ticked, with the
                    two caps a run keeps to. */}
                  <div
                    className="flex flex-col gap-(--sf-space-2) rounded-sm border border-(--sf-border) p-(--sf-space-2)"
                    data-testid="sync-files-settings"
                  >
                    <label className="flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={copyFiles}
                        onChange={(e) => setCopyFiles(e.target.checked)}
                        aria-describedby={filesHintId}
                        data-testid="sync-files-toggle"
                      />
                      {t('sync.files.toggle')}
                    </label>
                    <p id={filesHintId} className="text-xs text-text-secondary">
                      {t('sync.files.toggleHint')}
                    </p>
                    <ToggleDetails testId="sync-files-details">
                      {t('sync.files.toggleDetails')}
                    </ToggleDetails>
                    {copyFiles && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-(--sf-space-2)">
                        <label className="flex flex-col gap-1 text-xs text-text-primary">
                          {t('sync.files.maxFileSize')}
                          <input
                            type="number"
                            min={1}
                            max={FILE_COPY_CEILING_MB}
                            step={1}
                            value={fileCaps.maxFileSizeMB}
                            onChange={(e) => setFileCap('maxFileSizeMB', Number(e.target.value))}
                            className="px-2 py-1 rounded-sm text-xs bg-(--sf-bg-input) text-(--sf-text-input) border border-(--sf-border-input)"
                            data-testid="sync-files-max-file"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-xs text-text-primary">
                          {t('sync.files.maxRun')}
                          <input
                            type="number"
                            min={1}
                            max={SYNC_FILES_MAX_RUN_MB}
                            step={1}
                            value={fileCaps.maxRunMB}
                            onChange={(e) => setFileCap('maxRunMB', Number(e.target.value))}
                            className="px-2 py-1 rounded-sm text-xs bg-(--sf-bg-input) text-(--sf-text-input) border border-(--sf-border-input)"
                            data-testid="sync-files-max-run"
                          />
                        </label>
                      </div>
                    )}
                    {/* A file cannot be anonymized: with the records
                      anonymized, its content and its name go as the source
                      holds them, once accepted here, as Forge asks it. */}
                    {copyFiles && anonymizes && (
                      <div
                        className="rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary flex flex-col gap-1.5"
                        data-testid="sync-files-as-is"
                      >
                        <p id={filesAsIsWarningId}>{t('sync.files.asIsWarning')}</p>
                        <label className="flex items-start gap-2 font-medium cursor-pointer">
                          <input
                            type="checkbox"
                            checked={filesAsIs}
                            onChange={(e) => setFilesAsIs(e.target.checked)}
                            aria-describedby={filesAsIsWarningId}
                            className="mt-0.5"
                            data-testid="sync-files-as-is-accept"
                          />
                          <span>{t('sync.files.asIsAccept')}</span>
                        </label>
                      </div>
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* Step 1: Fields — the mappings and the rules of one object, on
              the fields one describe of it gives both. They were two steps,
              each with its own picker of the same object. */}
            {currentStep === SYNC_STEP.fields && (
              <div className="flex flex-col gap-4" data-testid="sync-fields">
                {/*
                Which object is shown. The step describes one object at a
                time, and every object of the run used to be sent the mappings
                drawn for whichever one happened to be first — so only one
                object could be mapped at all, and the rest were written through
                its fields.
              */}
                {objectEntries.length > 1 && (
                  <div className="flex flex-col gap-1">
                    <label
                      htmlFor="sync-mapped-object"
                      className="text-[10px] uppercase tracking-widest text-text-secondary"
                    >
                      {t('sync.mappingForObject')}
                    </label>
                    <select
                      id="sync-mapped-object"
                      data-testid="sync-mapped-object"
                      value={mappedObject}
                      onChange={(e) => setMappedObject(e.target.value)}
                      className="px-3 py-2 rounded-md text-sm bg-(--sf-bg-input) text-(--sf-text-input) border border-(--sf-border-input) focus:outline-hidden focus:border-sync/50"
                    >
                      {objectEntries.map((entry) => (
                        <option key={entry.objectApiName} value={entry.objectApiName}>
                          {entry.objectApiName}
                        </option>
                      ))}
                    </select>
                    <p className="text-[10px] text-text-secondary">
                      {t('sync.mappingForObjectHint')}
                    </p>
                  </div>
                )}
                {fieldsLoading ? (
                  <div
                    className="flex flex-col gap-(--sf-space-3)"
                    data-testid="sync-fields-skeleton"
                  >
                    <Skeleton variant="text" width="25%" height="1em" />
                    <div className="grid grid-cols-2 gap-(--sf-space-4)">
                      <Skeleton variant="rect" height="200px" />
                      <Skeleton variant="rect" height="200px" />
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-4" data-testid="sync-step-field-mapping">
                    {/* One editor for the mappings: two edited the same list, one
                      of them drawing lines and the other a table. */}
                    <FieldMappingCanvas
                      sourceFields={sourceFields}
                      targetFields={targetFields}
                      mappings={mappings}
                      onAddMapping={handleAddMapping}
                      onRemoveMapping={handleRemoveMapping}
                      onChangeMappingType={handleMappingTypeChange}
                      onAutoMap={() => {
                        const auto = sourceFields
                          .filter((sf) => targetFields.some((tf) => tf.apiName === sf.apiName))
                          .map((sf) => ({
                            sourceField: sf.apiName,
                            targetField: sf.apiName,
                            type: 'direct' as MappingType,
                          }));
                        setMappings(auto);
                      }}
                    />
                  </div>
                )}
                <TransformBuilder
                  rules={transforms}
                  objectApiName={mappedObject}
                  fields={targetFields}
                  fieldsLoading={fieldsLoading}
                  matchField={
                    objectEntries.find((entry) => entry.objectApiName === mappedObject)
                      ?.externalIdField
                  }
                  onAddRule={handleAddTransform}
                  onPickField={handlePickTransformField}
                  onRemoveRule={handleRemoveTransform}
                  onChangeConfig={handleChangeTransformConfig}
                />
              </div>
            )}

            {/* Step 2: Review */}
            {currentStep === SYNC_STEP.review && (
              <div className="flex flex-col gap-3" data-testid="sync-step-review">
                <p className="text-xs text-text-secondary">{t('sync.reviewDesc')}</p>
                {/* Said before it writes: every personal field anonymized; or,
                  unticked in the mode everything, copied as held. */}
                {anonymizes ? (
                  <>
                    <p className="text-xs text-text-primary" data-testid="sync-review-anonymized">
                      {t('sync.anonymize.review')}
                    </p>
                    {copyFiles && (
                      <p
                        className="text-xs text-status-warning"
                        data-testid="sync-review-files-as-is"
                      >
                        {t('sync.files.asIsWarning')}
                      </p>
                    )}
                  </>
                ) : (
                  <CopiedAsHeldNotice module="sync" testId="sync-copied-as-held" />
                )}

                {/* PII scan warnings */}
                {piiWarnings.length > 0 && (
                  <Card data-testid="pii-warnings">
                    <CardHeader
                      title={t('sync.piiWarningTitle', { defaultValue: 'PII Detected' })}
                    />
                    <CardBody>
                      {piiWarnings.map((w) => (
                        <div key={w.objectName} className="text-xs mb-1">
                          <span className="font-medium">{w.objectName}</span>
                          {': '}
                          {w.piiFields.map((f) => f.fieldName).join(', ')}
                        </div>
                      ))}
                    </CardBody>
                  </Card>
                )}
                <div className="flex gap-3 text-xs flex-wrap">
                  {mode === 'delta' && (
                    <Badge variant="info" data-testid="sync-review-delta">
                      {propagateDeletes
                        ? t('syncParts.delta.withDeletes')
                        : t('syncParts.delta.mode')}
                    </Badge>
                  )}
                  {copyFiles && (
                    <Badge variant="info" data-testid="sync-review-files">
                      {t('sync.files.badge')}
                    </Badge>
                  )}
                  <span className="text-text-primary">
                    {t('common.objectCount', { count: objectEntries.length })}
                  </span>
                  <span className="text-text-primary">
                    {t('sync.fieldMappingCount', { count: mappings.length })}
                  </span>
                  <span className="text-text-primary">
                    {t('sync.transformCount', { count: transforms.length })}
                  </span>
                </div>
                {findsHeldRecords && (
                  <p className="text-xs text-text-primary" data-testid="sync-review-held-records">
                    {t('sync.heldRecordsChosen', {
                      choice: t(`sync.conflicts.${conflictStrategy}`),
                    })}
                  </p>
                )}
                <SyncReviewObjects
                  entries={objectEntries}
                  order={writeOrder}
                  orderLoading={writeOrderLoading}
                  orderUnread={writeOrderUnread}
                  saved={configSaved}
                  encrypted={writeOrderEncrypted}
                  filters={writeOrderFilters}
                  {...(writeOrderReadCap !== undefined ? { readCap: writeOrderReadCap } : {})}
                />

                {/* A schedule runs a saved configuration by id, so this is where
                  one is created: the review step holds the configuration the
                  user has just read through. Named as Migration names its
                  own, under the same rule and the same button: the wizard
                  took no name and gave every configuration its pair's. */}
                <Input
                  id={configNameId}
                  label={t('syncParts.savedConfigs.nameLabel')}
                  value={configName}
                  onChange={(e) => setConfigNameDraft(e.target.value)}
                  hint={t('syncParts.savedConfigs.nameHint')}
                  error={configNameRefusal}
                  maxLength={200}
                  data-testid="sync-config-name"
                />
                <div className="flex items-center gap-(--sf-space-2)">
                  <button
                    type="button"
                    className="text-xs px-3 py-1.5 rounded-sm bg-(--sf-button-secondary-bg) text-(--sf-button-secondary-fg) outline-1 -outline-offset-1 outline-(--sf-button-secondary-border) hover:bg-(--sf-button-secondary-hover) disabled:opacity-50"
                    onClick={handleSaveNamed}
                    disabled={!sourceOrgId || !targetOrgId || !configNameUsable}
                    data-testid="sync-save-config"
                  >
                    {t('syncParts.savedConfigs.saveAs')}
                  </button>
                  {configSaved && (
                    <span
                      className="text-[10px] text-text-secondary"
                      data-testid="sync-config-saved"
                    >
                      {t('sync.configSaved')}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Step 3: Execute — a simulation first, if wanted, then the run. */}
            {currentStep === SYNC_STEP.execute && (
              <div className="flex flex-col gap-3" data-testid="sync-step-execute">
                <p className="text-xs text-text-secondary">{t('sync.executeDesc')}</p>
                {/* Stopped on this step: what became of the checkpoint it took
                    first, under the error that says why. */}
                {!busy && (
                  <RewindBeforeRun
                    checkpoint={stoppedCheckpoint}
                    orgId={targetOrgId}
                    beside="run"
                    compact
                    testId="sync-error-checkpoint"
                  />
                )}
                {!busy && wroteBeforeCut && (
                  <p
                    className="text-xs text-status-warning"
                    data-testid="sync-error-wrote-before-cut"
                  >
                    {t('sync.wroteBeforeCut')}
                  </p>
                )}
                {/* While it runs: back on this step afterwards, Run is the
                  wizard's, unless another page opened a saved configuration
                  here (Saved's Open, SFDMU Import's "Open in Sync"): Simulate
                  and Run below are then that configuration's, and it is named. */}
                {((busy && savedRunLabel !== null) || openedConfigLabel !== null) && (
                  <p className="text-xs text-text-primary" data-testid="sync-saved-run">
                    {t('syncParts.savedConfigs.ofSaved', {
                      name: busy && savedRunLabel !== null ? savedRunLabel : openedConfigLabel,
                    })}
                  </p>
                )}
                {/* What each object of the configuration opened does, as Review
                  says it of the wizard's: an imported Delete was one click
                  from its run, and Review, which said it, out of reach. */}
                {!busy && openedConfigEntries !== null && (
                  <SyncReviewObjects
                    entries={openedConfigEntries}
                    matchedOnly={openedConfigMatched}
                    order={writeOrder}
                    orderLoading={writeOrderLoading}
                    orderUnread={writeOrderUnread}
                    saved
                    encrypted={writeOrderEncrypted}
                    filters={writeOrderFilters}
                    {...(writeOrderReadCap !== undefined ? { readCap: writeOrderReadCap } : {})}
                  />
                )}
                {!busy && openedUnread && (
                  <p
                    id={openedUnreadId}
                    className={
                      openedConfigGone ? 'text-xs text-status-error' : 'text-xs text-text-secondary'
                    }
                    role={openedConfigGone ? 'alert' : 'status'}
                    data-testid="sync-opened-unread"
                  >
                    {openedConfigGone
                      ? t('syncParts.savedConfigs.gone')
                      : t('syncParts.savedConfigs.reading')}
                  </p>
                )}
                {/* Files are copied by a saved configuration only: the
                  extension refuses a run and a simulation of one that is not
                  saved, so both wait for the save, and say why. The save is
                  offered right there: the reason sent the user back to the
                  Review step for it. */}
                {!busy && filesNeedSave && (
                  <div className="flex items-center gap-(--sf-space-2)">
                    <p
                      id={filesNeedSaveId}
                      className="text-xs text-status-warning"
                      role="status"
                      data-testid="sync-files-needs-save"
                    >
                      {t('sync.files.needsSave')}
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handleSaveNamed}
                      disabled={!configNameUsable}
                      aria-describedby={filesNeedSaveId}
                      className="shrink-0"
                      data-testid="sync-files-save"
                    >
                      {t('syncParts.savedConfigs.saveAs')}
                    </Button>
                  </div>
                )}
                {/* Files of anonymized records, not accepted as they are:
                  the extension refuses the run and its simulation, so both
                  wait for the box under Files, which is offered from here. */}
                {!busy && filesNeedAsIs && (
                  <div className="flex items-center gap-(--sf-space-2)">
                    <p
                      id={filesNeedAsIsId}
                      className="text-xs text-status-warning"
                      role="status"
                      data-testid="sync-files-as-is-needed"
                    >
                      {t('sync.files.asIsNeeded')}
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setCurrentStep(SYNC_STEP.select)}
                      aria-describedby={filesNeedAsIsId}
                      className="shrink-0"
                      data-testid="sync-files-as-is-open"
                    >
                      {t('sync.files.asIsOpen')}
                    </Button>
                  </div>
                )}
                {/* A rule that names no field would change every field of
                  every record: the extension refuses it, so Simulate and Run
                  wait for its field, which is picked on its row. */}
                {!busy && transformsNeedField && (
                  <div className="flex items-center gap-(--sf-space-2)">
                    <p
                      id={transformsNeedFieldId}
                      className="text-xs text-status-warning"
                      role="status"
                      data-testid="sync-transforms-need-field"
                    >
                      {t('sync.transformNeedsFieldRun')}
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setCurrentStep(SYNC_STEP.fields)}
                      aria-describedby={transformsNeedFieldId}
                      className="shrink-0"
                      data-testid="sync-transforms-pick-field"
                    >
                      {t('sync.transformOpenStep')}
                    </Button>
                  </div>
                )}
                {/* Saved under the name Review holds, which the host refused. */}
                {!busy && filesNeedSave && configNameRefusal && (
                  <p
                    className="text-xs text-status-error"
                    role="alert"
                    data-testid="sync-files-save-refused"
                  >
                    {configNameRefusal}
                  </p>
                )}
                {!busy && (
                  <>
                    {/* The run's gate reads what the target runs as it starts:
                        the box says what muting does, the results what it did. */}
                    <AutomationMuteBox
                      offer="atStart"
                      orgId={targetOrgId}
                      checked={muteAutomation}
                      onChange={setMuteAutomation}
                      org={targetOrgName}
                      testId="sync-mute"
                    />
                    {/* Simulate says its cost, and the run's question again. */}
                    <CheckpointFirstOption
                      checked={checkpointFirst}
                      onChange={setCheckpointFirst}
                      orgId={targetOrgId}
                      costSaid="simulation"
                      estimate={
                        simulation?.checkpoint
                          ? {
                              of: simulation.checkpoint,
                              lead: t('runResults.checkpoint.estimate.lastSimulation'),
                            }
                          : null
                      }
                      testId="sync-checkpoint-first"
                    />
                    <p className="text-xs text-text-secondary">{t('sync.simulation.hint')}</p>
                    <div className="flex items-center gap-(--sf-space-2)">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={handleSimulate}
                        disabled={
                          filesNeedSave || filesNeedAsIs || transformsNeedField || openedUnread
                        }
                        aria-describedby={runHeldBy}
                        data-testid="sync-simulate"
                      >
                        {t('sync.simulation.start')}
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={handleExecute}
                        disabled={
                          filesNeedSave || filesNeedAsIs || transformsNeedField || openedUnread
                        }
                        aria-describedby={runHeldBy}
                        data-testid="sync-run"
                      >
                        {t('sync.runNow')}
                      </Button>
                    </div>
                  </>
                )}
                <ProgressBar
                  value={overallPercent}
                  max={100}
                  label={
                    isSimulating
                      ? t('sync.simulation.running')
                      : isRunning
                        ? t('sync.running')
                        : `${Math.round(overallPercent)}%`
                  }
                  showPercent
                  variant={overallPercent >= 100 ? 'success' : 'default'}
                />
                <ProgressAnnouncer
                  message={t('a11y.progressAnnouncement', {
                    name: t('nav.sync'),
                    percent: Math.round(overallPercent),
                  })}
                  immediate={!busy || overallPercent >= 100}
                  testId="sync-progress-status"
                />
                <div className="text-[10px] text-text-secondary" data-testid="sync-elapsed">
                  {(elapsedMs / 1000).toFixed(1)}s
                </div>
                {busy && runOperationId !== null && (
                  <SyncRunControls
                    operationId={runOperationId}
                    kind={isSimulating ? 'simulation' : 'run'}
                    began={wizardRunBegun === runOperationId}
                  />
                )}
                <SyncGrappePanel />
              </div>
            )}

            {/* Step 4: Results */}
            {currentStep === SYNC_STEP.results && (
              <div className="flex flex-col gap-3" data-testid="sync-step-results">
                {savedRunLabel !== null && (result || simulation) && (
                  <p className="text-xs text-text-primary" data-testid="sync-saved-run">
                    {t('syncParts.savedConfigs.ofSaved', { name: savedRunLabel })}
                  </p>
                )}
                {simulation ? (
                  <PartBoundary data-testid="sync-simulation-failed">
                    <PartSuspense fallback={<SkeletonTable rows={4} columns={4} />}>
                      <SyncSimulationResults
                        simulation={simulation}
                        targetOrg={targetOrgName}
                        pair={{ sourceOrgId, targetOrgId }}
                        onRun={handleExecute}
                      />
                    </PartSuspense>
                  </PartBoundary>
                ) : !result ? (
                  <p className="text-xs text-center text-text-secondary py-4">
                    {t('common.noData')}
                  </p>
                ) : (
                  <SyncRunOutcome
                    result={result}
                    org={targetOrgName}
                    testId="sync-result"
                    next={
                      (result.created || result.checkpoint) && (
                        <>
                          {/* What the run created, and its removal. */}
                          {result.created && (
                            <SyncRunRemoval
                              runId={result.created.runId}
                              testId="sync-result-removal"
                            />
                          )}
                          {/* What the run wrote, read back from the target once asked:
                              nothing of a run that only deleted. */}
                          {result.created && syncRunWroteRecords(result.created) && (
                            <SyncRunVerify
                              runId={result.created.runId}
                              testId="sync-result-verify"
                            />
                          )}
                          {/* What the target's automation did because of it, once asked. */}
                          {result.created && syncRunWroteRecords(result.created) && (
                            <RunReactionPart
                              module="sync"
                              runId={result.created.runId}
                              testId="sync-result-reaction"
                            />
                          )}
                          {/* Under the removal, which takes back what the run wrote
                              alone: the rewind takes back everything since. */}
                          <RewindBeforeRun
                            checkpoint={result.checkpoint}
                            orgId={targetOrgId}
                            beside="run"
                            muted={result.mutedAutomation !== undefined}
                            testId="sync-result-checkpoint"
                          />
                        </>
                      )
                    }
                  >
                    {/* What the run muted of the target's automation, when the
                        box beside Run was ticked. */}
                    <MutedAutomationResult
                      muted={result.mutedAutomation}
                      org={targetOrgName}
                      testId="sync-result-muted"
                    />
                    {result.objectResults.some((obj) => obj.files) && (
                      <SyncFilesSummary
                        outcomes={result.objectResults.flatMap((obj) =>
                          obj.files ? [obj.files] : [],
                        )}
                        testId="sync-result-files"
                      />
                    )}
                    {/* The emails and phone numbers it wrote, said once for the
                        run as a Forge run says them: no refusal of any object. */}
                    {result.contactPoints && (
                      <ForgeContactPointsResult report={result.contactPoints} />
                    )}
                    {/* And what it anonymized before it wrote: names and counts. */}
                    {result.anonymization && (
                      <SyncAnonymizedLine
                        report={result.anonymization}
                        testId="sync-result-anonymized"
                      />
                    )}
                    {/* And the objects it matched and never wrote. */}
                    <SyncMatchedOnlyLines
                      matched={result.matched}
                      testId="sync-result-matched-only"
                    />
                    <SyncRelatedLines related={result.related} testId="sync-result-related" />
                    {result.objectResults.map((obj) => (
                      <Card key={obj.objectApiName}>
                        <CardHeader
                          title={obj.objectApiName}
                          subtitle={`${t(`syncParts.operations.${obj.operation}`)} — ${obj.success}/${obj.processed}`}
                        />
                        {(readCutOf(result, obj.objectApiName) !== undefined ||
                          obj.delta ||
                          obj.files ||
                          (obj.alreadyCopied ?? 0) > 0 ||
                          (obj.alreadyLinked ?? 0) > 0 ||
                          obj.matchKey ||
                          obj.standardPricebookMatched ||
                          hasWrittenLines(obj) ||
                          (obj.currenciesReplaced?.length ?? 0) > 0 ||
                          (obj.pricesSettled?.length ?? 0) > 0 ||
                          syncNotesOf(obj).length > 0) && (
                          <CardBody>
                            {/* Read up to the bound: the run copied part of
                                the object, which is why it is partial. */}
                            <SyncReadCutLine
                              cap={readCutOf(result, obj.objectApiName)}
                              testId={`sync-result-read-cut-${obj.objectApiName}`}
                            />
                            {/* No refusal: said beside the object's other lines. */}
                            {obj.standardPricebookMatched && (
                              <SyncPricebookLine
                                testId={`sync-result-pricebook-${obj.objectApiName}`}
                              />
                            )}
                            {obj.delta && (
                              <SyncDeltaLine
                                delta={obj.delta}
                                testId={`sync-result-delta-${obj.objectApiName}`}
                              />
                            )}
                            {/* What the read of its key found: updated, created, refused. */}
                            {obj.matchKey && (
                              <SyncMatchKeyLine
                                matchKey={obj.matchKey}
                                testId={`sync-result-match-key-${obj.objectApiName}`}
                              />
                            )}
                            {/* Not inserted a second time: an earlier run copied them. */}
                            {obj.alreadyCopied !== undefined && obj.alreadyCopied > 0 && (
                              <SyncAlreadyCopiedLine
                                count={obj.alreadyCopied}
                                testId={`sync-result-copied-${obj.objectApiName}`}
                              />
                            )}
                            {/* Nor those it linked to records the target held: no run copied them. */}
                            {obj.alreadyLinked !== undefined && obj.alreadyLinked > 0 && (
                              <SyncAlreadyCopiedLine
                                count={obj.alreadyLinked}
                                linked
                                copies={obj.alreadyLinkedToCopies}
                                testId={`sync-result-linked-${obj.objectApiName}`}
                              />
                            )}
                            {obj.files && (
                              <SyncFilesLine
                                files={obj.files}
                                testId={`sync-result-files-${obj.objectApiName}`}
                              />
                            )}
                            {/* Linked rather than written, or written without a
                                lookup: no refusal either. */}
                            <SyncWrittenLines
                              result={obj}
                              testId={`sync-result-written-${obj.objectApiName}`}
                              stillRan={stillRanOf(result.mutedAutomation)}
                            />
                            {/* No refusal either: said as the run's history says them. */}
                            {obj.currenciesReplaced && obj.currenciesReplaced.length > 0 && (
                              <ForgeCurrenciesResult entries={obj.currenciesReplaced} />
                            )}
                            {obj.pricesSettled && obj.pricesSettled.length > 0 && (
                              <PriceCurrenciesResult entries={obj.pricesSettled} />
                            )}
                            <SyncObjectNotes
                              result={obj}
                              testId={`sync-result-notes-${obj.objectApiName}`}
                            />
                          </CardBody>
                        )}
                      </Card>
                    ))}
                  </SyncRunOutcome>
                )}
                {/* What comes next. The wizard's buttons are gone on this
                  step, and nothing else was offered: no other sync, and no
                  way to the run's history entry, which Quick Sync has. A
                  simulation is written nowhere, History included. */}
                {(result || simulation) && (
                  <div className="flex flex-wrap justify-end gap-(--sf-space-2) pt-2">
                    {result && !busy && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          useSyncHistoryStore.getState().openRun(result.operationId);
                          setActiveTab('history');
                        }}
                        data-testid="sync-see-in-history"
                      >
                        {t('sync.seeInHistory')}
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleNewSync}
                      disabled={busy}
                      data-testid="sync-new-sync"
                    >
                      {t('sync.newSync')}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </SyncWizard>
        )}
        {/* End of sync tab content */}
      </div>
    </div>
  );
};
