import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeOrphanParentsCopied as BroughtEntry } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link ForgeOrphanParentsCopied}. */
export interface ForgeOrphanParentsCopiedProps {
  /** The parents the run copied from outside it, by object; nothing is said without any. */
  entries: readonly BroughtEntry[] | undefined;
  /** Whether the run was a simulation, which creates none and would. */
  simulation: boolean;
}

/**
 * The records Auto-fetch parents brought along from outside the clone, by
 * object: created with the others, and chosen by nobody — a contact copied for
 * a relation carries a person's name.
 */
export const ForgeOrphanParentsCopied: React.FC<ForgeOrphanParentsCopiedProps> = ({
  entries,
  simulation,
}) => {
  const { t } = useTranslation();
  if (!entries || entries.length === 0) return null;
  return (
    <div
      className="rounded-sm border border-subtle px-4 py-2 text-xs text-text-secondary"
      role="status"
      data-testid="forge-results-orphan-parents-copied"
    >
      <p className="font-medium text-text-primary">
        {t(
          simulation ? 'forgeRun.orphanParentsCopied.would' : 'forgeRun.orphanParentsCopied.title',
        )}
      </p>
      <p className="mt-1">{t('forgeRun.orphanParentsCopied.hint')}</p>
      <ul className="mt-1 space-y-0.5">
        {entries.map(({ objectApiName, rows }) => (
          <li
            key={objectApiName}
            data-testid={`forge-results-orphan-parents-copied-${objectApiName}`}
          >
            <span className="font-mono text-text-primary">{objectApiName}</span>{' '}
            {t('forgeRun.orphanParentsCopied.records', {
              count: rows,
              formatted: formatNumber(rows),
            })}
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The same, as a section of the report the page copies: nothing when none came along. */
export function orphanParentsCopiedReportLines(
  entries: readonly BroughtEntry[] | undefined,
  simulation: boolean,
): string[] {
  if (!entries || entries.length === 0) return [];
  return [
    '',
    `## ${simulation ? 'Would Be Brought' : 'Brought'} Along as Missing Parents`,
    '',
    '| Object | Records |',
    '|--------|---------|',
    ...entries.map(({ objectApiName, rows }) => `| ${objectApiName} | ${String(rows)} |`),
  ];
}
