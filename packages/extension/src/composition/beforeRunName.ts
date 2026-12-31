import * as vscode from 'vscode';
import type { CheckpointBeforeRunModule } from '@sandforge/shared';

/**
 * What a checkpoint taken before a run is called, in the editor's language:
 * the lists, the results and the questions name it as it was named then.
 * `{date}` is left for the take, which puts its moment there.
 */
export function beforeRunName(module: CheckpointBeforeRunModule): string {
  switch (module) {
    case 'forge':
      return vscode.l10n.t('Before Forge run {date}');
    case 'sync':
      return vscode.l10n.t('Before Sync run {date}');
    case 'seed':
      return vscode.l10n.t('Before Seed run {date}');
    case 'autopilot':
      return vscode.l10n.t('Before Autopilot run {date}');
    case 'frozen':
      return vscode.l10n.t('Before Frozen Dataset load {date}');
    case 'empty':
      return vscode.l10n.t('Before emptying {date}');
    case 'replay':
      return vscode.l10n.t('Before checkpoint replay {date}');
  }
}
