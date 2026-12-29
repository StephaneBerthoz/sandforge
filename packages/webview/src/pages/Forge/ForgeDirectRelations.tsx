import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeDirectRelations as DirectRelationsSaid } from '@sandforge/shared';
import { reportCell } from './forgeResultsExport';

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
const saysSomething = (said: DirectRelationsSaid | undefined): said is DirectRelationsSaid =>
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
  if (!saysSomething(said)) return null;
  const { records, given, refusal, without, kept, wouldGive } = said;
  /** The target's words, after a line that names them. */
  const words = (told: string | undefined): React.ReactNode =>
    told === undefined ? null : (
      <>
        {` ${t('runResults.targetWords')} `}
        <span className="font-mono wrap-break-word">{told}</span>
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

/** The same, as a section of the report the page copies. */
export function directRelationsReportLines(said: DirectRelationsSaid | undefined): string[] {
  if (!saysSomething(said)) return [];
  const { records, given, refusal, without, kept, wouldGive } = said;
  const row = (what: string, count: number, detail: string): string =>
    `| ${what} | ${String(count)} | ${reportCell(detail)} |`;
  return [
    '',
    '## Relations of Contacts With Their Own Accounts',
    '',
    '| | Records | Detail |',
    '|--|---------|--------|',
    row('Linked to the one the platform makes', records, ''),
    ...(wouldGive
      ? [row("Would be given the source's fields", wouldGive.records, wouldGive.fields.join(', '))]
      : [row("Given the source's fields", given, '')]),
    ...(refusal !== undefined ? [row('Refused', records - given, refusal)] : []),
    ...(without
      ? [
          row(
            'Given without a field the target refused',
            without.records,
            `${without.fields.join(', ')}: ${without.refusal}`,
          ),
        ]
      : []),
    ...(kept ? [row('Keep their own value', kept.records, kept.fields.join(', '))] : []),
  ];
}
