import { describe, it, expect, vi, type Mock } from 'vitest';

import {
  HAS_CHECKPOINT_CONTEXT,
  wireHasCheckpointContext,
  type KeptCheckpoints,
} from './hasCheckpointContext.js';

/** A checkpoint a rewind reaches, as the Checkpoints handler names the latest. */
const LATEST = { checkpointId: 'ck-20261205-101500-a1b2', name: 'Testers start', takenAt: '' };

/** The checkpoints of this machine, moved by hand: which orgs hold one, the first view, a change. */
function kept(holding: Record<string, boolean> = {}): KeptCheckpoints & {
  latestOf: Mock<(orgId: string) => Promise<unknown>>;
  holding: Record<string, boolean>;
  showFirstView(): void;
  change(): void;
  listening(): boolean;
} {
  let firstView: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const hand = {
    holding,
    orgIds: () => Object.keys(holding),
    latestOf: vi.fn<(orgId: string) => Promise<unknown>>((orgId) =>
      Promise.resolve(holding[orgId] ? LATEST : undefined),
    ),
    onChanged: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onFirstView: (callback: () => void) => {
      firstView = callback;
    },
    showFirstView: () => firstView?.(),
    change: () => {
      for (const listener of [...listeners]) listener();
    },
    listening: () => listeners.size > 0,
  };
  return hand;
}

/** Once the reads started by an event are through. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The times the key was said. */
const said = (executeCommand: ReturnType<typeof vi.fn>): number =>
  executeCommand.mock.calls.filter(
    ([command, key, value]) =>
      command === 'setContext' && key === HAS_CHECKPOINT_CONTEXT && value === true,
  ).length;

describe('the context the Checkpoint step of Get Started completes on', () => {
  it('reads nothing before the first SandForge view, then is set when an org has a checkpoint', async () => {
    const checkpoints = kept({ 'org-prod': false, 'org-dev': true });
    const executeCommand = vi.fn();
    const wired = wireHasCheckpointContext(checkpoints, executeCommand);
    await settled();
    // The checkpoints' modules load with the first view, not in every window.
    expect(checkpoints.latestOf).not.toHaveBeenCalled();

    checkpoints.showFirstView();
    await settled();

    expect(said(executeCommand)).toBe(1);
    wired.dispose();
  });

  it('is not set while no org has a checkpoint, and is once this window keeps one', async () => {
    const checkpoints = kept({ 'org-dev': false });
    const executeCommand = vi.fn();
    const wired = wireHasCheckpointContext(checkpoints, executeCommand);
    checkpoints.showFirstView();
    await settled();
    expect(said(executeCommand)).toBe(0);

    // A rename or a deletion that leaves none says nothing.
    checkpoints.change();
    await settled();
    expect(said(executeCommand)).toBe(0);

    checkpoints.holding['org-dev'] = true;
    checkpoints.change();
    await settled();

    expect(said(executeCommand)).toBe(1);
    wired.dispose();
  });

  it('is said once, and stops listening to the checkpoints then', async () => {
    const checkpoints = kept({ 'org-a': true, 'org-b': true });
    const executeCommand = vi.fn();
    const wired = wireHasCheckpointContext(checkpoints, executeCommand);
    checkpoints.showFirstView();
    checkpoints.change();
    await settled();
    checkpoints.change();
    await settled();

    expect(said(executeCommand)).toBe(1);
    expect(checkpoints.listening()).toBe(false);
    wired.dispose();
  });

  it('waits for the next change when the checkpoints cannot be read', async () => {
    const checkpoints = kept({ 'org-dev': true });
    checkpoints.latestOf.mockRejectedValueOnce(new Error('The checkpoints folder is refused'));
    const executeCommand = vi.fn();
    const wired = wireHasCheckpointContext(checkpoints, executeCommand);
    checkpoints.showFirstView();
    await settled();
    expect(said(executeCommand)).toBe(0);

    checkpoints.change();
    await settled();

    expect(said(executeCommand)).toBe(1);
    wired.dispose();
  });

  it('reads nothing once disposed', async () => {
    const checkpoints = kept({ 'org-dev': true });
    const executeCommand = vi.fn();
    wireHasCheckpointContext(checkpoints, executeCommand).dispose();

    checkpoints.showFirstView();
    checkpoints.change();
    await settled();

    expect(checkpoints.latestOf).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();
    expect(checkpoints.listening()).toBe(false);
  });

  it('keeps a context the editor failed to set from reaching the host as a rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const checkpoints = kept({ 'org-dev': true });
      const wired = wireHasCheckpointContext(checkpoints, () =>
        Promise.reject(new Error('no editor')),
      );
      checkpoints.showFirstView();
      await settled();
      await settled();
      expect(unhandled).not.toHaveBeenCalled();
      wired.dispose();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
