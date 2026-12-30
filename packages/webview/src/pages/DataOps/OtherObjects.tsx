import React from 'react';
import { useTranslation } from 'react-i18next';
import { NO_FIGURES, TIED_PAST_BOUND, type AutomaticMaskingPlan } from '@sandforge/shared';

import { formatNumber } from '../../utils/formatters';
import { reasonInPassing } from './dataOpsRefusal';

/** What masks one of them: one object a run, on the command line alone. */
const ONE_BY_ONE =
  'sandforge dataops anonymize --org <alias> --object <ApiName> --anonymize-everything';

/** Props of {@link OtherObjects}. */
export interface OtherObjectsProps {
  /** The plan of the automatic template, which names them where its run names no object. */
  plan: AutomaticMaskingPlan;
}

/**
 * The other objects of the org that hold records and a personal field, which
 * a masking of everything recognized leaves as they are: named with the org's
 * figures of their records, how many more were not looked at, and what masks
 * one, or what is left to do of the emails, which no one changes; and the
 * users, whom no masking writes.
 */
export const OtherObjects: React.FC<OtherObjectsProps> = ({ plan }) => {
  const { t } = useTranslation();
  const others = plan.otherObjects ?? [];
  const notRead = plan.otherObjectsNotRead ?? 0;
  const unread = plan.otherObjectsUnread;
  const { users } = plan;
  if (others.length === 0 && notRead === 0 && unread === undefined && users === undefined) {
    return null;
  }
  const said = [
    others.length > 0 &&
      t('dataops.automatic.otherObjects', {
        objects: others
          .map((one) => `${one.objectApiName} (${formatNumber(one.records)})`)
          .join(', '),
      }),
    notRead > 0 && t('dataops.automatic.otherObjectsNotRead', { count: notRead }),
    (notRead > 0 || others.some((one) => !one.neverChanged)) &&
      t('dataops.automatic.otherObjectsLine', { line: ONE_BY_ONE }),
    others.some((one) => one.neverChanged) &&
      t('dataops.tied.emails', { tab: t('dataops.emptying') }),
    users !== undefined &&
      t('dataops.automatic.users', { count: users, formatted: formatNumber(users) }),
    unread !== undefined &&
      t('dataops.automatic.otherObjectsUnread', {
        message:
          unread === TIED_PAST_BOUND
            ? t('dataops.tied.pastBound')
            : unread === NO_FIGURES
              ? t('dataops.automatic.noFigures')
              : reasonInPassing(unread, t),
      }),
  ].filter((sentence): sentence is string => sentence !== false);
  return (
    <span className="text-status-warning" data-testid="automatic-plan-other-objects">
      {said.join(' ')}
    </span>
  );
};
