import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { AriaLabelConfig, Edge } from '@xyflow/react';

/** What a graph gives React Flow to say in the language of the page. */
export interface GraphWords {
  /** The names of its controls and of its minimap, and what a focused node hears. */
  ariaLabelConfig: Partial<AriaLabelConfig>;
  /** `edges`, each named by the two nodes it joins, as the graph draws them. */
  namedEdges<E extends Edge>(edges: readonly E[], nameOf?: (nodeId: string) => string): E[];
}

/**
 * React Flow names each edge "Edge from A to B" by the ids of its nodes, its
 * controls and its minimap in English, and tells a focused node that Delete
 * removes it: said here in the language of the page, and of no key a graph
 * does not take. The words are the `graph` namespace, which the part that
 * loads a graph brings.
 *
 * @param nodeKeys - What the keys do on a focused node of the graph, if anything.
 */
export function useGraphWords(nodeKeys = ''): GraphWords {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      ariaLabelConfig: {
        'node.a11yDescription.default': nodeKeys,
        'node.a11yDescription.keyboardDisabled': nodeKeys,
        'edge.a11yDescription.default': '',
        'controls.ariaLabel': t('graph.controls'),
        'controls.zoomIn.ariaLabel': t('graph.zoomIn'),
        'controls.zoomOut.ariaLabel': t('graph.zoomOut'),
        'controls.fitView.ariaLabel': t('graph.fitView'),
        'controls.interactive.ariaLabel': t('graph.interactive'),
        'minimap.ariaLabel': t('graph.minimap'),
        'handle.ariaLabel': t('graph.handle'),
      },
      namedEdges: (edges, nameOf = (nodeId) => nodeId) =>
        edges.map((edge) => ({
          ...edge,
          ariaLabel: t('graph.edge', { from: nameOf(edge.source), to: nameOf(edge.target) }),
        })),
    }),
    [t, nodeKeys],
  );
}
