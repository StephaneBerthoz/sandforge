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
import { QA_SANDBOX } from './fixtures';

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
    name: 'Recognized personal fields (automatic)',
    description: 'Masks what SandForge recognizes as personal on the objects of the run.',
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

  test('lists beside Resume the rules the run that stopped kept, and names in each confirmation the fields it overwrites, axe at 0', async ({
    page,
  }) => {
    await openMasking(page, 'everything');
    await expect.poll(() => requestIds(page, 'dataops:anonymize:coverage')).not.toEqual([]);
    await answerAll(page, 'dataops:anonymize:coverage', 'dataops:anonymize:coverage:response', {
      templateId: 'tpl-auto-personal',
      objects: [{ objectApiName: 'Contact', count: 12, backedUp: 12, truncated: false }],
      automatic: PLAN,
      checkpoint: {
        id: 'run-1',
        savedAt: '2026-12-01T10:00:00.000Z',
        automatic: {
          ...PLAN,
          objects: ['Contact'],
          rules: [{ fieldPattern: 'Contact.Badge__c', ruleType: 'hash' }],
          frozen: true,
        },
      },
    });

    await expect(page.getByTestId('resume-rules')).toContainText('Contact.Badge__c: Hash');
    await expect(page.getByTestId('automatic-plan')).not.toContainText('Contact.Badge__c');
    const results = await checkAccessibility(page);
    expect(results.violations.length, formatViolations(results.violations)).toBe(0);

    await page.getByTestId('resume-btn').click();
    await expect(page.getByRole('dialog')).toContainText(
      'in the records the stopped run left: Contact.Badge__c (Hash).',
    );
    await page.getByTestId('danger-dismiss-btn').click();
    await page.getByTestId('apply-btn').click();
    await expect(page.getByRole('dialog')).toContainText('wherever a record holds a value: ');
    await expect(page.getByRole('dialog')).not.toContainText('Contact.Badge__c');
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

/**
 * Seed's CSV Upload up to its Execute step, in the mode `mode`: a file of
 * contacts with their email, the target's Contact described as the
 * extension sends it, every column mapped by name.
 */
async function openCsvExecute(page: Page, mode: string): Promise<MockBridge> {
  const bridge = new MockBridge();
  await openModule(bridge, page, 'seed');
  await settingIs(page, mode);
  await page.getByTestId('mode-card-csv').click();
  await page
    .getByTestId('file-drop-zone')
    .locator('input[type="file"]')
    .setInputFiles({
      name: 'contacts.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('LastName,Email\nDoe,jane@example.com\nRoe,john@example.com\n'),
    });
  await expect(page.getByTestId('csv-preview')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('csv-org-selector').selectOption(QA_SANDBOX.id);
  await answerOnceAsked(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: [{ apiName: 'Contact', label: 'Contact' }],
  });
  await page.getByTestId('csv-object-selector').selectOption('Contact');
  await answerOnceAsked(page, 'seed:describe-object', 'seed:describe-object:response', {
    objectApiName: 'Contact',
    objectLabel: 'Contact',
    fields: [
      {
        fieldApiName: 'LastName',
        label: 'Last Name',
        type: 'string',
        required: true,
        picklistValues: [],
        referenceTo: [],
        length: 80,
        integerDigits: 0,
        objectApiName: 'Contact',
      },
      {
        fieldApiName: 'Email',
        label: 'Email',
        type: 'email',
        required: false,
        picklistValues: [],
        referenceTo: [],
        length: 80,
        integerDigits: 0,
        objectApiName: 'Contact',
      },
    ],
  });
  await expect(page.getByTestId('csv-next-button')).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId('csv-next-button').click();
  await page.getByTestId('csv-step-map').waitFor({ timeout: 10_000 });
  await page.getByTestId('csv-next-button').click();
  await answerOnceAsked(page, 'seed:csv:validate', 'seed:csv:validate:response', {
    valid: true,
    errors: [],
    warningCount: 0,
  });
  await expect(page.getByTestId('execute-button')).toBeVisible({ timeout: 10_000 });
  return bridge;
}

test.describe('Seed CSV Upload — the file’s emails, phone numbers and personal data', () => {
  test('says in the mode everything that the import writes the file’s personal data as it holds it, offers to keep the emails and phones, off, axe at 0', async ({
    page,
  }) => {
    const bridge = await openCsvExecute(page, 'everything');

    // Both columns found their field in the describe the extension sends.
    const [checked] = await sentPayloads(page, 'seed:csv:validate');
    expect(
      (checked.columnMappings as Array<{ sfFieldApiName: string }>).map((m) => m.sfFieldApiName),
    ).toEqual(['LastName', 'Email']);
    await expect(page.getByTestId('csv-copied-as-held')).toHaveText(
      'Anonymize everything is set, and CSV Upload does not anonymize: it writes the personal ' +
        'data as the file holds it. To anonymize it, mask the target afterwards in DataOps with ' +
        'Recognized personal fields (automatic).',
    );
    await expect(page.getByTestId('csv-keep-contact-points')).not.toBeChecked();
    const results = await checkAccessibility(page);
    expect(results.violations.length, formatViolations(results.violations)).toBe(0);

    await page.getByTestId('csv-keep-contact-points').check();
    await expect(page.getByTestId('csv-keep-contact-points-warning')).toBeVisible();
    await page.getByTestId('execute-button').click();
    const run = await bridge.waitForMessage('seed:csv:execute', { timeout: 10_000 });
    expect((run.payload as Record<string, unknown>).keepContactPoints).toBe(true);
    await sendExtensionMessage(page, {
      type: 'seed:csv:execute:response',
      id: 'resp-csv-kept',
      correlationId: String(run.id),
      payload: {
        insertedCount: 2,
        failedCount: 0,
        errors: [],
        contactPoints: { neutralized: false, fields: [], values: 0 },
      },
    });
    await expect(page.getByTestId('forge-results-contact-points-kept')).toBeVisible({
      timeout: 10_000,
    });
  });

  test('says nothing of it in the mode standard, and sends the emails to be neutralized', async ({
    page,
  }) => {
    const bridge = await openCsvExecute(page, 'standard');

    await expect(page.getByTestId('csv-copied-as-held')).toHaveCount(0);
    await page.getByTestId('execute-button').click();
    const run = await bridge.waitForMessage('seed:csv:execute', { timeout: 10_000 });
    expect(run.payload as Record<string, unknown>).not.toHaveProperty('keepContactPoints');
  });
});
