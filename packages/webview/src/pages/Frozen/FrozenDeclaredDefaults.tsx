import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link FrozenDeclaredDefaults}. */
export interface FrozenDeclaredDefaultsProps {
  /** The defaults the configuration declares, and how many records each fills. */
  defaults: ReadonlyArray<{ objectApiName: string; field: string; affectedRecords: number }>;
  testId: string;
}

/**
 * The defaults declared in the configuration that a load, or a replay, gives
 * to records that leave a required field empty: which fields, and how many
 * records each fills. Said of a simulation as of a run that ended.
 */
export const FrozenDeclaredDefaults: React.FC<FrozenDeclaredDefaultsProps> = ({
  defaults,
  testId,
}) => {
  const { t } = useTranslation();
  if (defaults.length === 0) return null;
  return (
    <p className="text-[11px] text-text-secondary" data-testid={testId}>
      {t('frozen.preview.defaults', {
        fields: defaults
          .map((d) => `${d.objectApiName}.${d.field} (${formatNumber(d.affectedRecords)})`)
          .join(', '),
      })}
    </p>
  );
};
