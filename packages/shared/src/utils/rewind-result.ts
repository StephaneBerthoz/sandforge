import type { RewindResult, UndoKeptRecords } from '../types/checkpoint.types.js';

/**
 * Whether a rewind, or an undo of one, wrote nothing to the org: it deleted,
 * gave back, brought back and made again no record, and touched no link
 * between a file and a record. A record it found already back, or already
 * gone, is no write of its own.
 *
 * An undo stopped once under way but before its first write — at the
 * question about what it may not delete, say — ends `cancelled` as one
 * stopped part way does, and was said "Stopped part way" of an org it had
 * written nothing to: the command line and the page read this to tell them
 * apart.
 */
export function rewindWroteNothing(
  result: Pick<RewindResult, 'deleted' | 'restored' | 'undeleted' | 'recreated' | 'files'>,
): boolean {
  const files = result.files;
  return (
    result.deleted.every((object) => object.deleted === 0) &&
    result.restored.every((object) => object.restored + (object.restoredWithout ?? 0) === 0) &&
    result.undeleted.every((object) => object.undeleted === 0) &&
    (result.recreated ?? []).every((object) => object.created === 0) &&
    (files === undefined || files.unlinked + files.relinked + files.linksUpdated === 0)
  );
}

/** Records of one object an undo left as one user, or one the org does not say, changed them. */
export interface KeptByUser {
  objectApiName: string;
  /** Who last changed them, by Id; absent for those the org did not say. */
  by?: string;
  ids: string[];
}

/**
 * The records an undo left as someone changed them, by object and by who last
 * changed them, as the page and the command line name them.
 */
export function keptByUser(kept: readonly UndoKeptRecords[]): KeptByUser[] {
  return kept.flatMap(({ objectApiName, records }) => {
    const users = new Map<string | undefined, string[]>();
    for (const { id, by } of records) users.set(by, [...(users.get(by) ?? []), id]);
    return [...users].map(([by, ids]) => ({
      objectApiName,
      ...(by !== undefined ? { by } : {}),
      ids,
    }));
  });
}
