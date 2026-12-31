import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { withEnglish } from '../../i18n/englishNamespaces';
import { notInEnglish } from '../../utils/interfaceLanguage';
import { loadOnce, useLoaded, type Thenable } from '../../utils/loadOnce';
import { runFileStopWords } from '../../utils/runFileStop';

type StepWords = typeof import('../Automation/stepSaid');

/**
 * What stops a run of Sync comes from every gate it goes through — its
 * storage, its checkpoint, the automation it mutes, the emails it would send —
 * and a pipeline's step says each: its words, with the English this page does
 * not hold.
 */
export const loadRunErrorWords = loadOnce(
  withEnglish(
    () => import('../Automation/stepSaid'),
    [
      'automation',
      'checkpoint',
      'common-rowNote',
      'dataops',
      'dataops-acts',
      'refusals',
      'removalReasons',
      'runNotes',
      'stepWords',
      'syncNotes',
    ],
  ),
);

/** Nothing stopped the run, or the page speaks the words it was told in: no other is fetched. */
const asItCame = (): Thenable<StepWords> => ({ then: () => undefined });

/**
 * Why a run ended as it did, in the interface language: as the run wrote it
 * until its words are in, or when they could not be fetched. Undefined for a
 * run that says nothing.
 */
export function useRunErrorText(error: string | undefined): string | undefined {
  const { t } = useTranslation();
  const wanted = Boolean(error) && notInEnglish();
  const words = useLoaded(wanted ? loadRunErrorWords : asItCame);
  return useMemo(() => {
    if (!error) return error;
    // A run its own file stopped has its sentence in the shell's words.
    const said = runFileStopWords(t, error);
    return said === error && wanted && words ? words.stepText(t, error) : said;
  }, [error, t, wanted, words]);
}
