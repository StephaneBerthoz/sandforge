import React from 'react';
import { useTranslation } from 'react-i18next';
import type { LinkedWithoutField } from '@sandforge/shared';
import { useRunNoteText } from '../../utils/useRunNotes';

/** Props for {@link LinkedWithoutLines}. */
export interface LinkedWithoutLinesProps {
  /** The fields records were linked without, each with the object of its records. */
  left: ReadonlyArray<LinkedWithoutField & { objectApiName: string }>;
}

/**
 * The records linked to the ones Salesforce wrote in place of the source's,
 * and left without a field of the source's: the invitation of an event's own
 * contact, its answer. Every record is in, so nothing else says what is missing.
 */
export const LinkedWithoutLines: React.FC<LinkedWithoutLinesProps> = ({ left }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  if (left.length === 0) return null;
  return (
    <ul
      className="space-y-0.5 text-xs text-status-warning"
      role="status"
      data-testid="linked-without"
    >
      {left.map(({ objectApiName, field, records, why, refusal }) => (
        <li key={`${objectApiName} ${field} ${why} ${refusal ?? ''}`}>
          {t(`runResults.linkedWithout.${why}`, { count: records, object: objectApiName, field })}
          {refusal !== undefined && (
            <>
              {` ${t('runResults.targetWords')} `}
              <span className="font-mono wrap-break-word">{noteText(refusal)}</span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
};
