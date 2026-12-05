/**
 * Gate: the refusals of the command lines are played whole, and their help
 * says the exit codes they end with.
 *
 * `packages/extension/cli/testing/refusalContract.ts` plays each refusal a
 * command meets before its first write four ways — a dry run and a real run,
 * each with and without `--json` — and holds the four to the contract a
 * pipeline reads: the exit code, the JSON on stdout, the `refused (CODE): …`
 * line, no record Id, nothing written. A table per command lists them, in
 * `cli/sandforge-<command>.refusalContract.test.ts`. The gates of the 1.88.0
 * found the contract broken where each test held one part of it.
 *
 * Here:
 * - each of the six commands has its table;
 * - every class the modules sync, seed, forge, frozendataset and dataops
 *   export for a refusal — its name says it refuses (`Refused`, `Refusal`,
 *   `Gate`, `Guard`, `Exceeded`, `NotPassed`), or it extends one that does —
 *   is played by a row (`refusalClass: '<Class>'`) or exempted with why
 *   (`EXEMPT_REFUSAL_CLASSES`); a name no module exports is neither;
 * - each script ends an error thrown out of its `main` as the helper ends a
 *   run in this process;
 * - the codes the "Exit codes" of each script's `--help` lists are codes of
 *   the table of `cli/exitCodes.ts`, and it lists each code its source ends
 *   with: 2, 3, 4, and those of the stop signals.
 *
 * Run: node --test scripts/cli-refusal-contract.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extension = join(root, 'packages', 'extension');
const cli = join(extension, 'cli');

/** The commands whose refusals a table plays. */
export const COMMANDS = ['sync', 'seed', 'clone', 'frozen', 'dataops', 'env'];

/** The modules whose refusal classes a table plays, or exempts. */
export const MODULES = ['sync', 'seed', 'forge', 'frozendataset', 'dataops'];

/** The words of a class's name that say it refuses. */
const REFUSING_NAME = /Refus|Gate|Guard|Exceeded|NotPassed/;

/** Every `.ts` file under `dir`, but tests. */
function sourcesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourcesUnder(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

/** The classes a source exports, each with the class it extends. */
export function exportedClasses(text) {
  return [...text.matchAll(/^export class (\w+) extends (\w+)/gm)].map(([, name, parent]) => ({
    name,
    parent,
  }));
}

/** The classes of `classes` that refuse: by their name, or by the class they extend. */
export function refusalClassesOf(classes) {
  const refusing = new Set(
    classes.filter(({ name }) => REFUSING_NAME.test(name)).map((c) => c.name),
  );
  let grew = true;
  while (grew) {
    grew = false;
    for (const { name, parent } of classes) {
      if (!refusing.has(name) && refusing.has(parent)) {
        refusing.add(name);
        grew = true;
      }
    }
  }
  return refusing;
}

/** The classes the rows of a table play. */
export function playedClassesOf(text) {
  return [...text.matchAll(/refusalClass: '(\w+)'/g)].map(([, name]) => name);
}

/** The classes `EXEMPT_REFUSAL_CLASSES` exempts, by the keys of its object. */
export function exemptClassesOf(text) {
  const start = text.indexOf('export const EXEMPT_REFUSAL_CLASSES');
  if (start === -1) return [];
  const body = text.slice(text.indexOf('{', start), text.indexOf('\n};', start));
  return [...body.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name);
}

/** Each class that refuses and is neither played nor exempted, and each name that is no such class, as a line. */
export function unplayedOf(refusing, played, exempt) {
  const said = [];
  for (const name of [...refusing].sort()) {
    if (!played.has(name) && !exempt.has(name)) {
      said.push(`${name}: no row of a table plays it, and EXEMPT_REFUSAL_CLASSES does not say why`);
    }
    if (played.has(name) && exempt.has(name)) {
      said.push(`${name}: a row plays it, and EXEMPT_REFUSAL_CLASSES exempts it too`);
    }
  }
  for (const name of [...new Set([...played, ...exempt])].sort()) {
    if (!refusing.has(name))
      said.push(`${name}: no module exports a class of that name that refuses`);
  }
  return said;
}

/** The codes of the table at the head of `exitCodes.ts`: ` *   0  …`, ` *   129, 130, 143  …`. */
export function exitTableOf(text) {
  const head = text.slice(0, text.indexOf('*/'));
  return new Set(
    [...head.matchAll(/^ \* {3}((?:\d+, )*\d+) {2}/gm)].flatMap(([, codes]) =>
      codes.split(', ').map(Number),
    ),
  );
}

/**
 * The codes the "Exit codes" of a help lists: each that opens a clause of
 * it — after its colon, a semicolon, a comma, a parenthesis or at the start
 * of a line —,
 * followed by the words that say what it means.
 */
export function helpExitCodesOf(text) {
  const codes = new Set();
  for (const heading of text.matchAll(/Exit codes(?: of [^:\n]*)?:/g)) {
    const rest = text.slice(heading.index + heading[0].length);
    const end = rest.search(/\n\s*\n|`/);
    const section = end === -1 ? rest : rest.slice(0, end);
    for (const [, listed] of section.matchAll(
      /(?:^|[:;,(]|\n)\s*((?:\d{1,3},\s*)*\d{1,3})(?=\s+[a-zA-Z(-])/g,
    )) {
      for (const code of listed.split(/,\s*/)) codes.add(Number(code));
    }
  }
  return codes;
}

/** The codes a script's source ends with, beside 0 and 1: what its help must list. */
export function endedWithOf(text) {
  const codes = new Set();
  if (/process\.exit\(2\)|\bNO_TERMINAL_EXIT\b|\brefuseUnreadArguments\b/.test(text)) codes.add(2);
  if (/\b(PARTIAL_EXIT|RECORDS_LEFT_EXIT|restoreExitCode)\b|process\.exit\(3\)/.test(text)) {
    codes.add(3);
  }
  if (/\bUNSTABLE_EXIT\b|process\.exit\(4\)/.test(text)) codes.add(4);
  if (/\b(onStopSignal|stopExitCode)\b/.test(text))
    for (const code of [129, 130, 143]) codes.add(code);
  return codes;
}

/** A script's source: its file, and the folder of its own modules when it has one (`clone/`). */
function scriptSourceOf(name) {
  const own = join(cli, name.replace(/^sandforge-/, ''));
  return [
    readFileSync(join(cli, `${name}.ts`), 'utf8'),
    ...(name !== 'sandforge-env' && existsSync(own)
      ? sourcesUnder(own).map((path) => readFileSync(path, 'utf8'))
      : []),
  ].join('\n');
}

/** The scripts of the command line, by name: `sandforge-sync`. */
function scripts() {
  return readdirSync(cli)
    .filter((name) => /^sandforge-[a-z]+\.ts$/.test(name))
    .map((name) => name.replace(/\.ts$/, ''));
}

/**
 * How the codes of a script's help stand against its source and the table,
 * each gap as a line; a script whose help has no "Exit codes" says nothing.
 */
export function exitCodeGapsOf(name, help, source, table) {
  const listed = helpExitCodesOf(help);
  if (listed.size === 0) return [];
  const gaps = [];
  for (const code of [...listed].sort((a, b) => a - b)) {
    if (!table.has(code)) gaps.push(`${name}: its help lists ${code}, which exitCodes.ts does not`);
  }
  for (const code of [...endedWithOf(source)].sort((a, b) => a - b)) {
    if (!listed.has(code)) gaps.push(`${name}: it ends with ${code}, which its help does not list`);
  }
  return gaps;
}

test('each of the six commands has its table of refusals, played by the helper', () => {
  for (const command of COMMANDS) {
    const path = join(cli, `sandforge-${command}.refusalContract.test.ts`);
    assert.ok(existsSync(path), `${path}: no table of the refusals of ${command}`);
    const text = readFileSync(path, 'utf8');
    assert.match(text, /playRefusal\(/, `${path}: its rows are not played by playRefusal`);
    assert.match(
      text,
      /expect\(breaches\)\.toEqual\(row\.known \?\? \[\]\)/,
      `${path}: its rows hold no contract`,
    );
  }
});

test('every refusal class the modules export is played by a row, or exempted with why', () => {
  const classes = MODULES.flatMap((module) =>
    sourcesUnder(join(extension, 'src', 'modules', module)).flatMap((path) =>
      exportedClasses(readFileSync(path, 'utf8')),
    ),
  );
  const refusing = refusalClassesOf(classes);
  const played = new Set(
    COMMANDS.flatMap((command) =>
      playedClassesOf(
        readFileSync(join(cli, `sandforge-${command}.refusalContract.test.ts`), 'utf8'),
      ),
    ),
  );
  const exempt = new Set(
    exemptClassesOf(readFileSync(join(cli, 'testing', 'refusalContract.ts'), 'utf8')),
  );

  assert.ok(
    refusing.size >= 10,
    `only ${refusing.size} refusal classes found: the scan reads nothing`,
  );
  assert.deepEqual(unplayedOf(refusing, played, exempt), []);
});

test('each script ends an error thrown out of its main as the helper ends a run in this process', () => {
  const thrown =
    /main\(\)\s*\.then\(\(\) => process\.exit\((?:process\.exitCode \?\? 0)?\)\)\s*\.catch\(\(err: unknown\) => \{\s*process\.stderr\.write\(`\$\{err instanceof Error \? err\.message : String\(err\)\}\\n`\);\s*process\.exit\(1\);/;
  for (const command of COMMANDS.filter((c) => c !== 'clone')) {
    const text = readFileSync(join(cli, `sandforge-${command}.ts`), 'utf8');
    assert.match(
      text,
      /holdOutputWhole\(\);\s*main\(\)/,
      `sandforge-${command}.ts: its entry changed`,
    );
    assert.match(
      text,
      thrown,
      `sandforge-${command}.ts: an error out of main no longer ends on its message and exit 1`,
    );
  }
  const clone = readFileSync(join(cli, 'sandforge-clone.ts'), 'utf8');
  assert.match(
    clone,
    /main\(\)\.catch\(\(err: unknown\) => \{\s*const end = endOfAThrow\(err\);\s*process\.stderr\.write\(`\$\{end\.line\}\\n`\);\s*process\.exit\(end\.exitCode\);/,
    'sandforge-clone.ts: an error out of main no longer ends as endOfAThrow says',
  );
  const table = readFileSync(join(cli, 'sandforge-clone.refusalContract.test.ts'), 'utf8');
  assert.match(
    table,
    /endingAs\(main, endOfAThrow\)/,
    'the clone’s table does not end its runs as the clone does',
  );
});

test('the exit codes each script’s help lists are the table’s, and list every code it ends with', () => {
  const table = exitTableOf(readFileSync(join(cli, 'exitCodes.ts'), 'utf8'));
  assert.deepEqual(
    [...table].sort((a, b) => a - b),
    [0, 1, 2, 3, 4, 129, 130, 143],
  );
  const gaps = scripts().flatMap((name) => {
    const source = scriptSourceOf(name);
    // The clone's help is in the module that reads its line.
    const help =
      name === 'sandforge-clone' ? readFileSync(join(cli, 'clone', 'args.ts'), 'utf8') : source;
    return exitCodeGapsOf(name, help, source, table);
  });

  assert.deepEqual(gaps, []);
});

test('reads the classes that refuse, by their name or the class they extend', () => {
  const classes = exportedClasses(
    [
      'export class ForgeRunGateError extends Error {',
      'export class SampleDrawInvalid extends ForgeRunGateError {',
      'export class SampleCancelled extends Error {',
      'class LocalRefusedError extends Error {',
    ].join('\n'),
  );

  assert.deepEqual([...refusalClassesOf(classes)], ['ForgeRunGateError', 'SampleDrawInvalid']);
});

test('names a class no row plays, one played and exempted, and a name no module exports', () => {
  assert.deepEqual(
    unplayedOf(
      new Set(['ForgeRunGateError', 'MuteRefusedError', 'SyncRunRefused']),
      new Set(['ForgeRunGateError', 'SyncRunRefused', 'GoneError']),
      new Set(['SyncRunRefused']),
    ),
    [
      'MuteRefusedError: no row of a table plays it, and EXEMPT_REFUSAL_CLASSES does not say why',
      'SyncRunRefused: a row plays it, and EXEMPT_REFUSAL_CLASSES exempts it too',
      'GoneError: no module exports a class of that name that refuses',
    ],
  );
});

test('reads the rows’ classes and the exempted ones', () => {
  assert.deepEqual(playedClassesOf("    refusalClass: 'SyncRunRefused',\n"), ['SyncRunRefused']);
  assert.deepEqual(
    exemptClassesOf(
      [
        'export const EXEMPT_REFUSAL_CLASSES: Readonly<Record<string, string>> = {',
        '  MuteRefusedError:',
        "    'a mute refused ' +",
        "    'needs: x',",
        "  SampleDrawInvalid: 'the same sample',",
        '};',
      ].join('\n'),
    ),
    ['MuteRefusedError', 'SampleDrawInvalid'],
  );
});

test('reads the codes a help lists, in a sentence or a column, and those a source ends with', () => {
  const prose =
    'Exit codes: 0 the run finished, 10 000 records; 1 refused (default: 1000); 2 a bad ' +
    'line; 3 partial; 130 a Ctrl-C stopped it, 143 a SIGTERM, 129 a SIGHUP.\n`;';
  const column = 'Exit codes:\n  0  the clone ran\n  1  refused\n  2  a bad line\n`;';

  assert.deepEqual([...helpExitCodesOf(prose)], [0, 1, 2, 3, 130, 143, 129]);
  assert.deepEqual([...helpExitCodesOf(column)], [0, 1, 2]);
  assert.deepEqual(
    [...endedWithOf('process.exit(2); if (x) process.exit(UNSTABLE_EXIT); onStopSignal(stop);')],
    [2, 4, 129, 130, 143],
  );
  assert.deepEqual(
    exitCodeGapsOf(
      'sandforge-x',
      'Exit codes: 0 done; 5 odd thing\n`',
      'process.exit(PARTIAL_EXIT)',
      new Set([0, 1, 2, 3]),
    ),
    [
      'sandforge-x: its help lists 5, which exitCodes.ts does not',
      'sandforge-x: it ends with 3, which its help does not list',
    ],
  );
});
