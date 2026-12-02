import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BaseMessage,
  ForgeClassificationResponse,
  ForgeConfig,
  ForgeGraph,
} from '@sandforge/shared';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useForgeStore } from '../../stores/useForgeStore';

/** Review's read of how the source org classifies the fields of the run's objects. */
export interface ForgeClassificationState {
  /** The read is under way. */
  pending: boolean;
  /** Why it could not run at all, from `forge:classification:error`. */
  error: string | null;
}

/** The objects a run writes: the nodes it includes. */
export function classifiedObjectsOf(graph: Pick<ForgeGraph, 'nodes'>): string[] {
  return graph.nodes.filter((node) => node.included).map((node) => node.objectApiName);
}

/**
 * Whether Review is to read the classification: the run anonymizes, and the
 * graph on screen was never read — a discovered graph, one reused from a
 * run, a starter template's. Read once per graph: its answer is kept on it
 * (`ForgeGraph.classification`).
 */
export function classificationToRead(
  config: Pick<ForgeConfig, 'anonymizePII' | 'sourceOrgId'> | null,
  graph: ForgeGraph | null,
): boolean {
  return (
    config?.anonymizePII === true &&
    config.sourceOrgId !== '' &&
    graph !== null &&
    graph.classification === undefined &&
    classifiedObjectsOf(graph).length > 0
  );
}

/**
 * Reads how the source org classifies the fields of the run's objects as soon
 * as the run anonymizes — on Review's opening when it already does, or when
 * the switch is turned on —, and puts the answer on the graph
 * (`applyOrgClassification`). Read only for the objects of the run, and only
 * when it anonymizes: an org's classification is one Tooling request per
 * object.
 *
 * Only the answer to the last request counts: one that comes back for an
 * earlier graph would put its fields on this one.
 */
export function useForgeClassification(): ForgeClassificationState {
  const config = useForgeStore((s) => s.config);
  const graph = useForgeStore((s) => s.graph);
  const apply = useForgeStore((s) => s.applyOrgClassification);
  const asked = useRef<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toRead = classificationToRead(config, graph);

  useEffect(() => {
    if (!toRead || asked.current !== null || !config || !graph) return;
    asked.current = sendBridgeMessage<{ sourceOrgId: string; objects: string[] }>(
      'forge:classification:request',
      { sourceOrgId: config.sourceOrgId, objects: classifiedObjectsOf(graph) },
    );
    setPending(true);
    setError(null);
  }, [toRead, config, graph]);

  useMessageListener<ForgeClassificationResponse>(
    'forge:classification:response',
    useCallback(
      (msg) => {
        if (asked.current === null || msg.correlationId !== asked.current) return;
        asked.current = null;
        apply(msg.payload);
        setPending(false);
      },
      [apply],
    ),
  );

  useMessageListener<BaseMessage & { payload: { message: string } }>(
    'forge:classification:error',
    useCallback((msg) => {
      if (asked.current === null || msg.correlationId !== asked.current) return;
      setError(msg.payload.message);
      setPending(false);
    }, []),
  );

  return { pending, error };
}
