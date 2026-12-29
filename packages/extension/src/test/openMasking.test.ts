import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigStore } from '../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from './InMemoryConfigStoreBackend.js';
import { openMasking } from './openMasking.js';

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
