import { Suspense } from 'react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SyncExecutionResult, SyncSimulationResult } from '@sandforge/shared';

/**
 * When the Sync page loads its tabs past Sync, and Quick Sync's flow. The
 * stand-ins note when their module is evaluated: the page imported them up
 * front, so every panel showing Sync parsed the cron builder, the History,
 * Conflicts and Real-Time tables and the virtual list under them before its
 * Sync tab, and Quick Sync's three steps for a flow its card opens.
 */
const evaluated = new Set<string>();

/** Each panel's module, by its export, and what stands for it. */
const STAND_INS = {
  SyncSchedulePanel: <div data-testid="schedules">schedules</div>,
  SyncHistoryPanel: <div data-testid="history">history</div>,
  RealTimeSyncPanel: <div data-testid="realtime">realtime</div>,
  ConflictListPanel: <div data-testid="conflicts">conflicts</div>,
  'QuickSync/QuickSyncFlow': <div data-testid="quick-sync">quick sync</div>,
  SyncSimulationResults: <div data-testid="simulated">simulated</div>,
  SyncRunResult: <div data-testid="run-result">run result</div>,
  ConflictResolutionPanel: <div data-testid="conflict">conflict</div>,
} as const;

/*
 * The panels as a page just opened has them: none in yet. A module comes once
 * for as long as its registry lasts, so each test has a registry of its own,
 * whichever test drew the same panel before it.
 */
let panels: typeof import('./syncPanels');
beforeEach(async () => {
  vi.resetModules();
  evaluated.clear();
  for (const [module, drawn] of Object.entries(STAND_INS)) {
    const name = module.split('/').at(-1)!;
    vi.doMock(`./${module}`, () => {
      evaluated.add(name);
      return { [name]: () => drawn };
    });
  }
  panels = await import('./syncPanels');
});

describe('syncPanels', () => {
  it('loads the Saved tab only once it is drawn', async () => {
    const { SyncSchedulePanel } = panels;
    expect([...evaluated]).toEqual([]);

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <SyncSchedulePanel onOpenConfig={() => undefined} runDisabled={false} />
      </Suspense>,
    );

    expect(screen.getByTestId('loading')).toBeDefined();
    expect(await screen.findByTestId('schedules')).toBeDefined();
    expect([...evaluated]).toEqual(['SyncSchedulePanel']);
  });

  it('loads the History, Real-Time and Conflicts tabs only once each is drawn', async () => {
    const { SyncHistoryPanel, RealTimeSyncPanel, ConflictListPanel, ConflictResolutionPanel } =
      panels;
    const { unmount } = render(
      <Suspense fallback={<div data-testid="loading" />}>
        <SyncHistoryPanel />
      </Suspense>,
    );
    expect(await screen.findByTestId('history')).toBeDefined();
    expect(evaluated.has('RealTimeSyncPanel')).toBe(false);
    expect(evaluated.has('ConflictListPanel')).toBe(false);
    unmount();

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <RealTimeSyncPanel sourceOrgId="org-1" targetOrgId="org-2" />
        <ConflictListPanel />
      </Suspense>,
    );
    expect(await screen.findByTestId('realtime')).toBeDefined();
    expect(await screen.findByTestId('conflicts')).toBeDefined();
    // A conflict's decision is drawn once one is picked in the list.
    expect(evaluated.has('ConflictResolutionPanel')).toBe(false);
    expect(ConflictResolutionPanel).toBeDefined();
  });

  it('loads Quick Sync’s flow only once its card opens it', async () => {
    const { QuickSyncFlow } = panels;
    expect(evaluated.has('QuickSyncFlow')).toBe(false);

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <QuickSyncFlow
          onBack={() => undefined}
          onPairChange={() => undefined}
          onOpenInWizard={() => undefined}
          onOpenHistory={() => undefined}
        />
      </Suspense>,
    );

    expect(screen.getByTestId('loading')).toBeDefined();
    expect(await screen.findByTestId('quick-sync')).toBeDefined();
    expect(evaluated.has('QuickSyncFlow')).toBe(true);
  });

  it('loads a simulation’s results only once one has answered', async () => {
    const { SyncSimulationResults } = panels;
    expect(evaluated.has('SyncSimulationResults')).toBe(false);

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <SyncSimulationResults
          simulation={{} as SyncSimulationResult}
          targetOrg="TGT-DEV"
          onRun={() => undefined}
        />
      </Suspense>,
    );

    expect(screen.getByTestId('loading')).toBeDefined();
    expect(await screen.findByTestId('simulated')).toBeDefined();
  });

  it('loads a run’s results only once one has ended', async () => {
    const { SyncRunResult } = panels;
    expect(evaluated.has('SyncRunResult')).toBe(false);

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <SyncRunResult result={{} as SyncExecutionResult} targetOrg="TGT-DEV" targetOrgId="org-2" />
      </Suspense>,
    );

    expect(screen.getByTestId('loading')).toBeDefined();
    expect(await screen.findByTestId('run-result')).toBeDefined();
  });
});
