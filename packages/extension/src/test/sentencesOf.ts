import { readFileSync } from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '..');

/**
 * The text of a source file, `file` from `src/`, with its sentences whole:
 * the pieces a line cut them in are joined, and the quotes they escape bare.
 * For a test that reads a sentence written where it is given, by no function
 * the test could call.
 */
export function sentencesOf(file: string): string {
  return readFileSync(path.join(SRC, file), 'utf8')
    .replace(/\\(['"`])/g, '$1')
    .replace(/['"`]\s*\+\s*(?:\([^()]*\?\s*)?['"`]/g, '');
}
