/**
 * The context key that says an org was filled, which the Get Started
 * walkthrough's Fill step completes on.
 *
 * The step completed on the command that opens Seed: opening the gallery
 * ticked "Fill an empty org with demo data" with nothing written. It now
 * completes once a seed succeeds — from the panel, or from the command line,
 * whose run this machine's audit trail keeps too. VS Code keeps a step done
 * once it is: the key needs saying once.
 */

import type { AuditLogEntry } from '@sandforge/shared';

import { onRunRecorded } from './auditTrail.js';
import type { MachineTrail } from './machineTrail.js';

/** The key, as the walkthrough's `completionEvents` name it (`onContext:sandforge.hasFilled`). */
export const HAS_FILLED_CONTEXT = 'sandforge.hasFilled';

/** Runs an editor command; in VS Code, `vscode.commands.executeCommand`. */
export type ExecuteCommand = (command: string, ...args: unknown[]) => unknown;

/** Whether a run filled an org: a seed that wrote what it was asked. */
export function filledAnOrg(entry: Pick<AuditLogEntry, 'action' | 'outcome'>): boolean {
  return entry.action === 'seed_execute' && entry.outcome === 'success';
}

/**
 * Set {@link HAS_FILLED_CONTEXT} once a seed has succeeded: as soon as this
 * window records one, or once the trail is read, when it holds one. The trail
 * is read after activation has returned: its file on disk can hold some
 * megabytes of runs, which the window's start does not wait on.
 *
 * @param trail - The runs of this machine.
 * @param executeCommand - Runs the editor's `setContext` command.
 * @returns What stops listening.
 */
export function wireHasFilledContext(
  trail: Pick<MachineTrail, 'entries'>,
  executeCommand: ExecuteCommand,
): { dispose(): void } {
  let said = false;
  const stopListening = onRunRecorded((entry) => {
    if (filledAnOrg(entry)) say();
  });
  const say = (): void => {
    stopListening();
    if (said) return;
    said = true;
    // A context the editor failed to set leaves the step as it was; it must
    // not reach the host as an unhandled rejection.
    void Promise.resolve(executeCommand('setContext', HAS_FILLED_CONTEXT, true)).catch(
      () => undefined,
    );
  };
  const reading = setTimeout(() => {
    try {
      if (trail.entries().some(filledAnOrg)) say();
    } catch {
      // A trail that cannot be read: the next seed of this window says it.
    }
  }, 0);
  return {
    dispose: () => {
      clearTimeout(reading);
      stopListening();
    },
  };
}
