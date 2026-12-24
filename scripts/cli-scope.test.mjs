/**
 * Gate: the extension's command-line scripts are typechecked and linted.
 *
 * `cli/` and `tools/` live beside `src/`, not inside it, so the extension's
 * tsconfig and its lint of `src/` used to read neither: an undeclared constant or a
 * type error in a script surfaced only when someone ran it against a real org.
 * Widening the scope is one line in three files; so is narrowing it again,
 * which is what this gate refuses. That the rules, typed ones included, apply to
 * both folders is what scripts/oxlint-rules.test.mjs plants its defects for.
 *
 * Run: node --test scripts/cli-scope.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = join(root, 'packages', 'extension');
const extensionPkg = JSON.parse(readFileSync(join(extensionDir, 'package.json'), 'utf8'));

test('the scripts tsconfig includes cli/ and tools/', () => {
  const tsconfig = JSON.parse(readFileSync(join(extensionDir, 'tsconfig.scripts.json'), 'utf8'));
  assert.ok(Array.isArray(tsconfig.include), 'tsconfig.scripts.json has no include list');
  assert.ok(tsconfig.include.includes('cli/**/*.ts'), 'tsconfig.scripts.json misses cli/**/*.ts');
  assert.ok(
    tsconfig.include.includes('tools/**/*.ts'),
    'tsconfig.scripts.json misses tools/**/*.ts',
  );
});

test('the extension typecheck runs the scripts tsconfig', () => {
  assert.match(extensionPkg.scripts.typecheck, /\btsrs -p tsconfig\.scripts\.json/);
  assert.match(extensionPkg.scripts['typecheck:tsc'], /\btsc -p tsconfig\.scripts\.json/);
});

test('the extension lint reads cli/ and tools/', () => {
  const lintArgs = extensionPkg.scripts.lint.split(/\s+/);
  assert.ok(
    lintArgs.includes('cli/'),
    `lint script does not name cli/: ${extensionPkg.scripts.lint}`,
  );
  assert.ok(
    lintArgs.includes('tools/'),
    `lint script does not name tools/: ${extensionPkg.scripts.lint}`,
  );
});
