import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { injectVSCodeApiMock, sendExtensionMessage } from './mocks/vscode-api';
import { MockBridge } from './helpers';
import { DEV_SANDBOX, MOCK_ORGS, QA_SANDBOX } from './fixtures';

/**
 * Layout behaviour across panel widths.
 *
 * The two viewport-fidelity tests boot a real module panel the way the
 * extension does (`__SANDFORGE_MODULE__`), because there has been no in-app
 * navigation sidebar since 1.8.0 — the shell they used to measure is gone.
 * What they measured through it (does the layout survive a resize) is still
 * the webview's main exposure: a VS Code panel is dragged narrower and wider
 * all day long, so these assert the two failure modes a resize produces —
 * content spilling past the right edge, and content stranded in a narrow
 * column when the panel is maximised.
 *
 * Two former tests are gone rather than rewritten: "sidebar and content area
 * coexist" and "sidebar can be collapsed via Ctrl+B" measured the geometry
 * and the keyboard toggle of that deleted sidebar. There is no surviving
 * behaviour to point them at — a single full-width `main` cannot sit to the
 * left of itself, and Ctrl+B toggles nothing the webview owns.
 */

/** Viewport of a full-width VS Code editor panel on a 1080p display. */
const DESKTOP = { width: 1280, height: 720 };

/** Viewport of the same panel maximised on a 1440p/4K display. */
const LARGE_DESKTOP = { width: 1920, height: 1080 };

/**
 * Health payload for the Home KPI row, minimal but internally consistent:
 * one of the two limits is over the 60% warning threshold
 * (`useOrgHealthSummary.LIMIT_WARNING_THRESHOLD`), so the fourth card renders
 * a real figure instead of its loading skeleton.
 */
const MOCK_HEALTH = {
  healthScore: 85,
  limits: [
    { name: 'DailyApiRequests', max: 100_000, remaining: 45_000, usedPercent: 55 },
    { name: 'DataStorageMB', max: 5_120, remaining: 1_024, usedPercent: 80 },
  ],
};

/**
 * Answer *every* pending request of a type, not just the first.
 *
 * React StrictMode mounts effects twice in dev, and `useBridgeQuery` sends one
 * message per hook instance — Home holds its own `org:list` alongside
 * BridgeProvider's. Answering only the last leaves a live query hanging and
 * the page stuck on `home-loading`.
 */
async function respondToAll(
  page: Page,
  requestType: string,
  responseType: string,
  payload: Record<string, unknown>,
  answered: Set<string> = new Set(),
): Promise<void> {
  const ids = await page.evaluate((type) => {
    const msgs = (window as unknown as Record<string, unknown[]>).__SANDFORGE_MESSAGES__ ?? [];
    return msgs
      .map((m) => {
        const e = m as Record<string, unknown>;
        return (e.payload as Record<string, unknown> | undefined) ?? e;
      })
      .filter((m) => m.type === type)
      .map((m) => m.id as string);
  }, requestType);

  for (const correlationId of ids) {
    if (answered.has(correlationId)) continue;
    answered.add(correlationId);
    await sendExtensionMessage(page, {
      type: responseType,
      id: `resp-${correlationId}`,
      correlationId,
      payload,
    });
  }
}

/**
 * Boot the Home panel at `viewport`, orgs connected and health answered.
 *
 * Home is the panel worth measuring: it is the one that reacts to width (a
 * wrapping KPI row over a `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3` bento
 * grid), so a layout regression shows up here first. The viewport is set
 * before `goto` so the first paint is the one under test.
 */
async function openHomeAt(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);

  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'home';
  });
  await page.goto('/');

  await bridge.waitForMessage('org:list', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="home-page"]');

  // Answer the org list, and the health query that selecting an org unblocks
  // for the org health card, until the KPI row shows. Answered once, a request
  // the page sends again goes unanswered and the row stays a skeleton: run
  // after rendered-text.spec.ts, which opens every lazily loaded page, the
  // home page asked for the org list again after the first answer, and the
  // desktop layouts failed on every retry in CI.
  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        await respondToAll(page, 'org:list', 'org:list:response', { orgs: MOCK_ORGS }, answered);
        await respondToAll(page, 'monitor:refresh', 'monitor:data', MOCK_HEALTH, answered);
        // A run on record: the runs of the week show beside the org health.
        await respondToAll(page, 'reports:audit', 'reports:audit:response', ONE_RUN, answered);
        return page.getByTestId('home-kpi-row').locator(':scope > *').count();
      },
      { timeout: 20_000 },
    )
    .toBe(2);
  await page.waitForSelector('[data-testid="forge-hero-card"]');
}

/** The audit trail's answer: one seed of the first org, a minute ago. */
const ONE_RUN = {
  entries: [
    {
      id: 'e-1',
      action: 'seed_execute',
      module: 'seed',
      orgId: 'org-src-1',
      outcome: 'success',
      details: {},
      timestamp: new Date(Date.now() - 60_000).toISOString(),
    },
  ],
  total: 1,
  offset: 0,
  facets: { modules: [], orgs: [] },
};

/** Widths of the scrolling panel and of the content it holds. */
interface OverflowMetrics {
  /** Width the panel offers its content. */
  clientWidth: number;
  /** Width the content actually takes. Larger means a horizontal scrollbar. */
  scrollWidth: number;
  /** Same pair for the document, catching content that escapes the panel. */
  documentClientWidth: number;
  documentScrollWidth: number;
}

/** Measure the panel and the document for horizontal spill. */
async function measureOverflow(page: Page): Promise<OverflowMetrics> {
  return page.evaluate(() => {
    const panel = document.querySelector('[data-testid="panel-app"]') as HTMLElement;
    return {
      clientWidth: panel.clientWidth,
      scrollWidth: panel.scrollWidth,
      documentClientWidth: document.documentElement.clientWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
    };
  });
}

/** Number of tracks the bento grid resolves to at the current width. */
async function bentoColumnCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const grid = document.querySelector('[data-testid="bento-grid"]') as HTMLElement;
    return window.getComputedStyle(grid).gridTemplateColumns.split(/\s+/).filter(Boolean).length;
  });
}

/** Bounding boxes of every direct child of the KPI row. */
async function kpiCardBoxes(page: Page): Promise<Array<{ top: number; right: number }>> {
  return page.evaluate(() => {
    const row = document.querySelector('[data-testid="home-kpi-row"]') as HTMLElement;
    return Array.from(row.children).map((child) => {
      const box = child.getBoundingClientRect();
      return { top: Math.round(box.top), right: box.right };
    });
  });
}

test.describe('Responsive layout', () => {
  test('renders correctly at desktop viewport (1280x720)', async ({ page }) => {
    await openHomeAt(page, DESKTOP);

    await expect(page.getByTestId('home-page')).toBeVisible();
    await expect(page.getByTestId('forge-hero-card')).toBeVisible();

    // Nothing spills past the right edge: no horizontal scrollbar on the
    // panel, and nothing escaping it onto the document.
    const overflow = await measureOverflow(page);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.documentClientWidth);

    // The bento grid is past the lg breakpoint here, so it lays out three
    // columns rather than the stacked mobile form.
    expect(await bentoColumnCount(page)).toBe(3);

    // The runs of the week and the org health fit on one row and stay inside
    // the panel.
    const cards = await kpiCardBoxes(page);
    expect(cards).toHaveLength(2);
    expect(new Set(cards.map((c) => c.top)).size).toBe(1);
    for (const card of cards) {
      expect(card.right).toBeLessThanOrEqual(overflow.clientWidth);
    }

    // Every tile is fully inside the panel — no clipped right-hand column.
    const tiles = page.getByTestId('bento-tile');
    const tileCount = await tiles.count();
    expect(tileCount).toBeGreaterThan(0);
    for (let i = 0; i < tileCount; i++) {
      const box = await tiles.nth(i).boundingBox();
      expect(box).toBeTruthy();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(overflow.clientWidth + 1);
    }
  });

  test('renders correctly at large desktop viewport (1920x1080)', async ({ page }) => {
    await openHomeAt(page, LARGE_DESKTOP);

    await expect(page.getByTestId('home-page')).toBeVisible();
    await expect(page.getByTestId('forge-hero-card')).toBeVisible();

    const overflow = await measureOverflow(page);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.documentClientWidth);

    // Still three columns — the grid caps at lg, it does not keep splitting.
    expect(await bentoColumnCount(page)).toBe(3);

    // The extra 640px are used, not stranded: the panel is full-bleed, so the
    // grid spans the panel minus its p-4 gutters. A layout that capped the
    // content at a centred column would leave a third of a 1920 panel empty.
    const gridBox = await page.getByTestId('bento-grid').boundingBox();
    expect(gridBox).toBeTruthy();
    expect(gridBox!.width).toBeGreaterThan(overflow.clientWidth - 40);

    // The KPI row still reads as one row at this width.
    const cards = await kpiCardBoxes(page);
    expect(cards).toHaveLength(2);
    expect(new Set(cards.map((c) => c.top)).size).toBe(1);
    for (const card of cards) {
      expect(card.right).toBeLessThanOrEqual(overflow.clientWidth);
    }
  });

  test('renders correctly at narrow viewport (800x600)', async ({ page }) => {
    // Between sm and lg: two columns, the hero across both, nothing past the
    // edge. Visibility alone was asserted here, and a span of two taken from
    // lg would have left the hero half the panel at this width unseen.
    // Narrower panels are narrow-panel.spec.ts's.
    await openHomeAt(page, { width: 800, height: 600 });

    const overflow = await measureOverflow(page);
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.documentClientWidth);
    expect(await bentoColumnCount(page)).toBe(2);

    const grid = await page.getByTestId('bento-grid').boundingBox();
    const hero = await page.getByTestId('bento-tile').first().boundingBox();
    expect(grid).toBeTruthy();
    expect(hero).toBeTruthy();
    expect(hero!.width).toBeCloseTo(grid!.width, 0);
    for (const tile of await page.getByTestId('bento-tile').all()) {
      const box = await tile.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(overflow.clientWidth + 1);
    }
  });

  test('app shell fills the entire viewport', async ({ page }) => {
    await injectVSCodeApiMock(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.waitForSelector('[data-testid="panel-app"]');

    const shell = page.getByTestId('panel-app');
    const box = await shell.boundingBox();

    expect(box).toBeTruthy();
    if (box) {
      expect(box.width).toBe(1280);
      expect(box.height).toBe(720);
    }
  });

  test.describe('in German', () => {
    test.use({ locale: 'de-DE' });

    test('the Sync header keeps both org badges inside an 800-pixel panel, each naming its type', async ({
      page,
    }) => {
      // Once each badge named its type in a word ("DEV PRO", "STAGING" where it
      // wrote SBX and STG), the German header ran 43 pixels past the panel's
      // right edge: the badges now go on two lines when both do not fit.
      await page.setViewportSize({ width: 800, height: 700 });
      const bridge = new MockBridge();
      await bridge.setup(page);
      await page.addInitScript(() => {
        (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'sync';
      });
      await page.goto('/');
      const bundle = JSON.parse(
        readFileSync(new URL('../src/i18n/locales/de.json', import.meta.url), 'utf8'),
      ) as { nav: { sync: string } } & Record<string, unknown>;
      await bridge.respondToNext(
        'i18n:locale',
        'i18n:locale:response',
        { lng: 'de', bundle },
        { timeout: 10_000 },
      );
      await bridge.seedOrgs([
        { ...DEV_SANDBOX, sandboxType: 'DeveloperPro' },
        { ...QA_SANDBOX, staging: true },
      ]);
      // The page's heading is the name the launcher gives Sync, in German too.
      await expect(
        page.getByRole('heading', { level: 1, name: bundle.nav.sync, exact: true }),
      ).toBeVisible();
      await page.getByLabel('Quelle', { exact: true }).selectOption(DEV_SANDBOX.id);
      await page.getByLabel('Ziel', { exact: true }).selectOption(QA_SANDBOX.id);

      const types = page.getByTestId('org-ribbon').getByTestId('org-badge-type');
      await expect(types).toHaveText(['DEV PRO', 'STAGING']);
      const overflow = await measureOverflow(page);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
      expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.documentClientWidth);
      for (const side of ['org-ribbon-source', 'org-ribbon-target']) {
        const box = await page.getByTestId(side).boundingBox();
        expect(box!.x + box!.width).toBeLessThanOrEqual(overflow.clientWidth);
      }
    });
  });

  test.describe('in German, Automation', () => {
    test.use({ locale: 'de-DE' });

    test('the step configuration and its type badge stay inside an 800-pixel panel', async ({
      page,
    }) => {
      // The side column was 192 pixels: "Schrittkonfiguration" cannot wrap,
      // and pushed its badge out of the panel.
      await page.setViewportSize({ width: 800, height: 700 });
      const bridge = new MockBridge();
      await bridge.setup(page);
      await page.addInitScript(() => {
        (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'automation';
      });
      await page.goto('/');
      await bridge.respondToNext(
        'i18n:locale',
        'i18n:locale:response',
        {
          lng: 'de',
          bundle: JSON.parse(
            readFileSync(new URL('../src/i18n/locales/de.json', import.meta.url), 'utf8'),
          ) as Record<string, unknown>,
        },
        { timeout: 10_000 },
      );
      await bridge.seedOrgs([DEV_SANDBOX, QA_SANDBOX]);
      await page.getByTestId('palette-precheck').click();
      await page.locator('[data-testid^="canvas-step-"]').first().click();
      const panel = page.getByTestId('step-config-panel');
      await expect(panel).toContainText('Schrittkonfiguration');
      await expect(panel).toBeInViewport();

      // w-72, 18rem: 288 pixels, where it was 192.
      await expect(page.getByTestId('automation-side')).toHaveCSS('width', '288px');
      const side = await page.getByTestId('automation-side').boundingBox();
      const overflow = await measureOverflow(page);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
      expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.documentClientWidth);
      const badge = await panel.getByText('Vorabprüfung', { exact: true }).boundingBox();
      expect(badge!.x + badge!.width).toBeLessThanOrEqual(side!.x + side!.width);
    });
  });

  /*
   * DataOps, Automation and Reports hold their working area — forms, tables,
   * confirmations — in a bento tile, which lifted under the pointer as Home's
   * tiles do: scaled by 1% and raised by 2 pixels, the panel grew some 6
   * pixels on each side and jumped each time the pointer crossed its edge.
   * The lift is a transform, which framer-motion leaves out under reduced
   * motion, so each test asks for motion: Home's tile, which still lifts,
   * shows the measure would see one.
   */
  test.describe('a working area holds still under the pointer', () => {
    /** The tile's box, then its box once the pointer has rested on it. */
    async function boxesAroundHover(page: Page, tile: Locator) {
      await tile.scrollIntoViewIfNeeded();
      const before = await tile.boundingBox();
      await tile.hover({ position: { x: 24, y: 24 } });
      // Long enough for the spring that lifts a tile to have settled.
      await page.waitForTimeout(800);
      const after = await tile.boundingBox();
      if (!before || !after) throw new Error('the tile has no box');
      return { before, after };
    }

    /** Boot a module panel the way the extension does, orgs connected. */
    async function openModule(page: Page, moduleId: string, testId: string): Promise<void> {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.setViewportSize(DESKTOP);
      const bridge = new MockBridge();
      await bridge.setup(page);
      await page.addInitScript((id: string) => {
        (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = id;
      }, moduleId);
      await page.goto('/');
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId(testId).waitFor({ timeout: 10_000 });
    }

    for (const [moduleId, testId] of [
      ['dataops', 'dataops-page'],
      ['automation', 'automation-page'],
      ['reports', 'reports-page'],
    ] as const) {
      test(`on ${moduleId}`, async ({ page }) => {
        await openModule(page, moduleId, testId);
        const tile = page.getByTestId(testId).getByTestId('bento-tile');
        await expect(tile).toHaveCount(1);

        const { before, after } = await boxesAroundHover(page, tile);

        expect(after).toEqual(before);
      });
    }

    test('while a Home tile still lifts', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await openHomeAt(page, DESKTOP);
      const tile = page.getByTestId('bento-tile').first();

      const { before, after } = await boxesAroundHover(page, tile);

      expect(after.width).toBeGreaterThan(before.width);
      expect(after.y).toBeLessThan(before.y);
    });
  });

  test.describe('the lineage graph of a run', () => {
    /** Every kind of node the graph draws, five columns, as Reports asks them of the host. */
    const FIVE_COLUMNS = {
      lineage: {
        operationId: 'op-lineage',
        generatedAt: '2026-09-12T10:00:00.000Z',
        module: 'forge',
        action: 'forge_execute',
        nodes: [
          { id: 'source', type: 'source', label: DEV_SANDBOX.alias, origin: 'org' },
          { id: 'mask', type: 'transform', label: 'Anonymize email' },
          { id: 'active', type: 'filter', label: 'Active only' },
          { id: 'object:Account', type: 'object', label: 'Account', recordCount: 1200 },
          { id: 'target', type: 'destination', label: QA_SANDBOX.alias, origin: 'org' },
        ],
        edges: [
          { sourceId: 'source', targetId: 'mask', recordCount: 1200 },
          { sourceId: 'mask', targetId: 'active', recordCount: 1200 },
          { sourceId: 'active', targetId: 'object:Account', recordCount: 1200 },
          { sourceId: 'object:Account', targetId: 'target', recordCount: 1200 },
        ],
      },
      runs: [
        {
          operationId: 'op-lineage',
          generatedAt: '2026-09-12T10:00:00.000Z',
          module: 'forge',
          action: 'forge_execute',
          target: QA_SANDBOX.alias,
        },
      ],
    };

    /** A run of many objects: one tall column between its two ends. */
    const MANY_OBJECTS = {
      ...FIVE_COLUMNS,
      lineage: {
        ...FIVE_COLUMNS.lineage,
        nodes: [
          { id: 'source', type: 'source', label: DEV_SANDBOX.alias, origin: 'org' },
          ...Array.from({ length: 20 }, (_, index) => ({
            id: `object:${index}`,
            type: 'object',
            label: `Object_${index}__c`,
            recordCount: 10,
          })),
          { id: 'target', type: 'destination', label: QA_SANDBOX.alias, origin: 'org' },
        ],
        edges: Array.from({ length: 20 }, (_, index) => ({
          sourceId: `object:${index}`,
          targetId: 'target',
          recordCount: 10,
        })),
      },
    };

    /** Open Reports on its lineage tab at `viewport`, the host answering `answer`. */
    async function openLineageAt(
      page: Page,
      viewport: { width: number; height: number },
      answer: typeof FIVE_COLUMNS,
    ): Promise<void> {
      await page.setViewportSize(viewport);
      const bridge = new MockBridge();
      await bridge.setup(page);
      await page.addInitScript(() => {
        (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'reports';
      });
      await page.goto('/');
      await bridge.seedOrgs(MOCK_ORGS);
      await page.getByTestId('reports-page').waitFor({ timeout: 10_000 });
      await page.getByRole('tab', { name: 'Data lineage' }).click();
      const answered = new Set<string>();
      await expect
        .poll(
          async () => {
            await respondToAll(
              page,
              'reports:lineage',
              'reports:lineage:response',
              answer,
              answered,
            );
            return page.locator('.react-flow__node').count();
          },
          { timeout: 20_000 },
        )
        .toBe(answer.lineage.nodes.length);
    }

    /**
     * The zoom React Flow draws the graph at, once it holds still: the fit
     * comes a frame or more after the nodes are measured.
     */
    async function settledZoom(page: Page): Promise<number> {
      const zoom = (): Promise<number> =>
        page
          .locator('.react-flow__viewport')
          .evaluate((viewport) => new DOMMatrix(getComputedStyle(viewport).transform).a);
      await expect.poll(zoom, { timeout: 10_000 }).not.toBe(1);
      return zoom();
    }

    test('stays readable in an 800-pixel panel: it scrolls sideways rather than shrink', async ({
      page,
    }) => {
      await openLineageAt(page, { width: 800, height: 600 }, FIVE_COLUMNS);
      // 11-pixel text at 0.9 is the 10 pixels of the page's smallest text.
      expect(await settledZoom(page)).toBeGreaterThanOrEqual(0.9);

      const scroller = page.getByRole('region', { name: 'Data lineage' });
      const { clientWidth, scrollWidth } = await scroller.evaluate((box) => ({
        clientWidth: box.clientWidth,
        scrollWidth: box.scrollWidth,
      }));
      expect(scrollWidth).toBeGreaterThan(clientWidth);
      // What overflows stays in the graph's box: the page does not scroll sideways.
      const { documentClientWidth, documentScrollWidth } = await measureOverflow(page);
      expect(documentScrollWidth).toBeLessThanOrEqual(documentClientWidth);

      // The keyboard reaches the columns past the edge, which no drag can.
      await scroller.focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => scroller.evaluate((box) => box.scrollLeft)).toBeGreaterThan(0);
      for (let press = 0; press < 30; press++) await page.keyboard.press('ArrowRight');
      await expect(page.locator('.react-flow__node').last()).toBeInViewport();
    });

    test('keeps a column of twenty objects readable, its box as tall as it needs', async ({
      page,
    }) => {
      await openLineageAt(page, { width: 800, height: 600 }, MANY_OBJECTS);
      expect(await settledZoom(page)).toBeGreaterThanOrEqual(0.9);
    });

    test('on a wide panel the whole graph is in view, with nothing to scroll', async ({ page }) => {
      await openLineageAt(page, LARGE_DESKTOP, FIVE_COLUMNS);
      await settledZoom(page);

      const scroller = page.getByRole('region', { name: 'Data lineage' });
      const { clientWidth, scrollWidth } = await scroller.evaluate((box) => ({
        clientWidth: box.clientWidth,
        scrollWidth: box.scrollWidth,
      }));
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
      for (const node of await page.locator('.react-flow__node').all()) {
        await expect(node).toBeInViewport({ ratio: 1 });
      }
    });
  });

  test('content area is scrollable when content overflows', async ({ page }) => {
    await injectVSCodeApiMock(page);
    await page.setViewportSize({ width: 1280, height: 400 });
    await page.goto('/');
    await page.waitForSelector('[data-testid="panel-app"]');

    const main = page.locator('main#main-content');
    const overflow = await main.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return style.overflowY;
    });

    expect(overflow).toBe('auto');
  });
});

/** The German catalogue, as the extension answers `i18n:locale` with it. */
const DE_BUNDLE = JSON.parse(
  readFileSync(new URL('../src/i18n/locales/de.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

/**
 * Open the launcher at `viewport`, the two sandboxes of the fixtures
 * registered and none selected: the Forge hero, and Back into service listed.
 */
async function openLauncherAt(
  page: Page,
  viewport: { width: number; height: number },
  german = false,
): Promise<void> {
  await page.setViewportSize(viewport);
  const bridge = new MockBridge();
  await bridge.setup(page);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__SANDFORGE_MODULE__ = 'sidepanel';
  });
  await page.goto('/');
  if (german) {
    await bridge.respondToNext(
      'i18n:locale',
      'i18n:locale:response',
      { lng: 'de', bundle: DE_BUNDLE },
      { timeout: 10_000 },
    );
  }
  await page.getByTestId('sidepanel-root').waitFor({ timeout: 10_000 });
  await bridge.stream([
    { type: 'org:list:response', payload: { orgs: MOCK_ORGS, selectedOrgId: null } },
  ]);
  await expect(page.getByTestId('sidepanel-forge')).toBeVisible();
}

/** How the tools bar lays out: each tool's top, and whether its name is cut or broken. */
async function toolsLayout(page: Page) {
  return page.getByTestId('sidepanel-tools').evaluate((nav) =>
    [...nav.querySelectorAll('button')].map((button) => {
      const label = button.querySelector('span:last-child') as HTMLElement;
      const lineHeight = parseFloat(getComputedStyle(label).lineHeight);
      return {
        name: label.textContent,
        top: Math.round(button.getBoundingClientRect().top),
        lines: Math.round(label.getBoundingClientRect().height / lineHeight),
        cut: label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight,
      };
    }),
  );
}

test.describe('Launcher in the sidebar', () => {
  test('lists its five groups and its tools at 300 pixels, about 890 tall, with no horizontal scroll', async ({
    page,
  }) => {
    // Under the panel's height so the spacer adds nothing: what is measured
    // is the launcher itself. It was 874 pixels with Advanced folded, about
    // 1 040 with it open; the groups list every module in about 800, 34 more
    // with Back into service, and about 56 more with the two rows under Fill
    // an org and Automate: Agentforce's test data, and how an AI agent
    // reaches SandForge, folded.
    await openLauncherAt(page, { width: 300, height: 700 });
    await expect(page.getByTestId('sidepanel-nav-recovery')).toBeVisible();
    await expect(page.getByTestId('sidepanel-agent-toggle')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const root = await page.getByTestId('sidepanel-root').evaluate((el) => ({
      height: el.scrollHeight,
      spill: el.scrollWidth - el.clientWidth,
    }));
    expect(root.spill).toBe(0);
    expect(root.height).toBeLessThanOrEqual(910);
    expect(root.height).toBeGreaterThan(700);
  });

  test('sets its three tools side by side at 300 pixels, each name whole', async ({ page }) => {
    await openLauncherAt(page, { width: 300, height: 900 });
    const tools = await toolsLayout(page);
    expect(new Set(tools.map((tool) => tool.top)).size).toBe(1);
    for (const tool of tools) expect(tool).toEqual({ ...tool, lines: 1, cut: false });
  });
});

test.describe('Launcher in the sidebar, in German', () => {
  test.use({ locale: 'de-DE' });

  for (const width of [300, 215, 170]) {
    test(`keeps "Organisationen" whole at ${width} pixels, the tools bar wrapping rather than breaking it`, async ({
      page,
    }) => {
      await openLauncherAt(page, { width, height: 900 }, true);
      await expect(page.getByTestId('sidepanel-nav-orgs')).toContainText('Organisationen');
      const tools = await toolsLayout(page);
      for (const tool of tools) expect(tool).toEqual({ ...tool, lines: 1, cut: false });
      // Side by side where they fit: the 300 pixels of the default sidebar.
      if (width === 300) expect(new Set(tools.map((tool) => tool.top)).size).toBe(1);
    });
  }
});
