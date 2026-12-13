import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { MOCK_ORGS } from './fixtures';
import { everyListLine } from './fixtures/checkpoints';
import { refreshedStatus } from './fixtures/recovery';
import { PANEL_ROUTES, routesTheRouterMounts } from './helpers/panelRoutes';

/**
 * Every page in a panel 560 pixels wide, in German.
 *
 * 560 is an editor split in two on a laptop; German is the language whose
 * words run longest. Under 640 pixels Home's grid has one column, and its
 * hero tile asked for two anyway: the grid grew a second, narrow column, and
 * the tiles that fell in it wrote a word a line, the AI agent's 34 pixels
 * wide. DataOps' tab bar did not wrap, and its fifth tab, "Leeren", sat at
 * 591 to 689 pixels, outside the panel, behind a sideways scroll nobody
 * looks for. Sync's and Autopilot's wizards kept their steps in a column of
 * 192 pixels beside a form left some 320. Nothing measured a page under 800
 * pixels but the launcher.
 *
 * Each route is read on its first screen, orgs connected, as
 * `rendered-text.spec.ts` opens it. Two things are refused: an element that
 * ends past the panel's right edge where nothing of its own clips it, and a
 * tile narrower than 160 pixels.
 *
 * A first screen is measured once it is drawn. With nothing answered but the
 * org list, DataOps, Reports, Checkpoints, Back into service and Frozen were
 * measured as skeletons, their tables and lists not on the page: a list of
 * backups that ran past the panel would have stayed green. Each is answered
 * with what it asks as it opens (`PRIMED`), its lists holding something, and
 * measured once a mark of what it draws is on the page (`READY`). DataOps
 * opens on Masking: its Backup tab, where the backups are listed, is opened
 * and measured on its own. Monitor's panels other than its health and its
 * figures are read as they load.
 */

/** A split editor on a laptop: the panel's narrow width. */
const NARROW = { width: 560, height: 800 };

/** The narrowest a tile may be and still read its title on one or two lines. */
const MIN_TILE_WIDTH = 160;

/** The German catalogue, as the extension answers `i18n:locale` with it. */
const DE_BUNDLE = JSON.parse(
  readFileSync(new URL('../src/i18n/locales/de.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

/** Every route the panel router mounts, held to the router's table below. */
const ROUTES = PANEL_ROUTES;

/**
 * What a route draws last on its first screen, where it is not drawn with the
 * page: Home lays its tiles out once the org list and the health are read,
 * and each primed route draws what its answers hold — DataOps its masking
 * templates, and on its Backup tab the count of the backups it read.
 */
const READY: Record<string, readonly string[]> = {
  home: ['home-kpi-row'],
  monitor: ['kpi-row'],
  dataops: ['anonymize-panel', 'page-tab-badge-backup'],
  reports: ['report-rpt-wide'],
  checkpoint: ['checkpoint-row-ck-expiring'],
  recovery: ['recovery-steps'],
  frozen: ['frozen-load-tab'],
};

/** The health Home's row and Monitor's page wait for before they draw. */
const HEALTH = { healthScore: 85, healthReport: null, jobs: [], limits: [], alerts: [] };

/** One request a first screen sends, and what answers it. */
interface Primed {
  request: string;
  response: string;
  payload: Record<string, unknown>;
}

/** The first org of `MOCK_ORGS`, which each page opens on. */
const ORG_ID = MOCK_ORGS[0]?.id ?? '';

/**
 * What each route asks as it opens, beyond the org list and the health, and
 * the answer that draws it: the shapes the extension sends, as the specs of
 * each page answer them (`dataops.spec.ts`, `reports-in-this-org.spec.ts`,
 * `checkpoint.spec.ts`, `recovery.spec.ts`, `frozen-config-file.spec.ts`).
 * The lists hold long names, as German writes them, where a row could run
 * past the panel.
 */
const PRIMED: Record<string, readonly Primed[]> = {
  dataops: [
    {
      request: 'backup:list',
      response: 'backup:list:result',
      payload: {
        backups: [
          {
            operationId: 'op-backup-1',
            orgId: ORG_ID,
            timestamp: '2026-03-12T14:00:00Z',
            totalRecords: 1500,
            totalSize: 2_100_000,
            status: 'completed',
            objectResults: [
              { objectApiName: 'Account', recordCount: 500 },
              { objectApiName: 'Vertriebsgebietszuordnung__c', recordCount: 1000 },
            ],
          },
        ],
      },
    },
    {
      request: 'dataops:anonymization-templates',
      response: 'dataops:anonymization-templates:response',
      payload: {
        templates: [
          {
            id: 'tpl-gdpr',
            name: 'Datenschutz-Grundverordnung Kundendatenmaskierung',
            description: 'Alle personenbezogenen Felder für die DSGVO anonymisieren',
            complianceFramework: 'gdpr',
            rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash', description: 'Hash.' }],
          },
        ],
      },
    },
    {
      request: 'backup:objects',
      response: 'backup:objects:response',
      payload: { objects: ['Account', 'Vertriebsgebietszuordnung__c'] },
    },
  ],
  reports: [
    {
      request: 'reports:list',
      response: 'reports:list:response',
      payload: {
        reports: [
          {
            id: 'rpt-wide',
            definitionId: 'def-1',
            type: 'seed_execution',
            title: 'Seed-Bericht Vertriebsgebietszuordnungsdatensätze',
            summary: '500 Datensätze',
            sections: [],
            metadata: { module: 'seed', orgId: ORG_ID, recordCount: 500, duration: 4200 },
            generatedAt: '2026-02-20T10:00:00Z',
          },
        ],
        summary: { totalOperations: 1, successRate: 100, avgDuration: 4200, errorRate: 0 },
      },
    },
    {
      request: 'reports:audit',
      response: 'reports:audit:response',
      payload: { entries: [], total: 0, offset: 0 },
    },
    {
      request: 'reports:lineage',
      response: 'reports:lineage:response',
      payload: { lineage: null, runs: [] },
    },
    {
      request: 'reports:inventory',
      response: 'reports:inventory:response',
      payload: {
        inventory: { readAt: '2026-12-04T12:00:00.000Z', rows: [] },
        markdown: '',
        recountRequests: 0,
        maxRequests: 0,
      },
    },
  ],
  checkpoint: [
    {
      request: 'checkpoint:list',
      response: 'checkpoint:list:response',
      payload: { checkpoints: everyListLine() },
    },
  ],
  recovery: [
    {
      request: 'recovery:status',
      response: 'recovery:status:response',
      payload: { status: refreshedStatus() },
    },
  ],
  frozen: [
    {
      request: 'frozen:status',
      response: 'frozen:status:response',
      payload: {
        status: {
          configured: true,
          sasDir: '/home/qa/.sandforge-sas',
          datasetDir: '/home/qa/.sandforge-sas/dataset',
          salt: { present: true, fingerprint: 'abc123def456' },
          mockDetectionConfigured: true,
          selection: null,
          manifest: {
            version: '1.3.0',
            status: 'frozen',
            frozenAt: '2026-12-01T09:00:00.000Z',
            source: { orgId: ORG_ID, decisionDate: '2026-12-01T08:00:00.000Z' },
            saltFingerprint: 'abc123def456',
            rulesVersion: '1.0.0',
            volumetry: {
              budgetMax: 100,
              measured: { Vertriebsgebietszuordnung__c: 2 },
              measuredAt: '2026-12-01',
            },
            controls: {
              nonReidentification: {
                passed: true,
                checks: [],
                author: 'qa',
                checkedAt: '2026-12-01',
              },
              dryRunLoad: null,
              author: 'qa',
              date: '2026-12-01',
            },
          },
          lastLoad: null,
          lastLoads: [],
          lastVerifies: [],
          loadRecords: [],
        },
      },
    },
  ],
};

/**
 * Answer every request of `type` not answered yet. A page may ask more than
 * once as it mounts (Home asks for the org list beside the panel's own), and
 * a request left unanswered leaves its part a skeleton.
 */
async function answerAll(
  bridge: MockBridge,
  type: string,
  responseType: string,
  payload: Record<string, unknown>,
  answered: Set<string>,
): Promise<void> {
  for (const request of await bridge.getMessages(type)) {
    const id = request.id as string;
    if (answered.has(id)) continue;
    answered.add(id);
    await bridge.respond(responseType, payload, id);
  }
}

/** Boot one module panel in German at `viewport` (560 pixels unless said), orgs connected, its page loaded. */
async function openPanel(page: Page, moduleId: string, viewport = NARROW): Promise<void> {
  // Still: a step or a page that slides in is measured where it lands.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize(viewport);
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript((id) => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = id;
  }, moduleId);
  await page.goto('/');
  await bridge.respondToNext(
    'i18n:locale',
    'i18n:locale:response',
    { lng: 'de', bundle: DE_BUNDLE },
    { timeout: 10_000 },
  );
  await bridge.seedOrgs(MOCK_ORGS);
  await expect(page.getByTestId('panel-loading')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('error-boundary')).toHaveCount(0);

  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        await answerAll(bridge, 'org:list', 'org:list:response', { orgs: MOCK_ORGS }, answered);
        await answerAll(bridge, 'monitor:refresh', 'monitor:data', HEALTH, answered);
        for (const primed of PRIMED[moduleId] ?? []) {
          await answerAll(bridge, primed.request, primed.response, primed.payload, answered);
        }
        for (const mark of READY[moduleId] ?? []) {
          if (!(await page.getByTestId(mark).isVisible())) return false;
        }
        return true;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
}

/** An element past the panel's right edge: what it is, and where it runs. */
interface Spill {
  element: string;
  left: number;
  right: number;
}

/**
 * The elements that end past the panel's right edge, the outermost of each
 * run.
 *
 * An element inside a box of its own that clips or scrolls sideways (a table
 * in its scroller, a name cut with an ellipsis) is that box's to hold: the box
 * is measured, not what it hides. The panel's main area and what holds it are
 * not such boxes: what spills inside them spills off the panel, and is
 * reached only by scrolling the whole page sideways.
 */
async function spills(page: Page): Promise<Spill[]> {
  return page.evaluate(() => {
    const edge = document.documentElement.clientWidth;
    const main = document.querySelector('main#main-content') ?? document.body;
    const pageBoxes = new Set<Element>();
    for (let box: Element | null = main; box; box = box.parentElement) pageBoxes.add(box);

    const clippedByItsOwn = (element: Element): boolean => {
      for (let box = element.parentElement; box && !pageBoxes.has(box); box = box.parentElement) {
        if (getComputedStyle(box).overflowX !== 'visible') return true;
      }
      return false;
    };
    const past = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return false;
      if (getComputedStyle(element).visibility === 'hidden') return false;
      return box.right > edge + 1 && !clippedByItsOwn(element);
    };
    const name = (element: Element): string => {
      const testId = element.getAttribute('data-testid');
      if (testId) return `[data-testid="${testId}"]`;
      const text = (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
      return `<${element.tagName.toLowerCase()}> ${text}`;
    };

    const found: Spill[] = [];
    for (const element of main.querySelectorAll('*')) {
      if (!past(element)) continue;
      // The outermost of a run: a child of an element already past says nothing more.
      if (element.parentElement && past(element.parentElement)) continue;
      const box = element.getBoundingClientRect();
      found.push({
        element: name(element),
        left: Math.round(box.left),
        right: Math.round(box.right),
      });
    }
    return found;
  });
}

/** The width of every tile on the page, rounded to the pixel. */
async function tileWidths(page: Page): Promise<number[]> {
  return page.getByTestId('bento-tile').evaluateAll((tiles) =>
    tiles
      .map((tile) => tile.getBoundingClientRect().width)
      .filter((width) => width > 0)
      .map((width) => Math.round(width)),
  );
}

test.describe('every page in a 560-pixel panel, in German', () => {
  test.use({ locale: 'de-DE' });

  test('the route table is the router’s, every route measured', () => {
    // A route added to the router alone would be opened by no test here.
    const mounted = routesTheRouterMounts();
    expect(mounted, 'panelComponents is not where this expects it').not.toBeNull();
    expect(mounted).toEqual([...ROUTES].sort());
  });

  for (const id of ROUTES) {
    test(`${id} keeps everything inside the panel, no tile under ${MIN_TILE_WIDTH} pixels`, async ({
      page,
    }) => {
      await openPanel(page, id);

      // Polled: a page settles after its chunk and its catalogue sections load.
      await expect.poll(() => spills(page), { timeout: 5_000 }).toEqual([]);
      const narrowest = Math.min(...(await tileWidths(page)));
      expect(narrowest).toBeGreaterThanOrEqual(MIN_TILE_WIDTH);
    });
  }
});

test.describe('a tab past the first screen, in a 560-pixel panel, in German', () => {
  test.use({ locale: 'de-DE' });

  test('DataOps keeps its Backup tab inside the panel, its backups listed', async ({ page }) => {
    // The first screen is Masking: the list of backups, its object names the
    // widest of the page, is drawn only once Backup is opened.
    await openPanel(page, 'dataops');
    await page.getByTestId('page-tab-backup').click();
    await expect(page.getByTestId('backup-op-backup-1')).toBeVisible();
    await expect(page.getByTestId('backup-objects-op-backup-1')).toContainText(
      'Vertriebsgebietszuordnung__c',
    );

    await expect.poll(() => spills(page), { timeout: 5_000 }).toEqual([]);
  });
});

/** Where a wizard's steps stand against the step it shows. */
async function ladderLayout(page: Page, prefix: string) {
  const box = async (id: string) => {
    const found = await page.getByTestId(`${prefix}-${id}`).boundingBox();
    if (!found) throw new Error(`${prefix}-${id} has no box`);
    return found;
  };
  const wizard = await box('wizard');
  const steps = await box('step-indicator');
  const step = await box('step-content');
  return {
    above: steps.y + steps.height <= step.y,
    beside: steps.x + steps.width <= step.x,
    stepsWidth: Math.round(steps.width),
    stepWidth: Math.round(step.width),
    wizardWidth: Math.round(wizard.width),
  };
}

/*
 * Sync's wizard and Autopilot's (Seed's, which Autopilot draws) hold their
 * steps in a column of 192 pixels at the left of the step. In a 560-pixel
 * panel the column left their forms some 320 pixels; under 640 the steps go
 * in a row above the step, which takes the wizard's whole width.
 */
test.describe("a wizard's steps, in German", () => {
  test.use({ locale: 'de-DE' });

  for (const [moduleId, prefix] of [
    ['sync', 'sync'],
    ['autopilot', 'seed'],
  ] as const) {
    test(`on ${moduleId}, stand above the step in a 560-pixel panel, the step as wide as the wizard`, async ({
      page,
    }) => {
      await openPanel(page, moduleId);
      await expect(page.getByTestId(`${prefix}-step-content`)).toBeVisible();

      const layout = await ladderLayout(page, prefix);

      expect(layout.above).toBe(true);
      expect(layout.stepWidth).toBe(layout.wizardWidth);
    });

    test(`on ${moduleId}, stay in their column beside the step in an 800-pixel panel`, async ({
      page,
    }) => {
      await openPanel(page, moduleId, { width: 800, height: 800 });
      await expect(page.getByTestId(`${prefix}-step-content`)).toBeVisible();

      const layout = await ladderLayout(page, prefix);

      expect(layout.beside).toBe(true);
      expect(layout.stepsWidth).toBe(192);
    });
  }
});
