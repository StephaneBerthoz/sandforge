/**
 * What the window asks before the class of a record, a replay that masks, a
 * masking or an erasure in place goes on although the org did not say how it
 * classifies the fields of some objects: each named, with the org's answer,
 * what stays as it is, and the permission that has it anonymized. A masking
 * that names no object asks so of the others the org classifies a field of,
 * when it did not say which.
 */

import * as vscode from 'vscode';
import { NO_FIELD_FOUND, NO_FIELD_LISTED } from '../core/precheck/fieldDefinitions.js';
import type {
  UnreadClassification,
  UnreadClassificationQuestion,
} from '../core/precheck/unreadClassification.js';

/** The most objects one answer of the org is listed with, before how many more there are. */
const LISTED = 12;

/** What the org answered, or, of one that listed no field, what SandForge says of it. */
function answerWords(message: string): string {
  if (message === NO_FIELD_LISTED) return vscode.l10n.t('the org listed no field there');
  if (message === NO_FIELD_FOUND) return vscode.l10n.t('the org listed no field of any object');
  return message;
}

/** The objects grouped by what the org answered for them, a line for each answer. */
export function unreadObjectLines(unread: readonly UnreadClassification[]): string[] {
  const byMessage = new Map<string, string[]>();
  for (const { objectApiName, message } of unread) {
    byMessage.set(message, [...(byMessage.get(message) ?? []), objectApiName]);
  }
  return [...byMessage].map(([answer, objects]) => {
    const message = answerWords(answer);
    const named = objects.slice(0, LISTED).join(', ');
    const more = objects.length - LISTED;
    return more > 0
      ? vscode.l10n.t('• {0} and {1} more: {2}', named, more, message)
      : vscode.l10n.t('• {0}: {1}', named, message);
  });
}

/** What each act asks: the title of its question, and what it says before the objects. */
const OF_AN_ACT: Readonly<
  Record<UnreadClassificationQuestion['act'], (org: string) => { title: string; lead: string }>
> = {
  apexClass: (org) => ({
    title: vscode.l10n.t('SandForge: confirm this Apex test class'),
    lead: vscode.l10n.t(
      'How {0} classifies the fields of these objects could not be read. The class anonymizes there only what SandForge recognizes by itself: confirmed, a field the org alone classifies as personal is written in it as the org holds it. To have it anonymized, give the user SandForge connects to {0} as the View Setup and Configuration permission, then start again:',
      org,
    ),
  }),
  replay: (org) => ({
    title: vscode.l10n.t('SandForge: confirm this replay'),
    lead: vscode.l10n.t(
      'The checkpoint keeps no classification of these objects, and how {0} classifies their fields could not be read. This replay masks there only what SandForge recognizes by itself: confirmed, it writes a field that classification alone names as personal as the checkpoint holds it. To have it masked, give the user SandForge connects to {0} as the View Setup and Configuration permission, then start again:',
      org,
    ),
  }),
  masking: (org) => ({
    title: vscode.l10n.t('SandForge: confirm this masking'),
    lead: vscode.l10n.t(
      'How {0} classifies the fields of these objects could not be read. This masking replaces there only what SandForge recognizes by itself: confirmed, it leaves a field the org alone classifies as personal as it is. To have it masked, give the user SandForge connects to {0} as the View Setup and Configuration permission, then start again:',
      org,
    ),
  }),
  erasure: (org) => ({
    title: vscode.l10n.t('SandForge: confirm this erasure'),
    lead: vscode.l10n.t(
      'How {0} classifies the fields of these objects could not be read. This erasure replaces there only what SandForge recognizes by itself: confirmed, it leaves a field the org alone classifies as personal as it is. To have it replaced, give the user SandForge connects to {0} as the View Setup and Configuration permission, then start again:',
      org,
    ),
  }),
};

/** What a masking that names no object leaves, the org having answered `search` in place of the others it classifies. */
function notSearchedWords(org: string, search: string): string {
  return vscode.l10n.t(
    'SandForge could not search {0} for the other objects that hold a field the org alone classifies as personal ({1}). Confirmed, this masking leaves their records as they are. To have them masked, give the user SandForge connects to {0} as the View Setup and Configuration permission, then start again; or mask one by its name from the command line, with --object.',
    org,
    answerWords(search),
  );
}

/**
 * Put {@link UnreadClassificationQuestion} to the user, in a modal as the
 * production confirmation is: the act goes on only when its button is pressed.
 *
 * @returns Whether the user accepted it for the objects named, and for those not searched for.
 */
export async function confirmUnreadClassification({
  act,
  org,
  unread,
  search,
}: UnreadClassificationQuestion): Promise<boolean> {
  const { title, lead } = OF_AN_ACT[act](org);
  // Compared against the same localized value it is shown with.
  const go = vscode.l10n.t('Execute');
  const asked = [
    ...(unread.length > 0 ? [[lead, ...unreadObjectLines(unread)].join('\n')] : []),
    ...(search !== undefined ? [notSearchedWords(org, search)] : []),
  ];
  const choice = await vscode.window.showWarningMessage(
    title,
    { modal: true, detail: asked.join('\n\n') },
    go,
  );
  return choice === go;
}
