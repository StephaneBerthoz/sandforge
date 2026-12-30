import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { withEnglish } from '../i18n/englishNamespaces';
import { loadOnce, useLoaded } from './loadOnce';
import { rowNoteText } from './rowNote';

/**
 * What every other sentence of a run is told by, and their words: more than a
 * page parses before it paints, so fetched by the first results drawn.
 */
export const loadRunNotes = loadOnce(
  withEnglish(() => import('./runNotes'), ['runNotes', 'runResults', 'runResults-written']),
);

/**
 * How a results page says a line of a run: in the interface language when the
 * run wrote it (`runNoteText`), and as it came until the sentences are in or
 * when they could not be fetched, the notes of a row aside.
 */
export function useRunNoteText(): (text: string) => string {
  const { t } = useTranslation();
  const notes = useLoaded(loadRunNotes);
  return useMemo(
    () =>
      (text: string): string =>
        notes ? notes.runNoteText(t, text) : rowNoteText(t, text),
    [notes, t],
  );
}

/**
 * How a results page says what a line is about, in the interface language when
 * the run named it itself (`runTitleText`), and as it came until its words are
 * in or when they could not be fetched.
 */
export function useRunTitleText(): (text: string) => string {
  const { t } = useTranslation();
  const notes = useLoaded(loadRunNotes);
  return useMemo(
    () =>
      (text: string): string =>
        notes ? notes.runTitleText(t, text) : text,
    [notes, t],
  );
}
