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
 * once: `refused`, as a run its gate refused says it (`runRefused.ts`), with
 * `retryAt` when its message says when to come back. A script that answered
 * its own JSON is never given a second one.
 *
 * Its code, from the most precise to the least:
 * - the one of a `refused (CODE): message` line the script ended on, its own,
 *   the first of them when it ended on several;
 * - the one a common helper noted as it said why it ended the run: `USAGE`
 *   for a word of the line it does not read, `SF_MISSING`, `SF_SILENT`,
 *   `SF_TIMEOUT`, `ORG_UNKNOWN` and `SESSION_REFUSED` for an org sf could not
 *   show, `PRODUCTION_TARGET` and `ORG_UNTYPED` for an org a write or a delete
 *   is refused on;
 * - `PROXY_REFUSED`, `CERTIFICATE_NOT_TRUSTED`, `CERTIFICATE_EXPIRED`,
 *   `CERTIFICATE_WRONG_NAME`, `TLS_FAILED`, `PROXY_NOT_TLS` and
 *   `ORG_TEMPORARILY_UNREACHABLE`, for a call that never reached an org, read
 *   from its words, whichever part of a run it stopped: the proxy of the
 *   machine refused it, what answered over TLS did so under a certificate this
 *   machine does not take or does not speak TLS, or nothing answered. The run
 *   may have written before it, as one that ended `FAILED` may;
 * - by the exit codes' table (`exitCodes.ts`): exit 2 is a bad command line,
 *   `USAGE`, or a question with no terminal to answer it, `NO_TERMINAL`; a
 *   stop signal's code is `STOPPED`;
 * - `FAILED`, for any other.
 *
 * Its message is the reason the script gave: the line it said why on, or,
 * under a stack it printed, the first line of the error, never a frame of
 * it, a web page nor a path of this machine. A clone that could not reach its org ended
 * on `FATAL: FetchError: … ECONNREFUSED` and its stack, and the answer said
 * `at process.processTicksAndRejections (node:internal/…)`; on another stack,
 * the file the package ran from, under the user's home.
 *
 * A run an error ended once it had written says beside it what it wrote, under
 * the keys of its own summary (`noteDoneBefore`): the answer named the reason
 * alone, and what was in the org had to be read from the run's file.
 *
 * Every script and the dispatcher load this file as they start: it imports
 * nothing but Node's own modules and files that load no package either. The
 * answer is read back by `jsonFailureRead.ts`, which loads zod.
 */

import { basename, extname } from 'node:path';
import { withComeBack } from '../src/core/common/callStillRunning.js';
import {
  NEVER_LEFT_WORDS,
  refusedOnTheWayIn,
  type RefusedOnTheWay,
} from '../src/core/common/orgNotReached.js';
import { withoutWebPage } from '../src/core/common/webPage.js';
import { saysWhy } from './reasonLine.js';
import { withoutRecordIds } from './relayedLines.js';
import { STOP_SIGNALS, stopExitCode } from './stopSignals.js';

/** A word of the line the command does not read, or a line that names nothing to do. */
export const USAGE = 'USAGE';
/** The Salesforce CLI is not installed, or not on the PATH. */
export const SF_MISSING = 'SF_MISSING';
/** The Salesforce CLI ended without an error and printed nothing, on its pipe or to a file. */
export const SF_SILENT = 'SF_SILENT';
/** The Salesforce CLI was stopped at the time it is given to answer. */
export const SF_TIMEOUT = 'SF_TIMEOUT';
/** sf does not know the alias. */
export const ORG_UNKNOWN = 'ORG_UNKNOWN';
/** sf knows the alias and gave no session for it: its own words say why. */
export const SESSION_REFUSED = 'SESSION_REFUSED';
/** A write or a delete refused on a production org. */
export const PRODUCTION_TARGET = 'PRODUCTION_TARGET';
/** A write or a delete refused on an org that could not be told from a production one. */
export const ORG_UNTYPED = 'ORG_UNTYPED';
/** No answer from the org: no network, a name that does not resolve, a proxy that is down. */
export const ORG_TEMPORARILY_UNREACHABLE = 'ORG_TEMPORARILY_UNREACHABLE';
/** A question asked with no terminal to answer it: `--yes` answers it ahead. */
const NO_TERMINAL = 'NO_TERMINAL';
/** A Ctrl-C, a SIGTERM or a SIGHUP stopped the run. */
const STOPPED = 'STOPPED';
/** Any other failure: its message is the reason the command gave. */
export const FAILED = 'FAILED';

/** A code a common helper notes as it ends the run. */
export type NotedCode =
  | typeof USAGE
  | typeof SF_MISSING
  | typeof SF_SILENT
  | typeof SF_TIMEOUT
  | typeof ORG_UNKNOWN
  | typeof SESSION_REFUSED
  | typeof PRODUCTION_TARGET
  | typeof ORG_UNTYPED
  | RefusedOnTheWay
  | typeof ORG_TEMPORARILY_UNREACHABLE;

/**
 * What a run had done when an error ended it, each part under the key the
 * summary of a run that went to its end says it under: its orgs, `result` with
 * its counts object by object, and what its removal reads of what it created.
 * Saved to a file, the answer is given to `--remove` as that summary is.
 */
export type DoneBefore = Readonly<Record<string, unknown>>;

/** What stdout carries of a failure the command printed no JSON for. */
export interface JsonFailure {
  /** The script, as the summaries of its runs name it: `sandforge-seed`. */
  tool: string;
  exitCode: number;
  /** `retryAt`: when the same line may go, of a refusal whose words name that date. */
  refused: { code: string; message: string; retryAt?: string };
  /** The parts of {@link DoneBefore}, of a run that had written. */
  [part: string]: unknown;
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

/** What the run of this process had done when an error ended it; nothing of one that wrote nothing. */
let doneBefore: DoneBefore | undefined;

/** Note what a run had done, as an error ends it: its answer carries it beside the reason. */
export function noteDoneBefore(done: DoneBefore): void {
  doneBefore = done;
}

/** A refused line, as `refusedLine` writes it. */
const REFUSED_LINE = /^refused \(([A-Z][A-Z0-9_]*)\): (.+)$/;

/** The exit codes of a run a stop signal ended. */
const STOP_EXITS: ReadonlySet<number> = new Set(STOP_SIGNALS.map((signal) => stopExitCode(signal)));

/** Whether `exitCode` is the one of a run a stop signal ended. */
export function isStopExit(exitCode: number): boolean {
  return STOP_EXITS.has(exitCode);
}

/** The words of a question asked with no terminal (`prompt.ts`), or of a typed alias none can type. */
const NO_TERMINAL_WORDS = /\bno terminal\b/;

/** A call that found no way to its host, in Node's words, which SandForge's keep, or in those of `orgNotReached.ts`. */
const NO_WAY_OUT = new RegExp(
  [
    '\\bgetaddrinfo E[A-Z_]+',
    '\\bconnect E(?:CONNREFUSED|TIMEDOUT|NETUNREACH|HOSTUNREACH|HOSTDOWN|NETDOWN)\\b',
    '\\bdid not answer \\(E[A-Z_]+\\)',
    '\\bhung up without an answer\\b',
    `\\b${NEVER_LEFT_WORDS}\\b`,
    '\\bwas not called: the user or the password in its address\\b',
  ].join('|'),
);

/** A frame of a stack, as Node prints it under an error: `    at main (file:///…:88:3)`. */
const FRAME = /^\s+at\s/;

/**
 * What Node prints around an error nobody caught, which says nothing of why:
 * the file and line it was thrown at, the source line's caret, Node's version.
 */
const NODE_NOISE = /^(?:\^+|Node\.js v\d\S*|(?:file:\/\/|\/|[A-Za-z]:\\)\S*:\d+(?::\d+)?)$/;

/** The first line of an error as a script prints it: `FATAL: …`, `FetchError: …`, `Error [ERR_X]: …`. */
const ERROR_HEAD = /^(?:FATAL:|(?:[A-Z][A-Za-z]*)?(?:Error|Exception)\b[^:]*:)/;

/** How far up from its last line the first line of an error's message is looked for. */
const MESSAGE_LINES = 20;

/** Whether a line of stderr says why, as no frame of a stack and none of Node's own lines do. */
function givesAReason(line: string): boolean {
  return saysWhy(line) && !FRAME.test(line) && !NODE_NOISE.test(line.trim());
}

/**
 * The line a command said why it ended on: the last that gives a reason, or,
 * when a stack follows it, the first line of that error's message, a few
 * lines up, where it starts. Trimmed; nothing when no line gives one.
 */
export function reasonOf(lines: readonly string[]): string | undefined {
  let end = lines.length - 1;
  while (end >= 0 && !givesAReason(lines[end] ?? '')) end--;
  if (end < 0) return undefined;
  if (lines.slice(end + 1).some((line) => FRAME.test(line))) {
    for (let at = end; at >= Math.max(0, end - MESSAGE_LINES); at--) {
      const line = lines[at] ?? '';
      if (!givesAReason(line)) break;
      if (ERROR_HEAD.test(line.trim())) return line.trim();
    }
  }
  return lines[end]?.trim();
}

/**
 * A path of this machine in a line: a file URL, an absolute path, a drive's.
 * A URL's own path, `https://host/a/b`, is none of them.
 */
const LOCAL_PATH =
  /file:\/\/\S+|(?<![\w.:/~-])\/(?:[^\s/'"`()]+\/)+[^\s'"`()]*|(?<!\w)[A-Za-z]:\\[^\s'"`()]*/g;

/** The words a path of this machine is said in. */
const A_LOCAL_PATH = '[a local path]';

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

/**
 * The code and the words of a line that says a call reached no org, whichever
 * part of a run it stopped; nothing of any other line.
 */
export function notReachedRefusal(line: string): { code: string; message: string } | undefined {
  // Its code alone is left out: what the script says before it may be what the run had written.
  return (
    refusedOnTheWayIn(line) ??
    (NO_WAY_OUT.test(line) ? { code: ORG_TEMPORARILY_UNREACHABLE, message: line } : undefined)
  );
}

/** The code and the words of a failure, before its record Ids are said as counts. */
function refusalOf(
  exitCode: number,
  stderr: string,
  noted: readonly NotedRefusal[],
): { code: string; message: string } {
  // A page first: its lines give reasons of their own, and its tags read as paths.
  const lines = withoutWebPage(stderr).split('\n');
  const line = reasonOf(lines);
  if (line === undefined) {
    return {
      code: exitCode === 2 ? USAGE : STOP_EXITS.has(exitCode) ? STOPPED : FAILED,
      message: lines.some(saysWhy)
        ? `It ended on exit ${exitCode}, and what it said on stderr gives no reason.`
        : `It ended on exit ${exitCode} and said nothing on stderr.`,
    };
  }
  // The lines that give a reason, each trimmed: a refusal for several reasons says each.
  const said = lines.filter(givesAReason).map((each) => each.trim());
  const coded = endingRefusal(said);
  if (coded) return { code: coded[1] ?? FAILED, message: coded[2] ?? line };
  const saysIt = (words: string): boolean => {
    const last = reasonOf(words.split('\n'));
    return last !== undefined && line.includes(last);
  };
  // By its message first: two orgs loaded at once may be refused for one
  // reason, and the line says which of them the run ended on.
  const latest = [...noted].reverse();
  const note =
    latest.find(({ words }) => words.slice(0, 1).some(saysIt)) ??
    latest.find(({ words }) => words.some(saysIt));
  if (note) return { code: note.code, message: note.words[0] ?? line };
  const notReached = STOP_EXITS.has(exitCode) ? undefined : notReachedRefusal(line);
  if (notReached) return notReached;
  if (exitCode === 2) {
    return { code: NO_TERMINAL_WORDS.test(line) ? NO_TERMINAL : USAGE, message: line };
  }
  if (STOP_EXITS.has(exitCode)) return { code: STOPPED, message: line };
  return { code: FAILED, message: line };
}

/**
 * What stdout carries of a run that ended on `exitCode` and printed no JSON:
 * its code, and the reason it gave, each record Id in it said as a count
 * (`withoutRecordIds`), as the environment's plan says a script's line, and
 * each path of this machine as {@link A_LOCAL_PATH}: the answer is saved to a
 * file, read in a pipeline's log and handed to an agent.
 *
 * @param stderr - What the run said on stderr, its end at least.
 * @param noted - The refusals noted, the last one last; this process's own by default.
 * @param done - What the run had done; this process's own by default.
 */
export function failureAnswer(
  run: { tool: string; exitCode: number; stderr: string },
  noted: readonly NotedRefusal[] = notes,
  done: DoneBefore | undefined = doneBefore,
): JsonFailure {
  const { code, message } = refusalOf(run.exitCode, run.stderr, noted);
  return {
    tool: run.tool,
    exitCode: run.exitCode,
    refused: withComeBack({
      code,
      message: withoutRecordIds(message).replace(LOCAL_PATH, A_LOCAL_PATH),
    }),
    ...done,
  };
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
export function hear(stream: NodeJS.WritableStream, listen: (text: string) => void): void {
  const write = stream.write;
  stream.write = function (this: unknown, ...args: unknown[]): boolean {
    listen(textOf(args[0]));
    return Reflect.apply(write, this, args) as boolean;
  } as typeof stream.write;
}

/** How much of stderr is kept for the answer: its end says why. */
export const STDERR_KEPT = 64 * 1024;

/**
 * The end of a text given a piece at a time: at least `kept` characters of
 * it, the pieces joined only as it is read, or once they hold twice that.
 * Cut down to its end at every piece, stderr was copied whole 64 kB at a
 * time: a run that said 100 000 lines with `--json` took 11 s instead of 60 ms.
 */
export class KeptTail {
  private pieces: string[] = [];
  private size = 0;
  /** How many times the pieces were joined to drop their start. */
  private joins = 0;

  constructor(private readonly kept: number) {}

  /** Keep `text` after what was kept. */
  push(text: string): void {
    if (text === '') return;
    this.pieces.push(text);
    this.size += text.length;
    if (this.size <= 2 * this.kept) return;
    const end = this.pieces.join('').slice(-this.kept);
    this.pieces = [end];
    this.size = end.length;
    this.joins++;
  }

  /** What is kept, its end at least `kept` characters long when that much was given. */
  text(): string {
    return this.pieces.join('');
  }

  /** How many times the pieces were joined before being read: a cost the tests hold bounded. */
  get joined(): number {
    return this.joins;
  }
}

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
  const said = new KeptTail(STDERR_KEPT);
  hear(host.stdout, (text) => {
    if (text.trim() !== '') answered = true;
  });
  hear(host.stderr, (text) => {
    said.push(text);
  });
  host.once('exit', (exitCode) => {
    if (exitCode === 0 || answered) return;
    const answer = failureAnswer({ tool: toolOf(host.argv[1]), exitCode, stderr: said.text() });
    try {
      host.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    } catch {
      // A reader that closed stdout reads no answer: the exit code stays.
    }
  });
}
