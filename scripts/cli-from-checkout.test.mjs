/**
 * Gate: a command line run from the root of a checkout answers, whatever state
 * the build of the shared package is in; run from anywhere else, it needs it.
 *
 * The scripts under packages/extension/cli are run as TypeScript by tsx, from
 * the repository root (`pnpm exec tsx packages/extension/cli/sandforge-….ts`).
 * They import `@sandforge/shared`, whose `exports` name its tsc output,
 * `packages/shared/dist`, and nothing rebuilds that output when the sources
 * move. On 1.88.0, `--help` crashed for 13 of the 17 commands of a checkout
 * whose build was two days old: "Cannot read properties of undefined (reading
 * 'map')", a constant the old build did not export. The same stale build had
 * already failed a live gate on 2026-11-18. The extension's bundle reads the
 * shared sources (`--alias:@sandforge/shared=../shared/src/index.ts`), and so
 * does a command line under tsx started at the root, through the paths of the
 * root tsconfig.json.
 *
 * Run: node --test scripts/cli-from-checkout.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** tsx's command line, as `pnpm exec tsx` finds it from the repository root. */
const tsxPackage = createRequire(join(root, 'package.json')).resolve('tsx/package.json');
const tsxCli = join(
  dirname(tsxPackage),
  JSON.parse(readFileSync(tsxPackage, 'utf8')).bin.replace(/^\.\//, ''),
);

/** A directory linked, as a junction on Windows, where a symbolic link needs a right a runner may lack. */
const link = (target, at) =>
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

/** A source tree copied without its tests, which no command line imports. */
const copySources = (from, to) =>
  cpSync(from, to, { recursive: true, filter: (source) => !/\.test\.tsx?$/.test(source) });

/**
 * The extension's dependencies, linked into a copy where they resolve as in
 * the checkout, except the shared package, which resolves to the copy's.
 */
const linkExtensionDependencies = (copy) => {
  const from = join(root, 'packages', 'extension', 'node_modules');
  const to = join(copy, 'packages', 'extension', 'node_modules');
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from).filter((entry) => !entry.startsWith('.'))) {
    if (!name.startsWith('@')) {
      link(realpathSync(join(from, name)), join(to, name));
      continue;
    }
    mkdirSync(join(to, name));
    for (const child of readdirSync(join(from, name))) {
      const target =
        `${name}/${child}` === '@sandforge/shared'
          ? join(copy, 'packages', 'shared')
          : realpathSync(join(from, name, child));
      link(target, join(to, name, child));
    }
  }
};

/** The manifest and the tsconfig files of a directory, copied: what tsx reads to resolve. */
const copyManifests = (from, to) => {
  mkdirSync(to, { recursive: true });
  for (const file of readdirSync(from)) {
    if (file === 'package.json' || /^tsconfig.*\.json$/.test(file)) {
      cpSync(join(from, file), join(to, file));
    }
  }
};

/**
 * A checkout of the command line and everything it imports, in a temporary
 * directory, with the build of the shared package emptied.
 *
 * The sources are copied rather than linked: a module resolves its imports
 * from where it really is, and a linked tree would resolve them from this
 * checkout, whose build is whatever it happens to be. The manifests and the
 * tsconfig files come along, so the copy resolves as the checkout does.
 */
const checkoutWithoutSharedBuild = () => {
  const copy = mkdtempSync(join(tmpdir(), 'sandforge-checkout-'));
  copyManifests(root, copy);
  link(realpathSync(join(root, 'node_modules')), join(copy, 'node_modules'));

  const shared = join(copy, 'packages', 'shared');
  copyManifests(join(root, 'packages', 'shared'), shared);
  mkdirSync(join(shared, 'dist'));
  copySources(join(root, 'packages', 'shared', 'src'), join(shared, 'src'));
  link(
    realpathSync(join(root, 'packages', 'shared', 'node_modules')),
    join(shared, 'node_modules'),
  );

  const extension = join(copy, 'packages', 'extension');
  copyManifests(join(root, 'packages', 'extension'), extension);
  for (const dir of ['cli', 'src']) {
    copySources(join(root, 'packages', 'extension', dir), join(extension, dir));
  }
  linkExtensionDependencies(copy);
  return copy;
};

/**
 * `sandforge-seed.ts --help` run by tsx from a folder, with the line of its
 * error, if it failed.
 *
 * @param cwd - The folder tsx starts in, and finds its tsconfig.json from.
 * @param script - The script, as given from that folder.
 */
const seedHelp = (cwd, script) => {
  const env = { ...process.env };
  // The tsconfig tsx reads is the one it finds, not one the shell points at.
  delete env.TSX_TSCONFIG_PATH;
  const run = spawnSync(process.execPath, [tsxCli, script, '--help'], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 180_000,
  });
  const failure =
    run.error?.message ??
    run.stderr.split('\n').find((line) => /^\w*Error\b/.test(line)) ??
    run.stderr.trim();
  return { run, failure };
};

test('a command line run by tsx from the repository root answers --help with the shared build emptied', () => {
  const copy = checkoutWithoutSharedBuild();
  try {
    const { run, failure } = seedHelp(
      copy,
      join('packages', 'extension', 'cli', 'sandforge-seed.ts'),
    );
    assert.equal(
      run.status,
      0,
      `sandforge-seed.ts --help fails without a shared build: ${failure}`,
    );
    assert.match(run.stdout, /^sandforge seed — /, 'the help is not what the command printed');
    assert.equal(run.stderr.trim(), '', 'the help comes with something on stderr');
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test('run from anywhere else, a command line still needs the shared build', () => {
  // tsx reads the tsconfig.json it finds from the folder it starts in. From
  // packages/extension it finds the extension's, which has no paths, and from
  // a folder outside the checkout (an MCP client, or an SFDX project, giving
  // the script's absolute path) it finds none: the shared package resolves to
  // its build there, which `pnpm build:shared` makes. The limit is written in
  // CONTRIBUTING.md and pinned here, so that a change to it is a decision.
  const copy = checkoutWithoutSharedBuild();
  const elsewhere = mkdtempSync(join(tmpdir(), 'sandforge-elsewhere-'));
  try {
    for (const [cwd, script] of [
      [join(copy, 'packages', 'extension'), join('cli', 'sandforge-seed.ts')],
      [elsewhere, join(copy, 'packages', 'extension', 'cli', 'sandforge-seed.ts')],
    ]) {
      const { run, failure } = seedHelp(cwd, script);
      assert.notEqual(run.status, 0, `from ${cwd}, the command line ran without a shared build`);
      assert.match(
        failure,
        /Cannot find module '[^']*@sandforge[\\/]shared[\\/]dist[\\/]index\.js'/,
        `from ${cwd}, the command line fails on something else than the missing shared build`,
      );
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});
