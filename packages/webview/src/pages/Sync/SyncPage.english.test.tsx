import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import { rawKeysOnScreen, startAsAPanel } from '../../i18n/testing/panelStart';
import { sandboxOrg, settle } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { PanelRouter } from '../../PanelRouter';

/*
 * The page as a panel opens it in English: with the words it starts with and
 * those its route brings, while the words of its results are still on their
 * way. The page's other tests start with the whole catalogue.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

let panel: ReturnType<typeof startAsAPanel>;
beforeAll(() => {
  // Alone on its way: a part that did not name it would be drawn without its words.
  panel = startAsAPanel(['sync-results']);
});
afterAll(() => panel.putBack());
beforeEach(() => host.clear());
afterEach(cleanup);

describe('the Sync page before the words of its results are in', () => {
  it('shows no key for them, and draws History once they have come', async () => {
    useOrgStore.setState({
      orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
      selectedOrgId: 'org-1',
    });
    render(<PanelRouter moduleId="sync" />);
    await screen.findByTestId('sync-page');
    await settle();
    const loaded = i18n.getResourceBundle('en', 'translation') as { sync: object };
    expect(Object.keys(loaded.sync)).not.toContain('written');
    expect(rawKeysOnScreen()).toEqual([]);

    fireEvent.click(screen.getByTestId('tab-history'));
    await settle();
    expect(screen.queryByText(en.sync.history.emptyTitle)).not.toBeInTheDocument();
    expect(rawKeysOnScreen()).toEqual([]);

    panel.letGo();
    await screen.findByText(en.sync.history.emptyTitle);
    expect(rawKeysOnScreen()).toEqual([]);

    for (const tab of ['schedules', 'realtime', 'sync']) {
      fireEvent.click(screen.getByTestId(`tab-${tab}`));
      await settle();
      expect(rawKeysOnScreen(), tab).toEqual([]);
    }
  });
});
