/**
 * The contract of a refusal on the command line, played whole.
 *
 * A pipeline reads three things of a run refused before its first write: the
 * exit code, the JSON on stdout under `--json`, and the `refused (CODE): …`
 * line. The real gates of the 1.88.0 found each of them broken on its own
 * while every test of it held: a dry run that ended on 0 with
 * `"wouldBeRefused": null` where the run it rehearsed was refused, a real
 * run's `--json` that left stdout empty, an exit 2 where the help promised 1,
 * record Ids in the refusal of a plan. Each test held one of the three.
 *
 * {@link playRefusal} runs a command's own `main` four ways — a dry run and a
 * real run, each with and without `--json` — in this process, against the
 * fake orgs a row arranges afresh for each, and gives back every way the four
 * broke the contract, in words that do not change from one run to the next:
 *
 * - the exit code, from the table of `exitCodes.ts`;
 * - under `--json`, one document on stdout, its code under `refused` (or
 *   `refusal`, the key `sandforge env` answers under, which
 *   `ci-examples/README.md` tells a job to read beside it), or under
 *   `wouldBeRefusedCodes` for a dry run that goes on and names it; its
 *   `tool` and its `dryRun` as the line ran;
 * - for a refusal that has its code on its line, that line: on stderr under
 *   `--json`, where stdout carries the document alone; anywhere in a run's
 *   output without it;
 * - under `--json`, `retryAt` beside the words of a refusal that name a date
 *   to come back at, for a script to wait for (`comeBackAt`);
 * - no record Id in what it said of the refusal — its lines that say one,
 *   the last line it said on stderr, and under `--json` every word the
 *   document says under a key of a refusal, at any depth (the environment's
 *   `refusal` and those of its actions and steps included); a summary may
 *   hold those its documentation names
 *   (a clone's `roots.ids`), a masking's preview the records it shows —,
 *   read by `withoutRecordIds`, as the environment relays a script's line;
 *   and nothing written to the fake orgs.
 *
 * A failure a script printed no JSON for is answered as the process exits
 * (`jsonFailure.ts`), which a run in this process never does: the answer is
 * given here by the same hook, fed what the run said, as its exit would,
 * from the refusals that run alone noted (`forgetNotedRefusals`).
 * Every other way a process ends is held to the script's own last lines,
 * which `scripts/cli-refusal-contract.test.mjs` reads: a run here ends where
 * `process.exit` is first called, whatever catches what stands for it in
 * this process (`ranToItsExit`), and an error thrown out of `main` ends as
 * that script's entry ends it (`endingAs`).
 *
 * Lives under `cli/testing/`: a helper, not a suite.
 */

import { comeBackAt } from '../../src/core/common/callStillRunning.js';
import { DONE_EXIT } from '../exitCodes.js';
import { answerFailuresInJson, noteRefusal, USAGE, type ExitingProcess } from '../jsonFailure.js';
import { withoutRecordIds } from '../relayedLines.js';
import type { CommandRun } from '../scriptRunner.js';
import { runInProcess } from './envWorld.js';

/**
 * The exit code of a bad command line, or of a question with no terminal to
 * answer it: the table of `exitCodes.ts` says it, and names no constant for it.
 */
export const BAD_LINE_EXIT = 2;

/**
 * The refusals the modules export that no table plays, each with why — one
 * that needs what no table's org holds, one no command meets, one of a step
 * that writes no org —: what `scripts/cli-refusal-contract.test.mjs` reads
 * beside the rows' own. Every error class those modules export is a row's,
 * one of these, or one of {@link NOT_REFUSAL_CLASSES}: read by the words of
 * its name alone, the refusals of a reload, of a load's configuration and of
 * a sample past what it holds went unread.
 */
export const EXEMPT_REFUSAL_CLASSES: Readonly<Record<string, string>> = {
  MuteRefusedError:
    'a mute refused (--mute-automation) needs a target that answers the reads of permission ' +
    'sets a mute makes, which no table’s fake org does: sandforge-clone.automation.test.ts plays ' +
    'MUTE_NO_RIGHT on its line, under refused and under wouldBeRefusedCodes, exit 1',
  ForgeJournalRefusedError:
    'a clone whose journal the disk refuses, which no table’s disk does: ' +
    'sandforge-clone.runFileRefused.test.ts plays RUN_FILE_UNWRITTEN on its line and under ' +
    'refused, exit 1',
  SampleRefusedError:
    'a sample of the whole org (--depth all --fit share) needs a source that answers the ' +
    'discovery of a whole org: sandforge-clone.sample.test.ts plays SAMPLE_CANNOT_FIT under ' +
    'refused, exit 1',
  SampleDrawInvalid:
    'the same sample, its --fit-window, --fit-where or --fit-strata refused: ' +
    'sandforge-clone.draw.test.ts plays SAMPLE_DRAW_INVALID on its line and under refused, exit 2',
  SampleTooLarge:
    'thrown inside the drawing of that sample, past the million records it holds at once: a ' +
    'run meets it as the executor words it, a SampleRefusedError under SAMPLE_TOO_LARGE ' +
    '(ForgeExecutor.sample.test.ts)',
  SamplePlanError:
    'a sample whose plan is no longer on this machine or as its run wrote it: it needs a ' +
    'sample drawn before it; sandforge-clone.sample.test.ts plays SAMPLE_PLAN_GONE',
  RootPlanError:
    'a --roots-plan no longer on this machine or as its dry run wrote it: it needs a dry run ' +
    'before it; sandforge-clone.roots.test.ts plays ROOTS_PLAN_GONE on its line and under ' +
    'refused',
  ReloadTakesAlongError:
    'a reload whose purge would take along records the target holds under those a load ' +
    'before it created: it needs that load and those records; ' +
    'FrozenDatasetHandler.reloadPurge.test.ts plays REPLACE_LEAVES_RECORDS',
  ManifestError:
    'a dataset whose manifest does not read as one, refused as the load reads the dataset, ' +
    'before the target: manifest.test.ts holds each of its rules',
  CsvContactPointsUnread:
    'an import of a CSV file by the Seed panel (SeedCsvHandler.ts), which no command line runs',
  ScenarioCompileError:
    'a scenario pack the Seed panel compiles: seed --scenario reads the pack’s issues first ' +
    '(prepareScenario) and refuses on them, exit 2, before it compiles it',
  MissingHashSaltError:
    'no command meets it: the DataOps handler gives every hash rule the key of its run ' +
    '(ruleConfig); it guards the engine against a caller that gives none ' +
    '(AnonymizationEngine.test.ts)',
  SnapshotDamaged:
    'a masking whose snapshot loses the file of an object between its read and the first write ' +
    'of that object: it needs that file lost as the run goes; sandforge-dataops.test.ts plays ' +
    'SNAPSHOT_DAMAGED, exit 1, and the --resume refused for it, NOTHING_TO_RESUME',
  EmptyJournalDamaged:
    'the journal of an emptying, on this machine, that does not read: sandforge-empty, which ' +
    'no table plays, says its run gone (RUN_GONE, emptyAct.ts)',
  VolumetryBudgetExceededError:
    'it refuses a Frozen selection, which writes nothing to an org: there is no first write ' +
    'for it to come before',
  ControlNotPassedError:
    'it refuses to write a Frozen dataset into a folder of this machine, never to an org: ' +
    'there is no first write for it to come before',
  SelectionRefusedError:
    'it refuses a Frozen extraction or a rules draft for the selection it would read, one of ' +
    'another org or with no root left, which write nothing to an org',
  MissingSaltError:
    'it refuses a Frozen extraction (FrozenSalt.forExtraction), which writes a dataset on this ' +
    'machine, never to an org',
  RulesFileError:
    'it refuses the rules file of a Frozen extraction or of its draft, which write nothing to ' +
    'an org',
  QueryTemplateError:
    'it refuses a query template of a Frozen extraction, which writes nothing to an org',
  FrozenExtractionError:
    'it refuses the inputs of a Frozen extraction, which writes nothing to an org',
};

/**
 * The error classes the modules export that are no refusal, each with why: a
 * cancel, a failure once the run wrote, the end of a dry run, a fault in what
 * a source answered, a sweep of old plans on this machine. A class whose name
 * says it refuses is never one of them.
 */
export const NOT_REFUSAL_CLASSES: Readonly<Record<string, string>> = {
  SyncRunFailure:
    'a sync that failed once it ran, with what it copied; its refusal before the first write ' +
    'is SyncRunRefused, which a row plays',
  MatchKeyReadCancelled: 'a sync cancelled between two reads of a key',
  WriteCancelledError: 'a write cancelled between two batches, with what it wrote',
  BulkJobLostError: 'a Bulk job closed whose rows the org may have written',
  WholeOrgDryRunStop:
    'the end of a dry run of the whole org at its write gate, which answers what it counted',
  ForgeAbortedError: 'a clone the user stopped',
  JournalUnwrittenError:
    'a past journal that takes no more: the resume and the removal that meet it are refused ' +
    'under RUN_FILE_UNWRITTEN, which sandforge-clone.runFileRefused.test.ts plays',
  ForgeTargetLostError: 'a clone stopped part way, its target gone, with what it wrote',
  RehearsalNotRolledBackError: 'a rehearsal call the target committed: its records stay',
  RehearsalCancelledError: 'a rehearsal stopped by its signal',
  DiscoveryCancelled: 'a discovery stopped by its signal',
  SampleCancelled: 'a drawing stopped by its signal',
  SamplePlanSweepError: 'a sweep of the sample plans past their day, on this machine',
  RootPlanSweepError: 'a sweep of the plans of roots past their day, on this machine',
  MaskingUntold:
    'a restore, a removal or an undo stopped before records a stopped masking could not be told ' +
    'of, with what it had put back: restoredRuns.test.ts plays it, and its way out',
  FrozenLoadCancelledError: 'a load cancelled between two writes',
  FrozenLoadFailedError: 'a load that failed once it wrote',
  CoverageSelectionError:
    'a fault in what the source answered a Frozen selection’s axis query, which writes nothing',
  BackupCancelledError: 'a snapshot a cancel stopped, of which nothing is kept',
  BackupWriteError:
    'a page of a snapshot the disk did not take: the masking it was for is refused under ' +
    'SNAPSHOT_NOT_TAKEN, which sandforge-dataops.test.ts plays, or stops between two slices',
  BackupNotWholeError:
    'a snapshot that would hold part of an object: the masking it was for is refused under ' +
    'SNAPSHOT_NOT_TAKEN, which sandforge-dataops.test.ts plays, or stops between two slices',
  UnreadableFormula:
    'a validation rule’s formula that cannot be taken apart: each of its readers goes on without it',
};

/** One of the four ways a row is played. */
export type PlayMode = 'dry run' | 'dry run --json' | 'real run' | 'real run --json';

/** The four, in the order they are played. */
export const PLAY_MODES: readonly PlayMode[] = [
  'dry run',
  'dry run --json',
  'real run',
  'real run --json',
];

/** How a dry run of a refused run ends. */
export interface DryRunEnd {
  /**
   * `refused`: as the real run, its code under `refused`; `listed`: it goes
   * on and names the refusal a real run would meet, its code under
   * `wouldBeRefusedCodes` and on its `would be refused (CODE): …` line;
   * `goes`: it is not refused, as a dry run that asks no question is not
   * refused for a question no terminal answers.
   */
  as: 'refused' | 'listed' | 'goes';
  exit: number;
}

/** A refusal of a command before its first write, one row of its table. */
export interface RefusalRow {
  /** What is refused, as the test names it. */
  name: string;
  /** The code a pipeline reads it by. */
  code: string;
  /**
   * The class a module exports for it, when one: what
   * `scripts/cli-refusal-contract.test.mjs` counts the rows of.
   */
  refusalClass?: string;
  /** The real run's line, after the script's name, without `--json`. */
  line: readonly string[];
  /** The dry run's, when it is not the real run's with `--dry-run`: `env plan` for `env apply`. */
  dryLine?: readonly string[];
  /** The real run's exit code. */
  exit: number;
  dryRun: DryRunEnd;
  /**
   * Whether its lines name its code — `refused (CODE): …` — as a refusal of
   * a run's gate does: a bad line or an org sf cannot show says a sentence,
   * its code in the JSON alone (`jsonFailure.ts`).
   */
  coded: boolean;
  /**
   * The breaches of the contract the row is known to show, each as
   * {@link playRefusal} words it: a finding, until it is mended.
   */
  known?: readonly string[];
}

/** What the fake orgs of one play were sent. */
export interface ArrangedOrgs {
  /** Every write they were sent, named as it was sent; none for a refusal before the first. */
  readonly writes: readonly string[];
}

/** A command, as a row is played against it. */
export interface RefusingScript {
  /** Its name, as its summaries and the answer of its failures name it: `sandforge-sync`. */
  tool: string;
  /**
   * Its `main`, ending as the script's last lines end it: an error thrown
   * out of it said on stderr and exit 1, unless the script ends one another
   * way (the clone's `endOfAThrow`).
   */
  run: (argv: string[]) => Promise<void>;
  /** The fake orgs of one play, arranged afresh before each. */
  arrange: () => ArrangedOrgs | Promise<ArrangedOrgs>;
}

/** One play: its mode, how it ended, and what the orgs were sent. */
export interface Play {
  mode: PlayMode;
  run: CommandRun;
  writes: readonly string[];
}

/**
 * The line of one mode: the dry run's, or the real run's, `--json` last
 * when asked for.
 */
export function lineOf(row: RefusalRow, mode: PlayMode): string[] {
  const dry = mode.startsWith('dry run');
  const line = dry ? (row.dryLine ?? [...row.line, '--dry-run']) : row.line;
  return mode.endsWith('--json') ? [...line, '--json'] : [...line];
}

/**
 * What stdout carries as the process exits, as `answerFailuresInJson` gives
 * it: under `--json`, a failure the run printed no JSON for answered once.
 */
export function asItExits(tool: string, argv: readonly string[], run: CommandRun): CommandRun {
  let stdout = '';
  let exit: ((code: number) => void) | undefined;
  const host: ExitingProcess = {
    argv: ['node', `${tool}.ts`, ...argv],
    stdout: {
      write: (chunk: unknown) => {
        stdout += String(chunk);
        return true;
      },
    } as NodeJS.WritableStream,
    stderr: { write: () => true } as unknown as NodeJS.WritableStream,
    once: (_event: 'exit', listener: (code: number) => void) => {
      exit = listener;
      return host;
    },
  };
  answerFailuresInJson(host);
  if (run.stdout !== '') host.stdout.write(run.stdout);
  if (run.stderr !== '') host.stderr.write(run.stderr);
  exit?.(run.code);
  return { ...run, stdout: exit === undefined ? run.stdout : stdout };
}

/** How a script's last lines end an error thrown out of its `main`: its line and its exit code. */
export type EndOfAThrow = (err: unknown) => { line: string; exitCode: number };

/**
 * `main`, ended as a script whose last lines end an error thrown out of it
 * with `end` (the clone's `endOfAThrow`). A `process.exit` called within ends
 * the run where it is called, as it ends the process: the error that stands
 * for it in this process is never read as one thrown out of `main`.
 */
export function endingAs(
  main: (argv: string[]) => Promise<void>,
  end: EndOfAThrow,
): (argv: string[]) => Promise<void> {
  return async (argv) => {
    const exit = process.exit;
    const exits = new WeakSet<object>();
    process.exit = ((code?: number) => {
      try {
        return exit(code);
      } catch (thrown: unknown) {
        if (thrown !== null && typeof thrown === 'object') exits.add(thrown);
        throw thrown;
      }
    }) as typeof process.exit;
    try {
      await main(argv);
    } catch (err: unknown) {
      if (err !== null && typeof err === 'object' && exits.has(err)) throw err;
      const ended = end(err);
      process.stderr.write(`${ended.line}\n`);
      exit(ended.exitCode);
    } finally {
      process.exit = exit;
    }
  };
}

/* eslint-disable no-console -- the clone says its lines through the console: run in this process, they are its stdout and stderr */
/**
 * Run `run` in this process as `runInProcess` runs a script, ended where it
 * first calls `process.exit`, as a process of its own ends there: the error
 * that stands for the exit in this process, caught and gone past — an apply
 * that asks its question inside a step's `try` —, ended the run on exit 1
 * with "exit 2" on stderr, where the process ends on 2. What it says after
 * is never said, and the code is the one it first exited with, or with no
 * code given, the one it set.
 */
export async function ranToItsExit(run: () => Promise<void>): Promise<CommandRun> {
  let exited: number | undefined;
  const ran = await runInProcess(async () => {
    const said = {
      stdout: process.stdout.write,
      stderr: process.stderr.write,
      log: console.log,
      error: console.error,
      exit: process.exit,
    };
    const unlessExited =
      <A extends unknown[]>(say: (...args: A) => unknown) =>
      (...args: A): boolean => {
        if (exited === undefined) say(...args);
        return true;
      };
    process.stdout.write = unlessExited(said.stdout) as typeof process.stdout.write;
    process.stderr.write = unlessExited(said.stderr) as typeof process.stderr.write;
    console.log = unlessExited(said.log);
    console.error = unlessExited(said.error);
    process.exit = ((code?: number) => {
      exited ??= code ?? Number(process.exitCode ?? 0);
      return said.exit(code);
    }) as typeof process.exit;
    try {
      await run();
    } finally {
      process.stdout.write = said.stdout;
      process.stderr.write = said.stderr;
      console.log = said.log;
      console.error = said.error;
      process.exit = said.exit;
    }
  });
  return exited === undefined ? ran : { ...ran, code: exited };
}
/* eslint-enable no-console */

/**
 * More empty notes than `jsonFailure.ts` keeps (8): given one after another,
 * they leave it none of the refusals noted before.
 */
const NOTES_FORGOTTEN = 64;

/**
 * Forget every refusal noted in this process, as a process of its own starts
 * with none: the answer of a play's failure reads the notes of the plays and
 * the tables before it otherwise. A real run that said a refusal its dry run
 * had noted was answered under its code, where its own process answers
 * `FAILED`; a session error a table made once, as it was loaded, noted its
 * code for every row after it. A note of no words names no line.
 */
export function forgetNotedRefusals(): void {
  for (let n = 0; n < NOTES_FORGOTTEN; n++) noteRefusal(USAGE, '');
}

/**
 * Play `row` against `script` the four ways, the orgs arranged afresh before
 * each, and each run as a process of its own, with no refusal noted before it
 * — not even one its arrangement made.
 */
export async function playRow(script: RefusingScript, row: RefusalRow): Promise<Play[]> {
  const plays: Play[] = [];
  for (const mode of PLAY_MODES) {
    const orgs = await script.arrange();
    forgetNotedRefusals();
    const argv = lineOf(row, mode);
    const ran = await ranToItsExit(() => script.run(['node', `${script.tool}.ts`, ...argv]));
    plays.push({ mode, run: asItExits(script.tool, argv, ran), writes: [...orgs.writes] });
  }
  return plays;
}

/** The one JSON document stdout carries, or why it carries none. */
function documentOf(stdout: string): { answer: Record<string, unknown> } | { none: string } {
  if (stdout.trim() === '') return { none: 'stdout is empty' };
  try {
    const answer: unknown = JSON.parse(stdout);
    return answer !== null && typeof answer === 'object' && !Array.isArray(answer)
      ? { answer: answer as Record<string, unknown> }
      : { none: 'stdout is no JSON object' };
  } catch {
    return { none: 'stdout is not one JSON document' };
  }
}

/** The code a document says a run was refused with: under `refused`, or `refusal` as env says it. */
function refusedCodeOf(answer: Record<string, unknown>): unknown {
  const refusal = (answer['refused'] ?? answer['refusal']) as { code?: unknown } | undefined;
  return refusal !== null && typeof refusal === 'object' ? refusal.code : undefined;
}

/**
 * A key a document says a refusal under: `refused`, `alsoRefused`,
 * `wouldBeRefused`, a Frozen load's `refusals`, the environment's `refusal`.
 */
const REFUSAL_KEY = /refus/i;

/**
 * The words of the refusals a document says: every string under a key that
 * says one, at any depth, in whatever shape — `refused.message`, the
 * sentence the environment's plan and apply say under `refusal`, at their
 * head and under each of their `actions` and `steps`, a Frozen load's
 * `refusals`. Read under `refused` and `wouldBeRefused` alone, the plan's
 * refusal went unread: a dry run's refusal it quoted with a UserLicense's
 * Id, the defect a real gate of the 1.88.0 found, held every row green.
 */
function refusalWordsOf(value: unknown, under = false): string[] {
  if (typeof value === 'string') return under ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((item) => refusalWordsOf(item, under));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, held]) =>
    refusalWordsOf(held, under || REFUSAL_KEY.test(key)),
  );
}

/** A string to search a line for, its regular expression's characters said as themselves. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The refusals of a document whose words name a date to come back at and that
 * give no `retryAt` for a script to wait for, by their code: at any depth, and
 * those of a dry run that goes on, whose words are a list.
 */
export function datesForNoScript(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(datesForNoScript);
  if (value === null || typeof value !== 'object') return [];
  const { code, message, wouldBeRefused, retryAt } = value as Record<string, unknown>;
  const words = Array.isArray(wouldBeRefused) ? wouldBeRefused.join(' ') : message;
  const waits =
    typeof words === 'string' &&
    (typeof code === 'string' || Array.isArray(wouldBeRefused)) &&
    comeBackAt(words) !== undefined;
  return [
    ...(waits && typeof retryAt !== 'string' ? [String(code ?? 'wouldBeRefused')] : []),
    ...Object.values(value).flatMap(datesForNoScript),
  ];
}

/** The ID-shaped words `withoutRecordIds` would say as counts: how many record Ids `text` holds. */
export function recordIdsIn(text: string): number {
  const relayed = withoutRecordIds(text);
  if (relayed === text) return 0;
  return [...relayed.matchAll(/\[(\d+) record Ids?\]/g)].reduce(
    (sum, [, count]) => sum + Number(count),
    0,
  );
}

/**
 * The commands whose dry run ends 0 though a real run would be refused, each
 * with why: any other ends as its run would (`dryRunExit`).
 */
const PLAN_EXIT_APART: Readonly<Record<string, string>> = {
  'sandforge-env': 'its plan compares, and a job gates on it with --fail-on-change and its like',
};

/**
 * Every way one play broke the contract `row` holds it to, each in words
 * that do not change from one run to the next.
 */
export function breachesOf(tool: string, row: RefusalRow, play: Play): string[] {
  const { mode, run } = play;
  const dry = mode.startsWith('dry run');
  const json = mode.endsWith('--json');
  const listed = dry && row.dryRun.as === 'listed';
  const expectedExit = dry ? row.dryRun.exit : row.exit;
  const breaches: string[] = [];
  /** What it said of the refusal under --json: its lines, and the words of the document's refusals. */
  let refusalWords: string[] = [];
  if (run.code !== expectedExit) {
    breaches.push(`${mode}: exit ${run.code}, where the table says ${expectedExit}`);
  } else if (listed && run.code === DONE_EXIT && !Object.hasOwn(PLAN_EXIT_APART, tool)) {
    breaches.push(`${mode}: exit 0, where a real run would be refused`);
  }
  if (json) {
    const read = documentOf(run.stdout);
    if ('none' in read) {
      breaches.push(`${mode}: ${read.none}`);
    } else {
      const { answer } = read;
      refusalWords = refusalWordsOf(answer);
      for (const code of datesForNoScript(answer)) {
        breaches.push(`${mode}: ${code} names a date to come back at, and gives no "retryAt"`);
      }
      if ('tool' in answer && answer['tool'] !== tool) {
        breaches.push(`${mode}: "tool": ${JSON.stringify(answer['tool'])}, not "${tool}"`);
      }
      if (typeof answer['dryRun'] === 'boolean' && answer['dryRun'] !== dry) {
        breaches.push(`${mode}: "dryRun": ${String(answer['dryRun'])}`);
      }
      if (dry && row.dryRun.as === 'goes') {
        const code = refusedCodeOf(answer);
        if (code !== undefined) breaches.push(`${mode}: refused.code ${JSON.stringify(code)}`);
      } else if (listed) {
        const codes = answer['wouldBeRefusedCodes'];
        if (!Array.isArray(codes) || !codes.includes(row.code)) {
          breaches.push(
            `${mode}: wouldBeRefusedCodes ${JSON.stringify(codes ?? null)} does not hold ${row.code}`,
          );
        }
      } else {
        const code = refusedCodeOf(answer);
        if (code !== row.code) {
          breaches.push(
            `${mode}: refused.code ${JSON.stringify(code ?? null)}, where the table says ${row.code}`,
          );
        }
      }
    }
  }
  if (row.coded && !(dry && row.dryRun.as === 'goes')) {
    const line = listed
      ? new RegExp(`would be refused[^\\n(]*\\(${literal(row.code)}\\): `)
      : new RegExp(`(^|\\n)refused \\(${literal(row.code)}\\): `);
    // Under --json, stdout carries the document alone: the line is on stderr.
    const said = json ? run.stderr : `${run.stdout}\n${run.stderr}`;
    if (!line.test(said)) {
      const words = listed ? `would be refused (${row.code}): …` : `refused (${row.code}): …`;
      breaches.push(`${mode}: no "${words}" line${json ? ' on stderr' : ''}`);
    }
  }
  // What it said of the refusal: its lines that say a refusal, the last
  // line it said why on, and under --json the words of its document's
  // refusals. A summary may hold the Ids its documentation names (a clone's
  // `roots.ids`, what `--remove` takes back), and a masking's preview the
  // records it shows: neither is a refusal.
  // Under --json, stdout is the document, read by its refusals' words.
  const lines = (json ? run.stderr : `${run.stdout}\n${run.stderr}`).split('\n');
  const ids = recordIdsIn(
    [
      ...lines.filter((line) => /\brefus/i.test(line)),
      run.stderr.trimEnd().split('\n').at(-1) ?? '',
      ...refusalWords,
    ].join('\n'),
  );
  if (ids > 0) breaches.push(`${mode}: ${ids} record Id(s) in what it said of the refusal`);
  if (play.writes.length > 0) breaches.push(`${mode}: sent ${play.writes.join(', ')}`);
  return breaches;
}

/**
 * Play `row` against `script` the four ways, and give back every way the
 * plays broke the contract: a row that holds gives none.
 */
export async function playRefusal(script: RefusingScript, row: RefusalRow): Promise<string[]> {
  const plays = await playRow(script, row);
  return plays.flatMap((play) => breachesOf(script.tool, row, play));
}

/** A call to an org that writes, by the name of the method: the REST, Bulk and Metadata APIs'. */
const WRITING_METHODS = new Set([
  'create',
  'insert',
  'update',
  'upsert',
  'destroy',
  'del',
  'delete',
  'load',
  'loadAndWaitForResults',
  'createJob',
  'deploy',
  'upsertMetadata',
  'createMetadata',
  'updateMetadata',
  'deleteMetadata',
  'renameMetadata',
  'emptyRecycleBin',
  'undelete',
]);

/** The methods of a connection that send a request of a method given in its first argument. */
const REQUESTING_METHODS = new Set([
  'request',
  'requestPost',
  'requestPatch',
  'requestPut',
  'requestDelete',
]);

/** The HTTP method a request is sent with, as jsforce's `request` reads its first argument. */
function methodOf(name: string, args: readonly unknown[]): string {
  if (name === 'requestPost') return 'POST';
  if (name === 'requestPatch') return 'PATCH';
  if (name === 'requestPut') return 'PUT';
  if (name === 'requestDelete') return 'DELETE';
  const request = args[0];
  if (request !== null && typeof request === 'object') {
    const method = (request as { method?: unknown }).method;
    if (typeof method === 'string') return method.toUpperCase();
  }
  return 'GET';
}

/**
 * Whether a request reads: a GET, or a composite request whose every part is
 * a GET — the Tooling API's reads of flows and triggers go so, by POST.
 */
function requestReads(name: string, args: readonly unknown[]): boolean {
  const method = methodOf(name, args);
  if (method === 'GET') return true;
  if (method !== 'POST') return false;
  const request = args[0] as { url?: unknown; body?: unknown } | undefined;
  const url = typeof request?.url === 'string' ? request.url : '';
  if (!/\/composite$/.test(url)) return false;
  try {
    const { compositeRequest } = JSON.parse(String(request?.body)) as {
      compositeRequest?: Array<{ method?: string }>;
    };
    return (compositeRequest ?? []).every((part) => (part.method ?? 'GET') === 'GET');
  } catch {
    return false;
  }
}

/**
 * `conn`, every write it is sent named in `writes` before it is passed on: a
 * record created, updated, upserted or deleted, by the REST API or a Bulk
 * job, a request of another method than GET, metadata deployed. Whatever the
 * fake answers is answered.
 */
export function recordWrites<T extends object>(conn: T, writes: string[], path = ''): T {
  return new Proxy(conn, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof property !== 'string') return value;
      const named = path === '' ? property : `${path}.${property}`;
      if (typeof value === 'function') {
        return (...args: unknown[]) => {
          if (
            WRITING_METHODS.has(property) ||
            (REQUESTING_METHODS.has(property) && !requestReads(property, args))
          ) {
            writes.push(named);
          }
          const answer: unknown = Reflect.apply(value, target, args);
          // What `sobject(name)` gives is watched too, named by its object.
          if (property === 'sobject' && answer !== null && typeof answer === 'object') {
            return recordWrites(answer, writes, `${named}(${String(args[0])})`);
          }
          return answer;
        };
      }
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        return recordWrites(value, writes, named);
      }
      return value;
    },
  });
}
