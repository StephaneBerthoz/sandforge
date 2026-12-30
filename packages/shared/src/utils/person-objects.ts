import type { ForgeGraphNode } from '../types/forge.types.js';

/** What of a node says whether the `Name` of its records is replaced as a person's. */
type NodeOfPeople = Pick<
  ForgeGraphNode,
  'objectApiName' | 'included' | 'anonymizeFields' | 'piiFieldFacts'
>;

/**
 * The objects of a clone whose `Name` it replaces as a person's whole name,
 * since their own fields say that their records are people, sorted: those it
 * writes, whose `Name` is among the fields it anonymizes and left in its rows.
 *
 * @param nodes - The nodes of the clone's graph.
 * @param leftOut - Per object, the fields the clone leaves out of its rows.
 */
export function personObjectsOf(
  nodes: readonly NodeOfPeople[],
  leftOut: Readonly<Record<string, readonly string[]>> = {},
): string[] {
  return nodes
    .filter(
      ({ objectApiName, included, anonymizeFields, piiFieldFacts }) =>
        included &&
        anonymizeFields.includes('Name') &&
        piiFieldFacts?.Name?.ofItsPeople === true &&
        piiFieldFacts.Name.computed !== true &&
        !(leftOut[objectApiName] ?? []).some((name) => name.toLowerCase() === 'name'),
    )
    .map(({ objectApiName }) => objectApiName)
    .sort();
}
