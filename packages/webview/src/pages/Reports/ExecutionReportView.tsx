import React from 'react';
import { useTranslation } from 'react-i18next';
import type { GeneratedReport } from '@sandforge/shared';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { EmptyState } from '../../components/ui/EmptyState';
import { moduleName } from './moduleName';
import { outcomeFieldWords, reportWords } from './reportWords';
import { withColon } from '../../i18n/typography';
import { formatSeconds } from '../../utils/formatters';

/** ExecutionReportView component props. */
export interface ExecutionReportViewProps {
  reports?: GeneratedReport[];
  selectedReportId?: string;
  onSelectReport?: (id: string) => void;
  onExport?: (id: string) => void;
  className?: string;
}

/** View for displaying execution reports with detail panel. */
export const ExecutionReportView: React.FC<ExecutionReportViewProps> = ({
  reports,
  selectedReportId,
  onSelectReport,
  onExport,
  className,
}) => {
  const { t } = useTranslation();
  const selectedReport = reports?.find((r) => r.id === selectedReportId);

  return (
    <div data-testid="execution-report-view" className={className}>
      {!reports || reports.length === 0 ? (
        <EmptyState title={t('reports.noReports')} />
      ) : (
        <div className="flex flex-col gap-3">
          {/* Report list */}
          <div className="flex flex-col gap-2">
            {reports.map((report) => (
              <div key={report.id} data-testid={`report-${report.id}`}>
                <Card
                  hoverable
                  onClick={() => onSelectReport?.(report.id)}
                  className={selectedReportId === report.id ? 'ring-1 ring-[var(--sf-accent)]' : ''}
                >
                  <CardBody>
                    <div className="flex items-center justify-between">
                      <div className="flex flex-col gap-1">
                        <span className="text-xs font-medium text-text-primary">
                          {reportWords(t, report).title}
                        </span>
                        <span className="text-[10px] text-text-secondary">
                          {reportWords(t, report).summary}
                        </span>
                      </div>
                      <Badge variant="info">{t(`reports.reportTypes.${report.type}`)}</Badge>
                    </div>
                  </CardBody>
                </Card>
              </div>
            ))}
          </div>

          {/* Detail panel */}
          {selectedReport && (
            <div data-testid="report-detail">
              <Card>
                <CardHeader title={reportWords(t, selectedReport).title} />
                <CardBody>
                  <div className="flex flex-col gap-3">
                    {/* Metadata */}
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="default">
                        {moduleName(t, selectedReport.metadata.module)}
                      </Badge>
                      {selectedReport.metadata.recordCount !== undefined && (
                        <span className="text-[10px] text-text-secondary">
                          {t('common.recordCount', {
                            count: selectedReport.metadata.recordCount,
                          })}
                        </span>
                      )}
                      {selectedReport.metadata.duration !== undefined && (
                        <span className="text-[10px] text-text-secondary">
                          {formatSeconds(selectedReport.metadata.duration)}
                        </span>
                      )}
                    </div>

                    {/* Sections */}
                    {selectedReport.sections.map((section, i) => (
                      <div key={i} className="flex flex-col gap-1">
                        <span className="text-xs font-medium text-text-primary">
                          {section.type === 'summary' ? t('reports.run.outcome') : section.title}
                        </span>
                        {section.type === 'table' && Array.isArray(section.content['rows']) && (
                          <div
                            data-testid="report-table"
                            className="text-[10px] text-text-secondary"
                          >
                            {(section.content['rows'] as Record<string, unknown>[]).map(
                              (row, ri) => (
                                <div
                                  key={ri}
                                  className="flex gap-2 py-0.5 border-b border-[var(--sf-border)]"
                                >
                                  {Object.entries(row).map(([k, v]) => (
                                    <span key={k}>
                                      {withColon(k)} {String(v as string)}
                                    </span>
                                  ))}
                                </div>
                              ),
                            )}
                          </div>
                        )}
                        {section.type === 'text' && section.content['text'] != null && (
                          <p className="text-[10px] text-text-secondary">
                            {String(section.content['text'])}
                          </p>
                        )}
                        {section.type === 'summary' && (
                          <div className="flex flex-wrap gap-2">
                            {Object.entries(section.content).map(([k, v]) => (
                              <Badge key={k} variant="default">
                                {outcomeFieldWords(t, k, v)}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}

                    {/* Export button */}
                    {onExport && (
                      <button
                        data-testid="export-report-btn"
                        onClick={() => onExport(selectedReport.id)}
                        className="self-start px-3 py-1 text-xs rounded bg-[var(--sf-button-bg)] text-[var(--sf-button-fg)] hover:bg-[var(--sf-button-hover)]"
                      >
                        {t('reports.exportReport')}
                      </button>
                    )}
                  </div>
                </CardBody>
              </Card>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
