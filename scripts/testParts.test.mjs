/**
 * The parts of a sharded test run hold every file once, and take about as
 * long as each other.
 *
 * Run: node --test scripts/testParts.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { partOf, secondsOf, SLOW_FILES } from './testParts.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The test files of the extension, by their path from the repository. */
const testFiles = ['src', 'cli', 'tools'].flatMap((folder) =>
  readdirSync(join(root, 'packages', 'extension', folder), { recursive: true })
    .map((name) => `packages/extension/${folder}/${name.replaceAll('\\', '/')}`)
    .filter((name) => name.endsWith('.test.ts')),
);

test('every file is in one part and one only, whatever order the files come in', () => {
  assert.ok(testFiles.length > 1000, `found ${testFiles.length} test files`);
  const shuffled = [...testFiles].reverse();
  for (const platform of ['linux', 'darwin', 'win32', 'freebsd']) {
    for (const count of [1, 2, 3, 4, 5, 8]) {
      const dealt = [];
      for (let index = 1; index <= count; index += 1) {
        const part = partOf(testFiles, index, count, platform);
        assert.deepEqual(part, partOf(shuffled, index, count, platform));
        dealt.push(...part);
      }
      assert.deepEqual([...dealt].sort(), [...testFiles].sort(), `${count} parts on ${platform}`);
    }
  }
});

test('no part has much more to do than another, unless one file is the whole of it', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const parts = [1, 2, 3, 4].map((index) =>
      partOf(testFiles, index, 4, platform).reduce(
        (sum, file) => sum + secondsOf(file, platform),
        0,
      ),
    );
    const longestFile = Math.max(...testFiles.map((file) => secondsOf(file, platform)));
    const even = parts.reduce((a, b) => a + b, 0) / 4;
    assert.ok(
      Math.max(...parts) <= Math.max(even * 1.05, longestFile + 5),
      `${platform}: ${parts.map(Math.round).join(', ')} s, the longest file ${longestFile} s`,
    );
  }
});

test('the files the table times exist', () => {
  // A renamed file falls back to the weight of an ordinary one, and the part
  // it lands in runs minutes longer than the others with nothing to say why.
  const gone = Object.keys(SLOW_FILES).filter((file) => !existsSync(join(root, file)));
  assert.deepEqual(gone, [], `timed in scripts/testParts.mjs and gone: ${gone.join(', ')}`);
});
