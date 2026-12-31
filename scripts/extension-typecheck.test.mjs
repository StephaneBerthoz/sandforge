/**
 * Gate: each file under the extension's `src/` is typechecked, and by the
 * tsconfig that says what it is.
 *
 * `tsc -p packages/extension/tsconfig.json`, the plain command an editor or a
 * newcomer runs, refused the tree: the tsconfig of what ships took in the
 * doubles under `src/test/` too, one of which imports fast-check, an ES module
 * only the tests' own settings let a CommonJS file require. Nothing else ran
 * that command, so nothing said so.
 *
 * Run: node --test scripts/extension-typecheck.test.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = join(root, 'packages', 'extension');

/** A path under the extension, with forward slashes on every platform. */
const fromExtension = (file) => relative(extensionDir, file).replace(/\\/g, '/');

/** The files a tsconfig of the extension takes in, `extends` followed and globs expanded. */
function filesOf(name) {
  const file = join(extensionDir, name);
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  assert.ok(!error, `cannot read packages/extension/${name}`);
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, extensionDir, undefined, file);
  assert.deepEqual(parsed.errors, [], `packages/extension/${name} does not parse`);
  return new Set(parsed.fileNames.map(fromExtension));
}

const sources = readdirSync(join(extensionDir, 'src'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  .map((entry) => fromExtension(join(entry.parentPath, entry.name)));

const isSmoke = (file) => file.startsWith('src/test/smoke/');
/** A test, or what only tests load. */
const isOfTests = (file) => file.endsWith('.test.ts') || file.startsWith('src/test/');

test('the plain tsconfig takes in what ships, and nothing only tests load', () => {
  // Positive control: both kinds are there to tell apart.
  assert.ok(sources.some((file) => file.startsWith('src/test/') && !file.endsWith('.test.ts')));
  assert.deepEqual(
    [...filesOf('tsconfig.json')].toSorted(),
    sources.filter((file) => !isOfTests(file)).toSorted(),
  );
});

test('nothing that ships imports what only tests load', () => {
  const loading = sources.filter(
    (file) =>
      !isOfTests(file) &&
      ts
        .preProcessFile(readFileSync(join(extensionDir, file), 'utf8'))
        .importedFiles.some(({ fileName }) => /(^|\/)test\//.test(fileName)),
  );
  assert.deepEqual(loading, []);
});

test('the tests’ tsconfig takes in every source but the smoke suite, which has its own', () => {
  const taken = filesOf('tsconfig.test.json');
  assert.deepEqual(
    sources.filter((file) => !isSmoke(file) && !taken.has(file)),
    [],
  );
  const smoke = filesOf('tsconfig.smoke.json');
  assert.deepEqual(
    sources.filter((file) => isSmoke(file) && !smoke.has(file)),
    [],
  );
});

test('the extension typecheck runs the plain tsconfig with the others', () => {
  const { scripts } = JSON.parse(readFileSync(join(extensionDir, 'package.json'), 'utf8'));
  for (const [script, checker] of [
    ['typecheck', 'tsrs'],
    ['typecheck:tsc', 'tsc'],
  ]) {
    for (const name of ['tsconfig.json', 'tsconfig.test.json', 'tsconfig.smoke.json']) {
      assert.ok(scripts[script].includes(`${checker} -p ${name}`), `${script} skips ${name}`);
    }
  }
});
