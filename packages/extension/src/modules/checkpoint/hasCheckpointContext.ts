/**
 * The context key that says a checkpoint is kept, which the Get Started
 * walkthrough's Checkpoint step completes on.
 *
 * No step waited on a checkpoint: the Fill step named one in a line under
 * its button, and the walkthrough went on to Forge, Monitor and Settings,
 * each ticked by opening its page. The step is ticked once this machine keeps
 * a checkpoint a rewind reaches of an org SandForge knows: the one the
 * launcher's hero reads to move from "Take a checkpoint" to "Rewind…",
 * whether it was taken by hand or before a run. One a command line took is
 * read when SandForge first shows in the window; after that, this window's own
 * checkpoints say it, and one a command line takes is read at the next start.
 */

import type { ExecuteCommand } from '../audit/hasFilledContext.js';

/** The key, as the walkthrough's `completionEvents` name it (`onContext:sandforge.hasCheckpoint`). */
export const HAS_CHECKPOINT_CONTEXT = 'sandforge.hasCheckpoint';

/** What {@link wireHasCheckpointContext} reads of this machine's checkpoints. */
export interface KeptCheckpoints {
  /** The registered orgs, by their ids. */
  orgIds(): readonly string[];
  /**
   * The org's latest checkpoint a rewind reaches, none for a production org
   * or one SandForge does not know (`CheckpointHandler.latestUsableOf`).
   * Rejects when the checkpoints of this machine cannot be read.
   */
  latestOf(orgId: string): Promise<unknown>;
  /** Calls `listener` each time this window keeps, changes or deletes a checkpoint; returns what stops it. */
  onChanged(listener: () => void): () => void;
  /** Runs its callback once the first SandForge view opens; at once if one has. */
  onFirstView(callback: () => void): void;
}

/**
 * Set {@link HAS_CHECKPOINT_CONTEXT} once a registered org has a checkpoint:
 * read as the first SandForge view opens, and again each time this window
 * keeps, changes or deletes one, until one is found. Not at activation: the
 * checkpoints' modules load with the first view (its sweep of the expired
 * ones loads them too), and most windows never show SandForge.
 *
 * @param kept - This machine's checkpoints and the window's events.
 * @param executeCommand - Runs the editor's `setContext` command.
 * @returns What stops listening.
 */
export function wireHasCheckpointContext(
  kept: KeptCheckpoints,
  executeCommand: ExecuteCommand,
): { dispose(): void } {
  let said = false;
  let disposed = false;
  let stopListening: () => void = () => undefined;
  const look = async (): Promise<void> => {
    for (const orgId of kept.orgIds()) {
      if (said || disposed) return;
      let latest: unknown;
      try {
        latest = await kept.latestOf(orgId);
      } catch {
        // Checkpoints that cannot be read: the next one this window keeps says it.
        return;
      }
      if (latest === undefined || said || disposed) continue;
      said = true;
      stopListening();
      // A context the editor failed to set leaves the step as it was; it must
      // not reach the host as an unhandled rejection.
      void Promise.resolve(executeCommand('setContext', HAS_CHECKPOINT_CONTEXT, true)).catch(
        () => undefined,
      );
      return;
    }
  };
  const lookUnlessSaid = (): void => {
    if (said || disposed) return;
    void look().catch(() => undefined);
  };
  stopListening = kept.onChanged(lookUnlessSaid);
  kept.onFirstView(lookUnlessSaid);
  return {
    dispose: () => {
      disposed = true;
      stopListening();
    },
  };
}
