import { guardTierOf } from '@sandforge/shared';

import type { OrgManager } from '../core/connection/OrgManager';

/**
 * The context key that says an org is registered, which the Get Started
 * walkthrough's Connect step completes on.
 *
 * The step completed on the command that opens the Organizations page, so
 * opening the page ticked "Connect your first org" with no org connected,
 * and the walkthrough went on to fill an org nobody had.
 */
export const HAS_ORG_CONTEXT = 'sandforge.hasOrg';

/**
 * The context key that says two orgs or more are registered, which the
 * walkthrough's Forge step shows on (its `when`). Forge copies from one org
 * into another, and the step was shown to a newcomer whose one Developer
 * Edition gave it nothing to copy from.
 */
export const HAS_TWO_ORGS_CONTEXT = 'sandforge.hasTwoOrgs';

/** Runs an editor command; in VS Code, `vscode.commands.executeCommand`. */
export type ExecuteCommand = (command: string, ...args: unknown[]) => unknown;

/**
 * Keep {@link HAS_ORG_CONTEXT} true while at least one org is registered and
 * false once the last is removed, and {@link HAS_TWO_ORGS_CONTEXT} true while
 * two are: set now, from the orgs already loaded, and again on every change
 * of the registry. A change that leaves an answer as it was — a status, a
 * rename, a third org — sets nothing.
 *
 * @param orgManager - The registered orgs.
 * @param executeCommand - Runs the editor's `setContext` command.
 * @returns What stops the updates.
 */
export function wireHasOrgContext(
  orgManager: OrgManager,
  executeCommand: ExecuteCommand,
): { dispose(): void } {
  const said = new Map<string, boolean>();
  const set = (key: string, value: boolean): void => {
    if (said.get(key) === value) return;
    said.set(key, value);
    // A context the editor failed to set leaves the step as it was; it must
    // not reach the host as an unhandled rejection.
    void Promise.resolve(executeCommand('setContext', key, value)).catch(() => undefined);
  };
  const say = (): void => {
    const registered = orgManager.getAllOrgs().length;
    set(HAS_ORG_CONTEXT, registered > 0);
    set(HAS_TWO_ORGS_CONTEXT, registered > 1);
  };
  say();
  const stop = orgManager.onOrgChange(say);
  return { dispose: stop };
}

/**
 * Keep on this machine, for the command line, which sandboxes are marked
 * Staging (`modules/checkpoint/stagingMarks.ts`): those registered marked, as
 * the window opens, and each mark set or taken off while it is open. A mark
 * this window never read is not said taken off: another profile of the editor
 * may have set it.
 *
 * @param orgManager - The registered orgs.
 * @param keep - Keeps the mark of an org, by its Organization Id.
 * @returns What stops listening.
 */
export function wireStagingMarks(
  orgManager: Pick<OrgManager, 'getAllOrgs' | 'onOrgChange'>,
  keep: (organizationId: string, staging: boolean) => Promise<void>,
): { dispose(): void } {
  const marked = new Set<string>();
  /** One after the other: a mark set, then taken off at once, ends taken off. */
  let kept: Promise<void> = Promise.resolve();
  const say = (): void => {
    for (const org of orgManager.getAllOrgs()) {
      const staging = guardTierOf(org) === 'staging';
      if (staging === marked.has(org.orgId)) continue;
      if (staging) marked.add(org.orgId);
      else marked.delete(org.orgId);
      // Not kept, the panel still asks; the command line learns of it at the
      // next change, or as the next window opens.
      kept = kept.then(() => keep(org.orgId, staging)).catch(() => undefined);
    }
  };
  say();
  return { dispose: orgManager.onOrgChange(say) };
}
