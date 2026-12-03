import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { answerAll } from './helpers/refusalStates';
import { MOCK_ORGS } from './fixtures';
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';

/**
 * What a user reads of a seed's verification, under a seed opened in
 * History: the button and what it does, then, once the extension answered,
 * what the records come to in Forge's words, a lookup emptied since said by
 * what it was to point at, how the lookups were read, the address someone
 * can be reached at and the articles online short of what the run said, in
 * the warning colour. Scanned with axe under VS Code's default themes and the
 * two they replaced, painted as the host paints a webview.
 */
const THEMES = ['Light 2026', 'Dark 2026', 'Light Modern', 'Dark Modern'] as const;
type Theme = (typeof THEMES)[number];

/** Paint the host theme before first paint, and prepend VS Code's default webview stylesheet. */
async function paintHostTheme(page: Page, theme: Theme): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({ colours, defaultStyles }: { colours: Record<string, string>; defaultStyles: string }) => {
      const paint = (): void => {
        for (const [name, value] of Object.entries(colours)) {
          document.documentElement.style.setProperty(`--vscode-${name}`, value);
        }
      };
      const prependDefaultStyles = (): void => {
        const style = document.createElement('style');
        style.id = '_defaultStyles';
        style.textContent = defaultStyles;
        document.head.prepend(style);
      };
      if (document.documentElement) paint();
      else document.addEventListener('DOMContentLoaded', paint);
      if (document.head) prependDefaultStyles();
      else document.addEventListener('DOMContentLoaded', prependDefaultStyles);
    },
    { colours: hostColours(vscodeTheme(theme)), defaultStyles: VSCODE_DEFAULT_STYLES },
  );
}

/** A seed of three accounts and two contacts, all of them still in the org. */
const RUN = {
  runId: 'op-verify',
  targetOrgId: 'org-src-1',
  startedAt: '2026-11-14T09:59:00.000Z',
  endedAt: '2026-11-14T10:00:00.000Z',
  created: 5,
  left: [
    { objectApiName: 'Account', count: 3 },
    { objectApiName: 'Contact', count: 2 },
  ],
};

/** Every record there; a contact's lookup emptied since; an address someone reads; an article in draft. */
const VERIFICATION = {
  verdict: 'partial',
  recordsVerdict: 'partial',
  verifiedAt: '2026-11-14T10:05:00.000Z',
  attempts: 2,
  objects: [
    {
      objectApiName: 'Contact',
      expected: 2,
      present: 2,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 2,
      linksBroken: 1,
      brokenLinks: [
        {
          recordId: '003000000000002AAA',
          field: 'AccountId',
          expected: 'Account',
          found: null,
          parents: 'run',
        },
      ],
    },
  ],
  linksBy: 'declared',
  contactPoints: {
    records: 5,
    reachable: 1,
    fields: [{ objectApiName: 'Contact', field: 'Email', values: 1 }],
  },
  knowledge: { articles: 2, published: 1, publishedSaid: 2, linked: 1 },
};

/** Open the Seed page with the seed kept, opened onto its removal and its verification. */
async function openSeed(page: Page, theme: Theme): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await paintHostTheme(page, theme);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'seed';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await bridge.waitForMessage('seed:removal:list', { timeout: 10_000 });
  await answerAll(page, 'seed:removal:list', 'seed:removal:list:response', { runs: [RUN] });
  await page.getByTestId('seed-run-history-toggle-op-verify').click();
  return bridge;
}

for (const theme of THEMES) {
  test.describe(`verifying what a seed wrote (${theme})`, () => {
    test('offers the verification under a seed opened in History, says what it found, and passes axe', async ({
      page,
    }) => {
      const bridge = await openSeed(page, theme);
      const card = page.getByTestId('seed-run-history-verify-op-verify');
      await expect(card.getByTestId('seed-verify-run')).toHaveText('Verify what this run wrote');

      await card.getByTestId('seed-verify-run').click();
      const request = await bridge.waitForMessage('seed:verify', { timeout: 10_000 });
      expect(request.payload).toEqual({ runId: 'op-verify' });
      await answerAll(page, 'seed:verify', 'seed:verify:response', {
        verification: VERIFICATION,
      });

      await expect(card.getByTestId('forge-verification-verdict')).toContainText('Partial');
      await expect(card.getByTestId('forge-verification-Contact')).toContainText(
        'AccountId is empty; the run set it to a record of Account the run created',
      );
      await expect(card.getByTestId('seed-verification-links')).toHaveText(
        'Lookups checked by what each points at, as the run declared them when it began.',
      );
      await expect(card.getByTestId('seed-verification-contact-points')).toContainText(
        'where the run draws values that reach nobody',
      );
      await expect(card.getByTestId('seed-verification-knowledge')).toContainText(
        'Knowledge articles online: 1 of 2, where the run published 2.',
      );
      const found = await checkAccessibility(page);
      expect(found.violations.length, formatViolations(found.violations)).toBe(0);
    });
  });
}
