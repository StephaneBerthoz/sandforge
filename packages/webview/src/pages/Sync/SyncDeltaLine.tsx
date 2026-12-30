import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncDeltaOutcome } from '@sandforge/shared';
import { formatStoredDate } from '../../utils/formatters';

/** Props for {@link SyncDeltaLine}. */
export interface SyncDeltaLineProps {
  /** How the object was read, and the deletions it carried. */
  delta: SyncDeltaOutcome;
  /** A simulation's line: deletions a run would carry, and no watermark. */
  simulated?: boolean;
  /** Test id of the line. */
  testId?: string;
}

/**
 * How one object of a delta configuration was read, as the results step and
 * the history detail say it: "Delta since <time> · 3 changed · 1 deleted", or
 * "Full read (first run)", then where the next run reads from. The times come
 * from the org's own clock and are shown as stored.
 */
export const SyncDeltaLine: React.FC<SyncDeltaLineProps> = ({ delta, simulated, testId }) => {
  const { t } = useTranslation();
  const time = (iso: string): string =>
    formatStoredDate(iso, 'yyyy-MM-dd HH:mm:ss') ?? t('common.dateUnknown');

  const parts: string[] = [];
  if (delta.read === 'delta') {
    // The point the read started from, earlier than the watermark for saves
    // that landed during the last read; the watermark alone for a result kept
    // before the point was.
    parts.push(t('sync.delta.since', { time: time(delta.readFrom ?? delta.since ?? '') }));
  } else {
    parts.push(t(`sync.delta.full.${delta.reason ?? 'first_run'}`));
    for (const also of delta.otherReasons ?? []) parts.push(t(`sync.delta.also.${also}`));
  }
  parts.push(t('sync.delta.changed', { count: delta.changed }));
  if (delta.deletionsChecked) {
    parts.push(
      simulated
        ? t('sync.delta.wouldDelete', { count: delta.deleted })
        : t('sync.delta.deleted', { count: delta.deleted }),
    );
  }

  // Where the next run reads from. A configuration that is not saved, or a
  // source without a stamp, keeps no watermark, and its reason says so; an
  // object read for its related records is read whole by every run.
  let next: string | null = null;
  const everyRun = [delta.reason, ...(delta.otherReasons ?? [])].includes('related_only');
  if (!simulated && !everyRun) {
    if (delta.recorded) next = t('sync.delta.recorded', { time: time(delta.recorded) });
    else if (delta.reason === 'not_saved' || delta.reason === 'no_modstamp') next = null;
    else next = delta.read === 'delta' ? t('sync.delta.kept') : t('sync.delta.notRecorded');
  }

  return (
    <div className="flex flex-col gap-0.5 text-[10px]" data-testid={testId}>
      <p className="text-text-primary">{parts.join(' · ')}</p>
      {delta.deleteFailed > 0 && (
        <p className="text-status-error">
          {t('sync.delta.deleteFailed', { count: delta.deleteFailed })}
        </p>
      )}
      {/* A run asked to carry deletions that looked for none says so: the
          line said nothing, as if the source had deleted no record. */}
      {delta.deletionsNotLooked !== undefined &&
        (!simulated || delta.deletionsNotLooked === 'noPoint') && (
          <p
            className="text-text-secondary"
            data-testid={testId ? `${testId}-deletions` : undefined}
          >
            {t(`sync.delta.deletionsNotLooked.${delta.deletionsNotLooked}`)}
          </p>
        )}
      {delta.filterNotFollowed !== undefined && (
        <p className="text-status-warning" data-testid={testId ? `${testId}-filter` : undefined}>
          {t('sync.delta.filterNotFollowed', { reads: delta.filterNotFollowed.join(', ') })}
        </p>
      )}
      {/* A field deployed, or given to the user, since: the runs after it
          wrote it for the records changed from then on, and said success. */}
      {delta.fieldsSince !== undefined && (
        <p className="text-status-warning" data-testid={testId ? `${testId}-fields` : undefined}>
          {delta.fieldsSince.records !== undefined
            ? t('sync.delta.fieldsSince', {
                count: delta.fieldsSince.records,
                fields: delta.fieldsSince.fields.join(', '),
              })
            : t('sync.delta.fieldsSinceUncounted', {
                fields: delta.fieldsSince.fields.join(', '),
              })}
        </p>
      )}
      {/* Said by the run that left them out, then by none: each later one
          read past them and ended in success. */}
      {delta.textsOwed !== undefined && (
        <p className="text-status-warning" data-testid={testId ? `${testId}-texts` : undefined}>
          {t('sync.delta.textsOwed', {
            time: time(delta.textsOwed.since),
            names: delta.textsOwed.names.join(', '),
          })}
        </p>
      )}
      {delta.deletionError !== undefined && (
        <p className="text-status-error">{t('sync.delta.deletionsNotCarried')}</p>
      )}
      {next !== null && <p className="text-text-secondary">{next}</p>}
      {/* Why the watermark stayed: records the run left without a lookup it
          was to set, which the next run reads again. Moved past them, the
          lookup stayed unset for good, and the line said only "kept". */}
      {!simulated && (delta.lookupsOwed ?? 0) > 0 && (
        <p className="text-text-secondary" data-testid={testId ? `${testId}-owed` : undefined}>
          {t('sync.delta.lookupsOwed', { count: delta.lookupsOwed })}
        </p>
      )}
    </div>
  );
};
