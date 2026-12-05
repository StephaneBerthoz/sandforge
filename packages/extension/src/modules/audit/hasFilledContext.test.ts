import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditLogEntry, SalesforceOrg } from '@sandforge/shared';

import {
  HAS_CLONED_CONTEXT,
  HAS_FILLED_CONTEXT,
  HAS_RUN_OUTSIDE_EDITOR_CONTEXT,
  clonedIntoAnOrg,
  filledAnOrg,
  ranOutsideTheEditor,
  watchDiskTrail,
  wireHasFilledContext,
  type TrailWatching,
} from './hasFilledContext.js';
import { emptyCounts, recordWriteRun, type WriteRun } from './auditTrail.js';
import { appendDiskAuditEntry } from './diskAuditTrail.js';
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

/** The keys set, in order. */
const keysSet = (executeCommand: ReturnType<typeof vi.fn>): unknown[] =>
  executeCommand.mock.calls
    .filter(([command, , value]) => command === 'setContext' && value === true)
    .map(([, key]) => key);

/** A watch of the trail the test moves by hand, the first view told by hand too. */
function handWatch(): TrailWatching & {
  change(): void;
  showFirstView(): void;
  watching(): boolean;
  started: number;
} {
  let onChange: (() => void) | undefined;
  let firstView: (() => void) | undefined;
  const hand = {
    started: 0,
    watch: (listener: () => void) => {
      hand.started += 1;
      onChange = listener;
      return () => {
        onChange = undefined;
      };
    },
    onFirstView: (callback: () => void) => {
      firstView = callback;
    },
    change: () => onChange?.(),
    showFirstView: () => firstView?.(),
    watching: () => onChange !== undefined,
  };
  return hand;
}

describe('clonedIntoAnOrg', () => {
  it('is a Forge clone that succeeded, and nothing else', () => {
    expect(clonedIntoAnOrg(entry({ action: 'forge_execute', module: 'forge' }))).toBe(true);
    expect(clonedIntoAnOrg(entry({ action: 'forge_execute', outcome: 'partial' }))).toBe(false);
    expect(clonedIntoAnOrg(entry({ action: 'forge_rehearse' }))).toBe(false);
    expect(clonedIntoAnOrg(entry({ action: 'forge_verify' }))).toBe(false);
    expect(clonedIntoAnOrg(entry())).toBe(false);
  });
});

describe('ranOutsideTheEditor', () => {
  it('is a run a command line, an MCP tool or a pipeline step started that succeeded', () => {
    expect(ranOutsideTheEditor(entry({ surface: 'cli' }))).toBe(true);
    expect(ranOutsideTheEditor(entry({ surface: 'mcp' }))).toBe(true);
    expect(ranOutsideTheEditor(entry({ surface: 'pipeline', action: 'sync_execute' }))).toBe(true);
    expect(ranOutsideTheEditor(entry({ surface: 'cli', outcome: 'stopped' }))).toBe(false);
    expect(ranOutsideTheEditor(entry({ surface: 'cli', outcome: 'failure' }))).toBe(false);
  });

  it('is never a run of the panel, whether its entry says so or says nothing', () => {
    expect(ranOutsideTheEditor(entry({ surface: 'panel' }))).toBe(false);
    expect(ranOutsideTheEditor(entry())).toBe(false);
  });
});

describe('wireHasFilledContext — the Forge and command line steps', () => {
  it('sets each key whose run the trail holds once read, and only those', async () => {
    const executeCommand = vi.fn();
    const wired = wireHasFilledContext(
      {
        entries: () => [
          entry({ action: 'forge_execute', module: 'forge', surface: 'cli' }),
          entry({ outcome: 'failure' }),
        ],
      },
      executeCommand,
    );
    await afterActivation();

    expect(keysSet(executeCommand)).toEqual([HAS_CLONED_CONTEXT, HAS_RUN_OUTSIDE_EDITOR_CONTEXT]);
    wired.dispose();
  });

  it('sets the Forge key on a clone this window records, and never the command line one', async () => {
    const executeCommand = vi.fn();
    const wired = wireHasFilledContext({ entries: () => [] }, executeCommand);
    await afterActivation();

    record(seed({ action: 'forge_execute', module: 'forge', outcome: 'partial' }));
    expect(keysSet(executeCommand)).toEqual([]);
    record(seed({ action: 'forge_execute', module: 'forge' }));
    record(seed({ action: 'forge_execute', module: 'forge', operationId: 'op-2' }));

    expect(keysSet(executeCommand)).toEqual([HAS_CLONED_CONTEXT]);
    wired.dispose();
  });

  it('watches the trail on disk from the first view, and sets the key of a terminal’s run as it lands', async () => {
    const executeCommand = vi.fn();
    let held: AuditLogEntry[] = [];
    const hand = handWatch();
    const wired = wireHasFilledContext({ entries: () => held }, executeCommand, hand);
    await afterActivation();
    // Nothing is watched in a window that never shows SandForge.
    expect(hand.watching()).toBe(false);

    hand.showFirstView();
    expect(hand.watching()).toBe(true);
    held = [entry({ action: 'sync_execute', module: 'sync', surface: 'cli' })];
    hand.change();

    expect(keysSet(executeCommand)).toEqual([HAS_RUN_OUTSIDE_EDITOR_CONTEXT]);
    wired.dispose();
  });

  it('stops watching once every key is set, and starts no watch when the trail held them all', async () => {
    const executeCommand = vi.fn();
    let held: AuditLogEntry[] = [entry(), entry({ action: 'forge_execute', module: 'forge' })];
    const hand = handWatch();
    const wired = wireHasFilledContext({ entries: () => held }, executeCommand, hand);
    await afterActivation();
    hand.showFirstView();
    expect(hand.watching()).toBe(true);

    held = [entry({ surface: 'cli' })];
    hand.change();

    expect(keysSet(executeCommand)).toEqual([
      HAS_FILLED_CONTEXT,
      HAS_CLONED_CONTEXT,
      HAS_RUN_OUTSIDE_EDITOR_CONTEXT,
    ]);
    expect(hand.watching()).toBe(false);

    const again = handWatch();
    const all = vi.fn();
    const rewired = wireHasFilledContext(
      { entries: () => [entry({ surface: 'cli' }), entry({ action: 'forge_execute' })] },
      all,
      again,
    );
    await afterActivation();
    again.showFirstView();
    expect(again.started).toBe(0);
    wired.dispose();
    rewired.dispose();
  });

  it('reads the trail again as the watch begins, so a terminal’s run before the first view ticks its step', async () => {
    const executeCommand = vi.fn();
    let held: AuditLogEntry[] = [];
    const hand = handWatch();
    const wired = wireHasFilledContext({ entries: () => held }, executeCommand, hand);
    await afterActivation();
    // The run ends after the read at activation, before any SandForge view.
    held = [entry({ action: 'sync_execute', module: 'sync', surface: 'cli' })];

    hand.showFirstView();

    expect(keysSet(executeCommand)).toEqual([HAS_RUN_OUTSIDE_EDITOR_CONTEXT]);
    wired.dispose();
  });

  it('stops watching once a run of another process is said, the fill and Forge keys still to say', async () => {
    const executeCommand = vi.fn();
    let held: AuditLogEntry[] = [];
    const hand = handWatch();
    const wired = wireHasFilledContext({ entries: () => held }, executeCommand, hand);
    await afterActivation();
    hand.showFirstView();
    expect(hand.watching()).toBe(true);

    held = [entry({ action: 'sync_execute', module: 'sync', surface: 'cli' })];
    hand.change();

    expect(keysSet(executeCommand)).toEqual([HAS_RUN_OUTSIDE_EDITOR_CONTEXT]);
    expect(hand.watching()).toBe(false);

    const again = handWatch();
    const rewired = wireHasFilledContext(
      { entries: () => [entry({ action: 'sync_execute', module: 'sync', surface: 'mcp' })] },
      vi.fn(),
      again,
    );
    await afterActivation();
    again.showFirstView();
    expect(again.started).toBe(0);
    wired.dispose();
    rewired.dispose();
  });

  it('stops watching once disposed, and starts no watch at a first view after it', async () => {
    const hand = handWatch();
    const wired = wireHasFilledContext({ entries: () => [] }, vi.fn(), hand);
    await afterActivation();
    hand.showFirstView();
    expect(hand.watching()).toBe(true);
    wired.dispose();
    expect(hand.watching()).toBe(false);

    const late = handWatch();
    wireHasFilledContext({ entries: () => [] }, vi.fn(), late).dispose();
    late.showFirstView();
    expect(late.started).toBe(0);
  });

  it('keeps a context the editor failed to set from reaching the host as a rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const wired = wireHasFilledContext({ entries: () => [entry()] }, () =>
        Promise.reject(new Error('no editor')),
      );
      await afterActivation();
      await afterActivation();
      expect(unhandled).not.toHaveBeenCalled();
      wired.dispose();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('watchDiskTrail', () => {
  it('tells of a run a command line adds to the trail on disk, and stops telling once stopped', async () => {
    const folder = join(mkdtempSync(join(tmpdir(), 'sandforge-trail-watch-')), 'audit');
    try {
      const told = vi.fn();
      const stop = watchDiskTrail(folder, 10)(told);
      // `watchFile` takes its first reading of the file asynchronously: a file
      // made before it would be its starting point, and no change. A window
      // watches long before a terminal's run; the test waits as long.
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The trail's file does not exist yet: a first run makes it.
      appendDiskAuditEntry(folder, entry({ id: 'from-terminal' }), 'cli');
      await vi.waitFor(() => expect(told).toHaveBeenCalled(), { timeout: 2000, interval: 10 });

      stop();
      told.mockClear();
      appendDiskAuditEntry(folder, entry({ id: 'after-stop' }), 'cli');
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(told).not.toHaveBeenCalled();
    } finally {
      rmSync(join(folder, '..'), { recursive: true, force: true });
    }
  });
});
