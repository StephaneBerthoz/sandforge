import { test, expect, type Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import {
  askByKeyboard,
  confirmByKeyboard,
  expectOutcomeFocused,
  expectWorkFocused,
  pressByKeyboard,
} from './helpers/confirmByKeyboard';
import { MOCK_ORGS } from './fixtures';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * DataOps E2E.
 *
 * The panel is booted directly (`__SANDFORGE_MODULE__ = 'dataops'`) because
 * that is how the extension opens it — there has been no in-app navigation
 * sidebar since 1.8.0. The previous version of this file clicked
 * `getByTestId('sidebar')`, a shell element that stopped existing three minor
 * versions ago, so every test in it timed out before it reached the page.
 *
 * DataOps hangs on two bridge round trips, and both have to be answered by
 * message id: `backup:list` → `backup:list:result` and
 * `dataops:anonymization-templates` → `…:response`. `useMessageResponse`
 * drops any reply whose `correlationId` does not match the request it is
 * waiting on, so a bare broadcast leaves the tab on its skeleton forever.
 */

/** Boot the app straight into the DataOps panel, orgs already connected. */
async function openDataOps(page: Page, orgs: readonly unknown[] = MOCK_ORGS): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'dataops';
  });
  await page.goto('/');
  await bridge.seedOrgs(orgs);
  return bridge;
}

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

/**
 * Answer *every* pending request of a type, not just the first.
 *
 * React StrictMode mounts effects twice in dev, so a query can have two
 * in-flight requests with different ids; answering only the first leaves the
 * live one hanging and the tab stuck on `dataops-skeleton`.
 */
async function respondToAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const requests = await outgoing(page, requestType);

  for (const request of requests) {
    const correlationId = request.id as string;
    await sendExtensionMessage(page, {
      type: responseType,
      id: `resp-${correlationId}`,
      correlationId,
      payload,
    });
  }
}

/**
 * What the org runs as a DataOps masking, restore or cleanup writes, as the
 * extension answers the confirmation's read of it: nothing fires, nothing
 * sends. The confirmation waits for it.
 */
const NOTHING_FIRES = {
  act: 'masking',
  objects: [],
  steps: {},
  automation: {
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  },
  lines: [],
  emails: [],
  emailsAsk: false,
  refusals: [],
};

/** Answer the open confirmation's read of what the org runs, until it no longer waits on it. */
async function nothingFires(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        await respondToAll(
          page,
          'dataops:automation',
          'dataops:automation:response',
          NOTHING_FIRES,
        );
        return page.getByTestId('danger-held').count();
      },
      { timeout: 10_000 },
    )
    .toBe(0);
}

/**
 * Backups as `backup:list:result` carries them.
 *
 * `BackupSummary` (dataops.messages.ts:28) keys on `operationId` and
 * `timestamp`, and its status is a `BackupStatus` — the old fixture's `id` /
 * `createdAt` / `'success'` / `'partial'` matched no field and no member of
 * that union, so the panels rendered `backup-undefined` rows with an
 * `Invalid Date` heading.
 */
const MOCK_BACKUPS = [
  {
    operationId: 'op-backup-1',
    orgId: 'org-src-1',
    timestamp: '2026-03-12T14:00:00Z',
    totalRecords: 1500,
    totalSize: 2_100_000,
    status: 'completed',
    objectResults: [
      { objectApiName: 'Account', recordCount: 500 },
      { objectApiName: 'Contact', recordCount: 1000 },
    ],
  },
  {
    operationId: 'op-backup-2',
    orgId: 'org-src-1',
    timestamp: '2026-03-10T10:00:00Z',
    totalRecords: 800,
    totalSize: 1_050_000,
    status: 'failed',
    objectResults: [
      { objectApiName: 'Lead', recordCount: 750 },
      { objectApiName: 'Opportunity', recordCount: 50 },
    ],
  },
];

/**
 * Templates as `dataops:anonymization-templates:response` carries them: each
 * rule an `Object.Field` in `fieldPattern` and its method in `ruleType`
 * (`ListedAnonymizationTemplate`). This fixture used the domain
 * `AnonymizationTemplate` shape, `fieldApiName` and `method`, which the host
 * never sends, so the page passed here while its rules named no field.
 */
const MOCK_TEMPLATES = [
  {
    id: 'tpl-gdpr',
    name: 'GDPR Compliance',
    description: 'Anonymize all PII fields for GDPR compliance',
    complianceFramework: 'gdpr',
    rules: [
      { fieldPattern: 'Contact.Email', ruleType: 'hash', description: 'Hash the email.' },
      { fieldPattern: 'Contact.Phone', ruleType: 'mask', description: 'Mask the phone.' },
    ],
  },
  {
    id: 'tpl-dev',
    name: 'Dev Sandbox Mask',
    description: 'Light masking for development sandboxes',
    complianceFramework: 'custom',
    rules: [{ fieldPattern: 'Account.Name', ruleType: 'fake', description: 'A fake name.' }],
  },
];

/**
 * Answer both mount queries.
 *
 * The templates query is not gated on an org and fires at mount; the backup
 * list is `skip`ped until `selectSelectedOrg` returns one, so it only goes out
 * once `seedOrgs` has landed.
 */
async function answerMountQueries(page: Page, bridge: MockBridge): Promise<void> {
  await bridge.waitForMessage('backup:list', { timeout: 10_000 });
  await respondToAll(page, 'backup:list', 'backup:list:result', { backups: MOCK_BACKUPS });
  await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
  await respondToAll(
    page,
    'dataops:anonymization-templates',
    'dataops:anonymization-templates:response',
    { templates: MOCK_TEMPLATES },
  );
}

test.describe('DataOps — empty state', () => {
  test('shows the empty state when no orgs are connected', async ({ page }) => {
    await openDataOps(page, []);

    // With nothing connected DataOps short-circuits before the page: no
    // `dataops-page`, no KPI row, just the connect-an-org screen.
    await expect(page.getByTestId('empty-state')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('empty-illustration-dataops')).toBeVisible();
    await expect(page.getByTestId('empty-action-button')).toBeVisible();
    await expect(page.getByTestId('dataops-page')).toHaveCount(0);

    // Nothing is asked of the extension either — the backup query is gated on
    // a selected org, so an org-less panel must not fire it.
    expect(await outgoing(page, 'backup:list')).toHaveLength(0);
  });
});

test.describe('DataOps — with a connected org', () => {
  let bridge: MockBridge;

  test.beforeEach(async ({ page }) => {
    bridge = await openDataOps(page);
    await page.waitForSelector('[data-testid="dataops-page"]', { timeout: 10_000 });
  });

  test('opens the DataOps panel on the selected org', async ({ page }) => {
    await expect(page.getByTestId('dataops-page')).toBeVisible();

    // BridgeProvider auto-selects the first connected org, so the page names
    // the org it is about to write to and the "no org selected" banner stays
    // off screen.
    await expect(page.getByTestId('dataops-no-org')).toHaveCount(0);
    // In the org picker the other pages have, with the org's type beside it.
    await expect(page.getByTestId('dataops-org')).toContainText('DevSandbox');
    await expect(page.getByTestId('dataops-org-type')).toBeVisible();

    // The backup list is scoped to that org, not to `orgs[0]` by accident.
    const [request] = await outgoing(page, 'backup:list');
    expect((request.payload as Record<string, unknown>).orgId).toBe('org-src-1');
  });

  test('counts the org’s backups on the Backups tab, with no row of counts above the tabs', async ({
    page,
  }) => {
    await answerMountQueries(page, bridge);

    // Three cards of counts stood above every tab and pushed their work down.
    await expect(page.getByTestId('page-tab-badge-backup')).toHaveText('2');
    await expect(page.getByTestId('dataops-kpi-row')).toHaveCount(0);
  });

  test('marks each backup in words of the interface, the failed one that kept rows as Partial', async ({
    page,
  }) => {
    await answerMountQueries(page, bridge);
    await page.getByTestId('page-tab-backup').click();

    await expect(page.getByTestId('backup-status-op-backup-1')).toHaveText('Completed');
    await expect(page.getByTestId('backup-status-op-backup-2')).toHaveText('Partial');
    await expect(page.getByTestId('backup-objects-op-backup-1')).toHaveText(
      '2 objects: Account, Contact',
    );
  });

  test('a restore asks first, naming the org and what each object holds, and writes only on the yes', async ({
    page,
  }) => {
    await answerMountQueries(page, bridge);
    await page.getByTestId('page-tab-backup').click();
    // On its row, nothing to select first.
    await page.getByTestId('restore-btn-op-backup-1').click();

    await expect(page.getByTestId('danger-title')).toContainText('into DevSandbox?');
    await expect(page.getByTestId('restore-confirm-objects')).toContainText('Account: 500 records');
    await expect(page.getByTestId('restore-confirm-objects')).toContainText(
      'Contact: 1,000 records',
    );
    expect(await outgoing(page, 'dataops:rollback')).toHaveLength(0);

    await page.getByTestId('danger-dismiss-btn').click();
    expect(await outgoing(page, 'dataops:rollback')).toHaveLength(0);
    // Dismissed, the question gives the keyboard back once it has left.
    await expect(page.getByTestId('restore-btn-op-backup-1')).toBeFocused();

    await pressByKeyboard(page, page.getByTestId('restore-btn-op-backup-1'));
    // It reads what the org runs as the values go back, and waits for it.
    const [read] = await outgoing(page, 'dataops:automation');
    // Both marked as the page's: what refuses them names its confirmation, not flags.
    expect(read.payload).toEqual({
      orgId: 'org-src-1',
      act: 'restore',
      objects: [
        { objectApiName: 'Account', records: 500 },
        { objectApiName: 'Contact', records: 1000 },
      ],
      fromPage: true,
    });
    await nothingFires(page);
    await pressByKeyboard(page, page.getByRole('button', { name: 'Restore into DevSandbox' }));
    await expect.poll(async () => (await outgoing(page, 'dataops:rollback')).length).toBe(1);
    const [rollback] = await outgoing(page, 'dataops:rollback');
    expect(rollback.payload).toEqual({
      orgId: 'org-src-1',
      operationId: 'op-backup-1',
      acceptAutomation: true,
      fromPage: true,
    });
    // The restore under way holds the keyboard, and the next Tab is its Stop.
    await expectWorkFocused(page.getByTestId('restore-running'));
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('restore-stop')).toBeFocused();
    await respondToLast(page, 'dataops:rollback', 'dataops:rollback:response', {
      operationId: 'op-backup-1',
      totalRestored: 1500,
      totalUnchanged: 0,
      totalFailed: 0,
    });
    await expectOutcomeFocused(page.getByTestId('restore-result'));
    const restored = await checkAccessibility(page);
    expect(restored.violations.length, formatViolations(restored.violations)).toBe(0);
  });

  test('a restore of a backup kept before an erasure says so, waits on its box, sends it ticked, and leaves nothing axe flags', async ({
    page,
  }) => {
    // Run for real: the restore brought a contact the panel had erased back
    // from the recycle bin with its values, unasked.
    await bridge.waitForMessage('backup:list', { timeout: 10_000 });
    await respondToAll(page, 'backup:list', 'backup:list:result', {
      backups: [
        {
          ...MOCK_BACKUPS[0],
          erasedSince: { objects: ['Contact'], at: '2026-12-03T14:42:47.871Z' },
        },
        ...MOCK_BACKUPS.slice(1),
      ],
    });
    await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
    await respondToAll(
      page,
      'dataops:anonymization-templates',
      'dataops:anonymization-templates:response',
      { templates: MOCK_TEMPLATES },
    );
    await page.getByTestId('page-tab-backup').click();
    await page.getByTestId('restore-btn-op-backup-1').click();
    // Once nothing fires, the question still waits: on the box of the erasure.
    await expect
      .poll(
        async () => {
          await respondToAll(
            page,
            'dataops:automation',
            'dataops:automation:response',
            NOTHING_FIRES,
          );
          return page.getByTestId('danger-held').textContent();
        },
        { timeout: 10_000 },
      )
      .toContain('The restore waits for “Bring back the people erased since”');

    await expect(page.getByTestId('restore-erased-since')).toContainText(
      "DataOps on this machine erased a person's records from Contact after this backup was taken",
    );
    const restore = page.getByRole('button', { name: 'Restore into DevSandbox' });
    await expect(restore).toBeDisabled();
    const results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);

    await page.getByLabel('Bring back the people erased since').check();
    await restore.click();
    await expect.poll(async () => (await outgoing(page, 'dataops:rollback')).length).toBe(1);
    const [rollback] = await outgoing(page, 'dataops:rollback');
    expect(rollback.payload).toEqual({
      orgId: 'org-src-1',
      operationId: 'op-backup-1',
      acceptErased: true,
      // The list the box was ticked on: a person erased since is asked about anew.
      erasedShownAt: '2026-12-03T14:42:47.871Z',
      acceptAutomation: true,
      fromPage: true,
    });
  });

  test('Backups of an org with no backup offers a checkpoint, and opens Masking, where Create backup is', async ({
    page,
  }) => {
    await bridge.waitForMessage('backup:list', { timeout: 10_000 });
    await respondToAll(page, 'backup:list', 'backup:list:result', { backups: [] });
    await bridge.waitForMessage('dataops:anonymization-templates', { timeout: 10_000 });
    await respondToAll(
      page,
      'dataops:anonymization-templates',
      'dataops:anonymization-templates:response',
      { templates: MOCK_TEMPLATES },
    );
    await page.getByTestId('page-tab-backup').click();

    await expect(page.getByTestId('backup-panel')).toContainText('No backup of DevSandbox yet');
    await expect(page.getByTestId('backup-checkpoint')).toContainText('take a checkpoint');
    await page.getByTestId('empty-action-button').click();
    await expect(page.getByTestId('page-tab-anonymize')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('create-backup-btn')).toBeVisible({ timeout: 10_000 });
  });

  test('shows the loading skeleton on Backups until the backup list answers', async ({ page }) => {
    // The Backups tab waits on `backup:list` and nothing else, so the skeleton
    // is on screen for as long as the request is unanswered.
    await page.getByTestId('page-tab-backup').click();
    await expect(page.getByTestId('dataops-skeleton')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('backup-panel')).toHaveCount(0);

    await respondToAll(page, 'backup:list', 'backup:list:result', { backups: MOCK_BACKUPS });

    await expect(page.getByTestId('dataops-skeleton')).toHaveCount(0);
    await expect(page.getByTestId('backup-panel')).toBeVisible({ timeout: 10_000 });
  });

  test('displays content area after data loads', async ({ page }) => {
    await answerMountQueries(page, bridge);
    await page.getByTestId('page-tab-backup').click();

    await expect(page.getByTestId('dataops-content')).toBeVisible({ timeout: 10_000 });

    // "Loaded" means the backups reached the panel, not merely that the
    // container exists.
    for (const backup of MOCK_BACKUPS) {
      await expect(page.getByTestId(`backup-${backup.operationId}`)).toBeVisible();
    }
  });

  test('displays tab navigation with all tabs', async ({ page }) => {
    await answerMountQueries(page, bridge);

    // In the order of the work, by the ids they always had.
    const tabs = page.getByTestId('page-tabs').getByRole('tab');
    await expect(tabs).toHaveCount(5);
    await expect(tabs).toHaveText(['Masking', /^Backups/, 'Personal data', 'Cleanup', 'Emptying']);
  });

  test('Masking is open by default, Create backup beside the template', async ({ page }) => {
    await answerMountQueries(page, bridge);

    await expect(page.getByTestId('page-tab-anonymize')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('anonymize-panel')).toBeVisible();
    await expect(page.getByTestId('create-backup-btn')).toBeVisible();
    await expect(page.getByTestId('backup-panel')).toHaveCount(0);
  });

  test('can switch tabs', async ({ page }) => {
    await answerMountQueries(page, bridge);

    await page.getByTestId('page-tab-backup').click();
    await expect(page.getByTestId('page-tab-backup')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('backup-panel')).toBeVisible();
    await expect(page.getByTestId('anonymize-panel')).toHaveCount(0);
    // A backup whose read failed part-way keeps the rows it read: it is
    // offered for a restore beside the completed one, marked partial.
    await expect(page.getByTestId('restore-btn-op-backup-1')).toBeVisible();
    await expect(page.getByTestId('restore-btn-op-backup-2')).toBeVisible();
    await expect(page.getByTestId('backup-status-op-backup-2')).toHaveText('Partial');
    await expect(page.getByTestId('export-backup-op-backup-1')).toBeVisible();
    await expect(page.getByTestId('delete-backup-btn-op-backup-1')).toBeVisible();

    await page.getByTestId('page-tab-anonymize').click();
    await expect(page.getByTestId('page-tab-anonymize')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('anonymize-panel')).toBeVisible();
    await expect(page.getByTestId('template-select')).toBeVisible();
    await expect(page.getByTestId('backup-panel')).toHaveCount(0);
  });

  test('lists each rule of a template by the field it masks and its method', async ({ page }) => {
    await answerMountQueries(page, bridge);
    await page.getByTestId('page-tab-anonymize').click();
    await page.getByTestId('template-select').selectOption('tpl-gdpr');

    const detail = page.getByTestId('template-detail');
    await expect(detail).toContainText('Contact.Email: Hash');
    await expect(detail).toContainText('Contact.Phone: Mask');
    await expect(page.getByTestId('template-rule-count')).toHaveText('2 rules');
  });

  test('says beside Redact what it replaces in a text, saves it, and leaves nothing axe flags', async ({
    page,
  }) => {
    await answerMountQueries(page, bridge);
    await page.getByTestId('page-tab-anonymize').click();
    await page.getByTestId('template-select').selectOption('tpl-gdpr');
    await page.getByTestId('create-template-btn').click();

    await page.getByTestId('template-name-input').fill('Descriptions');
    const method = page.getByTestId('template-rule-method-1');
    await method.selectOption('redact');
    const hint = page.getByTestId('template-rule-redact-1');
    await expect(hint).toContainText('the rest of the text stays');
    await expect(method).toHaveAttribute('aria-describedby', (await hint.getAttribute('id')) ?? '');
    const results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);

    await page.getByTestId('template-save').click();
    const [save] = await outgoing(page, 'dataops:anonymization-template:save');
    expect(save.payload).toEqual({
      name: 'Descriptions',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'hash' },
        { fieldPattern: 'Contact.Phone', ruleType: 'redact' },
      ],
    });
  });

  test('saves the rules on screen as a template of the user’s, then picks it', async ({ page }) => {
    await answerMountQueries(page, bridge);
    await page.getByTestId('page-tab-anonymize').click();
    await page.getByTestId('template-select').selectOption('tpl-gdpr');
    await page.getByTestId('create-template-btn').click();

    // A rule of the template on screen is changed before it is saved.
    await page.getByTestId('template-name-input').fill('Support desk');
    await page.getByTestId('template-rule-method-0').selectOption('fake');
    await page.getByTestId('template-save').click();

    const [save] = await outgoing(page, 'dataops:anonymization-template:save');
    expect(save.payload).toEqual({
      name: 'Support desk',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask' },
      ],
    });

    const saved = {
      id: 'tpl-saved-1',
      name: 'Support desk',
      description: '',
      complianceFramework: 'custom',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', description: '' },
      ],
      saved: true,
    };
    // Counted before the answer: the mount already asked twice under
    // StrictMode, and an answer sent before the request it waits for is lost.
    const listsBeforeSave = (await outgoing(page, 'dataops:anonymization-templates')).length;
    await respondToAll(
      page,
      'dataops:anonymization-template:save',
      'dataops:anonymization-template:save:response',
      { template: saved },
    );
    // The page asks the host for the list again rather than patching its own.
    await expect
      .poll(async () => (await outgoing(page, 'dataops:anonymization-templates')).length)
      .toBeGreaterThan(listsBeforeSave);
    await respondToAll(
      page,
      'dataops:anonymization-templates',
      'dataops:anonymization-templates:response',
      { templates: [...MOCK_TEMPLATES, saved] },
    );

    await expect(page.getByTestId('template-editor')).toHaveCount(0);
    await expect(page.getByTestId('template-select')).toHaveValue('tpl-saved-1');
    await expect(page.getByTestId('template-saved-badge')).toHaveText('Saved');
    await expect(page.getByTestId('delete-template-btn')).toBeVisible();
  });

  test('the personal data, cleanup and emptying tabs open their panels, and never spin on a query they do not read', async ({
    page,
  }) => {
    await answerMountQueries(page, bridge);

    // Both were coming-soon notices while nothing produced a subject request
    // or a cleanup recommendation.
    for (const [tab, testid] of [
      ['gdpr', 'compliance-panel'],
      ['cleanup', 'cleanup-panel'],
      ['emptying', 'empty-panel'],
    ] as const) {
      await page.getByTestId(`page-tab-${tab}`).click();
      await expect(page.getByTestId(testid)).toBeVisible();
      await expect(page.getByTestId('dataops-skeleton')).toHaveCount(0);
    }
    await expect(page.getByTestId('dataops-gdpr-soon')).toHaveCount(0);
    await expect(page.getByTestId('dataops-cleanup-soon')).toHaveCount(0);
  });

  test('error banner appears on error and can be dismissed', async ({ page }) => {
    // DataOpsHandler reports failures on the dataops domain channel, correlated
    // to the request that failed — not as a `backup:list:result` carrying an
    // `error` field, which is what this test used to send and why it never
    // saw a banner.
    await respondToAll(page, 'backup:list', 'dataops:error', {
      message: 'INVALID_SESSION_ID: unable to fetch backups',
    });

    const banner = page.getByTestId('dataops-error');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('INVALID_SESSION_ID: unable to fetch backups');

    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toHaveCount(0);
  });
});

/**
 * Answer only the newest request of a type. The review of an erasure and the
 * erasure itself go out on one channel, each answered by its own reply.
 */
async function respondToLast(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const requests = await outgoing(page, requestType);
  const last = requests.at(-1);
  if (!last) throw new Error(`no ${requestType} was sent`);
  const correlationId = last.id as string;
  await sendExtensionMessage(page, {
    type: responseType,
    id: `resp-${correlationId}`,
    correlationId,
    payload,
  });
}

/** Open a tab whose panel asks for the org's objects, and answer with a few. */
async function openObjectTab(
  page: Page,
  bridge: MockBridge,
  tab: 'gdpr' | 'cleanup',
): Promise<void> {
  await answerMountQueries(page, bridge);
  await page.getByTestId(`page-tab-${tab}`).click();
  await bridge.waitForMessage('seed:describe-global', { timeout: 10_000 });
  await respondToAll(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: [
      { apiName: 'Account', label: 'Account' },
      { apiName: 'Contact', label: 'Contact' },
    ],
  });
}

const REQUEST_ID = '5b0a9b8c-2222-4000-8000-000000000000';

test.describe('DataOps — Compliance', () => {
  let bridge: MockBridge;

  test.beforeEach(async ({ page }) => {
    bridge = await openDataOps(page);
    await openObjectTab(page, bridge, 'gdpr');
  });

  test('finds personal data, then one person’s records, and erases them after a review', async ({
    page,
  }) => {
    await page.getByTestId('compliance-object-option-Contact').check();
    await page.getByTestId('inventory-run-btn').click();
    await bridge.waitForMessage('dataops:pii-inventory', { timeout: 10_000 });
    const [inventory] = await outgoing(page, 'dataops:pii-inventory');
    expect(inventory.payload).toEqual({ orgId: 'org-src-1', objects: ['Contact'] });
    await respondToAll(page, 'dataops:pii-inventory', 'dataops:pii-inventory:response', {
      orgId: 'org-src-1',
      scannedAt: '2026-09-23T10:00:00.000Z',
      sampleSize: 200,
      objects: [
        {
          status: 'scanned',
          objectApiName: 'Contact',
          label: 'Contact',
          sampled: 18,
          fields: [
            {
              fieldApiName: 'Email',
              label: 'Email',
              classification: 'PII',
              detectedBy: 'name',
              pattern: 'email',
              filled: 17,
              searchedFor: 'email',
            },
          ],
          nameField: { fieldApiName: 'Name', label: 'Full Name' },
        },
      ],
    });
    await expect(page.getByTestId('inventory-field-Email')).toContainText('17 of 18 filled', {
      timeout: 10_000,
    });

    await page.getByLabel('Email address').fill('jane.doe@example.com');
    await page.getByTestId('dsr-search-btn').click();
    await bridge.waitForMessage('dataops:dsr:search', { timeout: 10_000 });
    const [search] = await outgoing(page, 'dataops:dsr:search');
    expect(search.payload).toEqual({
      orgId: 'org-src-1',
      objects: ['Contact'],
      email: 'jane.doe@example.com',
    });
    await respondToAll(page, 'dataops:dsr:search', 'dataops:dsr:search:response', {
      requestId: REQUEST_ID,
      orgId: 'org-src-1',
      searchedAt: '2026-09-23T10:01:00.000Z',
      limit: 200,
      objects: [
        {
          status: 'searched',
          objectApiName: 'Contact',
          label: 'Contact',
          counted: 1,
          records: [{ id: '003000000000001AAA', name: 'Jane Doe', matchedBy: ['Email'] }],
          truncated: false,
          searched: [{ fieldApiName: 'Email', label: 'Email', kind: 'email' }],
        },
      ],
    });
    await expect(page.getByTestId('dsr-request')).toHaveText('Request 5b0a9b8c: 1 record found.', {
      timeout: 10_000,
    });

    await page.getByTestId('dsr-review-btn').click();
    await expect.poll(async () => (await outgoing(page, 'dataops:dsr:erase')).length).toBe(1);
    const [review] = await outgoing(page, 'dataops:dsr:erase');
    expect(review.payload).toMatchObject({
      mode: 'anonymize',
      dryRun: true,
      requestId: REQUEST_ID,
    });
    await respondToLast(page, 'dataops:dsr:erase', 'dataops:dsr:erase:response', {
      requestId: REQUEST_ID,
      mode: 'anonymize',
      dryRun: true,
      plan: [
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 1,
          fields: [{ fieldApiName: 'Email', label: 'Email', method: 'fake' }],
          kept: [],
        },
      ],
    });
    await expect(page.getByTestId('removal-plan-fields')).toHaveText(
      'Overwrites: Email (made up)',
      { timeout: 10_000 },
    );

    // Nothing goes out until the confirmation is typed, and what the org
    // runs as the person's records are written over was read and listed.
    await askByKeyboard(page, page.getByTestId('dsr-erase-btn'));
    await expect(page.getByTestId('danger-confirm-btn')).toBeDisabled();
    await page.keyboard.type('DevSandbox');
    await expect(page.getByTestId('danger-confirm-btn')).toBeDisabled();
    await expect
      .poll(async () => (await outgoing(page, 'dataops:automation')).length)
      .toBeGreaterThan(0);
    const read = (await outgoing(page, 'dataops:automation')).at(-1);
    expect(read?.payload).toEqual({
      orgId: 'org-src-1',
      act: 'masking',
      objects: [{ objectApiName: 'Contact', records: 1 }],
      erasure: true,
    });
    await nothingFires(page);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await outgoing(page, 'dataops:dsr:erase')).length).toBe(2);
    const [, erase] = await outgoing(page, 'dataops:dsr:erase');
    expect(erase.payload).toEqual({
      orgId: 'org-src-1',
      requestId: REQUEST_ID,
      mode: 'anonymize',
      records: [{ objectApiName: 'Contact', ids: ['003000000000001AAA'] }],
      dryRun: false,
      acceptAutomation: true,
    });
    await expectWorkFocused(page.getByTestId('dsr-erasing'));
    // Counted before the answer: the log was asked for on mount and after the
    // search, and an answer sent before the request it waits for is lost.
    const logsBeforeErasure = (await outgoing(page, 'dataops:dsr:log')).length;
    await respondToLast(page, 'dataops:dsr:erase', 'dataops:dsr:erase:response', {
      requestId: REQUEST_ID,
      mode: 'anonymize',
      dryRun: false,
      plan: [],
      outcome: {
        status: 'success',
        done: 1,
        failed: 0,
        objects: [{ objectApiName: 'Contact', done: 1, failed: 0 }],
        errors: [],
      },
    });
    await expect(page.getByTestId('removal-outcome')).toHaveText('1 record overwritten.', {
      timeout: 10_000,
    });
    await expectOutcomeFocused(page.getByTestId('removal-outcome'));
    // The checkpoints and backups of this machine that hold the person are
    // offered to be deleted, from the one inventory of what it keeps of the
    // org; its others are counted.
    await expect
      .poll(async () => (await outgoing(page, 'dataops:copies')).length)
      .toBeGreaterThan(0);
    // Asked for by the record erased and what it was searched by.
    const copiesAsked = (await outgoing(page, 'dataops:copies')).at(-1);
    expect(copiesAsked?.payload).toMatchObject({
      orgId: 'org-src-1',
      holding: { objects: ['Contact'], ids: ['003000000000001AAA'] },
    });
    await respondToLast(page, 'dataops:copies', 'dataops:copies:response', {
      organizationIds: ['00D000000000001AAA'],
      copies: [
        {
          kind: 'checkpoint',
          id: 'ck-20261022-140512-a1b2',
          takenAt: '2026-10-22T14:05:12.000Z',
          records: 12,
          objects: ['Contact'],
          organizationId: '00D000000000001AAA',
        },
      ],
      without: 4,
      unread: [],
    });
    await expect(page.getByTestId('dsr-backups-before')).toContainText(
      "This machine keeps a copy of this org's records taken before this erasure",
      { timeout: 10_000 },
    );
    await expect(page.getByTestId('dsr-backups-kind-checkpoint')).toHaveText(
      '1 checkpoint, deleted with the journals of its rewinds',
    );
    await expect(page.getByTestId('dsr-backups-delete')).toHaveText('Delete this copy');
    await expect(page.getByTestId('dsr-backups-without')).toHaveText(
      '4 other copies of this org on this machine hold none of the records erased.',
    );

    // The log is asked for again, and lists the request in counts.
    await expect
      .poll(async () => (await outgoing(page, 'dataops:dsr:log')).length)
      .toBeGreaterThan(logsBeforeErasure);
    await respondToAll(page, 'dataops:dsr:log', 'dataops:dsr:log:response', {
      entries: [
        {
          requestId: REQUEST_ID,
          orgId: 'org-src-1',
          openedAt: '2026-09-23T10:01:00.000Z',
          events: [
            {
              kind: 'searched',
              at: '2026-09-23T10:01:00.000Z',
              searchedBy: ['email'],
              objects: [{ objectApiName: 'Contact', found: 1, truncated: false }],
            },
          ],
        },
      ],
    });
    await expect(page.getByTestId('dsr-log-5b0a9b8c')).toContainText('1 record found', {
      timeout: 10_000,
    });
  });

  test('shows the extension refusing an inventory', async ({ page }) => {
    await page.getByTestId('compliance-object-option-Contact').check();
    await page.getByTestId('inventory-run-btn').click();
    await bridge.waitForMessage('dataops:pii-inventory', { timeout: 10_000 });
    await respondToAll(page, 'dataops:pii-inventory', 'dataops:error', {
      message: 'INVALID_SESSION_ID: Session expired or invalid',
      code: 'UNKNOWN',
      retryable: false,
    });

    await expect(page.getByTestId('inventory-error')).toContainText('INVALID_SESSION_ID', {
      timeout: 10_000,
    });
  });
});

test.describe('DataOps — Cleanup', () => {
  let bridge: MockBridge;

  test.beforeEach(async ({ page }) => {
    bridge = await openDataOps(page);
    await openObjectTab(page, bridge, 'cleanup');
  });

  test('says how filled each field is and which values repeat, beside what a delete takes, from one scan', async ({
    page,
  }) => {
    // Quality was a tab of its own: the same picker, threshold and Scan.
    await page.getByTestId('cleanup-object-option-Contact').check();
    await page.getByTestId('cleanup-scan-btn').click();
    await bridge.waitForMessage('dataops:cleanup:scan', { timeout: 10_000 });
    await respondToAll(page, 'dataops:cleanup:scan', 'dataops:cleanup:scan:response', {
      orgId: 'org-src-1',
      staleDays: 365,
      scannedAt: '2026-09-23T10:00:00.000Z',
      orphanThreshold: 0.9,
      bounds: { duplicateGroupLimit: 2000, duplicateSample: 20, singleFieldQueries: 20 },
      objects: [
        {
          status: 'scanned',
          objectApiName: 'Contact',
          label: 'Contact',
          totalRecords: 18,
          fields: [
            { fieldApiName: 'Fax', label: 'Fax', filled: 0, required: false },
            { fieldApiName: 'Salutation', label: 'Salutation', filled: 7, required: false },
            { fieldApiName: 'Email', label: 'Email', filled: 17, required: false },
            { fieldApiName: 'LastName', label: 'Last Name', filled: 18, required: true },
          ],
          unmeasured: [
            { fieldApiName: 'Description', label: 'Description', reason: 'not-countable' },
          ],
          stale: { days: 365, records: 3 },
          orphans: [],
          duplicates: {
            keyField: 'Email',
            keyLabel: 'Email',
            groups: [{ value: 'shared@example.com', count: 2 }],
            groupCount: 1,
            recordCount: 2,
            truncated: false,
          },
          keyFields: [{ fieldApiName: 'Email', label: 'Email' }],
          errors: [],
        },
      ],
    });

    const contact = page.getByTestId('cleanup-object-Contact');
    await expect(contact.getByTestId('cleanup-stale-delete')).toBeVisible({ timeout: 10_000 });
    await expect(contact.getByTestId('quality-duplicate-table')).toContainText(
      'shared@example.com',
    );
    await expect(contact.getByTestId('quality-summary-empty')).toHaveText('2 of 4 counted');
    await expect(contact.getByTestId('quality-field-Fax').first()).toContainText('Always empty');
    await expect(contact.getByTestId('quality-unmeasured-not-countable')).toContainText(
      'Description',
    );
    // One scan asked it all.
    expect(await outgoing(page, 'dataops:cleanup:scan')).toHaveLength(1);
  });

  test('scans, says what a delete takes, and deletes only after the confirmation', async ({
    page,
  }) => {
    await page.getByTestId('cleanup-object-option-Account').check();
    await page.getByTestId('cleanup-scan-btn').click();
    await bridge.waitForMessage('dataops:cleanup:scan', { timeout: 10_000 });
    const [scan] = await outgoing(page, 'dataops:cleanup:scan');
    expect(scan.payload).toEqual({
      orgId: 'org-src-1',
      objects: [{ objectApiName: 'Account' }],
      staleDays: 365,
    });
    await respondToAll(page, 'dataops:cleanup:scan', 'dataops:cleanup:scan:response', {
      orgId: 'org-src-1',
      staleDays: 365,
      scannedAt: '2026-09-23T10:00:00.000Z',
      orphanThreshold: 0.9,
      bounds: { duplicateGroupLimit: 2000, duplicateSample: 20, singleFieldQueries: 20 },
      objects: [
        {
          status: 'scanned',
          objectApiName: 'Account',
          label: 'Account',
          totalRecords: 40,
          stale: { days: 365, records: 3 },
          orphans: [],
          duplicates: null,
          keyFields: [],
          errors: [],
        },
      ],
    });
    await expect(page.getByTestId('cleanup-stale-count')).toHaveText(
      '3 records not modified in the last 365 days.',
      { timeout: 10_000 },
    );

    await page.getByTestId('cleanup-stale-delete').click();
    await expect.poll(async () => (await outgoing(page, 'dataops:cleanup:delete')).length).toBe(1);
    const [plan] = await outgoing(page, 'dataops:cleanup:delete');
    expect(plan.payload).toEqual({
      orgId: 'org-src-1',
      objectApiName: 'Account',
      recommendation: { kind: 'stale', days: 365 },
      dryRun: true,
    });
    await respondToLast(page, 'dataops:cleanup:delete', 'dataops:cleanup:delete:response', {
      objectApiName: 'Account',
      dryRun: true,
      plan: {
        objectApiName: 'Account',
        label: 'Account',
        records: 3,
        related: [{ objectApiName: 'Contact', label: 'Contact', records: 7 }],
        uncounted: [],
      },
      truncated: false,
    });
    await expect(page.getByTestId('removal-plan-related')).toContainText('Contact: 7 records', {
      timeout: 10_000,
    });

    await askByKeyboard(page, page.getByTestId('cleanup-delete-btn'));
    await nothingFires(page);
    await confirmByKeyboard(page, 'DevSandbox');
    await expect.poll(async () => (await outgoing(page, 'dataops:cleanup:delete')).length).toBe(2);
    const [, remove] = await outgoing(page, 'dataops:cleanup:delete');
    expect((remove.payload as Record<string, unknown>).dryRun).toBe(false);
    expect((remove.payload as Record<string, unknown>).acceptAutomation).toBe(true);
    // The page's: what refuses it names its confirmation, not the command line's flags.
    expect((remove.payload as Record<string, unknown>).fromPage).toBe(true);
    await expectWorkFocused(page.getByTestId('cleanup-deleting'));
    await respondToLast(page, 'dataops:cleanup:delete', 'dataops:cleanup:delete:response', {
      objectApiName: 'Account',
      dryRun: false,
      plan: { objectApiName: 'Account', label: 'Account', records: 3 },
      truncated: false,
      outcome: {
        status: 'success',
        done: 3,
        failed: 0,
        objects: [{ objectApiName: 'Account', done: 3, failed: 0 }],
        errors: [],
      },
    });
    await expect(page.getByTestId('removal-outcome')).toHaveText('3 records deleted.', {
      timeout: 10_000,
    });
    await expectOutcomeFocused(page.getByTestId('removal-outcome'));
    const deleted = await checkAccessibility(page);
    expect(deleted.violations.length, formatViolations(deleted.violations)).toBe(0);
    // The counts on screen predate the delete: the object is scanned again.
    await expect.poll(async () => (await outgoing(page, 'dataops:cleanup:scan')).length).toBe(2);
  });
});
