import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations, sendExtensionMessage } from './helpers';
import {
  askByKeyboard,
  confirmByKeyboard,
  expectOutcomeFocused,
  expectWorkFocused,
} from './helpers/confirmByKeyboard';
import { MOCK_ORGS } from './fixtures';
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';

/**
 * DataOps and field history: what the history keeps of the fields a template
 * masks, said beside the template and where Apply is confirmed; the box that
 * deletes it once written, offered where the user may, the two gestures in
 * Setup where not; and what the run deleted. And the posts of their feed that
 * say the same, deleted by the same box, those people commented on by a second
 * one. The extension's side is played
 * as the bridge carries it, and each state is scanned with axe under VS
 * Code's default themes and the two they replaced.
 */
const THEMES = ['Light 2026', 'Dark 2026', 'Light Modern', 'Dark Modern'] as const;
type Theme = (typeof THEMES)[number];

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

/** Answer every pending request of a type: a development build mounts each query twice. */
async function answerAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await expect
    .poll(async () => (await outgoing(page, requestType)).length, { timeout: 10_000 })
    .toBeGreaterThan(0);
  for (const request of await outgoing(page, requestType)) {
    await sendExtensionMessage(page, {
      type: responseType,
      id: `resp-${String(request.id)}`,
      correlationId: String(request.id),
      payload,
    });
  }
}

/** What the org runs as a masking writes, as the extension answers: nothing. */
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

async function passesAxe(page: Page): Promise<void> {
  const results = await checkAccessibility(page);
  expect(results.violations.length, formatViolations(results.violations)).toBe(0);
}

const TEMPLATES = [
  {
    id: 'tpl-gdpr',
    name: 'GDPR Compliance',
    description: 'Anonymize all PII fields for GDPR compliance',
    complianceFramework: 'gdpr',
    rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: 'A made-up email.' }],
  },
];

/** What the feed of the contacts holds: posts Salesforce made as their name changed. */
const POSTS = {
  objectApiName: 'Contact',
  historyObject: 'ContactFeed',
  feed: true,
  trackedFields: ['FirstName', 'LastName'],
  rows: 80,
  commented: 2,
  deletable: true,
};

/** The coverage of an org whose contacts' history tracks Email, and whose feed holds `posts`. */
function coverage(deletable: boolean, posts: object[] = []): Record<string, unknown> {
  return {
    templateId: 'tpl-gdpr',
    objects: [{ objectApiName: 'Contact', count: 40, backedUp: 0, truncated: false }],
    history: [
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        rows: 12,
        deletable,
      },
      ...posts,
    ],
  };
}

async function openMasking(
  page: Page,
  theme: Theme,
  deletable: boolean,
  posts: object[] = [],
): Promise<void> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await paintHostTheme(page, theme);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'dataops';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await answerAll(page, 'backup:list', 'backup:list:result', { backups: [] });
  await answerAll(
    page,
    'dataops:anonymization-templates',
    'dataops:anonymization-templates:response',
    { templates: TEMPLATES },
  );
  await expect(page.getByTestId('anonymize-panel')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('page-tab-anonymize').click();
  await page.getByTestId('template-select').selectOption('tpl-gdpr');
  await answerAll(
    page,
    'dataops:anonymize:coverage',
    'dataops:anonymize:coverage:response',
    coverage(deletable, posts),
  );
}

for (const theme of THEMES) {
  test.describe(`DataOps field history (${theme})`, () => {
    test('says what the history keeps, deletes it only once its box is ticked, and says what it deleted, each passing axe', async ({
      page,
    }) => {
      await openMasking(page, theme, true);
      await expect(page.getByTestId('anonymize-history-Contact')).toContainText(
        'its field history (ContactHistory) keeps Email',
      );
      await passesAxe(page);

      await askByKeyboard(page, page.getByTestId('apply-btn'));
      await answerAll(page, 'dataops:automation', 'dataops:automation:response', NOTHING_FIRES);
      const box = page.getByTestId('confirm-history-purge');
      await expect(box).not.toBeChecked();
      await expect(box).toHaveAccessibleName(
        'Then delete the field history of what this run masks (cannot be undone)',
      );
      await box.check();
      await passesAxe(page);
      await confirmByKeyboard(page, 'DevSandbox');
      const [run] = await outgoing(page, 'dataops:anonymize');
      expect(run.payload).toMatchObject({ templateId: 'tpl-gdpr', purgeHistory: true });
      await expectWorkFocused(page.getByTestId('anonymize-running'));

      await sendExtensionMessage(page, {
        type: 'dataops:anonymize:response',
        id: 'resp-run',
        correlationId: String(run.id),
        payload: {
          templateId: 'tpl-gdpr',
          status: 'success',
          recordsProcessed: 40,
          recordsFailed: 0,
          recordsNotMasked: 0,
          objects: [],
          message: 'Anonymization completed: 40 records processed.',
          errors: [],
          history: {
            purge: true,
            objects: [
              {
                objectApiName: 'Contact',
                historyObject: 'ContactHistory',
                trackedFields: ['Email'],
                deleted: 52,
                refused: 0,
                left: 0,
              },
            ],
          },
        },
      });
      await expect(page.getByTestId('anonymize-history-result-Contact')).toHaveText(
        'ContactHistory: 52 deleted, 0 refused by the org, 0 left holding a value',
        { timeout: 10_000 },
      );
      await expect(page.getByTestId('anonymize-ended')).toHaveText(
        'The masking of DevSandbox ended. 40 records processed.',
      );
      await expectOutcomeFocused(page.getByTestId('anonymize-ended'));
      await passesAxe(page);
    });

    test('says the posts of the feed, deletes them with the history, those people commented on by a second box, and says what it left, passing axe', async ({
      page,
    }) => {
      await openMasking(page, theme, true, [POSTS]);
      await expect(page.getByTestId('anonymize-history-Contact-feed')).toContainText(
        '80 posts already hold their values for these records. 2 of them have comments of people.',
      );
      await page.getByTestId('apply-btn').click();
      await answerAll(page, 'dataops:automation', 'dataops:automation:response', NOTHING_FIRES);
      const box = page.getByTestId('confirm-history-purge');
      await expect(box).toHaveAccessibleName(
        'Then delete the field history of what this run masks, and the posts of its feed ' +
          '(cannot be undone)',
      );
      await expect(page.getByTestId('confirm-history-purge-commented')).toHaveCount(0);
      await box.check();
      const commented = page.getByTestId('confirm-history-purge-commented');
      await expect(commented).not.toBeChecked();
      await passesAxe(page);
      await page.getByTestId('danger-input').fill('DevSandbox');
      await page.getByTestId('danger-confirm-btn').click();
      const [run] = await outgoing(page, 'dataops:anonymize');
      expect(run.payload).toMatchObject({ purgeHistory: true });
      expect(run.payload).not.toHaveProperty('purgeCommentedPosts');

      await sendExtensionMessage(page, {
        type: 'dataops:anonymize:response',
        id: 'resp-run',
        correlationId: String(run.id),
        payload: {
          ...{ templateId: 'tpl-gdpr', status: 'success', objects: [], errors: [] },
          ...{ recordsProcessed: 40, recordsFailed: 0, recordsNotMasked: 0 },
          message: 'Anonymization completed: 40 records processed.',
          history: {
            purge: true,
            objects: [
              {
                ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
                ...{ trackedFields: ['LastName'], deleted: 78, refused: 0, left: 2, commented: 2 },
              },
            ],
          },
        },
      });
      await expect(page.getByTestId('anonymize-history-result-Contact-feed')).toContainText(
        'ContactFeed: 78 deleted, 0 refused by the org, 2 left holding a value',
        { timeout: 10_000 },
      );
      await passesAxe(page);
    });

    test('offers no box where the user may not delete the lines, and names the two gestures in Setup, passing axe', async ({
      page,
    }) => {
      await openMasking(page, theme, false);
      await page.getByTestId('apply-btn').click();
      await page.getByTestId('danger-input').fill('DevSandbox');
      await answerAll(page, 'dataops:automation', 'dataops:automation:response', NOTHING_FIRES);
      await expect(page.getByTestId('confirm-history-purge')).toHaveCount(0);
      await expect(page.getByTestId('confirm-history-not-deletable')).toContainText(
        'Enable Delete from Field History',
      );
      await passesAxe(page);
    });
  });
}
