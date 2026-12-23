/**
 * Keeps what the Forge guides say of a run's results to where the page says it.
 *
 * The record-scoped guide said the results named the objects whose read
 * failed "next to the success rate". The rate went into the run's detail,
 * folded, and the line of the failed reads under the results' first sentence:
 * a reader looked for them beside a figure the page no longer shows.
 *
 * Each test reads the code it depends on first, and fails there if the code
 * moved: a sentence checked against code that no longer works so proves
 * nothing.
 *
 *   node --test docs/forge-results-claims.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A tracked file, its line endings as LF. */
function read(...path) {
  return readFileSync(join(ROOT, ...path), 'utf8').replace(/\r\n/g, '\n');
}

const RESULTS = read('packages', 'webview', 'src', 'pages', 'Forge', 'ForgeResults.tsx');

/** What the results page hands one slot of its outcome, from `name={` to `end`. */
function slot(name, end) {
  const start = RESULTS.indexOf(`        ${name}={`);
  const stop = RESULTS.indexOf(end, start + 1);
  assert.ok(
    start !== -1 && stop > start,
    `ForgeResults.tsx no longer hands its outcome ${name} — re-point this gate`,
  );
  return RESULTS.slice(start, stop);
}

test('anchor: the line of the reads that failed is under the sentence, the success rate in the detail', () => {
  assert.match(
    slot('lines', '        refusals={'),
    /data-testid="forge-results-read-failed"/,
    'the line of the failed reads is no longer among the lines under the sentence — re-point this gate',
  );
  assert.match(
    slot('detail', '\n      >\n'),
    /label=\{t\('forgeRun\.successRate'\)\}/,
    'the success rate is no longer in the detail — re-point this gate',
  );
});

test('the record-scoped guide names the reads that failed under the first sentence, and the rate in the detail', () => {
  const guide = read('docs', 'forge-record-scoped.md').replace(/\s+/g, ' ');
  assert.match(
    guide,
    /its results name them in a line under their first sentence; the success rate, in the run's detail, counts the records read and so leaves them out/,
    'docs/forge-record-scoped.md no longer says where the results name the reads that failed',
  );
  assert.doesNotMatch(
    guide,
    /next to the success rate/,
    'docs/forge-record-scoped.md still names the failed reads next to a rate the results fold away',
  );
});
