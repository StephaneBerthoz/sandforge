import * as vscode from 'vscode';
import type { WebviewPanelManager } from '../providers/WebviewPanelManager';
import type { OrgRegistry } from '../core/connection/OrgRegistry';
import type { OrgManager } from '../core/connection/OrgManager';
import type { WebviewStateSync } from '../bridge/WebviewStateSync';
import type { OnboardingService } from '../core/onboarding/OnboardingService';
import { MODULE_COMMANDS } from './moduleCommands';
import { backToPageMessage, intentMessageFor, isPageMountedMessage } from './moduleIntent';
import { panelTitle } from './panelTitles';

/** Inputs required to register the module-open commands. */
export interface ModuleCommandsDeps {
  context: vscode.ExtensionContext;
  panelManager: WebviewPanelManager;
  orgRegistry: OrgRegistry;
  orgManager: OrgManager;
  stateSync: WebviewStateSync;
  onboardingService: OnboardingService;
  /**
   * Whether the user wants the What's New panel after an upgrade: the
   * `sandforge.showWhatsNew` setting. Absent, they do.
   */
  whatsNewWanted?: () => boolean;
}

/**
 * Register the `sandforge.open*` module commands (each opens a webview panel)
 * plus the `sandforge.cheers` easter egg. All registrations are pushed to
 * `context.subscriptions` by this function.
 *
 * The first panel open of an activation shows "what's new" after an upgrade,
 * once. It used to show the welcome wizard to whoever had not finished it: a
 * second first-run script over the walkthrough VS Code opens on install,
 * covering the page the walkthrough had just sent them to, and back at its
 * first step every session until it was completed. The walkthrough is the one
 * first-run script; Help → Start Guided Tour still opens the wizard.
 */
export function registerModuleCommands(deps: ModuleCommandsDeps): void {
  const { context, panelManager, orgRegistry, orgManager, stateSync, onboardingService } = deps;

  // The command list lives in ./moduleCommands.ts — shared with the sidebar
  // route map so both stay in sync.
  const currentVersion = (context.extension.packageJSON as { version?: string }).version ?? '0.0.0';
  let onboardingTriggered = false;

  for (const { command, moduleId, title } of MODULE_COMMANDS) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, (argument?: unknown) => {
        const viewType = `sandforge.${moduleId}`;
        // Distinguish reveal (panel already alive, webview bundle loaded and
        // listening) from create (bundle still parsing — any message posted
        // now would be lost before the listeners attach). A panel whose page
        // was released while hidden is rebuilt as it is shown: a create.
        const isReveal = panelManager.isLive(viewType);
        const panel = panelManager.openPanel({
          viewType,
          title: panelTitle(title),
          moduleId,
        });
        orgRegistry.loadAll();
        const orgs = orgManager.getAllOrgs();
        stateSync.updateState({
          orgs: orgs as unknown as Record<string, unknown>[],
          extensionReady: true,
        });

        // What the page was asked to start, by the launcher's first card.
        // Asked to start nothing, a panel that went to Settings for the AI key,
        // or to Organizations for an org, goes back to its own page: it stayed
        // there, under the module's title, until its tab was closed.
        const intentId = `intent-${Date.now()}`;
        const intent =
          intentMessageFor(moduleId, argument, intentId) ??
          (isReveal && panelManager.isAwayToSetUp(moduleId)
            ? backToPageMessage(moduleId, intentId)
            : undefined);

        // What's new on the first panel open after an upgrade
        let whatsNew: Record<string, unknown> | undefined;
        if (!onboardingTriggered) {
          onboardingTriggered = true;
          if (onboardingService.isFirstLaunch()) {
            // Nothing to tell about a version never run before; recorded, so
            // the next upgrade is the one What's New shows.
            onboardingService.markVersionSeen(currentVersion).catch(() => undefined);
          } else if (onboardingService.shouldShowWhatsNew(currentVersion)) {
            if (deps.whatsNewWanted?.() === false) {
              // Turned off: the upgrade is still recorded, so turning it back
              // on shows the next one, not this one late.
              onboardingService.markVersionSeen(currentVersion).catch(() => undefined);
            } else {
              // With the version last seen, so the panel lists every release
              // since: an upgrade that skipped one showed the newest alone.
              whatsNew = {
                type: 'whats-new:show',
                id: `whatsnew-${Date.now()}`,
                timestamp: Date.now(),
                payload: { version: currentVersion, since: onboardingService.lastSeenVersion() },
              };
            }
          }
        }

        const messages = [intent, whatsNew].filter(
          (message): message is Record<string, unknown> => message !== undefined,
        );
        if (messages.length === 0) return;
        // Posted to the TRIGGERING panel only — the what's-new overlay must
        // not pop in every open panel (postToAllPanels broadcasts by design,
        // e.g. org:selected).
        const post = (): void => {
          for (const message of messages) void panel.webview.postMessage(message);
          if (whatsNew) onboardingService.markVersionSeen(currentVersion).catch(() => undefined);
        };
        if (isReveal) {
          // Live panel: the bundle is already loaded — post now.
          post();
        } else {
          // New panel: posting now would race the bundle parse — the message
          // would be lost while markVersionSeen still recorded it as shown
          // (what's-new never appears). Arm a one-shot listener that posts
          // exactly once, and marks seen, when the page says it has mounted.
          // Any first message used to count: on an editor in another language
          // than English, the first one is the language request i18n sends
          // while its module loads, before React has rendered, so the intent
          // and What's New reached a page with no listener for them yet, and
          // the version was recorded as shown all the same. The listener is
          // also released if the panel closes before ever posting.
          const readyListener = panel.webview.onDidReceiveMessage((raw: unknown) => {
            if (!isPageMountedMessage(raw)) return;
            readyListener.dispose();
            post();
          });
          const disposeListener = panel.onDidDispose(() => readyListener.dispose());
          context.subscriptions.push(readyListener, disposeListener);
        }
      }),
    );
  }

  // Easter egg command (discoverable via Command Palette but not in menus)
  context.subscriptions.push(
    vscode.commands.registerCommand('sandforge.cheers', () => {
      panelManager.postToAllPanels({ type: 'easter-egg:show' });
    }),
  );
}
