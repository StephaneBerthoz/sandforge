import { test, expect, type Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { DEV_SANDBOX } from './fixtures';
import { listEntry, plainPreview, readyCheckpoint } from './fixtures/checkpoints';
import { checkAccessibility, formatViolations } from './helpers/axe-helper';
import { clipboardText } from './helpers/clipboard';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * A link of a guide or a post that opens Seed on a template
 * (`vscode://…/seed?template=<id>`), as the extension hands it to the page:
 * the template's confirmation, and nothing sent that writes, signs in or
 * chooses an org.
 */

/** What the page may ask while it opens on a confirmation: to read, never to write or sign in. */
const WRITES_OR_SIGNS_IN =
  /^(?:org:(?:connect|import|select|reconnect|disconnect|delete)|.*:(?:execute|run|start|take|restore|rewind|delete|remove|save|import|apply))$/;

/** The types of every message the page has sent. */
async function sentTypes(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sent = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return sent.map((message) => {
      const envelope = message as { type?: string; payload?: { type?: string } };
      return envelope.payload?.type ?? envelope.type ?? '';
    });
  });
}

/** Open the Seed panel, in an editor whose links start with `base`. */
async function openSeed(page: Page): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    const shell = window as unknown as Record<string, unknown>;
    shell.__SANDFORGE_MODULE__ = 'seed';
    shell.__SANDFORGE_LINK_BASE__ = 'vscode://Publisher.sandforge';
  });
  await page.goto('/');
  return bridge;
}

/** The link's ask, as the extension posts it. */
async function followLink(page: Page, seedTemplateId: string): Promise<void> {
  await sendExtensionMessage(page, {
    type: 'navigation:intent',
    id: `intent-${seedTemplateId}`,
    payload: { route: 'seed', fromLink: true, seedTemplateId },
  });
}

/** Answer each request of `type` the page has sent, once it sent one: a development build asks twice. */
async function answer(bridge: MockBridge, type: string, payload: object): Promise<string> {
  await expect.poll(async () => (await bridge.getMessages(type)).length).toBeGreaterThan(0);
  const requests = await bridge.getMessages(type);
  for (const { id } of requests) {
    await bridge.respond(`${type}:response`, payload as Record<string, unknown>, String(id));
  }
  return String(requests[requests.length - 1].id);
}

/** What a link adds to the page, held to the rules the other pages are. */
async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await checkAccessibility(page);
  expect(violations, formatViolations(violations)).toEqual([]);
}

test('opens the confirmation of its template on the org the panel has, and sends nothing that writes', async ({
  page,
}) => {
  const bridge = await openSeed(page);
  await bridge.seedOrgs([DEV_SANDBOX]);
  await expect(page.getByTestId('template-gallery')).toBeVisible();

  await followLink(page, 'prebuilt-service-cloud-starter');

  await expect(page.getByTestId('quick-seed-confirm')).toContainText('Service Cloud Starter');
  await expect(page.getByTestId('btn-quick-seed-start')).toBeVisible();
  const sent = await sentTypes(page);
  // Positive control: the page did talk to the extension.
  expect(sent.length).toBeGreaterThan(3);
  expect(sent.filter((type) => WRITES_OR_SIGNS_IN.test(type))).toEqual([]);
});

test('keeps the confirmation being read when a second link names another template, and says so', async ({
  page,
}) => {
  const bridge = await openSeed(page);
  await bridge.seedOrgs([DEV_SANDBOX]);
  await followLink(page, 'prebuilt-crm-starter');
  await expect(page.getByTestId('quick-seed-confirm')).toContainText('CRM Starter');

  await followLink(page, 'prebuilt-sales-cloud-starter');

  await expect(page.getByTestId('seed-link-kept')).toContainText('Sales Cloud Starter');
  await expectAccessible(page);
  await expect(page.getByTestId('quick-seed-confirm')).toContainText('CRM Starter');
  await page.getByTestId('btn-quick-seed-back').click();
  await expect(page.getByTestId('seed-link-kept')).toHaveCount(0);
  await expect(page.getByTestId('template-gallery')).toBeVisible();
});

test('waits for a fill reading its org, then keeps the confirmation the fill opened, and says so', async ({
  page,
}) => {
  const bridge = await openSeed(page);
  await bridge.seedOrgs([DEV_SANDBOX]);
  await expect(page.getByTestId('template-gallery')).toBeVisible();
  await sendExtensionMessage(page, {
    type: 'navigation:intent',
    id: 'intent-fill',
    payload: { route: 'seed', seedMode: 'fill', targetOrgId: DEV_SANDBOX.id },
  });
  await expect(page.getByTestId('seed-fill-reading')).toBeVisible();

  await followLink(page, 'prebuilt-sales-cloud-starter');
  await answer(bridge, 'seed:own-objects', {
    orgId: DEV_SANDBOX.id,
    objects: [{ apiName: 'Invoice__c', label: 'Invoice', records: 4 }],
  });

  await expect(page.getByTestId('quick-seed-confirm')).toContainText('CRM Starter');
  await expect(page.getByTestId('seed-link-kept')).toContainText('Sales Cloud Starter');
});

test('leaves the removal of an earlier seed where it is, its confirmation being typed, and says so where it is read', async ({
  page,
}) => {
  const run = {
    runId: 'op-earlier',
    targetOrgId: DEV_SANDBOX.id,
    startedAt: '2026-10-17T08:00:00.000Z',
    endedAt: '2026-10-17T08:01:00.000Z',
    created: 3,
    left: [{ objectApiName: 'Account', count: 3 }],
  };
  const bridge = await openSeed(page);
  await bridge.seedOrgs([DEV_SANDBOX]);
  await answer(bridge, 'seed:removal:list', { runs: [run] });
  await page.getByTestId('seed-run-history-toggle-op-earlier').click();
  await answer(bridge, 'seed:removal:info', { info: run });
  await page.getByTestId('seed-removal-remove').click();
  await page.getByTestId('danger-input').fill(DEV_SANDBOX.alias);

  await followLink(page, 'prebuilt-crm-starter');

  await expect(page.getByTestId('danger-input')).toHaveValue(DEV_SANDBOX.alias);
  await expect(page.getByTestId('quick-seed-confirm')).toHaveCount(0);
  // History is far down the page: the sentence is said within what is seen.
  await expect(page.getByTestId('seed-link-kept')).toBeInViewport();
});

test('leaves a rewind under way in the Seed panel, its Stop with it, and says how to follow the link', async ({
  page,
}) => {
  const bridge = await openSeed(page);
  await bridge.seedOrgs([DEV_SANDBOX]);
  await expect(page.getByTestId('template-gallery')).toBeVisible();
  await page.keyboard.press('g');
  await page.keyboard.press('k');
  const checkpoint = readyCheckpoint();
  await answer(bridge, 'checkpoint:list', { checkpoints: [listEntry(checkpoint)] });
  await page.getByTestId(`checkpoint-rewind-${checkpoint.checkpointId}`).click();
  await answer(bridge, 'checkpoint:preview', plainPreview(checkpoint.checkpointId, 'pv-1'));
  await page.getByTestId('checkpoint-preview-rewind').click();
  await page.getByTestId('danger-input').fill(DEV_SANDBOX.alias);
  await page.getByTestId('danger-confirm-btn').click();
  await expect(page.getByTestId('checkpoint-run-stop')).toBeVisible();

  await followLink(page, 'prebuilt-crm-starter');

  await expect(page.getByTestId('floating-toasts')).toContainText('A link asks for Seed');
  await expect(page.getByTestId('checkpoint-run')).toBeVisible();
  await expect(page.getByTestId('checkpoint-run-stop')).toBeEnabled();
  await expect(page.getByTestId('quick-seed-confirm')).toHaveCount(0);
  await expectAccessible(page);
  // Stop still stops that rewind.
  await page.getByTestId('checkpoint-run-stop').click();
  await expect.poll(async () => (await bridge.getMessages('execution:abort')).length).toBe(1);
});

test('shows how to connect an org when none is, then its template once one is there', async ({
  page,
}) => {
  const bridge = await openSeed(page);
  await followLink(page, 'prebuilt-crm-starter');
  await expect(page.getByRole('button', { name: 'Connect an org' })).toBeVisible();

  await bridge.seedOrgs([DEV_SANDBOX]);

  await expect(page.getByTestId('quick-seed-confirm')).toContainText('CRM Starter');
});

test('keeps its template for the way back from Organizations, where the first org was connected', async ({
  page,
}) => {
  const bridge = await openSeed(page);
  await followLink(page, 'prebuilt-service-cloud-starter');
  await page.getByRole('button', { name: 'Connect an org' }).click();
  await expect(page.getByTestId('quick-seed-confirm')).toHaveCount(0);
  await bridge.seedOrgs([DEV_SANDBOX]);

  await page.keyboard.press('g');
  await page.keyboard.press('s');

  await expect(page.getByTestId('quick-seed-confirm')).toContainText('Service Cloud Starter');
});

test('a card copies the link to its template, beside Use this and Export', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const bridge = await openSeed(page);
  await bridge.seedOrgs([DEV_SANDBOX]);
  const card = page.getByTestId('template-card-prebuilt-crm-starter');

  await card.getByRole('button', { name: 'Copy link: CRM Starter' }).click();

  await expect(card.getByRole('status')).toHaveText('Link copied');
  await expectAccessible(page);
  expect(await clipboardText(page)).toBe(
    'https://vscode.dev/redirect?url=vscode%3A%2F%2FPublisher.sandforge%2Fseed%3Ftemplate%3Dprebuilt-crm-starter',
  );
});
