import { test, expect, type Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import {
  askByKeyboard,
  confirmByKeyboard,
  expectOutcomeFocused,
  expectWorkFocused,
} from './helpers/confirmByKeyboard';
import { MOCK_ORGS, createMockOrg } from './fixtures';
import {
  EARLIER_RUN_ID,
  EMPTY_ORG,
  RUN_ID,
  blockedRunResult,
  cancelledRunResult,
  emptyAudit,
  emptyScope,
  nothingFires,
  objectsPreview,
  orgPreview,
  peopleAtWork,
  runResult,
  undoResult,
} from './fixtures/empty';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * DataOps → Emptying → Empty objects and Empty the org, on the fake bridge,
 * every answer in the shape the extension sends (fixtures/empty.ts): a
 * preview before any button deletes, a production org never asked, a delete
 * for good greyed out without its permission, a confirmation armed by the
 * org's name, a stop, an undo, and a run the preview named blockers for.
 */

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

/** Answer every request of a type sent so far: StrictMode sends a query twice. */
async function respondToAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: unknown,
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

/** Answer the last request of a type: the one a mutation waits on. */
async function respondToLast(
  page: Page,
  requestType: string,
  responseType: string,
  payload: unknown,
): Promise<string> {
  await expect.poll(async () => (await outgoing(page, requestType)).length).toBeGreaterThan(0);
  const requests = await outgoing(page, requestType);
  const correlationId = requests[requests.length - 1].id as string;
  await sendExtensionMessage(page, {
    type: responseType,
    id: `resp-${correlationId}`,
    correlationId,
    payload,
  });
  return correlationId;
}

/** The payload of the last request of a type. */
async function lastPayload(page: Page, type: string): Promise<Record<string, unknown>> {
  const requests = await outgoing(page, type);
  return requests[requests.length - 1].payload as Record<string, unknown>;
}

/** Scan the page with axe; a violation is listed in the failure. */
async function passesAxe(page: Page): Promise<void> {
  const { violations } = await checkAccessibility(page);
  expect(violations.length, formatViolations(violations)).toBe(0);
}

/** Boot DataOps on `orgs`, open Emptying, and answer what its parts ask as they open. */
async function openEmptying(
  page: Page,
  orgs: readonly unknown[] = MOCK_ORGS,
  scope = emptyScope(),
): Promise<MockBridge> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'dataops';
  });
  await page.goto('/');
  await bridge.seedOrgs(orgs);
  await page.getByTestId('page-tab-emptying').click();
  await page.getByTestId('empty-panel').or(page.getByTestId('empty-production')).waitFor();
  if (await page.getByTestId('empty-panel').isVisible()) {
    await bridge.waitForMessage('dataops:empty:scope', { timeout: 10_000 });
    await respondToAll(page, 'dataops:empty:scope', 'dataops:empty:scope:response', scope);
    await bridge.waitForMessage('reports:audit', { timeout: 10_000 });
    await respondToAll(page, 'reports:audit', 'reports:audit:response', {
      entries: emptyAudit(),
      total: 1,
      offset: 0,
      facets: { modules: ['dataops'], orgs: [] },
    });
  }
  return bridge;
}

/** Pick Account and Contact, ask the preview, and answer it with `answer`. */
async function previewObjects(page: Page, answer = objectsPreview()): Promise<void> {
  await page.getByTestId('empty-pick-option-Account').check();
  await page.getByTestId('empty-pick-option-Contact').check();
  await page.getByTestId('empty-objects-preview').click();
  await respondToLast(page, 'dataops:empty:preview', 'dataops:empty:preview:response', answer);
  await page.getByTestId('empty-preview').waitFor();
}

test.describe('DataOps — Empty objects and Empty the org', () => {
  test('says the whole preview before any button deletes, and asks it as picked', async ({
    page,
  }) => {
    await openEmptying(page);
    // Nothing deletes before a preview: no button for it on the page.
    await expect(page.getByTestId('empty-preview-empty')).toHaveCount(0);
    await expect(page.getByTestId('empty-objects-preview')).toBeDisabled();
    await expect(page.getByTestId('empty-objects-not-pickable')).toContainText('5 objects');

    await previewObjects(page);
    expect(await lastPayload(page, 'dataops:empty:preview')).toEqual({
      orgId: EMPTY_ORG.id,
      request: { mode: 'objects', objects: ['Account', 'Contact'] },
      deleteMode: 'recycle',
      fromPage: true,
    });

    const preview = page.getByTestId('empty-preview');
    await expect(page.getByTestId('empty-preview-summary')).toContainText(
      '780 records of 5 objects are deleted: they go to the recycle bin.',
    );
    await expect(page.getByTestId('empty-preview-pass-Contact')).toContainText('340');
    await expect(page.getByTestId('empty-preview-pass-Contact')).toContainText('1 call');
    await expect(page.getByTestId('empty-preview-along-Task')).toHaveText(
      'at most 96 Task, by WhatId → Account',
    );
    await expect(page.getByTestId('empty-preview-likely-activatedOrder')).toContainText(
      'set back to Draft first',
    );
    await expect(page.getByTestId('empty-preview-blocker-Case')).toContainText(
      '2 Case, not emptied, name these records by AccountId → Account',
    );
    await expect(page.getByTestId('empty-preview-cost-requests')).toHaveText(
      'About 31 API requests, 99,000 of 100,000 left today.',
    );
    await expect(page.getByTestId('empty-preview-cost-bin')).toHaveText(
      '780 records go to the recycle bin.',
    );
    await expect(preview.getByTestId('empty-automation')).toContainText(
      `Nothing ${EMPTY_ORG.alias} automates runs as these records are deleted.`,
    );
    await expect(page.getByTestId('empty-preview-empty')).toHaveText(
      'Delete 780 records from 5 objects…',
    );
    await expect(page.getByTestId('empty-preview-empty')).toBeEnabled();

    // An option changed since: the preview no longer says what a run would do.
    await page.getByTestId('empty-pick-option-Region__c').check();
    await expect(page.getByTestId('empty-preview-stale')).toBeVisible();
    await expect(page.getByTestId('empty-preview-empty')).toBeDisabled();
  });

  test('says under what fires what Change Data Capture publishes as the records go, and what subscribes to it', async ({
    page,
  }) => {
    await openEmptying(page);
    const fires = nothingFires(['Account', 'Contact', 'Order']);
    await previewObjects(
      page,
      objectsPreview({
        automation: {
          ...fires,
          automation: {
            ...fires.automation!,
            changeEvents: {
              published: ['Account'],
              subscribers: [
                {
                  objectApiName: 'Account',
                  kind: 'trigger',
                  name: 'AccountCdc',
                  event: 'AccountChangeEvent',
                },
              ],
            },
          },
        },
      }),
    );

    const section = page.getByTestId('empty-automation');
    await expect(section.getByTestId('empty-automation-none')).toBeVisible();
    await expect(section.getByTestId('empty-automation-change-events-published')).toHaveText(
      `Change Data Capture: ${EMPTY_ORG.alias} publishes a change event as a record of Account ` +
        'is created, updated, deleted or undeleted, whoever writes it. What subscribes to them ' +
        `outside ${EMPTY_ORG.alias} may receive this run’s, and no permission set keeps them in.`,
    );
    await expect(section.getByTestId('empty-automation-change-events-subscribers')).toHaveText(
      `What subscribes to them in ${EMPTY_ORG.alias}: Apex trigger AccountCdc on ` +
        'AccountChangeEvent. Each may run once the write is committed, as the Automated Process ' +
        'user, which the mute does not reach.',
    );
    // Said, never asked about: the emptying is offered as it would be without it.
    await expect(page.getByTestId('empty-preview-empty')).toBeEnabled();
  });

  test('refuses a production org and asks it nothing', async ({ page }) => {
    const production = createMockOrg({
      id: 'org-prod-1',
      alias: 'Prod',
      orgType: 'Production',
    });
    await openEmptying(page, [production]);
    await expect(page.getByTestId('empty-production-refusal')).toContainText(
      'Prod is a production org, or cannot be told from one.',
    );
    await expect(page.getByTestId('empty-objects')).toHaveCount(0);
    await expect(page.getByTestId('empty-org')).toHaveCount(0);
    expect(await outgoing(page, 'dataops:empty:scope')).toEqual([]);
    expect(await outgoing(page, 'dataops:empty:preview')).toEqual([]);
  });

  test('refuses an org the extension finds is a production org, whatever the registry says', async ({
    page,
  }) => {
    const bridge = new MockBridge();
    await bridge.setup(page);
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'dataops';
    });
    await page.goto('/');
    await bridge.seedOrgs(MOCK_ORGS);
    await page.getByTestId('page-tab-emptying').click();
    await bridge.waitForMessage('dataops:empty:scope', { timeout: 10_000 });
    await respondToAll(page, 'dataops:empty:scope', 'dataops:error', {
      message:
        'DevSandbox is a production org, or cannot be told from one: its Organization record ' +
        'says IsSandbox false, edition Enterprise Edition. No record was read or deleted.',
      code: 'PRODUCTION',
      retryable: false,
    });
    await expect(page.getByTestId('empty-production-refusal')).toBeVisible();
    await expect(page.getByTestId('empty-objects-preview')).toHaveCount(0);
  });

  test('greys the delete for good out without Bulk API Hard Delete, and says why', async ({
    page,
  }) => {
    await openEmptying(page);
    await expect(page.getByTestId('empty-objects-hard')).toBeDisabled();
    // Whose, never by a username: the page is screenshotted and pasted.
    await expect(page.getByTestId('empty-objects-hard-why')).toHaveText(
      "Greyed out: the user SandForge connects as doesn't have Bulk API Hard Delete, and " +
        'Salesforce refuses a hard delete without it. A permission set with it lets you tick this.',
    );
    await expect(page.getByTestId('empty-panel')).not.toContainText(EMPTY_ORG.username);
    await expect(page.getByTestId('empty-org-hard')).toBeDisabled();
  });

  test('deletes for good only when ticked with the permission, its confirmation saying no Undo', async ({
    page,
  }) => {
    await openEmptying(page, MOCK_ORGS, emptyScope({ permitted: true }));
    await expect(page.getByTestId('empty-objects-hard')).toBeEnabled();
    await page.getByTestId('empty-objects-hard').check();
    const hard = objectsPreview();
    await previewObjects(page, {
      ...hard,
      preview: { ...hard.preview, deleteMode: 'hard', undo: false },
      hardDelete: { permitted: true },
    });
    expect((await lastPayload(page, 'dataops:empty:preview')).deleteMode).toBe('hard');
    await expect(page.getByTestId('empty-preview-hard')).toContainText(
      'Undo will not be possible.',
    );
    await page.getByTestId('empty-preview-empty').click();
    await expect(page.getByTestId('empty-confirm-no-undo')).toHaveText(
      'Undo will not be possible: Salesforce brings back nothing deleted for good.',
    );
    await expect(page.getByTestId('danger-title')).toHaveText(`Empty ${EMPTY_ORG.alias}?`);
  });

  test('arms the emptying with the org name typed, the button saying the act and its size', async ({
    page,
  }) => {
    await openEmptying(page);
    await page.getByTestId('empty-org-preview').click();
    expect(await lastPayload(page, 'dataops:empty:preview')).toEqual({
      orgId: EMPTY_ORG.id,
      request: { mode: 'org' },
      deleteMode: 'recycle',
      fromPage: true,
    });
    await respondToLast(
      page,
      'dataops:empty:preview',
      'dataops:empty:preview:response',
      orgPreview(),
    );
    await expect(page.getByTestId('empty-preview-cost-bin-past')).toContainText('12,500');

    // Undo would leave custom prices behind: held until that is accepted.
    await expect(page.getByTestId('empty-preview-holding-NO_UNDO')).toBeVisible();
    await expect(page.getByTestId('empty-preview-empty')).toBeDisabled();
    await page.getByTestId('empty-preview-accept-no-undo').check();
    await expect(page.getByTestId('empty-preview-holding')).toHaveCount(0);

    await page.getByTestId('empty-preview-empty').click();
    const confirm = page.getByTestId('danger-confirm-btn');
    await expect(confirm).toHaveText('Delete 48,213 records from 37 objects');
    await expect(confirm).toBeDisabled();
    await page.getByTestId('danger-input').fill('devsandbox');
    await expect(confirm).toBeDisabled();
    await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect.poll(async () => (await outgoing(page, 'dataops:empty:run')).length).toBe(1);
    expect(await lastPayload(page, 'dataops:empty:run')).toEqual({
      orgId: EMPTY_ORG.id,
      previewId: orgPreview().previewId,
      acceptNoUndo: true,
      acceptAutomation: true,
      fromPage: true,
    });
    await expect(page.getByTestId('empty-outcome-running')).toBeVisible();
  });

  test('stops a run from its page before its next call, and says what it did not reach', async ({
    page,
  }) => {
    await openEmptying(page);
    await previewObjects(page);
    await page.getByTestId('empty-preview-empty').click();
    await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
    await page.getByTestId('danger-confirm-btn').click();
    await expect.poll(async () => (await outgoing(page, 'dataops:empty:run')).length).toBe(1);
    const [run] = await outgoing(page, 'dataops:empty:run');
    const operationId = run.id as string;
    await sendExtensionMessage(page, {
      type: 'operation:progress',
      payload: {
        operationId,
        percentage: 40,
        processedRecords: 0,
        totalRecords: 0,
        currentStep: 'Contact: 10 of about 25 settled',
      },
    });
    await expect(page.getByTestId('empty-outcome-step')).toHaveText(
      'Contact, settled: 10 of about 25',
    );

    await page.getByTestId('empty-outcome-stop').click();
    await expect.poll(async () => (await outgoing(page, 'dataops:empty:cancel')).length).toBe(1);
    expect(await lastPayload(page, 'dataops:empty:cancel')).toEqual({ operationId });
    await respondToLast(page, 'dataops:empty:cancel', 'dataops:empty:cancel:response', {
      operationId,
      cancelled: true,
    });
    await expect(page.getByTestId('empty-outcome-stopping')).toBeVisible();
    await respondToLast(page, 'dataops:empty:run', 'dataops:empty:run:response', {
      operationId,
      result: cancelledRunResult(),
    });
    await expect(page.getByTestId('empty-outcome-title')).toHaveText(
      `The emptying of ${EMPTY_ORG.alias} was stopped`,
    );
    await expect(page.getByTestId('empty-result-totals')).toContainText('25 not reached');
    await expect(page.getByTestId('empty-result-pass-Contact')).toContainText('25');
  });

  test('brings the records back with Undo, asked with the org name and what fires', async ({
    page,
  }) => {
    await openEmptying(page);
    await previewObjects(page);
    await askByKeyboard(page, page.getByTestId('empty-preview-empty'));
    await confirmByKeyboard(page, EMPTY_ORG.alias);
    // The heading of the emptying under way has the keyboard: its Stop is the next Tab.
    await expect(page.getByTestId('empty-outcome-title')).toHaveText(`Emptying ${EMPTY_ORG.alias}`);
    await expectWorkFocused(page.getByTestId('empty-outcome-title'));
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('empty-outcome-stop')).toBeFocused();
    await respondToLast(page, 'dataops:empty:run', 'dataops:empty:run:response', {
      operationId: 'r',
      result: runResult(),
    });
    await expect(page.getByTestId('empty-outcome-title')).toHaveText(`${EMPTY_ORG.alias} emptied`);
    await expectOutcomeFocused(page.getByTestId('empty-outcome-title'));
    await passesAxe(page);
    await askByKeyboard(page, page.getByTestId('empty-result-undo'));
    await expect(page.getByTestId('danger-title')).toHaveText(
      `Bring back what ${RUN_ID} deleted from ${EMPTY_ORG.alias}?`,
    );
    // Contacts come back in clear with their accounts, behind a masking left stopped.
    await respondToLast(page, 'dataops:empty:undo:preview', 'dataops:empty:undo:preview:response', {
      runId: RUN_ID,
      objects: [{ objectApiName: 'Account', records: 25 }],
      maskings: {
        inClear: [{ objectApiName: 'Contact', records: 12, along: 12 }],
        forgotten: true,
      },
    });
    await expect(page.getByTestId('empty-undo-maskings')).toContainText(
      'Contact: up to 12 records come back in clear',
    );
    await passesAxe(page);
    await page.getByTestId('empty-act-accept-automation').check();
    await confirmByKeyboard(page, EMPTY_ORG.alias);

    await expect.poll(async () => (await outgoing(page, 'dataops:empty:undo')).length).toBe(1);
    expect(await lastPayload(page, 'dataops:empty:undo')).toEqual({
      orgId: EMPTY_ORG.id,
      runId: RUN_ID,
      acceptAutomation: true,
      fromPage: true,
    });
    await expectWorkFocused(page.getByTestId('empty-outcome-title'));
    await respondToLast(page, 'dataops:empty:undo', 'dataops:empty:undo:response', {
      operationId: 'u',
      result: undoResult(),
    });
    await expect(page.getByTestId('empty-outcome-title')).toHaveText(
      `What the emptying deleted is back in ${EMPTY_ORG.alias}`,
    );
    await expectOutcomeFocused(page.getByTestId('empty-outcome-title'));
    await expect(page.getByTestId('empty-undo-object-Contact')).toContainText(
      '23 of 25 brought back. 2 were back already.',
    );
    // The history is read again once the undo ended.
    await expect
      .poll(async () => (await outgoing(page, 'reports:audit')).length)
      .toBeGreaterThan(2);
  });

  test('a run the preview named blockers for: named before, refused after with the org words', async ({
    page,
  }) => {
    await openEmptying(page);
    await previewObjects(page);
    await expect(page.getByTestId('empty-preview-blockers')).toBeVisible();
    await page.getByTestId('empty-preview-empty').click();
    await expect(page.getByTestId('empty-confirm-blockers')).toContainText('2 records');
    await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
    await page.getByTestId('danger-confirm-btn').click();
    await respondToLast(page, 'dataops:empty:run', 'dataops:empty:run:response', {
      operationId: 'r',
      result: blockedRunResult(),
    });
    await expect(page.getByTestId('empty-outcome-title')).toHaveText(
      `${EMPTY_ORG.alias} emptied in part`,
    );
    await expect(page.getByTestId('empty-result-pass-Account')).toContainText(
      'DELETE_FAILED: a Case still names it in AccountId',
    );
    await expect(page.getByTestId('empty-result-totals')).toContainText('2 refused');
  });

  test('holds the emptying while a refusal no box lifts stands, and says it', async ({ page }) => {
    await openEmptying(page);
    await previewObjects(
      page,
      objectsPreview({
        refusals: [
          {
            code: 'API_BUDGET',
            message:
              'The emptying takes about 640 API requests, and DevSandbox has 120 left today. ' +
              'Empty fewer objects, or tomorrow. Nothing was deleted.',
          },
        ],
      }),
    );
    await expect(page.getByTestId('empty-preview-holding-API_BUDGET')).toContainText(
      'has 120 left today',
    );
    await expect(page.getByTestId('empty-preview-empty')).toBeDisabled();
  });

  test('names each person at work and when, and empties on their work once its box is ticked', async ({
    page,
  }) => {
    await openEmptying(page);
    await previewObjects(page, peopleAtWork());
    await expect(page.getByTestId('empty-preview-person-005000000000077')).toContainText(
      'Ada Example: 4 records, last changed',
    );
    await expect(page.getByTestId('empty-preview-person-005000000000078')).toContainText(
      '005000000000078: 1 record, last changed',
    );
    await expect(page.getByTestId('empty-preview-holding-PEOPLE_ACTIVE')).toBeVisible();
    await expect(page.getByTestId('empty-preview-empty')).toBeDisabled();

    await page.getByTestId('empty-preview-accept-people-active').check();
    await expect(page.getByTestId('empty-preview-holding')).toHaveCount(0);
    await page.getByTestId('empty-preview-empty').click();
    await expect(page.getByTestId('empty-confirm-people-active')).toHaveText(
      'What Ada Example, 005000000000078 changed in the last hour is lost with the records.',
    );
    await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
    await page.getByTestId('danger-confirm-btn').click();
    await expect.poll(async () => (await outgoing(page, 'dataops:empty:run')).length).toBe(1);
    expect(await lastPayload(page, 'dataops:empty:run')).toMatchObject({
      previewId: objectsPreview().previewId,
      acceptPeopleActive: true,
    });
  });

  test('takes up the last emptying with the people at work accepted only when ticked', async ({
    page,
  }) => {
    await openEmptying(page);
    await previewObjects(
      page,
      objectsPreview({ openRun: { runId: RUN_ID, startedAt: '2026-11-12T14:05:12.000Z' } }),
    );
    await page.getByTestId('empty-preview-resume').click();
    const box = page.getByTestId('empty-act-accept-people-active');
    await expect(box).not.toBeChecked();
    await box.check();
    await page.getByTestId('danger-input').fill(EMPTY_ORG.alias);
    await page.getByTestId('danger-confirm-btn').click();
    await expect.poll(async () => (await outgoing(page, 'dataops:empty:run')).length).toBe(1);
    expect(await lastPayload(page, 'dataops:empty:run')).toEqual({
      orgId: EMPTY_ORG.id,
      resumeRunId: RUN_ID,
      fromPage: true,
      acceptPeopleActive: true,
    });
  });

  test('lists the org history from the audit trail, Undo on its last emptying', async ({
    page,
  }) => {
    await openEmptying(page);
    const entry = page.getByTestId(`empty-history-${emptyAudit()[0].id}`);
    await expect(entry).toContainText('143 records deleted, 2 refused');
    await expect(entry).toContainText(RUN_ID);
    expect(await lastPayload(page, 'reports:audit')).toEqual({
      module: 'dataops',
      orgId: EMPTY_ORG.id,
      limit: 2000,
    });
    // An undo is recorded under its own action, and listed as an undo.
    await expect(page.getByTestId(`empty-history-${emptyAudit()[1].id}`)).toContainText(
      '12 records brought back',
    );
    await expect(page.getByTestId(`empty-history-${emptyAudit()[1].id}`)).toContainText(
      EARLIER_RUN_ID,
    );
    await page.getByTestId('empty-history-undo').click();
    await expect(page.getByTestId('danger-title')).toHaveText(
      `Bring back what ${RUN_ID} deleted from ${EMPTY_ORG.alias}?`,
    );
  });

  test('a sandbox marked Staging: the whole org is refused, objects are offered', async ({
    page,
  }) => {
    await openEmptying(page, [{ ...MOCK_ORGS[0], staging: true }]);
    await expect(page.getByTestId('empty-org-staging')).toContainText('marked Staging');
    await expect(page.getByTestId('empty-org-preview')).toHaveCount(0);
    await expect(page.getByTestId('empty-objects-staging')).toBeVisible();
    expect(await lastPayload(page, 'dataops:empty:scope')).toEqual({
      orgId: EMPTY_ORG.id,
      mode: 'objects',
      objects: [],
    });
    await page.getByTestId('empty-pick-option-Account').check();
    await expect(page.getByTestId('empty-objects-preview')).toBeEnabled();
  });
});
