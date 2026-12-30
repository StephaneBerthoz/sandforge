import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { savedConfigFolder } from '../audit/orgInventory.fixtures.js';
import { configStoreToTell, configurationsRead } from './runConfigStore.js';
import { AUTOPILOT_RUN, LINE_RUN } from './SyncRunCreations.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-run-config-store-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A folder of saved configurations, holding the one of `id`. */
function folder(name: string, id: string): string {
  const path = join(dir, name);
  savedConfigFolder(path, [id]);
  return path;
}

describe('the folder the line of a run’s removal names for its configuration', () => {
  it('is the one the run’s file names, while it holds the configuration', async () => {
    const configStore = folder('store', 'lots');
    const configurations = configurationsRead();

    expect(await configStoreToTell({ configId: 'lots', configStore }, configurations)).toEqual({
      store: configStore,
    });
    // Deleted since: nothing left to tell, and its folder would refuse the line.
    expect(await configStoreToTell({ configId: 'other', configStore }, configurations)).toEqual({});
  });

  it('is to be added where the file names none, or one that is gone or does not read', async () => {
    const unread = vi.fn();
    const configurations = configurationsRead(unread);
    const broken = folder('broken', 'lots');
    writeFileSync(join(broken, 'configStore.json'), '[]');
    const gone = join(dir, 'gone');

    expect(await configStoreToTell({ configId: 'lots' }, configurations)).toEqual({ untold: true });
    for (const configStore of [broken, gone, gone]) {
      expect(await configStoreToTell({ configId: 'lots', configStore }, configurations)).toEqual({
        untold: true,
      });
    }
    // Each folder read once, and said once.
    expect(unread.mock.calls.map(([path]) => path)).toEqual([broken, gone]);
  });

  it.each([LINE_RUN, AUTOPILOT_RUN])(
    'is none for a run of no saved configuration: %s',
    async (configId) => {
      const configStore = folder('store', 'lots');
      expect(await configStoreToTell({ configId, configStore }, configurationsRead())).toEqual({});
    },
  );
});
