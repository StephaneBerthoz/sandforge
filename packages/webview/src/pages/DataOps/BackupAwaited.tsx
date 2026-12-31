import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { MaskingWaiting } from '@sandforge/shared';
import { listWords } from '../../utils/listWords';

/** The objects these maskings address, each once, as a sentence lists them; “some objects” where none was kept. */
function objectsOf(maskings: readonly MaskingWaiting[], t: TFunction): string {
  const named = [...new Set(maskings.flatMap(({ objects }) => objects))];
  return listWords(named, t) || t('common.masking.someObjects');
}

/** Props of {@link AwaitedNote}. */
export interface AwaitedNoteProps {
  /** The masking that did not end and reads the backup to go on; nothing is said without one. */
  masking: MaskingWaiting | undefined;
  testId: string;
}

/**
 * On a backup listed, that a masking which did not end reads it to go on: the
 * retention keeps it for that, whatever its age, and nothing said why.
 */
export const AwaitedNote: React.FC<AwaitedNoteProps> = ({ masking, testId }) => {
  const { t } = useTranslation();
  if (!masking) return null;
  return (
    <p className="mt-2 text-xs text-text-secondary" role="note" data-testid={testId}>
      {t(masking.goesOn ? 'dataops.awaited.noteWriting' : 'dataops.awaited.note', {
        objects: objectsOf([masking], t),
      })}
    </p>
  );
};

/** Props of {@link AcceptAwaited}. */
export interface AcceptAwaitedProps {
  /** The maskings that read what the deletion takes. */
  maskings: readonly MaskingWaiting[];
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
  /** Id of what it says, which the delete button is described by. */
  id: string;
  testId: string;
}

/**
 * In the question of a deletion, what it costs a masking that stopped and reads
 * the backup to go on, and the box that accepts it: deleted without a word, the
 * masking said that its backup was gone only once it was resumed. Of one that
 * still writes, no box: the deletion waits until it has ended.
 */
export const AcceptAwaited: React.FC<AcceptAwaitedProps> = ({
  maskings,
  accepted,
  onAccept,
  id,
  testId,
}) => {
  const { t } = useTranslation();
  const writing = maskings.filter((one) => one.goesOn);
  if (writing.length > 0) {
    return (
      <p id={id} className="text-xs text-status-warning" data-testid={`${testId}-writing`}>
        {t('dataops.awaited.writing', { objects: objectsOf(writing, t) })}
      </p>
    );
  }
  const count = maskings.length;
  return (
    <div className="flex flex-col gap-1.5" data-testid={`${testId}-awaited`}>
      <p id={id} className="text-xs text-status-warning">
        {t('dataops.awaited.question', { count, objects: objectsOf(maskings, t) })}
      </p>
      <label className="flex items-start gap-2 text-xs font-medium text-text-primary">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={accepted}
          onChange={(event) => onAccept(event.target.checked)}
          data-testid={`${testId}-accept-awaited`}
        />
        <span>{t('dataops.awaited.accept', { count })}</span>
      </label>
    </div>
  );
};
