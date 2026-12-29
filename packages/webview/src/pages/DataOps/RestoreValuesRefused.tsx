import React from 'react';
import { useTranslation } from 'react-i18next';
import { valueRefusedOn, type ValueRefused } from '@sandforge/shared';

/**
 * The values a restore could not put back, as its answer lists them
 * (`DataOpsRollbackResponse.valuesRefused`); undefined when there is none, or
 * the answer does not list them in that shape.
 */
export function valuesRefusedOf(value: unknown): ValueRefused[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { fields } = value as { fields?: unknown };
  if (!Array.isArray(fields)) return undefined;
  const listed = fields.flatMap((entry: unknown) => {
    const { objectApiName, field, reason, count, ids } = (entry ?? {}) as Record<string, unknown>;
    return typeof objectApiName === 'string' &&
      typeof field === 'string' &&
      typeof count === 'number' &&
      count > 0
      ? [
          {
            objectApiName,
            field,
            reason: typeof reason === 'string' ? reason : '',
            count,
            ids: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [],
          },
        ]
      : [];
  });
  return listed.length > 0 ? listed : undefined;
}

export interface RestoreValuesRefusedProps {
  values: readonly ValueRefused[];
}

/**
 * The records a restore left short of a value the org no longer takes: per
 * field, their Ids and the org's own words, with what is left to do by hand.
 */
export const RestoreValuesRefused: React.FC<RestoreValuesRefusedProps> = ({ values }) => {
  const { t } = useTranslation();
  return (
    <div className="text-xs text-text-secondary" role="status" data-testid="restore-values-refused">
      <p>{t('dataops.restoreValuesRefused')}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {values.map((value) => (
          <li key={`${value.objectApiName}.${value.field} ${value.reason}`}>
            <span className="block font-mono wrap-break-word text-text-primary">
              {valueRefusedOn(value)}
            </span>
            {value.reason && <span className="block wrap-break-word">{value.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
};
