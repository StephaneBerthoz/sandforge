/**
 * A store file that does not read — cut short by a full disk, edited by hand,
 * a merge's marks left in it —, said where it is read: every command that
 * opened it but the pipeline's ended on the JSON parser's words, a position
 * in a file no line named, with nothing to do about it.
 *
 * It names the file, the two ways out, and what the second one loses. Never
 * the parser's own words, which quote the file.
 */

import { basename, dirname, join } from 'node:path';

/** The file the commands list their snapshots in. */
const SNAPSHOTS_FILE = 'snapshots.json';

/** Why a store file does not read, in a few words. */
function reasonOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : 'it is not whole JSON';
}

/** What is lost by starting a new file in the place of `path`. */
function lostWithout(path: string): string {
  return basename(path) === SNAPSHOTS_FILE
    ? 'SandForge then no longer lists, restores or removes the snapshots of the old one, whose ' +
        `records stay in ${join(dirname(path), 'backups')}; a masking stopped part-way cannot be ` +
        'resumed, and a template saved there is no longer known'
    : 'SandForge then no longer knows what the old one kept: the configurations saved there, and ' +
        'the runs recorded there';
}

/** Thrown for a store file that is there and does not read. */
export class StoreUnread extends Error {
  /** Why, in a few words, for a sentence that names the file itself. */
  readonly reason: string;

  constructor(path: string, cause: unknown) {
    const what =
      basename(path) === SNAPSHOTS_FILE
        ? `The list of the snapshots of this machine, ${path},`
        : `${path}, which SandForge keeps between two runs,`;
    const reason = reasonOf(cause);
    super(
      `${what} could not be read (${reason}). Put back a copy of it, or move it aside to start ` +
        `a new one: ${lostWithout(path)}.`,
    );
    this.name = 'StoreUnread';
    this.reason = reason;
  }
}
