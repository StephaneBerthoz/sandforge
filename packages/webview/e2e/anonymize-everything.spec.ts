import { test, expect, type Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import {
  answerAll,
  answerOnceAsked,
  openModule,
  requestIds,
  sentPayloads,
} from './helpers/refusalStates';
import { sendExtensionMessage } from './mocks/vscode-api';

/**
 * Anonymize everything by default (`sandforge.anonymization.mode`), on the
 * DataOps Masking tab: the automatic template picked in the mode
 * `everything`, its rules said as the org gives them, and the question the
 * first Preview asks while the setting is unset. The extension's side is
 * played as the bridge carries it.
 */

/** A template that ships, and the automatic one, as the extension lists them. */
const TEMPLATES = [
  {
    id: 'tpl-gdpr-standard',
    name: 'GDPR Standard',
    description: 'Standard GDPR compliance.',
    complianceFramework: 'gdpr',
    rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }],
  },
  {
    id: 'tpl-auto-personal',
    name: 'Every personal field (automatic)',
    description: 'Masks every personal field of the objects a run masks.',
    complianceFramework: 'custom',
    rules: [],
    automatic: true,
  },
];

/** The rules the confirmation reads from the org for the automatic template. */
const PLAN = {
  objects: ['Contact', 'Lead'],
  defaultObjects: true,
  rules: [
    { fieldPattern: 'Contact.FirstName', ruleType: 'fake' },
    { fieldPattern: 'Contact.LastName', ruleType: 'fake' },
    { fieldPattern: 'Contact.MailingPostalCode', ruleType: 'truncate' },
    { fieldPattern: 'Contact.Birthdate', ruleType: 'nullify' },
    { fieldPattern: 'Contact.Description', ruleType: 'redact' },
  ],
  hidden: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }],
  unwritable: [],
  unread: [],
  classificationRefused: [],
  toolingRequests: 2,
};

/** Tell the panel the setting, as the extension does with every settings answer. */
async function settingIs(page: Page, mode: string): Promise<void> {
  await sendExtensionMessage(page, {
    type: 'settings:response',
    id: `settings-${mode}`,
    timestamp: Date.now(),
    payload: { settings: {}, anonymizationMode: mode },
  });
}

/** DataOps opened on Masking, the templates listed. */
async function openMasking(page: Page, mode: string): Promise<void> {
  await openModule(new MockBridge(), page, 'dataops');
  await settingIs(page, mode);
  await answerOnceAsked(page, 'backup:list', 'backup:list:result', { backups: [] });
  await answerOnceAsked(
    page,
    'dataops:anonymization-templates',
    'dataops:anonymization-templates:response',
    { templates: TEMPLATES },
  );
}

test.describe('DataOps — every personal field, by default', () => {
  test('picks the automatic template in the mode everything, and lists the rules the org gives it, axe at 0', async ({
    page,
  }) => {
    await openMasking(page, 'everything');

    await expect(page.getByTestId('template-select')).toHaveValue('tpl-auto-personal');
    await expect(page.getByTestId('automatic-plan-unread')).toBeVisible();
    await expect.poll(() => requestIds(page, 'dataops:anonymize:coverage')).not.toEqual([]);
    await answerAll(page, 'dataops:anonymize:coverage', 'dataops:anonymize:coverage:response', {
      templateId: 'tpl-auto-personal',
      objects: [
        { objectApiName: 'Contact', count: 12, backedUp: 0, truncated: false },
        { objectApiName: 'Lead', count: 3, backedUp: 0, truncated: false },
      ],
      automatic: PLAN,
    });

    await expect(page.getByTestId('automatic-plan-rules')).toHaveText(
      '5 rules read from this org, on Contact, Lead',
    );
    await expect(page.getByTestId('automatic-plan-hidden')).toContainText('Contact.Secret__c');
    await expect(page.getByTestId('template-gaps-btn')).toHaveCount(0);

    const results = await checkAccessibility(page);
    expect(results.violations.length, formatViolations(results.violations)).toBe(0);
  });

  test('asks at the first Preview while the setting is unset, and previews every personal field once the answer is yes', async ({
    page,
  }) => {
    await openMasking(page, 'ask');
    await page.getByTestId('template-select').selectOption('tpl-gdpr-standard');

    await page.getByTestId('preview-btn').click();

    await expect.poll(() => requestIds(page, 'anonymization:mode:ask')).not.toEqual([]);
    expect(await requestIds(page, 'dataops:anonymize:preview')).toEqual([]);
    await answerAll(page, 'anonymization:mode:ask', 'anonymization:mode:ask:response', {
      mode: 'everything',
      setting: 'everything',
      kept: true,
    });

    await expect.poll(() => requestIds(page, 'dataops:anonymize:preview')).not.toEqual([]);
    const [asked] = await sentPayloads(page, 'dataops:anonymize:preview');
    expect(asked).toMatchObject({ templateId: 'tpl-auto-personal' });
    await expect(page.getByTestId('template-select')).toHaveValue('tpl-auto-personal');
  });

  test('previews the template picked, and asks nothing, in the mode standard', async ({ page }) => {
    await openMasking(page, 'standard');
    await expect(page.getByTestId('template-select')).toHaveValue('');
    await page.getByTestId('template-select').selectOption('tpl-gdpr-standard');

    await page.getByTestId('preview-btn').click();

    await expect.poll(() => requestIds(page, 'dataops:anonymize:preview')).not.toEqual([]);
    const [asked] = await sentPayloads(page, 'dataops:anonymize:preview');
    expect(asked).toMatchObject({ templateId: 'tpl-gdpr-standard' });
    expect(await requestIds(page, 'anonymization:mode:ask')).toEqual([]);
  });
});
