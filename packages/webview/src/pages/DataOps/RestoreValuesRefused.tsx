import React from 'react';
import { useTranslation } from 'react-i18next';
import { valueRefusedOn, type ValueLeftOut, type ValueRefused } from '@sandforge/shared';
import { withoutItsStatement } from '../../utils/quotedStatement';

/** Why the restore sent no record a value, as its answer codes it. */
const LEFT_OUT: Record<ValueLeftOut, string> = {
  notWritable: 'dataops.restoreLeftOut.notWritable',
  notInOrg: 'dataops.restoreLeftOut.notInOrg',
  notCompared: 'dataops.restoreLeftOut.notCompared',
  standardPrice: 'dataops.restoreLeftOut.standardPrice',
};

function leftOutOf(value: unknown): ValueLeftOut | undefined {
  return typeof value === 'string' && value in LEFT_OUT ? (value as ValueLeftOut) : undefined;
}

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
    const said = (entry ?? {}) as Record<string, unknown>;
    const { objectApiName, field, reason, count, ids } = said;
    const leftOut = leftOutOf(said.leftOut);
    return typeof objectApiName === 'string' &&
      typeof field === 'string' &&
      typeof count === 'number' &&
      count > 0
      ? [
          {
            objectApiName,
            field,
            reason: typeof reason === 'string' ? reason : '',
            ...(leftOut ? { leftOut } : {}),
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

/** Values under one heading: per field, the records' Ids, and why, unless the heading says it. */
const Listed: React.FC<RestoreValuesRefusedProps & { title: string; saysWhy?: true }> = ({
  title,
  values,
  saysWhy,
}) => {
  const { t } = useTranslation();
  return (
    <>
      <p>{title}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {values.map((value) => {
          const why = value.leftOut ? t(LEFT_OUT[value.leftOut]) : value.reason;
          return (
            <li
              key={`${value.objectApiName}.${value.field} ${value.leftOut ?? ''} ${value.reason}`}
            >
              <span className="block font-mono wrap-break-word text-text-primary">
                {valueRefusedOn(value)}
              </span>
              {why && !saysWhy && (
                <span className="block wrap-break-word">{withoutItsStatement(why)}</span>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
};

/**
 * The records a restore left short of a value: those the org no longer takes,
 * per field, their Ids and the org's own words, with what is left to do by
 * hand; those of a field the restore writes on none, with why; and the prices
 * that take the amount of the org's standard one.
 */
export const RestoreValuesRefused: React.FC<RestoreValuesRefusedProps> = ({ values }) => {
  const { t } = useTranslation();
  const refused = values.filter((value) => value.leftOut === undefined);
  const prices = values.filter((value) => value.leftOut === 'standardPrice');
  const leftOut = values.filter((value) => value.leftOut && !prices.includes(value));
  return (
    <div
      className="flex flex-col gap-2 text-xs text-text-secondary"
      role="status"
      data-testid="restore-values-refused"
    >
      {refused.length > 0 && (
        <div>
          <Listed title={t('dataops.restoreValuesRefused')} values={refused} />
        </div>
      )}
      {leftOut.length > 0 && (
        <div data-testid="restore-values-left-out">
          <Listed title={t('dataops.restoreValuesLeftOut')} values={leftOut} />
        </div>
      )}
      {prices.length > 0 && (
        <div data-testid="restore-prices-at-standard">
          <Listed title={t(LEFT_OUT.standardPrice)} values={prices} saysWhy />
        </div>
      )}
    </div>
  );
};
