import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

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
 * may cost and a result that says them, which a Sync run's alone have. The
 * files that build one so are listed too (`SPLITTING_CONSTRUCTORS`), and held
 * to the code. Any other file that names `splitOnLimits` is wrong, however
 * it is written: a first gate read `splitOnLimits: true` in the call alone,
 * and let `{ …, splitOnLimits }`, `splitOnLimits: enabled`, `(true)` and deps
 * built before the `new` through.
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
      'The clone’s records go through a BulkDataWriter built without `splitOnLimits`, and its ' +
      'second pass is handed no allowance (`patchCycleFkUpdates`, which splits only when given ' +
      'one): neither splits, a change of the clone made with its tests, its gate bounding the ' +
      'calls the split may cost and its result saying them.',
  },
  {
    module: 'Sync',
    file: 'packages/extension/src/modules/sync/BulkDataWriter.ts',
    writes:
      'the REST calls of Sync, Frozen, the CSV import, the clone and Realtime, and the rows a ' +
      'Bulk API job of theirs was refused for a limit, sent again by REST: split only for the ' +
      'writers built with `splitOnLimits` (`SPLITTING_CONSTRUCTORS`), Sync’s',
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
      'Its records go through a BulkDataWriter built without `splitOnLimits` ' +
      '(`FrozenDatasetHandler`): a call a limit refused stays refused. Splitting it is a change ' +
      'of the load made with its tests, its gate bounding the calls the split may cost and its ' +
      'result saying them.',
  },
  {
    module: 'Autopilot',
    file: 'packages/extension/src/composition/autopilotComposition.ts',
    writes: 'the records and updates of an Autopilot run from the panel',
    exempt:
      'Autopilot’s writes are to move into Forge, whose writer splits already: a second way ' +
      'of splitting is not built in a module on its way out.',
  },
  {
    module: 'Autopilot',
    file: 'packages/extension/cli/sandforge-autopilot.ts',
    writes: 'the records and updates of an Autopilot run from the command line',
    exempt:
      'Autopilot’s writes are to move into Forge, whose writer splits already: a second way ' +
      'of splitting is not built in a module on its way out.',
  },
];

/**
 * The files that build a BulkDataWriter which splits a call a limit refused
 * (`splitOnLimits`): a Sync run's, the panel's and the command line's, whose
 * gate bounds the smaller calls by what the target has left and whose result
 * says what they cost. Frozen, the CSV import, the clone from another org
 * and Realtime build theirs without it: none hands its writer such a bound
 * or says the cost, and Realtime builds a writer for each write, which would
 * pay the refused call, the record on its own and the halves every time.
 */
export const SPLITTING_CONSTRUCTORS = [
  'packages/extension/cli/sandforge-sync.ts',
  'packages/extension/src/bridge/handlers/SyncOpsHandler.ts',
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

/** `text` without its comments: a call a comment names is none. */
function codeOf(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

/**
 * Whether `text` sends through `sendSplittingOnLimits`: imported from the
 * module that holds it, and called, a generic call included.
 */
export function goesThrough(text) {
  const code = codeOf(text);
  const imported =
    /import\s*\{[^}]*\bsendSplittingOnLimits\b[^}]*\}\s*from\s*'[^']*\/governorLimit\.js'/.test(
      code,
    );
  const called = /\bsendSplittingOnLimits\s*(?:<[^<>()]*>)?\s*\(/.test(code);
  return imported && called;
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
 * The constructions of a BulkDataWriter in `text`, comments apart: each from
 * `new BulkDataWriter(` to the parenthesis that closes it.
 */
export function writerConstructions(text) {
  const code = codeOf(text);
  const found = [];
  const pattern = /\bnew\s+BulkDataWriter\s*\(/g;
  let match;
  while ((match = pattern.exec(code)) !== null) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < code.length; end++) {
      if (code[end] === '(') depth++;
      else if (code[end] === ')' && --depth === 0) break;
    }
    found.push(code.slice(match.index, end + 1));
  }
  return found;
}

/**
 * What is wrong with `listed` against the files `files` names, each read by
 * `read`: a file not listed, BulkDataWriter's own apart, that names
 * `splitOnLimits` at all, a listed one that builds a BulkDataWriter which does
 * not split, or none, and a listed file gone.
 */
export function splittingConstructorOffenders(listed, files, read) {
  const offenders = [];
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

test('BulkDataWriter splits a call a limit refused for a Sync run’s writers alone, the panel’s and the command line’s', () => {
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
