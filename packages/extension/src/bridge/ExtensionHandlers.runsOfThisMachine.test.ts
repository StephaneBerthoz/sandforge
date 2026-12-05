import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExtensionHandlers } from './ExtensionHandlers';
import type { CommandExecutor, ExtensionHandlersDeps } from './ExtensionHandlers';
import { MessageBroker } from './MessageBroker';
import { WebviewStateSync } from './WebviewStateSync';
import { OrgManager } from '../core/connection/OrgManager';
import { OrgRegistry } from '../core/connection/OrgRegistry';
import { ConfigStore } from '../core/storage/ConfigStore';
import { InMemoryConfigStoreBackend } from '../test/InMemoryConfigStoreBackend';
import { SecretVault } from '../core/storage/SecretVault';
import { AuthProvider } from '../core/connection/AuthProvider';
import type { SfdxBridge } from '../core/connection/SfdxBridge';
import { appendDiskAuditEntry } from '../modules/audit/diskAuditTrail';
import { emptyCounts, recordWriteRun } from '../modules/audit/auditTrail';
import {
  HAS_FILLED_CONTEXT,
  HAS_RUN_OUTSIDE_EDITOR_CONTEXT,
} from '../modules/audit/hasFilledContext';
import { HAS_CHECKPOINT_CONTEXT } from '../modules/checkpoint/hasCheckpointContext';

/*
 * What the window reads of this machine's audit trail beside Reports: the
 * side bar's Activity line and the walkthrough's steps a run completes; and
 * of its checkpoints, the walkthrough's Checkpoint step.
 */

const ORG = '00D000000000001AAA';

describe('ExtensionHandlers — the runs of this machine', () => {
  let handlers: ExtensionHandlers;
  let broker: MessageBroker;
  let configStore: ConfigStore;
  let executeCommand: Mock<CommandExecutor>;
  let journal: string;
  let orgManager: OrgManager;
  const before = process.env['SANDFORGE_JOURNAL_DIR'];

  beforeEach(() => {
    journal = mkdtempSync(join(tmpdir(), 'sandforge-handlers-'));
    process.env['SANDFORGE_JOURNAL_DIR'] = journal;
    broker = new MessageBroker();
    orgManager = new OrgManager();
    configStore = new ConfigStore(new InMemoryConfigStoreBackend());
    configStore.initialize();
    const secretVault = new SecretVault({
      get: () => Promise.resolve(undefined),
      store: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    });
    executeCommand = vi.fn<CommandExecutor>().mockResolvedValue(undefined);
    const deps: ExtensionHandlersDeps = {
      log: () => {},
      broker,
      stateSync: new WebviewStateSync(broker),
      orgManager,
      orgRegistry: new OrgRegistry(configStore, secretVault, orgManager),
      configStore,
      secretVault,
      authProvider: new AuthProvider(),
      sfdxBridge: { isCliAvailable: vi.fn() } as unknown as SfdxBridge,
      executeCommand,
    };
    handlers = new ExtensionHandlers(deps);
  });

  afterEach(() => {
    if (before === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
    else process.env['SANDFORGE_JOURNAL_DIR'] = before;
    rmSync(journal, { recursive: true, force: true });
  });

  it('names the last run that wrote to an org, a command line’s included', () => {
    appendDiskAuditEntry(
      join(journal, 'audit'),
      {
        id: 'from-terminal',
        action: 'sync_execute',
        module: 'sync',
        orgId: ORG,
        outcome: 'partial',
        details: {},
        timestamp: new Date().toISOString(),
      },
      'cli',
    );

    expect(handlers.lastRunOf(ORG)).toMatchObject({
      id: 'from-terminal',
      module: 'sync',
      outcome: 'partial',
    });
    expect(handlers.lastRunOf('00D000000000002AAA')).toBeUndefined();
  });

  it('names the last run of a refreshed sandbox that a command line filed under its new Organization Id', () => {
    const REFRESHED = '00D000000000003AAA';
    orgManager.addOrg({
      id: ORG,
      orgId: ORG,
      alias: 'DEV',
      username: 'admin@example.test.dev',
      instanceUrl: 'https://example--dev.sandbox.my.salesforce.com',
      orgType: 'Sandbox',
    } as unknown as SalesforceOrg);
    handlers.sandboxRefreshes.observe(ORG, { organizationId: REFRESHED }, 'connection');
    appendDiskAuditEntry(
      join(journal, 'audit'),
      {
        id: 'after-refresh',
        action: 'seed_execute',
        module: 'seed',
        orgId: REFRESHED,
        outcome: 'success',
        details: {},
        timestamp: new Date().toISOString(),
      },
      'cli',
    );

    expect(handlers.lastRunOf(ORG)).toMatchObject({ id: 'after-refresh', module: 'seed' });
  });

  it('ticks the Fill step once a seed of this window succeeds, not before', () => {
    const wired = handlers.wireFillStep();
    expect(executeCommand).not.toHaveBeenCalledWith('setContext', HAS_FILLED_CONTEXT, true);

    recordWriteRun(
      { configStore, orgManager: { getOrg: () => undefined }, log: () => {} },
      {
        action: 'seed_execute',
        module: 'seed',
        operationId: 'op-1',
        orgId: ORG,
        outcome: 'success',
        objects: [{ ...emptyCounts('Account'), created: 3 }],
      },
    );

    expect(executeCommand).toHaveBeenCalledWith('setContext', HAS_FILLED_CONTEXT, true);
    wired.dispose();
  });

  it('ticks the command line step from a terminal’s run the trail on disk holds', async () => {
    appendDiskAuditEntry(
      join(journal, 'audit'),
      {
        id: 'from-terminal',
        action: 'seed_execute',
        module: 'seed',
        orgId: ORG,
        outcome: 'success',
        details: {},
        timestamp: new Date().toISOString(),
      },
      'cli',
    );
    const wired = handlers.wireFillStep();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(executeCommand).toHaveBeenCalledWith('setContext', HAS_RUN_OUTSIDE_EDITOR_CONTEXT, true);
    wired.dispose();
  });

  it('ticks the Checkpoint step as the first view opens, from the latest checkpoint of a registered org', async () => {
    orgManager.addOrg({
      id: ORG,
      orgId: ORG,
      alias: 'DEV',
      username: 'admin@example.test.dev',
      instanceUrl: 'https://example--dev.sandbox.my.salesforce.com',
      orgType: 'Sandbox',
    } as unknown as SalesforceOrg);
    const latest = vi
      .spyOn(handlers, 'latestCheckpointOf')
      .mockResolvedValue({ checkpointId: 'ck-20261205-101500-a1b2', name: 'Start', takenAt: '' });
    const wired = handlers.wireFillStep();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(latest).not.toHaveBeenCalled();

    broker.registerPanel(
      {
        webview: { onDidReceiveMessage: vi.fn(), postMessage: vi.fn() },
      } as unknown as Parameters<MessageBroker['registerPanel']>[0],
      { inbound: false },
    );
    await vi.waitFor(() =>
      expect(executeCommand).toHaveBeenCalledWith('setContext', HAS_CHECKPOINT_CONTEXT, true),
    );
    expect(latest).toHaveBeenCalledWith(ORG);
    wired.dispose();
  });
});
