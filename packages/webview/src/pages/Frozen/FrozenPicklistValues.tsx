import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { FrozenPicklistValuesRewritten } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link FrozenPicklistValues}. */
export interface FrozenPicklistValuesProps {
  /** The picklist values the target does not take, per field. */
  rewritten: readonly FrozenPicklistValuesRewritten[];
  /** Said by a simulation, of records nothing has written yet. */
  planned?: boolean;
}

/** The line of a field, by what does not take its value and by what stands there now. */
const LINE_KEYS = {
  global: {
    leftOut: 'frozen.picklistValues.notListedLeftOut',
    replaced: 'frozen.picklistValues.notListedReplaced',
  },
  'record-type': {
    leftOut: 'frozen.picklistValues.notOfTypeLeftOut',
    replaced: 'frozen.picklistValues.notOfTypeReplaced',
  },
  empty: {
    leftOut: 'frozen.picklistValues.emptyFilled',
    replaced: 'frozen.picklistValues.emptyFilled',
  },
} as const;

/** What is said once of the lines, by what did not take the values. */
const HINT_KEYS = {
  refused: { done: 'frozen.picklistValues.hint', planned: 'frozen.picklistValues.plannedHint' },
  empty: {
    done: 'frozen.picklistValues.emptyHint',
    planned: 'frozen.picklistValues.plannedEmptyHint',
  },
} as const;

/**
 * The picklist values a load of a frozen dataset, or a replay of a checkpoint,
 * does not write as it read them: per field, how many records held one the
 * target's list lacks or their record type does not take, and whether they go
 * in without it or with another; and how many held none in a picklist the
 * target requires, with the value they are given. The records are in, so no
 * count of them says it. No value read is shown.
 */
export const FrozenPicklistValues: React.FC<FrozenPicklistValuesProps> = ({
  rewritten,
  planned = false,
}) => {
  const { t } = useTranslation();
  const headingId = useId();
  if (rewritten.length === 0) return null;
  const when = planned ? 'planned' : 'done';
  const hints = [
    ...(rewritten.some(({ scope }) => scope !== 'empty') ? [HINT_KEYS.refused[when]] : []),
    ...(rewritten.some(({ scope }) => scope === 'empty') ? [HINT_KEYS.empty[when]] : []),
  ];
  return (
    <section
      aria-labelledby={headingId}
      className="text-[11px] text-text-secondary"
      data-testid="frozen-picklist-values"
    >
      <h4 id={headingId} className="text-xs font-medium text-text-primary">
        {t(planned ? 'frozen.picklistValues.plannedTitle' : 'frozen.picklistValues.title')}
      </h4>
      {hints.map((hint) => (
        <p key={hint}>{t(hint)}</p>
      ))}
      <ul className="mt-0.5 flex flex-col gap-0.5">
        {rewritten.map(({ objectApiName, field, scope, records, replacedWith }) => (
          <li
            key={`${objectApiName}.${field}|${scope}|${replacedWith ?? ''}`}
            data-testid="frozen-picklist-values-row"
          >
            {t(LINE_KEYS[scope][replacedWith === undefined ? 'leftOut' : 'replaced'], {
              field: `${objectApiName}.${field}`,
              count: records,
              formatted: formatNumber(records),
              value: replacedWith,
            })}
          </li>
        ))}
      </ul>
    </section>
  );
};
