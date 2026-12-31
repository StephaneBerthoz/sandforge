import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigStore } from '../core/storage/ConfigStore.js';
import { MaskingCheckpointStore } from '../modules/dataops/MaskingCheckpointStore.js';
import { InMemoryConfigStoreBackend } from './InMemoryConfigStoreBackend.js';
import { openMasking, stoppedMasking } from './openMasking.js';

describe('the masking in slices a test leaves open', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-open-masking-'));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('is kept as one the store reads back, and names no record to mask again yet', async () => {
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();

    const { set, listed } = openMasking(config, folder, {
      orgId: 'DEV',
      objectApiName: 'Account',
      field: 'Name',
      lastId: '001000000000009AAA',
      lastActivityAt: '2026-01-01T00:00:00.000Z',
    });

    expect(set()).toMatchObject({ setId: 'set-1', kind: 'masking', state: 'open', orgId: 'DEV' });
    expect(await listed()).toEqual([]);
  });
});

describe('the masking of whole objects a test leaves stopped', () => {
  it('is kept with the listing of its snapshot', () => {
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();

    const snapshot = stoppedMasking(config, {
      orgId: 'DEV',
      id: 'mask-1',
      takenAt: '2026-01-01T00:00:00.000Z',
    });

    expect(snapshot).toBe('mask-1-snapshot');
    expect(config.get(`backup:${snapshot}`)).toMatchObject({ orgId: 'DEV', totalRecords: 21 });
    expect(new MaskingCheckpointStore(config).templatesOf('DEV')).toEqual(['tpl-gdpr-standard']);
  });
});
