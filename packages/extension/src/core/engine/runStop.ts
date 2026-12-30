/**
 * The stop of the run a call to the org is made for.
 *
 * An update or a delete the network broke goes again after a wait, at the
 * connection (`core/connection/sentAgain.ts`), which every module writes
 * through and none tells of its Cancel. A run stopped meanwhile sent it again
 * all the same, up to fourteen seconds after it said it was stopping.
 *
 * The connection reads the stop here, from the calls it is made within. The
 * panel starts each run on a message of a page, and lists it with what its
 * Cancel aborts (`BackgroundOperationRegistry`); a command is one run, and its
 * process hears the signals that stop it (`cli/stopSignals.ts`). A step of a
 * pipeline is a run within the pipeline's: its timeout stops it alone.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { listenedTo } from './changedAsItWrote.js';

/** Whether a run was stopped. */
export type RunStopped = () => boolean;

/** What stops the runs made within, as they say it. */
const within = new AsyncLocalStorage<RunStopped[]>();

/** What stops every run of the process: that of a command. */
const everyRun: RunStopped[] = [];

/**
 * Do `work`, which may be a run: what stops it is told as it goes, by
 * {@link stopsThisRun}. What stops the run it is made within stops it too.
 * What someone changes as it writes is told within it (`changedAsItWrote.ts`).
 */
export function inItsOwnRun<T>(work: () => T): T {
  return within.run([...(within.getStore() ?? [])], () => listenedTo(work));
}

/** Say what stops the run this is called within; nothing outside of one. */
export function stopsThisRun(stopped: RunStopped): void {
  within.getStore()?.push(stopped);
}

/** Say what stops the command this process is, in place of what said it before. */
export function stopsTheCommand(stopped: RunStopped): void {
  everyRun.splice(0, everyRun.length, stopped);
}

/**
 * What tells, from now on, that the run this is called within was stopped. A
 * run already stopped by now is not: what it sends then, a status it gives
 * back or an automation it turns on again, it sends on purpose.
 */
export function stoppedFromNow(): RunStopped {
  const going = [...(within.getStore() ?? []), ...everyRun].filter((stopped) => !stopped());
  return () => going.some((stopped) => stopped());
}
