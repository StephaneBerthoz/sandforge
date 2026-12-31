/**
 * The key a clone draws what it makes up with — its people, its addresses,
 * its fictional numbers, its digests —, kept beside its journal until nothing
 * is left of the run to take up.
 *
 * It was drawn anew by each part and never kept: a clone stopped and taken up
 * gave the same address another one, and the same person another name, on each
 * side of the stop.
 *
 * A secret, as a dataset's salt is: whoever holds it and the target could try
 * numbers and addresses until one gives what was written. So it is in a file
 * of its own that its owner alone reads (`RUN_FILE_MODE`), never in the
 * journal, the summary, the history, a log or a page, and it goes with the
 * journal, or as soon as the run ends with nothing left of it. A run the panel
 * may run the failures of again leaves it for that one, under its own name
 * (`ForgeRunJournal.leaveKeyToRetry`), for as long as the history names it.
 */

import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { logger } from '../../logger.js';

/** A key as it is kept: 64 hex digits. */
const KEY = /^[0-9a-f]{64}$/;

/** What the file is made with: its owner alone reads it, as the journal beside it. */
const KEY_FILE_MODE = 0o600;

/** Where the key of the run whose journal is at `journalPath` is kept. */
export function maskingKeyPathOf(journalPath: string): string {
  return `${journalPath.replace(/\.ndjson$/, '')}.key`;
}

/** Where the addresses that run gave are kept (`keptAddresses.ts`), which its key alone reads. */
export function addressesPathOf(journalPath: string): string {
  return `${journalPath.replace(/\.ndjson$/, '')}.addresses`;
}

/** What the run whose journal is at `journalPath` made things up with: its key, and the addresses it gave. */
export const drawsPathsOf = (journalPath: string): string[] => [
  maskingKeyPathOf(journalPath),
  addressesPathOf(journalPath),
];

/** The key kept in the file at `keyPath`; undefined when none that reads as one is. */
function keptAt(keyPath: string): string | undefined {
  try {
    const kept = readFileSync(keyPath, 'utf8').trim();
    return KEY.test(kept) ? kept : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The key of the run whose journal is at `journalPath`: the one kept beside
 * it, or a new one, kept there for the part that takes the run up. One the
 * disk does not take is this part's all the same: what it wrote is then read
 * in the target by the next one (`namesAlreadyWritten.ts`), as that of a run
 * of an earlier version is.
 */
export function maskingKeyBeside(journalPath: string): string {
  const keyPath = maskingKeyPathOf(journalPath);
  const kept = keptAt(keyPath);
  if (kept !== undefined) return kept;
  const key = randomBytes(32).toString('hex');
  keepAt(keyPath, key);
  return key;
}

/**
 * Keep what the run whose journal is at `fromJournal` made things up with for
 * the one whose journal is at `toJournal` as well.
 *
 * @returns Whether its key was there to keep.
 */
export function carryDraws(fromJournal: string, toJournal: string): boolean {
  const key = keptAt(maskingKeyPathOf(fromJournal));
  if (key === undefined) return false;
  keepAt(maskingKeyPathOf(toJournal), key);
  const given = addressesPathOf(toJournal);
  try {
    rmSync(given, { force: true });
    writeFileSync(given, readFileSync(addressesPathOf(fromJournal)), { mode: KEY_FILE_MODE });
  } catch {
    // It gave none, or the disk refuses them: the key alone goes.
  }
  return true;
}

function keepAt(keyPath: string, key: string): void {
  try {
    // What reads as no key is made again: a file cut part way, its mode anyone's.
    rmSync(keyPath, { force: true });
    writeFileSync(keyPath, `${key}\n`, { encoding: 'utf8', mode: KEY_FILE_MODE, flag: 'wx' });
  } catch (err: unknown) {
    logger.warn(
      `Forge: the key the run makes names up with was not kept beside its journal (${extractErrorMessage(err)})`,
    );
  }
}
