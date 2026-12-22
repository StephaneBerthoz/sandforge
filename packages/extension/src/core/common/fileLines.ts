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

/** Cuts a text that comes in pieces into its lines. */
export class LineCutter {
  private open: string[] = [];

  /** The lines `piece` ends, the first with what earlier pieces held of it. */
  take(piece: string): string[] {
    const lines: string[] = [];
    let from = 0;
    for (let end = piece.indexOf('\n'); end >= 0; end = piece.indexOf('\n', from)) {
      this.open.push(piece.slice(from, end));
      lines.push(lineOf(this.open));
      this.open = [];
      from = end + 1;
    }
    if (from < piece.length) this.open.push(piece.slice(from));
    return lines;
  }

  /** What follows the last line feed, when something does. */
  rest(): string | undefined {
    if (this.open.length === 0) return undefined;
    const line = lineOf(this.open);
    this.open = [];
    return line;
  }
}

/**
 * The lines of a text that comes in pieces, each once its line feed has come;
 * then what follows the last line feed, when something does.
 */
export async function* linesOfText(text: AsyncIterable<string>): AsyncGenerator<string> {
  const cutter = new LineCutter();
  for await (const piece of text) yield* cutter.take(piece);
  const rest = cutter.rest();
  if (rest !== undefined) yield rest;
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
