import { useMemo, useState, useCallback } from 'react';
import type { SmartActionRecommendation } from '@sandforge/shared';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { orgToFill } from '../../utils/orgToFill';
import { fillIntentOf } from '../../navigation/heroFor';

/** Payload returned by the smart-action:analyze bridge response. */
interface SmartActionPayload {
  recommendation: SmartActionRecommendation;
}

/** State exposed by the useSmartAction hook. */
export interface SmartActionState {
  /** The current recommendation, or null if not yet loaded. */
  recommendation: SmartActionRecommendation | null;
  /** Whether the analysis is in flight. */
  loading: boolean;
  /** Error message if analysis failed. */
  error: string | null;
  /** Whether the confirmation dialog is showing. */
  showConfirmation: boolean;
  /** Show the confirmation dialog before executing. */
  requestConfirm: () => void;
  /** Confirm: open the page for the recommended action on the orgs it names. */
  confirm: () => void;
  /** Cancel the confirmation dialog. */
  cancelConfirm: () => void;
}

/**
 * Hook that manages the Smart Action analysis lifecycle.
 *
 * Sends a `smart-action:analyze` bridge query on mount when an org to fill is
 * connected, and provides a confirmation flow before opening the page for a
 * recommended clone or sync. The card confirms a fill as its button is
 * clicked: the button names the org and the act.
 *
 * The org analysed is the selected one when it is a sandbox, a scratch org or
 * a Developer Edition, else the first connected org that is: it was the first
 * connected org, whatever was selected, a production org included, which the
 * card then offered to seed. The source is the first other connected org.
 *
 * Confirming opens the page for that action: the clone wizard on the orgs the
 * recommendation names with its source selected, Seed on the fill of the
 * named org — its wizard on the org's own objects that hold no record, else
 * the template gallery, the org preselected — or Sync with both named orgs
 * set.
 * It does not run anything: the clone preview and the production guard still
 * come first. It used to only switch route, so the page opened blank.
 *
 * Results are cached for 5 minutes on the extension side.
 */
export function useSmartAction(): SmartActionState {
  const orgs = useOrgStore((s) => s.orgs);
  const selectedOrgId = useOrgStore((s) => s.selectedOrgId);
  const selectOrg = useOrgStore((s) => s.selectOrg);
  const navigate = useAppStore((s) => s.navigate);
  const [showConfirmation, setShowConfirmation] = useState(false);

  const connectedOrgs = useMemo(() => orgs.filter((o) => o.status === 'connected'), [orgs]);

  const targetOrgId = orgToFill(connectedOrgs, selectedOrgId)?.id ?? '';
  const sourceOrgId = targetOrgId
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
    { skip: !targetOrgId },
  );

  const recommendation = data?.recommendation ?? null;

  const requestConfirm = useCallback(() => {
    setShowConfirmation(true);
  }, []);

  const cancelConfirm = useCallback(() => {
    setShowConfirmation(false);
  }, []);

  const confirm = useCallback(() => {
    setShowConfirmation(false);
    if (!recommendation) return;

    const target = recommendation.details.targetOrgId;
    const source = recommendation.details.sourceOrgId ?? sourceOrgId;
    switch (recommendation.action) {
      case 'quick-seed':
        // The fill the hero asks for, of the org the recommendation named:
        // Seed's wizard on its own objects that hold no record, else its
        // gallery, the org preselected either way.
        navigate('seed', fillIntentOf(target));
        break;
      case 'clone':
        // The wizard writes to the selected org; make it the one the
        // confirmation named.
        selectOrg(target);
        navigate('seed', { seedMode: 'clone', sourceOrgId: source, targetOrgId: target });
        break;
      case 'sync':
        // Sync, not Grappe: Grappe only shows the partitions of a run already
        // going and cannot start one.
        navigate('sync', { sourceOrgId: source, targetOrgId: target });
        break;
      default:
        break;
    }
  }, [recommendation, navigate, selectOrg, sourceOrgId]);

  return {
    recommendation,
    loading,
    error,
    showConfirmation,
    requestConfirm,
    confirm,
    cancelConfirm,
  };
}
