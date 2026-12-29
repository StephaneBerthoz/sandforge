import React from 'react';
import { useTranslation } from 'react-i18next';
import { translateError } from '@sandforge/shared';
import { ErrorExplanation } from '../../components/ui/ErrorExplanation';
import { syncNoteText } from '../../utils/syncNotes';

/** Props for {@link SyncNoteLines}. */
export interface SyncNoteLinesProps {
  /** What the run notes of an object, as it wrote it. */
  notes: readonly string[];
  testId: string;
}

/** What a run notes of an object, each in the language of the panel. */
export const SyncNoteLines: React.FC<SyncNoteLinesProps> = ({ notes, testId }) => {
  const { t } = useTranslation();
  return (
    <ul className="mt-1 flex flex-col gap-1 text-xs text-text-primary" data-testid={testId}>
      {notes.map((note, index) => {
        const hint = translateError(note);
        return (
          <li key={index} className="wrap-break-word">
            {syncNoteText(t, note)}
            {hint && <ErrorExplanation hint={hint} />}
          </li>
        );
      })}
    </ul>
  );
};
