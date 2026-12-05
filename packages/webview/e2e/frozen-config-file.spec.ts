import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { clipboardText } from './helpers/clipboard';
import { QA_SANDBOX } from './fixtures';

/**
 * The Frozen configuration as a file of the project, and the dataset as code:
 * on the Extract tab, Export configuration… writes the file the extension made
 * of the saved configuration through the host's Save dialog, and Import
 * configuration… hands a file to the extension, which replaces the
 * configuration with it; under a load's report, the line that loads the
 * dataset again from a terminal and the frozen resource of sandforge.yaml.
 * Checked in Chromium, axe included.
 */

/** A dataset frozen on this machine, and no load yet. */
const STATUS = {
  configured: true,
  sasDir: '/home/qa/.sandforge-sas',
  datasetDir: '/home/qa/.sandforge-sas/dataset',
  salt: { present: true, fingerprint: 'abc123def456' },
  mockDetectionConfigured: true,
  selection: null,
  manifest: {
    version: '1.3.0',
    status: 'frozen',
    frozenAt: '2026-12-01T09:00:00.000Z',
    source: { orgId: 'org-src-1', decisionDate: '2026-12-01T08:00:00.000Z' },
    saltFingerprint: 'abc123def456',
    rulesVersion: '1.0.0',
    volumetry: { budgetMax: 100, measured: { Case: 2 }, measuredAt: '2026-12-01' },
    controls: {
      nonReidentification: { passed: true, checks: [], author: 'qa', checkedAt: '2026-12-01' },
      dryRunLoad: null,
      author: 'qa',
      date: '2026-12-01',
    },
  },
  lastLoad: null,
  lastLoads: [],
  lastVerifies: [],
  loadRecords: [],
};

/** The configuration the extension keeps. */
const CONFIG = {
  rootObject: 'Case',
  axes: [],
  edgeCases: [],
  budgetMaxRecords: 100,
  sasDir: '/home/qa/.sandforge-sas',
};

/** The file the extension makes of it: its folders left out. */
const EXPORTED = {
  fileName: 'case.sandforge-frozen.json',
  text: '{\n  "rootObject": "Case",\n  "axes": [],\n  "edgeCases": [],\n  "budgetMaxRecords": 100\n}\n',
  leftOut: ['sasDir'],
  rulesFile: { kind: 'none' },
};

const DIGEST = `sha256:${'c3'.repeat(32)}`;

/** The dataset as code, into the QA sandbox. */
const CODE = {
  configFile: 'case.sandforge-frozen.json',
  line: `npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target ${QA_SANDBOX.alias}`,
  yaml:
    'resources:\n  frozen-case:\n    kind: "frozen"\n    config: "case.sandforge-frozen.json"\n' +
    `    dataset:\n      path:\n        env: "SANDFORGE_FROZEN_DATASET"\n      version: "1.3.0"\n      digest: "${DIGEST}"\n`,
  dataset: { version: '1.3.0', digest: DIGEST },
  datasetDir: '/home/qa/.sandforge-sas/dataset',
  places: [],
};

/** A load of two cases into the QA sandbox, all written. */
const REPORT = {
  status: 'completed',
  orgId: QA_SANDBOX.id,
  mode: { pilot: false, reload: false },
  startedAt: '2026-12-01T10:00:00.000Z',
  durationMs: 4_000,
  alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
  placeholders: [],
  requiredDefaults: [],
  perObject: [
    {
      objectApiName: 'Case',
      fromFiles: 2,
      inserted: 2,
      reused: 0,
      skippedDuplicates: [],
      failed: [],
    },
  ],
  pass2: { resolved: 0, unresolved: [] },
  personContact: { restored: 0, unresolved: [] },
  purge: { deleted: {}, deactivated: {}, failures: [] },
  mappingPath: 'mapping',
  contractPath: 'contract',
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

/** The Frozen page, its status read: a dataset frozen on this machine. */
async function openFrozen(page: Page): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'frozen';
  });
  await page.goto('/');
  await bridge.seedOrgs();
  await page.waitForSelector('[data-testid="frozen-page"]', { timeout: 10_000 });
  await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
  await answerAll(bridge, 'frozen:status', 'frozen:status:response', { status: STATUS });
  return bridge;
}

test.describe('Frozen — the configuration as a file, the dataset as code', () => {
  test('Export writes the file the extension made, and Import replaces the configuration with one', async ({
    page,
  }) => {
    const bridge = await openFrozen(page);
    await page.getByTestId('page-tab-extract').click();
    await bridge.waitForMessage('frozen:config:get', { timeout: 10_000 });
    await answerAll(bridge, 'frozen:config:get', 'frozen:config:get:response', {
      config: CONFIG,
      sasDir: CONFIG.sasDir,
      datasetDir: STATUS.datasetDir,
    });
    await expect(page.getByTestId('frozen-config-export')).toBeEnabled({ timeout: 10_000 });

    await page.getByTestId('frozen-config-export').click();
    const asked = await bridge.waitForMessage('frozen:config:export', { timeout: 10_000 });
    await bridge.respond('frozen:config:export:response', EXPORTED, String(asked.id));
    const saved = await bridge.waitForMessage('file:save', { timeout: 10_000 });
    expect(saved.payload).toMatchObject({
      suggestedName: 'case.sandforge-frozen.json',
      content: EXPORTED.text,
      extensions: ['json'],
    });
    await expect(page.getByTestId('frozen-config-export-note')).toContainText('sasDir');
    const exported = await checkAccessibility(page);
    expect(exported.violations, formatViolations(exported.violations)).toEqual([]);

    await page.getByTestId('frozen-config-import-input').setInputFiles({
      name: 'claims.sandforge-frozen.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ rootObject: 'Claim__c', axes: [], edgeCases: [] })),
    });
    const imported = await bridge.waitForMessage('frozen:config:import', { timeout: 10_000 });
    expect(imported.payload).toEqual({
      config: { rootObject: 'Claim__c', axes: [], edgeCases: [] },
    });
    await bridge.respond(
      'frozen:config:import:response',
      { saved: true, kept: ['sasDir'] },
      String(imported.id),
    );
    await expect(page.getByTestId('frozen-config-imported')).toHaveText(
      'claims.sandforge-frozen.json imported: it replaced the configuration. ' +
        'Kept from this machine, as the file does not give them: sasDir.',
    );
    // The form reads the configuration again: the file's.
    await expect
      .poll(async () => (await bridge.getMessages('frozen:config:get')).length)
      .toBeGreaterThan(1);
    const done = await checkAccessibility(page);
    expect(done.violations, formatViolations(done.violations)).toEqual([]);
  });

  test("a load's report copies the line that loads the dataset again and the resource that pins it", async ({
    page,
  }) => {
    const bridge = await openFrozen(page);
    await page.getByTestId('page-tab-load').click();
    await page.getByTestId('frozen-load-target').click();
    await page.getByTestId(`frozen-load-target-option-${QA_SANDBOX.id}`).click();
    await expect(page.getByTestId('frozen-load-run')).toBeEnabled({ timeout: 10_000 });
    await page.getByTestId('frozen-load-run').click();
    await bridge.waitForMessage('frozen:load', { timeout: 10_000 });
    await answerAll(bridge, 'frozen:load', 'frozen:load:response', { report: REPORT });

    const code = await bridge.waitForMessage('frozen:asCode', { timeout: 10_000 });
    expect(code.payload).toEqual({ targetOrgId: QA_SANDBOX.id });
    await answerAll(bridge, 'frozen:asCode', 'frozen:asCode:response', CODE);
    await expect(page.getByTestId('frozen-load-as-code-code-text')).toHaveText(CODE.line, {
      timeout: 10_000,
    });
    await expect(page.getByTestId('frozen-load-as-code-code-hint')).toContainText(
      'SANDFORGE_FROZEN_DATASET',
    );

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByTestId('frozen-load-as-code-code-yaml').click();
    await expect(page.getByTestId('frozen-load-as-code-code-yaml-copied')).toHaveText('Copied');
    expect(await clipboardText(page)).toBe(CODE.yaml);
    const shown = await checkAccessibility(page);
    expect(shown.violations, formatViolations(shown.violations)).toEqual([]);
  });
});
