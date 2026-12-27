import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/formatters';

/** Of the records a masking left, those the user it writes as created. */
export interface CreatedByRunUserSaid {
  objects: ReadonlyArray<{ objectApiName: string; records: number }>;
  /** Whether the run muted the org's automation. */
  muted: boolean;
}

/** Those of a masking's answer, per object: none when the org did not say who created them. */
export function readCreatedByRunUser(answer: Record<string, unknown> | null): CreatedByRunUserSaid {
  const objects: unknown[] = Array.isArray(answer?.objects) ? answer.objects : [];
  return {
    objects: objects.flatMap((object) => {
      if (typeof object !== 'object' || object === null) return [];
      const { objectApiName, createdByRunUser } = object as Record<string, unknown>;
      return typeof objectApiName === 'string' &&
        typeof createdByRunUser === 'number' &&
        createdByRunUser > 0
        ? [{ objectApiName, records: createdByRunUser }]
        : [];
    }),
    muted: typeof answer?.mutedAutomation === 'object' && answer.mutedAutomation !== null,
  };
}

/**
 * Of the records the last masking left because they came while it was under
 * way, those the user it writes as created: a flow or a trigger its updates
 * start most often made them, so another run would leave new ones. Said with
 * what makes a run without them.
 */
export const CreatedByRunUser: React.FC<{ said: CreatedByRunUserSaid }> = ({ said }) => {
  const { t } = useTranslation();
  const { objects, muted } = said;
  const count = objects.reduce((sum, object) => sum + object.records, 0);
  if (count === 0) return null;
  return (
    <p
      role="status"
      className="text-xs text-text-primary"
      data-testid="anonymize-created-by-run-user"
    >
      {t('dataops.snapshot.byRunUser', {
        count,
        formatted: formatNumber(count),
        objects: objects.map((o) => `${o.objectApiName} ${formatNumber(o.records)}`).join(', '),
      })}{' '}
      {muted
        ? t('dataops.snapshot.byRunUserMuted')
        : t('dataops.snapshot.byRunUserMute', { box: t('automationMute.box.labelShort') })}
    </p>
  );
};
