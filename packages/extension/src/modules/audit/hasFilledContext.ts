/**
 * The context keys the Get Started walkthrough's steps complete on that a
 * recorded run says: Fill, Forge and the command line.
 *
 * Each step completed on the command that opens its page: opening the
 * gallery ticked "Fill an empty org with demo data" with nothing written, and
 * opening Forge ticked "Clone data with Forge" with nothing cloned. Each now
 * completes once a run has done it — from the panel, or from a command line,
 * an MCP tool or a pipeline step, whose runs this machine's audit trail keeps
 * too. VS Code keeps a step done once it is: a key needs saying once.
 */

import { unwatchFile, watchFile, type Stats } from 'node:fs';
import type { AuditLogEntry } from '@sandforge/shared';

import { onRunRecorded } from './auditTrail.js';
import { auditTrailFileOf } from './diskAuditTrail.js';
import type { MachineTrail } from './machineTrail.js';

/** The Fill step's key, as its `completionEvents` name it (`onContext:sandforge.hasFilled`). */
export const HAS_FILLED_CONTEXT = 'sandforge.hasFilled';

/** The Forge step's key: a clone has written what it was asked. */
export const HAS_CLONED_CONTEXT = 'sandforge.hasCloned';

/** The command line step's key: a run started outside the editor has succeeded. */
export const HAS_RUN_OUTSIDE_EDITOR_CONTEXT = 'sandforge.hasRunOutsideEditor';

/** Runs an editor command; in VS Code, `vscode.commands.executeCommand`. */
export type ExecuteCommand = (command: string, ...args: unknown[]) => unknown;

/** Whether a run filled an org: a seed that wrote what it was asked. */
export function filledAnOrg(entry: Pick<AuditLogEntry, 'action' | 'outcome'>): boolean {
  return entry.action === 'seed_execute' && entry.outcome === 'success';
}

/**
 * Whether a run cloned into an org: a Forge clone that wrote what it was
 * asked. A simulation writes nothing and a rehearsal is rolled back; neither
 * is recorded as `forge_execute`.
 */
export function clonedIntoAnOrg(entry: Pick<AuditLogEntry, 'action' | 'outcome'>): boolean {
  return entry.action === 'forge_execute' && entry.outcome === 'success';
}

/**
 * Whether a run was started outside the editor and succeeded: a command line,
 * an MCP tool or a pipeline step. An entry of the panel says `panel`, or
 * nothing when the panel's own store holds it. A dry run records no entry.
 */
export function ranOutsideTheEditor(entry: Pick<AuditLogEntry, 'surface' | 'outcome'>): boolean {
  return entry.surface !== undefined && entry.surface !== 'panel' && entry.outcome === 'success';
}

/** Each key a recorded run sets, with the runs that set it. */
const RUN_FACTS: ReadonlyArray<{ key: string; holds: (entry: AuditLogEntry) => boolean }> = [
  { key: HAS_FILLED_CONTEXT, holds: filledAnOrg },
  { key: HAS_CLONED_CONTEXT, holds: clonedIntoAnOrg },
  { key: HAS_RUN_OUTSIDE_EDITOR_CONTEXT, holds: ranOutsideTheEditor },
];

/** Calls `onChange` each time the trail on disk may have changed; returns what stops it. */
export type WatchTrail = (onChange: () => void) => () => void;

/** How the trail on disk is followed once a SandForge view has opened. */
export interface TrailWatching {
  /** Follows the trail on disk: {@link watchDiskTrail}. */
  watch: WatchTrail;
  /** Runs its callback once the first SandForge view opens; at once if one has. */
  onFirstView(callback: () => void): void;
}

/** How often the trail's file is looked at while a step waits on a run of another process. */
const TRAIL_WATCH_MS = 2000;

/**
 * Follow the trail's file in `folder`: told when its size or its time
 * changes, which a run a command line ends with does, and when it is first
 * made. Its file is looked at, not listened to: it may not exist yet, and a
 * look every {@link TRAIL_WATCH_MS} costs nothing that keeps the process up.
 *
 * @param folder - The trail's folder (`auditTrailFolderOf`).
 * @param intervalMs - How often it is looked at (injected by tests).
 */
export function watchDiskTrail(folder: string, intervalMs: number = TRAIL_WATCH_MS): WatchTrail {
  return (onChange) => {
    const file = auditTrailFileOf(folder);
    const listener = (now: Stats, before: Stats): void => {
      if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) onChange();
    };
    watchFile(file, { persistent: false, interval: intervalMs }, listener);
    return () => unwatchFile(file, listener);
  };
}

/**
 * Set each key of {@link RUN_FACTS} once a run says it: as soon as this
 * window records one, or once the trail is read, when it holds one. The
 * trail is read after activation has returned: its file on disk can hold
 * some megabytes of runs, which the window's start does not wait on. A run of
 * a command line, an MCP tool or a pipeline step ends in another process,
 * which this window hears nothing of: with `watching`, the trail on disk is
 * read again as it changes, from the first SandForge view on, once as the
 * watch begins, and until a run of another process is said, so that a
 * terminal's run ticks its step without a reload.
 *
 * @param trail - The runs of this machine.
 * @param executeCommand - Runs the editor's `setContext` command.
 * @param watching - How the trail on disk is followed; without it, it is read once.
 * @returns What stops listening.
 */
export function wireHasFilledContext(
  trail: Pick<MachineTrail, 'entries'>,
  executeCommand: ExecuteCommand,
  watching?: TrailWatching,
): { dispose(): void } {
  const unsaid = new Map(RUN_FACTS.map((fact) => [fact.key, fact]));
  let disposed = false;
  let stopListening: () => void = () => undefined;
  let stopWatching: (() => void) | undefined;
  const stopWatchingTrail = (): void => {
    stopWatching?.();
    stopWatching = undefined;
  };
  const stop = (): void => {
    stopListening();
    stopWatchingTrail();
  };
  // The trail on disk is watched for a run of another process. Once one has
  // been said, a later one ticks nothing more but the fill or the Forge step,
  // which this window's own runs and the next start say too: a look every
  // two seconds for the life of the window is not worth it.
  const watchingStillTells = (): boolean => unsaid.has(HAS_RUN_OUTSIDE_EDITOR_CONTEXT);
  const take = (entries: readonly AuditLogEntry[]): void => {
    for (const [key, fact] of unsaid) {
      if (!entries.some(fact.holds)) continue;
      unsaid.delete(key);
      // A context the editor failed to set leaves the step as it was; it must
      // not reach the host as an unhandled rejection.
      void Promise.resolve(executeCommand('setContext', key, true)).catch(() => undefined);
    }
    if (unsaid.size === 0) stop();
    else if (!watchingStillTells()) stopWatchingTrail();
  };
  const read = (): void => {
    try {
      take(trail.entries());
    } catch {
      // A trail that cannot be read: the next run of this window, or the next
      // change of the trail on disk, says it.
    }
  };
  stopListening = onRunRecorded((entry) => take([entry]));
  const reading = setTimeout(read, 0);
  watching?.onFirstView(() => {
    if (disposed || !watchingStillTells() || stopWatching) return;
    stopWatching = watching.watch(read);
    // A run that ended between the read at activation and this first view
    // changed the trail before the watch began, which it would not tell.
    read();
  });
  return {
    dispose: () => {
      disposed = true;
      clearTimeout(reading);
      stop();
    },
  };
}
