import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotPlanRequiredFields } from '@sandforge/shared';
import { formatNumber } from '../../../utils/formatters';

/**
 * The fields the target requires that the run of a plan does not write, or
 * that records of the source leave empty, as Review says them before Run: each with why, then the records that stay out
 * of the run for them, object by object, those under a refused one included,
 * and what keeps them. Nothing of a target that asks no more than the source
 * and could be asked. Run for real, a plan of 1,287 records named no field,
 * and its run wrote 2.
 */
export const RequiredInTarget: React.FC<{
  required: AutopilotPlanRequiredFields;
  /** The target, as the user knows it. */
  target: string;
}> = ({ required: { fields, heldBack, notRead = [], notCounted = [] }, target }) => {
  const { t } = useTranslation();
  if (fields.length === 0 && notRead.length === 0) return null;
  return (
    <div
      className="flex flex-col gap-2 p-3 rounded-sm border border-(--sf-border) bg-(--sf-bg-primary) text-xs"
      data-testid="step4-required-in-target"
      {...(fields.length > 0 ? { role: 'alert' } : {})}
    >
      <span className="text-sm font-medium text-text-primary">
        {t('autopilot.required.title', { target })}
      </span>
      {fields.length > 0 && (
        <>
          <p className="text-text-secondary">{t('autopilot.required.intro', { target })}</p>
          <ul className="flex flex-col gap-1 pl-3">
            {fields.map(({ objectApiName, field, reason, records, personAccountsOnly }) => (
              <li
                key={`${objectApiName}.${field}.${reason}`}
                className="flex flex-col gap-0.5"
                data-testid="step4-required-field"
              >
                <code className="font-mono font-semibold text-text-primary wrap-anywhere">
                  {`${objectApiName}.${field}`}
                </code>
                <span className="text-status-warning">
                  {t(`autopilot.required.${reason}`, { formatted: formatNumber(records), target })}
                </span>
                {personAccountsOnly && (
                  <span className="text-text-secondary">
                    {t('autopilot.required.personAccounts')}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <span className="font-medium text-text-primary">{t('autopilot.required.leftOut')}</span>
          <ul className="list-disc pl-6 text-text-primary" data-testid="step4-required-left-out">
            {heldBack.map(({ objectApiName, records, under }) => (
              <li key={objectApiName} className="wrap-anywhere">
                {under
                  ? t('autopilot.required.recordsUnder', {
                      object: objectApiName,
                      formatted: formatNumber(records),
                      parents: under.join(', '),
                    })
                  : t('autopilot.required.records', {
                      object: objectApiName,
                      formatted: formatNumber(records),
                    })}
              </li>
            ))}
          </ul>
          {notCounted.map(({ objectApiName, why }) => (
            <p key={objectApiName} className="text-text-secondary">
              {t('autopilot.required.notCounted', { object: objectApiName, reason: why })}
            </p>
          ))}
          <p className="text-text-secondary">{t('autopilot.required.keep', { target })}</p>
        </>
      )}
      {notRead.map(({ objectApiName, why }) => (
        <p
          key={objectApiName}
          className="text-status-warning"
          data-testid="step4-required-not-read"
        >
          {t('autopilot.required.notRead', { target, object: objectApiName, reason: why })}
        </p>
      ))}
    </div>
  );
};
