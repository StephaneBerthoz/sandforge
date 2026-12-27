import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, posix } from 'node:path';
import ts from 'typescript';

/**
 * Every writer of records of Seed, Sync, Frozen and Autopilot sends its REST
 * calls through `sendSplittingOnLimits`, or says why it does not yet.
 *
 * A trigger that runs a query per record, rather than once for them all,
 * passes the 100 a transaction allows on a call of 200, and Salesforce rolls
 * the whole call back: run on a trap org, an insert of 200 was refused row by
 * row, nothing written, and the same trigger took 100 in one call. Forge
 * learnt to send such a call again smaller in 1.78.0, its removals and its
 * sweep with it (`packages/extension/src/core/common/governorLimit.ts`). Its
 * neighbours did not: none of Seed's, Sync's, Frozen's or Autopilot's writers
 * imported the module, and Seed, the first thing a newcomer runs, wrote no
 * record of an object such a trigger watched.
 *
 * As with the duplicate-rule header (`duplicate-rule-header.test.mjs`), what
 * was missing was a way to notice that the module next door had not learnt
 * it. So the writers are found as that gate finds them, by their calls, in
 * the four modules and the compositions, handlers and command-line scripts
 * that wire them; each must be listed here, and each listed one either calls
 * `sendSplittingOnLimits` or carries the reason it does not. A reason is never
 * empty, and an exemption whose writer has since learnt it goes: the list
 * stays what the code is. A first list of five files named by hand missed two
 * writers of Seed and put Autopilot's exemption on a file that writes nothing.
 *
 * BulkDataWriter, which Sync, Frozen, the CSV import, the clone from another
 * org and Realtime write through, splits only once built with
 * `splitOnLimits`: a writer that splits needs a gate that bounds the calls it
 * may cost and a result that says them, which a Sync run's, a CSV import's,
 * a Frozen load's and a Realtime session's have. The files that build one so are listed too
 * (`SPLITTING_CONSTRUCTORS`), and held
 * to the code. Any other file that names `splitOnLimits` is wrong, however
 * it is written: a first gate read `splitOnLimits: true` in the call alone,
 * and let `{ …, splitOnLimits }`, `splitOnLimits: enabled`, `(true)` and deps
 * built before the `new` through.
 *
 * A listed file's constructions are read as TypeScript reads them: a
 * parenthesis in a comment at the end of a line (`connection, // the org (as
 * sf gives it`) carried the construction to the end of the file, and a `/*`
 * in a string hid the code up to the next comment. A function or a constant
 * a listed file exports that hands out a writer which splits, built there, is
 * one the file it is imported into builds too: that file is named, as one
 * naming `splitOnLimits` is.
 *
 * That rule reads a named import or re-export (`import { f } from`, `export {
 * f } from`) of a function that returns the writer it builds, keeps in a
 * constant or gets from another such function of the file. It does not follow,
 * and a file not listed still builds a writer that splits through them:
 * - a method of a class;
 * - `import * as`, an `export *` handed on to a third file, `await import(…)`;
 * - a default export, or a function held in an exported object;
 * - a writer handed back in an object, through `?:`, under `as`, or assigned
 *   to a name after its declaration and then returned.
 * One is in the listed files today: `loadWriters` hands a Frozen load's two
 * writers back in an object, to `FrozenDatasetHandler` alone, whose gate
 * bounds them (`limitBy`) and whose report says what they cost.
 *
 * A file this gate names wrongly is the gate's mistake: write the code that
 * misled it as a sample of the test of the same kind below, and narrow the
 * rule until the sample passes and every other sample still does. Never list
 * a file to quiet the gate.
 */

const ROOT = join(import.meta.dirname, '..');

/**
 * Where the writers of the four modules live: the modules themselves, and
 * the compositions, handlers and command-line scripts that wire them, told by
 * a word of their path.
 */
const SCOPE = [
  /^packages\/extension\/src\/modules\/(?:seed|sync|frozendataset|autopilot)\//,
  /^packages\/extension\/src\/(?:composition|bridge\/handlers)\/.*(?:seed|sync|frozen|autopilot)/i,
  /^packages\/extension\/cli\/.*(?:seed|sync|frozen|autopilot)/i,
];

/**
 * The writers of records into a target org of the four modules: each file
 * that sends their REST calls, and a module that hands its rows to one of
 * them where its own rows are why it is not split.
 *
 * `exempt` is the reason a writer does not split yet, said as a reason: what
 * it would change, or why it is not worth building. Lifted once the writer
 * goes through `sendSplittingOnLimits`, which this gate then asks for.
 */
export const WRITERS = [
  {
    module: 'Seed',
    file: 'packages/extension/src/modules/seed/seedInsert.ts',
    writes:
      'the records of a seed, the panel’s and the command line’s, through REST, and the ' +
      'records a Bulk API job of theirs was refused for a limit, sent again by REST',
  },
  {
    module: 'Seed',
    file: 'packages/extension/src/modules/seed/seedKnowledge.ts',
    writes: 'the links of a seed’s cases to its articles (`CaseArticle`), 200 a call',
    exempt:
      'Each link refused, for a limit or not, is named with the org’s words among the links ' +
      'not made, and sends nothing again; splitting it is a change of the Knowledge step, ' +
      'made with its tests.',
  },
  {
    module: 'Seed',
    file: 'packages/extension/src/modules/seed/seedPlatformRoles.ts',
    writes: 'the fields of the contact roles the platform wrote with the run’s opportunities',
    exempt:
      'An update, 200 a call, of roles the platform already wrote: a role refused keeps the ' +
      'platform’s values and the object’s result names the first refusal; splitting it is a ' +
      'change of that step, made with its tests.',
  },
  {
    module: 'Seed',
    file: 'packages/extension/src/bridge/handlers/SeedCloneHandler.ts',
    writes: 'the lookups a clone from another org owes, through Forge’s second pass',
    exempt:
      'The copy of records from another org may give way to Forge’s clone, whose writer splits ' +
      'already: a second way of splitting is not built in a module that may go. Its records go ' +
      'through a BulkDataWriter built without `splitOnLimits`, and its second pass is handed no ' +
      'allowance (`patchCycleFkUpdates`, which splits only when given one).',
  },
  {
    module: 'Sync',
    file: 'packages/extension/src/modules/sync/BulkDataWriter.ts',
    writes:
      'the REST calls of Sync, Frozen, the CSV import, the clone and Realtime, and the rows a ' +
      'Bulk API job of theirs was refused for a limit, sent again by REST: split only for the ' +
      'writers built with `splitOnLimits` (`SPLITTING_CONSTRUCTORS`): Sync’s, the CSV import’s, ' +
      'Frozen’s and Realtime’s',
  },
  {
    module: 'Sync',
    file: 'packages/extension/cli/sandforge-sync.ts',
    writes: 'the links of the files a sync copies, through Forge’s file copy',
    exempt:
      'One call for the links of the files a sync copies (`orgFileCopyDeps`), made by Forge’s ' +
      'file copy, which does not split for Forge either: it is split where that copy learns ' +
      'it, with its tests, for both.',
  },
  {
    module: 'Sync',
    file: 'packages/extension/src/bridge/handlers/SyncOpsHandler.ts',
    writes: 'the links of the files a sync copies, through Forge’s file copy',
    exempt:
      'One call for the links of the files a sync copies (`orgFileCopyDeps`), made by Forge’s ' +
      'file copy, which does not split for Forge either: it is split where that copy learns ' +
      'it, with its tests, for both.',
  },
  {
    module: 'Frozen',
    file: 'packages/extension/src/modules/frozendataset/FrozenDatasetLoader.ts',
    writes: 'the records of a frozen dataset, through Sync’s writer (`BulkDmlWriterAdapter`)',
    exempt:
      'It sends no call of its own: its records, its updates and its purge’s deletes go through ' +
      'the writers `loadWriters` builds to split on limits (`SPLITTING_CONSTRUCTORS`), which ' +
      'split for it.',
  },
  {
    module: 'Autopilot',
    file: 'packages/extension/src/modules/autopilot/autopilotWrites.ts',
    writes: 'the records and updates of an Autopilot run, the panel’s and the command line’s',
  },
];

/**
 * The files that build a BulkDataWriter which splits a call a limit refused
 * (`splitOnLimits`): a Sync run's, the panel's and the command line's, a CSV
 * import's and a Frozen load's, a checkpoint's replay among them, whose gate
 * bounds the smaller calls by what the target has left and whose result says
 * what they cost. A Realtime session builds a writer for each write, and
 * hands each the sizes and the allowance of the session (`sessionSplitting`),
 * bounded by what the target has left today: the first write alone pays for
 * the size a limit calls for, and the session's notes say what it cost. The
 * clone from another org builds its own without it: it may give way to
 * Forge's.
 */
export const SPLITTING_CONSTRUCTORS = [
  'packages/extension/cli/sandforge-sync.ts',
  'packages/extension/src/bridge/handlers/SyncOpsHandler.ts',
  'packages/extension/src/bridge/handlers/SeedCsvHandler.ts',
  'packages/extension/src/bridge/handlers/RealtimeHandler.ts',
  'packages/extension/src/modules/frozendataset/loadWriters.ts',
];

/** What a BulkDataWriter's construction says to split on limits. */
const SPLITS_ON_LIMITS = /\bsplitOnLimits\s*:\s*true\b/;

/** The writer that reads `splitOnLimits`, the one source besides the listed that names it. */
export const BULK_DATA_WRITER = 'packages/extension/src/modules/sync/BulkDataWriter.ts';

/**
 * The lines of `text` that name `splitOnLimits`, a line that opens with
 * `//`, `/*` or `*` taken for a comment. No block is cut out: a `/*` written
 * in a string (`'data/*'`) would open one up to the next comment and hide
 * the writer between.
 */
export function splitOnLimitsLines(text) {
  return text
    .split('\n')
    .flatMap((line, at) =>
      !/^\s*(?:\/\/|\/\*|\*)/.test(line) && /\bsplitOnLimits\b/.test(line) ? [at + 1] : [],
    );
}

/** The fewest words a reason holds: a name or a word is no reason. */
const REASON_WORDS = 8;

/** Tracked TypeScript sources of the extension, tests apart. */
function sourceFiles() {
  return execFileSync('git', ['ls-files', 'packages/extension'], { encoding: 'utf8', cwd: ROOT })
    .split('\n')
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'));
}

/**
 * The lines of the calls that create or update records in an org: a
 * `.create(`, `.upsert(` or `.update(` with a `.sobject(...)` in the 200
 * characters before it, on a line no comment opens — the shape
 * `duplicate-rule-header.test.mjs` finds them by, a hash's `.update(` and a
 * template saved locally left out.
 */
export function orgWriteLines(text) {
  const lines = [];
  const pattern = /\.(create|upsert|update)\(/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const lineStart = text.lastIndexOf('\n', match.index) + 1;
    if (/^\s*(\*|\/\/|\/\*)/.test(text.slice(lineStart, match.index))) continue;
    if (!/\.sobject\(/.test(text.slice(Math.max(0, match.index - 200), match.index))) continue;
    lines.push(text.slice(0, match.index).split('\n').length);
  }
  return lines;
}

/** `text` as TypeScript parses it, each node with its parent. */
function parsed(text) {
  return ts.createSourceFile('read.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/**
 * Whether `text` sends through `sendSplittingOnLimits`: imported from the
 * module that holds it, and called under the name it is imported by. Read
 * from the parsed code: a string that held a comment's opening hid the import
 * and the call from an expression over the text.
 */
export function goesThrough(text) {
  const file = parsed(text);
  const names = new Set();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    const from = statement.moduleSpecifier;
    if (!ts.isStringLiteral(from) || !from.text.endsWith('/governorLimit.js')) continue;
    if (!clause || clause.isTypeOnly || !clause.namedBindings) continue;
    if (!ts.isNamedImports(clause.namedBindings)) continue;
    for (const element of clause.namedBindings.elements) {
      const given = (element.propertyName ?? element.name).text;
      if (given === 'sendSplittingOnLimits' && !element.isTypeOnly) names.add(element.name.text);
    }
  }
  let called = false;
  const visit = (node) => {
    called ||=
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      names.has(node.expression.text);
    if (!called) ts.forEachChild(node, visit);
  };
  if (names.size > 0) visit(file);
  return called;
}

/** The words of a reason. */
function wordsOf(reason) {
  return (reason ?? '').split(/\s+/).filter((word) => /\w/.test(word));
}

/**
 * What is wrong with `writers` against the files `files` names, each read by
 * `read` (`undefined` for a file that is not there): a file in scope that
 * writes records and is not listed, a writer gone, one that does not split
 * and says no reason, a reason too short to be one, and an exemption its
 * writer no longer needs.
 */
export function offendersOf(writers, files, read) {
  const offenders = [];
  const listed = new Set(writers.map((writer) => writer.file));
  for (const file of files) {
    if (listed.has(file) || !SCOPE.some((scope) => scope.test(file))) continue;
    const lines = orgWriteLines(read(file) ?? '');
    if (lines.length === 0) continue;
    offenders.push(
      `${file}:${lines[0]}: writes records and is not among the writers: list it, sending its ` +
        'REST calls through sendSplittingOnLimits or saying why not',
    );
  }
  for (const writer of writers) {
    const where = `${writer.module} — ${writer.file}`;
    const text = read(writer.file);
    if (text === undefined) {
      offenders.push(`${where}: no such file; the list names the writer where it is now`);
      continue;
    }
    const through = goesThrough(text);
    if (writer.exempt === undefined) {
      if (!through) {
        offenders.push(
          `${where}: writes records without sendSplittingOnLimits, so a trigger that passes a ` +
            'Salesforce limit on a call of 200 refuses all of it: send its REST calls through ' +
            'it, or give the reason it does not',
        );
      }
      continue;
    }
    if (wordsOf(writer.exempt).length < REASON_WORDS) {
      offenders.push(`${where}: exempt without a reason; say why it does not split yet`);
    }
    if (through) {
      offenders.push(`${where}: goes through sendSplittingOnLimits now; lift its exemption`);
    }
  }
  return offenders;
}

/**
 * `text` parsed, and its code with each comment and the inside of each
 * string, template and regular expression blanked, newlines kept: what a
 * construction says in code alone, at the same offsets.
 */
function readCode(text) {
  const file = parsed(text);
  const chars = text.split('');
  const blank = (from, to) => {
    for (let at = from; at < to; at++)
      if (chars[at] !== '\n' && chars[at] !== '\r') chars[at] = ' ';
  };
  const visit = (node) => {
    // A comment on a line of its own leads the token after it; one at the end
    // of a line trails the token before.
    for (const range of [
      ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
    ]) {
      blank(range.pos, range.end);
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isTemplateLiteralToken(node)
    ) {
      blank(node.getStart(file) + 1, node.end - 1);
    }
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  return { file, code: chars.join('') };
}

/** Whether `node` is a construction of a BulkDataWriter: `new BulkDataWriter(…)`. */
function buildsWriter(node, file) {
  return ts.isNewExpression(node) && node.expression.getText(file) === 'BulkDataWriter';
}

/**
 * The constructions of a BulkDataWriter in `text`, as code: each from `new
 * BulkDataWriter(` to the parenthesis that closes it, its comments and the
 * inside of its strings blanked.
 */
export function writerConstructions(text) {
  const { file, code } = readCode(text);
  const found = [];
  const visit = (node) => {
    if (buildsWriter(node, file)) found.push(code.slice(node.getStart(file), node.end));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * The names under which `text` exports a writer that splits on limits, built
 * there: a function that returns one (built in its return, kept in a constant
 * it returns, or got from another such function of the file), or a constant
 * that holds one. A function that only runs with the writer it builds hands
 * none out.
 */
export function splittingWriterExports(text) {
  const { file, code } = readCode(text);
  const splits = (node) =>
    buildsWriter(node, file) && SPLITS_ON_LIMITS.test(code.slice(node.getStart(file), node.end));
  /** Each top-level function or constant: its name, what it is given, whether exported. */
  const declared = [];
  const exportedAs = new Map();
  const exported = (node) => (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      declared.push({ name: statement.name.text, value: statement });
      if (exported(statement)) exportedAs.set(statement.name.text, [statement.name.text]);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        declared.push({ name: declaration.name.text, value: declaration.initializer });
        if (exported(declaration)) exportedAs.set(declaration.name.text, [declaration.name.text]);
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        const local = (element.propertyName ?? element.name).text;
        exportedAs.set(local, [...(exportedAs.get(local) ?? []), element.name.text]);
      }
    }
  }
  const handsOut = new Set();
  /** Whether `node` is a writer that splits: built there, or got from a function that hands one out. */
  const isSplittingWriter = (node, kept) => {
    const bare =
      ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) ? node.expression : node;
    if (splits(bare)) return true;
    if (ts.isIdentifier(bare)) return kept.has(bare.text) || handsOut.has(bare.text);
    return (
      ts.isCallExpression(bare) &&
      ts.isIdentifier(bare.expression) &&
      handsOut.has(bare.expression.text)
    );
  };
  /** Whether the function `fn` returns a writer that splits. */
  const returnsOne = (fn) => {
    if (fn.body === undefined) return false;
    if (!ts.isBlock(fn.body)) return isSplittingWriter(fn.body, new Set());
    const kept = new Set();
    const returns = [];
    const visit = (node) => {
      if (node !== fn && ts.isFunctionLike(node)) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        if (isSplittingWriter(node.initializer, kept)) kept.add(node.name.text);
      }
      if (ts.isReturnStatement(node) && node.expression) returns.push(node.expression);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn.body, visit);
    return returns.some((value) => isSplittingWriter(value, kept));
  };
  let grown = true;
  while (grown) {
    grown = false;
    for (const { name, value } of declared) {
      if (handsOut.has(name)) continue;
      const fn =
        ts.isFunctionDeclaration(value) ||
        ts.isArrowFunction(value) ||
        ts.isFunctionExpression(value)
          ? value
          : undefined;
      if (fn ? returnsOne(fn) : isSplittingWriter(value, new Set())) {
        handsOut.add(name);
        grown = true;
      }
    }
  }
  return [...handsOut].flatMap((name) => exportedAs.get(name) ?? []);
}

/**
 * Where `text`, the file `file`, imports or re-exports one of `names` from
 * the module `listed`: each import's line and the name it takes.
 */
function takenFrom(file, text, listed, names) {
  const taken = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const statement of source.statements) {
    const from = statement.moduleSpecifier;
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))) continue;
    if (!from || !ts.isStringLiteral(from) || !from.text.startsWith('.')) continue;
    const resolved = posix
      .normalize(posix.join(posix.dirname(file), from.text))
      .replace(/\.js$/, '.ts');
    if (resolved !== listed && `${resolved}.ts` !== listed) continue;
    const bindings = ts.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings
      : statement.exportClause;
    if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) continue;
    for (const element of bindings.elements) {
      const name = (element.propertyName ?? element.name).text;
      if (!names.includes(name)) continue;
      const line = source.getLineAndCharacterOfPosition(element.getStart(source)).line + 1;
      taken.push({ line, name });
    }
  }
  return taken;
}

/**
 * What is wrong with `listed` against the files `files` names, each read by
 * `read`: a file not listed, BulkDataWriter's own apart, that names
 * `splitOnLimits` at all, a listed one that builds a BulkDataWriter which does
 * not split, or none, and a listed file gone.
 */
export function splittingConstructorOffenders(listed, files, read) {
  const offenders = [];
  const handedOut = listed.flatMap((file) => {
    const text = read(file);
    return text === undefined ? [] : [{ file, names: splittingWriterExports(text) }];
  });
  for (const file of files) {
    const text = read(file) ?? '';
    if (listed.includes(file)) {
      const built = writerConstructions(text);
      const splitting = built.filter((call) => SPLITS_ON_LIMITS.test(call));
      if (built.length === 0 || splitting.length < built.length) {
        offenders.push(
          `${file}: listed among the writers that split on limits, but builds a ` +
            'BulkDataWriter without `splitOnLimits: true`: set it, or take the file off the list',
        );
      }
    } else if (file !== BULK_DATA_WRITER) {
      for (const line of splitOnLimitsLines(text)) {
        offenders.push(
          `${file}:${line}: names splitOnLimits and is not among the writers that split on ` +
            'limits: list it once its gate bounds the smaller calls and its result says them, ' +
            'with its tests',
        );
      }
      for (const { file: from, names } of handedOut) {
        if (!names.some((name) => text.includes(name))) continue;
        for (const { line, name } of takenFrom(file, text, from, names)) {
          offenders.push(
            `${file}:${line}: takes ${name}, a writer that splits on limits built in ${from}, ` +
              'and is not among the writers that split on limits: list it once its gate bounds ' +
              'the smaller calls and its result says them, with its tests',
          );
        }
      }
    }
  }
  for (const file of listed) {
    if (!files.includes(file)) {
      offenders.push(`${file}: no such file; the list names it where it is now`);
    }
  }
  return offenders;
}

/** A tracked file's text, or undefined when it is not there. */
function readFromRoot(file) {
  const path = join(ROOT, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

test('every writer of records of Seed, Sync, Frozen and Autopilot is listed, and splits a call a limit refused or says why not', () => {
  assert.deepEqual(offendersOf(WRITERS, sourceFiles(), readFromRoot), []);
});

test('BulkDataWriter splits a call a limit refused for the writers whose gate bounds the smaller calls alone: a Sync run’s, a CSV import’s and a Frozen load’s', () => {
  assert.deepEqual(
    splittingConstructorOffenders(SPLITTING_CONSTRUCTORS, sourceFiles(), readFromRoot),
    [],
  );
});

test('reads a writer that splits on limits and is not listed, and a listed one that does not, as wrong', () => {
  const splits =
    'const writer = new BulkDataWriter({\n  connection,\n  // what it keeps (`calls`)\n' +
    '  calls: syncWriterCalls(recorder),\n  splitOnLimits: true,\n});\n';
  const plain = 'const writer = new BulkDataWriter({ connection, log: (line) => out(line) });\n';
  const named = '// new BulkDataWriter({ splitOnLimits: true }) is what a sync builds\n';
  const files = {
    'sync.ts': splits,
    'panel.ts': splits + plain,
    'frozen.ts': plain,
    'csv.ts': splits,
    'comment.ts': named,
    'none.ts': 'export const nothing = 1;\n',
  };
  const read = (file) => files[file];

  assert.equal(writerConstructions(splits).length, 1);
  assert.match(writerConstructions(splits)[0], /splitOnLimits: true,\n\}\)$/);
  assert.deepEqual(writerConstructions(named), []);
  assert.deepEqual(splittingConstructorOffenders(['sync.ts'], ['sync.ts', 'frozen.ts'], read), []);
  const offenders = splittingConstructorOffenders(
    ['sync.ts', 'panel.ts', 'frozen.ts', 'none.ts', 'gone.ts'],
    Object.keys(files),
    read,
  );
  assert.equal(offenders.length, 5);
  assert.match(offenders[0], /^panel\.ts: listed .* without `splitOnLimits: true`/);
  assert.match(offenders[1], /^frozen\.ts: listed /);
  assert.match(
    offenders[2],
    /^csv\.ts:5: names splitOnLimits and is not among the writers that split on limits/,
  );
  assert.match(offenders[3], /^none\.ts: listed /);
  assert.match(offenders[4], /^gone\.ts: no such file/);
});

test('reads every way a file not listed builds a writer that splits on limits as wrong, BulkDataWriter’s own apart', () => {
  // A first gate read `splitOnLimits: true` in the call alone: each of these
  // built a writer that splits, in a file no gate bounds, and passed.
  const ways = {
    'shorthand.ts':
      'const splitOnLimits = true;\nconst writer = new BulkDataWriter({ connection, splitOnLimits });\n',
    'variable.ts':
      'const writer = new BulkDataWriter({\n  connection,\n  splitOnLimits: enabled,\n});\n',
    'deps.ts':
      'const deps = { connection, splitOnLimits: true };\n' +
      '// the writer of the run\nconst writer = new BulkDataWriter(deps);\n',
    'parenthesised.ts':
      '/**\n * The writer of a run.\n */\nconst writer = new BulkDataWriter({ connection, splitOnLimits: (true) });\n',
    // A `/*` in a string opens no comment: the writer after it is read.
    'glob.ts':
      "const FILES = 'data/*';\nconst writer = new BulkDataWriter({ connection, splitOnLimits: true });\n" +
      "/** The run's writer. */\n",
  };
  const files = {
    ...ways,
    [BULK_DATA_WRITER]:
      '  splitOnLimits?: boolean;\n  if (this.deps.splitOnLimits !== true) return;\n',
    'said.ts':
      '// built without splitOnLimits: no gate bounds its calls\n/** Not `splitOnLimits`. */\n' +
      'const writer = new BulkDataWriter({ connection });\n',
    'sync.ts': 'const writer = new BulkDataWriter({\n  connection,\n  splitOnLimits: true,\n});\n',
  };
  const read = (file) => files[file];

  assert.deepEqual(
    splittingConstructorOffenders(['sync.ts'], Object.keys(files), read).map(
      (offender) => offender.split(': ')[0],
    ),
    [
      'shorthand.ts:1',
      'shorthand.ts:2',
      'variable.ts:3',
      'deps.ts:1',
      'parenthesised.ts:4',
      'glob.ts:2',
    ],
  );
  // A listed file is held as it was: each writer it builds says `splitOnLimits: true`.
  assert.deepEqual(
    splittingConstructorOffenders(['deps.ts', 'variable.ts'], ['deps.ts', 'variable.ts'], read),
    [
      'deps.ts: listed among the writers that split on limits, but builds a BulkDataWriter ' +
        'without `splitOnLimits: true`: set it, or take the file off the list',
      'variable.ts: listed among the writers that split on limits, but builds a BulkDataWriter ' +
        'without `splitOnLimits: true`: set it, or take the file off the list',
    ],
  );
});

test('reads a listed file’s constructions as code, whatever a comment or a string around them holds', () => {
  // A parenthesis in a comment at the end of a line carried the first
  // construction to the end of the file, over the second's `splitOnLimits:
  // true`; a `/*` in a string hid the code up to the next comment.
  const opened =
    'const plain = new BulkDataWriter({\n  connection, // the org (as sf gives it\n});\n' +
    'const writer = new BulkDataWriter({ connection, splitOnLimits: true });\n';
  const glob =
    "const FILES = 'data/*';\nconst plain = new BulkDataWriter({ connection });\n" +
    "/** The run's writer. */\nconst writer = new BulkDataWriter({ connection, splitOnLimits: true });\n";
  // A parenthesis that closes in a comment, or one in a string, cut the
  // construction short of its `splitOnLimits: true`.
  const closed =
    'const writer = new BulkDataWriter({\n  connection, // what it sent :)\n' +
    "  log: (line) => out(')' + line),\n  splitOnLimits: true,\n});\n";
  const said =
    '// splitOnLimits: true\nconst writer = new BulkDataWriter({\n  connection,\n  /* splitOnLimits: true */\n});\n';
  // Words of a string, a template or a regular expression are no code: a
  // writer that only says `splitOnLimits: true` there does not split.
  const string =
    "const writer = new BulkDataWriter({ connection, label: 'splitOnLimits: true' });\n";
  const template =
    'const writer = new BulkDataWriter({ connection, label: `splitOnLimits: true` });\n';
  const regex =
    'const writer = new BulkDataWriter({ connection, keeps: /splitOnLimits: true/ });\n';
  const files = {
    'opened.ts': opened,
    'glob.ts': glob,
    'closed.ts': closed,
    'said.ts': said,
    'string.ts': string,
    'template.ts': template,
    'regex.ts': regex,
  };
  const read = (file) => files[file];

  assert.equal(writerConstructions(opened).length, 2);
  assert.match(writerConstructions(opened)[0], /^new BulkDataWriter\(\{\n {2}connection, +\n\}\)$/);
  assert.equal(writerConstructions(glob).length, 2);
  assert.deepEqual(
    splittingConstructorOffenders(Object.keys(files), Object.keys(files), read).map(
      (offender) => offender.split(': ')[0],
    ),
    ['opened.ts', 'glob.ts', 'said.ts', 'string.ts', 'template.ts', 'regex.ts'],
  );
});

test('reads a file not listed that takes a writer which splits from a listed file’s function as wrong, and one that runs the listed run as right', () => {
  const sync =
    'export function splittingWriter(connection) {\n' +
    '  return new BulkDataWriter({ connection, splitOnLimits: true });\n}\n' +
    'export const writerOf = async (connection) => {\n' +
    '  const writer = new BulkDataWriter({ connection, splitOnLimits: true });\n  return writer;\n};\n' +
    'const viaHelper = () => splittingWriter(connection);\nexport { viaHelper as helped };\n' +
    'export async function runSync(connection) {\n' +
    '  const writer = splittingWriter(connection);\n  await writer.write(rows);\n  return writer.calls;\n}\n';
  const files = {
    'cli/sync.ts': sync,
    'src/frozen.ts':
      "import { splittingWriter } from '../cli/sync.js';\nconst writer = splittingWriter(connection);\n",
    'src/csv.ts':
      "import type { Rows } from './rows.js';\nimport {\n  runSync,\n  writerOf as make,\n} from '../cli/sync.js';\n",
    'cli/again.ts': "export { helped } from './sync.js';\n",
    'cli/pipeline.ts': "import { runSync } from './sync.js';\nawait runSync(connection);\n",
    'cli/other.ts': "import { splittingWriter } from './elsewhere.js';\n",
  };
  const read = (file) => files[file];

  assert.deepEqual(splittingWriterExports(sync).sort(), ['helped', 'splittingWriter', 'writerOf']);
  assert.deepEqual(
    splittingConstructorOffenders(['cli/sync.ts'], Object.keys(files), read).map(
      (offender) => offender.split(', a writer')[0],
    ),
    [
      'src/frozen.ts:1: takes splittingWriter',
      'src/csv.ts:4: takes writerOf',
      'cli/again.ts:1: takes helped',
    ],
  );
});

test('each of the four modules has its writers listed', () => {
  assert.deepEqual([...new Set(WRITERS.map((writer) => writer.module))].sort(), [
    'Autopilot',
    'Frozen',
    'Seed',
    'Sync',
  ]);
});

test('the split the writers send through is still tested to never send again a call that may have written', () => {
  // A gate that counts call sites is worth nothing if what they call drifts:
  // the behaviour is the split's own test, which must still be there.
  const tests = readFromRoot('packages/extension/src/core/common/governorLimit.test.ts') ?? '';
  assert.match(
    tests,
    /it\('gives back the call that may have written and the rows held after it on stop, never sending it again'/,
  );
  const split = readFromRoot('packages/extension/src/core/common/governorLimit.ts') ?? '';
  assert.match(split, /export async function sendSplittingOnLimits</);
});

test('reads a writer that splits as such whatever its strings and its comments hold, and none that a string or a comment alone names', () => {
  const imported = "import { sendSplittingOnLimits } from '../../core/common/governorLimit.js';\n";
  const sends = 'await sendSplittingOnLimits<Map<string, number>, Row>(rows, run);\n';
  // A `/*` in a string hid the code up to the next comment's end: the import
  // and the call between them were read as part of a comment.
  const inString = "const files = 'data/*';\n";
  assert.equal(goesThrough(`${inString}${imported}${sends}/* The end. */\n`), true);
  assert.equal(goesThrough(`${imported}const glob = \`src/**\`;\n${sends}/** Done. */\n`), true);
  assert.equal(
    goesThrough(
      "import { sendSplittingOnLimits as send } from '../../core/common/governorLimit.js';\n" +
        'await send(rows, run);\n',
    ),
    true,
  );

  // Named, never called: in a comment, in a string, as a type.
  assert.equal(goesThrough(`${imported}// ${sends}`), false);
  assert.equal(goesThrough(`${imported}const say = 'sendSplittingOnLimits(rows, run)';\n`), false);
  assert.equal(
    goesThrough(
      "import type { sendSplittingOnLimits } from '../../core/common/governorLimit.js';\n" +
        'await sendSplittingOnLimits(rows, run);\n',
    ),
    false,
  );
  // Another function of that name, or one the text of a string imports.
  assert.equal(goesThrough(`function sendSplittingOnLimits() {}\n${sends}`), false);
  assert.equal(goesThrough(`const code = "${imported.trim()}";\n${sends}`), false);
});

test('reads a writer not listed, one that does not split, an exemption with no reason and one no longer needed as wrong', () => {
  const splits =
    "import { sendSplittingOnLimits } from '../../core/common/governorLimit.js';\n" +
    'await sendSplittingOnLimits<number, Row>(rows, run);\n' +
    "conn.sobject('Account').create(rows);\n";
  const named =
    '// sendSplittingOnLimits(rows, run) is what this should call\n' +
    "/** See `sendSplittingOnLimits(`. */\nconn.sobject('Account').create(rows);\n";
  const hashes = "createHash('sha256').update(salt).digest('hex');\n";
  const seed = 'packages/extension/src/modules/seed/';
  const files = {
    [`${seed}a.ts`]: splits,
    [`${seed}b.ts`]: named,
    [`${seed}c.ts`]: named,
    [`${seed}d.ts`]: splits,
    [`${seed}hash.ts`]: hashes,
    [`${seed}unlisted.ts`]: named,
    'packages/extension/src/modules/forge/elsewhere.ts': named,
  };
  const read = (file) => files[file];
  const reason = 'Shared by four callers, each of which settles its rows in a way of its own.';

  assert.deepEqual(orgWriteLines(named), [3]);
  assert.deepEqual(orgWriteLines(hashes), []);
  assert.deepEqual(
    offendersOf([{ module: 'A', file: `${seed}a.ts` }], [`${seed}a.ts`, `${seed}hash.ts`], read),
    [],
  );
  const offenders = offendersOf(
    [
      { module: 'A', file: `${seed}a.ts` },
      { module: 'B', file: `${seed}b.ts` },
      { module: 'C', file: `${seed}c.ts`, exempt: 'later' },
      { module: 'D', file: `${seed}d.ts`, exempt: reason },
      { module: 'E', file: `${seed}e.ts` },
    ],
    Object.keys(files),
    read,
  );
  assert.equal(offenders.length, 5);
  assert.match(offenders[0], /seed\/unlisted\.ts:3: writes records and is not among the writers/);
  assert.match(offenders[1], /^B — .*b\.ts: writes records without sendSplittingOnLimits/);
  assert.match(offenders[2], /^C — .*c\.ts: exempt without a reason/);
  assert.match(offenders[3], /^D — .*d\.ts: goes through sendSplittingOnLimits now/);
  assert.match(offenders[4], /^E — .*e\.ts: no such file/);
});
