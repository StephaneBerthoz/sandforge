/**
 * The key of the prints kept of values (`rowPrints.ts`), in a file of its own,
 * its owner's alone.
 *
 * A digest anyone can compute gives back what a short value holds: an email, a
 * phone number, each tried until its digest is the one kept, by whoever was
 * handed the file that keeps it. Made under a key that file does not hold, it
 * tells nothing without the file of that key.
 */

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as z from 'zod';
import { newPrintKey } from './rowPrints.js';

/** Where a key is read, made and taken away. */
export interface PrintKeyFile {
  /** The file it is kept in, for a line that asks for it back; none for a key held in memory. */
  readonly path?: string;
  /** The key kept, or undefined for none that reads. Throws when its file is there and cannot be opened. */
  read(): string | undefined;
  /** Draw one and keep it, over one that does not read. Throws what the disk says when it refuses it. */
  make(): string;
  /** Take it away, once nothing is recognized by its prints any more. */
  forget(): void;
}

/** What a key is kept with: its owner's alone, as the files beside it. */
const KEY_FILE_MODE = 0o600;

const keySchema = z.object({
  version: z.literal(1),
  key: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
});

/** The key the text of its file holds, or undefined for one cut or written over. */
function keyIn(text: string): string | undefined {
  try {
    const read = keySchema.safeParse(JSON.parse(text));
    return read.success ? read.data.key : undefined;
  } catch {
    return undefined;
  }
}

/** The key kept at `path`; `readOnly` makes none and takes none away. */
export function printKeyFile(path: string, options: { readOnly?: true } = {}): PrintKeyFile {
  const read = (): string | undefined => {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
    return keyIn(text);
  };
  const key: PrintKeyFile = {
    path,
    read,
    make: () => {
      const made = newPrintKey();
      const keep = (): void =>
        writeFileSync(path, `${JSON.stringify({ version: 1, key: made })}\n`, {
          mode: KEY_FILE_MODE,
          flag: 'wx',
        });
      try {
        keep();
        return made;
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      // Another process made it meanwhile, or the one there does not read: its
      // prints are of nothing anyone can make again.
      const there = read();
      if (there !== undefined) return there;
      rmSync(path, { force: true });
      keep();
      return made;
    },
    forget: () => {
      try {
        rmSync(path, { force: true });
      } catch {
        // Left there, it is its owner's alone still.
      }
    },
  };
  return options.readOnly ? onlyRead(key) : key;
}

/** `key`, for a reading that writes nothing: it makes none, and leaves the one there. */
export function onlyRead(key: PrintKeyFile): PrintKeyFile {
  return {
    ...(key.path !== undefined ? { path: key.path } : {}),
    read: () => key.read(),
    make: () => {
      throw new Error('a file opened to be read keeps no key');
    },
    forget: () => {},
  };
}
