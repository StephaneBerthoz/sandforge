import { test, expect, type Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations } from './helpers';
import { themeContrastShortfalls } from './helpers/theme-contrast';
import {
  answerAll,
  answerOnceAsked,
  openModule,
  requestIds,
  sentPayloads,
} from './helpers/refusalStates';
import { sendExtensionMessage } from './mocks/vscode-api';
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';

/**
 * The masking templates of DataOps drawn from the org, and carried in files:
 * what the template picked leaves in the org and a copy that masks it too, a
 * template built from Personal data's inventory or from objects picked on
 * Masking, and a template's file exported and imported. The extension's side
 * is played as the bridge carries it: every answer here is one the host sends.
 */

const SCANNED_THEMES = ['Light 2026', 'Dark 2026', 'Light Modern', 'Dark Modern'] as const;
type ScannedTheme = (typeof SCANNED_THEMES)[number];

/** Templates as the extension lists them: one that ships, with a setting on a rule. */
const TEMPLATES = [
  {
    id: 'tpl-gdpr-standard',
    name: 'GDPR Standard',
    description: 'Standard GDPR compliance.',
    complianceFramework: 'gdpr',
    rules: [
      { fieldPattern: 'Contact.Email', ruleType: 'fake', description: 'Fake email.' },
      {
        fieldPattern: 'Contact.Phone',
        ruleType: 'mask',
        description: 'Keep the last four.',
        config: { maskKeepLast: 4 },
      },
    ],
  },
];

/** A personal field as the inventory lists it, with the rule proposed for it, or none. */
function field(fieldApiName: string, pattern: string, rule?: Record<string, unknown>) {
  return {
    fieldApiName,
    label: fieldApiName,
    classification: 'PII',
    detectedBy: 'type',
    pattern,
    filled: 4,
    ...(rule ? { suggestedRule: rule } : {}),
  };
}

/** What GDPR Standard leaves on Contact: a mobile phone it can mask, and a formula it cannot. */
function gapsFor(orgId: string) {
  return {
    orgId,
    templateId: 'tpl-gdpr-standard',
    scannedAt: '2026-12-02T10:00:00.000Z',
    sampleSize: 200,
    requests: 2,
    notRead: [],
    proposed: [{ fieldPattern: 'Contact.MobilePhone', ruleType: 'fake' }],
    objects: [
      {
        status: 'scanned',
        objectApiName: 'Contact',
        label: 'Contact',
        sampled: 12,
        personal: 5,
        uncovered: [
          field('MobilePhone', 'phone_type', { ruleType: 'fake' }),
          field('Email_Copy__c', 'email_type'),
        ],
        // Classified GDPR by the org, hidden from the connected user.
        hiddenClassified: [
          {
            fieldApiName: 'Reference__c',
            orgClassification: { complianceGroups: ['GDPR'], classification: 'PII' },
          },
        ],
      },
    ],
  };
}

/** An inventory of Contact: an email and a birthdate a template can mask. */
function inventoryFor(orgId: string) {
  return {
    orgId,
    scannedAt: '2026-12-02T10:00:00.000Z',
    sampleSize: 200,
    objects: [
      {
        status: 'scanned',
        objectApiName: 'Contact',
        label: 'Contact',
        sampled: 12,
        nameField: null,
        fields: [
          field('Email', 'email_type', { ruleType: 'fake' }),
          field('Birthdate', 'birthdate', { ruleType: 'nullify' }),
          field('Email_Copy__c', 'email_type'),
        ],
      },
    ],
  };
}

/** DataOps opened on Masking, the templates listed and GDPR Standard picked. */
async function openMasking(page: Page): Promise<void> {
  await openModule(new MockBridge(), page, 'dataops');
  await answerOnceAsked(page, 'backup:list', 'backup:list:result', { backups: [] });
  await answerOnceAsked(
    page,
    'dataops:anonymization-templates',
    'dataops:anonymization-templates:response',
    { templates: TEMPLATES },
  );
  await page.getByTestId('template-select').selectOption('tpl-gdpr-standard');
  await expect(page.getByTestId('template-detail')).toBeVisible();
}

/** Answer the org's object list a picker asks for. */
async function answerObjects(page: Page): Promise<void> {
  await answerOnceAsked(page, 'seed:describe-global', 'seed:describe-global:response', {
    objects: [
      { apiName: 'Contact', label: 'Contact' },
      { apiName: 'Lead', label: 'Lead' },
    ],
  });
}

/** The org the last request of `type` named. */
async function orgOf(page: Page, type: string): Promise<string> {
  const sent = await sentPayloads(page, type);
  return String(sent.at(-1)?.orgId);
}

/** Ask what GDPR Standard leaves, and answer it. */
async function readGaps(page: Page): Promise<void> {
  await page.getByTestId('template-gaps-btn').click();
  await expect.poll(() => requestIds(page, 'dataops:anonymize:gaps')).not.toEqual([]);
  await answerAll(
    page,
    'dataops:anonymize:gaps',
    'dataops:anonymize:gaps:response',
    gapsFor(await orgOf(page, 'dataops:anonymize:gaps')),
  );
  await expect(page.getByTestId('template-gaps-result')).toBeVisible();
}

test.describe('DataOps — what a template leaves, and a copy that masks it', () => {
  test('names the fields the template leaves and opens a copy with a rule for each one a run can write', async ({
    page,
  }) => {
    await openMasking(page);
    await readGaps(page);

    await expect(page.getByTestId('template-gaps-hidden-Contact')).toContainText(
      'Contact: classified by the org, hidden from you: Reference__c (GDPR).',
    );
    await expect(page.getByTestId('template-gaps-Contact')).toHaveText(
      'Contact: no rule for MobilePhone, Email_Copy__c (no rule proposed: a run cannot write it).',
    );
    await page.getByTestId('template-gaps-copy').click();

    await expect(page.getByTestId('template-editor')).toBeVisible();
    await expect(page.getByTestId('template-rule-field-2')).toHaveValue('Contact.MobilePhone');
    await expect(page.getByTestId('template-draft-unruled')).toContainText('Contact.Email_Copy__c');
    // Named, and given no rule, which could not mask it while it is hidden.
    await expect(page.getByTestId('template-draft-hidden')).toContainText('Contact.Reference__c');
    await page.getByTestId('template-name-input').fill('GDPR, with the mobile');
    await page.getByTestId('template-save').click();

    await expect
      .poll(() => requestIds(page, 'dataops:anonymization-template:save'))
      .not.toEqual([]);
    const [saved] = await sentPayloads(page, 'dataops:anonymization-template:save');
    expect(saved).toEqual({
      name: 'GDPR, with the mobile',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 4 } },
        { fieldPattern: 'Contact.MobilePhone', ruleType: 'fake' },
      ],
    });
  });

  test('reads what the template leaves as Preview reads its first records, and not with Apply', async ({
    page,
  }) => {
    await openMasking(page);

    await page.getByTestId('preview-btn').click();

    await expect.poll(() => requestIds(page, 'dataops:anonymize:preview')).not.toEqual([]);
    await expect.poll(() => requestIds(page, 'dataops:anonymize:gaps')).not.toEqual([]);
    const [asked] = await sentPayloads(page, 'dataops:anonymize:gaps');
    expect(asked).toMatchObject({ templateId: 'tpl-gdpr-standard' });
  });
});

test.describe('DataOps — a template drawn from the org', () => {
  test('builds a template from Personal data’s inventory, opened in Masking’s editor', async ({
    page,
  }) => {
    await openMasking(page);
    await page.getByTestId('page-tab-gdpr').click();
    await answerObjects(page);
    await page.getByTestId('compliance-object-option-Contact').check();
    await page.getByTestId('inventory-run-btn').click();
    await expect.poll(() => requestIds(page, 'dataops:pii-inventory')).not.toEqual([]);
    await answerAll(
      page,
      'dataops:pii-inventory',
      'dataops:pii-inventory:response',
      inventoryFor(await orgOf(page, 'dataops:pii-inventory')),
    );

    await page.getByTestId('inventory-build-template').click();

    await expect(page.getByTestId('template-editor')).toBeVisible();
    await expect(page.getByTestId('template-rule-field-0')).toHaveValue('Contact.Email');
    await expect(page.getByTestId('template-rule-method-1')).toHaveValue('nullify');
    await expect(page.getByTestId('template-draft-notes')).toContainText(
      'One rule per personal field the inventory found on Contact',
    );
    // Nothing is saved before the editor's Save.
    expect(await requestIds(page, 'dataops:anonymization-template:save')).toEqual([]);
  });

  test('draws a template from objects picked on Masking', async ({ page }) => {
    await openMasking(page);
    await page.getByTestId('template-from-org-btn').click();
    await answerObjects(page);
    await page.getByTestId('template-from-org-object-option-Contact').check();
    await page.getByTestId('template-from-org-run').click();
    await expect.poll(() => requestIds(page, 'dataops:pii-inventory')).not.toEqual([]);
    const [asked] = await sentPayloads(page, 'dataops:pii-inventory');
    expect(asked).toMatchObject({ objects: ['Contact'] });
    await answerAll(
      page,
      'dataops:pii-inventory',
      'dataops:pii-inventory:response',
      inventoryFor(String(asked?.orgId)),
    );

    await expect(page.getByTestId('template-editor')).toBeVisible();
    await expect(page.getByTestId('template-rule-field-1')).toHaveValue('Contact.Birthdate');
  });
});

test.describe('DataOps — a template’s file', () => {
  test('exports the template on screen to a JSON file of its rules, with no salt', async ({
    page,
  }) => {
    await openMasking(page);

    await page.getByTestId('template-export-btn').click();

    await expect.poll(() => requestIds(page, 'file:save')).not.toEqual([]);
    const [saved] = await sentPayloads(page, 'file:save');
    expect(saved?.suggestedName).toBe('gdpr-standard.masking.json');
    const text = String(saved?.content);
    expect(text).not.toMatch(/salt/i);
    expect(JSON.parse(text)).toEqual({
      name: 'GDPR Standard',
      rules: [
        { fieldPattern: 'Contact.Email', ruleType: 'fake' },
        { fieldPattern: 'Contact.Phone', ruleType: 'mask', config: { maskKeepLast: 4 } },
      ],
    });
  });

  test('imports a file, lists and picks the template, and says the name it was given', async ({
    page,
  }) => {
    await openMasking(page);
    const content = JSON.stringify({ name: 'GDPR Standard', rules: [TEMPLATES[0]!.rules[0]] });

    await page.getByTestId('template-import-input').setInputFiles({
      name: 'gdpr-standard.masking.json',
      mimeType: 'application/json',
      buffer: Buffer.from(content),
    });

    await expect
      .poll(() => requestIds(page, 'dataops:anonymization-template:import'))
      .not.toEqual([]);
    const [sent] = await sentPayloads(page, 'dataops:anonymization-template:import');
    expect(sent).toEqual({ fileName: 'gdpr-standard.masking.json', content });
    const imported = {
      id: 'tpl-saved-1',
      name: 'GDPR Standard (2)',
      description: '',
      complianceFramework: 'custom',
      rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }],
      saved: true,
    };
    await answerAll(
      page,
      'dataops:anonymization-template:import',
      'dataops:anonymization-template:import:response',
      { template: imported, renamedFrom: 'GDPR Standard' },
    );
    await expect
      .poll(async () => (await requestIds(page, 'dataops:anonymization-templates')).length)
      .toBeGreaterThan(1);
    await answerAll(
      page,
      'dataops:anonymization-templates',
      'dataops:anonymization-templates:response',
      { templates: [...TEMPLATES, imported] },
    );

    await expect(page.locator('[data-testid^="floating-toast-"]').first()).toContainText(
      'Imported as “GDPR Standard (2)”: another template goes by “GDPR Standard”.',
    );
    await expect(page.getByTestId('template-select')).toHaveValue('tpl-saved-1');
  });

  test('says what the extension refused a file for, rule by rule', async ({ page }) => {
    await openMasking(page);
    await page.getByTestId('template-import-input').setInputFiles({
      name: 'broken.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        '{"name":"Broken","rules":[{"fieldPattern":"Contact.Phone","ruleType":"constant"}]}',
      ),
    });
    await expect
      .poll(() => requestIds(page, 'dataops:anonymization-template:import'))
      .not.toEqual([]);
    const [id] = await requestIds(page, 'dataops:anonymization-template:import');
    await sendExtensionMessage(page, {
      type: 'dataops:error',
      id: `err-${String(id)}`,
      correlationId: id,
      payload: {
        code: 'TEMPLATE_FILE_INVALID',
        retryable: false,
        message:
          'broken.json is not a masking template SandForge can import. Rule 1 (Contact.Phone): ' +
          'A Constant rule needs the value it writes, 1 to 255 characters.',
      },
    });

    await expect(page.getByTestId('template-import-error')).toContainText('Rule 1 (Contact.Phone)');
  });
});

/** Paint the host theme's colours and VS Code's default stylesheet before first paint. */
async function paintHostTheme(page: Page, theme: ScannedTheme): Promise<void> {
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

/** Every axe rule, and the contrast of what is painted inside `within`, held to the bar. */
async function expectReadable(page: Page, theme: ScannedTheme, within: string): Promise<void> {
  const results = await checkAccessibility(page);
  expect(results.violations.length, formatViolations(results.violations)).toBe(0);
  const measured = results.passes
    .filter((rule) => rule.id === 'color-contrast')
    .flatMap((rule) => rule.nodes)
    .map((node) => node.target[0])
    .map((target) => (typeof target === 'string' ? target : target[target.length - 1]));
  const inside = await page.evaluate(
    ({ selectors, container }) =>
      selectors.filter((selector) => document.querySelector(selector)?.closest(container) != null)
        .length,
    { selectors: measured, container: within },
  );
  expect(inside, `axe measured no text inside ${within}`).toBeGreaterThan(0);
  const shortfalls = await themeContrastShortfalls(page, vscodeTheme(theme));
  expect(shortfalls, shortfalls.join('\n')).toEqual([]);
}

for (const theme of SCANNED_THEMES) {
  test.describe(`axe-core WCAG 2.1 AA — ${theme} — DataOps template library`, () => {
    test.describe.configure({ timeout: 60_000 });

    test.beforeEach(async ({ page }) => {
      await paintHostTheme(page, theme);
    });

    test('what a template leaves, then the copy that masks it in the editor', async ({ page }) => {
      await openMasking(page);
      await readGaps(page);
      await expectReadable(page, theme, '[data-testid="template-gaps"]');

      await page.getByTestId('template-gaps-copy').click();
      await expect(page.getByTestId('template-editor')).toBeVisible();
      await expectReadable(page, theme, '[data-testid="template-editor"]');
    });

    test('From this org…, and an import refused', async ({ page }) => {
      await openMasking(page);
      await page.getByTestId('template-from-org-btn').click();
      await answerObjects(page);
      await expect(page.getByTestId('template-from-org-object-option-Contact')).toBeVisible();
      await expectReadable(page, theme, '[data-testid="template-from-org"]');

      await page.getByTestId('template-import-input').setInputFiles({
        name: 'huge.json',
        mimeType: 'application/json',
        buffer: Buffer.alloc(300_000, 32),
      });
      await expect(page.getByTestId('template-import-error')).toBeVisible();
      await expectReadable(page, theme, '[data-testid="template-import-error"]');
    });
  });
}
