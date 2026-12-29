/**
 * A test that holds on Linux and fails on Windows, named on Linux.
 *
 * Five releases in a row (1.81.0, 1.84.0, 1.86.0, 1.87.0, 1.88.0) went out
 * after a last-hour commit that mended tests the Windows leg of CI had turned
 * red, and the same three kinds came back each time:
 * - a file's POSIX mode asserted where Windows keeps none: Node reads 0o666
 *   there, whatever mode the file was written with;
 * - a path in a line to type compared as it is, where the line quotes it:
 *   `typedWord` and `commandLineOf` quote a word with a backslash, or with the
 *   `~` of a runner's `C:\Users\RUNNER~1`, and `typedWord` quotes in double
 *   quotes there, where a POSIX shell takes single ones;
 * - a folder given as `/…` through the environment or a flag, compared as it
 *   was given, where the code resolves it: `resolve('/s')` is `D:\s` on a
 *   runner.
 * Each is written the portable way already somewhere in the package: the mode
 * checked under `process.platform !== 'win32'` or in a test skipped there, the
 * path read through `typedWord(…)` or `commandLineOf([…])`, the folder through
 * `resolve(…)`. A test written the other way is named here by file, line and
 * name, the day it is written rather than on release day.
 *
 * The reading is heuristic:
 * - a path is followed through the test file's own declarations (`const dir =
 *   mkdtempSync(…)`, `file: join(…)`), not through what it imports, and a
 *   name that says it holds one by a word of its own (`journal`, `datasetDir`,
 *   `RUN_FILE`, `lockfile`, not `profile`) is taken at its word, unless the
 *   file gives it a bare file name such as `'case.json'`. Two words in one say
 *   it too, in lowercase, in camelCase and in capitals (`lockfile`,
 *   `runLockfile`, `RUN_LOCKFILE`), a word that only ends like one left out
 *   (`scaffolder`, `xpath`: `PLAIN_WORDS`);
 * - a path after a flag counts as a line to type unless the sentence goes on
 *   to say something of it (`--plan <file> is not JSON`, `could not be
 *   read`), which a message prints as it is, or the line is split into words
 *   as the input of the test;
 * - a word in single quotes counts unless a column of help follows it;
 * - a mode compared whole (`.mode`, not `mode & 0o777`) counts when read from
 *   the file's status, not from the options a fake `fs` was handed: a name
 *   given a status (`const st = statSync(…)`) is one where that very name is
 *   seen, not in another test that gives the same name something else, and a
 *   status a helper of the test returns (`const st = statOf(dir)`) is not read
 *   as one;
 * - a folder counts only as an environment variable or a flag's value written
 *   in the assertion, handed to a function the test imports whose own body
 *   calls `resolve(…)`;
 * - an assertion that a text is not there, or that pins the platform it reads
 *   (`lineOn('linux')`), holds on Windows whatever its quotes.
 *
 * The folder is the kind it sees least. Of the 21 expectations of the package
 * written with `resolve('/…')`, written back as `join('/…')`, it names 10
 * (measured on 05/12, again on 12/12). The other 11 hand the folder over in a
 * way it does not follow:
 * - a function that calls the one that resolves (`journalRootOf`,
 *   `defaultBackupStoreOf`, `envJournalDirOf`), so that a module which reuses
 *   `journalDirOf` is out of its sight;
 * - a folder passed as a plain argument (`auditHostFolderOf('/j', …)`,
 *   `handoffPathOf('/j', …)`, `parseArgs(…, '/work').file`);
 * - a constant (`STORE = resolve('/journal/checkpoints')`);
 * - a folder under a key that names no environment variable (`place: { file:
 *   '/runner/…' }`), or set in a fixture before the assertion
 *   (`frozenResolved()`).
 * Those still fail on the Windows leg of CI, not here.
 *
 * A test this gate names that holds on Windows is the gate's mistake, not the
 * test's: write the line that misled it as a sample of the last test below,
 * among those named none, and narrow the rule that named it until the sample
 * passes and every other sample still does. `KNOWN` holds lines of the
 * product that print a path unquoted, never a mistake of the gate.
 *
 * `WINDOWS_PORTABLE_PACKAGE` names another copy of this package to read, such
 * as a past commit's `src`, `cli` and `tools` laid out by `git archive`: what
 * this gate would have named there.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const OWN_PACKAGE = join(__dirname, '..', '..');
const PACKAGE = process.env['WINDOWS_PORTABLE_PACKAGE'] || OWN_PACKAGE;

/** The three kinds of test that Windows fails, as a finding names them. */
const KINDS = {
  mode: 'a POSIX mode asserted on Windows too, which keeps none',
  typedPath: 'a path after a flag of a line to type, compared unquoted',
  quotedWord: 'a word of a line to type in single quotes, which Windows reads in double ones',
  driveLetter: 'a folder given as /… compared as given, which resolves with a drive letter',
} as const;

type Kind = keyof typeof KINDS;

/**
 * Tests this gate names that Windows passes, because the line they check
 * prints its path unquoted on every system: the test and the line agree, and
 * the line breaks on a folder with a space. Each goes once its line quotes the
 * path with `typedWord`, and the test compares it that way; none is added.
 */
const KNOWN: ReadonlyArray<{ file: string; test: string; kind: Kind }> = [];

/** Calls whose result is a path: Node's own, and the temporary folders of a test. */
const PATH_CALLS = new Set([
  'join',
  'resolve',
  'normalize',
  'dirname',
  'tmpdir',
  'homedir',
  'mkdtemp',
  'mkdtempSync',
  'realpathSync',
  'fileURLToPath',
]);

/**
 * A name that says it holds a path by a word of its own: the whole name
 * (`dir`, `journal`, `store`), its last word in camelCase (`datasetDir`), or
 * in capitals after `_` (`RUN_FILE`). Not `profile` nor `restore`, which only
 * end in the letters of one.
 */
const PATH_NAME =
  /(?:^|_)(?:dir|file|path|folder|store|journal)$|[a-z0-9](?:Dir|File|Path|Folder|Store|Journal)$|(?:^|_)(?:DIR|FILE|PATH|FOLDER|STORE|JOURNAL)$/;

/**
 * The last word of a name: in lowercase or in capitals, whole or after `_`
 * (`lockfile`, `RUN_LOCKFILE`), or in camelCase (`runLockfile`).
 */
const LAST_WORD = /(?:(?:^|_)([a-z][a-z0-9]*|[A-Z][A-Z0-9]*)|(?<=[a-z0-9])([A-Z][a-z][a-z0-9]*))$/;

/**
 * A word made of two, the second a folder, a file or a path (`lockfile`,
 * `writepath`, `subfolder`): bounded to the word, PATH_NAME reads none of
 * them. Not a store nor a journal, whose compounds hold no path in these
 * tests (`restore`, `datastore`).
 */
const COMPOUND_PATH_WORD = /^[a-z][a-z0-9]*(?:dir|file|path|folder)$/;

/**
 * Words that end in the letters of a folder, a file or a path and hold none:
 * plain ones, Node's calls on files and folders, the errors they answer and
 * the expressions that query a document.
 */
const PLAIN_WORDS = new Set(
  (
    'profile defile misfile refile nadir scaffolder manifolder unfolder blindfolder ' +
    'empath telepath psychopath sociopath osteopath homeopath naturopath footpath towpath warpath ' +
    'mkdir readdir rmdir opendir chdir scandir readfile writefile copyfile appendfile openfile ' +
    'mkfile rmfile eisdir enotdir emfile enfile xpath jsonpath'
  ).split(' '),
);

/** Whether a name says it holds a path, by its last word: see PATH_NAME and COMPOUND_PATH_WORD. */
function saysPath(name: string): boolean {
  if (PLAIN_WORDS.has(name.toLowerCase())) return false;
  if (PATH_NAME.test(name)) return true;
  const said = LAST_WORD.exec(name);
  const word = (said?.[1] ?? said?.[2] ?? '').toLowerCase();
  return COMPOUND_PATH_WORD.test(word) && !PLAIN_WORDS.has(word);
}

/** A flag at the end of a line's text, its value to follow: `--store ` or `--store=`. */
const FLAG_BEFORE = /(?:^|[\s(])--[a-z][\w-]*[ =]$/;

/**
 * What a message says of a value it names, rather than a line to type it in:
 * a colon, or a verb of being, an auxiliary or a negation (`is not JSON`,
 * `could not be read`, `cannot be opened`). A line to type goes on with what
 * typing it does, in a verb of its own (`takes the run up`).
 */
const SAID_OF_AFTER =
  /^(?::\s|\s+(?:is|isn't|are|aren't|was|wasn't|were|weren't|has|hasn't|have|haven't|had|does|doesn't|did|didn't|can|cannot|can't|could|couldn't|will|won't|would|wouldn't|should|shouldn't|must|may|might|not|exists|names|holds)\b)/;

/** A flag a message names as where something comes from, or at the start of a refusal. */
const SAID_OF_BEFORE = /(?:\b(?:from|in|of)\s|\):\s)--[a-z][\w-]*[ =]$/;

/**
 * A flag followed by a word in single quotes, as a POSIX shell reads it; not
 * a bash array's, nor a help text's, whose example value is followed by the
 * column of what the flag does (`--where 'Industry = …'   the records`): a
 * line to type joins its words with one space.
 */
const FLAG_SINGLE_QUOTED = /(?:^|\s|(?<!=)\()--[a-z][\w-]*[ =]'(?:[^'\\\0]|\\.)*'(?! {2,}\S)/;

/** A call that reads a file's status, its mode with it: `statSync(…)`, `await lstat(…)`. */
const STAT_CALL = /\b[lf]?stat(?:Sync)?\s*\(/;

/** A POSIX absolute path, as a test writes one for a folder: `/s`, `/var/journals`. */
const POSIX_ABSOLUTE = /^\/[A-Za-z]/;

/** An environment variable's name: `SANDFORGE_JOURNAL_DIR`. */
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** A cheap first look: a file with none of these has nothing to name. */
const MIGHT_HOLD = /\bmode\b|--[a-z]|['"`]\/[A-Za-z]/;

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly test: string;
  readonly kind: Kind;
}

/** A finding as the gate prints it: where, which test, what kind. */
const said = (finding: Finding): string =>
  `${finding.file}:${finding.line} › ${finding.test} › ${KINDS[finding.kind]}`;

/** Whether a finding is one of the `KNOWN` ones. */
const known = (finding: Finding): boolean =>
  KNOWN.some(
    (entry) =>
      entry.file === finding.file && entry.test === finding.test && entry.kind === finding.kind,
  );

/** Every test file under `dir`, by its path from `root`, with `/` on any system. */
function testFiles(root: string, dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(root, path);
    return entry.name.endsWith('.test.ts') ? [relative(root, path).split(sep).join('/')] : [];
  });
}

/** The node under parentheses, `await`, `as` and `!`. */
function bare(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAwaitExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** The last name of a callee: `join` of `path.join`, `mkdtempSync` of `fs.mkdtempSync`. */
function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

/** The text a string node holds, cooked; undefined for anything else. */
function stringText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return undefined;
}

/** The body an arrow or a function returns, when it is one expression or ends in a `return`. */
function returned(fn: ts.Node): ts.Expression | undefined {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn) && !ts.isFunctionDeclaration(fn)) {
    return undefined;
  }
  const body = fn.body;
  if (body === undefined) return undefined;
  if (!ts.isBlock(body)) return body;
  const last = body.statements.at(-1);
  return last && ts.isReturnStatement(last) ? last.expression : undefined;
}

/** What one file of tests knows of itself. */
interface FileFacts {
  /** Names set from `process.platform`: `POSIX`, `NO_BASH`. */
  readonly platformNames: Set<string>;
  /** Variables holding a path, and functions returning one. */
  readonly pathNames: Set<string>;
  /** Object keys given a path, read back as `x.key`. */
  readonly pathKeys: Set<string>;
  /** What each name of the file is declared or assigned with. */
  readonly declared: Map<string, ts.Node[]>;
  /** Functions that read a file's mode: `modeOf`. */
  readonly modeReaders: Set<string>;
  /**
   * Names given a file's status, each where it is declared or assigned:
   * `const st = statSync(file)`.
   */
  readonly statNames: Map<string, ts.Node[]>;
  /** Each name imported, with the module it comes from and its name there. */
  readonly imports: Map<string, { readonly from: string; readonly name: string }>;
}

/** Whether a piece of code reads the platform: `process.platform`, `'win32'`, or a name set from them. */
function readsPlatform(node: ts.Node, facts: FileFacts): boolean {
  const text = node.getText();
  if (/\bwin32\b|process\.platform|\bplatform\(\)/.test(text)) return true;
  return [...facts.platformNames].some((name) => new RegExp(`\\b${name}\\b`).test(text));
}

/** Whether an expression is a path, by what this file says of it. */
function isPath(node: ts.Expression, facts: FileFacts): boolean {
  const expression = bare(node);
  if (ts.isCallExpression(expression)) {
    const name = calleeName(expression);
    return name !== undefined && (PATH_CALLS.has(name) || facts.pathNames.has(name));
  }
  if (ts.isIdentifier(expression)) {
    const name = expression.text;
    if (facts.pathNames.has(name)) return true;
    // A name that says it is a path is one, unless the file gives it a bare
    // file name, which a line prints as it is on every system.
    const bareName = (value: ts.Node): boolean => !/[\\/]/.test(stringText(value) ?? '/');
    return saysPath(name) && !(facts.declared.get(name) ?? []).some(bareName);
  }
  if (ts.isPropertyAccessExpression(expression)) return facts.pathKeys.has(expression.name.text);
  if (ts.isTemplateExpression(expression)) {
    const first = expression.templateSpans[0];
    return expression.head.text === '' && first !== undefined && isPath(first.expression, facts);
  }
  return false;
}

/** What a file declares: read to a fixed point, a path made of a path being one too. */
function factsOf(file: ts.SourceFile): FileFacts {
  const facts: FileFacts = {
    platformNames: new Set(),
    pathNames: new Set(),
    pathKeys: new Set(),
    declared: new Map(),
    modeReaders: new Set(),
    statNames: new Map(),
    imports: new Map(),
  };
  /**
   * Each name with what it is given, and the name where it is given: a
   * declaration, an assignment, an object key.
   */
  const given: Array<{ name: string; key: boolean; value: ts.Node; at: ts.Node }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      given.push({ name: node.name.text, key: false, value: node.initializer, at: node.name });
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      given.push({ name: node.name.text, key: false, value: node, at: node.name });
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      given.push({ name: node.left.text, key: false, value: node.right, at: node.left });
    } else if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      given.push({ name: node.name.text, key: true, value: node.initializer, at: node.name });
    } else if (ts.isShorthandPropertyAssignment(node)) {
      given.push({ name: node.name.text, key: true, value: node.name, at: node.name });
    } else if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      for (const element of node.importClause.namedBindings.elements) {
        facts.imports.set(element.name.text, {
          from: node.moduleSpecifier.text,
          name: (element.propertyName ?? element.name).text,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  for (const { name, key, value, at } of given) {
    if (key) continue;
    facts.declared.set(name, [...(facts.declared.get(name) ?? []), value]);
    const text = value.getText();
    if (returned(value) === undefined && /process\.platform|\bwin32\b/.test(text)) {
      facts.platformNames.add(name);
    }
    if (returned(value) !== undefined && /\bmode\s*&\s*0o[0-7]+/.test(text)) {
      facts.modeReaders.add(name);
    }
    if (returned(value) === undefined && STAT_CALL.test(text)) {
      facts.statNames.set(name, [...(facts.statNames.get(name) ?? []), at]);
    }
  }
  let grown = true;
  while (grown) {
    grown = false;
    for (const { name, key, value } of given) {
      const set = key ? facts.pathKeys : facts.pathNames;
      if (set.has(name)) continue;
      const result = returned(value) ?? (ts.isExpression(value) ? value : undefined);
      if (result !== undefined && isPath(result, facts)) {
        set.add(name);
        grown = true;
      }
    }
  }
  return facts;
}

/**
 * Whether `node` runs off Windows only: under an `if`, a `?:` or a `&&` on
 * the platform, in a test or a suite skipped or run by it (`it.skipIf(…)`,
 * `describe.runIf(…)`), or after a statement of its block that returns or
 * skips on it.
 */
function offWindowsOnly(node: ts.Node, facts: FileFacts): boolean {
  let child: ts.Node = node;
  for (let parent = node.parent; parent !== undefined; child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) && child !== parent.expression) {
      if (readsPlatform(parent.expression, facts)) return true;
    }
    if (ts.isConditionalExpression(parent) && child !== parent.condition) {
      if (readsPlatform(parent.condition, facts)) return true;
    }
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      child === parent.right &&
      readsPlatform(parent.left, facts)
    ) {
      return true;
    }
    if (ts.isCallExpression(parent) && ts.isCallExpression(parent.expression)) {
      const gate = parent.expression;
      if (/\.(?:skipIf|runIf)$/.test(gate.expression.getText())) {
        if (gate.arguments.some((argument) => readsPlatform(argument, facts))) return true;
      }
    }
    if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
      const at = parent.statements.indexOf(child as ts.Statement);
      const before = at === -1 ? [] : parent.statements.slice(0, at);
      const leaves = before.some(
        (statement) =>
          ts.isIfStatement(statement) &&
          readsPlatform(statement.expression, facts) &&
          /\breturn\b|\.skip\(/.test(statement.thenStatement.getText()),
      );
      if (leaves) return true;
    }
  }
  return false;
}

/** The name of the test `node` sits in: the first argument of the nearest `it(…)` or `test(…)`. */
function testNameOf(node: ts.Node): string {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (!ts.isCallExpression(parent)) continue;
    const callee = parent.expression;
    const root = ts.isCallExpression(callee) ? callee.expression : callee;
    if (!/^(?:it|test)(?:\.\w+)*$/.test(root.getText())) continue;
    const title = parent.arguments[0];
    if (title === undefined) continue;
    return stringText(title) ?? title.getText();
  }
  return '(outside any test)';
}

/** An `expect(…)`: what it reads, what its matcher compares it with, and whether under `.not`. */
interface Assertion {
  readonly actual: ts.Expression;
  readonly expected: readonly ts.Expression[];
  readonly negated: boolean;
}

/** Whether a call is `expect(…)` itself. */
function isExpect(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'expect' &&
    node.arguments[0] !== undefined
  );
}

/** The assertion an `expect(…)` call opens, followed through `.not`, `.resolves` and its matcher. */
function assertionOf(expectCall: ts.CallExpression): Assertion {
  let current: ts.Node = expectCall;
  let matcher: ts.CallExpression | undefined;
  let negated = false;
  for (
    let parent = current.parent;
    parent !== undefined;
    current = parent, parent = parent.parent
  ) {
    if (ts.isPropertyAccessExpression(parent) && parent.expression === current) {
      if (parent.name.text === 'not') negated = true;
      continue;
    }
    if (ts.isCallExpression(parent) && parent.expression === current) {
      matcher = parent;
      continue;
    }
    break;
  }
  return {
    actual: expectCall.arguments[0] as ts.Expression,
    expected: matcher ? matcher.arguments : [],
    negated,
  };
}

/** The assertion `node` is compared in, if any: the `expect(…)` its matcher call hangs from. */
function assertionAround(node: ts.Node): Assertion | undefined {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (!ts.isCallExpression(parent)) continue;
    let root: ts.Expression = parent;
    while (!isExpect(root) && (ts.isCallExpression(root) || ts.isPropertyAccessExpression(root))) {
      root = root.expression;
    }
    if (isExpect(root)) return assertionOf(root);
  }
  return undefined;
}

/** Whether an assertion holds on Windows whatever the quotes of its text. */
function holdsOnWindows(assertion: Assertion | undefined): boolean {
  if (assertion === undefined) return false;
  return assertion.negated || /['"`](?:linux|darwin)['"`]/.test(assertion.actual.getText());
}

/** Whether a list of declarations declares `name`: `const name = …`, `let name`. */
function listDeclares(list: ts.VariableDeclarationList, name: string): boolean {
  return list.declarations.some((declaration) => namesIn(declaration.name).includes(name));
}

/** The names a binding declares: `st`, or each of `{ st, mode }` and `[st]`. */
function namesIn(binding: ts.BindingName): string[] {
  if (ts.isIdentifier(binding)) return [binding.text];
  return binding.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : namesIn(element.name),
  );
}

/** Whether `scope` itself declares `name`: in its statements, its parameters or its loop. */
function declaresHere(scope: ts.Node, name: string): boolean {
  if (ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope)) {
    return scope.statements.some(
      (statement) =>
        (ts.isVariableStatement(statement) && listDeclares(statement.declarationList, name)) ||
        ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
          statement.name?.text === name),
    );
  }
  if (ts.isFunctionLike(scope)) {
    return scope.parameters.some((parameter) => namesIn(parameter.name).includes(name));
  }
  if (ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) {
    const list = scope.initializer;
    return list !== undefined && ts.isVariableDeclarationList(list) && listDeclares(list, name);
  }
  if (ts.isCatchClause(scope)) {
    const declaration = scope.variableDeclaration;
    return declaration !== undefined && namesIn(declaration.name).includes(name);
  }
  return false;
}

/**
 * The scope whose declaration of `name` the identifier at `node` reads: the
 * nearest that declares it, the file when none does.
 */
function scopeOf(node: ts.Identifier): ts.Node {
  for (let scope = node.parent; scope !== undefined; scope = scope.parent) {
    if (declaresHere(scope, node.text)) return scope;
  }
  return node.getSourceFile();
}

/** Whether the name at `node` is one the file gives a file's status, there: not a namesake elsewhere. */
function namesStatus(node: ts.Identifier, facts: FileFacts): boolean {
  const scope = scopeOf(node);
  return (facts.statNames.get(node.text) ?? []).some(
    (at) => ts.isIdentifier(at) && scopeOf(at) === scope,
  );
}

/**
 * Whether `actual` reads `.mode` of a file's status: of a stat call, or of a
 * name the file gives one (`const st = statSync(file)`) where that name is
 * the one given it.
 */
function modeOfStatus(actual: ts.Node, facts: FileFacts): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'mode') {
      const of = bare(node.expression);
      if (STAT_CALL.test(of.getText()) || (ts.isIdentifier(of) && namesStatus(of, facts))) {
        found = true;
      }
    }
    if (!found) ts.forEachChild(node, visit);
  };
  visit(actual);
  return found;
}

/**
 * Whether an `expect(…)` reads a file's mode and compares it with one. A
 * `.mode` compared whole is a file's when read from its status: the option a
 * fake `fs` was handed (`opts.mode`) is what the code asked, on every system.
 */
function assertsMode(assertion: Assertion, facts: FileFacts): boolean {
  const text = assertion.actual.getText();
  if (/\bmode\s*&\s*0o[0-7]+/.test(text)) return true;
  const octal = assertion.expected.some((value) => /\b0o[0-7]{3}\b/.test(value.getText()));
  if (octal && modeOfStatus(assertion.actual, facts)) return true;
  let reads = false;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      if (facts.modeReaders.has(node.expression.text)) reads = true;
    }
    if (!reads) ts.forEachChild(node, visit);
  };
  visit(assertion.actual);
  return reads;
}

/** The folders `/…` an assertion hands the code as an environment variable or a flag's value. */
function foldersGiven(actual: ts.Node): Set<string> {
  const folders = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const name = ts.isIdentifier(node.name) ? node.name.text : stringText(node.name);
      const value = stringText(node.initializer);
      if (name && ENV_NAME.test(name) && value && POSIX_ABSOLUTE.test(value)) folders.add(value);
    }
    if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach((element, at) => {
        const value = stringText(element);
        const before = node.elements[at - 1];
        const flag = before === undefined ? undefined : stringText(before);
        if (flag?.startsWith('--') && value && POSIX_ABSOLUTE.test(value)) folders.add(value);
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(actual);
  return folders;
}

/** Whether `node` sits in a `resolve(…)`, `top` included. */
function resolvedUnder(node: ts.Node, top: ts.Node): boolean {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (ts.isCallExpression(parent) && calleeName(parent) === 'resolve') return true;
    if (parent === top) return false;
  }
  return false;
}

/** Whether the values compared with write one of `folders` as it was given, unresolved. */
function foldersAsGiven(expected: readonly ts.Expression[], folders: Set<string>): boolean {
  let found = false;
  for (const top of expected) {
    const visit = (node: ts.Node): void => {
      const value = stringText(node);
      if (
        value !== undefined &&
        [...folders].some((folder) => value === folder || value.startsWith(`${folder}/`)) &&
        !resolvedUnder(node, top)
      ) {
        found = true;
      }
      if (!found) ts.forEachChild(node, visit);
    };
    visit(top);
  }
  return found;
}

/** Modules of the package read once, by their path. */
const modules = new Map<string, ts.SourceFile | null>();

/** A module of the package, parsed, by its path on disk; null when there is none. */
function moduleAt(path: string): ts.SourceFile | null {
  if (!modules.has(path)) {
    modules.set(
      path,
      existsSync(path)
        ? ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
        : null,
    );
  }
  return modules.get(path) ?? null;
}

/**
 * Whether the function a test calls, imported from a module of the package,
 * calls `resolve(…)` in its own body.
 */
function resolvesWhatItIsGiven(
  root: string,
  testPath: string,
  facts: FileFacts,
  callee: string,
): boolean {
  const imported = facts.imports.get(callee);
  if (imported === undefined || !imported.from.startsWith('.')) return false;
  const base = join(root, dirname(testPath), imported.from.replace(/\.js$/, ''));
  const module = moduleAt(`${base}.ts`) ?? moduleAt(join(base, 'index.ts'));
  if (module === null) return false;
  let body: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === imported.name) body = node.body;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === imported.name &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      body = node.initializer.body;
    }
    if (body === undefined) ts.forEachChild(node, visit);
  };
  visit(module);
  return body !== undefined && /\bresolve\(/.test(body.getText(module));
}

/** One piece of a string a test builds: text it writes, or a value it puts in. */
type Piece = { readonly text: string } | { readonly value: ts.Expression };

/** A string built by `+` or a template, flattened into its pieces in order. */
function piecesOf(node: ts.Expression): Piece[] {
  const expression = ts.isParenthesizedExpression(node) ? node.expression : node;
  const text = stringText(expression);
  if (text !== undefined) return [{ text }];
  if (ts.isTemplateExpression(expression)) {
    return [
      { text: expression.head.text },
      ...expression.templateSpans.flatMap((span): Piece[] => [
        { value: span.expression },
        { text: span.literal.text },
      ]),
    ];
  }
  if (
    ts.isBinaryExpression(expression) &&
    expression.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    return [...piecesOf(expression.left), ...piecesOf(expression.right)];
  }
  return [{ value: expression }];
}

/** Whether a node builds a string, and is not itself a piece of a larger one. */
function isWholeString(node: ts.Node): node is ts.Expression {
  const builds =
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node) ||
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      piecesOf(node).some((piece) => 'text' in piece));
  if (!builds) return false;
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
  return !(ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken);
}

/**
 * Whether a string is split as the input of a test (`` `--rules
 * ${file}`.split(' ') ``), each word handed to the code as it is. Split among
 * the values a matcher compares with, it is still a line to read.
 */
function splitAsInput(node: ts.Expression, assertion: Assertion | undefined): boolean {
  let child: ts.Node = node;
  while (ts.isParenthesizedExpression(child.parent)) child = child.parent;
  const parent = child.parent;
  if (!ts.isPropertyAccessExpression(parent) || parent.name.text !== 'split') return false;
  const expected = assertion?.expected ?? [];
  return !expected.some((value) => value.pos <= node.pos && node.end <= value.end);
}

/** The text of the pieces from `from` on, up to the next value. */
function textFrom(pieces: readonly Piece[], from: number): string {
  let text = '';
  for (const piece of pieces.slice(from)) {
    if (!('text' in piece)) break;
    text += piece.text;
  }
  return text;
}

/** What one test file holds of the three kinds, each where it is and in which test. */
function findingsIn(path: string, source: string, root: string = PACKAGE): Finding[] {
  if (!MIGHT_HOLD.test(source)) return [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const facts = factsOf(file);
  const findings: Finding[] = [];
  const note = (node: ts.Node, kind: Kind): void => {
    if (offWindowsOnly(node, facts)) return;
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    findings.push({ file: path, line, test: testNameOf(node), kind });
  };

  const visit = (node: ts.Node): void => {
    if (isExpect(node)) {
      const assertion = assertionOf(node);
      if (assertsMode(assertion, facts)) note(node, 'mode');
      const called = bare(assertion.actual);
      const folders = foldersGiven(assertion.actual);
      if (
        folders.size > 0 &&
        ts.isCallExpression(called) &&
        ts.isIdentifier(called.expression) &&
        resolvesWhatItIsGiven(root, path, facts, called.expression.text) &&
        foldersAsGiven(assertion.expected, folders)
      ) {
        note(node, 'driveLetter');
      }
    }
    const around = isWholeString(node) ? assertionAround(node) : undefined;
    if (isWholeString(node) && !splitAsInput(node, around) && !holdsOnWindows(around)) {
      const pieces = piecesOf(node);
      let before = '';
      pieces.forEach((piece, at) => {
        if ('text' in piece) {
          before += piece.text;
          return;
        }
        const after = textFrom(pieces, at + 1);
        const typed =
          FLAG_BEFORE.test(before) && !SAID_OF_BEFORE.test(before) && !SAID_OF_AFTER.test(after);
        if (typed && isPath(piece.value, facts)) note(piece.value, 'typedPath');
        before = '';
      });
      const written = pieces.map((piece) => ('text' in piece ? piece.text : '\0')).join('');
      if (FLAG_SINGLE_QUOTED.test(written)) note(node, 'quotedWord');
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return findings;
}

/** This file, whose samples below are written the way it names. */
const SELF = 'src/test/windowsPortableTests.test.ts';

describe('tests that hold on Linux and fail on Windows', () => {
  const files = ['src', 'cli', 'tools']
    .flatMap((dir) => testFiles(PACKAGE, join(PACKAGE, dir)))
    .filter((file) => file !== SELF);
  const findings = files.flatMap((file) =>
    findingsIn(file, readFileSync(join(PACKAGE, file), 'utf8')),
  );

  it('reads the test files of the package, the command line’s and the extension’s', () => {
    // Positive control: each of the three kinds has been met in both.
    expect(files.some((file) => file.startsWith('cli/'))).toBe(true);
    expect(files.some((file) => file.startsWith('src/modules/'))).toBe(true);
  });

  it('finds none: every mode, path in a line to type and folder given is read as Windows has it', () => {
    expect(findings.filter((finding) => !known(finding)).map(said)).toEqual([]);
  });

  it.runIf(PACKAGE === OWN_PACKAGE)(
    'still finds each test it knows of, until its line quotes the path',
    () => {
      const stale = KNOWN.filter(
        (entry) =>
          !findings.some(
            (finding) =>
              finding.file === entry.file &&
              finding.test === entry.test &&
              finding.kind === entry.kind,
          ),
      );
      expect(stale).toEqual([]);
    },
  );

  it('names each kind written as Linux has it, and none written as Windows has it too', () => {
    const named = (source: string, path = 'cli/sample.test.ts'): Kind[] =>
      findingsIn(path, source, OWN_PACKAGE).map((finding) => finding.kind);
    const header =
      "import { join, resolve } from 'node:path';\nimport { mkdtempSync, statSync } from 'node:fs';\n" +
      "import { tmpdir } from 'node:os';\nimport { journalDirOf } from './journalDir.js';\n" +
      "const dir = mkdtempSync(join(tmpdir(), 'x-'));\n";
    const test = (body: string): string => `${header}it('does', () => {\n${body}\n});\n`;

    // A mode, checked on every system, then off Windows only.
    const mode = 'expect(statSync(dir).mode & 0o777).toBe(0o700);';
    expect(named(test(mode))).toEqual(['mode']);
    expect(named(test(`if (process.platform !== 'win32') ${mode}`))).toEqual([]);
    expect(named(test(`if (process.platform === 'win32') return;\n${mode}`))).toEqual([]);
    expect(
      named(`${header}it.skipIf(process.platform === 'win32')('does', () => {\n${mode}\n});\n`),
    ).toEqual([]);
    // A mode compared whole, read from the file's status, then from the
    // options a fake fs was handed, which the code asks on every system,
    // beside a name the file gives a status.
    const st = 'const st = statSync(dir);\n';
    expect(named(test(`${st}expect(st.mode % 0o1000).toBe(0o700);`))).toEqual(['mode']);
    expect(named(test(`${st}expect(statSync(dir).mode % 0o1000).toBe(0o700);`))).toEqual(['mode']);
    const opts = 'const opts = { mode: 0o600 };\nexpect(opts.mode).toBe(0o600);';
    expect(named(test(`const mode = statSync(dir).mode;\n${opts}`))).toEqual([]);
    // A name given a status in one test, and options in another: the second
    // reads the options; a status given in a hook is read in the test.
    const twoTests =
      `${header}it('stats', () => {\nconst st = statSync(dir);\nexpect(st.size).toBe(0);\n});\n` +
      "it('asks', () => {\nconst st = { mode: 0o600 };\nexpect(st.mode).toBe(0o600);\n});\n";
    expect(named(twoTests)).toEqual([]);
    const hook =
      `${header}let st;\nbeforeEach(() => {\nst = statSync(dir);\n});\n` +
      "it('reads', () => {\nexpect(st.mode % 0o1000).toBe(0o700);\n});\n";
    expect(named(hook)).toEqual(['mode']);

    // A path after a flag of a line to type, unquoted, then through typedWord;
    // a message that names the flag's value says something of it.
    expect(named(test('expect(out).toContain(`--store ${dir} --dry-run`);'))).toEqual([
      'typedPath',
    ]);
    expect(named(test('expect(out).toContain(`--store ${typedWord(dir)} --dry-run`);'))).toEqual(
      [],
    );
    expect(named(test('expect(out).toContain(`--store ${dir} is not a store`);'))).toEqual([]);
    expect(named(test('expect(out).toContain(`--store ${tag} --dry-run`);'))).toEqual([]);
    // A name that says it holds a path, whatever it is read from; a bare file name.
    const resume = 'expect(out).toContain(`(--resume ${journal} takes the run up)`);';
    expect(named(test(`const journal = String(summary.journal);\n${resume}`))).toEqual([
      'typedPath',
    ]);
    const config = 'expect(out).toContain(`--config ${configFile} --dry-run`);';
    expect(named(test(`const configFile = 'case.json';\n${config}`))).toEqual([]);
    // A name says it by a word of its own: the whole name, its last word in
    // camelCase, in capitals after `_`; not by the letters it ends in.
    const into = (name: string): Kind[] =>
      named(test(`expect(out).toContain(\`--into \${${name}} --dry-run\`);`));
    for (const name of ['store', 'datasetDir', 'RUN_FILE', 'run_dir']) {
      expect(into(name), name).toEqual(['typedPath']);
    }
    for (const name of ['profile', 'restore', 'datastore', 'mockRestore']) {
      expect(into(name), name).toEqual([]);
    }
    // Two words in one, a folder's, a file's or a path's last, in lowercase,
    // in camelCase and in capitals; not a store's.
    for (const name of [
      'lockfile',
      'writepath',
      'subfolder',
      'run_lockfile',
      'runLockfile',
      'targetSubfolder',
      'RUN_LOCKFILE',
      'LOCKFILE',
    ]) {
      expect(into(name), name).toEqual(['typedPath']);
    }
    // A word that only ends like one, however it is written: a plain word, a
    // call of Node's on a folder, an error, an expression.
    for (const name of [
      'mkdir',
      'readdir',
      'mockMkdir',
      'EISDIR',
      'run_profile',
      'userProfile',
      'STANDARD_PROFILE',
      'scaffolder',
      'newScaffolder',
      'xpath',
      'xPath',
      'rowXpath',
      'ROW_XPATH',
      'telepath',
    ]) {
      expect(into(name), name).toEqual([]);
    }
    const profile = 'expect(out).toContain(`--profile ${profile} --dry-run`);';
    expect(named(test(`const profile = org.profile;\n${profile}`))).toEqual([]);
    const restore = 'expect(out).toContain(`--snapshot ${restore} --org X`);';
    expect(named(test(`const restore = org.snapshots[0];\n${restore}`))).toEqual([]);
    // A message that says something of the path with another verb; a line
    // split into the words a test hands the code.
    expect(named(test('expect(out).toContain(`--config ${dir} could not be read`);'))).toEqual([]);
    expect(named(test('expect(out).toBe(`refused: --store ${dir} cannot be opened`);'))).toEqual(
      [],
    );
    const argv = "const argv = `anonymize --org X --rules ${dir}`.split(' ');";
    expect(named(test(`${argv}\nexpect(run(argv)).toBe(0);`))).toEqual([]);
    // A line split on the side a matcher compares with is still a line to
    // read, a path in it as a word in single quotes.
    const words =
      "expect(out.split(' ')).toEqual(`${cmd} sync --store ${dir} --dry-run`.split(' '));";
    expect(named(test(words))).toEqual(['typedPath']);
    const lines = String.raw`expect(out.split('\n')).toEqual("run it:\nsandforge frozen rules --config 'my config.json'".split('\n'));`;
    expect(named(test(lines))).toEqual(['quotedWord']);

    // A word of a line in single quotes, then as typedWord gives it; a bash
    // array's own quotes, a text said not to be there, a platform pinned.
    expect(named(test("expect(line).toBe(`${cmd} --config 'my config.json'`);"))).toEqual([
      'quotedWord',
    ]);
    expect(
      named(test("expect(line).toBe(`${cmd} --config ${typedWord('my config.json')}`);")),
    ).toEqual([]);
    expect(named(test('expect(script).toContain("args+=(--org \'a=b\')");'))).toEqual([]);
    expect(named(test('expect(line).not.toContain("--approve \'Gate\'");'))).toEqual([]);
    expect(named(test("expect(lineOn('linux')).toBe(\"run --file 'a b'\");"))).toEqual([]);
    // A help text's example value, its column after it; a line to type goes
    // on with one space.
    const help = String.raw`"  --where 'Industry = \\'Energy\\''   the records to take"`;
    expect(named(test(`expect(help).toContain(${help});`))).toEqual([]);
    expect(named(test("expect(line).toBe(`${cmd} --config 'my config.json' --dry-run`);"))).toEqual(
      ['quotedWord'],
    );

    // A folder a function resolves, compared as given, then resolved; one
    // handed to a function that takes it as it is.
    const env = "journalDirOf({ SANDFORGE_JOURNAL_DIR: '/var/runs' })";
    expect(named(test(`expect(${env}).toBe(join('/var/runs'));`))).toEqual(['driveLetter']);
    expect(named(test(`expect(${env}).toBe(resolve('/var/runs'));`))).toEqual([]);
    expect(
      named(test("expect(other({ SANDFORGE_JOURNAL_DIR: '/var/runs' })).toBe('/var/runs');")),
    ).toEqual([]);
  });
});
