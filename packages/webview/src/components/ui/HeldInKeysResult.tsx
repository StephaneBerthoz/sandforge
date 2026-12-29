import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { HeldInKeys } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';

/** What {@link HeldInKeysLines} and {@link HeldInKeysResult} say. */
interface HeldInKeysProps {
  /** Per object and key, the records whose value holds personal data. */
  held: HeldInKeys;
}

/**
 * The keys a run in the mode everything wrote as read though personal data was
 * found in them, an External ID made of someone's name among them: each with
 * its records, why it stays, and what has it replaced. Names of fields and
 * counts alone: no value.
 */
export const HeldInKeysLines: React.FC<HeldInKeysProps> = ({ held }) => {
  const { t } = useTranslation();
  const keys = Object.entries(held).flatMap(([object, fields]) =>
    Object.entries(fields).map(([field, count]) => ({ object, field, count })),
  );
  if (keys.length === 0) return null;
  return (
    <>
      <ul className="flex flex-col gap-0.5" data-testid="held-in-keys-fields">
        {keys.map(({ object, field, count }) => (
          <li key={`${object}.${field}`} className="wrap-anywhere">
            {t('runResults.heldInKeys.line', {
              object,
              field,
              count,
              formatted: formatNumber(count),
            })}
          </li>
        ))}
      </ul>
      <p>{t('runResults.heldInKeys.why')}</p>
    </>
  );
};

/** The same, under its title, among the results of a run. */
export const HeldInKeysResult: React.FC<HeldInKeysProps> = ({ held }) => {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      data-testid="held-in-keys"
      className="rounded-sm border border-status-warning/40 px-4 py-2 text-xs text-text-secondary"
    >
      <h3 id={headingId} className="font-medium text-text-primary">
        {t('runResults.heldInKeys.title')}
      </h3>
      <div className="mt-0.5 flex flex-col gap-0.5">
        <HeldInKeysLines held={held} />
      </div>
    </section>
  );
};
