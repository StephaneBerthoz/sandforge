import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { lastMaskedAt, type RewindErasedSince, type RewindMaskedSince } from '@sandforge/shared';
import { dateTimeFormat, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import { BoxUnticked } from './ChangedSinceBoxes';

/** Props for {@link DataChangedSince}. */
export interface DataChangedSinceProps {
  maskedSince?: RewindMaskedSince;
  erasedSince?: RewindErasedSince;
  /**
   * Whether the preview offers the boxes that let the rewind through: only
   * where it can rewind. A Rewind step's confirmation reads what it says.
   */
  offer: boolean;
  /** Whether the rewind is to give the masked values back: the preview is read again so. */
  unmask: boolean;
  /** Its box was ticked for a list a masking ended after: unticked, it says why. */
  unmaskOutdated: boolean;
  onUnmask: (unmask: boolean) => void;
  /** The box that lets a rewind through after an erasure: its id, for the line under Rewind. */
  erasedBoxId: string;
  erased: boolean;
  onErased: (erased: boolean) => void;
}

/**
 * What DataOps masked and erased in the org on this machine after the
 * checkpoint was taken (`RewindDiff.maskedSince`, `RewindDiff.erasedSince`):
 * a rewind gave the masked values back and brought the erased person back
 * without a word. The fields masked since are left masked unless their box
 * asks for the values from before, and the preview is read again for it. The
 * price only a product made again is written with (`madeAgain`) is said apart,
 * as a product still in the org keeps its own, and so are the fields its
 * owner stopped comparing (`notCompared`), which only a record of the recycle
 * bin comes back with. An erasure since refuses the
 * rewind until its own box is ticked.
 *
 * Says nothing when DataOps changed nothing of the kind since.
 */
export const DataChangedSince: React.FC<DataChangedSinceProps> = ({
  maskedSince,
  erasedSince,
  offer,
  unmask,
  unmaskOutdated,
  onUnmask,
  erasedBoxId,
  erased,
  onErased,
}) => {
  const { t } = useTranslation();
  const maskedId = useId();
  const erasedId = useId();
  const when = (at: string): string =>
    formatStoredDate(at, (d) =>
      dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
    ) ?? t('common.dateUnknown');
  /** When the last masking of the fields a line names ended: each line its own. */
  const last = (masked: RewindMaskedSince, fields: readonly string[]): string =>
    when(lastMaskedAt(masked, fields));

  return (
    <>
      {maskedSince && (
        <section
          aria-labelledby={maskedId}
          className="flex flex-col gap-1.5"
          data-testid="checkpoint-preview-masked-since"
        >
          <h3 id={maskedId} className="text-sm font-semibold">
            {t('checkpoint.preview.maskedSince.title')}
          </h3>
          {maskedSince.fields.length > 0 && (
            <p>
              {t(
                maskedSince.givenBack
                  ? 'checkpoint.preview.maskedSince.givenBack'
                  : 'checkpoint.preview.maskedSince.left',
                {
                  fields: listWords(maskedSince.fields, t),
                  at: last(maskedSince, maskedSince.fields),
                },
              )}
            </p>
          )}
          {maskedSince.madeAgain && (
            <p>
              {t(
                maskedSince.givenBack
                  ? 'checkpoint.preview.maskedSince.madeAgainGivenBack'
                  : 'checkpoint.preview.maskedSince.madeAgainLeft',
                {
                  fields: listWords(maskedSince.madeAgain, t),
                  at: last(maskedSince, maskedSince.madeAgain),
                },
              )}
            </p>
          )}
          {maskedSince.notCompared && (
            <p>
              {t(
                maskedSince.givenBack
                  ? 'checkpoint.preview.maskedSince.notComparedGivenBack'
                  : 'checkpoint.preview.maskedSince.notComparedLeft',
                {
                  fields: listWords(maskedSince.notCompared, t),
                  at: last(maskedSince, maskedSince.notCompared),
                },
              )}
            </p>
          )}
          {offer && (
            <label className="flex items-start gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={unmask}
                onChange={(event) => onUnmask(event.target.checked)}
                data-testid="checkpoint-preview-accept-unmask"
              />
              <span>{t('checkpoint.preview.maskedSince.accept')}</span>
            </label>
          )}
          {offer && unmaskOutdated && (
            <BoxUnticked of="masked" testId="checkpoint-preview-unmask-unticked" />
          )}
        </section>
      )}
      {erasedSince && (
        <section
          aria-labelledby={erasedId}
          className="flex flex-col gap-1.5"
          data-testid="checkpoint-preview-erased-since"
        >
          <h3 id={erasedId} className="text-sm font-semibold">
            {t('checkpoint.preview.erasedSince.title')}
          </h3>
          <p>
            {t('checkpoint.preview.erasedSince.line', {
              objects: listWords(erasedSince.objects, t),
              at: when(erasedSince.at),
            })}
          </p>
          {offer && (
            <label className="flex items-start gap-2 text-xs font-medium">
              <input
                id={erasedBoxId}
                type="checkbox"
                checked={erased}
                onChange={(event) => onErased(event.target.checked)}
                data-testid="checkpoint-preview-accept-erased"
              />
              <span>{t('checkpoint.preview.erasedSince.accept')}</span>
            </label>
          )}
        </section>
      )}
    </>
  );
};
