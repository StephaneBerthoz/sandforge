/**
 * What a clone says when rows of it were never sent, for the person who runs
 * it to have the rest: its journal takes it up (`--resume`).
 *
 * Told nothing, a run whose target went away read as one the target had
 * refused records of, and its journal as one that had ended.
 */
import { rmSync } from 'node:fs';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { bulkJobSeconds } from '../src/core/engine/bulkJobCost.js';
import { RUN_FILE_UNWRITTEN } from '../src/core/engine/callLines.js';
import type { ExecutionSummary } from '../src/modules/forge/ForgeExecutor.js';
import {
  ForgeJournalRefusedError,
  journalRefusedWords,
} from '../src/modules/forge/forgeAborted.js';
import { uncertainRows, type InFlightReconciliation } from '../src/modules/forge/ForgeInFlight.js';
import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import { wroteSome } from '../src/modules/forge/wroteSome.js';
import { SANDBOX_HOST_WORDS, signInLine } from '../src/core/connection/signInLine.js';
import { commandOf, typedWord } from './invocation.js';
import { relayedByAnEnvironment } from './relayWords.js';
import type { RunRefusal } from './runRefused.js';

/** What there is to do about a disk that takes no more of a run's journal. */
const MAKE_ROOM = 'Free some space on that disk, or let your user write in that folder';

/** A clone its journal stopped (`RUN_FILE_UNWRITTEN`), as the command ends it: as Sync and Seed end theirs. */
export interface JournalStop extends RunRefusal {
  /** Whether it sent nothing that could have written: refused, exit 1, as a run its gate refused. */
  sentNothing: boolean;
  /** Partial once it wrote, or may have; a failure when the target refused all it was sent. */
  status: 'partial' | 'failure';
}

/** The stop its journal caused, of a run that threw `err` with `partial` done; none for any other end. */
export function journalStopOf(
  err: unknown,
  partial: ExecutionSummary | undefined,
): JournalStop | undefined {
  if (!(err instanceof ForgeJournalRefusedError)) return undefined;
  const wrote = partial !== undefined && wroteSome(partial);
  return {
    code: err.code,
    message: err.message,
    sentNothing: !wrote && (partial?.failedCount ?? 0) === 0,
    status: wrote ? 'partial' : 'failure',
  };
}

/** The summary of a run its journal stopped, saying so as Sync's and Seed's do (`result.stopped`). */
export function stoppedByJournal<D extends { result: object }>(
  document: D,
  stop: JournalStop | undefined,
): D | (D & { result: { stopped: RunRefusal } }) {
  if (!stop) return document;
  const { code, message } = stop;
  return { ...document, result: { ...document.result, stopped: { code, message } } };
}

/** Remove what the disk took of a journal its run never began, if it took any. */
export function dropJournal(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Its folder is none, or not the user's to write in: nothing of it is there.
  }
}

/** The refusal of a run whose journal at `path` the disk took no line of, nothing sent. */
export function journalNotBegun(path: string, why: unknown): RunRefusal {
  return {
    code: RUN_FILE_UNWRITTEN,
    message:
      why instanceof ForgeJournalRefusedError
        ? `${journalRefusedWords(why.why)} Nothing was written. The journal is ${path}. ${MAKE_ROOM}.`
        : `The run's journal, ${path}, could not be written (${extractErrorMessage(why)}). ` +
          `Nothing was written to an org. ${MAKE_ROOM}.`,
  };
}

/** What a run its journal stopped says last: what takes back what it wrote, and how it goes on. */
export function journalStoppedLine(
  _stop: unknown,
  target: string,
  journal: string | undefined,
): string {
  if (journal === undefined) return `${MAKE_ROOM}.`;
  const at = typedWord(journal);
  const back = `${commandOf('clone')} --remove ${at} --target ${typedWord(target)} takes it back`;
  return (
    `What it wrote is in ${target}. ${MAKE_ROOM}: then ${back}` +
    // An environment never takes a run up: its next apply takes it back.
    (relayedByAnEnvironment()
      ? '.'
      : `, or the same line with --resume ${at} writes what is left, and nothing twice.`)
  );
}

/** What a run that went to its end says of last lines the disk would not take: its removal looks for them. */
export function journalCutLine(target: string, journal: string, why: string): string {
  return (
    `The journal ${journal} did not take the last lines of the run (${why}). ${MAKE_ROOM} before ` +
    `a removal of the run, which looks in ${target} for the records they named.`
  );
}

/** The refusal of a removal whose journal could not take what was found of the calls it had under way. */
export function removalNotKept(journal: string, { message }: Error): RunRefusal {
  return {
    code: RUN_FILE_UNWRITTEN,
    message:
      `The run's journal, ${journal}, could not be written (${message}): it keeps what the org ` +
      `holds of the calls the run had under way. Nothing was deleted. ${MAKE_ROOM}, then remove ` +
      'the run again.',
  };
}

/**
 * What a clone Ctrl-C stopped says last: that it was stopped, and what
 * --remove takes it back from.
 *
 * @param summaryPath - The file --summary wrote, when it was given.
 */
export function interruptedLine(summaryPath: string | undefined): string {
  return summaryPath
    ? `interrupted: the clone stopped before it was through; ${summaryPath} says what it created, ` +
        `and --remove ${typedWord(summaryPath)} takes it back`
    : 'interrupted: the clone stopped before it was through; the summary above says what it ' +
        'created, and --remove takes it back from that summary saved to a file (--json)';
}

/** What there is to do in a terminal before a run stopped by `lost` goes on. */
function firstOf(lost: unknown, target: string): string {
  const signIn = `"${signInLine(typedWord(target))}" signs in again, ${SANDBOX_HOST_WORDS}.`;
  switch (lost instanceof ForgeTargetLostError ? lost.loss : undefined) {
    case 'session':
      return `The session of ${target} is over: ${signIn}`;
    case 'unreached':
      return `No call reaches ${target}: wait until it answers.`;
    case 'requests':
      return `${target} gives no more API requests until its last 24 hours hold fewer: wait until it does.`;
    default:
      return `If the session of ${target} expired, ${signIn}`;
  }
}

/** The line of a run stopped because `target` could no longer be written to: why, and how it goes on. */
export function targetLostLine(lost: unknown, target: string, journal: string | undefined): string {
  const why = lost instanceof ForgeTargetLostError ? lost.happened : extractErrorMessage(lost);
  return (
    `${why} ${firstOf(lost, target)} ` +
    (journal === undefined
      ? 'Then run the clone again.'
      : `Then the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice.`)
  );
}

/** The files a run copies, by what it names them. */
const FILES: ReadonlySet<string> = new Set(['ContentDocument', 'Attachment']);

/**
 * What a run that went to its end leaves to the run that takes it up, a line
 * each: the records never sent, a call to `target` having thrown; the files
 * whose answer was lost, each sent, and perhaps in the target; the orders and
 * contracts still drafts, and those that may be, the target not having said.
 * Nothing of a run that left none of them.
 */
export function leftToTakeUp(
  { cutShort = [], errors }: Pick<ExecutionSummary, 'cutShort' | 'errors'>,
  target: string,
  journal: string | undefined,
): string[] {
  const again = `The same line with --resume ${typedWord(journal ?? 'its journal')}`;
  const files = cutShort.filter((object) => FILES.has(object));
  const records = cutShort.filter((object) => !FILES.has(object));
  /** The orders and contracts left drafts, counted by object as `of` counts a report's. */
  const drafts = (of: (report: (typeof errors)[number]) => number): string =>
    errors
      .filter((report) => report.leftDraft === true && of(report) > 0)
      .map((report) => `${report.objectApiName}: ${String(of(report))}`)
      .join(', ');
  const still = drafts(({ failedCount, perhapsDraft = 0 }) => failedCount - perhapsDraft);
  const perhaps = drafts(({ perhapsDraft = 0 }) => perhapsDraft);
  return [
    ...(records.length > 0
      ? [
          `${records.join(', ')}: a call to ${target} failed, and the records after it were never ` +
            `sent. ${again} sends them, and nothing twice.`,
        ]
      : []),
    ...(files.length > 0
      ? [
          `${files.join(', ')}: ${target} never answered the call of a file, which it may hold. ` +
            `${again} looks for it there, and sends it only when it is not.`,
        ]
      : []),
    ...(still
      ? [
          `${still} still in Draft in ${target}. ${again} gives them their status back, once ` +
            `${target} takes it.`,
        ]
      : []),
    ...(perhaps
      ? [
          `${perhaps} with their status, or still in Draft: ${target} did not say. ${again} looks ` +
            `at each in ${target}, and gives it to those still in Draft alone.`,
        ]
      : []),
  ];
}

/**
 * When the same resume may go, refused for the rows of calls under way
 * (`uncertainRefusal`), as an ISO date a program reads beside its
 * words: once the hour of grace of each job still open has ended — from
 * when a resume aborts it — and each job the org is still writing has had
 * the time its rows left take (`bulkJobSeconds`), counted from when the
 * refusal was read. Nothing when waiting is not all it takes — rows the
 * journal cannot tell apart, records the resume cannot tell from the rows —
 * nor when a job still open says no end. Told it in words alone, an agent
 * relaying the refusal had to read a date out of a sentence.
 *
 * @param now - This machine's clock, in epoch milliseconds, when the jobs were read.
 */
export function uncertainRetryAt(
  reconciled: InFlightReconciliation,
  now: number = Date.now(),
): string | undefined {
  const underway = reconciled.underway ?? [];
  if (underway.length === 0) return undefined;
  const sum = (list: ReadonlyArray<{ rows: number }> | undefined): number =>
    (list ?? []).reduce((total, entry) => total + entry.rows, 0);
  if (uncertainRows(reconciled) > sum(underway)) return undefined;
  let latest = now;
  for (const job of underway) {
    let at: number;
    if (job.state === 'Open') {
      const until = job.openUntil !== undefined ? Date.parse(job.openUntil) : Number.NaN;
      if (Number.isFinite(until)) at = until;
      else if (job.graceLeftMs !== undefined) at = now + job.graceLeftMs;
      else return undefined;
    } else {
      const left = Math.max(0, job.rows - (job.processed ?? 0));
      at = now + Math.ceil(bulkJobSeconds(left, 'save') * 1000);
    }
    latest = Math.max(latest, at);
  }
  return new Date(latest).toISOString();
}
