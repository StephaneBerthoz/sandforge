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
 * - every error class the modules sync, seed, forge, frozendataset and
 *   dataops export — one that extends `Error`, or a class that does — is
 *   played by a row (`refusalClass: '<Class>'`), exempted as a refusal no
 *   table plays (`EXEMPT_REFUSAL_CLASSES`), or named no refusal
 *   (`NOT_REFUSAL_CLASSES`), with why, and in one of the three alone; a class
 *   whose name says it refuses (`Refused`, `Refusal`, `Gate`, `Guard`,
 *   `Exceeded`, `NotPassed`) is never named no refusal; a name no module
 *   exports is in none. Read by those words alone, 11 of the 41 were found:
 *   a reload refused before it wrote, a load's configuration, a sample past
 *   what it holds were refusals no row played and no exemption named;
 * - each script ends an error thrown out of its `main` as the helper ends a
 *   run in this process;
 * - the codes the "Exit codes" of each script's `--help` lists are codes of
 *   the table of `cli/exitCodes.ts`, and it lists each code its source ends
 *   with: 2, 3, 4, and those of the stop signals;
 * - each script that says what a run would do without doing it — under
 *   `--dry-run`, `--plan-only`, `--estimate` or `--preview` — ends that on
 *   the code `dryRunExit` gives it, 1 as soon as the run would be refused, or
 *   is named in `DRY_RUN_EXIT_APART` with why it does not.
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

/** The errors of the language a class may extend. */
const LANGUAGE_ERRORS = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'AggregateError',
]);

/**
 * The classes of `classes` that are errors: each that extends one of the
 * language's, a class named as an error (`SfSessionError`), or one that is
 * itself an error here.
 */
export function errorClassesOf(classes) {
  const errors = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const { name, parent } of classes) {
      if (errors.has(name)) continue;
      if (LANGUAGE_ERRORS.has(parent) || /Error$/.test(parent) || errors.has(parent)) {
        errors.add(name);
        grew = true;
      }
    }
  }
  return errors;
}

/**
 * Each error class neither played, exempted nor named no refusal, each named
 * in two of them, each named no refusal whose name says it refuses, and each
 * name no module exports as an error class, as a line.
 */
export function unaccountedOf(errors, refusing, { played, exempt, notRefusal }) {
  const said = [];
  for (const name of [...errors].sort()) {
    const lists = [
      played.has(name) && 'a row plays it',
      exempt.has(name) && 'EXEMPT_REFUSAL_CLASSES exempts it',
      notRefusal.has(name) && 'NOT_REFUSAL_CLASSES names it no refusal',
    ].filter(Boolean);
    if (lists.length === 0) {
      said.push(
        `${name}: no row plays it, EXEMPT_REFUSAL_CLASSES does not say why no table does, ` +
          'and NOT_REFUSAL_CLASSES does not say why it is no refusal',
      );
    } else if (lists.length > 1) {
      said.push(`${name}: ${lists.join(', and ')}`);
    }
    if (notRefusal.has(name) && refusing.has(name)) {
      said.push(`${name}: its name says it refuses, and NOT_REFUSAL_CLASSES names it no refusal`);
    }
  }
  for (const name of [...new Set([...played, ...exempt, ...notRefusal])].sort()) {
    if (!errors.has(name)) said.push(`${name}: no module exports an error class of that name`);
  }
  return said;
}

/** The classes the rows of a table play. */
export function playedClassesOf(text) {
  return [...text.matchAll(/refusalClass: '(\w+)'/g)].map(([, name]) => name);
}

/** The classes `EXEMPT_REFUSAL_CLASSES`, or another such object, names, by its keys. */
export function exemptClassesOf(text, object = 'EXEMPT_REFUSAL_CLASSES') {
  const start = text.indexOf(`export const ${object}:`);
  if (start === -1) return [];
  const body = text.slice(text.indexOf('{', start), text.indexOf('\n};', start));
  return [...body.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name);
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
 * The scripts whose help lists no exit code, each with why. Any other help
 * the gate reads no code in fails it: a heading renamed or taken out, which
 * left a help compared with nothing, was counted as one that held. The MCP
 * server's lists its own, and those of the scripts its tools run, which its
 * answers say.
 */
export const HELP_WITHOUT_EXIT_CODES = {};

/**
 * How the codes of a script's help stand against its source and the table,
 * each gap as a line; a help whose "Exit codes" lists none is one, unless
 * the script is named in {@link HELP_WITHOUT_EXIT_CODES}.
 */
export function exitCodeGapsOf(name, help, source, table) {
  const listed = helpExitCodesOf(help);
  if (listed.size === 0) {
    return Object.hasOwn(HELP_WITHOUT_EXIT_CODES, name)
      ? []
      : [`${name}: its help lists no code under "Exit codes", where the gate reads them`];
  }
  const gaps = [];
  for (const code of [...listed].sort((a, b) => a - b)) {
    if (!table.has(code)) gaps.push(`${name}: its help lists ${code}, which exitCodes.ts does not`);
  }
  for (const code of [...endedWithOf(source)].sort((a, b) => a - b)) {
    if (!listed.has(code)) gaps.push(`${name}: it ends with ${code}, which its help does not list`);
  }
  return gaps;
}

/** The flags under which a script says what a run would do, and writes nothing. */
const SAYS_WITHOUT_DOING = ['--dry-run', '--plan-only', '--estimate', '--preview'];

/**
 * The scripts that take such a flag and do not call `dryRunExit`, each with
 * why. Any other fails the gate: four commands ended on 0 a dry run whose
 * real run would be refused, six on 1, each deciding on its own.
 */
export const DRY_RUN_EXIT_APART = {
  'sandforge-audit': 'it runs nothing: it names the flag in the line that takes a run back',
  'sandforge-compare':
    'its dry run sends nothing and says its line; a target it may not deploy to is refused before',
  'sandforge-mcp': 'it gives the flag to the scripts its tools run, whose codes its answers read',
  'sandforge-pipeline':
    'its dry run is refused as its run is, exit 2, and a step that would fail ends it on 1',
};

/** The flags of {@link SAYS_WITHOUT_DOING} a source names as a word of a line. */
export function saysWithoutDoingOf(text) {
  return SAYS_WITHOUT_DOING.filter((flag) => text.includes(`'${flag}'`));
}

/**
 * How a script's dry run stands against the one helper that gives its exit
 * code, each gap as a line: a script that takes such a flag and does not call
 * it, one named apart that calls it or takes no such flag.
 */
export function dryRunExitGapsOf(name, source, apart = DRY_RUN_EXIT_APART) {
  const flags = saysWithoutDoingOf(source);
  const calls = /\bdryRunExit\(/.test(source);
  if (Object.hasOwn(apart, name)) {
    if (flags.length === 0) return [`${name}: named apart, and it takes no such flag`];
    return calls ? [`${name}: named apart, and it calls dryRunExit`] : [];
  }
  if (flags.length === 0 || calls) return [];
  return [
    `${name}: it takes ${flags.join(' and ')}, and does not end it on the code of dryRunExit ` +
      '(cli/exitCodes.ts), 1 as soon as the run would be refused',
  ];
}

/**
 * A finding named by the plan of the work it came from — the number of a
 * batch of it, then of the finding —, which a reader of the public
 * repository cannot look up: a row says what it finds.
 */
const PLAN_NAME = /\bL\d+-C\d+\b/g;

/** Each place `text` names a finding by its plan's name, as `<file>:<line>: <name>`. */
export function planNamesIn(file, text) {
  return text
    .split('\n')
    .flatMap((line, at) =>
      [...line.matchAll(PLAN_NAME)].map(([name]) => `${file}:${at + 1}: ${name}`),
    );
}

test('the tables and the helper say each finding in words, never by a name of the plan it came from', () => {
  const files = [
    ...COMMANDS.map((command) => join(cli, `sandforge-${command}.refusalContract.test.ts`)),
    join(cli, 'testing', 'refusalContract.ts'),
    join(cli, 'testing', 'refusalContract.test.ts'),
  ];

  // Put together, so that this file says none.
  const [first, second] = [['L1', 'C11'].join('-'), ['L1', 'C12'].join('-')];
  assert.deepEqual(
    planNamesIn('x.ts', `// Finding ${first}, and ${second}: the plan refuses\n// a plan, step 2`),
    [`x.ts:1: ${first}`, `x.ts:1: ${second}`],
  );
  assert.deepEqual(
    files.flatMap((path) => planNamesIn(path.slice(root.length + 1), readFileSync(path, 'utf8'))),
    [],
  );
});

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

test('every error class the modules export is played by a row, exempted, or named no refusal, with why', () => {
  const classes = MODULES.flatMap((module) =>
    sourcesUnder(join(extension, 'src', 'modules', module)).flatMap((path) =>
      exportedClasses(readFileSync(path, 'utf8')),
    ),
  );
  const errors = errorClassesOf(classes);
  const refusing = refusalClassesOf(classes);
  const played = new Set(
    COMMANDS.flatMap((command) =>
      playedClassesOf(
        readFileSync(join(cli, `sandforge-${command}.refusalContract.test.ts`), 'utf8'),
      ),
    ),
  );
  const helper = readFileSync(join(cli, 'testing', 'refusalContract.ts'), 'utf8');
  const exempt = new Set(exemptClassesOf(helper));
  const notRefusal = new Set(exemptClassesOf(helper, 'NOT_REFUSAL_CLASSES'));

  // Named by what they say, the refusals were 11 of the 41 error classes:
  // a reload refused before it wrote, a load's configuration, the salt of a
  // pseudonymization, a sample past what it holds went unread.
  assert.ok(errors.size >= 40, `only ${errors.size} error classes found: the scan reads nothing`);
  assert.ok(refusing.size >= 10, `only ${refusing.size} of them say they refuse`);
  assert.deepEqual(unaccountedOf(errors, refusing, { played, exempt, notRefusal }), []);
});

test('each script that says what a run would do ends on the code of dryRunExit, or is named apart with why', () => {
  const flag = "args.includes('--dry-run')";
  const [gap] = dryRunExitGapsOf('sandforge-new', flag, {});
  assert.match(gap, /^sandforge-new: it takes --dry-run, and does not end it on the code/);
  assert.deepEqual(dryRunExitGapsOf('sandforge-new', `${flag}; dryRunExit(refusals)`, {}), []);
  assert.deepEqual(dryRunExitGapsOf('sandforge-new', flag, { 'sandforge-new': 'why' }), []);
  assert.deepEqual(dryRunExitGapsOf('sandforge-new', '', { 'sandforge-new': 'why' }), [
    'sandforge-new: named apart, and it takes no such flag',
  ]);
  assert.deepEqual(
    dryRunExitGapsOf('sandforge-new', `${flag}; dryRunExit(refusals)`, { 'sandforge-new': 'why' }),
    ['sandforge-new: named apart, and it calls dryRunExit'],
  );

  const names = scripts();
  for (const name of Object.keys(DRY_RUN_EXIT_APART)) {
    assert.ok(names.includes(name), `${name}: named apart, and no script has that name`);
  }
  const takes = names.filter((name) => saysWithoutDoingOf(scriptSourceOf(name)).length > 0);
  assert.ok(
    takes.length >= 12,
    `only ${takes.join(', ')} take such a flag: the scan reads nothing`,
  );
  assert.deepEqual(
    names.flatMap((name) => dryRunExitGapsOf(name, scriptSourceOf(name))),
    [],
  );
});

test('each script ends an error thrown out of its main as the helper ends a run in this process', () => {
  const thrown =
    /main\(\)\s*\.then\(\(\) => process\.exit\((?:process\.exitCode \?\? 0)?\)\)\s*\.catch\(\(err: unknown\) => \{\s*process\.stderr\.write\(`\$\{saidThrown\(err\)\}\\n`\);\s*process\.exit\(1\);/;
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
    /main\(\)\s*\.then\(\(\) => process\.exit\(process\.exitCode \?\? 0\)\)\s*\.catch\(\(err: unknown\) => \{\s*const end = endOfAThrow\(err\);\s*process\.stderr\.write\(`\$\{saidLines\(end\.line\)\}\\n`\);\s*process\.exit\(end\.exitCode\);/,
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

test('reads every error class, whatever its name says, by the class it extends', () => {
  const classes = exportedClasses(
    [
      'export class ReloadTakesAlongError extends Error {',
      'export class SampleTooLarge extends Error {',
      'export class SyncRunFailure extends Error {',
      'export class SyncRunRefused extends SyncRunFailure {',
      'export class SessionGone extends SfSessionError {',
      'export class ForgeOrchestrator extends TypedEventEmitter {',
    ].join('\n'),
  );

  assert.deepEqual([...errorClassesOf(classes)].sort(), [
    'ReloadTakesAlongError',
    'SampleTooLarge',
    'SessionGone',
    'SyncRunFailure',
    'SyncRunRefused',
  ]);
});

test('names an error class in no list, one in two, a refusal named none, and a name no module exports', () => {
  assert.deepEqual(
    unaccountedOf(
      new Set([
        'ForgeRunGateError',
        'ReloadTakesAlongError',
        'SyncRunRefused',
        'WriteCancelledError',
      ]),
      new Set(['ForgeRunGateError', 'SyncRunRefused']),
      {
        played: new Set(['ForgeRunGateError', 'SyncRunRefused', 'GoneError']),
        exempt: new Set(['SyncRunRefused']),
        notRefusal: new Set(['ForgeRunGateError', 'WriteCancelledError']),
      },
    ),
    [
      'ForgeRunGateError: a row plays it, and NOT_REFUSAL_CLASSES names it no refusal',
      'ForgeRunGateError: its name says it refuses, and NOT_REFUSAL_CLASSES names it no refusal',
      'ReloadTakesAlongError: no row plays it, EXEMPT_REFUSAL_CLASSES does not say why no table ' +
        'does, and NOT_REFUSAL_CLASSES does not say why it is no refusal',
      'SyncRunRefused: a row plays it, and EXEMPT_REFUSAL_CLASSES exempts it',
      'GoneError: no module exports an error class of that name',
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
  const both = [
    'export const EXEMPT_REFUSAL_CLASSES: Readonly<Record<string, string>> = {',
    "  MuteRefusedError: 'x',",
    '};',
    'export const NOT_REFUSAL_CLASSES: Readonly<Record<string, string>> = {',
    "  WriteCancelledError: 'a cancel',",
    '};',
  ].join('\n');
  assert.deepEqual(exemptClassesOf(both, 'NOT_REFUSAL_CLASSES'), ['WriteCancelledError']);
  assert.deepEqual(exemptClassesOf(both), ['MuteRefusedError']);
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

test('names a help whose "Exit codes" it cannot read, unless the script is one named with why', () => {
  const table = new Set([0, 1, 2]);
  const renamed = 'Exit status: 0 done; 2 a bad line\n`';

  assert.deepEqual(exitCodeGapsOf('sandforge-x', renamed, 'process.exit(2)', table), [
    'sandforge-x: its help lists no code under "Exit codes", where the gate reads them',
  ]);
  // The MCP server's help lists its codes: named no longer, it is read as any.
  assert.deepEqual(exitCodeGapsOf('sandforge-mcp', renamed, 'process.exit(2)', table), [
    'sandforge-mcp: its help lists no code under "Exit codes", where the gate reads them',
  ]);
  for (const why of Object.values(HELP_WITHOUT_EXIT_CODES)) assert.ok(why.length > 40, why);
});
