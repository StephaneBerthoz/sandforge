import { expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { FrozenStatusInfo } from '@sandforge/shared';
import en from '../../i18n/locales/en.json';
import '../../i18n';
import { sandboxOrg } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { FrozenPage } from './FrozenPage';

/*
 * What stands on the page while the Load tab is fetched, in a file of its own:
 * a tab is fetched once a file, and any other test that opened it would have
 * it in before this one looks.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

/** A dataset frozen on this machine, which the page opens on Load for. */
const FROZEN: FrozenStatusInfo = {
  configured: true,
  sasDir: '/tmp/sas',
  datasetDir: '/tmp/sas/dataset',
  salt: { present: true, fingerprint: 'abc123def456' },
  mockDetectionConfigured: true,
  selection: null,
  manifest: {
    version: '0.1.0',
    status: 'frozen',
    frozenAt: '2026-08-01T10:00:00Z',
    source: { orgId: 'org-1', decisionDate: '2026-08-01T09:00:00Z' },
    saltFingerprint: 'abc123def456',
    rulesVersion: '1.0.0',
    volumetry: { budgetMax: 2500, measured: { Case: 42 }, measuredAt: '2026-08-01T10:00:00Z' },
    controls: {
      nonReidentification: { passed: true, checks: [], author: 'test', checkedAt: '2026-08-01' },
      dryRunLoad: null,
      author: 'test',
      date: '2026-08-01',
    },
  },
  lastLoad: null,
  lastLoads: [],
  lastVerifies: [],
};

it('opens on Load, a skeleton standing under the bar while its chunk is fetched', async () => {
  useOrgStore.setState({ orgs: [sandboxOrg('org-1', 'uat')], selectedOrgId: 'org-1' });
  render(<FrozenPage />);
  host.answerLast('frozen:status', 'frozen:status:response', { status: FROZEN });

  // Nothing at all stood there.
  const fetching = screen.getByTestId('frozen-tab-loading');
  expect(fetching.getAttribute('aria-busy')).toBe('true');
  expect(within(fetching).getByRole('status').textContent).toBe(en.common.loading);

  // The first fetch transforms the tab's whole module graph: past a second on a busy machine.
  await screen.findByTestId('frozen-load-tab', {}, { timeout: 15_000 });
  expect(screen.queryByTestId('frozen-tab-loading')).toBeNull();
  expect(screen.getByTestId('page-tab-load').getAttribute('aria-selected')).toBe('true');
});
