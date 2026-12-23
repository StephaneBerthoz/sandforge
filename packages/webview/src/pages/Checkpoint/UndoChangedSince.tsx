import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CheckpointListEntry } from '@sandforge/shared';
import { dateTimeFormat, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/** What DataOps masked and erased since a rewind that its undo would bring back, as the list says it. */
export type ChangedSinceRewind = Pick<
  NonNullable<CheckpointListEntry['undo']>,
  'maskedSince' | 'erasedSince'
>;

/** What the person accepts of it, each on its own box. */
export interface UndoAcceptances {
  unmask: boolean;
  erased: boolean;
}

/** Nothing accepted: what an undo asks with until a box is ticked. */
export const NOTHING_ACCEPTED: UndoAcceptances = { unmask: false, erased: false };

/** Whether a box the undo is refused without is still unticked. */
export function undoWaits(since: ChangedSinceRewind, accepted: UndoAcceptances): boolean {
  return (
    (since.maskedSince !== undefined && !accepted.unmask) ||
    (since.erasedSince !== undefined && !accepted.erased)
  );
}

/** Props for {@link UndoChangedSince}. */
export interface UndoChangedSinceProps {
  since: ChangedSinceRewind;
  accepted: UndoAcceptances;
  onAccepted: (accepted: UndoAcceptances) => void;
}

/**
 * What the undo of a rewind would bring back from before a masking or an
 * erasure DataOps made since, in the box that confirms it: the undo is
 * refused until each is ticked, under the words a rewind's own boxes have.
 * An undo leaves no field out, so nothing else is offered.
 *
 * Says nothing when DataOps changed nothing the undo would bring back.
 */
export const UndoChangedSince: React.FC<UndoChangedSinceProps> = ({
  since: { maskedSince, erasedSince },
  accepted,
  onAccepted,
}) => {
  const { t } = useTranslation();
  const when = (at: string): string =>
    formatStoredDate(at, (d) =>
      dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
    ) ?? t('common.dateUnknown');

  return (
    <>
      {maskedSince && (
        <div className="mb-2 flex flex-col gap-1.5" data-testid="checkpoint-undo-masked-since">
          <p>
            {t('checkpoint.undo.maskedSince', {
              fields: listWords(maskedSince.fields, t),
              at: when(maskedSince.at),
            })}
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={accepted.unmask}
              onChange={(event) => onAccepted({ ...accepted, unmask: event.target.checked })}
              data-testid="checkpoint-undo-accept-unmask"
            />
            <span>{t('checkpoint.preview.maskedSince.accept')}</span>
          </label>
        </div>
      )}
      {erasedSince && (
        <div className="mb-2 flex flex-col gap-1.5" data-testid="checkpoint-undo-erased-since">
          <p>
            {t('checkpoint.undo.erasedSince', {
              objects: listWords(erasedSince.objects, t),
              at: when(erasedSince.at),
            })}
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={accepted.erased}
              onChange={(event) => onAccepted({ ...accepted, erased: event.target.checked })}
              data-testid="checkpoint-undo-accept-erased"
            />
            <span>{t('checkpoint.preview.erasedSince.accept')}</span>
          </label>
        </div>
      )}
    </>
  );
};
