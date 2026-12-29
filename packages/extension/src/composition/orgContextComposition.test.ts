import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';
import { OrgSafetyTier } from '@sandforge/shared';
import {
  HAS_ORG_CONTEXT,
  HAS_TWO_ORGS_CONTEXT,
  wireHasOrgContext,
  wireStagingMarks,
  type ExecuteCommand,
  type StagingMemory,
} from './orgContextComposition';
import { OrgManager } from '../core/connection/OrgManager';
import { OrgRegistry } from '../core/connection/OrgRegistry';
import { ConfigStore } from '../core/storage/ConfigStore';
import { SecretVault } from '../core/storage/SecretVault';
import { InMemoryConfigStoreBackend } from '../test/InMemoryConfigStoreBackend';

function org(id: string, alias: string): SalesforceOrg {
  return {
    id,
    alias,
    username: `admin@${alias.toLowerCase()}.test`,
    instanceUrl: `https://${alias.toLowerCase()}.example.test`,
    orgId: id,
    orgType: 'Developer',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2026-09-01T08:00:00.000Z',
    tags: [],
  };
}

/** A vault over a map, as the editor's secret storage would keep them. */
function vault(): SecretVault {
  const secrets = new Map<string, string>();
  return new SecretVault({
    get: (key) => Promise.resolve(secrets.get(key)),
    store: (key, value) => Promise.resolve(void secrets.set(key, value)),
    delete: (key) => Promise.resolve(void secrets.delete(key)),
  });
}

/** The values a context key was set to, in order. */
function contextValues(executeCommand: Mock<ExecuteCommand>, of = HAS_ORG_CONTEXT): unknown[] {
  return executeCommand.mock.calls
    .filter(([command, key]) => command === 'setContext' && key === of)
    .map((call) => call[2]);
}

describe('the context the Connect step of Get Started completes on', () => {
  let configStore: ConfigStore;
  let orgManager: OrgManager;
  let registry: OrgRegistry;
  let executeCommand: Mock<ExecuteCommand>;

  beforeEach(() => {
    configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    orgManager = new OrgManager();
    registry = new OrgRegistry(configStore, vault(), orgManager);
    executeCommand = vi.fn<ExecuteCommand>(() => Promise.resolve(undefined));
  });

  it('is false at activation while no org is registered', () => {
    registry.loadAll();
    wireHasOrgContext(orgManager, executeCommand);

    expect(contextValues(executeCommand)).toEqual([false]);
  });

  it('is true at activation when the registry loads an org stored earlier', async () => {
    await registry.saveOrg(org('org-1', 'Dev'));
    const reloaded = new OrgManager();
    new OrgRegistry(configStore, vault(), reloaded).loadAll();

    wireHasOrgContext(reloaded, executeCommand);

    expect(contextValues(executeCommand)).toEqual([true]);
  });

  it('turns true once an org is registered, and false when the last one is removed', async () => {
    wireHasOrgContext(orgManager, executeCommand);

    await registry.saveOrg(org('org-1', 'Dev'));
    await registry.saveOrg(org('org-2', 'Uat'));
    await registry.removeOrg('org-1');
    expect(contextValues(executeCommand)).toEqual([false, true]);

    await registry.removeOrg('org-2');
    expect(contextValues(executeCommand)).toEqual([false, true, false]);
  });

  it('sets nothing for a change that leaves an org registered', async () => {
    await registry.saveOrg(org('org-1', 'Dev'));
    wireHasOrgContext(orgManager, executeCommand);

    orgManager.updateStatus('org-1', 'expired');
    registry.updateOrgMetadata({ ...org('org-1', 'Dev'), alias: 'Renamed' });

    expect(contextValues(executeCommand)).toEqual([true]);
  });

  it('stops following the registry once disposed', async () => {
    const wiring = wireHasOrgContext(orgManager, executeCommand);
    wiring.dispose();

    await registry.saveOrg(org('org-1', 'Dev'));

    expect(contextValues(executeCommand)).toEqual([false]);
  });

  it('keeps a context the editor failed to set from reaching the host as a rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      wireHasOrgContext(orgManager, () => Promise.reject(new Error('no editor')));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('the context the Forge step of Get Started shows on', () => {
  let configStore: ConfigStore;
  let orgManager: OrgManager;
  let registry: OrgRegistry;
  let executeCommand: Mock<ExecuteCommand>;

  beforeEach(() => {
    configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    orgManager = new OrgManager();
    registry = new OrgRegistry(configStore, vault(), orgManager);
    executeCommand = vi.fn<ExecuteCommand>(() => Promise.resolve(undefined));
  });

  it('is false at activation with one org, which Forge has nothing to copy into', async () => {
    await registry.saveOrg(org('org-1', 'Dev'));
    wireHasOrgContext(orgManager, executeCommand);

    expect(contextValues(executeCommand, HAS_TWO_ORGS_CONTEXT)).toEqual([false]);
  });

  it('turns true with a second org registered, and false when one of the two goes', async () => {
    wireHasOrgContext(orgManager, executeCommand);

    await registry.saveOrg(org('org-1', 'Dev'));
    expect(contextValues(executeCommand, HAS_TWO_ORGS_CONTEXT)).toEqual([false]);
    await registry.saveOrg(org('org-2', 'Uat'));
    await registry.saveOrg(org('org-3', 'Qa'));
    expect(contextValues(executeCommand, HAS_TWO_ORGS_CONTEXT)).toEqual([false, true]);

    await registry.removeOrg('org-3');
    await registry.removeOrg('org-2');
    expect(contextValues(executeCommand, HAS_TWO_ORGS_CONTEXT)).toEqual([false, true, false]);
  });

  it('stops following the registry once disposed', async () => {
    wireHasOrgContext(orgManager, executeCommand).dispose();

    await registry.saveOrg(org('org-1', 'Dev'));
    await registry.saveOrg(org('org-2', 'Uat'));

    expect(contextValues(executeCommand, HAS_TWO_ORGS_CONTEXT)).toEqual([false]);
  });
});

describe('the sandboxes marked Staging, kept for the command line', () => {
  const sandbox = (staging: boolean): SalesforceOrg => ({
    ...org('org-1', 'Uat'),
    orgType: 'Sandbox',
    staging,
  });
  let orgManager: OrgManager;
  let registry: OrgRegistry;
  let kept: Array<[string, boolean]>;
  const keep = (organizationId: string, staging: boolean): Promise<void> => {
    kept.push([organizationId, staging]);
    return Promise.resolve();
  };
  const refused = (): Promise<void> => Promise.reject(new Error('EACCES'));
  /** What the editor's profile remembers from one window to the next. */
  let memory: StagingMemory;
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    orgManager = new OrgManager();
    registry = new OrgRegistry(configStore, vault(), orgManager);
    kept = [];
    const values = new Map<string, unknown>();
    memory = {
      get: (key) => values.get(key),
      update: (key, value) => Promise.resolve(void values.set(key, value)),
    };
  });

  it('keeps each mark set, as the window opens and while it is open, and one taken off', async () => {
    await registry.saveOrg(sandbox(true));
    const wired = wireStagingMarks(orgManager, keep, memory);
    await vi.waitFor(() => expect(kept).toEqual([['org-1', true]]));

    registry.updateOrgMetadata({ ...sandbox(true), alias: 'Renamed' });
    registry.updateOrgMetadata(sandbox(false));
    await vi.waitFor(() =>
      expect(kept).toEqual([
        ['org-1', true],
        ['org-1', false],
      ]),
    );
    wired.dispose();
    registry.updateOrgMetadata(sandbox(true));
    await settled();
    expect(kept).toHaveLength(2);
  });

  it('says nothing of a sandbox it never read marked: another profile of the editor may have marked it', async () => {
    await registry.saveOrg(sandbox(false));
    wireStagingMarks(orgManager, keep, memory);
    await settled();

    expect(kept).toEqual([]);
  });

  it('says a mark taken off that could not be kept again as the next window opens, then no more', async () => {
    await registry.saveOrg(sandbox(true));
    const first = wireStagingMarks(
      orgManager,
      (_, on) => (on ? Promise.resolve() : refused()),
      memory,
    );
    await settled();
    registry.updateOrgMetadata(sandbox(false));
    await settled();
    first.dispose();

    wireStagingMarks(orgManager, keep, memory).dispose();
    await settled();
    expect(kept).toEqual([['org-1', false]]);

    wireStagingMarks(orgManager, keep, memory);
    await settled();
    expect(kept).toHaveLength(1);
  });

  it('says a mark that could not be kept again at the next change of the orgs', async () => {
    await registry.saveOrg(sandbox(true));
    const failsOnce = vi.fn(keep).mockImplementationOnce(refused);
    wireStagingMarks(orgManager, failsOnce, memory);
    await settled();
    expect(kept).toEqual([]);

    registry.updateOrgMetadata({ ...sandbox(true), alias: 'Renamed' });
    await settled();
    registry.updateOrgMetadata(sandbox(true));
    await settled();

    expect(kept).toEqual([['org-1', true]]);
  });

  it('goes on after a mark that could not be kept', async () => {
    await registry.saveOrg(sandbox(true));
    const failed = vi.fn(refused);
    wireStagingMarks(orgManager, failed, memory);
    registry.updateOrgMetadata(sandbox(false));

    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(2));
  });
});
