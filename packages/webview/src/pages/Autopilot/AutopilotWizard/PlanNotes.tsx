import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotPlanPicklists, EarlierCopies, EarlierRunsUnread } from '@sandforge/shared';
import { EarlierCopiesNotice } from '../../../components/ui/EarlierCopiesNotice';
import { useRefusalText } from '../../../hooks/useRefusalText';
import { EmailRelationsUntied } from '../../shared/EmailRelationsUntied';
import { PlanPicklists } from './PlanPicklists';

/** Props for {@link PlanNotes}. */
export interface PlanNotesProps {
  /** What the last run between the two orgs left of these records, which this one makes again. */
  earlierCopies: EarlierCopies | null;
  /** The runs kept that could not be read: one may have made such copies. */
  runsUnread: EarlierRunsUnread | null;
  /** The picklist values the target does not take, which the run leaves out. */
  picklists: AutopilotPlanPicklists | null;
  /** The relations of emails the run leaves out for want of an address, in none of the plan's counts. */
  emailRelationsLeftOut: number;
  /** The target, as the user knows it. */
  target: string;
}

/** What the plan of a run says of its records beside its counts, before Run. */
export const PlanNotes: React.FC<PlanNotesProps> = ({
  earlierCopies,
  runsUnread,
  picklists,
  emailRelationsLeftOut,
  target,
}) => {
  const { t } = useTranslation();
  const reason = useRefusalText(runsUnread?.reason);
  return (
    <>
      {earlierCopies && (
        <EarlierCopiesNotice
          copies={earlierCopies}
          run="autopilot"
          target={target}
          testId="step4-earlier-copies"
        />
      )}
      {runsUnread && (
        <p className="text-xs text-status-warning wrap-anywhere" data-testid="step4-earlier-unread">
          {t('runResults.earlierCopies.autopilotUnread', { ...runsUnread, reason })}
        </p>
      )}
      <EmailRelationsUntied
        count={emailRelationsLeftOut}
        missing="address"
        testId="step4-email-relations-left-out"
        className="block text-xs text-text-secondary wrap-anywhere"
      />
      {picklists && <PlanPicklists picklists={picklists} target={target} />}
    </>
  );
};
