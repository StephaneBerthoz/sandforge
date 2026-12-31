import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { MockBridge, checkAccessibility, formatViolations, sendExtensionMessage } from './helpers';
import { MOCK_ORGS } from './fixtures';
import { VSCODE_DEFAULT_STYLES } from './fixtures/vscode-default-styles';
import { hostColours, vscodeTheme } from '../src/styles/testing/vscodeThemes';

/**
 * Reports, In this org: what SandForge left in the selected org, as this
 * machine keeps it, the host's answer played as the bridge carries it — a
 * seed of the panel opened on its page, a seed of the command line with the
 * line that takes it back, an environment and the run it applied, a mute's
 * assignments, an Autopilot copy whose ids no store keeps, a store that did
 * not read — then a recount and the export. Each state is scanned with axe
 * under VS Code's default themes and the two they replaced.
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

async function passesAxe(page: Page): Promise<void> {
  const results = await checkAccessibility(page);
  expect(results.violations.length, formatViolations(results.violations)).toBe(0);
}

const RUN_FILE = '/home/someone/.sandforge/seed-runs/sandforge-seed-cli.ndjson';

/** A seed of the panel and one of the command line, as the host's rows say them. */
const SEED_PANEL = {
  kind: 'seed',
  module: 'seed',
  surface: 'panel',
  runId: 'seed-panel',
  startedAt: '2026-12-01T10:00:00.000Z',
  endedAt: '2026-12-01T10:05:00.000Z',
  state: 'ended',
  objects: [{ objectApiName: 'Account', left: 3 }],
  takeBack: { page: 'seed' },
};

const SEED_CLI = {
  ...SEED_PANEL,
  surface: 'cli',
  runId: 'sandforge-seed-cli',
  objects: [{ objectApiName: 'Contact', left: 2 }],
  takeBack: {
    command: { tool: 'seed', words: ['--remove', RUN_FILE, '--target', 'DevSandbox', '--preview'] },
  },
};

/** What the host answers of the org, before and after a recount. */
function inventory(recounted: boolean): Record<string, unknown> {
  const contact = recounted
    ? { objectApiName: 'Contact', left: 2, present: 1, notFound: 1 }
    : { objectApiName: 'Contact', left: 2 };
  return {
    inventory: {
      readAt: recounted ? '2026-12-04T12:01:00.000Z' : '2026-12-04T12:00:00.000Z',
      rows: [
        SEED_PANEL,
        { ...SEED_CLI, objects: [contact] },
        {
          kind: 'environment',
          module: 'env',
          surface: 'env',
          runId: 'qa',
          startedAt: '2026-11-30T09:00:00.000Z',
          endedAt: '2026-11-30T09:10:00.000Z',
          state: 'ended',
          objects: [{ objectApiName: 'Case', left: 4 }],
          resources: [{ name: 'cases', kind: 'seed', status: 'applied' }],
          runs: [
            {
              ...SEED_CLI,
              runId: 'env-qa-cases',
              surface: 'env',
              objects: [{ objectApiName: 'Case', left: 4 }],
              takeBack: {},
            },
          ],
          takeBack: { command: { tool: 'env', words: ['destroy', '--org', 'DevSandbox'] } },
        },
        {
          kind: 'mute',
          module: 'mute',
          runId: 'sandforge-clone-muted',
          startedAt: '2026-12-02T08:00:00.000Z',
          state: 'unfinished',
          objects: [{ objectApiName: 'PermissionSetAssignment', left: 1 }],
          takeBack: { none: 'nextMute' },
        },
      ],
      localCopies: { checkpoints: 1, rewinds: 0, snapshots: 2, backups: 0, environments: 0 },
      notTracked: [
        {
          module: 'autopilot',
          surface: 'cli',
          at: '2026-12-03T15:00:00.000Z',
          objects: [{ objectApiName: 'Account', created: 3 }],
          hint: {
            tool: 'cleanup',
            words: [
              '--target',
              'DevSandbox',
              '--since',
              '2026-12-03',
              '--objects',
              'Account',
              '--dry-run',
            ],
          },
        },
      ],
      unread: [{ store: 'users', folder: '/home/someone/.sandforge/users', reason: 'EACCES' }],
      panelRead: true,
      organizationIdKnown: true,
      ...(recounted
        ? { recount: { requests: 2, maxRequests: 50, at: '2026-12-04T12:01:00.000Z' } }
        : {}),
    },
    markdown: '# What SandForge left in DevSandbox\n',
    recountRequests: 2,
    maxRequests: 50,
  };
}

async function openInThisOrg(page: Page, theme: Theme): Promise<void> {
  const bridge = new MockBridge();
  await bridge.setup(page);
  await paintHostTheme(page, theme);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'reports';
  });
  await page.goto('/');
  await bridge.seedOrgs(MOCK_ORGS);
  await page.getByRole('tab', { name: 'In this org' }).click();
  await answerAll(page, 'reports:inventory', 'reports:inventory:response', inventory(false));
  await expect(page.getByTestId('in-this-org')).toBeVisible({ timeout: 10_000 });
}

for (const theme of THEMES) {
  test.describe(`Reports, In this org (${theme})`, () => {
    test('lists what is left in the selected org with how each run is taken back, recounts on asking, and passes axe', async ({
      page,
    }) => {
      await openInThisOrg(page, theme);
      const [asked] = await outgoing(page, 'reports:inventory');
      expect(asked?.payload).toEqual({ orgId: MOCK_ORGS[0]?.id });

      await expect(page.getByTestId('in-this-org-header')).toContainText(
        'Runs of other machines, CI jobs and teammates are not here.',
      );
      await expect(page.getByTestId('in-this-org-summary')).toContainText(
        'Left in DevSandbox, as this machine keeps it — runs: 4, records: 10.',
      );
      // A run of the panel opens its page; one of the command line shows its line, never runs it.
      await expect(page.getByTestId('in-this-org-row-seed-open')).toHaveText('Open in Seed');
      await expect(page.getByTestId('in-this-org-row-seed-line')).toContainText(
        `npx sandforge seed --remove ${RUN_FILE} --target DevSandbox --preview`,
      );
      await expect(page.getByTestId('in-this-org-kind-environment')).toContainText('env-qa-cases');
      await expect(page.getByTestId('in-this-org-row-mute-none')).toContainText(
        'the next run that mutes this org',
      );
      await expect(page.getByTestId('in-this-org-not-tracked')).toContainText(
        'npx sandforge cleanup --target DevSandbox --since 2026-12-03 --objects Account --dry-run',
      );
      await expect(page.getByTestId('in-this-org-unread')).toContainText(
        '/home/someone/.sandforge/users could not be read: you do not have the right to read it (EACCES).',
      );
      await expect(page.getByTestId('in-this-org-recount')).toHaveText(
        'Recount in the org (about 2 requests)',
      );
      await passesAxe(page);

      await page.getByTestId('in-this-org-recount').click();
      await answerAll(
        page,
        'reports:inventory:recount',
        'reports:inventory:response',
        inventory(true),
      );
      await expect(page.getByTestId('in-this-org-recounted')).toContainText(
        'requests sent: 2, of 50 allowed',
      );
      const [recount] = await outgoing(page, 'reports:inventory:recount');
      expect(recount?.payload).toEqual({ orgId: MOCK_ORGS[0]?.id });
      await passesAxe(page);

      // The export saves the attestation the host wrote, and nothing else is sent.
      await page.getByTestId('in-this-org-export').click();
      await expect.poll(async () => (await outgoing(page, 'file:save')).length).toBe(1);
      const [saved] = await outgoing(page, 'file:save');
      expect(saved?.payload).toMatchObject({
        content: '# What SandForge left in DevSandbox\n',
      });
    });
  });
}
