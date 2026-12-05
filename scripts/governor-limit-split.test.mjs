import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every writer of records into a target org sends its REST calls through
 * `sendSplittingOnLimits`, or says why it does not yet.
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
 * it. So the writers are listed here, and each one either calls
 * `sendSplittingOnLimits` or carries the reason it does not. A reason is
 * never empty, and an exemption whose writer has since learnt it goes: the
 * list stays what the code is.
 */

const ROOT = join(import.meta.dirname, '..');

/**
 * The writers of records into a target org of the modules that write rows,
 * Forge apart: the file that sends their REST calls, or that hands them to
 * the writer that does.
 *
 * `exempt` is the reason a writer does not split yet, said as a reason: what
 * it would change, or why it is not worth building. Lifted once the writer
 * goes through `sendSplittingOnLimits`, which this gate then asks for.
 */
export const WRITERS = [
  {
    module: 'Seed',
    file: 'packages/extension/src/modules/seed/seedInsert.ts',
    writes: 'the records of a seed, the panel’s and the command line’s, through REST',
  },
  {
    module: 'Sync',
    file: 'packages/extension/src/modules/sync/DataSync.ts',
    writes: 'the records of a sync, through the writer below',
    exempt:
      'Sync hands its rows to BulkDataWriter, which Frozen, the CSV import, the clone from ' +
      'another org and Realtime write through too: splitting there changes how each of them ' +
      'settles its rows, and goes in with their tests.',
  },
  {
    module: 'Sync',
    file: 'packages/extension/src/modules/sync/BulkDataWriter.ts',
    writes: 'the REST calls of Sync, Frozen, the CSV import, the clone and Realtime',
    exempt:
      'Shared by Sync, Frozen, the CSV import, the clone from another org and Realtime: ' +
      'splitting its REST calls changes how each of them settles its rows, and goes in with ' +
      'their tests.',
  },
  {
    module: 'Frozen',
    file: 'packages/extension/src/modules/frozendataset/FrozenDatasetLoader.ts',
    writes: 'the records of a frozen dataset, through Sync’s writer (`BulkDmlWriterAdapter`)',
    exempt:
      'The loader journals the records of each call by their place in the insert, the calls ' +
      'answering in order (`answeredInOrder`): rows held, then sent again smaller, answer out ' +
      'of that order, which the journal has to learn first.',
  },
  {
    module: 'Autopilot',
    file: 'packages/extension/src/modules/autopilot/AutopilotExecutor.ts',
    writes: 'the records of an Autopilot run, through `autopilotComposition`',
    exempt:
      'Autopilot’s writes are to move into Forge, whose writer splits already: a second way ' +
      'of splitting is not built in a module on its way out.',
  },
];

/** The fewest words a reason holds: a name or a word is no reason. */
const REASON_WORDS = 8;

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
 * What is wrong with `writers`, each read by `read` (`undefined` for a file
 * that is not there): a writer gone, one that does not split and says no
 * reason, a reason too short to be one, and an exemption its writer no
 * longer needs.
 */
export function offendersOf(writers, read) {
  const offenders = [];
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

/** A tracked file's text, or undefined when it is not there. */
function readFromRoot(file) {
  const path = join(ROOT, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

test('every writer of records of Seed, Sync, Frozen and Autopilot splits a call a limit refused, or says why not', () => {
  assert.deepEqual(offendersOf(WRITERS, readFromRoot), []);
});

test('each of the four modules has its writer listed', () => {
  assert.deepEqual([...new Set(WRITERS.map((writer) => writer.module))].sort(), [
    'Autopilot',
    'Frozen',
    'Seed',
    'Sync',
  ]);
});

test('the module the writers send through still splits a refused call, and never sends one that threw', () => {
  // A gate that counts call sites is worth nothing if what they call drifts.
  const text = readFromRoot('packages/extension/src/core/common/governorLimit.ts') ?? '';
  assert.match(text, /export async function sendSplittingOnLimits</);
  assert.match(text, /A call that threw, which may have written, is never sent again/);
});

test('reads a writer that does not split, an exemption with no reason and one no longer needed as wrong', () => {
  const splits =
    "import { sendSplittingOnLimits } from '../../core/common/governorLimit.js';\n" +
    'await sendSplittingOnLimits<number, Row>(rows, run);\n';
  const named =
    '// sendSplittingOnLimits(rows, run) is what this should call\n' +
    "/** See `sendSplittingOnLimits(`. */\nconn.sobject('Account').create(rows);\n";
  const files = { 'a.ts': splits, 'b.ts': named, 'c.ts': named, 'd.ts': splits };
  const read = (file) => files[file];
  const reason = 'Shared by four callers, each of which settles its rows in a way of its own.';

  assert.deepEqual(offendersOf([{ module: 'A', file: 'a.ts' }], read), []);
  assert.deepEqual(offendersOf([{ module: 'C', file: 'c.ts', exempt: reason }], read), []);
  const offenders = offendersOf(
    [
      { module: 'B', file: 'b.ts' },
      { module: 'C', file: 'c.ts', exempt: 'later' },
      { module: 'D', file: 'd.ts', exempt: reason },
      { module: 'E', file: 'e.ts' },
    ],
    read,
  );
  assert.equal(offenders.length, 4);
  assert.match(offenders[0], /^B — b\.ts: writes records without sendSplittingOnLimits/);
  assert.match(offenders[1], /^C — c\.ts: exempt without a reason/);
  assert.match(offenders[2], /^D — d\.ts: goes through sendSplittingOnLimits now/);
  assert.match(offenders[3], /^E — e\.ts: no such file/);
});
