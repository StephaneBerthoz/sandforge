import type { JobInsight } from '@sandforge/shared';
import type { TFunction } from 'i18next';
import { formatNumber, uiLocale } from '../../utils/formatters';

/** An hour, or a minute, as the interface language writes it beside a figure. */
function unit(value: number, name: 'hour' | 'minute'): string {
  return new Intl.NumberFormat(uiLocale(), { style: 'unit', unit: name }).format(value);
}

/** So many minutes, in hours and minutes past the first hour: "3 hr 10 min". */
function minutesWords(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours === 0) return unit(minutes, 'minute');
  return minutes === 0 ? unit(hours, 'hour') : `${unit(hours, 'hour')} ${unit(minutes, 'minute')}`;
}

/**
 * What an insight says of the org's Apex jobs, in the interface language: its
 * title and what it rests on. A job's type and status are Salesforce's own
 * names. An insight that carries no facts, of a payload an earlier version
 * kept, is said as it came.
 */
export function jobInsightWords(
  t: TFunction,
  insight: JobInsight,
): { title: string; detail: string } {
  const { facts } = insight;
  if (facts === undefined) return { title: insight.title, detail: insight.detail };
  const n = (value: number): string => formatNumber(value);
  switch (facts.type) {
    case 'stuck': {
      const still = minutesWords(facts.stillMinutes);
      return {
        title: t('monitor.insight.stuck', { type: facts.jobType, id: facts.jobId, still }),
        detail: t('monitor.insight.stuckDetail', {
          done: n(facts.done),
          total: n(facts.total),
          still,
          status: facts.status,
          bound: minutesWords(facts.boundMinutes),
        }),
      };
    }
    case 'frequent_failures':
      return {
        title: t('monitor.insight.failures', { count: facts.failed, type: facts.jobType }),
        detail: t('monitor.insight.failuresDetail', {
          failed: n(facts.failed),
          jobs: n(facts.jobs),
          type: facts.jobType,
          errors: n(facts.errors),
          threshold: n(facts.threshold),
        }),
      };
    case 'long_running': {
      const { oldest } = facts;
      const age = minutesWords(oldest.ageMinutes);
      const { batches } = oldest;
      const progress =
        batches === undefined
          ? t('monitor.insight.noBatches')
          : batches.stillMinutes === undefined
            ? t('monitor.insight.batchesFirstSeen', {
                done: n(batches.done),
                total: n(batches.total),
              })
            : t('monitor.insight.batchesStill', {
                done: n(batches.done),
                total: n(batches.total),
                still: minutesWords(batches.stillMinutes),
              });
      return {
        title: t('monitor.insight.unfinished', {
          count: facts.count,
          age,
          bound: minutesWords(facts.boundMinutes),
        }),
        detail: [
          t('monitor.insight.oldest', {
            type: oldest.jobType,
            id: oldest.jobId,
            status: oldest.status,
            age,
          }),
          progress,
          t('monitor.insight.queuedCounts'),
        ].join(' '),
      };
    }
  }
}
