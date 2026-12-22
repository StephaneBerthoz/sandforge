/**
 * The lines of a file SandForge wrote, one record to a line.
 *
 * `node:readline` ends a line at U+2028 and U+2029 as well since Node 24, and
 * JSON leaves both as they are inside a text: a backup holding one, pasted
 * from a word processor into an address, was cut in the middle of its record
 * and read as damaged. A line ends here at its line feed alone.
 */

import { createReadStream } from 'node:fs';

/** Pieces of a line as one, less the carriage return an editor on Windows adds before its line feed. */
function lineOf(pieces: readonly string[]): string {
  const line = pieces.length === 1 ? pieces[0] : pieces.join('');
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/**
 * The lines of a text that comes in pieces, each once its line feed has come;
 * then what follows the last line feed, when something does.
 */
export async function* linesOfText(text: AsyncIterable<string>): AsyncGenerator<string> {
  let open: string[] = [];
  for await (const piece of text) {
    let from = 0;
    for (let end = piece.indexOf('\n'); end >= 0; end = piece.indexOf('\n', from)) {
      open.push(piece.slice(from, end));
      yield lineOf(open);
      open = [];
      from = end + 1;
    }
    if (from < piece.length) open.push(piece.slice(from));
  }
  if (open.length > 0) yield lineOf(open);
}

/**
 * A file's lines, read a chunk at a time; the file is closed however the
 * reading ends.
 *
 * @throws What the file system answers, at the first line: `ENOENT` for a
 *   file that is not there.
 */
export async function* fileLines(file: string): AsyncGenerator<string> {
  yield* linesOfText(createReadStream(file, { encoding: 'utf8' }));
}
