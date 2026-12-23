#!/usr/bin/env node
/**
 * Copy the webview's catalogues into its build, one line each.
 *
 * The extension reads them from the VSIX and serves them over the bridge
 * (`I18nHandler`): the indentation they are edited with was 45 kB of the
 * package, which nothing read.
 *
 * Usage: `node ../../scripts/copy-locales.mjs`, the last step of the webview's
 * `build`. The two optional arguments let the test drive it over a folder.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webview = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'webview');
const from = process.argv[2] ?? join(webview, 'src', 'i18n', 'locales');
const to = process.argv[3] ?? join(webview, 'dist', 'locales');

mkdirSync(to, { recursive: true });
for (const file of readdirSync(from)) {
  writeFileSync(join(to, file), JSON.stringify(JSON.parse(readFileSync(join(from, file), 'utf8'))));
}
