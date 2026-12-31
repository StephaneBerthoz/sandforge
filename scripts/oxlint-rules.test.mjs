/**
 * Gate: Oxlint refuses one planted defect of every family of rules we hold.
 *
 * A lint that reads nothing is green: a config it stopped finding, a plugin
 * renamed, a glob that matches no file, a test left out of the typed project.
 * So this one lints a copy of the repository's shape — its own configuration
 * and tsconfigs, and files written here with a defect each — and expects each
 * report by name. `pnpm lint` on the real sources says they are clean; this
 * says that clean means something.
 *
 * Run: node --test scripts/oxlint-rules.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const oxlint = join(
  dirname(createRequire(join(root, 'package.json')).resolve('oxlint/package.json')),
  'bin',
  'oxlint',
);

/**
 * A promise nobody awaits, seen only with the types of the file. It comes from
 * Node and not from the file itself: a test, or a script of cli/, that no
 * tsconfig.json includes is read without Node's types, and the rule is silent
 * there. On the whole repository another file brings them in, so that a run of
 * `pnpm lint` reports what the editor, on the one file, does not.
 */
const FLOATING = [
  "import { readFile } from 'node:fs/promises';",
  'export function probe(): void {',
  "  readFile('x');",
  '}',
  '',
].join('\n');

/** An `any` written out. */
const LOOSE = 'export const loose: any = 2;\n';

/** A palette class joined from its parts, as the sources of the panel are scanned for whole ones. */
const shade = (prefix, hue, step) => `${prefix}-${hue}-${step}`;

/** Six fixed palette shades, one per way a source writes them. */
const PALETTE = [
  `export const accent = '${shade('text', 'red', 400)}';`,
  `export const Tip = () => <span className="p-1 hover:${shade('bg', 'amber', 500)}/20">x</span>;`,
  `export const Row = ({ on }: { on: boolean }) => <i className={\`h-2 \${on ? 'p-1' : ''} ${shade('ring', 'blue', 950)}\`} />;`,
  `export const Edge = { stroke: '${shade('stroke', 'violet', 50)}', rail: '${shade('border-l', 'emerald', 700)}' };`,
  `export const Focus = 'focus:${shade('ring-offset', 'sky', 300)}';`,
  '',
].join('\n');

const VSCODE_VAR = "export const colour = 'var(--vscode-foreground)';\n";

/** File → what it holds, and the rules it must be refused for, one entry per report. */
const PLANTED = {
  'packages/extension/src/probe.ts': [FLOATING, ['typescript(no-floating-promises)']],
  'packages/extension/src/probe.test.ts': [FLOATING, ['typescript(no-floating-promises)']],
  'packages/extension/src/test/double.ts': [FLOATING, ['typescript(no-floating-promises)']],
  'packages/extension/src/test/smoke/probe.ts': [FLOATING, ['typescript(no-floating-promises)']],
  'packages/extension/cli/probe.ts': [FLOATING, ['typescript(no-floating-promises)']],
  'packages/extension/cli/probe.test.ts': [FLOATING, ['typescript(no-floating-promises)']],
  'packages/extension/tools/probe.ts': [FLOATING, ['typescript(no-floating-promises)']],
  'packages/extension/cli/loose.ts': [LOOSE, ['typescript(no-explicit-any)']],
  'packages/extension/tools/loose.ts': [LOOSE, ['typescript(no-explicit-any)']],
  'packages/shared/src/probe.ts': [
    'const unused = 1;\nexport const loose: any = 2;\nexport let fixed = 3;\nconsole.log(fixed);\n',
    [
      'eslint(no-console)',
      'eslint(no-unused-vars)',
      'eslint(prefer-const)',
      'typescript(no-explicit-any)',
    ],
  ],
  'packages/webview/src/pages/Hooks.tsx': [
    [
      "import { useEffect, useState } from 'react';",
      'export function Hooks({ a }: { a: number }) {',
      '  const [v, setV] = useState(0);',
      '  useEffect(() => {',
      '    setV(a);',
      '  }, []);',
      '  if (a) useState(1);',
      '  return <p>{v}</p>;',
      '}',
      '',
    ].join('\n'),
    ['react-hooks(exhaustive-deps)', 'react-hooks(rules-of-hooks)'],
  ],
  // The three the native accessibility rules let through, and one they share.
  'packages/webview/src/pages/Access.tsx': [
    [
      'export const Access = ({ on }: { on: () => void }) => (',
      '  <section>',
      '    <input aria-label="x" autoFocus />',
      '    <span onMouseEnter={on} onMouseLeave={on} onFocus={on} onBlur={on}>x</span>',
      '    <div role="tabpanel" tabIndex={0}>x</div>',
      '    <img src="x" />',
      '  </section>',
      ');',
      '',
    ].join('\n'),
    [
      'a11y(alt-text)',
      'a11y(no-autofocus)',
      'a11y(no-noninteractive-tabindex)',
      'a11y(no-static-element-interactions)',
    ],
  ],
  'packages/webview/src/pages/Palette.tsx': [
    PALETTE,
    Array(6).fill('eslint-js(no-restricted-syntax)'),
  ],
  'packages/webview/src/components/ui/Palette.tsx': [
    PALETTE,
    Array(6).fill('eslint-js(no-restricted-syntax)'),
  ],
  'packages/webview/src/pages/colour.ts': [VSCODE_VAR, ['eslint-js(no-restricted-syntax)']],
  'scripts/probe.mjs': [
    'export const name = process.argv[2] ?? undeclaredName;\n',
    ['eslint-js(no-undef)'],
  ],
  // What must pass: a primitive owns the raw variables, a stand-in in a test is
  // nobody's control, a reason turns a rule off, a token is no fixed shade.
  'packages/webview/src/components/ui/colour.ts': [VSCODE_VAR, []],
  'packages/webview/src/pages/Access.test.tsx': [
    'export const StandIn = ({ on }: { on: () => void }) => <div onClick={on}>x</div>;\n',
    [],
  ],
  'packages/webview/src/pages/Reason.tsx': [
    [
      'export const Reason = () => (',
      '  // eslint-disable-next-line a11y/no-autofocus -- the only field of a dialog opened on purpose.',
      '  <input aria-label="x" autoFocus />',
      ');',
      '',
    ].join('\n'),
    [],
  ],
  'packages/webview/src/pages/tokens.ts': [
    "export const accent = 'text-status-error bg-hue-amber/20 border-2 text-2xl ring-offset-2 bg-forge/20';\n",
    [],
  ],
  'packages/extension/src/awaited.ts': [
    "import { readFile } from 'node:fs/promises';\nexport const probe = async (): Promise<string> => readFile('x', 'utf8');\n",
    [],
  ],
};

let dir;
let reports;

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-oxlint-'));
  const linkModules = (at) =>
    symlinkSync(join(root, at, 'node_modules'), join(dir, at, 'node_modules'), 'junction');
  for (const [file, [text]] of Object.entries(PLANTED)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  for (const file of [
    'oxlint.config.mts',
    'tsconfig.base.json',
    'packages/tsconfig.json',
    ...['extension', 'shared', 'webview'].map((name) => `packages/${name}/tsconfig.json`),
  ]) {
    cpSync(join(root, file), join(dir, file));
  }
  for (const at of ['.', 'packages/extension', 'packages/shared', 'packages/webview']) {
    linkModules(at);
  }
  const run = spawnSync(process.execPath, [oxlint, '-f', 'json', '.'], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.equal(run.status, 1, `oxlint exited ${run.status}: ${run.stdout}${run.stderr}`);
  reports = new Map(Object.keys(PLANTED).map((file) => [file, []]));
  for (const { filename, code } of JSON.parse(run.stdout).diagnostics) {
    const file = filename.replaceAll('\\', '/');
    assert.ok(reports.has(file), `a report on ${file}, which this gate did not plant: ${code}`);
    reports.get(file).push(code);
  }
});

after(() => {
  // The links go first by themselves: `rmSync` unlinks them, never what they name.
  if (dir) rmSync(dir, { recursive: true, force: true });
});

for (const [file, [, expected]] of Object.entries(PLANTED)) {
  const what = expected.length === 0 ? 'passes' : `is refused for ${[...new Set(expected)]}`;
  test(`${file} ${what}`, () => {
    assert.deepEqual(reports.get(file).toSorted(), expected);
  });
}
