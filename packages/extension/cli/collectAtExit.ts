/**
 * A command that has said its answer, and ends.
 *
 * `process.exit()` waits for the threads V8 compiles hot functions on. One
 * that needs memory while the heap stands at its limit waits for a collection
 * the main thread alone makes, and the main thread, which waits for it, makes
 * none any more: the process stays, its answer written, until something kills
 * it (nodejs/node#64274). It is rare, and takes a busy machine of few
 * processors, as a CI runner is: a job then waits to its own limit for a
 * command that has said all it had to.
 *
 * One collection as the process exits ends that wait, and sets the limit far
 * above what the compiles under way still take: none waits after it. It takes
 * 6 ms on a heap of 19 MB, 0.4 s on one of 1.9 GB. `NODE_OPTIONS` takes none
 * of the flags that would turn those compiles off, and what is set once the
 * process runs does not.
 *
 * Every script loads this file as it starts: it imports Node's own modules alone.
 */

import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/** The first Node that makes that collection itself as it exits. */
const ENDS_ITSELF = [26, 15, 1] as const;

/** What of the process this asks for: its Node, and to be heard as it exits. */
export interface EndingProcess {
  readonly version: string;
  on(event: 'exit', listener: () => void): unknown;
  off(event: 'exit', listener: () => void): unknown;
}

/** Whether Node `version`, as `process.version` gives it, may never end once it is told to exit. */
export function mayNeverEnd(version: string): boolean {
  const parts = version.replace(/^v/, '').split('.').map(Number);
  for (const [at, first] of ENDS_ITSELF.entries()) {
    const part = parts[at] ?? 0;
    if (part !== first) return !(part > first);
  }
  return false;
}

/** Collect what the heap holds and nothing uses, whether or not Node was started to let a script ask it. */
function collectNow(): void {
  try {
    const exposed: unknown = Reflect.get(globalThis, 'gc');
    if (typeof exposed === 'function') {
      exposed();
      return;
    }
    // A context made once the flag is set holds `gc`: this one was made before.
    setFlagsFromString('--expose-gc');
    const collect: unknown = runInNewContext('gc');
    if (typeof collect === 'function') collect();
  } catch {
    // The process ends as it would have, which it nearly always does.
  }
}

/** Make sure `host` ends once it is told to exit, whatever V8 is compiling: asked twice, it collects once. */
export function endOnceToldTo(host: EndingProcess = process, collect = collectNow): void {
  if (!mayNeverEnd(host.version)) return;
  // The last to hear it: those before it write the answer.
  host.off('exit', collect);
  host.on('exit', collect);
}
