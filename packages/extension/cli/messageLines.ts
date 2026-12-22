/**
 * The messages a client writes, one a line, as they come.
 *
 * Cut by `node:readline`, a request whose argument held a line separator,
 * pasted from a word processor, came in two, each half refused as no JSON,
 * and the request itself was never answered. A message ends here at its line
 * feed alone, as the protocol says and as the lines of a file do
 * (`fileLines.ts`).
 */

import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { LineCutter } from '../src/core/common/fileLines.js';

/**
 * Give `onLine` each line of `input` once its line feed has come, less the
 * carriage return a client on Windows may put before it; and what follows
 * the last line feed, when something does, once the input has ended. `onEnd`
 * is called once, after the last line.
 */
export function readMessageLines(
  input: Readable,
  onLine: (line: string) => void,
  onEnd: () => void,
): void {
  const decoder = new StringDecoder('utf8');
  const cutter = new LineCutter();
  let ended = false;
  const take = (text: string): void => {
    for (const line of cutter.take(text)) onLine(line);
  };
  const end = (): void => {
    if (ended) return;
    ended = true;
    take(decoder.end());
    const rest = cutter.rest();
    if (rest !== undefined) onLine(rest);
    onEnd();
  };
  input.on('data', (chunk: Buffer | string) => {
    take(typeof chunk === 'string' ? chunk : decoder.write(chunk));
  });
  input.once('end', end);
  // A client killed closes the pipe with no end of its own.
  input.once('close', end);
}
