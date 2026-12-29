/**
 * A command run at a terminal whose answer is typed already: `runInProcess`
 * swaps what a command writes to, and a question needs a stdin that says it is
 * a terminal, which a test's never is.
 */

import { PassThrough } from 'node:stream';

/** Runs `work` with `typed` waiting on a terminal's stdin, and puts the process's own back after. */
export async function onTerminal<T>(typed: string, work: () => Promise<T>): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(process, 'stdin');
  const input = Object.assign(new PassThrough(), { isTTY: true });
  input.write(`${typed}\n`);
  Object.defineProperty(process, 'stdin', { value: input, configurable: true });
  try {
    return await work();
  } finally {
    if (own) Object.defineProperty(process, 'stdin', own);
  }
}
