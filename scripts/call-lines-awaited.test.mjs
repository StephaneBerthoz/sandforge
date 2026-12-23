import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A call that creates records waits for its line in the run's file.
 *
 * The two writers below tell a run of each call before it goes
 * (`calls.sending`), and of each Bulk API job once the org opened it
 * (`calls.opened`, or `sending` with the job's id). What they are handed back
 * is the promise of the line that names it: a call sent without waiting for it
 * is one a killed run leaves in the org with nothing naming it.
 *
 * The linter does not see one left there: a line is typed `CallLine`, a
 * thenable, for the callers that may leave it (see `callLines.ts`), and
 * `no-floating-promises` reads a `Promise` only. The tests of the writers hold
 * the calls there are; this holds the next one.
 */

const ROOT = join(import.meta.dirname, '..');

const WRITERS = [
  'packages/extension/src/modules/sync/BulkDataWriter.ts',
  'packages/extension/src/modules/seed/seedInsert.ts',
];

/** A call the writer tells its run of: through `calls`, whatever holds it. */
const TOLD = /(?:\w+\.)*calls\??\.(?:sending|opened)(?:\?\.)?\(/g;

/**
 * The calls `source` tells a run of, by line, each `true` when its line is
 * waited for: awaited on the spot, or kept as `named`, which the job's close
 * waits for (`closedOnceNamed`). A comment that names one is none.
 */
function toldCalls(source) {
  return [...source.matchAll(TOLD)].flatMap(({ index }) => {
    const before = source.slice(source.lastIndexOf('\n', index) + 1, index);
    if (/^\s*(?:\*|\/\/|\/\*)/.test(before)) return [];
    const line = source.slice(0, index).split('\n').length;
    return [{ line, waited: /(?:\bawait |\bnamed = heldLine\()$/.test(before) }];
  });
}

for (const path of WRITERS) {
  test(`${path} waits for the line of each call it tells its run of`, () => {
    const source = readFileSync(join(ROOT, path), 'utf8');
    const told = toldCalls(source);

    // One per way a call goes there: a rule that finds none holds nothing.
    assert.ok(told.length >= 5, `${told.length} calls found`);
    assert.deepEqual(
      told.filter(({ waited }) => !waited).map(({ line }) => `${path}:${line}`),
      [],
      'a call goes before the line that names it is written: await it, or keep it as ' +
        '`named = heldLine(…)` for closedOnceNamed',
    );
    // What is kept as `named` is what the job's close waits for.
    assert.equal(
      source.match(/\bnamed = heldLine\(/g)?.length,
      source.match(/closedOnceNamed\([^\n]*, \(\) => named\)/g)?.length,
    );
  });
}

test('a call told and not waited for is found, whichever way it is written', () => {
  const lines = (source) => toldCalls(source).map(({ waited }) => waited);

  assert.deepEqual(lines('  await deps.calls?.sending(name, 1);\n'), [true]);
  assert.deepEqual(lines('  if (tries++ > 0) await calls?.sending(name, 1);\n'), [true]);
  assert.deepEqual(lines('  named = heldLine(calls?.opened?.(name, 1, id));\n'), [true]);

  assert.deepEqual(lines('  calls?.sending(name, 1);\n'), [false]);
  assert.deepEqual(lines('  this.deps.calls?.sending(name, 1);\n'), [false]);
  assert.deepEqual(lines('  void calls.sending(name, 1);\n'), [false]);
  assert.deepEqual(lines('  heldLine(calls?.opened?.(name, 1, id));\n'), [false]);

  assert.deepEqual(lines('  // calls?.sending(name, 1) is told first\n'), []);
});
