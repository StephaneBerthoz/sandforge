/**
 * Gate: the repository's own scripts and gates are linted.
 *
 * `scripts/`, `docs/` and the root hold the Node modules `node` and
 * `node --test` run, outside every package, so `pnpm -r lint` read none of
 * them; and ESLint, run on them by hand, called every `process` and `console`
 * an undefined name. Ninety-seven such reports hid an unused import and five
 * regular expressions whose runs of spaces nobody could count.
 *
 * Oxlint runs in `lint`, ESLint in `lint:eslint` under it. Oxlint takes folders
 * and expands no glob: `"scripts/**\/*.mjs"` would name no file at all.
 *
 * Run: node --test scripts/scripts-lint.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** The globs of the root ESLint run, as the script writes them. */
const GLOBS = ['scripts/**/*.mjs', 'docs/**/*.mjs', '*.mjs'];

/** The eslint binary of the workspace. */
function eslintBin() {
  const local = join(root, 'node_modules', '.bin', 'eslint');
  assert.ok(existsSync(local), 'no eslint in the workspace');
  return local;
}

/** The files an Oxlint script reads from `cwd`, as Oxlint lists them. */
function oxlintFiles(script, cwd) {
  const args = script.replace(/^pnpm -r lint && /, '').split(' ');
  assert.equal(args.shift(), 'oxlint', `not an Oxlint run: ${script}`);
  const bin = join(root, 'node_modules', 'oxlint', 'bin', 'oxlint');
  return new Set(
    execFileSync(process.execPath, [bin, ...args, '--debug=files'], { cwd, encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim().replaceAll('\\', '/'))
      .filter(Boolean),
  );
}

/** The files git holds under `cwd`, by the patterns given. */
const tracked = (cwd, ...patterns) =>
  execFileSync('git', ['ls-files', '--', ...patterns], { cwd, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);

test('the root lint reads every script and gate, after the packages', () => {
  const { lint } = rootPkg.scripts;
  assert.match(lint, /^pnpm -r lint && oxlint /, `the packages are not linted first: ${lint}`);
  const read = oxlintFiles(lint, root);
  const expected = tracked(root, '*.mjs', '*.mts', '*.ts').filter(
    (file) => !file.startsWith('packages/') && !/\.d\.m?ts$/.test(file),
  );
  assert.ok(expected.length > 50, `git lists ${expected.length} files outside the packages`);
  assert.deepEqual(
    expected.filter((file) => !read.has(file)),
    [],
    'files the root lint does not read',
  );
});

test("each package's lint reads every source git holds in the folders ESLint reads", () => {
  for (const name of ['shared', 'extension', 'webview']) {
    const cwd = join(root, 'packages', name);
    const { scripts } = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
    const targets = scripts['lint:eslint'].split(' ').filter((w) => w !== 'eslint' && w !== '&&');
    const read = oxlintFiles(scripts.lint, cwd);
    const expected = tracked(cwd, ...targets).filter((file) => /\.tsx?$/.test(file));
    assert.ok(expected.length > 50, `${name}: git lists ${expected.length} sources`);
    assert.deepEqual(
      expected.filter((file) => !read.has(file)),
      [],
      `${name}: files its lint does not read`,
    );
  }
});

test('the ESLint run reads the scripts and gates after the packages', () => {
  const lint = rootPkg.scripts['lint:eslint'];
  assert.match(
    lint,
    /^pnpm -r lint:eslint && eslint /,
    `the root ESLint run no longer lints the packages first: ${lint}`,
  );
  for (const glob of GLOBS) {
    assert.ok(lint.includes(`"${glob}"`), `the root ESLint run does not name ${glob}: ${lint}`);
  }
});

/**
 * What a lint script hands Oxlint, `--fix` aside: its files, after the
 * recursive run of the packages' own when there is one.
 */
function lintTargets(script) {
  const own = script.replace(/^pnpm -r lint(?::fix)? && /, '');
  return {
    recursive: own !== script,
    files: own
      .replace(/^oxlint /, '')
      .split(' ')
      .filter((word) => word !== '--fix' && word !== ''),
  };
}

/*
 * The root lint read the scripts and gates, and `lint:fix` still ran the
 * packages' alone: a finding `lint` reported there, `lint:fix` left. The
 * webview's `lint:fix` fixed `src/` and none of the end-to-end specs and
 * configurations its `lint` reads.
 */
test('each lint:fix fixes every file its lint reads', () => {
  const manifests = [
    ['package.json', rootPkg],
    ...['shared', 'extension', 'webview'].map((name) => [
      `packages/${name}/package.json`,
      JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8')),
    ]),
  ];
  for (const [file, manifest] of manifests) {
    const { lint, 'lint:fix': fix } = manifest.scripts;
    assert.match(fix ?? '', /--fix$/, `${file}: lint:fix does not end with --fix: ${fix}`);
    assert.deepEqual(lintTargets(fix), lintTargets(lint), `${file}: lint:fix reads ${fix}`);
  }
  // The control: the root script as it was refuses.
  assert.notDeepEqual(lintTargets('pnpm -r lint:fix'), lintTargets(rootPkg.scripts.lint));
});

test("ESLint gives a script Node's globals", () => {
  const printed = JSON.parse(
    execFileSync(eslintBin(), ['--print-config', 'scripts/trap-bypass.mjs'], {
      cwd: root,
      encoding: 'utf8',
    }),
  );
  for (const name of ['process', 'console', 'Buffer', 'fetch', 'setTimeout']) {
    assert.ok(
      printed.languageOptions?.globals?.[name] !== undefined,
      `ESLint does not know ${name} in a script`,
    );
  }
});

test('the scripts and gates lint clean', () => {
  // Thrown, with ESLint's report, when it finds anything.
  execFileSync(eslintBin(), ['--max-warnings', '0', ...GLOBS], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
  });
});
