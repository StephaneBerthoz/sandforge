import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeParentsLeftAlone as LeftAloneEntry } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link ForgeParentsLeftAlone}. */
export interface ForgeParentsLeftAloneProps {
  /** The parents that stand alone in the target, by object; nothing is said without any. */
  entries: readonly LeftAloneEntry[] | undefined;
  /** Whether the run was a simulation, which leaves none and would. */
  simulation: boolean;
}

/**
 * The parents the clone brought along for records the target then refused:
 * nothing it wrote needs them, and a contact among them is a person nobody
 * chose. Named by id, with the button that deletes them.
 */
export const ForgeParentsLeftAlone: React.FC<ForgeParentsLeftAloneProps> = ({
  entries,
  simulation,
}) => {
  const { t } = useTranslation();
  if (!entries || entries.length === 0) return null;
  return (
    <div
      className="rounded-sm border border-(--sf-warning) px-4 py-2 text-xs text-status-warning"
      role="status"
      data-testid="forge-results-parents-left-alone"
    >
      <p className="font-medium">
        {t(simulation ? 'forgeRun.parentsLeftAlone.would' : 'forgeRun.parentsLeftAlone.title')}
      </p>
      <p className="mt-1">
        {simulation
          ? t('forgeRun.parentsLeftAlone.wouldHint')
          : t('forgeRun.parentsLeftAlone.hint', { remove: t('forge.history.remove') })}
      </p>
      <ul className="mt-1 space-y-0.5">
        {entries.map(({ objectApiName, rows, ids }) => {
          const more = rows - ids.length;
          const named =
            more > 0
              ? [...ids, t('forgeRun.parentsLeftAlone.more', { formatted: formatNumber(more) })]
              : ids;
          return (
            <li
              key={objectApiName}
              className="break-words"
              data-testid={`forge-results-parents-left-alone-${objectApiName}`}
            >
              <span className="font-mono text-text-primary">{objectApiName}</span>{' '}
              {t('forgeRun.parentsLeftAlone.records', {
                count: rows,
                formatted: formatNumber(rows),
                ids: named.join(', '),
              })}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/** The same, as a section of the report the page copies: nothing when none stands alone. */
export function parentsLeftAloneReportLines(
  entries: readonly LeftAloneEntry[] | undefined,
  simulation: boolean,
): string[] {
  if (!entries || entries.length === 0) return [];
  return [
    '',
    `## ${simulation ? 'Parents That Would Be Left Alone' : 'Parents Left Alone'} in the Target`,
    '',
    '| Object | Records | Ids |',
    '|--------|---------|-----|',
    ...entries.map(({ objectApiName, rows, ids }) => {
      const more = rows - ids.length;
      return `| ${objectApiName} | ${String(rows)} | ${ids.join(', ')}${more > 0 ? `, and ${String(more)} more` : ''} |`;
    }),
  ];
}
