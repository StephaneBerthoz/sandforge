import React from 'react';
import { useTranslation } from 'react-i18next';

/** Props for {@link PersonObjectsLine}. */
export interface PersonObjectsLineProps {
  /** The objects whose own fields say that their records are people; nothing is said of none. */
  objects: readonly string[] | undefined;
  /** Test id of the line. */
  testId: string;
  className?: string;
}

/**
 * The objects an admin added whose `Name` a run that anonymizes everything
 * replaces as a person's: a first or last name, a birthdate, a personal email
 * or phone beside it says so, and nothing else on the page would.
 */
export const PersonObjectsLine: React.FC<PersonObjectsLineProps> = ({
  objects = [],
  testId,
  className = 'text-xs text-text-secondary',
}) => {
  const { t } = useTranslation();
  if (objects.length === 0) return null;
  return (
    <p className={className} data-testid={testId}>
      {t('runResults.personObjects', {
        count: objects.length,
        fields: objects.map((object) => `${object}.Name`).join(', '),
      })}
    </p>
  );
};
