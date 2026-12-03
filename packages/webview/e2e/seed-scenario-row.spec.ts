import { test, expect, type Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { MOCK_ORGS } from './fixtures';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * The launcher's row "Test data for an Agentforce agent", under Fill an org,
 * on a Seed panel already open: the panel is kept alive while hidden, so the
 * row's ask reaches the page once drawn. The page stayed where it was, on the
 * gallery with the keyboard on its last control, or in the wizard. It goes to
 * the heading of its test data now, from the gallery and from the wizard,
 * which stays mounted behind it.
 */

/** Open Seed on its gallery. */
async function openSeed(page: Page): Promise<void> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'seed';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await expect(page.getByTestId('template-gallery')).toBeVisible();
}

/** The row's ask, as the extension posts it to a panel already open. */
async function askForTheScenarios(page: Page): Promise<void> {
  await sendExtensionMessage(page, {
    type: 'navigation:intent',
    id: 'intent-scenarios',
    payload: { route: 'seed', seedSection: 'scenario' },
  });
}

test('the row takes the keyboard to the heading of its test data, from a control of the gallery', async ({
  page,
}) => {
  await openSeed(page);
  await page.getByTestId('seed-open-forge').focus();

  await askForTheScenarios(page);

  const heading = page.locator('#seed-scenarios-title');
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
});

test('the row leaves the wizard for the heading of its test data, and the wizard is kept', async ({
  page,
}) => {
  await openSeed(page);
  await page.getByTestId('mode-card-generate').click();
  await expect(page.getByTestId('seed-generate-flow')).toBeVisible();

  await askForTheScenarios(page);

  await expect(page.locator('#seed-scenarios-title')).toBeFocused();
  await expect(page.getByTestId('template-gallery')).toBeVisible();
  await page.getByTestId('mode-card-generate').click();
  await expect(page.getByTestId('seed-generate-flow')).toBeVisible();
});
