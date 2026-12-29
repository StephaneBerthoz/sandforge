import { Suspense } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SyncExecutionResult, SyncSimulationResult } from '@sandforge/shared';

/**
 * Quick Sync's flow fetched ahead, in a file of its own: its stand-in notes
 * when its module is evaluated, which happens once a file, and a flow drawn
 * by another test would be in before this one fetches it.
 */
const evaluated = vi.hoisted(() => new Set<string>());

vi.mock('./QuickSync/QuickSyncFlow', () => {
  evaluated.add('QuickSyncFlow');
  return { QuickSyncFlow: () => <div data-testid="quick-sync">quick sync</div> };
});

vi.mock('./SyncSimulationResults', () => {
  evaluated.add('SyncSimulationResults');
  return { SyncSimulationResults: () => <div data-testid="simulated">simulated</div> };
});

vi.mock('./SyncRunResult', () => {
  evaluated.add('SyncRunResult');
  return { SyncRunResult: () => <div data-testid="run-result">run result</div> };
});

import {
  QuickSyncFlow,
  SyncRunResult,
  SyncSimulationResults,
  preloadQuickSyncFlow,
  preloadRunResult,
  preloadSimulationResults,
} from './syncPanels';

describe('preloadQuickSyncFlow', () => {
  /*
   * Loaded at the card's click, the flow suspended once however soon its
   * chunk came: the card and the wizard gave way to a skeleton for some
   * 300 ms, then to the flow and the ribbon of its two orgs. Fetched ahead and
   * loaded once, it is drawn at once.
   */
  it('draws Quick Sync’s flow fetched ahead the first time it is asked for, without its fallback', async () => {
    expect(evaluated.has('QuickSyncFlow')).toBe(false);
    preloadQuickSyncFlow();
    await vi.waitFor(() => expect(evaluated.has('QuickSyncFlow')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <QuickSyncFlow onBack={() => undefined} />
      </Suspense>,
    );

    expect(screen.queryByTestId('loading')).toBeNull();
    expect(screen.getByTestId('quick-sync')).toBeDefined();
  });
});

describe('preloadSimulationResults', () => {
  it('draws what a simulation found, fetched ahead, as soon as it answers, without its fallback', async () => {
    expect(evaluated.has('SyncSimulationResults')).toBe(false);
    preloadSimulationResults();
    await vi.waitFor(() => expect(evaluated.has('SyncSimulationResults')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <SyncSimulationResults
          simulation={{} as SyncSimulationResult}
          targetOrg="TGT-DEV"
          onRun={() => undefined}
        />
      </Suspense>,
    );

    expect(screen.queryByTestId('loading')).toBeNull();
    expect(screen.getByTestId('simulated')).toBeDefined();
  });
});

describe('preloadRunResult', () => {
  it('draws what a run did, fetched ahead, as soon as it ends, without its fallback', async () => {
    expect(evaluated.has('SyncRunResult')).toBe(false);
    preloadRunResult();
    await vi.waitFor(() => expect(evaluated.has('SyncRunResult')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <SyncRunResult result={{} as SyncExecutionResult} targetOrg="TGT-DEV" targetOrgId="org-2" />
      </Suspense>,
    );

    expect(screen.queryByTestId('loading')).toBeNull();
    expect(screen.getByTestId('run-result')).toBeDefined();
  });
});
