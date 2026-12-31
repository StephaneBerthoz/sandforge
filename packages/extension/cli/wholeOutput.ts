/**
 * The output of a command line kept whole when it is read through a pipe.
 *
 * On POSIX a pipe is written asynchronously, and every script ends with
 * `process.exit()`, which drops what the pipe has not taken yet: past 64 KB
 * the reader gets the start of the answer and nothing more. `sandforge-env`,
 * the MCP server and a CI step read the scripts' `--json` answers through a
 * pipe; a checkpoint's estimate of an org of 200 objects, about 190 KB, came
 * cut, and the environment took a checkpoint it had just written for one not
 * taken. Written to a terminal or a file, nothing was lost, so a run by hand
 * never showed it. Writes block until the pipe has taken them instead.
 *
 * Every script calls that `process.exit()` as its `main` returns, whatever its
 * code: a call of jsforce no one answered leaves the timer of its half hour
 * behind it, and the terminal was not given back until then.
 *
 * A reader may leave before the end (`… | head`). What it leaves unread ends
 * nothing: thrown at the script by its next line, the closed pipe stopped a
 * run between two calls to its org, its summary and its end of journal lost.
 *
 * Every script calls it first, which makes it the one place a script's end is
 * heard from: a run whose org stopped taking its session says which, and how
 * to sign in again (`lostSession.ts`); with `--json`, a failure said on stderr
 * alone is answered on stdout too (`jsonFailure.ts`). An error nothing of it
 * catches is said in its words, never by the frames of its stack
 * (`uncaughtSaid.ts`). Then the process ends, whatever V8 is still compiling
 * (`collectAtExit.ts`).
 */

import { endOnceToldTo } from './collectAtExit.js';
import { answerFailuresInJson } from './jsonFailure.js';
import { sayLostSession } from './lostSession.js';
import { sayUncaught } from './uncaughtSaid.js';

/** A stream as Node holds it underneath: its handle, when it has one that can block. */
interface HandleOf {
  _handle?: { setBlocking?: (blocking: boolean) => unknown };
}

/**
 * What a write says of a reader that is gone: its pipe closed (`EPIPE`, `EOF`
 * on Windows), its socket reset, its terminal hung up (`EIO`).
 */
const READER_GONE: ReadonlySet<string | undefined> = new Set([
  'EPIPE',
  'EOF',
  'ECONNRESET',
  'EIO',
  'ERR_STREAM_DESTROYED',
]);

/** Let a stream no one reads any more take what is written to it: any other failure is thrown, as with no listener. */
function outliveItsReader(err: NodeJS.ErrnoException): void {
  if (!READER_GONE.has(err.code)) throw err;
}

/**
 * Make stdout and stderr block, so that `process.exit()` loses none of what
 * they were given, and outlive whoever reads them; with `--json`, answer a failure the script printed no
 * JSON for on stdout as it exits.
 */
export function holdOutputWhole(): void {
  for (const stream of [process.stdout, process.stderr]) {
    (stream as unknown as HandleOf)._handle?.setBlocking?.(true);
    // Once a stream: the dispatcher asks before the script it loads does.
    stream.off('error', outliveItsReader).on('error', outliveItsReader);
  }
  // An error nothing catches ends the script on its words, as one its main throws.
  sayUncaught();
  // Before the answer in JSON, which reads what the run ended on.
  sayLostSession();
  answerFailuresInJson();
  // After both: an answer written, then a process that never ended.
  endOnceToldTo();
}
