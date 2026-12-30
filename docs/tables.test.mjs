/**
 * Every row of a table on the published pages has as many cells as its table
 * has columns, and says something in the last.
 *
 * GitHub drops the cells past the last column without a word. The upgrade page
 * keeps two tables under one heading, what changed in one column and before
 * and after in two: a row of two cells added at the end of the first showed
 * what a command used to do and not what it does now. A row short of a cell,
 * or whose last is empty, leaves a hole where the page answers a question: under
 * before and after, what a release adds read as what the one before it had.
 *
 *   node --test docs/tables.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(docsDir, '..');

/** Markdown files under a directory. */
function markdownUnder(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) markdownUnder(full, out);
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

const PAGES = () => [
  ...['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'changelog.md'].map((name) =>
    join(repoRoot, name),
  ),
  join(repoRoot, 'ci-examples', 'README.md'),
  ...markdownUnder(docsDir),
  ...['cli', 'extension'].flatMap((name) =>
    readdirSync(join(repoRoot, 'packages', name))
      .filter((file) => file.endsWith('.md'))
      .map((file) => join(repoRoot, 'packages', name, file)),
  ),
  ...markdownUnder(join(repoRoot, 'packages', 'extension', 'walkthrough')),
];

/**
 * The cells of a line of a table: a pipe parts two, in a code span as
 * elsewhere, unless a backslash stands before it.
 */
const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/);

const DELIMITERS = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** The rows of a page whose cells are not as many as the columns of their table. */
function unevenRows(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const uneven = [];
  let columns = 0;
  let fenced = false;
  lines.forEach((line, at) => {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fenced = !fenced;
      columns = 0;
    } else if (fenced) {
      return;
    } else if (columns === 0) {
      const heads = at > 0 && lines[at - 1].includes('|') ? cellsOf(lines[at - 1]).length : 0;
      if (line.includes('|') && DELIMITERS.test(line) && heads === cellsOf(line).length)
        columns = heads;
    } else if (!line.trim()) {
      columns = 0;
    } else {
      const cells = cellsOf(line);
      const start = line.replace(/\s+/g, ' ').slice(0, 90);
      if (cells.length !== columns) {
        uneven.push(`line ${at + 1}, ${cells.length} cells for ${columns} column(s): ${start}`);
      } else if (!cells[columns - 1].trim()) {
        uneven.push(`line ${at + 1}, nothing in the last column: ${start}`);
      }
    }
  });
  return uneven;
}

test('a row with a cell too many, one too few, or nothing in the last is seen', () => {
  const page = [
    '| Change |',
    '| --- |',
    '| said as it is |',
    '| was so | is so now |',
    '',
    '| Before | Now |',
    '| :-- | --: |',
    '| `a\\|b` | c |',
    '| `a|b` | c |',
    '| alone |',
    '| gained this |   |',
    '|  | is so now |',
    '',
    '```text',
    '| Change |',
    '| --- |',
    '| was so | is so now |',
    '```',
  ].join('\n');
  assert.deepEqual(unevenRows(page), [
    'line 4, 2 cells for 1 column(s): | was so | is so now |',
    'line 9, 3 cells for 2 column(s): | `a|b` | c |',
    'line 10, 1 cells for 2 column(s): | alone |',
    'line 11, nothing in the last column: | gained this | |',
  ]);
});

test('every row of the published tables fills its table, no cell left out by GitHub, none empty in the last column', () => {
  const uneven = PAGES().flatMap((page) =>
    unevenRows(readFileSync(page, 'utf8')).map((row) => `${relative(repoRoot, page)} ${row}`),
  );
  assert.deepEqual(
    uneven,
    [],
    'Move a row of two cells to the table of the same heading that has Before and Now, ' +
      'one of a single cell to the table that has Change alone, and give a row that lacks a ' +
      'cell its own:\n' +
      uneven.join('\n'),
  );
});
