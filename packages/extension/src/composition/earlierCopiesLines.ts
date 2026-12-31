/**
 * What the question of a clone or of an Autopilot run says of the copies
 * earlier ones between the same two orgs left in the target, as the command
 * line says it: when each started, how many of each object are still there,
 * that this one makes them again, and what deletes them first. And, of an
 * Autopilot run, that those before it could not all be read.
 */

import * as vscode from 'vscode';
import type { EarlierRunCopies } from '@sandforge/shared';
import type { WriteConfirmation } from '../core/precheck/ProductionGuard';
import { figure } from './figures';

/** Several files a run could not read, told as one: how many, the first, and why it could not. */
const SEVERAL = /^(\d+) files, (.+?) the first: (.+)$/s;

/** Why what an earlier run created was not read: SandForge's own words in the language of VS Code, the system's as they came. */
function whyUnread(reason: string): string {
  const several = SEVERAL.exec(reason);
  if (several) {
    const [, count, first, why] = several;
    return vscode.l10n.t('files: {0}, {1} the first: {2}', count, first, whyUnread(why));
  }
  return reason === 'it does not read as the file of a run'
    ? vscode.l10n.t('it does not read as the file of a run')
    : reason;
}

/** What one earlier run left, and what deletes it. `last` is the last of them; `startedAt` is said as `saidAt` words it. */
function runLines(
  { startedAt, objects, mayHold = [], takeBack, unread }: EarlierRunCopies,
  last: boolean,
  { module, org }: Pick<WriteConfirmation, 'module' | 'org'>,
  saidAt: (at: Date) => string,
): string[] {
  const at = new Date(startedAt);
  const started = Number.isNaN(at.getTime()) ? startedAt : saidAt(at);
  const counted = (of: typeof objects): string =>
    of.map(({ objectApiName, count }) => `${objectApiName} (${figure(count)})`).join(', ');
  const lines: string[] = [];
  if (objects.length > 0) {
    lines.push(
      !last
        ? vscode.l10n.t(
            'An earlier run between these two orgs, started {0}, created records that are still in {1}: {2}. This one inserts them again, and each is then there twice.',
            started,
            org,
            counted(objects),
          )
        : module === 'autopilot'
          ? vscode.l10n.t(
              'The last Autopilot run between these two orgs, started {0}, created records that are still in {1}: {2}. This one inserts them again, and each is then there twice.',
              started,
              org,
              counted(objects),
            )
          : vscode.l10n.t(
              'The last clone of these records between these two orgs, started {0}, created records that are still in {1}: {2}. This one inserts them again, and each is then there twice.',
              started,
              org,
              counted(objects),
            ),
    );
  }
  if (mayHold.length > 0) {
    lines.push(
      last
        ? vscode.l10n.t(
            'The last run between these two orgs, started {0}, sent records it got no answer for, and {1} may hold them: {2}. This one inserts them again.',
            started,
            org,
            counted(mayHold),
          )
        : vscode.l10n.t(
            'An earlier run between these two orgs, started {0}, sent records it got no answer for, and {1} may hold them: {2}. This one inserts them again.',
            started,
            org,
            counted(mayHold),
          ),
    );
  }
  if (unread !== undefined) {
    lines.push(
      vscode.l10n.t(
        'Counted from what that run kept: {0} could not be asked which are still there ({1}).',
        org,
        unread,
      ),
    );
  }
  if (takeBack !== undefined) {
    lines.push(
      vscode.l10n.t(
        'To leave no second copy, cancel, then delete the records of that run from a terminal: {0}',
        takeBack,
      ),
    );
  } else if (module === 'autopilot') {
    // An Autopilot run is in no history a page removes it from.
    lines.push(
      vscode.l10n.t(
        'To leave no second copy, cancel, then delete those records in {0} itself.',
        org,
      ),
    );
  } else if (mayHold.length > 0) {
    lines.push(
      vscode.l10n.t(
        'To leave no second copy, cancel, then delete the records of that run from Results or the history, with “Sweep first” ticked, which looks for those no answer came for.',
      ),
    );
  } else {
    lines.push(
      vscode.l10n.t(
        'To leave no second copy, cancel, then remove that run from Results or the history, which deletes the records it created.',
      ),
    );
  }
  return lines;
}

/** The lines, none for a run known to make no second copy: each earlier run's, the last one's first. */
export function earlierCopiesQuestionLines(
  {
    earlierCopies,
    earlierRunsUnread,
    module,
    org,
  }: Pick<WriteConfirmation, 'earlierCopies' | 'earlierRunsUnread' | 'module' | 'org'>,
  saidAt: (at: Date) => string,
): string[] {
  const unreadRuns = earlierRunsUnread
    ? [
        vscode.l10n.t(
          'What an earlier Autopilot run created could not be read, in {0} ({1}): whether one already copied these records is not known. If one did, this run inserts them again, and each is then there twice.',
          earlierRunsUnread.path,
          whyUnread(earlierRunsUnread.reason),
        ),
      ]
    : [];
  if (!earlierCopies) return unreadRuns;
  return [
    ...[earlierCopies, ...(earlierCopies.olderRuns ?? [])].flatMap((run, index) =>
      runLines(run, index === 0, { module, org }, saidAt),
    ),
    ...unreadRuns,
  ];
}
