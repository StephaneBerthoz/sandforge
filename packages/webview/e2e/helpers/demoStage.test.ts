import { expect, test } from '@playwright/test';

import { DemoStage } from './demoStage';
import { VideoRecorder } from './videoRecorder';

/**
 * The stage the demo video is filmed on, over a few seconds of it: the video
 * is filmed by hand, and a change of the launcher or of the panels' bridge
 * would otherwise be met only then.
 */

const WORDS = { lang: 'en', steps: ['One', 'Two'], simulated: 'Simulated' } as const;

test('films a click on the launcher: a pointer that does not jump, and a panel answered', async ({
  page,
}, testInfo) => {
  const video = new VideoRecorder(testInfo.outputPath('stage.webm'));
  const stage = await DemoStage.open(page, video, WORDS, '<svg></svg>');
  const launcher = await stage.load('sidepanel');
  await launcher.asked('sidebar:requestOrgs');
  await launcher.post('org:list:response', { orgs: [], selectedOrgId: null });

  /** Where the pointer is drawn, a reading a frame. */
  await page.evaluate(() => {
    const pointer = document.getElementById('pointer') as HTMLElement;
    const seen: Array<{ x: number; y: number }> = [];
    (window as unknown as { seen: typeof seen }).seen = seen;
    new MutationObserver(() => {
      const { x, y } = pointer.getBoundingClientRect();
      seen.push({ x, y });
    }).observe(pointer, { attributes: true, attributeFilter: ['style'] });
  });
  const before = video.nowMs;
  const button = launcher.at('sidepanel-first-org-import');
  await stage.click(button);
  const seen = await page.evaluate(
    () => (window as unknown as { seen: Array<{ x: number; y: number }> }).seen,
  );
  const steps = seen.slice(1).map((at, i) => Math.hypot(at.x - seen[i].x, at.y - seen[i].y));
  // Some 700 px of way, in steps an eye follows.
  expect(steps.reduce((sum, step) => sum + step, 0)).toBeGreaterThan(400);
  expect(Math.max(...steps)).toBeLessThan(120);
  const drawn = seen[seen.length - 1];
  const box = await button.boundingBox();
  expect(drawn.x).toBeGreaterThan(box?.x ?? Infinity);
  expect(drawn.x).toBeLessThan((box?.x ?? 0) + (box?.width ?? 0));
  expect(video.nowMs).toBeGreaterThan(before);
  // The click reached the app, which asked the extension for the import.
  await launcher.asked('sidebar:navigate');
});

test('gives the panels the time of the video, and a cut wait with it', async ({
  page,
}, testInfo) => {
  const video = new VideoRecorder(testInfo.outputPath('clock.webm'));
  const stage = await DemoStage.open(page, video, WORDS, '<svg></svg>');
  const launcher = await stage.load('sidepanel');
  const read = (): Promise<number> => launcher.frame.evaluate(() => Date.now());
  const start = await read();
  await stage.roll(400);
  expect((await read()) - start).toBe(400);
  const filmed = video.nowMs;
  stage.cut(8000);
  await stage.tick();
  expect((await read()) - start).toBe(8440);
  expect(video.nowMs - filmed).toBe(40);
});
