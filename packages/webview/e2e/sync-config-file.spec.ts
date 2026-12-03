import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { MOCK_ORGS, DEV_SANDBOX, QA_SANDBOX } from './fixtures';

/**
 * A saved Sync configuration as a file of the project, on the Saved tab:
 * Export… reads it back and writes it through the host's Save dialog, its orgs
 * as roles; the line that runs it is copied; Import… reads a file and saves it
 * between the two orgs picked. Checked in Chromium, axe included, with the
 * import's form open.
 */

/** Boot the app straight into the Sync panel, with `orgs` already connected. */
async function openSync(page: Page, orgs: readonly unknown[] = MOCK_ORGS): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'sync';
  });
  await page.goto('/');
  await bridge.seedOrgs(orgs);
  return bridge;
}

/** The configuration the Saved tab lists, with the orgs it runs between. */
const ACCOUNTS = {
  id: 'cfg-accounts',
  name: 'Accounts',
  description: '',
  updatedAt: '2026-12-01T09:00:00.000Z',
  sourceOrgId: DEV_SANDBOX.id,
  targetOrgId: QA_SANDBOX.id,
};

/** The same configuration as the host loads it back. */
const LOADED = {
  ...ACCOUNTS,
  direction: 'source_to_target',
  mode: 'full',
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-12-01T09:00:00.000Z',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      externalIdField: 'Ext_Id__c',
      batchSize: 200,
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
    },
  ],
};

/** Answer every `<type>` posted so far with `payload`. */
async function answerAll(
  bridge: MockBridge,
  type: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  for (const asked of await bridge.getMessages(type)) {
    await bridge.respond(responseType, payload, String(asked.id));
  }
}

test.describe('Sync — a saved configuration as a file of the project', () => {
  test('Export writes the file with its orgs as roles, and the line runs it between their aliases', async ({
    page,
  }) => {
    const bridge = await openSync(page);
    await page.getByTestId('tab-schedules').click();
    await bridge.waitForMessage('sync:config:list', { timeout: 10_000 });
    await answerAll(bridge, 'sync:config:list', 'sync:config:list:response', {
      configs: [ACCOUNTS],
    });
    await expect(page.getByTestId('export-config-cfg-accounts')).toBeVisible();

    await page.getByTestId('export-config-cfg-accounts').click();
    const load = await bridge.waitForMessage('sync:config:load', { timeout: 10_000 });
    expect(load.payload).toEqual({ id: 'cfg-accounts' });
    await bridge.respond('sync:config:load:response', { config: LOADED }, String(load.id));
    const saved = await bridge.waitForMessage('file:save', { timeout: 10_000 });
    const { suggestedName, content } = saved.payload as { suggestedName: string; content: string };
    expect(suggestedName).toBe('accounts.sandforge-sync.json');
    const file = JSON.parse(content) as Record<string, unknown>;
    expect(file).toMatchObject({
      id: 'cfg-accounts',
      sourceOrgId: 'source',
      targetOrgId: 'target',
    });
    expect(content).not.toContain(DEV_SANDBOX.id);

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByTestId('copy-config-line-cfg-accounts').click();
    await expect(page.getByTestId('copy-config-line-cfg-accounts-copied')).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'npx sandforge sync --dry-run --source DevSandbox --target QASandbox ' +
        '--config-file accounts.sandforge-sync.json --store .sandforge/sync',
    );
  });

  test('Import reads a file and saves it between the two orgs picked, whatever orgs it names', async ({
    page,
  }) => {
    const bridge = await openSync(page);
    await page.getByTestId('tab-schedules').click();
    await bridge.waitForMessage('sync:config:list', { timeout: 10_000 });
    await answerAll(bridge, 'sync:config:list', 'sync:config:list:response', { configs: [] });

    const fileText = JSON.stringify({ ...LOADED, sourceOrgId: 'source', targetOrgId: 'target' });
    await page.getByTestId('sync-config-import-input').setInputFiles({
      name: 'accounts.sandforge-sync.json',
      mimeType: 'application/json',
      buffer: Buffer.from(fileText),
    });
    await expect(page.getByTestId('sync-config-import-orgs')).toContainText(
      'accounts.sandforge-sync.json',
    );
    await expect(page.getByTestId('sync-config-import-save')).toBeDisabled();
    const asked = await checkAccessibility(page);
    expect(asked.violations, formatViolations(asked.violations)).toEqual([]);

    await page.getByTestId('sync-config-import-source').selectOption(DEV_SANDBOX.id);
    await page.getByTestId('sync-config-import-target').selectOption(QA_SANDBOX.id);
    await page.getByTestId('sync-config-import-save').click();
    const save = await bridge.waitForMessage('sync:config:save', { timeout: 10_000 });
    expect((save.payload as { config: Record<string, unknown> }).config).toMatchObject({
      id: 'cfg-accounts',
      name: 'Accounts',
      sourceOrgId: DEV_SANDBOX.id,
      targetOrgId: QA_SANDBOX.id,
    });
    await bridge.respond(
      'sync:config:save:response',
      { success: true, id: 'cfg-accounts' },
      String(save.id),
    );
    await expect(page.getByTestId('sync-config-imported')).toHaveText(
      'Accounts saved from the file.',
    );
    const done = await checkAccessibility(page);
    expect(done.violations, formatViolations(done.violations)).toEqual([]);
  });
});
