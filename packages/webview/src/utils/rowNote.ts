import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { rowNoteWords } from '@sandforge/shared';
import { withEnglish } from '../i18n/englishNamespaces';
import { loadOnce, useLoaded } from './loadOnce';

/** Translates a key in the interface language. */
export type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * A line under a refused row, in the interface language when the run wrote it:
 * the row went again for a lock, or without what the target had refused, or
 * why it did not. What the target said, before the note or in it, stays as it
 * came: it is in the language of the org's user.
 *
 * @param t - The page's translator.
 * @param text - The line as the run wrote it.
 */
export function rowNoteText(t: Translate, text: string): string {
  const said = rowNoteWords(text);
  if (said === undefined) return text;
  const note = [said, ...(said.then ?? [])].map(({ key, params }) => t(key, params)).join(' ');
  if (said.after === undefined) return note;
  return `${rowNoteText(t, said.after.text)}${said.after.joint}${note}`;
}

/**
 * What every other sentence of a run is told by, and their words: more than a
 * page parses before it paints, so fetched by the first results drawn.
 */
export const loadRunNotes = loadOnce(withEnglish(() => import('./runNotes'), ['runNotes']));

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
