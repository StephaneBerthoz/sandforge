import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { MOCK_ORGS, DEV_SANDBOX, QA_SANDBOX } from './fixtures';
import { sendExtensionMessage } from './mocks/vscode-api';
import {
  expectOutcomeFocused,
  expectWorkFocused,
  pressByKeyboard,
} from './helpers/confirmByKeyboard';

/**
 * Sync panel E2E tests.
 *
 * The extension opens one module per panel — it injects `__SANDFORGE_MODULE__`
 * and `main.tsx` renders that module through `PanelApp`. There has been no
 * in-app navigation sidebar since 1.8.0, and `?panel=sync` was never read by
 * anything: a spec that navigated to it landed on the Home fallback and then
 * asserted against a shell that no longer exists. These tests boot the Sync
 * panel the way the extension does, following `screenshots.spec.ts`.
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

test.describe('Sync panel — org bridge', () => {
  // A third test used to sit here, asserting only that `org:list` went out.
  // It was removed rather than kept: every org-gated panel sends that request,
  // so the same body passed unchanged when booted on Home — it never tested
  // Sync, despite its name. The test below subsumes it anyway, since the store
  // cannot be populated by a response to a request that was never sent.
  test('org list response populates the org store', async ({ page }) => {
    const bridge = await openSync(page);

    // SyncPage short-circuits to its EmptyState below two orgs, so `sync-page`
    // rendering at all is the first proof the response reached the store.
    await expect(page.getByTestId('sync-page')).toBeVisible();

    // Both orgs from the payload, by the alias the response carried.
    const sourceSelect = page.getByLabel('Source', { exact: true });
    const targetSelect = page.getByLabel('Target', { exact: true });
    await expect(sourceSelect.locator('option[value="org-src-1"]')).toHaveText(/DevSandbox/);
    await expect(sourceSelect.locator('option[value="org-tgt-1"]')).toHaveText(/QASandbox/);
    await expect(targetSelect.locator('option[value="org-src-1"]')).toHaveText(/DevSandbox/);
    await expect(targetSelect.locator('option[value="org-tgt-1"]')).toHaveText(/QASandbox/);

    // And the store's org id travels back out: picking the source fires the
    // describe carrying it. A store that merely rendered the right labels but
    // handed the next request the wrong id would still pass the checks above.
    await sourceSelect.selectOption('org-src-1');
    const describe = await bridge.waitForMessage('sync:describe-global', { timeout: 10_000 });
    expect((describe.payload as Record<string, unknown>).orgId).toBe('org-src-1');
  });
});

test.describe('Sync panel — empty state', () => {
  test('a single connected org holds Sync on its empty state', async ({ page }) => {
    // Sync moves data between two orgs; one is not a degraded run, it is no run.
    await openSync(page, [DEV_SANDBOX]);

    await expect(page.getByTestId('empty-state')).toBeVisible();
    await expect(page.getByTestId('empty-illustration-sync')).toBeVisible();
    // The first step is org-count aware: with one org it asks for a second,
    // not for the two an empty org list would ask for.
    await expect(page.getByTestId('empty-step-0')).toContainText('Connect a second org');
    await expect(page.getByTestId('sync-page')).toHaveCount(0);
  });
});

test.describe('Sync panel — Quick Sync', () => {
  test('draws the flow on the first click of its card, no skeleton in its place first', async ({
    page,
  }) => {
    // Loaded at the click, or suspended once more with its code already in,
    // the flow left a skeleton in the place of the card and the wizard.
    const flowFetched = page.waitForResponse((response) =>
      response.url().includes('/pages/Sync/QuickSync/QuickSyncFlow'),
    );
    await openSync(page);
    await expect(page.getByTestId('quick-sync-start-btn')).toBeVisible();
    // Fetched, then run: the panel holds the flow once its module is evaluated.
    const flowUrl = (await flowFetched).url();
    await page.evaluate(`import(${JSON.stringify(flowUrl)}).then(() => undefined)`);

    await page.evaluate(() => {
      const drawn: { skeletons: number; flow: boolean } = { skeletons: 0, flow: false };
      (window as unknown as Record<string, unknown>).__quickSyncDrawn = drawn;
      const count = (added: Element, selector: string): number =>
        (added.matches(selector) ? 1 : 0) + added.querySelectorAll(selector).length;
      new MutationObserver((records, observer) => {
        for (const { addedNodes } of records) {
          for (const added of addedNodes) {
            if (!(added instanceof Element)) continue;
            drawn.skeletons += count(added, '[data-testid="skeleton"]');
            if (count(added, '[data-testid="quick-sync-flow"]') > 0) drawn.flow = true;
          }
        }
        if (drawn.flow) observer.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    await page.getByTestId('quick-sync-start-btn').click();
    await expect(page.getByTestId('quick-sync-flow')).toBeVisible();

    expect(
      await page.evaluate(
        () => (window as unknown as Record<string, unknown>).__quickSyncDrawn as unknown,
      ),
    ).toEqual({ skeletons: 0, flow: true });
  });
});

/** A draft on the execute step: two orgs, one object, ready to simulate or run. */
const READY_DRAFT = {
  currentStep: 4,
  direction: 'bidirectional',
  mode: 'full',
  conflictStrategy: 'target_wins',
  sourceOrgId: DEV_SANDBOX.id,
  targetOrgId: QA_SANDBOX.id,
  objectEntries: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      externalIdField: 'Legacy_Key__c',
      batchSize: 200,
      where: '',
    },
  ],
  mappingsByObject: {},
  transforms: [],
};

/** Boot the Sync panel on a saved draft, the way it reopens on one. */
async function openSyncOnDraft(
  page: Page,
  draft: Record<string, unknown> = READY_DRAFT,
): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript((syncDraft) => {
    const host = window as unknown as {
      acquireVsCodeApi: () => { setState: (state: unknown) => void };
      __SANDFORGE_MODULE__?: string;
    };
    host.acquireVsCodeApi().setState({ syncDraft });
    host.__SANDFORGE_MODULE__ = 'sync';
  }, draft);
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await expect(page.getByTestId('sync-page')).toBeVisible();
  return bridge;
}

/** What the extension answers a simulation of {@link READY_DRAFT} with. */
const SIMULATION = {
  configId: 'cfg-e2e',
  operationId: 'sim-e2e',
  direction: 'bidirectional',
  conflictStrategy: 'target_wins',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      read: 12,
      insert: 4,
      update: 7,
      delete: 0,
      skipped: 0,
      refused: 1,
      conflicts: 3,
      conflictFields: ['Phone', 'Name'],
      notes: [
        '1 record(s) carry no value in Legacy_Key__c: an upsert matches on it, and the target refuses a record without one.',
      ],
    },
  ],
  duration: 840,
  timestamp: '2026-10-06T09:00:00.000Z',
};

test.describe('Sync panel — simulate, then run', () => {
  test('a simulation sends the configuration to be simulated and shows what it found', async ({
    page,
  }) => {
    const bridge = await openSyncOnDraft(page);

    await pressByKeyboard(page, page.getByTestId('sync-simulate'));
    const request = await bridge.waitForMessage('sync:simulate', { timeout: 10_000 });
    const config = (request.payload as { config: Record<string, unknown> }).config;
    expect(config.conflictStrategy).toBe('target_wins');
    // Simulate goes as it starts: its progress has the keyboard, then its Stop.
    await expectWorkFocused(page.getByTestId('sync-run-progress'));
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('sync-cancel')).toBeFocused();
    expect(await bridge.getMessages('sync:execute')).toEqual([]);

    // While it reads, only a stop: a simulation writes nothing to hold.
    await expect(page.getByTestId('sync-cancel')).toHaveText('Stop the simulation');
    await expect(page.getByTestId('sync-pause')).toHaveCount(0);

    await bridge.respond('sync:simulate:response', SIMULATION);

    const summary = page.getByTestId('sync-simulation-summary');
    await expect(summary).toContainText('Simulation — nothing written');
    await expectOutcomeFocused(summary);
    await expect(summary).toContainText('In conflict: 3');
    await expect(page.getByTestId('sync-simulation-object-Account')).toContainText(
      'Fields that differ: Phone, Name.',
    );

    const results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);
  });

  test('in the mode everything, anonymizes by default, says so at Review, and the simulation names the fields, axe at 0', async ({
    page,
  }) => {
    /** Tell the panel the setting, as the extension does with every settings answer. */
    const everything = async (): Promise<void> =>
      sendExtensionMessage(page, {
        type: 'settings:response',
        id: 'settings-everything',
        timestamp: Date.now(),
        payload: { settings: {}, anonymizationMode: 'everything' },
      });

    await openSyncOnDraft(page, { ...READY_DRAFT, currentStep: 3 });
    await everything();
    await expect(page.getByTestId('sync-review-anonymized')).toContainText(
      'Every field SandForge recognizes as personal is anonymized before it is written',
    );
    await expect(page.getByTestId('sync-copied-as-held')).toHaveCount(0);

    const bridge = await openSyncOnDraft(page);
    await everything();
    await page.getByTestId('sync-simulate').click();
    const request = await bridge.waitForMessage('sync:simulate', { timeout: 10_000 });
    // The configuration says nothing: the run's mode decides wherever it runs.
    expect((request.payload as { config: Record<string, unknown> }).config).not.toHaveProperty(
      'anonymize',
    );
    await bridge.respond('sync:simulate:response', {
      ...SIMULATION,
      anonymization: {
        fields: { Account: ['BillingCity', 'BillingPostalCode', 'Name'] },
        matchedAsRead: { Account: 'Legacy_Key__c' },
        saltFingerprint: 'a1b2c3d4e5f6',
        saltSource: 'secretStorage',
      },
    });

    const said = page.getByTestId('sync-simulation-anonymized');
    await expect(said).toContainText(
      '3 personal fields would be anonymized before the write: Account 3.',
    );
    await expect(said).toContainText('Pseudonyms keyed by the salt a1b2c3d4e5f6.');
    await expect(said).toContainText('Account.Legacy_Key__c is personal and written as read');
    const results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);
  });

  test('a run can be paused and cancelled from the page, on the channel Live Operations uses', async ({
    page,
  }) => {
    const bridge = await openSyncOnDraft(page);

    await pressByKeyboard(page, page.getByTestId('sync-run'));
    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    await expectWorkFocused(page.getByTestId('sync-run-progress'));

    await page.getByTestId('sync-pause').click();
    const pause = await bridge.waitForMessage('sync:pause');
    expect(pause.payload).toEqual({ operationId: run.id });
    await bridge.respond('sync:pause:response', {
      success: true,
      operationId: run.id,
      paused: true,
    });
    await expect(page.getByTestId('sync-run-state')).toContainText(
      'nothing more is written until you resume',
    );
    await expect(page.getByTestId('sync-resume')).toBeVisible();

    const paused = await checkAccessibility(page);
    expect(paused.violations, formatViolations(paused.violations)).toEqual([]);

    await pressByKeyboard(page, page.getByTestId('sync-cancel'));
    await page.getByTestId('danger-confirm-btn').click();
    const abort = await bridge.waitForMessage('execution:abort');
    expect(abort.payload).toEqual({ operationId: run.id });
    await expect(page.getByTestId('sync-run-state')).toContainText('Stopping');
    await expect(page.getByTestId('sync-cancel')).toBeFocused();
  });

  test('a configuration that copies files is saved from beside Run, which then runs it as saved', async ({
    page,
  }) => {
    const bridge = await openSyncOnDraft(page, {
      ...READY_DRAFT,
      files: { maxFileSizeMB: 10, maxRunMB: 100 },
    });

    // The extension refuses the files of a configuration that is not saved:
    // Run waits for the save, offered beside the reason.
    await expect(page.getByTestId('sync-files-needs-save')).toBeVisible();
    await expect(page.getByTestId('sync-run')).toBeDisabled();
    const waiting = await checkAccessibility(page);
    expect(waiting.violations, formatViolations(waiting.violations)).toEqual([]);

    await page.getByTestId('sync-files-save').click();
    const save = await bridge.waitForMessage('sync:config:save', { timeout: 10_000 });
    const saved = (save.payload as { config: { id: string } }).config;
    await bridge.respond(
      'sync:config:save:response',
      { success: true, id: saved.id },
      String(save.id),
    );

    await expect(page.getByTestId('sync-files-needs-save')).toHaveCount(0);
    await page.getByTestId('sync-run').click();
    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    expect((run.payload as { config: { id: string } }).config.id).toBe(saved.id);
  });

  test('a draft that asked for manual review reopens on target wins, and says so', async ({
    page,
  }) => {
    await openSyncOnDraft(page, {
      ...READY_DRAFT,
      currentStep: 0,
      direction: 'source_to_target',
      conflictStrategy: 'manual',
    });

    await expect(page.getByTestId('sync-strategy-notice')).toContainText(
      "It now keeps the target's values",
    );
    await expect(page.getByLabel('When the target already holds the record')).toHaveValue(
      'target_wins',
    );

    const results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);
  });

  test('asks no direction, and sends what to do with a record the target holds as the run reads it', async ({
    page,
  }) => {
    // A Direction and a Conflict Strategy were asked side by side: Target
    // Wins on Source to Target, the default, was never read.
    const bridge = await openSyncOnDraft(page, {
      ...READY_DRAFT,
      currentStep: 0,
      direction: 'source_to_target',
      conflictStrategy: 'source_wins',
    });

    await expect(page.getByLabel('Direction')).toHaveCount(0);
    const choice = page.getByLabel('When the target already holds the record');
    await expect(choice).toHaveValue('source_wins');
    await choice.selectOption('target_wins');
    for (let step = 0; step < 3; step++) await page.getByTestId('sync-wizard-next').click();
    await page.getByTestId('sync-run').click();

    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    const sent = (run.payload as { config: { direction: string; conflictStrategy: string } })
      .config;
    expect({ direction: sent.direction, conflictStrategy: sent.conflictStrategy }).toEqual({
      direction: 'bidirectional',
      conflictStrategy: 'target_wins',
    });
  });
});

/** Answer the last describe the page asked for `objectApiName`, once it is asked. */
async function answerDescribe(
  bridge: MockBridge,
  objectApiName: string,
  targetFields: Array<{ apiName: string; label: string; type: string }>,
): Promise<void> {
  await expect
    .poll(async () =>
      (await bridge.getMessages('sync:describe-fields')).some(
        (m) => (m.payload as { objectApiName?: string }).objectApiName === objectApiName,
      ),
    )
    .toBe(true);
  await bridge.respond('sync:describe-fields:response', {
    objectApiName,
    sourceFields: targetFields,
    targetFields,
  });
}

test.describe('Sync panel — transforms', () => {
  test('a rule changes the field picked on its object, and the run is sent each object’s own rules', async ({
    page,
  }) => {
    // The step was a bare list of rules, each sent to every object and run on
    // every field of every record.
    const bridge = await openSyncOnDraft(page, {
      ...READY_DRAFT,
      currentStep: 2,
      direction: 'source_to_target',
      conflictStrategy: 'source_wins',
      objectEntries: [
        ...READY_DRAFT.objectEntries,
        {
          objectApiName: 'Contact',
          operation: 'insert',
          externalIdField: '',
          batchSize: 200,
          where: '',
        },
      ],
    });
    await expect(page.getByTestId('transform-intro')).toHaveText(
      'Each rule changes one field of Account in every record the run writes. Fields without a rule are written as read.',
    );
    await answerDescribe(bridge, 'Account', [
      { apiName: 'Name', label: 'Account Name', type: 'string' },
      { apiName: 'Legacy_Key__c', label: 'Legacy Key', type: 'string' },
      { apiName: 'NumberOfEmployees', label: 'Employees', type: 'int' },
    ]);

    // The key the upsert matches on is not offered, nor a number for a text rule.
    const field = page.getByTestId('add-transform-field');
    await expect(field.locator('option:not([disabled])')).toHaveText(['Account Name (Name)']);
    await field.selectOption('Name');
    await page.getByTestId('add-transform-btn').click();
    await expect(page.getByTestId('transform-0-field')).toHaveText('Name');

    // One picker for the step's mappings and rules alike.
    await expect(page.getByTestId('transform-object')).toHaveCount(0);
    await page.getByTestId('sync-mapped-object').selectOption('Contact');
    await answerDescribe(bridge, 'Contact', [
      { apiName: 'LastName', label: 'Last Name', type: 'string' },
    ]);
    await expect(page.getByTestId('transform-none')).toHaveText(
      'No rule on Contact: its fields are written as read.',
    );
    await page.getByTestId('add-transform-type').selectOption('trim');
    await page.getByTestId('add-transform-field').selectOption('LastName');
    await page.getByTestId('add-transform-btn').click();
    await expect(page.getByTestId('transform-1-field')).toHaveText('LastName');

    const results = await checkAccessibility(page);
    expect(results.violations, formatViolations(results.violations)).toEqual([]);

    for (let step = 0; step < 2; step++) await page.getByTestId('sync-wizard-next').click();
    await page.getByTestId('sync-run').click();
    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    const objects = (
      run.payload as {
        config: { objects: Array<{ objectApiName: string; transformRules: unknown[] }> };
      }
    ).config.objects;
    expect(Object.fromEntries(objects.map((o) => [o.objectApiName, o.transformRules]))).toEqual({
      Account: [{ type: 'uppercase', field: 'Name', config: {} }],
      Contact: [{ type: 'trim', field: 'LastName', config: {} }],
    });
  });

  test('a rule saved before rules named a field holds Simulate and Run until its field is picked on its row', async ({
    page,
  }) => {
    // Kept running on every field, an Uppercase with no field upper-cased the
    // records' RecordTypeId with their names, and the run held them back.
    const bridge = await openSyncOnDraft(page, {
      ...READY_DRAFT,
      direction: 'source_to_target',
      conflictStrategy: 'source_wins',
      transforms: [{ type: 'uppercase', config: {} }],
    });
    const why = page.getByTestId('sync-transforms-need-field');
    await expect(why).toHaveText(
      'A transform rule names no field: pick its field in the Fields step. Simulate and Run the sync stay off until then, as such a rule would change every field of every record.',
    );
    await expect(page.getByTestId('sync-run')).toBeDisabled();
    await expect(page.getByTestId('sync-simulate')).toBeDisabled();
    const held = await checkAccessibility(page);
    expect(held.violations, formatViolations(held.violations)).toEqual([]);

    await page.getByTestId('sync-transforms-pick-field').click();
    await answerDescribe(bridge, 'Account', [
      { apiName: 'Name', label: 'Account Name', type: 'string' },
      { apiName: 'Legacy_Key__c', label: 'Legacy Key', type: 'string' },
      { apiName: 'RecordTypeId', label: 'Record Type ID', type: 'reference' },
    ]);
    await expect(page.getByText('Every field', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('transform-needs-field')).toBeVisible();
    // The fields a new Uppercase may name: text, never the key the upsert matches on.
    const picker = page.getByTestId('transform-0-pick-field');
    await expect(picker.locator('option:not([disabled])')).toHaveText(['Account Name (Name)']);
    const picking = await checkAccessibility(page);
    expect(picking.violations, formatViolations(picking.violations)).toEqual([]);
    await picker.selectOption('Name');
    await expect(page.getByTestId('transform-0-field')).toHaveText('Name');
    await expect(page.getByTestId('transform-needs-field')).toHaveCount(0);

    for (let step = 0; step < 2; step++) await page.getByTestId('sync-wizard-next').click();
    await expect(page.getByTestId('sync-transforms-need-field')).toHaveCount(0);
    await page.getByTestId('sync-run').click();
    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    const [account] = (run.payload as { config: { objects: Array<{ transformRules: unknown[] }> } })
      .config.objects;
    expect(account.transformRules).toEqual([{ type: 'uppercase', field: 'Name', config: {} }]);
  });

  test('a saved configuration holding a rule that names no field, opened and run, says in the page’s words why it was refused', async ({
    page,
  }) => {
    const bridge = await openSyncOnDraft(page, { ...READY_DRAFT, currentStep: 0 });
    await page.getByTestId('tab-schedules').click();
    await bridge.waitForMessage('sync:config:list', { timeout: 10_000 });
    for (const request of await bridge.getMessages('sync:config:list')) {
      await bridge.respond(
        'sync:config:list:response',
        {
          configs: [
            {
              id: 'cfg-old',
              name: 'Accounts in capitals',
              description: 'Saved before rules named a field',
              updatedAt: '2026-09-01T09:00:00.000Z',
            },
          ],
        },
        String(request.id),
      );
    }
    const oldConfig = {
      id: 'cfg-old',
      name: 'Accounts in capitals',
      description: 'Saved before rules named a field',
      sourceOrgId: DEV_SANDBOX.id,
      targetOrgId: QA_SANDBOX.id,
      direction: 'source_to_target',
      mode: 'full',
      conflictStrategy: 'source_wins',
      objects: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          externalIdField: '',
          batchSize: 200,
          fieldMappings: [],
          transformRules: [{ type: 'uppercase', config: {} }],
          excludedFields: [],
          addOnFields: [],
          insertOrder: 0,
        },
      ],
      enableRollback: false,
      createdAt: '2026-09-01T09:00:00.000Z',
      updatedAt: '2026-09-01T09:00:00.000Z',
    };
    await page.getByTestId('open-saved-config-cfg-old').click();
    // Read back as it opens, for the step to say what it does.
    await bridge.waitForMessage('sync:config:load', { timeout: 10_000 });
    await answerLoads(bridge, oldConfig);
    await expect(page.getByTestId('sync-review-object-Account')).toBeVisible();
    // Every read so far answered: the next one is Run's.
    const answered = await answerLoads(bridge, oldConfig);
    await page.getByTestId('sync-run').click();
    const load = await nextLoad(bridge, answered);
    await bridge.respond('sync:config:load:response', { config: oldConfig }, load.id as string);
    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    // The host's refusal, before anything is read: English words, a code, the rules.
    await bridge.respond(
      'sync:error',
      {
        message: 'The rule Uppercase on Account names no field: open the configuration…',
        code: 'TRANSFORM_RULE_NO_FIELD',
        retryable: false,
        rules: [{ objectApiName: 'Account', type: 'uppercase' }],
      },
      run.id as string,
    );

    await expect(page.getByTestId('sync-error')).toContainText(
      'The rule Uppercase on Account names no field: open the configuration and pick its field. Without one it would change every field of every record, record types and lookups among them. Nothing was read or written.',
    );
    const refused = await checkAccessibility(page);
    expect(refused.violations, formatViolations(refused.violations)).toEqual([]);
  });
});

/** A configuration as `sync:config:load` reads it back: saved from Migration, say. */
const SAVED_CONFIG = {
  id: 'cfg-saved',
  name: 'Nightly accounts',
  description: 'Saved from Migration',
  sourceOrgId: DEV_SANDBOX.id,
  targetOrgId: QA_SANDBOX.id,
  direction: 'source_to_target',
  mode: 'full',
  conflictStrategy: 'source_wins',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'insert',
      externalIdField: '',
      batchSize: 200,
      fieldMappings: [],
      transformRules: [{ type: 'prefix', config: { prefix: 'QA-' } }],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
    },
  ],
  enableRollback: false,
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-10-01T09:00:00.000Z',
};

/** Answer every `sync:config:load` posted so far with `config`; returns how many there were. */
async function answerLoads(bridge: MockBridge, config: unknown): Promise<number> {
  const loads = await bridge.getMessages('sync:config:load');
  for (const load of loads) {
    await bridge.respond('sync:config:load:response', { config }, load.id as string);
  }
  return loads.length;
}

/** The `sync:config:load` posted after the first `answered`, once there is one. */
async function nextLoad(bridge: MockBridge, answered: number): Promise<Record<string, unknown>> {
  await expect
    .poll(async () => (await bridge.getMessages('sync:config:load')).length, { timeout: 10_000 })
    .toBeGreaterThan(answered);
  const loads = await bridge.getMessages('sync:config:load');
  return loads[loads.length - 1];
}

/** Answer every `sync:config:list` posted so far with `configs`. */
async function answerLists(bridge: MockBridge, configs: unknown[]): Promise<void> {
  // Every request answered: a development build mounts the panel twice, and
  // the first request's listener is gone with the first mount.
  for (const asked of await bridge.getMessages('sync:config:list')) {
    await bridge.respond('sync:config:list:response', { configs }, String(asked.id));
  }
}

/** The saved configuration the Saved tab lists, as `sync:config:list` sums it up. */
const NIGHTLY = {
  id: 'cfg-saved',
  name: 'Nightly accounts',
  description: 'Saved from Migration',
  updatedAt: '2026-10-01T09:00:00.000Z',
};

test.describe('Sync panel — saved configurations', () => {
  test('Saved lists them first; Open puts one on Simulate & run, and Run there runs it as saved', async ({
    page,
  }) => {
    // Run now sent it to sync:execute at once, from under the schedules: no
    // simulation, no checkpoint first, no mute, nothing of what it does said.
    const bridge = await openSyncOnDraft(page, { ...READY_DRAFT, currentStep: 0 });

    await page.getByTestId('tab-schedules').click();
    await expect(page.getByTestId('tab-schedules')).toHaveText('Saved');
    await bridge.waitForMessage('sync:config:list', { timeout: 10_000 });
    await answerLists(bridge, [NIGHTLY]);
    await expect(page.getByTestId('sync-saved-configs')).toContainText('Nightly accounts');
    await expect(page.getByTestId('run-saved-config-cfg-saved')).toHaveCount(0);
    const listed = await checkAccessibility(page);
    expect(listed.violations, formatViolations(listed.violations)).toEqual([]);

    await page.getByTestId('open-saved-config-cfg-saved').click();
    await expect(page.getByTestId('tab-sync')).toHaveAttribute('aria-selected', 'true');
    const opened = await bridge.waitForMessage('sync:config:load', { timeout: 10_000 });
    expect(opened.payload).toEqual({ id: 'cfg-saved' });
    await answerLoads(bridge, SAVED_CONFIG);
    await expect(page.getByTestId('sync-review-object-Account')).toHaveText(
      'Account — Insert: each record read is created in the target.',
    );
    await expect(page.getByTestId('sync-simulate')).toBeEnabled();
    expect(await bridge.getMessages('sync:execute')).toEqual([]);
    const shown = await checkAccessibility(page);
    expect(shown.violations, formatViolations(shown.violations)).toEqual([]);

    // Every read so far answered: the next one is Run's.
    const answered = await answerLoads(bridge, SAVED_CONFIG);
    await page.getByTestId('sync-run').click();
    const load = await nextLoad(bridge, answered);
    await bridge.respond('sync:config:load:response', { config: SAVED_CONFIG }, load.id as string);

    // What was saved, as it was saved, on the wizard's own request: the host
    // checks it and asks Production Guard as for any run of the page.
    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    expect(run.payload).toEqual({ config: SAVED_CONFIG });
    await expect(page.getByTestId('sync-saved-run')).toContainText(
      'Saved configuration: Nightly accounts',
    );
    await expect(page.getByTestId('sync-cancel')).toBeVisible();

    const running = await checkAccessibility(page);
    expect(running.violations, formatViolations(running.violations)).toEqual([]);
  });

  test('Delete asks first, then deletes a saved configuration by its id, and the list goes without it', async ({
    page,
  }) => {
    // The host deleted on sync:config:delete, and nothing on the page sent it.
    const bridge = await openSyncOnDraft(page, { ...READY_DRAFT, currentStep: 0 });
    await page.getByTestId('tab-schedules').click();
    await bridge.waitForMessage('sync:config:list', { timeout: 10_000 });
    await answerLists(bridge, [NIGHTLY]);

    await page.getByRole('button', { name: 'Delete Nightly accounts' }).click();
    await expect(page.getByTestId('delete-config-confirm-cfg-saved')).toContainText(
      'Delete Nightly accounts? It cannot be undone.',
    );
    expect(await bridge.getMessages('sync:config:delete')).toEqual([]);
    const asking = await checkAccessibility(page);
    expect(asking.violations, formatViolations(asking.violations)).toEqual([]);

    const listsBefore = (await bridge.getMessages('sync:config:list')).length;
    await page.getByTestId('confirm-delete-config-cfg-saved').click();
    const deletion = await bridge.waitForMessage('sync:config:delete', { timeout: 10_000 });
    expect(deletion.payload).toEqual({ id: 'cfg-saved' });
    await bridge.respond('sync:config:delete:response', { success: true }, deletion.id as string);

    await expect(page.getByTestId('delete-config-done')).toHaveText(
      'Nightly accounts was deleted.',
    );
    // Read again, and listed no more.
    await expect
      .poll(async () => (await bridge.getMessages('sync:config:list')).length)
      .toBeGreaterThan(listsBefore);
    await answerLists(bridge, []);
    await expect(page.getByTestId('sync-saved-configs-none')).toBeVisible();
    await expect(page.getByTestId('saved-config-cfg-saved')).toHaveCount(0);
  });

  test('Open says a configuration that deletes deletes, before Run there runs it', async ({
    page,
  }) => {
    // Run now sent it to sync:execute at once: the delete fired on a sandbox
    // with no word of what it deleted.
    const deleting = {
      ...SAVED_CONFIG,
      objects: [{ ...SAVED_CONFIG.objects[0], operation: 'delete', transformRules: [] }],
    };
    const bridge = await openSyncOnDraft(page, { ...READY_DRAFT, currentStep: 0 });
    await page.getByTestId('tab-schedules').click();
    await bridge.waitForMessage('sync:config:list', { timeout: 10_000 });
    await answerLists(bridge, [NIGHTLY]);

    await page.getByTestId('open-saved-config-cfg-saved').click();
    await bridge.waitForMessage('sync:config:load', { timeout: 10_000 });
    let answered = await answerLoads(bridge, deleting);

    await expect(page.getByTestId('sync-review-object-Account')).toHaveText(
      "Account — Delete by Id: the target record holding the source record's Id is deleted.",
    );
    expect(await bridge.getMessages('sync:execute')).toEqual([]);
    const shown = await checkAccessibility(page);
    expect(shown.violations, formatViolations(shown.violations)).toEqual([]);

    // Every read so far answered: the next one is Run's.
    answered = await answerLoads(bridge, deleting);
    await page.getByTestId('sync-run').click();
    const load = await nextLoad(bridge, answered);
    await bridge.respond('sync:config:load:response', { config: deleting }, load.id as string);
    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    expect(run.payload).toEqual({ config: deleting });
  });
});

test.describe('Sync panel — a configuration SFDMU Import saved and opened here', () => {
  test('runs from the execute step as saved, between its orgs, with its own Stop', async ({
    page,
  }) => {
    // Migration ran a sync of its own: 120 s of waiting with no progress and
    // no Stop, "Try again" while the host went on writing, totals alone.
    const bridge = new MockBridge();
    await bridge.setup(page);
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'migration';
    });
    await page.goto('/');
    await bridge.seedOrgs(MOCK_ORGS);
    await page.getByTestId('migration-path-input').fill('/home/qa/sfdmu/export.json');
    await page.getByTestId('migration-import-btn').click();
    const imported = await bridge.waitForMessage('migration:import-sfdmu', { timeout: 10_000 });
    await bridge.respond(
      'migration:import-sfdmu:response',
      {
        success: true,
        config: {
          ...SAVED_CONFIG,
          id: 'import-placeholder',
          sourceOrgId: 'imported-source',
          targetOrgId: 'imported-target',
        },
      },
      imported.id as string,
    );
    await page.getByTestId('migration-run-source').selectOption(DEV_SANDBOX.id);
    await page.getByTestId('migration-run-target').selectOption(QA_SANDBOX.id);
    await page.getByTestId('migration-save-sync-name').fill('Nightly accounts');
    await page.getByTestId('migration-save-sync-btn').click();
    const save = await bridge.waitForMessage('migration:save-sync-config', { timeout: 10_000 });
    await bridge.respond(
      'migration:save-sync-config:response',
      { success: true, id: 'cfg-saved', name: 'Nightly accounts' },
      save.id as string,
    );
    await page.getByTestId('migration-open-in-sync-btn').click();

    await expect(page.getByTestId('sync-page')).toBeVisible();
    await expect(page.getByTestId('org-ribbon-source-name')).toHaveText(DEV_SANDBOX.alias);
    await expect(page.getByTestId('org-ribbon-target-name')).toHaveText(QA_SANDBOX.alias);
    // Read back as it opens: Run waits until what each object does is said.
    await expect(page.getByTestId('sync-run')).toBeDisabled();
    const opened = await bridge.waitForMessage('sync:config:load', { timeout: 10_000 });
    expect(opened.payload).toEqual({ id: 'cfg-saved' });
    await answerLoads(bridge, SAVED_CONFIG);
    await expect(page.getByTestId('sync-review-object-Account')).toHaveText(
      'Account — Insert: each record read is created in the target.',
    );
    // Every read so far answered: the next one is Run's.
    const answered = await answerLoads(bridge, SAVED_CONFIG);
    await page.getByTestId('sync-run').click();
    const load = await nextLoad(bridge, answered);
    expect(load.payload).toEqual({ id: 'cfg-saved' });
    await bridge.respond('sync:config:load:response', { config: SAVED_CONFIG }, load.id as string);

    const run = await bridge.waitForMessage('sync:execute', { timeout: 10_000 });
    expect(run.payload).toEqual({ config: SAVED_CONFIG });
    expect(await bridge.getMessages('sync:execute')).toHaveLength(1);
    await expect(page.getByTestId('sync-saved-run')).toContainText(
      'Saved configuration: Nightly accounts',
    );
    await expect(page.getByTestId('sync-cancel')).toBeVisible();
  });
});

test.describe('Sync panel — the orgs in the ribbon', () => {
  test('names each org by the type the pickers give it, a sandbox marked Staging as one', async ({
    page,
  }) => {
    // The badges wrote SBX and STG while the Source and Target pickers above
    // them said SANDBOX: two labels for one org on one page.
    await openSync(page, [DEV_SANDBOX, { ...QA_SANDBOX, staging: true }]);
    const source = page.getByLabel('Source', { exact: true });
    await source.selectOption(DEV_SANDBOX.id);
    await page.getByLabel('Target', { exact: true }).selectOption(QA_SANDBOX.id);

    const types = page.getByTestId('org-ribbon').getByTestId('org-badge-type');
    await expect(types).toHaveText(['SANDBOX', 'STAGING']);
    await expect(source.locator(`option[value="${DEV_SANDBOX.id}"]`)).toHaveText(
      'DevSandbox [SANDBOX]',
    );
    await expect(source.locator(`option[value="${QA_SANDBOX.id}"]`)).toHaveText(
      'QASandbox [STAGING]',
    );
  });
});

/** A finished run, as the extension lists it on the History tab. */
function historyEntry(id: string, startTime: string): Record<string, unknown> {
  return {
    id,
    configSnapshot: { ...SAVED_CONFIG, id: `cfg-${id}` },
    result: {
      configId: `cfg-${id}`,
      operationId: `op-${id}`,
      status: 'success',
      objectResults: [
        {
          objectApiName: 'Account',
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
      timestamp: startTime,
    },
    startTime,
    endTime: startTime,
    triggeredBy: 'manual',
  };
}

test.describe('Sync panel — history', () => {
  test('each run sits under the columns its header names, the whole width across', async ({
    page,
  }) => {
    // The table was virtualized: its header spread across the width while
    // each row packed "10 days ago Account 3 Succeeded 900ms Manual" into the
    // left third, the Records figure under Objects and Status under nothing.
    const bridge = await openSyncOnDraft(page, { ...READY_DRAFT, currentStep: 0 });
    await page.getByTestId('tab-history').click();
    await bridge.waitForMessage('sync:history:list', { timeout: 10_000 });
    const entries = [
      historyEntry('h-1', '2026-10-21T12:00:00.000Z'),
      historyEntry('h-2', '2026-10-20T12:00:00.000Z'),
      historyEntry('h-3', '2026-10-19T12:00:00.000Z'),
    ];
    // Every request answered: a development build mounts the panel twice.
    for (const request of await bridge.getMessages('sync:history:list')) {
      await bridge.respond('sync:history:list:response', { entries }, String(request.id));
    }
    await expect(page.getByTestId('table-row-2')).toBeVisible({ timeout: 10_000 });

    const table = page.getByTestId('data-table');
    const header = await table
      .locator('thead th')
      .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect()));
    expect(header).toHaveLength(6);
    for (const index of [0, 1, 2]) {
      const cells = await page
        .getByTestId(`table-row-${index}`)
        .locator('td')
        .evaluateAll((tds) => tds.map((td) => td.getBoundingClientRect()));
      expect(cells).toHaveLength(header.length);
      cells.forEach((cell, column) => {
        expect(Math.abs(cell.left - header[column].left), `column ${column}`).toBeLessThan(1);
        expect(Math.abs(cell.width - header[column].width), `column ${column}`).toBeLessThan(1);
      });
    }
    // The last column ends where the table does, as the header's does.
    const tableBox = await table.boundingBox();
    const last = header[header.length - 1];
    expect(tableBox!.x + tableBox!.width - (last.left + last.width)).toBeLessThan(2);
  });
});
