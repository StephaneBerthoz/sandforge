import React from 'react';
import { useTranslation } from 'react-i18next';
import type { AutopilotPlanPicklists } from '@sandforge/shared';
import { ForgePicklistsResult } from '../../Forge/ForgePicklistsResult';

/**
 * The picklist values of a plan's records its target does not take, as Review
 * says them before Run, in the words the run says them in once it is through:
 * per field, how many records hold one and what they go in with instead. Then
 * the objects of which it could not be told.
 */
export const PlanPicklists: React.FC<{
  picklists: AutopilotPlanPicklists;
  /** The target, as the user knows it. */
  target: string;
}> = ({ picklists: { changes, notRead = [] }, target }) => {
  const { t } = useTranslation();
  if (changes.length === 0 && notRead.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="step4-picklists">
      {changes.length > 0 && <ForgePicklistsResult changes={changes} plannedInto={target} />}
      {notRead.map(({ objectApiName, why }) => (
        <p
          key={objectApiName}
          className="text-status-warning"
          data-testid="step4-picklists-not-read"
        >
          {t('autopilot.picklists.notRead', { object: objectApiName, reason: why })}
        </p>
      ))}
    </div>
  );
};
