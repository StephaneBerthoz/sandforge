import type { GeneratedReport } from '@sandforge/shared';
import type { TFunction } from 'i18next';
import { formatNumber, uiLocale } from '../../utils/formatters';

/** What a run came to, by the status its report gives. */
const STATUS_KEYS: Readonly<Record<string, string>> = {
  success: 'reports.outcome.success',
  partial: 'reports.outcome.partial',
  failure: 'reports.outcome.failure',
};

/** What started a Sync run. */
const TRIGGER_KEYS: Readonly<Record<string, string>> = {
  manual: 'reports.run.trigger.manual',
  schedule: 'reports.run.trigger.schedule',
  rerun: 'reports.run.trigger.rerun',
  pipeline: 'reports.run.trigger.pipeline',
};

/** The name of each figure of a report's outcome. */
const FIELD_KEYS: Readonly<Record<string, string>> = {
  status: 'reports.detailField.status',
  objects: 'reports.detailField.objects',
  records: 'reports.detailField.records',
  idRemapCount: 'reports.run.field.idsMapped',
  durationMs: 'reports.run.field.duration',
  processed: 'reports.run.field.processed',
  succeeded: 'reports.run.field.succeeded',
  failed: 'reports.run.field.failed',
  skipped: 'reports.run.field.skipped',
  triggeredBy: 'reports.detailField.triggeredBy',
};

/** So many milliseconds, in seconds to a tenth: English alone writes the unit against the figure. */
export function secondsWords(ms: number): string {
  const locale = uiLocale();
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'second',
    unitDisplay: locale.startsWith('en') ? 'narrow' : 'short',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ms / 1000);
}

/** What a figure of an outcome is, as the interface language writes it. */
function valueWords(t: TFunction, field: string, value: unknown): string {
  if (typeof value === 'number')
    return field === 'durationMs' ? secondsWords(value) : formatNumber(value);
  const text = String(value);
  if (field === 'status')
    return STATUS_KEYS[text] ? t(STATUS_KEYS[text]) : t('reports.run.unknown');
  if (field === 'triggeredBy' && TRIGGER_KEYS[text]) return t(TRIGGER_KEYS[text]);
  return text;
}

/** One figure of a report's outcome, named. */
export function outcomeFieldWords(t: TFunction, field: string, value: unknown): string {
  const key = FIELD_KEYS[field];
  return t('reports.run.figure', {
    name: key === undefined ? field : t(key),
    value: valueWords(t, field, value),
  });
}

/** What a report is called and says in one line. */
export interface ReportWords {
  title: string;
  summary: string;
}

/**
 * What a run's report says, in the interface language, from the figures of
 * its outcome: a clone of Forge or a run of Sync. Any other is said as it came.
 */
export function reportWords(t: TFunction, report: GeneratedReport): ReportWords {
  const outcome = report.sections.find((section) => section.type === 'summary')?.content;
  const asItCame = { title: report.title, summary: report.summary };
  if (outcome === undefined) return asItCame;
  const held = (field: string): number => Number(outcome[field] ?? 0);
  const status = valueWords(t, 'status', outcome['status']);
  if (report.type === 'forge_execution') {
    return {
      title: t('reports.run.forgeTitle', { count: held('objects') }),
      summary: [
        status,
        t('common.recordCount', { count: held('records') }),
        t('reports.run.idsMapped', { count: held('idRemapCount') }),
      ].join(' · '),
    };
  }
  if (report.type === 'sync_execution') {
    const { configuration } = report.metadata;
    return {
      title:
        configuration === undefined
          ? t('reports.run.syncUnnamed')
          : t('reports.run.syncTitle', { name: configuration }),
      summary: [
        status,
        t('reports.run.syncCounts', {
          processed: formatNumber(held('processed')),
          succeeded: formatNumber(held('succeeded')),
          failed: formatNumber(held('failed')),
        }),
        valueWords(t, 'triggeredBy', outcome['triggeredBy']),
      ].join(' · '),
    };
  }
  return asItCame;
}
