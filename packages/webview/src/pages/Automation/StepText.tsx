import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLoaded } from '../../utils/loadOnce';
import { loadStepWords } from './stepWordsLoader';

/**
 * What a step did, would do or was refused for, in the interface language: as
 * the run wrote it until its words are in, or when they could not be fetched.
 */
export const StepText: React.FC<{ text: string }> = ({ text }) => {
  const { t } = useTranslation();
  const words = useLoaded(loadStepWords);
  // A run is drawn again at each step that moves, its texts the same.
  return <>{useMemo(() => words?.stepText(t, text) ?? text, [words, t, text])}</>;
};
