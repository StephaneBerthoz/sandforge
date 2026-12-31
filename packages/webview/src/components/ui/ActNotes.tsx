import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { RunNotice } from '@sandforge/shared';
import { actNotesWords } from '../../utils/actNotesWords';

/** Props for {@link ActNotes}. */
export interface ActNotesProps {
  /** What the act noted beside its counts. */
  notices: readonly RunNotice[];
  testId: string;
}

/**
 * What an act noted beside its counts, under its result: what it could not
 * read, keep or give back, and what is left to do. A note no page has words
 * for is shown as the act wrote it.
 */
export const ActNotes: React.FC<ActNotesProps> = ({ notices, testId }) => {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-1 text-xs text-text-primary"
      data-testid={testId}
    >
      <h3 id={headingId} className="text-xs font-semibold">
        {t('actNotes.title')}
      </h3>
      <ul className="ml-4 list-disc">
        {actNotesWords(notices, t).map((words) => (
          <li key={words}>{words}</li>
        ))}
      </ul>
    </section>
  );
};
