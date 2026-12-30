import React from 'react';
import { useTranslation } from 'react-i18next';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { formatNumber } from '../../../utils/formatters';
import { FRAMEWORK_LABEL_KEYS, anonymizationCounts } from '../compliance';
import { withColon } from '../../../i18n/typography';

/** One figure of the panel, over what it counts. */
const Tile: React.FC<{ figure: string; label: string; testId: string }> = ({
  figure,
  label,
  testId,
}) => (
  <div className="flex flex-col gap-0.5 p-2 rounded-sm bg-(--sf-bg-primary)" data-testid={testId}>
    <span className="text-lg font-bold text-text-primary">{figure}</span>
    <span className="text-[10px] text-text-secondary">{label}</span>
  </div>
);

/**
 * The compliance framework of the run, and what it anonymizes: the plan's
 * figures while it goes on, the compliance report's once it ended.
 */
export const ComplianceStatus: React.FC = () => {
  const { t } = useTranslation();
  const framework = useAutopilotStore((s) => s.complianceFramework);
  const plan = useAutopilotStore((s) => s.plan);
  const graph = useAutopilotStore((s) => s.graph);
  const ended = useAutopilotStore((s) => s.executionStatus === 'completed');
  const counts = anonymizationCounts(plan, graph, ended);
  const notWritten = counts ? counts.detected - counts.anonymized : 0;

  return (
    <div className="flex flex-col gap-3" data-testid="compliance-status">
      {/* Framework badge */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-secondary">
          {withColon(t('autopilot.report.framework'))}
        </span>
        <span
          className="px-2 py-0.5 text-[10px] font-semibold uppercase rounded-full bg-(--sf-badge-bg) text-(--sf-badge-fg)"
          data-testid="framework-badge"
        >
          {t(FRAMEWORK_LABEL_KEYS[framework])}
        </span>
      </div>

      {counts ? (
        <div className="grid grid-cols-3 gap-2 text-center">
          <Tile
            figure={formatNumber(counts.anonymized)}
            label={t(ended ? 'autopilot.report.piiAnonymized' : 'autopilot.step4.anonymizedFields')}
            testId="compliance-anonymized"
          />
          <Tile
            figure={formatNumber(counts.detected)}
            label={t('autopilot.report.piiDetected')}
            testId="compliance-detected"
          />
          <Tile
            figure={`${formatNumber(counts.objects)} / ${formatNumber(counts.ofObjects)}`}
            label={t('common.object')}
            testId="compliance-objects"
          />
        </div>
      ) : (
        <p className="text-xs text-text-secondary">{t('common.noData')}</p>
      )}
      {ended && notWritten > 0 && (
        <p className="text-xs text-text-secondary" data-testid="compliance-not-written">
          {t('autopilot.report.fieldsNotWritten', { count: notWritten })}
        </p>
      )}
      {counts && counts.mayHold.length > 0 && (
        <p className="text-xs text-text-secondary" data-testid="compliance-may-hold">
          {t('autopilot.report.mayHold', {
            count: counts.mayHold.length,
            objects: counts.mayHold.join(', '),
          })}
        </p>
      )}
    </div>
  );
};
