/**
 * Gate: the giant files do not grow.
 *
 * A handful of files hold most of what the extension and its command line do:
 * the Forge executor past twenty thousand lines, the clone script past fifteen
 * thousand before its removal, its sweep and the reading of its command line
 * went to modules of their own, the handlers of Forge, DataOps and Frozen past
 * seven thousand each. Every change to one of them is read against all it
 * holds, and two changes made side by side meet in it. Nothing stopped them
 * growing: the clone script went from 13 174 lines in 1.80.0 to 15 492 in
 * 1.88.0.
 *
 * `giant-files.json` gives each the most lines it may hold. A file over its
 * ceiling fails here: what it would gain goes in a module of its own, which
 * the file calls. A ceiling is lowered when its file shrinks, and raised only
 * with the reason in the commit that raises it.
 *
 * Run: node --test scripts/giant-files-ratchet.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The ceilings, by path from the repository root. */
const CEILINGS = JSON.parse(readFileSync(join(root, 'scripts', 'giant-files.json'), 'utf8')).files;

/**
 * The lines a text holds, as `wc -l` counts a file that ends on a newline: its
 * last line counted whether or not one ends it, and a Windows checkout's
 * `\r\n` one line as `\n` is.
 */
export function linesOf(text) {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** The files of `ceilings` past their ceiling, or not there, each said as a line. */
export function overCeilings(ceilings, read) {
  const over = [];
  for (const [path, ceiling] of Object.entries(ceilings)) {
    const text = read(path);
    if (text === null) {
      over.push(`${path}: not found — remove it from scripts/giant-files.json, or re-point it`);
      continue;
    }
    const lines = linesOf(text);
    if (lines > ceiling)
      over.push(`${path}: ${lines} lines, ${lines - ceiling} past its ${ceiling}`);
  }
  return over;
}

/** A file of the repository, or null when there is none. */
function readFromRoot(path) {
  const file = join(root, ...path.split('/'));
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

test('no giant file holds more lines than its ceiling', () => {
  const over = overCeilings(CEILINGS, readFromRoot);
  assert.deepEqual(
    over,
    [],
    `these files grew past their ceiling in scripts/giant-files.json:\n  ${over.join('\n  ')}\n` +
      'Put what they gain in a module of its own and call it from there.',
  );
});

test('the list holds the files the extension and its command line grew around', () => {
  // Guard the guard: an emptied list, or one read under another key, would
  // make the gate above pass by measuring nothing.
  for (const path of [
    'packages/extension/cli/sandforge-clone.ts',
    'packages/extension/src/modules/forge/ForgeExecutor.ts',
    'packages/extension/src/bridge/handlers/DataOpsHandler.ts',
  ]) {
    assert.ok(Number.isInteger(CEILINGS[path]) && CEILINGS[path] > 0, `${path} has no ceiling`);
  }
});

test('a line past the ceiling fails, as does a file the list names and the tree has not', () => {
  const ceilings = { 'a.ts': 3, 'gone.ts': 10 };
  const files = { 'a.ts': 'one\ntwo\nthree\nfour\n' };
  assert.deepEqual(
    overCeilings(ceilings, (path) => files[path] ?? null),
    [
      'a.ts: 4 lines, 1 past its 3',
      'gone.ts: not found — remove it from scripts/giant-files.json, or re-point it',
    ],
  );
  assert.deepEqual(
    overCeilings({ 'a.ts': 4 }, (path) => files[path] ?? null),
    [],
  );
});

test('a file counts its lines with or without a last newline, and with Windows line ends', () => {
  assert.equal(linesOf(''), 0);
  assert.equal(linesOf('one'), 1);
  assert.equal(linesOf('one\n'), 1);
  assert.equal(linesOf('one\ntwo'), 2);
  assert.equal(linesOf('one\r\ntwo\r\n'), 2);
});
