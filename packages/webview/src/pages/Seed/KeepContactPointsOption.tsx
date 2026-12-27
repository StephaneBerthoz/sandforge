import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../theme';

/** Props of {@link KeepContactPointsOption}. */
export interface KeepContactPointsOptionProps {
  /** Whether the run writes the email addresses and phone numbers as it reads them. */
  checked: boolean;
  /** Told the box's new state. */
  onChange: (keep: boolean) => void;
  /** What the run does while the box is off, in its own words: said under it. */
  hint: string;
  /** What the run does once it is ticked, where no source is copied; absent, the words of a copy. */
  warning?: string;
  /** The box's test id; the warning under it once ticked is `${testId}-warning`. */
  testId: string;
  /** The test id of the whole option. */
  containerTestId: string;
  className?: string;
}

/**
 * Keep emails and phone numbers as they are, off unless ticked: every email
 * address goes in under `.invalid` and every phone number as a fictional one,
 * as Forge, Sync and Autopilot write them. A clone from an org and a CSV
 * import of Seed offer it before they write; each copied them as read, and
 * the target's flows and email alerts reached the real people behind them. A
 * template offers it for those it sets itself (`TemplateContactPointsOption`).
 * Ticked, a warning says so, and the box is described by it.
 */
export const KeepContactPointsOption: React.FC<KeepContactPointsOptionProps> = ({
  checked,
  onChange,
  hint,
  warning,
  testId,
  containerTestId,
  className,
}) => {
  const { t } = useTranslation();
  const hintId = useId();
  const warningId = useId();
  return (
    <div className={cn('flex flex-col gap-1', className)} data-testid={containerTestId}>
      <label className="flex items-start gap-2 text-xs text-(--sf-text-primary)">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={checked ? warningId : hintId}
          data-testid={testId}
        />
        <span>{t('runResults.contactPoints.keep')}</span>
      </label>
      {checked ? (
        <p
          id={warningId}
          role="alert"
          className="rounded-sm border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-(--sf-text-primary)"
          data-testid={`${testId}-warning`}
        >
          {warning ?? t('runResults.contactPoints.keepWarning')}
        </p>
      ) : (
        <p id={hintId} className="text-xs text-(--sf-text-secondary)">
          {hint}
        </p>
      )}
    </div>
  );
};
