/**
 * What the question of a clone or of an Autopilot run says of the copies the
 * last one between the same two orgs left in the target, as the command line
 * says it: when it started, how many of each object are still there, that
 * this one makes them again, and what deletes them first.
 */

import * as vscode from 'vscode';
import type { WriteConfirmation } from '../core/precheck/ProductionGuard';

/** The lines, none for a run that makes no second copy. `startedAt` is said as `saidAt` words it. */
export function earlierCopiesQuestionLines(
  { earlierCopies, module, org }: Pick<WriteConfirmation, 'earlierCopies' | 'module' | 'org'>,
  saidAt: (at: Date) => string,
): string[] {
  if (!earlierCopies) return [];
  const { startedAt, objects, takeBack, unread } = earlierCopies;
  const at = new Date(startedAt);
  const started = Number.isNaN(at.getTime()) ? startedAt : saidAt(at);
  const left = objects.map(({ objectApiName, count }) => `${objectApiName} (${count})`).join(', ');
  const lines = [
    module === 'autopilot'
      ? vscode.l10n.t(
          'The last Autopilot run between these two orgs, started {0}, created records that are still in {1}: {2}. This one inserts them again, and each is then there twice.',
          started,
          org,
          left,
        )
      : vscode.l10n.t(
          'The last clone of these records between these two orgs, started {0}, created records that are still in {1}: {2}. This one inserts them again, and each is then there twice.',
          started,
          org,
          left,
        ),
  ];
  if (unread !== undefined) {
    lines.push(
      vscode.l10n.t(
        'Counted from what that run kept: {0} could not be asked which are still there ({1}).',
        org,
        unread,
      ),
    );
  }
  lines.push(
    takeBack === undefined
      ? vscode.l10n.t(
          'To leave no second copy, cancel, then remove that run from Results or the history, which deletes the records it created.',
        )
      : vscode.l10n.t(
          'To leave no second copy, cancel, then delete the records of that run from a terminal: {0}',
          takeBack,
        ),
  );
  return lines;
}
