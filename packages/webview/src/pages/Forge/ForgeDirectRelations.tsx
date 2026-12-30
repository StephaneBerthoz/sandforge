import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeDirectRelations as DirectRelationsSaid } from '@sandforge/shared';
import { useRunNoteText } from '../../utils/useRunNotes';

/** Props for {@link ForgeDirectRelations}. */
export interface ForgeDirectRelationsProps {
  /** What the run did with the relations the platform makes; nothing is said without it. */
  said: DirectRelationsSaid | undefined;
  /**
   * Whether the run leaves the relation of a contact the target held as it
   * is, as a load does; otherwise it gives it the fields it holds empty.
   */
  leavesHeld?: boolean;
}

/** Whether the run had something to give, or to say, of the relations it linked. */
export const saysSomething = (said: DirectRelationsSaid | undefined): said is DirectRelationsSaid =>
  said !== undefined &&
  (said.given > 0 ||
    said.wouldGive !== undefined ||
    said.refusal !== undefined ||
    said.without !== undefined ||
    said.kept !== undefined);

/**
 * The relations of contacts with their own accounts, in an org with Contacts
 * to Multiple Accounts: the platform makes each with its contact, active and
 * with no role, and the clone links to it and gives it the source's fields.
 * How many, what each kept of its own, and what the target refused.
 */
export const ForgeDirectRelations: React.FC<ForgeDirectRelationsProps> = ({ said, leavesHeld }) => {
  const { t } = useTranslation();
  const noteText = useRunNoteText();
  if (!saysSomething(said)) return null;
  const { records, given, refusal, without, kept, wouldGive } = said;
  /** The target's words, or the run's own reason, after a line that names them. */
  const words = (told: string | undefined): React.ReactNode =>
    told === undefined ? null : (
      <>
        {` ${t('runResults.targetWords')} `}
        <span className="font-mono wrap-break-word">{noteText(told)}</span>
      </>
    );
  return (
    <div
      className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
      role="status"
      data-testid="forge-results-direct-relations"
    >
      <p className="font-medium text-text-primary">{t('runResults.directRelations.title')}</p>
      <ul className="mt-1 space-y-0.5">
        <li>
          {wouldGive
            ? t('runResults.directRelations.wouldGive', {
                count: records,
                given: wouldGive.records,
                fields: wouldGive.fields.join(', '),
              })
            : t('runResults.directRelations.given', { count: records, given })}
          {words(refusal)}
        </li>
        {without && (
          <li className="text-status-warning">
            {t('runResults.directRelations.without', {
              count: without.records,
              fields: without.fields.join(', '),
            })}
            {words(without.refusal)}
          </li>
        )}
        {kept && (
          <li>
            {t(
              leavesHeld
                ? 'runResults.directRelations.keptHeld'
                : 'runResults.directRelations.kept',
              {
                count: kept.records,
                fields: kept.fields.join(', '),
              },
            )}
          </li>
        )}
      </ul>
    </div>
  );
};
