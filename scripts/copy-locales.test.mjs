import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES = join(root, 'packages', 'webview', 'src', 'i18n', 'locales');

test('the build carries each catalogue whole, on one line', () => {
  const out = mkdtempSync(join(tmpdir(), 'sandforge-locales-'));
  try {
    execFileSync(process.execPath, [join(root, 'scripts', 'copy-locales.mjs'), LOCALES, out]);

    assert.deepEqual(readdirSync(out), readdirSync(LOCALES));
    for (const file of readdirSync(LOCALES)) {
      const written = readFileSync(join(out, file), 'utf8');
      assert.equal(written.includes('\n'), false, file);
      // Text for text: the order of the keys is that of the source too.
      assert.equal(written, JSON.stringify(JSON.parse(readFileSync(join(LOCALES, file), 'utf8'))));
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
