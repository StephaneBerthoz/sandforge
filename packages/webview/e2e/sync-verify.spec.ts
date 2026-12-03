import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { DEV_SANDBOX, MOCK_ORGS, QA_SANDBOX } from './fixtures';
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';

/**
 * What a user reads of a Sync run's verification, on its history entry: the
 * button and what it does, then, once the extension answered, the verdict
 * its address leaves partial, what the records come to in Forge's words, what the run wrote, the field the target
 * rewrote on the sample, and the address someone can be reached at, in the
 * warning colour. Scanned with axe under VS Code's default themes and the two
 * they replaced, painted as the host paints a webview.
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

/** A run that created two contacts and wrote over one, as its history entry keeps it. */
const ENTRY = {
  id: 'h-verify',
  configSnapshot: {
    id: 'cfg-verify',
    name: 'Contacts',
    sourceOrgId: DEV_SANDBOX.id,
    targetOrgId: QA_SANDBOX.id,
    direction: 'source_to_target',
    mode: 'full',
    conflictStrategy: 'source_wins',
    objects: [],
    enableRollback: false,
    createdAt: '2026-11-14T09:00:00.000Z',
    updatedAt: '2026-11-14T09:00:00.000Z',
  },
  result: {
    configId: 'cfg-verify',
    operationId: 'op-verify',
    status: 'success',
    objectResults: [
      {
        objectApiName: 'Contact',
        operation: 'upsert',
        processed: 3,
        success: 3,
        failed: 0,
        skipped: 0,
        conflictCount: 0,
        errors: [],
      },
    ],
    totalProcessed: 3,
    totalSuccess: 3,
    totalFailed: 0,
    totalSkipped: 0,
    duration: 900,
    timestamp: '2026-11-14T10:00:00.000Z',
    created: {
      runId: 'run-verify',
      objects: [{ objectApiName: 'Contact', count: 2 }],
      files: 0,
      overwritten: 1,
    },
  },
  startTime: '2026-11-14T09:59:59.000Z',
  endTime: '2026-11-14T10:00:00.000Z',
  triggeredBy: 'manual',
};

/** Every contact there, its lookups holding; Title rewritten on two; an address someone reads. */
const VERIFICATION = {
  verdict: 'partial',
  recordsVerdict: 'verified',
  verifiedAt: '2026-11-14T10:05:00.000Z',
  attempts: 2,
  objects: [
    {
      objectApiName: 'Contact',
      expected: 3,
      present: 3,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      changedRecords: [],
      deletedIds: [],
      notVisibleIds: [],
      linksChecked: 2,
      linksBroken: 0,
      brokenLinks: [],
    },
  ],
  writes: [{ objectApiName: 'Contact', created: 2, updated: 1 }],
  rewritten: [
    {
      objectApiName: 'Contact',
      compared: 3,
      sourceChanged: 0,
      targetChanged: 0,
      notInSource: 0,
      fields: [{ field: 'Title', records: 2 }],
    },
  ],
  contactPoints: {
    records: 3,
    reachable: 1,
    fields: [{ objectApiName: 'Contact', field: 'Email', values: 1 }],
  },
};

/** Open the Sync panel's History tab on the entry, its detail open. */
async function openEntry(page: Page, theme: Theme): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await paintHostTheme(page, theme);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'sync';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await expect(page.getByTestId('sync-page')).toBeVisible();
  await page.getByTestId('tab-history').click();
  await bridge.respondToNext(
    'sync:history:list',
    'sync:history:list:response',
    { entries: [ENTRY] },
    { timeout: 10_000 },
  );
  await page.getByTestId('table-row-0').click();
  await bridge.respondToNext(
    'sync:history:detail',
    'sync:history:detail:response',
    { entry: ENTRY },
    { timeout: 10_000 },
  );
  return bridge;
}

for (const theme of THEMES) {
  test.describe(`verifying what a Sync run wrote (${theme})`, () => {
    test('offers the verification on a run’s history entry, says what it found, and passes axe', async ({
      page,
    }) => {
      const bridge = await openEntry(page, theme);
      const card = page.getByTestId('history-verify');
      await expect(card.getByTestId('sync-verify-run')).toHaveText('Verify what this run wrote');
      const offered = await checkAccessibility(page);
      expect(offered.violations.length, formatViolations(offered.violations)).toBe(0);

      await card.getByTestId('sync-verify-run').click();
      const request = await bridge.waitForMessage('sync:verify', { timeout: 10_000 });
      expect(request.payload).toEqual({ runId: 'run-verify' });
      for (const asked of await bridge.getMessages('sync:verify')) {
        await bridge.respond(
          'sync:verify:response',
          { verification: VERIFICATION },
          String(asked.id),
        );
      }

      // Partial, as the command line and the audit trail say it, its address
      // the reason; then what the records come to, as Forge says it.
      await expect(card.getByTestId('sync-verification-verdict')).toContainText(
        'Partial: every record read back is there',
      );
      await expect(card.getByTestId('forge-verification-verdict')).toContainText('Verified');
      await expect(card.getByTestId('sync-verification-writes')).toHaveText(
        'Contact · 2 created · 1 written over',
      );
      await expect(card.getByTestId('sync-verification-fields')).toContainText(
        'Title held otherwise on 2 records',
      );
      await expect(card.getByTestId('sync-verification-contact-points')).toContainText(
        'which the run should have written unreachable',
      );
      const found = await checkAccessibility(page);
      expect(found.violations.length, formatViolations(found.violations)).toBe(0);
    });
  });
}
