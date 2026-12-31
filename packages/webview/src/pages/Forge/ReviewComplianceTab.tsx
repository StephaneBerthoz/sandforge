import React, { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useForgeStore } from '../../stores/useForgeStore';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { graphAsRead } from '../../utils/forgePersonalFields';
import type { ComplianceReport } from '@sandforge/shared';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import type { ComplianceRowStatus } from './reviewSummaries';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';
import { withColon } from '../../i18n/typography';

/** What `forge:compliance:response` carries: no report for the framework `none`. */
interface CompliancePayload {
  report: ComplianceReport | null;
}

/** Supported compliance frameworks. */
const FRAMEWORKS = ['none', 'gdpr', 'ccpa', 'hipaa', 'pci_dss'] as const;

/** A framework the report can be made against. */
type FrameworkId = Exclude<(typeof FRAMEWORKS)[number], 'none'>;

/**
 * The name of each framework, by its acronym in every language: but the
 * European regulation, which has one of its own in each, as Autopilot says it.
 */
const FRAMEWORK_LABELS: Record<Exclude<FrameworkId, 'gdpr'>, string> = {
  ccpa: 'CCPA',
  hipaa: 'HIPAA',
  pci_dss: 'PCI-DSS',
};

/**
 * The word each status of a report is said in. The badge printed the code
 * itself, upper-cased — "PARTIAL" — in every language.
 */
const STATUS_KEYS: Record<ComplianceReport['overallStatus'], string> = {
  pass: 'forgeRun.review.compliancePass',
  partial: 'forgeRun.review.compliancePartial',
  fail: 'forgeRun.review.complianceFail',
};

/**
 * Compliance tab within the Forge Review phase.
 *
 * Allows the user to select a regulatory framework and displays the report
 * the extension makes of the run as it stands: its anonymize toggle, the
 * fields selected on each object and the method Review holds per category,
 * sent as the run itself sends them. A change to any of them, or to the
 * framework, asks for the report again. An object whose personal fields are
 * still to be read is sent as one nobody described, which no report passes.
 *
 * It listened for the report alone: a refusal or a failure, which the handler
 * answers on `forge:compliance:error`, left the tab on "Analyzing
 * compliance..." for good. It says what went wrong now, with a retry.
 */
export const ReviewComplianceTab: React.FC<{
  /** Told where the report stands, for the row that says so with the tab closed. */
  onStatus?: (status: ComplianceRowStatus) => void;
}> = ({ onStatus }) => {
  const { t } = useTranslation();
  const [framework, setFramework] = useState<string>('none');
  const complianceReport = useForgeStore((s) => s.complianceReport);
  const graph = useForgeStore((s) => s.graph);
  const config = useForgeStore((s) => s.config);
  const anonymizationRules = useForgeStore((s) => s.anonymizationRules);
  const personalFieldsRead = useForgeStore((s) => s.personalFieldsRead);
  const setComplianceReport = useForgeStore((s) => s.setComplianceReport);
  const compliance = useBridgeMutation<CompliancePayload>('forge:compliance:request', {
    responseType: 'forge:compliance:response',
    errorType: 'forge:compliance:error',
  });
  const { mutate, reset } = compliance;

  const requestReport = useCallback(() => {
    if (framework === 'none' || !graph || !config) {
      reset();
      return;
    }
    mutate({
      framework,
      graph: graphAsRead(graph, personalFieldsRead),
      config,
      anonymizationRules,
    });
  }, [framework, graph, config, anonymizationRules, personalFieldsRead, mutate, reset]);

  useEffect(() => {
    requestReport();
  }, [requestReport]);

  useEffect(() => {
    if (compliance.data) setComplianceReport(compliance.data.report);
  }, [compliance.data, setComplianceReport]);

  const loading = framework !== 'none' && compliance.loading;
  const error = framework !== 'none' && !compliance.loading ? compliance.error : null;
  // A report on another framework, or kept from an earlier run, is not shown
  // as this one's.
  const report =
    framework !== 'none' && !loading && !error && complianceReport?.framework === framework
      ? complianceReport
      : null;

  const nameOf = (id: FrameworkId): string =>
    id === 'gdpr' ? t('forgeRun.review.complianceGdpr') : FRAMEWORK_LABELS[id];
  const framed = framework === 'none' ? null : nameOf(framework as FrameworkId);
  const verdict = report ? t(STATUS_KEYS[report.overallStatus]) : null;
  const passed = report?.overallStatus === 'pass';
  useEffect(() => {
    if (!onStatus) return;
    if (framed === null) onStatus({ step: 'none' });
    else if (verdict !== null) onStatus({ step: 'report', framework: framed, verdict, passed });
    else if (loading) onStatus({ step: 'loading', framework: framed });
    else onStatus({ step: error ? 'failed' : 'waiting', framework: framed });
  }, [onStatus, framed, verdict, passed, loading, error]);

  return (
    <div data-testid="review-compliance-tab" className="flex flex-col gap-3">
      <label className="flex items-center gap-2 text-xs text-text-secondary">
        {withColon(t('forgeRun.review.framework', 'Framework'))}
        <select
          data-testid="framework-select"
          value={framework}
          onChange={(e) => setFramework(e.target.value)}
          className="bg-surface-3 text-text-primary text-xs rounded-sm px-2 py-1 border border-subtle"
        >
          {FRAMEWORKS.map((f) => (
            <option key={f} value={f}>
              {f === 'none' ? t('forgeRun.review.frameworkNone') : nameOf(f)}
            </option>
          ))}
        </select>
      </label>

      {framework === 'none' && (
        <p data-testid="no-compliance" className="text-xs text-text-secondary py-4">
          {t(
            'forgeRun.review.noCompliance',
            'No compliance framework selected. Select one to generate a report.',
          )}
        </p>
      )}

      {loading && (
        <p
          ref={keyboardGoesOn}
          role="status"
          tabIndex={-1}
          data-testid="compliance-loading"
          className="text-xs text-text-secondary py-4 focus:outline-hidden"
        >
          {t('forgeRun.review.complianceLoading', 'Analyzing compliance...')}
        </p>
      )}

      {error && (
        <div data-testid="compliance-error" className="flex flex-col gap-2 py-2">
          <ErrorBanner
            data-testid="compliance-error-message"
            message={t('forgeRun.review.complianceError', { error })}
          />
          <Button
            variant="secondary"
            size="sm"
            className="self-start"
            onClick={requestReport}
            ref={keyboardGoesOn}
            data-testid="compliance-retry"
          >
            {t('common.retry')}
          </Button>
        </div>
      )}

      {/* Said it came once the run was executed: the report is asked for as
          soon as a framework is selected. */}
      {framework !== 'none' && !loading && !error && !report && (
        <p data-testid="compliance-waiting" className="text-xs text-text-secondary py-4">
          {t('forgeRun.review.complianceWaiting')}
        </p>
      )}

      {report && (
        <div data-testid="compliance-report" className="rounded-lg border border-subtle p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-text-primary">
              {t('forgeRun.review.complianceStatus', 'Status')}
            </span>
            <span
              data-testid="compliance-status"
              className={`text-[10px] px-2 py-0.5 rounded ${
                report.overallStatus === 'pass'
                  ? 'bg-status-success/10 text-status-success'
                  : report.overallStatus === 'partial'
                    ? 'bg-status-warning/10 text-status-warning'
                    : 'bg-status-error/10 text-status-error'
              }`}
            >
              {t(STATUS_KEYS[report.overallStatus])}
            </span>
          </div>
          <div className="text-[10px] text-text-secondary space-y-0.5">
            {/* English whatever the language, and "1 fields anonymized". */}
            <p>{t('forge.piiWarning', { count: report.piiFieldsDetected })}</p>
            <p>{t('forgeRun.review.fieldsAnonymized', { count: report.piiFieldsAnonymized })}</p>
            <p>{t('forgeRun.review.fieldsScanned', { count: report.totalFieldsScanned })}</p>
          </div>
        </div>
      )}
    </div>
  );
};
