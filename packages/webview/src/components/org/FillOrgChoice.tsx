import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SalesforceOrg } from '@sandforge/shared';
import { orgDisplayName } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { orgOptionLabel } from '../../utils/orgFormatters';
import { kindUnread, orgsToFill } from '../../utils/orgToFill';
import { Select } from '../ui/Select';

/** The org a "Fill with demo data" button fills, and what it was picked among. */
export interface FillChoice {
  /** The org to fill: the one chosen, else the one proposed. */
  target: SalesforceOrg | undefined;
  /** The org proposed before any choice. */
  proposed: SalesforceOrg | undefined;
  /** The orgs to choose from, the one proposed among them. */
  listed: SalesforceOrg[];
  /** Fill another of them. */
  choose: (orgId: string) => void;
}

/**
 * The org to fill, of the one proposed and the one chosen over it. A choice
 * lasts as long as the proposal it was made over: another org selected
 * elsewhere is proposed in its turn.
 *
 * @param orgs - The orgs the panel knows.
 * @param proposed - The org proposed (`heroFor`, `orgToFill`), if any.
 */
export function useFillChoice(
  orgs: readonly SalesforceOrg[],
  proposed: SalesforceOrg | undefined,
): FillChoice {
  const [picked, setPicked] = useState<{ over: string; orgId: string } | null>(null);
  const listed = useMemo(() => {
    const known = orgsToFill(orgs);
    return proposed === undefined || known.some((org) => org.id === proposed.id)
      ? known
      : [proposed, ...known];
  }, [orgs, proposed]);
  const proposedId = proposed?.id;
  const chosen =
    picked !== null && picked.over === proposedId
      ? listed.find((org) => org.id === picked.orgId)
      : undefined;
  const choose = useCallback(
    (orgId: string) => {
      if (proposedId !== undefined) setPicked({ over: proposedId, orgId });
    },
    [proposedId],
  );
  return { target: chosen ?? proposed, proposed, listed, choose };
}

/** Props for {@link FillOrgChoice}. */
export interface FillOrgChoiceProps {
  choice: FillChoice;
}

/**
 * Above a "Fill with demo data" button: why this org comes first, and the
 * others to choose from. After an import of several orgs, the first scratch
 * org was offered with neither, whatever it held. Under a sandbox whose kind
 * was not read, that it may be a copy of production. Nothing when the org is
 * the only one to fill, and its kind is known.
 */
export const FillOrgChoice: React.FC<FillOrgChoiceProps> = ({ choice }) => {
  const { t } = useTranslation();
  const orgs = useOrgStore((state) => state.orgs);
  const selectedOrgId = useOrgStore((state) => state.selectedOrgId);
  const { target, proposed, listed, choose } = choice;
  if (target === undefined) return null;
  const unread = kindUnread(target);
  if (listed.length < 2 && !unread) return null;

  const leftOut = orgs.some(
    (org) => org.status === 'connected' && !listed.some((each) => each.id === org.id),
  );
  const alias = orgDisplayName(target);
  /** Why the org proposed comes first: nothing when it is neither the one selected nor the first listed. */
  const why =
    target.id !== proposed?.id
      ? undefined
      : target.id === selectedOrgId
        ? 'common.fillChoice.whySelected'
        : target.id === listed[0]?.id
          ? 'common.fillChoice.whyFirst'
          : undefined;
  return (
    <div className="flex flex-col gap-1 text-xs text-text-secondary" data-testid="fill-org-choice">
      {listed.length > 1 && (
        <>
          <Select
            label={t('common.fillChoice.label')}
            className="max-w-80"
            value={target.id}
            options={listed.map((org) => ({ value: org.id, label: orgOptionLabel(org, t) }))}
            onChange={(event) => choose(event.target.value)}
            data-testid="fill-org-select"
          />
          <p>
            {why && <span data-testid="fill-org-why">{t(why, { alias })} </span>}
            {leftOut && (
              <span data-testid="fill-org-left-out">{t('common.fillChoice.leftOut')}</span>
            )}
          </p>
        </>
      )}
      {unread && (
        <p data-testid="fill-org-unread">{t('common.fillChoice.kindUnread', { alias })}</p>
      )}
    </div>
  );
};
