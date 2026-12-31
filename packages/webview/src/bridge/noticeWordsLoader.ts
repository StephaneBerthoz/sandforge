import type { TFunction } from 'i18next';
import { withEnglish } from '../i18n/englishNamespaces';
import { loadOnce } from '../utils/loadOnce';

/**
 * What a run says when it ends, in a notification: the words of a pipeline's
 * step, with the English no page may have loaded yet, for a run ends whatever
 * the page shown.
 */
export const loadNoticeWords = loadOnce(
  withEnglish(
    () => import('../pages/Automation/stepSaid'),
    [
      'automation',
      'automationMute',
      'checkpoint',
      'common-rowNote',
      'dataops',
      'dataops-acts',
      'errors-told',
      'refusals',
      'removalReasons',
      'runNotes',
      'runResults-written',
      'stepWords',
      'sync',
      'sync-results',
      'syncNotes',
    ],
  ),
);

/**
 * Runs `then` with how what a run said is told, once its words are in, or
 * with the text as it came when they could not be fetched.
 */
export function whenNoticeText(t: TFunction, then: (say: (text: string) => string) => void): void {
  loadNoticeWords().then(
    (words) => then((text) => words.stepText(t, text)),
    () => then((text) => text),
  );
}
