import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeConfig, ForgeOwnersChoice } from '@sandforge/shared';
import { clonesFromRecords } from './forgeRunConfig';

/**
 * The choice a run makes when none is given (`ForgeConfig.owners`): a clone of
 * a record or of a query's records gives its records the user it writes as, a
 * clone of whole tables or of the whole org keeps the owners the target holds
 * under their Id — what each always did.
 */
export function defaultOwnersOf(
  config: Pick<ForgeConfig, 'inputMode' | 'recordId' | 'soqlQuery' | 'queryScope'>,
): ForgeOwnersChoice {
  return clonesFromRecords(config) ? 'me' : 'same';
}

/** Props for {@link ReviewOwnersChoice}. */
export interface ReviewOwnersChoiceProps {
  config: ForgeConfig;
  /** Keep `owners` with the run. */
  onChoose: (owners: ForgeOwnersChoice) => void;
}

/**
 * Whose the records go in as past the owners mapped below: the same user or
 * queue the target holds, or the user the run writes as. The run's default
 * is checked, and marked so, until another is chosen; the hint says what
 * "the same" is for this kind of run.
 */
export const ReviewOwnersChoice: React.FC<ReviewOwnersChoiceProps> = ({ config, onChoose }) => {
  const { t } = useTranslation();
  const id = useId();
  const fallback = defaultOwnersOf(config);
  const chosen = config.owners ?? fallback;
  const options: ReadonlyArray<{ value: ForgeOwnersChoice; label: string }> = [
    { value: 'same', label: t('forgeRun.controls.ownersChoice.same') },
    { value: 'me', label: t('forgeRun.controls.ownersChoice.me') },
  ];
  return (
    <fieldset data-testid="controls-owners-choice" className="flex flex-col gap-1">
      <legend className="font-medium text-text-primary">
        {t('forgeRun.controls.ownersChoice.legend')}
      </legend>
      {options.map(({ value, label }) => (
        <label
          key={value}
          htmlFor={`${id}-${value}`}
          className="flex items-center gap-2 text-text-primary"
        >
          <input
            id={`${id}-${value}`}
            type="radio"
            name={`${id}-owners`}
            value={value}
            data-testid={`controls-owners-${value}`}
            checked={chosen === value}
            onChange={() => onChoose(value)}
          />
          <span>
            {label}
            {value === fallback && ` ${t('forgeRun.controls.ownersChoice.default')}`}
          </span>
        </label>
      ))}
      <p className="text-text-secondary" data-testid="controls-owners-choice-hint">
        {t(
          clonesFromRecords(config)
            ? 'forgeRun.controls.ownersChoice.hintRecords'
            : 'forgeRun.controls.ownersChoice.hintTables',
        )}
      </p>
    </fieldset>
  );
};
