import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from 'i18next';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg } from '@sandforge/shared';
import './i18n';
import { useFavoritesStore } from './stores/useFavoritesStore';
import { useOrgStore } from './stores/useOrgStore';
import { useRecentOpsStore } from './stores/useRecentOpsStore';

/*
 * The launcher's Activity line: the run in flight, else the last run that
 * wrote to the org selected, as this machine's audit trail keeps it. The
 * side bar asks the extension on its raw lane, never through the broker.
 */

const host = vi.hoisted(() => {
  const posted: Array<{ type?: string; payload?: { orgId?: string; route?: string } }> = [];
  const api = {
    postMessage: (message: { type?: string; payload?: { orgId?: string; route?: string } }) => {
      posted.push(message);
    },
    getState: () => undefined,
    setState: () => undefined,
  };
  return { posted, api };
});

vi.mock('./hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

import { SidePanel } from './SidePanel';

const NOW = Date.parse('2026-12-03T14:00:00.000Z');

function org(overrides: Partial<SalesforceOrg>): SalesforceOrg {
  return {
    id: 'org-1',
    alias: 'DevSandbox',
    username: 'dev@example.com',
    instanceUrl: 'https://example.my.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.MEDIUM,
    appearance: { color: '#4a9eff', icon: '', position: 0 },
    metadata: { apiVersion: '66.0', edition: 'Enterprise Edition' },
    status: 'connected',
    lastConnected: '2026-10-01T09:00:00.000Z',
    tags: [],
    ...overrides,
  };
}

const DEV = org({});
const QA = org({ id: 'org-2', alias: 'QASandbox', orgId: '00D000000000002' });

function fromExtension(data: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

/** The orgs the side bar asked the last run of, in order. */
const asked = (): Array<string | undefined> =>
  host.posted
    .filter((message) => message.type === 'sidebar:requestLastRun')
    .map((message) => message.payload?.orgId);

describe('SidePanel — the Activity line', () => {
  beforeEach(async () => {
    host.posted.length = 0;
    useRecentOpsStore.setState({ ops: [] });
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    useFavoritesStore.setState({ favorites: [] });
    await i18n.changeLanguage('en');
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the last run that wrote to the org selected, from the trail, once the view is rebuilt', () => {
    // The line read the runs this view had seen: rebuilt at each reveal or
    // reload, it said nothing of a seed that had just filled the org.
    render(<SidePanel />);
    fromExtension({
      type: 'org:list:response',
      payload: { orgs: [DEV, QA], selectedOrgId: DEV.id },
    });
    expect(asked()).toEqual([DEV.id]);

    fromExtension({
      type: 'sidebar:lastRun',
      payload: {
        orgId: DEV.id,
        run: {
          id: 'e-1',
          module: 'seed',
          outcome: 'partial',
          timestamp: new Date(NOW - 2 * 3_600_000).toISOString(),
        },
      },
    });

    const line = screen.getByTestId('sidepanel-last-op');
    expect(line).toHaveTextContent('Seed · Partial');
    expect(line).toHaveTextContent('2h ago');
    fireEvent.click(line);
    expect(host.posted.at(-1)).toEqual({ type: 'sidebar:navigate', payload: { route: 'seed' } });
  });

  it('says what the run did when its module does not: a masking and a restore both read "DataOps"', () => {
    render(<SidePanel />);
    fromExtension({
      type: 'org:list:response',
      payload: { orgs: [DEV, QA], selectedOrgId: DEV.id },
    });
    fromExtension({
      type: 'sidebar:lastRun',
      payload: {
        orgId: DEV.id,
        run: {
          id: 'e-1',
          action: 'anonymize_execute',
          module: 'dataops',
          outcome: 'success',
          timestamp: new Date(NOW - 60_000).toISOString(),
        },
      },
    });

    expect(screen.getByTestId('sidepanel-last-op')).toHaveTextContent(
      'Masking · DataOps · Succeeded',
    );
  });

  it('shows no last run when the extension says the org has none, whatever this view saw of another', () => {
    useRecentOpsStore.setState({
      ops: [{ id: 'op-1', type: 'compare', label: 'Compare', status: 'success', timestamp: NOW }],
    });
    render(<SidePanel />);
    fromExtension({ type: 'org:list:response', payload: { orgs: [DEV], selectedOrgId: DEV.id } });
    expect(screen.getByTestId('sidepanel-last-op')).toHaveTextContent('Compare');

    fromExtension({ type: 'sidebar:lastRun', payload: { orgId: DEV.id } });

    expect(screen.queryByTestId('sidepanel-last-op')).toBeNull();
  });

  it('keeps the run in flight first, and lets go of an answer of another org', () => {
    useRecentOpsStore.setState({
      ops: [{ id: 'op-2', type: 'sync', label: 'Sync', status: 'running', timestamp: NOW }],
    });
    render(<SidePanel />);
    fromExtension({
      type: 'org:list:response',
      payload: { orgs: [DEV, QA], selectedOrgId: DEV.id },
    });
    fromExtension({
      type: 'sidebar:lastRun',
      payload: {
        orgId: QA.id,
        run: { id: 'e-1', module: 'forge', timestamp: new Date(NOW).toISOString() },
      },
    });

    expect(screen.getByTestId('sidepanel-running-op')).toHaveTextContent('Sync');
    expect(screen.queryByTestId('sidepanel-last-op')).toBeNull();
  });

  it('says the last run this view saw when the trail could not be read, not that there was none', () => {
    useRecentOpsStore.setState({
      ops: [{ id: 'op-1', type: 'compare', label: 'Compare', status: 'success', timestamp: NOW }],
    });
    render(<SidePanel />);
    fromExtension({ type: 'org:list:response', payload: { orgs: [DEV], selectedOrgId: DEV.id } });

    fromExtension({ type: 'sidebar:lastRun', payload: { orgId: DEV.id, unread: true } });

    expect(screen.getByTestId('sidepanel-last-op')).toHaveTextContent('Compare');
  });

  it('leads with Forge, as Home does, on a Developer Edition whose runs could not be read', () => {
    // Read as "no run wrote to it", the launcher offered to fill an org that
    // may hold a clone, beside a Home that led with Forge.
    const own = org({ id: 'org-3', alias: 'DevEd', orgType: 'Developer' });
    render(<SidePanel />);
    fromExtension({
      type: 'org:list:response',
      payload: { orgs: [DEV, own], selectedOrgId: own.id },
    });
    fromExtension({ type: 'sidebar:lastCheckpoint', payload: { orgId: own.id } });

    fromExtension({ type: 'sidebar:lastRun', payload: { orgId: own.id, unread: true } });
    expect(screen.queryByTestId('sidepanel-seed-hero')).toBeNull();
    expect(screen.getByTestId('sidepanel-forge')).toBeInTheDocument();

    fromExtension({ type: 'sidebar:lastRun', payload: { orgId: own.id } });
    expect(screen.getByTestId('sidepanel-seed-hero')).toBeInTheDocument();
  });

  it('asks again each minute, and once a run of this window ends', () => {
    useRecentOpsStore.setState({
      ops: [{ id: 'op-2', type: 'sync', label: 'Sync', status: 'running', timestamp: NOW }],
    });
    render(<SidePanel />);
    fromExtension({ type: 'org:list:response', payload: { orgs: [DEV], selectedOrgId: DEV.id } });
    expect(asked()).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(asked()).toHaveLength(2);

    act(() => {
      useRecentOpsStore.getState().updateOp('op-2', { status: 'success' });
    });
    expect(asked()).toHaveLength(3);
  });
});
