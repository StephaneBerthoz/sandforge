import { test, expect, type Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { DEV_SANDBOX } from './fixtures';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * The first fill of an empty Developer Edition, as the launcher asks it: Seed
 * reads the org's own objects, finds none empty, and opens CRM Starter's
 * confirmation on the org, where it opened a gallery to choose from. On a
 * first visit — the how-to open, nothing stored — the confirmation fits the
 * panel: Start sat at y=1083 on a panel 800 pixels high, under a how-to, seven
 * count inputs and five paragraphs about a checkpoint.
 */

/** An empty Developer Edition, connected. */
const DEV_ORG = {
  ...DEV_SANDBOX,
  id: 'org-dev-1',
  alias: 'DevOrg',
  username: 'admin@devorg.example',
  instanceUrl: 'https://devorg.example.my.salesforce.com',
  orgType: 'Developer',
};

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

/** Answer every pending request of a type, each by its own id. */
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

/** One automation of the org, as the extension reads it before a seed. */
function automationEntry(name: string, over: Record<string, unknown> = {}) {
  return {
    kind: 'flow',
    name,
    when: 'after',
    emails: 0,
    messages: [],
    creates: [],
    afterCommit: false,
    bypasses: [],
    keptQuiet: false,
    unread: false,
    ...over,
  };
}

/**
 * What DevOrg runs as CRM Starter's records go in: nothing, as in a new
 * Developer Edition; or, `busy`, a flow and a workflow rule on each of four
 * objects, the notice the confirmation grows with.
 */
function automationOf(objects: string[], busy: boolean): Record<string, unknown> {
  return {
    orgId: DEV_ORG.id,
    objects,
    preview: {
      org: DEV_ORG.alias,
      objectsRead: objects,
      objects: busy
        ? ['Account', 'Contact', 'Opportunity', 'Case'].map((objectApiName) => ({
            objectApiName,
            entries: [
              automationEntry(`${objectApiName} Owner Sync`, { creates: ['Task'] }),
              automationEntry(`${objectApiName}_Stamp`, { kind: 'workflowRule' }),
            ],
          }))
        : [],
      emailsPerRecord: [],
      limits: {
        SingleEmail: { max: 15, remaining: 15 },
        DailyWorkflowEmails: { max: 8040, remaining: 8040 },
      },
      alertsAsSingle: true,
      bypasses: [],
      bypassesHeld: [],
      unread: [],
      blinded: false,
      conditionsNotRead: 0,
    },
  };
}

/** Open Seed as the launcher's fill of DevOrg does, its own objects all holding records. */
async function fillDevOrg(page: Page, busy = false): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'seed';
  });
  await page.goto('/');
  await bridge.seedOrgs([DEV_ORG]);
  await expect(page.getByTestId('template-gallery')).toBeVisible();

  await sendExtensionMessage(page, {
    type: 'navigation:intent',
    id: 'intent-fill',
    payload: { route: 'seed', seedMode: 'fill', targetOrgId: DEV_ORG.id },
  });
  await bridge.waitForMessage('seed:own-objects', { timeout: 10_000 });
  await respondToAll(page, 'seed:own-objects', 'seed:own-objects:response', {
    orgId: DEV_ORG.id,
    objects: [{ apiName: 'Invoice__c', label: 'Invoice', records: 4 }],
  });
  await expect(page.getByTestId('quick-seed-confirm')).toBeVisible();
  const asked = await bridge.waitForMessage('seed:automation', { timeout: 10_000 });
  const objects = (asked.payload as { objects: string[] }).objects;
  await respondToAll(
    page,
    'seed:automation',
    'seed:automation:response',
    automationOf(objects, busy),
  );
  await expect(page.getByTestId('seed-automation-reading')).toHaveCount(0);
  return bridge;
}

test('a first fill opens CRM Starter on the org, Other templates beside Start, nothing written', async ({
  page,
}) => {
  await fillDevOrg(page);

  await expect(page.getByTestId('quick-seed-confirm')).toContainText('CRM Starter');
  await expect(page.getByTestId('quick-seed-org-selector')).toHaveValue(DEV_ORG.id);
  await expect(page.getByTestId('btn-quick-seed-back')).toHaveText('Other templates');
  await expect(page.getByTestId('quick-seed-counts-line')).toContainText('Account');
  await expect(page.getByTestId('quick-seed-counts-toggle')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  // Past the gallery, the how-to is its title alone.
  await expect(page.getByTestId('how-to-seed-toggle')).toHaveAttribute('aria-expanded', 'false');
  expect(await outgoing(page, 'seed:execute')).toEqual([]);

  // Other templates goes back to the gallery, the keyboard on CRM Starter's card.
  await page.getByTestId('btn-quick-seed-back').click();
  await expect(
    page.getByTestId('template-card-prebuilt-crm-starter').getByTestId('btn-use-template'),
  ).toBeFocused();
});

for (const width of [980, 640]) {
  test(`fits Start on a first visit, ${width} by 800`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await fillDevOrg(page);
    await expect(page.getByTestId('seed-automation-nothing')).toBeVisible();

    const start = await page.getByTestId('btn-quick-seed-start').boundingBox();
    expect(start).not.toBeNull();
    expect(start!.y + start!.height).toBeLessThanOrEqual(800);
    await expect(page.getByTestId('btn-quick-seed-start')).toBeEnabled();
  });

  // What the org runs is said before Start and never folded: it is what the
  // run sets off. It alone may push Start down.
  test(`pushes Start down by what the org runs alone, ${width} by 800`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await fillDevOrg(page, true);
    await expect(page.getByTestId('seed-automation-objects')).toContainText('Account Owner Sync');

    const start = await page.getByTestId('btn-quick-seed-start').boundingBox();
    const runs = await page.getByTestId('seed-automation-objects').boundingBox();
    expect(start).not.toBeNull();
    expect(runs).not.toBeNull();
    expect(start!.y + start!.height - runs!.height).toBeLessThanOrEqual(800);
  });
}
