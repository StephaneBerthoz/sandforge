/**
 * Tests for npm-behind.mjs, and for the workflow that runs it: the npm packages
 * left behind the published release are said, a release npm has a day to take
 * is not, and a registry that does not answer is not taken for one up to date.
 *
 * Run: node --test scripts/npm-behind.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { check, compareWithRelease, GRACE_HOURS } from './npm-behind.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLISHED = '2026-12-14T09:00:00Z';
const hoursAfter = (hours) => Date.parse(PUBLISHED) + hours * 3_600_000;
const RELEASE = { version: '1.91.0', publishedAt: PUBLISHED };

test('names each package npm holds at an older version than the release', () => {
  const verdict = compareWithRelease({
    release: RELEASE,
    now: hoursAfter(GRACE_HOURS + 1),
    onNpm: { sandforge: '1.88.0', 'sandforge-clone': '1.91.0', 'sandforge-seed': '1.9.0' },
  });

  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.behind, ['sandforge', 'sandforge-seed']);
  assert.match(verdict.line, /2 of 3 npm packages are behind release 1\.91\.0/);
  assert.match(verdict.line, /npx sandforge` still runs 1\.88\.0/);
});

test('leaves a release its first day before it says npm is behind', () => {
  const onNpm = { sandforge: '1.90.0' };
  const at = (now) => compareWithRelease({ release: RELEASE, now, onNpm });

  assert.equal(at(hoursAfter(GRACE_HOURS - 1)).ok, true);
  assert.match(at(hoursAfter(2)).line, /2 h ago/);
  assert.equal(at(hoursAfter(GRACE_HOURS)).ok, false);
});

test('passes when npm holds the release, or a version past it', () => {
  const verdict = compareWithRelease({
    release: RELEASE,
    now: hoursAfter(100),
    onNpm: { sandforge: '1.91.0', 'sandforge-clone': '1.92.0' },
  });

  assert.equal(verdict.ok, true);
  assert.match(verdict.line, /npm holds release 1\.91\.0/);
});

test('names a package npm has never held without failing on it', () => {
  // A command new on master has no package until the release that carries it.
  const verdict = compareWithRelease({
    release: RELEASE,
    now: hoursAfter(100),
    onNpm: { sandforge: '1.91.0', 'sandforge-new': null },
  });

  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.missing, ['sandforge-new']);
});

/** A `fetch` over fixed answers: a status, or a body answered 200. */
const answering = (answers) => async (url) => {
  const answer = answers[url] ?? 404;
  return typeof answer === 'number'
    ? { ok: false, status: answer }
    : { ok: true, status: 200, json: async () => answer };
};
const LATEST = 'https://api.github.com/repos/o/r/releases/latest';
const NPM = 'https://registry.npmjs.org';
const run = (answers, now = hoursAfter(100)) =>
  check({
    repository: 'o/r',
    names: ['sandforge'],
    now,
    fetchImpl: answering(answers),
    wait: async () => {},
  });

test('reads the release and the packages where they are published', async () => {
  const verdict = await run({
    [LATEST]: { tag_name: 'v1.91.0', published_at: PUBLISHED },
    [`${NPM}/sandforge/latest`]: { version: '1.90.0' },
  });

  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.behind, ['sandforge']);
});

test('says a registry that does not answer was not read, never that npm is up to date', async () => {
  await assert.rejects(
    run({
      [LATEST]: { tag_name: 'v1.91.0', published_at: PUBLISHED },
      [`${NPM}/sandforge/latest`]: 503,
    }),
    /registry\.npmjs\.org\/sandforge\/latest answered 503/,
  );
  await assert.rejects(run({ [LATEST]: 403 }), /releases\/latest answered 403/);
});

test('the workflow runs it on a schedule, reads the repository alone and holds no secret', () => {
  const workflow = readFileSync(join(root, '.github', 'workflows', 'npm-behind.yml'), 'utf8');

  assert.match(workflow, /^\s+- cron: '[^']+'$/m);
  assert.match(workflow, /run: node scripts\/npm-behind\.mjs/);
  assert.match(workflow, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(workflow, /:\s*write\b/);
  assert.doesNotMatch(workflow, /secrets\./);
});
