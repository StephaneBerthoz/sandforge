import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  BaseMessage,
  ForgeClassificationResponse,
  ForgeClassificationResult,
  ForgeConfig,
  ForgeGraph,
} from '@sandforge/shared';
import { sendBridgeMessage } from '../../bridge/sendBridgeMessage';
import { useMessageListener } from '../../hooks/useMessageBus';
import { useForgeStore } from '../../stores/useForgeStore';
import { useRefusalText } from '../../hooks/useRefusalText';
import { codedErrorWords } from '../../utils/runCheckpoint';

/** Review's read of how the source org classifies the fields of the run's objects. */
export interface ForgeClassificationState {
  /** Objects of the run are still to be read, their request sent or about to be. */
  pending: boolean;
  /** Why it could not run at all, from `forge:classification:error`. */
  error: string | null;
}

/** Ask how the source org classifies the fields of `objects`; answers with the request's id. */
export function requestClassification(sourceOrgId: string, objects: string[]): string {
  return sendBridgeMessage<{ sourceOrgId: string; objects: string[] }>(
    'forge:classification:request',
    { sourceOrgId, objects },
  );
}

/** The objects a run writes: the nodes it includes. */
export function classifiedObjectsOf(graph: Pick<ForgeGraph, 'nodes'>): string[] {
  return graph.nodes.filter((node) => node.included).map((node) => node.objectApiName);
}

/**
 * What a read of `objects` that failed whole leaves on the graph: each kept
 * as one the org did not answer for, which the screens name.
 */
export function classificationNotRead(
  objects: readonly string[],
  message: string,
): ForgeClassificationResult {
  return {
    objects: [],
    requests: 0,
    refused: objects.map((objectApiName) => ({ objectApiName, message })),
  };
}

/**
 * The objects whose classification Review is to read: those of a run that
 * anonymizes, of a graph on screen that was never read — a discovered graph,
 * one reused from a run, a starter template's. Read once per graph: its answer
 * is kept on it (`ForgeGraph.classification`), and only an object put back in
 * the run since is read after it, whose classified fields the run would
 * otherwise copy as the source holds them.
 */
export function objectsToClassify(
  config: Pick<ForgeConfig, 'anonymizePII' | 'sourceOrgId'> | null,
  graph: ForgeGraph | null,
): string[] {
  if (config?.anonymizePII !== true || config.sourceOrgId === '' || graph === null) return [];
  const objects = classifiedObjectsOf(graph);
  if (graph.classification === undefined) return objects;
  const { readFor } = graph.classification;
  return readFor === undefined ? [] : objects.filter((name) => !readFor.includes(name));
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
 * earlier graph would put its fields on this one. A read that fails is not
 * made again here, and the run asks about its objects before it writes; an
 * object put back in the run after it is read all the same.
 */
export function useForgeClassification(): ForgeClassificationState {
  const { t } = useTranslation();
  const config = useForgeStore((s) => s.config);
  const graph = useForgeStore((s) => s.graph);
  const apply = useForgeStore((s) => s.applyOrgClassification);
  const asked = useRef<{ id: string; objects: string[] } | null>(null);
  const [failed, setFailed] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const objects = useMemo(
    () => objectsToClassify(config, graph).filter((name) => !failed.includes(name)),
    [config, graph, failed],
  );

  useEffect(() => {
    if (asked.current !== null || !config || objects.length === 0) return;
    asked.current = { id: requestClassification(config.sourceOrgId, objects), objects };
    setError(null);
  }, [config, objects]);

  useMessageListener<ForgeClassificationResponse>(
    'forge:classification:response',
    useCallback(
      (msg) => {
        if (asked.current === null || msg.correlationId !== asked.current.id) return;
        const { objects: read } = asked.current;
        asked.current = null;
        apply(msg.payload, read);
      },
      [apply],
    ),
  );

  useMessageListener<BaseMessage & { payload: { message: string } }>(
    'forge:classification:error',
    useCallback(
      (msg) => {
        if (asked.current === null || msg.correlationId !== asked.current.id) return;
        const { objects: notRead } = asked.current;
        asked.current = null;
        setFailed((before) => [...before, ...notRead]);
        const said = codedErrorWords(msg.payload, t) ?? msg.payload.message;
        setError(said);
        // Of no object read: Review opened again reads them again.
        apply(classificationNotRead(notRead, said), []);
      },
      [apply, t],
    ),
  );

  const said = useRefusalText(error);
  return { pending: objects.length > 0, error: said };
}
