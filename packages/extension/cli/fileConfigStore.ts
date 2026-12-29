/**
 * The product's own `ConfigStore`, kept in a JSON file.
 *
 * Not a hand-written stand-in: handlers read what they stored back through
 * `getKeysByPrefix` and `getByCategory`, so a stand-in would have to
 * reproduce those and would be the thing under test instead of the store.
 * Only the backend — the two calls that load and save the whole map — is
 * local here, where the extension hands over a VS Code memento.
 *
 * Shared by the tools that drive a real handler, so what one run stored the
 * next run reads back, as it would between two sessions of the editor.
 *
 * A run a handler records into it (`recordWriteRun`) is added to this
 * machine's audit trail on disk too (`auditTrail.ts`): the command's own
 * store is read by no other, and Reports listed none of its runs.
 */

import { writeFileSync } from 'node:fs';
import { ConfigStore } from '../src/core/storage/ConfigStore.js';
import type { ConfigEntry, ConfigStoreBackend } from '../src/core/storage/ConfigStoreBackend.js';
import {
  putInPlace,
  readInPlace,
  withFileHeld,
  type FileHold,
} from '../src/core/storage/fileLock.js';
import { shareCommandLineRuns } from './auditTrail.js';
import { sayCommittedFile } from './homeInGit.js';
import { StoreUnread } from './storeUnread.js';

/**
 * What the file holds; nothing while it is not there. A folder the user may
 * not enter is no such case: asked whether the file exists, the system says no
 * there too, and a store of every snapshot was taken for one not made yet.
 *
 * @throws {@link StoreUnread}, naming it and what to do, when it does not read.
 */
function entriesIn(path: string): Record<string, ConfigEntry> {
  let read: unknown;
  try {
    read = JSON.parse(readInPlace(path));
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return {};
    throw new StoreUnread(path, err);
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read)) {
    throw new StoreUnread(path, undefined);
  }
  return read as Record<string, ConfigEntry>;
}

/**
 * @param options.readOnly - Set for a dry run: what is set or deleted is held
 *   in memory, for the rest of the command to read, and the file stays as it is.
 * @throws {@link StoreUnread} when the file is there and does not read.
 */
export function fileConfigStore(path: string, options: { readOnly?: boolean } = {}): ConfigStore {
  const onDisk = (): Record<string, ConfigEntry> => entriesIn(path);
  let held: Record<string, ConfigEntry> | undefined;
  const inMemory: ConfigStoreBackend = {
    getData: () => (held ??= onDisk()),
    setData: (data) => {
      held = data;
    },
  };
  let hold: FileHold | undefined;
  const inFile: ConfigStoreBackend = {
    getData: onDisk,
    // Two commands on one store: each reads it, changes it and writes it whole,
    // one after the other. Read as another wrote, the store lost what that one
    // kept: the snapshot it had just taken, whose files were then in no list.
    exclusively: (change) =>
      withFileHeld(path, (held) => {
        hold = held;
        return change();
      }),
    // Its owner's alone to read: a store can hold what a run kept of an org.
    // Written beside it, then put in its place, the file is the one before or
    // the one after, never half of one: written in place, a process killed as
    // it wrote — a run in slices keeps where it got after each write — left a
    // store that no longer read, its sets and snapshots out of reach.
    setData: (data) => {
      // Its own to this process: two commands on one store do not write the same file beside it.
      const next = `${path}.next-${process.pid}`;
      writeFileSync(next, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
      hold?.stillHeld();
      putInPlace(next, path);
    },
  };
  const store = new ConfigStore(options.readOnly ? inMemory : inFile);
  store.initialize();
  shareCommandLineRuns(store);
  sayCommittedFile(path);
  return store;
}
