/**
 * The key of the prints of values that one process keeps and another reads:
 * what a call of a restore sends, noted while it is out (`callsOut.ts`), and
 * what the read of a rewind found (`valuesAsRead.ts`).
 *
 * One for the machine, in a file of its own beside those folders
 * (`printKeyFile.ts`): made the first time one is printed, kept from then on,
 * and in none of the files that hold the prints.
 */

import { dirname, join } from 'node:path';
import { printKeyFile, type PrintKeyFile } from '../../core/common/printKeyFile.js';
import { makeOwnerOnlyDirSync } from '../../core/storage/ownerOnlyFiles.js';
import { storageWrittenDirOf } from './storageWritten.js';

/** The name of its file, in the folder the editor and the command lines share. */
export const MACHINE_KEY_FILE = 'value-prints.key.json';

const machineKey = (): PrintKeyFile =>
  printKeyFile(join(dirname(storageWrittenDirOf()), MACHINE_KEY_FILE));

/** The key to print a value under, made when there is none yet; undefined when the disk keeps none. */
export function keyToPrintUnder(): string | undefined {
  try {
    const key = machineKey();
    const kept = key.read();
    if (kept !== undefined) return kept;
    makeOwnerOnlyDirSync(dirname(storageWrittenDirOf()));
    return key.make();
  } catch {
    return undefined;
  }
}

/** The key prints kept before were made under, or undefined for none that reads. */
export function keyPrintedUnder(): string | undefined {
  try {
    return machineKey().read();
  } catch {
    return undefined;
  }
}
