import React from 'react';
import { useTranslation } from 'react-i18next';
import type { RealTimeCut } from '@sandforge/shared';
import { dateTimeFormat } from '../../utils/formatters';

/** A moment's hour and minute, with its day once that is over. */
function hourOf(iso: string): string {
  const at = new Date(iso);
  const today = at.toDateString() === new Date().toDateString();
  return dateTimeFormat({ ...(today ? {} : { dateStyle: 'medium' }), timeStyle: 'short' }).format(
    at,
  );
}

/** Props for the RealtimeCut component. */
export interface RealtimeCutProps {
  /** The last cut of the session's connection to its source org. */
  cut: RealTimeCut;
  /** Whether the session is connecting, rather than listening. */
  connecting: boolean;
  /** The source org, as the page names it. */
  org: string;
}

/**
 * What a cut of the session's connection to its source org comes to: since
 * when it has been connecting again, or, once it listens again, whether the
 * changes made meanwhile are taken or some may be missing. A connection cut
 * went on being shown as a session that listens.
 */
export const RealtimeCut: React.FC<RealtimeCutProps> = ({ cut, connecting, org }) => {
  const { t } = useTranslation();
  const since = hourOf(cut.since);
  if (cut.backAt === undefined) {
    if (!connecting) return null;
    return (
      <p className="text-xs text-status-warning" data-testid="realtime-cut" role="status">
        {t('sync.realtime.connectingAgain', { org, since })}
      </p>
    );
  }
  const period = [...new Set([since, hourOf(cut.backAt)])].join(' – ');
  return (
    <p
      className={`text-xs ${cut.missed ? 'text-status-warning' : 'text-text-primary'}`}
      data-testid="realtime-cut-back"
      role="status"
    >
      {cut.missed
        ? t('sync.realtime.cutMissed', { org, period, since })
        : t('sync.realtime.cutBack', { org, period })}
    </p>
  );
};
