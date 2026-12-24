/**
 * Tests for check-screenshots.mjs, run as the release check and `pnpm validate`
 * run it: the script itself, over a repository of its own, with a generator
 * that writes what each case needs.
 *
 * The listing opens on an animation, and the gate held the animation to the
 * generator by a stamp alone: a GIF put in the folder by hand, and shown by a
 * README, passed it, as `forge-flow.gif` once did for months while it showed
 * a screen the product had dropped.
 *
 * Run: node --test scripts/check-screenshots.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'check-screenshots-'));
after(() => rmSync(work, { recursive: true, force: true }));

/** A generator that writes a still, `seed`, and an animation, `seed-flow.gif`. */
const GENERATOR = `
test('seed', async ({ page }) => {
  await shoot(page, 'seed');
});
test('seed-flow', async ({ page }) => {
  writeFileSync(path.resolve(SCREENSHOT_DIR, 'seed-flow.gif'), encodeGif(frames));
});
`;

/** The still of the video, and the program that films it, which says where the still goes. */
const STILL = 'assets/demo-video.png';
const VIDEO_SPEC = `// The English still is also the first picture of the README, \`${STILL}\`.\n`;

let runs = 0;

/** Run the gate as the release runs it, from the root of the repository given. */
function gate(root) {
  return spawnSync(process.execPath, [join(root, 'scripts', 'check-screenshots.mjs')], {
    cwd: root,
    encoding: 'utf8',
  });
}

/**
 * A repository whose READMEs show `shown`, whose screenshots folder holds
 * `onDisk`, and whose stamp is the one the generator as written would leave:
 * the script's own fingerprint, read from what it says of a wrong stamp. With
 * `video`, the READMEs show the video's still too, `video.onDisk` puts it
 * there, and `video.spec` is the program that films it.
 */
function repository({ shown, onDisk, generator = GENERATOR, video }) {
  runs += 1;
  const root = join(work, `repo-${runs}`);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'packages', 'extension'), { recursive: true });
  mkdirSync(join(root, 'packages', 'webview', 'e2e'), { recursive: true });
  mkdirSync(join(root, 'assets', 'screenshots'), { recursive: true });
  copyFileSync(
    join(scriptsDir, 'check-screenshots.mjs'),
    join(root, 'scripts', 'check-screenshots.mjs'),
  );
  const readme = shown.map((file) => `![shot](assets/screenshots/${file})`).join('\n\n');
  // The listing's README names an image by its whole address.
  const [still, address] = video
    ? ['', 'https://raw.example.com/sandforge/master/'].map((at) => `![video](${at}${STILL})\n\n`)
    : ['', ''];
  writeFileSync(join(root, 'README.md'), `${still}${readme}\n`);
  writeFileSync(join(root, 'packages', 'extension', 'README.md'), `${address}${readme}\n`);
  if (video?.onDisk) writeFileSync(join(root, STILL), 'image');
  if (video?.spec) {
    writeFileSync(join(root, 'packages', 'webview', 'e2e', 'demo-video.spec.ts'), video.spec);
  }
  writeFileSync(join(root, 'packages', 'webview', 'e2e', 'screenshots.spec.ts'), generator);
  for (const file of onDisk) writeFileSync(join(root, 'assets', 'screenshots', file), 'image');
  const stamp = join(root, 'assets', 'screenshots', '.generated-from');
  writeFileSync(stamp, 'none\n');
  const current = /current ([0-9a-f]{16})\)/.exec(gate(root).stderr)?.[1];
  assert.ok(current, 'the gate no longer names the current fingerprint: re-read this test');
  writeFileSync(stamp, `${current}\n`);
  return root;
}

test('passes images the generator writes, present, the stamp its own', () => {
  const run = gate(
    repository({ shown: ['seed-flow.gif', 'seed.png'], onDisk: ['seed-flow.gif', 'seed.png'] }),
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Screenshots: 2 referenced, all present and newer than the generator/);
});

test('fails an image a README shows that the generator never writes', () => {
  const run = gate(
    repository({ shown: ['seed-flow.gif', 'demo.gif'], onDisk: ['seed-flow.gif', 'demo.gif'] }),
  );
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /assets\/screenshots\/demo\.gif is shown by a README and is no image packages\/webview\/e2e\/screenshots\.spec\.ts writes/,
  );
  // The one the generator does write is not named.
  assert.doesNotMatch(run.stderr, /seed-flow\.gif is shown/);
});

test('fails an image the generator writes that is not on disk', () => {
  const run = gate(repository({ shown: ['seed-flow.gif'], onDisk: [] }));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /seed-flow\.gif is referenced by a README and is not on disk/);
});

test('fails once the generator has changed since the images were drawn', () => {
  const root = repository({ shown: ['seed.png'], onDisk: ['seed.png'] });
  writeFileSync(
    join(root, 'packages', 'webview', 'e2e', 'screenshots.spec.ts'),
    `${GENERATOR}\ntest('sync', async ({ page }) => {\n  await shoot(page, 'sync');\n});\n`,
  );
  const run = gate(root);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /has changed since the images were produced/);
});

test('passes the still of the video, in its own place, beside the images the generator writes', () => {
  const run = gate(
    repository({
      shown: ['seed.png'],
      onDisk: ['seed.png'],
      video: { onDisk: true, spec: VIDEO_SPEC },
    }),
  );
  assert.equal(run.status, 0, run.stderr);
  // The stamp says nothing of the still: it is not counted among what it holds.
  assert.match(run.stdout, /Screenshots: 1 referenced, all present and newer than the generator/);
  assert.match(run.stdout, /assets\/demo-video\.png is there/);
});

test('fails the still of the video that is not on disk, by the place it is shown from', () => {
  const run = gate(
    repository({
      shown: ['seed.png'],
      onDisk: ['seed.png'],
      video: { onDisk: false, spec: VIDEO_SPEC },
    }),
  );
  assert.equal(run.status, 1);
  assert.match(
    run.stderr,
    /✗ assets\/demo-video\.png is referenced by a README and is not on disk/,
  );
});

test('fails the still of a video no program films any more, or one that no longer names it', () => {
  for (const spec of [undefined, '// films something else\n']) {
    const run = gate(
      repository({ shown: ['seed.png'], onDisk: ['seed.png'], video: { onDisk: true, spec } }),
    );
    assert.equal(run.status, 1);
    assert.match(
      run.stderr,
      /assets\/demo-video\.png is shown by a README and packages\/webview\/e2e\/demo-video\.spec\.ts does not say it writes it/,
    );
  }
});

test('fails an image of the still’s name put among the screenshots', () => {
  const run = gate(
    repository({
      shown: ['seed.png', 'demo-video.png'],
      onDisk: ['seed.png', 'demo-video.png'],
    }),
  );
  assert.equal(run.status, 1);
  assert.match(run.stderr, /assets\/screenshots\/demo-video\.png is shown by a README and is no/);
});
