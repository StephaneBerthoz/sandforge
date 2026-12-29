import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { RewindErasedSince } from '@sandforge/shared';
import { dateTimeFormat, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/** Props for {@link RestoreErasedSince}. */
export interface RestoreErasedSinceProps {
  /** What DataOps erased since the backup was kept, as its listing says it. */
  erasedSince: RewindErasedSince;
  /** Whether the restore is to bring the people back all the same. */
  accepted: boolean;
  /** Its box was ticked for a list an erasure ended after: unticked, it says why. */
  outdated?: boolean;
  /** The restore was just refused over this list, newer than the one answered: it says so. */
  refused?: boolean;
  onAccept: (accepted: boolean) => void;
}

/**
 * What DataOps on this machine erased of a person after the backup a
 * restore reads was kept (`BackupSummary.erasedSince`), in the restore's
 * question: run for real, the restore of a masking's snapshot brought an
 * erased contact back from the recycle bin with its values, unasked. The
 * box is left unticked; until it is ticked, the question waits on it, and
 * the restore is refused (`RESTORE_PREDATES_ERASURE`) should one be sent.
 */
export const RestoreErasedSince: React.FC<RestoreErasedSinceProps> = ({
  erasedSince,
  accepted,
  outdated = false,
  refused = false,
  onAccept,
}) => {
  const { t } = useTranslation();
  const titleId = useId();
  const at =
    formatStoredDate(erasedSince.at, (d) =>
      dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
    ) ?? t('common.dateUnknown');

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-1.5"
      data-testid="restore-erased-since"
    >
      <h3 id={titleId} className="text-sm font-semibold">
        {t('dataops.restoreConfirm.erasedSince.title')}
      </h3>
      <p>
        {t('dataops.restoreConfirm.erasedSince.line', {
          objects: listWords(erasedSince.objects, t),
          at,
        })}
      </p>
      <label className="flex items-start gap-2 text-xs font-medium">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={accepted}
          onChange={(event) => onAccept(event.target.checked)}
          data-testid="restore-accept-erased"
        />
        <span>{t('dataops.restoreConfirm.erasedSince.accept')}</span>
      </label>
      {refused && !accepted && (
        <p role="alert" className="text-status-warning" data-testid="restore-erased-refused">
          {t('dataops.restoreConfirm.erasedSince.refused')}
        </p>
      )}
      {outdated && !refused && (
        <p role="status" className="text-status-warning" data-testid="restore-erased-unticked">
          {t('dataops.restoreConfirm.erasedSince.unticked')}
        </p>
      )}
    </section>
  );
};
