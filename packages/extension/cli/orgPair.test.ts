import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn() }));

import { loadOrgPair } from './orgPair.js';
import { loadOrg, type SfOrg } from './sfSession.js';

const orgOf = (alias: string): SfOrg => ({
  alias,
  username: `${alias}@example.com`,
  instanceUrl: `https://${alias}.my.salesforce.com`,
  accessToken: 'live-session-token',
});

/** Each load as it is under way: settled by the test, in the order it chooses. */
let loads: Map<string, { load: () => void; fail: (err: Error) => void }>;

beforeEach(() => {
  loads = new Map();
  vi.mocked(loadOrg)
    .mockReset()
    .mockImplementation(
      (alias) =>
        new Promise((resolve, reject) => {
          loads.set(alias, { load: () => resolve(orgOf(alias)), fail: reject });
        }),
    );
});

describe('the two orgs of a run', () => {
  it('are loaded at once, and given in their order whichever answers first', async () => {
    const pair = loadOrgPair('src', 'tgt');
    expect(vi.mocked(loadOrg).mock.calls).toEqual([['src'], ['tgt']]);

    loads.get('tgt')?.load();
    loads.get('src')?.load();

    expect(await pair).toEqual([orgOf('src'), orgOf('tgt')]);
  });

  it("says the source's failure, though the target failed before it", async () => {
    const pair = loadOrgPair('src', 'tgt');

    loads.get('tgt')?.fail(new Error('sf does not know tgt'));
    await Promise.resolve();
    loads.get('src')?.fail(new Error('sf does not know src'));

    await expect(pair).rejects.toThrow('sf does not know src');
  });

  it("says the source's failure without waiting for the target, and the target's once the source is loaded", async () => {
    const stopped = loadOrgPair('src', 'tgt');
    loads.get('src')?.fail(new Error('sf does not know src'));
    await expect(stopped).rejects.toThrow('sf does not know src');

    const pair = loadOrgPair('src', 'tgt');
    loads.get('src')?.load();
    loads.get('tgt')?.fail(new Error('sf does not know tgt'));
    await expect(pair).rejects.toThrow('sf does not know tgt');
  });

  it('are loaded one after the other under one alias, whose session two sf would renew together', async () => {
    const pair = loadOrgPair('dev', 'dev');
    expect(loadOrg).toHaveBeenCalledTimes(1);

    loads.get('dev')?.load();
    await vi.waitFor(() => expect(loadOrg).toHaveBeenCalledTimes(2));
    loads.get('dev')?.load();

    expect(await pair).toEqual([orgOf('dev'), orgOf('dev')]);
  });
});
