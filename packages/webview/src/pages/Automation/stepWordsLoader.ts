import type { TFunction } from 'i18next';
import { withEnglish } from '../../i18n/englishNamespaces';
import { loadOnce } from '../../utils/loadOnce';

/**
 * What a step says is told by the words of every module a pipeline runs: more
 * than the page parses before it paints, so fetched by the first step drawn.
 */
export const loadStepWords = loadOnce(
  withEnglish(
    () => import('./stepSaid'),
    [
      'automationMute',
      'checkpoint',
      'common-rowNote',
      'dataops',
      'dataops-acts',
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
 * Runs `then` with how a step's text is said: at once when its words are in,
 * else once they are, or with the text as it came when they could not be
 * fetched. For a run that ends outside a render.
 */
export function whenStepText(t: TFunction, then: (say: (text: string) => string) => void): void {
  loadStepWords().then(
    (words) => then((text) => words.stepText(t, text)),
    () => then((text) => text),
  );
}
