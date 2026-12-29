import { beforeEach, describe, expect, it } from 'vitest';

import { ConfigProfileManager, type ConfigProfile } from './ConfigProfileManager.js';
import { ConfigStore } from '../storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';

/*
 * The anonymization templates a profile carries, and nothing else this
 * machine keeps under `anonymization:`: the checkpoint of a masking run, the
 * note of a run writing and the last run that said where it got hold record
 * Ids, and are where runs on this machine stopped. Exported, they left with
 * the profile; imported, they put back where a run had stopped long since,
 * and a resume carried it on over what was masked since.
 */

/** What a masking run on this machine kept of org-1 with tpl-1, record Ids in it. */
function maskingState(store: ConfigStore): void {
  store.set(
    'anonymization:checkpoint:org-1:tpl-1',
    { id: 'run-1', objects: [{ objectApiName: 'Contact', afterId: '003000000000200AAA' }] },
    'anonymizationCheckpoints',
  );
  store.set(
    'anonymization:writing:org-1:tpl-1:run-2',
    { runId: 'run-2' },
    'anonymizationCheckpoints',
  );
  store.set(
    'anonymization:writing-line:org-1:tpl-1:run-3',
    { runId: 'run-3' },
    'anonymizationCheckpoints',
  );
  store.set(
    'anonymization:settled:org-1:tpl-1',
    { runId: 'run-1', superseded: [] },
    'anonymizationCheckpoints',
  );
}

describe('ConfigProfileManager — the anonymization templates of a profile', () => {
  let store: ConfigStore;
  let manager: ConfigProfileManager;

  beforeEach(() => {
    store = new ConfigStore(new InMemoryConfigStoreBackend());
    store.initialize();
    manager = new ConfigProfileManager(store);
  });

  it('exports the templates alone, never where a masking run stopped', async () => {
    store.set(
      'anonymization:template:tpl-1',
      { id: 'tpl-1', name: 'Mine' },
      'anonymizationTemplates',
    );
    maskingState(store);

    const exported = await manager.exportProfile(['anonymizationTemplates']);

    expect(exported.entriesExported).toBe(1);
    const profile = JSON.parse(exported.json!) as ConfigProfile;
    expect(Object.keys(profile.data.anonymizationTemplates ?? {})).toEqual([
      'anonymization:template:tpl-1',
    ]);
    expect(exported.json).not.toContain('003000000000200AAA');
  });

  it('imports the templates of a profile, and none of where a masking run stopped that an older one carried', async () => {
    const older = new ConfigStore(new InMemoryConfigStoreBackend());
    older.initialize();
    maskingState(older);
    const profile: ConfigProfile = {
      version: '1.0.0',
      exportedAt: '2026-12-01T00:00:00.000Z',
      categories: ['anonymizationTemplates'],
      data: {
        anonymizationTemplates: {
          'anonymization:template:tpl-1': { id: 'tpl-1', name: 'Mine' },
          'anonymization:checkpoint:org-1:tpl-1': older.get('anonymization:checkpoint:org-1:tpl-1'),
          'anonymization:writing:org-1:tpl-1:run-2': { runId: 'run-2' },
          'anonymization:writing-line:org-1:tpl-1:run-3': { runId: 'run-3' },
          'anonymization:settled:org-1:tpl-1': { runId: 'run-1', superseded: [] },
        },
      },
    };

    const imported = await manager.importProfile(JSON.stringify(profile));

    expect(imported.entriesImported).toBe(1);
    expect(store.getKeysByPrefix('anonymization:')).toEqual(['anonymization:template:tpl-1']);
    expect(imported.warnings).toHaveLength(4);
  });
});
