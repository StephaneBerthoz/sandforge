import { test, expect, type Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * The rules file of a Frozen Dataset drawn from the org and reviewed field by
 * field on the Extract tab. A first dataset started from an empty file, which
 * cleared every amount and date, and keeping one meant writing JSON by hand.
 * Draft rules from the org asks the extension for a rule for each field of
 * the objects the selection reaches; the card lists them by object, and the
 * keeps proposed, ticked, are approved in one click, the org read again first.
 */

const RULES_PATH = '/home/qa/.sandforge-sas/rules.json';

/** A configured project, a selection kept, and the rules file as the draft left it. */
function statusWith(rules: Record<string, unknown>): Record<string, unknown> {
  return {
    configured: true,
    sasDir: '/home/qa/.sandforge-sas',
    datasetDir: '/home/qa/.sandforge-sas/dataset',
    salt: { present: true, fingerprint: 'abc123def456' },
    mockDetectionConfigured: false,
    selection: { selectedAt: '2026-12-03T09:00:00.000Z', rootCount: 1, total: 3, budgetMax: 2500 },
    manifest: null,
    lastLoad: null,
    lastLoads: [],
    lastVerifies: [],
    rules,
  };
}

const DRAFTED_RULES = {
  path: RULES_PATH,
  found: true,
  rulesVersion: '1.0.0',
  ruleCount: 5,
  pendingKeep: 2,
  review: [
    {
      objectApiName: 'Contact',
      rules: [
        { field: 'Email', generator: 'email', status: 'ruled', basis: 'detector' },
        { field: 'Loyalty_Code__c', generator: 'clear', status: 'ruled', basis: 'classification' },
      ],
    },
    {
      objectApiName: 'Opportunity',
      rules: [
        { field: 'Amount', generator: 'clear', status: 'proposed', basis: 'value' },
        { field: 'CloseDate', generator: 'clear', status: 'proposed', basis: 'value' },
        { field: 'Description', generator: 'redact', status: 'ruled', basis: 'text' },
      ],
    },
  ],
};

/** Answer every pending request of a type: StrictMode can send one twice. */
async function answerAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const requests = await page.evaluate((type) => {
    const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return posted
      .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
      .filter((m) => m.type === type)
      .map((m) => String(m.id));
  }, requestType);
  for (const correlationId of requests) {
    await sendExtensionMessage(page, {
      type: responseType,
      id: `resp-${correlationId}`,
      correlationId,
      payload,
    });
  }
}

/** How many requests of a type the page has posted so far. */
async function postedCount(page: Page, requestType: string): Promise<number> {
  return page.evaluate((type) => {
    const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return posted
      .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
      .filter((m) => m.type === type).length;
  }, requestType);
}

/**
 * Wait for the page to post one more request of a type than it had: the
 * bridge's waitForMessage finds the first one ever posted, which a re-read
 * must not be mistaken for.
 */
async function waitForAnother(page: Page, requestType: string, before: number): Promise<void> {
  await page.waitForFunction(
    ({ type, count }) => {
      const posted = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
      return (
        posted
          .map((m) => ((m as Record<string, unknown>).payload ?? m) as Record<string, unknown>)
          .filter((m) => m.type === type).length > count
      );
    },
    { type: requestType, count: before },
    { timeout: 10_000 },
  );
}

/** The Extract tab, its configuration saved, a selection kept, the source org picked. */
async function extractTab(page: Page): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'frozen';
  });
  await page.goto('/');
  await bridge.seedOrgs();
  await page.waitForSelector('[data-testid="frozen-page"]', { timeout: 10_000 });
  await page.getByTestId('page-tab-extract').click();
  await page.getByTestId('frozen-extract-tab').waitFor({ state: 'visible', timeout: 10_000 });
  await bridge.waitForMessage('frozen:config:get', { timeout: 10_000 });
  await answerAll(page, 'frozen:config:get', 'frozen:config:get:response', {
    config: { rootObject: 'Opportunity', axes: [], edgeCases: [], budgetMaxRecords: 2500 },
    sasDir: '/home/qa/.sandforge-sas',
    datasetDir: '/home/qa/.sandforge-sas/dataset',
  });
  await bridge.waitForMessage('frozen:status', { timeout: 10_000 });
  await answerAll(page, 'frozen:status', 'frozen:status:response', {
    status: statusWith({ path: RULES_PATH, found: false }),
  });
  // The selection runs on the page, which keeps what it answered.
  await expect(page.getByTestId('frozen-select-run')).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId('frozen-select-run').click();
  await bridge.waitForMessage('frozen:select', { timeout: 10_000 });
  await answerAll(page, 'frozen:select', 'frozen:select:response', {
    selection: {
      combinations: [{ combinationKey: 'stage=Won', axisValues: { stage: 'Won' } }],
      uncovered: [],
      volumetry: { measured: { Opportunity: 1 }, total: 1, budgetMax: 2500 },
      selectedAt: '2026-12-03T09:00:00.000Z',
      selectionPath: '/home/qa/.sandforge-sas/selection.json',
    },
  });
  return bridge;
}

test.describe('the Frozen rules drafted from the org, reviewed field by field', () => {
  test('drafts the rules for the selection, lists them by object, and approves the ticked keeps, axe at 0', async ({
    page,
  }) => {
    const bridge = await extractTab(page);

    await expect(page.getByTestId('frozen-rules-draft')).toBeEnabled({ timeout: 10_000 });
    const statusReads = await postedCount(page, 'frozen:status');
    await page.getByTestId('frozen-rules-draft').click();
    const draft = await bridge.waitForMessage('frozen:rules:draft', { timeout: 10_000 });
    expect(draft.payload).toEqual({ sourceOrgId: expect.any(String) });
    await answerAll(page, 'frozen:rules:draft', 'frozen:rules:draft:response', {
      rulesPath: RULES_PATH,
      rulesVersion: '1.0.0',
      created: true,
      objects: 2,
      addedByBasis: { classification: 1, detector: 1, text: 1, value: 2 },
      proposedKeep: ['Opportunity.Amount', 'Opportunity.CloseDate'],
      alreadyRuled: 0,
      keptButPersonal: [],
      unread: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
      toolingRequests: 1,
    });
    // The page reads the file again once it is written.
    await waitForAnother(page, 'frozen:status', statusReads);
    await answerAll(page, 'frozen:status', 'frozen:status:response', {
      status: statusWith(DRAFTED_RULES),
    });

    await expect(page.getByTestId('frozen-rules-drafted')).toHaveText(
      `5 rules drafted into ${RULES_PATH} (rules 1.0.0), objects read: 2; fields already ` +
        'ruled, left as declared: 0.',
    );
    await expect(page.getByTestId('frozen-rules-unread')).toContainText(
      'Lead (INSUFFICIENT_ACCESS)',
    );
    await expect(page.getByTestId('frozen-rules-pending')).toHaveText(
      '2 keeps proposed wait for approval: their fields are cleared until then.',
    );
    const opportunity = page.getByTestId('frozen-rules-object-Opportunity');
    await opportunity.locator('summary').click();
    await expect(opportunity.getByTestId('frozen-rule-Opportunity.Amount')).toContainText(
      'Value of its type',
    );
    await page.getByTestId('frozen-rules-object-Contact').locator('summary').click();

    let results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);

    // One left unticked, the other approved.
    await opportunity.getByTestId('frozen-rule-approve-Opportunity.CloseDate').uncheck();
    await expect(page.getByTestId('frozen-rules-approve')).toHaveText('Approve the 1 ticked field');
    await page.getByTestId('frozen-rules-approve').click();
    const approve = await bridge.waitForMessage('frozen:rules:approve', { timeout: 10_000 });
    expect(approve.payload).toEqual({
      sourceOrgId: expect.any(String),
      fields: ['Opportunity.Amount'],
    });
    await answerAll(page, 'frozen:rules:approve', 'frozen:rules:approve:response', {
      rulesPath: RULES_PATH,
      rulesVersion: '1.1.0',
      approvedBy: 'qa',
      approvedAt: '2026-12-03T10:00:00.000Z',
      approved: [],
      personal: ['Opportunity.Amount'],
      unread: [],
      notProposed: [],
      notPending: [],
    });

    await expect(page.getByTestId('frozen-rules-approved')).toHaveText(
      'Nothing was approved: the rules file is as it was.',
    );
    await expect(page.getByTestId('frozen-rules-left-personal')).toHaveText(
      'Left proposed, personal as the org reads them now: Opportunity.Amount.',
    );
    results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);
  });
});
