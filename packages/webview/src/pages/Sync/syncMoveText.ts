import type { TFunction } from 'i18next';
import type { SyncWriteOrderMove } from '@sandforge/shared';

/**
 * Why a run writes an object after another, as the Review step and the
 * simulation say it: a lookup of its own names one, or the platform writes the
 * tasks of the run's emails, which the run links to once their emails are in.
 */
export function moveText(t: TFunction, move: SyncWriteOrderMove): string {
  return move.why === 'emailTasks'
    ? t('sync.reviewObjects.afterTheirEmail', { parent: move.after })
    : t('sync.reviewObjects.after', { parent: move.after, field: move.field });
}
