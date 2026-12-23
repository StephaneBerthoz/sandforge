import * as vscode from 'vscode';
import { extractErrorMessage } from '../core/common/extractErrorMessage.js';
import { landingOf, type LinkLanding } from './editorLink';

/** The sentence said when a link names what this version does not have. */
function unknownText(unknown: NonNullable<LinkLanding['unknown']>): string {
  return unknown === 'page'
    ? vscode.l10n.t(
        'SandForge: this link names a page this version does not have. Pick a page in the launcher, or update SandForge.',
      )
    : vscode.l10n.t(
        'SandForge: this link names a seed template this version does not have. Pick one in Seed, or update SandForge.',
      );
}

/**
 * Answer the links that name SandForge, `<scheme>://<extension id>/<page>`,
 * which a guide, a post or the site carries.
 *
 * A link opens a page and does nothing more ({@link landingOf}). The editor
 * asks before the first one, then no more once the person ticked "Do not ask
 * me again", so nothing here counts on that question. What the link holds is
 * repeated nowhere: the log names the command run, the sentence quotes nothing.
 */
export function registerLinkHandler(log: (line: string) => void): vscode.Disposable {
  return vscode.window.registerUriHandler({
    handleUri(uri: vscode.Uri): void {
      const { command, intent, unknown } = landingOf(uri);
      log(`[link] A link opens SandForge: ${command}`);
      vscode.commands
        .executeCommand(command, ...(intent ? [intent] : []))
        .then(undefined, (err: unknown) => {
          log(`[link] Could not run ${command}: ${extractErrorMessage(err)}`);
        });
      if (unknown) void vscode.window.showInformationMessage(unknownText(unknown));
    },
  });
}
