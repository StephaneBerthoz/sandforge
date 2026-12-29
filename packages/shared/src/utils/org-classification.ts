import type { OrgFieldClassification } from '../types/dataops.types.js';
import type { ForgeClassificationResult, ForgeGraph } from '../types/forge.types.js';

/**
 * How the org classifies a field, as a page or a line says it: its
 * compliance groups, then its sensitivity level — `GDPR, PII · Restricted`.
 * Both are the org's own words, from its Setup, and are not translated.
 */
export function orgClassificationLabel(
  classification: Pick<OrgFieldClassification, 'complianceGroups' | 'sensitivityLevel'>,
): string {
  return [classification.complianceGroups.join(', '), classification.sensitivityLevel ?? '']
    .filter((part) => part !== '')
    .join(' · ');
}

/**
 * The graph with how the source org classifies its objects' fields: each
 * field the classification designates becomes one of its node's personal
 * fields, as if the detector had named it, and — when the run anonymizes —
 * is selected for anonymization unless the node already listed it, so a
 * field the user deselected stays deselected. The node keeps the
 * classification of each (`orgClassified`), the graph what the read sent and
 * was refused (`classification`).
 *
 * @param graph - The graph Review shows, or a run is about to execute.
 * @param read - What the read of the classification answered.
 * @param anonymize - Whether the run anonymizes.
 * @param asRead - The fields the person left as they were, by object: personal
 *   still, and not selected.
 */
export function withForgeClassification(
  graph: ForgeGraph,
  read: ForgeClassificationResult,
  anonymize: boolean,
  asRead: Readonly<Record<string, readonly string[]>> = {},
): ForgeGraph {
  const byObject = new Map(read.objects.map((o) => [o.objectApiName, o.fields]));
  return {
    ...graph,
    classification: {
      requests: read.requests,
      refused: read.refused.map((r) => ({ ...r })),
      // What the user the source is read as cannot see: said by Review, never copied.
      ...(read.hidden && read.hidden.length > 0
        ? { hidden: read.hidden.map((h) => ({ ...h })) }
        : {}),
      // What no method replaces, and the run copies: said by Review.
      ...(read.copied && read.copied.length > 0
        ? { copied: read.copied.map((c) => ({ ...c })) }
        : {}),
    },
    nodes: graph.nodes.map((node) => {
      const fields = byObject.get(node.objectApiName);
      if (fields === undefined || Object.keys(fields).length === 0) return node;
      const known = new Set(node.piiFields);
      const added = Object.keys(fields).filter((name) => !known.has(name));
      const chosen = new Set([...node.anonymizeFields, ...(asRead[node.objectApiName] ?? [])]);
      return {
        ...node,
        piiFields: [...node.piiFields, ...added],
        anonymizeFields: anonymize
          ? [...node.anonymizeFields, ...added.filter((name) => !chosen.has(name))]
          : node.anonymizeFields,
        orgClassified: { ...fields },
      };
    }),
  };
}

/** The fields of a graph the source org classifies, object by object, for a run to be told of. */
export function orgClassifiedFieldsOf(
  graph: Pick<ForgeGraph, 'nodes'>,
): Array<{ objectApiName: string; fieldApiName: string; classification: OrgFieldClassification }> {
  return graph.nodes.flatMap((node) =>
    Object.entries(node.orgClassified ?? {}).map(([fieldApiName, classification]) => ({
      objectApiName: node.objectApiName,
      fieldApiName,
      classification,
    })),
  );
}
