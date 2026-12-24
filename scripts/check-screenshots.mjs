#!/usr/bin/env node
/**
 * Fail the release when the shipped screenshots are older than the code that
 * produces them.
 *
 * `packages/webview/e2e/screenshots.spec.ts:17` has told readers since v1.16.0
 * that this file "fails the release if what ships no longer matches what this
 * file produces", and the v1.16.0 changelog repeated the promise. The file did
 * not exist. That is the sharpest instance of the pattern this repo keeps
 * hitting: the gate is written down, described as blocking, and never built —
 * so nothing was watching when `forge-flow.gif`, the first image on the
 * Marketplace listing, went on showing a navigation sidebar deleted in 1.8.0 and
 * a status bar reading "SandForge v0.0.0-e2e".
 *
 * Byte-comparing against a fresh Playwright run would need browsers and a
 * display, which a release check cannot assume. Staleness is the property that
 * actually matters and git already records it: if the generator changed after
 * an image was last written, that image was produced by a generator that no
 * longer exists.
 *
 *   node scripts/check-screenshots.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GENERATOR = 'packages/webview/e2e/screenshots.spec.ts';
const SHOTS_DIR = 'assets/screenshots';

/**
 * The still of the video, the one image a README shows that the generator does
 * not write: the program that films the video does. It is filmed by hand and
 * leaves no stamp, so what is held here is that the still is in its place and
 * that this program says it writes it, not that the two are of the same day.
 */
const VIDEO_STILL = 'assets/demo-video.png';
const VIDEO_GENERATOR = 'packages/webview/e2e/demo-video.spec.ts';

/** Where the generator records which version of itself produced the images. */
const STAMP = join(SHOTS_DIR, '.generated-from');

/**
 * Hash of the generator's source, ignoring what a formatter may change.
 *
 * Must stay byte-compatible with `generatorFingerprint()` in the spec — the
 * two halves of one contract.
 */
function generatorFingerprint() {
  const source = readFileSync(join(ROOT, GENERATOR), 'utf-8')
    .replace(/'/g, '"')
    .replace(/,(\s*[)\]}])/g, '$1')
    .replace(/\s+/g, '');
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}

/** The images the two READMEs actually render, as repo-relative paths. */
function referencedShots() {
  const found = new Set();
  for (const readme of ['README.md', 'packages/extension/README.md']) {
    const path = join(ROOT, readme);
    if (!existsSync(path)) continue;
    const markdown = readFileSync(path, 'utf-8');
    for (const [, url] of markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)) {
      if (url === VIDEO_STILL || url.endsWith(`/${VIDEO_STILL}`)) {
        found.add(VIDEO_STILL);
        continue;
      }
      const name = url.split('/').pop();
      if (name && /\.(png|gif|jpe?g|webp)$/i.test(name)) found.add(`${SHOTS_DIR}/${name}`);
    }
  }
  return [...found].sort();
}

/**
 * The images the generator writes, as repo-relative paths: a still by the
 * name its `shoot` call gives it, an animation by the file it writes into the
 * screenshots folder.
 *
 * The stamp says which generator ran last; it says nothing of an image the
 * generator never drew. A GIF put in the folder by hand, and shown by a
 * README, would pass every other check here, and go on showing a screen the
 * product has dropped, as the hand-made `forge-flow.gif` did for months.
 */
function generatedShots() {
  const source = readFileSync(join(ROOT, GENERATOR), 'utf-8');
  const stills = [...source.matchAll(/\bshoot\(\s*\w+,\s*'([\w-]+)'/g)].map(([, n]) => `${n}.png`);
  const written = [...source.matchAll(/\bSCREENSHOT_DIR,\s*'([\w-]+\.(?:png|gif))'/g)].map(
    ([, file]) => file,
  );
  return new Set([...stills, ...written].map((file) => `${SHOTS_DIR}/${file}`));
}

const failures = [];
const shots = referencedShots();

if (shots.length === 0) {
  failures.push('no screenshot is referenced by either README — the listing has lost its proof');
}

if (!existsSync(join(ROOT, GENERATOR))) {
  failures.push(`${GENERATOR} is gone; this gate is aimed at nothing`);
}

const generated = generatedShots();
for (const shot of shots) {
  if (shot === VIDEO_STILL) {
    const films = join(ROOT, VIDEO_GENERATOR);
    if (!existsSync(films) || !readFileSync(films, 'utf-8').includes(VIDEO_STILL)) {
      failures.push(
        `${shot} is shown by a README and ${VIDEO_GENERATOR} does not say it writes it: one ` +
          'made by hand is never filmed again from the product',
      );
    }
  } else if (!generated.has(shot)) {
    failures.push(
      `${shot} is shown by a README and is no image ${GENERATOR} writes: one made by hand is ` +
        'never redrawn from the product',
    );
  }
}

const expected = generatorFingerprint();
const recorded = existsSync(join(ROOT, STAMP))
  ? readFileSync(join(ROOT, STAMP), 'utf-8').trim()
  : null;

for (const shot of shots) {
  const abs = join(ROOT, shot);
  if (!existsSync(abs)) {
    failures.push(`${shot} is referenced by a README and is not on disk`);
    continue;
  }
  if (statSync(abs).size === 0) failures.push(`${shot} is a zero-byte file`);
}

if (recorded === null) {
  failures.push(`${STAMP} is missing — no run has recorded which generator produced these images`);
} else if (recorded !== expected) {
  failures.push(
    `${relative('.', GENERATOR)} has changed since the images were produced ` +
      `(recorded ${recorded}, current ${expected})`,
  );
}

if (failures.length > 0) {
  console.error(`Screenshots: ${failures.length} problem(s)\n`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  console.error(
    '\nRegenerate them, then commit the images with the change that moved the generator:\n' +
      '  cd packages/webview && SCREENSHOTS=1 npx playwright test screenshots.spec.ts',
  );
  process.exit(1);
}

const stamped = shots.filter((shot) => shot !== VIDEO_STILL);
console.log(`Screenshots: ${stamped.length} referenced, all present and newer than the generator`);
if (stamped.length < shots.length) console.log(`The still of the video: ${VIDEO_STILL} is there`);
