import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChangedSinceBoxes, type ChangedSince, type SinceAcceptances } from './ChangedSinceBoxes';

/** Props for {@link UndoChangedSince}. */
export interface UndoChangedSinceProps {
  since: ChangedSince;
  accepted: SinceAcceptances;
  onAccepted: (accepted: SinceAcceptances) => void;
}

/**
 * What the undo of a rewind would bring back from before a masking or an
 * erasure DataOps made since, in the box that confirms it: the undo is
 * refused until each is ticked, under the words a rewind's own boxes have.
 * An undo leaves no field out, so nothing else is offered.
 */
export const UndoChangedSince: React.FC<UndoChangedSinceProps> = (props) => {
  const { t } = useTranslation();
  return (
    <ChangedSinceBoxes
      {...props}
      words={{
        masked: (fields, at) => t('checkpoint.undo.maskedSince', { fields, at }),
        maskedMay: (fields, at) => t('checkpoint.undo.maskedOutside', { fields, at }),
        acceptUnmask: t('checkpoint.preview.maskedSince.accept'),
        erased: (objects, at) => t('checkpoint.undo.erasedSince', { objects, at }),
        acceptErased: t('checkpoint.preview.erasedSince.accept'),
      }}
      testId="checkpoint-undo"
      className="mb-2"
    />
  );
};
