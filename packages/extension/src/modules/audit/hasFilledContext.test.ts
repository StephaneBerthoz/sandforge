import { describe, it, expect, vi } from 'vitest';
import type { AuditLogEntry, SalesforceOrg } from '@sandforge/shared';

import { HAS_FILLED_CONTEXT, filledAnOrg, wireHasFilledContext } from './hasFilledContext.js';
import { emptyCounts, recordWriteRun, type WriteRun } from './auditTrail.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';

const entry = (over: Partial<AuditLogEntry> = {}): AuditLogEntry => ({
  id: 'e-1',
  action: 'seed_execute',
  module: 'seed',
  outcome: 'success',
  details: {},
  timestamp: '2026-12-01T10:00:00.000Z',
  ...over,
});

const seed = (over: Partial<WriteRun> = {}): WriteRun => ({
  action: 'seed_execute',
  module: 'seed',
  operationId: 'op-1',
  orgId: '00D000000000001AAA',
  outcome: 'success',
  objects: [{ ...emptyCounts('Account'), created: 3 }],
  ...over,
});

function record(run: WriteRun): void {
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  recordWriteRun(
    {
      configStore,
      orgManager: { getOrg: () => ({ alias: 'dev', username: 'u' }) as SalesforceOrg },
      log: () => undefined,
    },
    run,
  );
}

/** Once the read deferred past activation has run. */
const afterActivation = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('filledAnOrg', () => {
  it('is a seed that succeeded, and nothing else', () => {
    expect(filledAnOrg(entry())).toBe(true);
    expect(filledAnOrg(entry({ outcome: 'partial' }))).toBe(false);
    expect(filledAnOrg(entry({ outcome: 'stopped' }))).toBe(false);
    expect(filledAnOrg(entry({ action: 'forge_execute' }))).toBe(false);
  });
});

describe('wireHasFilledContext', () => {
  it('sets the key once the trail is read, after activation, when it holds a seed that succeeded, from any surface', async () => {
    const executeCommand = vi.fn();
    const entries = vi.fn(() => [entry({ outcome: 'failure' }), entry({ surface: 'cli' })]);
    const wired = wireHasFilledContext({ entries }, executeCommand);
    // Activation does not wait on the trail's file.
    expect(entries).not.toHaveBeenCalled();

    await afterActivation();

    expect(executeCommand).toHaveBeenCalledWith('setContext', HAS_FILLED_CONTEXT, true);
    wired.dispose();
  });

  it('sets it on the first seed this window records that succeeds, once, and not on opening a page', async () => {
    const executeCommand = vi.fn();
    const wired = wireHasFilledContext({ entries: () => [] }, executeCommand);
    await afterActivation();
    expect(executeCommand).not.toHaveBeenCalled();

    record(seed({ outcome: 'stopped', code: 'SEED_EMAILS_EXCEEDED' }));
    expect(executeCommand).not.toHaveBeenCalled();
    record(seed());
    record(seed({ operationId: 'op-2' }));

    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand).toHaveBeenCalledWith('setContext', HAS_FILLED_CONTEXT, true);
    wired.dispose();
  });

  it('stops listening, and reads nothing, once disposed', async () => {
    const executeCommand = vi.fn();
    const entries = vi.fn(() => [entry()]);
    wireHasFilledContext({ entries }, executeCommand).dispose();

    record(seed());
    await afterActivation();

    expect(entries).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it('waits for the next seed when the trail cannot be read', async () => {
    const executeCommand = vi.fn();
    const wired = wireHasFilledContext(
      {
        entries: () => {
          throw new Error('unreadable');
        },
      },
      executeCommand,
    );
    await afterActivation();
    expect(executeCommand).not.toHaveBeenCalled();
    record(seed());

    expect(executeCommand).toHaveBeenCalledTimes(1);
    wired.dispose();
  });
});
