import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import type { PersonalFieldsReadSaid } from '../../utils/forgePersonalFields';
import { requestForgePlan } from './forgePlanRequest';
import { fieldsNotReadSaid } from './reviewSummaries';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';

/** Props for {@link ReviewPersonalFieldsRead}. */
export interface ReviewPersonalFieldsReadProps {
  /** Where the read of the personal fields stands, and what it leaves to say. */
  read: PersonalFieldsReadSaid;
  /** Whether the run anonymizes. */
  anonymizes: boolean;
}

/**
 * The read of the personal fields of a graph no discovery of this run named
 * them on: under way, then the objects it could not read, what the run does of
 * these fields, the ones unticked for the last run that it does not keep, and
 * the way to read them again.
 */
export const ReviewPersonalFieldsRead: React.FC<ReviewPersonalFieldsReadProps> = ({
  read,
  anonymizes,
}) => {
  const { t } = useTranslation();
  if (read.reading) {
    return (
      <p
        ref={keyboardGoesOn}
        tabIndex={-1}
        className="text-xs text-text-secondary focus:outline-hidden"
        role="status"
        data-testid="anonymization-fields-reading"
      >
        {t('forgeRun.review.personalFields.reading')}
      </p>
    );
  }
  return (
    <div
      data-testid="anonymization-fields-not-read"
      className="flex flex-col items-start gap-1.5 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary"
    >
      <p>{fieldsNotReadSaid(t, { ...read, anonymizes })}</p>
      <p className="w-full font-mono wrap-break-word" data-testid="anonymization-objects-not-read">
        {read.notRead.join(', ')}
      </p>
      {anonymizes && read.unticked.length > 0 && (
        <p className="w-full wrap-break-word" data-testid="anonymization-unticked-not-kept">
          {t('forgeRun.review.personalFields.untickedList')}{' '}
          <span className="font-mono">{read.unticked.join(', ')}</span>
        </p>
      )}
      <Button
        variant="secondary"
        size="sm"
        onClick={requestForgePlan}
        ref={keyboardGoesOn}
        data-testid="anonymization-fields-read-again"
      >
        {t('forgeRun.review.personalFields.readAgain')}
      </Button>
    </div>
  );
};
