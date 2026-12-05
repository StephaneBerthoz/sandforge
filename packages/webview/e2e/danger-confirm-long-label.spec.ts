import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * A confirmation whose button names what goes, measured in Chromium.
 *
 * Deleting a saved Forge template asks a plain question whose button says
 * "Delete template “<name>”", and a name runs to 120 characters. One of 60
 * letters without a space made the button 882 pixels wide in a dialog of
 * 448: its row does not wrap, and Cancel sat 536 pixels left of the dialog's
 * edge, out of reach of its scroll. The button now breaks its label inside
 * itself, and both buttons stay inside the dialog.
 */

/** A split editor on a laptop: the panel's narrow width. */
const NARROW = { width: 560, height: 800 };

/** A template name of 60 characters with no space to break at. */
const LONG_NAME = `Nightly_${'AccountContactOpportunity'.repeat(3)}`.slice(0, 60);

/** A saved template, as `forge:templates:list` answers it. */
const TEMPLATE = {
  id: 'tpl-long-name',
  name: LONG_NAME,
  description: '',
  config: {
    inputMode: 'record',
    recordId: '001XXXXXXXXXXXXXXX',
    depth: 'direct',
    anonymizePII: true,
    skipEmpty: true,
    batchSize: 'auto',
    maxRecordsPerObject: 200,
  },
  objectCount: 2,
  recordCount: 40,
  createdAt: '2026-09-01T08:00:00.000Z',
  lastUsedAt: '2026-09-01T08:00:00.000Z',
};

/** Answer every pending request of a type: StrictMode can send one twice. */
async function answerAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const ids = await page.evaluate((wanted) => {
    const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return posted
      .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
      .filter((m) => m.type === wanted)
      .map((m) => String(m.id));
  }, requestType);
  for (const correlationId of ids) {
    await sendExtensionMessage(page, {
      type: responseType,
      id: `resp-${correlationId}`,
      correlationId,
      payload,
    });
  }
}

/** Where `testId` lies against the dialog, in pixels: negative is outside it. */
async function insideDialog(page: Page, testId: string): Promise<{ left: number; right: number }> {
  const dialog = await page.getByRole('dialog').boundingBox();
  const box = await page.getByTestId(testId).boundingBox();
  if (!dialog || !box) throw new Error(`no box for the dialog or ${testId}`);
  return {
    left: Math.round(box.x - dialog.x),
    right: Math.round(dialog.x + dialog.width - (box.x + box.width)),
  };
}

test.describe('a confirmation whose button names a long template', () => {
  test.use({ viewport: NARROW });

  test('breaks the name inside its button and keeps Cancel inside the dialog', async ({ page }) => {
    const bridge = new MockBridge();
    await bridge.setup(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'forge';
    });
    await page.goto('/');
    await bridge.seedOrgs();
    await page.waitForSelector('[data-testid="forge-page"]', { timeout: 10_000 });
    await bridge.waitForMessage('forge:templates:list', { timeout: 10_000 });
    await answerAll(page, 'forge:templates:list', 'forge:templates:list:response', {
      templates: [TEMPLATE],
    });

    await page.getByTestId('forge-tab-template').click();
    await page.getByTestId(`forge-template-delete-${TEMPLATE.id}`).click();
    const confirm = page.getByTestId('danger-confirm-btn');
    await expect(confirm).toHaveText(`Delete template “${LONG_NAME}”`);
    await expect(page.getByTestId('danger-input')).toHaveCount(0);

    for (const testId of ['danger-dismiss-btn', 'danger-confirm-btn']) {
      const edges = await insideDialog(page, testId);
      expect({ testId, inside: edges.left >= 0 && edges.right >= 0, edges }).toMatchObject({
        testId,
        inside: true,
      });
    }
    // Nothing of the dialog lies past its own width, behind a sideways scroll.
    const overflow = await page
      .getByRole('dialog')
      .evaluate((dialog) => dialog.scrollWidth - dialog.clientWidth);
    expect(overflow).toBe(0);
  });
});
