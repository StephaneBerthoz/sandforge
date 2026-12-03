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

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ConfigStore } from '../src/core/storage/ConfigStore.js';
import type { ConfigEntry, ConfigStoreBackend } from '../src/core/storage/ConfigStoreBackend.js';
import { shareCommandLineRuns } from './auditTrail.js';

export function fileConfigStore(path: string): ConfigStore {
  const backend: ConfigStoreBackend = {
    getData: () =>
      existsSync(path)
        ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, ConfigEntry>)
        : {},
    // Its owner's alone to read: a store can hold what a run kept of an org.
    setData: (data) =>
      writeFileSync(path, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 }),
  };
  const store = new ConfigStore(backend);
  store.initialize();
  shareCommandLineRuns(store);
  return store;
}
