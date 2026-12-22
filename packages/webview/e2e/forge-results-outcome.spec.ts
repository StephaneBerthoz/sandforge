import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { QA_SANDBOX } from './fixtures';
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import { sendExtensionMessage } from './mocks/vscode-api';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';

/**
 * The results of a Forge run open on what a first-time reader asks: did it
 * work, what did not, what now. At 980 by 800, the sentence, the first
 * refusal and Retry of a partial run, and the sentence and the button that
 * opens the record of a run that worked, are in the panel before any scroll.
 * Scanned with axe under VS Code's default themes and the two they replaced,
 * painted as the host paints a webview.
 */
const THEMES = ['Light 2026', 'Dark 2026', 'Light Modern', 'Dark Modern'] as const;
type Theme = (typeof THEMES)[number];

/** The panel's size the plan is held to. */
const PANEL = { width: 980, height: 800 };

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

/** A node of the graph, as discovery answers it. */
function node(objectApiName: string, level: number, recordCount: number): Record<string, unknown> {
  return {
    objectApiName,
    recordCount,
    fieldCount: 20,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 15,
    estimatedSizeMB: 0.01,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  };
}

/** An account and its contacts. */
const GRAPH = {
  nodes: [node('Account', 0, 1), node('Contact', 1, 20)],
  edges: [
    {
      sourceObject: 'Contact',
      targetObject: 'Account',
      relationshipName: 'AccountId',
      type: 'lookup',
    },
  ],
  totalRecords: 21,
  estimatedSizeMB: 0.02,
  estimatedDurationSeconds: 2,
};

/** Source -> target ids of the account and of `contacts` contacts. */
function idsOf(contacts: number): {
  idRemapTable: Record<string, string>;
  idRemapCreated: Array<{ objectApiName: string; sourceIds: string[] }>;
} {
  const contactIds = Array.from(
    { length: contacts },
    (_, at) => `003${String(at + 1).padStart(12, '0')}SRC`,
  );
  return {
    idRemapTable: {
      '001000000000001SRC': '001000000000001TGT',
      ...Object.fromEntries(contactIds.map((id) => [id, id.replace('SRC', 'TGT')])),
    },
    idRemapCreated: [
      { objectApiName: 'Account', sourceIds: ['001000000000001SRC'] },
      { objectApiName: 'Contact', sourceIds: contactIds },
    ],
  };
}

/** What every result says of the run. */
const BASE = {
  graph: GRAPH,
  duration: 4_000,
  timestamp: '2026-12-01T09:00:00.000Z',
  readByObject: [
    { objectApiName: 'Account', read: 1 },
    { objectApiName: 'Contact', read: 20 },
  ],
  failedReads: [],
  truncatedObjects: [],
};

/** The contact the target refused, as the run reports it. */
const REFUSED_CONTACT = {
  objectApiName: 'Contact',
  stage: 'insert',
  failedCount: 1,
  attemptedCount: 20,
  samples: [
    {
      recordSummary: 'Contact 003000000000020SRC',
      messages: ['REQUIRED_FIELD_MISSING: Required fields are missing: [LastName]'],
    },
  ],
};

/** The three runs: all written, one contact refused, nothing written. */
const RUNS = {
  success: {
    ...BASE,
    forgeId: 'forge-outcome-success',
    status: 'success',
    createdCount: 21,
    idRemapCount: 21,
    ...idsOf(20),
    errors: [],
  },
  partial: {
    ...BASE,
    forgeId: 'forge-outcome-partial',
    status: 'partial',
    createdCount: 20,
    idRemapCount: 20,
    ...idsOf(19),
    errors: [REFUSED_CONTACT],
  },
  failure: {
    ...BASE,
    forgeId: 'forge-outcome-failure',
    status: 'failure',
    createdCount: 0,
    idRemapCount: 0,
    idRemapTable: {},
    errors: [
      {
        ...REFUSED_CONTACT,
        objectApiName: 'Account',
        attemptedCount: 1,
        samples: [
          {
            recordSummary: 'Account 001000000000001SRC',
            messages: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Industry is required'],
          },
        ],
      },
      { ...REFUSED_CONTACT, failedCount: 20, skipped: true, samples: [] },
    ],
  },
} as const;
type Run = keyof typeof RUNS;

/** How the run said each object ended, as it went. */
const PROGRESS: Record<Run, ReadonlyArray<[string, 'done' | 'error']>> = {
  success: [
    ['Account', 'done'],
    ['Contact', 'done'],
  ],
  partial: [
    ['Account', 'done'],
    ['Contact', 'done'],
  ],
  failure: [
    ['Account', 'error'],
    ['Contact', 'error'],
  ],
};

/** Discover the graph, run it from Review and answer with the result of `run`. */
async function showResults(page: Page, theme: Theme, run: Run): Promise<void> {
  await page.setViewportSize(PANEL);
  const bridge = new MockBridge();
  await bridge.setup(page);
  await paintHostTheme(page, theme);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'forge';
  });
  await page.goto('/');
  await bridge.seedOrgs();
  await page.waitForSelector('[data-testid="forge-page"]', { timeout: 10_000 });
  await page.getByTestId('forge-tab-soql').click();
  await page.getByTestId('forge-input-soql').fill('SELECT Id FROM Account');
  await page.getByTestId('forge-target-org').click();
  await page.getByTestId(`forge-target-org-option-${QA_SANDBOX.id}`).click();
  await page.getByTestId('forge-discover-btn').click();
  const discover = await bridge.waitForMessage('forge:discover', { timeout: 10_000 });
  await sendExtensionMessage(page, {
    type: 'forge:discover:response',
    id: 'discovered',
    correlationId: String(discover.id),
    payload: { graph: GRAPH },
  });
  await page.getByTestId('forge-execute-btn').click();
  await page.getByTestId('execute-button').click();
  const execute = await bridge.waitForMessage('forge:execute', { timeout: 10_000 });
  for (const [objectName, status] of PROGRESS[run]) {
    await sendExtensionMessage(page, {
      type: 'forge:progress',
      id: `progress-${objectName}`,
      correlationId: String(execute.id),
      payload: { objectName, status, progress: 100 },
    });
  }
  await sendExtensionMessage(page, {
    type: 'forge:execute:response',
    id: 'executed',
    correlationId: String(execute.id),
    payload: { result: RUNS[run], operationId: 'forge-execute-1' },
  });
  await page.getByTestId('forge-results-outcome').waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.scrollTo(0, 0));
}

/** Whether `locator` ends inside the panel as it first opens, unscrolled. */
async function inSight(locator: Locator): Promise<boolean> {
  const box = await locator.boundingBox();
  return box !== null && box.y >= 0 && box.y + box.height <= PANEL.height;
}

test.describe('the results of a Forge run, at 980 by 800', () => {
  test('a run that worked: the sentence and the button that opens the record, before any scroll', async ({
    page,
  }) => {
    await showResults(page, 'Dark 2026', 'success');
    const sentence = page.getByTestId('forge-results-outcome-sentence');
    await expect(sentence).toHaveText('Copied 21 records into QASandbox.');
    await expect(page.getByTestId('forge-results-outcome-header')).toHaveAttribute(
      'data-tone',
      'done',
    );
    const open = page.getByTestId('forge-results-open-root-btn');
    await expect(open).toHaveText('Open the Account cloned in QASandbox');
    expect(await inSight(sentence)).toBe(true);
    expect(await inSight(open)).toBe(true);
  });

  test('a partial run: the sentence, the first refusal and Retry, before any scroll, with no success colour', async ({
    page,
  }) => {
    await showResults(page, 'Dark 2026', 'partial');
    const sentence = page.getByTestId('forge-results-outcome-sentence');
    await expect(sentence).toHaveText('Copied 20 of 21 records into QASandbox. 1 record failed.');
    await expect(page.getByTestId('forge-results-outcome-header')).toHaveAttribute(
      'data-tone',
      'short',
    );
    const refusal = page.getByTestId('forge-errors-row').first();
    const retry = page.getByTestId('forge-retry-failed');
    expect(await inSight(sentence)).toBe(true);
    expect(await inSight(refusal)).toBe(true);
    expect(await inSight(retry)).toBe(true);
    await expect(
      page.locator(
        '[data-testid="forge-results-outcome-header"] .text-status-success, [data-testid="kpi-card"] .text-status-success',
      ),
    ).toHaveCount(0);
  });

  test('a run that wrote nothing: said so, drawn as an error, its refusal in sight', async ({
    page,
  }) => {
    await showResults(page, 'Dark 2026', 'failure');
    const sentence = page.getByTestId('forge-results-outcome-sentence');
    await expect(sentence).toHaveText('Nothing was written to QASandbox. 21 records failed.');
    await expect(page.getByTestId('forge-results-outcome-header')).toHaveAttribute(
      'data-tone',
      'failed',
    );
    expect(await inSight(page.getByTestId('forge-errors-row').first())).toBe(true);
  });

  test('the detail is closed, and opens on its summary', async ({ page }) => {
    await showResults(page, 'Dark 2026', 'success');
    const detail = page.getByTestId('forge-results-outcome-detail');
    await expect(page.getByTestId('forge-id-mapping')).toBeHidden();
    await detail.locator('summary').click();
    await expect(page.getByTestId('forge-id-mapping')).toBeVisible();
  });
});

for (const theme of THEMES) {
  test.describe(`the results of a Forge run (${theme})`, () => {
    for (const run of Object.keys(RUNS) as Run[]) {
      test(`of a ${run} run pass axe, the detail open`, async ({ page }) => {
        await showResults(page, theme, run);
        await page.getByTestId('forge-results-outcome-detail').locator('summary').click();
        const results = await checkAccessibility(page);
        expect(results.violations.length, formatViolations(results.violations)).toBe(0);
      });
    }
  });
}
