import { useEffect } from 'react';
import type { ForgeConfig, ForgeGraph, ForgePlanRequest } from '@sandforge/shared';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { useForgeStore } from '../../stores/useForgeStore';
import { graphAsRead } from '../../utils/forgePersonalFields';
import { clonesFromRecords, clonesWholeOrg } from './forgeRunConfig';

/** What of the run under review the order of its plan depends on beside its graph. */
interface PlannedRun {
  graph: ForgeGraph | null;
  config: ForgeConfig | null;
  fileCopy: { enabled: boolean };
}

/**
 * Whether a run of whole tables reads every row before it writes one, for the
 * files it copies or the emails it writes: it then writes in the order of its
 * graph, where a run read page by page writes the accounts before the
 * contacts of their relations. A clone from records always reads first, and
 * one of the whole org never does: neither order moves with these.
 */
export function readsBeforeItWrites({ graph, config, fileCopy }: PlannedRun): boolean {
  if (config === null || clonesFromRecords(config) || clonesWholeOrg(config)) return false;
  return (
    fileCopy.enabled ||
    (graph?.nodes ?? []).some((node) => node.included && node.objectApiName === 'EmailMessage')
  );
}

/** Ask the extension for the plan of the run under review, with whether it copies files. */
export function requestForgePlan(): void {
  const state = useForgeStore.getState();
  const { graph, config, fileCopy, personalFieldsRead } = state;
  if (graph === null || config === null) return;
  const requestId = sendBridgeMessage<ForgePlanRequest['payload']>('forge:plan:request', {
    graph: graphAsRead(graph, personalFieldsRead),
    config,
    // A sample copies no file, whatever the box was left at.
    ...(fileCopy.enabled && config.sample === undefined ? { files: true } : {}),
  });
  state.awaitPlan(requestId, readsBeforeItWrites(state));
}

/**
 * Keep the plan of the run under review asked for: once as Review opens,
 * unless the input step asked already, and again when what its order depends
 * on changes. Asked for by the two ways that skip discovery alone, a run
 * discovered first had none: Review read "Generating execution plan…" of it
 * for good, and the box that copies the files left the order said as it was.
 */
export function useForgePlan(): void {
  const graph = useForgeStore((s) => s.graph);
  const config = useForgeStore((s) => s.config);
  const readsFirst = useForgeStore(readsBeforeItWrites);
  const asked = useForgeStore((s) => s.planAsked);
  useEffect(() => {
    if (graph === null || config === null) return;
    if (asked !== null && asked.readsFirst === readsFirst) return;
    requestForgePlan();
  }, [graph, config, readsFirst, asked]);
}
