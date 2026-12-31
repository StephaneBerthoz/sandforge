/**
 * What a clone makes up its people, addresses, fictional numbers and digests
 * with — its key, and the addresses it gave —, kept until nothing is left of
 * the run to take up.
 *
 * The key was drawn anew by each part and never kept: a clone stopped and
 * taken up gave the same address another one, and the same person another
 * name, on each side of the stop.
 *
 * A secret, as a dataset's salt is: whoever holds it and the target could try
 * numbers and addresses until one gives what was written. So it is in a file
 * of its own that its owner alone reads, never in the journal, the summary,
 * the history, a log or a page, nor in the folder of the journals: a job
 * publishes that one with its report. It is in `keys/` beside it, under an
 * ending of its own, and goes with the journal, or as soon as the run ends
 * with nothing left of it. A run the panel may run the failures of again
 * leaves it for that one, under its own name
 * (`ForgeRunJournal.leaveKeyToRetry`), for as long as the history names it.
 *
 * None is kept on a CI runner, whose job may cache the whole storage for every
 * workflow that reads the cache. A part that takes the run up without it reads
 * in the target what the copies hold (`namesAlreadyWritten.ts`), as it does of
 * a run of an earlier version.
 */

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { onCiRunner } from '../../core/common/onCiRunner.js';
import { addressesFile, type AddressesPlace } from '../../core/common/keptAddresses.js';
import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../../core/storage/ownerOnlyFiles.js';
import { logger } from '../../logger.js';

/** The folder of the journals under the storage folder, as `ForgeRunJournal` names it. */
const RUNS_DIR = 'forge-runs';

/** Where what they make things up with is, beside that folder and never in it. */
const KEYS_DIR = 'keys';

/** A key as it is kept: 64 hex digits. */
const KEY = /^[0-9a-f]{64}$/;

/** The start of one, as a disk that filled up or a killed run leaves it. */
const CUT_KEY = /^[0-9a-f]{0,63}$/;

const KEY_ENDING = '.masking-key';
const ADDRESSES_ENDING = '.made-up-addresses';

/** What a run leaves to the one that runs its failures again is named by. */
const RETRY = '.retry';

/** The folder at `dir` as the disk names it: two paths to one folder are one. */
function followed(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** What the clones whose journals are under one storage make things up with: see the module's comment. */
export class RunDraws {
  /** The folder it is all in. */
  readonly dir: string;

  constructor(private readonly storagePath: string) {
    this.dir = path.join(storagePath, KEYS_DIR);
  }

  /**
   * What the files of the run whose journal is at `journalPath` are named by:
   * the journal's own name, and, of one kept in another folder, a digest of
   * its path too, so that two journals of one name never share a key.
   */
  private nameOf(journalPath: string): string {
    const name = path.basename(journalPath).replace(/\.ndjson$/, '');
    const folder = followed(path.dirname(journalPath));
    if (folder === followed(path.join(this.storagePath, RUNS_DIR))) return name;
    const digest = createHash('sha256').update(path.join(folder, name)).digest('hex');
    return `${name}-${digest.slice(0, 12)}`;
  }

  /** Where the key of that run is kept. */
  keyPathOf(journalPath: string): string {
    return path.join(this.dir, `${this.nameOf(journalPath)}${KEY_ENDING}`);
  }

  /** Where the addresses it gave are kept (`keptAddresses.ts`), which its key alone reads. */
  addressesPathOf(journalPath: string): string {
    return path.join(this.dir, `${this.nameOf(journalPath)}${ADDRESSES_ENDING}`);
  }

  /** Both. */
  pathsOf(journalPath: string): string[] {
    return [this.keyPathOf(journalPath), this.addressesPathOf(journalPath)];
  }

  /** The journal that what the run `forgeId` leaves to the one that runs its failures again is kept as that of. */
  leftToRetryOf(forgeId: string): string {
    return path.join(this.storagePath, RUNS_DIR, `${forgeId}${RETRY}`);
  }

  /** Whether the file `name` of the folder was left to a retry. */
  isLeftToRetry(name: string): boolean {
    return name.endsWith(`${RETRY}${KEY_ENDING}`) || name.endsWith(`${RETRY}${ADDRESSES_ENDING}`);
  }

  /**
   * The key of the run whose journal is at `journalPath`: the one kept, or a
   * new one, kept for the part that takes the run up. One the disk does not
   * take, or a CI runner does not keep, is this part's all the same.
   */
  keyOf(journalPath: string): string {
    const file = this.keyPathOf(journalPath);
    const kept = keyAt(file);
    if (kept !== undefined) return kept;
    const key = randomBytes(32).toString('hex');
    if (!onCiRunner()) this.keepKey(file, key);
    return key;
  }

  /** Where the addresses that run gives are kept; none where its key, which reads them, is not. */
  addressesOf(journalPath: string): AddressesPlace | undefined {
    if (onCiRunner()) return undefined;
    return addressesFile(this.addressesPathOf(journalPath), { makeFolder: true });
  }

  /**
   * Keep what the run whose journal is at `fromJournal` made things up with
   * for the one whose journal is at `toJournal` as well.
   *
   * @returns Whether its key was there to keep.
   */
  carry(fromJournal: string, toJournal: string): boolean {
    const key = keyAt(this.keyPathOf(fromJournal));
    if (key === undefined) return false;
    this.keepKey(this.keyPathOf(toJournal), key);
    const given = this.addressesPathOf(toJournal);
    try {
      rmSync(given, { force: true });
      writeFileSync(given, readFileSync(this.addressesPathOf(fromJournal)), {
        mode: OWNER_ONLY_FILE_MODE,
      });
    } catch {
      // It gave none, or the disk refuses them: the key alone goes.
    }
    return true;
  }

  /** Keep `key` in `file`, over the key there, whole or cut, and over nothing else. */
  private keepKey(file: string, key: string): void {
    try {
      makeOwnerOnlyDirSync(this.dir);
      if (isKeyOrCut(file)) rmSync(file, { force: true });
      writeFileSync(file, `${key}\n`, { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE, flag: 'wx' });
    } catch (err: unknown) {
      logger.warn(
        `Forge: the key the run makes names up with was not kept (${extractErrorMessage(err)}). A part that takes the run up reads them in the target.`,
      );
    }
  }
}

/** The key kept in `file`; undefined when none that reads as one is. */
function keyAt(file: string): string | undefined {
  try {
    const kept = readFileSync(file, 'utf8').trim();
    return KEY.test(kept) ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `file` holds a key, or the start of one: what is anyone else's is left as it is. */
function isKeyOrCut(file: string): boolean {
  try {
    const held = readFileSync(file, 'utf8').trim();
    return KEY.test(held) || CUT_KEY.test(held);
  } catch {
    return false;
  }
}
