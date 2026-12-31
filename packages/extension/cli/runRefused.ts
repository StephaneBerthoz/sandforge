/**
 * How a command says its gate refused a run before its first write, for a
 * refusal that has a code: Sync's way, the one every run shares. A CI job
 * reads the code in the line and, with `--json`, in the summary on stdout: a
 * clone or a seed refused for its emails said a sentence on stderr, no code,
 * and left stdout empty.
 */

import { z } from 'zod';
import { withComeBack } from '../src/core/common/callStillRunning.js';
import { saidLine, saidLines, saidList } from './saidLine.js';

/** A refusal with its code, as a run's gate gives it. */
export interface RunRefusal {
  code: string;
  message: string;
  /**
   * When the same line may go, by this machine's clock: of a refusal that
   * waiting alone ends. Read from its words when nothing else gives it, so
   * that no date is said to a person alone (`withComeBack`).
   */
  retryAt?: string;
  /** The Bulk API jobs it waits for that the org would not let be read: `--accept-unread-job` settles them. */
  unreadJobs?: string[];
}

/**
 * The code a removal, or its preview, is refused with when the org its alias
 * reaches is not the one the run wrote to, as a checkpoint of another org is
 * refused: the records of the run are in that org alone.
 */
export const OTHER_ORG = 'OTHER_ORG';

/**
 * The code a removal, or its preview, is refused with while the run is still
 * writing, in another process: as a rewind is refused while a run writes.
 */
export const RUN_WRITING = 'RUN_WRITING';

/** A refusal's words, ending on nothing written unless they say it already, before the way out they give. */
export function nothingWrittenWords(message: string): string {
  return /\b(Nothing|No record) was written\./.test(message)
    ? message
    : `${message} Nothing was written.`;
}

/**
 * The codes whose refusal ends on a list of what to give: the fields a load
 * needs a value for, the faults of a rules file, each on a line of its own.
 * An org's words may stand beside them, as those of a placeholder it refused.
 */
const WITH_A_LIST: ReadonlySet<string> = new Set(['LOAD_CONFIG', 'RULES_INVALID']);

/** A refusal's words as its line says them. */
function wordsOf({ code, message }: RunRefusal): string {
  return WITH_A_LIST.has(code) ? saidList(message) : saidLine(message);
}

/**
 * The line a refused run ends on: one line, whatever the lines of the org's
 * words in it, but for the list of what to give, each thing on its own.
 */
export function refusedLine(refusal: RunRefusal): string {
  return `refused (${refusal.code}): ${wordsOf(refusal)}`;
}

/**
 * {@link refusedLine} for a refusal the command wrote on several lines itself,
 * such as the faults of a file: each stays on its own.
 */
export function refusedLines({ code, message }: RunRefusal): string {
  return `refused (${code}): ${saidLines(message)}`;
}

/**
 * The line a dry run says a refusal a real run would meet on, its code named
 * as the real run's line names it, as a rewind's dry run says its own: the
 * sentence alone, a pipeline could not tell one refusal from another.
 *
 * @param run - What would be refused, as the command says it: `a real run`, `a load`.
 */
export function wouldBeRefusedLine(refusal: RunRefusal, run = 'a real run'): string {
  return `${run} would be refused (${refusal.code}): ${wordsOf(refusal)}`;
}

/** The refusals no flag of a removal answers: a production org, or a target refreshed since the run. */
const UNANSWERED: ReadonlySet<string> = new Set([
  'PRODUCTION_TARGET',
  'GUARD_BLOCKED',
  'TARGET_REFRESHED',
]);

/**
 * The line a preview's text ends on: the removal it previews. The line
 * `audit --left` gives a run ends with `--preview`, and run as given it
 * removed nothing and named nowhere what takes the run back. None beside a
 * refusal no flag of the removal answers, as a production org's.
 *
 * @param run - What the removal takes back, as the command names it: `run`, `load`.
 */
export function previewNextLine(refusals: readonly RunRefusal[], run = 'run'): string | undefined {
  if (refusals.some(({ code }) => UNANSWERED.has(code))) return undefined;
  return (
    `the same command without --preview runs the removal of the ${run}` +
    (refusals.length === 0 ? '' : ', once each refusal above is answered as it says')
  );
}

/**
 * What a dry run's `--json` gives of the refusals a real run would meet: their
 * words under `wouldBeRefused`, the shape scripts read, and beside them, in
 * the same order, the code a real run is refused with for each; and when they
 * would be over, `retryAt`, for those waiting ends. Nothing when a real run
 * would go.
 */
export function wouldBeRefusedJson(refusals: readonly RunRefusal[]): {
  wouldBeRefused?: string[];
  wouldBeRefusedCodes?: string[];
  retryAt?: string;
} {
  if (refusals.length === 0) return {};
  const { retryAt } = withComeBack({
    message: refusals.map(({ message }) => message).join(' '),
    retryAt: refusals
      .flatMap((each) => each.retryAt ?? [])
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0],
  });
  return {
    wouldBeRefused: refusals.map(({ message }) => message),
    wouldBeRefusedCodes: refusals.map(({ code }) => code),
    ...(retryAt !== undefined ? { retryAt } : {}),
  };
}

/**
 * What a run's `--json` says of what refused it: the first under `refused`,
 * the others beside it. Nothing for a run refused nothing.
 */
export function refusedJson(refusals: readonly RunRefusal[]): {
  refused?: RunRefusal;
  alsoRefused?: RunRefusal[];
} {
  const [refused, ...also] = refusals.map((each) => withComeBack(each));
  return refused === undefined
    ? {}
    : { refused, ...(also.length > 0 ? { alsoRefused: also } : {}) };
}

/** What the summary of a refused run names. */
export interface RefusedRun {
  tool: string;
  /** The org it reads from, for a run that has one. */
  source?: string;
  target: string;
  /**
   * A dry run refused as the run it rehearses would be: said `dryRun: false`,
   * its summary read as a real run's, which wrote nothing.
   */
  dryRun?: boolean;
  elapsedMs: number;
  /**
   * The API requests the command sent each org before it was refused, and
   * what its gate priced the run at once priced, as the summary of a run that
   * went says them: a refusal past the requests left named no figure a
   * pipeline could read.
   */
  apiRequests?: Record<string, unknown>;
}

/**
 * The `--json` summary of a refused run, as stdout carries it.
 *
 * @param also - What else refused it, for a command that says both at once.
 */
export function refusedSummary(
  run: RefusedRun,
  refused: RunRefusal,
  also: readonly RunRefusal[] = [],
): string {
  const { tool, source, target, elapsedMs } = run;
  return `${JSON.stringify(
    {
      tool,
      ...(source !== undefined ? { source } : {}),
      target,
      dryRun: run.dryRun === true,
      refused: withComeBack(refused),
      ...(also.length > 0 ? { alsoRefused: also.map((each) => withComeBack(each)) } : {}),
      ...(run.apiRequests !== undefined ? { apiRequests: run.apiRequests } : {}),
      elapsedMs,
    },
    null,
    2,
  )}\n`;
}

/** What the answer of a removal refused before its first delete names. */
export interface RefusedRemoval {
  tool: string;
  /**
   * The removal itself, its preview (`--remove --preview`), or the
   * verification of the same run (`--verify`), refused before it read a
   * record of the run: another org than the one the run wrote to.
   */
  action?: 'remove' | 'remove-preview' | 'verify';
  /** What the removal was asked to take back: the summary, or the run's file. */
  summary: string;
  target: string;
  elapsedMs: number;
}

/**
 * The `--json` answer of a removal refused before its first delete, as stdout
 * carries it: the removal's, with its code, as a refused run's. Refused for
 * its mute, a removal said a sentence on stderr and left stdout empty. It
 * says no `dryRun`: saved and given to `--remove`, it reads as no run's summary.
 */
export function refusedRemovalSummary(removal: RefusedRemoval, refused: RunRefusal): string {
  const { tool, action = 'remove', summary, target, elapsedMs } = removal;
  const said = withComeBack(refused);
  return `${JSON.stringify({ tool, action, summary, target, refused: said, elapsedMs }, null, 2)}\n`;
}

/**
 * The refusal a summary saved from `--json` names, when it is the summary of
 * a run `tool` refused before its first write: `refusedSummary`'s, or Sync's
 * of the same shape. One that holds a `result` is a run's that went, never
 * read as one that wrote nothing.
 */
export function refusalOfSummary(raw: unknown, tool: string): RunRefusal | undefined {
  const parsed = z
    .object({
      tool: z.literal(tool),
      dryRun: z.literal(false),
      refused: z.object({ code: z.string().min(1), message: z.string() }),
      result: z.never().optional(),
    })
    .safeParse(raw);
  return parsed.success ? parsed.data.refused : undefined;
}

/**
 * The refusal the answer of a dry run `tool` refused names: `refusedSummary`'s
 * of a dry run, which says what a real run would be refused for under its
 * code. One that holds a `result` is a dry run's that went.
 */
export function refusalOfDryRun(raw: unknown, tool: string): RunRefusal | undefined {
  const parsed = z
    .object({
      tool: z.literal(tool),
      dryRun: z.literal(true),
      refused: z.object({ code: z.string().min(1), message: z.string() }),
      result: z.never().optional(),
    })
    .safeParse(raw);
  return parsed.success ? parsed.data.refused : undefined;
}

/**
 * Why a refused run's summary has nothing to delete or verify, said after the
 * file's name: read as a summary printed before it said which records the
 * run created, it sent the user to a cleanup that takes every record they
 * created that day.
 */
export function refusedSummaryWords(
  { code }: RunRefusal,
  nothingTo: 'delete' | 'verify' = 'delete',
): string {
  return (
    `is the summary of a run refused before its first write (${code}), which wrote nothing to ` +
    `the target: there is nothing of it to ${nothingTo}.`
  );
}
