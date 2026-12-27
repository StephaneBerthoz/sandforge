import React from 'react';
import { useTranslation } from 'react-i18next';
import { waysToWriteBack, type RewindDiffObject, type RewindMaskedSince } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/** Props for {@link RemadeRequired}. */
export interface RemadeRequiredProps {
  objectApiName: string;
  required: RewindDiffObject['toRecreateRequired'];
  maskedSince?: RewindMaskedSince;
}

/**
 * Of the records of one object a rewind makes again, those it makes with a
 * made-up value in a field Salesforce requires, masked since the checkpoint,
 * and those Salesforce refuses for a required field the rewind leaves out,
 * each with what has the rewind write what the checkpoint holds. Counted with
 * the others, they were refused by the org after the preview that announced
 * them. Says nothing when there is none.
 */
export const RemadeRequired: React.FC<RemadeRequiredProps> = ({
  objectApiName,
  required,
  maskedSince,
}) => {
  const { t } = useTranslation();
  const { madeUp, refused } = required ?? {};
  const madeUpWays =
    madeUp && waysToWriteBack(objectApiName, madeUp.fields, madeUp.fields, maskedSince);
  const refusedWays =
    refused && waysToWriteBack(objectApiName, refused.fields, refused.masked ?? [], maskedSince);
  return (
    <>
      {madeUp && madeUpWays && (
        <span className="block" data-testid={`checkpoint-preview-made-up-${objectApiName}`}>
          {t(
            madeUpWays.untick.length > 0
              ? 'checkpoint.preview.recreate.madeUpNotCompared'
              : 'checkpoint.preview.recreate.madeUp',
            {
              n: formatNumber(madeUp.count),
              fields: listWords(madeUp.fields, t),
              untick: listWords(madeUpWays.untick, t),
            },
          )}
        </span>
      )}
      {refused && refusedWays && (
        <span className="block" data-testid={`checkpoint-preview-remake-refused-${objectApiName}`}>
          {t(
            refusedWays.untick.length === 0
              ? 'checkpoint.preview.recreate.refusedMasked'
              : refusedWays.unmask
                ? 'checkpoint.preview.recreate.refusedBoth'
                : 'checkpoint.preview.recreate.refusedNotCompared',
            {
              n: formatNumber(refused.count),
              fields: listWords(refused.fields, t),
              untick: listWords(refusedWays.untick, t),
            },
          )}
        </span>
      )}
    </>
  );
};
