/**
 * The line a run's file keeps of a call, on the disk before the call goes.
 *
 * A Sync or a Seed run writes a line before each call that can create or
 * write — a REST call, a Bulk API job, the job again with its id once the org
 * opened it — so that a run cut short while the call is under way names it,
 * and the next run of the configuration does not copy its rows a second time.
 * The line went into the file's queue and the call went at once: a run killed
 * in between left a call no line named, the duplicate of the 1.89.0's G-c by
 * another way. The recorder now hands back the line's promise, and the writer
 * waits for it at the call itself, each try of a REST call, before a job is
 * created and before it is closed: a job writes nothing until then.
 *
 * Forge's journal writes its line with a write that returns once the system
 * has it (`ForgeRunStore.sent`); a run's file is written as it was, and
 * awaited.
 */

import type { BulkApiConnection, BulkJobHandle } from './BulkApiExecutor.js';
import { abortOpenJob } from './BulkApiExecutor.js';
import type { WriteCancelledError } from '../../modules/sync/WriteCancelledError.js';

/**
 * The code of a run stopped because its file refused the line of a call: the
 * disk full, the folder no longer the user's to write in. A command says it
 * on its `refused (…)` line and in its `--json`, the run partial when it wrote
 * before, refused when it wrote nothing.
 */
export const RUN_FILE_UNWRITTEN = 'RUN_FILE_UNWRITTEN';

/**
 * The line of a call the run's file could not take, or any line after one it
 * could not: the call it names is not sent, nor any after it, and the run
 * stops there, as on a cancel. Sent all the same, as before, the calls after
 * the disk failed wrote records no line named, and the run said so only once
 * it had ended.
 */
export class RunFileLineError extends Error {
  readonly code = RUN_FILE_UNWRITTEN;

  /** @param why - What the disk said, as the file's writes threw it. */
  constructor(readonly why: string) {
    super(`The run's file could not take the line of a call (${why}): the call was not sent.`);
    this.name = 'RunFileLineError';
  }
}

/**
 * The line of a call a Frozen load's journal could not take: the call is not
 * sent, and the load fails there, what it wrote before in the org. Said as a
 * plain error, the page showed the disk's English under the code of any other
 * failure, and the trail kept no word of why.
 */
export class LoadLineRefusedError extends Error {
  readonly code = RUN_FILE_UNWRITTEN;

  /** @param why - What the disk said. */
  constructor(objectApiName: string, rows: number, why: string) {
    super(
      `The load's journal could not take the line of a call of ${rows} ${objectApiName} row(s) ` +
        `(${why}): the call was not sent, nor any after it, and the load stopped there.`,
    );
    this.name = 'LoadLineRefusedError';
  }
}

/**
 * What a run its file stopped says of it, as a run's result says why it
 * ended: that the call was not sent, nor any after it, and why.
 *
 * @param why - What the disk said (`RunFileLineError.why`, the run's `flush`).
 */
export function runFileStoppedWords(why: string): string {
  return (
    `The run's file could not take the line of a call (${why}): the call was not sent, nor ` +
    'any after it, and the run stopped there.'
  );
}

/**
 * What an object's result says of the call its file refused: that it was not
 * sent, nor any after it, and why.
 */
export function lineRefusedNote(objectApiName: string, refused: RunFileLineError): string {
  return (
    `The run's file could not take the line of a call of ${objectApiName} (${refused.why}): ` +
    'the call was not sent, nor any after it, and the run stopped there.'
  );
}

/**
 * What a hook told of a call hands back: the promise of its line, or nothing
 * to wait for. A promise its caller may leave (see {@link heldLine}): a test
 * that writes a run's file through a recorder, or the date of a call's answer,
 * waits for nothing, and the writer, which waits for each, is held to it by
 * its own tests. Typed as a thenable for that: a `Promise` here made every
 * such caller a floating promise to the linter. The linter says nothing then
 * of a writer that leaves one: `scripts/call-lines-awaited.test.mjs` does.
 */
export type CallLine = void | PromiseLike<void>;

/**
 * `line` as a promise its caller may leave: a hook that does not wait for it,
 * or a write a cancel stopped before the close that waited for it, lets no
 * unhandled rejection end the process. Waited for, it settles as `line` does.
 */
export function heldLine(line: CallLine): CallLine {
  if (line === undefined) return undefined;
  // The same promise when it is one, so the handler is its own.
  const held = Promise.resolve(line);
  held.catch(() => undefined);
  return held;
}

/**
 * The lines of two hooks told of the same call, settled once both are: the
 * call goes once each of its files has it.
 */
export function bothLines(first: CallLine, second: CallLine): CallLine {
  if (first === undefined) return heldLine(second);
  if (second === undefined) return heldLine(first);
  return heldLine(Promise.all([first, second]).then(() => undefined));
}

/**
 * `connection`, each of whose Bulk API jobs is closed only once `named`
 * settled: the line naming the job by its id, which the writer told once the
 * org opened it (`BulkApiExecutorDeps.onOpened`). The executors close a job
 * right after its upload, and a job writes nothing until it is closed: a run
 * killed before the line was on the disk left a job running on, its records
 * written, that no line named by its id. Refused, the job is aborted before
 * it is closed, and nothing of it is written.
 *
 * @param named - The line of the job opened, read as it is closed: nothing to
 *   wait for when the org opened none, or the writer keeps no file.
 */
export function closedOnceNamed(
  connection: BulkApiConnection,
  named: () => CallLine,
): BulkApiConnection {
  return {
    bulk2: {
      createJob: (options): BulkJobHandle => {
        const job = connection.bulk2.createJob(options);
        return {
          // jsforce holds the id once the org has opened the job.
          get id() {
            return job.id;
          },
          open: () => job.open(),
          uploadData: (csv) => job.uploadData(csv),
          close: async () => {
            try {
              await named();
            } catch (err: unknown) {
              await abortOpenJob(job);
              throw err;
            }
            await job.close();
          },
          abort: () => job.abort(),
          check: () => job.check(),
          getAllResults: () => job.getAllResults(),
        };
      },
    },
  };
}

/**
 * The writes of one run of the panel that stopped short, and why. The writer
 * stops a write whose line the run's file refused as a cancel stops one
 * (`WriteCancelledError`), what it wrote before held, the reason in its
 * notes. A CSV import and a clone from another org took it for the person's
 * cancel: they said `cancelled` without a word of why, and recorded the run
 * under the code of a cancel. A write stops so with no cancel only when the
 * run's file refused a line: the signal tells them apart.
 */
export interface WriteStops {
  /** A write that stopped short: its words kept, of `objectApiName`, unless the cancel stopped it. */
  note(stopped: WriteCancelledError, objectApiName?: string): void;
  /** Why the writes stopped, each once, first among the run's errors: none for a cancel. */
  said(): string[];
  /**
   * Each reason, among the errors of the object whose write it stopped, or
   * of the last one when none is named.
   */
  tell(
    objects: ReadonlyArray<{
      objectApiName: string;
      errors: Array<{ sourceId: string; message: string }>;
    }>,
  ): void;
  /** The code a stopped run is recorded under: `cancelCode` for a cancel, `RUN_FILE_UNWRITTEN` otherwise. */
  code(cancelCode: string): string;
}

/** The stops of one run's writes, its cancel `signal`. */
export function writeStops(signal: AbortSignal): WriteStops {
  const stops: Array<{ objectApiName?: string; why: string }> = [];
  return {
    note: (stopped, objectApiName) => {
      if (signal.aborted) return;
      for (const why of stopped.notes.length > 0 ? stopped.notes : [stopped.message]) {
        if (!stops.some((stop) => stop.why === why)) {
          stops.push({ ...(objectApiName !== undefined ? { objectApiName } : {}), why });
        }
      }
    },
    said: () => stops.map((stop) => stop.why),
    tell: (objects) => {
      for (const stop of stops) {
        const named = objects.find((object) => object.objectApiName === stop.objectApiName);
        (named ?? objects.at(-1))?.errors.push({ sourceId: '', message: stop.why });
      }
    },
    code: (cancelCode) => (stops.length > 0 ? RUN_FILE_UNWRITTEN : cancelCode),
  };
}
