import React from 'react';
import type { AutopilotPlanPicklists, EarlierCopies } from '@sandforge/shared';
import { EarlierCopiesNotice } from '../../../components/ui/EarlierCopiesNotice';
import { PlanPicklists } from './PlanPicklists';

/** Props for {@link PlanNotes}. */
export interface PlanNotesProps {
  /** What the last run between the two orgs left of these records, which this one makes again. */
  earlierCopies: EarlierCopies | null;
  /** The picklist values the target does not take, which the run leaves out. */
  picklists: AutopilotPlanPicklists | null;
  /** The target, as the user knows it. */
  target: string;
}

/** What the plan of a run says of its records beside its counts, before Run. */
export const PlanNotes: React.FC<PlanNotesProps> = ({ earlierCopies, picklists, target }) => (
  <>
    {earlierCopies && (
      <EarlierCopiesNotice
        copies={earlierCopies}
        run="autopilot"
        target={target}
        testId="step4-earlier-copies"
      />
    )}
    {picklists && <PlanPicklists picklists={picklists} target={target} />}
  </>
);
