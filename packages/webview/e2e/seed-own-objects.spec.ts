import { test, expect, type Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { MOCK_ORGS } from './fixtures';
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import { sendExtensionMessage } from './mocks/vscode-api';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';

/**
 * The fill of an org whose own custom objects hold no record: the launcher's
 * hero asks Seed for it once the page is up, Seed reads the org's own objects
 * (`seed:own-objects`), and its wizard opens on that org with the empty ones
 * ticked, saying so above the list, where those objects are pinned under the
 * common ones with the records each holds. CRM Starter filled a developer's
 * accounts and contacts; their invoices stayed empty, found by name among the
 * six hundred objects the org lets a user create. Scanned with axe in VS
 * Code's default light and dark themes, painted as the host paints a webview.
 */
const THEMES = ['Light 2026', 'Dark 2026'] as const;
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

/** Every outgoing message of a type, unwrapped from the post envelope. */
async function outgoing(page: Page, type: string): Promise<Record<string, unknown>[]> {
  return page.evaluate((msgType) => {
    const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return msgs
      .map((m) => {
        const e = m as Record<string, unknown>;
        return (e.payload as Record<string, unknown> | undefined) ?? e;
      })
      .filter((m) => m.type === msgType) as Record<string, unknown>[];
  }, type);
}

/** Answer every pending request of a type, correlated to each. */
async function respondToAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  for (const request of await outgoing(page, requestType)) {
    const correlationId = request.id as string;
    await sendExtensionMessage(page, {
      type: responseType,
      id: `resp-${correlationId}`,
      correlationId,
      payload,
    });
  }
}

/** DevSandbox's objects as the wizard lists them: two standard, three of its own. */
const LISTED = ['Account', 'Contact', 'Agency__c', 'Invoice__c', 'Payment__c'];

/** DevSandbox's own objects, as the extension reads them. */
const OWN_OBJECTS = [
  { apiName: 'Agency__c', label: 'Agency', records: 0 },
  { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
  { apiName: 'Payment__c', label: 'Payment', records: 50 },
];

/** Open Seed, then ask it to fill DevSandbox as the launcher's hero does, and answer its reads. */
async function fillDevSandbox(page: Page): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'seed';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await expect(page.getByTestId('template-gallery')).toBeVisible();

  await sendExtensionMessage(page, {
    type: 'navigation:intent',
    id: 'intent-fill',
    payload: { route: 'seed', seedMode: 'fill', targetOrgId: 'org-src-1' },
  });
  await expect(page.getByTestId('seed-fill-reading')).toHaveText(
    'Reading the objects of DevSandbox…',
  );
  await bridge.waitForMessage('seed:own-objects', { timeout: 10_000 });
  await respondToAll(page, 'seed:own-objects', 'seed:own-objects:response', {
    orgId: 'org-src-1',
    objects: OWN_OBJECTS,
  });
  await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
  await respondToAll(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: LISTED.map((apiName) => ({
      apiName,
      label: apiName,
      recordCount: 0,
      dependencies: [],
    })),
  });
  return bridge;
}

test('a fill opens the wizard on the org, its own empty objects ticked and said, pinned with their records', async ({
  page,
}) => {
  await fillDevSandbox(page);

  await expect(page.getByTestId('org-selector')).toHaveValue('org-src-1');
  await expect(page.getByTestId('seed-fill-ticked')).toHaveText(
    'DevSandbox has 2 objects of its own with no record yet: they are ticked.',
  );
  await expect(page.getByTestId('obj-Agency__c')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('obj-Invoice__c')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('obj-Payment__c')).toHaveAttribute('aria-checked', 'false');

  const own = page.getByTestId('seed-own-objects');
  await expect(own).toContainText('Your objects');
  await expect(own.getByTestId('obj-records-Invoice__c')).toHaveText('0 records');
  await expect(own.getByTestId('obj-records-Payment__c')).toHaveText('50+ records');
  // Read once, by the fill: the wizard pins what it read.
  expect(
    (await outgoing(page, 'seed:own-objects')).map((m) => m.payload as Record<string, unknown>),
  ).toEqual([{ orgId: 'org-src-1' }]);
  // Nothing is written before the wizard's own confirmation.
  expect(await outgoing(page, 'seed:execute')).toEqual([]);
});

for (const theme of THEMES) {
  test(`the wizard opened by a fill passes axe (${theme})`, async ({ page }) => {
    await paintHostTheme(page, theme);
    await fillDevSandbox(page);
    await expect(page.getByTestId('seed-own-objects')).toBeVisible();

    const results = await checkAccessibility(page);
    expect(results.violations.length, formatViolations(results.violations)).toBe(0);
  });
}
