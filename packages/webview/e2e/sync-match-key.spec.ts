import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { MOCK_ORGS, DEV_SANDBOX, QA_SANDBOX } from './fixtures';

/**
 * Sync matched on fields of the target, between two orgs that share no ids
 * and a target with no External ID: the object set's row in update or upsert
 * takes its fields, Review says how the run finds the records and that the
 * fields go as read, and the simulation says what the key found. Checked in
 * Chromium, axe included, on the editor and on the simulation's results.
 */

/** A draft of products, written source to target. */
function draft(currentStep: number, entry: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    currentStep,
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    sourceOrgId: DEV_SANDBOX.id,
    targetOrgId: QA_SANDBOX.id,
    objectEntries: [
      {
        objectApiName: 'Product2',
        operation: 'upsert',
        externalIdField: '',
        batchSize: 200,
        where: '',
        ...entry,
      },
    ],
    mappingsByObject: {},
    transforms: [],
  };
}

/** Boot the Sync panel on a saved draft, the way it reopens on one. */
async function openOn(page: Page, syncDraft: Record<string, unknown>): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript((saved) => {
    const host = window as unknown as {
      acquireVsCodeApi: () => { setState: (state: unknown) => void };
      __SANDFORGE_MODULE__?: string;
    };
    host.acquireVsCodeApi().setState({ syncDraft: saved });
    host.__SANDFORGE_MODULE__ = 'sync';
  }, syncDraft);
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await expect(page.getByTestId('sync-page')).toBeVisible();
  return bridge;
}

const KEYED = { keyMode: 'fields', matchKey: 'ProductCode' };

test.describe('Sync — matched on fields of the target', () => {
  test('a row in upsert takes the fields it is matched on in place of an External ID, axe at 0', async ({
    page,
  }) => {
    const bridge = await openOn(page, draft(0));
    // The object list of the orgs, which the object set waits for.
    await bridge.waitForMessage('sync:describe-global', { timeout: 10_000 });
    for (const asked of await bridge.getMessages('sync:describe-global')) {
      await bridge.respond(
        'sync:describe-global:response',
        { objects: ['Product2', 'PricebookEntry'] },
        String(asked.id),
      );
    }

    const mode = page.getByTestId('match-mode-Product2');
    await expect(mode).toHaveValue('externalId');
    await mode.selectOption('fields');
    const fields = page.getByTestId('match-key-Product2');
    await fields.fill('ProductCode, Family');
    await expect(fields).toHaveValue('ProductCode, Family');
    await expect(page.getByLabel('Fields to match on — Product2')).toBeVisible();

    const editor = await checkAccessibility(page);
    expect(editor.violations, formatViolations(editor.violations)).toEqual([]);
  });

  test('Review says how the run finds the records and that the key goes as read', async ({
    page,
  }) => {
    await openOn(page, draft(3, KEYED));

    await expect(page.getByTestId('sync-review-object-Product2')).toContainText(
      'Upsert, matched on ProductCode: the run reads the target by them before it writes',
    );
    await expect(page.getByTestId('sync-review-matched-as-read')).toContainText(
      'a personal field among them is copied as read',
    );
  });

  test('a simulation sends the key and no External ID, and says what it found, axe at 0', async ({
    page,
  }) => {
    const bridge = await openOn(page, draft(4, KEYED));

    await page.getByTestId('sync-simulate').click();
    const request = await bridge.waitForMessage('sync:simulate', { timeout: 10_000 });
    const [object] = (request.payload as { config: { objects: Array<Record<string, unknown>> } })
      .config.objects;
    expect(object.matchKey).toEqual(['ProductCode']);
    expect(object.externalIdField).toBeUndefined();

    await bridge.respond('sync:simulate:response', {
      configId: 'cfg-e2e',
      operationId: 'sim-e2e',
      direction: 'source_to_target',
      conflictStrategy: 'source_wins',
      objects: [
        {
          objectApiName: 'Product2',
          operation: 'upsert',
          read: 6,
          insert: 1,
          update: 3,
          delete: 0,
          skipped: 0,
          refused: 2,
          conflicts: 0,
          conflictFields: [],
          notes: [],
          matchKey: {
            fields: ['ProductCode'],
            found: 3,
            notFound: 1,
            ambiguous: 1,
            repeated: 1,
            empty: 0,
            keptAsRead: [],
          },
        },
      ],
      duration: 640,
      timestamp: '2026-12-04T09:00:00.000Z',
    });

    const said = page.getByTestId('sync-simulation-match-key-Product2');
    await expect(said).toContainText(
      'Matched on ProductCode: 3 would be found in the target, 1 would not.',
    );
    await expect(said).toContainText(
      'Refused for their key: 1 held by several target records, 1 sharing its key with another row.',
    );
    const results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);
  });
});
