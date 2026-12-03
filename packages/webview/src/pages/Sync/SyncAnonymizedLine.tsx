import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncAnonymizationReport } from '@sandforge/shared';

/** Props for {@link SyncAnonymizedLine}. */
export interface SyncAnonymizedLineProps {
  /** What the run anonymized, or a simulation finds a run would. */
  report: SyncAnonymizationReport;
  /** A simulation's line: what a run would anonymize. */
  simulated?: boolean;
  /** Test id of the line. */
  testId: string;
}

/**
 * What a Sync run anonymized before it wrote, as the results step, the
 * history detail and a simulation say it: how many personal fields of which
 * objects, the values replaced, the salt the pseudonyms are keyed by — said
 * when it was drawn for the run alone —, the field the write matched on
 * written as read, and the objects whose classification was not read. Names
 * and counts alone: no value.
 */
export const SyncAnonymizedLine: React.FC<SyncAnonymizedLineProps> = ({
  report,
  simulated,
  testId,
}) => {
  const { t } = useTranslation();
  const objects = Object.entries(report.fields).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const count = objects.reduce((sum, [, fields]) => sum + fields.length, 0);
  const listed = objects.map(([object, fields]) => `${object} ${fields.length}`).join(', ');
  const fingerprint = report.saltFingerprint;
  return (
    <div className="flex flex-col gap-0.5 text-xs" data-testid={testId}>
      <p className="text-text-primary">
        {count === 0
          ? t('sync.anonymize.none')
          : simulated
            ? t('sync.anonymize.wouldFields', { count, objects: listed })
            : t('sync.anonymize.fields', { count, objects: listed })}
        {report.values !== undefined && ` ${t('sync.anonymize.values', { count: report.values })}`}
      </p>
      <p className="text-text-secondary">
        {report.saltSource === 'run'
          ? t('sync.anonymize.runSalt', { fingerprint })
          : t('sync.anonymize.salt', { fingerprint })}
      </p>
      {Object.entries(report.matchedAsRead ?? {}).map(([object, field]) => (
        <p key={object} className="text-text-secondary">
          {t('sync.anonymize.matchedAsRead', { object, field })}
        </p>
      ))}
      {report.classificationUnread && report.classificationUnread.length > 0 && (
        <p className="text-status-warning">
          {t('sync.anonymize.classificationUnread', {
            objects: report.classificationUnread.join(', '),
          })}
        </p>
      )}
    </div>
  );
};
