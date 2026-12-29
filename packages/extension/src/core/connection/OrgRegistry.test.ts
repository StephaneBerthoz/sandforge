import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SalesforceOrg, ConnectionConfig } from '@sandforge/shared';
import { DEVELOPMENT_ORG_COLOR, OrgSafetyTier, PRODUCTION_ORG_COLOR } from '@sandforge/shared';
import { OrgRegistry, healStoredOrg } from './OrgRegistry';
import { OrgManager } from './OrgManager';
import { ConfigStore } from '../storage/ConfigStore';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend';
import { SecretVault } from '../storage/SecretVault';
import type { SecretStorageAdapter } from '../storage/SecretVault';

function createMockSecretStorage(): SecretStorageAdapter {
  const store = new Map<string, string>();
  return {
    get: vi.fn((key: string) => Promise.resolve(store.get(key))),
    store: vi.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    }),
    delete: vi.fn((key: string) => {
      store.delete(key);
      return Promise.resolve();
    }),
  };
}

function createTestOrg(id: string): SalesforceOrg {
  return {
    id,
    alias: `org-${id}`,
    username: `user@${id}.test`,
    instanceUrl: `https://${id}.salesforce.com`,
    orgId: `00D${id}`,
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#00ff00', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer' },
    status: 'connected',
    lastConnected: new Date().toISOString(),
    tags: [],
  };
}

describe('OrgRegistry', () => {
  let configStore: ConfigStore;
  let secretVault: SecretVault;
  let orgManager: OrgManager;
  let registry: OrgRegistry;
  let backend: InMemoryConfigStoreBackend;

  beforeEach(() => {
    backend = new InMemoryConfigStoreBackend();
    configStore = new ConfigStore(backend);
    configStore.initialize();
    secretVault = new SecretVault(createMockSecretStorage());
    orgManager = new OrgManager();
    registry = new OrgRegistry(configStore, secretVault, orgManager);
  });

  describe('saveOrg', () => {
    it('should persist org metadata and add to OrgManager', async () => {
      const org = createTestOrg('001');

      await registry.saveOrg(org);

      expect(orgManager.getOrg('001')).toEqual(org);
      expect(configStore.get(`org.001`)).toEqual(org);
    });

    it('should persist credentials in SecretVault when provided', async () => {
      const org = createTestOrg('002');
      const creds: ConnectionConfig = {
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'token123',
        refreshToken: 'refresh123',
      };

      await registry.saveOrg(org, creds);

      const stored = await registry.getCredentials('002');
      expect(stored).toEqual(creds);
    });

    it('drops the production red of an org saved again as a development org, and keeps it on one saved again as production', async () => {
      const production: SalesforceOrg = {
        ...createTestOrg('004'),
        orgType: 'Production',
        safetyTier: OrgSafetyTier.CRITICAL,
        appearance: { color: PRODUCTION_ORG_COLOR, icon: 'cloud', position: 0 },
        metadata: { apiVersion: '62.0', edition: '' },
      };
      await registry.saveOrg(production);
      await registry.saveOrg({
        ...production,
        appearance: { ...production.appearance, color: '#4a9eff' },
      });
      expect(orgManager.getOrg('004')?.appearance.color).toBe(PRODUCTION_ORG_COLOR);

      await registry.saveOrg({
        ...production,
        orgType: 'Developer',
        safetyTier: OrgSafetyTier.LOW,
        appearance: { ...production.appearance, color: DEVELOPMENT_ORG_COLOR },
        metadata: { ...production.metadata, edition: 'Developer Edition' },
      });

      expect(orgManager.getOrg('004')?.appearance.color).toBe(DEVELOPMENT_ORG_COLOR);
      expect(configStore.get<SalesforceOrg>('org.004')?.appearance.color).toBe(
        DEVELOPMENT_ORG_COLOR,
      );
    });

    it('keeps the alias, colour, icon and tags the user edited when the same org is saved again', async () => {
      const org = createTestOrg('003');
      await registry.saveOrg(org);
      registry.updateOrgMetadata({
        ...org,
        alias: 'Mine',
        appearance: { color: '#123456', icon: 'star', position: 0 },
        tags: ['qa'],
      });

      // What a CLI re-import or a reconnect builds: defaults for everything
      // the user can edit, current values for everything Salesforce owns.
      const reimported: SalesforceOrg = {
        ...createTestOrg('003'),
        instanceUrl: 'https://moved.my.salesforce.com',
        status: 'expired',
        orgType: 'Production',
        safetyTier: OrgSafetyTier.CRITICAL,
        metadata: { apiVersion: '62.0', edition: 'Enterprise' },
        appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
      };
      await registry.saveOrg(reimported, {
        loginUrl: 'https://moved.my.salesforce.com',
        accessToken: 'fresh',
      });

      for (const saved of [orgManager.getOrg('003'), configStore.get<SalesforceOrg>('org.003')]) {
        expect(saved?.alias).toBe('Mine');
        expect(saved?.appearance.color).toBe('#123456');
        expect(saved?.appearance.icon).toBe('star');
        expect(saved?.tags).toEqual(['qa']);
        expect(saved?.instanceUrl).toBe('https://moved.my.salesforce.com');
        expect(saved?.status).toBe('expired');
        expect(saved?.orgType).toBe('Production');
        expect(saved?.safetyTier).toBe(OrgSafetyTier.CRITICAL);
        expect(saved?.metadata.edition).toBe('Enterprise');
      }
      expect((await registry.getCredentials('003'))?.accessToken).toBe('fresh');
    });

    it('keeps the Staging mark the user gave a sandbox when the same org is imported or reconnected again', async () => {
      const org = createTestOrg('005');
      await registry.saveOrg(org);
      registry.updateOrgMetadata({ ...org, staging: true });

      // A re-import knows nothing of the mark.
      await registry.saveOrg({ ...createTestOrg('005'), status: 'expired' });

      for (const saved of [orgManager.getOrg('005'), configStore.get<SalesforceOrg>('org.005')]) {
        expect(saved?.staging).toBe(true);
        expect(saved?.status).toBe('expired');
      }
      const reloaded = new OrgManager();
      new OrgRegistry(configStore, secretVault, reloaded).loadAll();
      expect(reloaded.getOrg('005')?.staging).toBe(true);
    });

    it('keeps the Dev Hub mark of an org signed in to again by a way that reads no file of the CLI', async () => {
      await registry.saveOrg({ ...createTestOrg('008'), orgType: 'Developer', devHub: true });

      await registry.saveOrg({ ...createTestOrg('008'), orgType: 'Developer' });

      for (const saved of [orgManager.getOrg('008'), configStore.get<SalesforceOrg>('org.008')]) {
        expect(saved?.devHub).toBe(true);
      }
    });

    it('keeps the kind read of a sandbox when the same org is imported or reconnected again', async () => {
      // An import builds the org afresh, without its kind: the badge went back
      // to SANDBOX until the kind was read again, or for good when it was not.
      const org = createTestOrg('006');
      await registry.saveOrg(org);
      registry.updateOrgMetadata({ ...org, sandboxType: 'Full', sandboxTypeFrom: 'license' });

      await registry.saveOrg(createTestOrg('006'));

      for (const saved of [orgManager.getOrg('006'), configStore.get<SalesforceOrg>('org.006')]) {
        expect(saved).toMatchObject({ sandboxType: 'Full', sandboxTypeFrom: 'license' });
      }
    });

    it('takes the kind the incoming org gives, and drops one stored of an org no longer a sandbox', async () => {
      const org = createTestOrg('007');
      registry.updateOrgMetadata({ ...org, sandboxType: 'Full', sandboxTypeFrom: 'storage' });

      await registry.saveOrg({ ...org, sandboxType: 'Developer', sandboxTypeFrom: 'license' });
      expect(orgManager.getOrg('007')).toMatchObject({
        sandboxType: 'Developer',
        sandboxTypeFrom: 'license',
      });

      await registry.saveOrg({ ...org, orgType: 'Scratch' });
      expect(orgManager.getOrg('007')?.sandboxType).toBeUndefined();
      expect(orgManager.getOrg('007')?.sandboxTypeFrom).toBeUndefined();
    });

    it('takes the colour and tags from the incoming org when the stored entry has none', async () => {
      // Entries written by older builds carry neither `appearance` nor `tags`,
      // and nothing validates the shape on the way out of storage.
      const legacy: Record<string, unknown> = { ...createTestOrg('004'), alias: 'Older' };
      delete legacy.appearance;
      delete legacy.tags;
      configStore.set('org.004', legacy, 'orgs');

      const incoming = createTestOrg('004');
      await registry.saveOrg(incoming);

      for (const saved of [orgManager.getOrg('004'), configStore.get<SalesforceOrg>('org.004')]) {
        expect(saved?.alias).toBe('Older');
        expect(saved?.appearance).toEqual(incoming.appearance);
        expect(saved?.tags).toEqual([]);
      }
    });
  });

  describe('loadAll', () => {
    it('should populate OrgManager from ConfigStore', async () => {
      const org1 = createTestOrg('010');
      const org2 = createTestOrg('020');
      await registry.saveOrg(org1);
      await registry.saveOrg(org2);

      const freshOrgManager = new OrgManager();
      const freshRegistry = new OrgRegistry(configStore, secretVault, freshOrgManager);
      freshRegistry.loadAll();

      expect(freshOrgManager.getAllOrgs()).toHaveLength(2);
      expect(freshOrgManager.getOrg('010')).toEqual(org1);
      expect(freshOrgManager.getOrg('020')).toEqual(org2);
    });

    it('keeps the status an org was given since: every panel opened loads the orgs again', async () => {
      await registry.saveOrg(createTestOrg('A'));
      await registry.saveOrg({ ...createTestOrg('B'), status: 'expired' });
      orgManager.updateStatus('A', 'expired');
      orgManager.updateStatus('B', 'connected');

      registry.loadAll();

      expect(orgManager.getOrg('A')?.status).toBe('expired');
      expect(orgManager.getOrg('B')?.status).toBe('connected');
    });

    it('shows as it is stored an org a call only did not reach', async () => {
      await registry.saveOrg(createTestOrg('A'));
      orgManager.updateStatus('A', 'error');

      registry.loadAll();

      expect(orgManager.getOrg('A')?.status).toBe('connected');
    });

    it('should prune a legacy duplicate entry that shares the same Salesforce orgId', async () => {
      // Canonical entry: key, id and orgId all aligned (current scheme).
      const canonical = { ...createTestOrg('00D999'), orgId: '00D999' };
      await registry.saveOrg(canonical, {
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'fresh-token',
      });

      // Ghost entry from an older build: stored under a different key/id but
      // pointing at the SAME Salesforce org — with its own stale credentials.
      const ghost = {
        ...createTestOrg('legacy-uuid-1'),
        orgId: '00D999',
        alias: 'org-00D999 (old)',
      };
      configStore.set('org.legacy-uuid-1', ghost, 'orgs');
      await secretVault.storeObject('org-cred.legacy-uuid-1', {
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'stale-token',
      });

      const freshOrgManager = new OrgManager();
      const freshRegistry = new OrgRegistry(configStore, secretVault, freshOrgManager);
      freshRegistry.loadAll();

      // One entry survives: the canonical one.
      expect(freshOrgManager.getAllOrgs()).toHaveLength(1);
      expect(freshOrgManager.getOrg('00D999')?.alias).toBe('org-00D999');
      // Ghost purged from ConfigStore and SecretVault.
      expect(configStore.get('org.legacy-uuid-1')).toBeUndefined();
      const ghostCreds = await secretVault.getObject('org-cred.legacy-uuid-1');
      expect(ghostCreds).toBeUndefined();
      // Canonical credentials untouched.
      const creds = await freshRegistry.getCredentials('00D999');
      expect(creds?.accessToken).toBe('fresh-token');
    });

    it('should keep the canonical entry even when the ghost is written after it', async () => {
      // Ghost written FIRST, canonical second — the orgId-keyed entry must win
      // regardless of iteration order.
      const ghost = { ...createTestOrg('legacy-uuid-2'), orgId: '00D888' };
      configStore.set('org.legacy-uuid-2', ghost, 'orgs');
      const canonical = { ...createTestOrg('00D888'), orgId: '00D888' };
      configStore.set('org.00D888', canonical, 'orgs');

      const freshOrgManager = new OrgManager();
      new OrgRegistry(configStore, secretVault, freshOrgManager).loadAll();

      expect(freshOrgManager.getAllOrgs()).toHaveLength(1);
      expect(freshOrgManager.getOrg('00D888')).toBeDefined();
      expect(configStore.get('org.legacy-uuid-2')).toBeUndefined();
    });
  });

  describe('removeOrg', () => {
    it('should remove from ConfigStore, SecretVault, and OrgManager', async () => {
      const org = createTestOrg('030');
      const creds: ConnectionConfig = {
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'tok',
      };
      await registry.saveOrg(org, creds);

      await registry.removeOrg('030');

      expect(orgManager.getOrg('030')).toBeUndefined();
      expect(configStore.get('org.030')).toBeUndefined();
      const storedCreds = await registry.getCredentials('030');
      expect(storedCreds).toBeUndefined();
    });

    it('keeps the org whole when its credentials cannot be deleted, to be removed again', async () => {
      const storage = createMockSecretStorage();
      const locked = new OrgRegistry(configStore, new SecretVault(storage), orgManager);
      await locked.saveOrg(createTestOrg('031'), {
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'tok',
      });
      vi.mocked(storage.delete).mockRejectedValueOnce(new Error('The keyring is locked.'));

      await expect(locked.removeOrg('031')).rejects.toThrow('The keyring is locked.');

      // Off the list on disk alone, it was gone at the next start, its token
      // left in the keyring with nothing to delete it by.
      expect(configStore.get('org.031')).toBeDefined();
      expect(orgManager.getOrg('031')).toBeDefined();

      await locked.removeOrg('031');
      expect(configStore.get('org.031')).toBeUndefined();
      expect(orgManager.getOrg('031')).toBeUndefined();
    });
  });

  describe('updateOrgMetadata', () => {
    it('should update metadata without touching credentials', async () => {
      const org = createTestOrg('040');
      const creds: ConnectionConfig = {
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'secret',
      };
      await registry.saveOrg(org, creds);

      const updated = { ...org, alias: 'renamed-org' };
      registry.updateOrgMetadata(updated);

      expect(orgManager.getOrg('040')?.alias).toBe('renamed-org');
      const storedCreds = await registry.getCredentials('040');
      expect(storedCreds?.accessToken).toBe('secret');
    });
  });

  describe('getCredentials', () => {
    it('should return undefined for unknown orgId', async () => {
      const result = await registry.getCredentials('nonexistent');
      expect(result).toBeUndefined();
    });

    // The startup sweep validates orgs one after the other and every
    // org's check begins with this read. A keyring that never answers used to
    // park the sweep on org 1 forever.
    it('should reject on a secret-storage read that never settles instead of hanging', async () => {
      // Captured before the fake clock is installed — the guard below has to
      // fire in real time even while the mocked one is frozen.
      const realSetTimeout = globalThis.setTimeout;
      const neverSettles: SecretStorageAdapter = {
        get: vi.fn(() => new Promise<string | undefined>(() => undefined)),
        store: vi.fn(() => Promise.resolve()),
        delete: vi.fn(() => Promise.resolve()),
      };
      const stalled = new OrgRegistry(configStore, new SecretVault(neverSettles), orgManager);

      vi.useFakeTimers();
      try {
        const settled = stalled
          .getCredentials('001')
          .then(() => 'resolved' as const)
          .catch((err: unknown) => err);
        // Without the deadline `settled` never settles; racing a real-time
        // guard turns that into a failed assertion rather than a hung suite.
        const guard = new Promise<'hung'>((resolve) => {
          realSetTimeout(() => resolve('hung'), 500);
        });

        await vi.advanceTimersByTimeAsync(10_000);
        const outcome = await Promise.race([settled, guard]);

        expect(outcome).toBeInstanceOf(Error);
        const message = (outcome as Error).message;
        expect(message).toMatch(/Secret storage did not answer/);
        // startupValidation classifies on this exact pattern: a stuck keyring
        // must land on 'error', never on 'expired' ("re-authenticate" would be
        // the wrong advice — the token was never even read).
        expect(/^ORG_AUTH_EXPIRED:|No credentials/.test(message)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should leave no armed timer once the vault answers', async () => {
      const org = createTestOrg('050');
      await registry.saveOrg(org, {
        loginUrl: 'https://login.salesforce.com',
        accessToken: 'tok',
      });

      vi.useFakeTimers();
      try {
        const creds = await registry.getCredentials('050');

        expect(creds?.accessToken).toBe('tok');
        // Guards the deadline's own failure mode: a missing clearTimeout would
        // arm a 10 s timer on every credential read.
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('an org stored by an older build', () => {
  it('gains the fields its type promises', () => {
    // `getByCategory` parses JSON with no shape check, and entries written
    // before `tags` and `appearance` existed are missing them. One such entry
    // reached the webview with `tags: undefined` and crashed the Organizations
    // page — the first page most people open — into its error boundary.
    const stored = {
      id: 'org-1',
      alias: 'Legacy',
      username: 'a@b.com',
      orgType: 'Sandbox',
    } as unknown as SalesforceOrg;

    const healed = healStoredOrg(stored);

    expect(healed.tags).toEqual([]);
    expect(healed.appearance).toEqual({ color: '#4a9eff', icon: 'cloud', position: 0 });
    expect(healed.alias).toBe('Legacy');
  });

  it('leaves an entry that already has them alone', () => {
    const stored = {
      id: 'org-1',
      tags: ['UAT'],
      appearance: { color: '#fff', icon: 'star', position: 3 },
    } as unknown as SalesforceOrg;

    expect(healStoredOrg(stored)).toMatchObject({
      tags: ['UAT'],
      appearance: { color: '#fff', icon: 'star', position: 3 },
    });
  });

  it('refuses a tags field that is not a list', () => {
    const stored = { id: 'org-1', tags: 'UAT' } as unknown as SalesforceOrg;
    expect(healStoredOrg(stored).tags).toEqual([]);
  });
});

describe('a Developer Edition org an earlier build registered as a production org', () => {
  const legacy = (color: string, edition = 'Developer Edition'): SalesforceOrg => ({
    ...createTestOrg('de'),
    orgType: 'Production',
    safetyTier: OrgSafetyTier.CRITICAL,
    appearance: { color, icon: 'cloud', position: 2 },
    metadata: { apiVersion: '66.0', edition },
  });

  it('is read as the Developer org it is, low, its production red given up', () => {
    expect(healStoredOrg(legacy('#e74c3c'))).toMatchObject({
      orgType: 'Developer',
      safetyTier: OrgSafetyTier.LOW,
      appearance: { color: '#4a9eff', icon: 'cloud', position: 2 },
    });
  });

  it('keeps a colour the user picked', () => {
    expect(healStoredOrg(legacy('#22aa66')).appearance.color).toBe('#22aa66');
  });

  it('is what the registry loads, so every guard and badge reads it as one', () => {
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    configStore.set('org.de', legacy('#e74c3c'), 'orgs');
    const orgManager = new OrgManager();
    new OrgRegistry(configStore, new SecretVault(createMockSecretStorage()), orgManager).loadAll();

    expect(orgManager.getOrg('de')?.orgType).toBe('Developer');
  });

  it('leaves a real production org, and one whose edition was never read, a production org', () => {
    expect(healStoredOrg(legacy('#e74c3c', 'Enterprise Edition'))).toMatchObject({
      orgType: 'Production',
      safetyTier: OrgSafetyTier.CRITICAL,
      appearance: { color: '#e74c3c' },
    });
    expect(healStoredOrg(legacy('#e74c3c', '')).orgType).toBe('Production');
  });
});
