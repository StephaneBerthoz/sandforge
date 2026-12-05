/**
 * A command line's failure answered on stdout, as JSON, when it was run with
 * `--json` and said why on stderr alone.
 *
 * Every script prints its JSON alone on stdout with `--json`. A word of the
 * line it does not read, an alias sf does not know, a production org a seed
 * would write to: each was a sentence on stderr, and stdout was left empty.
 * On the 1.88.0 package `seed --json` ended 2 and `seed --target <unknown>
 * --dry-run --json` ended 1, both with nothing to read: a CI step's `jq`
 * broke on the empty answer, and exit 1 told a refused run from a fault no
 * better than before.
 *
 * As such a process exits, with a code other than 0 and nothing written on
 * stdout, it writes there `{ tool, exitCode, refused: { code, message } }`,
 * once: `refused`, as a run its gate refused says it (`runRefused.ts`). A
 * script that answered its own JSON is never given a second one.
 *
 * Its code, from the most precise to the least:
 * - the one of a `refused (CODE): message` line the script ended on, its own,
 *   the first of them when it ended on several;
 * - the one a common helper noted as it said why it ended the run: `USAGE`
 *   for a word of the line it does not read, `SF_MISSING`, `ORG_UNKNOWN` and
 *   `SESSION_REFUSED` for an org sf could not show, `PRODUCTION_TARGET` and
 *   `ORG_UNTYPED` for an org a write or a delete is refused on;
 * - by the exit codes' table (`exitCodes.ts`): exit 2 is a bad command line,
 *   `USAGE`, or a question with no terminal to answer it, `NO_TERMINAL`; a
 *   stop signal's code is `STOPPED`;
 * - `FAILED`, for any other.
 */

import { basename, extname } from 'node:path';
import { z } from 'zod';
import { reasonLineOf } from './env/kinds/common.js';
import { withoutRecordIds } from './relayedLines.js';
import { STOP_SIGNALS, stopExitCode } from './stopSignals.js';

/** A word of the line the command does not read, or a line that names nothing to do. */
export const USAGE = 'USAGE';
/** The Salesforce CLI is not installed, or not on the PATH. */
export const SF_MISSING = 'SF_MISSING';
/** sf does not know the alias. */
export const ORG_UNKNOWN = 'ORG_UNKNOWN';
/** sf knows the alias and gave no session for it: its own words say why. */
export const SESSION_REFUSED = 'SESSION_REFUSED';
/** A write or a delete refused on a production org. */
export const PRODUCTION_TARGET = 'PRODUCTION_TARGET';
/** A write or a delete refused on an org that could not be told from a production one. */
export const ORG_UNTYPED = 'ORG_UNTYPED';
/** A question asked with no terminal to answer it: `--yes` answers it ahead. */
const NO_TERMINAL = 'NO_TERMINAL';
/** A Ctrl-C, a SIGTERM or a SIGHUP stopped the run. */
const STOPPED = 'STOPPED';
/** Any other failure: its message is the last line the command said why on. */
const FAILED = 'FAILED';

/** A code a common helper notes as it ends the run. */
export type NotedCode =
  | typeof USAGE
  | typeof SF_MISSING
  | typeof ORG_UNKNOWN
  | typeof SESSION_REFUSED
  | typeof PRODUCTION_TARGET
  | typeof ORG_UNTYPED;

/** What stdout carries of a failure the command printed no JSON for. */
export interface JsonFailure {
  /** The script, as the summaries of its runs name it: `sandforge-seed`. */
  tool: string;
  exitCode: number;
  refused: { code: string; message: string };
}

/** A refusal a common helper noted: its code, and the words that show it was said. */
interface NotedRefusal {
  code: NotedCode;
  /** Its message first, then other words a script may say it in. */
  words: readonly string[];
}

/** How many notes are kept: the last says why, the others are only there in case. */
const NOTES_KEPT = 8;

/** The refusals noted in this process, the last one last. */
const notes: NotedRefusal[] = [];

/**
 * Note the refusal a common helper says on stderr, under its code, for the
 * answer of a run that ends on it. A note is read only when the last line
 * the command said why on is its own: a refusal noted, then caught and gone
 * past, names nothing.
 *
 * @param message - What it says, as the answer carries it.
 * @param alsoSaidAs - Other words a script says it in: an error's reason
 *   without its closing words.
 */
export function noteRefusal(code: NotedCode, message: string, ...alsoSaidAs: string[]): void {
  notes.push({ code, words: [message, ...alsoSaidAs] });
  if (notes.length > NOTES_KEPT) notes.shift();
}

/** A refused line, as `refusedLine` writes it. */
const REFUSED_LINE = /^refused \(([A-Z][A-Z0-9_]*)\): (.+)$/;

/** The exit codes of a run a stop signal ended. */
const STOP_EXITS: ReadonlySet<number> = new Set(STOP_SIGNALS.map((signal) => stopExitCode(signal)));

/** The words of a question asked with no terminal (`prompt.ts`), or of a typed alias none can type. */
const NO_TERMINAL_WORDS = /\bno terminal\b/;

/**
 * The refused line a command ended on, the first of those it ended on when
 * it said several, as a run refused for more than one reason says the first
 * one, then each other (`alsoRefused`).
 */
function endingRefusal(said: readonly string[]): RegExpExecArray | undefined {
  let first = said.length;
  while (first > 0 && REFUSED_LINE.test(said[first - 1] ?? '')) first--;
  return first < said.length ? (REFUSED_LINE.exec(said[first] ?? '') ?? undefined) : undefined;
}

/** The code and the words of a failure, before its record Ids are said as counts. */
function refusalOf(
  exitCode: number,
  stderr: string,
  noted: readonly NotedRefusal[],
): { code: string; message: string } {
  // The lines that say why, as `reasonLineOf` reads the last of them.
  const said = stderr.split('\n').flatMap((each) => reasonLineOf(each) ?? []);
  const line = said.at(-1);
  if (line === undefined) {
    return {
      code: exitCode === 2 ? USAGE : STOP_EXITS.has(exitCode) ? STOPPED : FAILED,
      message: `It ended on exit ${exitCode} and said nothing on stderr.`,
    };
  }
  const coded = endingRefusal(said);
  if (coded) return { code: coded[1] ?? FAILED, message: coded[2] ?? line };
  for (let at = noted.length - 1; at >= 0; at--) {
    const note = noted[at];
    if (note === undefined) continue;
    const its = note.words.some((words) => {
      const last = reasonLineOf(words);
      return last !== undefined && line.includes(last);
    });
    if (its) return { code: note.code, message: note.words[0] ?? line };
  }
  if (exitCode === 2) {
    return { code: NO_TERMINAL_WORDS.test(line) ? NO_TERMINAL : USAGE, message: line };
  }
  if (STOP_EXITS.has(exitCode)) return { code: STOPPED, message: line };
  return { code: FAILED, message: line };
}

/**
 * What stdout carries of a run that ended on `exitCode` and printed no JSON:
 * its code, and the last line it said why on, each record Id in it said as
 * a count (`withoutRecordIds`), as the environment's plan says a script's
 * line: the answer is saved to a file and read in a pipeline's log.
 *
 * @param stderr - What the run said on stderr, its end at least.
 * @param noted - The refusals noted, the last one last; this process's own by default.
 */
export function failureAnswer(
  run: { tool: string; exitCode: number; stderr: string },
  noted: readonly NotedRefusal[] = notes,
): JsonFailure {
  const { code, message } = refusalOf(run.exitCode, run.stderr, noted);
  return {
    tool: run.tool,
    exitCode: run.exitCode,
    refused: { code, message: withoutRecordIds(message) },
  };
}

/** A failure's answer, as {@link failureAnswer} gives it and nothing else beside. */
const jsonFailureSchema = z.strictObject({
  tool: z.string(),
  exitCode: z.number().int(),
  refused: z.strictObject({ code: z.string().min(1), message: z.string() }),
});

/**
 * The refusal a script's `--json` answer carries when the answer is that of
 * a failure it printed no JSON for: what the MCP server reads as it read a
 * `refused (CODE): …` line before such a failure had an answer.
 */
export function refusalOfFailure(raw: unknown): JsonFailure['refused'] | undefined {
  const read = jsonFailureSchema.safeParse(raw);
  return read.success ? read.data.refused : undefined;
}

/** The script a process runs, by the file its line names: `sandforge-seed`; `sandforge` for any other. */
function toolOf(file: string | undefined): string {
  const name = file === undefined ? '' : basename(file, extname(file));
  return /^sandforge-[a-z]+$/.test(name) ? name : 'sandforge';
}

/** A chunk a stream was given, as text. */
function textOf(chunk: unknown): string {
  if (typeof chunk === 'string') return chunk;
  return chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : '';
}

/** Hear what `stream` is given, then give it on as it was. */
function hear(stream: NodeJS.WritableStream, listen: (text: string) => void): void {
  const write = stream.write;
  stream.write = function (this: unknown, ...args: unknown[]): boolean {
    listen(textOf(args[0]));
    return Reflect.apply(write, this, args) as boolean;
  } as typeof stream.write;
}

/** How much of stderr is kept for the answer: its end says why. */
const STDERR_KEPT = 64 * 1024;

/** The process a command runs in, as the answer of its failure reads it. */
export interface ExitingProcess {
  readonly argv: readonly string[];
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: NodeJS.WritableStream;
  once(event: 'exit', listener: (code: number) => void): unknown;
}

/** The processes already heard: a command that asks twice is answered once. */
const heard = new WeakSet<object>();

/**
 * With `--json` on the line, answer on stdout a failure the command printed
 * no JSON for, as it exits: see the head of this file. Without it, nothing
 * of the process is touched.
 */
export function answerFailuresInJson(host: ExitingProcess = process): void {
  if (heard.has(host) || !host.argv.slice(2).includes('--json')) return;
  heard.add(host);
  let answered = false;
  let said = '';
  hear(host.stdout, (text) => {
    if (text.trim() !== '') answered = true;
  });
  hear(host.stderr, (text) => {
    said = (said + text).slice(-STDERR_KEPT);
  });
  host.once('exit', (exitCode) => {
    if (exitCode === 0 || answered) return;
    const answer = failureAnswer({ tool: toolOf(host.argv[1]), exitCode, stderr: said });
    try {
      host.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    } catch {
      // A reader that closed stdout reads no answer: the exit code stays.
    }
  });
}
