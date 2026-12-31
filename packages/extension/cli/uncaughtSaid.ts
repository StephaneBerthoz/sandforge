/**
 * What a command says of an error nothing of it caught.
 *
 * Its `main` is waited for, and what it throws is said in the error's words.
 * An error thrown past it — by a listener of a connection, a promise nobody
 * waits for — was Node's to print: the line of this package it was thrown at,
 * its source, a caret, and the frames of the stack, which say nothing to
 * whoever runs the command. Said here as any other, it ends the command on the
 * exit code Node gives it.
 *
 * Every script loads this file as it starts: it imports nothing that loads
 * more than itself.
 */

import { FAILED_EXIT } from './exitCodes.js';
import { saidThrown } from './saidLine.js';

/** What is asked of the process a command runs in. */
export interface CatchingProcess {
  readonly stderr: { write: (text: string) => unknown };
  on(event: 'uncaughtException', listener: (err: unknown) => void): unknown;
  exit: (code: number) => unknown;
}

/** The processes already heard: the dispatcher asks, then the script it loads does. */
const heard = new WeakSet<object>();

/** End `host` on the words of an error nothing caught, a promise's too: Node raises both the same way. */
export function sayUncaught(host: CatchingProcess = process): void {
  if (heard.has(host)) return;
  heard.add(host);
  host.on('uncaughtException', (err) => {
    host.stderr.write(`${saidThrown(err)}\n`);
    host.exit(FAILED_EXIT);
  });
}
