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
 * those its route brings, while the words of its tabs are still on their way.
 * The page's other tests start with the whole catalogue.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

/** The template the extension builds from the org: the page names it in its own words, as it lists it. */
const AUTOMATIC = {
  id: 'tpl-auto-personal',
  name: 'As the extension names it',
  description: '',
  complianceFramework: 'gdpr',
  automatic: true,
  rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' }],
};

let panel: ReturnType<typeof startAsAPanel>;
// What the tabs bring and the page does not, on its way until a test lets it go.
beforeAll(() => {
  panel = startAsAPanel([
    'adminCopy',
    'asCode',
    'dataops-acts',
    'dataops-cleanup',
    'dataops-masking',
    'dataops-people',
    'eventCopies',
    'maskedValues',
    'maskingVerify',
    'monitor',
    'readAs',
    'removalReasons',
    'runResults',
  ]);
});
afterAll(() => panel.putBack());
beforeEach(() => host.clear());
afterEach(cleanup);

/** The page through its route, once its own code and its own English are in. */
async function openPage(): Promise<void> {
  render(<PanelRouter moduleId="dataops" />);
  await screen.findByTestId('dataops-page');
  await settle();
}

describe('the DataOps page before the words of its tabs are in', () => {
  it('has none of them on its first screen, and shows no key for one', async () => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    render(<PanelRouter moduleId="dataops" />);
    await screen.findByText(en.dataops.emptyState.step2);
    expect(rawKeysOnScreen()).toEqual([]);
  });

  it('says a refusal as the extension wrote it until the words it has for it are in, then draws Masking in its own', async () => {
    useOrgStore.setState({ orgs: [sandboxOrg('org-1', 'uat')], selectedOrgId: 'org-1' });
    await openPage();
    const loaded = i18n.getResourceBundle('en', 'translation') as { dataops: object };
    expect(Object.keys(loaded.dataops)).not.toContain('refused');

    const refused = 'Backup not found: bk-1';
    host.answerLast('backup:list', 'dataops:error', { code: 'DATAOPS_ERROR', message: refused });
    host.answerLast('dataops:anonymization-templates', 'dataops:anonymization-templates:response', {
      templates: [AUTOMATIC],
    });
    await settle();
    expect(screen.getByTestId('dataops-error')).toHaveTextContent(refused);
    expect(screen.queryByTestId('anonymize-panel')).not.toBeInTheDocument();
    expect(rawKeysOnScreen()).toEqual([]);

    panel.letGo();
    const masking = await screen.findByTestId('anonymize-panel');
    await settle();
    expect(masking).toHaveTextContent(en.dataops.automatic.name);
    expect(rawKeysOnScreen()).toEqual([]);

    // Each other tab, the words of its own part in with it.
    for (const [tab, drawn] of [
      ['backup', 'backup-panel'],
      ['gdpr', 'compliance-panel'],
      ['cleanup', 'cleanup-panel'],
      ['emptying', 'empty-panel'],
    ]) {
      fireEvent.click(screen.getByTestId(`page-tab-${tab}`));
      await screen.findByTestId(drawn);
      await settle();
      expect(rawKeysOnScreen(), tab).toEqual([]);
    }
  });
});
