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

/**
 * What a hook told of a call hands back: the promise of its line, or nothing
 * to wait for. A promise its caller may leave (see {@link heldLine}): a test
 * that writes a run's file through a recorder, or the date of a call's answer,
 * waits for nothing, and the writer, which waits for each, is held to it by
 * its own tests. Typed as a thenable for that: a `Promise` here made every
 * such caller a floating promise to the linter.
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
