/**
 * A test, or a wait, that gives itself less time than those that say nothing.
 *
 * A limit names what hangs; it does not time the machine. The packages give
 * each test a minute, three on Windows, and each wait fifteen seconds
 * (`vitest.config.ts`, `src/test/setup.ts`). A limit written by hand below
 * that was once more than the default: the default rose past it, and the tests
 * given more time than the others were left with the least, thirty seconds on a
 * Windows runner where the test beside them had three minutes. The tests that
 * needed time are the first a busy machine fails there.
 *
 * So a limit is written only above the default, on every system: through
 * `paced(…)` in the extension, whose default is longer on Windows. A wait made
 * to run out says so, by `expect(vi.waitFor(…)).rejects`.
 *
 * It reads numbers, sums and products of them, `paced(…)`, and the constants of
 * the test file. A limit written otherwise is not judged.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SYSTEMS = ['linux', 'win32'];

/** What Vitest calls with a limit of its own. */
const TIMED = new Set([
  'it',
  'test',
  'describe',
  'beforeAll',
  'beforeEach',
  'afterAll',
  'afterEach',
]);
/** The waits `src/test/setup.ts` makes patient. */
const WAITS = /^(?:vi\.waitFor|vi\.waitUntil|waitFor|(?:.*\.)?find(?:All)?By[A-Z]\w*)$/;

const parse = (name, text) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
const parsed = (path) => parse(path, readFileSync(join(ROOT, path), 'utf8'));

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** What each constant of a file is given, by its name; none of a name given twice. */
function constantsOf(source) {
  const constants = new Map();
  walk(source, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      constants.set(name, constants.has(name) ? undefined : node.initializer);
    }
  });
  return constants;
}

const PACE = constantsOf(parsed('packages/extension/src/test/runnerPace.ts')).get('RUNNER_PACE');

/** How many milliseconds `node` says on `system`, or undefined where it is not read. */
function millisecondsOf(node, system, constants) {
  const read = (each) => millisecondsOf(each, system, constants);
  if (node === undefined) return undefined;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isParenthesizedExpression(node)) return read(node.expression);
  if (ts.isIdentifier(node)) return read(constants.get(node.text));
  if (ts.isConditionalExpression(node)) {
    if (node.condition.getText() !== "process.platform === 'win32'") return undefined;
    return read(system === 'win32' ? node.whenTrue : node.whenFalse);
  }
  if (ts.isCallExpression(node) && node.expression.getText() === 'paced') {
    return read(node.arguments[0]) * read(PACE);
  }
  if (ts.isBinaryExpression(node)) {
    const [left, right] = [read(node.left), read(node.right)];
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right;
    if (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right;
  }
  return undefined;
}

/** The value of `name` in the object literal `node`. */
const given = (node, name) =>
  node.properties.find((property) => property.name?.getText() === name)?.initializer;

/** `it` of `it.skipIf(…)`, of `it.each(…)(…)` and of `it.each`…`(…)`. */
function calledBy(expression) {
  let node = expression;
  while (!ts.isIdentifier(node)) {
    if (ts.isTaggedTemplateExpression(node)) node = node.tag;
    else if (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node))
      node = node.expression;
    else return undefined;
  }
  return node.text;
}

/** Whether the test expects the wait `node` to run out. */
const runsOut = (node) =>
  ts.isCallExpression(node.parent) &&
  node.parent.expression.getText() === 'expect' &&
  ts.isPropertyAccessExpression(node.parent.parent) &&
  node.parent.parent.name.text === 'rejects';

/** The limits a test file writes by hand: of a test, a hook or a suite, and of a wait. */
function limitsOf(source) {
  const limits = [];
  walk(source, (node) => {
    if (!ts.isCallExpression(node)) return;
    const called = node.expression.getText().replace(/\s+/g, '');
    const wait = WAITS.test(called);
    if (wait ? runsOut(node) : !TIMED.has(calledBy(node.expression) ?? '')) return;
    node.arguments.forEach((argument, at) => {
      if (ts.isObjectLiteralExpression(argument)) {
        const limit = given(argument, 'timeout');
        if (limit !== undefined) limits.push({ wait, limit });
        return;
      }
      const last = node.arguments[at - 1];
      if (last !== undefined && (wait || ts.isFunctionLike(last))) {
        limits.push({ wait, limit: argument });
      }
    });
  });
  return limits;
}

/** The limits of `source` below `defaults`, `{ test, wait }` by system, a line for each. */
function belowDefault(source, defaults) {
  const constants = constantsOf(source);
  return limitsOf(source).flatMap(({ wait, limit }) => {
    for (const system of SYSTEMS) {
      const least = defaults[system][wait ? 'wait' : 'test'];
      const ms = millisecondsOf(limit, system, constants);
      if (ms < least) {
        const { line } = source.getLineAndCharacterOfPosition(limit.getStart());
        const what = wait ? 'a wait' : 'a test';
        return [
          `${source.fileName}:${line + 1}: ${ms} ms on ${system}, where ${what} that says nothing has ${least}`,
        ];
      }
    }
    return [];
  });
}

/** What a run of `config` gives a test, and a wait where `setup` makes them patient. */
function defaultsOf(config, setup) {
  let limit;
  walk(parsed(config), (node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === 'testTimeout') {
      limit = node.initializer;
    }
  });
  const patient = setup && constantsOf(parsed(setup)).get('PATIENT');
  return Object.fromEntries(
    SYSTEMS.map((system) => [
      system,
      {
        test: millisecondsOf(limit, system, new Map()),
        wait: patient && millisecondsOf(given(patient, 'timeout'), system, new Map()),
      },
    ]),
  );
}

/** Each run of Vitest: the folders of its tests, its configuration, its set-up. */
const RUNS = [
  { of: ['docs', 'ci-examples'], config: 'vitest.config.ts' },
  { of: ['packages/shared/src'], config: 'packages/shared/vitest.config.ts' },
  ...['extension', 'webview'].map((name) => ({
    of: ['src', 'cli', 'tools'].map((folder) => `packages/${name}/${folder}`),
    config: `packages/${name}/vitest.config.ts`,
    setup: `packages/${name}/src/test/setup.ts`,
  })),
];

/** The test files of `folders`, those not committed yet included. */
function testFiles(folders) {
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...folders],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return listed
    .split('\0')
    .filter((path) => /\.test\.tsx?$/.test(path) && existsSync(join(ROOT, path)));
}

for (const { of, config, setup } of RUNS) {
  test(`no test under ${of.join(', ')} gives itself, or a wait, less time than ${config} does`, () => {
    const defaults = defaultsOf(config, setup);
    for (const system of SYSTEMS) {
      assert.ok(defaults[system].test >= 60_000, `no limit read in ${config}`);
      if (setup) assert.ok(defaults[system].wait >= 15_000, `no wait read in ${setup}`);
    }
    const files = testFiles(of);
    assert.ok(files.length > 0);
    assert.deepEqual(
      files.flatMap((path) => belowDefault(parsed(path), defaults)),
      [],
      'Drop the limit, or write one above the default (paced(…) in the extension).',
    );
  });
}

test('names a limit below the default however it is written, and no other', () => {
  const defaults = {
    linux: { test: 60_000, wait: 15_000 },
    win32: { test: 180_000, wait: 15_000 },
  };
  const named = (text) => belowDefault(parse('a.test.ts', text), defaults).length;
  for (const text of [
    "it('a', () => {}, 30_000);",
    "it('a', async function () {}, 20_000);",
    "it('a', { timeout: 30_000 }, () => {});",
    "describe('a', { timeout: 30_000 }, () => {});",
    "it.each([1])('a', () => {}, 30_000);",
    "it.skipIf(posix).each`x ${1}`('a', () => {}, 30_000);",
    'beforeAll(() => {}, 30_000);',
    "const MOST = 10_000 + 2 * 10_000;\nit('a', () => {}, MOST);",
    "it('a', () => {}, paced(30_000));",
    // A minute is the default on Linux, and a third of it on Windows.
    "it('a', () => {}, 60_000);",
    "it('a', () => {}, 120_000);",
    'await vi.waitFor(() => done(), { timeout: 5_000 });',
    'await vi.waitUntil(() => done(), 5_000);',
    'await waitFor(() => done(), { timeout: 5_000 });',
    "await screen.findByTestId('a', {}, { timeout: 5_000 });",
  ]) {
    assert.equal(named(text), 1, text);
  }
  for (const text of [
    "it('a', () => {});",
    "it('a', () => {}, paced(60_000));",
    "it('a', () => {}, 180_000);",
    "it('a', () => {}, mostOf(3));",
    "it.each([[30_000]])('a', () => {});",
    'await vi.waitFor(() => done(), { interval: 5 });',
    'await vi.waitFor(() => done(), { timeout: 20_000 });',
    'await expect(vi.waitFor(() => done(), { timeout: 50 })).rejects.toThrow();',
    'await expect(vi.waitUntil(() => done(), 50)).rejects.toThrow();',
    "exec('sf', { timeout: 5_000 });",
    'await runs.waitFor(1, 5);',
  ]) {
    assert.equal(named(text), 0, text);
  }
});
