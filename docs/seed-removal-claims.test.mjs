/**
 * Keeps the Seed page's doc true to what its removal's sweep looks at, and
 * so to what it can delete.
 *
 * A seed that stopped part way -- its window closed during a REST call --, or
 * one whose call broke once out, is swept by the page through the writes its
 * file names, the call it stopped during among them: what that call wrote
 * after the seed's last record is in the window. The page said the window
 * ran from the seed's records alone, a minute after the last, which was true
 * of a seed that ended only.
 *
 *   node --test docs/seed-removal-claims.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const docsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(docsDir, '..');
const read = (...parts) => readFileSync(join(repoRoot, ...parts), 'utf8');

const HANDLER = ['packages', 'extension', 'src', 'bridge', 'handlers', 'SeedRemovalHandler.ts'];

/** The line of the Seed page that says what **Sweep first** takes. */
const sweepLine = () => {
  const line = read('docs', 'modules', 'seed.md')
    .split(/\r?\n/)
    .find((text) => text.includes('**Sweep first** (off unless ticked)'));
  assert.ok(line, 'the Seed page says what Sweep first takes');
  return line;
};

test('anchor: the page sweeps a seed that stopped part way through the writes its file names', () => {
  const handler = read(...HANDLER);
  assert.match(handler, /const writes = callWrites\(run, /);
  assert.match(
    handler,
    /seedSweepInput\(\s*org,\s*run\.created,\s*automation,\s*signal,\s*writes,/,
  );
});

test('the Seed page says the sweep of a seed that stopped part way reaches the last write its file names', () => {
  const line = sweepLine();
  assert.match(
    line,
    /of a seed that stopped part way, or whose call broke once out, from a second before its first write to a minute after the last write its file names, the call it stopped during included/,
  );
  assert.match(line, /the confirmation lists what the sweep finds there before the org is typed/);
});
