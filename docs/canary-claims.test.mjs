/**
 * Claim gate for the sentence both READMEs carry about the weekly run on real
 * orgs: the day, the branch, the orgs, and each thing it says SandForge does
 * there are what `.github/workflows/canary.yml` and `scripts/canary.mjs` do.
 *
 * Run: node --test docs/canary-claims.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const READMES = ['README.md', 'packages/extension/README.md'];
const WORKFLOW = read('.github/workflows/canary.yml');
const CANARY = read('scripts/canary.mjs');

const SENTENCE =
  /Every Monday, the code on `master` (.+?) and takes back its own records on two Developer Editions kept for it: \[[^\]]+\]\(([^)]+)\)\./;

/** What each word of the sentence rests on: the steps the canary records. */
const DONE_BY = {
  seeds: ['seed run'],
  clones: ['forge clone'],
  masks: ['dataops anonymize'],
  syncs: ['sync first run', 'sync delta run'],
};
const TAKEN_BACK_BY = ['seed remove', 'forge remove', 'dataops restore', 'sync remove'];

/** Whether the canary records a step under `name`, and not only names it. */
const records = (name) => new RegExp(`record\\(\\s*'${name}'`).test(CANARY);

test('both READMEs say what the weekly run does, each word of it a step the run records', () => {
  for (const file of READMES) {
    const sentence = SENTENCE.exec(read(file));
    assert.ok(sentence, `${file} does not say what the weekly run does`);
    const verbs = sentence[1].split(', ');
    assert.deepEqual(verbs, Object.keys(DONE_BY), `${file} names other steps than this gate holds`);
    for (const verb of verbs) {
      for (const step of DONE_BY[verb]) {
        assert.ok(records(step), `${file} says it ${verb}: the run records no ${step}`);
      }
    }
    for (const step of TAKEN_BACK_BY) {
      assert.ok(records(step), `${file} says it takes back its records: no ${step}`);
    }
  }
});

test('the CI guide says the environment commands run every Monday from npm, then from this code, as the run does, and that no file of its own has', () => {
  const guide = read('ci-examples/README.md');
  assert.ok(
    guide.includes(
      '[Every Monday](https://github.com/StephaneBerthoz/sandforge/actions/workflows/canary.yml), ' +
        '`env plan`, `apply` and `destroy` run on a Developer Edition, logged in with a JWT: from the npm package, then from the code of `master`.',
    ),
  );
  assert.ok(guide.includes('No file here has run on its platform yet'));
  // The package npm serves, then the one this checkout builds, by one body: a
  // run of this code proves nothing of the package, nor the package of it.
  const names = (code) =>
    ['plan', 'apply', 'destroy'].map((verb) => `${verb}: 'env ${verb}${code}'`);
  for (const name of [...names(''), ...names(', this code')])
    assert.ok(CANARY.includes(name), name);
  assert.match(CANARY, /const NPM_PACKAGE = 'sandforge@latest';/);
  assert.match(CANARY, /command: \['npx', '-y', NPM_PACKAGE\]/);
  assert.match(CANARY, /command: \['node', join\(folder, 'bin', 'sandforge\.mjs'\)\]/);
  assert.match(WORKFLOW, /sf org login jwt/);
});

test('the run is on Mondays, from master, against two orgs, and the link is to it', () => {
  // A schedule runs the default branch, and the job checks nothing else out.
  const crons = [...WORKFLOW.matchAll(/^\s+- cron: '([^']+)'$/gm)].map(([, cron]) => cron);
  assert.equal(crons.length, 1);
  assert.match(crons[0], /^\S+ \S+ \* \* 1$/);
  assert.doesNotMatch(WORKFLOW, /^\s+ref:/m);
  assert.match(WORKFLOW, /^\s+run: pnpm canary$/m);
  assert.equal(new Set(CANARY.match(/'SANDFORGE-(?:SOURCE|TRAP)'/g)).size, 2);
  for (const file of READMES) {
    assert.equal(
      SENTENCE.exec(read(file))?.[2],
      'https://github.com/StephaneBerthoz/sandforge/actions/workflows/canary.yml',
      file,
    );
  }
});
