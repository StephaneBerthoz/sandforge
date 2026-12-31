/**
 * What a clone says when rows of it were never sent, for the person who runs
 * it to have the rest: its journal takes it up (`--resume`).
 *
 * Told nothing, a run whose target went away read as one the target had
 * refused records of, and its journal as one that had ended.
 */
import { rmSync } from 'node:fs';
import type { ForgeGraphNode } from '@sandforge/shared';
import { extractErrorMessage } from '../src/core/common/extractErrorMessage.js';
import { bulkJobSeconds } from '../src/core/engine/bulkJobCost.js';
import { RUN_FILE_UNWRITTEN } from '../src/core/engine/callLines.js';
import type { ExecutionSummary } from '../src/modules/forge/ForgeExecutor.js';
import {
  ForgeJournalRefusedError,
  journalRefusedWords,
} from '../src/modules/forge/forgeAborted.js';
import { uncertainRows, type InFlightReconciliation } from '../src/modules/forge/ForgeInFlight.js';
import type { StoredMapping } from '../src/modules/forge/ForgeRunStore.js';
import { RunDraws } from '../src/modules/forge/runMaskingKey.js';
import {
  lookupsOwedIn,
  lookupsSetSinceIn,
  valuesSetSinceIn,
  recordsOwing,
} from '../src/modules/forge/stages/lookupsOwed.js';
import { ForgeTargetLostError } from '../src/modules/forge/targetWatch.js';
import { wroteSome } from '../src/modules/forge/wroteSome.js';
import { SANDBOX_HOST_WORDS, signInLine } from '../src/core/connection/signInLine.js';
import { commandOf, typedWord } from './invocation.js';
import { journalDirOf } from './journalDir.js';
import { relayedByAnEnvironment } from './relayWords.js';
import type { RunRefusal } from './runRefused.js';
import { fieldOnRecords, valuesSetSinceLines } from './valuesSetSince.js';
import { saidLine } from './saidLine.js';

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

/**
 * The journal at `path` and what a run keeps with it from its beginning: how
 * its last part ended, the key it makes names up with, and the addresses it gave.
 */
export function filesOfAJournal(path: string): string[] {
  const draws = new RunDraws(journalDirOf());
  return [path, path.replace(/\.ndjson$/, '.end.json'), ...draws.pathsOf(path)];
}

/** Remove what the disk took of a journal its run never began, if it took any. */
export function dropJournal(path: string): void {
  try {
    for (const file of filesOfAJournal(path)) rmSync(file, { force: true });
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

/**
 * What a run knows it wrote and the disk had no room for in its journal
 * (`ForgeRunStore.unkept`), and where the run says it.
 */
export interface UnkeptSaid {
  unkept: readonly StoredMapping[];
  /** The file --summary wrote, when it was given. */
  summary?: string;
  /** Whether --json printed the run's summary. */
  json?: boolean;
}

/** The ids a line names at most, of records nothing else does: a call's worth. */
const IDS_SAID = 200;

/**
 * Of a run whose journal does not name all it created: which records those
 * are, the removal that takes them back with the rest, and the resume that
 * goes on. Its summary names them, and either reads it; without one, the line
 * does, and either looks for them by what they were sent with. Nothing when
 * the journal names them all.
 */
function takenBackWith(
  { unkept, summary, json }: UnkeptSaid,
  target: string,
  journal: string,
): { which: string; back: string; on: string } | undefined {
  const created = unkept.filter(({ kind }) => kind === 'created');
  if (created.length === 0) return undefined;
  const byObject = new Map<string, number>();
  for (const { objectApiName = 'record' } of created)
    byObject.set(objectApiName, (byObject.get(objectApiName) ?? 0) + 1);
  const counts = [...byObject].map(([object, rows]) => `${String(rows)} ${object}`).join(', ');
  const back = (file: string): string =>
    `${commandOf('clone')} --remove ${file} --target ${typedWord(target)}`;
  const left = 'writes what is left, and nothing twice.';
  if (summary !== undefined || json === true) {
    const file = summary !== undefined ? typedWord(summary) : '<file>';
    return {
      which: `The journal does not name ${counts} it created; the summary does.`,
      back:
        (summary !== undefined ? '' : 'save the summary above to a file, and ') +
        `${back(file)} deletes all of it`,
      // A --summary file already there is not written over: see `summaryArg`.
      on:
        `, or the same line with --resume ${file}` +
        `${summary !== undefined ? ', and another --summary file,' : ''} ${left}`,
    };
  }
  const ids = created.slice(0, IDS_SAID).map(({ targetId }) => targetId);
  const more = created.length - ids.length;
  return {
    which:
      `The journal does not name ${counts} it created: ${ids.join(', ')}` +
      `${more > 0 ? `, and ${String(more)} more` : ''}.`,
    back:
      `${back(typedWord(journal))} deletes what the journal names, and what it finds of those by ` +
      'the values they were sent with',
    on:
      `. The same line with --resume ${typedWord(journal)} looks for those in ${target} first, by ` +
      'the values they were sent with, and is refused when it cannot tell them: it writes ' +
      'nothing twice.',
  };
}

/** What a run its journal stopped says last: what takes back what it wrote, and how it goes on. */
export function journalStoppedLine(
  target: string,
  journal: string | undefined,
  said: UnkeptSaid,
): string {
  if (journal === undefined) return `${MAKE_ROOM}.`;
  const at = typedWord(journal);
  const cut = takenBackWith(said, target, journal);
  const { back, on } = cut ?? {
    back: `${commandOf('clone')} --remove ${at} --target ${typedWord(target)} deletes what it created`,
    on: `, or the same line with --resume ${at} writes what is left, and nothing twice.`,
  };
  return (
    `What it wrote is in ${target}. ${cut ? `${cut.which} ` : ''}${MAKE_ROOM}: then ${back}` +
    // An environment never takes a run up: its next apply takes it back.
    (relayedByAnEnvironment() ? '.' : on)
  );
}

/** What a run that went to its end says of last lines the disk would not take: how it is taken back whole. */
export function journalCutLine(
  target: string,
  journal: string,
  why: string,
  said: UnkeptSaid,
): string {
  const lost = `The journal ${journal} did not take the last lines of the run (${why}).`;
  const cut = takenBackWith(said, target, journal);
  return cut
    ? `${lost} ${cut.which} ${MAKE_ROOM}: then ${cut.back}.`
    : `${lost} ${MAKE_ROOM} before a removal of the run, which looks in ${target} for the ` +
        'records they named.';
}

/** The refusal of a removal whose journal could not take what was found of the calls it had under way. */
export function removalNotKept(journal: string, { message }: Error): RunRefusal {
  return {
    code: RUN_FILE_UNWRITTEN,
    message:
      `The run's journal, ${journal}, could not be written (${message}): it keeps what the org ` +
      `holds of the calls the run had under way. Nothing was deleted. ${MAKE_ROOM}, then run the ` +
      'removal again.',
  };
}

/**
 * What a clone Ctrl-C stopped says last: that it was stopped, what --remove
 * takes it back from, and what --resume goes on from.
 *
 * @param summaryPath - The file --summary wrote, when it was given.
 * @param journal - The run's journal; none of a run nothing takes up.
 */
export function interruptedLine(
  summaryPath: string | undefined,
  journal: string | undefined,
): string {
  return (
    'interrupted: the clone stopped before it was through; ' +
    (summaryPath
      ? `${summaryPath} says what it created, and --remove ${typedWord(summaryPath)} deletes it`
      : 'the summary above says what it created, and --remove deletes it, given that summary ' +
        'saved to a file (--json)') +
    // An environment never takes a run up: its next apply takes it back.
    (journal === undefined || relayedByAnEnvironment()
      ? ''
      : `; the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice`)
  );
}

/**
 * What a clone an error ended once it had written says last: what deletes what
 * it created and what takes it up, then why, on one line, where its answer
 * reads it (`jsonFailure.ts`). The error alone was said, after "FATAL:" and
 * over the frames of its stack, and the journal was named only as the run began.
 */
export function stoppedOnAnErrorLines(
  failure: unknown,
  summaryPath: string | undefined,
  journal: string | undefined,
): string[] {
  return [
    stoppedOnAnErrorLine(summaryPath, journal),
    `failed: ${saidLine(extractErrorMessage(failure))}`,
  ];
}

/** What deletes what a clone an error ended had created, and what takes it up. */
function stoppedOnAnErrorLine(
  summaryPath: string | undefined,
  journal: string | undefined,
): string {
  const kept = summaryPath ?? journal;
  if (kept === undefined) {
    return (
      'the clone stopped on an error; the summary above says what it created, and --remove ' +
      'deletes it, given that summary saved to a file (--json)'
    );
  }
  return (
    `the clone stopped on an error; what it created is kept in ${kept}, and ` +
    `--remove ${typedWord(kept)} deletes it` +
    (journal === undefined || relayedByAnEnvironment()
      ? ''
      : `; the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice`)
  );
}

/** What there is to do in a terminal before a run stopped by `lost` goes on. */
function firstOf(lost: unknown, target: string): string {
  const signIn = `"${signInLine(typedWord(target))}" signs in again, ${SANDBOX_HOST_WORDS}.`;
  const { loss, toSetRight } = lost instanceof ForgeTargetLostError ? lost : {};
  switch (loss) {
    case 'session':
      return `The session of ${target} is over: ${signIn}`;
    case 'unreached':
      return toSetRight ?? `No call reaches ${target}: wait until it answers.`;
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

/**
 * The same, as `--json` and `--summary` give it: why, and the code a command
 * that reaches no org answers. The sentence alone said it, and a job that
 * sends the run again once the network is back had only its words to go by.
 */
export function targetLostJson(lost: unknown): { error: string; code?: string } {
  return {
    error: extractErrorMessage(lost),
    ...(lost instanceof ForgeTargetLostError ? { code: lost.code } : {}),
  };
}

type Reports = ExecutionSummary['errors'];

/**
 * The orders and contracts a run leaves drafts, counted by object: those the
 * target holds so, and those it never said of.
 */
function draftsIn(errors: Reports): { still: string; perhaps: string } {
  const counted = (of: (report: Reports[number]) => number): string =>
    errors
      .filter((report) => report.leftDraft === true && of(report) > 0)
      .map((report) => `${report.objectApiName}: ${String(of(report))}`)
      .join(', ');
  return {
    still: counted(({ failedCount, perhapsDraft = 0 }) => failedCount - perhapsDraft),
    perhaps: counted(({ perhapsDraft = 0 }) => perhapsDraft),
  };
}

/**
 * The lookups the run left empty, and the statuses it had still to give, that
 * someone set since, a line each: they stay as that person set them. Under
 * `--json`, the summary alone said so, and the screen that all went in.
 */
export function setSinceLines(errors: Reports): string[] {
  return [
    ...lookupsSetSinceIn(errors).map(
      (lookup) =>
        `set to another record since the run left it empty, and left as it is: ${fieldOnRecords(lookup)}`,
    ),
    ...valuesSetSinceLines(valuesSetSinceIn(errors)),
  ];
}

/**
 * The objects of a run a stop came before, of which it had read nothing: no
 * count of its summary holds them. Nothing when it had reached every one.
 *
 * @param reached - Those its progress named.
 */
export function notReachedOf(
  { nodes }: { nodes: ReadonlyArray<Pick<ForgeGraphNode, 'objectApiName' | 'included'>> },
  reached: ReadonlySet<string>,
): { notReached?: string[] } {
  const notReached = nodes
    .filter(({ included, objectApiName }) => included && !reached.has(objectApiName))
    .map(({ objectApiName }) => objectApiName);
  return notReached.length > 0 ? { notReached } : {};
}

/**
 * What a run that stopped part way leaves undone, a line each: the records it
 * read and never sent, by object, and the objects it did not reach, then of
 * those it wrote the lookups it still owes, and the drafts. Said above the line that says how it goes on, which spoke of
 * "what is left" and named none.
 */
export function leftAtTheStop(
  {
    errors,
    notSentByObject = [],
    readByObject = [],
    notReached = [],
  }: Pick<ExecutionSummary, 'errors' | 'notSentByObject'> &
    Partial<Pick<ExecutionSummary, 'readByObject'>> & { notReached?: string[] },
  target: string,
): string[] {
  const { still, perhaps } = draftsIn(errors);
  const read = new Map(readByObject.map((object) => [object.objectApiName, object.read]));
  return [
    ...notSentByObject.map(
      ({ objectApiName, notSent }) =>
        `never sent to ${target}: ${objectApiName}: ${notSent}` +
        (read.has(objectApiName) ? ` of the ${read.get(objectApiName)} record(s) read` : ''),
    ),
    ...(notReached.length > 0 ? [`not reached: ${notReached.join(', ')}`] : []),
    ...lookupsOwedIn(errors).map((lookup) => `still to set: ${fieldOnRecords(lookup)}`),
    ...(still ? [`still in Draft in ${target}: ${still}`] : []),
    ...(perhaps ? [`with their status, or still in Draft, ${target} did not say: ${perhaps}`] : []),
    ...setSinceLines(errors),
  ];
}

/** The files a run copies, by what it names them. */
const FILES: ReadonlySet<string> = new Set(['ContentDocument', 'Attachment']);

/**
 * What a run that went to its end leaves to the run that takes it up, a line
 * each: the records never sent, a call or a read having thrown; the files
 * whose answer was lost, each sent, and perhaps in the target; the lookups its
 * second pass could not set, by the records that lack them; the orders and
 * contracts still drafts, and those that may be, the target not having said;
 * the records its source no longer holds, which may be restored there.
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
  const { still, perhaps } = draftsIn(errors);
  const gone = errors.filter(({ goneFromSource }) => goneFromSource !== undefined);
  return [
    ...(gone.length > 0
      ? [
          `${gone.map(({ objectApiName }) => objectApiName).join(', ')}: records this clone starts ` +
            `from, or was still to write, are gone from the source org. ${again} copies them once ` +
            'they are restored there, from its recycle bin.',
        ]
      : []),
    ...(records.length > 0
      ? [
          `${records.join(', ')}: a call failed, and the records after it were not sent to ` +
            `${target}. ${again} sends them, and nothing twice.`,
        ]
      : []),
    ...(files.length > 0
      ? [
          `${files.join(', ')}: ${target} never answered the call of a file, which it may hold. ` +
            `${again} looks for it there, and sends it only when it is not.`,
        ]
      : []),
    ...lookupsOwedIn(errors).map(
      (owed) =>
        `${owed.objectApiName} ${recordsOwing(owed)}: ${owed.field} is not set, the call that sets ` +
        `it having failed each time it was sent to ${target}. ${again} sets it.`,
    ),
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
