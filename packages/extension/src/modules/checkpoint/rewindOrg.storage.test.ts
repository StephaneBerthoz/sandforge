import { describe, expect, it } from 'vitest';

import { countedStorageBytes } from '../forge/ForgeRunGate.js';
import { addedStorageMB } from './rewindOrg.js';

const BYTES_PER_MB = 1024 * 1024;

describe('addedStorageMB: what a rewind or an undo about to write tells the storage gates', () => {
  it('weighs what it brings back by the documented sizes, in MB', () => {
    expect(addedStorageMB([{ objectApiName: 'Account', records: 512 }])).toBeCloseTo(1, 6);
  });

  it('adds the objects it brings back together, each at its own size', () => {
    const adds = [
      { objectApiName: 'Contact', records: 300 },
      { objectApiName: 'Case', records: 40 },
    ];
    const bytes =
      countedStorageBytes('Contact', { rows: 300 }) + countedStorageBytes('Case', { rows: 40 });
    expect(addedStorageMB(adds)).toBeCloseTo(bytes / BYTES_PER_MB, 9);
  });

  it('says nothing is added when nothing comes back', () => {
    expect(addedStorageMB([])).toBe(0);
  });
});
