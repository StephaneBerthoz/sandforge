#!/usr/bin/env node
/**
 * Copy the webview's catalogues into its build, one line each: English whole,
 * the others as their values in the order of its keys.
 *
 * The extension reads them from the VSIX and serves them over the bridge
 * (`I18nHandler`): the indentation they are edited with was 45 kB of the
 * package, which nothing read, and the keys each file repeated 240 kB.
 *
 * Usage: `node ../../scripts/copy-locales.mjs`, the last step of the webview's
 * `build`. The two optional arguments let the test drive it over a folder. The
 * flag `build` passes hides Node's notice that it read `packedCatalogue.ts`, a
 * file of a package with no `type`, as an ES module.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packCatalogue } from '../packages/extension/src/core/i18n/packedCatalogue.ts';

const webview = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'webview');
const from = process.argv[2] ?? join(webview, 'src', 'i18n', 'locales');
const to = process.argv[3] ?? join(webview, 'dist', 'locales');

const read = (file) => JSON.parse(readFileSync(join(from, file), 'utf8'));
const english = read('en.json');

/** What the build carries of a catalogue: English whole, another language's values. */
function packaged(file) {
  if (file === 'en.json') return english;
  try {
    return packCatalogue(english, read(file));
  } catch (error) {
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
}

mkdirSync(to, { recursive: true });
for (const file of readdirSync(from).filter((name) => name.endsWith('.json'))) {
  writeFileSync(join(to, file), JSON.stringify(packaged(file)));
}
