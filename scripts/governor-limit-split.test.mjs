import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { moduleFileOf, takenByImports } from './import-forms.mjs';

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
 * a copy's from another org, a Frozen load's and a Realtime session's have.
 * The files that build one so are listed too
 * (`SPLITTING_CONSTRUCTORS`), and held
 * to the code. Any other file that names `splitOnLimits` is wrong, however
 * it is written: a first gate read `splitOnLimits: true` in the call alone,
 * and let `{ …, splitOnLimits }`, `splitOnLimits: enabled`, `(true)` and deps
 * built before the `new` through.
 *
 * A listed file's constructions are read as TypeScript reads them: a
 * parenthesis in a comment at the end of a line (`connection, // the org (as
 * sf gives it`) carried the construction to the end of the file, and a `/*`
 * in a string hid the code up to the next comment. What a listed file exports
 * that hands out a writer which splits, built there, is one the file it is
 * imported into builds too: that file is named, as one naming `splitOnLimits`
 * is, unless it is listed with how it bounds and says the smaller calls
 * (`SPLITTING_TAKERS`).
 *
 * That rule follows every form of an import (`import-forms.mjs`), from file to
 * file: named, default, `import * as`, `import(…)`, and each `export … from`.
 * It reads as handing out a writer a function, a method or an object that
 * gives it back as it is or in an object, through `?:`, a cast, a wrapper
 * built over it or a name assigned after its declaration. A writer read back
 * out of an object by its property (`built.writer`) it takes for something
 * else, as `writer.calls` is; none is handed on so today.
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
      'It sends no call of its own past the one it hands that pass: its records go through the ' +
      'writer it builds to split on limits (`SPLITTING_CONSTRUCTORS`), and the pass splits the ' +
      'updates out of the same allowance (`patchCycleFkUpdates`, `splitting`).',
  },
  {
    module: 'Sync',
    file: 'packages/extension/src/modules/sync/BulkDataWriter.ts',
    writes:
      'the REST calls of Sync, Frozen, the CSV import, the clone and Realtime, and the rows a ' +
      'Bulk API job of theirs was refused for a limit, sent again by REST: split only for the ' +
      'writers built with `splitOnLimits` (`SPLITTING_CONSTRUCTORS`): Sync’s, the CSV import’s, ' +
      'the clone’s, Frozen’s and Realtime’s',
  },
  {
    module: 'Sync',
    file: 'packages/extension/src/modules/sync/relationsMadeAgain.ts',
    writes:
      'the relations of contacts to other accounts the removal of a sync makes again, the ' +
      'panel’s and the command line’s',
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
 * import's, a copy's from another org and a Frozen load's, a checkpoint's
 * replay among them, whose gate bounds the smaller calls by what the target
 * has left and whose result says what they cost. A Realtime session builds a
 * writer for each write, and hands each the sizes and the allowance of the
 * session (`sessionSplitting`), bounded by what the target has left today:
 * the first write alone pays for the size a limit calls for, and the
 * session's notes say what it cost.
 */
export const SPLITTING_CONSTRUCTORS = [
  'packages/extension/cli/sandforge-sync.ts',
  'packages/extension/src/bridge/handlers/SyncOpsHandler.ts',
  'packages/extension/src/bridge/handlers/SeedCloneHandler.ts',
  'packages/extension/src/bridge/handlers/SeedCsvHandler.ts',
  'packages/extension/src/bridge/handlers/RealtimeHandler.ts',
  'packages/extension/src/modules/frozendataset/loadWriters.ts',
];

/**
 * The files that get a writer which splits from a listed file rather than
 * build it: `takes`, the name of what gives it, and `bounds`, how the smaller
 * calls are bounded and said there. One that no longer takes it goes.
 */
export const SPLITTING_TAKERS = [
  {
    file: 'packages/extension/src/bridge/handlers/FrozenDatasetHandler.ts',
    takes: 'loadWriters',
    bounds:
      'The gate of a load bounds the smaller calls of its two writers by what the target has ' +
      'left (`limitBy`), and the load’s report says what they cost (`smallerCallsPart`).',
  },
];

/** What a BulkDataWriter's construction says to split on limits. */
const SPLITS_ON_LIMITS = /\bsplitOnLimits\s*:\s*true\b/;

/** The writer that reads `splitOnLimits`, the one source besides the listed that names it. */
export const BULK_DATA_WRITER = 'packages/extension/src/modules/sync/BulkDataWriter.ts';

/** The lines of `text` that name `splitOnLimits` in its code or in a string, no comment read. */
export function splitOnLimitsLines(text) {
  if (!text.includes('splitOnLimits')) return [];
  return withoutComments(text)
    .split('\n')
    .flatMap((line, at) => (/\bsplitOnLimits\b/.test(line) ? [at + 1] : []));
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
 * characters before it, no comment read — the shape
 * `duplicate-rule-header.test.mjs` finds them by, a hash's `.update(` and a
 * template saved locally left out.
 */
export function orgWriteLines(text) {
  if (!text.includes('.sobject(')) return [];
  const code = withoutComments(text);
  const lines = [];
  const pattern = /\.(create|upsert|update)\(/g;
  let match;
  while ((match = pattern.exec(code)) !== null) {
    if (!/\.sobject\(/.test(code.slice(Math.max(0, match.index - 200), match.index))) continue;
    lines.push(code.slice(0, match.index).split('\n').length);
  }
  return lines;
}

/** `text` as TypeScript parses it, each node with its parent. */
function parsed(text) {
  return ts.createSourceFile('read.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** Where a node of a parsed text stands, the same in two parsings of that text. */
const placeOf = (node) => `${node.pos}:${node.end}`;

/** The module that holds `sendSplittingOnLimits`, as a file and as an import ends it. */
const SPLIT_MODULE = /\/governorLimit\.[jt]s$/;

/**
 * Whether `file`, read by `read`, exports `sendSplittingOnLimits` as `name`:
 * its own module, or one that exports it again, however many files between.
 */
function exportsTheSplit(file, name, read, seen = new Set()) {
  if (file === undefined || seen.has(`${file} ${name}`)) return false;
  if (SPLIT_MODULE.test(file)) return name === 'sendSplittingOnLimits';
  seen.add(`${file} ${name}`);
  const text = read(file);
  if (text === undefined || !text.includes('export')) return false;
  const source = parsed(text);
  const again = exportedNames(source);
  return takenByImports(source).some((taken) => {
    const as = [taken.exportedAs, ...(again.get(taken.local) ?? [])];
    if (!as.includes(name) && !as.includes('*')) return false;
    const given = taken.name === '*' ? name : taken.name;
    return exportsTheSplit(moduleFileOf(file, taken.from), given, read, seen);
  });
}

/**
 * Whether `text`, of the file `file`, sends through `sendSplittingOnLimits`:
 * taken from the module that holds it, or from one that exports it again, and
 * called as it is taken. Read from the parsed code: a string that held a
 * comment's opening hid the import and the call from an expression over the
 * text.
 */
export function goesThrough(text, file = 'read.ts', read = () => undefined) {
  const source = parsed(text);
  const names = new Set();
  const places = new Set();
  for (const { from, name, local, node } of takenByImports(source)) {
    if (!(SPLIT_MODULE.test(from) && name === 'sendSplittingOnLimits')) {
      if (!exportsTheSplit(moduleFileOf(file, from), name, read)) continue;
    }
    if (local !== undefined) names.add(local);
    if (node !== undefined) places.add(placeOf(node));
  }
  let called = false;
  const visit = (node) => {
    called ||=
      ts.isCallExpression(node) &&
      (places.has(placeOf(node.expression)) ||
        (ts.isIdentifier(node.expression) && names.has(node.expression.text)));
    if (!called) ts.forEachChild(node, visit);
  };
  if (names.size + places.size > 0) visit(source);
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
    const through = goesThrough(text, writer.file, read);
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
 * `text` parsed, and its code with each comment and, unless `strings` are
 * kept, the inside of each string, template and regular expression blanked,
 * newlines kept: what it says in code alone, at the same offsets.
 */
function readCode(text, { strings = false } = {}) {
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
      !strings &&
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isRegularExpressionLiteral(node) ||
        ts.isTemplateLiteralToken(node))
    ) {
      blank(node.getStart(file) + 1, node.end - 1);
    }
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  return { file, code: chars.join('') };
}

/** `text` with its comments blanked, a `/*` in a string read as the string it is. */
function withoutComments(text) {
  return readCode(text, { strings: true }).code;
}

/** What tells a construction of a BulkDataWriter in `file`, whatever name its import gives it. */
function writerBuilderOf(file) {
  const names = new Set(['BulkDataWriter']);
  const places = new Set();
  for (const { name, local, node } of takenByImports(file)) {
    if (name !== 'BulkDataWriter') continue;
    if (local !== undefined) names.add(local);
    if (node !== undefined) places.add(placeOf(node));
  }
  return (node) =>
    ts.isNewExpression(node) &&
    (places.has(placeOf(node.expression)) || names.has(node.expression.getText(file)));
}

/**
 * The constructions of a BulkDataWriter in `text`, as code: each from `new
 * BulkDataWriter(` to the parenthesis that closes it, its comments and the
 * inside of its strings blanked.
 */
export function writerConstructions(text) {
  const { file, code } = readCode(text);
  const buildsWriter = writerBuilderOf(file);
  const found = [];
  const visit = (node) => {
    if (buildsWriter(node)) found.push(code.slice(node.getStart(file), node.end));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The names each top-level variable, function or class of `file` is exported under. */
function exportedNames(file) {
  const names = new Map();
  const add = (local, name) => names.set(local, [...(names.get(local) ?? []), name]);
  const flags = (node) => ts.getCombinedModifierFlags(node);
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      const local = statement.name?.text ?? 'default';
      if (flags(statement) & ts.ModifierFlags.Default) add(local, 'default');
      else if (flags(statement) & ts.ModifierFlags.Export) add(local, local);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!(flags(declaration) & ts.ModifierFlags.Export)) continue;
        for (const local of boundNames(declaration.name)) add(local, local);
      }
    } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier) {
      for (const element of statement.exportClause?.elements ?? []) {
        add((element.propertyName ?? element.name).text, element.name.text);
      }
    } else if (ts.isExportAssignment(statement)) {
      add('default', 'default');
    }
  }
  return names;
}

/** The variables a declaration of `name`, an identifier or a pattern, makes. */
function boundNames(name) {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isBindingElement(element) ? boundNames(element.name) : [],
  );
}

const isPrivate = (member) =>
  ts.isPrivateIdentifier(member.name ?? member) ||
  (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private) !== 0;

/** Whether `node` gives back the writer it is given, the dates its calls move kept (`MovedDates.writing`). */
const watchesWriter = (node) =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === 'writing';

/** The operators whose value is one of the two they stand between. */
const EITHER = new Set([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.EqualsToken,
]);

/**
 * The names under which `text` exports a writer that splits on limits, built
 * there or got through `taken`, what the file imports of others that hand one
 * out (`names`, the variables that hold it, and `places`, the `held.name` that
 * read it): the writer itself, an object that holds it, or a function or a
 * method that gives either back. A function that only runs with the writer it
 * builds hands none out.
 */
export function splittingWriterExports(text, taken = { names: [], places: [] }) {
  const { file, code } = readCode(text);
  const buildsWriter = writerBuilderOf(file);
  const splits = (node) =>
    buildsWriter(node) && SPLITS_ON_LIMITS.test(code.slice(node.getStart(file), node.end));
  const places = new Set(taken.places);
  /** Whether `node`, where `kept` names what holds one, is a writer that splits or hands one out. */
  const holds = (node, kept) => {
    if (splits(node) || places.has(placeOf(node))) return true;
    if (
      ts.isAwaitExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      return holds(node.expression, kept);
    }
    if (ts.isIdentifier(node)) return kept.has(node.text);
    if (ts.isPropertyAccessExpression(node)) {
      return node.expression.kind === ts.SyntaxKind.ThisKeyword && kept.has(node.getText(file));
    }
    if (ts.isConditionalExpression(node)) {
      return holds(node.whenTrue, kept) || holds(node.whenFalse, kept);
    }
    if (ts.isBinaryExpression(node)) {
      if (!EITHER.has(node.operatorToken.kind)) return false;
      return holds(node.left, kept) || holds(node.right, kept);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.some((one) => holds(one, kept));
    if (ts.isSpreadElement(node)) return holds(node.expression, kept);
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((member) => memberHolds(member, kept));
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return givesBack(node, kept);
    if (ts.isClassExpression(node)) return classHolds(node, kept);
    if (ts.isNewExpression(node) || watchesWriter(node)) {
      return (node.arguments ?? []).some((one) => holds(one, kept));
    }
    // A method of what holds one is not followed: `writer.write(rows)` gives no writer back.
    return (
      ts.isCallExpression(node) &&
      (places.has(placeOf(node.expression)) || !ts.isPropertyAccessExpression(node.expression)) &&
      holds(node.expression, kept)
    );
  };
  /** Whether a member of an object or of a class is a writer that splits, or gives one back. */
  const memberHolds = (member, kept) => {
    if (ts.isShorthandPropertyAssignment(member)) return kept.has(member.name.text);
    if (ts.isSpreadAssignment(member)) return holds(member.expression, kept);
    if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) {
      return givesBack(member, kept);
    }
    return member.initializer !== undefined && holds(member.initializer, kept);
  };
  /** `kept`, and what the declarations and the assignments of `body` hold one in, `known` told. */
  const keptIn = (body, kept, skips) => {
    const all = new Set(kept);
    const visit = (node) => {
      if (ts.isVariableDeclaration(node) && node.initializer && holds(node.initializer, all)) {
        for (const name of boundNames(node.name)) all.add(name);
      } else if (ts.isFunctionDeclaration(node) && node.name && givesBack(node, all)) {
        all.add(node.name.text);
      } else if (ts.isClassDeclaration(node) && node.name && classHolds(node, all)) {
        all.add(node.name.text);
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        holds(node.right, all)
      ) {
        all.add(node.left.getText(file));
      }
      if (!skips(node)) ts.forEachChild(node, visit);
    };
    // Until nothing more holds one: a name may be read above where it is given.
    for (let size = -1; size !== all.size;) {
      size = all.size;
      ts.forEachChild(body, visit);
    }
    return all;
  };
  /** Whether the function `fn` gives back a writer that splits, or what holds one. */
  const givesBack = (fn, outer) => {
    if (fn.body === undefined) return false;
    if (!ts.isBlock(fn.body)) return holds(fn.body, outer);
    const kept = keptIn(fn.body, outer, ts.isFunctionLike);
    let found = false;
    const visit = (node) => {
      if (found || ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) found = holds(node.expression, kept);
      if (!found) ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn.body, visit);
    return found;
  };
  /** Whether a member of a class that its users reach is such a writer, or gives one back. */
  const classHolds = (declared, outer) => {
    const fields = new Set(outer);
    for (const member of declared.members) {
      if (!ts.isPropertyDeclaration(member) || !member.initializer) continue;
      if (holds(member.initializer, outer)) fields.add(`this.${member.name.getText(file)}`);
    }
    const kept = keptIn(declared, fields, (node) => ts.isClassLike(node));
    return declared.members.some((member) => {
      if (isPrivate(member)) return false;
      const field = ts.isPropertyDeclaration(member) && `this.${member.name.getText(file)}`;
      return field ? kept.has(field) : memberHolds(member, kept);
    });
  };
  const kept = keptIn(
    file,
    new Set(taken.names),
    (node) => !ts.isVariableStatement(node) && !ts.isVariableDeclarationList(node),
  );
  for (const statement of file.statements) {
    // `export default …`, of an expression or of a function or a class without a name.
    const unnamed =
      (ts.isExportAssignment(statement) && holds(statement.expression, kept)) ||
      (ts.isFunctionDeclaration(statement) && !statement.name && givesBack(statement, kept)) ||
      (ts.isClassDeclaration(statement) && !statement.name && classHolds(statement, kept));
    if (unnamed) kept.add('default');
  }
  return [...exportedNames(file)].flatMap(([local, names]) => (kept.has(local) ? names : []));
}

/**
 * What each file of `files` takes that hands out a writer which splits on
 * limits, from the files of `listed` on: by file, each import's line, the name
 * it takes and the file it takes it from. One that exports it again, or gives
 * back what it got through it, is followed in turn.
 */
function takenWriters(listed, files, read) {
  const handedOut = new Map();
  const takenBy = new Map();
  const texts = new Map(files.map((file) => [file, read(file) ?? '']));
  const look = (file) => {
    const text = texts.get(file) ?? read(file);
    if (text === undefined) return;
    const names = [];
    const places = [];
    const exported = [];
    const taken = [];
    for (const { from, name, line, local, node, exportedAs } of takenByImports(parsed(text))) {
      const module = moduleFileOf(file, from);
      const given = handedOut.get(module) ?? [];
      const known = name === '*' ? given : given.filter((one) => one === name);
      if (known.length === 0) continue;
      taken.push({ line, name: known.join(', '), from: module });
      if (local !== undefined) names.push(local);
      if (node !== undefined) places.push(placeOf(node));
      if (exportedAs === '*') exported.push(...known.filter((one) => one !== 'default'));
      else if (exportedAs !== undefined) exported.push(exportedAs);
    }
    if (taken.length > 0) takenBy.set(file, taken);
    exported.push(...splittingWriterExports(text, { names, places }));
    const before = handedOut.get(file) ?? [];
    if (exported.every((name) => before.includes(name))) return;
    handedOut.set(file, [...new Set([...before, ...exported])]);
    // An import names the file it reads: no other needs parsing.
    const named = posix.basename(file, '.ts');
    for (const [other, said] of texts) if (other !== file && said.includes(named)) look(other);
  };
  for (const file of listed) look(file);
  return takenBy;
}

/**
 * What is wrong with `listed` against the files `files` names, each read by
 * `read`: a file not listed, BulkDataWriter's own apart, that names
 * `splitOnLimits` at all, or takes a writer that splits from a listed one and
 * is not among `takers`, a listed one that builds a BulkDataWriter which does
 * not split, or none, a listed file gone, and a taker that takes nothing.
 */
export function splittingConstructorOffenders(listed, files, read, takers = []) {
  const offenders = [];
  const takenBy = takenWriters(listed, files, read);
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
      const allowed = takers.filter((taker) => taker.file === file).map(({ takes }) => takes);
      for (const { line, name, from } of takenBy.get(file) ?? []) {
        if (allowed.includes(name)) continue;
        offenders.push(
          `${file}:${line}: takes ${name}, a writer that splits on limits got from ${from}, ` +
            'and is not among the writers that split on limits: list it once its gate bounds ' +
            'the smaller calls and its result says them, with its tests',
        );
      }
    }
  }
  for (const { file, takes, bounds } of takers) {
    if (!(takenBy.get(file) ?? []).some(({ name }) => name === takes)) {
      offenders.push(`${file}: takes no writer that splits through ${takes}; take it off the list`);
    }
    if (wordsOf(bounds).length < REASON_WORDS) {
      offenders.push(`${file}: does not say how it bounds and says the smaller calls it takes`);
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
    splittingConstructorOffenders(
      SPLITTING_CONSTRUCTORS,
      sourceFiles(),
      readFromRoot,
      SPLITTING_TAKERS,
    ),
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

test('follows a writer that splits from file to file, whatever form its import has', () => {
  // The gate read `import { f }` and `export { f } from` alone: each of these
  // took the writer of a listed file into one no gate bounds, and passed.
  const forms = {
    'cli/named.ts': "import { build as make } from './sync.js';\nmake(connection);\n",
    'cli/default.ts': "import build from './sync.js';\nbuild(connection);\n",
    'cli/defaultNamed.ts': "import { default as build } from './sync.js';\nbuild(connection);\n",
    'cli/namespace.ts': "import * as sync from './sync.js';\nsync.build(connection);\n",
    'cli/apart.ts': "import * as sync from './sync.js';\nconst { build } = sync;\n",
    'cli/handedOn.ts': "import * as sync from './sync.js';\nrun(sync);\n",
    'cli/awaited.ts': "const { build } = await import('./sync.js');\nbuild(connection);\n",
    'cli/chained.ts': "import('./sync.js').then((sync) => sync.build(connection));\n",
    'cli/read.ts': "const writer = (await import('./sync.js')).build(connection);\n",
    'cli/again.ts': "export * from './sync.js';\n",
    'cli/third.ts': "import { build } from './again.js';\nbuild(connection);\n",
    'cli/whole.ts': "export * as sync from './sync.js';\n",
    'cli/fourth.ts': "import { sync } from './whole.js';\nsync.build(connection);\n",
    'cli/through.ts':
      "import * as sync from './sync.js';\nexport const writerOf = () => sync.build(connection);\n",
    'cli/fifth.ts': "import { writerOf } from './through.js';\nwriterOf();\n",
  };
  const files = {
    'cli/sync.ts':
      'export function build(connection) {\n' +
      '  return new BulkDataWriter({ connection, splitOnLimits: true });\n}\n' +
      'export default build;\nexport const runSync = (rows) => build(connection).write(rows);\n',
    ...forms,
    // What takes no writer: a type, the run alone, another module's function.
    'cli/typed.ts': "import type { build } from './sync.js';\nlet make: typeof build;\n",
    'cli/runs.ts': "import * as sync from './sync.js';\nawait sync.runSync(rows);\n",
    'cli/runsLater.ts': "const { runSync } = await import('./sync.js');\nawait runSync(rows);\n",
    'cli/other.ts': "import * as sync from './elsewhere.js';\nsync.build(connection);\n",
    'cli/said.ts': "// import { build } from './sync.js';\nconst code = \"import('./sync.js')\";\n",
    'cli/ran.ts': "await import('./sync.js');\n",
  };
  const read = (file) => files[file];
  const offenders = splittingConstructorOffenders(['cli/sync.ts'], Object.keys(files), read);

  assert.deepEqual(
    offenders.map((offender) => offender.split(':')[0]),
    Object.keys(forms),
  );
  assert.match(
    offenders[0],
    /^cli\/named\.ts:1: takes build, .* got from cli\/sync\.ts, and is not/,
  );
  assert.match(offenders[5], /^cli\/handedOn\.ts:2: takes build, default, /);
  assert.match(offenders[14], /^cli\/fifth\.ts:1: takes writerOf, .* got from cli\/through\.ts/);
});

test('reads a writer that splits as handed out however a listed file gives it back, and none that is only used', () => {
  const writer = 'new BulkDataWriter({ connection, splitOnLimits: true })';
  const handing = {
    object: `export const f = () => ({ writer: ${writer}, notes: [] });`,
    shorthand: `export function f() {\n  const writer = ${writer};\n  return { writer };\n}`,
    either: `export const f = (splits) => (splits ? ${writer} : undefined);`,
    cast: `export const f = () => ${writer} as DataWriter;`,
    later: `export function f() {\n  let writer;\n  writer = ${writer};\n  return writer;\n}`,
    wrapped: `export const f = () => new Adapter(${writer});`,
    watched: `export const f = (dates, org) => dates.writing(org, ${writer});`,
    inner: `export function f() {\n  const make = () => ${writer};\n  return { writer: make() };\n}`,
    apart: `const both = () => ({ writer: ${writer} });\nexport function f() {\n  const { writer } = both();\n  return writer;\n}`,
    method: `export class f {\n  writer() {\n    return ${writer};\n  }\n}`,
    field: `export class f {\n  constructor() {\n    this.writer = ${writer};\n  }\n  get kept() {\n    return this.writer;\n  }\n}`,
    held: `export const f = { writer: () => ${writer} };`,
    renamed: `import { BulkDataWriter as Writer } from './BulkDataWriter.js';\nexport const f = () => new Writer({ connection, splitOnLimits: true });`,
  };
  for (const [way, text] of Object.entries(handing)) {
    assert.deepEqual(splittingWriterExports(text), ['f'], way);
  }
  for (const text of [
    `export default () => ${writer};`,
    `export default function () {\n  return ${writer};\n}`,
    `function f() {\n  return ${writer};\n}\nexport { f as default };`,
  ]) {
    assert.deepEqual(splittingWriterExports(text), ['default'], text);
  }
  const using = {
    ran: `export async function f(rows) {\n  const writer = ${writer};\n  await writer.write(rows);\n  return { calls: writer.calls };\n}`,
    privately: `export class f {\n  private readonly writer = ${writer};\n  private make() {\n    return ${writer};\n  }\n  run(rows) {\n    return this.writer.write(rows);\n  }\n}`,
    plain: 'export const f = () => new BulkDataWriter({ connection });',
    unexported: `const f = () => ${writer};\nexport const calls = 1;`,
  };
  for (const [way, text] of Object.entries(using)) {
    assert.deepEqual(splittingWriterExports(text), [], way);
  }
});

test('lets a listed taker take the writer it says it bounds, and names one that takes none or says nothing', () => {
  const files = {
    'src/writers.ts':
      'export const writers = () => ({ writer: new BulkDataWriter({ splitOnLimits: true }) });\n' +
      'export const spare = () => new BulkDataWriter({ splitOnLimits: true });\n',
    'src/load.ts': "import { writers, spare } from './writers.js';\n",
    'src/gone.ts': 'export const nothing = 1;\n',
  };
  const bounds = 'Its gate bounds the smaller calls by what is left, and its report says them.';
  const offenders = splittingConstructorOffenders(
    ['src/writers.ts'],
    Object.keys(files),
    (file) => files[file],
    [
      { file: 'src/load.ts', takes: 'writers', bounds },
      { file: 'src/gone.ts', takes: 'writers', bounds },
      { file: 'src/load.ts', takes: 'spare', bounds: 'later' },
    ],
  );

  assert.deepEqual(offenders, [
    'src/gone.ts: takes no writer that splits through writers; take it off the list',
    'src/load.ts: does not say how it bounds and says the smaller calls it takes',
  ]);
});

test('reads the code past a comment opened in a string, and beside a comment on its line', () => {
  // A line that opened with a comment was read as one whole, the code after
  // the comment with it; a comment that named the option was code.
  assert.deepEqual(
    splitOnLimitsLines(
      "const FILES = 'data/*';\n/* the run's */ const deps = { splitOnLimits: true };\n" +
        'run(deps); // splitOnLimits\n/** The end. */\n',
    ),
    [2],
  );
  assert.deepEqual(
    orgWriteLines(
      "const FILES = 'data/*';\n/* its rows */ conn.sobject('Account').create(rows);\n" +
        "read(); // conn.sobject('Account').create(rows)\n/** The end. */\n",
    ),
    [2],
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

  // By every form of import, from its module or from one that exports it again.
  const limits = "'../../core/common/governorLimit.js'";
  for (const taking of [
    `import * as limits from ${limits};\nawait limits.sendSplittingOnLimits(rows, run);\n`,
    `const { sendSplittingOnLimits: send } = await import(${limits});\nawait send(rows, run);\n`,
    `export {};\nawait (await import(${limits})).sendSplittingOnLimits(rows, run);\n`,
    "import { send } from './again.js';\nawait send(rows, run);\n",
    "import * as again from './all.js';\nawait again.send(rows, run);\n",
  ]) {
    const files = {
      'src/a/b/again.ts': `export { sendSplittingOnLimits as send } from ${limits};\n`,
      'src/a/b/all.ts': "export * from './again.js';\n",
    };
    assert.equal(
      goesThrough(taking, 'src/a/b/writer.ts', (file) => files[file]),
      true,
      taking,
    );
  }
  assert.equal(
    goesThrough(`import * as limits from ${limits};\nlimits.limitSplitting();\n`),
    false,
  );
  assert.equal(
    goesThrough(
      "import { send } from './again.js';\nawait send(rows);\n",
      'src/writer.ts',
      () => 'export const send = 1;\n',
    ),
    false,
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
