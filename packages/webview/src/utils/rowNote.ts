import { rowNoteWords } from '@sandforge/shared';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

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
