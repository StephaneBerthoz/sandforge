/**
 * Tests for canary-report.mjs, and for what canary.yml does with it: the
 * summary says per module what was written and what was left, a failed run is
 * named by its check in the issue it opens, with counts alone, and only a green
 * run of master closes that issue.
 *
 * Run: node --test scripts/canary-report.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { failureIssue, MODULES, moduleTable } from './canary-report.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...path) => readFileSync(join(root, ...path), 'utf8');
const work = mkdtempSync(join(tmpdir(), 'canary-report-'));
after(() => rmSync(work, { recursive: true, force: true }));

const RUN = 'https://github.com/o/r/actions/runs/1';
/** The line an issue opens on: the run, whole. */
const FAILED_RUN = `SandForge's weekly run against the two Developer Editions kept for it failed: ${RUN}`;

test('says per module what was written and what its removal left', () => {
  const table = moduleTable({
    'forge clone': { written: 38, failed: 0 },
    'forge remove': { left: 1 },
    'forge sweep': { left: 2 },
    'seed run': { written: 5 },
    'seed remove': { left: 0 },
  });

  assert.match(table, /^\| Module +\| Written \| Left after the removal \|$/m);
  assert.match(table, /^\| Forge \| 38 \| 3 \|$/m);
  assert.match(table, /^\| Seed \| 5 \| 0 \|$/m);
});

test('never says 0 for a module that did not run, or whose records were not counted', () => {
  const table = moduleTable({
    'forge clone': { written: 38 },
    'forge remove': { left: null },
    'forge sweep': { left: 0 },
    'sync first run': { created: 6 },
  });

  assert.match(table, /^\| Forge \| 38 \| not counted \|$/m);
  assert.match(table, /^\| Sync \| 6 \| not run \|$/m);
  assert.match(table, /^\| Autopilot \| not run \| not run \|$/m);
});

test("says a deletion was the weekly run's own where it plays no removal of the module, and reads DataOps on the restore, not on the contacts deleted after it", () => {
  const table = moduleTable({
    'autopilot run': { written: 16 },
    'autopilot remove': { left: 0 },
    'dataops anonymize': { masked: 3 },
    // A record can be neither restored nor failed: what is still masked says so.
    'dataops restore': { restored: 2, failed: 0, stillMasked: 1 },
    'dataops cleanup': { left: 0 },
  });

  assert.match(
    table,
    /^\| Autopilot \| 16 \| 0, deleted by this run, by the ids the copy gave \|$/m,
  );
  assert.match(table, /^\| DataOps masking \| 3 \| 1 \|$/m);
  assert.match(moduleTable({}), /^\| Autopilot \| not run \| not run \|$/m);
});

test('reads its counts from steps the canary records under those names', () => {
  const canary = read('scripts', 'canary.mjs');
  const baseline = JSON.parse(read('test', 'fixtures', 'trap-org', 'canary-baseline.json'));
  assert.equal(MODULES.length, 8);
  for (const { module, wrote, left } of MODULES) {
    for (const [step, count] of [wrote, ...left]) {
      assert.ok(canary.includes(`'${step}'`), `${module}: the canary records no step ${step}`);
      assert.ok(count in (baseline[step] ?? {}), `${module}: ${step} counts no ${count}`);
    }
  }
});

test('names the failed check in the title of the issue, with its counts in the text', () => {
  const { title, body } = failureIssue(
    [
      { name: 'trap probes', ok: true },
      { name: 'forge clone', ok: false, counts: { written: 37, failed: 1, status: 'partial' } },
    ],
    RUN,
  );

  assert.equal(title, 'Weekly real-org run: forge clone failed');
  assert.match(body, /\*\*forge clone\*\*: written 37, failed 1$/m);
  assert.equal(body.split('\n')[0], FAILED_RUN);
  assert.doesNotMatch(body, /trap probes|partial/);
});

test('counts the other failed checks in the title and names each in the text', () => {
  const { title, body } = failureIssue(
    ['trap probes', 'forge verify', 'sync remove'].map((name) => ({ name, ok: false })),
    RUN,
  );

  assert.equal(title, 'Weekly real-org run: trap probes and 2 more checks failed');
  for (const name of ['trap probes', 'forge verify', 'sync remove']) {
    assert.match(body, new RegExp(`^- \\*\\*${name}\\*\\*$`, 'm'));
  }
  assert.equal(
    failureIssue(
      ['forge clone', 'sync'].map((name) => ({ name, ok: false })),
      RUN,
    ).title,
    'Weekly real-org run: forge clone and 1 more check failed',
  );
});

test('says so when the run ended before its checks were through', () => {
  for (const steps of [undefined, [], [{ name: 'forge clone', ok: true }]]) {
    const { title, body } = failureIssue(steps, RUN);
    assert.equal(title, 'Weekly real-org run: it stopped before its checks were through');
    assert.equal(body.split('\n')[0], FAILED_RUN);
  }
});

test('promises nothing a person has to do: no comment to wait for, no word on the installed version', () => {
  // Nothing in the run writes such a comment, so a week without one would
  // read as "your version is fine".
  for (const steps of [undefined, [{ name: 'forge clone', ok: false }]]) {
    const { body } = failureIssue(steps, RUN);
    assert.doesNotMatch(body, /\bcomment|\baffected\b|says so|will (?:say|tell|post|reply)/i);
    assert.match(
      body,
      /It runs the code on `master`, which can differ from the version you installed, and writes to no other org\. The issue closes on the next run that passes\.$/,
    );
  }
});

test('lets no text of the org into the issue: words are left out, an id is masked', () => {
  const { title, body } = failureIssue(
    [
      {
        name: 'sync 001000000000001AAA',
        ok: false,
        counts: { why: 'Bad value on jo@example.invalid', left: 2, keptChanged: 1, same: false },
      },
    ],
    RUN,
  );

  assert.equal(title, 'Weekly real-org run: sync <id> failed');
  assert.match(body, /left 2, kept changed 1, same: no$/m);
  assert.doesNotMatch(body, /example\.invalid|001000000000001/);
});

test('prints the issue of a verdict file, and of one that was never written', () => {
  const file = join(work, 'verdict.json');
  writeFileSync(file, JSON.stringify([{ name: 'seed run', ok: false, counts: { refused: 1 } }]));
  const issueOf = (path) => {
    const ran = spawnSync(
      process.execPath,
      [join(root, 'scripts', 'canary-report.mjs'), path, RUN],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout);
  };

  assert.equal(issueOf(file).title, 'Weekly real-org run: seed run failed');
  assert.match(issueOf(join(work, 'none.json')).title, /stopped before its checks/);
});

/** The step of canary.yml called `name`, to the next one. */
const stepOf = (name) => {
  const workflow = read('.github', 'workflows', 'canary.yml');
  const start = workflow.indexOf(`- name: ${name}\n`);
  assert.notEqual(start, -1, `canary.yml has no step called ${name}`);
  const next = workflow.indexOf('\n      - ', start);
  return workflow.slice(start, next === -1 ? undefined : next);
};

test('a scheduled run that fails says in the issue which check did', () => {
  const step = stepOf('Say so in an issue');

  assert.match(step, /if: failure\(\)[^\n]*github\.event_name == 'schedule'/);
  assert.match(step, /node scripts\/canary-report\.mjs "\$CANARY_VERDICT"/);
  assert.match(stepOf('Run the canary'), /CANARY_VERDICT:/);
  assert.match(read('scripts', 'canary.mjs'), /process\.env\.CANARY_VERDICT/);
});

test('only a green run of master closes the issue, with a link to it', () => {
  const step = stepOf('Close the issue once a run passes');

  assert.match(step, /if: success\(\)[^\n]*github\.ref == 'refs\/heads\/master'/);
  assert.match(step, /gh issue close "\$open" --reason completed --comment "[^"]*\$run_url/);
  assert.match(step, /--label canary --state open/);
});
