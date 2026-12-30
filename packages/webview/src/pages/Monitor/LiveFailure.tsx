import React, { useEffect, useState } from 'react';
import i18n from 'i18next';
import { useTranslation } from 'react-i18next';
import { withEnglish } from '../../i18n/englishNamespaces';
import { loadOnce } from '../../utils/loadOnce';
import { runFileStopWords } from '../../utils/runFileStop';

type RefusalWords = typeof import('./liveRefusal');

const loadLiveRefusal = loadOnce(
  withEnglish(
    () => import('./liveRefusal'),
    ['checkpoint', 'dataops', 'dataops-acts', 'dataopsEmpty', 'refusals', 'runNotes'],
  ),
);

/**
 * Why a run of Live Operations failed, or stopped before its end by itself, in
 * the interface language: as it came for what an org answered, and until the
 * words of a refusal are in. They are of every act that deletes or rewinds,
 * more than Monitor needs to paint, and in English they are the sentence itself.
 */
export const LiveFailure: React.FC<{ text: string }> = ({ text }) => {
  const { t } = useTranslation();
  const [words, setWords] = useState<RefusalWords>();
  const said = runFileStopWords(t, text);
  const wanted = said === text && (i18n.resolvedLanguage ?? i18n.language) !== 'en';
  useEffect(() => {
    if (!wanted || words) return undefined;
    let shown = true;
    loadLiveRefusal().then(
      (loaded) => {
        if (shown) setWords(loaded);
      },
      () => undefined,
    );
    return () => {
      shown = false;
    };
  }, [wanted, words]);
  return <>{(wanted && words?.liveRefusalText(t, text)) || said}</>;
};
