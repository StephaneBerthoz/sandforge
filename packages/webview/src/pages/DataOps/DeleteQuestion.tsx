import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MaskingWaiting } from '@sandforge/shared';
import { Button } from '../../components/ui/Button';
import { AcceptAwaited } from './BackupAwaited';

/** What a deletion accepts, as its request carries it. */
export type DeletionAccord = { acceptWaitingMasking?: true };

/** Props for {@link DeleteQuestion}. */
export interface DeleteQuestionProps {
  /** Id of the question, which its delete button is described by. */
  id: string;
  /** What the delete takes and that it is gone for good, as a question. */
  question: string;
  /**
   * What the delete button says it deletes: "Delete template", "Delete these
   * 2 backups". A bare Confirm under a template's Delete sat on the row of
   * Preview and Apply, and read as confirming Apply.
   */
  confirmLabel: string;
  /**
   * Of backups, the maskings that did not end and read one of them to go on:
   * the delete waits until the box that says what it costs them is ticked.
   */
  awaitedBy?: readonly MaskingWaiting[];
  onConfirm: (accord: DeletionAccord) => void;
  onCancel: () => void;
  /** Prefix of its test ids: `${testId}-question`, `-confirm`, `-cancel` and `-accept-awaited`. */
  testId?: string;
}

/**
 * The question a Delete asks before anything is deleted, on a line of its
 * own, with its two answers: the delete, named, and Cancel.
 */
export const DeleteQuestion: React.FC<DeleteQuestionProps> = ({
  id,
  question,
  confirmLabel,
  awaitedBy = [],
  onConfirm,
  onCancel,
  testId = 'delete-backup',
}) => {
  const { t } = useTranslation();
  const [accepted, setAccepted] = useState(false);
  const awaited = awaitedBy.length > 0;
  const held = awaited && (!accepted || awaitedBy.some((one) => one.goesOn));
  const awaitedId = `${id}-awaited`;
  return (
    <div className="flex flex-col gap-2" data-testid={`${testId}-question`}>
      <p id={id} className="text-xs text-text-primary">
        {question}
      </p>
      {awaited && (
        <AcceptAwaited
          id={awaitedId}
          testId={testId}
          maskings={awaitedBy}
          accepted={accepted}
          onAccept={setAccepted}
        />
      )}
      <div className="flex gap-2">
        <Button
          variant="danger"
          size="sm"
          aria-describedby={awaited ? `${id} ${awaitedId}` : id}
          onClick={() => onConfirm(awaited ? { acceptWaitingMasking: true } : {})}
          disabled={held}
          focusableWhenDisabled
          data-testid={`${testId}-confirm`}
        >
          {confirmLabel}
        </Button>
        <Button variant="secondary" size="sm" onClick={onCancel} data-testid={`${testId}-cancel`}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
};
