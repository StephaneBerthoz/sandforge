import { useMemo } from 'react';
import { holdsProductionCopy, type SmartActionRecommendation } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useOrgStore } from '../../stores/useOrgStore';
import { canFill, kindUnread, orgToFill } from '../../utils/orgToFill';

/** Payload returned by the smart-action:analyze bridge response. */
interface SmartActionPayload {
  recommendation: SmartActionRecommendation;
}

/** What the hook reads of the analysis. */
export interface SmartActionState {
  /** The current recommendation, or null if not yet loaded. */
  recommendation: SmartActionRecommendation | null;
  /** Whether the analysis is in flight. */
  loading: boolean;
  /** Error message if analysis failed. */
  error: string | null;
}

/**
 * The analysis behind Home's hero: what was counted in the org to fill and,
 * when another org is connected, in that one. Home says it as the hero's
 * "why", under the hero's own button, which is the one next step.
 *
 * It was a card of its own above the hero, with a button of its own: with an
 * empty org Home said "fill" twice, and with two orgs the card opened Seed's
 * copy — which masks nothing — while the hero opened Forge. Nothing is opened
 * from here any more.
 *
 * The org analysed is the selected one when it is a sandbox, a scratch org or
 * a Developer Edition, else the first connected org that is: it was the first
 * connected org, whatever was selected, a production org included. The source
 * is the first other connected org. Under the fill of one org (`fillOrgId`),
 * that org is counted alone: read beside another that holds data, it was told
 * to clone from it, and the fill said nothing of what the org holds.
 *
 * Asked only while the hero has a use for the counts (`asked`): they are read
 * from the org, and a hero that does not say them has no reason to.
 *
 * Results are cached for 5 minutes on the extension side.
 */
export function useSmartAction(asked: boolean, fillOrgId?: string): SmartActionState {
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);

  const connectedOrgs = useMemo(() => orgs.filter((o) => o.status === 'connected'), [orgs]);

  // Forge copies into a sandbox whose kind is still to read too, though no
  // fill is offered to it: the one selected first.
  const target =
    connectedOrgs.find(
      (org) => org.id === selectedOrgId && kindUnread(org) && !holdsProductionCopy(org),
    ) ??
    orgToFill(connectedOrgs, selectedOrgId) ??
    connectedOrgs.find(canFill);
  const targetOrgId = fillOrgId ?? target?.id ?? '';
  const sourceOrgId =
    targetOrgId && fillOrgId === undefined
      ? connectedOrgs.find((org) => org.id !== targetOrgId)?.id
      : undefined;

  const queryPayload = useMemo(
    () => ({
      targetOrgId,
      ...(sourceOrgId ? { sourceOrgId } : {}),
    }),
    [targetOrgId, sourceOrgId],
  );

  const { data, loading, error } = useBridgeQuery<SmartActionPayload>(
    'smart-action:analyze',
    queryPayload,
    { skip: !asked || !targetOrgId },
  );

  return { recommendation: data?.recommendation ?? null, loading, error };
}
