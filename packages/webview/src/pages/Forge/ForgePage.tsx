import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeConfig } from '@sandforge/shared';
import { AnimatePresence, m } from 'framer-motion';
import { pageTransition } from '../../motion/presets';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore, type NavigationIntent } from '../../stores/useAppStore';
import { EmptyState } from '../../components/ui/EmptyState';
import { ForgeInput } from './ForgeInput';
import {
  ForgeDiscovery,
  ForgeExecution,
  ForgeResults,
  ForgeReview,
  preloadStepsAfter,
} from './forgeSteps';
import { LazyOrgRibbon } from '../../components/ui/lazyOrgRibbon';
import { ribbonOrg } from '../../components/ui/ribbonOrg';
import { PageHeader } from '../../components/ui/PageHeader';
import { ProgressAnnouncer } from '../../components/ui/ProgressBar';
import { useFocusOnChange } from '../../hooks/useFocusOnChange';
import { PartBoundary } from '../../components/ui/PartBoundary';
import { ModuleHowTo } from '../../components/ui/ModuleHowTo';
import { ForgePhaseSteps } from './ForgePhaseSteps';
import { PartSuspense } from '../../components/ui/PartSuspense';
// Listens for a run refused at its gate, whichever screen sent it: before the first one starts.
import './runGate';

/** Forge phase variants for AnimatePresence transitions. */
const variants = pageTransition(1);

/**
 * The run a record handed over by Home starts: that record, read from the
 * org Home had selected, at the depth and with the options a new run starts
 * with.
 *
 * @param recordId - The record's id, as Home parsed it.
 * @param sourceOrgId - The org Home had selected, or '' when none was.
 */
function handedOverRun(recordId: string, sourceOrgId: string): ForgeConfig {
  return {
    inputMode: 'record',
    recordId,
    depth: 'direct',
    sourceOrgId,
    targetOrgId: '',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  };
}

/**
 * Hand the form the table Compare's Data section names, between its two
 * orgs: the input opens on a query of all its records. Only from the input
 * or a finished run's results: a run discovered, reviewed or under way stays
 * on screen as it was.
 */
function handOverTable(intent: Omit<NavigationIntent, 'route'>): void {
  const { forgeTable, sourceOrgId, targetOrgId } = intent;
  if (!forgeTable || !sourceOrgId || !targetOrgId) return;
  const forge = useForgeStore.getState();
  if (forge.phase !== 'input' && forge.phase !== 'results') return;
  forge.handOverTable({ objectApiName: forgeTable, sourceOrgId, targetOrgId });
}

/**
 * Forge page orchestrator.
 * Routes to the correct sub-view based on the current forge phase.
 */
export const ForgePage: React.FC = () => {
  const { t } = useTranslation();
  const phase = useForgeStore((s) => s.phase);
  const stoppedAt = useForgeStore((s) => s.stoppedAt);
  const reviewSkipped = useForgeStore((s) => s.reviewSkipped);
  const sourceOrgId = useForgeStore((s) => s.config?.sourceOrgId);
  const targetOrgId = useForgeStore((s) => s.config?.targetOrgId);
  const setStoppedAt = useForgeStore((s) => s.setStoppedAt);
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const navigate = useAppStore((s) => s.navigate);

  /*
   * Home's hero hands over the record the user typed, read once on open. The
   * run starts from it before the input step renders: the step takes the
   * record from the config it finds as it mounts, as it took the one Home
   * used to write into this store itself.
   */
  const navigationIntent = useAppStore((s) => s.navigationIntent);
  const clearNavigationIntent = useAppStore((s) => s.clearNavigationIntent);
  const [intent] = useState(() => {
    if (navigationIntent?.route !== 'forge') return null;
    if (navigationIntent.recordId) {
      useForgeStore
        .getState()
        .setConfig(handedOverRun(navigationIntent.recordId, navigationIntent.sourceOrgId ?? ''));
    }
    handOverTable(navigationIntent);
    return navigationIntent;
  });
  useEffect(() => {
    if (intent) clearNavigationIntent();
  }, [intent, clearNavigationIntent]);

  // Said once: coming back to the page must not repeat the stop.
  useEffect(() => () => setStoppedAt(null), [setStoppedAt]);

  // The steps the run can reach next are fetched while this one is read.
  useEffect(() => {
    preloadStepsAfter(phase);
  }, [phase]);

  /*
   * Each phase is drawn in place of the last, and the button that moved on —
   * Discover, Continue to Review, Execute, Back — goes with it: the keyboard is
   * handed to the phase, named after it, as the wizard hands it its step. Only
   * from nowhere or from inside the page: a dialog keeps it.
   */
  const pageRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<HTMLDivElement>(null);
  useFocusOnChange(phaseRef, phase, { scope: pageRef });

  /*
   * Review opens at its top, once the step before it has left. The panel stays
   * where that step was scrolled to: Review opened with its header and its two
   * orgs out of sight, and went further up as each of its answers came in. From
   * Review on, a run and its return keep the scroll: it is drawn in place.
   */
  const drawn = useRef(phase);
  const openReviewAtItsTop = (): void => {
    const before = drawn.current;
    drawn.current = phase;
    if (phase !== 'review' || (before !== 'input' && before !== 'discovery')) return;
    const panel = pageRef.current?.closest('main');
    if (panel) panel.scrollTop = 0;
  };

  // The selected org is the source the page opens on, and no more: removed
  // later on, it takes neither a run between two others off the screen, nor
  // what was typed in the form.
  const [opened, setOpened] = useState(false);
  if (selectedOrgId && !opened) setOpened(true);

  if ((!selectedOrgId && !opened) || orgs.length === 0) {
    const noOrgs = orgs.length === 0;
    return (
      <EmptyState
        module="forge"
        title={t('nav.forge')}
        description={t('moduleSummary.forge')}
        steps={[
          noOrgs ? t('emptyState.connectViaSfdx') : t('forge.emptyState.step1Select'),
          t('forge.emptyState.step2'),
          t('forge.emptyState.step3'),
          t('forge.emptyState.step4'),
          t('forge.emptyState.step5'),
        ]}
        actionLabel={noOrgs ? t('emptyState.connectOrg') : t('emptyState.selectOrgCta')}
        onAction={() => navigate('orgs')}
      />
    );
  }

  return (
    <div ref={pageRef} className="flex flex-col gap-4 p-4" data-testid="forge-page">
      <PageHeader title={t('nav.forge')} subtitle={t('moduleSummary.forge')} icon="flame" />
      <ForgePhaseSteps phase={phase} reviewSkipped={reviewSkipped} />
      {/* From Review on the two orgs are settled, and the discovery's pickers
          gone: where the run copies from, and where it writes, stays said,
          over the How to as on Sync and Autopilot. Under it, the ribbon came
          past a How to already read, some 210 pixels before the run's
          sentence. Waited for on its own: the step is not held for it, and
          the input, which draws none, does not fetch it. */}
      {phase !== 'input' && phase !== 'discovery' && (
        <PartSuspense fallback={null}>
          <LazyOrgRibbon
            source={ribbonOrg(orgs, sourceOrgId)}
            target={ribbonOrg(orgs, targetOrgId)}
          />
        </PartSuspense>
      )}
      <ModuleHowTo module="forge" pastFirstStep={phase !== 'input'} />
      {/* A finished run is spoken from the results screen. One an error or an
          abort stopped stays on the execution screen, which the page can
          leave and come back to: this region outlives it, and says where the
          run stopped. */}
      <ProgressAnnouncer
        message={
          stoppedAt === null
            ? ''
            : t('a11y.runStopped', { name: t('nav.forge'), percent: stoppedAt })
        }
        immediate
        testId="forge-run-stopped-status"
      />
      <div
        ref={phaseRef}
        role="group"
        aria-label={t(`forge.phaseName.${phase}`)}
        tabIndex={-1}
        data-testid="forge-phase"
      >
        <AnimatePresence mode="wait" onExitComplete={openReviewAtItsTop}>
          <m.div key={phase} variants={variants} initial="enter" animate="center" exit="exit">
            {phase === 'input' && <ForgeInput />}
            {/* A step past the input comes in a chunk of its own, read from
                the extension's folder in a few milliseconds. One that cannot
                be read is said in its place: the execution step's chunk is
                asked for once the run has started, and the run goes on
                writing whether or not its screen loads. */}
            <PartBoundary
              note={phase === 'execution' ? t('errorBoundary.runGoesOn') : undefined}
              data-testid="forge-step-failed"
            >
              <PartSuspense fallback={<div aria-busy="true" data-testid="forge-step-loading" />}>
                {phase === 'discovery' && <ForgeDiscovery />}
                {phase === 'review' && <ForgeReview />}
                {phase === 'execution' && <ForgeExecution />}
                {phase === 'results' && <ForgeResults />}
              </PartSuspense>
            </PartBoundary>
          </m.div>
        </AnimatePresence>
      </div>
    </div>
  );
};
