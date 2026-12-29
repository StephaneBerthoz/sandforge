import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));

import {
  changedSince,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  taken,
} from '../../test/rewindTestOrg.js';
import { undoCounts } from './undoCounts.js';

beforeEach(() => vi.clearAllMocks());
afterEach(removeTaken);

describe('undoCounts', () => {
  it('counts what an undo takes back from the rewind’s journal, and names its objects', async () => {
    const t = await taken();
    changedSince(t.org);
    const { previewId } = await previewed(t);
    const { rewindId } = resultOf(await rewound(t, previewId));

    // The rewind deleted two accounts, a contact with one of them; gave one its
    // name back; and brought one back with its two contacts, its own given back.
    const counts = await undoCounts(t.folder, t.checkpoint, rewindId);
    expect(counts).toMatchObject({ giveBack: 2, remove: 1, remade: 0, drafted: 0 });
    expect((counts?.bringBack ?? 0) + (counts?.bringBackAlong ?? 0)).toBe(3);
    expect(counts?.along).toBe(2);
    expect(counts?.objects?.removed).toEqual(['Account']);
    expect(counts?.objects?.written).toContain('Account');
  });

  it('says nothing of a rewind whose journal does not read', async () => {
    const t = await taken();

    await expect(undoCounts(t.folder, t.checkpoint, 'rw-none')).resolves.toBeUndefined();
  });
});
