import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/**
 * Which pages a panel loads. Each stand-in page notes when its module is
 * evaluated: a router that imports its pages up front evaluates all of them
 * the moment it is imported, which is what every panel paid for — Forge,
 * Monitor's charts and Reports' graph included — before showing one page.
 */
const evaluated = new Set<string>();

function stand(route: string, exportName: string) {
  evaluated.add(route);
  return { [exportName]: () => <div data-testid={`page-${route}`}>{route}</div> };
}

/*
 * Each test starts as a panel does, none of them in yet: a module comes once
 * for as long as its registry lasts, so each has a registry of its own.
 */
let PanelRouter: (typeof import('./PanelRouter'))['PanelRouter'];
beforeEach(async () => {
  vi.resetModules();
  evaluated.clear();
  vi.doMock('./pages/Home/HomePage', () => stand('home', 'HomePage'));
  vi.doMock('./pages/OrgManager/OrgManagerPage', () => stand('orgs', 'OrgManagerPage'));
  vi.doMock('./pages/Forge/ForgePage', () => stand('forge', 'ForgePage'));
  vi.doMock('./pages/Frozen/FrozenPage', () => stand('frozen', 'FrozenPage'));
  vi.doMock('./pages/Checkpoint/CheckpointPage', () => stand('checkpoint', 'CheckpointPage'));
  vi.doMock('./pages/Monitor/MonitorPage', () => stand('monitor', 'MonitorPage'));
  vi.doMock('./pages/Compare/ComparePage', () => stand('compare', 'ComparePage'));
  vi.doMock('./pages/DataOps/DataOpsPage', () => stand('dataops', 'DataOpsPage'));
  vi.doMock('./pages/Automation/AutomationPage', () => stand('automation', 'AutomationPage'));
  vi.doMock('./pages/Migration/MigrationPage', () => stand('migration', 'MigrationPage'));
  vi.doMock('./pages/Reports/ReportsContainer', () => stand('reports', 'ReportsContainer'));
  vi.doMock('./pages/Settings/SettingsPage', () => stand('settings', 'SettingsPage'));
  vi.doMock('./pages/Help/HelpPage', () => stand('help', 'HelpPage'));
  vi.doMock('./pages/Seed/SeedPage', () => stand('seed', 'SeedPage'));
  vi.doMock('./pages/Sync/SyncPage', () => stand('sync', 'SyncPage'));
  vi.doMock('./pages/Autopilot/AutopilotPage', () => stand('autopilot', 'AutopilotPage'));
  vi.doMock('./pages/AI/AIPage', () => stand('ai', 'AIPage'));
  ({ PanelRouter } = await import('./PanelRouter'));
});

describe('PanelRouter loading', () => {
  it('loads no page until a route is shown, then the page of that route only', async () => {
    expect([...evaluated]).toEqual([]);

    const { rerender } = render(<PanelRouter moduleId="orgs" />);
    expect(screen.getByTestId('panel-loading').getAttribute('aria-busy')).toBe('true');
    expect(await screen.findByTestId('page-orgs')).toBeDefined();
    expect([...evaluated]).toEqual(['orgs']);

    // A panel navigated to another module loads that one when it is shown.
    rerender(<PanelRouter moduleId="forge" />);
    expect(await screen.findByTestId('page-forge')).toBeDefined();
    expect([...evaluated].sort()).toEqual(['forge', 'orgs']);
  });

  it('mounts the Checkpoints page on its route', async () => {
    render(<PanelRouter moduleId="checkpoint" />);
    expect(await screen.findByTestId('page-checkpoint')).toBeDefined();
    expect(screen.queryByTestId('panel-unknown')).toBeNull();
  });
});
