import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { MockBridge } from './helpers';
import { MOCK_ORGS } from './fixtures';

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
 */

/** A split editor on a laptop: the panel's narrow width. */
const NARROW = { width: 560, height: 800 };

/** The narrowest a tile may be and still read its title on one or two lines. */
const MIN_TILE_WIDTH = 160;

/** The German catalogue, as the extension answers `i18n:locale` with it. */
const DE_BUNDLE = JSON.parse(
  readFileSync(new URL('../src/i18n/locales/de.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

/** Every route the panel router mounts, as `rendered-text.spec.ts` holds them to it. */
const ROUTES: readonly string[] = [
  'home',
  'orgs',
  'forge',
  'frozen',
  'checkpoint',
  'recovery',
  'monitor',
  'compare',
  'dataops',
  'automation',
  'migration',
  'reports',
  'settings',
  'help',
  'seed',
  'sync',
  'autopilot',
  'ai',
];

/**
 * What a route draws last on its first screen, where it is not drawn with the
 * page: Home lays its tiles out once the org list and the health are read.
 */
const READY: Record<string, string> = { home: 'home-kpi-row' };

/** The health Home's row and Monitor's page wait for before they draw. */
const HEALTH = { healthScore: 85, healthReport: null, jobs: [], limits: [], alerts: [] };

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
        const ready = READY[moduleId];
        return ready === undefined || (await page.getByTestId(ready).isVisible());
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
