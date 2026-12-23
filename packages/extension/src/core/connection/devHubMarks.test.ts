import { describe, expect, it, vi } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';
import { OrgSafetyTier } from '@sandforge/shared';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend';
import { ConfigStore } from '../storage/ConfigStore';
import type { SecretVault } from '../storage/SecretVault';
import { OrgManager } from './OrgManager';
import { OrgRegistry } from './OrgRegistry';
import type { CliOrgOnFile } from './sfCliOrgs';
import { markDevHubs } from './devHubMarks';

const org = (id: string, username: string): SalesforceOrg => ({
  id,
  alias: username,
  username,
  instanceUrl: 'https://example-dev-ed.develop.my.salesforce.com',
  orgId: id,
  orgType: 'Developer',
  authMethod: 'sfdx_import',
  safetyTier: OrgSafetyTier.LOW,
  appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
  metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
  status: 'connected',
  lastConnected: '2026-12-01T00:00:00Z',
  tags: [],
});

const onFile = (orgId: string, username: string, devHub?: true): CliOrgOnFile => ({
  orgId,
  username,
  host: 'example-dev-ed.develop.my.salesforce.com',
  presumed: 'developer',
  ...(devHub ? { devHub } : {}),
  writtenAt: 0,
});

/** The registered orgs `orgs`, kept as the extension keeps them, with every change told. */
function registered(orgs: readonly SalesforceOrg[]) {
  const orgManager = new OrgManager();
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  const orgRegistry = new OrgRegistry(configStore, {} as SecretVault, orgManager);
  for (const each of orgs) orgRegistry.updateOrgMetadata(each);
  const changed = vi.fn();
  orgManager.onOrgChange((event) => changed(event.orgId));
  return { orgManager, orgRegistry, changed };
}

describe('markDevHubs', () => {
  it('marks an org registered before its Dev Hub was read, and no other, telling the views', async () => {
    const hub = org('00D000000000001AAA', 'hub@acme.test');
    const dev = org('00D000000000002AAA', 'dev@acme.test');
    const { orgManager, orgRegistry, changed } = registered([hub, dev]);

    await markDevHubs({
      orgManager,
      orgRegistry,
      listCliOrgs: async () => [
        onFile('00D000000000001AAA', 'hub@acme.test', true),
        onFile('00D000000000002AAA', 'dev@acme.test'),
      ],
    });

    expect(orgManager.getOrg(hub.id)?.devHub).toBe(true);
    expect(orgManager.getOrg(dev.id)?.devHub).toBeUndefined();
    expect(changed.mock.calls).toEqual([[hub.id]]);
  });

  it('writes nothing for an org marked already, nor when the CLI holds no file', async () => {
    const hub = { ...org('00D000000000001AAA', 'hub@acme.test'), devHub: true as const };
    const dev = org('00D000000000002AAA', 'dev@acme.test');
    const { orgManager, orgRegistry, changed } = registered([hub, dev]);

    await markDevHubs({
      orgManager,
      orgRegistry,
      listCliOrgs: async () => [onFile('00D000000000001AAA', 'hub@acme.test', true)],
    });
    await markDevHubs({ orgManager, orgRegistry, listCliOrgs: async () => [] });

    expect(changed).not.toHaveBeenCalled();
  });

  it('keeps what an org became while the files were read', async () => {
    const hub = org('00D000000000001AAA', 'hub@acme.test');
    const { orgManager, orgRegistry } = registered([hub]);

    await markDevHubs({
      orgManager,
      orgRegistry,
      listCliOrgs: async () => {
        orgRegistry.updateOrgMetadata({ ...hub, alias: 'renamed' });
        return [onFile('00D000000000001AAA', 'hub@acme.test', true)];
      },
    });

    expect(orgManager.getOrg(hub.id)).toMatchObject({ alias: 'renamed', devHub: true });
  });
});
