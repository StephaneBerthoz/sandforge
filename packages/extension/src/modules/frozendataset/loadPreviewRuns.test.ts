import { describe, expect, it, vi } from 'vitest';
import type { ForgeRemovalSteps, ForgeTargetAutomation } from '@sandforge/shared';
import type { RunMute } from '../forge/AutomationMuteLease.js';
import { loadPreviewRuns } from './loadPreviewRuns.js';

const READ: ForgeTargetAutomation = {
  objectsRead: ['Account'],
  objects: [],
  bypassGrants: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 3,
};

const MUTE: RunMute = {
  automation: READ,
  muted: { state: 'planned' } as unknown as RunMute['muted'],
  lends: new Set(['skip_rules']),
};

const PURGE: ForgeRemovalSteps = {
  delete: ['Case'],
  deactivate: [],
  cancel: [],
  unlock: false,
} as unknown as ForgeRemovalSteps;

const INSERTS = (_object: string, write: string): boolean => write === 'insert';

describe('loadPreviewRuns', () => {
  it('reads nothing until it is asked, then once for all who ask', async () => {
    const read = vi.fn(async () => READ);
    const mute = vi.fn(async () => MUTE);
    const runs = loadPreviewRuns({ objects: ['Account'], writes: INSERTS, read, mute });
    expect(read).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([runs(), runs()]);
    expect(second).toBe(first);
    expect(first.read).toBe(READ);
    expect(first.mute?.lends).toEqual(new Set(['skip_rules']));
    expect(read).toHaveBeenCalledTimes(1);
    expect(mute).toHaveBeenCalledTimes(1);
  });

  it('reads the objects a reload would purge with those of the dataset, once each', async () => {
    const read = vi.fn(async (_objects: string[]) => READ);
    const purge = { ...PURGE, delete: ['Case', 'Account'] };
    const { purge: said, writes } = await loadPreviewRuns({
      objects: ['Account'],
      writes: INSERTS,
      purge: async () => purge,
      read,
    })();
    expect(read).toHaveBeenCalledWith(['Account', 'Case']);
    expect(said).toBe(purge);
    expect(writes('Case', 'delete')).toBe(true);
    expect(writes('Account', 'insert')).toBe(true);
    expect(writes('Contact', 'delete')).toBe(false);
  });

  it('plans no mute that was not asked, and says none of one that would be refused', async () => {
    const asked = { objects: ['Account'], writes: INSERTS, read: async () => READ };
    expect(await loadPreviewRuns(asked)()).not.toHaveProperty('mute');
    const refused = await loadPreviewRuns({
      ...asked,
      mute: async () => {
        throw new Error('AUTOMATION_MUTE_NOT_ALLOWED');
      },
    })();
    expect(refused).not.toHaveProperty('mute');
    expect(refused.read).toBe(READ);
  });

  it('says a read that failed is one that failed, not that nothing runs', async () => {
    const { read } = await loadPreviewRuns({
      objects: ['Account'],
      writes: INSERTS,
      read: async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      },
    })();
    expect(read).toEqual({ unread: expect.stringContaining('REQUEST_LIMIT_EXCEEDED') });
  });
});
