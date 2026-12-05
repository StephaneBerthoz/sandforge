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
 * the file calls. A ceiling is raised only with the reason in the commit that
 * raises it, and lowered at a release to what its file has shrunk to: a
 * change that takes lines out of a file is not made to touch the list. A
 * ceiling may then sit above what its file holds, never above both what the
 * file held when the list was made and what it holds now.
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

/**
 * The files the list was made for, with the lines each held then, the clone
 * script counted after its removal, its sweep and the reading of its command
 * line went to modules of their own. The list names these ten, and no other.
 */
export const LISTED = {
  'packages/extension/cli/sandforge-clone.ts': 8722,
  'packages/extension/cli/sandforge-mcp.ts': 5497,
  'packages/extension/cli/sandforge-sync.ts': 4837,
  'packages/extension/cli/sandforge-seed.ts': 4467,
  'packages/extension/src/modules/forge/ForgeExecutor.ts': 20391,
  'packages/extension/src/bridge/handlers/ForgeHandler.ts': 10350,
  'packages/extension/src/bridge/handlers/DataOpsHandler.ts': 8671,
  'packages/extension/src/bridge/handlers/FrozenDatasetHandler.ts': 7653,
  'packages/extension/src/modules/frozendataset/FrozenDatasetLoader.ts': 7219,
  'packages/extension/src/modules/checkpoint/rewindOrg.ts': 5115,
};

/**
 * What is wrong with the list itself, each said as a line: a file of `listed`
 * it leaves out, one it names besides, and a ceiling that is no whole number
 * above zero, or that stands more than SLACK lines above both the lines its
 * file held when the list was made and those it holds now. A ceiling of
 * 99 999 would let its file grow unseen; the slack lets a lot shrink a file
 * whose ceiling was raised, which no lot may write into the list, without the
 * gate turning red: the ceilings are brought down to the files at a release.
 */
const SLACK = 1000;

export function ceilingFaults(ceilings, listed, read) {
  const faults = [];
  for (const path of Object.keys(listed)) {
    if (!(path in ceilings)) faults.push(`${path}: left out of the list`);
  }
  for (const [path, ceiling] of Object.entries(ceilings)) {
    if (!(path in listed)) {
      faults.push(`${path}: not one of the files the list was made for`);
      continue;
    }
    if (!Number.isInteger(ceiling) || ceiling <= 0) {
      faults.push(`${path}: ${JSON.stringify(ceiling)} is no ceiling`);
      continue;
    }
    const text = read(path);
    const most = Math.max(listed[path], text === null ? 0 : linesOf(text));
    if (ceiling > most + SLACK) {
      faults.push(
        `${path}: a ceiling of ${ceiling}, more than ${SLACK} past the ${most} lines it held or holds`,
      );
    }
  }
  return faults;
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

test('the list names the ten files it was made for, each under a ceiling it held or holds', () => {
  // Guard the guard: a list emptied, cut short or given a ceiling no file
  // reaches would make the gate above pass by measuring nothing.
  const faults = ceilingFaults(CEILINGS, LISTED, readFromRoot);
  assert.deepEqual(faults, [], `scripts/giant-files.json:\n  ${faults.join('\n  ')}`);
});

test('a file left out, a file added, and a ceiling of no number, of zero or past both counts are faults', () => {
  const listed = { 'a.ts': 4, 'b.ts': 10 };
  const files = { 'a.ts': 'one\ntwo\nthree\nfour\nfive\nsix\n', 'b.ts': 'one\n' };
  const read = (path) => files[path] ?? null;
  assert.deepEqual(ceilingFaults({ 'a.ts': 6, 'b.ts': 10 }, listed, read), []);
  assert.deepEqual(ceilingFaults({ 'a.ts': 4 }, listed, read), ['b.ts: left out of the list']);
  assert.deepEqual(ceilingFaults({ 'a.ts': 6, 'b.ts': 10, 'c.ts': 5 }, listed, read), [
    'c.ts: not one of the files the list was made for',
  ]);
  assert.deepEqual(ceilingFaults({ 'a.ts': 99_999, 'b.ts': 10 }, listed, read), [
    'a.ts: a ceiling of 99999, more than 1000 past the 6 lines it held or holds',
  ]);
  // A file a lot shrank under the ceiling the orchestrator raised stays green.
  assert.deepEqual(ceilingFaults({ 'a.ts': 900, 'b.ts': 10 }, listed, read), []);
  assert.deepEqual(ceilingFaults({ 'a.ts': 0, 'b.ts': '10' }, listed, read), [
    'a.ts: 0 is no ceiling',
    'b.ts: "10" is no ceiling',
  ]);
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
