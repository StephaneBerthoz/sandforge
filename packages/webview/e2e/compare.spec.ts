import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';

import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { MOCK_ORGS, DEV_SANDBOX, QA_SANDBOX } from './fixtures';
import {
  askByKeyboard,
  confirmByKeyboard,
  expectOutcomeFocused,
  expectWorkFocused,
  pressByKeyboard,
} from './helpers/confirmByKeyboard';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * Compare panel E2E.
 *
 * Access rewritten for the panel-per-module world: the in-app sidebar this
 * file used to click through was deleted in 1.8.0 (11f12588), so every test
 * here boots the panel the way the extension does — `__SANDFORGE_MODULE__`
 * set before the app loads — and waits on `compare-page`, a page testid, not
 * on a shell element.
 *
 * The assertions are the ones the quarantined file meant to make, tightened:
 * where the old version settled for "the page is still visible", these read
 * the control the test is named after.
 */

/** A `CompareResult` shaped the way `CompareOrchestrator.execute` returns it. */
const MOCK_COMPARE_RESULT = {
  configId: '4f1a2b3c-0000-4000-8000-000000000001',
  sourceOrgId: DEV_SANDBOX.id,
  targetOrgId: QA_SANDBOX.id,
  mode: 'metadata',
  summary: {
    totalItems: 138,
    added: 5,
    removed: 2,
    modified: 8,
    unchanged: 120,
    notCompared: 3,
    byType: {},
  },
  content: {
    compared: 128,
    notCompared: { unreadable: 1, read_failed: 0, over_budget: 2 },
    budget: { components: 500, seconds: 90 },
  },
  // `CompareItem`, not the `{componentName, sourceContent}` shape the
  // quarantined fixture invented — `enrichDiffs` reads `fullName`,
  // `componentType`, `status`, `severity`, so the old fixture produced rows
  // with an undefined name and no risk at all.
  diffs: [
    {
      componentType: 'ApexTrigger',
      fullName: 'AccountTrigger',
      status: 'modified',
      sourceValue: 'trigger AccountTrigger on Account (before insert) { }',
      targetValue: 'trigger AccountTrigger on Account (before insert, before update) { }',
      severity: 'warning',
      deployable: true,
    },
    // DiffEngine's terms: `added` only the target holds, `removed` only the
    // source. The fixture had them the other way round, values and severity
    // included.
    {
      componentType: 'ApexClass',
      fullName: 'MyClass',
      status: 'added',
      targetValue: 'public class MyClass { }',
      severity: 'breaking',
      deployable: true,
    },
    {
      componentType: 'ApexClass',
      fullName: 'OldHelper',
      status: 'removed',
      sourceValue: 'public class OldHelper { }',
      severity: 'info',
      deployable: true,
    },
    {
      componentType: 'CustomObject',
      fullName: 'Legacy__c',
      status: 'unchanged',
      severity: 'info',
      deployable: true,
    },
    {
      componentType: 'ApexClass',
      fullName: 'pkg__Engine',
      status: 'not_compared',
      notComparedReason: 'unreadable',
      severity: 'info',
      deployable: false,
    },
  ],
  timestamp: '2026-09-10T09:00:00.000Z',
  duration: 4210,
};

/**
 * Answer *every* in-flight request of a type, each with its own correlationId.
 *
 * `useMessageResponse` drops any response whose `correlationId` is not the
 * request's id, and React StrictMode can leave two ids in flight for the same
 * query — answering only one leaves the live one hanging on its skeleton.
 *
 * Local to this spec on purpose: the shared helpers are read-only here.
 */
async function answerAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await page.waitForFunction(
    (type) => {
      const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
      return msgs.some((m) => {
        const envelope = m as Record<string, unknown>;
        const inner = (envelope.payload as Record<string, unknown> | undefined) ?? envelope;
        return inner.type === type;
      });
    },
    requestType,
    { timeout: 10_000 },
  );

  const ids = await page.evaluate((type) => {
    const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return msgs
      .map((m) => {
        const envelope = m as Record<string, unknown>;
        return (envelope.payload as Record<string, unknown> | undefined) ?? envelope;
      })
      .filter((m) => m.type === type)
      .map((m) => m.id as string);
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

/** Id of the most recent outgoing request of a type, for the error channel. */
async function lastRequestId(page: Page, requestType: string): Promise<string> {
  return page.evaluate((type) => {
    const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    const match = [...msgs]
      .map((m) => {
        const envelope = m as Record<string, unknown>;
        return (envelope.payload as Record<string, unknown> | undefined) ?? envelope;
      })
      .reverse()
      .find((m) => m.type === type) as Record<string, unknown> | undefined;
    return (match?.id as string) ?? 'unknown';
  }, requestType);
}

/**
 * Boot the compare panel exactly as the extension opens it.
 *
 * Order matters and is the one screenshots.spec.ts established: `setup` →
 * init script → `goto` → answer the mount burst → wait for the page testid.
 * Orgs have to land *before* the wait, because ComparePage short-circuits to
 * an `EmptyState` (which carries no `compare-page` testid) when fewer than two
 * orgs are connected.
 */
async function openComparePanel(
  page: Page,
  orgs: readonly unknown[] = MOCK_ORGS,
): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'compare';
  });
  await page.goto('/');
  await bridge.seedOrgs(orgs);
  return bridge;
}

/** Pick source + target orgs and one category, then fire the comparison. */
async function startComparison(page: Page): Promise<void> {
  await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
  await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
  await page.getByTestId('cat-ApexClass').click();
  await page.getByTestId('cat-ApexTrigger').click();
  await page.getByTestId('run-compare-btn').click();
}

/** Run a comparison end to end and settle on rendered results. */
async function completeComparison(page: Page): Promise<void> {
  await startComparison(page);
  await answerAll(page, 'compare:execute', 'compare:execute:response', MOCK_COMPARE_RESULT);
  await expect(page.getByTestId('compare-summary')).toBeVisible({ timeout: 10_000 });
}

/** Pick the two orgs, all Org overview needs, and open it: no category, no run. */
async function openOverview(page: Page): Promise<void> {
  await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
  await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
  await page.getByTestId('page-tab-overview').click();
}

/** The type of every request the page has sent, in order. */
async function sentTypes(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return msgs.map((m) => {
      const envelope = m as Record<string, unknown>;
      const inner = (envelope.payload as Record<string, unknown> | undefined) ?? envelope;
      return String(inner.type);
    });
  });
}

/** What `CompareHandler.handlePermissions` posts: names split three ways. */
const PERMISSIONS_ANSWER = {
  permissions: {
    permissionSets: {
      sourceOnly: [{ name: 'Sales_Admin', label: 'Sales Admin' }],
      targetOnly: [],
      shared: [{ name: 'Support_Agent', label: 'Support Agent' }],
    },
    profiles: {
      sourceOnly: [],
      targetOnly: [{ name: 'Read Only' }],
      shared: [{ name: 'System Administrator' }],
    },
  },
};

/** What `CompareHandler.handleSnapshots` posts: one capture of both orgs, taken now. */
const SNAPSHOT_ANSWER = {
  snapshot: {
    source: {
      orgId: DEV_SANDBOX.id,
      totalObjects: 812,
      customObjects: 44,
      standardObjects: 768,
      queryableObjects: 790,
    },
    target: {
      orgId: QA_SANDBOX.id,
      totalObjects: 806,
      customObjects: 41,
      standardObjects: 765,
      queryableObjects: 784,
    },
    diff: { sourceOnly: ['Legacy__c'], targetOnly: [], sharedCount: 805 },
    capturedAt: '2026-09-10T09:05:00.000Z',
  },
};

/** What `CompareHandler.handleDrift` posts: five Organization fields of both orgs. */
const DRIFT_ANSWER = {
  drift: {
    items: [
      {
        setting: 'Organization.DefaultLocaleSidKey',
        sourceValue: 'fr_FR',
        targetValue: 'en_US',
        status: 'drift',
      },
      {
        setting: 'Organization.TimeZoneSidKey',
        sourceValue: 'Europe/Paris',
        targetValue: 'Europe/Paris',
        status: 'match',
      },
    ],
    totalChecked: 2,
    driftCount: 1,
    matchCount: 1,
    missingCount: 0,
    detectedAt: '2026-09-10T09:06:00.000Z',
  },
};

test.describe('Compare panel — org prerequisites', () => {
  test('falls back to the empty state when only one org is connected', async ({ page }) => {
    await openComparePanel(page, [DEV_SANDBOX]);

    const emptyState = page.getByTestId('empty-state');
    await expect(emptyState).toBeVisible({ timeout: 10_000 });
    await expect(emptyState.getByRole('heading')).toHaveText('Compare Org');
    await expect(emptyState).toContainText(
      "Compare two orgs' metadata and settings, and deploy what differs",
    );
    // The first step is the one-org variant, not the connect-two variant.
    await expect(page.getByTestId('empty-step-0')).toContainText('second');
    await expect(page.getByTestId('compare-page')).toHaveCount(0);
  });

  test('says a picked org disconnected meanwhile, shows no other in its picker, and runs nothing', async ({
    page,
  }) => {
    // Disconnected from the Organizations panel while Compare kept it picked,
    // the source picker showed the first org left, and Run sent the old id.
    const uat = {
      ...QA_SANDBOX,
      id: 'org-tgt-2',
      alias: 'UatSandbox',
      username: 'uat@sandbox.com',
    };
    await openComparePanel(page, [DEV_SANDBOX, QA_SANDBOX, uat]);
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 10_000 });
    await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
    await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
    await page.getByTestId('cat-ApexClass').click();
    const runBtn = page.getByTestId('run-compare-btn');
    await expect(runBtn).toBeEnabled();

    await sendExtensionMessage(page, {
      type: 'state:sync',
      id: 'state-sync-disconnected',
      payload: {
        orgs: [QA_SANDBOX, uat],
        settings: {},
        activeOperations: [],
        extensionReady: true,
        selectedOrgId: null,
      },
    });

    const source = page.getByTestId('org-ribbon-source');
    await expect(source.getByTestId('org-ribbon-source-not-held')).toHaveText(
      'An org this machine no longer holds',
    );
    await expect(source.getByTestId('org-ribbon-source-id')).toHaveText(DEV_SANDBOX.id);
    await expect(page.getByLabel('Source Org')).toHaveValue('');
    await expect(runBtn).toBeDisabled();
    await expect(page.getByTestId('compare-run-needs')).toHaveText(
      'Pick a source and a different target org',
    );
    const results = await checkAccessibility(page);
    expect(results.violations.length, formatViolations(results.violations)).toBe(0);

    await page.getByLabel('Source Org').selectOption(uat.id);
    await expect(source.getByTestId('org-ribbon-source-not-held')).toHaveCount(0);
    await expect(runBtn).toBeEnabled();
  });
});

test.describe('Compare panel — controls', () => {
  test.beforeEach(async ({ page }) => {
    await openComparePanel(page);
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 10_000 });
  });

  test('opens straight into the compare page when the extension boots the panel', async ({
    page,
  }) => {
    // No sidebar, no click-through: the module id alone routes PanelRouter.
    await expect(page.getByTestId('compare-page')).toBeVisible();
    await expect(page.getByTestId('org-selector')).toBeVisible();
    await expect(page.getByTestId('category-selector')).toBeVisible();
  });

  test('displays page header with the Compare title', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: 'Compare Org' })).toBeVisible();
    // The launcher's phrase: the Differences tab says no comparison has run.
    await expect(page.getByTestId('page-header-subtitle')).toHaveText(
      "Compare two orgs' metadata and settings, and deploy what differs",
    );
  });

  test('displays the org selector with every connected org', async ({ page }) => {
    const source = page.getByLabel('Source Org');
    const target = page.getByLabel('Target Org');

    await expect(source).toBeVisible();
    await expect(target).toBeVisible();
    // The type suffix is the one the org badges show (orgOptionLabel).
    await expect(source.locator('option')).toHaveText([
      'Select source org',
      'DevSandbox [SANDBOX]',
      'QASandbox [SANDBOX]',
    ]);

    // Picking the same org on both sides raises the guard warning.
    await source.selectOption(DEV_SANDBOX.id);
    await target.selectOption(DEV_SANDBOX.id);
    await expect(page.getByTestId('org-same-warning')).toHaveText(
      'Source and target orgs must be different',
    );
  });

  test('run compare button is disabled until orgs and categories are picked, and says why under it', async ({
    page,
  }) => {
    const runBtn = page.getByTestId('run-compare-btn');
    const needs = page.getByTestId('compare-run-needs');
    await expect(runBtn).toBeVisible();
    await expect(runBtn).toHaveText('Run Comparison');
    await expect(runBtn).toBeDisabled();
    await expect(needs).toHaveText('Pick a source and a different target org');
    await expect(runBtn).toHaveAccessibleDescription('Pick a source and a different target org');

    // Orgs alone are not enough — a comparison with no category is a no-op.
    await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
    await page.getByLabel('Target Org').selectOption(QA_SANDBOX.id);
    await expect(runBtn).toBeDisabled();
    await expect(needs).toHaveText('Pick at least one category');

    await page.getByTestId('cat-ApexClass').click();
    await expect(runBtn).toBeEnabled();
    await expect(needs).toHaveCount(0);

    // And the same org on both sides disables it again.
    await page.getByLabel('Target Org').selectOption(DEV_SANDBOX.id);
    await expect(runBtn).toBeDisabled();
    await expect(needs).toHaveText('Pick a source and a different target org');
  });

  test('offers no Schema Advice beside Run Comparison', async ({ page }) => {
    // It described four fixed objects of the source org in English sentences,
    // compared nothing, and is gone with its request.
    await expect(page.getByTestId('run-compare-btn')).toBeVisible();
    await expect(page.getByTestId('schema-advice-btn')).toHaveCount(0);
    await expect(page.getByTestId('page-header-actions').getByRole('button')).toHaveCount(1);
  });

  test('shows the no-results message before any comparison has run', async ({ page }) => {
    await expect(page.getByTestId('compare-no-results')).toHaveText('No comparison results yet');
    await expect(page.getByTestId('compare-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('compare-summary')).toHaveCount(0);
  });

  test('offers its three tabs before any comparison has run, Deploy from Diff beside Differences', async ({
    page,
  }) => {
    // Five tabs waited behind a diff, Deploy last, while three of them read
    // nothing but the two orgs.
    await expect(page.getByTestId('page-tabs').getByRole('tab')).toHaveText([
      'Differences',
      'Deploy from Diff',
      'Org overview',
    ]);
    await expect(page.getByTestId('page-tab-diff')).toHaveAttribute('aria-selected', 'true');

    await page.getByTestId('page-tab-deploy').click();
    await expect(page.getByTestId('compare-deploy-needs-run')).toHaveText(
      'Deploy from Diff deploys what a comparison finds: pick categories, then click Run Comparison.',
    );
    await expect(page.getByTestId('compare-no-results')).toHaveCount(0);
  });
});

test.describe('Compare panel — running a comparison', () => {
  test.beforeEach(async ({ page }) => {
    await openComparePanel(page);
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 10_000 });
  });

  test('shows loading skeleton while the comparison is in flight', async ({ page }) => {
    await startComparison(page);

    // Nothing has answered `compare:execute` yet: the page must say it is
    // working, not sit on the "no results" line as if nothing had happened.
    await expect(page.getByTestId('compare-skeleton')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('run-compare-btn')).toHaveText('Comparing...');
    await expect(page.getByTestId('run-compare-btn')).toBeDisabled();

    await answerAll(page, 'compare:execute', 'compare:execute:response', MOCK_COMPARE_RESULT);

    await expect(page.getByTestId('compare-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('run-compare-btn')).toHaveText('Run Comparison');
  });

  test('displays compare results after receiving the response', async ({ page }) => {
    await completeComparison(page);

    // Summary bar reads the response's own counts, as a deployment reads
    // them: what only the source holds under a plus, what only the target
    // holds under a minus, and a line saying what each means.
    const summary = page.getByTestId('compare-summary');
    await expect(summary).toContainText('+2 only in the source');
    await expect(summary).toContainText('-5 only in the target');
    await expect(summary).toContainText('~8 modified');
    await expect(summary).toContainText('=120 unchanged');
    // In both orgs, content not compared: counted apart, and said why.
    await expect(summary).toContainText('?3 not compared');
    await expect(page.getByTestId('compare-change-legend')).toContainText(
      'Only in the source (+): a deployment creates it in the target.',
    );
    await expect(page.getByTestId('compare-coverage-compared')).toHaveText(
      'Components both orgs hold whose content was compared: 128 of 131.',
    );
    await expect(page.getByTestId('compare-coverage-unreadable')).toHaveText(
      'Content that cannot be read, such as Apex from a managed package: 1',
    );

    // Risk scoring runs over the diffs, not over the summary.
    await expect(page.getByTestId('risk-score-card')).toBeVisible();
    await expect(page.getByTestId('risk-score-value')).not.toBeEmpty();

    // Diff groups: the three changed items land in "Apex Code", and the
    // managed class nobody could read is not one of them; the unchanged
    // CustomObject is filtered out by enrichDiffs, so no "Data Model" group
    // exists.
    await expect(page.getByTestId('diff-groups')).toBeVisible();
    const apexGroup = page.getByTestId('diff-group-Apex Code');
    await expect(apexGroup).toBeVisible();
    await expect(apexGroup).toContainText('3 changes');
    await expect(page.getByTestId('diff-group-Data Model')).toHaveCount(0);

    // Expanding the group lists the components by their real API names.
    await page.getByTestId('diff-group-toggle-Apex Code').click();
    await expect(page.getByTestId('diff-item-AccountTrigger')).toBeVisible();
    await expect(page.getByTestId('diff-item-MyClass')).toBeVisible();
    await expect(page.getByTestId('diff-item-OldHelper')).toBeVisible();
    await expect(page.getByTestId('diff-item-pkg__Engine')).toHaveCount(0);

    // And a component opens its detail modal.
    await page.getByTestId('diff-item-OldHelper').click();
    await expect(page.getByTestId('diff-detail-modal')).toBeVisible();
    await expect(page.getByTestId('diff-detail-name')).toContainText('OldHelper');
    await expect(page.getByTestId('diff-source-value')).toContainText('public class OldHelper { }');
    await page.getByTestId('close-diff-modal').click();
    await expect(page.getByTestId('diff-detail-modal')).toHaveCount(0);
  });

  /**
   * No host theme here: the page paints the fallbacks of its own tokens, as
   * any host that sends no `--vscode-*` colour shows it. The count of a group
   * read #868686 on the #252526 of its header, 4.21:1. The scans per theme
   * pass, VS Code sending its own description colour.
   */
  test('reads the count of each group of changes at 4.5:1 at least, with no host theme', async ({
    page,
  }) => {
    await completeComparison(page);
    const count = page.getByTestId('diff-group-Apex Code').getByText('3 changes');
    await expect(count).toBeVisible();
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue(
          '--vscode-descriptionForeground',
        ),
      ),
    ).toBe('');

    const results = await new AxeBuilder({ page })
      .include('[data-testid="diff-groups"]')
      .withRules(['color-contrast'])
      .analyze();
    expect(results.violations, formatViolations(results.violations)).toEqual([]);
    // Positive control: axe measured the count rather than skipping it.
    const measured = results.passes.flatMap((rule) => rule.nodes.map((node) => node.html));
    expect(measured.some((html) => html.includes('3 changes'))).toBe(true);
  });

  test('leaves managed package components out when the box is unticked, and says how many', async ({
    page,
  }) => {
    const includeManaged = page.getByLabel('Include managed package components');
    await expect(includeManaged).toBeChecked();
    await includeManaged.uncheck();
    await startComparison(page);

    const [request] = await page.evaluate(() => {
      const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
      return posted
        .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
        .filter((m) => m.type === 'compare:execute');
    });
    expect(request.payload).toMatchObject({ includeManaged: false });

    await answerAll(page, 'compare:execute', 'compare:execute:response', {
      ...MOCK_COMPARE_RESULT,
      content: { ...MOCK_COMPARE_RESULT.content, managedLeftOut: 4 },
    });
    await expect(page.getByTestId('compare-coverage-managed-left-out')).toHaveText(
      'Installed by a managed package, left out as asked: 4',
    );
    // The subtitle no longer says no comparison has run.
    await expect(page.getByTestId('compare-page')).not.toContainText('No comparison results yet');
  });

  test('says nothing differs when a comparison found no difference', async ({ page }) => {
    await startComparison(page);
    await answerAll(page, 'compare:execute', 'compare:execute:response', {
      ...MOCK_COMPARE_RESULT,
      summary: { ...MOCK_COMPARE_RESULT.summary, added: 0, removed: 0, modified: 0 },
      diffs: MOCK_COMPARE_RESULT.diffs.filter(
        (diff) => diff.status === 'unchanged' || diff.status === 'not_compared',
      ),
    });

    await expect(page.getByTestId('no-diffs')).toHaveText(
      'Nothing differs: both orgs hold the same components, and each one compared by content ' +
        'is the same in both.',
    );
    await expect(page.getByTestId('compare-page')).not.toContainText('No comparison results yet');
  });

  test('error banner surfaces a failed comparison and can be dismissed', async ({ page }) => {
    await startComparison(page);

    // CompareHandler replies on `compare:error` when the orchestrator throws;
    // the banner is the only place the user ever sees that string.
    const correlationId = await lastRequestId(page, 'compare:execute');
    await sendExtensionMessage(page, {
      type: 'compare:error',
      id: `err-${correlationId}`,
      correlationId,
      payload: { message: 'Connection timeout while retrieving metadata' },
    });

    const banner = page.getByTestId('compare-error');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('Connection timeout while retrieving metadata');
    await expect(page.getByTestId('compare-skeleton')).toHaveCount(0);

    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toHaveCount(0);
  });
});

test.describe('Compare panel — results tabs', () => {
  test.beforeEach(async ({ page }) => {
    await openComparePanel(page);
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 10_000 });
    await completeComparison(page);
  });

  test('shows the comparison on Differences, Deploy from Diff beside it', async ({ page }) => {
    await expect(page.getByTestId('page-tabs').getByRole('tab')).toHaveText([
      'Differences',
      'Deploy from Diff',
      'Org overview',
    ]);
    await expect(page.getByTestId('page-tab-diff')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('page-tab-deploy')).toHaveAttribute('aria-selected', 'false');
    await expect(page.getByTestId('risk-score-card')).toBeVisible();

    // What the comparison found belongs to Differences: Org overview does not
    // sit under the risk score of a diff it does not need.
    await page.getByTestId('page-tab-overview').click();
    await expect(page.getByTestId('risk-score-card')).toHaveCount(0);
    await expect(page.getByTestId('compare-summary')).toHaveCount(0);
  });

  test('folds the configuration to one line once the comparison is in, and Edit unfolds it', async ({
    page,
  }) => {
    // It stayed open above the result, and the tabs began about 1,030 px down.
    const summary = page.getByTestId('compare-config-summary');
    await expect(summary.getByTestId('compare-config-summary-text')).toHaveText(
      'DevSandbox → QASandbox · 2 categories',
    );
    await expect(page.getByTestId('org-selector')).toHaveCount(0);
    await expect(page.getByTestId('category-selector')).toHaveCount(0);

    await summary.getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByLabel('Source Org')).toBeFocused();
    await expect(page.getByTestId('category-selector')).toBeVisible();
    await expect(page.getByTestId('compare-summary')).toBeVisible();
  });
});

test.describe('Compare panel — Org overview, with no comparison run', () => {
  test.beforeEach(async ({ page }) => {
    await openComparePanel(page);
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 10_000 });
  });

  test('says what it waits for, and asks the orgs nothing, until two different orgs are picked', async ({
    page,
  }) => {
    await page.getByTestId('page-tab-overview').click();
    await expect(page.getByTestId('compare-overview-needs')).toHaveText(
      'Pick a source and a different target org: this tab reads their objects, permission sets ' +
        'and profiles, and five Organization settings, with no comparison to run.',
    );
    await page.getByLabel('Source Org').selectOption(DEV_SANDBOX.id);
    await page.getByLabel('Target Org').selectOption(DEV_SANDBOX.id);
    await expect(page.getByTestId('compare-overview-needs')).toBeVisible();
    expect(await sentTypes(page)).not.toContain('compare:snapshots');
  });

  test('starts right under the two orgs it reads, the categories kept for Differences', async ({
    page,
  }) => {
    // Before a first run the eighteen categories stayed open above it, and
    // what it read began about a thousand pixels down.
    await page.getByTestId('cat-ApexClass').click();
    await openOverview(page);
    await expect(page.getByTestId('compare-overview')).toBeVisible();
    await expect(page.getByTestId('category-selector')).toHaveCount(0);
    await expect(page.getByTestId('compare-run-needs')).toHaveCount(0);

    const ribbon = await page.getByTestId('org-selector').boundingBox();
    const overview = await page.getByTestId('compare-overview').boundingBox();
    expect(ribbon).not.toBeNull();
    expect(overview).not.toBeNull();
    // Only the tab bar lies between them.
    expect((overview?.y ?? 0) - ((ribbon?.y ?? 0) + (ribbon?.height ?? 0))).toBeLessThan(120);

    await page.getByTestId('page-tab-diff').click();
    await expect(page.getByTestId('cat-ApexClass')).toHaveAttribute('aria-checked', 'true');
  });

  test('reads the objects, permission sets and profiles, and settings of both orgs at once', async ({
    page,
  }) => {
    // The three ask the two orgs alone: they were three tabs that waited
    // behind a diff of 24 to 106 s.
    await openOverview(page);
    await answerAll(page, 'compare:snapshots', 'compare:snapshots:response', SNAPSHOT_ANSWER);
    await answerAll(
      page,
      'compare:permissions',
      'compare:permissions:response',
      PERMISSIONS_ANSWER,
    );
    await answerAll(page, 'compare:drift', 'compare:drift:response', DRIFT_ANSWER);

    // Data waits to be asked: its counts take up to 185 requests.
    await expect(page.getByTestId('compare-overview').getByRole('heading')).toHaveText([
      'Objects',
      'Data',
      'Permission sets & profiles',
      'Organization settings',
    ]);
    expect(await sentTypes(page)).not.toContain('compare:data');
    expect(await sentTypes(page)).not.toContain('compare:execute');
    expect((await lastRequest(page, 'compare:drift')).payload).toEqual({
      sourceOrgId: DEV_SANDBOX.id,
      targetOrgId: QA_SANDBOX.id,
    });
    const results = await checkAccessibility(page);
    expect(results.violations.length, formatViolations(results.violations)).toBe(0);
  });

  /**
   * Was a product gap: `CompareHandler.handlePermissions` posts
   * `{ permissions: { permissionSets, profiles } }` — names split three ways —
   * while the tab read the payload as `PermissionMatrixRow[]` and handed it to
   * a CRUD matrix, whose `rows.map` threw and took the whole panel down.
   *
   * The extension's data is real, so the tab reads it: which permission sets
   * and profiles each org has, ✓/✗ per side. Nothing anywhere computes object
   * CRUD, so no CRUD column is rendered to suggest access was audited — this
   * test holds that absence in place as much as the presence of the rows.
   */
  test('permission sets & profiles section shows which ones each org has', async ({ page }) => {
    await openOverview(page);
    await answerAll(
      page,
      'compare:permissions',
      'compare:permissions:response',
      PERMISSIONS_ANSWER,
    );

    const matrix = page.getByTestId('perm-presence-matrix');
    await expect(matrix).toBeVisible({ timeout: 10_000 });

    // The two sides are the two orgs, not four CRUD letters.
    await expect(page.getByTestId('perm-header-source')).toHaveText('Source Org');
    await expect(page.getByTestId('perm-header-target')).toHaveText('Target Org');

    // Source-only permission set: present left, absent right, named in the
    // same vocabulary as the summary bar above it.
    await expect(page.getByTestId('perm-source-PermissionSet-Sales_Admin')).toHaveText('✓');
    await expect(page.getByTestId('perm-target-PermissionSet-Sales_Admin')).toHaveText('✗');
    await expect(page.getByTestId('perm-status-PermissionSet-Sales_Admin')).toHaveText(
      'Only in the source',
    );
    await expect(matrix).toContainText('Sales Admin');

    // Target-only profile is the mirror case; shared entries read Unchanged.
    await expect(page.getByTestId('perm-source-Profile-Read Only')).toHaveText('✗');
    await expect(page.getByTestId('perm-status-Profile-Read Only')).toHaveText(
      'Only in the target',
    );
    await expect(page.getByTestId('perm-status-Profile-System Administrator')).toHaveText(
      'Unchanged',
    );

    // Honesty lock: the CRUD grid nothing feeds must not come back.
    await expect(page.getByTestId('perm-matrix')).toHaveCount(0);
    await expect(page.getByTestId('perm-yes')).toHaveCount(0);

    // And the panel itself survived the tab — the whole point of the fix.
    await expect(page.getByTestId('compare-page')).toBeVisible();
  });

  /**
   * Was a product gap: `CompareHandler.handleSnapshots` posts
   * `{ snapshot: { source, target, diff, capturedAt } }` — one capture of both
   * orgs, taken now — while the tab read it as `OrgSnapshot[]` and spread it
   * with `[...snapshots]`, which throws on a plain object.
   *
   * Nothing in the extension stores snapshots over time, so the timeline had
   * no possible input, and its "Create Snapshot" button promised a capability
   * that does not exist. The tab renders the comparison that does: object
   * totals per org and the objects only one side has.
   */
  test('objects section shows both orgs object totals and what only one side has', async ({
    page,
  }) => {
    await openOverview(page);
    await answerAll(page, 'compare:snapshots', 'compare:snapshots:response', SNAPSHOT_ANSWER);

    await expect(page.getByTestId('snapshot-comparison')).toBeVisible({ timeout: 10_000 });

    // Both totals come from the response, each under its own org.
    await expect(page.getByTestId('snapshot-source-total')).toHaveText('812 objects');
    await expect(page.getByTestId('snapshot-target-total')).toHaveText('806 objects');
    await expect(page.getByTestId('snapshot-source')).toContainText('Source Org');
    await expect(page.getByTestId('snapshot-target')).toContainText('Target Org');

    // The one object the target lacks is named, not just counted.
    await expect(page.getByTestId('snapshot-object-Legacy__c')).toBeVisible();
    await expect(page.getByTestId('snapshot-object-status-Legacy__c')).toHaveText(
      'Only in the source',
    );

    // The shared count is the sample size: without it an empty list of
    // differences could pass for "nothing was compared".
    await expect(page.getByTestId('snapshot-shared-count')).toHaveText('805 objects');
    // Said as a date in the panel's language, no longer as the raw stamp.
    await expect(page.getByTestId('snapshot-captured-at')).toContainText('Read at Sep 10, 2026');
    await expect(page.getByTestId('snapshot-captured-at')).not.toContainText('2026-09-10T');

    // Honesty lock: no history, so no timeline and no snapshot-taking button.
    await expect(page.getByTestId('snapshot-timeline')).toHaveCount(0);
    await expect(page.getByTestId('create-snapshot-btn')).toHaveCount(0);
    await expect(page.getByTestId('compare-page')).not.toContainText('No snapshots available');

    await expect(page.getByTestId('compare-page')).toBeVisible();
  });

  /**
   * Was a product gap: `CompareHandler.handleDrift` posts
   * `{ drift: { items, totalChecked, driftCount, ... } }` — org *settings*,
   * read off the `Organization` record on both sides — while the dashboard
   * read `drift.driftedComponents` and `drift.driftScore`, two fields no
   * producer in the codebase has ever computed.
   *
   * The items are settings, so the tab renders settings, and scores them by
   * the same four-way vocabulary the rest of the page uses.
   */
  test('settings section shares out the settings the extension actually compared', async ({
    page,
  }) => {
    await openOverview(page);
    await answerAll(page, 'compare:drift', 'compare:drift:response', DRIFT_ANSWER);

    await expect(page.getByTestId('settings-drift')).toBeVisible({ timeout: 10_000 });

    // Both compared settings are listed with the values behind the verdict.
    await expect(page.getByTestId('drift-source-Organization.DefaultLocaleSidKey')).toHaveText(
      'fr_FR',
    );
    await expect(page.getByTestId('drift-target-Organization.DefaultLocaleSidKey')).toHaveText(
      'en_US',
    );
    await expect(page.getByTestId('drift-status-Organization.DefaultLocaleSidKey')).toHaveText(
      'Modified',
    );
    await expect(page.getByTestId('drift-status-Organization.TimeZoneSidKey')).toHaveText(
      'Unchanged',
    );

    // 1 of the 2 settings differs: the share is that fraction, and the counts
    // that make up its denominator are on screen beside it.
    await expect(page.getByTestId('settings-drift')).toContainText('50%');
    await expect(page.getByTestId('drift-modified')).toContainText('~1');
    await expect(page.getByTestId('drift-unchanged')).toContainText('=1');
    await expect(page.getByTestId('drift-added')).toContainText('-0');

    // Honesty lock: with one setting differing, the old "No drift detected"
    // line would be a false all-clear.
    await expect(page.getByTestId('compare-page')).not.toContainText('No drift detected');

    await expect(page.getByTestId('compare-page')).toBeVisible();
  });

  /**
   * The other half of the contract: a well-formed envelope that carries
   * nothing comparable is reported, not rendered.
   *
   * An empty drift dashboard reads as "these two orgs agree" — a measurement
   * the extension never made. v1.19.0 spent a release deleting that class of
   * lie; this test keeps it out of the compare panel.
   */
  test('settings section reports an empty answer instead of implying the orgs agree', async ({
    page,
  }) => {
    await openOverview(page);
    await answerAll(page, 'compare:drift', 'compare:drift:response', {
      drift: {
        items: [],
        totalChecked: 0,
        driftCount: 0,
        matchCount: 0,
        missingCount: 0,
        detectedAt: '2026-09-10T09:06:00.000Z',
      },
    });

    const banner = page.getByTestId('compare-drift-error');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('The answer to this section held nothing to compare.');
    await expect(page.getByTestId('settings-drift')).toHaveCount(0);
    await expect(page.getByTestId('compare-page')).not.toContainText('No drift detected');
    await expect(page.getByTestId('compare-page')).toBeVisible();
  });
});

/** What `CompareHandler.handleData` posts: the records of both orgs, by counts and names. */
const DATA_ANSWER = {
  data: {
    objects: [
      { objectApiName: 'Invoice__c', source: 1204, target: 0, counted: true },
      { objectApiName: 'Contact', source: 3542, target: 120, counted: false },
    ],
    notRecounted: 0,
    traits: {
      personAccounts: { source: 'on', target: 'off' },
      multiCurrency: { source: 'on', target: 'on' },
      stateCountryPicklists: { source: 'on', target: 'on' },
      currenciesInactiveInTarget: ['GBP'],
    },
    recordTypes: [
      { objectApiName: 'Account', recordType: 'Partner', sourceRecords: 12, inTarget: 'absent' },
    ],
    recordTypesUnread: [],
    customSettings: [{ objectApiName: 'Endpoints__c', source: 3, target: 'absent' }],
    customSettingsUncounted: 0,
    readAt: '2026-09-10T09:07:00.000Z',
  },
};

test.describe('Compare panel — Org overview, the data of the two orgs', () => {
  test.beforeEach(async ({ page }) => {
    await openComparePanel(page);
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 10_000 });
  });

  test('compares the data when asked, and opens Forge on the table the target holds none of', async ({
    page,
  }) => {
    await openOverview(page);
    await expect(page.getByTestId('data-intro')).toContainText('185 requests at most');
    await page.getByTestId('data-compare-run').click();
    expect((await lastRequest(page, 'compare:data')).payload).toEqual({
      sourceOrgId: DEV_SANDBOX.id,
      targetOrgId: QA_SANDBOX.id,
    });
    await answerAll(page, 'compare:data', 'compare:data:response', DATA_ANSWER);

    await expect(page.getByTestId('data-empty-in-target')).toHaveText(
      'The target org holds no record of 1 object the source org holds records of.',
    );
    await expect(page.getByTestId('data-object-source-Contact')).toHaveText('≈3,542');
    await expect(page.getByTestId('data-feature-personAccounts')).toContainText(
      'Salesforce Support turns them on',
    );
    await expect(page.getByTestId('data-currencies')).toContainText('GBP');
    await expect(page.getByTestId('data-record-type-Account.Partner')).toContainText(
      'Deploy from Diff deploys it',
    );
    await expect(page.getByTestId('data-setting-Endpoints__c')).toContainText('Target Org absent');
    const results = await checkAccessibility(page);
    expect(results.violations.length, formatViolations(results.violations)).toBe(0);

    await page
      .getByRole('button', { name: 'Clone Invoice__c from the source org with Forge' })
      .click();
    await expect(page.getByTestId('forge-page')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('forge-input-soql')).toHaveValue('SELECT Id FROM Invoice__c');
    await expect(page.getByTestId('forge-input-soql')).toBeVisible();
  });
});

test.describe('Compare panel — Deploy from Diff', () => {
  test.beforeEach(async ({ page }) => {
    await openComparePanel(page);
    await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 10_000 });
    await completeComparison(page);
  });

  /**
   * The deploy tab validates first: the page sends the components picked to
   * `compare:validate-deployment`, and only the validation that succeeded can
   * be deployed — by name, once the target's alias is typed. The deployment
   * request carries the validation's id and nothing that describes what to
   * deploy, so what the target takes is what it checked.
   */
  test('deploy tab validates what is picked, then deploys that validation once confirmed', async ({
    page,
  }) => {
    await page.getByTestId('page-tab-deploy').click();
    await expect(page.getByTestId('compare-deploy')).toBeVisible();

    // The trigger differs and the helper is only in the source: both can go.
    // The class only the target holds, and the one it cannot read, cannot.
    await expect(page.getByTestId('deploy-pick-ApexTrigger:AccountTrigger')).toBeVisible();
    await expect(page.getByTestId('deploy-pick-ApexClass:OldHelper')).toBeVisible();
    await expect(page.getByTestId('deploy-reason-only_in_target')).toContainText('MyClass');
    await expect(page.getByTestId('deploy-reason-unreadable')).toContainText('pkg__Engine');

    await page.getByTestId('deploy-pick-ApexTrigger:AccountTrigger').check();
    // Apex picked: the risk card advises the target's own tests.
    await expect(page.getByTestId('deploy-test-level-RunLocalTests')).toBeChecked();
    await pressByKeyboard(page, page.getByTestId('deploy-validate-btn'));
    await expectWorkFocused(page.getByTestId('deploy-progress'));

    const validation = await lastRequest(page, 'compare:validate-deployment');
    expect(validation.payload).toEqual({
      sourceOrgId: DEV_SANDBOX.id,
      targetOrgId: QA_SANDBOX.id,
      components: [{ componentType: 'ApexTrigger', fullName: 'AccountTrigger' }],
      testLevel: 'RunLocalTests',
    });
    await answerAll(page, 'compare:validate-deployment', 'compare:validate-deployment:response', {
      report: deploymentReport({ checkOnly: true, deployId: '0Af000000000001' }),
    });
    await expect(page.getByTestId('deploy-validation-report-verdict')).toHaveText(
      'Validated in QASandbox: it compiled everything, ran the tests asked for, and kept nothing.',
    );
    await expect(page.getByTestId('deploy-validation-report-where')).toHaveText(
      'QASandbox lists it in Setup › Deployment Status, as 0Af000000000001.',
    );

    await askByKeyboard(page, page.getByTestId('deploy-deploy-btn'));
    await confirmByKeyboard(page, 'QASandbox');
    await expectWorkFocused(page.getByTestId('deploy-progress'));

    const deployment = await lastRequest(page, 'compare:deploy');
    expect(deployment.payload).toEqual({
      validationId: '0Af000000000001',
      targetOrgId: QA_SANDBOX.id,
    });
    await answerAll(page, 'compare:deploy', 'compare:deploy:response', {
      report: deploymentReport({ checkOnly: false, deployId: '0Af000000000002' }),
    });
    await expect(page.getByTestId('deploy-deployment-report-verdict')).toHaveText(
      'Deployed to QASandbox.',
    );
    await expectOutcomeFocused(page.getByTestId('deploy-deployment-report-outcome'));
    // One validation, one deployment: the button does not come back.
    await expect(page.getByTestId('deploy-deploy-btn')).toHaveCount(0);
  });

  test('deploy tab shows why a validation failed, line by line, and offers no deployment', async ({
    page,
  }) => {
    await page.getByTestId('page-tab-deploy').click();
    await page.getByTestId('deploy-pick-ApexClass:OldHelper').check();
    await page.getByTestId('deploy-test-level-RunSpecifiedTests').check();
    await page.getByTestId('deploy-test-names').fill('OldHelperTest');
    await page.getByTestId('deploy-validate-btn').click();

    await answerAll(page, 'compare:validate-deployment', 'compare:validate-deployment:response', {
      report: deploymentReport({
        checkOnly: true,
        deployId: '0Af000000000003',
        status: 'Failed',
        success: false,
        components: [
          {
            componentType: 'ApexClass',
            fullName: 'OldHelper',
            outcome: 'failed',
            problem: 'Variable does not exist: total',
            problemType: 'Error',
            fileName: 'classes/OldHelper.cls',
            line: 12,
            column: 5,
          },
        ],
        testFailures: [
          {
            className: 'OldHelperTest',
            methodName: 'charges',
            message: 'System.AssertException: Assertion Failed',
            line: 21,
          },
        ],
      }),
    });

    await expect(page.getByTestId('deploy-validation-report-verdict')).toHaveText(
      'The validation failed in QASandbox: nothing can be deployed until a validation succeeds.',
    );
    await expect(
      page.getByTestId('deploy-validation-report-component-ApexClass-OldHelper'),
    ).toContainText('line 12, column 5');
    await expect(page.getByTestId('deploy-validation-report-test-failures')).toContainText(
      'OldHelperTest.charges',
    );
    await expect(page.getByTestId('deploy-validation-report-test-failures')).toContainText(
      'line 21',
    );
    await expect(page.getByTestId('deploy-deploy-btn')).toHaveCount(0);
  });
});

/** A deployment report, as the extension answers a validation or a deployment. */
function deploymentReport(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    status: 'Succeeded',
    success: true,
    sourceOrgId: DEV_SANDBOX.id,
    targetOrgId: QA_SANDBOX.id,
    testLevel: 'RunLocalTests',
    runTests: [],
    components: [{ componentType: 'ApexTrigger', fullName: 'AccountTrigger', outcome: 'changed' }],
    counts: {
      componentsTotal: 1,
      componentsDeployed: 1,
      componentErrors: 0,
      testsTotal: 2,
      testsCompleted: 2,
      testErrors: 0,
    },
    testFailures: [],
    coverageWarnings: [],
    ...overrides,
  };
}

/** The most recent outgoing request of a type, as the page sent it. */
async function lastRequest(
  page: Page,
  requestType: string,
): Promise<{ id: string; payload: unknown }> {
  await page.waitForFunction(
    (type) => {
      const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
      return msgs.some((m) => {
        const envelope = m as Record<string, unknown>;
        const inner = (envelope.payload as Record<string, unknown> | undefined) ?? envelope;
        return inner.type === type;
      });
    },
    requestType,
    { timeout: 10_000 },
  );
  return page.evaluate((type) => {
    const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    const match = [...msgs]
      .map((m) => {
        const envelope = m as Record<string, unknown>;
        return (envelope.payload as Record<string, unknown> | undefined) ?? envelope;
      })
      .reverse()
      .find((m) => m.type === type) as Record<string, unknown>;
    return { id: match.id as string, payload: match.payload };
  }, requestType);
}
