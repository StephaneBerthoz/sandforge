import { basename, dirname, sep } from 'node:path';

import type { SaveRefused, SaveRefusedWhy } from '@sandforge/shared';

/**
 * Why a disk, or VS Code's own file system, does not take a file, by the code
 * of its error. A file held to a size (`EFBIG`) is lifted as a disk with no
 * room is: save elsewhere.
 */
const WHY: Readonly<Record<string, SaveRefusedWhy>> = {
  EACCES: 'denied',
  EPERM: 'denied',
  EROFS: 'denied',
  NoPermissions: 'denied',
  ENOSPC: 'full',
  EDQUOT: 'full',
  EFBIG: 'full',
  ENOENT: 'missing',
  ENOTDIR: 'missing',
  FileNotFound: 'missing',
  FileNotADirectory: 'missing',
  EBUSY: 'inUse',
  ETXTBSY: 'inUse',
};

/** The code of a disk's error: its own, or the one VS Code left in the words it wrapped it in. */
function diskCodeOf(err: unknown, message: string): string | undefined {
  const own = err !== null && typeof err === 'object' && 'code' in err ? err.code : undefined;
  if (typeof own === 'string' && own in WHY) return own;
  return (
    /(?:^|[\s(])(E(?!RROR)[A-Z0-9]{2,}): /.exec(message)?.[1] ??
    (typeof own === 'string' && /^E[A-Z0-9]{2,}$/.test(own) ? own : undefined)
  );
}

/**
 * Why a file was not written, for the page to say in its own language: the
 * reason by a name, the place asked for, and the words of the error, which
 * the log keeps. An error that names another folder than the file's comes
 * from what the file was made of, not from where it goes: its words alone.
 *
 * @param path - Where the file was to go, as the page may name it.
 * @param at - Where it was to go on the disk, when the page is not told.
 */
export function saveRefusalOf(err: unknown, path: string, at = path): SaveRefused {
  const message = (err instanceof Error ? err.message : String(err)).replace(/^Error: /, '');
  const refused = { status: 'error' as const, message };
  const named = err !== null && typeof err === 'object' && 'path' in err ? err.path : undefined;
  if (typeof named === 'string' && named !== at && dirname(named) !== dirname(at)) return refused;
  const code = diskCodeOf(err, message);
  return code === undefined ? refused : { ...refused, why: WHY[code] ?? 'other', path };
}

/** A save refused, thrown on its way to the page: `sendHandlerError` names it `SAVE_REFUSED`. */
export class SaveRefusedError extends Error {
  constructor(readonly refused: SaveRefused) {
    super(refused.message);
    this.name = 'SaveRefusedError';
  }
}

/**
 * `err` as the refusal of a file its page is told by its name alone, its
 * folder left out of the words too; undefined when the disk did not refuse it.
 */
export function namedRefusal(err: unknown, file: string): SaveRefusedError | undefined {
  const refused = saveRefusalOf(err, basename(file), file);
  if (refused.why === undefined) return undefined;
  const folder = `${dirname(file)}${dirname(file).endsWith(sep) ? '' : sep}`;
  return new SaveRefusedError({ ...refused, message: refused.message.replaceAll(folder, '') });
}
