import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { englishNamespaceLoaders } from 'virtual:english-catalogue';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
import panelCatalogue from '../../i18n/panelCatalogue';
import { ENGLISH_PIECES } from '../../i18n/englishPieces';
import { sandboxOrg, settle } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { PanelRouter } from '../../PanelRouter';

/*
 * The page as a panel opens it in English: with the words it starts with and
 * those its route brings, while the words of its tabs are still on their way.
 * Every other test of the page starts with the whole catalogue.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

/** What the tabs bring, which the page has not: held until a test lets it go. */
const OF_THE_TABS = [
  ...Object.keys(ENGLISH_PIECES),
  'adminCopy',
  'asCode',
  'monitor',
  'readAs',
  'removalReasons',
  'runResults',
];

/** A key of the catalogue shown as it is: a namespace, then its own path. */
const RAW_KEY = new RegExp(`(?<![\\w./-])(?:${Object.keys(en).join('|')})\\.[a-z]\\w*(?:\\.\\w+)*`);

/** What the page shows and names, each text and each attribute read aloud or on hover. */
function saidOnScreen(): string[] {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts: string[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode.textContent ?? '');
  for (const element of document.body.querySelectorAll('*')) {
    for (const name of ['aria-label', 'title', 'placeholder', 'alt', 'aria-description']) {
      texts.push(element.getAttribute(name) ?? '');
    }
  }
  return texts.filter((text) => text.trim() !== '');
}
const rawKeys = (): string[] => saidOnScreen().filter((text) => RAW_KEY.test(text));

/** The template the extension builds from the org: the page names it in its own words, as it lists it. */
const AUTOMATIC = {
  id: 'tpl-auto-personal',
  name: 'As the extension names it',
  description: '',
  complianceFramework: 'gdpr',
  automatic: true,
  rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' }],
};

let letGo: () => void;

// Once for the file: a part whose loader ran is not asked for again.
beforeAll(() => {
  i18n.removeResourceBundle('en', 'translation');
  i18n.addResourceBundle('en', 'translation', panelCatalogue, true, true);
  const gate = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const loaders = englishNamespaceLoaders as Record<
    string,
    () => Promise<{ default: Record<string, unknown> }>
  >;
  for (const name of OF_THE_TABS) {
    const load = loaders[name];
    vi.spyOn(loaders, name).mockImplementation(() => gate.then(load));
  }
});
afterAll(() => {
  vi.restoreAllMocks();
  i18n.removeResourceBundle('en', 'translation');
  i18n.addResourceBundle('en', 'translation', en, true, true);
});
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
    expect(rawKeys()).toEqual([]);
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
    expect(rawKeys()).toEqual([]);

    letGo();
    const masking = await screen.findByTestId('anonymize-panel');
    await settle();
    expect(masking).toHaveTextContent(en.dataops.automatic.name);
    expect(rawKeys()).toEqual([]);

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
      expect(rawKeys(), tab).toEqual([]);
    }
  });
});
