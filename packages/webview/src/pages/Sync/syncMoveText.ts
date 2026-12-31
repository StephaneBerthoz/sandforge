import type { TFunction } from 'i18next';
import type { SyncWriteOrderMove } from '@sandforge/shared';

/**
 * Why a run writes an object after another, as the Review step and the
 * simulation say it: a lookup of its own names one, or the platform writes the
 * tasks of the run's emails, or the posts of a feed, which the run links to
 * once what they are of is in.
 */
export function moveText(t: TFunction, move: SyncWriteOrderMove): string {
  if (move.why === 'emailTasks') {
    return t('sync.reviewObjects.afterTheirEmail', { parent: move.after });
  }
  if (move.why === 'feedPosts') {
    return t('sync.reviewObjects.afterWhatItTellsOf', { parent: move.after });
  }
  return t('sync.reviewObjects.after', { parent: move.after, field: move.field });
}
