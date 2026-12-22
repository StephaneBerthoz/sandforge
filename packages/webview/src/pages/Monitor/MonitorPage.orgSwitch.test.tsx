import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { sandboxOrg, settle } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { MonitorPage } from './MonitorPage';

/*
 * The dashboard as another org is picked, with the hooks that ask the
 * extension: whose figures stand under whose name, and until when.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

/** What the extension reads of an org, its instance naming it. */
function readOf(instanceName: string): Record<string, unknown> {
  return {
    limits: [
      { name: 'DailyApiRequests', max: 100_000, remaining: 877, usedPercent: 99 },
      { name: 'DataStorageMB', max: 1000, remaining: 100, usedPercent: 90 },
    ],
    jobs: [],
    jobInsights: [],
    healthScore: 10,
    orgInfo: {
      edition: 'Unlimited Edition',
      instanceName,
      apiVersion: '62.0',
      orgId: 'org-id',
    },
    lastUpdated: new Date().toISOString(),
  };
}

/** Another org picked from the header, by the click a person makes. */
function pick(orgId: string): void {
  fireEvent.click(screen.getByTestId('monitor-org'));
  fireEvent.click(screen.getByTestId(`monitor-org-option-${orgId}`));
}

describe('MonitorPage as another org is picked', () => {
  beforeEach(async () => {
    host.clear();
    useOrgStore.setState({
      orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
      selectedOrgId: 'org-1',
    });
    render(<MonitorPage />);
    await settle();
    host.answerLast('monitor:refresh', 'monitor:data', readOf('EU45S'));
    await settle();
  });
  afterEach(() => {
    cleanup();
  });

  it('shows no figure of the last org while the new one is read, then its own', async () => {
    expect(document.body.textContent).toContain('EU45S');

    pick('org-2');
    await settle();

    expect(document.body.textContent).not.toContain('EU45S');
    expect(screen.getByTestId('monitor-loading')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('dev');
    expect(host.sent('monitor:refresh').at(-1)?.payload).toEqual({ orgId: 'org-2' });

    host.answerLast('monitor:refresh', 'monitor:data', readOf('EU12S'));
    await settle();

    expect(document.body.textContent).toContain('EU12S');
    expect(document.body.textContent).not.toContain('EU45S');
  });

  it('keeps the picker, and the keyboard on it, while the org it picked is read', async () => {
    const picker = screen.getByTestId('monitor-org');
    pick('org-2');
    picker.focus();
    await settle();

    expect(screen.getByTestId('monitor-loading')).toContainElement(picker);
    expect(document.activeElement).toBe(picker);
  });

  it('says the read failed, with no figure of either org, when the new one cannot be read', async () => {
    pick('org-2');
    await settle();
    host.answerLast('monitor:refresh', 'monitor:error', { message: 'The session expired' });
    await settle();

    expect(screen.getByTestId('monitor-error')).toBeVisible();
    expect(document.body.textContent).not.toContain('EU45S');
    // Nothing read is not a limit of 0, nor an org with no job.
    expect(screen.queryByTestId('kpi-row')).toBeNull();
    expect(document.body.textContent).not.toContain('No recent jobs');
    expect(screen.getByTestId('monitor-job-insights-unknown')).toBeVisible();
  });

  it('keeps Retry in place while the org that could not be read is read again', async () => {
    pick('org-2');
    await settle();
    host.answerLast('monitor:refresh', 'monitor:error', { message: 'The session expired' });
    await settle();

    fireEvent.click(screen.getByTestId('error-retry-btn'));
    await settle();
    expect(screen.getByTestId('error-retry-btn')).toBeVisible();

    host.answerLast('monitor:refresh', 'monitor:data', readOf('EU12S'));
    await settle();
    expect(screen.queryByTestId('monitor-error')).toBeNull();
    expect(document.body.textContent).toContain('EU12S');
  });

  it('leaves the failure of the last org with it', async () => {
    host.answerLast('monitor:refresh', 'monitor:data', readOf('EU45S'));
    fireEvent.click(screen.getByTestId('refresh-btn'));
    host.answerLast('monitor:refresh', 'monitor:error', { message: 'The session expired' });
    await settle();
    expect(screen.getByTestId('monitor-error')).toBeVisible();

    pick('org-2');
    await settle();

    expect(screen.queryByTestId('monitor-error')).toBeNull();
    expect(screen.getByTestId('monitor-loading')).toBeVisible();
  });
});
