import React from 'react';
import { useTranslation } from 'react-i18next';
import type { EmailRelationMissing } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link EmailRelationsUntied}. */
export interface EmailRelationsUntiedProps {
  /** How many relations of emails are tied to nobody; nothing is shown for none. */
  count?: number;
  /**
   * What was missing to tie them; before a run, that no match was found for
   * them (`planned`), or that none may be, of those among the records to write
   * (`mayBe`).
   */
  missing?: EmailRelationMissing | 'planned' | 'mayBe';
  /** Test id of the line. */
  testId: string;
  /** Classes of the line. */
  className?: string;
}

/**
 * Of the records left to the platform, the relations of emails that named a
 * contact, a lead or a user and are tied to nobody: the email is there, and
 * shows on no record of the person it went to. Counted with the others alone,
 * they read as what the platform writes itself in any case. Those whose email
 * does not hold their address (`address`) are not among them: nothing writes
 * them, which is said with how to have them.
 */
export const EmailRelationsUntied: React.FC<EmailRelationsUntiedProps> = ({
  count = 0,
  missing = 'target',
  testId,
  className = 'text-xs text-text-secondary',
}) => {
  const { t } = useTranslation();
  if (count <= 0) return null;
  return (
    <span className={className} data-testid={testId}>
      {t(UNTIED_KEYS[missing], { count: formatNumber(count) })}
    </span>
  );
};

/** What is said of them, by what was missing. */
const UNTIED_KEYS: Readonly<Record<NonNullable<EmailRelationsUntiedProps['missing']>, string>> = {
  target: 'runResults.emailRelationsUntied.target',
  dataset: 'runResults.emailRelationsUntied.dataset',
  type: 'runResults.emailRelationsUntied.type',
  address: 'runResults.emailRelationsUntied.address',
  planned: 'runResults.emailRelationsUntied.planned',
  mayBe: 'runResults.emailRelationsUntied.mayBe',
};
