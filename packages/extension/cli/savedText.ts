/**
 * The text of a file a user saved a run's output to. `>` in Windows
 * PowerShell 5.1 writes UTF-16 with a byte order mark, and an editor may add
 * one to UTF-8: read as plain UTF-8, neither parses as JSON.
 */

import { readFileSync } from 'node:fs';

/** The text of `path`, whatever its byte order mark says it is written in; throws as `readFileSync` does. */
export function savedText(path: string): string {
  const bytes = readFileSync(path);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

/** The text of the file `flag` names, or the end of the line, exit 2, with the file and why it cannot be read. */
export function textNamedBy(flag: string, path: string): string {
  try {
    return savedText(path);
  } catch (err: unknown) {
    process.stderr.write(
      `${flag} ${path} cannot be read: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return process.exit(2);
  }
}
