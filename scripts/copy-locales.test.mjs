import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = join(root, 'packages', 'webview', 'src', 'i18n', 'locales');

const read = (dir, file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));

/** The dotted keys of a catalogue. An empty group counts as one. */
const keysOf = (catalogue, prefix = '') =>
  Object.entries(catalogue).flatMap(([key, value]) =>
    typeof value === 'object' && Object.keys(value).length > 0
      ? keysOf(value, `${prefix}${key}.`)
      : [`${prefix}${key}`],
  );

test('the build carries English whole and the values of the others, on one line each', () => {
  const out = mkdtempSync(join(tmpdir(), 'sandforge-locales-'));
  try {
    execFileSync(process.execPath, [
      '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
      join(root, 'scripts', 'copy-locales.mjs'),
      LOCALES,
      out,
    ]);

    assert.deepEqual(readdirSync(out), readdirSync(LOCALES));
    const english = read(LOCALES, 'en.json');
    // Text for text: the values of the others follow the order of these keys.
    assert.equal(readFileSync(join(out, 'en.json'), 'utf8'), JSON.stringify(english));

    const count = keysOf(english).length;
    for (const file of readdirSync(LOCALES).filter((name) => name !== 'en.json')) {
      assert.equal(readFileSync(join(out, file), 'utf8').includes('\n'), false, file);
      const written = read(out, file);
      assert.deepEqual(Object.keys(written), ['keys', 'values'], file);
      assert.equal(written.values.length, count, file);
      const translated = written.values.filter((value) => value !== null);
      assert.equal(translated.length, keysOf(read(LOCALES, file)).length, file);
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the build stops on a catalogue with a key English does not have', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-locales-'));
  try {
    writeFileSync(join(dir, 'en.json'), JSON.stringify({ nav: { seed: 'Seed' } }));
    writeFileSync(join(dir, 'fr.json'), JSON.stringify({ nav: { seed: 'Seed', forge: 'Forge' } }));

    const run = spawnSync(
      process.execPath,
      [join(root, 'scripts', 'copy-locales.mjs'), dir, join(dir, 'out')],
      { encoding: 'utf8' },
    );

    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /fr\.json: .*a key English does not have/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
