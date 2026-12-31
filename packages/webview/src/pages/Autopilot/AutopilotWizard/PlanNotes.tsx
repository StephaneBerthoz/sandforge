import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotPlanPicklists, EarlierCopies, EarlierRunsUnread } from '@sandforge/shared';
import { EarlierCopiesNotice } from '../../../components/ui/EarlierCopiesNotice';
import { useRefusalText } from '../../../hooks/useRefusalText';
import type { PlanRowsLeftOut } from '../../../stores/useAutopilotStore';
import { formatNumber } from '../../../utils/formatters';
import { listWords } from '../../../utils/listWords';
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
  /** The rows the run reads and does not write, or may not; null when there are none. */
  rowsLeftOut: PlanRowsLeftOut | null;
  /** The target, as the user knows it. */
  target: string;
}

/** What the plan of a run says of its records beside its counts, before Run. */
export const PlanNotes: React.FC<PlanNotesProps> = ({
  earlierCopies,
  runsUnread,
  picklists,
  rowsLeftOut,
  target,
}) => {
  const { t } = useTranslation();
  const reason = useRefusalText(runsUnread?.reason);
  const { withoutAddress, untied, mayBeUntied, leftToThePlatform = [] } = rowsLeftOut ?? {};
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
        count={withoutAddress}
        missing="address"
        testId="step4-email-relations-left-out"
        className="block text-xs text-text-secondary wrap-anywhere"
      />
      <EmailRelationsUntied
        count={untied}
        missing="planned"
        testId="step4-email-relations-untied"
        className="block text-xs text-text-secondary wrap-anywhere"
      />
      <EmailRelationsUntied
        count={mayBeUntied}
        missing="mayBe"
        testId="step4-email-relations-may-be-untied"
        className="block text-xs text-text-secondary wrap-anywhere"
      />
      {leftToThePlatform.length > 0 && (
        <p
          className="text-xs text-text-secondary wrap-anywhere"
          data-testid="step4-left-to-the-platform"
        >
          {t('autopilot.step4.leftToThePlatform', {
            objects: listWords(
              leftToThePlatform.map(
                ({ objectApiName, rows }) => `${objectApiName} (${formatNumber(rows)})`,
              ),
              (key) => t(key),
            ),
          })}
        </p>
      )}
      {picklists && <PlanPicklists picklists={picklists} target={target} />}
    </>
  );
};
