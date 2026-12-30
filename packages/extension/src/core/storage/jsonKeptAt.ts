import { readFileSync } from 'node:fs';
import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { sayUnread } from './unreadKept.js';

/**
 * What the JSON file `file` holds, as it is kept; undefined when it is not
 * there, and when it cannot be read or is no JSON, which is said.
 */
export function jsonKeptAt(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err: unknown) {
    const { code } = err as NodeJS.ErrnoException;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      sayUnread(`The file ${file}`, extractErrorMessage(err));
    }
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    // Its own words would quote what the file holds.
    sayUnread(`The file ${file}`, 'it is not JSON');
    return undefined;
  }
}
